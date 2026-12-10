/* AI 골든벨 팀빌딩 — 실시간 퀴즈·DISC 웹앱
 * 전송: PubNub 공개 demo 키셋(HTTPS 443, JSONP long-poll) + MQTT over WebSocket 공개 브로커 3곳
 * 진행자 화면은 위 전송로에 동시에 붙어 다리(bridge) 역할을 한다. 참가자는 되는 첫 전송로 하나만 쓴다.
 */
(function () {
  'use strict';

  var GD = window.GB_DATA;
  var NS = 'gbm2606k7';
  var CH_S = NS + '-s';   // 진행자 → 참가자 (문제/상태)
  var CH_A = NS + '-a';   // 참가자 → 진행자 (입장/응답)
  var HB_MS = 20000;      // 진행자 상태 하트비트
  var SILENCE_MS = 75000; // 참가자: 이만큼 조용하면 전송로 교체
  var CONFIRM_MS = 9000;  // 참가자: 연결 후 상태 수신 확인 대기
  var MQ_URLS = [
    'wss://broker.hivemq.com:8884/mqtt',
    'wss://broker.emqx.io:8084/mqtt',
    'wss://mqtt-dashboard.com:8884/mqtt'
  ];

  /* ────────────────────────── 유틸 ────────────────────────── */
  function $(s, r) { return (r || document).querySelector(s); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function now() { return Date.now(); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function uid(n) {
    var s = '', a = 'abcdefghjkmnpqrstuvwxyz23456789';
    for (var i = 0; i < (n || 8); i++) s += a[Math.floor(Math.random() * a.length)];
    return s;
  }
  var LS = {
    get: function (k, d) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
    del: function (k) { try { localStorage.removeItem(k); } catch (e) {} }
  };
  function setNet(state, txt) {
    var b = $('#netbar'); if (!b) return;
    b.className = 'netbar ' + (state || '');
    b.textContent = txt || '';
  }

  /* ────────────────────────── JSONP ────────────────────────── */
  function jsonp(url, timeout) {
    return new Promise(function (resolve, reject) {
      var cb = 'gbcb' + uid(10);
      var scr = document.createElement('script');
      var done = false;
      function clean() {
        done = true;
        try { scr.remove(); } catch (e) {}
        try { delete window[cb]; } catch (e) { window[cb] = undefined; }
      }
      window[cb] = function (data) { clean(); resolve(data); };
      var t = setTimeout(function () { if (!done) { clean(); reject(new Error('timeout')); } }, timeout || 15000);
      scr.onerror = function () { if (!done) { clearTimeout(t); clean(); reject(new Error('neterr')); } };
      scr.src = url.replace('__CB__', cb);
      document.head.appendChild(scr);
    });
  }

  /* ────────────────────── 전송로 1: PubNub (443) ────────────────────── */
  function PnBus(subChans, cb) {
    this.name = 'pubnub';
    this.cb = cb;
    this.chans = subChans.slice();
    this.closed = false;
    this.up = false;
    this.errs = 0;
  }
  PnBus.prototype.open = function () {
    var self = this;
    this.chans.forEach(function (ch) { self.loop(ch); });
  };
  PnBus.prototype.loop = function (ch) {
    var self = this, tt = '0', first = true;
    (function run() {
      if (self.closed) return;
      jsonp('https://ps.pndsn.com/subscribe/demo/' + ch + '/__CB__/' + tt, 330000).then(function (r) {
        if (self.closed) return;
        var msgs = (r && r[0]) || [];
        if (r && r[1]) tt = r[1];
        self.errs = 0;
        if (!self.up) { self.up = true; self.cb.onStatus && self.cb.onStatus('up'); }
        for (var i = 0; i < msgs.length; i++) {
          var m = msgs[i];
          if (m && typeof m === 'object') { try { self.cb.onMsg(ch, m); } catch (e) {} }
        }
        if (first) { first = false; return setTimeout(run, 60); }
        run();
      }).catch(function () {
        if (self.closed) return;
        self.errs++;
        if (self.errs >= 2 && self.up) { self.up = false; self.cb.onStatus && self.cb.onStatus('down'); }
        else if (self.errs === 2 && !self.up) { self.cb.onStatus && self.cb.onStatus('fail'); }
        setTimeout(run, Math.min(8000, 400 * self.errs));
      });
    })();
  };
  PnBus.prototype.pub = function (ch, obj) {
    if (this.closed) return;
    jsonp('https://ps.pndsn.com/publish/demo/demo/0/' + ch + '/__CB__/' +
      encodeURIComponent(JSON.stringify(obj)), 9000).catch(function () {});
  };
  PnBus.prototype.close = function () { this.closed = true; this.up = false; };

  /* ─────────────────── 전송로 2: MQTT over WebSocket ─────────────────── */
  function mqStr(s) {
    var b = new TextEncoder().encode(s);
    return [(b.length >> 8) & 255, b.length & 255].concat(Array.prototype.slice.call(b));
  }
  function mqVarint(n) {
    var out = [];
    do { var d = n % 128; n = Math.floor(n / 128); if (n > 0) d |= 128; out.push(d); } while (n > 0);
    return out;
  }
  function MqBus(url, subTopics, cb) {
    this.name = url.replace(/^wss:\/\//, '').split(':')[0];
    this.url = url;
    this.topics = subTopics.slice();
    this.cb = cb;
    this.closed = false;
    this.up = false;
    this.ws = null;
    this.backoff = 800;
    this.lastRecv = 0;
    this.queue = [];
  }
  MqBus.prototype.open = function () {
    var self = this;
    this.closed = false;
    this.connect();
    this.pingT = setInterval(function () {
      if (!self.ws || self.ws.readyState !== 1) return;
      if (now() - self.lastRecv > 70000) { try { self.ws.close(); } catch (e) {} return; }
      try { self.ws.send(new Uint8Array([0xc0, 0x00])); } catch (e) {}
    }, 25000);
  };
  MqBus.prototype.connect = function () {
    var self = this;
    if (this.closed) return;
    var ws;
    try { ws = new WebSocket(this.url, 'mqtt'); } catch (e) { return this.retry(); }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    var connackT = setTimeout(function () {
      if (!self.up) { try { ws.close(); } catch (e) {} }
    }, 8000);    ws.onopen = function () {
      var cid = 'gb' + uid(10);
      var vh = [0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, 0x04, 0x02, 0x00, 0x3c];
      var pl = mqStr(cid);
      var rest = vh.concat(pl);
      ws.send(new Uint8Array([0x10].concat(mqVarint(rest.length), rest)));
    };
    ws.onmessage = function (ev) {
      self.lastRecv = now();
      var b = new Uint8Array(ev.data);
      var i = 0;
      while (i < b.length) {
        var type = b[i] >> 4;
        var mult = 1, len = 0, d;
        i++;
        do { d = b[i++]; len += (d & 127) * mult; mult *= 128; } while (d & 128);
        var body = b.subarray(i, i + len); i += len;
        if (type === 2) { // CONNACK
          clearTimeout(connackT);
          if (body[1] === 0) {
            self.up = true; self.everUp = true; self.backoff = 800;
            if (self.cb.onStatus) self.cb.onStatus('up');
            self.subscribeAll();
            var q = self.queue; self.queue = [];
            q.forEach(function (p) { try { self.ws.send(p); } catch (e) {} });
          } else { try { ws.close(); } catch (e) {} }
        } else if (type === 3) { // PUBLISH
          var tl = (body[0] << 8) | body[1];
          var topic = new TextDecoder().decode(body.subarray(2, 2 + tl));
          var payload = new TextDecoder().decode(body.subarray(2 + tl));
          if (payload) {
            var obj = null;
            try { obj = JSON.parse(payload); } catch (e) {}
            if (obj) { try { self.cb.onMsg(topic, obj); } catch (e) {} }
          }
        }
      }
    };
    ws.onclose = function () {
      clearTimeout(connackT);
      if (self.up) { if (self.cb.onStatus) self.cb.onStatus('down'); }
      else if (!self.everUp && self.cb.onStatus) self.cb.onStatus('fail');
      self.up = false;
      self.retry();
    };
    ws.onerror = function () {};
  };
  MqBus.prototype.retry = function () {
    var self = this;
    if (this.closed) return;
    this.backoff = Math.min(15000, Math.round(this.backoff * 1.6));
    setTimeout(function () { self.connect(); }, this.backoff);
  };
  MqBus.prototype.subscribeAll = function () {
    var self = this;
    this.topics.forEach(function (t) {
      var rest = [0x00, 0x01].concat(mqStr(t), [0x00]);
      try { self.ws.send(new Uint8Array([0x82].concat(mqVarint(rest.length), rest))); } catch (e) {}
    });
  };
  MqBus.prototype.pub = function (ch, obj, retain) {
    var payload = new TextEncoder().encode(JSON.stringify(obj));
    var rest = mqStr(ch).concat(Array.prototype.slice.call(payload));
    var pkt = new Uint8Array([retain ? 0x31 : 0x30].concat(mqVarint(rest.length), rest));
    if (this.ws && this.ws.readyState === 1 && this.up) {
      try { this.ws.send(pkt); } catch (e) { this.queue.push(pkt); }
    } else if (this.queue.length < 40) { this.queue.push(pkt); }
  };
  MqBus.prototype.close = function () {
    this.closed = true; this.up = false;
    clearInterval(this.pingT);
    try { this.ws && this.ws.close(); } catch (e) {}
  };

  /* ────────────────────────── DISC 채점 ────────────────────────── */
  function discScore(ans) {
    var sum = { D: 0, I: 0, S: 0, C: 0 };
    GD.disc.items.forEach(function (it, i) {
      var v = ans && ans[i] ? ans[i] : 3;
      if (it.r) v = 6 - v;
      sum[it.s] += v;
    });
    var sc = {};
    ['D', 'I', 'S', 'C'].forEach(function (k) { sc[k] = Math.round((sum[k] - 7) / 28 * 100); });
    var order = ['D', 'I', 'S', 'C'].slice().sort(function (a, b) { return sc[b] - sc[a]; });
    var type = order[0];
    if (sc[order[0]] - sc[order[1]] <= 8) type = order[0] + order[1];
    return { sc: sc, type: type, order: order, sum: sum };
  }

  /* ══════════════════════════ 참가자 ══════════════════════════ */
  function Player() {
    var self = this;
    var qs = {};
    try { new URLSearchParams(location.search).forEach(function (v, k) { qs[k] = v; }); } catch (e) {}
    this.simMode = !!qs.sim;
    this.simAuto = qs.auto === '1';
    this.simBus = qs.bus || '';
    this.local = LS.get('gb.player', null) || { pid: 'p' + uid(8), name: '', team: '', ans: {}, disc: null, st: '' };
    if (!this.local.pid) this.local.pid = 'p' + uid(8);
    if (!this.local.ans) this.local.ans = {};
    if (this.simMode) {
      this.local = { pid: qs.sim, name: qs.name || qs.sim, team: qs.team || '1', ans: {}, disc: null, st: '' };
      this.joined = true;
    } else {
      this.joined = !!this.local.joined;
    }
    this.state = null;
    this.hip = 0;
    this.bus = null;
    this.candIdx = 0;
    this.lastState = 0;
    this.startedAt = now();
    this.confirmed = false;
    this.correct = {};       // qidx -> 'O'/'X' (정답 공개된 것만)
    this.qStart = 0;
    this.curQ = -1;
    this.discIdx = 0;
    this.draft = (this.local.disc ? this.local.disc.slice() : []);
    this.netTxt = '';
    this.save();
    this.buildBuses();
    setInterval(function () { self.watchdog(); }, 2000);
    setInterval(function () { self.syncTick(); }, 12000);
    setInterval(function () { if (self.view() === 'quiz') self.tickTimer(); }, 200);
    window.addEventListener('hashchange', function () {});
    document.addEventListener('click', function (e) {
      var b = e.target.closest('[data-act]');
      if (b) self.act(b.getAttribute('data-act'), b);
    });
    document.addEventListener('input', function (e) {
      if (e.target && e.target.id === 'pname') self.local.name = e.target.value.slice(0, 12);
    });
    this.render();
  }

  Player.prototype.save = function () { if (!this.simMode) LS.set('gb.player', this.local); };

  Player.prototype.buildBuses = function () {
    var self = this;
    var pnOnly = !this.simMode ? false : (this.simBus !== 'mqtt');
    this.cands = [];
    if (pnOnly) this.cands.push(function (cb) { return new PnBus([CH_S], cb); });
    var urls = MQ_URLS.slice(0, 3);
    if (this.simBus === 'hivemq') urls = [MQ_URLS[0]];
    if (this.simBus === 'emqx') urls = [MQ_URLS[1]];
    if (this.simBus === 'dash') urls = [MQ_URLS[2]];
    urls.forEach(function (u) { self.cands.push(function (cb) { return new MqBus(u, [CH_S], cb); }); });
    this.startBus(0);
  };

  Player.prototype.startBus = function (i) {
    var self = this;
    if (this.bus) { try { this.bus.close(); } catch (e) {} }
    this.candIdx = i % this.cands.length;
    this.confirmed = false;
    this.startedAt = now();
    var cb = {
      onMsg: function (ch, obj) { if (ch === CH_S) self.onState(obj); },
      onStatus: function (s) {
        if (s === 'down' && self.confirmed) { self.confirmed = false; self.startedAt = now(); }
        if (s === 'fail' && !self.confirmed) { setTimeout(function () { if (!self.confirmed) self.startBus(self.candIdx + 1); }, 250); }
      }
    };
    this.bus = this.cands[this.candIdx](cb);
    this.busName = this.bus.name;
    this.bus.open();
    this.net();
    setTimeout(function () {   // 연결 직후 입장/동기화 밀어주기
      if (self.bus === null) return;
      self.pubJoin(); self.pubSync();
    }, 900);
  };

  Player.prototype.watchdog = function () {
    if (!this.bus) return;
    var t = now();
    if (this.confirmed) {
      if (t - this.lastState > SILENCE_MS) { this.confirmed = false; this.startBus(this.candIdx + 1); }
    } else if (t - this.startedAt > CONFIRM_MS) {
      this.startBus(this.candIdx + 1);
    }
    this.net();
  };

  Player.prototype.net = function () {
    var t = '연결 중… (' + (this.busName || '') + ')';
    var cls = '';
    if (this.confirmed) { t = '연결됨 · ' + (this.busName || ''); cls = 'up'; }
    else if (now() - this.lastState < 30000 && this.lastState) { t = '연결 확인 중…'; }
    if (t !== this.netTxt || cls !== this.netCls) { this.netTxt = t; this.netCls = cls; setNet(cls, t); }
  };

  Player.prototype.pub = function (obj) { if (this.bus && this.bus.pub) this.bus.pub(CH_A, obj); };
  Player.prototype.pubJoin = function () {
    if (!this.joined || !this.local.name) return;
    this.pub({ k: 'j', p: this.local.pid, n: this.local.name, t: this.local.team });
  };
  Player.prototype.pubSync = function () {
    if (!this.joined || !this.local.name) return;
    this.pub({ k: 'y', p: this.local.pid, n: this.local.name, t: this.local.team, a: this.local.ans, d: this.local.disc });
  };
  Player.prototype.syncTick = function () {
    if (!this.joined || !this.local.name) return;
    this.pubJoin(); this.pubSync();
  };

  Player.prototype.onState = function (s) {
    var first = !this.confirmed;
    this.lastState = now();
    this.confirmed = true;
    this.state = s;
    if (s.q && s.q.rev && s.q.c) this.correct[s.q.i] = s.q.c;
    if (s.ra) { for (var rk in s.ra) { if (s.ra[rk]) this.correct[rk] = s.ra[rk]; } }
    if (s.st && s.st !== this.local.st) {   // 새 세션 → 내 기록도 초기화
      this.local.st = s.st; this.local.ans = {}; this.local.disc = null;
      this.draft = []; this.discIdx = 0; this.correct = {}; this.curQ = -1; this.save();
    }
    if (s.ht && s.ht !== this.seenHt) { this.seenHt = s.ht; this.pubSync(); }
    if (s.q && s.q.open && !s.q.rev && s.q.i !== this.curQ) { this.curQ = s.q.i; this.qStart = now(); }
    if (s.q && s.q.rev && s.q.i !== this.curQ) { this.curQ = s.q.i; this.qStart = 0; }
    this.render();
    if (first) { this.pubJoin(); }
    this.simStep();
  };

  Player.prototype.view = function () {
    if (!this.joined || !this.local.name) return 'join';
    var s = this.state;
    if (!s) return 'connecting';
    if (s.ph === 'quiz' && s.q) return 'quiz';
    if (s.ph === 'disc') return (this.local.disc ? 'discdone' : 'disc');
    if (s.ph === 'end') return 'end';
    return 'wait';
  };

  Player.prototype.tickTimer = function () {
    var s = this.state; if (!s || !s.q) return;
    var bar = $('#tbar'), sec = $('#tsec');
    if (!bar) return;
    var left = 0;
    if (s.q.dur) {
      var el2 = (now() - this.qStart) / 1000;
      left = Math.max(0, s.q.dur - el2);
      bar.style.width = (left / s.q.dur * 100).toFixed(1) + '%';
      if (sec) sec.textContent = Math.ceil(left) + '초';
      if (left <= 0) { bar.style.width = '0%'; if (sec) sec.textContent = '시간 종료'; }
    }
  };

  Player.prototype.myScore = function () {
    var n = 0, t = 0;
    var self = this;
    Object.keys(this.correct).forEach(function (i) {
      t++;
      if (self.local.ans[i] === self.correct[i]) n++;
    });
    return { got: n, total: t };
  };

  Player.prototype.act = function (a, btn) {
    var self = this;
    if (a === 'team') {
      this.local.team = btn.getAttribute('data-team'); this.save();
      document.querySelectorAll('.teams button').forEach(function (b) {
        b.classList.toggle('on', b.getAttribute('data-team') === self.local.team);
      });
      return;
    }
    if (a === 'join') {
      var nm = ($('#pname') && $('#pname').value || '').trim();
      if (!nm) { alert('이름을 입력해 주세요.'); return; }
      if (!this.local.team) { alert('조를 선택해 주세요.'); return; }
      this.local.name = nm.slice(0, 12); this.local.joined = true; this.joined = true; this.save();
      this.pubJoin(); this.pubSync();
      setTimeout(function () { self.pubJoin(); }, 1200);
      this.render();
      return;
    }
    if (a === 'rejoin') {
      this.joined = false; this.local.joined = false; this.save(); this.render(); return;
    }
    if (a === 'answer') { this.submitAnswer(btn.getAttribute('data-v')); return; }
    if (a === 'dscale') {
      var v2 = parseInt(btn.getAttribute('data-v'), 10);
      this.draft[this.discIdx] = v2;
      setTimeout(function () {
        if (self.discIdx < GD.disc.items.length - 1) self.discIdx++;
        self.render();
      }, 140);
      this.render();
      return;
    }
    if (a === 'dprev') { if (this.discIdx > 0) { this.discIdx--; this.render(); } return; }
    if (a === 'dsubmit') { this.submitDisc(false); return; }
    if (a === 'dredo') { this.local.disc = null; this.save(); this.draft = []; this.discIdx = 0; this.render(); return; }
  };

  Player.prototype.submitAnswer = function (v) {
    var s = this.state;
    if (!s || !s.q) return;
    var qi = s.q.i;
    if (this.local.ans[qi]) return;
    if (s.q.dur && this.qStart && (now() - this.qStart) / 1000 > s.q.dur + 3) return;
    this.local.ans[qi] = v; this.save();
    this.pub({ k: 'a', p: this.local.pid, q: qi, v: v });
    var self = this;
    setTimeout(function () { self.pub({ k: 'a', p: self.local.pid, q: qi, v: v }); }, 1500);
    setTimeout(function () { self.pub({ k: 'a', p: self.local.pid, q: qi, v: v }); }, 4000);
    this.render();
  };

  Player.prototype.simStep = function () {
    if (!this.simMode || !this.simAuto) return;
    var v = this.view();
    if (v === 'quiz') {
      var q = this.state.q;
      if (q && !q.rev && !this.local.ans[q.i] && !this._simT) {
        this._simT = setTimeout(function () { this._simT = 0; this.submitAnswer(Math.random() < 0.72 ? 'O' : 'X'); }.bind(this), 250 + Math.random() * 500);
      }
      if (!q || q.rev) { this._simT = 0; }
    } else if (v === 'disc' && !this.local.disc && !this._simD) {
      this._simD = setTimeout(function () { this._simD = 0; this.submitDisc(true); }.bind(this), 300 + Math.random() * 600);
    }
  };

  Player.prototype.submitDisc = function (auto) {
    if (auto) {
      this.draft = GD.disc.items.map(function () { return 1 + Math.floor(Math.random() * 5); });
    }
    var n = this.draft.filter(function (x) { return x; }).length;
    if (n < GD.disc.items.length) { if (!auto) alert('아직 답하지 않은 문항이 ' + (GD.disc.items.length - n) + '개 있습니다.'); return; }
    this.local.disc = this.draft.slice(); this.save();
    this.pub({ k: 'd', p: this.local.pid, a: this.local.disc });
    var self = this;
    setTimeout(function () { self.pub({ k: 'd', p: self.local.pid, a: self.local.disc }); }, 1500);
    setTimeout(function () { self.pub({ k: 'd', p: self.local.pid, a: self.local.disc }); }, 4500);
    this.render();
  };

  /* ── 참가자 화면 ── */
  Player.prototype.render = function () {
    var app = $('#app'); if (!app) return;
    var v = this.view();
    var h = '';
    if (v === 'join') h = this.htmlJoin();
    else if (v === 'connecting') h = this.htmlConnecting();
    else if (v === 'wait') h = this.htmlWait();
    else if (v === 'quiz') h = this.htmlQuiz();
    else if (v === 'disc') h = this.htmlDisc();
    else if (v === 'discdone') h = this.htmlDiscDone();
    else h = this.htmlEnd();
    if (app.__h !== h) { app.innerHTML = h; app.__h = h; }
    this.tickTimer();
  };

  Player.prototype.htmlJoin = function () {
    var t = this.local.team;
    var teams = '';
    for (var i = 1; i <= 6; i++) {
      teams += '<button data-act="team" data-team="' + i + '" class="' + (t == String(i) ? 'on' : '') + '">' + i + '조</button>';
    }
    return '' +
      '<div class="brand"><div class="bell">🔔</div><div>' +
      '<p style="margin:0 0 3px;font-size:12px;color:#8a6b00;font-weight:900;letter-spacing:-.01em">2026 차세대반도체 분야 연합캠프(5개대학)</p>' +
      '<h1>AI 골든벨 팀빌딩</h1>' +
      '<p>이름과 조를 입력하고 입장하세요</p></div></div>' +
      '<div class="card">' +
      '<div class="field"><label>이름</label><input id="pname" value="' + esc(this.local.name) + '" placeholder="예: 김민수" autocomplete="off" maxlength="12"></div>' +
      '<div class="field"><label>조 선택</label><div class="teams">' + teams + '</div></div>' +
      '<button class="btn gold" data-act="join" style="margin-top:8px">입장하기</button>' +
      '</div>';
  };

  Player.prototype.htmlConnecting = function () {
    return '<div class="card center" style="padding:40px 18px">' +
      '<div class="big" style="font-size:30px">연결 중…</div>' +
      '<p style="color:#6b7280;font-weight:700;margin-top:12px">진행자 화면이 열리면 바로 시작됩니다.<br>잠시만 기다려 주세요.</p>' +
      '<button class="btn ghost sm" data-act="join" style="margin-top:18px">다시 연결</button></div>';
  };

  Player.prototype.htmlWait = function () {
    var s = this.state || {};
    var n = (s.hi || []).length;
    var sc = this.myScore();
    return '<div class="card center" style="padding:32px 18px">' +
      '<div style="font-size:52px">🔔</div>' +
      '<h2 style="margin:10px 0 4px;font-size:24px">입장 완료</h2>' +
      '<p style="margin:0;color:#6b7280;font-weight:800">' + esc(this.local.name) + ' · ' + esc(this.local.team) + '조</p>' +
      (n ? '<p style="margin:14px 0 0;font-weight:800;color:#16213e">지금 ' + n + '명 입장</p>' : '') +
      (sc.total ? '<p class="scoreline">현재 점수 ' + sc.got + ' / ' + sc.total + '</p>' : '') +
      '<p style="margin-top:18px;color:#6b7280;font-weight:700">곧 시작합니다. 화면을 닫지 마세요.</p>' +
      '<button class="btn ghost sm" data-act="rejoin" style="margin-top:14px">이름·조 바꾸기</button>' +
      '</div>';
  };

  Player.prototype.htmlQuiz = function () {
    var s = this.state, q = s.q;
    var mine = this.local.ans[q.i];
    var locked = !!mine;
    var timedOut = q.dur && this.qStart && ((now() - this.qStart) / 1000 > q.dur);
    var h = '<div class="center">' +
      '<span class="qno">문제 ' + (q.i + 1) + ' / ' + (s.qt || 15) + '</span>' +
      '<div class="qtext">' + esc(q.t) + '</div>' +
      '<div class="timer"><i id="tbar" style="width:100%"></i></div><div class="tsec" id="tsec"></div>';
    if (!q.rev) {
      h += '<div class="ox">' +
        '<button class="o ' + (mine === 'O' ? 'on' : '') + '" data-act="answer" data-v="O" ' + (locked || timedOut ? 'disabled' : '') + '>O</button>' +
        '<button class="x ' + (mine === 'X' ? 'on' : '') + '" data-act="answer" data-v="X" ' + (locked || timedOut ? 'disabled' : '') + '>X</button>' +
        '</div>';
      h += locked ? '<div class="answered">✔︎ ' + mine + ' 로 제출했습니다. 정답 공개를 기다리세요.</div>'
        : (timedOut ? '<div class="answered" style="color:#e8590c">시간이 끝났습니다.</div>' : '');
    } else {
      var ok = mine && mine === q.c;
      h += '<div class="ox">' +
        '<button class="o ' + (q.c === 'O' ? 'on' : '') + '" disabled>O</button>' +
        '<button class="x ' + (q.c === 'X' ? 'on' : '') + '" disabled>X</button></div>';
      h += '<div class="banner ' + (ok ? 'good' : 'bad') + '">' +
        '<h3>' + (ok ? '정답입니다! 🎉' : (mine ? '아쉽습니다' : '응답 시간이 지났습니다')) + '</h3>' +
        '<p>정답은 <b>' + q.c + '</b>' + (mine ? ' · 내 답 ' + mine : '') + '</p>' +
        (q.note ? '<p style="margin-top:8px">' + esc(q.note) + '</p>' : '') + '</div>';
      var sc = this.myScore();
      h += '<div class="scoreline">누적 ' + sc.got + ' / ' + sc.total + '</div>';
    }
    return h + '</div>';
  };

  Player.prototype.htmlDisc = function () {
    var items = GD.disc.items, i = this.discIdx, it = items[i];
    var cur = this.draft[i];
    var scale = '';
    GD.disc.scale.forEach(function (s) {
      scale += '<button class="' + (cur === s.v ? 'on' : '') + '" data-act="dscale" data-v="' + s.v + '">' +
        '<b>' + s.v + '</b><span>' + s.label.replace('\n', ' ') + '</span></button>';
    });
    var answered = this.draft.filter(function (x) { return x; }).length;
    return '<div>' +
      '<div style="display:flex;justify-content:space-between;align-items:center;font-weight:800;font-size:13px;color:#6b7280;margin-bottom:6px">' +
      '<span>DISC 성격검사</span><span>' + (i + 1) + ' / ' + items.length + '</span></div>' +
      '<div class="prog"><i style="width:' + (answered / items.length * 100) + '%"></i></div>' +
      '<div class="item">' + esc(it.t) + '</div>' +
      '<div class="scale">' + scale + '</div>' +
      '<div class="row" style="margin-top:14px">' +
      '<button class="btn ghost sm" data-act="dprev" ' + (i === 0 ? 'disabled' : '') + '>이전</button>' +
      (answered === items.length
        ? '<button class="btn gold sm" data-act="dsubmit">제출하기</button>'
        : '<button class="btn sm" disabled>' + answered + ' / ' + items.length + ' 응답</button>') +
      '</div></div>';
  };

  Player.prototype.htmlDiscDone = function () {
    var r = discScore(this.local.disc);
    return this.htmlResult(r, '제출 완료');
  };

  Player.prototype.htmlEnd = function () {
    if (this.local.disc) return this.htmlResult(discScore(this.local.disc), '검사 완료');
    var sc = this.myScore();
    return '<div class="card center" style="padding:34px 18px">' +
      '<h2 style="margin:0 0 8px">수고하셨습니다</h2>' +
      '<p style="font-weight:800;color:#6b7280">' + esc(this.local.name) + ' · ' + esc(this.local.team) + '조</p>' +
      '<div class="big" style="margin-top:14px">' + sc.got + ' / ' + sc.total + '</div>' +
      '<p style="font-weight:700;color:#6b7280">퀴즈 정답 수</p></div>';
  };

  Player.prototype.htmlResult = function (r, title) {
    var self = this;
    var bars = '';
    ['D', 'I', 'S', 'C'].forEach(function (k) {
      bars += '<div class="dbar"><b>' + k + '</b><div class="track"><i style="width:' + r.sc[k] + '%"></i></div>' +
        '<span style="text-align:right">' + r.sc[k] + '</span></div>';
    });
    var style = GD.disc.styles[r.order[0]];
    return '<div class="center">' +
      '<p style="font-weight:800;color:#6b7280;margin:0 0 10px">' + title + ' · ' + esc(this.local.name) + '</p>' +
      '<div class="typebox"><div class="t">' + r.type + '</div><div class="s">' + style.name + '</div></div>' +
      '</div><div class="card">' + bars + '</div>' +
      '<div class="card" style="margin-top:12px"><p style="margin:0;font-size:15px;line-height:1.65">' + esc(style.desc) + '</p>' +
      '<p style="margin:10px 0 0;font-size:12.5px;color:#6b7280;font-weight:700">IPIP 공개 문항 기반 · 점수는 행동 경향을 설명하며 우열은 없습니다.</p></div>';
  };

  /* ══════════════════════════ 진행자 ══════════════════════════ */
  function Host() {
    var self = this;
    var saved = LS.get('gb.host', null);
    this.players = (saved && saved.players) || {};
    this.quiz = (saved && saved.quiz) || JSON.parse(JSON.stringify(GD.quiz));
    this.cur = (saved && typeof saved.cur === 'number') ? saved.cur : -1;
    this.rev = (saved && saved.rev) || false;
    this.phase = (saved && saved.phase) || 'wait';
    this.st = (saved && saved.st) || ('S' + uid(6));
    this.ht = 'H' + uid(6);
    this.v = 0;
    this.tab = 'run';
    this.editMode = false;
    this.lastPub = 0;
    var hq = {};
    try { new URLSearchParams(location.search).forEach(function (v, k) { hq[k] = v; }); } catch (e) {}
    this.rehearsal = hq.auto ? (parseInt(hq.auto, 10) || 5) : 0;
    this.revMap = (saved && saved.revMap) || {};
    this.buses = [];
    this.msgs = 0;
    this.saveT = 0;
    this.buildBuses();
    setInterval(function () { self.publishState(false); }, HB_MS);
    setInterval(function () { self.render(); }, 1000);
    document.addEventListener('click', function (e) {
      var b = e.target.closest('[data-act]');
      if (b) self.act(b.getAttribute('data-act'), b);
    });
    document.addEventListener('input', function (e) {
      var t = e.target;
      if (!t || !t.dataset || !t.dataset.qedit) return;
      var i = parseInt(t.dataset.qedit, 10);
      if (t.dataset.field === 't') self.quiz[i].t = t.value;
      if (t.dataset.field === 'n') self.quiz[i].n = t.value;
    });
    document.addEventListener('change', function (e) {
      var t = e.target;
      if (!t || !t.dataset || !t.dataset.qedit) return;
      var i = parseInt(t.dataset.qedit, 10);
      if (t.dataset.field === 'a') self.quiz[i].a = t.value;
      if (t.dataset.field === 'dur') self.quiz[i].dur = parseInt(t.value, 10) || 20;
      self.save();
    });
    this.publishState(true);
    setTimeout(function () { self.publishState(true); }, 1500);
    if (this.rehearsal) {
      var rb = document.getElementById('rehearsal');
      if (rb) rb.style.display = '';
      setInterval(function () {
        if (self.phase !== 'quiz') { self.cur = 0; self.rev = false; self.phase = 'quiz'; }
        else if (!self.rev) {
          self.rev = true;
          self.revMap = self.revMap || {}; self.revMap[self.cur] = self.quiz[self.cur].a;
        }
        else if (self.cur < self.quiz.length - 1) { self.cur++; self.rev = false; }
        else { self.phase = 'end'; }
        self.save(); self.publishState(true); self.render(true);
      }, this.rehearsal * 1000);
    }
  }

  Host.prototype.save = function () {
    var self = this;
    clearTimeout(this.saveT);
    this.saveT = setTimeout(function () {
      LS.set('gb.host', { players: self.players, quiz: self.quiz, cur: self.cur, rev: self.rev, phase: self.phase, st: self.st, revMap: self.revMap });
    }, 400);
  };

  Host.prototype.buildBuses = function () {
    var self = this;
    var cb = {
      onMsg: function (ch, obj) { if (ch === CH_A) self.onMsg(obj); },
      onStatus: function () { self.netbar(); }
    };
    this.buses.push(new PnBus([CH_A], cb));
    MQ_URLS.forEach(function (u) { self.buses.push(new MqBus(u, [CH_A], cb)); });
    this.buses.forEach(function (b) { b.open(); });
  };

  Host.prototype.netbar = function () {
    var up = this.buses.filter(function (b) { return b.up; }).map(function (b) { return b.name; });
    if (up.length) setNet('up', '전송로 ' + up.length + '개 연결됨 · ' + up.join(' / ') + ' · 수신 ' + this.msgs + '건');
    else setNet('down', '전송로 연결 중… (참가자 응답을 받을 수 없습니다)');
  };

  Host.prototype.stateObj = function () {
    this.v++;
    var q = null;
    if (this.phase === 'quiz' && this.cur >= 0 && this.quiz[this.cur]) {
      var c = this.quiz[this.cur];
      q = { i: this.cur, t: c.t, dur: c.dur || 20, open: !this.rev, rev: !!this.rev, qt: this.quiz.length };
      if (this.rev) { q.c = c.a; q.note = c.n || ''; }
    }
    return {
      v: this.v, st: this.st, ht: this.ht, ph: this.phase, q: q, ra: this.revMap || {},
      hi: Object.keys(this.players).slice(0, 80), n: now(), qt: this.quiz.length
    };
  };

  Host.prototype.publishState = function (force) {
    var t = now();
    if (!force && t - this.lastPub < 900) return;   // 입장/동기화 응답만 묶어서 보냄(상태 변화는 항상 즉시)
    this.lastPub = t;
    var s = this.stateObj();
    this.buses.forEach(function (b) { if (b.up) b.pub(CH_S, s, true); });
    this.netbar();
  };

  Host.prototype.onMsg = function (m) {
    if (!m || !m.k) return;
    this.msgs++;
    var p = m.p; if (!p) return;
    var pl = this.players[p];
    if (!pl && (m.k === 'j' || m.k === 'y' || m.k === 'a' || m.k === 'd')) {
      pl = this.players[p] = { name: '', team: '', ans: {}, disc: null, t0: now(), seen: now() };
    }
    if (!pl) return;
    pl.seen = now();
    if (m.n && typeof m.n === 'string') pl.name = m.n.slice(0, 12);
    if (m.t) pl.team = String(m.t).slice(0, 6);
    if (m.k === 'a' && typeof m.q === 'number') {
      if (!pl.ans[m.q] && (m.v === 'O' || m.v === 'X')) pl.ans[m.q] = m.v;
    }
    if (m.k === 'd' && Array.isArray(m.a) && m.a.length >= 28) {
      if (!pl.disc) pl.disc = m.a.slice(0, 28);
    }
    if (m.k === 'y') {
      if (m.a && typeof m.a === 'object') {
        Object.keys(m.a).forEach(function (k) {
          if (!pl.ans[k] && (m.a[k] === 'O' || m.a[k] === 'X')) pl.ans[k] = m.a[k];
        });
      }
      if (Array.isArray(m.d) && m.d.length >= 28 && !pl.disc) pl.disc = m.d.slice(0, 28);
    }
    this.save();
    if (m.k === 'j' || m.k === 'hello') this.publishState(false);
    else if (m.k === 'y') this.publishState(false);
  };

  Host.prototype.teamOf = function (pl) { return pl.team || '?'; };
  Host.prototype.teamList = function () {
    var t = {};
    Object.keys(this.players).forEach(function (pid) {
      var p = this.players[pid];
      var g = p.team || '?';
      if (!t[g]) t[g] = { team: g, n: 0, correct: 0, answered: 0 };
      t[g].n++;
      var c = 0;
      for (var i = 0; i < this.quiz.length; i++) if (p.ans[i] === this.quiz[i].a) c++;
      t[g].correct += c;
      t[g].answered += Object.keys(p.ans).length;
    }, this);
    var arr = Object.keys(t).map(function (k) { return t[k]; });
    arr.forEach(function (x) { x.avg = x.n ? x.correct / x.n : 0; });
    arr.sort(function (a, b) { return b.avg - a.avg || a.team.localeCompare(b.team); });
    return arr;
  };
  Host.prototype.qStats = function (i) {
    var q = this.quiz[i], o = 0, x = 0, c = 0;
    Object.keys(this.players).forEach(function (pid) {
      var a = this.players[pid].ans[i];
      if (a === 'O' || a === 'X') { if (a === 'O') o++; else x++; if (a === q.a) c++; }
    }, this);
    var n = o + x;
    return { o: o, x: x, n: n, c: c, rate: n ? Math.round(c / n * 100) : 0 };
  };

  Host.prototype.act = function (a, btn) {
    var self = this;
    if (a === 'tab') { this.tab = btn.getAttribute('data-tab'); this.render(true); return; }
    if (a === 'open') {
      var i = parseInt(btn.getAttribute('data-i'), 10);
      this.cur = i; this.rev = false; this.phase = 'quiz'; this.save(); this.publishState(true); this.render(true); return;
    }
    if (a === 'reveal') {
      this.rev = true; this.phase = 'quiz';
      this.revMap = this.revMap || {}; this.revMap[this.cur] = this.quiz[this.cur].a;
      this.save(); this.publishState(true); this.render(true); return;
    }
    if (a === 'next') {
      if (this.cur < this.quiz.length - 1) { this.cur++; this.rev = false; this.phase = 'quiz'; }
      else { this.phase = 'end'; }
      this.save(); this.publishState(true); this.render(true); return;
    }
    if (a === 'prev') {
      if (this.cur > 0) { this.cur--; this.rev = false; this.phase = 'quiz'; this.save(); this.publishState(true); this.render(true); }
      return;
    }
    if (a === 'close') { this.rev = true; this.save(); this.publishState(true); this.render(true); return; }
    if (a === 'phase') { this.phase = btn.getAttribute('data-ph'); this.save(); this.publishState(true); this.render(true); return; }
    if (a === 'disc') { this.phase = 'disc'; this.save(); this.publishState(true); this.render(true); return; }
    if (a === 'edit') { this.editMode = !this.editMode; this.render(true); return; }
    if (a === 'qadd') {
      this.quiz.push({ t: '새 문항', a: 'O', dur: 20, n: '' }); this.save(); this.render(true); return;
    }
    if (a === 'qdel') { var d = parseInt(btn.getAttribute('data-i'), 10); this.quiz.splice(d, 1); if (this.cur >= this.quiz.length) this.cur = this.quiz.length - 1; this.save(); this.render(true); return; }
    if (a === 'qup' || a === 'qdown') {
      var j = parseInt(btn.getAttribute('data-i'), 10);
      var k = a === 'qup' ? j - 1 : j + 1;
      if (k < 0 || k >= this.quiz.length) return;
      var tmp = this.quiz[j]; this.quiz[j] = this.quiz[k]; this.quiz[k] = tmp;
      this.save(); this.render(true); return;
    }
    if (a === 'pdel') {
      var pid = btn.getAttribute('data-p');
      if (confirm('이 참가자를 목록에서 지울까요? (이미 받은 응답도 함께 사라집니다)')) {
        delete this.players[pid]; this.save(); this.publishState(true); this.render(true);
      }
      return;
    }
    if (a === 'csv') { this.download('csv'); return; }
    if (a === 'json') { this.download('json'); return; }
    if (a === 'reset') {
      if (!confirm('응답을 모두 지우고 새 세션을 시작할까요? 참가자는 다시 입장해야 합니다.')) return;
      this.players = {}; this.st = 'S' + uid(6); this.cur = -1; this.rev = false; this.phase = 'wait';
      this.save(); LS.set('gb.host', { players: {}, quiz: this.quiz, cur: -1, rev: false, phase: 'wait', st: this.st });
      this.publishState(true); this.render(true); return;
    }
    if (a === 'resetq') {
      if (!confirm('문제 목록을 원본(15문항)으로 되돌릴까요?')) return;
      this.quiz = JSON.parse(JSON.stringify(GD.quiz)); this.save(); this.render(true); return;
    }
    if (a === 'bigqr') { this.showBigQr(); return; }
  };

  Host.prototype.download = function (kind) {
    var rows = [], pids = Object.keys(this.players);
    var teamArr = this.teamList();
    var stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '');
    if (kind === 'csv') {
      var line = ['이름', '조', '총정답'];
      for (var i = 0; i < this.quiz.length; i++) line.push('Q' + (i + 1) + '_응답', 'Q' + (i + 1) + '_정답여부');
      line.push('D', 'I', 'S', 'C', 'DISC유형');
      rows.push(line.join(','));
      pids.forEach(function (pid) {
        var p = this.players[pid], c = 0;
        var out = [p.name || '', p.team || ''];
        var cells = [];
        for (var i = 0; i < this.quiz.length; i++) {
          var a = p.ans[i] || '';
          if (a && a === this.quiz[i].a) c++;
          cells.push(a, a ? (a === this.quiz[i].a ? 'O' : 'X') : '');
        }
        out.push(String(c));
        var ds = p.disc ? discScore(p.disc) : null;
        var r = out.concat(cells, ds ? [ds.sc.D, ds.sc.I, ds.sc.S, ds.sc.C, ds.type] : ['', '', '', '', '']);
        rows.push(r.map(function (v) { return '"' + String(v).replace(/"/g, '""') + '"'; }).join(','));
      }, this);
      this.blob(rows.join('\r\n'), 'text/csv;charset=utf-8', 'aigoldenbell_' + stamp + '.csv');
    } else {
      var data = {
        event: '2026 차세대반도체 분야 연합캠프(5개대학) · AI 골든벨', exportedAt: new Date().toISOString(), session: this.st,
        teams: teamArr, quiz: this.quiz,
        players: pids.map(function (pid) {
          var p = this.players[pid], c = 0;
          for (var i = 0; i < this.quiz.length; i++) if (p.ans[i] === this.quiz[i].a) c++;
          var ds = p.disc ? discScore(p.disc) : null;
          return {
            name: p.name, team: p.team, correct: c, answers: p.ans,
            discRaw: p.disc, disc: ds ? { D: ds.sc.D, I: ds.sc.I, S: ds.sc.S, C: ds.sc.C, type: ds.type } : null
          };
        }, this)
      };
      this.blob(JSON.stringify(data, null, 2), 'application/json', 'aigoldenbell_' + stamp + '.json');
    }
  };

  Host.prototype.blob = function (text, type, name) {
    var b = new Blob(['\ufeff' + text], { type: type });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(b); a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  };

  Host.prototype.showBigQr = function () {
    var w = window.open('', '_blank');
    if (!w) { alert('팝업이 막혔습니다. QR 이미지 파일을 띄워 주세요.'); return; }
    var url = location.origin + location.pathname.replace(/host\.html$/, '');
    w.document.write('<html><head><meta charset="utf-8"><title>참가자 QR</title>' +
      '<style>body{font-family:sans-serif;text-align:center;padding:30px;background:#fff}img{width:min(80vw,80vh)}' +
      'h1{font-size:26px}code{font-size:18px}</style></head><body>' +
      '<h1>2026 차세대반도체 분야 연합캠프(5개대학)</h1>' +
      '<h2 style="font-size:20px;margin:0 0 12px">AI 골든벨 · 참가자 입장</h2><img src="qr.png" alt="QR">' +
      '<p><code>' + url + '</code></p></body></html>');
  };

  /* ── 진행자 화면 ── */
  Host.prototype.render = function (force) {
    var el = $('#hostbody'); if (!el) return;
    this.netbar();
    var tabs = [['run', '진행'], ['people', '참가자'], ['disc', 'DISC 결과'], ['data', '데이터']];
    var th = tabs.map(function (t) {
      return '<button data-act="tab" data-tab="' + t[0] + '" class="' + (this.tab === t[0] ? 'on' : '') + '">' + t[1] + '</button>';
    }, this).join('');
    var body = '';
    if (this.tab === 'run') body = this.htmlRun();
    else if (this.tab === 'people') body = this.htmlPeople();
    else if (this.tab === 'disc') body = this.htmlDiscTab();
    else body = this.htmlData();
    var h = '<div class="tabs">' + th + '</div><div class="tabbody">' + body + '</div>';
    if (force || el.__h !== h) { el.innerHTML = h; el.__h = h; }
  };

  Host.prototype.htmlRun = function () {
    var nP = Object.keys(this.players).length;
    var i = this.cur, q = i >= 0 ? this.quiz[i] : null;
    var st = q ? this.qStats(i) : null;
    var teams = this.teamList();
    var h = '';
    h += '<div class="kpi">' +
      '<div class="box"><div class="n">' + nP + '</div><div class="l">입장 인원</div></div>' +
      '<div class="box"><div class="n">' + (i >= 0 ? (i + 1) + '/' + this.quiz.length : '-' + '/' + this.quiz.length) + '</div><div class="l">문제 진행</div></div>' +
      '<div class="box"><div class="n">' + (st ? st.n : 0) + '</div><div class="l">현재 문제 응답</div></div>' +
      '<div class="box"><div class="n">' + (st ? st.rate + '%' : '-') + '</div><div class="l">정답률</div></div>' +
      '</div>';

    var phName = { wait: '대기', quiz: '퀴즈 진행', disc: 'DISC', end: '종료' }[this.phase] || this.phase;
    h += '<div class="card" style="margin-bottom:14px"><div style="display:flex;gap:10px;align-items:center;margin-bottom:10px">' +
      '<span class="pill ' + (this.phase === 'quiz' ? 'g' : 'y') + '">현재 단계: ' + phName + '</span>' +
      (this.phase !== 'quiz' && q ? '<span class="mini">지금 참가자 화면에는 이 문제가 떠 있지 않습니다. 다시 띄우려면 [문제 열기]를 누르세요.</span>' : '') +
      '</div>';
    if (!q) {
      h += '<p class="hint" style="margin:0">문제를 고르고 [문제 열기]를 누르면 참가자 화면에 문제가 뜹니다.</p>';
    } else {
      h += '<div style="display:flex;gap:10px;align-items:center;margin-bottom:6px">' +
        '<span class="pill">문제 ' + (i + 1) + '</span>' +
        (this.rev ? '<span class="pill g">정답 공개 · ' + q.a + '</span>' : '<span class="pill y">응답 받는 중</span>') +
        '<span class="pill">' + (q.dur || 20) + '초</span></div>' +
        '<div class="host-q">' + esc(q.t) + '</div>';
      if (q.n) h += '<p class="hint" style="margin:0 0 10px">해설: ' + esc(q.n) + '</p>';
      h += '<div class="bars">' +
        '<div class="barbox o"><div class="lab">O</div><div class="val">' + st.o + '</div></div>' +
        '<div class="barbox x"><div class="lab">X</div><div class="val">' + st.x + '</div></div></div>';
    }
    h += '<div class="row" style="margin-top:14px">' +
      '<button class="btn gold" data-act="reveal" ' + (q && !this.rev && this.phase === 'quiz' ? '' : 'disabled') + '>정답 공개</button>' +
      '<button class="btn" data-act="next">' + (i >= this.quiz.length - 1 ? '퀴즈 종료' : '다음 문제 →') + '</button>' +
      '<button class="btn ghost" data-act="prev" ' + (i > 0 ? '' : 'disabled') + '>← 이전</button>' +
      '</div></div>';

    h += '<div class="card" style="margin-bottom:14px"><div style="display:flex;justify-content:space-between;align-items:center">' +
      '<b>조별 순위 (1인 평균 정답)</b>' +
      '<span class="mini">인원 차이 보정 = 합계 ÷ 조 인원</span></div>';
    if (!teams.length) h += '<p class="hint">아직 입장한 참가자가 없습니다.</p>';
    teams.forEach(function (t, k) {
      var w = teams[0].avg ? (t.avg / teams[0].avg * 100) : 0;
      h += '<div class="teamrank ' + (k === 0 && t.avg > 0 ? 'first' : '') + '">' +
        '<span class="tn">' + esc(t.team) + '조</span>' +
        '<span class="tb"><i style="width:' + w.toFixed(1) + '%"></i></span>' +
        '<span class="tv">' + t.avg.toFixed(2) + ' <span class="dim">(' + t.n + '명)</span></span></div>';
    });
    h += '</div>';

    h += '<div class="card"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">' +
      '<b>문제 목록</b><span><button class="btn ghost sm" style="display:inline-block;padding:6px 12px" data-act="edit">' +
      (this.editMode ? '편집 닫기' : '문항 편집') + '</button></span></div>';
    h += '<div class="qlist">';
    this.quiz.forEach(function (qq, k) {
      var s = this.qStats(k);
      h += '<div class="qitem ' + (k === this.cur ? 'cur' : '') + '">' +
        '<span class="idx">' + (k + 1) + '</span>' +
        '<span class="txt">' + esc(qq.t) + '</span>' +
        '<span class="st">' + (qq.a === 'O' ? '<span class="o-mark">O</span>' : '<span class="x-mark">X</span>') +
        ' · ' + s.n + '명 · ' + (s.n ? s.rate + '%' : '-') + '</span>' +
        '<button class="btn sm" style="flex:none;padding:6px 12px" data-act="open" data-i="' + k + '">열기</button></div>';
    }, this);
    h += '</div></div>';

    if (this.editMode) h += this.htmlEditor();
    return h;
  };

  Host.prototype.htmlEditor = function () {
    var h = '<div class="card" style="margin-top:14px"><b>문항 편집</b>' +
      '<p class="hint" style="margin:6px 0 10px">진행 중에 순서를 바꾸면 참가자가 보는 문제 번호가 달라집니다. 행사 전에 정리해 두세요. ' +
      '[초기화]를 누르면 원본 15문항으로 돌아갑니다.</p><div class="editor">';
    this.quiz.forEach(function (q, i) {
      h += '<div class="E">' +
        '<span class="idx">' + (i + 1) + '</span>' +
        '<input type="text" data-qedit="' + i + '" data-field="t" value="' + esc(q.t) + '">' +
        '<select data-qedit="' + i + '" data-field="a"><option value="O"' + (q.a === 'O' ? ' selected' : '') + '>O</option>' +
        '<option value="X"' + (q.a === 'X' ? ' selected' : '') + '>X</option></select>' +
        '<button class="x" data-act="qdel" data-i="' + i + '">✕</button>' +
        '</div>';
    }, this);
    h += '</div><div class="row" style="margin-top:10px">' +
      '<button class="btn gold sm" data-act="qadd">+ 문항 추가</button>' +
      '<button class="btn ghost sm" data-act="resetq">초기화(원본 15문항)</button></div></div>';
    return h;
  };

  Host.prototype.htmlPeople = function () {
    var self = this;
    var pids = Object.keys(this.players);
    var teams = this.teamList();
    var url = location.origin + location.pathname.replace(/host\.html$/, '');
    var h = '<div class="row" style="margin-bottom:16px;align-items:flex-start">' +
      '<div class="card" style="flex:0 0 220px;text-align:center">' +
      '<div class="qrwrap"><img src="qr.png" alt="참가자 QR" style="width:190px"></div>' +
      '<p class="mini" style="margin:8px 0 0">' + esc(url) + '</p>' +
      '<button class="btn ghost sm" style="margin-top:8px" data-act="bigqr">QR 크게 보기</button></div>' +
      '<div class="card" style="flex:1 1 420px"><b>전송로</b>' +
      this.buses.map(function (b) {
        var u = b.up;
        return '<div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid #22345c">' +
          '<span>' + esc(b.name) + '</span><span class="pill ' + (u ? 'g' : '') + '">' + (u ? '연결' : '대기') + '</span></div>';
      }).join('') +
      '<p class="hint" style="margin:10px 0 0">참가자는 위 전송로 중 되는 것 하나로 붙고, 진행자는 모두에 동시에 붙어 응답을 모읍니다.</p>' +
      '</div></div>';

    h += '<div class="card"><b>참가자 ' + pids.length + '명</b>' +
      '<table><tr><th>이름</th><th>조</th><th class="num">응답</th><th class="num">정답</th><th>최근</th><th></th></tr>';
    pids.sort(function (a, b) {
      var A = self.players[a], B = self.players[b];
      return String(A.team).localeCompare(String(B.team)) || String(A.name).localeCompare(String(B.name));
    });
    pids.forEach(function (pid) {
      var p = this.players[pid], c = 0;
      for (var i = 0; i < self.quiz.length; i++) if (p.ans[i] === self.quiz[i].a) c++;
      var ago = Math.round((now() - (p.seen || p.t0)) / 1000);
      h += '<tr><td>' + esc(p.name || '(이름 없음)') + '</td><td>' + esc(p.team || '-') + '</td>' +
        '<td class="num">' + Object.keys(p.ans).length + '</td><td class="num">' + c + '</td>' +
        '<td class="dim">' + (ago < 90 ? '방금' : ago < 3600 ? Math.round(ago / 60) + '분 전' : '-') + '</td>' +
        '<td><button class="btn danger sm" style="padding:4px 8px;font-size:12px" data-act="pdel" data-p="' + esc(pid) + '">삭제</button></td></tr>';
    }, this);
    h += '</table></div>';
    return h;
  };

  Host.prototype.htmlDiscTab = function () {
    var self = this;
    var pids = Object.keys(this.players).filter(function (p) { return self.players[p].disc; });
    var done = pids.length, all = Object.keys(this.players).length;
    var h = '<div class="kpi">' +
      '<div class="box"><div class="n">' + done + ' / ' + all + '</div><div class="l">DISC 제출</div></div>' +
      '<div class="box"><div class="n">' + (this.phase === 'disc' ? '진행 중' : '대기') + '</div><div class="l">현재 단계</div></div>' +
      '<div class="box"><div class="n" style="font-size:20px">' + (this.phase !== 'disc' ? '' : '') +
      '<button class="btn gold sm" data-act="disc">DISC 응답 시작</button></div><div class="l">참가자 화면 전환</div></div>' +
      '</div>';

    var byTeam = {};
    var rows = '';
    pids.sort(function (a, b) { return String(self.players[a].team).localeCompare(String(self.players[b].team)); });
    pids.forEach(function (pid) {
      var p = this.players[pid], r = discScore(p.disc);
      var g = p.team || '?';
      (byTeam[g] = byTeam[g] || {})[r.type] = ((byTeam[g] || {})[r.type] || 0) + 1;
      rows += '<tr><td>' + esc(p.name) + '</td><td>' + esc(p.team) + '</td>' +
        ['D', 'I', 'S', 'C'].map(function (k) { return '<td class="num">' + r.sc[k] + '</td>'; }).join('') +
        '<td><b>' + r.type + '</b> <span class="dim">' + GD.disc.styles[r.order[0]].name + '</span></td></tr>';
    }, this);

    h += '<div class="card" style="margin-bottom:14px"><b>개인 결과</b>' +
      (pids.length ? '<table><tr><th>이름</th><th>조</th><th class="num">D</th><th class="num">I</th><th class="num">S</th><th class="num">C</th><th>유형</th></tr>' + rows + '</table>'
        : '<p class="hint">아직 제출한 참가자가 없습니다.</p>') + '</div>';

    h += '<div class="card"><b>조별 요약</b>' +
      '<table><tr><th>조</th><th>유형 분포</th></tr>';
    Object.keys(byTeam).sort().forEach(function (g) {
      var dist = Object.keys(byTeam[g]).map(function (k) { return k + ' ' + byTeam[g][k]; }).join(' · ');
      h += '<tr><td>' + esc(g) + '조</td><td>' + esc(dist) + '</td></tr>';
    });
    h += '</table><p class="hint" style="margin:10px 0 0">조별 그림 활동에서 "누가 먼저 그리기 시작하는가 / 의견을 어떻게 모으는가"를 이 표와 붙여 이야기하면 좋습니다.</p></div>';
    return h;
  };

  Host.prototype.htmlData = function () {
    var nP = Object.keys(this.players).length;
    return '<div class="card" style="margin-bottom:14px">' +
      '<b>행사 데이터</b>' +
      '<p class="hint" style="margin:8px 0 14px">세션 ' + esc(this.st) + ' · 참가자 ' + nP + '명 · 이 브라우저에 자동 저장됩니다. ' +
      '행사 중간과 끝날 때 한 번씩 내려받아 두세요.</p>' +
      '<div class="row"><button class="btn gold" data-act="csv">CSV 내려받기</button>' +
      '<button class="btn" data-act="json">JSON 내려받기</button></div></div>' +
      '<div class="card">' +
      '<b>단계 직접 바꾸기</b><p class="hint" style="margin:6px 0 12px">문제 없이 화면만 전환할 때 씁니다.</p>' +
      '<div class="row">' +
      '<button class="btn ghost sm" data-act="phase" data-ph="wait">대기 화면</button>' +
      '<button class="btn ghost sm" data-act="phase" data-ph="quiz">퀴즈</button>' +
      '<button class="btn ghost sm" data-act="disc">DISC</button>' +
      '<button class="btn ghost sm" data-act="phase" data-ph="end">종료</button></div></div>' +
      '<div class="card" style="margin-top:14px">' +
      '<b>새 세션</b><p class="hint" style="margin:6px 0 12px">응답을 모두 지우고 처음부터 시작합니다. 내려받기를 먼저 하세요.</p>' +
      '<button class="btn danger" data-act="reset">응답 전체 초기화</button></div>';
  };

  /* ────────────────────────── 시작 ────────────────────────── */
  window.GB_NET = { PnBus: PnBus, MqBus: MqBus, CH_S: CH_S, CH_A: CH_A, MQ_URLS: MQ_URLS, discScore: discScore };
  var role = document.body.getAttribute('data-role');
  if (role === 'host') { window.GB_HOST = new Host(); }
  else { window.GB_PLAYER = new Player(); }
})();

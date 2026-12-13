/* ══════════════════════════════════════════════════════════════
 * AI 골든벨 v2 — 공통 코어
 *  · 전송로: MQTT over WebSocket 공개 브로커 3곳 + PubNub 공개 demo 키(HTTPS 443)
 *           같은 메시지를 모든 전송로에 동시에 보내고, 받을 때 중복을 걸러냅니다.
 *  · 상태: 진행자(host)가 유일한 원본. 1~2초마다 전체 상태를 방송합니다.
 *  · 효과음: Web Audio 합성(긴장음·오답음·정답 차임) + CC0 박수 소리 파일
 * ══════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var GB = window.GB = window.GB || {};

  /* 현장 점검용: 화면에 뜬 스크립트 오류를 모아 둡니다 (관리자 확인용) */
  window.__gbErr = window.__gbErr || [];
  window.addEventListener('error', function (e) {
    try { window.__gbErr.push(String(e.message) + ' @' + (e.filename || '').split('/').pop() + ':' + e.lineno); } catch (x) {}
  });

  /* ── 설정 ───────────────────────────────────────────────── */
  GB.PIN = '1221';                    // 진행자 모드 입장 핀 (바꾸려면 이 값만 수정)
  GB.MAXP = 33;                       // 전체 인원 (표시용)
  GB.VER = 'v2.0';

  /* ── 유틸 ───────────────────────────────────────────────── */
  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function rnd(n) {
    var s = '', a = 'abcdefghjkmnpqrstuvwxyz23456789';
    for (var i = 0; i < (n || 8); i++) s += a[Math.floor(Math.random() * a.length)];
    return s;
  }
  function now() { return Date.now(); }
  function qsv() {
    var o = {};
    try { new URLSearchParams(location.search).forEach(function (v, k) { o[k] = v; }); } catch (e) {}
    return o;
  }
  var LS = {
    get: function (k, d) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
    del: function (k) { try { localStorage.removeItem(k); } catch (e) {} }
  };
  GB.$ = $; GB.$$ = $$; GB.esc = esc; GB.rnd = rnd; GB.now = now; GB.LS = LS; GB.qsv = qsv;
  GB.ROOM = (function () {
    var r = (qsv().room || 'main').toLowerCase().replace(/[^a-z0-9_-]/g, '');
    return r || 'main';
  })();
  GB.ROLE = (document.body && document.body.getAttribute('data-role')) || '';

  /* ── JSONP (PubNub 전송로용) ────────────────────────────── */
  function jsonp(url, timeout) {
    return new Promise(function (resolve, reject) {
      var cb = 'gbcb' + rnd(10), scr = document.createElement('script'), done = false;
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

  /* ── 전송로 1: PubNub 공개 demo 키 (HTTPS 443, JSONP) ───── */
  function PnBus(subChans, onMsg, onStatus) {
    this.name = 'pubnub';
    this.subs = subChans.slice();
    this.onMsg = onMsg;
    this.onStatus = onStatus || function () {};
    this.closed = false;
    this.up = false;
    this.errs = 0;
  }
  PnBus.prototype.open = function () {
    var self = this;
    this.subs.forEach(function (ch) { self.loop(ch); });
  };
  PnBus.prototype.loop = function (ch) {
    var self = this, tt = '0';
    (function run() {
      if (self.closed) return;
      var t0 = now();
      jsonp('https://ps.pndsn.com/subscribe/demo/' + ch + '/__CB__/' + tt, 60000).then(function (r) {
        if (self.closed) return;
        var msgs = (r && r[0]) || [];
        if (r && r[1]) tt = r[1];
        var wasUp = self.up;
        self.errs = 0; self.up = true;
        if (!wasUp) self.onStatus();
        for (var i = 0; i < msgs.length; i++) {
          var m = msgs[i];
          if (m && typeof m === 'object') { try { self.onMsg(ch, m); } catch (e) {} }
        }
        // 서버가 곧바로 빈 응답을 돌려주면 촘촘한 재요청이 되므로 간격을 둔다
        setTimeout(run, (now() - t0) < 450 ? 500 : 0);
      }).catch(function () {
        if (self.closed) return;
        self.errs++;
        if (self.up) { self.up = false; self.onStatus(); }
        setTimeout(run, Math.min(6000, 600 * Math.max(1, self.errs)));
      });
    })();
  };
  PnBus.prototype.pub = function (ch, obj) {
    if (this.closed) return;
    jsonp('https://ps.pndsn.com/publish/demo/demo/0/' + ch + '/__CB__/' +
      encodeURIComponent(JSON.stringify(obj)), 8000).catch(function () {});
  };
  PnBus.prototype.close = function () { this.closed = true; this.up = false; };

  /* ── 전송로 2: MQTT over WebSocket 공개 브로커 ──────────── */
  function mqStr(s) {
    var b = new TextEncoder().encode(s);
    return [(b.length >> 8) & 255, b.length & 255].concat(Array.prototype.slice.call(b));
  }
  function mqVarint(n) {
    var out = [];
    do { var d = n % 128; n = Math.floor(n / 128); if (n > 0) d |= 128; out.push(d); } while (n > 0);
    return out;
  }
  function MqBus(url, topics, onMsg, onStatus) {
    this.name = url.replace(/^wss:\/\//, '').split(':')[0].replace(/\/.*$/, '');
    this.url = url;
    this.topics = topics.slice();
    this.onMsg = onMsg;
    this.onStatus = onStatus || function () {};
    this.closed = false; this.up = false; this.everUp = false;
    this.ws = null; this.backoff = 700; this.lastRecv = 0; this.queue = [];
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
    var connackT = setTimeout(function () { if (!self.up) { try { ws.close(); } catch (e) {} } }, 9000);
    ws.onopen = function () {
      var cid = 'gb' + rnd(11);
      var vh = [0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, 0x04, 0x02, 0x00, 0x3c];
      var rest = vh.concat(mqStr(cid));
      try { ws.send(new Uint8Array([0x10].concat(mqVarint(rest.length), rest))); } catch (e) {}
    };
    ws.onmessage = function (ev) {
      self.lastRecv = now();
      var b = new Uint8Array(ev.data), i = 0;
      while (i < b.length) {
        var type = b[i] >> 4, mult = 1, len = 0, d;
        i++;
        do { d = b[i++]; len += (d & 127) * mult; mult *= 128; } while (d & 128);
        var body = b.subarray(i, i + len); i += len;
        if (type === 2) {                       // CONNACK
          clearTimeout(connackT);
          if (body[1] === 0) {
            self.up = true; self.everUp = true; self.backoff = 700;
            self.onStatus();
            self.subscribeAll();
            var q = self.queue; self.queue = [];
            q.forEach(function (p) { try { self.ws.send(p); } catch (e) {} });
          } else { try { ws.close(); } catch (e) {} }
        } else if (type === 3) {                // PUBLISH
          var tl = (body[0] << 8) | body[1];
          var topic = new TextDecoder().decode(body.subarray(2, 2 + tl));
          var payload = new TextDecoder().decode(body.subarray(2 + tl));
          if (payload) {
            var obj = null;
            try { obj = JSON.parse(payload); } catch (e) {}
            if (obj) { try { self.onMsg(topic, obj); } catch (e) {} }
          }
        }
      }
    };
    ws.onclose = function () {
      clearTimeout(connackT);
      if (self.up) { self.up = false; self.onStatus(); }
      self.retry();
    };
    ws.onerror = function () {};
  };
  MqBus.prototype.retry = function () {
    var self = this;
    if (this.closed) return;
    this.backoff = Math.min(15000, Math.round(this.backoff * 1.6));
    setTimeout(function () { if (!self.closed) self.connect(); }, this.backoff);
  };
  MqBus.prototype.subscribeAll = function () {
    var self = this;
    this.topics.forEach(function (t) {
      var rest = [0x00, 0x01].concat(mqStr(t), [0x00]);
      try { self.ws.send(new Uint8Array([0x82].concat(mqVarint(rest.length), rest))); } catch (e) {}
    });
  };
  MqBus.prototype.pub = function (ch, obj) {
    var payload = new TextEncoder().encode(JSON.stringify(obj));
    var rest = mqStr(ch).concat(Array.prototype.slice.call(payload));
    var pkt = new Uint8Array([0x30].concat(mqVarint(rest.length), rest));
    if (this.ws && this.ws.readyState === 1 && this.up) {
      try { this.ws.send(pkt); } catch (e) { if (this.queue.length < 40) this.queue.push(pkt); }
    } else if (this.queue.length < 40) { this.queue.push(pkt); }
  };
  MqBus.prototype.close = function () {
    this.closed = true; this.up = false;
    clearInterval(this.pingT);
    try { this.ws && this.ws.close(); } catch (e) {}
  };

  /* ── Net: 진행자 ↔ 참가자 메시지 버스 ───────────────────── */
  var MQ_URLS = [
    'wss://broker.emqx.io:8084/mqtt',
    'wss://broker.hivemq.com:8884/mqtt',
    'wss://mqtt-dashboard.com:8884/mqtt'
  ];

  GB.Net = function (opts) {
    var self = this;
    this.role = opts.role;                       // 'host' | 'player' | 'stage'
    this.id = 'c' + rnd(8);
    this.seq = 0;
    this.seen = {}; this.seenQ = [];
    this.onS = opts.onS || function () {};       // 진행자 → 나
    this.onA = opts.onA || function () {};       // 참가자 → 진행자
    this.onStatus = opts.onStatus || function () {};
    this.mq = [];
    var room = GB.ROOM;
    var pubKind = this.role === 'host' ? 's' : 'a';
    var subKind = this.role === 'host' ? 'a' : 's';
    this.tPub = 'gbv2/' + room + '/' + pubKind;
    var tSub = 'gbv2/' + room + '/' + subKind;
    this.pPub = 'gbv2-' + room + '-' + pubKind;
    var pSub = 'gbv2-' + room + '-' + subKind;
    function status() { self.onStatus(self); }
    function handler(topic, obj) { self._recv(obj); }

    MQ_URLS.forEach(function (u) {
      var b = new MqBus(u, [tSub], handler, status);
      self.mq.push(b);
      b.open();
    });
    this.pn = new PnBus([pSub], handler, status);
    this.pn.open();
  };
  GB.Net.prototype._recv = function (m) {
    if (!m || !m.i || m.s === this.id) return;
    if (this.seen[m.i]) return;
    this.seen[m.i] = 1;
    this.seenQ.push(m.i);
    if (this.seenQ.length > 400) { delete this.seen[this.seenQ.shift()]; }
    if (m.k === 's') { try { this.onS(m.d, m.s); } catch (e) {} }
    else if (m.k === 'a') { try { this.onA(m.d, m.s); } catch (e) {} }
  };
  GB.Net.prototype.send = function (d, opts) {
    opts = opts || {};
    var useMq = opts.mq !== false, usePn = opts.pn !== false;
    var m = { i: this.id + '-' + (++this.seq), s: this.id, k: this.role === 'host' ? 's' : 'a', d: d };
    if (useMq) {
      for (var i = 0; i < this.mq.length; i++) this.mq[i].pub(this.tPub, m);
    }
    if (usePn) this.pn.pub(this.pPub, m);
    return m.i;
  };
  /* 전송로별로 나눠 보내기 (하트비트 절약용) */
  GB.Net.prototype.sendMq = function (d) { return this.send(d, { pn: false }); };
  GB.Net.prototype.sendPn = function (d) { return this.send(d, { mq: false }); };
  GB.Net.prototype.mqUpCount = function () {
    var n = 0;
    for (var i = 0; i < this.mq.length; i++) if (this.mq[i].up) n++;
    return n;
  };
  GB.Net.prototype.health = function () {
    return { mq: this.mqUpCount(), mqTotal: this.mq.length, pn: !!this.pn.up };
  };

  /* ── 효과음 ─────────────────────────────────────────────── */
  var Snd = GB.Snd = (function () {
    var ctx = null, master = null, appl = null, muted = false;

    function init() {
      if (ctx) return;
      try {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        ctx = new AC();
        master = ctx.createGain();
        master.gain.value = 0.85;
        master.connect(ctx.destination);
      } catch (e) { ctx = null; }
    }
    function unlock() {
      init();
      if (ctx && ctx.state === 'suspended') { ctx.resume(); }
      if (!appl) {
        try {
          appl = new Audio('assets/applause.mp3');
          appl.preload = 'auto';
          appl.volume = 0.62;
        } catch (e) {}
      }
    }
    function osc(freq, at, dur, type, peak, glideTo) {
      if (!ctx || muted) return;
      var t = ctx.currentTime + at;
      var o = ctx.createOscillator(), g = ctx.createGain();
      o.type = type || 'sine';
      o.frequency.setValueAtTime(freq, t);
      if (glideTo) o.frequency.exponentialRampToValueAtTime(glideTo, t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(peak, t + Math.min(0.04, dur / 3));
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(master);
      o.start(t); o.stop(t + dur + 0.05);
    }

    return {
      unlock: function () { muted = false; unlock(); },
      setMuted: function (m) { muted = !!m; },
      isMuted: function () { return muted; },
      ready: function () { return !!ctx; },
      /* 문제 제시 — 짧은 긴장음 (낮은 드론 + 살짝 올라가는 소리) */
      tension: function () {
        init(); if (!ctx || muted) return;
        var t = ctx.currentTime;
        var o1 = ctx.createOscillator(), g1 = ctx.createGain(), lp = ctx.createBiquadFilter();
        lp.type = 'lowpass'; lp.frequency.value = 700;
        o1.type = 'sawtooth'; o1.frequency.setValueAtTime(96, t);
        o1.frequency.linearRampToValueAtTime(128, t + 1.5);
        g1.gain.setValueAtTime(0.0001, t);
        g1.gain.exponentialRampToValueAtTime(0.055, t + 0.25);
        g1.gain.exponentialRampToValueAtTime(0.0001, t + 1.7);
        o1.connect(lp); lp.connect(g1); g1.connect(master);
        o1.start(t); o1.stop(t + 1.8);
        osc(330, 0.0, 0.45, 'triangle', 0.05, 520);
        osc(66, 0.05, 1.4, 'sine', 0.06);
      },
      /* 정답 공개 — 밝은 차임 + 박수 */
      reveal: function () {
        init(); if (!ctx || muted) return;
        [880, 1108.73, 1318.51, 1760].forEach(function (f, i) {
          osc(f, 0.03 + i * 0.085, 0.55, 'triangle', 0.13);
        });
        osc(3520, 0.03, 0.35, 'sine', 0.05);
        if (appl) { try { appl.currentTime = 0; appl.play().catch(function () {}); } catch (e) {} }
      },
      /* 오답 — 짧게 내려가는 두 음 */
      wrong: function () {
        init(); if (!ctx || muted) return;
        osc(300, 0, 0.16, 'square', 0.06, 240);
        osc(200, 0.15, 0.26, 'square', 0.055, 150);
      },
      /* 학생 정답 */
      ding: function () {
        init(); if (!ctx || muted) return;
        osc(1318.5, 0, 0.16, 'triangle', 0.1);
        osc(1760, 0.09, 0.24, 'triangle', 0.09);
      },
      /* 중간 집계 열기 */
      swoosh: function () {
        init(); if (!ctx || muted) return;
        osc(523.25, 0, 0.18, 'sine', 0.07, 880);
        osc(783.99, 0.1, 0.22, 'sine', 0.06, 1174);
      },
      stop: function () { if (appl) { try { appl.pause(); appl.currentTime = 0; } catch (e) {} } }
    };
  })();

  /* ── 공통 헬퍼 ──────────────────────────────────────────── */
  GB.teamName = function (id) {
    var list = window.GB_TEAMS || [];
    for (var i = 0; i < list.length; i++) if (String(list[i].id) === String(id)) return list[i].name;
    return id + '조';
  };
  GB.Q = function (i) { return (window.GBQ || [])[i] || null; };
  GB.QN = function () { return (window.GBQ || []).length; };
  GB.netBadge = function (h) {
    if (!h) return { cls: 'bad', txt: '연결 안 됨' };
    if (h.mq > 0) return { cls: 'ok', txt: '실시간 연결됨' + (h.mq < h.mqTotal ? ' (' + h.mq + '/' + h.mqTotal + ')' : '') };
    if (h.pn) return { cls: 'slow', txt: '연결됨 (느린 경로)' };
    return { cls: 'bad', txt: '연결 대기 중' };
  };
})();

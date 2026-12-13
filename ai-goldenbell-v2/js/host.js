/* AI 골든벨 v2 — 진행자(관리자) 화면 */
(function () {
  'use strict';
  var GB = window.GB, $ = GB.$, esc = GB.esc, QN = GB.QN;
  var RKEY = 'gbv2.host.' + GB.ROOM;

  var H = GB.LS.get(RKEY, null);
  if (!H || !H.ps) H = { sid: 's' + GB.rnd(6), ph: 'lobby', qi: -1, ov: null, ps: {}, born: GB.now() };
  if (typeof H.qi !== 'number') H.qi = -1;
  if (!H.ps) H.ps = {};

  var pubTimer = null, renderTimer = null, lastSent = 0;

  var net = new GB.Net({
    role: 'host',
    onA: onA,
    onStatus: function () { paintBar(); }
  });

  /* ── 수신 ─────────────────────────────────────────────── */
  function onA(d) {
    if (!d) return;
    if (d.t === 'hello') {
      var p = H.ps[d.p.pid];
      if (!p) { p = H.ps[d.p.pid] = { n: d.p.n, t: d.p.t, a: {}, ls: 0 }; }
      p.n = d.p.n; p.t = d.p.t;
      p.ls = GB.now();
      if (!p.first) p.first = GB.now();
      save(); pub(true); render();
    } else if (d.t === 'ans') {
      var q = H.ps[d.pid];
      if (!q && d.nm) { q = H.ps[d.pid] = { n: d.nm, t: d.tm, a: {}, ls: 0 }; }   // 진행자 화면이 새로 켜져 명단을 잃어도 응답으로 복구
      if (!q) return;
      if (d.qi !== H.qi) return;               // 지난 문제 응답은 버림
      if (d.v !== 'O' && d.v !== 'X') return;
      q.a[d.qi] = d.v;
      q.ls = GB.now();
      save(); pub(true); render();
    } else if (d.t === 'ping') {
      var r = H.ps[d.pid];
      if (r) { r.ls = GB.now(); }
      else if (d.nm) { H.ps[d.pid] = { n: d.nm, t: d.tm, a: {}, ls: GB.now() }; save(); pub(true); render(); }
      else { render(); }
    } else if (d.t === 'cmd' && d.c === 'board-off') {
      if (H.ov === 'board') { H.ov = null; save(); pub(); render(); }
    }
  }

  /* ── 송신 ─────────────────────────────────────────────── */
  function payload() {
    var ps = [], n = 0;
    for (var pid in H.ps) {
      var p = H.ps[pid]; n++;
      ps.push([pid, p.n, p.t, p.a[H.qi] || '', scoreOf(p), (GB.now() - p.ls) < 45000 ? 1 : 0]);
    }
    ps.sort(function (a, b) { return String(a[1]).localeCompare(String(b[1]), 'ko'); });
    var q = GB.Q(H.qi);
    return {
      t: 'state', sid: H.sid, ph: H.ph, ov: H.ov, qi: H.qi, qn: QN(),
      qt: q ? q.q : '', a: (H.ph === 'reveal' || H.ph === 'end') ? (q ? q.a : null) : null,
      n: n, maxp: GB.MAXP, ts: GB.now(), ps: ps
    };
  }
  function sendNow() {
    var d = payload();
    net.send(d);
    lastSent = GB.now();
  }
  function pub(delay) {
    if (delay) { if (!pubTimer) pubTimer = setTimeout(function () { pubTimer = null; sendNow(); }, 220); return; }
    sendNow();
  }
  setInterval(function () {
    var d = payload();
    if (net.mqUpCount() > 0) net.sendMq(d); else net.send(d);
  }, 2000);
  setInterval(function () { sendNow(); }, 10000);   // PubNub 쪽 동기화 보강

  /* ── 점수 ─────────────────────────────────────────────── */
  function scoreOf(p) {
    var upTo = (H.ph === 'reveal' || H.ph === 'end') ? H.qi : H.qi - 1, n = 0;
    for (var i = 0; i <= upTo; i++) {
      var q = GB.Q(i);
      if (q && p.a[i] === q.a) n++;
    }
    return n;
  }
  function teamStats() {
    var list = (window.GB_TEAMS || []).map(function (t) { return { id: t.id, name: t.name, sc: 0, n: 0, on: 0, ans: 0 }; });
    for (var pid in H.ps) {
      var p = H.ps[pid], row = null;
      for (var i = 0; i < list.length; i++) if (String(list[i].id) === String(p.t)) row = list[i];
      if (!row) continue;
      row.n++; row.sc += scoreOf(p);
      if ((GB.now() - p.ls) < 45000) row.on++;
      if (p.a[H.qi]) row.ans++;
    }
    list.sort(function (a, b) { return b.sc - a.sc || a.id - b.id; });
    return list;
  }
  function answerStats() {
    var o = [], x = [], miss = [], ok = [], no = [];
    var total = 0;
    for (var pid in H.ps) {
      var p = H.ps[pid]; total++;
      var a = p.a[H.qi];
      if (a === 'O') o.push(p); else if (a === 'X') x.push(p); else miss.push(p);
      if (H.ph === 'reveal' || H.ph === 'end') {
        var q = GB.Q(H.qi);
        if (q && a === q.a) ok.push(p); else no.push(p);
      }
    }
    return { o: o, x: x, miss: miss, ok: ok, no: no, total: total };
  }

  /* ── 조작 ─────────────────────────────────────────────── */
  var hist = [];
  function snap() { hist.push({ ph: H.ph, qi: H.qi, ov: H.ov }); if (hist.length > 6) hist.shift(); }

  function next() {
    if (H.ph === 'end') {
      if (!confirm('처음부터 다시 시작할까요?\n(참가자 명단과 응답이 모두 지워집니다)')) return;
      var keep = H.ps;
      H = { sid: 's' + GB.rnd(6), ph: 'lobby', qi: -1, ov: null, ps: {}, born: GB.now() };
      save(); pub(); render(); return;
    }
    snap();
    if (H.ph === 'lobby') { H.qi = 0; H.ph = 'q'; }
    else if (H.qi + 1 >= QN()) { H.ph = 'end'; }
    else { H.qi++; H.ph = 'q'; }
    H.ov = null;
    save(); pub(); render();
  }
  function reveal() {
    if (H.ph !== 'q') return;
    snap();
    H.ph = 'reveal';
    save(); pub(); render();
  }
  function board() {
    H.ov = (H.ov === 'board') ? null : 'board';
    save(); pub(); render();
  }
  function save() { GB.LS.set(RKEY, H); }

  /* ── 화면 ─────────────────────────────────────────────── */
  function paintBar() {
    var h = net.health(), b = GB.netBadge(h);
    var phName = { lobby: '대기', q: '문제 진행', reveal: '정답 공개', end: '종료' }[H.ph] || H.ph;
    var ps = payload();
    $('#bar').innerHTML =
      '<div class="t">AI 골든벨 <span class="v">진행자</span></div>' +
      '<span class="chip ' + b.cls + '"><span class="dot"></span>' + b.txt + '</span>' +
      '<span class="chip">참가자 <b style="color:#fff">' + ps.n + '</b> / ' + GB.MAXP + '</span>' +
      '<span class="chip">' + (H.qi >= 0 ? ('Q' + (H.qi + 1) + ' / ' + QN()) : ('0 / ' + QN())) + '</span>' +
      '<span class="phasepill ' + (H.ov === 'board' ? 'board' : H.ph) + '">' + (H.ov === 'board' ? '집계 화면' : phName) + '</span>';
  }

  function render() {
    if (renderTimer) return;
    renderTimer = setTimeout(function () { renderTimer = null; draw(); }, 180);
  }

  function draw() {
    paintBar();
    var q = GB.Q(H.qi), s = answerStats(), ts = teamStats();
    var shown = H.ph !== 'lobby' && H.ph !== 'end';

    /* 문제 카드 */
    var qh = '<div class="card__h"><h3>' + (shown ? 'Q' + (H.qi + 1) + ' / ' + QN() : '문제') + '</h3>' +
      (shown && H.ph === 'q' ? '<span class="chip slow">응답 받는 중</span>' : '') +
      (shown && H.ph === 'reveal' ? '<span class="chip ok">정답 공개됨</span>' : '') + '</div>';
    if (!shown) {
      qh += '<div class="hq" style="color:#9fb0d2;font-size:17px">' + (H.ph === 'end' ? '골든벨이 끝났습니다. 집계 화면에서 최종 순위를 볼 수 있어요.' : '참가자를 기다리는 중입니다. 「1번 문제 시작」을 누르면 첫 문제가 발표 화면에 뜹니다.') + '</div>';
    } else {
      qh += '<div class="hq">' + esc(q ? q.q : '') + '</div>';
      qh += '<div class="ansbadge ' + (q && q.a === 'O' ? 'o' : 'x') + '">정답 <b>' + esc(q ? q.a : '') + '</b></div>';
      if (H.ph === 'reveal' && q && q.note) qh += '<p class="note">' + esc(q.note) + '</p>';
    }
    $('#qcard').innerHTML = qh;

    /* 응답 현황 */
    var lh = '<div class="card__h"><h3>응답 현황</h3><span class="chip">O ' + s.o.length + ' · X ' + s.x.length + '</span></div>';
    lh += '<div class="kpis">' +
      '<div class="kpi o"><div class="n">' + s.o.length + '</div><div class="l">O 선택</div></div>' +
      '<div class="kpi x"><div class="n">' + s.x.length + '</div><div class="l">X 선택</div></div>' +
      '<div class="kpi miss"><div class="n">' + s.miss.length + '</div><div class="l">미응답</div></div>' +
      '<div class="kpi sum"><div class="n">' + s.total + '</div><div class="l">참가자</div></div>' +
      '</div>';
    if (shown && s.miss.length) {
      lh += '<div class="sectitle" style="margin:14px 0 0">아직 안 누른 사람 ' + s.miss.length + '명</div><div class="names">' +
        s.miss.map(function (p) {
          var off = (GB.now() - p.ls) > 45000;
          return '<span class="nm miss' + (off ? ' off' : '') + '">' + esc(p.n) + (off ? ' (연결 끊김)' : '') + '</span>';
        }).join('') + '</div>';
    }
    if (shown && H.ph === 'reveal') {
      lh += '<div class="sectitle" style="margin:14px 0 0">정답자 ' + s.ok.length + '명</div><div class="names">' +
        (s.ok.map(function (p) { return '<span class="nm o">' + esc(p.n) + '</span>'; }).join('') || '<span class="nm">없음</span>') + '</div>';
      lh += '<div class="sectitle" style="margin:14px 0 0">오답 ' + s.no.length + '명 <span style="font-weight:700;letter-spacing:0">(미응답 포함)</span></div><div class="names">' +
        (s.no.map(function (p) {
          var off = (GB.now() - p.ls) > 45000;
          return '<span class="nm x' + (off ? ' off' : '') + '">' + esc(p.n) + (p.a[H.qi] ? '' : ' · 미응답') + '</span>';
        }).join('') || '<span class="nm">없음</span>') + '</div>';
    }
    if (!shown) lh += '<div class="hintline">문제를 시작하면 누가 눌렀고 누가 아직인지 실시간으로 보입니다.</div>';
    $('#livecard').innerHTML = lh;

    /* 조별 점수 */
    var top = ts.length ? ts[0].sc : 0;
    var maxSc = Math.max(1, top);
    var th = '<div class="card__h"><h3>조별 점수 (누적 정답 수)</h3>' +
      (ts.length && top > 0 ? '<span class="chip slow">1위 ' + esc(ts[0].name) + ' ' + ts[0].sc + '점</span>' : '') + '</div>';
    th += ts.map(function (t, i) {
      return '<div class="trow' + (i === 0 && t.sc > 0 ? ' first' : '') + '">' +
        '<div class="tn">' + esc(t.name) + '</div>' +
        '<div class="tb"><i style="width:' + Math.round(t.sc / maxSc * 100) + '%"></i></div>' +
        '<div class="tv">' + t.sc + '점 <span style="color:#8d9fbf;font-weight:700;font-size:11px">(' + t.n + '명)</span></div>' +
        '</div>';
    }).join('');
    th += '<div class="hintline">동점이면 조 번호 순으로 표시됩니다. 이번 문제 정답은 정답 공개 순간부터 합산됩니다.</div>';
    $('#teamcard').innerHTML = th;

    /* 참가자 목록 */
    var rows = [];
    for (var pid in H.ps) {
      var p = H.ps[pid];
      rows.push({ pid: pid, p: p, sc: scoreOf(p), a: p.a[H.qi] || '', off: (GB.now() - p.ls) > 45000 });
    }
    rows.sort(function (a, b) { return b.sc - a.sc || String(a.p.n).localeCompare(String(b.p.n), 'ko'); });
    var nameCount = {}, dupPair = 0;
    rows.forEach(function (r) { nameCount[r.p.n] = (nameCount[r.p.n] || 0) + 1; });
    for (var nk in nameCount) if (nameCount[nk] > 1) dupPair++;
    var ph2 = '<div class="card__h"><h3>참가자 ' + rows.length + '명</h3>' +
      (dupPair ? '<span class="chip bad">동명이인 ' + dupPair + '쌍 · 조 확인</span>' : '') +
      '<span class="chip">' + (H.ph === 'reveal' ? '이번 문제 결과 포함' : '앞 문제까지 점수') + '</span></div>';
    ph2 += rows.map(function (r) {
      var mark = r.a === 'O' ? '<div class="pa o">O</div>' : r.a === 'X' ? '<div class="pa x">X</div>' : '<div class="pa none">–</div>';
      return '<div class="prow' + (r.off ? ' off' : '') + '" style="' + (r.off ? 'opacity:.5' : '') + '">' +
        '<div class="pt">' + esc(GB.teamName(r.p.t)) + '</div>' +
        '<div class="pn">' + esc(r.p.n) + '</div>' + mark +
        '<div class="ps">' + r.sc + '점</div></div>';    }).join('') || '<div class="hintline">아직 입장한 참가자가 없습니다.</div>';
    $('#playerscard').innerHTML = ph2;

    /* 입장 안내 */
    /* 입장 주소: 기본은 깔끔한 주소, 점검용 room 이 있을 때만 붙입니다 */
    var joinUrl = location.origin + location.pathname.replace(/host\.html$/, '') +
      (GB.ROOM && GB.ROOM !== 'main' ? '?room=' + encodeURIComponent(GB.ROOM) : '');
    $('#joincard').innerHTML = '<div class="card__h"><h3>참가자 입장</h3></div>' +
      '<div class="center"><div class="qrbox"><img src="assets/qr-join.png" alt="참가자 입장 QR"></div></div>' +
      '<div class="linkbox" style="margin-top:12px">' + esc(joinUrl) + '</div>' +
      '<div class="hintline">학생은 QR을 찍거나 주소로 들어와 이름과 조를 고르면 됩니다.</div>';

    /* 액션 버튼 */
    var bRev = $('#btnReveal'), bNext = $('#btnNext'), bBrd = $('#btnBoard');
    bRev.disabled = H.ph !== 'q';
    bRev.innerHTML = (H.ph === 'reveal' ? '정답 공개됨' : '정답 공개') +
      '<small>' + (H.ph === 'q' ? '정답을 크게 띄웁니다' : H.ph === 'reveal' ? '이미 공개했습니다' : '문제 중에만') + '</small>';
    bNext.innerHTML = (H.ph === 'lobby' ? '1번 문제 시작' : H.ph === 'end' ? '처음부터' : (H.qi + 1 >= QN() ? '결과 보기' : '다음 문제')) +
      '<small>' + (H.ph === 'lobby' ? '발표 화면에 문제를 띄웁니다' : H.ph === 'end' ? '새 세션으로 초기화' : (H.qi + 1 >= QN() ? '최종 순위를 띄웁니다' : 'Q' + (H.qi + 2) + '로')) + '</small>';
    bBrd.className = 'btn board' + (H.ov === 'board' ? ' on' : '');
    bBrd.innerHTML = (H.ov === 'board' ? '집계 닫기' : '중간 집계') +
      '<small>' + (H.ov === 'board' ? '문제 화면으로 돌아갑니다' : '최고 득점자·조 순위') + '</small>';
  }

  /* ── 이벤트 ───────────────────────────────────────────── */
  $('#btnReveal').addEventListener('click', reveal);
  $('#btnNext').addEventListener('click', next);
  $('#btnBoard').addEventListener('click', board);
  $('#openStage').addEventListener('click', function () {
    GB.Snd.unlock();
    window.open('stage.html' + location.search, 'gbstage');
  });
  $('#undo').addEventListener('click', function () {
    var p = hist.pop();
    if (!p) return;
    if (!confirm('직전 화면으로 되돌릴까요?\n(정답 공개를 취소하거나 앞 문제로 돌아갑니다)')) { hist.push(p); return; }
    H.ph = p.ph; H.qi = p.qi; H.ov = p.ov;
    save(); pub(); render();
  });
  $('#resetAll').addEventListener('click', function () {
    if (!confirm('전체 초기화할까요?\n참가자 명단과 모든 응답·점수가 지워집니다.')) return;
    H = { sid: 's' + GB.rnd(6), ph: 'lobby', qi: -1, ov: null, ps: {}, born: GB.now() };
    save(); pub(); render();
  });
  document.addEventListener('keydown', function (e) {
    if (e.target && /input|textarea/i.test(e.target.tagName)) return;
    if (e.key === 'r' || e.key === 'R') reveal();
    if (e.key === 'n' || e.key === 'N') next();
    if (e.key === 'b' || e.key === 'B') board();
  });
  window.addEventListener('beforeunload', save);

  draw();
  sendNow();
})();

/* AI 골든벨 v2 — 발표 화면(프로젝터) — 진행자가 보내는 상태만 그립니다 */
(function () {
  'use strict';
  var GB = window.GB, $ = GB.$, esc = GB.esc, QN = GB.QN;
  var stageEl = $('#stage'), gate = $('#gate');
  var st = null, stAt = 0, key = '', lastPh = '', lastQi = -99, lastOv = '', started = false;
  var cache = {};

  var BELL = '<svg viewBox="0 0 100 100" aria-hidden="true"><defs><linearGradient id="bgv" x1="0" y1="0" x2="0" y2="1">' +
    '<stop offset="0" stop-color="#fff2c8"/><stop offset=".45" stop-color="#ffc94a"/><stop offset="1" stop-color="#d98f00"/></linearGradient></defs>' +
    '<path d="M50 6c-3.6 0-6.4 2.7-6.4 6.2v3.1C29.4 18.6 20 30.2 20 44v18l-6 10h72l-6-10V44c0-13.8-9.4-25.4-23.6-28.7v-3.1C56.4 8.7 53.6 6 50 6z" fill="url(#bgv)"/>' +
    '<rect x="13" y="72" width="74" height="7" rx="3.5" fill="url(#bgv)"/><circle cx="50" cy="88" r="8" fill="url(#bgv)"/>' +
    '<path d="M34 26c-5 5-8 11-8 18" stroke="#fffbe8" stroke-width="4" stroke-linecap="round" opacity=".7" fill="none"/></svg>';

  var net = new GB.Net({
    role: 'stage',
    onS: function (d) {
      if (!d || d.t !== 'state') return;
      st = d; stAt = GB.now();
      if (started) render();
    },
    onStatus: function () {}
  });

  gate.addEventListener('click', function () {
    GB.Snd.unlock();
    started = true;
    gate.classList.add('hidden');
    try { if (document.documentElement.requestFullscreen && !document.fullscreenElement) document.documentElement.requestFullscreen(); } catch (e) {}
    render(true);
  });

  window.addEventListener('keydoor', function () {});
  document.addEventListener('keydown', function (e) {
    if (!started && (e.key === 'Enter' || e.key === ' ')) { gate.click(); }
  });

  /* ── helpers ─────────────────────────────────────────── */
  function players() { return (st && st.ps) ? st.ps : []; }
  function counts() {
    var o = 0, x = 0, miss = [], ok = 0;
    players().forEach(function (p) {
      var a = p[3];
      if (a === 'O') o++; else if (a === 'X') x++; else miss.push(p);
      if (st && st.a && a === st.a) ok++;
    });
    miss.sort(function (a, b) { return String(a[2]).localeCompare(String(b[2])) || String(a[1]).localeCompare(String(b[1]), 'ko'); });
    return { o: o, x: x, miss: miss, ok: ok, total: players().length };
  }
  function teamStats() {
    var map = {};
    (window.GB_TEAMS || []).forEach(function (t) { map[t.id] = { id: t.id, name: t.name, sc: 0, n: 0 }; });
    players().forEach(function (p) {
      var r = map[p[2]];
      if (!r) { r = map[p[2]] = { id: p[2], name: GB.teamName(p[2]), sc: 0, n: 0 }; }
      r.sc += p[4]; r.n++;
    });
    var arr = [];
    for (var k in map) arr.push(map[k]);
    arr.sort(function (a, b) { return b.sc - a.sc || String(a.id).localeCompare(String(b.id)); });
    return arr;
  }
  function topPlayers() {
    var arr = players().slice();
    arr.sort(function (a, b) { return b[4] - a[4] || String(a[1]).localeCompare(String(b[1]), 'ko'); });
    return arr;
  }

  /* ── 그리기 ───────────────────────────────────────────── */
  function render(force) {
    if (!st) return;
    var k = [st.sid, st.ph, st.qi, st.ov || ''].join('|');
    if (k !== key || force) {
      key = k;
      build();
      if (st.ph === 'q' && st.qi !== lastQi) { GB.Snd.tension(); }
      if (st.ph === 'reveal' && lastPh !== 'reveal') { GB.Snd.reveal(); confetti(); }
      if (st.ov === 'board' && lastOv !== 'board') { GB.Snd.swoosh(); }
      lastPh = st.ph; lastQi = st.qi; lastOv = st.ov || '';
    }
    update();
  }

  function build() {
    var c = counts(), ph = st.ph;

    if (ph === 'lobby') {
      stageEl.innerHTML =
        '<div class="s-lobby">' +
        '<div>' +
        '<div class="s-top" style="margin-bottom:2vh"><div class="brand">' + BELL + ' AI 골든벨</div></div>' +
        '<h1 class="ltitle">AI <em>골든벨</em></h1>' +
        '<p class="lsub">2026 차세대반도체 분야 연합캠프</p>' +
        '<p class="lmeta">5개 대학 연합 · 33명 · 6개 조 · 진행자가 직접 여는 OX 퀴즈</p>' +
        '<div class="count"><b id="jc">0</b><span>명 입장</span></div>' +
        '<div class="teams" id="jteam"></div>' +
        '</div>' +
        '<div class="s-join"><img src="assets/qr-join.png" alt="참가자 입장 QR">' +
        '<div class="cap">핸드폰으로 QR을 찍어 입장하세요</div>' +
        '<div class="url">ohk0406.github.io/ai-goldenbell-v2</div></div>' +
        '</div>';
      return;
    }

    if (ph === 'end') {
      stageEl.innerHTML = boardHtml(true);
      bindBack();
      return;
    }

    var top = '<div class="s-top"><div class="brand">' + BELL + ' AI 골든벨</div>' +
      '<div class="qno">Q' + (st.qi + 1) + ' / ' + (st.qn || QN()) + '</div>' +
      '<div class="spacer"></div>' +
      '<div class="tag">' + (ph === 'reveal' ? '정답 공개' : 'O 또는 X를 눌러 주세요') + '</div></div>';

    if (ph === 'reveal') {
      var a = st.a || '?';
      stageEl.innerHTML = top +
        '<div class="s-q small"><h2>' + esc(st.qt || '') + '</h2></div>' +
        '<div class="s-reveal ' + (a === 'O' ? 'o' : 'x') + '">' +
        '<div class="ansbg"></div>' +
        '<div class="cap">정 답</div>' +
        '<div class="ans">' + esc(a) + '</div>' +
        '<div class="sum"><div class="o">O <b id="sO">0</b></div><div class="x">X <b id="sX">0</b></div><div class="m">미응답 <b id="sM">0</b></div></div>' +
        '</div>';
      return;
    }

    /* 문제 진행 */
    stageEl.innerHTML = top +
      '<div class="s-q"><h2>' + esc(st.qt || '') + '</h2></div>' +
      '<div class="s-ox">' +
      '<div class="tile o"><div class="g">O</div><div class="cnt"><b id="cO">0</b><span>명</span></div></div>' +
      '<div class="tile x"><div class="g">X</div><div class="cnt"><b id="cX">0</b><span>명</span></div></div>' +
      '</div>' +
      '<div class="s-miss"><div class="lab">미응답 <b id="cM">0</b></div><div class="list" id="mN"></div></div>';
    fitQuestion();
  }

  function fitQuestion() {
    var h = $('.s-q h2', stageEl);
    if (!h) return;
    var box = $('.s-q', stageEl);
    h.style.fontSize = '';
    var size = parseFloat(getComputedStyle(h).fontSize);
    var guard = 0;
    while ((h.scrollHeight > box.clientHeight + 2 || h.scrollWidth > box.clientWidth + 2) && guard < 22 && size > 20) {
      size *= 0.93; h.style.fontSize = size + 'px'; guard++;
    }
  }

  function update() {
    if (!st) return;
    var c = counts();
    if (st.ph === 'lobby') {
      var jc = $('#jc'), jt = $('#jteam');
      if (jc) jc.textContent = c.total;
      if (jt) {
        var ts = teamStats(), out = '';
        ts.forEach(function (t) { out += '<span>' + esc(t.name) + ' <b>' + t.n + '</b>명</span>'; });
        if (jt.innerHTML !== out) jt.innerHTML = out;
      }
      return;
    }
    if (st.ph === 'q') {
      var eO = $('#cO'), eX = $('#cX'), eM = $('#cM'), eN = $('#mN');
      if (eO && eO.textContent !== String(c.o)) eO.textContent = c.o;
      if (eX && eX.textContent !== String(c.x)) eX.textContent = c.x;
      if (eM && eM.textContent !== String(c.miss.length)) eM.textContent = c.miss.length;
      if (eN) {
        var nm = c.miss.length
          ? c.miss.map(function (p) { return '<span' + (p[5] ? '' : ' class="off"') + '>' + esc(p[1]) + '</span>'; }).join('')
          : '<span class="none">모두 응답했습니다</span>';
        if (cache.nm !== nm) { eN.innerHTML = nm; cache.nm = nm; }
      }
      return;
    }
    if (st.ph === 'reveal') {
      var sO = $('#sO'), sX = $('#sX'), sM = $('#sM');
      if (sO && st.ph === 'reveal') sO.textContent = c.o;
      if (sX) sX.textContent = c.x;
      if (sM) sM.textContent = c.miss.length;
      /* 정답 공개 중에는 구조를 유지 (숫자만) */
      return;
    }
    /* board overlay / end */
    var live = $('#ovOv');
    if (live || st.ph === 'end') updateBoard();
  }

  /* ── 중간 집계 / 최종 결과 ─────────────────────────────── */
  function boardHtml(isEnd) {
    var c = counts(), ts = teamStats(), tops = topPlayers();
    var best = tops.length ? tops[0] : null;
    var bestTeam = ts.length ? ts[0] : null;
    var maxSc = Math.max(1, bestTeam ? bestTeam.sc : 1);
    var topScore = best ? best[4] : 0;
    var ties = tops.filter(function (p) { return p[4] === topScore && topScore > 0; }).length;

    var rows = '';
    var shown = tops.slice(0, 8);
    shown.forEach(function (p, i) {
      if (p[4] <= 0 && i > 0) return;
      rows += '<div class="rrow' + (i === 0 && p[4] > 0 ? ' first' : '') + '">' +
        '<div class="ri">' + (i + 1) + '</div>' +
        '<div class="rn">' + esc(p[1]) + ' <span class="rt">' + esc(GB.teamName(p[2])) + '</span></div>' +
        '<div class="rs">' + p[4] + '점</div></div>';
    });
    if (tops.length > shown.length && topScore > 0) {
      rows += '<div class="rrow"><div class="rn" style="color:#7f92b5">외 ' + (tops.length - shown.length) + '명</div></div>';
    }
    if (!rows) rows = '<div class="rrow"><div class="rn" style="color:#7f92b5">아직 점수가 없습니다</div></div>';

    var bars = ts.map(function (t, i) {
      var w = t.sc > 0 ? Math.round(28 + 72 * (t.sc / maxSc)) : 0;
      return '<div class="brow' + (i === 0 && t.sc > 0 ? ' first' : '') + '">' +
        '<div class="bt2">' + esc(t.name) + '</div>' +
        '<div class="btrack"><i style="width:' + w + '%"></i></div>' +
        '<div class="bval">' + t.sc + '점</div></div>';
    }).join('');

    var curQ = '';
    if (st.a) {
      curQ = '<div class="curq">이번 문제(Q' + (st.qi + 1) + ') 정답 <b>' + esc(st.a) + '</b> · 정답자 <b>' + c.ok + '명</b>' +
        ' · 정답자 명단은 진행자 화면에서 확인합니다</div>';
    } else {
      curQ = '<div class="curq">Q' + (st.qi + 1) + ' 응답 ' + (c.o + c.x) + '명 · 아직 정답을 공개하지 않았습니다</div>';
    }

    return '<div class="bov" id="ovOv">' +
      '<div class="bov__head">' +
      '<h2 class="bt">' + (isEnd ? '최종 결과' : '중간 집계') + '</h2>' +
      '<div class="bs">' + (isEnd ? '골든벨 종료' : '문제 ' + (st.qi + 1) + ' / ' + (st.qn || QN())) + ' · 참가자 ' + c.total + '명</div>' +
      '<div class="bq">' + (st.a ? 'Q' + (st.qi + 1) + ' 정답 반영' : 'Q' + (st.qi + 1) + ' 정답 반영 전') + '</div>' +
      '</div>' +
      '<div class="bov__grid">' +
      '<div class="bcol"><div class="ch">최고 득점자</div>' +
      (best && topScore > 0
        ? '<div class="bnum"><div class="who"' + (ties > 3 ? ' style="font-size:5.4vh"' : '') + '>' + (ties > 3 ? ties + '명 공동 1위' : esc(best[1])) + '</div>' +
        '<div><span class="sc">' + topScore + '점</span>' + (ties > 3 ? '' : ' <span class="scl">' + esc(GB.teamName(best[2])) + '</span>') + '</div></div>' +
        '<div class="bsub">' + (ties > 1 ? ties + '명 동점' : '단독 1위') + '</div>'
        : '<div class="bnum"><div class="who" style="font-size:4vh;color:#9fb1d2">아직 점수 없음</div></div>') +
      '<div class="rank">' + rows + '</div>' + curQ +
      '</div>' +
      '<div class="bcol"><div class="ch">최고 득점 조</div>' +
      (bestTeam && bestTeam.sc > 0
        ? '<div class="bnum"><div class="who">' + esc(bestTeam.name) + '</div><div><span class="sc">' + bestTeam.sc + '점</span> <span class="scl">' + bestTeam.n + '명</span></div></div>' +
        '<div class="bsub">누적 정답 수 기준</div>'
        : '<div class="bnum"><div class="who" style="font-size:4vh;color:#9fb1d2">아직 점수 없음</div></div>') +
      '<div class="bars">' + bars + '</div>' +
      '</div>' +
      '</div>' +
      (isEnd
        ? '<div class="bov__foot"><span class="hintx">진행자 화면에서 「처음부터」를 누르면 새 세션이 시작됩니다</span></div>'
        : '<div class="bov__foot"><button class="btn gold" id="backBtn">문제로 돌아가기</button>' +
          '<span class="hintx">진행자 화면의 「중간 집계」를 다시 눌러도 닫힙니다</span></div>') +
      '</div>';
  }

  function updateBoard() {
    var el = $('#ovOv');
    if (!el) return;
    /* 점수판은 값이 바뀔 때만 다시 그립니다 */
    var sig = players().map(function (p) { return p[0] + ':' + p[4] + ':' + (p[3] || ''); }).join(',') + '|' + st.a + '|' + st.qi;
    if (cache.boardSig === sig) return;
    cache.boardSig = sig;
    var scrollTop = 0;
    el.outerHTML = boardHtml(st.ph === 'end');
    bindBack();
    fitZone();
  }

  function bindBack() {
    var b = document.getElementById('backBtn');
    if (b) b.addEventListener('click', function () {
      GB.Snd.swoosh();
      net.send({ t: 'cmd', c: 'board-off' });
    });
  }
  function fitZone() {}

  /* 중간 집계 오버레이의 삽입/제거 */
  var origRender = render;
  render = function (force) {
    var wasBoard = st && st.ov === 'board';
    origRender(force);
    if (!st) return;
    var has = document.getElementById('ovOv');
    if (st.ph !== 'end') {
      if (st.ov === 'board' && !has) {
        var wrap = document.createElement('div');
        wrap.innerHTML = boardHtml(false);
        document.body.appendChild(wrap.firstChild);
        bindBack();
      } else if (st.ov !== 'board' && has) {
        has.parentNode.removeChild(has);
        cache.boardSig = '';
      } else if (st.ov === 'board' && has) {
        updateBoard();
      }
    }
  };

  /* ── confetti ─────────────────────────────────────────── */
  function confetti() {
    var colors = ['#ffc94a', '#ff4d6d', '#4c8dff', '#ffffff', '#35d07f'];
    for (var i = 0; i < 46; i++) {
      var d = document.createElement('div');
      d.className = 'cf';
      d.style.left = (Math.random() * 100) + 'vw';
      d.style.background = colors[Math.floor(Math.random() * colors.length)];
      d.style.animationDuration = (1.6 + Math.random() * 1.8) + 's';
      d.style.animationDelay = (Math.random() * 0.5) + 's';
      d.style.opacity = 0.55 + Math.random() * 0.45;
      document.body.appendChild(d);
      (function (node) { setTimeout(function () { node.remove(); }, 4200); })(d);
    }
  }

  /* ── 연결 끊김 표시 ───────────────────────────────────── */
  setInterval(function () {
    if (!started) return;
    var w = $('#netwarn');
    var bad = st && (GB.now() - stAt > 12000);
    if (bad && !w) {
      var d = document.createElement('div');
      d.className = 'netwarn'; d.id = 'netwarn';
      d.textContent = '진행자 화면과 연결이 잠시 끊겼습니다 — 진행자 화면을 확인하세요';
      document.body.appendChild(d);
    } else if (!bad && w) { w.remove(); }
  }, 3000);

  window.addEventListener('resize', function () { if (st && st.ph === 'q') fitQuestion(); });
  render(true);
})();

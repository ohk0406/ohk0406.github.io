/* AI 골든벨 v2 — 참가자(학생) 화면 */
(function () {
  'use strict';
  var GB = window.GB, $ = GB.$, esc = GB.esc, QN = GB.QN;

  var ME = GB.LS.get('gbv2.player', null);
  /* 점검용: 주소에 ?name=..&team=..&pid=.. 를 주면 그 값으로 입장합니다 (여러 탭 시험용) */
  var QS = GB.qsv();
  if (QS.name) ME = { pid: QS.pid || ('p' + GB.rnd(6)), name: QS.name, team: QS.team || '1', sid: null };
  if (!ME || !ME.name || !ME.pid) { location.replace('index.html' + location.search); return; }

  var app = $('#app'), netEl = $('#net'), meEl = $('#me');
  var st = null, stAt = 0, myAns = {}, key = '', playedFor = '';
  var health = null;

  meEl.innerHTML = esc(ME.name) + ' <span style="color:var(--muted);font-weight:800">· ' + esc(GB.teamName(ME.team)) + '</span>';

  var net = new GB.Net({
    role: 'player',
    onS: onState,
    onStatus: function () { paintNet(); }
  });

  function hello() { net.send({ t: 'hello', p: { pid: ME.pid, n: ME.name, t: ME.team } }); }
  hello(); setTimeout(hello, 1500); setTimeout(hello, 4000);
  setInterval(function () {
    net.send({ t: 'ping', pid: ME.pid, nm: ME.name, tm: ME.team });
    if (!st || GB.now() - stAt > 9000) hello();
  }, 11000);

  function onState(d) {
    if (!d || d.t !== 'state') return;
    if (ME.sid && d.sid && d.sid !== ME.sid) {          // 진행자가 새 세션을 열면 내 응답 초기화
      myAns = {};
    }
    ME.sid = d.sid; GB.LS.set('gbv2.player', ME);
    st = d; stAt = GB.now();
    render();
  }

  function paintNet() {
    var h = net.health(), b = GB.netBadge(h);
    netEl.className = 'netdot ' + b.cls;
    netEl.innerHTML = '<i></i><span>' + (h.mq > 0 ? '연결됨' : (h.pn ? '연결됨' : '연결 중')) + '</span>';
  }
  setInterval(paintNet, 3000);

  function myEntry() {
    if (!st || !st.ps) return null;
    for (var i = 0; i < st.ps.length; i++) if (st.ps[i][0] === ME.pid) return st.ps[i];
    return null;
  }
  function pick(v) {
    if (!st || st.ph !== 'q') return;
    GB.Snd.unlock();
    myAns[st.qi] = v;
    sendAns(v);
    GB.LS.set('gbv2.ans.' + GB.ROOM, myAns);
    render(true);
  }
  function sendAns(v) {
    var d = { t: 'ans', pid: ME.pid, qi: st.qi, v: v, nm: ME.name, tm: ME.team };
    net.send(d);
    setTimeout(function () { if (st && st.ph === 'q' && st.qi === d.qi) net.send(d); }, 1000);
  }

  function render(force) {
    if (!st) { paintWait('진행자 화면을 기다리는 중', '잠시만 기다려 주세요. 곧 문제가 뜹니다.'); return; }
    var e = myEntry();
    var ans = myAns[st.qi] || (e ? e[3] : '') || '';
    var k = [st.ph, st.qi, ans, st.a || '', st.sid].join('|');
    if (k === key && !force) { paintLive(); return; }
    key = k;

    if (st.ph === 'lobby') {
      paintWait('곧 시작합니다', '이름과 조를 확인해 주세요.<br>진행자가 문제를 읽어 줍니다.');
      return;
    }
    if (st.ph === 'end') {
      var rank = myRank();
      paintWait('수고하셨습니다!', '맞힌 문제 <b style="color:#ffd479">' + (e ? e[4] : 0) + ' / ' + QN() + '</b>' +
        (rank ? ' · ' + esc(GB.teamName(ME.team)) + ' <b style="color:#ffd479">' + rank + '위</b>' : ''));
      return;
    }

    var q = GB.Q(st.qi);
    var html = '';
    html += '<div class="qbadge">Q' + (st.qi + 1) + ' / ' + QN() + '</div>';
    html += '<h2 class="pq">' + esc(st.qt || (q ? q.q : '')) + '</h2>';

    if (st.ph === 'reveal') {
      var ok = ans && st.a && ans === st.a;
      html += '<div class="result ' + (ok ? 'good' : 'bad') + '">' +
        '<div class="big">정답은 ' + esc(st.a || '?') + '</div>' +
        '<div class="sm">' + (ans ? '내 답 ' + esc(ans) + ' · ' + (ok ? '정답입니다!' : '아쉽습니다') : '응답하지 않아 오답 처리되었습니다') + '</div>' +
        '<div class="sm" style="margin-top:10px;color:var(--muted)">지금까지 ' + (e ? e[4] : 0) + '문제 정답</div>' +
        '</div>';
    } else {
      html += '<div class="ox2">' +
        '<button class="o' + (ans === 'O' ? ' on' : '') + '" data-v="O">O</button>' +
        '<button class="x' + (ans === 'X' ? ' on' : '') + '" data-v="X">X</button>' +
        '</div>';
      html += '<p class="pnote' + (ans ? ' on' : '') + '">' + (ans ? '제출됨 · 정답 공개 전까지 바꿀 수 있어요' : 'O 또는 X를 눌러 주세요') + '</p>';
    }
    app.innerHTML = html;
    GB.$$('.ox2 button', app).forEach(function (b) {
      b.addEventListener('click', function () { pick(b.getAttribute('data-v')); });
    });
  }

  function paintWait(title, sub) {
    if (key === 'wait|' + title + sub) return;
    key = 'wait|' + title + sub;
    app.innerHTML = '<div class="waiting"><h2>' + title + '</h2><p style="margin:0;line-height:1.7;font-size:15px">' + sub + '</p>' +
      '<div class="dots"><i></i><i></i><i></i></div></div>';
  }
  /* 상태는 그대로 두고 숫자만 갱신 */
  function paintLive() {
    var e = myEntry();
    var el = $('.pnote', app);
    if (el && st.ph === 'q') {
      var ans = myAns[st.qi] || (e ? e[3] : '') || '';
      el.textContent = ans ? '제출됨 · 정답 공개 전까지 바꿀 수 있어요' : 'O 또는 X를 눌러 주세요';
      el.className = 'pnote' + (ans ? ' on' : '');
      GB.$$('.ox2 button', app).forEach(function (b) {
        b.classList.toggle('on', b.getAttribute('data-v') === ans);
      });
    }
  }
  function myRank() {
    if (!st || !st.ps) return 0;
    var mine = null, scores = [];
    st.ps.forEach(function (p) {
      scores.push(p[4]);
      if (p[0] === ME.pid) mine = p[4];
    });
    if (mine == null) return 0;
    scores.sort(function (a, b) { return b - a; });
    return scores.indexOf(mine) + 1;
  }

  /* 정답 공개 순간 효과음 */
  setInterval(function () {
    if (!st) return;
    var id = st.sid + '|' + st.qi;
    if (st.ph === 'reveal' && playedFor !== id) {
      playedFor = id;
      var e = myEntry(), ans = myAns[st.qi] || (e ? e[3] : '');
      if (ans && ans === st.a) GB.Snd.ding(); else GB.Snd.wrong();
    }
  }, 500);

  /* 새로고침해도 내 응답 유지 */
  myAns = GB.LS.get('gbv2.ans.' + GB.ROOM, {}) || {};
  render();
  document.addEventListener('click', function once() {
    GB.Snd.unlock();
    document.removeEventListener('click', once);
  });

  /* 상태가 끊기면 알려 주기 */
  setInterval(function () {
    if (st && GB.now() - stAt > 15000) {
      var el = $('.pnote', app);
      if (el) { el.textContent = '진행자 화면과 연결을 다시 맞추는 중…'; el.className = 'pnote'; }
    }
  }, 3000);
})();

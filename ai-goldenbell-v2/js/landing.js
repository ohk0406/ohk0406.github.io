/* AI 골든벨 v2 — 첫 화면(참가자 입장 / 진행자 입장) */
(function () {
  'use strict';
  var GB = window.GB, $ = GB.$, esc = GB.esc;
  var QS = location.search || '';

  /* 조 선택 */
  var picked = '1';
  var box = $('#teamPick');
  box.innerHTML = (window.GB_TEAMS || []).map(function (t) {
    return '<button type="button" data-t="' + esc(t.id) + '"' + (String(t.id) === picked ? ' class="on"' : '') + '>' + esc(t.name) + '</button>';
  }).join('');
  GB.$$('button', box).forEach(function (b) {
    b.addEventListener('click', function () {
      picked = b.getAttribute('data-t');
      GB.$$('button', box).forEach(function (x) { x.classList.toggle('on', x === b); });
      GB.Snd.unlock();
    });
  });

  /* 이미 입장한 기록 */
  var saved = GB.LS.get('gbv2.player', null);
  function showReturning() {
    if (!saved || !saved.name) return false;
    $('#returningWho').textContent = saved.name + ' · ' + GB.teamName(saved.team);
    $('#returning').classList.remove('hidden');
    $('#joinForm').classList.add('hidden');
    if (saved.team) picked = String(saved.team);
    return true;
  }
  if (showReturning()) {
    $('#btnContinue').addEventListener('click', function () {
      GB.Snd.unlock();
      location.href = 'play.html' + QS;
    });
    $('#btnSwitch').addEventListener('click', function () {
      $('#returning').classList.add('hidden');
      $('#joinForm').classList.remove('hidden');
      $('#pname').focus();
    });
  }

  /* 입장 */
  $('#joinForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var name = ($('#pname').value || '').trim().replace(/\s+/g, ' ');
    if (!name) { $('#pname').focus(); return; }
    GB.Snd.unlock();
    var prev = GB.LS.get('gbv2.player', null);
    var pid = (prev && prev.name === name && String(prev.team) === String(picked)) ? prev.pid : 'p' + GB.rnd(7);
    var ans = (prev && prev.pid === pid) ? (GB.LS.get('gbv2.ans.' + GB.ROOM, {}) || {}) : {};
    GB.LS.set('gbv2.player', { pid: pid, name: name, team: picked, sid: prev && prev.pid === pid ? prev.sid : null });
    location.href = 'play.html' + QS;
  });

  /* 진행자 핀 */
  function tryHost() {
    var v = ($('#pin').value || '').trim();
    if (v === GB.PIN) { location.href = 'host.html' + QS; return; }
    var g = document.querySelector('.gate');
    g.classList.add('shake');
    setTimeout(function () { g.classList.remove('shake'); }, 400);
    $('#pin').value = '';
    $('#pin').focus();
  }
  $('#btnHost').addEventListener('click', tryHost);
  $('#pin').addEventListener('keydown', function (e) { if (e.key === 'Enter') tryHost(); });

  document.addEventListener('click', function once() { GB.Snd.unlock(); document.removeEventListener('click', once); });
})();

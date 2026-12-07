/*
 * 빨강 / 파랑 · 휴대폰 화면
 * - 휴대폰만으로 진행하는 방(settings.screen === 'phone'): 휴대폰이 개표장이 된다 (stage.js).
 *   방장(방을 만든 휴대폰)에게만 시작·마감·다음 버튼이 나온다. 공개 연출은 서버가 공개한 시각을 기준으로
 *   모든 휴대폰에서 같은 순간에 시작하고, 늦게 받은 휴대폰은 그만큼 지난 장면부터 이어서 튼다.
 * - PC 화면으로 진행하는 방: 휴대폰은 고르기만 하고, 결과는 PC 연출의 판정 순간에 맞춰 보여준다.
 */
(function () {
  var esc = MG.escapeHtml;
  var Show = window.RedBlueShow;
  var GAME = MG.gameInfo('redblue');
  var params = new URLSearchParams(location.search);
  var code = (params.get('room') || '').replace(/\D/g, '').slice(0, 4);
  var main = document.getElementById('play-main');
  var meBadge = document.getElementById('p-me');
  document.querySelector('.play-header').appendChild(MG.fx.soundToggle());

  // 휴대폰만으로 진행: 공개(서버) → 3·2·1 → 연출. 모든 휴대폰이 이 시각에 맞춰 시작한다
  var PHONE_LEAD_MS = 3500;
  var REVEAL_GRACE_MS = 1000;

  var token = code ? MG.storageGet(MG.playerKey(code)) : null;
  var hostToken = code ? MG.storageGet(MG.hostKey(code)) : null; // 방장 휴대폰만 있다
  var state = null;
  var receivedAt = 0;        // 상태를 받은 시각 (공개 연출 시각 계산용)
  var lastKey = null;
  var lastHtml = null;
  var waitTimer = null;
  var busy = false;
  var countingDown = false;
  var rankingBefore = [];
  var showFinal = false;
  var lobby = null;
  var stage = null;
  var stageKey = null;

  function phoneMode() {
    return !!state && state.settings.screen === 'phone';
  }

  var poller = MG.createPoller(refresh, function () { return phoneMode() ? 1000 : 2000; });

  /* ───────── 참가 ───────── */

  function showJoin(message) {
    poller.stop();
    lastKey = lastHtml = stageKey = null;
    meBadge.hidden = true;
    MG.join.show(main, {
      code: code,
      desc: '',
      message: message,
      onJoined: function (joinedCode, playerToken) {
        code = joinedCode;
        token = playerToken;
        poller.start();
      }
    });
  }

  /* ───────── 서버 통신 ───────── */

  var getState = MG.latestOnly(function () {
    return MG.get({ action: 'state', code: code, playerToken: token });
  });

  function refresh() {
    return getState()
      .then(function (data) { if (data) render(data); })
      .catch(function (err) {
        if (err.status === 404 || err.status === 403) {
          MG.storageRemove(MG.playerKey(code));
          token = null;
          showJoin(err.status === 404 && /방/.test(err.message) ? err.message : '방에서 나가졌어요. 다시 참가해 주세요.');
        }
        throw err;
      });
  }

  /** 방장 동작 (시작·다음·처음부터) */
  function act(action, extra) {
    if (busy || !hostToken) return Promise.resolve();
    busy = true;
    return MG.post(Object.assign({ action: action, code: code, hostToken: hostToken }, extra || {}))
      .then(function () { return refresh(); })
      .catch(function (err) { MG.toast(err.message); })
      .then(function () { busy = false; });
  }

  /** 방장 마감: 1초 유예 뒤 공개 (공개 직전에 바꾼 선택이 저장될 여유) */
  function closePicking() {
    if (busy) return;
    var missing = state.players.length - state.submittedCount;
    if (missing > 0 && !confirm('아직 안 고른 ' + missing + '명은 0점이에요. 마감할까요?')) return;
    busy = true;
    var btn = main.querySelector('[data-act="reveal"]');
    if (btn) btn.disabled = true;
    setTimeout(function () {
      MG.post({ action: 'reveal', code: code, hostToken: hostToken })
        .then(function () { return refresh(); })
        .catch(function (err) { MG.toast(err.message); if (btn) btn.disabled = false; })
        .then(function () { busy = false; });
    }, REVEAL_GRACE_MS);
  }

  // 선택은 한 번에 하나씩 순서대로 보낸다 (늦게 처리된 예전 선택이 새 선택을 덮어쓰지 않게).
  // 값은 { round, gen, choice } — gen(판 번호)은 새 판마다 바뀐다 ("한 판 더" 뒤의 1라운드와 구별).
  var picks = MG.createSerialSender({
    equals: function (a, b) { return !!a && !!b && a.round === b.round && a.gen === b.gen && a.choice === b.choice; },
    send: function (v) { return MG.post({ action: 'pick', code: code, playerToken: token, choice: v.choice, round: v.round, gen: v.gen }); },
    onSaved: function () { paint(); },
    onError: function (err) {
      MG.toast(err.message);
      poller.now();
      paint();
    }
  });

  /** 이번 라운드에 고른 색 (저장 전이라도 내가 마지막으로 누른 것). 없으면 null */
  function chosen(data) {
    var v = picks.wanted();
    if (v && v.round === data.room.round && v.gen === data.room.gen) return v.choice;
    return data.me.choice;
  }

  function render(data) {
    state = data;
    receivedAt = Date.now();
    if (data.room.status === 'playing') rankingBefore = data.ranking;
    if (data.room.status === 'lobby') showFinal = false;
    paint();
  }

  /* ───────── 조각 ───────── */

  function verdictStamp(text, tone) {
    return '<div class="verdict-stamp" data-text="' + esc(text) + '" data-tone="' + tone + '"></div>';
  }

  /** 빨강·파랑 큰 버튼 두 개. 글은 최소로 */
  function chooserHtml(data) {
    var mine = chosen(data);
    var saving = picks.isSaving();
    function button(color, name, gain, hint) {
      var on = mine === color;
      return '<button type="button" class="pick pick-' + color + (on ? ' on' : '') + '" data-pick="' + color + '" aria-pressed="' + on + '">' +
        '<span class="pick-name">' + name + '</span>' +
        '<span class="pick-gain">' + gain + '</span>' +
        '<span class="pick-hint">' + (on ? (saving ? '…' : '골랐어요 ✓') : hint) + '</span>' +
      '</button>';
    }
    return '<div class="chooser">' +
      '<div class="picks">' +
        button('red', '빨강', '+1', '확실한 1점') +
        button('blue', '파랑', '+3', '과반이면') +
      '</div>' +
      '<p class="tease">' + esc(Show.tease(data.room.round)) + '</p>' +
    '</div>';
  }

  function myLine(data) {
    var me = data.me;
    return '<p class="my-line"><b>' + me.rank + '</b>위 · <b>' + me.score + '</b>점</p>';
  }

  function myAwards(data) {
    var mine = data.awards.filter(function (a) { return a.winners.indexOf(data.me.nickname) >= 0; });
    if (!mine.length) return '';
    return '<ul class="p-awards">' + mine.map(function (a) {
      return '<li><b>' + esc(a.title) + '</b><span>' + esc(Show.awardDesc(a)) + '</span></li>';
    }).join('') + '</ul>';
  }

  /** 결과 도장: 방금 바뀐 화면이면 쾅 찍고 진동·소리, 다시 그릴 때는 그대로 찍혀 있게 */
  function applyStamp(fresh) {
    var box = main.querySelector('.verdict-stamp:empty');
    if (!box) return;
    var text = box.getAttribute('data-text');
    var tone = box.getAttribute('data-tone');
    if (!fresh) {
      box.insertAdjacentHTML('beforeend', '<span class="stamp stamp-' + tone + ' still">' + esc(text) + '</span>');
      return;
    }
    MG.fx.stamp(box, text, tone, 150);
    MG.fx.vibrate(tone === 'out' ? [200, 80, 200] : [60, 40, 60, 40, 120]);
    if (tone !== 'ink') setTimeout(function () { MG.fx.play(tone === 'out' ? 'lose' : 'win'); }, 450);
  }

  function header() {
    var me = state.me;
    meBadge.hidden = false;
    meBadge.innerHTML = esc(me.nickname) + (hostToken ? ' <span class="host-badge">방장</span>' : '');
  }

  /* ───────── 휴대폰만으로 진행 ───────── */

  function phoneActions(phase, data) {
    if (phase === 'revealed' && data.room.status === 'finished') {
      return '<button class="btn btn-primary btn-lg btn-block" data-act="final">최종 결과</button>';
    }
    if (!hostToken) return '';
    if (phase === 'playing') return '<button class="btn btn-lg btn-block close-btn" data-act="reveal">마감</button>';
    if (phase === 'revealed') return '<button class="btn btn-primary btn-lg btn-block" data-act="next">다음 라운드 →</button>';
    return '<button class="btn btn-primary btn-lg btn-block" data-act="restart">한 판 더</button>';
  }

  function ensureStage() {
    if (stage) return;
    main.innerHTML = '';
    stage = RedBlueStage.create(main, {
      compact: true,
      highlight: state.me.id,
      actions: phoneActions,
      onVerdict: function (data, late) { mineAfterReveal(data, !late); }
    });
  }

  /** 공개 연출의 판정 순간: 개표판 아래에 내 결과 도장 */
  function mineAfterReveal(data, fresh) {
    var slot = stage.slot('mine');
    if (!slot) return;
    var v = Show.myVerdict(data.result, data.me.id);
    slot.innerHTML = '<div class="my-result">' + verdictStamp(v.text, v.tone) + myLine(data) + '</div>';
    applyStamp(fresh);
  }

  function paintPhone() {
    var room = state.room;
    header();
    if (room.status === 'lobby') {
      stage = null;
      if (hostToken) {
        if (stageKey !== 'lobby' || !lobby) {
          lobby = MG.lobby.mount(main, {
            code: code,
            game: GAME,
            onStart: function () { act('start'); },
            onKick: function (id) { act('kick', { playerId: id }); },
            onSettings: function (patch) {
              return MG.post({ action: 'settings', code: code, hostToken: hostToken, settings: patch })
                .then(function () { return refresh(); })
                .catch(function (err) { MG.toast(err.message); });
            }
          });
        }
        stageKey = 'lobby';
        lobby.update(state);
        return;
      }
      lobby = null;
      stageKey = null;
      return paintString('lobby', screenLobby(state));
    }
    lobby = null;
    lastHtml = null;

    if (room.status === 'playing') {
      ensureStage();
      stageKey = 'playing:' + room.round;
      lastKey = stageKey;
      stage.playing(state);
      var slot = stage.slot('mine');
      var html = chooserHtml(state);
      if (slot.getAttribute('data-html') !== html) {
        slot.innerHTML = html;
        slot.setAttribute('data-html', html);
      }
      return;
    }

    if (room.status === 'finished' && showFinal) {
      var fkey = 'final:' + room.round;
      if (stageKey !== fkey) {
        ensureStage();
        stageKey = fkey;
        stage.final(state, { animate: true });
        var me = state.me;
        stage.slot('mine').innerHTML = '<div class="my-result">' +
          (me.rank === 1 ? verdictStamp('우승', 'live') : verdictStamp(me.rank + '위', 'ink')) + myLine(state) + myAwards(state) + '</div>';
        applyStamp(true);
      } else {
        stage.update(state);
      }
      return;
    }

    // 공개됨: 모든 휴대폰이 "공개 시각 + PHONE_LEAD_MS"에 연출을 시작한다
    var key = room.status + ':' + room.round;
    if (stageKey === key || countingDown) {
      if (stage) stage.update(state);
      return;
    }
    ensureStage();
    stageKey = key;
    var elapsed = state.revealAgeMs + (Date.now() - receivedAt);
    var plan = Show.revealPlan(state.result);
    lastKey = key;
    // 연출이 이미 끝난 뒤에 열었으면 결과만. 연출 도중이면 (새로고침했어도) 지난 장면부터 이어서
    if (elapsed >= PHONE_LEAD_MS + plan.total) {
      stage.reveal(state, { animate: false });
      mineAfterReveal(state, false);
      return;
    }
    if (elapsed < PHONE_LEAD_MS) {
      countingDown = true;
      MG.fx.countdownTo(PHONE_LEAD_MS - elapsed).then(function () {
        countingDown = false;
        stage.reveal(state, { animate: true, rankingBefore: rankingBefore });
      });
      return;
    }
    stage.reveal(state, { animate: true, offsetMs: elapsed - PHONE_LEAD_MS, rankingBefore: rankingBefore });
  }

  /* ───────── PC 화면으로 진행 (휴대폰은 버튼만) ───────── */

  function screenLobby(data) {
    return '<div class="screen center">' +
      '<p class="verdict-word">' + esc(data.me.nickname) + '</p>' +
      '<p class="eyebrow">참가했습니다</p>' +
      '<p class="rb-rule"><span class="rb-pill rb-red">빨강 <b>+1</b></span><span class="rb-pill rb-blue">파랑 <b>+3</b> <small>과반이면</small></span></p>' +
      '<p class="note">참가 <b>' + data.playerCount + '</b>명</p>' +
    '</div>';
  }

  function screenPlaying(data) {
    return '<div class="screen">' +
      '<p class="eyebrow center">' + data.room.round + ' / ' + data.room.rounds + '라운드 · 과반 <b>' + data.need + '</b>명</p>' +
      chooserHtml(data) +
      myLine(data) +
    '</div>';
  }

  /** PC 연출에서 개표하는 동안 (내 결과는 PC 화면의 도장과 같은 순간에) */
  function screenWaiting() {
    return '<div class="screen center">' +
      '<p class="verdict-word watch">개표 중</p>' +
      '<p class="look-up">↑ PC 화면</p>' +
    '</div>';
  }

  function pickList(data) {
    var order = { blue: 0, red: 1 };
    var rows = data.result.picks.slice().sort(function (a, b) {
      return (a.choice in order ? order[a.choice] : 2) - (b.choice in order ? order[b.choice] : 2);
    });
    return '<ol class="p-picks">' + rows.map(function (x) {
      var label = x.choice === 'blue' ? '파랑' : x.choice === 'red' ? '빨강' : '안 누름';
      return '<li class="pk-' + (x.choice || 'idle') + (x.id === data.me.id ? ' mine' : '') + '"><span>' + esc(x.nickname) + '</span><em>' + label + '</em><b>' + (x.points ? '+' + x.points : '0') + '</b></li>';
    }).join('') + '</ol>';
  }

  function screenRevealed(data) {
    var v = Show.myVerdict(data.result, data.me.id);
    return '<div class="screen center">' +
      verdictStamp(v.text, v.tone) +
      '<p class="screen-desc">' + esc(v.desc) + '</p>' +
      pickList(data) +
      myLine(data) +
    '</div>';
  }

  function screenFinished(data) {
    var me = data.me;
    return '<div class="screen center">' +
      (me.rank === 1 ? verdictStamp('우승', 'live') : verdictStamp(me.rank + '위', 'ink')) +
      myLine(data) +
      myAwards(data) +
      '<ol class="p-picks">' + data.ranking.map(function (r) {
        return '<li' + (r.id === me.id ? ' class="mine"' : '') + '><span>' + r.rank + '. ' + esc(r.nickname) + '</span><b>' + r.score + '점</b></li>';
      }).join('') + '</ol>' +
    '</div>';
  }

  /** 공개된 결과를 아직 숨겨야 하는 남은 시간 (ms) */
  function hideLeft(data) {
    var plan = Show.revealPlan(data.result);
    return Show.phoneWaitMs(plan, data.revealAgeMs) - (Date.now() - receivedAt);
  }

  function paintString(phase, html) {
    if (html === lastHtml) return;
    var key = phase + ':' + state.room.round;
    var fresh = key !== lastKey;
    main.innerHTML = html;
    if (!fresh && main.firstChild) main.firstChild.style.animation = 'none';
    else if (phase === 'playing') MG.fx.vibrate([60, 40, 60]);
    // 처음 열었을 때(lastKey 없음)는 이미 지난 결과라 연출 없이
    applyStamp(fresh && lastKey !== null);
    lastKey = key;
    lastHtml = html;
  }

  function paintPc() {
    var room = state.room;
    clearTimeout(waitTimer);
    header();
    if (room.status === 'lobby') return paintString('lobby', screenLobby(state));
    if (room.status === 'playing') return paintString('playing', screenPlaying(state));
    var left = hideLeft(state);
    if (left > 0) {
      waitTimer = setTimeout(paint, left);
      return paintString('waiting', screenWaiting(state));
    }
    paintString(room.status, room.status === 'revealed' ? screenRevealed(state) : screenFinished(state));
  }

  function paint() {
    if (!state) return;
    if (phoneMode()) paintPhone();
    else paintPc();
  }

  main.addEventListener('click', function (e) {
    if (!state) return;
    var actBtn = e.target.closest('[data-act]');
    var name = actBtn && !actBtn.disabled ? actBtn.getAttribute('data-act') : null;
    if (name === 'final') {
      showFinal = true;
      return paint();
    }
    if (name === 'reveal') return closePicking();
    if (name === 'next' || name === 'restart') return act(name);
    if (state.room.status !== 'playing') return;
    var btn = e.target.closest('[data-pick]');
    if (!btn) return;
    picks.push({ round: state.room.round, gen: state.room.gen, choice: btn.getAttribute('data-pick') });
    MG.fx.vibrate(btn.getAttribute('data-pick') === 'red' ? [20] : [20, 30, 20]);
    paint();
  });

  if (code && token) poller.start();
  else showJoin();
})();

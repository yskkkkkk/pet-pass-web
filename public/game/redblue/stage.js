/**
 * 빨강 / 파랑 "개표장" 그리기 — PC 진행 화면과 휴대폰(휴대폰만으로 진행할 때)이 함께 쓴다.
 * 라운드 기록, 과반선이 그어진 개표판(게이지), 투표함(고르는 중), 파랑 표를 쌓는 공개 연출, 범인 공개, 최종 순위·시상식.
 * shared/*.js, redblue/show.js 다음에 읽는다.
 *
 *   var stage = RedBlueStage.create(root, {
 *     compact: true,                      // 휴대폰 (순위표를 아래로, 개표판을 작게)
 *     highlight: playerId,                // 이 사람 줄을 굵게 (휴대폰에서 나)
 *     actions: function (phase, data) {}, // 아래 버튼 줄 HTML (data-act="이름" 버튼. 클릭은 부르는 쪽이 받는다)
 *     onVerdict: function (data, late) {} // 공개 연출에서 판정 도장이 찍히는 순간
 *   });
 *   stage.playing(data)                   고르는 중 (처음이면 그리고, 이후로는 투표함만 갱신)
 *   stage.reveal(data, { animate, offsetMs, rankingBefore })  → Promise (연출이 끝나면)
 *   stage.final(data, { animate })
 *   stage.slot(name)                      'mine'(개표판 아래, 휴대폰 버튼 자리) / 'actions' 요소
 */
(function () {
  var MG = window.MG;
  var esc = MG.escapeHtml;
  var Show = window.RedBlueShow;

  /** 지난 라운드 기록: 파랑 성공은 파란 칸, 실패는 빨간 테두리. 지금 라운드는 굵게 */
  function historyStrip(data, hideCurrent) {
    var room = data.room;
    var done = {};
    data.history.forEach(function (h) { done[h.round] = h; });
    var items = [];
    for (var round = 1; round <= room.rounds; round++) {
      var h = done[round];
      var shown = h && !(hideCurrent && round === room.round);
      var cls = 'rb-h' + (round === room.round ? ' current' : '') + (shown ? ' ' + h.outcome : '');
      items.push('<li class="' + cls + '" data-round="' + round + '" title="' + round + '라운드">' +
        '<span class="rb-h-no">' + round + '</span>' +
        '<span class="rb-h-blue">' + (shown ? h.blueCount + '/' + h.total : '') + '</span>' +
      '</li>');
    }
    return '<ol class="rb-history" aria-label="라운드 기록">' + items.join('') + '</ol>';
  }

  /** 개표판: 참가자 수만큼 칸, 과반 칸 뒤에 과반선 */
  function gauge(total, need) {
    var cells = '';
    for (var i = 0; i < total; i++) cells += '<span class="cell' + (i < need ? ' under' : '') + '" data-i="' + i + '"></span>';
    return '<div class="gauge" id="gauge" style="--total:' + total + ';--need:' + need + '">' +
      '<div class="gauge-track">' +
        '<div class="gauge-cells">' + cells + '</div>' +
        '<div class="gauge-line" style="left:' + (need * 100 / total) + '%"><span>과반 ' + need + '</span></div>' +
      '</div>' +
      '<p class="gauge-suspense" id="gauge-suspense" hidden></p>' +
    '</div>';
  }

  function create(root, opts) {
    var compact = !!opts.compact;
    var board = null;
    var anim = null;
    var animating = false;
    var seen = {};
    var mounted = null;   // 지금 그려 둔 화면 'playing:3' 등
    var current = null;   // 마지막으로 받은 상태

    function find(sel) {
      return root.querySelector(sel);
    }

    function cancel() {
      if (anim) anim.cancel();
      anim = null;
      animating = false;
    }

    function mountBoard(el) {
      board = MG.scoreboard.mount(el, {
        title: '순위',
        highlight: opts.highlight,
        columns: [{ key: 'score', label: '점수', render: function (r) { return r.score + '<small>점</small>'; } }]
      });
    }

    function actionsHtml(phase, data) {
      return '<div class="actions" data-slot="actions">' + (opts.actions ? opts.actions(phase, data) : '') + '</div>';
    }

    function layout(cls, data, top, floor, phase) {
      root.innerHTML =
        '<div class="redblue ' + cls + (compact ? ' compact' : '') + '">' +
          '<header class="rb-top">' + top + '</header>' +
          '<div class="rb-body">' +
            '<section class="rb-floor">' + floor + actionsHtml(phase, data) + '</section>' +
            '<aside class="rb-side" data-slot="board"></aside>' +
          '</div>' +
        '</div>';
      mountBoard(find('[data-slot="board"]'));
    }

    function roundLabel(room) {
      return '<p class="eyebrow rb-round">' + room.round + ' / ' + room.rounds + '라운드</p>';
    }

    /* ───────── 고르는 중: 투표함 ───────── */

    function playing(data) {
      current = data;
      var key = 'playing:' + data.room.round;
      if (mounted !== key) {
        cancel();
        mounted = key;
        seen = {};
        layout('playing', data, roundLabel(data.room) + historyStrip(data, false),
          '<div class="rb-rule"><span class="rb-pill rb-red">빨강 <b>+1</b></span><span class="rb-pill rb-blue">파랑 <b>+3</b> <small>과반이면</small></span></div>' +
          gauge(data.players.length, data.need) +
          '<div data-slot="mine"></div>' +
          '<ul class="voters">' + data.players.map(function (p) {
            seen[p.id] = p.submitted;
            return '<li class="voter' + (p.submitted ? ' in' : '') + '" data-id="' + esc(p.id) + '">' +
              '<span class="ballot"></span><span class="voter-name">' + esc(p.nickname) + '</span></li>';
          }).join('') + '</ul>' +
          '<p class="rb-progress" data-slot="progress"></p>', 'playing');
      }
      find('[data-slot="progress"]').innerHTML = '<b>' + data.submittedCount + '</b> / ' + data.players.length + ' 냈어요';
      data.players.forEach(function (p) {
        var el = find('.voter[data-id="' + p.id + '"]');
        if (!el) return;
        if (p.submitted && !seen[p.id]) {
          el.classList.add('in', 'drop');
          MG.fx.play('swish');
        } else if (!p.submitted) {
          el.classList.remove('in', 'drop');
        }
        seen[p.id] = p.submitted;
      });
      board.update(data.ranking);
    }

    /* ───────── 공개: 파랑 표를 한 칸씩 쌓고, 과반선을 넘는지 ───────── */

    function nameList(picks, cls, title, still) {
      if (!picks.length) return '';
      return '<div class="rb-group ' + cls + '"' + (still ? '' : ' hidden') + '>' +
        '<p class="rb-group-title">' + title + '</p>' +
        '<ul class="rb-names">' + picks.map(function (p) {
          return '<li class="rb-name' + (p.id === opts.highlight ? ' mine' : '') + '" data-id="' + esc(p.id) + '">' +
            '<span>' + esc(p.nickname) + '</span><b>' + (p.points > 0 ? '+' + p.points : '0') + '</b></li>';
        }).join('') + '</ul>' +
      '</div>';
    }

    /**
     * @param {object} o
     *   animate        연출을 틀지 (새로고침으로 다시 그릴 때는 끔)
     *   offsetMs       연출을 이만큼 지난 시점부터 (휴대폰이 늦게 받았을 때 다른 휴대폰과 맞춘다)
     *   rankingBefore  공개 직전 순위 (판정 뒤 새 순위로 움직인다)
     * @returns {Promise} 연출이 끝나면
     */
    function reveal(data, o) {
      current = data;
      cancel();
      mounted = data.room.status + ':' + data.room.round;
      var animate = !!o.animate;
      var r = data.result;
      var plan = Show.revealPlan(r);
      var blues = r.picks.filter(function (p) { return p.choice === 'blue'; });
      var reds = r.picks.filter(function (p) { return p.choice === 'red'; });
      var idles = r.picks.filter(function (p) { return p.choice === null; });
      var fail = r.outcome === 'fail';

      layout('revealed', data, roundLabel(data.room) + historyStrip(data, animate) +
        '<div id="headline-slot">' + (animate ? '' : MG.fx.headline(Show.roundHeadline(r))) + '</div>',
        gauge(r.total, r.need) +
        '<div data-slot="mine"></div>' +
        '<div class="rb-groups">' +
          nameList(blues, 'rb-group-blue', '파랑', !animate) +
          (fail && reds.length
            ? '<div class="rb-group rb-group-red culprits"' + (animate ? ' hidden' : '') + '>' +
                '<p class="rb-group-title">범인은 이 안에 있다</p>' +
                '<ul class="rb-names">' + reds.map(function (p) {
                  return '<li class="rb-name' + (p.id === opts.highlight ? ' mine' : '') + (animate ? ' pending' : '') + '" data-id="' + esc(p.id) + '">' +
                    '<span>' + esc(p.nickname) + '</span><b>+1</b></li>';
                }).join('') + '</ul>' +
              '</div>'
            : nameList(reds, 'rb-group-red', '빨강', !animate)) +
          nameList(idles, 'rb-group-idle', '안 누름', !animate) +
        '</div>', 'revealed');

      var actions = find('[data-slot="actions"]');
      if (!animate) {
        blues.forEach(function (p, i) { fill(i, p, false); });
        verdict(r, false);
        return Promise.resolve();
      }

      actions.hidden = true;
      animating = true;
      board.update(o.rankingBefore && o.rankingBefore.length ? o.rankingBefore : data.ranking);
      var steps = plan.tiles.map(function (tile, i) {
        return {
          at: tile.at,
          run: function (late) {
            fill(i, blues[i], !late);
          }
        };
      });
      if (plan.suspenseAt !== null) {
        steps.push({
          at: plan.suspenseAt,
          run: function (late) {
            var el = document.getElementById('gauge-suspense');
            el.textContent = plan.close === 'squeak' ? '마지막 한 표' : '한 표만 더'; // 말줄임은 CSS가 점을 찍는다
            el.hidden = false;
            // 아직 안 채운 다음 칸이 들썩인다 (턱걸이: 과반선 바로 앞 마지막 칸, 붕괴: 끝내 안 채워지는 칸)
            var next = find('.cell[data-i="' + (plan.close === 'squeak' ? blues.length - 1 : blues.length) + '"]');
            if (next) next.classList.add('waiting');
            if (!late) MG.fx.play('drum');
          }
        });
      }
      steps.push({ at: plan.verdictAt, run: function (late) { verdict(r, !late); if (opts.onVerdict) opts.onVerdict(data, late); } });
      steps.push({
        at: plan.verdictAt + Show.VERDICT_MS,
        run: function () {
          animating = false;
          board.update(current.ranking);
        }
      });
      if (plan.culpritsAt !== null) {
        steps.push({
          at: plan.culpritsAt,
          run: function (late) {
            find('.culprits').hidden = false;
            if (!late) MG.fx.play('drum');
          }
        });
        plan.culprits.forEach(function (c) {
          steps.push({
            at: c.at,
            run: function (late) {
              var li = find('.culprits .rb-name[data-id="' + c.id + '"]');
              li.classList.remove('pending');
              if (late) return;
              li.classList.add('caught');
              MG.fx.play('stamp');
            }
          });
        });
      }
      steps.push({ at: plan.total, run: function () { actions.hidden = false; } });
      anim = MG.fx.timeline(steps, o.offsetMs || 0);
      return anim.done;
    }

    /** 파랑 표 한 칸 채우기 */
    function fill(i, pick, animate) {
      var cell = find('.cell[data-i="' + i + '"]');
      cell.classList.add('blue');
      cell.classList.remove('waiting');
      cell.innerHTML = '<em>' + esc(pick.nickname) + '</em>';
      if (pick.id === opts.highlight) cell.classList.add('mine');
      if (!animate) return;
      cell.classList.add('pop');
      MG.fx.play('tick');
    }

    /** 판정: 개표판 도장, 이름 목록, 헤드라인, 라운드 기록 */
    function verdict(r, animate) {
      var s = Show.gaugeStamp(r);
      var g = document.getElementById('gauge');
      g.classList.add(r.outcome);
      document.getElementById('gauge-suspense').hidden = true;
      Array.prototype.forEach.call(root.querySelectorAll('.cell.waiting'), function (el) { el.classList.remove('waiting'); });
      Array.prototype.forEach.call(root.querySelectorAll('.rb-group:not(.culprits)'), function (el) { el.hidden = false; });
      var item = find('.rb-h[data-round="' + current.room.round + '"]');
      item.classList.add(r.outcome);
      item.querySelector('.rb-h-blue').textContent = r.blueCount + '/' + r.total;
      document.getElementById('headline-slot').innerHTML = MG.fx.headline(Show.roundHeadline(r));
      if (!animate) {
        g.insertAdjacentHTML('beforeend', '<span class="stamp stamp-' + s.tone + ' still">' + s.text + '</span>');
        return;
      }
      MG.fx.stamp(g, s.text, s.tone, 150);
      setTimeout(function () { MG.fx.play(r.outcome === 'success' ? 'win' : 'lose'); }, 550);
    }

    /* ───────── 최종 결과와 시상식 ───────── */

    function final(data, o) {
      current = data;
      cancel();
      mounted = 'final:' + data.room.round;
      var animate = !!o.animate;
      root.innerHTML =
        '<div class="redblue final' + (compact ? ' compact' : '') + '">' +
          MG.fx.headline(Show.finalHeadline(data.ranking)) +
          historyStrip(data, false) +
          '<div data-slot="mine"></div>' +
          '<div class="final-body">' +
            '<section class="final-ranking" data-slot="board"></section>' +
            '<section class="final-awards" data-slot="awards"></section>' +
          '</div>' +
          actionsHtml('final', data) +
        '</div>';
      mountBoard(find('[data-slot="board"]'));
      board.update(data.ranking);
      Array.prototype.forEach.call(root.querySelectorAll('.sb-first .sb-name'), function (el) {
        if (animate) MG.fx.stamp(el, '우승', 'live', 600);
        else el.insertAdjacentHTML('beforeend', '<span class="stamp stamp-live still">우승</span>');
      });
      if (animate) setTimeout(function () { MG.fx.play('win'); }, 900);
      anim = MG.awards.show(find('[data-slot="awards"]'), data.awards, { animate: animate, descOf: Show.awardDesc });
    }

    return {
      playing: playing,
      reveal: reveal,
      final: final,
      cancel: cancel,
      /** 공개 연출 중이 아니면 순위표를 새 상태로 */
      update: function (data) {
        current = data;
        if (!animating && board) board.update(data.ranking);
      },
      isAnimating: function () { return animating; },
      mounted: function () { return mounted; },
      reset: function () { cancel(); mounted = null; },
      slot: function (name) { return find('[data-slot="' + name + '"]'); }
    };
  }

  window.RedBlueStage = { create: create };
})();

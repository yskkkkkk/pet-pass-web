/**
 * 빨강 / 파랑 연출 계획과 문구 (순수 함수 — 브라우저와 Node 양쪽에서 읽혀 단위·뮤테이션 테스트한다)
 *
 * 개표장(stage.js)은 revealPlan으로 파랑 표를 쌓는 순서·시각을 정하고, PC로 진행하는 방의 휴대폰(play.js)은
 * 같은 계획으로 "진행 화면에서 판정 도장이 찍히는 순간"까지 기다렸다가 내 결과를 보여준다. (먼저 스포일러하지 않게)
 */
(function (root, factory) {
  // Stryker disable next-line all: 브라우저/Node 판별 — Node 테스트에서는 한쪽만 실행돼 확인할 수 없다 (브라우저 쪽은 화면 테스트가 확인)
  var show = factory(root.MG || (typeof require === 'function' ? require('../shared/logic.js') : null));
  // Stryker disable next-line all: 브라우저/Node 판별 — Node 테스트에서는 한쪽만 실행돼 확인할 수 없다 (브라우저 쪽은 화면 테스트가 확인)
  if (typeof module === 'object' && module.exports) module.exports = show; else root.RedBlueShow = show;
})(globalThis, function (logic) {
  // 마감 버튼 → (1초 유예 뒤) 서버 공개 → 카운트다운(0.7초 × 3)이 끝나면 연출 시작.
  // 서버가 공개한 시각부터 연출이 시작되기까지 약 1.1초.
  var LEAD_MS = 1100;
  var TILE_MIN = 380;      // 파랑 표 한 칸씩 쌓는 간격 (인원이 많으면 짧게)
  var TILE_MAX = 750;
  var TILES_TOTAL = 3600;  // 파랑 표를 쌓는 데 쓰는 시간
  var SLOW_MS = 1600;      // 1표 차 성공: 과반선을 넘는 마지막 한 칸 앞에서 뜸 들이기
  var STALL_MS = 1800;     // 1표 차 실패: 과반선 바로 앞에서 멈칫
  var VERDICT_MS = 900;    // 판정 도장 뒤 범인 공개까지
  var CULPRIT_LEAD_MS = 1100; // "범인은 이 안에 있다" 뒤 첫 이름까지
  var CULPRIT_GAP = 750;   // 범인 이름을 한 명씩
  var AFTER_MS = 1800;     // 마지막 장면 뒤 헤드라인·순위표가 자리 잡는 시간

  /** 아슬아슬했는지: 'squeak'(1표 차 성공) | 'collapse'(1표 차 실패) | null */
  function closeness(result) {
    if (result.outcome === 'success') return result.blueCount === result.need ? 'squeak' : null;
    return result.short === 1 ? 'collapse' : null;
  }

  /**
   * 공개 순서와 시각(ms, 연출 시작 기준)
   * 파랑 표를 참가 순서대로 한 칸씩 쌓는다. 1표 차 성공이면 마지막 칸 앞에서, 1표 차 실패면 마지막 칸 뒤
   * 과반선 앞에서 뜸을 들인다. 실패하면 판정 뒤 빨강을 누른 사람(범인)을 한 명씩 공개한다.
   * @returns {{ tiles: { id, at }[], suspenseAt, verdictAt, culpritsAt, culprits: { id, at }[], close, total }}
   */
  function revealPlan(result) {
    var close = closeness(result);
    var blues = result.picks.filter(function (p) { return p.choice === 'blue'; });
    var step = Math.max(TILE_MIN, Math.min(TILE_MAX, Math.floor(TILES_TOTAL / Math.max(1, blues.length))));
    var tiles = [];
    var suspenseAt = null;
    var t = 0;
    blues.forEach(function (p, k) {
      if (close === 'squeak' && k === blues.length - 1) {
        suspenseAt = t;
        t += SLOW_MS;
      }
      tiles.push({ id: p.id, at: t });
      t += step;
    });
    if (close === 'collapse') {
      suspenseAt = t;
      t += STALL_MS;
    }
    var verdictAt = t;
    t += VERDICT_MS;

    var culpritsAt = null;
    var culprits = [];
    var reds = result.picks.filter(function (p) { return p.choice === 'red'; });
    if (result.outcome === 'fail' && reds.length > 0) {
      culpritsAt = t;
      t += CULPRIT_LEAD_MS;
      reds.forEach(function (p) {
        culprits.push({ id: p.id, at: t });
        t += CULPRIT_GAP;
      });
    }
    return { tiles: tiles, suspenseAt: suspenseAt, verdictAt: verdictAt, culpritsAt: culpritsAt, culprits: culprits, close: close, total: t + AFTER_MS };
  }

  /** PC로 진행하는 방의 휴대폰이 결과를 보여주기까지 남은 시간 (서버가 알려준 공개 경과 시간 기준) */
  function phoneWaitMs(plan, revealAgeMs) {
    return Math.max(0, LEAD_MS + plan.verdictAt - revealAgeMs);
  }

  /** 개표판에 찍는 판정 도장 */
  function gaugeStamp(result) {
    var close = closeness(result);
    if (result.outcome === 'success') return { text: close === 'squeak' ? '턱걸이 성공' : '과반 성공', tone: 'live' };
    return { text: close === 'collapse' ? '1표 차 붕괴' : '붕괴', tone: 'out' };
  }

  var HEADLINES = {
    allBlue: ['[호외] 전원 파랑… 이 방에 배신자는 없다'],
    squeak: [
      '[호외] 파랑, 1표 차로 과반 턱걸이',
      '[속보] 아슬아슬… 파랑 {blue}명 겨우 살았다'
    ],
    success: [
      '[호외] 파랑 {blue}명 단결… 각 3점',
      '[속보] 믿음이 통했다, 파랑 과반 성공'
    ],
    allRed: ['[속보] 전원 빨강… 아무도 아무도 믿지 않았다'],
    collapse: [
      '[호외] 1표 차로 파랑 붕괴',
      '[속보] 과반까지 딱 한 표… 파랑 무너져'
    ],
    noBlue: ['[속보] 파랑 0명… 오늘은 믿음이 없는 날'],
    fail: [
      '[속보] 파랑 {blue}명뿐… {short}표 모자라 붕괴',
      '[호외] 믿음 부족, 파랑 과반 실패'
    ],
    finished: [
      '[호외] {names}, {score}점으로 우승',
      '[속보] 마지막 개표 끝… 우승은 {names}'
    ]
  };

  /** 라운드 결과 헤드라인. rnd는 0 이상 1 미만 (생략하면 무작위) */
  function roundHeadline(result, rnd) {
    var close = closeness(result);
    var list;
    if (result.outcome === 'success') {
      if (result.blueCount === result.total) list = HEADLINES.allBlue;
      else list = close === 'squeak' ? HEADLINES.squeak : HEADLINES.success;
    } else if (result.redCount === result.total) {
      list = HEADLINES.allRed;
    } else if (close === 'collapse') {
      list = HEADLINES.collapse;
    } else {
      list = result.blueCount === 0 ? HEADLINES.noBlue : HEADLINES.fail;
    }
    return logic.fill(logic.pickOne(list, rnd), { blue: result.blueCount, short: result.short });
  }

  /** 게임 종료 헤드라인 (1위가 여럿이면 함께) */
  function finalHeadline(ranking, rnd) {
    var first = ranking.filter(function (r) { return r.rank === 1; });
    return logic.fill(logic.pickOne(HEADLINES.finished, rnd), {
      names: first.map(function (r) { return r.nickname; }).join(', '),
      score: first[0].score
    });
  }

  /**
   * 휴대폰에 찍을 내 결과
   * @returns {{ text, tone: 'live'|'out'|'ink', desc }}
   */
  function myVerdict(result, meId) {
    var mine = result.picks.filter(function (p) { return p.id === meId; })[0];
    var choice = mine ? mine.choice : null;
    var success = result.outcome === 'success';
    if (choice === 'blue' && success) return { text: '+3', tone: 'live', desc: '파랑 과반 성공! 3점.' };
    if (choice === 'blue') {
      return {
        text: '0점',
        tone: 'out',
        desc: result.short === 1 ? '딱 1표가 모자랐어요. 범인은 빨강 중에 있어요.' : '파랑이 ' + result.short + '표 모자랐어요. 믿었는데…'
      };
    }
    if (choice === 'red' && closeness(result) === 'collapse') {
      return { text: '범인', tone: 'out', desc: '빨강 +1점. 그 1표가 당신이었을지도…' };
    }
    if (choice === 'red') return { text: '+1', tone: 'ink', desc: success ? '파랑은 성공했는데… 확실한 1점.' : '확실한 1점 챙겼어요.' };
    return { text: '0점', tone: 'ink', desc: '아무것도 안 눌렀어요.' };
  }

  /** 시상식 문구 ({value} 채우기) */
  function awardDesc(award) {
    return logic.fill(award.desc, { value: award.value });
  }

  /** 휴대폰 고르기 화면의 놀리는 한마디 (라운드마다 하나, 다시 그려도 같은 문구) */
  var TEASES = [
    '표정 관리!',
    '눈 마주치지 마세요',
    '믿음은 3점, 의심은 1점',
    '파랑 가자던 사람이 제일 수상해요',
    '방금 고개 끄덕인 사람, 진심인가요?',
    '포커페이스 유지 중'
  ];
  function tease(round) {
    return TEASES[round % TEASES.length];
  }

  return {
    LEAD_MS: LEAD_MS,
    TILE_MIN: TILE_MIN,
    TILE_MAX: TILE_MAX,
    SLOW_MS: SLOW_MS,
    STALL_MS: STALL_MS,
    VERDICT_MS: VERDICT_MS,
    CULPRIT_LEAD_MS: CULPRIT_LEAD_MS,
    CULPRIT_GAP: CULPRIT_GAP,
    AFTER_MS: AFTER_MS,
    HEADLINES: HEADLINES,
    TEASES: TEASES,
    closeness: closeness,
    revealPlan: revealPlan,
    phoneWaitMs: phoneWaitMs,
    gaugeStamp: gaugeStamp,
    roundHeadline: roundHeadline,
    finalHeadline: finalHeadline,
    myVerdict: myVerdict,
    awardDesc: awardDesc,
    tease: tease
  };
});

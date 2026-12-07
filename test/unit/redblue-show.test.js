/**
 * 빨강 / 파랑 연출 계획과 문구 (public/game/redblue/show.js)
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Show = require('../../public/game/redblue/show.js');
const rules = require('../../lib/game/games/redblue/rules');

/** 'r' 빨강, 'b' 파랑, '-' 안 냄 → 서버 판정과 같은 결과 (닉네임은 id와 같게) */
function result(pattern) {
  const players = pattern.split('').map((_, i) => ({ id: 'p' + i }));
  const moves = pattern.split('')
    .map((c, i) => (c === '-' ? null : { player_id: 'p' + i, payload: { choice: c === 'r' ? 'red' : 'blue' } }))
    .filter(Boolean);
  const r = rules.resolveRound(players, moves);
  return { ...r, picks: r.picks.map((x) => ({ ...x, nickname: x.id })) };
}

test('아슬아슬 판단: 1표 차 성공 squeak, 1표 차 실패 collapse, 그 밖은 null', () => {
  assert.equal(Show.closeness(result('bbr')), 'squeak');
  assert.equal(Show.closeness(result('bbb')), null);
  assert.equal(Show.closeness(result('bbbrr')), 'squeak');
  assert.equal(Show.closeness(result('bbbbr')), null);
  assert.equal(Show.closeness(result('brr')), 'collapse');
  assert.equal(Show.closeness(result('rrr')), null);
  assert.equal(Show.closeness(result('bb--')), 'collapse', '안 낸 사람 때문에 무너져도 1표 차');
});

test('공개 계획: 파랑을 참가 순서대로 한 칸씩, 판정, 뒤처리 시간', () => {
  const plan = Show.revealPlan(result('bbbbr'));
  // 파랑 4명: 3600 / 4 = 900 → 최대 750
  assert.deepEqual(plan.tiles, [{ id: 'p0', at: 0 }, { id: 'p1', at: 750 }, { id: 'p2', at: 1500 }, { id: 'p3', at: 2250 }]);
  assert.equal(plan.close, null);
  assert.equal(plan.suspenseAt, null);
  assert.equal(plan.verdictAt, 3000);
  assert.equal(plan.culpritsAt, null, '성공하면 범인 공개 없음');
  assert.deepEqual(plan.culprits, []);
  assert.equal(plan.total, 3000 + Show.VERDICT_MS + Show.AFTER_MS);
});

test('공개 계획: 파랑이 많으면 간격을 줄이되 최소 간격은 지킨다', () => {
  const many = Show.revealPlan(result('bbbbbbbbbbbbbbb'));
  assert.equal(many.tiles[1].at - many.tiles[0].at, Show.TILE_MIN, '15칸: 3600/15=240 → 최소 380');
  const six = Show.revealPlan(result('bbbbbb'));
  assert.equal(six.tiles[1].at, 600, '6칸: 3600/6 = 600');
  assert.equal(Show.TILE_MAX, 750);
});

test('공개 계획: 1표 차 성공이면 과반선을 넘는 마지막 칸 앞에서 뜸', () => {
  const plan = Show.revealPlan(result('bbr'));
  assert.equal(plan.close, 'squeak');
  assert.deepEqual(plan.tiles, [{ id: 'p0', at: 0 }, { id: 'p1', at: 750 + Show.SLOW_MS }]);
  assert.equal(plan.suspenseAt, 750);
  assert.equal(plan.verdictAt, 750 + Show.SLOW_MS + 750);
  assert.equal(plan.culpritsAt, null);
});

test('공개 계획: 1표 차 실패면 과반선 앞에서 멈칫, 판정 뒤 범인(빨강)을 한 명씩', () => {
  const plan = Show.revealPlan(result('brbrr'));
  assert.equal(plan.close, 'collapse');
  assert.deepEqual(plan.tiles.map((x) => x.id), ['p0', 'p2']);
  assert.equal(plan.suspenseAt, 1500, '파랑 2칸 쌓은 뒤');
  assert.equal(plan.verdictAt, 1500 + Show.STALL_MS);
  assert.equal(plan.culpritsAt, plan.verdictAt + Show.VERDICT_MS);
  const first = plan.culpritsAt + Show.CULPRIT_LEAD_MS;
  assert.deepEqual(plan.culprits, [
    { id: 'p1', at: first },
    { id: 'p3', at: first + Show.CULPRIT_GAP },
    { id: 'p4', at: first + 2 * Show.CULPRIT_GAP }
  ]);
  assert.equal(plan.total, first + 3 * Show.CULPRIT_GAP + Show.AFTER_MS);
});

test('공개 계획: 크게 실패해도 범인 공개는 하되 뜸은 없다, 빨강이 없으면 범인 공개도 없다', () => {
  const big = Show.revealPlan(result('brrrr'));
  assert.equal(big.close, null);
  assert.equal(big.suspenseAt, null);
  assert.equal(big.verdictAt, 750);
  assert.equal(big.culprits.length, 4);
  const idle = Show.revealPlan(result('b----'));
  assert.equal(idle.culpritsAt, null);
  assert.deepEqual(idle.culprits, []);
  const none = Show.revealPlan(result('rrr'));
  assert.deepEqual(none.tiles, []);
  assert.equal(none.verdictAt, 0);
  assert.equal(none.culpritsAt, Show.VERDICT_MS);
});

test('휴대폰 기다리기: 진행 화면의 판정 순간까지 (이미 지났으면 0)', () => {
  const plan = { verdictAt: 3000 };
  assert.equal(Show.phoneWaitMs(plan, 0), Show.LEAD_MS + 3000);
  assert.equal(Show.phoneWaitMs(plan, 1000), Show.LEAD_MS + 2000);
  assert.equal(Show.phoneWaitMs(plan, 9999), 0);
  assert.equal(Show.LEAD_MS, 1100);
});

test('판정 도장', () => {
  assert.deepEqual(Show.gaugeStamp(result('bbb')), { text: '과반 성공', tone: 'live' });
  assert.deepEqual(Show.gaugeStamp(result('bbr')), { text: '턱걸이 성공', tone: 'live' });
  assert.deepEqual(Show.gaugeStamp(result('brr')), { text: '1표 차 붕괴', tone: 'out' });
  assert.deepEqual(Show.gaugeStamp(result('rrr')), { text: '붕괴', tone: 'out' });
});

test('헤드라인: 상황별 문구와 값 채우기', () => {
  assert.equal(Show.roundHeadline(result('bbb'), 0), '[호외] 전원 파랑… 이 방에 배신자는 없다');
  assert.equal(Show.roundHeadline(result('bbbrr'), 0), '[호외] 파랑, 1표 차로 과반 턱걸이');
  assert.equal(Show.roundHeadline(result('bbbrr'), 0.99), '[속보] 아슬아슬… 파랑 3명 겨우 살았다');
  assert.equal(Show.roundHeadline(result('bbbbr'), 0), '[호외] 파랑 4명 단결… 각 3점');
  assert.equal(Show.roundHeadline(result('bbbbr'), 0.99), '[속보] 믿음이 통했다, 파랑 과반 성공');
  assert.equal(Show.roundHeadline(result('rrr'), 0), '[속보] 전원 빨강… 아무도 아무도 믿지 않았다');
  assert.equal(Show.roundHeadline(result('brr'), 0), '[호외] 1표 차로 파랑 붕괴');
  assert.equal(Show.roundHeadline(result('brr'), 0.99), '[속보] 과반까지 딱 한 표… 파랑 무너져');
  assert.equal(Show.roundHeadline(result('rr---'), 0), '[속보] 파랑 0명… 오늘은 믿음이 없는 날');
  assert.equal(Show.roundHeadline(result('brrr-'), 0), '[속보] 파랑 1명뿐… 2표 모자라 붕괴');
  assert.equal(Show.roundHeadline(result('brrr-'), 0.99), '[호외] 믿음 부족, 파랑 과반 실패');
  assert.equal(typeof Show.roundHeadline(result('bbb')), 'string', 'rnd를 생략하면 무작위');
});

test('최종 헤드라인: 1위가 여럿이면 함께', () => {
  const ranking = [
    { nickname: '가', rank: 1, score: 12 },
    { nickname: '나', rank: 1, score: 12 },
    { nickname: '다', rank: 3, score: 5 }
  ];
  assert.equal(Show.finalHeadline(ranking, 0), '[호외] 가, 나, 12점으로 우승');
  assert.equal(Show.finalHeadline(ranking.slice(2).map((r) => ({ ...r, rank: 1 })), 0.99), '[속보] 마지막 개표 끝… 우승은 다');
});

test('내 결과: 파랑 성공·파랑 실패(1표 차·크게)·범인·빨강·안 냄', () => {
  assert.deepEqual(Show.myVerdict(result('bbr'), 'p0'), { text: '+3', tone: 'live', desc: '파랑 과반 성공! 3점.' });
  assert.deepEqual(Show.myVerdict(result('brr'), 'p0'), { text: '0점', tone: 'out', desc: '딱 1표가 모자랐어요. 범인은 빨강 중에 있어요.' });
  assert.deepEqual(Show.myVerdict(result('brrrr'), 'p0'), { text: '0점', tone: 'out', desc: '파랑이 2표 모자랐어요. 믿었는데…' });
  assert.deepEqual(Show.myVerdict(result('brr'), 'p1'), { text: '범인', tone: 'out', desc: '빨강 +1점. 그 1표가 당신이었을지도…' });
  assert.deepEqual(Show.myVerdict(result('bbr'), 'p2'), { text: '+1', tone: 'ink', desc: '파랑은 성공했는데… 확실한 1점.' });
  assert.deepEqual(Show.myVerdict(result('brrrr'), 'p1'), { text: '+1', tone: 'ink', desc: '확실한 1점 챙겼어요.' });
  assert.deepEqual(Show.myVerdict(result('bb-'), 'p2'), { text: '0점', tone: 'ink', desc: '아무것도 안 눌렀어요.' });
  assert.deepEqual(Show.myVerdict(result('bb--'), 'p3'), { text: '0점', tone: 'ink', desc: '아무것도 안 눌렀어요.' }, '1표 차 붕괴여도 안 누른 사람은 범인이 아니다');
  assert.deepEqual(Show.myVerdict(result('bbr'), 'nobody'), { text: '0점', tone: 'ink', desc: '아무것도 안 눌렀어요.' }, '늦게 들어와 결과에 없음');
});

test('시상식 문구와 놀리는 한마디', () => {
  assert.equal(Show.awardDesc({ desc: '파랑을 믿었다가 0점 {value}번', value: 4 }), '파랑을 믿었다가 0점 4번');
  assert.equal(Show.TEASES.length, 6);
  assert.equal(new Set(Show.TEASES).size, Show.TEASES.length, '문구가 겹치지 않는다');
  assert.ok(Show.TEASES.every((t) => t.length >= 6), '빈 문구 없음');
  assert.equal(Show.tease(0), '표정 관리!');
  assert.equal(Show.tease(0), Show.TEASES[0]);
  assert.equal(Show.tease(7), Show.TEASES[1]);
  assert.equal(Show.tease(3), Show.tease(3 + Show.TEASES.length));
});

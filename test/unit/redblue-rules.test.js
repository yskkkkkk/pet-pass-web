const test = require('node:test');
const assert = require('node:assert/strict');
const rules = require('../../lib/game/games/redblue/rules');

const players = (n) => Array.from({ length: n }, (_, i) => ({ id: 'p' + i }));
/** 'r' 빨강, 'b' 파랑, '-' 안 냄 */
const moves = (pattern) => pattern.split('')
  .map((c, i) => (c === '-' ? null : { player_id: 'p' + i, payload: { choice: c === 'r' ? 'red' : 'blue' } }))
  .filter(Boolean);
const resolve = (pattern) => rules.resolveRound(players(pattern.length), moves(pattern));

/* ───────── 기본 값 ───────── */

test('점수: 빨강 1, 파랑 3', () => {
  assert.equal(rules.RED, 'red');
  assert.equal(rules.BLUE, 'blue');
  assert.equal(rules.RED_POINTS, 1);
  assert.equal(rules.BLUE_POINTS, 3);
});

test('dataOf: 비어 있으면 0점, 있는 값은 그대로', () => {
  assert.deepEqual(rules.dataOf(undefined), { score: 0, stats: {} });
  assert.deepEqual(rules.dataOf({}), { score: 0, stats: {} });
  assert.deepEqual(rules.dataOf({ score: 0, stats: { red: 1 } }), { score: 0, stats: { red: 1 } });
  assert.deepEqual(rules.dataOf({ score: 7 }), { score: 7, stats: {} });
});

test('과반: 전체의 절반 초과 (짝수·홀수 인원)', () => {
  assert.deepEqual([3, 4, 5, 6, 7, 10, 15].map(rules.needOf), [2, 3, 3, 4, 4, 6, 8]);
});

test('선택 검사: 빨강·파랑만', () => {
  assert.equal(rules.parseChoice('red'), 'red');
  assert.equal(rules.parseChoice('blue'), 'blue');
  for (const bad of ['RED', 'green', '', null, undefined, 1, ['red']]) {
    assert.throws(() => rules.parseChoice(bad), (e) => e.status === 400 && e.message === '빨강 또는 파랑을 골라 주세요.', String(bad));
  }
});

test('pointsOf: 빨강은 늘 1, 파랑은 성공해야 3, 안 냄은 0', () => {
  assert.equal(rules.pointsOf('red', true), 1);
  assert.equal(rules.pointsOf('red', false), 1);
  assert.equal(rules.pointsOf('blue', true), 3);
  assert.equal(rules.pointsOf('blue', false), 0);
  assert.equal(rules.pointsOf(null, true), 0);
  assert.equal(rules.pointsOf(null, false), 0);
});

/* ───────── 판정 ───────── */

test('판정: 과반이면 파랑 성공 — 파랑 +3, 빨강 +1', () => {
  const r = resolve('bbr');
  assert.equal(r.outcome, 'success');
  assert.deepEqual(r.picks, [
    { id: 'p0', choice: 'blue', points: 3 },
    { id: 'p1', choice: 'blue', points: 3 },
    { id: 'p2', choice: 'red', points: 1 }
  ]);
  assert.deepEqual([r.total, r.need, r.blueCount, r.redCount, r.idleCount, r.short], [3, 2, 2, 1, 0, 0]);
});

test('판정: 정확히 절반은 과반이 아니다 (짝수 인원 경계)', () => {
  const r = resolve('bbrr');
  assert.equal(r.outcome, 'fail');
  assert.equal(r.short, 1);
  assert.deepEqual(r.picks.map((x) => x.points), [0, 0, 1, 1]);
  assert.equal(resolve('bbbr').outcome, 'success', '4명 중 3명');
});

test('판정: 홀수 인원 경계 (5명 중 3명 성공, 2명 실패)', () => {
  assert.equal(resolve('bbbrr').outcome, 'success');
  const fail = resolve('bbrrr');
  assert.equal(fail.outcome, 'fail');
  assert.equal(fail.short, 1);
});

test('판정: 안 낸 사람도 분모에 들어간다 (4명 중 파랑 2, 안 냄 2 → 실패)', () => {
  const r = resolve('bb--');
  assert.equal(r.outcome, 'fail');
  assert.deepEqual([r.total, r.need, r.blueCount, r.redCount, r.idleCount, r.short], [4, 3, 2, 0, 2, 1]);
  assert.deepEqual(r.picks.map((x) => [x.choice, x.points]), [['blue', 0], ['blue', 0], [null, 0], [null, 0]]);
});

test('판정: 전원 빨강·전원 파랑·아무도 안 냄', () => {
  const red = resolve('rrr');
  assert.deepEqual([red.outcome, red.blueCount, red.redCount, red.short], ['fail', 0, 3, 2]);
  assert.deepEqual(red.picks.map((x) => x.points), [1, 1, 1]);
  const blue = resolve('bbbbbbbbbb');
  assert.deepEqual([blue.outcome, blue.blueCount, blue.need], ['success', 10, 6]);
  assert.ok(blue.picks.every((x) => x.points === 3));
  const none = resolve('---');
  assert.deepEqual([none.outcome, none.idleCount, none.short], ['fail', 3, 2]);
});

test('판정: 저장된 값이 빨강·파랑이 아니면 안 낸 것으로, 참가자 아닌 제출은 무시', () => {
  const r = rules.resolveRound(players(3), [
    { player_id: 'p0', payload: { choice: 'green' } },
    { player_id: 'p1', payload: { choice: 'blue' } },
    { player_id: 'ghost', payload: { choice: 'blue' } }
  ]);
  assert.deepEqual(r.picks.map((x) => x.choice), [null, 'blue', null]);
  assert.equal(r.blueCount, 1);
  assert.equal(r.outcome, 'fail');
});

/* ───────── 정산 ───────── */

const withData = (n, data = []) => players(n).map((p, i) => ({ ...p, data: data[i] }));

test('정산: 점수를 더하고 기록을 올린다 (성공한 라운드)', () => {
  const r = resolve('bbr-');
  assert.equal(r.outcome, 'fail', '4명 중 파랑 2는 실패');
  const ok = resolve('bbbr');
  const out = rules.settle(withData(4, [{ score: 2, stats: { red: 1 } }]), ok);
  assert.deepEqual(out, [
    { id: 'p0', data: { score: 5, stats: { red: 1, blueWins: 1 } } },
    { id: 'p1', data: { score: 3, stats: { blueWins: 1 } } },
    { id: 'p2', data: { score: 3, stats: { blueWins: 1 } } },
    { id: 'p3', data: { score: 1, stats: { red: 1 } } }
  ]);
});

test('정산: 1표 차로 무너지면 빨강은 모두 범인, 파랑은 배신당함, 안 낸 사람은 잠수', () => {
  const out = rules.settle(withData(5), resolve('bbrr-'));
  assert.deepEqual(out.map((u) => u.data), [
    { score: 0, stats: { betrayed: 1 } },
    { score: 0, stats: { betrayed: 1 } },
    { score: 1, stats: { red: 1, betray: 1 } },
    { score: 1, stats: { red: 1, betray: 1 } },
    { score: 0, stats: { idle: 1 } }
  ]);
});

test('정산: 2표 이상 모자라면 빨강은 범인이 아니다', () => {
  const out = rules.settle(withData(5), resolve('brrr-'));
  assert.deepEqual(out.map((u) => u.data.stats), [{ betrayed: 1 }, { red: 1 }, { red: 1 }, { red: 1 }, { idle: 1 }]);
});

/* ───────── 순위·시상식 ───────── */

test('순위: 점수 합계, 같으면 같은 순위', () => {
  const list = [
    { id: 'a', nickname: '가', data: { score: 3 } },
    { id: 'b', nickname: '나', data: { score: 5 } },
    { id: 'c', nickname: '다' },
    { id: 'd', nickname: '라', data: { score: 3 } }
  ];
  assert.deepEqual(rules.ranking(list), [
    { id: 'b', nickname: '나', score: 5, rank: 1 },
    { id: 'a', nickname: '가', score: 3, rank: 2 },
    { id: 'd', nickname: '라', score: 3, rank: 2 },
    { id: 'c', nickname: '다', score: 0, rank: 4 }
  ]);
});

test('시상식 정의: 기록 이름이 정산에서 올리는 이름과 같다, 쫄보상은 3번부터', () => {
  assert.deepEqual(rules.AWARDS.map((a) => a.stat), ['betray', 'betrayed', 'blueWins', 'red', 'idle']);
  assert.deepEqual(rules.AWARDS.map((a) => a.id), ['betray', 'betrayed', 'believer', 'coward', 'idle']);
  assert.equal(rules.AWARDS.find((a) => a.id === 'coward').min, 3);
  for (const a of rules.AWARDS) {
    assert.ok(a.title && a.desc.includes('{value}'), a.id);
  }
});

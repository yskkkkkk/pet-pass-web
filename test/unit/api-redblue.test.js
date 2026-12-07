/**
 * /api/game 빨강 / 파랑 흐름 — 서버 없이 핸들러를 직접 호출한다.
 */
const { api, pauseAt } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const handler = require('../../api/game');
const { getStore } = require('../../lib/game/store');

const { get, post } = api(handler);
const store = getStore();

async function newRoom(names = ['가', '나', '다'], settings) {
  const c = await post({ action: 'create', game: 'redblue' });
  assert.equal(c.status, 200);
  const { code, hostToken } = c.body;
  if (settings) assert.equal((await post({ action: 'settings', code, hostToken, settings })).status, 200);
  const tokens = [];
  for (const n of names) {
    const j = await post({ action: 'join', code, nickname: n });
    assert.equal(j.status, 200, `join ${n}`);
    tokens.push(j.body.playerToken);
  }
  return { code, hostToken, tokens };
}

async function started(names, settings) {
  const room = await newRoom(names, settings);
  assert.equal((await host(room, 'start')).status, 200);
  return room;
}

const hostState = (room) => get({ action: 'state', code: room.code, hostToken: room.hostToken });
const playerState = (room, i) => get({ action: 'state', code: room.code, playerToken: room.tokens[i] });
const pick = (room, i, choice, extra = {}) => post({ action: 'pick', code: room.code, playerToken: room.tokens[i], choice, ...extra });
const host = (room, action) => post({ action, code: room.code, hostToken: room.hostToken });

/** 한 라운드: 'r' 빨강, 'b' 파랑, '-' 안 냄 → 공개 */
async function playRound(room, pattern) {
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] !== '-') assert.equal((await pick(room, i, pattern[i] === 'r' ? 'red' : 'blue')).status, 200);
  }
  assert.equal((await host(room, 'reveal')).status, 200);
}

test('방 만들기: 설정 기본값 (10라운드, PC 화면), 게임 정보', async () => {
  const r = await post({ action: 'create', game: 'redblue' });
  assert.equal(r.body.game, 'redblue');
  const s = (await get({ action: 'state', code: r.body.code, hostToken: r.body.hostToken })).body;
  assert.deepEqual(s.settings, { rounds: 10, screen: 'pc' });
  assert.deepEqual(s.room, { code: r.body.code, status: 'lobby', round: 0, rounds: 10, gen: 0 });
  assert.equal(s.need, 1, '참가자가 없으면 1');
  const info = await get({ action: 'info', code: r.body.code });
  assert.deepEqual(info.body, { code: r.body.code, game: 'redblue', path: '/game/redblue', status: 'lobby' });
});

test('휴대폰만으로 진행: 방장도 참가자로 들어가 같이 고른다', async () => {
  const r = await post({ action: 'create', game: 'redblue', settings: { screen: 'phone' }, nickname: '방장' });
  const { code, hostToken, playerToken } = r.body;
  for (const n of ['나', '다']) await post({ action: 'join', code, nickname: n });
  assert.equal((await post({ action: 'start', code, hostToken })).status, 200);
  assert.equal((await post({ action: 'pick', code, playerToken, choice: 'blue' })).status, 200);
  const me = (await get({ action: 'state', code, playerToken })).body;
  assert.equal(me.settings.screen, 'phone');
  assert.equal(me.me.choice, 'blue');
  assert.deepEqual(me.players.map((p) => [p.nickname, p.submitted]), [['방장', true], ['나', false], ['다', false]]);
});

test('대기실 상태: 모두 0점·1위, 결과 없음', async () => {
  const room = await newRoom(['가', '나', '다', '라']);
  const h = (await hostState(room)).body;
  assert.equal(h.role, 'host');
  assert.deepEqual(h.players.map((p) => [p.nickname, p.score, p.submitted]), [['가', 0, false], ['나', 0, false], ['다', 0, false], ['라', 0, false]]);
  assert.equal(h.need, 3);
  assert.deepEqual(h.ranking.map((r) => r.rank), [1, 1, 1, 1]);
  assert.deepEqual([h.result, h.revealAgeMs, h.submittedCount], [null, null, 0]);
  assert.deepEqual(h.history, []);
  assert.deepEqual(h.awards, []);
  const p = (await playerState(room, 2)).body;
  assert.equal(p.role, 'player');
  assert.deepEqual(p.me, { id: p.players[2].id, nickname: '다', score: 0, rank: 1, choice: null });
  assert.equal(p.playerCount, 4);
});

test('시작: 진행자만, 3명 이상, 한 번만. 게임 중에는 라운드 수를 못 바꾼다', async () => {
  const two = await newRoom(['가', '나'], { rounds: 7 });
  const few = await host(two, 'start');
  assert.equal(few.status, 409);
  assert.equal(few.body.error, '최소 3명이 있어야 시작할 수 있어요.');
  assert.equal((await post({ action: 'start', code: two.code, hostToken: 'x' })).status, 403);

  await post({ action: 'join', code: two.code, nickname: '다' });
  const ok = await host(two, 'start');
  assert.deepEqual(ok.body.room, { code: two.code, status: 'playing', round: 1, rounds: 7, gen: 1 });
  const again = await host(two, 'start');
  assert.equal(again.status, 409);
  assert.equal(again.body.error, '이미 게임이 시작됐어요.');
  assert.equal((await post({ action: 'settings', code: two.code, hostToken: two.hostToken, settings: { rounds: 12 } })).status, 409, '게임 중에는 설정을 못 바꾼다');
  assert.equal((await hostState(two)).body.room.rounds, 7);
  assert.equal((await post({ action: 'join', code: two.code, nickname: '늦은이' })).status, 409);
});

test('참가: 최대 15명, 라운드 수는 5~15', async () => {
  const names = Array.from({ length: 15 }, (_, i) => '사람' + i);
  const room = await newRoom(names);
  const full = await post({ action: 'join', code: room.code, nickname: '열여섯' });
  assert.equal(full.status, 409);
  assert.equal(full.body.error, '방 인원이 가득 찼어요.');
  for (const rounds of [4, 16, 5.5]) {
    assert.equal((await post({ action: 'settings', code: room.code, hostToken: room.hostToken, settings: { rounds } })).status, 400, String(rounds));
  }
});

test('고르기: 검사 — 빨강·파랑만, 참가자만, 고르는 중에만, 지난 라운드 거절, 바꾸기 가능', async () => {
  const room = await newRoom(['가', '나', '다']);
  const early = await pick(room, 0, 'red');
  assert.equal(early.status, 409);
  assert.equal(early.body.error, '지금은 제출할 수 없어요.');
  await host(room, 'start');

  const bad = await pick(room, 0, 'green');
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, '빨강 또는 파랑을 골라 주세요.');
  assert.equal((await post({ action: 'pick', code: room.code, playerToken: 'x', choice: 'red' })).status, 403);

  const ok = await pick(room, 0, 'red', { round: 1 });
  assert.deepEqual([ok.status, ok.body], [200, { ok: true, choice: 'red' }]);
  assert.equal((await pick(room, 0, 'blue')).status, 200, '공개 전에는 바꿀 수 있다');
  assert.equal((await playerState(room, 0)).body.me.choice, 'blue');
  const stale = await pick(room, 1, 'red', { round: 2 });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error, '이미 지난 라운드예요.');
});

test('고르는 중 비밀: 진행 화면과 다른 참가자에게는 색 없이 "냈다"만', async () => {
  const room = await started(['가', '나', '다', '라']);
  await pick(room, 0, 'blue');
  await pick(room, 1, 'red');
  for (const state of [(await hostState(room)).body, (await playerState(room, 2)).body]) {
    const text = JSON.stringify({ ...state, me: undefined });
    assert.doesNotMatch(text, /"choice":"(red|blue)"/);
    assert.deepEqual(state.players.map((p) => p.submitted), [true, true, false, false]);
    assert.equal(state.submittedCount, 2);
    assert.equal(state.need, 3);
    assert.equal(state.result, null);
  }
  assert.equal((await playerState(room, 2)).body.me.choice, null);
  assert.equal((await playerState(room, 1)).body.me.choice, 'red', '본인 것만');
});

test('공개: 진행자만, 판정·점수·기록 반영, 공개 뒤에는 모두의 선택 공개, 두 번 공개해도 한 번만', async () => {
  const room = await started(['가', '나', '다', '라']);
  await pick(room, 0, 'blue');
  await pick(room, 1, 'blue');
  await pick(room, 2, 'red');
  assert.equal((await post({ action: 'reveal', code: room.code, hostToken: 'x' })).status, 403);
  const r = await host(room, 'reveal');
  assert.equal(r.status, 200);
  assert.equal(r.body.room.status, 'revealed');
  const twice = await host(room, 'reveal');
  assert.equal(twice.status, 409);
  assert.equal(twice.body.error, '고르는 중인 라운드가 없어요.');

  const h = (await hostState(room)).body;
  assert.equal(h.result.round, 1);
  assert.equal(h.result.outcome, 'fail');
  assert.deepEqual([h.result.total, h.result.need, h.result.blueCount, h.result.redCount, h.result.idleCount, h.result.short], [4, 3, 2, 1, 1, 1]);
  assert.deepEqual(h.result.picks.map((x) => [x.nickname, x.choice, x.points]), [['가', 'blue', 0], ['나', 'blue', 0], ['다', 'red', 1], ['라', null, 0]]);
  assert.deepEqual(h.players.map((p) => [p.score, p.submitted]), [[0, false], [0, false], [1, false], [0, false]]);
  assert.deepEqual(h.ranking.map((x) => [x.nickname, x.rank]), [['다', 1], ['가', 2], ['나', 2], ['라', 2]]);
  assert.deepEqual(h.history, [{ round: 1, outcome: 'fail', blueCount: 2, need: 3, total: 4 }]);
  assert.ok(h.revealAgeMs >= 0 && h.revealAgeMs < 1000);
  assert.equal(h.submittedCount, 0);
  assert.deepEqual(h.awards, [], '시상식은 끝난 뒤에만');

  const p = (await playerState(room, 0)).body;
  assert.equal(p.result.picks[2].choice, 'red');
  assert.deepEqual([p.me.score, p.me.rank, p.me.choice], [0, 2, null]);
});

test('공개: 판정과 저장 사이에 다른 공개가 끼어들면 409, 점수는 한 번만', async (t) => {
  const room = await started(['가', '나', '다']);
  await pick(room, 0, 'red');
  const original = store.updateRoom;
  let first = true;
  store.updateRoom = async (c, patch, where) => {
    if (first && patch.status !== 'closing') {
      first = false;
      await original(c, { status: 'revealed' });
    }
    return original(c, patch, where);
  };
  t.after(() => { store.updateRoom = original; });
  const r = await host(room, 'reveal');
  assert.equal(r.status, 409);
  assert.equal(r.body.error, '이미 결과가 공개됐어요.');
});

test('공개: 마감 중으로 잠그기 직전에 다른 공개가 먼저 끝나면 409', async (t) => {
  const room = await started(['가', '나', '다']);
  const original = store.updateRoom;
  store.updateRoom = async (c, patch, where) => {
    if (patch.status === 'closing') await original(c, { status: 'revealed' });
    return original(c, patch, where);
  };
  t.after(() => { store.updateRoom = original; });
  const r = await host(room, 'reveal');
  assert.equal(r.status, 409);
  assert.equal(r.body.error, '이미 결과가 공개됐어요.');
});

test('공개 시각: 서버 시계 기준으로 몇 ms 지났는지, 시계가 거꾸로 가도 0', async (t) => {
  const room = await started(['가', '나', '다']);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  await host(room, 'reveal');
  Date.now.mock.mockImplementation(() => now + 2500);
  assert.equal((await hostState(room)).body.revealAgeMs, 2500);
  Date.now.mock.mockImplementation(() => now - 50);
  assert.equal((await playerState(room, 0)).body.revealAgeMs, 0);
});

test('다음 라운드: 공개 뒤에만, 한 번만. 판정과 공개 시각을 비운다', async (t) => {
  const room = await started(['가', '나', '다']);
  const early = await host(room, 'next');
  assert.equal(early.status, 409);
  assert.equal(early.body.error, '결과를 공개한 뒤에 다음 라운드로 넘어갈 수 있어요.');
  assert.equal((await post({ action: 'next', code: room.code, hostToken: 'x' })).status, 403);
  await playRound(room, 'bbr');
  const ok = await host(room, 'next');
  assert.deepEqual(ok.body.room, { code: room.code, status: 'playing', round: 2, rounds: 10, gen: 1 });
  const h = (await hostState(room)).body;
  assert.deepEqual([h.result, h.revealAgeMs], [null, null]);
  assert.equal(h.history.length, 1, '지난 결과 요약은 남긴다');
  assert.deepEqual(h.players.map((p) => p.score), [3, 3, 1]);
  assert.equal((await playerState(room, 0)).body.me.choice, null, '새 라운드는 새로 고른다');
  assert.equal((await pick(room, 0, 'red', { round: 1 })).status, 409);

  // 검사와 저장 사이에 다른 요청이 먼저 넘기면 409
  await host(room, 'reveal');
  const original = store.updateRoom;
  store.updateRoom = async (c, patch, where) => {
    await original(c, { status: 'playing' });
    return original(c, patch, where);
  };
  t.after(() => { store.updateRoom = original; });
  const raced = await host(room, 'next');
  assert.equal(raced.status, 409);
  assert.equal(raced.body.error, '이미 다음 라운드로 넘어갔어요.');
});

test('끝까지: 마지막 라운드를 공개하면 종료, 최종 순위와 시상식', async () => {
  const room = await started(['가', '나', '다'], { rounds: 5 });
  const rounds = ['bbr', 'brr', 'rr-', 'brb', 'bbb'];
  for (let i = 0; i < rounds.length; i++) {
    await playRound(room, rounds[i]);
    if (i < rounds.length - 1) {
      assert.equal((await hostState(room)).body.room.status, 'revealed');
      await host(room, 'next');
    }
  }
  const h = (await hostState(room)).body;
  assert.equal(h.room.status, 'finished');
  assert.equal(h.result.round, 5, '끝난 뒤에도 마지막 라운드 결과를 보여준다');
  assert.equal(h.result.outcome, 'success');
  assert.equal(h.result.picks[0].nickname, '가');
  assert.equal((await host(room, 'next')).status, 409, '끝난 뒤에는 다음이 없다');
  // 가: 3+0+1+3+3=10, 나: 3+1+1+1+3=9, 다: 1+1+0+3+3=8
  assert.deepEqual(h.ranking.map((r) => [r.nickname, r.score, r.rank]), [['가', 10, 1], ['나', 9, 2], ['다', 8, 3]]);
  assert.deepEqual(h.history.map((x) => x.outcome), ['success', 'fail', 'fail', 'success', 'success']);
  // 2라운드 brr: 1표 차 붕괴 → 빨강 둘(나·다)이 범인, 파랑(가)은 0점
  // 파랑 성공: 가 1·4·5라운드, 나 1·5, 다 4·5 / 빨강: 가 1번, 나 3번(2·3·4), 다 2번 / 안 냄: 다 3라운드
  assert.deepEqual(h.awards.map((a) => [a.id, a.winners, a.value]), [
    ['betray', ['나', '다'], 1],
    ['betrayed', ['가'], 1],
    ['believer', ['가'], 3],
    ['coward', ['나'], 3],
    ['idle', ['다'], 1]
  ]);
  const p = (await playerState(room, 2)).body;
  assert.deepEqual([p.me.score, p.me.rank], [8, 3]);
  assert.equal(p.awards.length, h.awards.length);
});

test('처음부터: 진행자만, 대기실로 돌아가 점수·선택을 지운다', async () => {
  const room = await started(['가', '나', '다']);
  await playRound(room, 'bbr');
  assert.equal((await post({ action: 'restart', code: room.code, hostToken: 'x' })).status, 403);
  const r = await host(room, 'restart');
  assert.deepEqual(r.body.room, { code: room.code, status: 'lobby', round: 0, rounds: 10, gen: 1 });
  assert.deepEqual(await store.listMoves(room.code, 1), []);
  const h = (await hostState(room)).body;
  assert.deepEqual(h.players.map((p) => p.score), [0, 0, 0]);
  assert.deepEqual([h.history, h.result], [[], null]);
  assert.equal((await post({ action: 'join', code: room.code, nickname: '새사람' })).status, 200, '대기실이라 다시 참가 가능');
});

test('판 번호: 새 판마다 올라가고, 지난 판 번호를 붙인 늦은 선택은 거절', async () => {
  const room = await started(['가', '나', '다']);
  assert.equal((await pick(room, 0, 'blue', { round: 1, gen: 1 })).status, 200);
  await host(room, 'reveal');
  await host(room, 'restart');
  await host(room, 'start');
  const late = await pick(room, 0, 'blue', { round: 1, gen: 1 });
  assert.equal(late.status, 409);
  assert.equal(late.body.error, '이미 지난 라운드예요.');
  assert.equal((await playerState(room, 0)).body.me.choice, null);
  assert.equal((await pick(room, 0, 'blue', { round: 1, gen: 2 })).status, 200);
});

test('마감과 겹친 선택: 잠그기 전에 저장됐으면 결과에 반영, 잠근 뒤면 거절', async (t) => {
  const room = await started(['가', '나', '다']);
  await pick(room, 0, 'blue');
  const gate = pauseAt(store, 'listMoves');
  t.after(gate.restore);
  const revealing = host(room, 'reveal');
  await gate.reached;
  const late = await pick(room, 1, 'blue');
  assert.equal(late.status, 409, '마감 중이라 거절');
  gate.resume();
  const done = await revealing;
  assert.equal(done.status, 200);
  const h = (await hostState(room)).body;
  assert.equal(h.result.blueCount, 1);
  assert.equal(h.result.outcome, 'fail');
});

test('마감 중 상태는 화면에 고르는 중으로 보이고, 중간에 멈춘 공개는 다시 눌러 끝낼 수 있다', async (t) => {
  const room = await started(['가', '나', '다']);
  await pick(room, 0, 'red');
  const original = store.listMoves;
  let calls = 0;
  store.listMoves = async (...args) => {
    calls++;
    if (calls === 1) throw new Error('DB 끊김');
    return original.apply(store, args);
  };
  t.after(() => { store.listMoves = original; });
  const { error } = console;
  console.error = () => {};
  const failed = await host(room, 'reveal');
  console.error = error;
  assert.equal(failed.status, 500);
  assert.equal((await store.getRoom(room.code)).status, 'closing');
  const h = (await hostState(room)).body;
  assert.equal(h.room.status, 'playing');
  assert.equal(h.submittedCount, 1, '마감 중에도 낸 사람 수를 보여준다');
  const again = await host(room, 'reveal');
  assert.equal(again.status, 200);
  assert.equal(again.body.room.status, 'revealed');
});

test('다른 게임 전용 요청은 거절: 경매 방에 빨강/파랑 고르기, 빨강/파랑 방에 입찰', async () => {
  const auction = (await post({ action: 'create', game: 'auction' })).body;
  const onAuction = await post({ action: 'pick', code: auction.code, choice: 'red' });
  assert.equal(onAuction.status, 400);
  assert.equal(onAuction.body.error, '알 수 없는 요청입니다.');
  const room = await newRoom(['가']);
  const onRedBlue = await post({ action: 'bid', code: room.code, playerToken: room.tokens[0], bid: 1 });
  assert.equal(onRedBlue.status, 400);
});

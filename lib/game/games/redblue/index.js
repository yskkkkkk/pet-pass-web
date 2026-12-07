/**
 * 빨강 / 파랑 — 서버 쪽 동작
 * api/game.js가 방의 게임 종류를 보고 이 모듈로 넘긴다. (ctx 형식은 api/game.js 참고)
 *
 * 방 상태: lobby(대기실) → playing(고르는 중) → revealed(결과 공개) → playing … → finished(마지막 라운드 공개)
 * room.state: { rounds: 라운드 수(시작할 때 고정), history: 라운드별 결과 요약, revealedAt: 공개 시각(ms), gen: 판 번호,
 *               players: { 참가자 id: { score, stats } } }
 * room.last_result: 방금 공개한 라운드의 판정. 다음 라운드를 시작하면 비운다
 *
 * 점수는 블라인드 경매처럼 방 한 줄(state.players)에 두고, 공개가 "판정 + 정산"을 조건부 쓰기 한 번으로 끝낸다.
 * 선택은 판 번호가 붙은 칸(round.moveKind)에 저장해서, 늦게 저장된 지난 판 선택은 읽히지 않는다.
 *
 * 비밀 지키기: 고르는 중에는 누가 냈는지만 내보낸다. 무슨 색인지는 공개 전까지 본인 화면 말고는 어떤 응답에도 넣지 않는다.
 */
const { HttpError, genOf } = require('../../core');
const { beginClose, listRoundMoves, submitMove, transition } = require('../../round');
const { pickAwards } = require('../../awards');
const rules = require('./rules');

/** 참가자별 점수·기록 (방 한 줄에 있다). 게임 시작 전이면 비어 있다 */
function dataOf(room, playerId) {
  const all = (room.state && room.state.players) || {};
  return all[playerId];
}

/** 순위·시상식·정산 함수가 쓰는 { ...참가자, data } 모양 */
function withData(room, players) {
  return players.map((p) => ({ ...p, data: dataOf(room, p.id) }));
}

function isRevealed(room) {
  return room.status === 'revealed' || room.status === 'finished';
}

/** 고르는 중 (마감 중 closing은 잠깐이라 화면에는 고르는 중으로 보여준다) */
function isPicking(room) {
  return room.status === 'playing' || room.status === 'closing';
}

function roundsOf(room) {
  return (room.state && room.state.rounds) || Number(room.settings.rounds);
}

function publicRoom(room) {
  const status = room.status === 'closing' ? 'playing' : room.status;
  return { code: room.code, status, round: room.round, rounds: roundsOf(room), gen: genOf(room) };
}

/** 공개된 판정 (공개 전이면 null). 선택마다 닉네임을 붙인다 (게임 중에는 내보내기가 없어 참가자가 그대로다) */
function publicResult(room, players) {
  if (!isRevealed(room)) return null;
  const names = new Map(players.map((p) => [p.id, p.nickname]));
  const r = room.last_result;
  return { ...r, picks: r.picks.map((x) => ({ ...x, nickname: names.get(x.id) })) };
}

/** 공개한 지 몇 ms 지났는지 (서버 시계 기준 — 휴대폰 시계가 틀려도 연출 시간이 맞는다). 고르는 중에는 null */
function revealAge(room) {
  const at = room.state && room.state.revealedAt;
  return at ? Math.max(0, Date.now() - at) : null;
}

/* ───────────── actions ───────────── */

async function start(ctx) {
  const { store, room } = ctx;
  ctx.requireHost();
  // 대기실이 아니면 아래 transition이 409로 막는다
  const players = await store.listPlayers(room.code);
  const min = ctx.game.info.minPlayers;
  if (players.length < min) throw new HttpError(409, `최소 ${min}명이 있어야 시작할 수 있어요.`);

  await transition(ctx, {
    status: 'playing',
    round: 1,
    last_result: null,
    state: { rounds: Number(room.settings.rounds), history: [], revealedAt: null, gen: genOf(room) + 1, players: {} }
  }, ['lobby'], '이미 게임이 시작됐어요.');
  return { room: publicRoom(ctx.room) };
}

async function pick(ctx) {
  const choice = rules.parseChoice(ctx.body.choice);
  await submitMove(ctx, { payload: { choice } });
  return { ok: true, choice };
}

async function reveal(ctx) {
  const { store, room } = ctx;
  ctx.requireHost();
  if (!isPicking(room)) throw new HttpError(409, '고르는 중인 라운드가 없어요.');

  // 1) 마감 중으로 잠근다 → 이후 도착한 선택은 DB가 거절. 2) 그다음에 선택을 읽어 판정한다
  await beginClose(ctx, ['playing'], '이미 결과가 공개됐어요.');
  const players = withData(room, await store.listPlayers(room.code));
  const result = rules.resolveRound(players, await listRoundMoves(store, room));
  const history = room.state.history.concat([{
    round: room.round,
    outcome: result.outcome,
    blueCount: result.blueCount,
    need: result.need,
    total: result.total
  }]);

  // 판정과 정산을 조건부 쓰기 한 번으로 (두 번 공개해도, 사이에 다른 요청이 끼어도 한 번만 반영)
  const settled = rules.settle(players, result);
  await transition(ctx, {
    status: room.round >= roundsOf(room) ? 'finished' : 'revealed',
    last_result: { round: room.round, ...result },
    state: { ...room.state, history, revealedAt: Date.now(), players: Object.fromEntries(settled.map((u) => [u.id, u.data])) }
  }, ['closing'], '이미 결과가 공개됐어요.');
  return { room: publicRoom(ctx.room) };
}

async function next(ctx) {
  const { room } = ctx;
  ctx.requireHost();
  if (room.status !== 'revealed') throw new HttpError(409, '결과를 공개한 뒤에 다음 라운드로 넘어갈 수 있어요.');
  await transition(ctx, {
    status: 'playing',
    round: room.round + 1,
    last_result: null,
    state: { ...room.state, revealedAt: null }
  }, ['revealed'], '이미 다음 라운드로 넘어갔어요.');
  return { room: publicRoom(ctx.room) };
}

async function restart(ctx) {
  const { store, room } = ctx;
  ctx.requireHost();
  await store.deleteMoves(room.code);
  // 점수는 방 한 줄에 있어서 state를 비우면 함께 비워진다.
  // 판 번호는 남겨 둔다 (다음 판 시작 때 올라가서, 지난 판의 늦은 선택이 새 판에 들어가지 않게)
  const updated = await store.updateRoom(room.code, { status: 'lobby', round: 0, last_result: null, state: { gen: genOf(room) } });
  return { room: publicRoom(updated) };
}

/* ───────────── 화면별 상태 ───────────── */

/**
 * 모두에게 보여도 되는 상태 (진행 화면과 휴대폰이 같은 것을 받는다 — 휴대폰만으로 진행할 때 휴대폰이 개표장이 된다)
 * 고르는 중에는 누가 냈는지만 있고 색은 없다.
 */
async function publicState(store, room) {
  const players = withData(room, await store.listPlayers(room.code));
  const moves = isPicking(room) ? await listRoundMoves(store, room) : [];
  const moveOf = new Map(moves.map((m) => [m.player_id, m.payload]));

  return {
    moveOf,
    view: {
      room: publicRoom(room),
      players: players.map((p) => ({ id: p.id, nickname: p.nickname, score: rules.dataOf(p.data).score, submitted: moveOf.has(p.id) })),
      need: rules.needOf(players.length),
      submittedCount: moves.length,
      history: (room.state && room.state.history) || [],
      ranking: rules.ranking(players),
      result: publicResult(room, players),
      revealAgeMs: revealAge(room),
      awards: room.status === 'finished' ? pickAwards(players, rules.AWARDS) : []
    }
  };
}

async function hostState({ store, room }) {
  const { view } = await publicState(store, room);
  return { role: 'host', ...view };
}

async function playerState({ store, room }, me) {
  const { view, moveOf } = await publicState(store, room);
  const mine = moveOf.get(me.id);
  return {
    role: 'player',
    ...view,
    me: {
      id: me.id,
      nickname: me.nickname,
      score: rules.dataOf(dataOf(room, me.id)).score,
      rank: view.ranking.find((r) => r.id === me.id).rank,
      choice: mine ? mine.choice : null
    },
    playerCount: view.players.length
  };
}

module.exports = {
  id: 'redblue',
  actions: { start, pick, reveal, next, restart },
  hostState,
  playerState
};

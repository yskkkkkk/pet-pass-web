/**
 * 빨강 / 파랑 규칙 (순수 함수 모음 — DB/HTTP 의존성 없음)
 *
 * - 라운드마다 각자 빨강 또는 파랑을 몰래 고른다.
 * - 빨강: 무조건 +1점.
 * - 파랑: 파랑을 고른 사람이 전체 참가자의 과반(절반 초과)이면 +3점, 아니면 0점.
 * - 안 고른 사람은 0점. 과반 계산의 분모(전체 참가자)에는 들어간다.
 * - 최종 순위는 점수 합계 (같으면 같은 순위).
 */
const { rankPlayers } = require('../../scoreboard');
const { bumpStat } = require('../../awards');
const { HttpError } = require('../../core');

const RED = 'red';
const BLUE = 'blue';
const RED_POINTS = 1;
const BLUE_POINTS = 3;

const AWARDS = [
  { id: 'betray', title: '통수왕', desc: '빨강을 눌러 파랑을 1표 차로 무너뜨렸어요 ({value}번)', stat: 'betray' },
  { id: 'betrayed', title: '순정파상', desc: '파랑을 믿었다가 0점 {value}번', stat: 'betrayed' },
  { id: 'believer', title: '파랑 신봉자', desc: '파랑 성공을 {value}번 함께했어요', stat: 'blueWins' },
  { id: 'coward', title: '쫄보상', desc: '빨강만 {value}번… 확실한 1점이 좋아요', stat: 'red', min: 3 },
  { id: 'idle', title: '잠수상', desc: '아무것도 안 누른 라운드 {value}번', stat: 'idle' }
];

/** 참가자 data (게임 시작 전이면 비어 있다) */
function dataOf(data) {
  const d = data || {};
  return { score: d.score === undefined ? 0 : d.score, stats: d.stats || {} };
}

/** 과반에 필요한 파랑 수: 전체의 절반 초과 (3명 → 2, 4명 → 3) */
function needOf(total) {
  return Math.floor(total / 2) + 1;
}

/** 고른 색 검사 */
function parseChoice(raw) {
  if (raw !== RED && raw !== BLUE) throw new HttpError(400, '빨강 또는 파랑을 골라 주세요.');
  return raw;
}

function pointsOf(choice, success) {
  if (choice === RED) return RED_POINTS;
  if (choice === BLUE && success) return BLUE_POINTS;
  return 0;
}

/**
 * 라운드 판정
 * @param {{ id }[]} players  방의 모든 참가자 (분모)
 * @param {{ player_id, payload: { choice } }[]} moves  제출된 선택
 * @returns {{
 *   outcome: 'success'|'fail',
 *   picks: { id, choice: 'red'|'blue'|null, points }[],
 *   total, need, blueCount, redCount, idleCount,
 *   short   과반까지 모자란 파랑 수 (성공이면 0)
 * }}
 */
function resolveRound(players, moves) {
  const choiceOf = new Map(moves.map((m) => [m.player_id, m.payload.choice]));
  const chosen = players.map((p) => {
    const c = choiceOf.get(p.id);
    return { id: p.id, choice: c === RED || c === BLUE ? c : null };
  });
  const blueCount = chosen.filter((x) => x.choice === BLUE).length;
  const redCount = chosen.filter((x) => x.choice === RED).length;
  const total = players.length;
  const need = needOf(total);
  const success = blueCount >= need;
  return {
    outcome: success ? 'success' : 'fail',
    picks: chosen.map((x) => ({ ...x, points: pointsOf(x.choice, success) })),
    total,
    need,
    blueCount,
    redCount,
    idleCount: total - blueCount - redCount,
    short: success ? 0 : need - blueCount
  };
}

/**
 * 판정 결과를 참가자 data(점수, 시상식 기록)에 반영한다.
 * 파랑이 1표 차로 무너졌으면 빨강을 누른 사람은 모두 "범인"이다 (누구든 파랑을 눌렀으면 성공했다).
 * @returns {{ id, data }[]}
 */
function settle(players, result) {
  const pickOf = new Map(result.picks.map((x) => [x.id, x]));
  const collapse = result.outcome === 'fail' && result.short === 1;
  return players.map((p) => {
    const { choice, points } = pickOf.get(p.id);
    const before = dataOf(p.data);
    let data = { ...before, score: before.score + points };
    if (choice === RED) data = bumpStat(data, 'red');
    if (choice === RED && collapse) data = bumpStat(data, 'betray');
    if (choice === BLUE) data = bumpStat(data, result.outcome === 'success' ? 'blueWins' : 'betrayed');
    if (choice === null) data = bumpStat(data, 'idle');
    return { id: p.id, data };
  });
}

/** 순위: 점수 합계 (같으면 같은 순위) */
function ranking(players) {
  return rankPlayers(players.map((p) => ({ id: p.id, nickname: p.nickname, score: dataOf(p.data).score })), { score: (r) => r.score });
}

module.exports = {
  RED,
  BLUE,
  RED_POINTS,
  BLUE_POINTS,
  AWARDS,
  dataOf,
  needOf,
  parseChoice,
  pointsOf,
  resolveRound,
  settle,
  ranking
};

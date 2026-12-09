// 3판 2선승 진행, 턴 제한 시간, +60초 아이템.
// 시간은 모두 밀리초이고, 함수마다 현재 시각(now)을 받아서 순수하게 계산한다.
// 그래서 서버(온라인)와 브라우저(한 화면, AI)가 같은 코드를 쓴다.

import { createGame, applyMove, isLegal, positionKey } from './rules.js';

export const TURN_MS = 60_000; // 한 턴 제한 시간
export const BONUS_MS = 60_000; // +60초 아이템
export const WINS_NEEDED = 2; // 3판 2선승
export const ROUND_BREAK_MS = 3_000; // 판과 판 사이 쉬는 시간
export const REPEAT_LIMIT = 3; // 같은 국면이 이만큼 나오면 무승부

// 같은 국면 횟수. 판 배치, 포로, 차례가 모두 같아야 같은 국면이다.
function freshSeen(game) {
  return { [positionKey(game)]: 1 };
}

export function createMatch({ now, firstPlayer = 0 }) {
  const game = createGame(firstPlayer);
  return {
    wins: [0, 0],
    round: 1,
    phase: 'playing', // 'playing' | 'roundOver' | 'matchOver'
    game,
    roundFirst: firstPlayer,
    seen: freshSeen(game),
    repeat: 1, // 지금 국면이 몇 번째로 나왔는가
    turnStartedAt: now,
    turnBudget: TURN_MS,
    bonusUsed: [false, false], // 이번 판에 +60초를 썼는가
    bonusActive: false, // 지금 턴에 +60초가 붙었는가
    results: [], // { winner, reason }
    nextRoundAt: null,
    matchWinner: null,
  };
}

export const deadline = (m) => m.turnStartedAt + m.turnBudget;
export const remaining = (m, now) => Math.max(0, deadline(m) - now);

function startTurn(m, now) {
  m.turnStartedAt = now;
  m.turnBudget = TURN_MS;
  m.bonusActive = false;
}

// winner가 null이면 무승부
function endRound(m, winner, reason, now) {
  m.results.push({ winner, reason });
  if (winner !== null) m.wins[winner] += 1;
  if (winner !== null && m.wins[winner] >= WINS_NEEDED) {
    m.phase = 'matchOver';
    m.matchWinner = winner;
    m.nextRoundAt = null;
  } else {
    m.phase = 'roundOver';
    m.nextRoundAt = now + ROUND_BREAK_MS;
  }
}

// 다음 판 선공. 이 게임은 완벽하게 두면 후공이 이기는 게임이라 후공이 유리하다.
//   1판 다음: 선후공을 바꾼다. 두 판 동안 누구나 후공을 한 번씩 한다.
//   무승부 다음: 선후공을 바꾼다.
//   그 밖: 직전 판에 진 쪽이 유리한 후공을 가져간다. 즉 직전 판 승자가 선공.
export function nextFirst(m) {
  const last = m.results[m.results.length - 1];
  if (m.round === 1 || last.winner === null) return 1 - m.roundFirst;
  return last.winner;
}

function startNextRound(m, now) {
  const first = nextFirst(m);
  m.round += 1;
  m.roundFirst = first;
  m.game = createGame(first);
  m.seen = freshSeen(m.game);
  m.repeat = 1;
  m.phase = 'playing';
  m.bonusUsed = [false, false];
  m.nextRoundAt = null;
  startTurn(m, now);
}

// 시간 흐름 처리. 시간 초과 패배와 다음 판 시작을 여기서 한다.
// 상태가 바뀌었으면 true.
export function tick(m, now) {
  if (m.phase === 'playing' && now >= deadline(m)) {
    endRound(m, 1 - m.game.turn, 'timeout', now);
    return true;
  }
  if (m.phase === 'roundOver' && now >= m.nextRoundAt) {
    startNextRound(m, now);
    return true;
  }
  return false;
}

// player가 수를 둔다. 성공하면 { ok: true }
export function play(m, player, mv, now) {
  tick(m, now);
  if (m.phase !== 'playing') return { ok: false, error: '지금은 둘 수 없어요.' };
  if (m.game.turn !== player) return { ok: false, error: '상대 차례예요.' };
  if (!isLegal(m.game, mv)) return { ok: false, error: '둘 수 없는 수예요.' };
  m.game = applyMove(m.game, mv);
  if (m.game.winner !== null) {
    endRound(m, m.game.winner, m.game.winReason, now);
    return { ok: true };
  }
  const key = positionKey(m.game);
  m.seen[key] = (m.seen[key] ?? 0) + 1;
  m.repeat = m.seen[key];
  if (m.repeat >= REPEAT_LIMIT) {
    endRound(m, null, 'repetition', now);
  } else {
    startTurn(m, now);
  }
  return { ok: true };
}

// +60초 아이템. 자기 차례에만, 한 판에 한 번.
export function useBonus(m, player, now) {
  tick(m, now);
  if (m.phase !== 'playing') return { ok: false, error: '지금은 쓸 수 없어요.' };
  if (m.game.turn !== player) return { ok: false, error: '내 차례에만 쓸 수 있어요.' };
  if (m.bonusUsed[player]) return { ok: false, error: '이번 판에는 이미 썼어요.' };
  m.bonusUsed[player] = true;
  m.bonusActive = true;
  m.turnBudget += BONUS_MS;
  return { ok: true };
}

// 이번 판 기권
export function resignRound(m, player, now) {
  tick(m, now);
  if (m.phase !== 'playing') return { ok: false, error: '지금은 기권할 수 없어요.' };
  endRound(m, 1 - player, 'resign', now);
  return { ok: true };
}

// 경기 전체 몰수 (온라인에서 상대가 나갔을 때)
export function forfeitMatch(m, loser, now) {
  if (m.phase === 'matchOver') return;
  const winner = 1 - loser;
  m.results.push({ winner, reason: 'leave' });
  m.wins[winner] = Math.max(m.wins[winner], WINS_NEEDED);
  m.phase = 'matchOver';
  m.matchWinner = winner;
  m.nextRoundAt = null;
  m.turnStartedAt = now;
}

export const REASON_TEXT = {
  capture: '왕을 잡았어요',
  invade: '왕이 적진에서 한 턴을 버텼어요',
  timeout: '시간이 다 됐어요',
  resign: '기권했어요',
  leave: '상대가 나갔어요',
  repetition: '같은 국면이 세 번 나왔어요',
};

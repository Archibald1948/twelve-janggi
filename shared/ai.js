// 십이장기 AI. 네가맥스 + 알파베타 + 전치표 + 반복 심화.

import {
  CELLS, KING, PAWN,
  legalMoves, applyMove, findKing, isEnemyZone, attackedBy, positionKey, xy, homeCol,
} from './rules.js';

const WIN = 100_000;
const BOARD_VALUE = { K: 0, R: 500, B: 420, P: 150, Q: 560 };
const HAND_VALUE = { R: 540, B: 460, P: 200 };

export const LEVELS = {
  easy: { label: '쉬움', depth: 2, noise: 260 },
  normal: { label: '보통', depth: 4, noise: 40 },
  hard: { label: '어려움', timeMs: 1400, maxDepth: 40, noise: 0 },
};

class Timeout extends Error {}

// 수를 두는 쪽(g.turn) 입장의 점수
function evaluate(g) {
  const me = g.turn;
  const foe = 1 - me;
  const myKing = findKing(g, me);
  const foeKing = findKing(g, foe);

  // 내가 상대 왕을 잡을 수 있으면 사실상 이긴 판
  if (attackedBy(g, foeKing, me)) return WIN - 1;
  // 상대 왕이 내 진영에 있는데 못 잡으면 내 수가 끝나는 순간 진다
  if (isEnemyZone(foeKing, foe)) return -(WIN - 1);

  let score = 0;
  for (let i = 0; i < CELLS; i++) {
    const p = g.board[i];
    if (!p) continue;
    const sign = p.o === me ? 1 : -1;
    score += sign * BOARD_VALUE[p.t];
    // 자는 앞으로 나갈수록 후에 가까워진다
    if (p.t === PAWN) {
      const dist = Math.abs(xy(i)[0] - homeCol(p.o));
      score += sign * dist * 25;
    }
  }
  for (const h of g.hands[me]) score += HAND_VALUE[h.t];
  for (const h of g.hands[foe]) score -= HAND_VALUE[h.t];

  // 왕 전진: 적진에 가까울수록 위협이 된다. 다만 공격받는 왕은 감점.
  const advance = (k, o) => Math.abs(xy(k)[0] - homeCol(o));
  score += advance(myKing, me) * 40 - advance(foeKing, foe) * 40;
  if (attackedBy(g, myKing, foe)) score -= 220;

  return score;
}

function orderMoves(g, moves, best) {
  const scoreOf = (mv) => {
    if (best && mv.kind === best.kind && mv.to === best.to && mv.from === best.from && mv.piece === best.piece) return 1e6;
    if (mv.kind === 'move') {
      const t = g.board[mv.to];
      if (t) return t.t === KING ? 5e5 : 1e4 + BOARD_VALUE[t.t] - BOARD_VALUE[g.board[mv.from].t] / 10;
      if (g.board[mv.from].t === PAWN && isEnemyZone(mv.to, g.turn)) return 5e3;
      return 0;
    }
    return -10;
  };
  return moves
    .map((mv) => ({ mv, s: scoreOf(mv) }))
    .sort((a, b) => b.s - a.s)
    .map((x) => x.mv);
}

export function createSearcher() {
  const tt = new Map();

  function search(root, { depth: fixedDepth, timeMs, maxDepth = 40, noise = 0 }) {
    const started = Date.now();
    const deadlineAt = timeMs ? started + timeMs : Infinity;
    let nodes = 0;
    const path = new Set();
    if (tt.size > 400_000) tt.clear();

    function negamax(g, depth, alpha, beta, ply) {
      if ((++nodes & 1023) === 0 && Date.now() > deadlineAt) throw new Timeout();
      if (g.winner !== null) return g.winner === g.turn ? WIN - ply : -(WIN - ply);
      if (depth <= 0) return evaluate(g);

      const key = positionKey(g);
      if (ply > 0 && path.has(key)) return 0; // 같은 국면 반복은 무승부로 본다

      const alpha0 = alpha;
      const hit = tt.get(key);
      if (hit && hit.depth >= depth && ply > 0) {
        const s = fromTT(hit.score, ply);
        if (hit.flag === 0) return s;
        if (hit.flag === 1 && s >= beta) return s;
        if (hit.flag === -1 && s <= alpha) return s;
      }

      const moves = orderMoves(g, legalMoves(g), hit?.best);
      if (!moves.length) return -(WIN - ply);

      path.add(key);
      let bestScore = -Infinity;
      let bestMove = moves[0];
      try {
        for (const mv of moves) {
          const s = -negamax(applyMove(g, mv), depth - 1, -beta, -alpha, ply + 1);
          if (s > bestScore) {
            bestScore = s;
            bestMove = mv;
          }
          if (s > alpha) alpha = s;
          if (alpha >= beta) break;
        }
      } finally {
        path.delete(key);
      }

      const flag = bestScore <= alpha0 ? -1 : bestScore >= beta ? 1 : 0;
      tt.set(key, { depth, score: toTT(bestScore, ply), flag, best: bestMove });
      return bestScore;
    }

    // 뿌리에서는 수마다 점수를 모은다 (쉬움 난이도의 무작위 선택용)
    function rootSearch(depth) {
      const key = positionKey(root);
      const moves = orderMoves(root, legalMoves(root), tt.get(key)?.best);
      const scored = [];
      let alpha = -Infinity;
      path.add(key);
      try {
        for (const mv of moves) {
          // 무작위성이 있으면 모든 수의 정확한 점수가 필요해서 창을 좁히지 않는다
          const beta = noise ? Infinity : -alpha + 1;
          const s = -negamax(applyMove(root, mv), depth - 1, -Infinity, beta, 1);
          scored.push({ mv, s });
          if (s > alpha) alpha = s;
        }
      } finally {
        path.delete(key);
      }
      scored.sort((a, b) => b.s - a.s);
      tt.set(key, { depth, score: scored[0].s, flag: 0, best: scored[0].mv });
      return scored;
    }

    if (fixedDepth) return { scored: rootSearch(fixedDepth), depth: fixedDepth, nodes };

    let done = null;
    let reached = 0;
    for (let d = 1; d <= maxDepth; d++) {
      try {
        done = rootSearch(d);
        reached = d;
        if (Math.abs(done[0].s) >= WIN - 100) break; // 승패가 보이면 그만
      } catch (e) {
        if (e instanceof Timeout) break;
        throw e;
      }
    }
    return { scored: done, depth: reached, nodes };
  }

  return { search };
}

const toTT = (s, ply) => (s > WIN - 1000 ? s + ply : s < -(WIN - 1000) ? s - ply : s);
const fromTT = (s, ply) => (s > WIN - 1000 ? s - ply : s < -(WIN - 1000) ? s + ply : s);

const shared = createSearcher();

export function chooseMove(g, level = 'normal', rng = Math.random) {
  const cfg = LEVELS[level] ?? LEVELS.normal;
  const { scored } = shared.search(g, cfg);
  if (!scored || !scored.length) return null;
  // 이기는 수나 지는 걸 막는 수는 무작위로 버리지 않는다
  if (!cfg.noise || Math.abs(scored[0].s) >= WIN - 1000) return scored[0].mv;
  let best = scored[0];
  let bestNoisy = -Infinity;
  for (const x of scored) {
    if (x.s <= -(WIN - 1000)) continue;
    const noisy = x.s + (rng() - 0.5) * 2 * cfg.noise;
    if (noisy > bestNoisy) {
      bestNoisy = noisy;
      best = x;
    }
  }
  return best.mv;
}


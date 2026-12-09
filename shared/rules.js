// 십이장기 규칙 엔진. 브라우저와 서버가 같은 파일을 쓴다.
//
// 판: 가로 4칸 x 세로 3칸. 칸 번호 = y * 4 + x (x: 0~3, y: 0~2)
// 0번 플레이어(홍)는 왼쪽 세로줄(x=0)이 진영이고 오른쪽(+x)을 바라본다.
// 1번 플레이어(녹)는 오른쪽 세로줄(x=3)이 진영이고 왼쪽(-x)을 바라본다.

export const COLS = 4;
export const ROWS = 3;
export const CELLS = COLS * ROWS;

export const KING = 'K'; // 왕(王)
export const ROOK = 'R'; // 장(將)
export const BISHOP = 'B'; // 상(相)
export const PAWN = 'P'; // 자(子)
export const PRINCE = 'Q'; // 후(侯)

export const GLYPH = { K: '王', R: '將', B: '相', P: '子', Q: '侯' };
export const NAME = { K: '왕', R: '장', B: '상', P: '자', Q: '후' };

// 각 말이 갈 수 있는 방향. [앞, 오른쪽] 기준의 상대 좌표.
// 앞 = 상대 진영 쪽, 오른쪽 = 말 주인이 상대를 바라볼 때의 오른손 쪽.
const ALL8 = [
  [1, -1], [1, 0], [1, 1],
  [0, -1], [0, 1],
  [-1, -1], [-1, 0], [-1, 1],
];
export const STEPS = {
  K: ALL8,
  R: [[1, 0], [-1, 0], [0, 1], [0, -1]],
  B: [[1, 1], [1, -1], [-1, 1], [-1, -1]],
  P: [[1, 0]],
  // 후: 대각선 뒤쪽 두 방향만 빼고 모두
  Q: [[1, -1], [1, 0], [1, 1], [0, -1], [0, 1], [-1, 0]],
};

// 홍은 +x를 바라보므로 오른쪽이 +y, 녹은 -x를 바라보므로 오른쪽이 -y.
// 즉 녹은 홍을 180도 돌린 것과 같다.
export function facing(owner) {
  return owner === 0 ? 1 : -1;
}

// 화면 기준 이동 벡터 [dx, dy] 목록
export function screenSteps(type, owner) {
  const d = facing(owner);
  return STEPS[type].map(([f, s]) => [f * d, s * d]);
}

export const xy = (i) => [i % COLS, Math.floor(i / COLS)];
export const idx = (x, y) => y * COLS + x;
export const inBounds = (x, y) => x >= 0 && x < COLS && y >= 0 && y < ROWS;

// owner의 진영 세로줄
export const homeCol = (owner) => (owner === 0 ? 0 : COLS - 1);
// owner 입장에서 상대 진영인가
export const isEnemyZone = (i, owner) => xy(i)[0] === homeCol(1 - owner);

export function createGame(firstPlayer = 0) {
  const board = new Array(CELLS).fill(null);
  let id = 0;
  const put = (x, y, t, o) => {
    board[idx(x, y)] = { t, o, id: id++ };
  };
  // 홍(왼쪽): 위에서부터 상, 왕, 장. 왕 앞에 자.
  put(0, 0, BISHOP, 0);
  put(0, 1, KING, 0);
  put(0, 2, ROOK, 0);
  put(1, 1, PAWN, 0);
  // 녹(오른쪽): 위에서부터 장, 왕, 상. 왕 앞에 자.
  put(3, 0, ROOK, 1);
  put(3, 1, KING, 1);
  put(3, 2, BISHOP, 1);
  put(2, 1, PAWN, 1);
  return {
    board,
    hands: [[], []], // 포로: { t, id }
    turn: firstPlayer,
    ply: 0,
    winner: null,
    winReason: null, // 'capture' | 'invade'
    last: null, // 직전 수 (화면 표시용)
  };
}

export function cloneGame(g) {
  return {
    board: g.board.map((p) => (p ? { ...p } : null)),
    hands: [g.hands[0].map((p) => ({ ...p })), g.hands[1].map((p) => ({ ...p }))],
    turn: g.turn,
    ply: g.ply,
    winner: g.winner,
    winReason: g.winReason,
    last: g.last ? { ...g.last } : null,
  };
}

// 한 칸에 놓인 말이 갈 수 있는 칸 목록
export function targetsFrom(g, from) {
  const p = g.board[from];
  if (!p) return [];
  const [x, y] = xy(from);
  const out = [];
  for (const [dx, dy] of screenSteps(p.t, p.o)) {
    const nx = x + dx;
    const ny = y + dy;
    if (!inBounds(nx, ny)) continue;
    const to = idx(nx, ny);
    const q = g.board[to];
    if (q && q.o === p.o) continue;
    out.push(to);
  }
  return out;
}

// 포로를 내려놓을 수 있는 칸: 빈칸이면서 상대 진영이 아닌 곳
export function dropTargets(g, owner) {
  const out = [];
  for (let i = 0; i < CELLS; i++) {
    if (!g.board[i] && !isEnemyZone(i, owner)) out.push(i);
  }
  return out;
}

// 수 표현
//   { kind: 'move', from, to }
//   { kind: 'drop', piece: 'R' | 'B' | 'P', to }
export function legalMoves(g) {
  if (g.winner !== null) return [];
  const me = g.turn;
  const moves = [];
  for (let i = 0; i < CELLS; i++) {
    const p = g.board[i];
    if (!p || p.o !== me) continue;
    for (const to of targetsFrom(g, i)) moves.push({ kind: 'move', from: i, to });
  }
  const kinds = new Set(g.hands[me].map((h) => h.t));
  if (kinds.size) {
    const spots = dropTargets(g, me);
    for (const t of kinds) for (const to of spots) moves.push({ kind: 'drop', piece: t, to });
  }
  return moves;
}

export function isLegal(g, mv) {
  if (!mv || g.winner !== null) return false;
  const me = g.turn;
  if (mv.kind === 'move') {
    if (!Number.isInteger(mv.from) || !Number.isInteger(mv.to)) return false;
    const p = g.board[mv.from];
    if (!p || p.o !== me) return false;
    return targetsFrom(g, mv.from).includes(mv.to);
  }
  if (mv.kind === 'drop') {
    if (!Number.isInteger(mv.to) || mv.to < 0 || mv.to >= CELLS) return false;
    if (!g.hands[me].some((h) => h.t === mv.piece)) return false;
    return !g.board[mv.to] && !isEnemyZone(mv.to, me);
  }
  return false;
}

// 수를 둔 새 상태를 돌려준다. 합법 여부는 호출하는 쪽에서 확인한다.
export function applyMove(g0, mv) {
  const g = cloneGame(g0);
  const me = g.turn;
  const foe = 1 - me;
  const last = { kind: mv.kind, from: mv.from ?? null, to: mv.to, captured: null, promoted: false, by: me };

  if (mv.kind === 'move') {
    const p = g.board[mv.from];
    const target = g.board[mv.to];
    if (target) {
      // 포로로 잡는다. 후는 자로 뒤집어서 가져온다.
      last.captured = target.t;
      g.hands[me].push({ t: target.t === PRINCE ? PAWN : target.t, id: target.id });
      if (target.t === KING) {
        g.winner = me;
        g.winReason = 'capture';
      }
    }
    g.board[mv.to] = p;
    g.board[mv.from] = null;
    if (p.t === PAWN && isEnemyZone(mv.to, me)) {
      p.t = PRINCE;
      last.promoted = true;
    }
  } else {
    const hi = g.hands[me].findIndex((h) => h.t === mv.piece);
    const [h] = g.hands[me].splice(hi, 1);
    g.board[mv.to] = { t: h.t, o: me, id: h.id };
  }

  // 왕 침투 승리: 상대 왕이 내 진영에 들어와 있는데 내가 이번 수로 잡지 못했다면,
  // 상대는 내 턴 하나를 버틴 셈이므로 상대가 이긴다.
  if (g.winner === null) {
    const foeKing = findKing(g, foe);
    if (foeKing !== -1 && isEnemyZone(foeKing, foe)) {
      g.winner = foe;
      g.winReason = 'invade';
    }
  }

  g.last = last;
  g.turn = foe;
  g.ply += 1;
  return g;
}

export function findKing(g, owner) {
  for (let i = 0; i < CELLS; i++) {
    const p = g.board[i];
    if (p && p.t === KING && p.o === owner) return i;
  }
  return -1;
}

// 지금 owner의 왕이 상대 진영에 들어가 한 턴 버티기를 하는 중인가
export function kingInvading(g, owner) {
  const k = findKing(g, owner);
  return k !== -1 && isEnemyZone(k, owner);
}

// 칸 i를 owner의 상대가 공격하고 있는가 (AI와 화면 경고에 쓴다)
export function attackedBy(g, i, attacker) {
  const [x, y] = xy(i);
  for (let j = 0; j < CELLS; j++) {
    const p = g.board[j];
    if (!p || p.o !== attacker) continue;
    const [px, py] = xy(j);
    for (const [dx, dy] of screenSteps(p.t, p.o)) {
      if (px + dx === x && py + dy === y) return true;
    }
  }
  return false;
}

// 위치 키 (반복 판정, AI 전치표용)
export function positionKey(g) {
  let s = '';
  for (const p of g.board) s += p ? (p.o ? p.t.toLowerCase() : p.t) : '.';
  const hand = (o) => g.hands[o].map((h) => h.t).sort().join('');
  return `${s}|${hand(0)}|${hand(1)}|${g.turn}`;
}

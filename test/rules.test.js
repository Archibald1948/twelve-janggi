import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, legalMoves, applyMove, idx, GLYPH, positionKey } from '../shared/rules.js';
import { createMatch, play, tick, useBonus, TURN_MS, BONUS_MS, ROUND_BREAK_MS } from '../shared/match.js';
import { chooseMove } from '../shared/ai.js';

const at = (g, x, y) => g.board[idx(x, y)];
const mv = (fx, fy, tx, ty) => ({ kind: 'move', from: idx(fx, fy), to: idx(tx, ty) });

test('처음 배치가 규칙과 같다', () => {
  const g = createGame(0);
  assert.equal(GLYPH[at(g, 0, 0).t], '相');
  assert.equal(GLYPH[at(g, 0, 1).t], '王');
  assert.equal(GLYPH[at(g, 0, 2).t], '將');
  assert.equal(GLYPH[at(g, 1, 1).t], '子');
  assert.equal(GLYPH[at(g, 3, 0).t], '將');
  assert.equal(GLYPH[at(g, 3, 1).t], '王');
  assert.equal(GLYPH[at(g, 3, 2).t], '相');
  assert.equal(GLYPH[at(g, 2, 1).t], '子');
});

test('첫 수: 자가 자를 잡고 포로가 된다', () => {
  let g = createGame(0);
  const moves = legalMoves(g);
  // 상 0(앞 대각선은 자가 막음), 왕 2(앞 대각선), 장 1(앞), 자 1
  assert.equal(moves.length, 4);
  g = applyMove(g, mv(1, 1, 2, 1));
  assert.deepEqual(g.hands[0].map((h) => h.t), ['P']);
  assert.equal(g.turn, 1);
});

test('자가 적진에 들어가면 후가 되고, 잡힌 후는 자로 돌아간다', () => {
  let g = createGame(0);
  g.board = g.board.map(() => null);
  g.board[idx(0, 1)] = { t: 'K', o: 0, id: 0 };
  g.board[idx(3, 0)] = { t: 'K', o: 1, id: 1 };
  g.board[idx(2, 2)] = { t: 'P', o: 0, id: 2 };
  g.board[idx(3, 1)] = { t: 'R', o: 1, id: 3 };
  g = applyMove(g, mv(2, 2, 3, 2));
  assert.equal(at(g, 3, 2).t, 'Q');
  g = applyMove(g, mv(3, 1, 3, 2));
  assert.deepEqual(g.hands[1].map((h) => h.t), ['P']);
});

test('포로는 상대 진영에 내려놓을 수 없다', () => {
  let g = createGame(0);
  g = applyMove(g, mv(1, 1, 2, 1));
  g = applyMove(g, mv(3, 0, 2, 0)); // 녹 장 이동
  const drops = legalMoves(g).filter((m) => m.kind === 'drop');
  assert.ok(drops.length > 0);
  assert.ok(drops.every((m) => m.to % 4 !== 3));
});

test('왕이 적진에서 한 턴 버티면 이긴다', () => {
  let g = createGame(0);
  g.board = g.board.map(() => null);
  g.board[idx(2, 0)] = { t: 'K', o: 0, id: 0 };
  g.board[idx(3, 2)] = { t: 'K', o: 1, id: 1 };
  g = applyMove(g, mv(2, 0, 3, 0)); // 홍 왕 적진 진입
  assert.equal(g.winner, null);
  g = applyMove(g, mv(3, 2, 2, 2)); // 녹이 못 잡음
  assert.equal(g.winner, 0);
  assert.equal(g.winReason, 'invade');
});

test('적진에 들어온 왕을 잡으면 잡은 쪽이 이긴다', () => {
  let g = createGame(0);
  g.board = g.board.map(() => null);
  g.board[idx(2, 0)] = { t: 'K', o: 0, id: 0 };
  g.board[idx(3, 1)] = { t: 'K', o: 1, id: 1 };
  g = applyMove(g, mv(2, 0, 3, 0));
  g = applyMove(g, mv(3, 1, 3, 0));
  assert.equal(g.winner, 1);
  assert.equal(g.winReason, 'capture');
});

test('시간 초과, +60초, 3판 2선승', () => {
  const m = createMatch({ now: 0, firstPlayer: 0 });
  assert.equal(useBonus(m, 1, 10).ok, false);
  assert.equal(useBonus(m, 0, 10).ok, true);
  assert.equal(useBonus(m, 0, 20).ok, false);
  tick(m, TURN_MS + BONUS_MS - 1);
  assert.equal(m.phase, 'playing');
  tick(m, TURN_MS + BONUS_MS);
  assert.equal(m.phase, 'roundOver');
  assert.deepEqual(m.wins, [0, 1]);
  const t2 = TURN_MS + BONUS_MS + ROUND_BREAK_MS;
  tick(m, t2);
  assert.equal(m.round, 2);
  assert.equal(m.game.turn, 1, '2판은 1판과 선후공을 바꾼다');
  assert.deepEqual(m.bonusUsed, [false, false]);
  assert.equal(play(m, 0, mv(1, 1, 2, 1), t2 + 1).ok, false, '후공은 먼저 못 둔다');
  tick(m, t2 + TURN_MS); // 녹 시간 초과 → 홍 승, 1:1
  assert.deepEqual(m.wins, [1, 1]);
  const t3 = t2 + TURN_MS + ROUND_BREAK_MS;
  tick(m, t3);
  assert.equal(m.round, 3);
  assert.equal(m.game.turn, 0, '3판은 2판 승자(홍)가 선공, 진 녹이 후공');
  tick(m, t3 + TURN_MS);
  assert.equal(m.phase, 'matchOver');
  assert.equal(m.matchWinner, 1);
});

test('같은 국면이 세 번 나오면 무승부, 다음 판은 선후공을 바꾼다', () => {
  const m = createMatch({ now: 0, firstPlayer: 0 });
  // 1판은 녹이 시간 초과로 지게 만든다 → 2판은 녹 선공
  tick(m, 0);
  play(m, 0, mv(0, 2, 1, 2), 1); // 홍 장 앞으로
  tick(m, 1 + TURN_MS); // 녹 시간 초과
  tick(m, 1 + TURN_MS + ROUND_BREAK_MS);
  assert.equal(m.round, 2);
  assert.equal(m.game.turn, 1);
  let t = 2 + TURN_MS + ROUND_BREAK_MS;
  // 녹 장, 홍 장이 제자리걸음을 두 번 반복하면 시작 국면이 세 번째로 나온다
  const loop = [
    [1, mv(3, 0, 2, 0)], [0, mv(0, 2, 1, 2)], [1, mv(2, 0, 3, 0)], [0, mv(1, 2, 0, 2)],
  ];
  for (let k = 0; k < 2; k++) {
    for (const [p, move] of loop) {
      assert.equal(m.phase, 'playing');
      assert.ok(play(m, p, move, t++).ok);
    }
    if (k === 0) assert.equal(m.repeat, 2, '두 번째 반복');
  }
  assert.equal(m.phase, 'roundOver');
  assert.deepEqual(m.results.at(-1), { winner: null, reason: 'repetition' });
  assert.deepEqual(m.wins, [1, 0], '무승부는 점수가 없다');
  tick(m, t + ROUND_BREAK_MS);
  assert.equal(m.round, 3);
  assert.equal(m.game.turn, 0, '무승부 다음 판은 선후공을 바꾼다');
});

test('AI는 잡을 수 있는 왕을 잡는다', () => {
  let g = createGame(0);
  g.board = g.board.map(() => null);
  g.board[idx(0, 0)] = { t: 'K', o: 0, id: 0 };
  g.board[idx(1, 1)] = { t: 'R', o: 0, id: 2 };
  g.board[idx(2, 1)] = { t: 'K', o: 1, id: 1 };
  for (const level of ['easy', 'normal', 'hard']) {
    const m = chooseMove(g, level);
    assert.deepEqual(m, mv(1, 1, 2, 1), level);
  }
});

test('어려움 AI가 제한 시간 안에 수를 고른다', () => {
  const g = createGame(1);
  const t = Date.now();
  const m = chooseMove(g, 'hard');
  assert.ok(m);
  assert.ok(Date.now() - t < 3000);
  assert.ok(positionKey(applyMove(g, m)));
});

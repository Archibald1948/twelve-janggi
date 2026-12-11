import {
  GLYPH, NAME, CELLS, STEPS, xy, screenSteps, targetsFrom, dropTargets,
  kingInvading, findKing, attackedBy, createGame, applyMove, isLegal,
} from '/shared/rules.js';
import {
  createMatch, play, tick, useBonus, resignRound, remaining, nextFirst, REASON_TEXT,
} from '/shared/match.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const TEAM = ['홍', '녹'];
const LEVEL_LABEL = { easy: '쉬움', normal: '보통', hard: '어려움' };
const LOW_MS = 5_000; // 이 시간 아래로 남으면 빨갛게
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

// ───────────── 화면 밝기 ─────────────

const themeQuery = matchMedia('(prefers-color-scheme: dark)');
function currentTheme() {
  return localStorage.getItem('tj-theme') ?? (themeQuery.matches ? 'dark' : 'light');
}
function applyTheme() {
  const t = currentTheme();
  document.documentElement.dataset.theme = t;
  // 앱으로 설치했을 때 상태 표시줄 색도 화면 밝기에 맞춘다
  for (const m of $$('meta[name="theme-color"]')) m.content = t === 'dark' ? '#121614' : '#e4e6e2';
  for (const b of $$('[data-action="theme"] i')) {
    b.className = `ph-bold ${t === 'dark' ? 'ph-sun' : 'ph-moon'}`;
  }
}
themeQuery.addEventListener('change', applyTheme);
applyTheme();

// ───────────── 판 방향 ─────────────
// 'h': 가로 4칸 x 세로 3칸 (홍 왼쪽, 녹 오른쪽)
// 'v': 가로 3칸 x 세로 4칸. 폰을 바닥에 두고 위아래로 마주 앉아 둘 때.
const portraitQuery = matchMedia('(orientation: portrait) and (max-width: 1100px)');
// 좁은 세로 화면에서만 패널을 판 위아래로 둔다. 가로로 눕힌 폰은 높이가 낮아서 패널을 양옆에 둔다.
const narrowQuery = matchMedia('(max-width: 960px) and (orientation: portrait)');
// 세로로 긴 화면에서만 패널을 위아래로 쌓을 수 있다. 가로로 긴 화면은 항상 양옆.
const tallQuery = matchMedia('(orientation: portrait)');
let orient = localStorage.getItem('tj-orient') ?? (portraitQuery.matches ? 'v' : 'h');

function view() {
  const v = orient === 'v';
  // 아래쪽에 오는 사람: 내 색이 있으면 나(온라인, AI), 없으면 홍
  const bottom = ctl?.me ?? 0;
  return {
    v,
    bottom,
    top: 1 - bottom,
    // 한 화면 대전을 세로로 두면 위쪽 사람 쪽 글자와 패널을 뒤집는다
    faceToFace: v && ctl?.mode === 'local',
  };
}

// 판 위 좌표 (x, y) → 화면 칸 [열, 행]
function toDisplay(x, y, vi) {
  if (!vi.v) return [x, y];
  return vi.bottom === 0 ? [y, 3 - x] : [2 - y, x];
}
// 판 위 방향 → 화면 방향
function vecToDisplay(dx, dy, vi) {
  if (!vi.v) return [dx, dy];
  return vi.bottom === 0 ? [dy, -dx] : [-dy, dx];
}

function applyOrientIcon() {
  for (const b of $$('[data-action="orient"]')) {
    $('i', b).className = `ph-bold ${orient === 'v' ? 'ph-arrows-horizontal' : 'ph-arrows-vertical'}`;
    b.setAttribute('aria-label', orient === 'v' ? '가로 판으로 바꾸기' : '세로 판으로 바꾸기');
  }
}

// ───────────── 효과음 ─────────────

const sound = (() => {
  const urls = ['/sounds/place-1.mp3', '/sounds/place-2.mp3'];
  let ctx = null;
  let buffers = null;
  let loading = null;
  let muted = localStorage.getItem('tj-muted') === '1';

  function load() {
    if (loading) return loading;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return Promise.resolve();
    ctx = new AC();
    loading = Promise.all(
      urls.map(async (u) => ctx.decodeAudioData(await (await fetch(u)).arrayBuffer())),
    ).then((b) => {
      buffers = b;
    }).catch(() => {});
    return loading;
  }

  // 브라우저는 사용자가 한 번 눌러야 소리를 허락한다
  function unlock() {
    load();
    if (ctx && ctx.state === 'suspended') ctx.resume();
  }

  function place() {
    if (muted || !ctx || !buffers) return;
    const src = ctx.createBufferSource();
    src.buffer = buffers[Math.random() < 0.5 ? 0 : 1];
    src.playbackRate.value = 0.96 + Math.random() * 0.08; // 매번 똑같이 들리지 않게
    src.connect(ctx.destination);
    src.start();
  }

  return {
    unlock,
    place,
    get muted() { return muted; },
    toggle() {
      muted = !muted;
      localStorage.setItem('tj-muted', muted ? '1' : '0');
      return muted;
    },
  };
})();

addEventListener('pointerdown', () => sound.unlock(), { capture: true });

function applySoundIcon() {
  for (const b of $$('[data-action="sound"]')) {
    $('i', b).className = `ph-bold ${sound.muted ? 'ph-speaker-slash' : 'ph-speaker-high'}`;
    b.setAttribute('aria-label', sound.muted ? '효과음 켜기' : '효과음 끄기');
  }
}
addEventListener('keydown', () => sound.unlock(), { capture: true });

// ───────────── 알림 ─────────────

let toastTimer = null;
function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

// ───────────── 말 그리기 ─────────────

// frame: 'plain' 가로 판 기준, 'view' 지금 판 방향 기준, 'owner' 주인이 아래에서 볼 때 기준
function pieceEl(t, o, id, { frame = 'plain', flip = false } = {}) {
  const vi = view();
  const el = document.createElement('div');
  el.className = 'piece';
  el.dataset.owner = o;
  el.dataset.type = t;
  if (id !== undefined && id !== null) el.dataset.id = id;
  const g = document.createElement('span');
  g.className = 'glyph';
  g.textContent = GLYPH[t];
  if (flip) g.classList.add('is-flipped');
  el.append(g);
  const steps = frame === 'owner'
    ? STEPS[t].map(([f, s]) => [s, -f])
    : screenSteps(t, o).map(([dx, dy]) => (frame === 'view' ? vecToDisplay(dx, dy, vi) : [dx, dy]));
  for (const [dx, dy] of steps) {
    const d = document.createElement('i');
    d.className = 'dir';
    d.style.setProperty('--dx', dx);
    d.style.setProperty('--dy', dy);
    d.style.setProperty('--rot', `${(Math.atan2(dx, -dy) * 180) / Math.PI}deg`);
    if (dx && dy) d.classList.add('diag');
    el.append(d);
  }
  el.setAttribute('aria-label', `${TEAM[o]} ${NAME[t]}`);
  return el;
}

function renderPreview() {
  const board = $('#preview-board');
  const g = createGame(0);
  board.replaceChildren();
  for (let i = 0; i < CELLS; i++) {
    const cell = document.createElement('div');
    cell.className = 'cell';
    const [x] = xy(i);
    if (x === 0) cell.dataset.zone = '0';
    if (x === 3) cell.dataset.zone = '1';
    const p = g.board[i];
    if (p) cell.append(pieceEl(p.t, p.o));
    board.append(cell);
  }

  const wrap = $('#rules-pieces');
  const info = [
    ['K', '왕<br>모든 방향'],
    ['R', '장<br>앞뒤 좌우'],
    ['B', '상<br>대각선'],
    ['P', '자<br>앞으로만'],
    ['Q', '후<br>대각선 뒤 빼고'],
  ];
  wrap.replaceChildren(...info.map(([t, cap]) => {
    const f = document.createElement('figure');
    f.append(pieceEl(t, 0));
    const c = document.createElement('figcaption');
    c.innerHTML = cap;
    f.append(c);
    return f;
  }));
}

// ───────────── 한 화면 / AI 진행 ─────────────

// AI 수 읽기는 Worker에서 한다. 너무 빨리 두면 무슨 수를 뒀는지 따라가기 어려워서 최소 생각 시간을 둔다.
// onMove(move, key)는 마지막으로 부탁한 수만 받는다.
function createAiRunner(level, onMove) {
  const worker = new Worker('/ai-worker.js', { type: 'module' });
  let job = null;
  let seq = 0;
  worker.onmessage = (e) => {
    const { job: id, move } = e.data;
    if (!job || job.id !== id) return;
    const wait = Math.max(0, job.minAt - Date.now());
    setTimeout(() => {
      if (!job || job.id !== id) return;
      const { key } = job;
      job = null;
      if (move) onMove(move, key);
    }, wait);
  };
  return {
    ask(game, key) {
      if (job && job.key === key) return;
      job = { id: ++seq, key, minAt: Date.now() + 550 + Math.random() * 450 };
      worker.postMessage({ job: job.id, game, level });
    },
    cancel() {
      job = null;
    },
    destroy() {
      job = null;
      worker.terminate();
    },
  };
}

function aiNames(level, side) {
  const names = [];
  names[side] = '나';
  names[1 - side] = `AI (${LEVEL_LABEL[level]})`;
  return names;
}

// mode: 'local'(한 화면 둘이) | 'ai'. side: AI 대결에서 내 색 (0 홍, 1 녹)
function createLocal(mode, level, side = 0) {
  let m = createMatch({ now: Date.now(), firstPlayer: Math.random() < 0.5 ? 0 : 1 });
  const ai = mode === 'ai' ? 1 - side : null;
  const names = mode === 'ai' ? aiNames(level, side) : ['홍', '녹'];
  const runner = mode === 'ai'
    ? createAiRunner(level, (move, key) => {
      if (key === `${m.round}:${m.game.ply}` && play(m, ai, move, Date.now()).ok) render();
    })
    : null;

  function maybeAi() {
    if (!runner || m.phase !== 'playing' || m.game.turn !== ai) return;
    runner.ask(m.game, `${m.round}:${m.game.ply}`);
  }

  return {
    mode,
    names,
    me: mode === 'ai' ? side : null,
    get match() { return m; },
    now: () => Date.now(),
    controls: (p) => mode === 'local' || p === side,
    thinking: () => mode === 'ai' && m.phase === 'playing' && m.game.turn === ai,
    move(mv) {
      const r = play(m, m.game.turn, mv, Date.now());
      if (!r.ok) toast(r.error);
      render();
    },
    bonus(p) {
      const r = useBonus(m, p, Date.now());
      if (!r.ok) toast(r.error);
      render();
    },
    resign(p) {
      resignRound(m, p, Date.now());
      render();
    },
    rematch() {
      m = createMatch({ now: Date.now(), firstPlayer: Math.random() < 0.5 ? 0 : 1 });
      runner?.cancel();
      render();
    },
    update() {
      if (tick(m, Date.now())) render();
      maybeAi();
    },
    destroy() {
      runner?.destroy();
    },
  };
}

// ───────────── 연습 ─────────────
// 시간 제한 없이 한 판. 둔 국면을 모두 쌓아 두고(hist), 지금 보는 국면(at)을 옮겨 가며 복기한다.
// level이 null이면 혼자 양쪽을 다 둔다.

function createPractice(level, side = 0) {
  const ai = level ? 1 - side : null;
  let first;
  let hist;
  let at;
  const last = () => hist[hist.length - 1];
  const live = () => at === hist.length - 1;

  function reset() {
    first = Math.random() < 0.5 ? 0 : 1;
    hist = [createGame(first)];
    at = 0;
    runner?.cancel();
  }

  function push(mv) {
    if (!isLegal(last(), mv)) return false;
    hist.push(applyMove(last(), mv));
    at = hist.length - 1;
    return true;
  }

  const runner = ai === null
    ? null
    : createAiRunner(level, (move, key) => {
      // 그사이 무르거나 복기하러 갔으면 버린다
      if (key !== hist.length || !live() || last().turn !== ai) return;
      if (push(move)) render();
    });
  reset();

  function maybeAi() {
    if (!runner || !live()) return;
    const g = last();
    if (g.winner !== null || g.turn !== ai) return;
    runner.ask(g, hist.length);
  }

  // 무르기 한 번에 내 수 하나가 없어진다. AI와 둘 때는 AI가 받아 둔 수까지 같이 없앤다.
  const undoFloor = () => (ai !== null && hist[0].turn === ai ? 2 : 1);

  return {
    mode: 'practice',
    solo: ai === null,
    names: ai === null ? ['홍', '녹'] : aiNames(level, side),
    me: ai === null ? null : side,
    get match() {
      const g = hist[at];
      return {
        practice: true,
        phase: !live() ? 'review' : g.winner !== null ? 'over' : 'playing',
        game: g,
        round: 1,
        wins: [0, 0],
        roundFirst: first,
        repeat: 1,
        bonusUsed: [true, true],
        bonusActive: false,
        results: [],
        turnStartedAt: 0,
        turnBudget: 1,
        nextRoundAt: null,
      };
    },
    get cursor() { return { at, total: hist.length - 1 }; },
    now: () => Date.now(),
    controls: (p) => ai === null || p === side,
    thinking: () => ai !== null && live() && last().winner === null && last().turn === ai,
    canUndo: () => live() && hist.length > undoFloor(),
    move(mv) {
      if (!live()) return;
      if (!push(mv)) toast('둘 수 없는 수예요.');
      render();
    },
    undo() {
      if (!this.canUndo()) return;
      runner?.cancel();
      hist.pop();
      while (ai !== null && hist.length > 1 && last().turn === ai) hist.pop();
      at = hist.length - 1;
      render();
    },
    review(to) {
      runner?.cancel();
      at = Math.max(0, Math.min(hist.length - 1, to));
      render();
    },
    // 복기하던 국면부터 다시 둔다. 그 뒤에 둔 수는 버린다.
    resume() {
      hist = hist.slice(0, at + 1);
      runner?.cancel();
      render();
    },
    rematch() {
      reset();
      render();
    },
    bonus() {},
    resign() {},
    update() {
      maybeAi();
    },
    destroy() {
      runner?.destroy();
    },
  };
}

// ───────────── 온라인 진행 ─────────────

const ROOM_KEY = 'tj-room';

function createOnline(firstMessage) {
  let ws = null;
  let snap = null;
  let offset = 0; // 서버 시각 - 내 시각
  let closedByUser = false;
  let retry = 0;
  let pending = firstMessage;

  const saved = () => JSON.parse(sessionStorage.getItem(ROOM_KEY) || 'null');
  const send = (msg) => ws && ws.readyState === 1 && ws.send(JSON.stringify(msg));

  function connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.onopen = () => {
      retry = 0;
      const s = saved();
      if (s) send({ type: 'resume', code: s.code, token: s.token });
      else if (pending) {
        send(pending);
        pending = null;
      }
    };
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      switch (msg.type) {
        case 'joined':
          sessionStorage.setItem(ROOM_KEY, JSON.stringify({ code: msg.code, token: msg.token }));
          history.replaceState(null, '', `?room=${msg.code}`);
          break;
        case 'state':
          snap = msg;
          offset = msg.serverNow - Date.now();
          if (current !== ctl) return;
          showGame();
          render();
          break;
        case 'resumeFailed':
          sessionStorage.removeItem(ROOM_KEY);
          if (pending) {
            send(pending);
            pending = null;
          } else {
            leaveToHome('이전 방이 끝나서 처음 화면으로 왔어요.');
          }
          break;
        case 'kicked':
          closedByUser = true;
          sessionStorage.removeItem(ROOM_KEY);
          leaveToHome(msg.message);
          break;
        case 'error':
          if (!snap) {
            closedByUser = true;
            ws.close();
            leaveToHome(null, msg.message);
          } else {
            toast(msg.message);
          }
          break;
      }
    };
    ws.onclose = () => {
      if (closedByUser) return;
      if (snap) toast('연결이 끊겼어요. 다시 연결하는 중이에요.');
      const wait = Math.min(8000, 1000 * 2 ** retry++);
      setTimeout(() => !closedByUser && connect(), wait);
    };
  }

  const current = {
    mode: 'online',
    get names() {
      return snap ? snap.seats.map((s, i) => s?.name ?? TEAM[i]) : TEAM;
    },
    get match() { return snap?.match ?? null; },
    get snap() { return snap; },
    get you() { return snap?.you ?? 0; },
    get me() { return snap?.you ?? 0; },
    now: () => Date.now() + offset,
    controls: (p) => snap && p === snap.you,
    thinking: () => false,
    move: (mv) => send({ type: 'move', move: mv }),
    bonus: () => send({ type: 'bonus' }),
    resign: () => send({ type: 'resign' }),
    rematch: () => send({ type: 'rematch' }),
    update() {},
    destroy() {
      closedByUser = true;
      send({ type: 'leave' });
      sessionStorage.removeItem(ROOM_KEY);
      history.replaceState(null, '', location.pathname);
      setTimeout(() => ws?.close(), 50);
    },
  };
  connect();
  return current;
}

// ───────────── 화면 전환 ─────────────

let ctl = null;
let selected = null; // { kind: 'cell', i } | { kind: 'hand', t }
let lastPlyKey = null;
let overlayKey = null;

function showGame() {
  $('#home').hidden = true;
  $('#game').hidden = false;
  document.documentElement.classList.add('in-game');
}

function start(controller) {
  ctl?.destroy();
  ctl = controller;
  selected = null;
  lastPlyKey = null;
  overlayKey = null;
  buildSides();
  if (controller.mode !== 'online') {
    showGame();
    render();
  }
}

function leaveToHome(toastText, formError) {
  const old = ctl;
  ctl = null;
  if (old) old.destroy();
  $('#overlay').hidden = true;
  overlayKey = null;
  $('#game').hidden = true;
  $('#home').hidden = false;
  document.documentElement.classList.remove('in-game');
  $('#online-error').textContent = formError ?? '';
  if (toastText) toast(toastText);
}

// ───────────── 양쪽 패널 ─────────────

function buildSides() {
  for (const side of $$('.side')) {
    const p = Number(side.dataset.side);
    side.innerHTML = `
      <div class="side-head">
        <span class="team-mark">${TEAM[p]}</span>
        <span class="side-name"></span>
        <span class="order-tag"></span>
        <span class="wins" aria-label="이긴 판"><i></i><i></i></span>
      </div>
      <div class="clock" role="timer" aria-label="${TEAM[p]} 남은 시간">
        <span class="clock-num">1:00</span>
        <div class="clock-bar"><span></span></div>
        <span class="bonus-tag" hidden>+60초 적용 중</span>
      </div>
      <div class="hand-wrap">
        <div class="hand-label">포로</div>
        <div class="hand"></div>
      </div>
      <div class="side-actions">
        <button class="btn btn-ghost bonus-btn" data-bonus="${p}"><i class="ph-bold ph-timer"></i>+60초</button>
        <button class="btn btn-ghost resign-btn" data-resign="${p}"><i class="ph-bold ph-flag"></i><span>기권</span></button>
      </div>`;
  }
}

// ───────────── 그리기 ─────────────

function canAct(m) {
  return m && m.phase === 'playing' && ctl.controls(m.game.turn) && !ctl.thinking();
}

function captureRects() {
  const map = new Map();
  for (const el of $$('#game [data-id]')) map.set(el.dataset.id, el.getBoundingClientRect());
  return map;
}

// 말이 이전 자리에서 새 자리로 미끄러지듯 움직이게 (FLIP)
function playFlip(prev) {
  if (reduceMotion.matches) return;
  for (const el of $$('#game [data-id]')) {
    const r0 = prev.get(el.dataset.id);
    if (!r0) continue;
    const r1 = el.getBoundingClientRect();
    const dx = r0.left + r0.width / 2 - (r1.left + r1.width / 2);
    const dy = r0.top + r0.height / 2 - (r1.top + r1.height / 2);
    const s = r0.width / r1.width;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(s - 1) < 0.02) continue;
    el.style.zIndex = 5;
    const a = el.animate(
      [{ transform: `translate(${dx}px, ${dy}px) scale(${s})` }, { transform: 'none' }],
      { duration: 240, easing: 'cubic-bezier(0.77, 0, 0.175, 1)' },
    );
    a.onfinish = () => {
      el.style.zIndex = '';
    };
  }
}

function render() {
  if (!ctl) return;
  const m = ctl.match;
  const prevRects = captureRects();

  // 새 수가 놓였으면 소리
  const plyKey = m ? `${m.round}:${m.game.ply}` : null;
  if (m && lastPlyKey && plyKey !== lastPlyKey && m.game.last && m.game.ply > 0) {
    const [r0, p0] = lastPlyKey.split(':').map(Number);
    // 무르거나 복기하며 뒤로 갈 때는 소리 내지 않는다
    if (r0 === m.round && m.game.ply > p0) setTimeout(() => sound.place(), reduceMotion.matches ? 0 : 170);
  }
  if (plyKey !== lastPlyKey) selected = null;
  lastPlyKey = plyKey;

  const g = m ? m.game : createGame(0);
  const vi = view();
  const game = $('#game');
  game.dataset.orient = vi.v ? 'v' : 'h';
  game.dataset.mode = ctl.mode;
  game.toggleAttribute('data-compact', tallQuery.matches && (vi.v || narrowQuery.matches));
  applyOrientIcon();
  renderTop(m);
  renderBoard(m, g);
  renderSides(m, g);
  renderStatus(m, g);
  renderPracticeBar();
  renderOverlay(m);
  fitBoard();
  playFlip(prevRects);
  renderClocks();
}

// 게임 화면은 스크롤 없이 한 화면에 다 들어가야 한다.
// 판을 가장 크게 그려 본 뒤, 넘치는 만큼 칸 크기를 줄인다.
const CELL_MAX = { h: 132, v: 150 };
const CELL_MIN = 34;

function fitBoard() {
  const game = $('#game');
  if (game.hidden) return;
  const board = $('#board');
  const vi = view();
  const rows = vi.v ? 4 : 3;
  const cols = vi.v ? 3 : 4;
  const root = document.documentElement;
  let cell = CELL_MAX[vi.v ? 'v' : 'h'];
  for (let k = 0; k < 4; k++) {
    board.style.setProperty('--cell', `${cell}px`);
    const overY = game.scrollHeight - innerHeight;
    // 게임 중에는 overflow: hidden이라 페이지 폭으로는 넘침이 안 보인다. 판과 칸을 직접 잰다.
    const table = $('.table');
    const area = $('.board-area');
    const overX = Math.max(
      table.scrollWidth - table.clientWidth,
      board.offsetWidth - area.clientWidth,
      game.scrollWidth - game.clientWidth,
      board.getBoundingClientRect().right - (root.clientWidth - 8),
    );
    if (overY <= 0 && overX <= 0) break;
    const next = Math.floor(Math.min(
      overY > 0 ? cell - overY / rows : cell,
      overX > 0 ? cell - overX / cols : cell,
    ));
    cell = Math.max(CELL_MIN, Math.min(next, cell - 1));
  }
}

addEventListener('resize', () => {
  if (ctl) fitBoard();
});

function renderTop(m) {
  if (m?.practice) {
    $('#round-label').textContent = '연습';
    $('#score-label').textContent = '';
    return;
  }
  $('#round-label').textContent = m ? `${m.round}판` : '대기 중';
  $('#score-label').textContent = m ? `${m.wins[0]} : ${m.wins[1]}` : '0 : 0';
}

function renderPracticeBar() {
  const bar = $('#practice-bar');
  bar.hidden = ctl.mode !== 'practice';
  if (bar.hidden) return;
  const { at, total } = ctl.cursor;
  $('#ply-count').textContent = `${at} / ${total}`;
  for (const b of $$('[data-review]', bar)) {
    const back = b.dataset.review === 'first' || b.dataset.review === 'prev';
    b.disabled = back ? at === 0 : at === total;
  }
  const reviewing = at !== total;
  const undo = $('[data-practice="undo"]', bar);
  undo.hidden = reviewing;
  undo.disabled = !ctl.canUndo();
  $('[data-practice="resume"]', bar).hidden = !reviewing;
}

function currentTargets(m, g) {
  if (!selected || !canAct(m)) return [];
  if (selected.kind === 'cell') return targetsFrom(g, selected.i);
  return dropTargets(g, g.turn);
}

function renderBoard(m, g) {
  const board = $('#board');
  const targets = new Set(currentTargets(m, g));
  const last = g.last;
  const act = canAct(m);
  const threatened = m && m.phase === 'playing' ? findKing(g, g.turn) : -1;
  const kingThreat = threatened !== -1 && attackedBy(g, threatened, 1 - g.turn);

  const vi = view();
  board.dataset.orient = vi.v ? 'v' : 'h';
  board.replaceChildren();
  for (let i = 0; i < CELLS; i++) {
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = 'cell';
    cell.dataset.i = i;
    const [x, y] = xy(i);
    const [col, row] = toDisplay(x, y, vi);
    cell.style.gridColumn = col + 1;
    cell.style.gridRow = row + 1;
    if (x === 0) cell.dataset.zone = '0';
    if (x === 3) cell.dataset.zone = '1';
    const p = g.board[i];
    if (p) {
      cell.append(pieceEl(p.t, p.o, p.id, { frame: 'view', flip: vi.faceToFace && p.o === vi.top }));
      cell.classList.add('has-piece');
    }
    if (act && p && p.o === g.turn) cell.classList.add('is-mine');
    if (selected?.kind === 'cell' && selected.i === i) cell.classList.add('is-selected');
    if (targets.has(i)) cell.classList.add('is-target');
    if (last && (last.to === i || last.from === i)) cell.classList.add('is-last');
    if (kingThreat && i === threatened) cell.classList.add('is-threat');
    const label = p ? `${TEAM[p.o]} ${NAME[p.t]}` : '빈칸';
    cell.setAttribute('aria-label', `${col + 1}열 ${row + 1}행, ${label}`);
    if (!act || (!targets.has(i) && !(p && p.o === g.turn))) cell.tabIndex = -1;
    board.append(cell);
  }
}

function renderSides(m, g) {
  const names = ctl.names;
  const vi = view();
  for (const side of $$('.side')) {
    const p = Number(side.dataset.side);
    side.dataset.pos = p === vi.bottom ? 'bottom' : 'top';
    const flipped = vi.faceToFace && p === vi.top;
    side.classList.toggle('is-flipped', flipped);
    const nameEl = $('.side-name', side);
    const you = ctl.mode === 'online' && ctl.you === p;
    const seat = ctl.mode === 'online' ? ctl.snap?.seats[p] : null;
    nameEl.innerHTML = '';
    nameEl.append(names[p]);
    if (you) nameEl.insertAdjacentHTML('beforeend', '<small>나</small>');
    if (ctl.mode === 'online' && seat && !seat.online) {
      nameEl.insertAdjacentHTML('beforeend', ' <span class="offline">연결 끊김</span>');
    }
    if (ctl.mode === 'online' && !seat) {
      nameEl.innerHTML = '<span class="offline">비어 있음</span>';
    }

    $$('.wins i', side).forEach((i, k) => i.classList.toggle('on', !!m && m.wins[p] > k));
    $('.order-tag', side).textContent = m ? (m.roundFirst === p ? '선공' : '후공') : '';
    side.classList.toggle('is-turn', !!m && m.phase === 'playing' && g.turn === p);

    // 포로
    const hand = $('.hand', side);
    hand.replaceChildren();
    const groups = new Map();
    for (const h of g.hands[p]) {
      if (!groups.has(h.t)) groups.set(h.t, []);
      groups.get(h.t).push(h);
    }
    if (!groups.size) {
      hand.innerHTML = '<span class="hand-empty">잡은 말 없음</span>';
    }
    const mine = canAct(m) && g.turn === p;
    for (const [t, list] of groups) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'hand-piece';
      b.dataset.hand = t;
      b.dataset.owner = p;
      b.disabled = !mine;
      b.setAttribute('aria-label', `포로 ${NAME[t]} ${list.length}개 내려놓기`);
      if (selected?.kind === 'hand' && selected.t === t && mine) b.classList.add('is-selected');
      b.append(pieceEl(t, p, list[list.length - 1].id, { frame: flipped ? 'owner' : vi.v ? 'view' : 'plain' }));
      if (list.length > 1) {
        const c = document.createElement('span');
        c.className = 'count';
        c.textContent = list.length;
        b.append(c);
      }
      hand.append(b);
    }

    // 버튼
    const controls = ctl.controls(p);
    const playing = !!m && m.phase === 'playing';
    const bonus = $('.bonus-btn', side);
    const used = !!m && m.bonusUsed[p];
    bonus.disabled = !controls || !playing || g.turn !== p || used || ctl.thinking();
    bonus.classList.toggle('used', used);
    bonus.hidden = !controls;
    const resign = $('.resign-btn', side);
    resign.hidden = !controls;
    resign.disabled = !playing;
    $('.bonus-tag', side).hidden = !(playing && m.bonusActive && g.turn === p);
  }
}

function renderStatus(m, g) {
  const el = $('#status');
  const names = ctl.names;
  if (!m) {
    el.innerHTML = '상대가 들어오면 바로 시작해요.';
    return;
  }
  if (m.phase === 'review') {
    const { at, total } = ctl.cursor;
    el.innerHTML = `<strong>복기 중</strong>이에요. ${at === 0 ? '처음 배치' : `${at}수째`}를 보고 있어요.`
      + `<br>여기서 이어 두거나, 화살표로 ${total}수째까지 넘겨 보세요.`;
    return;
  }
  if (m.phase === 'over') {
    const r = { winner: g.winner, reason: g.winReason };
    el.innerHTML = `<strong>${escapeHtml(winnerLabel(r.winner, names))}</strong>. ${reasonLine(r)}`
      + '<br>무르거나 처음부터 복기해 보세요.';
    return;
  }
  if (m.phase !== 'playing') {
    el.textContent = '';
    return;
  }
  const turn = g.turn;
  const foe = 1 - turn;
  let who;
  if (ctl.mode === 'local' || ctl.solo) who = `<strong>${TEAM[turn]}</strong> 차례예요.`;
  else if (ctl.controls(turn)) who = '<strong>내 차례</strong>예요.';
  else if (ctl.mode !== 'online') who = '<strong>AI</strong>가 생각하는 중이에요.';
  else who = `<strong>${escapeHtml(names[turn])}</strong> 님 차례예요.`;

  let extra = '';
  if (m.repeat === 2) {
    extra = '<br><span class="warn">같은 국면이 두 번 나왔어요. 한 번 더 나오면 이번 판은 무승부예요.</span>';
  } else if (kingInvading(g, foe)) {
    extra = `<br><span class="warn">${TEAM[foe]} 왕이 진영에 들어왔어요. 이번 턴에 잡지 못하면 ${TEAM[turn]}이 져요.</span>`;
  } else if (attackedBy(g, findKing(g, turn), foe)) {
    extra = `<br><span class="warn">${TEAM[turn]} 왕이 잡힐 수 있어요.</span>`;
  } else if (kingInvading(g, turn)) {
    extra = '';
  } else if (selected?.kind === 'hand' && canAct(m)) {
    extra = `<br>포로 ${NAME[selected.t]}(${GLYPH[selected.t]})를 놓을 칸을 고르세요.`;
  } else if (!g.ply && m.round === 1) {
    extra = `<br>${TEAM[turn]}이 선공, ${TEAM[foe]}이 후공이에요.`;
  }
  if (ctl.mode === 'online') {
    const foeSeat = ctl.snap.seats[1 - ctl.you];
    if (foeSeat && !foeSeat.online) {
      extra += '<br><span class="warn">상대 연결이 끊겼어요. 90초 안에 돌아오지 않으면 경기가 끝나요.</span>';
    }
  }
  el.innerHTML = who + extra;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function scoreHtml(m) {
  return `<p class="big-score"><span class="r">${m.wins[0]}</span> : <span class="g">${m.wins[1]}</span></p>`;
}

function renderOverlay(m) {
  const overlay = $('#overlay');
  const body = $('#sheet-body');
  const names = ctl.names;
  let key = null;
  let html = '';

  if (ctl.mode === 'online' && !m) {
    const code = ctl.snap?.code ?? '';
    key = `wait:${code}`;
    html = `
      <h2 id="sheet-title">상대를 기다리는 중<span class="waiting-dots"></span></h2>
      <p>아래 코드나 링크를 상대에게 보내 주세요.</p>
      <p class="room-code">${code}</p>
      <div class="actions">
        <button class="btn btn-primary" data-action="copy-link"><i class="ph-bold ph-link"></i>링크 복사</button>
        <button class="btn btn-ghost" data-action="home">나가기</button>
      </div>`;
  } else if (m && m.phase === 'roundOver') {
    const r = m.results[m.results.length - 1];
    key = `round:${m.round}`;
    html = `
      <h2 id="sheet-title">${m.round}판 ${escapeHtml(winnerLabel(r.winner, names))}</h2>
      <p>${reasonLine(r)}</p>
      ${scoreHtml(m)}
      <p class="note" id="next-round-note"></p>`;
  } else if (m && m.phase === 'matchOver') {
    const r = m.results[m.results.length - 1];
    const waitingRematch = ctl.mode === 'online' && ctl.snap.rematch[ctl.you];
    const foeWants = ctl.mode === 'online' && ctl.snap.rematch[1 - ctl.you];
    const foeGone = ctl.mode === 'online' && !ctl.snap.seats[1 - ctl.you]?.online;
    key = `match:${m.results.length}:${waitingRematch}:${foeWants}:${foeGone}`;
    html = `
      <h2 id="sheet-title">${escapeHtml(matchTitle(m.matchWinner, names))}</h2>
      <p>${reasonLine(r)}</p>
      ${scoreHtml(m)}
      ${foeWants && !waitingRematch ? '<p class="note">상대가 한 판 더 하고 싶어해요.</p>' : ''}
      ${foeGone ? '<p class="note">상대가 방을 나갔어요.</p>' : ''}
      <div class="actions">
        <button class="btn btn-primary" data-action="rematch" ${waitingRematch || foeGone ? 'disabled' : ''}>
          ${waitingRematch ? '상대를 기다리는 중' : '다시 하기'}
        </button>
        <button class="btn btn-ghost" data-action="home">처음으로</button>
      </div>`;
  }

  if (key === overlayKey) return;
  overlayKey = key;
  if (!key) {
    overlay.hidden = true;
    return;
  }
  body.innerHTML = html;
  overlay.hidden = false;
}

function winnerLabel(w, names) {
  if (w === null) return '무승부';
  if (ctl.me === null) return `${TEAM[w]} 승리`;
  return w === ctl.me ? '승리' : '패배';
}

function matchTitle(w, names) {
  if (ctl.mode === 'local') return `${TEAM[w]}이 경기를 이겼어요`;
  if (ctl.mode === 'ai') return w === ctl.me ? 'AI를 이겼어요' : 'AI가 이겼어요';
  return w === ctl.you ? '경기에서 이겼어요' : `${names[w]} 님이 이겼어요`;
}

function reasonLine(r) {
  if (r.winner === null) return '같은 국면이 세 번 나왔어요. 점수 없이 다음 판으로 넘어가요.';
  const loser = TEAM[1 - r.winner];
  const winner = TEAM[r.winner];
  switch (r.reason) {
    case 'capture': return `${winner}이 ${loser} 왕을 잡았어요.`;
    case 'invade': return `${winner} 왕이 적진에서 한 턴을 버텼어요.`;
    case 'timeout': return `${loser}의 60초가 다 지났어요.`;
    case 'resign': return `${loser}이 기권했어요.`;
    default: return REASON_TEXT[r.reason] ?? '';
  }
}

// ───────────── 시계 (매 프레임) ─────────────

const lastSecond = [null, null];

function formatClock(ms) {
  if (ms <= LOW_MS) return (Math.ceil(ms / 100) / 10).toFixed(1);
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function renderClocks() {
  if (!ctl) return;
  const m = ctl.match;
  const now = ctl.now();
  let anyLow = false;
  for (const side of $$('.side')) {
    const p = Number(side.dataset.side);
    const num = $('.clock-num', side);
    const bar = $('.clock-bar span', side);
    if (!num) continue;
    const active = m && !m.practice && m.phase === 'playing' && m.game.turn === p;
    if (!active) {
      num.textContent = '1:00';
      side.classList.remove('is-low');
      bar.style.transform = 'scaleX(1)';
      lastSecond[p] = null;
      continue;
    }
    const rem = remaining(m, now);
    const low = rem <= LOW_MS;
    anyLow ||= low;
    num.textContent = formatClock(rem);
    side.classList.toggle('is-low', low);
    bar.style.transform = `scaleX(${Math.max(0, rem / m.turnBudget)})`;
    // 마지막 5초는 1초마다 숫자가 살짝 튄다
    const sec = Math.ceil(rem / 1000);
    if (low && sec !== lastSecond[p] && rem > 0 && !reduceMotion.matches) {
      num.animate(
        [{ transform: 'scale(1.14)' }, { transform: 'scale(1)' }],
        { duration: 220, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' },
      );
    }
    lastSecond[p] = sec;
  }
  $('#board').classList.toggle('is-low', anyLow);

  const note = $('#next-round-note');
  if (note && m && m.phase === 'roundOver') {
    const left = Math.max(0, Math.ceil((m.nextRoundAt - now) / 1000));
    const first = nextFirst(m);
    note.textContent = `${left}초 뒤 ${m.round + 1}판 시작. ${TEAM[first]} 선공, ${TEAM[1 - first]} 후공이에요.`;
  }
}

function loop() {
  if (ctl) {
    ctl.update();
    renderClocks();
  }
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

// ───────────── 입력 ─────────────

$('#board').addEventListener('click', (e) => {
  const cell = e.target.closest('.cell');
  if (!cell || !ctl) return;
  const m = ctl.match;
  if (!canAct(m)) return;
  const g = m.game;
  const i = Number(cell.dataset.i);
  const targets = currentTargets(m, g);
  if (selected && targets.includes(i)) {
    const mv = selected.kind === 'cell'
      ? { kind: 'move', from: selected.i, to: i }
      : { kind: 'drop', piece: selected.t, to: i };
    selected = null;
    ctl.move(mv);
    return;
  }
  const p = g.board[i];
  if (p && p.o === g.turn) {
    selected = selected?.kind === 'cell' && selected.i === i ? null : { kind: 'cell', i };
  } else {
    selected = null;
  }
  render();
});

$('#game').addEventListener('click', (e) => {
  const hp = e.target.closest('.hand-piece');
  if (hp && ctl) {
    const m = ctl.match;
    if (!canAct(m) || Number(hp.dataset.owner) !== m.game.turn) return;
    const t = hp.dataset.hand;
    selected = selected?.kind === 'hand' && selected.t === t ? null : { kind: 'hand', t };
    render();
    return;
  }
  const rv = e.target.closest('[data-review]');
  if (rv && ctl?.mode === 'practice') {
    const { at, total } = ctl.cursor;
    const to = { first: 0, prev: at - 1, next: at + 1, last: total }[rv.dataset.review];
    ctl.review(to);
    return;
  }
  const pr = e.target.closest('[data-practice]');
  if (pr && ctl?.mode === 'practice') {
    const act = pr.dataset.practice;
    if (act === 'undo') ctl.undo();
    else if (act === 'resume') ctl.resume();
    else if (act === 'restart') ctl.rematch();
    return;
  }
  const bonus = e.target.closest('[data-bonus]');
  if (bonus && ctl) {
    ctl.bonus(Number(bonus.dataset.bonus));
    return;
  }
  const resign = e.target.closest('[data-resign]');
  if (resign && ctl) {
    const label = $('span', resign);
    const reset = () => {
      resign.classList.remove('is-confirm');
      label.textContent = '기권';
      clearTimeout(resign._timer);
    };
    if (resign.classList.contains('is-confirm')) {
      reset();
      ctl.resign(Number(resign.dataset.resign));
    } else {
      // 실수로 누르지 않게: 한 번 누르면 빨갛게 바뀌고, 3초 안에 한 번 더 눌러야 기권
      resign.classList.add('is-confirm');
      label.textContent = '정말 기권?';
      resign._timer = setTimeout(reset, 3000);
    }
  }
});

addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && selected) {
    selected = null;
    render();
  }
  // 연습: 왼쪽, 오른쪽 화살표로 복기
  if (ctl?.mode === 'practice' && !$('#game').hidden && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    if (e.target.closest?.('input, textarea, [role="radio"]')) return;
    e.preventDefault();
    ctl.review(ctl.cursor.at + (e.key === 'ArrowLeft' ? -1 : 1));
  }
});

document.addEventListener('click', async (e) => {
  const a = e.target.closest('[data-action]');
  if (!a) return;
  switch (a.dataset.action) {
    case 'theme': {
      const next = currentTheme() === 'dark' ? 'light' : 'dark';
      localStorage.setItem('tj-theme', next);
      applyTheme();
      break;
    }
    case 'rules':
      $('#rules').showModal();
      break;
    case 'orient':
      orient = orient === 'v' ? 'h' : 'v';
      localStorage.setItem('tj-orient', orient);
      selected = null;
      render();
      break;
    case 'sound': {
      const muted = sound.toggle();
      applySoundIcon();
      toast(muted ? '효과음을 껐어요.' : '효과음을 켰어요.');
      break;
    }
    case 'start-local':
      start(createLocal('local'));
      break;
    case 'start-ai':
      start(createLocal('ai', segValue('ai-level'), Number(segValue('ai-side'))));
      break;
    case 'start-practice': {
      const foe = segValue('pr-foe');
      start(createPractice(foe === 'solo' ? null : foe, Number(segValue('pr-side'))));
      break;
    }
    case 'create-room': {
      const name = readName();
      if (!name) return;
      $('#online-error').textContent = '';
      start(createOnline({ type: 'create', name }));
      break;
    }
    case 'home':
      leaveToHome();
      break;
    case 'rematch':
      ctl?.rematch();
      break;
    case 'copy-link': {
      const url = `${location.origin}/?room=${ctl.snap.code}`;
      try {
        await navigator.clipboard.writeText(url);
        toast('링크를 복사했어요.');
      } catch {
        toast(url);
      }
      break;
    }
  }
});

$('#online-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = readName();
  if (!name) return;
  const code = $('#code-input').value.trim().toUpperCase();
  if (!/^[A-Z0-9]{4}$/.test(code)) {
    $('#online-error').textContent = '방 코드 4자리를 넣어 주세요.';
    $('#code-input').focus();
    return;
  }
  $('#online-error').textContent = '';
  start(createOnline({ type: 'join', code, name }));
});

function readName() {
  const input = $('#name-input');
  const name = input.value.trim();
  if (!name) {
    $('#online-error').textContent = '온라인 대전에서 쓸 이름을 넣어 주세요.';
    input.focus();
    return null;
  }
  localStorage.setItem('tj-name', name);
  return name;
}

// 첫 화면 고르기 단추. 고른 값은 다음에 들어와도 남아 있다.
const segValue = (group) => $(`[data-group="${group}"] [aria-checked="true"]`).dataset.value;

function setSeg(group, value) {
  const seg = $(`[data-group="${group}"]`);
  const btns = $$('button', seg);
  if (!btns.some((b) => b.dataset.value === value)) return;
  for (const b of btns) b.setAttribute('aria-checked', String(b.dataset.value === value));
  localStorage.setItem(`tj-${group}`, value);
  // 혼자 연습할 때는 색을 고를 필요가 없다
  if (group === 'pr-foe') {
    for (const b of $$('[data-group="pr-side"] button')) b.disabled = value === 'solo';
  }
}

for (const seg of $$('[data-group]')) {
  seg.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b && !b.disabled) setSeg(seg.dataset.group, b.dataset.value);
  });
}

// ───────────── 시작 ─────────────

narrowQuery.addEventListener('change', () => render());
tallQuery.addEventListener('change', () => render());

function init() {
  renderPreview();
  applyOrientIcon();
  applySoundIcon();
  $('#name-input').value = localStorage.getItem('tj-name') ?? '';
  // 예전에 'tj-level'에 저장한 AI 난이도도 이어 쓴다
  const savedLevel = localStorage.getItem('tj-ai-level') ?? localStorage.getItem('tj-level');
  if (savedLevel) setSeg('ai-level', savedLevel);
  for (const group of ['ai-side', 'pr-foe', 'pr-side']) {
    const v = localStorage.getItem(`tj-${group}`);
    if (v) setSeg(group, v);
  }

  const params = new URLSearchParams(location.search);
  const room = params.get('room');
  const saved = JSON.parse(sessionStorage.getItem(ROOM_KEY) || 'null');
  if (saved && room && saved.code === room.toUpperCase()) {
    // 새로고침: 같은 자리로 다시 들어간다
    start(createOnline(null));
    return;
  }
  if (room) {
    $('#code-input').value = room.toUpperCase().slice(0, 4);
    ($('#name-input').value ? $('#online-form button[type="submit"]') : $('#name-input')).focus();
  }
}

init();

// 개발 확인용: 주소에 ?debug 를 붙이면 콘솔에서 상태를 볼 수 있다
if (new URLSearchParams(location.search).has('debug')) {
  window.__tj = { get ctl() { return ctl; }, render };
}

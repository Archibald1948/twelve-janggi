// 정적 파일 서버 + 온라인 대전용 WebSocket 서버.
// 경기 진행과 시간 판정은 모두 서버가 한다. 브라우저는 수만 보낸다.

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import {
  createMatch, play, tick, useBonus, resignRound, forfeitMatch, deadline,
} from '../shared/match.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT) || 8080;

// URL 앞부분 → 실제 폴더
const MOUNTS = [
  ['/shared/', path.join(ROOT, 'shared')],
  ['/vendor/phosphor/', path.join(ROOT, 'node_modules/@phosphor-icons/web/src/bold')],
  ['/', path.join(ROOT, 'public')],
];

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.mp3': 'audio/mpeg',
  '.ico': 'image/x-icon',
};

async function serveStatic(req, res) {
  const url = new URL(req.url, 'http://x');
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  for (const [prefix, dir] of MOUNTS) {
    if (!pathname.startsWith(prefix)) continue;
    const file = path.join(dir, pathname.slice(prefix.length));
    if (!file.startsWith(dir + path.sep)) break; // 폴더 밖으로 나가는 경로 차단
    try {
      const body = await fs.readFile(file);
      const ext = path.extname(file);
      res.writeHead(200, {
        'Content-Type': TYPES[ext] ?? 'application/octet-stream',
        'Cache-Control': ext === '.woff2' || ext === '.woff' ? 'public, max-age=604800' : 'no-cache',
      });
      res.end(body);
      return;
    } catch {
      break;
    }
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('찾을 수 없어요');
}

const server = http.createServer((req, res) => {
  if (req.url === '/healthz') {
    res.writeHead(200).end('ok');
    return;
  }
  serveStatic(req, res).catch(() => {
    res.writeHead(500).end();
  });
});

// ───────────── 방 관리 ─────────────

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const DISCONNECT_FORFEIT_MS = 90_000; // 연결이 끊긴 채 이 시간이 지나면 경기 몰수
const EMPTY_ROOM_TTL_MS = 10 * 60_000;

/** @type {Map<string, Room>} */
const rooms = new Map();

function newCode() {
  for (;;) {
    let c = '';
    for (let i = 0; i < 4; i++) c += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
    if (!rooms.has(c)) return c;
  }
}

const cleanName = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 12) || '이름 없음';

function makeRoom() {
  const room = {
    code: newCode(),
    seats: [null, null], // { token, name, ws, online, leftAt }
    match: null,
    rematch: [false, false],
    timer: null,
    forfeitTimers: [null, null],
    touchedAt: Date.now(),
  };
  rooms.set(room.code, room);
  return room;
}

function send(ws, msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}

function snapshot(room, seat) {
  return {
    type: 'state',
    code: room.code,
    you: seat,
    serverNow: Date.now(),
    seats: room.seats.map((s) => (s ? { name: s.name, online: s.online } : null)),
    match: room.match,
    rematch: room.rematch,
  };
}

function broadcast(room) {
  room.touchedAt = Date.now();
  room.seats.forEach((s, i) => s && send(s.ws, snapshot(room, i)));
}

// 다음 시간 이벤트(턴 시간 초과, 다음 판 시작)에 맞춰 타이머를 건다
function schedule(room) {
  clearTimeout(room.timer);
  const m = room.match;
  if (!m) return;
  let at = null;
  if (m.phase === 'playing') at = deadline(m);
  else if (m.phase === 'roundOver') at = m.nextRoundAt;
  if (at === null) return;
  room.timer = setTimeout(() => {
    if (tick(room.match, Date.now())) broadcast(room);
    schedule(room);
  }, Math.max(0, at - Date.now()) + 5);
}

function startMatch(room, firstPlayer) {
  room.match = createMatch({ now: Date.now(), firstPlayer });
  room.rematch = [false, false];
  schedule(room);
  broadcast(room);
}

function seatOf(room, ws) {
  return room.seats.findIndex((s) => s && s.ws === ws);
}

function attach(room, seat, ws, info) {
  const s = room.seats[seat];
  if (s.ws && s.ws !== ws) {
    send(s.ws, { type: 'kicked', message: '다른 창에서 이 자리로 들어왔어요.' });
    s.ws.close();
  }
  s.ws = ws;
  s.online = true;
  s.leftAt = null;
  clearTimeout(room.forfeitTimers[seat]);
  info.room = room;
  info.seat = seat;
  send(ws, { type: 'joined', code: room.code, seat, token: s.token });
}

function leaveSeat(room, seat, { explicit }) {
  const s = room.seats[seat];
  if (!s) return;
  s.online = false;
  s.ws = null;
  s.leftAt = Date.now();
  const m = room.match;
  if (explicit) {
    if (m && m.phase !== 'matchOver') forfeitMatch(m, seat, Date.now());
    if (!m) room.seats[seat] = null; // 시작 전이면 자리 비우기
    schedule(room);
  } else if (m && m.phase !== 'matchOver') {
    clearTimeout(room.forfeitTimers[seat]);
    room.forfeitTimers[seat] = setTimeout(() => {
      if (!room.seats[seat]?.online && room.match && room.match.phase !== 'matchOver') {
        forfeitMatch(room.match, seat, Date.now());
        schedule(room);
        broadcast(room);
      }
    }, DISCONNECT_FORFEIT_MS);
  }
  broadcast(room);
}

function handle(ws, info, msg) {
  const now = Date.now();
  const fail = (message) => send(ws, { type: 'error', message });

  switch (msg.type) {
    case 'create': {
      if (info.room) return fail('이미 방에 들어가 있어요.');
      const room = makeRoom();
      room.seats[0] = { token: crypto.randomUUID(), name: cleanName(msg.name), ws: null, online: false };
      attach(room, 0, ws, info);
      broadcast(room);
      return;
    }
    case 'join': {
      if (info.room) return fail('이미 방에 들어가 있어요.');
      const room = rooms.get(String(msg.code ?? '').toUpperCase().trim());
      if (!room) return fail('그런 방이 없어요. 코드를 다시 확인해 주세요.');
      const seat = room.seats.findIndex((s) => s === null);
      if (seat === -1 || room.match) return fail('이미 두 사람이 들어간 방이에요.');
      room.seats[seat] = { token: crypto.randomUUID(), name: cleanName(msg.name), ws: null, online: false };
      attach(room, seat, ws, info);
      if (room.seats.every(Boolean)) startMatch(room, crypto.randomInt(2));
      else broadcast(room);
      return;
    }
    case 'resume': {
      const room = rooms.get(String(msg.code ?? '').toUpperCase());
      const seat = room ? room.seats.findIndex((s) => s && s.token === msg.token) : -1;
      if (seat === -1) return send(ws, { type: 'resumeFailed' });
      attach(room, seat, ws, info);
      broadcast(room);
      return;
    }
  }

  const room = info.room;
  if (!room) return fail('먼저 방에 들어가 주세요.');
  const seat = info.seat;
  const m = room.match;

  switch (msg.type) {
    case 'move': {
      if (!m) return fail('상대를 기다리는 중이에요.');
      const mv = msg.move;
      const clean = mv && (mv.kind === 'move'
        ? { kind: 'move', from: mv.from, to: mv.to }
        : { kind: 'drop', piece: mv.piece, to: mv.to });
      const r = play(m, seat, clean, now);
      if (!r.ok) {
        fail(r.error);
        send(ws, snapshot(room, seat));
        return;
      }
      break;
    }
    case 'bonus': {
      if (!m) return;
      const r = useBonus(m, seat, now);
      if (!r.ok) return fail(r.error);
      break;
    }
    case 'resign': {
      if (!m) return;
      const r = resignRound(m, seat, now);
      if (!r.ok) return fail(r.error);
      break;
    }
    case 'rematch': {
      if (!m || m.phase !== 'matchOver') return;
      if (!room.seats.every((s) => s && s.online)) return fail('상대가 방에 없어요.');
      room.rematch[seat] = true;
      if (room.rematch.every(Boolean)) {
        startMatch(room, crypto.randomInt(2)); // 새 경기는 첫 판 선공을 다시 무작위로
        return;
      }
      break;
    }
    case 'leave': {
      leaveSeat(room, seat, { explicit: true });
      info.room = null;
      info.seat = null;
      return;
    }
    default:
      return;
  }
  schedule(room);
  broadcast(room);
}

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });

wss.on('connection', (ws) => {
  const info = { room: null, seat: null };
  ws.isAlive = true;
  ws.on('pong', () => {
    ws.isAlive = true;
  });
  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;
    try {
      handle(ws, info, msg);
    } catch (e) {
      console.error(e);
      send(ws, { type: 'error', message: '서버에서 문제가 생겼어요.' });
    }
  });
  ws.on('close', () => {
    const room = info.room;
    if (room && room.seats[info.seat]?.ws === ws) leaveSeat(room, info.seat, { explicit: false });
  });
});

// 끊긴 연결 정리와 빈 방 정리
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
  const now = Date.now();
  for (const [code, room] of rooms) {
    const anyone = room.seats.some((s) => s && s.online);
    if (!anyone && now - room.touchedAt > EMPTY_ROOM_TTL_MS) {
      clearTimeout(room.timer);
      room.forfeitTimers.forEach(clearTimeout);
      rooms.delete(code);
    }
  }
}, 30_000).unref();

server.listen(PORT, () => {
  console.log(`십이장기 서버: http://localhost:${PORT}`);
});

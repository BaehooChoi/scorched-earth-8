'use strict';
// 8인 턴제 포격 게임 서버 (서버 권위 구조: 물리·경제·턴은 모두 서버가 계산)
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const S = require('./public/shared');
const SIM = require('./sim');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/$/, '');   // 예: http://124.51.219.20:3000
const FAST = process.env.FAST === '1';                                   // 자동 테스트용
const TIME = FAST
  ? { shop: 0.6, summary: 0.3, turn: 2, ai: 0.02, grace: 1.5, play: 0.005, roundIntro: 0.05 }
  : { shop: 45, summary: 10, turn: 25, ai: 1.2, grace: 60, play: 1, roundIntro: 1.5 };
const PRIZE = [30000, 22000, 16000, 12000, 8000, 5000, 3000, 2000];
const AI_NAMES = SIM.AI.map(a => a.name);
const rand = Math.random;
const rooms = new Map();

const lanUrls = () => Object.values(os.networkInterfaces()).flat()
  .filter(i => i && i.family === 'IPv4' && !i.internal).map(i => `http://${i.address}:${PORT}`);
const shareUrls = () => (PUBLIC_URL ? [PUBLIC_URL] : []).concat(lanUrls());
const log = (event, data) => console.log(new Date().toISOString(), event, JSON.stringify(data || {}));

// ---------- 정적 파일 ----------
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/client.js': ['client.js', 'text/javascript; charset=utf-8'],
  '/shared.js': ['shared.js', 'text/javascript; charset=utf-8']
};
const server = http.createServer((req, res) => {
  if (req.url === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
  const file = FILES[req.url.split('?')[0]];
  if (!file) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'Content-Type': file[1], 'Cache-Control': 'no-store' });
  res.end(fs.readFileSync(path.join(__dirname, 'public', file[0])));
});
const wss = new WebSocketServer({ server, maxPayload: 4096 });

// ---------- 방·좌석 ----------
const botName = (s, i) => `${AI_NAMES[s.level]}-${i + 1}`;
const MAX_ROOMS = 100;                                   // 공용 서버 과부하 방지
function newRoom(priv) {
  if (rooms.size >= MAX_ROOMS) return null;
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do { code = Array.from({ length: 4 }, () => chars[crypto.randomInt(chars.length)]).join(''); } while (rooms.has(code));
  const room = {
    code, priv: !!priv, host: null, phase: 'lobby', players: new Map(), timer: null,
    options: { rounds: 5, map: 'ice', money: 100000, boundary: 'wall' },
    seats: Array.from({ length: 8 }, (_, i) => ({ i, kind: 'ai', level: 3, pid: null })),
    round: 0, ground: null, wind: 0, theme: 'ice', seed: 0, active: -1, deadline: 0, fired: false, order: [], turns: 0
  };
  rooms.set(code, room);
  log('room_create', { code });
  return room;
}
const humanOf = (room, s) => (s.kind === 'human' ? room.players.get(s.pid) : null);
const online = (room, s) => { const p = humanOf(room, s); return !!(p && p.ws); };
const aiControlled = (room, s) => s.kind === 'ai' || (s.kind === 'human' && !online(room, s));
const seatName = (room, s) => (s.kind === 'human' ? humanOf(room, s).name : s.kind === 'ai' ? botName(s, s.i) : '닫힘');
const inMatch = room => ['shop', 'combat', 'summary'].includes(room.phase);
const playing = room => room.seats.filter(s => s.kind !== 'closed' && s.inMatch);

function resetStats(room) {
  room.seats.forEach(s => {
    Object.assign(s, {
      inMatch: s.kind !== 'closed', money: room.options.money, kills: 0, roundKills: 0, dealt: 0, fuel: 0,
      inv: Object.fromEntries(S.WEAPON_ORDER.filter(id => id !== 'baby').concat(['shield', 'heavy', 'parachute', 'battery']).map(id => [id, 0])),
      hp: S.HP, maxPower: 1000, shield: 0, alive: false, x: 0, y: 0, angle: 45, power: 500, weapon: 'baby', ready: false,
      deathT: null, last: null
    });
  });
}

function publicSeat(room, s) {
  const out = { i: s.i, kind: s.kind, level: s.level, name: seatName(room, s), online: s.kind !== 'human' || online(room, s) };
  if (inMatch(room) || room.phase === 'final') Object.assign(out, {
    inMatch: !!s.inMatch, money: s.money, kills: s.kills, inv: s.inv, fuel: s.fuel, hp: Math.max(0, Math.ceil(s.hp)),
    maxPower: s.maxPower, shield: s.shield, alive: s.alive, x: s.x, y: s.y, angle: s.angle, power: s.power, weapon: s.weapon, ready: s.ready
  });
  return out;
}

function snapshot(room, p) {
  return {
    type: 'state', code: room.code, priv: room.priv, phase: room.phase, host: room.host, me: p.seat,
    hostSeat: room.players.get(room.host) ? room.players.get(room.host).seat : -1,
    options: room.options, round: room.round, rounds: room.options.rounds, urls: shareUrls(),
    seats: room.seats.map(s => publicSeat(room, s)),
    left: Math.max(0, room.deadline - Date.now()), active: room.active, fired: room.fired,
    wind: room.wind, theme: room.theme, seed: room.seed,
    ground: room.phase === 'combat' ? room.ground : null,
    summary: room.summary || null, final: room.final || null
  };
}
const send = (ws, msg) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); };
const broadcast = (room, msg) => { const data = JSON.stringify(msg); room.players.forEach(p => { if (p.ws && p.ws.readyState === 1) p.ws.send(data); }); };
const sync = room => room.players.forEach(p => send(p.ws, snapshot(room, p)));
const later = (room, sec, fn) => { clearTimeout(room.timer); room.timer = setTimeout(() => { try { fn(); } catch (e) { log('error', { e: e.stack }); } }, sec * 1000); };

function takeSeat(room, p) {
  const seat = room.seats.find(s => s.kind === 'ai');
  if (!seat) return false;
  seat.kind = 'human'; seat.pid = p.id; p.seat = seat.i;
  return true;
}

function enter(ws, room, name) {
  const p = { id: crypto.randomUUID().slice(0, 8), token: crypto.randomUUID(), name, ws, seat: -1, timer: null };
  if (!takeSeat(room, p)) return send(ws, { type: 'error', message: '방이 가득 찼습니다. (AI 좌석이 없습니다)' });
  room.players.set(p.id, p);
  ws.room = room; ws.player = p;
  if (!room.host) room.host = p.id;
  send(ws, { type: 'welcome', id: p.id, token: p.token, code: room.code });
  log('room_join', { code: room.code, phase: room.phase });
  if (room.phase === 'combat' && room.active === p.seat && !room.fired) scheduleTurn(room, true);
  sync(room);
}

function removePlayer(room, p) {
  clearTimeout(p.timer);
  room.players.delete(p.id);
  const seat = room.seats[p.seat];
  if (seat && seat.pid === p.id) { seat.kind = 'ai'; seat.pid = null; seat.level = 3; }
  if (![...room.players.values()].length) { clearTimeout(room.timer); rooms.delete(room.code); log('room_close', { code: room.code }); return; }
  if (room.host === p.id) room.host = ([...room.players.values()].find(x => x.ws) || [...room.players.values()][0]).id;
  if (room.phase === 'shop') checkShopDone(room);
  sync(room);
}

// ---------- 상점 ----------
function buy(seat, id) {
  const def = S.WEAPONS[id] || S.ITEMS[id];
  if (!def || id === 'baby' || seat.money < def.price) return false;
  seat.money -= def.price;
  if (S.WEAPONS[id]) seat.inv[id] += def.bundle;
  else if (id === 'fuel') seat.fuel += 100;
  else seat.inv[id] += 1;
  return true;
}
function startShop(room) {
  room.phase = 'shop'; room.deadline = Date.now() + TIME.shop * 1000; room.summary = null;
  playing(room).forEach(s => {
    s.ready = false;
    if (s.kind === 'ai') { SIM.aiShop(s, s.level, rand, buy); s.ready = true; }
  });
  later(room, TIME.shop, () => closeShop(room));
  sync(room);
}
function checkShopDone(room) {
  if (room.phase !== 'shop') return;
  if (playing(room).every(s => s.ready || aiControlled(room, s))) closeShop(room);
}
function closeShop(room) {
  if (room.phase !== 'shop') return;
  playing(room).forEach(s => {
    if (s.kind === 'human' && !online(room, s)) SIM.aiShop(s, 2, rand, buy);
    s.interest = Math.floor(s.money * 0.15);        // 미사용 잔액 15% 복리 이자
    s.money += s.interest;
  });
  startRound(room);
}

// ---------- 라운드·턴 ----------
function startRound(room) {
  room.round++;
  room.seed = crypto.randomInt(1, 2 ** 31);
  const r = SIM.rng(room.seed);
  room.theme = room.options.map === 'random' ? ['ice', 'mountain', 'random'][Math.floor(r() * 3)] : room.options.map;
  room.windMax = room.options.map === 'random' ? Math.round(150 * r()) : 100;
  room.ground = SIM.makeTerrain(room.options.map === 'random' ? 'random' : room.theme, room.seed);
  const seats = playing(room);
  SIM.placeTanks(room.ground, seats, r);
  seats.forEach(s => {
    Object.assign(s, { hp: S.HP, maxPower: 1000, alive: true, shield: 0, roundKills: 0, deathT: null, weapon: 'baby', power: 500 });
    s.angle = s.x < S.W / 2 ? 60 : 120;
    if (s.inv.heavy > 0) { s.inv.heavy--; s.shield = S.SHIELD_CAP.heavy; }        // 방어막 자동 전개
    else if (s.inv.shield > 0) { s.inv.shield--; s.shield = S.SHIELD_CAP.shield; }
    s.dealtStart = s.dealt;
  });
  room.order = seats.map(s => s.i).sort(() => rand() - 0.5);
  room.turnIdx = -1; room.turns = 0; room.turnCap = seats.length * 6; room.active = -1; room.fired = false;
  room.wind = Math.round((rand() * 2 - 1) * room.windMax);
  room.phase = 'combat';
  log('match_start', { code: room.code, round: room.round, humans: seats.filter(s => s.kind === 'human').length });
  room.deadline = 0;
  sync(room);
  later(room, TIME.roundIntro, () => nextTurn(room));
}

function nextTurn(room) {
  const alive = playing(room).filter(s => s.alive);
  if (alive.length <= 1 || room.turns >= room.turnCap) return endRound(room);           // 교착 방지: 시작 인원 × 6턴
  for (let k = 0; k < room.order.length; k++) {
    room.turnIdx = (room.turnIdx + 1) % room.order.length;
    if (room.seats[room.order[room.turnIdx]].alive) break;
  }
  room.turns++;
  room.active = room.order[room.turnIdx];
  room.fired = false;
  room.wind = Math.max(-room.windMax, Math.min(room.windMax, Math.round(room.wind + (rand() - 0.5) * 30)));  // 매 턴 바람 변화
  scheduleTurn(room, false);
  sync(room);
}

function scheduleTurn(room, resetClock) {
  const seat = room.seats[room.active];
  if (!seat || room.fired) return;
  if (aiControlled(room, seat)) {
    room.deadline = Date.now() + TIME.turn * 1000;
    later(room, TIME.ai, () => {
      if (room.phase !== 'combat' || room.fired || !aiControlled(room, seat)) return;
      const level = seat.kind === 'ai' ? seat.level : 2;
      const c = SIM.aiChoose({ seats: room.seats, ground: room.ground, wind: room.wind, boundary: room.options.boundary }, seat.i, level, rand);
      fire(room, seat, c.angle, c.power, c.weapon);
    });
  } else {
    if (resetClock || !room.deadline || room.deadline < Date.now()) room.deadline = Date.now() + TIME.turn * 1000;
    later(room, (room.deadline - Date.now()) / 1000, () => {
      if (room.fired) return;
      broadcast(room, { type: 'toast', text: `${seatName(room, seat)} 시간 초과: 턴을 넘깁니다` });
      nextTurn(room);
    });
  }
}

function fire(room, seat, angle, power, wid) {
  if (room.phase !== 'combat' || room.fired || room.active !== seat.i || !seat.alive) return;
  if (!S.WEAPONS[wid] || (wid !== 'baby' && !(seat.inv[wid] > 0))) wid = 'baby';
  angle = Math.max(0, Math.min(180, Number(angle) || 0));
  power = Math.max(0, Math.min(seat.maxPower, Number(power) || 0));
  if (wid !== 'baby') seat.inv[wid]--;
  Object.assign(seat, { angle, power, weapon: wid });
  room.fired = true;
  clearTimeout(room.timer);
  const res = SIM.simulateShot({ seats: room.seats, ground: room.ground, wind: room.wind, boundary: room.options.boundary }, seat.i, angle, power, wid, rand);
  broadcast(room, { type: 'sim', slot: seat.i, angle, power, weapon: wid, ...res });
  later(room, res.duration * TIME.play + 0.4 * TIME.play, () => nextTurn(room));
}

function endRound(room) {
  const seats = playing(room);
  const alive = seats.filter(s => s.alive).sort((a, b) => b.hp - a.hp);
  const dead = seats.filter(s => !s.alive).sort((a, b) => b.deathT - a.deathT);
  const ranked = alive.concat(dead);
  room.summary = ranked.map((s, k) => {
    const prize = PRIZE[k] || 0, bounty = s.roundKills * 10000, damage = (s.dealt - s.dealtStart) * 100;
    s.money += prize + bounty + damage;
    return { i: s.i, name: seatName(room, s), rank: k + 1, prize, bounty, damage, interest: s.interest || 0, money: s.money, alive: s.alive };
  });
  room.phase = 'summary'; room.active = -1;
  room.deadline = Date.now() + TIME.summary * 1000;
  log('match_end', { code: room.code, round: room.round });
  sync(room);
  later(room, TIME.summary, () => (room.round < room.options.rounds ? startShop(room) : finish(room)));
}

function finish(room) {
  room.phase = 'final'; room.deadline = 0;
  room.final = playing(room).map(s => ({ i: s.i, name: seatName(room, s), money: s.money, kills: s.kills, score: s.money + s.kills * 10000 }))
    .sort((a, b) => b.score - a.score).map((r, k) => ({ ...r, rank: k + 1 }));
  sync(room);
}

function startMatch(room) {
  if (room.seats.filter(s => s.kind !== 'closed').length < 2) return false;
  resetStats(room);
  room.round = 0; room.final = null;
  startShop(room);
  return true;
}

// ---------- 메시지 ----------
const cleanName = v => String(v || '').replace(/[\u0000-\u001f<>]/g, '').trim();
const roomList = () => [...rooms.values()].filter(r => !r.priv).map(r => ({
  code: r.code, phase: r.phase, host: r.players.get(r.host) ? r.players.get(r.host).name : '-',
  humans: r.seats.filter(s => s.kind === 'human').length, open: r.seats.filter(s => s.kind === 'ai').length
}));

function handle(ws, m) {
  const fail = message => send(ws, { type: 'error', message });
  const { room, player } = ws;
  if (!room) {
    if (m.type === 'list') return send(ws, { type: 'rooms', rooms: roomList() });
    if (m.type === 'resume') {
      const r = rooms.get(String(m.code));
      const p = r && [...r.players.values()].find(x => x.token === m.token);
      if (!p || p.ws) return send(ws, { type: 'gone' });
      clearTimeout(p.timer); p.ws = ws; ws.room = r; ws.player = p;
      send(ws, { type: 'welcome', id: p.id, token: p.token, code: r.code });
      if (r.phase === 'combat' && r.active === p.seat && !r.fired) scheduleTurn(r, true);
      return sync(r);
    }
    if (!['create', 'join', 'quick'].includes(m.type)) return;
    const name = cleanName(m.name);
    if (name.length < 2 || name.length > 10) return fail('닉네임은 2~10자로 입력하세요.');
    if (m.type === 'create') { const nr = newRoom(m.priv); return nr ? enter(ws, nr, name) : fail('서버에 방이 너무 많습니다. 잠시 후 다시 시도하세요.'); }
    let r;
    if (m.type === 'quick') {
      const open = [...rooms.values()].filter(x => !x.priv && x.seats.some(s => s.kind === 'ai'));
      r = open.find(x => x.phase === 'lobby') || open[0] || newRoom(false);
      if (!r) return fail('서버에 방이 너무 많습니다. 잠시 후 다시 시도하세요.');
    } else {
      r = rooms.get(String(m.code || '').trim().toUpperCase());
      if (!r) return fail('방을 찾을 수 없습니다.');
    }
    if ([...r.players.values()].some(p => p.name === name)) return fail('이미 사용 중인 닉네임입니다.');
    return enter(ws, r, name);
  }

  const seat = room.seats[player.seat];
  const isHost = room.host === player.id;
  switch (m.type) {
    case 'options': {
      if (!isHost || room.phase !== 'lobby') return;
      const o = room.options;
      if ([3, 5, 10].includes(m.rounds)) o.rounds = m.rounds;
      if (['ice', 'mountain', 'random'].includes(m.map)) o.map = m.map;
      if ([10000, 100000, 1000000].includes(m.money)) o.money = m.money;
      if (['wall', 'wrap', 'bounce'].includes(m.boundary)) o.boundary = m.boundary;
      return sync(room);
    }
    case 'slot': {
      const s = room.seats[m.index];
      if (!isHost || room.phase !== 'lobby' || !s || s.kind === 'human') return;
      if (m.value === 'closed') s.kind = 'closed';
      else if (Number.isInteger(m.value) && m.value >= 0 && m.value < 6) { s.kind = 'ai'; s.level = m.value; }
      return sync(room);
    }
    case 'start':
      if (isHost && room.phase === 'lobby' && !startMatch(room)) fail('2명(사람+AI) 이상이어야 시작할 수 있습니다.');
      return;
    case 'buy':
      if (room.phase === 'shop' && seat.inMatch && !seat.ready && buy(seat, m.id)) sync(room);
      return;
    case 'ready':
      if (room.phase !== 'shop') return;
      seat.ready = !!m.ready; sync(room); return checkShopDone(room);
    case 'aim':
      if (room.phase !== 'combat' || room.active !== seat.i || room.fired) return;
      seat.angle = Math.max(0, Math.min(180, Number(m.angle) || 0));
      seat.power = Math.max(0, Math.min(seat.maxPower, Number(m.power) || 0));
      if (S.WEAPONS[m.weapon]) seat.weapon = m.weapon;
      room.players.forEach(p => { if (p !== player) send(p.ws, { type: 'aim', slot: seat.i, angle: seat.angle, power: seat.power, weapon: seat.weapon }); });
      return;
    case 'move': {
      if (room.phase !== 'combat' || room.active !== seat.i || room.fired || seat.fuel <= 0) return;
      const nx = seat.x + (m.dir > 0 ? 2 : -2);
      if (nx < 12 || nx > S.W - 12) return;
      const ny = S.restY(room.ground, nx);
      if (seat.y - ny > 6) return;                      // 너무 가파른 오르막
      seat.x = nx; seat.y = ny; seat.fuel = Math.max(0, seat.fuel - 2);
      return broadcast(room, { type: 'move', slot: seat.i, x: nx, y: ny, fuel: seat.fuel });
    }
    case 'battery':
      if (room.phase === 'combat' && room.active === seat.i && !room.fired && seat.inv.battery > 0) {
        seat.inv.battery--; seat.maxPower = 1000; sync(room);
      }
      return;
    case 'fire':
      if (room.active === seat.i && !aiControlled(room, seat)) fire(room, seat, m.angle, m.power, m.weapon);
      return;
    case 'again':
      if (isHost && room.phase === 'final') { room.phase = 'lobby'; room.final = null; room.round = 0; sync(room); }
      return;
    case 'leave':
      return removePlayer(room, player);
  }
}

setInterval(() => {                                       // 30초마다 응답 없는 연결 정리
  wss.clients.forEach(c => { if (c.isAlive === false) return c.terminate(); c.isAlive = false; try { c.ping(); } catch {} });
}, 30000);
wss.on('connection', ws => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('error', () => {});
  let bucket = 40, last = Date.now();
  ws.on('message', raw => {
    const now = Date.now();                              // 초당 40개까지만 받음 (Rate Limiting)
    bucket = Math.min(40, bucket + (now - last) * 0.04); last = now;
    if (bucket < 1) return;
    bucket--;
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object') return;
    try { handle(ws, m); } catch (e) { log('bad_message', { error: e.message }); }
  });
  ws.on('close', () => {
    const { room, player } = ws;
    if (!room || player.ws !== ws || !room.players.has(player.id)) return;
    log('disconnect', { code: room.code });
    player.ws = null;
    if (room.host === player.id) { const next = [...room.players.values()].find(x => x.ws); if (next) room.host = next.id; }
    const grace = room.phase === 'lobby' || room.phase === 'final' ? 10 : TIME.grace;   // 재접속 유예
    player.timer = setTimeout(() => removePlayer(room, player), grace * 1000);
    if (room.phase === 'combat' && room.active === player.seat && !room.fired) scheduleTurn(room, false);
    if (room.phase === 'shop') checkShopDone(room);
    sync(room);
  });
});

server.on('error', e => {
  console.error(e.code === 'EADDRINUSE' ? `${PORT}번 포트를 이미 사용 중입니다. 다른 게임 서버를 끄고 다시 실행하세요.` : e.message);
  process.exit(1);
});
server.listen(PORT, '0.0.0.0', () => {
  console.log('\n포격 탱크 게임 서버가 켜졌습니다.');
  console.log('  내 컴퓨터:     http://localhost:' + PORT);
  shareUrls().forEach(u => console.log('  공유 주소:     ' + u));
  console.log('  끄려면 Ctrl + C\n');
});

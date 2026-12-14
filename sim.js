'use strict';
// 서버 권위 물리: 지형 생성, 포탄 궤적, 폭발, 추락, AI 조준 (GDD 4·5·8장)
const S = require('./public/shared');
const { W, H, TANK, PHYS, WEAPONS, cutCrater, restY } = S;

const r1 = v => Math.round(v * 10) / 10;
function rng(seed) {
  return function () {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LINES = {
  fire: ['지옥을 맛봐라!', '바람아 도와줘!', '빗나가면 네 탓이다!', '받아라!', '이번엔 맞는다!'],
  hit: ['페인트칠 벗겨졌잖아!', '엄마 보고 싶어!', '아야! 조준 잘해라!', '내 궤도가!', '이건 반칙이야!'],
  death: ['복수해줘...', '난 틀렸어 먼저 가!', '내 현금 다 어쩌고...', '보험 들어 둘걸...']
};
const pick = (rand, list) => list[Math.floor(rand() * list.length)];

// 맵 테마별 지형 (MAP_01 산악, MAP_03 설원, MAP_04 무작위)
function makeTerrain(theme, seed) {
  const rand = rng(seed);
  let waves;
  if (theme === 'mountain') waves = [[1.1, 95], [2.9, 55], [6.7, 20], [13, 6]];
  else if (theme === 'ice') waves = [[0.7, 85], [1.8, 38], [4.3, 12], [11, 3]];
  else waves = [[0.5 + rand() * 1.2, 40 + rand() * 80], [2 + rand() * 3, 15 + rand() * 50], [5 + rand() * 6, 4 + rand() * 18]];
  const phase = waves.map(() => rand() * Math.PI * 2);
  const base = H * (0.58 + rand() * 0.08);
  const g = new Array(W);
  for (let x = 0; x < W; x++) {
    let y = base;
    waves.forEach(([f, a], i) => {
      const s = Math.sin(2 * Math.PI * f * x / W + phase[i]);
      y -= theme === 'mountain' && i < 2 ? a * (1 - 2 * Math.abs(s)) * 0.9 : a * s;   // 산악은 뾰족한 능선
    });
    g[x] = Math.round(Math.max(H * 0.25, Math.min(H - 25, y)));
  }
  return g;
}

// 탱크를 고르게 배치하고 발밑을 평평하게 다집니다
function placeTanks(ground, seats, rand) {
  const n = seats.length, margin = 26;
  const xs = seats.map((_, i) => margin + (W - 2 * margin) * (n === 1 ? 0.5 : i / (n - 1)) + (rand() - 0.5) * 24);
  for (let i = xs.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [xs[i], xs[j]] = [xs[j], xs[i]]; }
  seats.forEach((s, i) => {
    const x = Math.round(Math.max(14, Math.min(W - 15, xs[i])));
    let sum = 0, c = 0;
    for (let k = x - 12; k <= x + 12; k++) if (k >= 0 && k < W) { sum += ground[k]; c++; }
    const avg = Math.round(sum / c);
    for (let k = x - 12; k <= x + 12; k++) if (k >= 0 && k < W) ground[k] = avg;
    s.x = x; s.y = avg;
  });
}

// 한 번의 발사를 끝까지 계산하고, 화면 재생용 이벤트 목록을 돌려줍니다
function simulateShot(game, si, angle, power, wid, rand) {
  const { seats, ground } = game;
  const w = WEAPONS[wid], me = seats[si];
  const ev = [], tracks = [], pending = [];
  const a = angle * Math.PI / 180, v = power * PHYS.k;
  const sx = me.x + Math.cos(a) * 14, sy = me.y - 7 - Math.sin(a) * 14;
  const newProj = (x, y, vx, vy, t0, child) => {
    const p = { x, y, vx, vy, t0, child, n: 0, alive: true, pts: [[r1(x), r1(y)]], end: null };
    tracks.push(p); return p;
  };
  let projs = w.laser ? [] : [newProj(sx, sy, Math.cos(a) * v, -Math.sin(a) * v, 0, false)];
  let extend = 0;
  ev.push({ t: 0, type: 'fire', slot: si, x: r1(sx), y: r1(sy), angle, weapon: wid, say: rand() < 0.5 ? pick(rand, LINES.fire) : null });

  const credit = owner => (owner >= 0 ? seats[owner] : null);
  function checkDeaths(t, owner) {
    seats.forEach((s, i) => {
      if (!s.alive || s.hp > 0) return;
      s.alive = false; s.hp = 0; s.deathT = t;
      if (owner >= 0 && owner !== i) { seats[owner].kills++; seats[owner].roundKills++; }
      const trigger = rand() < 0.2;                       // GDD 7장: 연쇄 자폭 (Dead Man's Trigger)
      ev.push({ t: r1(t + 0.05), type: 'death', slot: i, fx: trigger ? 'trigger' : 'normal', say: pick(rand, LINES.death) });
      pending.push({ t: t + 0.4, x: s.x, y: s.y - 4, r: trigger ? 36 : 16, dmg: trigger ? 350 : 120, owner, kind: trigger ? 'trigger' : 'death' });
    });
  }
  function explode(t, x, y, r, dmg, owner, kind) {
    cutCrater(ground, x, y, r);
    const hits = [];
    seats.forEach((s, i) => {
      if (!s.alive) return;
      const d = Math.hypot(s.x - x, s.y - 5 - y);
      if (d > r + TANK.hw) return;
      let amount = Math.round(dmg * (d <= 6 ? 1 : Math.max(0.3, 1 - (d - 6) / (r + TANK.hw))));
      const absorbed = Math.min(s.shield, amount);
      s.shield -= absorbed; amount -= absorbed;
      s.hp -= amount;
      s.maxPower = Math.min(s.maxPower, Math.max(150, Math.round(1000 * s.hp / S.HP)));   // 피격 시 최대 파워 감소
      const c = credit(owner);
      if (c && owner !== i) { c.dealt += Math.min(amount, amount + s.hp < 0 ? amount + s.hp : amount); }
      hits.push({ slot: i, dmg: amount, absorbed, hp: Math.max(0, s.hp), shield: s.shield, maxPower: s.maxPower });
    });
    const sayHit = hits.find(h => h.dmg > 0 && seats[h.slot].hp > 0);
    ev.push({ t: r1(t), type: 'boom', x: r1(x), y: r1(y), r, kind, hits, say: sayHit && rand() < 0.6 ? { slot: sayHit.slot, text: pick(rand, LINES.hit) } : null });
    checkDeaths(t, owner);
  }

  // Laser: 바람·중력 무시, 지형과 쉴드를 직선으로 관통 (파워 = 사거리)
  if (w.laser) {
    const len = 120 + power * 0.6, cuts = [], hit = new Set();
    let ex = sx, ey = sy;
    for (let d = 0; d <= len; d += 2) {
      const x = sx + Math.cos(a) * d, y = sy - Math.sin(a) * d;
      if (x < 0 || x >= W || y >= H) break;
      ex = x; ey = y;
      if (y >= ground[Math.floor(x)] && d % 4 === 0) { cutCrater(ground, x, y, 3); cuts.push([r1(x), r1(y)]); }
      seats.forEach((s, i) => { if (s.alive && i !== si && Math.hypot(s.x - x, s.y - 5 - y) < 9) hit.add(i); });
    }
    const hits = [...hit].map(i => {
      const s = seats[i];
      s.hp -= w.dmg;
      s.maxPower = Math.min(s.maxPower, Math.max(150, Math.round(1000 * s.hp / S.HP)));
      me.dealt += w.dmg + Math.min(0, s.hp);
      return { slot: i, dmg: w.dmg, absorbed: 0, hp: Math.max(0, s.hp), shield: s.shield, maxPower: s.maxPower };
    });
    ev.push({ t: 0.15, type: 'laser', x1: r1(sx), y1: r1(sy), x2: r1(ex), y2: r1(ey), cuts, hits });
    checkDeaths(0.2, si);
    extend = 1.2;
  }

  // Napalm: 착탄 지점에서 낮은 쪽으로 흘러가며 탱크를 태움
  function burn(t, x, y) {
    const spec = w.napalm, start = Math.max(0, Math.min(W - 1, Math.floor(x)));
    const layer = new Map([[start, 0]]);
    let frontier = [start];
    for (let L = 1; frontier.length && layer.size < spec.cells; L++) {
      const next = [];
      for (const c of frontier) for (const n of [c - 1, c + 1]) {
        if (n < 0 || n >= W || layer.has(n) || ground[n] < ground[c] - 2) continue;   // 오르막은 못 오름
        layer.set(n, L); next.push(n);
        if (layer.size >= spec.cells) break;
      }
      frontier = next;
    }
    const cells = [...layer.entries()].map(([cx, L]) => [cx, L]);
    ev.push({ t: r1(t), type: 'napalm', x: r1(x), cells, dur: spec.dur, hot: !!spec.pierce });
    const tb = t + 1.2, hits = [];
    seats.forEach((s, i) => {
      if (!s.alive) return;
      let on = false;
      for (let c = Math.round(s.x - TANK.hw); c <= Math.round(s.x + TANK.hw); c++) if (layer.has(c)) { on = true; break; }
      if (!on) return;
      let amount = w.dmg * spec.dur, absorbed = 0;
      if (!spec.pierce) { absorbed = Math.min(s.shield, amount); s.shield -= absorbed; amount -= absorbed; }
      s.hp -= amount;
      s.maxPower = Math.min(s.maxPower, Math.max(150, Math.round(1000 * s.hp / S.HP)));
      if (i !== si) me.dealt += amount + Math.min(0, s.hp);
      hits.push({ slot: i, dmg: amount, absorbed, hp: Math.max(0, s.hp), shield: s.shield, maxPower: s.maxPower });
    });
    ev.push({ t: r1(tb), type: 'burn', hits });
    checkDeaths(tb, si);
    extend = Math.max(extend, t + spec.dur + 0.6);
  }

  let t = 0;
  while (projs.length && t < 20) {
    t += PHYS.dt;
    pending.sort((p, q) => p.t - q.t);
    while (pending.length && pending[0].t <= t) { const e = pending.shift(); explode(e.t, e.x, e.y, e.r, e.dmg, e.owner, e.kind); }
    const born = [];
    for (const p of projs) {
      p.vx += game.wind * PHYS.windAcc * PHYS.dt;
      p.vy += PHYS.g * PHYS.dt;
      p.x += p.vx * PHYS.dt; p.y += p.vy * PHYS.dt;
      if (p.x < 0 || p.x >= W) {
        if (game.boundary === 'wrap') p.x = (p.x + W) % W;
        else if (game.boundary === 'bounce') { p.vx *= -0.8; p.x = p.x < 0 ? -p.x : 2 * (W - 0.01) - p.x; }
        else { p.alive = false; p.pts.push([r1(p.x), r1(p.y)]); p.end = { t: r1(t), type: 'gone' }; continue; }
      }
      if (++p.n % PHYS.rec === 0) p.pts.push([r1(p.x), r1(p.y)]);
      const xi = Math.max(0, Math.min(W - 1, Math.floor(p.x)));
      const tank = seats.find((s, i) => s.alive && !(i === si && t < 0.3) && Math.abs(p.x - s.x) <= TANK.hw && p.y <= s.y && p.y >= s.y - TANK.h);
      if (tank || p.y >= ground[xi]) {
        const ey = tank ? p.y : ground[xi];
        p.alive = false; p.pts.push([r1(p.x), r1(ey)]); p.end = { t: r1(t), type: w.r ? 'boom' : 'puff' };
        if (w.napalm) burn(t, p.x, ey);
        else if (w.r) {
          explode(t, p.x, ey, w.r, w.dmg, si, wid);
          if (w.funky && !p.child) {                 // Funky Bomb: 자탄을 사방으로
            for (let k = 0; k < w.funky; k++) {
              const fa = -Math.PI / 2 + (rand() - 0.5) * Math.PI * 1.3, sp = 70 + rand() * 80;
              born.push(newProj(p.x, ey - 4, Math.cos(fa) * sp, Math.sin(fa) * sp, r1(t), true));
            }
          }
        } else ev.push({ t: r1(t), type: 'puff', x: r1(p.x), y: r1(ey) });
        continue;
      }
      if (w.split && !p.child && p.vy > 0) {          // MIRV: 정점을 지나면 5개로 분열
        p.alive = false; p.end = { t: r1(t), type: 'split' };
        ev.push({ t: r1(t), type: 'split', x: r1(p.x), y: r1(p.y) });
        for (let k = 0; k < w.split; k++) born.push(newProj(p.x, p.y, p.vx + (k - (w.split - 1) / 2) * 32, p.vy, r1(t), true));
      }
    }
    projs = projs.filter(p => p.alive).concat(born);
  }
  projs.forEach(p => { p.end = { t: r1(t), type: 'gone' }; });

  // 남은 연쇄 폭발과 추락을 끝날 때까지 처리
  for (let guard = 0; guard < 30; guard++) {
    if (pending.length) {
      pending.sort((p, q) => p.t - q.t);
      const e = pending.shift(); t = Math.max(t, e.t);
      explode(t, e.x, e.y, e.r, e.dmg, e.owner, e.kind);
      continue;
    }
    let end = t;
    const tf = t + 0.15;
    seats.forEach((s, i) => {
      if (!s.alive) return;
      const ny = restY(ground, s.x);
      if (ny <= s.y + 0.5) return;
      const dist = ny - s.y;
      let dmg = 0, para = false;
      if (dist > 6) {
        if (s.inv.parachute > 0) { s.inv.parachute--; para = true; } else dmg = Math.round((dist - 6) * 3);
      }
      const dur = para ? Math.max(0.5, dist / 45) : Math.max(0.25, Math.sqrt(dist / 220));
      s.y = ny; s.hp -= dmg;
      if (dmg) s.maxPower = Math.min(s.maxPower, Math.max(150, Math.round(1000 * s.hp / S.HP)));
      ev.push({ t: r1(tf), type: 'fall', slot: i, to: ny, dur: r1(dur), dmg, para, hp: Math.max(0, s.hp), maxPower: s.maxPower });
      end = Math.max(end, tf + dur);
    });
    if (end === t) break;
    t = end;
    checkDeaths(t, si);
  }
  ev.sort((p, q) => p.t - q.t);
  return {
    events: ev,
    tracks: tracks.map(p => ({ t0: p.t0, pts: p.pts, end: p.end })),
    duration: r1(Math.max(t + 1.6, extend))
  };
}

// AI: 후보 각도·파워를 시뮬레이션해 목표에 가장 가까운 탄착점을 고릅니다
function landing(game, x, y, angle, power, wind) {
  const a = angle * Math.PI / 180, v = power * PHYS.k, dt = 1 / 40;
  let px = x + Math.cos(a) * 14, py = y - 7 - Math.sin(a) * 14, vx = Math.cos(a) * v, vy = -Math.sin(a) * v;
  for (let t = 0; t < 12; t += dt) {
    vx += wind * PHYS.windAcc * dt; vy += PHYS.g * dt; px += vx * dt; py += vy * dt;
    if (px < 0 || px >= W) {
      if (game.boundary === 'wrap') px = (px + W) % W;
      else if (game.boundary === 'bounce') { vx *= -0.8; px = px < 0 ? -px : 2 * (W - 0.01) - px; }
      else return null;
    }
    if (py >= game.ground[Math.floor(px)]) return { x: px, y: py };
  }
  return null;
}

const AI = [
  { name: 'Moron', wind: 0, noise: 0 },
  { name: 'Shooter', wind: 0, noise: 9 },
  { name: 'Poolshark', wind: 0, noise: 4 },
  { name: 'Tosser', wind: 0.6, noise: 3 },
  { name: 'Chooser', wind: 0.9, noise: 2 },
  { name: 'Cyborg', wind: 1, noise: 1 }
];

function aiChoose(game, si, level, rand) {
  const me = game.seats[si];
  const owned = Object.keys(WEAPONS).filter(id => id === 'baby' || me.inv[id] > 0).filter(id => id !== 'tracer');
  if (level === 0) {
    return { angle: 5 + rand() * 170, power: 100 + rand() * (me.maxPower - 100), weapon: owned[Math.floor(rand() * owned.length)] };
  }
  const foes = game.seats.filter((s, i) => s.alive && i !== si);
  if (!foes.length) return { angle: 90, power: 100, weapon: 'baby' };
  const dist = s => Math.abs(s.x - me.x);
  const target = level >= 5 ? foes.reduce((p, q) => (p.hp + dist(p) < q.hp + dist(q) ? p : q)) : foes.reduce((p, q) => (dist(p) < dist(q) ? p : q));
  const prefs = level >= 4 ? ['nuke', 'deathshead', 'laser', 'babynuke', 'hotnapalm', 'mirv', 'funky', 'napalm', 'missile', 'baby']
    : level === 3 ? ['mirv', 'funky', 'napalm', 'missile', 'baby'] : ['missile', 'baby'];
  const reach = id => WEAPONS[id].napalm ? 60 : WEAPONS[id].split ? 50 : WEAPONS[id].r + 20;
  // 레이저: 직선 조준 (아래쪽 목표는 포신이 닿지 않아 제외)
  const laserAim = () => {
    const dx = target.x - me.x, up = (me.y - 9) - (target.y - 5), deg = Math.atan2(up, dx) * 180 / Math.PI;
    const d = Math.hypot(dx, up), pw = Math.min(me.maxPower, (d - 120) / 0.6 + 40);
    return deg >= 0 && deg <= 180 && 120 + pw * 0.6 >= d ? { angle: deg, power: Math.max(50, pw) } : null;
  };
  let weapon = prefs.find(id => owned.includes(id) && dist(target) > reach(id) && (id !== 'laser' || laserAim())) || 'baby';
  if (weapon === 'laser') { const l = laserAim(); return { ...l, angle: l.angle + (rand() - 0.5) * AI[level].noise * 0.5, weapon }; }
  const safe = reach(weapon) - 4;
  const wind = game.wind * AI[level].wind;
  let best = null;
  const tryShot = (ang, pw) => {
    if (ang < 2 || ang > 178 || pw < 50 || pw > me.maxPower) return;
    const hit = landing(game, me.x, me.y, ang, pw, wind);
    if (!hit || Math.hypot(hit.x - me.x, hit.y - me.y) < safe) return;
    const score = Math.hypot(hit.x - target.x, (hit.y - (target.y - 4)) * 0.6);
    if (!best || score < best.score) best = { angle: ang, power: pw, score };
  };
  for (let ang = 4; ang <= 176; ang += 2) for (let pw = 100; pw <= me.maxPower; pw += 25) tryShot(ang, pw);
  if (best) {
    const b = { ...best };
    for (let da = -1.5; da <= 1.5; da += 0.5) for (let dp = -12; dp <= 12; dp += 4) tryShot(b.angle + da, b.power + dp);
  } else best = { angle: target.x > me.x ? 50 : 130, power: Math.min(me.maxPower, 600) };
  const n = AI[level].noise;
  return {
    angle: Math.max(0, Math.min(180, best.angle + (rand() - 0.5) * 2 * n)),
    power: Math.max(50, Math.min(me.maxPower, best.power * (1 + (rand() - 0.5) * n * 0.01))),
    weapon
  };
}

// AI 상점: 난이도가 높을수록 방어구와 고급 화력을 삽니다. 이자를 위해 일부는 남깁니다
function aiShop(seat, level, rand, buy) {
  const lists = [
    () => ['missile', 'tracer', 'parachute', 'babynuke', 'fuel'].filter(() => rand() < 0.5),
    () => ['missile', 'parachute'],
    () => ['missile', 'shield', 'parachute'],
    () => ['missile', 'mirv', 'funky', 'napalm', 'shield', 'parachute'],
    () => ['heavy', 'parachute', 'babynuke', 'hotnapalm', 'funky', 'missile', 'battery'],
    () => ['heavy', 'parachute', 'nuke', 'deathshead', 'laser', 'hotnapalm', 'babynuke', 'battery']
  ];
  const keep = seat.money * 0.35;
  for (const id of lists[level]()) {
    if (seat.money - (WEAPONS[id] || S.ITEMS[id]).price < keep) continue;
    buy(seat, id);
  }
}

module.exports = { rng, makeTerrain, placeTanks, simulateShot, aiChoose, aiShop, AI };

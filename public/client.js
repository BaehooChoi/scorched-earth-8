'use strict';
/* 화면·조작·연출 담당. 게임 결과는 모두 서버가 계산하고, 브라우저는 받은 결과를 재생합니다. */
const { W, H, TANK, HP, PHYS, WEAPONS, WEAPON_ORDER, ITEMS, cutCrater, restY } = Shared;
const $ = id => document.getElementById(id);
const cv = $('cv'), ctx = cv.getContext('2d');
ctx.imageSmoothingEnabled = false;
const COLORS = ['#4f7d2b', '#4a4f57', '#b8412f', '#2f62b8', '#c9a227', '#7d43ad', '#cf6a1f', '#2a9a9a'];
const AI_NAMES = ['Moron', 'Shooter', 'Poolshark', 'Tosser', 'Chooser', 'Cyborg'];
const money = n => '$' + Math.round(n).toLocaleString('en-US');
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const now = () => performance.now() / 1000;
const rnd = Math.random;

let ws, st = null, queued = null, session = null, myId = null;
let ground = null, terrainDirty = true, theme = 'ice', roundKey = '';
let view = [], anim = null, fx = [], scorch = [], bubbles = [], burnt = new Set();
let shake = 0, flash = 0, deadline = 0, firedLocal = false, lastBeep = -1;
let aim = { angle: 45, power: 500, weapon: 'baby' }, aimDirty = false, aimSent = 0;
let muted = false, audio = null, noiseBuf = null;

// ---------- 연결 ----------
try { session = JSON.parse(sessionStorage.getItem('se8')); } catch {}
const save = v => { session = v; try { v ? sessionStorage.setItem('se8', JSON.stringify(v)) : sessionStorage.removeItem('se8'); } catch {} };
const send = m => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); };
let msgTimer;
function msg(text, sec = 4) { $('msg').textContent = text || ''; clearTimeout(msgTimer); if (text) msgTimer = setTimeout(() => { $('msg').textContent = ''; }, sec * 1000); }

function connect() {
  ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host);
  ws.onopen = () => { msg(''); if (session) send({ type: 'resume', ...session }); else send({ type: 'list' }); };
  ws.onclose = () => { msg('연결이 끊겼습니다. 다시 연결 중...', 3); setTimeout(connect, 1500); };
  ws.onmessage = e => onMessage(JSON.parse(e.data));
}
function onMessage(m) {
  switch (m.type) {
    case 'welcome': myId = m.id; save({ code: m.code, token: m.token }); break;
    case 'gone': save(null); show('home'); send({ type: 'list' }); break;
    case 'rooms': renderRooms(m.rooms); break;
    case 'error': msg(m.message); break;
    case 'toast': msg(m.text, 3); break;
    case 'state': if (anim) queued = m; else applyState(m); break;
    case 'aim': if (view[m.slot]) { view[m.slot].angle = m.angle; view[m.slot].power = m.power; } if (st) Object.assign(st.seats[m.slot], { angle: m.angle, power: m.power, weapon: m.weapon }); break;
    case 'move': if (view[m.slot]) { view[m.slot].x = m.x; view[m.slot].y = m.y; } if (st) Object.assign(st.seats[m.slot], { x: m.x, y: m.y, fuel: m.fuel }); break;
    case 'sim': startAnim(m); break;
  }
}

// ---------- 화면 전환 ----------
function show(name) { ['home', 'lobby', 'game', 'final'].forEach(s => { $(s).hidden = s !== name; }); }
const me = () => (st ? st.seats[st.me] : null);
const isHost = () => st && st.host === myId;

function applyState(m) {
  const prev = st; st = m;
  deadline = now() + m.left / 1000;
  if (m.phase === 'lobby') { show('lobby'); renderLobby(); return; }
  if (m.phase === 'final') { show('final'); renderFinal(); return; }
  show('game');
  if (m.phase === 'combat') {
    const key = m.round + ':' + m.seed;
    if (key !== roundKey) { roundKey = key; scorch = []; burnt = new Set(); fx = []; bubbles = []; theme = m.theme; makeBackground(m.theme, m.seed); view = []; }
    ground = m.ground.slice(); terrainDirty = true;
    view = m.seats.map((s, i) => ({
      x: s.x, y: s.y, hp: s.hp, shield: s.shield, maxPower: s.maxPower, alive: s.alive, inMatch: s.inMatch,
      angle: s.angle, power: s.power, fall: null, deadAt: view[i] && !view[i].alive ? view[i].deadAt : (s.alive ? null : -99)
    }));
    const newTurn = !prev || prev.phase !== 'combat' || prev.active !== m.active || (prev.fired && !m.fired);
    if (newTurn) firedLocal = false;
    if (newTurn && m.active === m.me && !m.fired) {
      const s = me();
      aim = { angle: s.angle, power: Math.min(s.power, s.maxPower), weapon: owned(s).includes(s.weapon) ? s.weapon : 'baby' };
      sfx('turn');
    }
  }
  $('shop').hidden = m.phase !== 'shop';
  $('summary').hidden = m.phase !== 'summary';
  if (m.phase === 'shop') renderShop();
  if (m.phase === 'summary') renderSummary();
  renderRoster();
}

function renderRooms(list) {
  const t = $('roomList');
  if (!list.length) { t.innerHTML = '<tr><td class="muted">열린 공개 방이 없습니다. 방을 만들어 보세요.</td></tr>'; return; }
  const phaseName = { lobby: '대기 중', shop: '게임 중', combat: '게임 중', summary: '게임 중', final: '결과' };
  t.replaceChildren(...list.map(r => {
    const tr = document.createElement('tr');
    [r.code, r.host + '의 방', `사람 ${r.humans}/8`, phaseName[r.phase]].forEach(v => { const td = document.createElement('td'); td.textContent = v; tr.append(td); });
    const td = document.createElement('td'); const b = document.createElement('button');
    b.textContent = '입장'; b.disabled = !r.open; b.onclick = () => enterRoom('join', r.code);
    td.append(b); tr.append(td); return tr;
  }));
}

function inviteBases() {
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  return local && st.urls.length ? st.urls : [location.origin];
}
function renderLobby() {
  $('roomCode').textContent = st.code;
  const links = inviteBases().map(b => `${b}/?room=${st.code}`);
  $('invite').value = links[0];
  $('inviteNote').textContent = links.length > 1 ? '다른 주소: ' + links.slice(1).join('  ') : (st.priv ? '비공개 방: 링크나 코드를 아는 사람만 들어옵니다.' : '');
  const host = isHost();
  $('slots').replaceChildren(...st.seats.map(s => {
    const tr = document.createElement('tr');
    const td1 = document.createElement('td'); td1.innerHTML = `<span class="swatch" style="background:${COLORS[s.i]}"></span> ${s.i + 1}`;
    const td2 = document.createElement('td');
    if (s.kind === 'human') td2.textContent = s.name + (st.seats[st.me] === s ? ' (나)' : '') + (s.online ? '' : ' · 재접속 대기');
    else if (host) {
      const sel = document.createElement('select');
      AI_NAMES.forEach((n, k) => sel.add(new Option('AI · ' + n, k)));
      sel.add(new Option('닫힘', 'closed'));
      sel.value = s.kind === 'closed' ? 'closed' : String(s.level);
      sel.onchange = () => send({ type: 'slot', index: s.i, value: sel.value === 'closed' ? 'closed' : Number(sel.value) });
      td2.append(sel);
    } else td2.textContent = s.kind === 'closed' ? '닫힘' : 'AI · ' + AI_NAMES[s.level];
    const td3 = document.createElement('td'); td3.className = 'muted';
    td3.textContent = s.kind === 'human' ? (s.i === st.hostSeat ? '방장' : '사람') : s.kind === 'ai' ? '친구가 들어오면 이 자리를 넘겨받음' : '';
    tr.append(td1, td2, td3); return tr;
  }));
  const o = st.options;
  [['optRounds', o.rounds], ['optMap', o.map], ['optMoney', o.money], ['optBoundary', o.boundary]].forEach(([id, v]) => { $(id).value = String(v); $(id).disabled = !host; });
  $('start').hidden = !host; $('waitHost').hidden = host;
}

function owned(s) { return WEAPON_ORDER.filter(id => id === 'baby' || (s.inv && s.inv[id] > 0)); }

function renderShop() {
  const s = me();
  const left = Math.max(0, Math.ceil(deadline - now()));
  $('shopInfo').textContent = ` 라운드 ${st.round + 1}/${st.rounds} 준비 · 보유 ${money(s.money)} · 남은 시간 ${left}초`;
  const cards = [];
  WEAPON_ORDER.filter(id => id !== 'baby').forEach(id => {
    const w = WEAPONS[id];
    cards.push([id, w.name, `${w.bundle}발 · ` + (w.desc || `반경 ${w.r} · 피해 ${w.dmg}${w.split ? '×' + w.split : ''}`), w.price, s.inv[id]]);
  });
  Object.entries(ITEMS).forEach(([id, it]) => cards.push([id, it.name, it.desc, it.price, id === 'fuel' ? s.fuel : s.inv[id]]));
  $('shopItems').replaceChildren(...cards.map(([id, name, desc, price, have]) => {
    const d = document.createElement('div'); d.className = 'item';
    d.innerHTML = `<b></b><br><span class="muted"></span><br>${money(price)} · 보유 ${have}<br>`;
    d.querySelector('b').textContent = name; d.querySelector('.muted').textContent = desc;
    const b = document.createElement('button'); b.textContent = '구매';
    b.disabled = s.money < price || s.ready;
    b.onclick = () => { send({ type: 'buy', id }); sfx('coin'); };
    d.append(b); return d;
  }));
  $('ready').textContent = s.ready ? '준비 취소' : '준비 완료';
  const humans = st.seats.filter(x => x.kind === 'human' && x.inMatch);
  $('readyList').textContent = '준비: ' + humans.map(x => `${x.name}${x.ready ? '✔' : '…'}`).join(' ');
}

function renderSummary() {
  $('sumTitle').textContent = `라운드 ${st.round} 결과`;
  const rows = [['순위', '이름', '순위 상금', '처치 보상', '피해 기여', '보유 자산']].concat(
    st.summary.map(r => [r.rank + '위', r.name, money(r.prize), money(r.bounty), money(r.damage), money(r.money)]));
  fillTable($('sumTable'), rows);
  const left = Math.max(0, Math.ceil(deadline - now()));
  $('sumNext').textContent = (st.round < st.rounds ? '다음: 상점' : '다음: 최종 결과') + ` (${left}초)`;
}
function renderFinal() {
  fillTable($('finalTable'), [['순위', '이름', '보유 자산', '처치', '점수']].concat(
    st.final.map(r => [r.rank + '위', r.name, money(r.money), r.kills, money(r.score)])));
  $('again').hidden = !isHost(); $('waitAgain').hidden = isHost();
}
function fillTable(t, rows) {
  t.replaceChildren(...rows.map((r, k) => {
    const tr = document.createElement('tr');
    r.forEach(v => { const c = document.createElement(k ? 'td' : 'th'); c.textContent = v; tr.append(c); });
    return tr;
  }));
}
function renderRoster() {
  if (!st || !st.seats[0].hasOwnProperty('money')) return;
  $('roster').replaceChildren(...st.seats.filter(s => s.inMatch).map(s => {
    const d = document.createElement('div');
    const v = view[s.i];
    const alive = st.phase !== 'combat' || (v ? v.alive : s.alive);
    d.className = (alive ? '' : 'dead') + (st.phase === 'combat' && st.active === s.i ? ' act' : '');
    const hp = v ? v.hp : s.hp;
    d.innerHTML = `<span class="swatch" style="background:${COLORS[s.i]}"></span> `;
    d.append(`${s.name}${s.kind === 'ai' ? '' : s.online ? '' : ' (끊김)'} · HP ${alive ? hp : '☠'} · ${money(s.money)} · 처치 ${s.kills}`);
    return d;
  }));
}

// ---------- 입력 ----------
function enterRoom(type, code) {
  initAudio();
  const name = $('name').value.trim();
  try { localStorage.setItem('se8name', name); } catch {}
  send({ type, name, code, priv: $('priv').checked });
}
try { $('name').value = localStorage.getItem('se8name') || ''; } catch {}
const inviteCode = (new URLSearchParams(location.search).get('room') || '').slice(0, 4).toUpperCase();
if (inviteCode) { $('inviteBox').hidden = false; $('inviteCode').textContent = inviteCode; $('code').value = inviteCode; if (session && session.code !== inviteCode) save(null); }
$('joinInvite').onclick = () => enterRoom('join', inviteCode);
$('quick').onclick = () => enterRoom('quick');
$('create').onclick = () => enterRoom('create');
$('join').onclick = () => enterRoom('join', $('code').value);
$('copy').onclick = () => { $('invite').select(); navigator.clipboard ? navigator.clipboard.writeText($('invite').value).then(() => msg('링크를 복사했습니다', 2)) : document.execCommand('copy'); };
$('leave').onclick = () => { send({ type: 'leave' }); save(null); st = null; show('home'); send({ type: 'list' }); };
$('start').onclick = () => send({ type: 'start' });
$('again').onclick = () => send({ type: 'again' });
$('ready').onclick = () => send({ type: 'ready', ready: !me().ready });
const sendOptions = () => send({ type: 'options', rounds: +$('optRounds').value, map: $('optMap').value, money: +$('optMoney').value, boundary: $('optBoundary').value });
['optRounds', 'optMap', 'optMoney', 'optBoundary'].forEach(id => { $(id).onchange = sendOptions; });
setInterval(() => { if (!$('home').hidden) send({ type: 'list' }); }, 3000);
setInterval(() => send({ type: 'ping' }), 60000);   // 대기 중에도 서버가 잠들지 않게

const myTurn = () => st && st.phase === 'combat' && st.active === st.me && !st.fired && !anim && !firedLocal && view[st.me] && view[st.me].alive;
const held = {};
let shiftDown = false;
function press(k) { initAudio(); if (held[k]) return; held[k] = { since: now(), next: now() + 0.28 }; stepKey(k, 1); }
function release(k) { delete held[k]; }
function stepKey(k, mult) {
  if (!myTurn()) return;
  const s = me();
  if (k === 'ArrowLeft' || k === 'ArrowRight') {
    aim.angle = clamp(Math.round((aim.angle + (k === 'ArrowLeft' ? 1 : -1) * (shiftDown ? 0.1 : 1) * mult) * 10) / 10, 0, 180);
  } else if (k === 'ArrowUp' || k === 'ArrowDown') {
    aim.power = clamp(Math.round(aim.power + (k === 'ArrowUp' ? 1 : -1) * (shiftDown ? 1 : 10) * mult), 0, s.maxPower);
  } else if (k === 'KeyA' || k === 'KeyD') { send({ type: 'move', dir: k === 'KeyD' ? 1 : -1 }); return; }
  aimDirty = true;
}
function cycleWeapon(d) {
  if (!myTurn()) return;
  const list = owned(me()); const i = list.indexOf(aim.weapon);
  aim.weapon = list[(i + d + list.length) % list.length]; aimDirty = true; sfx('click');
}
function fireNow() {
  if (!myTurn()) return;
  firedLocal = true; $('weaponList').hidden = true;
  send({ type: 'fire', angle: aim.angle, power: aim.power, weapon: aim.weapon });
}
const HOLD_KEYS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'KeyA', 'KeyD'];
addEventListener('keydown', e => {
  shiftDown = e.shiftKey;
  if (['INPUT', 'SELECT'].includes(document.activeElement.tagName) || $('game').hidden) return;
  if (HOLD_KEYS.includes(e.code)) { e.preventDefault(); if (!e.repeat) press(e.code); return; }
  if (e.code === 'Space' || e.code === 'Enter') { e.preventDefault(); if (!e.repeat) fireNow(); }
  else if (e.code === 'KeyQ') cycleWeapon(-1);
  else if (e.code === 'KeyE') cycleWeapon(1);
  else if (e.code === 'KeyB') send({ type: 'battery' });
  else if (e.code === 'KeyM') toggleMute();
  else if (e.code === 'Tab') { e.preventDefault(); toggleWeaponList(); }
});
addEventListener('keyup', e => { shiftDown = e.shiftKey; release(e.code); });
addEventListener('blur', () => Object.keys(held).forEach(release));
document.querySelectorAll('#console [data-key]').forEach(b => {
  b.addEventListener('pointerdown', e => { e.preventDefault(); press(b.dataset.key); });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => b.addEventListener(ev, () => release(b.dataset.key)));
});
$('fireBtn').onclick = fireNow;
$('wPrev').onclick = () => cycleWeapon(-1);
$('wNext').onclick = () => cycleWeapon(1);
$('batteryBtn').onclick = () => send({ type: 'battery' });
$('muteBtn').onclick = toggleMute;
function toggleMute() { muted = !muted; $('muteBtn').textContent = muted ? '소리 켜기' : '소리 끄기'; }
function toggleWeaponList() {
  const box = $('weaponList');
  box.hidden = !box.hidden;
  if (box.hidden || !st || !me()) return;
  box.replaceChildren(...owned(me()).map(id => {
    const b = document.createElement('button');
    b.textContent = `${WEAPONS[id].name} ${id === 'baby' ? '∞' : '×' + me().inv[id]}`;
    b.onclick = () => { if (myTurn()) { aim.weapon = id; aimDirty = true; } box.hidden = true; };
    return b;
  }));
}

// ---------- 소리 (Web Audio, 8비트 사각파) ----------
function initAudio() {
  if (audio) return;
  try {
    audio = new (window.AudioContext || window.webkitAudioContext)();
    noiseBuf = audio.createBuffer(1, audio.sampleRate * 2, audio.sampleRate);
    const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = rnd() * 2 - 1;
  } catch { audio = null; }
}
function tone(type, f0, f1, len, vol, delay = 0) {
  const t = audio.currentTime + delay, o = audio.createOscillator(), g = audio.createGain();
  o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + len);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0005, t + len);
  o.connect(g).connect(audio.destination); o.start(t); o.stop(t + len + 0.02);
}
function noise(len, vol, cutoff) {
  const t = audio.currentTime, src = audio.createBufferSource(), f = audio.createBiquadFilter(), g = audio.createGain();
  src.buffer = noiseBuf; f.type = 'lowpass'; f.frequency.setValueAtTime(cutoff, t); f.frequency.exponentialRampToValueAtTime(80, t + len);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0005, t + len);
  src.connect(f).connect(g).connect(audio.destination); src.start(t); src.stop(t + len);
}
function sfx(kind, size = 20, len = 1) {
  if (muted || !audio) return;
  if (kind === 'fire') { tone('square', 240, 60, 0.25, 0.06); noise(0.18, 0.15, 2500); }
  else if (kind === 'whistle') tone('sine', 1400, 300, Math.min(len, 6), 0.015);
  else if (kind === 'boom') noise(0.35 + size / 70, Math.min(0.5, 0.15 + size / 150), 900 + size * 10);
  else if (kind === 'laser') { tone('sawtooth', 1800, 200, 0.5, 0.05); noise(0.3, 0.1, 4000); }
  else if (kind === 'napalm') noise(Math.min(4, len), 0.08, 600);
  else if (kind === 'click') tone('square', 880, 880, 0.03, 0.03);
  else if (kind === 'coin') { tone('square', 1320, 1320, 0.06, 0.04); tone('square', 1760, 1760, 0.08, 0.04, 0.06); }
  else if (kind === 'tick') tone('square', 660, 660, 0.05, 0.04);
  else if (kind === 'turn') { tone('square', 523, 523, 0.08, 0.04); tone('square', 784, 784, 0.1, 0.04, 0.09); }
}

// ---------- 배경·지형 그리기 ----------
const PAL = {
  ice: { sky: ['#050a26', '#0b1a5c', '#1d42a6', '#2a5bc4'], far: '#4f74b4', farLit: '#7396cc', near: '#6b90c8', nearLit: '#93b3dd',
    top: '#ffffff', sub: '#f1f8fd', lit: ['#e6f2fa', '#d5e9f6'], shadow: ['#a6cbea', '#93bde3'], deep: ['#5d7390', '#4c6280'], stars: true },
  mountain: { sky: ['#1a1036', '#5a2a5e', '#b8485a', '#f08a4b'], far: '#6b4a6e', farLit: '#87607f', near: '#4d3a55', nearLit: '#644a66',
    top: '#8fd04a', sub: '#5e9a2d', lit: ['#a8723f', '#986638'], shadow: ['#7c502c', '#6b4527'], deep: ['#5a5658', '#4a4648'], stars: false },
  random: { sky: ['#071a2c', '#123d5e', '#2f6f8f', '#6aa6b8'], far: '#3d6a7a', farLit: '#5a8a96', near: '#2f5563', nearLit: '#467280',
    top: '#f6dc96', sub: '#ead08a', lit: ['#e0b96a', '#d3aa5b'], shadow: ['#b78944', '#a5793a'], deep: ['#7b6853', '#695846'], stars: true }
};
const hash = n => { const s = Math.sin(n * 12.9898) * 43758.5453; return s - Math.floor(s); };
const toU32 = hex => { const v = parseInt(hex.slice(1), 16); return (255 << 24) | ((v & 255) << 16) | (v & 0xff00) | (v >> 16); };
const bg = document.createElement('canvas'); bg.width = W; bg.height = H;
const terr = document.createElement('canvas'); terr.width = W; terr.height = H;
const tctx = terr.getContext('2d');

function makeBackground(th, seed) {
  const P = PAL[th] || PAL.ice, b = bg.getContext('2d');
  let s = seed % 100000 + 7;
  const r = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const mix = (a, c, t) => { const x = parseInt(a.slice(1), 16), y = parseInt(c.slice(1), 16); const ch = sh => Math.round(((x >> sh) & 255) * (1 - t) + ((y >> sh) & 255) * t); return `rgb(${ch(16)},${ch(8)},${ch(0)})`; };
  for (let y = 0; y < H; y += 5) {                  // 계단식 하늘 그라데이션 (픽셀 느낌)
    const t = y / H * 3, k = Math.min(2, Math.floor(t));
    b.fillStyle = mix(P.sky[k], P.sky[k + 1], t - k); b.fillRect(0, y, W, 5);
  }
  if (P.stars) for (let i = 0; i < 70; i++) { b.fillStyle = r() < 0.2 ? '#ffffff' : '#9fb4ff'; b.fillRect(Math.floor(r() * W), Math.floor(r() * H * 0.4), 1, 1); }
  // 먼 산: 봉우리마다 왼쪽은 밝은 면, 오른쪽은 그늘 면 (GIF의 설산)
  [[P.far, P.farLit, 0.52, 9, 50, 95], [P.near, P.nearLit, 0.6, 7, 35, 75]].forEach(([col, lit, base, n, hmin, hmax]) => {
    const peaks = Array.from({ length: n }, (_, k) => ({ x: (k + r() * 0.8) * W / (n - 1) - 30, h: hmin + r() * (hmax - hmin), s: 0.7 + r() * 0.6 }));
    for (let x = 0; x < W; x++) {
      let top = H * base, owner = null;
      for (const p of peaks) { const y = H * base - p.h + Math.abs(x - p.x) * p.s; if (y < top) { top = y; owner = p; } }
      top = Math.round(top);
      const litSide = owner && x < owner.x;
      b.fillStyle = litSide ? lit : col; b.fillRect(x, top, 1, H - top);
      if (owner) {                                   // 능선을 따라 내려가는 밝은 결
        b.fillStyle = litSide ? (th === 'ice' ? '#a7c2e6' : lit) : lit;
        for (let k = 1; k < 6; k++) { const yy = top + k * 9 + Math.round(Math.abs(x - owner.x) * 0.3) % 9; if (r() < 0.5) b.fillRect(x, yy, 1, 2); }
      }
      if (th !== 'mountain') { b.fillStyle = th === 'ice' ? '#c9dcf2' : '#ffffff'; b.fillRect(x, top, 1, 2); }
    }
  });
}

function makeScorch(x, y, r) {
  const cracks = [];
  const n = 5 + Math.floor(r / 8);
  for (let k = 0; k < n; k++) cracks.push({ a: Math.PI * (0.08 + 0.84 * rnd()), len: r * (0.5 + rnd() * 0.8) });
  return { x, y, r, cracks };
}
function renderTerrain() {
  const P = PAL[theme] || PAL.ice;
  const img = tctx.createImageData(W, H), d = new Uint32Array(img.data.buffer);
  const C = { top: toU32(P.top), sub: toU32(P.sub), lit: P.lit.map(toU32), sh: P.shadow.map(toU32), deep: P.deep.map(toU32),
    char0: toU32('#120e10'), char1: toU32('#2c2224'), char2: toU32('#4a3a36'), ember: toU32('#8a2a14') };
  const at = x => ground[Math.max(0, Math.min(W - 1, x))];
  for (let x = 0; x < W; x++) {
    const g = ground[x], slope = at(x + 6) - at(x - 6);
    const lit = slope <= 1;                            // 왼쪽에서 빛: 오르막 면은 밝게, 내리막 면은 그늘
    const rockAt = H - 10 - Math.floor(hash(x >> 2) * 6);
    for (let y = g; y < H; y++) {
      const depth = y - g;
      let c;
      if (depth < 2) c = C.top;
      else if (depth < 4) c = C.sub;
      else if (y > rockAt) c = hash(x * 1.3 + y * 7.7) < 0.15 ? C.deep[1] : C.deep[0];
      else {
        const band = Math.floor((x + (lit ? 1 : -1) * depth * 1.2) / 8);
        const streak = hash(band * 1.7 + Math.floor(depth / 30)) < 0.22;   // 사선 결
        const tone = hash(Math.floor((x + depth) / 14) * 3.1) < 0.5 ? 0 : 1;
        c = (lit !== streak) ? C.lit[tone] : C.sh[tone];
      }
      d[y * W + x] = c;
    }
  }
  for (const x of burnt) for (let y = ground[x]; y < Math.min(H, ground[x] + 3); y++) d[y * W + x] = (x + y) & 1 ? C.char1 : C.char0;
  for (const s of scorch) {                          // 그을린 크레이터와 균열
    const x0 = Math.max(0, Math.floor(s.x - s.r - 6)), x1 = Math.min(W - 1, Math.ceil(s.x + s.r + 6));
    for (let x = x0; x <= x1; x++) {
      for (let y = Math.max(ground[x], Math.floor(s.y - s.r * 0.3)); y < Math.min(H, s.y + s.r + 6); y++) {
        const dist = Math.hypot(x - s.x, y - s.y);
        if (dist > s.r + 5) continue;
        if (dist < s.r + 2) d[y * W + x] = C.char0;
        else if (hash(x * 7.1 + y * 3.3) < (s.r + 5 - dist) / 3) d[y * W + x] = hash(x + y * 9) < 0.18 ? C.ember : C.char1;
      }
    }
    for (const c of s.cracks) {
      for (let k = 0; k < c.len; k++) {
        const x = Math.round(s.x + Math.cos(c.a) * (s.r + k) + Math.sin(k * 0.7) * 1.2), y = Math.round(s.y + Math.sin(c.a) * (s.r + k));
        if (x >= 0 && x < W && y < H && y >= ground[x]) d[y * W + x] = k < c.len * 0.6 ? C.char0 : C.char2;
      }
    }
  }
  tctx.putImageData(img, 0, 0);
  terrainDirty = false;
}

// ---------- 탱크 (GIF 참조 픽셀 스프라이트) ----------
function shade(hex, f) {
  const v = parseInt(hex.slice(1), 16);
  const ch = sh => clamp(Math.round(((v >> sh) & 255) * f), 0, 255);
  return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
}
const px = (x, y, w, h, c) => { ctx.fillStyle = c; ctx.fillRect(Math.round(x), Math.round(y), w, h); };
function viewY(v, t) {
  if (!v.fall) return v.y;
  const p = (t - v.fall.t0) / v.fall.dur;
  if (p >= 1) { v.fall = null; return v.y; }
  return v.fall.from + (v.fall.to - v.fall.from) * (v.fall.para ? p : p * p);
}
function drawTank(i, t) {
  const v = view[i];
  const x = Math.round(v.x), dead = !v.alive;
  const y = dead ? restY(ground, v.x) : Math.round(viewY(v, t));
  const base = dead ? '#2e2724' : COLORS[i];
  const light = dead ? '#3d3430' : shade(base, 1.35), dark = dead ? '#1d1817' : shade(base, 0.62);
  const angle = (st.active === i && myTurn()) ? aim.angle : v.angle;
  // 포신
  if (!dead) {
    const a = angle * Math.PI / 180;
    for (let k = 3; k <= 13; k++) px(x + Math.cos(a) * k - 1, y - 9 - Math.sin(a) * k - 1, 2, 2, k > 11 ? light : dark);
  }
  // 궤도와 바퀴
  px(x - 9, y - 4, 19, 1, '#262626'); px(x - 10, y - 3, 21, 3, '#1c1c1c');
  for (let k = -8; k <= 8; k += 4) px(x + k, y - 2, 2, 1, dead ? '#3a3a3a' : shade(base, 0.9));
  // 차체
  px(x - 9, y - 7, 19, 3, base); px(x - 8, y - 7, 17, 1, light); px(x - 9, y - 5, 19, 1, dark);
  // 포탑 (파괴되면 날아가고 없음)
  if (!dead) { px(x - 4, y - 10, 9, 3, base); px(x - 3, y - 10, 7, 1, light); px(x + 1, y - 9, 2, 1, dark); }
  else {
    const age = t - v.deadAt;
    if (age < 7) for (let k = 0; k < 4; k++) if (rnd() < 0.7) px(x - 6 + rnd() * 12, y - 8 - rnd() * 4, 1, 2, rnd() < 0.5 ? '#ffb02e' : '#ff5a1f');
    if (age < 9 && rnd() < 0.12) fx.push({ type: 'smoke', x: x + (rnd() - 0.5) * 8, y: y - 8, r0: 2, r1: 7, vy: -14, vx: 4, life: 2, age: 0 });
    return;
  }
  // 방어막
  if (v.shield > 0) {
    ctx.strokeStyle = `rgba(120,230,255,${0.35 + 0.15 * Math.sin(t * 6)})`; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(x, y - 6, 15, Math.PI, 0); ctx.stroke();
  }
  if (v.fall && v.fall.para) drawChute(x, y - 11, 9);
  // 이름·체력
  const name = st.seats[i].name;
  ctx.font = '10px system-ui, "Malgun Gothic", sans-serif'; ctx.textAlign = 'center';
  ctx.fillStyle = '#000'; ctx.fillText(name, x + 1, y - 21);
  ctx.fillStyle = st.active === i ? '#ffe14d' : '#ffffff'; ctx.fillText(name, x, y - 22);
  px(x - 12, y - 18, 24, 3, '#000');
  px(x - 12, y - 18, Math.round(24 * clamp(v.hp / HP, 0, 1)), 3, v.hp > HP * 0.3 ? '#4ee36a' : '#ff5a3c');
  if (v.shield > 0) px(x - 12, y - 15, Math.round(24 * clamp(v.shield / 800, 0, 1)), 1, '#78e6ff');
  if (st.active === i && st.phase === 'combat') {
    const bob = Math.round(Math.sin(t * 6) * 2);
    ctx.fillStyle = '#ffe14d'; ctx.beginPath(); ctx.moveTo(x - 4, y - 36 + bob); ctx.lineTo(x + 4, y - 36 + bob); ctx.lineTo(x, y - 31 + bob); ctx.fill();
  }
}
function drawChute(x, y, r) {
  ctx.fillStyle = '#f4f4f4'; ctx.beginPath(); ctx.arc(x, y - r, r, Math.PI, 0); ctx.fill();
  ctx.fillStyle = '#c9c9c9'; for (let k = -r; k < r; k += 6) ctx.fillRect(x + k, y - r - 1, 2, 2);
  ctx.strokeStyle = '#dddddd'; ctx.lineWidth = 0.6; ctx.beginPath();
  [-r, -r / 3, r / 3, r].forEach(k => { ctx.moveTo(x + k, y - r); ctx.lineTo(x, y + 2); }); ctx.stroke();
}

// ---------- 발사 재생 ----------
function startAnim(m) {
  anim = { t0: now(), ev: m.events, tracks: m.tracks, dur: m.duration, idx: 0, slot: m.slot, weapon: m.weapon };
  if (view[m.slot]) { view[m.slot].angle = m.angle; view[m.slot].power = m.power; }
  if (st) { st.fired = true; Object.assign(st.seats[m.slot], { angle: m.angle, power: m.power, weapon: m.weapon }); }
  if (m.tracks[0]) sfx('whistle', 0, m.tracks[0].end ? m.tracks[0].end.t : 2);
}
function playEvent(e, t) {
  if (e.type === 'fire') {
    const a = e.angle * Math.PI / 180;
    fx.push({ type: 'star', x: e.x, y: e.y, r: 8, rot: rnd() * 3, life: 0.16, age: 0 });
    const v = view[e.slot];
    for (let k = 0; k < 4; k++) fx.push({ type: 'puff', x: v.x - Math.cos(a) * 10 + (rnd() - 0.5) * 6, y: v.y - 4 - rnd() * 3, r0: 2, r1: 6, vx: -Math.cos(a) * 12, vy: -6, life: 1.1, age: -k * 0.05 });
    if (e.say) say(e.slot, e.say);
    sfx('fire');
  } else if (e.type === 'split') {
    fx.push({ type: 'star', x: e.x, y: e.y, r: 7, rot: 0, life: 0.2, age: 0 }); sfx('click');
  } else if (e.type === 'puff') {
    for (let k = 0; k < 4; k++) fx.push({ type: 'puff', x: e.x + (rnd() - 0.5) * 6, y: e.y - 2, r0: 2, r1: 6, vx: 0, vy: -8, life: 1, age: 0 });
  } else if (e.type === 'boom') {
    cutCrater(ground, e.x, e.y, e.r); terrainDirty = true;
    scorch.push(makeScorch(e.x, e.y, e.r));
    explosion(e.x, e.y, e.r);
    sfx('boom', e.r);
    if (e.r >= 45) shake = Math.min(14, e.r / 6);
    if (e.r >= 80) flash = 1;
    applyHits(e.hits);
    if (e.say) say(e.say.slot, e.say.text);
  } else if (e.type === 'laser') {
    for (const [cx, cy] of e.cuts) cutCrater(ground, cx, cy, 3);
    terrainDirty = true;
    fx.push({ type: 'laser', x1: e.x1, y1: e.y1, x2: e.x2, y2: e.y2, life: 0.7, age: 0 });
    for (const h of e.hits) { const v = view[h.slot]; for (let k = 0; k < 14; k++) { const a = rnd() * 6.3, sp = 60 + rnd() * 120; fx.push({ type: 'spark', x: v.x, y: v.y - 5, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0.5, age: 0, color: rnd() < 0.5 ? '#ff4a4a' : '#ffffff' }); } }
    applyHits(e.hits);
    sfx('laser');
  } else if (e.type === 'napalm') {
    fx.push({ type: 'napalm', cells: e.cells, hot: e.hot, life: e.dur + 0.6, age: 0 });
    for (const [cx] of e.cells) burnt.add(cx);
    setTimeout(() => { terrainDirty = true; }, e.dur * 1000);
    fx.push({ type: 'star', x: e.x, y: ground[Math.floor(e.x)] || e.x, r: 12, rot: 0, life: 0.25, age: 0 });
    sfx('napalm', 0, e.dur);
  } else if (e.type === 'burn') {
    applyHits(e.hits);
  } else if (e.type === 'death') {
    const v = view[e.slot];
    v.alive = false; v.deadAt = t;
    explosion(v.x, v.y - 5, e.fx === 'trigger' ? 30 : 20);
    fx.push({ type: 'turret', x: v.x, y: v.y - 9, vx: (rnd() - 0.5) * 70, vy: -190, color: COLORS[e.slot], angle: v.angle, life: 5, age: 0 });
    say(e.slot, e.say);
    sfx('boom', 40); shake = Math.max(shake, 6);
    renderRoster();
  } else if (e.type === 'fall') {
    const v = view[e.slot];
    v.fall = { from: v.y, to: e.to, t0: t, dur: e.dur, para: e.para };
    v.y = e.to; v.hp = e.hp; v.maxPower = e.maxPower;
    if (e.dmg) fx.push({ type: 'text', x: v.x, y: e.to - 26, text: '-' + e.dmg, color: '#ff6a4d', life: 1.3, age: -e.dur });
  }
}
function applyHits(hits) {
  for (const h of hits) {
    Object.assign(view[h.slot], { hp: h.hp, shield: h.shield, maxPower: h.maxPower });
    if (h.dmg || h.absorbed) fx.push({ type: 'text', x: view[h.slot].x, y: view[h.slot].y - 26, text: h.dmg ? '-' + h.dmg : '방어', color: h.dmg ? '#ff6a4d' : '#78e6ff', life: 1.3, age: 0 });
  }
  renderRoster();
}
function say(slot, text) {
  if (!text) return;
  bubbles = bubbles.filter(b => b.slot !== slot);
  bubbles.push({ slot, text, until: now() + 2.4 });
}

// GIF 참조 폭발: 흰·노란 별 섬광 → 주황 화염구 + 검은 파편 → 검은 연기와 붉은 불씨
function explosion(x, y, r) {
  const s = Math.max(16, r * 1.5);
  const P = PAL[theme] || PAL.ice;
  fx.push({ type: 'star', x, y, r: s * 1.2, rot: rnd() * 3, life: 0.3, age: 0 });
  for (let k = 0; k < 5 + s / 6; k++) fx.push({ type: 'fire', x: x + (rnd() - 0.5) * s * 0.8, y: y + (rnd() - 0.5) * s * 0.6 - s * 0.15, r0: s * (0.18 + rnd() * 0.12), r1: s * (0.38 + rnd() * 0.25), vx: (rnd() - 0.5) * 10, vy: -10 - rnd() * 14, life: 0.55 + rnd() * 0.45, age: -rnd() * 0.12 });
  for (let k = 0; k < 6 + s / 3; k++) {
    const a = -Math.PI / 2 + (rnd() - 0.5) * Math.PI * 1.5, sp = (60 + rnd() * 170) * Math.sqrt(s / 25);
    fx.push({ type: 'rock', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, size: 2 + Math.floor(rnd() * 3), color: rnd() < 0.7 ? '#151515' : '#463630', life: 1.2 + rnd() * 0.6, age: 0 });
  }
  for (let k = 0; k < 4; k++) {
    const a = -Math.PI / 2 + (rnd() - 0.5) * 2, sp = 50 + rnd() * 100;
    fx.push({ type: 'rock', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, size: 2, color: P.top, life: 1, age: 0 });
  }
  for (let k = 0; k < 8 + s / 2; k++) {
    const a = rnd() * Math.PI * 2, sp = 90 + rnd() * 200;
    fx.push({ type: 'spark', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 40, life: 0.35 + rnd() * 0.3, age: 0, color: rnd() < 0.5 ? '#ffd23f' : '#ff7b1c' });
  }
  for (let k = 0; k < 4 + s / 7; k++) fx.push({ type: 'smoke', x: x + (rnd() - 0.5) * s * 0.7, y: y - rnd() * s * 0.4, r0: s * 0.22, r1: s * (0.55 + rnd() * 0.3), vx: (rnd() - 0.5) * 8, vy: -10 - rnd() * 10, life: 2.2 + rnd(), age: -0.25 - rnd() * 0.25, ember: true });
}

function drawFx(dt) {
  fx = fx.filter(p => (p.age += dt) < p.life);
  const order = { napalm: 0, smoke: 1, puff: 2, fire: 3, star: 4, laser: 5, rock: 6, spark: 7, turret: 8, text: 9 };
  fx.sort((a, b) => order[a.type] - order[b.type]);
  for (const p of fx) {
    if (p.age < 0) continue;
    const q = p.age / p.life;
    if (p.vx !== undefined) { p.x += p.vx * dt; p.y += p.vy * dt; }
    ctx.globalAlpha = 1;
    switch (p.type) {
      case 'star': {
        const R = p.r * (0.6 + 0.5 * q);
        ctx.globalAlpha = 1 - q * q;
        starPath(p.x, p.y, R, R * 0.42, 12, p.rot); ctx.fillStyle = '#ff7b1c'; ctx.fill();
        starPath(p.x, p.y, R * 0.72, R * 0.3, 12, p.rot + 0.26); ctx.fillStyle = '#ffd23f'; ctx.fill();
        ctx.fillStyle = '#fff8dc'; ctx.beginPath(); ctx.arc(p.x, p.y, R * 0.3, 0, 7); ctx.fill();
        break;
      }
      case 'fire': {
        const R = p.r0 + (p.r1 - p.r0) * Math.sqrt(q);
        const col = q < 0.15 ? '#fff4c4' : q < 0.35 ? '#ffd23f' : q < 0.6 ? '#ff8a1c' : q < 0.8 ? '#d9381e' : '#4a2420';
        ctx.globalAlpha = q < 0.8 ? 1 : (1 - q) * 5;
        ctx.fillStyle = col; ctx.beginPath(); ctx.arc(p.x, p.y, R, 0, 7); ctx.fill();
        if (q < 0.6) { ctx.fillStyle = q < 0.3 ? '#ffffff' : '#ffd23f'; ctx.beginPath(); ctx.arc(p.x - R * 0.25, p.y - R * 0.25, R * 0.45, 0, 7); ctx.fill(); }
        break;
      }
      case 'smoke': case 'puff': {
        p.vy *= 0.995;
        const R = p.r0 + (p.r1 - p.r0) * Math.sqrt(q);
        ctx.globalAlpha = (p.type === 'smoke' ? 0.8 : 0.6) * (1 - q);
        ctx.fillStyle = p.type === 'smoke' ? (q < 0.3 ? '#3a3236' : '#2a2a30') : '#d6d6d6';
        ctx.beginPath(); ctx.arc(p.x, p.y, R, 0, 7); ctx.fill();
        if (p.ember && q < 0.55) for (let k = 0; k < 2; k++) px(p.x + (rnd() - 0.5) * R, p.y + (rnd() - 0.5) * R, 1, 1, rnd() < 0.5 ? '#ff3b1f' : '#ff8a1c');
        break;
      }
      case 'rock':
        p.vy += 300 * dt;
        ctx.globalAlpha = q > 0.8 ? (1 - q) * 5 : 1;
        px(p.x, p.y, p.size, p.size, p.color);
        break;
      case 'spark':
        p.vy += 150 * dt;
        ctx.globalAlpha = 1 - q;
        px(p.x, p.y, 1, 1, p.color);
        break;
      case 'napalm': {                               // 경사를 타고 번지는 액체 화염
        const fade = p.age > p.life - 0.6 ? (p.life - p.age) / 0.6 : 1;
        for (const [cx, L] of p.cells) {
          if (p.age < L * 0.025) continue;
          const gy = ground[cx], h = 2 + Math.floor(rnd() * (p.hot ? 7 : 5) * fade);
          ctx.globalAlpha = fade;
          px(cx, gy - 1, 1, 2, p.hot ? '#ff3b1f' : '#c8401a');
          px(cx, gy - h, 1, h - 1, rnd() < 0.5 ? '#ff8a1c' : (p.hot ? '#fff1a8' : '#ffd23f'));
          if (rnd() < 0.015 * fade) fx.push({ type: 'smoke', x: cx, y: gy - 6, r0: 2, r1: 6, vx: 0, vy: -16, life: 1.4, age: 0 });
        }
        break;
      }
      case 'laser': {                                // 지형·쉴드를 관통하는 빔
        const a = 1 - q;
        ctx.globalAlpha = a; ctx.lineCap = 'round';
        ctx.strokeStyle = '#ff2a2a'; ctx.lineWidth = 5 + Math.sin(p.age * 60) * 1.5;
        ctx.beginPath(); ctx.moveTo(p.x1, p.y1); ctx.lineTo(p.x2, p.y2); ctx.stroke();
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.moveTo(p.x1, p.y1); ctx.lineTo(p.x2, p.y2); ctx.stroke();
        break;
      }
      case 'text':
        p.y -= 14 * dt; ctx.globalAlpha = 1 - q * q;
        ctx.font = 'bold 12px "Courier New", monospace'; ctx.textAlign = 'center';
        ctx.fillStyle = '#000'; ctx.fillText(p.text, p.x + 1, p.y + 1); ctx.fillStyle = p.color; ctx.fillText(p.text, p.x, p.y);
        break;
      case 'turret': {                               // 파괴된 탱크의 포탑이 낙하산을 달고 떠오름 (GIF 마지막 장면)
        p.vy += 220 * dt;
        const chute = p.vy > 0;
        if (chute) { p.vy = Math.min(p.vy, 20); p.vx *= 0.98; p.x += Math.sin(p.age * 2.5) * 10 * dt; }
        ctx.globalAlpha = q > 0.85 ? (1 - q) / 0.15 : 1;
        if (chute) drawChute(p.x, p.y - 2, 10);
        const a = p.angle * Math.PI / 180;
        for (let k = 2; k <= 9; k++) px(p.x + Math.cos(a) * k, p.y - 1 - Math.sin(a) * k, 2, 1, '#222');
        px(p.x - 4, p.y - 2, 9, 3, p.color); px(p.x - 3, p.y - 2, 7, 1, shade(p.color, 1.35));
        break;
      }
    }
  }
  ctx.globalAlpha = 1;
}
function starPath(x, y, R, r, n, rot) {
  ctx.beginPath();
  for (let k = 0; k < n * 2; k++) {
    const a = rot + k * Math.PI / n, rr = k % 2 ? r : R * (0.75 + 0.25 * ((k * 7) % 3) / 2);
    ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
  }
  ctx.closePath();
}

function drawTracks(t) {
  const step = PHYS.rec * PHYS.dt;
  for (const tr of anim.tracks) {
    const tt = t - tr.t0;
    if (tt < 0) continue;
    const endT = tr.end ? tr.end.t - tr.t0 : 99, live = tt < endT;
    const fade = live ? 1 : Math.max(0, 1 - (tt - endT) / 1.2);
    if (fade <= 0) continue;
    const idx = Math.min(tr.pts.length - 1, live ? tt / step : tr.pts.length - 1);
    const i0 = Math.floor(idx);
    // 점선 연기 궤적
    for (let k = Math.max(1, i0 - 50); k <= i0; k++) {
      const age = (i0 - k) / 50;
      ctx.globalAlpha = fade * (1 - age) * 0.85;
      const sz = 1 + Math.round(age * 2.5);
      px(tr.pts[k][0] - sz / 2, tr.pts[k][1] - sz / 2, sz, sz, k % 2 ? '#e8dccb' : '#c9bfb1');
    }
    ctx.globalAlpha = 1;
    if (!live) continue;
    const a = tr.pts[i0], b = tr.pts[Math.min(tr.pts.length - 1, i0 + 1)];
    const f = idx - i0, jump = Math.abs(b[0] - a[0]) > W / 2;
    const x = jump ? a[0] : a[0] + (b[0] - a[0]) * f, y = jump ? a[1] : a[1] + (b[1] - a[1]) * f;
    const prev = tr.pts[Math.max(0, i0 - 1)];
    const dir = Math.atan2(b[1] - prev[1], (jump ? 1 : b[0] - prev[0]) || 0.001);
    if (y < 0) {                                    // 화면 위로 나간 포탄 표시
      ctx.fillStyle = '#ffd23f'; ctx.beginPath(); ctx.moveTo(x, 2); ctx.lineTo(x - 4, 9); ctx.lineTo(x + 4, 9); ctx.fill();
      ctx.font = '9px monospace'; ctx.textAlign = 'center'; ctx.fillText(Math.round(-y), x, 19);
      continue;
    }
    drawMissile(x, y, dir, anim.weapon === 'nuke' || anim.weapon === 'babynuke' ? 1.7 : 1.2, t);
  }
}
function drawMissile(x, y, dir, sc, t) {
  ctx.save(); ctx.translate(x, y); ctx.rotate(dir); ctx.scale(sc, sc);
  ctx.fillStyle = 'rgba(255,160,50,0.35)'; ctx.beginPath(); ctx.arc(-6, 0, 5 + Math.sin(t * 40) * 1.5, 0, 7); ctx.fill();
  const fl = 4 + Math.round(rnd() * 3);
  ctx.fillStyle = '#ff8a1c'; ctx.fillRect(-5 - fl - 3, -1, fl + 3, 2);
  ctx.fillStyle = '#ffe36b'; ctx.fillRect(-5 - fl, -1.5, fl, 3);
  ctx.fillStyle = '#9c9c9c'; ctx.fillRect(-5, -3, 2, 6);
  ctx.fillStyle = '#e4e4e4'; ctx.fillRect(-4, -1.5, 8, 3);
  ctx.fillStyle = '#c0392b'; ctx.fillRect(4, -1, 2, 2);
  ctx.restore();
}

function drawBubbles(t) {
  bubbles = bubbles.filter(b => b.until > t);
  ctx.font = '11px system-ui, "Malgun Gothic", sans-serif'; ctx.textAlign = 'center';
  for (const b of bubbles) {
    const v = view[b.slot]; if (!v) continue;
    const x = clamp(v.x, 60, W - 60), y = (v.alive ? viewY(v, t) : restY(ground, v.x)) - 44;
    const w = ctx.measureText(b.text).width + 10;
    px(x - w / 2, y - 11, w, 15, '#ffffff'); ctx.strokeStyle = '#000'; ctx.lineWidth = 1; ctx.strokeRect(Math.round(x - w / 2) + 0.5, Math.round(y - 11) + 0.5, Math.round(w), 15);
    ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.moveTo(v.x - 3, y + 4); ctx.lineTo(v.x + 3, y + 4); ctx.lineTo(v.x, y + 9); ctx.fill();
    ctx.fillStyle = '#111'; ctx.fillText(b.text, x, y + 1);
  }
}

// 화면 위 HUD (GIF의 초록색 ANGLE | POWER 표시)
function drawHud(t) {
  const act = st.seats[st.active];
  ctx.textAlign = 'center';
  const hud = (text, x, y, size, align) => {
    ctx.font = `bold ${size}px "Courier New", monospace`; ctx.textAlign = align || 'center';
    ctx.fillStyle = '#0b3d17'; ctx.fillText(text, x + 1, y + 1); ctx.fillStyle = '#3ddc5c'; ctx.fillText(text, x, y);
  };
  if (act) {
    const mine = st.active === st.me && myTurn();
    const ang = mine ? aim.angle : view[st.active].angle, pow = mine ? aim.power : view[st.active].power;
    hud(`ANGLE: ${(+ang).toFixed(ang % 1 ? 1 : 0)}° | POWER: ${Math.round(pow)}`, W / 2, 18, 16);
    const left = st.fired || anim ? '' : ` - ${Math.max(0, Math.ceil(deadline - t))}s`;
    hud(`${act.name}${act.kind === 'ai' ? ` [${AI_NAMES[act.level]}]` : ''}${left}`, W / 2, 34, 11);
  }
  hud(`ROUND ${st.round}/${st.rounds}`, 8, 18, 12, 'left');
  const w = st.wind;
  hud(`WIND ${w < 0 ? '◀' : w > 0 ? '▶' : '·'} ${Math.abs(w)}`, W - 8, 18, 12, 'right');
  px(W - 108, 24, 100, 3, '#0b3d17');
  px(W - 58 + (w < 0 ? Math.round(w / 3) : 0), 24, Math.round(Math.abs(w) / 3), 3, '#3ddc5c');
}

function updateConsole(t) {
  if (!st || st.phase !== 'combat') { $('turnInfo').textContent = st && st.phase === 'shop' ? '상점 페이즈' : ''; return; }
  const s = me(), mine = myTurn(), act = st.seats[st.active];
  const leftSec = Math.max(0, Math.ceil(deadline - t));
  let info;
  if (!view[st.me] || !view[st.me].alive) info = '탈락했습니다. 관전 중입니다.';
  else if (mine) info = `내 차례입니다! 남은 시간 ${leftSec}초 · 바람 ${st.wind < 0 ? '◀' : '▶'} ${Math.abs(st.wind)}`;
  else if (act) info = `${act.name}의 차례${anim ? ' (포격 중)' : ''}`;
  $('turnInfo').textContent = info;
  const a = mine ? aim : { angle: s.angle, power: s.power, weapon: s.weapon };
  const vm = view[st.me] || s;
  $('angleVal').textContent = `${(+a.angle).toFixed(1)}°`;
  $('powerVal').textContent = `${Math.round(a.power)} / ${vm.maxPower}`;
  $('weaponVal').textContent = `${WEAPONS[a.weapon].name} ${a.weapon === 'baby' ? '∞' : '×' + (s.inv[a.weapon] || 0)}`;
  $('chips').textContent = `연료 ${s.fuel} · 배터리 ${s.inv.battery} · 낙하산 ${s.inv.parachute} · 쉴드 ${vm.shield || 0}`;
  document.querySelectorAll('#console button').forEach(b => { if (b.id !== 'muteBtn' && !b.closest('#weaponList')) b.disabled = !mine; });
  $('batteryBtn').disabled = !mine || !s.inv.battery;
  if (mine && leftSec <= 5 && leftSec !== lastBeep) { lastBeep = leftSec; sfx('tick'); }
}

// ---------- 메인 루프 ----------
let lastT = now();
function frame() {
  const t = now(), dt = Math.min(0.05, t - lastT); lastT = t;
  for (const k in held) if (t >= held[k].next) { const d = t - held[k].since; stepKey(k, d > 1.2 ? 5 : d > 0.6 ? 2 : 1); held[k].next = t + 0.05; }
  if (aimDirty && t - aimSent > 0.1 && myTurn()) { send({ type: 'aim', ...aim }); aimDirty = false; aimSent = t; }
  if (anim) {
    const at = t - anim.t0;
    while (anim.idx < anim.ev.length && anim.ev[anim.idx].t <= at) playEvent(anim.ev[anim.idx++], t);
    if (at >= anim.dur) { anim = null; if (queued) { const q = queued; queued = null; applyState(q); } }
  }
  if (st && !$('game').hidden) {
    if (st.phase === 'shop' && Math.floor(t * 2) % 2 === 0) $('shopInfo').textContent = ` 라운드 ${st.round + 1}/${st.rounds} 준비 · 보유 ${money(me().money)} · 남은 시간 ${Math.max(0, Math.ceil(deadline - t))}초`;
    if (st.phase === 'summary') $('sumNext').textContent = (st.round < st.rounds ? '다음: 상점' : '다음: 최종 결과') + ` (${Math.max(0, Math.ceil(deadline - t))}초)`;
    draw(t, dt);
    updateConsole(t);
  }
  requestAnimationFrame(frame);
}
function draw(t, dt) {
  ctx.save();
  if (shake > 0.3) { ctx.translate(Math.round((rnd() - 0.5) * shake), Math.round((rnd() - 0.5) * shake)); shake *= 0.9; } else shake = 0;
  ctx.drawImage(bg, 0, 0);
  if (ground && st.phase !== 'shop') {
    if (terrainDirty) renderTerrain();
    ctx.drawImage(terr, 0, 0);
    view.forEach((v, i) => { if (v.inMatch && !v.alive) drawTank(i, t); });
    view.forEach((v, i) => { if (v.inMatch && v.alive) drawTank(i, t); });
    if (anim) drawTracks(t - anim.t0);
    drawFx(dt);
    drawBubbles(t);
    if (st.phase === 'combat') drawHud(t);
  }
  ctx.restore();
  if (flash > 0.02) { ctx.fillStyle = `rgba(255,255,240,${flash})`; ctx.fillRect(0, 0, W, H); flash *= 0.9; }
}

makeBackground('ice', 12345);
connect();
requestAnimationFrame(frame);

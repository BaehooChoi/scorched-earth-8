// 서버와 브라우저가 함께 쓰는 규칙 (GDD 6장 무기·아이템 표)
(function (root) {
  'use strict';
  const W = 640, H = 360;                       // 게임 월드 크기 (픽셀, 참조 GIF와 같은 비율)
  const TANK = { hw: 10, h: 9, foot: 4 };       // 탱크 반폭, 높이, 받침 폭
  const HP = 300;
  const PHYS = { g: 200, k: 0.4, windAcc: 0.2, dt: 1 / 120, rec: 4 };
  // 파괴 반경은 GDD(1920px 기준)를 640px 화면에 맞춰 약 1/3로 줄였습니다
  const WEAPONS = {
    baby:     { name: 'Baby Missile', price: 0,     bundle: 0,  r: 10, dmg: 100 },
    missile:  { name: 'Missile',      price: 1500,  bundle: 5,  r: 15, dmg: 200 },
    mirv:     { name: 'MIRV',         price: 12000, bundle: 1,  r: 17, dmg: 220, split: 5 },
    babynuke: { name: 'Baby Nuke',    price: 10000, bundle: 1,  r: 40, dmg: 500 },
    nuke:     { name: 'Nuke',         price: 25000, bundle: 1,  r: 74, dmg: 900 },
    funky:    { name: 'Funky Bomb',   price: 9000,  bundle: 2,  r: 12, dmg: 150, funky: 8, desc: '착탄 후 자탄 8개를 사방으로 흩뿌림' },
    deathshead: { name: "Death's Head", price: 35000, bundle: 1, r: 30, dmg: 400, split: 9, desc: '정점에서 대형 탄두 9개로 분열' },
    napalm:   { name: 'Napalm',       price: 7000,  bundle: 2,  r: 0,  dmg: 40, napalm: { cells: 70, dur: 3 }, desc: '화염이 경사를 타고 흘러내림 (초당 40)' },
    hotnapalm: { name: 'Hot Napalm',  price: 14000, bundle: 1,  r: 0,  dmg: 80, napalm: { cells: 110, dur: 3, pierce: true }, desc: '쉴드를 뚫는 고열 화염 (초당 80)' },
    laser:    { name: 'Laser',        price: 18000, bundle: 2,  r: 0,  dmg: 600, laser: true, desc: '바람 무시, 지형·쉴드 직선 관통. 파워=사거리' },
    tracer:   { name: 'Tracer',       price: 100,   bundle: 10, r: 0,  dmg: 0, desc: '피해 없음. 바람과 궤적 확인용' }
  };
  const WEAPON_ORDER = ['baby', 'missile', 'mirv', 'funky', 'deathshead', 'babynuke', 'nuke', 'napalm', 'hotnapalm', 'laser', 'tracer'];
  const ITEMS = {
    shield:    { name: 'Regular Shield', price: 5000,  desc: '라운드 시작 시 자동 전개, 300 흡수' },
    heavy:     { name: 'Heavy Shield',   price: 12000, desc: '라운드 시작 시 자동 전개, 800 흡수' },
    parachute: { name: 'Parachute',      price: 2500,  desc: '추락 피해 무효 (1회)' },
    battery:   { name: 'Battery',        price: 3000,  desc: 'B키: 최대 파워 1000 복구' },
    fuel:      { name: 'Fuel Tank',      price: 2000,  desc: 'A/D 이동 연료 +100' }
  };
  const SHIELD_CAP = { shield: 300, heavy: 800 };

  // 폭발 지점을 원형으로 파내고, 위에 남은 흙은 아래로 떨어뜨립니다 (Falling Dirt)
  function cutCrater(ground, cx, cy, r) {
    const x0 = Math.max(0, Math.ceil(cx - r)), x1 = Math.min(W - 1, Math.floor(cx + r));
    for (let x = x0; x <= x1; x++) {
      const dy = Math.sqrt(Math.max(0, r * r - (x - cx) * (x - cx)));
      const top = cy - dy, bottom = cy + dy, g = ground[x];
      if (bottom <= g) continue;
      ground[x] = Math.min(H, Math.round(g + bottom - Math.max(top, g)));
    }
  }
  // 탱크가 올라설 높이: 차체 중앙 받침 부분에서 가장 높은 땅
  function restY(ground, x) {
    let y = H;
    for (let c = Math.max(0, Math.round(x - TANK.foot)); c <= Math.min(W - 1, Math.round(x + TANK.foot)); c++) y = Math.min(y, ground[c]);
    return y;
  }
  const api = { W, H, TANK, HP, PHYS, WEAPONS, WEAPON_ORDER, ITEMS, SHIELD_CAP, cutCrater, restY };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Shared = api;
})(this);

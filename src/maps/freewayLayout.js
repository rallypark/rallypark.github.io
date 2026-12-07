// Unfinished Freeway layout: all the shape data for the map. No rendering in here, so it can
// also run in Node for testing.
//
// Five unfinished carriageways (each one a LINE, each at its own height) built like a real
// interchange. Every line starts on its own pad and climbs a banked 270° loop ramp, passing
// back over its own start pad, and comes out in its place in the stack: the loops sit on
// alternate sides and are staggered, so the lines join one by one. The stack of decks then
// snakes through the city: a banked left-hander north, a long leg, a right-hander, east, another
// right-hander, a long leg south, and a left-hander back east. At the east end the lines drop
// out one at a time and spiral back down to the ground on loops. Dead End doesn't come down:
// it passes over Flyover's loop, then its deck just stops and you send it onto a dirt pile.
//
//   Express Lane   lowest deck, 30-40 m gaps             (easy)
//   Missing Span   bigger gaps, a step-down              (medium)
//   Overpass       higher, bigger spans, a big drop      (hard)
//   Flyover        way up, 100 m gaps, two step-downs    (hard)
//   Dead End       the top deck, then off the end onto the dirt  (pro)
//
// Decks are solid shapes (not part of the ground), so the city and its traffic run underneath.
// Every bend is banked (the outside edge is higher). Jumps only sit on the straights.
// Gap sizes in GAPS are tuned by simulating the cars (tools/freewaytune.mjs).

import { fbm, smoothstep, lerp } from '../noise.js';
import { LineIndex, smoothLine } from './shapes.js';
import { turtle } from './lines.js';

export const SIZE = 2560;
export const HALF = SIZE / 2;
export const N = SIZE + 1;
export const TILE = 256;

export const DECK = { W: 7, thick: 1.6, barrier: 1.1, minDeck: 4.5 };   // below minDeck the "deck" is an earth embankment
export const CITY = 1100;                                               // city radius (square-ish); hills beyond
export const AVENUES = [-960, -720, -480, -240, 0, 240, 480, 720, 960];   // north-south roads (x)
export const STREETS = [-900, -700, -500, -300, -100, 100, 300, 500, 700, 900]; // east-west roads (z)
export const ROAD_W = 7;                                                  // avenue half width

export const LOOP = { R: 62, A: 46 };            // loop ramps: radius, straight from the pad into the loop
export const PAD_BACK = 8;                       // start pads are short at the back (the deck passes over just behind)
export const BANK = { k: 18, max: 0.3 };         // bank (rise per metre across) = k / radius, up to max
// the stack: where it starts (west end), its centre line's bends, and each line's place in it
export const CORR = { x: -320, z: 40, R: 115, c1: 60, legN: 460, legM: 300, legS: 460 };
export const OFFSETS = { express: 44, missing: 22, overpass: 0, flyover: -22, deadend: -44 };   // + = right of travel
// west: each line's pad (x from the stack's start) and which side of its lane its loop is on
// (+1 right/south, -1 left/north). Loops side by side are on opposite sides; ones on the same
// side are 170 m apart, so every line comes straight out of its loop in its place in the stack.
const WEST = { deadend: { x: -540, side: -1 }, overpass: { x: -370, side: 1 }, flyover: { x: -370, side: -1 }, missing: { x: -200, side: 1 }, express: { x: -30, side: 1 } };   // (Dead End's furthest back: a long run-up to its first gap)
// east: where each line's loop down starts (m after the last bend), and which side it's on
const EAST = { express: { at: 80, side: 1 }, flyover: { at: 80, side: -1 }, missing: { at: 250, side: 1 }, overpass: { at: 420, side: 1 } };
const DEAD_END_RUN = 480;                        // Dead End: straight on (over Flyover's loop) to the send and the dirt

// lip to landing edge (m), tuned by simulation: each gap sized so its target car clears it with a few metres to spare
export const GAPS = {
  'ex-1': 24, 'ex-2': 28.5, 'ex-3': 32.5, 'ex-4': 37.5, 'ex-5': 40,
  'ms-1': 60.5, 'ms-2': 57, 'ms-3': 70, 'ms-4': 59, 'ms-5': 59.5,
  'op-1': 71, 'op-2': 68.5, 'op-3': 79.5, 'op-4': 69, 'op-5': 75.5,
  'fo-1': 72, 'fo-2': 93.5, 'fo-3': 70.5, 'fo-4': 88.5, 'fo-5': 67,
  'de-1': 73, 'de-2': 89.5, 'de-3': 72, 'de-4': 73.5, 'de-send': 114,
};
const G = (k) => (globalThis.__GAPS && globalThis.__GAPS[k]) ?? GAPS[k];

// Per line: deck height H, and jumps placed on named straights ([straight, metres in]):
//   wx = the west exit (after the loop), n = the north leg, m = the middle leg, s = the south leg,
//   de = Dead End's run-out. h = kicker height, step = the deck after the gap is this much
//   higher/lower (it stays there), land = landing ramp length. send: the deck just ends (Dead End)
//   and you land on a dirt pile below.
export const LINE_SPECS = [
  {
    key: 'express', name: 'Express Lane', level: 'easy', W: 7, H: 10,
    desc: 'The low deck. Banked loops, five missing spans. Start here.',   // (long gentle kickers and long landings: light cars get flicked by steep ones, and flat out you overshoot a lot)
    jumps: [
      { name: 'ex-1', at: ['n', 100], h: 1.2, land: 48, k: 16 },
      { name: 'ex-2', at: ['n', 270], h: 1.4, land: 48, k: 16 },
      { name: 'ex-3', at: ['m', 140], h: 1.5, land: 48, k: 16 },
      { name: 'ex-4', at: ['s', 100], h: 1.6, land: 48, k: 16 },
      { name: 'ex-5', at: ['s', 270], h: 1.7, land: 48, k: 16 },
    ],
  },
  {
    key: 'missing', name: 'Missing Span', level: 'medium', W: 7, H: 15,
    desc: 'Bigger gaps round the banked bends, and one drops you down a level.',
    jumps: [
      { name: 'ms-1', at: ['n', 110], h: 2 },
      { name: 'ms-2', at: ['n', 280], h: 2.2 },
      { name: 'ms-3', at: ['m', 120], h: 2.4, step: -3 },
      { name: 'ms-4', at: ['s', 110], h: 2.5 },
      { name: 'ms-5', at: ['s', 280], h: 2.6 },
    ],
  },
  {
    key: 'overpass', name: 'Overpass', level: 'hard', W: 7, H: 21,
    desc: 'High over the city. Huge spans missing, one big drop.',
    jumps: [
      { name: 'op-1', at: ['wx', 250], h: 2.6 },
      { name: 'op-2', at: ['n', 150], h: 2.8 },
      { name: 'op-3', at: ['n', 300], h: 3, step: -5 },
      { name: 'op-4', at: ['m', 130], h: 3 },
      { name: 'op-5', at: ['s', 160], h: 3.2 },
    ],
  },
  {
    key: 'flyover', name: 'Flyover', level: 'hard', W: 7, H: 28,
    desc: 'Way up. 100 m gaps and two big step-downs, round tight banked bends.',
    jumps: [
      { name: 'fo-1', at: ['wx', 250], h: 3 },
      { name: 'fo-2', at: ['n', 150], h: 3.2, step: -8 },
      { name: 'fo-3', at: ['m', 110], h: 3.4 },
      { name: 'fo-4', at: ['s', 140], h: 3.6, step: -6 },
      { name: 'fo-5', at: ['s', 310], h: 3 },
    ],
  },
  {
    key: 'deadend', name: 'Dead End', level: 'pro', W: 7, H: 35,
    desc: 'The top deck, round the inside of the big bends. Then it just stops: send it off the end onto the dirt.',
    jumps: [
      { name: 'de-1', at: ['wx', 330], h: 3.6 },
      { name: 'de-2', at: ['n', 150], h: 4, step: -6 },
      { name: 'de-3', at: ['m', 120], h: 4 },
      { name: 'de-4', at: ['s', 150], h: 4 },
      { name: 'de-send', at: ['de', 175], h: 4.5, send: { mound: 14, land: 110 } },
    ],
  },
];

const superR = (x, z) => Math.cbrt(Math.abs(x) ** 3 + Math.abs(z) ** 3);
const cube = (x, z) => { const ax = Math.abs(x), az = Math.abs(z); return ax * ax * ax + az * az * az; };
const S = (s, name) => ({ s, name });
const T = (t, r) => ({ t, r });

// the parts of every line's route (turtle ops), from its start pad
function routeOps(spec) {
  const d = OFFSETS[spec.key], C = CORR, w = WEST[spec.key];
  // the corridor (the stack's bends, with radii adjusted so the decks stay side by side)
  const bend = (t) => T(t, C.R - Math.sign(t) * d);
  const corridor = [S(C.c1, 'c1'), bend(-90), S(C.legN, 'n'), bend(90), S(C.legM, 'm'), bend(90), S(C.legS, 's'), bend(-90)];
  // west: pad, the loop up (it ends heading east), then straight into the stack (length set by placeWest)
  const west = [S(LOOP.A, 'pad'), T(w.side * 270, LOOP.R), S(0, 'wx')];
  // east: Dead End runs straight on; the rest loop down and finish on the ground
  let east;
  if (spec.key === 'deadend') east = [S(DEAD_END_RUN, 'de')];
  else { const e = EAST[spec.key]; east = [S(e.at, 'ex'), T(e.side * 270, LOOP.R), S(LOOP.A, 'fin')]; }
  return { west, corridor, east };
}

// where a line's pad goes, which way it faces (south for a loop to the right, north for one to
// the left), and how long its straight into the stack is
function placeWest(spec, west) {
  const d = OFFSETS[spec.key], C = CORR, w = WEST[spec.key], h0 = w.side > 0 ? 0 : Math.PI;
  const t = turtle(0, 0, h0, west.slice(0, 2));
  const p = { x: C.x + w.x, z: C.z + d - t.end.z, heading: h0 };
  west[2].s = C.x - (p.x + t.end.x);
  return p;
}

// ---------------------------------------------------------------- the decks
// One line: its path, and its deck height, bank and solidity along it.
function buildLine(spec) {
  const { west, corridor, east } = routeOps(spec);
  const p0 = placeWest(spec, west);
  const ops = [...west, ...corridor, ...east];
  const t = turtle(p0.x, p0.z, p0.heading, ops);
  const { pts } = smoothLine(t.pts, false, 2);
  const idx = new LineIndex(pts, false, spec.W + 30, SIZE);
  const L = idx.length;
  // the named straights, in s along this line (and the loops' centres)
  const straights = {}, loops = [];
  let s = 0, hx = p0.x, hz = p0.z, h = p0.heading;
  for (const o of ops) {
    const len = o.s !== undefined ? o.s : Math.abs(o.t) * Math.PI / 180 * o.r;
    if (o.name) straights[o.name] = [s, s + len];
    if (o.t && Math.abs(o.t) > 200) {                                          // a loop: remember its centre
      const sg = Math.sign(o.t), cx = hx - Math.cos(h) * o.r * sg, cz = hz + Math.sin(h) * o.r * sg;
      loops.push({ x: cx, z: cz, r: o.r });
    }
    // follow the turtle (for the loop centres)
    if (o.s !== undefined) { hx += Math.sin(h) * len; hz += Math.cos(h) * len; }
    else {
      const a = -o.t * Math.PI / 180, cx = hx - Math.cos(h) * o.r * Math.sign(o.t), cz = hz + Math.sin(h) * o.r * Math.sign(o.t);
      const ang = Math.atan2(hx - cx, hz - cz) + a;
      hx = cx + Math.sin(ang) * o.r; hz = cz + Math.cos(ang) * o.r; h += a;
    }
    s += len;
  }
  const scale = L / s;                                                          // (the smoothed path is a touch shorter)
  for (const k in straights) straights[k] = straights[k].map((v) => v * scale);
  const at = ([k, m]) => straights[k][0] + m;
  const pointAt = (s) => {
    s = Math.max(0, Math.min(L, s));
    let lo = 0, hi = pts.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (idx.s[mid] <= s) lo = mid; else hi = mid; }
    const A = pts[lo], B = pts[hi], seg = idx.s[hi] - idx.s[lo] || 1, f = (s - idx.s[lo]) / seg;
    return { x: A[0] + (B[0] - A[0]) * f, z: A[1] + (B[1] - A[1]) * f, heading: Math.atan2(B[0] - A[0], B[1] - A[1]) };
  };

  // bank: rise per metre to the right, from how fast the heading turns (smoothed so it eases in and out)
  const res = 1, n = Math.ceil(L / res) + 1;
  const bank = new Float32Array(n);
  {
    const kap = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = pointAt(i * res - 2).heading, b = pointAt(i * res + 2).heading;
      kap[i] = Math.atan2(Math.sin(b - a), Math.cos(b - a)) / 4;
    }
    const blur = (src, r) => {
      const pre = new Float64Array(n + 1), out = new Float32Array(n);
      for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + src[i];
      for (let i = 0; i < n; i++) { const a = Math.max(0, i - r), b = Math.min(n, i + r + 1); out[i] = (pre[b] - pre[a]) / (b - a); }
      return out;
    };
    const sm = blur(blur(kap, 12), 12);
    for (let i = 0; i < n; i++) bank[i] = Math.max(-BANK.max, Math.min(BANK.max, BANK.k * sm[i]));
  }
  const bankAt = (s) => { const f = Math.max(0, Math.min(n - 1.001, s / res)), i = Math.floor(f), t = f - i; return bank[i] * (1 - t) + bank[i + 1] * t; };

  // base height: flat on the pad, climbs round the loop (level by the time it passes back over the
  // pad), steps down at the step-downs, and (unless it's Dead End) comes back down round the last loop
  const H = spec.H;
  const ctrl = [[at(['pad', LOOP.A]), 0], [at(['wx', LOOP.R - 22]), H]];
  const easeBase = (s) => (s <= ctrl[0][0] ? 0 : s >= ctrl[1][0] ? H : lerp(0, H, smoothstep(ctrl[0][0], ctrl[1][0], s)));
  const jumps = spec.jumps.map((j) => {
    const lip = at(j.at), k = j.k ?? Math.max(9, j.h * 6.5), gap = G(j.name);          // (k: kicker length, longer = gentler)
    return { ...j, lip, k, gap, edge: lip + gap, land: j.land ?? Math.max(32, j.h * 11), step: j.step ?? 0 };   // (long landings: fast cars that overshoot still land on a slope)
  });
  const stepAt = (s) => jumps.reduce((a, j) => a + (s >= j.edge ? j.step : 0), 0);
  const off = straights.ex ? [straights.ex[1] - 40, straights.fin[0]] : null;
  const y = new Float32Array(n), solid = new Uint8Array(n), ground = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const s = i * res;
    let yy = easeBase(s) + stepAt(s);
    if (off) yy *= 1 - smoothstep(off[0], off[1], s);
    let sol = 1;
    for (const j of jumps) {
      const u = s - (j.lip - j.k);
      if (u >= 0 && u < j.k) yy += j.h * (u / j.k) ** 2;                    // kicker
      else if (s >= j.lip && s < j.edge) { sol = 0; yy = lerp(yy + j.h, yy + j.h + j.step, (s - j.lip) / j.gap); }   // missing span
      else if (!j.send && s >= j.edge && s < j.edge + j.land) yy += j.h * (1 - smoothstep(0, 1, (s - j.edge) / j.land));   // landing ramp
    }
    y[i] = yy; solid[i] = sol;
  }
  // past the end of Dead End the line is on the ground (the landing pile is part of the terrain)
  const send = jumps.find((j) => j.send);
  if (send) for (let i = 0; i < n; i++) if (i * res >= send.lip) { solid[i] = 0; ground[i] = 2; }   // 2: plain ground (no embankment)
  // low bits are earth embankments, not deck (and anything at ground level is just road)
  for (let i = 0; i < n; i++) if (solid[i] && y[i] < DECK.minDeck) { solid[i] = 0; ground[i] = 1; }
  // jumps must sit where the deck's flat (no bank)
  for (const j of jumps) {
    let worst = 0;
    for (let s = j.lip - j.k - 5; s < (j.send ? j.lip + 5 : j.edge + j.land + 5); s += 1) worst = Math.max(worst, Math.abs(bankAt(s)));
    if (worst > 0.01) console.warn(`freeway: ${j.name} sits on a banked bit (${worst.toFixed(3)})`);
  }

  const yAt = (s) => { const f = Math.max(0, Math.min(n - 1.001, s / res)), i = Math.floor(f), t = f - i; return y[i] * (1 - t) + y[i + 1] * t; };
  const solidAt = (s) => { const i = Math.round(s / res); return i >= 0 && i < n && solid[i] === 1; };
  const feats = jumps.map((j) => ({ s0: j.lip - j.k, end: j.send ? j.edge + j.send.land : j.edge + j.land, p: { jumps: 1 }, name: j.name }));
  return {
    ...spec, closed: false, pts, idx, L, straights, pointAt, y, solid, ground, bank, bankAt, res, yAt, solidAt, jumps, feats, loops,
    start: pointAt(4), startAt: 4, deck: true, send, padBack: PAD_BACK,
  };
}

// every stretch of a line within maxD of (x, z): [{ s, d, lat }], closest first, one per 20 m of line
// (a line can pass over itself, so there can be more than one)
export function lineHits(L, x, z, maxD) {
  const I = L.idx, list = I.buckets.get(I.cell(z) * I.GB + I.cell(x));
  if (!list) return [];
  const out = [], P = I.pts;
  for (const i of list) {
    const A = P[i], B = P[i + 1], ex = B[0] - A[0], ez = B[1] - A[1], len2 = ex * ex + ez * ez;
    let t = ((x - A[0]) * ex + (z - A[1]) * ez) / len2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = A[0] + ex * t, pz = A[1] + ez * t, d = Math.hypot(x - px, z - pz);
    if (d > maxD) continue;
    out.push({ s: I.s[i] + t * Math.sqrt(len2), d, lat: (ex * (z - pz) - ez * (x - px)) / Math.sqrt(len2) });
  }
  out.sort((a, b) => a.d - b.d);
  const keep = [];
  for (const h of out) if (!keep.some((k) => Math.abs(k.s - h.s) < 20)) keep.push(h);
  return keep;
}

// ---------------------------------------------------------------- generate
export function generate() {
  const t0 = performance.now();
  const heights = new Float32Array(N * N);
  const road = new Float32Array(N * N);      // asphalt
  const pave = new Float32Array(N * N);      // concrete (pavement, pads, verges)
  const idx = (j, i) => i * N + j;
  const area = (x0, z0, x1, z1, fn) => {
    const j0 = Math.max(0, Math.floor(x0 + HALF)), j1 = Math.min(N - 1, Math.ceil(x1 + HALF));
    const i0 = Math.max(0, Math.floor(z0 + HALF)), i1 = Math.min(N - 1, Math.ceil(z1 + HALF));
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) fn(-HALF + j, -HALF + i, idx(j, i));
  };

  // --- 1. ground: a flat city, hills round the edge
  area(-HALF, -HALF, HALF, HALF, (x, z, k) => {
    if (cube(x, z) < (CITY - 60) ** 3) return;                     // the city's flat: no noise to work out
    const r0 = superR(x, z);
    const r = r0 + fbm(x * 0.004, z * 0.004, 3, 21) * 50;
    heights[k] = smoothstep(CITY, CITY + 150, r) * (60 + fbm(x * 0.008, z * 0.008, 3, 22) * 45);
  });

  const lines = LINE_SPECS.map(buildLine);
  const loops = lines.flatMap((L) => L.loops);

  // how far (x, z) is from the freeway: the nearest deck, and 0 anywhere inside a loop
  const coarse = lines.map((L) => new LineIndex(L.pts.filter((_, i, a) => i % 4 === 0 || i === a.length - 1), false, 120, SIZE));
  const band = (x, z) => {
    let d = Infinity;
    for (const c of loops) if (Math.hypot(x - c.x, z - c.z) < c.r) return 0;
    for (const I of coarse) if (I.near(x, z)) d = Math.min(d, I.hit.d);
    return d;
  };

  // --- 2. which avenues stay open (traffic runs under the decks): not where a ramp, a pad or a
  // too-low deck crosses it
  const openAvenues = AVENUES.filter((X) => {
    for (const L of lines) for (let i = 0; i < L.y.length; i += 2) {
      const p = L.pointAt(i * L.res);
      if (Math.abs(p.x - X) > ROAD_W + L.W + 4) continue;
      if (Math.abs(superR(X, p.z)) > CITY - 6) continue;
      if (L.ground[i] === 1) return false;
      if (L.solid[i] && L.y[i] - DECK.thick - Math.abs(L.bank[i]) * L.W < 5.5) return false;
    }
    return true;
  });
  const avenueMask = (x) => { let a = 0; for (const X of openAvenues) a = Math.max(a, 1 - smoothstep(ROAD_W - 0.5, ROAD_W + 0.5, Math.abs(x - X))); return a; };

  // --- 3. roads. Avenues run north-south; the open ones go right under the freeway.
  const C6 = (CITY - 6) ** 3, inCity = (x, z) => cube(x, z) < C6;
  // (the grid is regular: avenues every 240 m from x = 0, streets every 200 m from z = 100)
  const avD = (x) => { const m = ((x % 240) + 240) % 240; return Math.min(m, 240 - m); };
  const stD = (z) => { const m = (((z - 100) % 200) + 200) % 200; return Math.min(m, 200 - m); };
  area(-CITY, -CITY, CITY, CITY, (x, z, k) => {
    if (!inCity(x, z)) return;
    const da = avD(x), ds = stD(z);
    road[k] = Math.max(1 - smoothstep(ROAD_W - 0.5, ROAD_W + 0.5, da), 1 - smoothstep(5.5, 6.5, ds));
    // footpaths either side
    if ((da > ROAD_W && da < ROAD_W + 4) || (ds > 6 && ds < 10)) pave[k] = 1;
  });

  // --- 4. under the freeway: rough concrete (no streets through it, except the open avenues),
  // and a valley through the hills wherever it gets near the edge. (Distance to the decks on a
  // 4 m grid first: it's only for soft edges.)
  let bx0 = Infinity, bx1 = -Infinity, bz0 = Infinity, bz1 = -Infinity;
  for (const L of lines) for (const [x, z] of L.pts) { bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x); bz0 = Math.min(bz0, z); bz1 = Math.max(bz1, z); }
  const BS = 4, BN = SIZE / BS + 1, bgrid = new Float32Array(BN * BN);
  for (let i = 0; i < BN; i++) for (let j = 0; j < BN; j++) {
    const x = -HALF + j * BS, z = -HALF + i * BS;
    let d = Infinity;
    if (x < bx0 - 120 || x > bx1 + 120 || z < bz0 - 120 || z > bz1 + 120) { bgrid[i * BN + j] = d; continue; }
    for (const I of coarse) if (I.near(x, z)) d = Math.min(d, I.hit.d);
    bgrid[i * BN + j] = d;
  }
  const inLoop = (x, z) => loops.some((c) => Math.hypot(x - c.x, z - c.z) < c.r - 9);
  area(bx0 - 110, bz0 - 110, bx1 + 110, bz1 + 110, (x, z, k) => {
    const d = bgrid[Math.round((z + HALF) / BS) * BN + Math.round((x + HALF) / BS)];
    if (d > 110) return;
    heights[k] *= smoothstep(40, 110, d);
    if (!inCity(x, z)) { pave[k] = Math.max(pave[k], (1 - smoothstep(25, 45, d)) * 0.6); return; }
    if (d < 160 && inLoop(x, z)) { road[k] = 0; pave[k] = 0; return; }      // inside the loops: plain ground
    const v = 1 - smoothstep(16, 26, d);
    pave[k] = Math.max(pave[k], v * 0.75);
    road[k] *= 1 - v * (1 - avenueMask(x));
  });

  // --- 5. start pads: flat asphalt round every line's start gate (the line passes back over the back of it)
  const pads = [];
  for (const L of lines) {
    const p = L.pointAt(0), fx = Math.sin(p.heading), fz = Math.cos(p.heading), back = PAD_BACK, front = 42, half = 17;
    pads.push({ x: p.x, z: p.z, heading: p.heading, back, front, half });
    area(p.x - 70, p.z - 70, p.x + 70, p.z + 70, (x, z, k) => {
      const dx = x - p.x, dz = z - p.z, u = dx * fx + dz * fz, v = Math.abs(dx * fz - dz * fx);
      const du = u < -back ? -back - u : u > front ? u - front : 0, dv = Math.max(0, v - half);
      const out = Math.hypot(du, dv) + fbm(x * 0.2, z * 0.2, 2, 41) * 1.2;
      const a = 1 - smoothstep(0, 1.5, out);
      if (a <= 0) return;
      heights[k] = lerp(heights[k], 0, a);
      road[k] = lerp(road[k], 0.62, a); pave[k] *= 1 - a;                       // (0.62: asphalt, but no road markings)
    });
  }
  const onPad = (x, z, grow = 0) => pads.some((P) => {
    const dx = x - P.x, dz = z - P.z, fx = Math.sin(P.heading), fz = Math.cos(P.heading), u = dx * fx + dz * fz, v = Math.abs(dx * fz - dz * fx);
    return u > -P.back - grow && u < P.front + grow && v < P.half + grow;
  });

  // --- 6. embankments: where a line is low (the bottom of the loops), an earth bank with retaining walls
  for (const L of lines) {
    const { W } = L;
    const boxes = [];
    let box = null;
    for (let i = 0; i <= L.y.length; i += 4) {
      if (i < L.y.length && L.ground[i] === 1) {
        const p = L.pointAt(i * L.res);
        if (!box) boxes.push(box = [Infinity, Infinity, -Infinity, -Infinity]);
        box[0] = Math.min(box[0], p.x); box[1] = Math.min(box[1], p.z); box[2] = Math.max(box[2], p.x); box[3] = Math.max(box[3], p.z);
      } else box = null;
    }
    for (const [X0, Z0, X1, Z1] of boxes) area(X0 - W - 30, Z0 - W - 30, X1 + W + 30, Z1 + W + 30, (x, z, k) => {
      for (const hh of lineHits(L, x, z, W + 3.2)) {
        const i = Math.round(hh.s / L.res);
        if (i < 0 || i >= L.y.length || L.ground[i] !== 1) continue;
        const yy = L.y[i] + hh.lat * L.bank[i];
        // flat on top (banked in the loops), a steep retaining wall down at the sides
        if (hh.d < W + 0.6) { heights[k] = Math.max(heights[k], yy); road[k] = 1; pave[k] = 0; }
        else if (yy > 0.2) heights[k] = Math.max(heights[k], yy * (1 - (hh.d - W - 0.6) / 2.5));
      }
    });
  }

  // --- 7. Dead End's landing: a big dirt pile below the end of the deck
  const DE = lines.find((l) => l.key === 'deadend');
  const send = DE.send, mound = [];
  {
    const S = send.send, kn = send.edge, top = S.mound, face = 14;
    const { idx: li, W } = DE;
    let X0 = Infinity, X1 = -Infinity, Z0 = Infinity, Z1 = -Infinity;
    for (let s = kn - face - 30; s < kn + S.land + 30; s += 4) { const p = DE.pointAt(s); X0 = Math.min(X0, p.x); X1 = Math.max(X1, p.x); Z0 = Math.min(Z0, p.z); Z1 = Math.max(Z1, p.z); }
    area(X0 - 40, Z0 - 40, X1 + 40, Z1 + 40, (x, z, k) => {
      if (!li.near(x, z)) return;
      const H = li.hit, u = H.s - kn;
      let mh;
      if (u < -face) return;
      if (u < 0) mh = top * smoothstep(-face, 0, u);
      else if (u < 4) mh = top;
      else if (u < S.land) mh = top * (1 - smoothstep(0, 1, (u - 4) / (S.land - 4)));
      else return;
      // wide, with gentle sides: it's a dirt pile
      const side = 1 - smoothstep(W + 3, W + 3 + mh * 1.0, H.d);
      if (side <= 0) return;
      heights[k] = Math.max(heights[k], mh * side);
      pave[k] = 0; road[k] = 0;
    });
    mound.push({ s: kn, top });
  }
  // past the send, Dead End follows the ground (for the menu fly-through and the line timer)
  for (let i = 0; i < DE.y.length; i++) if (DE.ground[i] === 2) { const p = DE.pointAt(i * DE.res); DE.y[i] = heights[idx(Math.round(p.x + HALF), Math.round(p.z + HALF))]; }

  const heightAt = (x, z) => {
    const fx = Math.min(Math.max(x + HALF, 0), SIZE - 1e-4), fz = Math.min(Math.max(z + HALF, 0), SIZE - 1e-4);
    const j = Math.floor(fx), i = Math.floor(fz), tx = fx - j, tz = fz - i, k = i * N + j;
    return (heights[k] * (1 - tx) + heights[k + 1] * tx) * (1 - tz) + (heights[k + N] * (1 - tx) + heights[k + N + 1] * tx) * tz;
  };
  const gridIndex = (x, z) => { const j = Math.round(x + HALF), i = Math.round(z + HALF); return i < 0 || j < 0 || i >= N || j >= N ? -1 : i * N + j; };

  // the top of whatever's under (x, z) at or below height y: a deck if there's one, else the ground
  const surfaceAt = (x, z, y = Infinity) => {
    let best = heightAt(x, z);
    for (const L of lines) for (const hh of lineHits(L, x, z, L.W + 0.8)) {
      if (!L.solidAt(hh.s)) continue;
      const dy = L.yAt(hh.s) + hh.lat * L.bankAt(hh.s);
      if (dy <= y + 1.5 && dy > best) best = dy;
    }
    return best;
  };
  // the lowest deck or ramp right under (x, z) apart from line L near s (for keeping pillars off things)
  const somethingBelow = (L0, s0, x, z, top) => {
    if (onPad(x, z, 4)) return true;
    for (const L of lines) for (const hh of lineHits(L, x, z, L.W + 6)) {
      if (L === L0 && Math.abs(hh.s - s0) < 40) continue;
      const i = Math.round(hh.s / L.res);
      if (L.y[i] < top - 3 && (L.solid[i] || L.ground[i])) return true;
    }
    return false;
  };

  // --- 8. what's on the decks: barriers, pillars (and the bare ones standing in the gaps)
  const pillars = [], barriers = [];
  const nearAvenue = (x) => AVENUES.some((X) => Math.abs(x - X) < ROAD_W + 5);
  for (const L of lines) {
    for (let s = 12; s < L.L - 4; s += 30) {
      const i = Math.round(s / L.res);
      const p = L.pointAt(s), top = L.y[i];
      if (top < DECK.minDeck + 0.5 || L.ground[i]) continue;
      if (nearAvenue(p.x) || somethingBelow(L, s, p.x, p.z, top)) continue;
      // in a missing span the pillar stands alone, its top a bit below the decks either side
      const bare = !L.solid[i];
      const yTop = bare ? Math.min(top, ...L.jumps.filter((j) => s > j.lip && s < j.edge).map((j) => L.yAt(j.lip - j.k))) - 3 : top - DECK.thick;
      pillars.push({ x: p.x, z: p.z, heading: p.heading, y0: heightAt(p.x, p.z) - 0.5, y1: yTop, w: L.W * 2 + 1, bare, bank: L.bank[i] });
    }
    // barrier runs: one per side per stretch of solid deck (or embankment above the ground)
    let run = null;
    for (let i = 0; i <= L.y.length; i++) {
      const on = i < L.y.length && (L.solid[i] || (L.ground[i] === 1 && L.y[i] > 1.5));
      if (on && !run) run = { a: i * L.res };
      if (!on && run) { run.b = (i - 1) * L.res; if (run.b - run.a > 3) barriers.push({ line: L.key, a: run.a, b: run.b }); run = null; }
    }
  }

  // --- 9. buildings: blocks between the roads, kept off the freeway, its loops and the pads
  const buildings = [];
  {
    let seed = 99;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const xs = [-HALF, ...AVENUES, HALF], zs = [-HALF, ...STREETS, HALF];
    for (let a = 0; a < xs.length - 1; a++) for (let b = 0; b < zs.length - 1; b++) {
      const bx0 = xs[a] + ROAD_W + 6, bx1 = xs[a + 1] - ROAD_W - 6, bz0 = zs[b] + 12, bz1 = zs[b + 1] - 12;
      if (bx1 - bx0 < 20 || bz1 - bz0 < 20) continue;
      // split the block into lots
      const nx = Math.max(1, Math.round((bx1 - bx0) / 46)), nz = Math.max(1, Math.round((bz1 - bz0) / 46));
      const lw = (bx1 - bx0) / nx, ld = (bz1 - bz0) / nz;
      for (let u = 0; u < nx; u++) for (let v = 0; v < nz; v++) {
        if (rnd() < 0.12) continue;                                 // the odd empty lot
        const cx = bx0 + (u + 0.5) * lw, cz = bz0 + (v + 0.5) * ld;
        const w = lw - 6 - rnd() * 8, d = ld - 6 - rnd() * 8;
        const corners = [[cx - w / 2, cz - d / 2], [cx + w / 2, cz - d / 2], [cx - w / 2, cz + d / 2], [cx + w / 2, cz + d / 2], [cx, cz], [cx, cz - d / 2], [cx, cz + d / 2], [cx - w / 2, cz], [cx + w / 2, cz]];
        if (corners.some(([x, z]) => superR(x, z) > CITY - 30 || band(x, z) < 34 || onPad(x, z, 12))) continue;
        // downtown (north-east) gets the towers
        const down = Math.exp(-((cx - 330) ** 2 + (cz + 430) ** 2) / (2 * 330 ** 2));
        const hgt = 10 + rnd() * 18 + down * (40 + rnd() * 110) + (rnd() < 0.08 ? 30 : 0);
        buildings.push({ x: cx, z: cz, w, d, h: Math.round(hgt), y: heightAt(cx, cz) - 0.5, tone: rnd() });
      }
    }
  }

  // --- 10. traffic: two lanes on every open avenue, into tunnels in the hills
  const lanes = [], tunnels = [];
  for (const X of openAvenues) {
    // each end runs out of the city in a cutting and into a tunnel in the hills
    const ends = [-1, 1].map((sg) => {
      const zEnd = Math.cbrt(Math.max(0, CITY ** 3 - Math.abs(X) ** 3));
      let zp = zEnd;
      while (zp < zEnd + 160 && heightAt(X, sg * zp) < 12) zp += 2;
      zp += 6;
      const za = Math.min(sg * (zEnd - 30), sg * (zp + 2)), zb = Math.max(sg * (zEnd - 30), sg * (zp + 2));
      area(X - 16, za, X + 16, zb, (x, z, k) => {
        const d = Math.abs(x - X), w = 1 - smoothstep(9.5, 11, d);
        heights[k] *= 1 - w;                                    // steep retaining walls each side
        if (d < ROAD_W + 0.5) road[k] = 1; else if (d < 12) pave[k] = Math.max(pave[k], 1);
      });
      tunnels.push({ x: X, z: sg * zp, facing: sg < 0 ? 0 : Math.PI });
      return sg * (zp + 16);                                  // cars drive 16 m into the dark, then vanish
    });
    lanes.push({ x: X - 3.5, dir: -1, z0: ends[0], z1: ends[1] }, { x: X + 3.5, dir: 1, z0: ends[0], z1: ends[1] });
  }

  // free roam starts on the Overpass pad
  const OP = lines.find((l) => l.key === 'overpass').pointAt(0);
  const spawn = { x: OP.x, z: OP.z, heading: OP.heading };
  return {
    heights, road, pave, heightAt, surfaceAt, gridIndex, lines, pillars, barriers, buildings, lanes, tunnels, mound, pads, loops,
    spawn: { ...spawn, y: heightAt(spawn.x, spawn.z) + 1 }, corridorBand: band, time: performance.now() - t0,
  };
}

// ---------------------------------------------------------------- shared geometry (render + physics)
// stretches of solid deck along a line: [[s0, s1], ...]
export function deckRuns(L) {
  const runs = [];
  let a = null;
  for (let i = 0; i <= L.solid.length; i++) {
    const on = i < L.solid.length && L.solid[i];
    if (on && a === null) a = i * L.res;
    if (!on && a !== null) { runs.push([a, (i - 1) * L.res]); a = null; }
  }
  return runs;
}
// the deck's top surface for one run: a ribbon, 1 m steps, a little wider than the track (banked)
export function deckRibbon(L, [s0, s1], half = L.W + 1.2) {
  const pos = [], idx = [], along = [];
  const n = Math.max(1, Math.ceil(s1 - s0));
  for (let k = 0; k <= n; k++) {
    const s = s0 + (s1 - s0) * k / n, p = L.pointAt(s), y = L.yAt(s), b = L.bankAt(s) * half;
    const rx = -Math.cos(p.heading), rz = Math.sin(p.heading);          // right of travel
    pos.push(p.x - rx * half, y - b, p.z - rz * half, p.x + rx * half, y + b, p.z + rz * half);
    along.push(s);
    if (k) { const a = (k - 1) * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  }
  return { pos: new Float32Array(pos), idx: new Uint32Array(idx), along };
}
// barrier blocks along both edges of a stretch (for physics): centre, half sizes, yaw, pitch
export function barrierBlocks(L, s0, s1, len = 4) {
  const out = [];
  for (let s = s0; s < s1 - 0.5; s += len) {
    const e = Math.min(s1, s + len), m = (s + e) / 2, p = L.pointAt(m), rx = -Math.cos(p.heading), rz = Math.sin(p.heading);
    for (const side of [-1, 1]) {
      const off = side * (L.W + 1.45), y0 = L.yAt(s) + off * L.bankAt(s), y1 = L.yAt(e) + off * L.bankAt(e);
      const pitch = Math.atan2(y1 - y0, e - s);
      out.push({ x: p.x + rx * off, y: (y0 + y1) / 2 + DECK.barrier / 2, z: p.z + rz * off, hx: 0.3, hy: DECK.barrier / 2, hz: (e - s) / 2 + 0.05, yaw: p.heading, pitch });
    }
  }
  return out;
}

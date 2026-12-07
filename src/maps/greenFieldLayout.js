// Green Field layout: all the shape data for the map. No rendering in here, so it can also
// run in Node for testing.
//
// A 2.5 km meadow built around five long LINES (like a bike park). Each line starts on its own flat
// dirt pad (hay bales down both sides, the gate in the middle), leaves it on a straight, zig-zags out
// through huge bermed turns, swings round at the far end and comes back home. Mostly tables (come up
// short and you land on the top); the harder lines mix in real gaps.
//
//   Hub (spawn) in the middle, dirt paths out to every line start
//   Meadow Flow  south-east  rollers, whoops and tables round big berms   (easy)
//   Gap Run      north       tables, a step-up, the first real gaps        (medium)
//   Ridge Line   south-west  tight berms, a built ridge, big gaps           (hard)
//   The Gauntlet west        switchbacks, tables and gaps one after another (hard)
//   Send It      mesa        off the mesa over the mega gap, then big gaps  (pro)
//
// Gap sizes in GAPS were tuned by simulating every car on every line.

import { fbm, smoothstep, lerp } from '../noise.js';
import { ease, Seq, LineIndex, smoothLine } from './shapes.js';
import { makeLine, rasterLine, turtle, rasterStartPad, START_PAD, START_STRAIGHT } from './lines.js';

export const SIZE = 2560;          // metres across
export const HALF = SIZE / 2;
export const N = SIZE + 1;         // 1 m height grid (physics + placement)
export const TILE = 256;           // terrain tile size
export const SCALE = HALF / 768;   // this map is this much bigger than the old 1.5 km one

export const HUB = { x: 0, z: 0, r: 32 };
export const MESA = { x: 840 * Math.sin(124 * Math.PI / 180), z: 840 * Math.cos(124 * Math.PI / 180), top: 150, slope: 170, h: 46 };

// Jump sizes (metres), tuned by driving every car over them in a simulation. Gaps: lip to landing
// edge. Tables: length of the flat top.
export const GAPS = {
  'mf-1': 40, 'mf-2': 41.5, 'mf-3': 42.5, 'mf-4': 49.5, 'mf-5': 43.5, 'mf-6': 44, 'mf-7': 45.5, 'mf-8': 52, 'mf-9': 59.5,
  'gr-1': 45, 'gr-2': 45, 'gr-up': 42, 'gr-3': 28, 'gr-4': 42.5, 'gr-5': 44.5, 'gr-6': 62.5, 'gr-7': 65.5, 'gr-8': 66.5,
  'rl-1': 51.5, 'rl-2': 45.5, 'rl-up': 28, 'rl-top': 56, 'rl-drop': 64, 'rl-3': 46.5, 'rl-4': 36, 'rl-5': 46.5, 'rl-6': 71, 'rl-7': 75,
  'ga-1': 54.5, 'ga-2': 43, 'ga-3': 44, 'ga-4': 44, 'ga-5': 44, 'ga-6': 44.5, 'ga-7': 71.5, 'ga-8': 71.5,
  'si-mega': 62, 'si-1': 44.5, 'si-down': 51.5, 'si-2': 44.5,
};
const G = (k) => (globalThis.__GAPS && globalThis.__GAPS[k]) ?? GAPS[k];
// gaps land straight onto the down-slope (no flat deck to slap into)
const gap = (name, o) => ({ deck: 0.5, ...o, name, gap: G(name) });
// tables: poppy kicker, long gentle landing (come up short and you land on the top)
const tbl = (name, o) => ({ land: Math.max(32, 12 * o.h), ...o, name, top: G(name) });

// ---------------------------------------------------------------- the lines
// Each line is a winding trail laid out like a turtle walk: a straight out of the start pad, then
// straights with jumps on them joined by tight turns with big berms. Mostly tables (everyone gets
// over, faster cars carry it further); the harder lines mix in real gaps.
const D = Math.PI / 180;
const T = (t, r) => ({ t, r });                      // turn (degrees, + = right), radius
const S = (s) => ({ s });                            // straight
const J = (seq) => ({ j: seq.profile() });
const hdg = (deg) => deg * D;                        // heading in degrees: 0 = south (+z), 90 = east, 180 = north

export { START_PAD };   // (start pads are shared: lines.js)

// pads a list of ops with straight to a set length
const opLen = (ops) => ops.reduce((a, o) => a + (o.s ?? 0) + (o.j ? o.j.length : 0), 0);
const leg = (len, ops) => [...ops, S(Math.max(30, len - opLen(ops)))];   // (always 30 m+ to land and set up for the berm)

// A trail: out of the start pad on a straight, then a zig-zag (legs swinging `swing` degrees either
// side of the heading `axis`, joined by bermed turns of radius R), across the far end (two 90° berms
// with `end` between), then back along a faster lane `back` on the other side, home.
// side: which way the far end turns (+1 right, -1 left).
function trail({ x, z, axis, swing, R, legs, end, endR = R, back, side = 1, home = [0, 0], homeR = 90, heading = axis }) {
  const ops = [S(START_STRAIGHT)];
  let dir = -side;                                  // the first leg swings away from the side we come back on
  ops.push(T(dir * swing, R));
  legs.forEach((l, i) => {
    ops.push(...l);
    if (i < legs.length - 1) { dir = -dir; ops.push(T(dir * 2 * swing, R)); }
  });
  // square off to the axis, then the far end
  ops.push(T(-dir * swing + side * 90, endR), ...end, { aim: home, r: homeR }, ...back, { aim: home, r: homeR }, { until: home, within: 10 });
  return turtle(x, z, heading * D, ops);
}

// start point: r metres out from the hub at angle a (degrees)
const at = (a, r) => [HUB.x + Math.sin(a * D) * r, HUB.z + Math.cos(a * D) * r];
const sq = () => new Seq();

function lineDefs() {
  const defs = [];

  // Meadow Flow (easy, south-east): rollers, whoops and tables round big berms. Everything's a table.
  {
    const a0 = 36, [x, z] = at(a0 + 14, 200);
    const t = trail({ x, z, axis: a0, swing: 70, R: 46, side: 1, home: at(a0 - 18, 190), legs: [
      leg(170, [S(20), J(sq().rollers(3, 16, 0.6).run(25).table(tbl('mf-1', { h: 1.8 })))]),
      leg(170, [S(25), J(sq().table(tbl('mf-2', { h: 2.2 })).run(25).rollers(6, 9, 0.35))]),
      leg(175, [S(25), J(sq().table(tbl('mf-3', { h: 2.4 })).run(30).table(tbl('mf-4', { h: 2.4 })))]),
      leg(170, [S(25), J(sq().rollers(4, 16, 0.45).run(20).table(tbl('mf-5', { h: 2.6 })))]),
      leg(170, [S(25), J(sq().table(tbl('mf-6', { h: 2.8 })).run(25).rollers(6, 9, 0.35))]),
    ], end: leg(220, [S(30), J(sq().table(tbl('mf-7', { h: 3 })).run(40).table(tbl('mf-8', { h: 3.2 })))]),
    back: [S(60), J(sq().table(tbl('mf-9', { h: 3.4 })).run(30).rollers(4, 18, 0.5)), S(40), T(30, 90), S(40), T(-30, 90)] });
    defs.push({ name: 'Meadow Flow', level: 'easy', desc: 'Rollers, whoops and tables round big berms. Everything clears. Start here.', W: 8, bermH: 9, ...t });
  }

  // Gap Run (medium, north): tables, a step-up, whoops and the first real gaps
  {
    const a0 = 188, [x, z] = at(a0 - 14, 170);
    const t = trail({ x, z, axis: a0, swing: 66, R: 40, side: -1, home: at(a0 + 16, 170), legs: [
      leg(155, [S(25), J(sq().table(tbl('gr-1', { h: 2.4 })))]),
      leg(150, [S(30), J(sq().gap(gap('gr-2', { h: 3, pit: 3 })))]),
      leg(155, [S(25), J(sq().table(tbl('gr-up', { h: 2.6, after: 2.2 })).run(30).to(24, 0))]),
      leg(150, [S(20), J(sq().rollers(6, 9, 0.5).run(20).table(tbl('gr-3', { h: 2.8 })))]),
      leg(155, [S(30), J(sq().table(tbl('gr-4', { h: 2.6 })))]),
      leg(155, [S(25), J(sq().table(tbl('gr-5', { h: 3 })))]),
    ], end: leg(180, [S(40), J(sq().gap(gap('gr-6', { h: 3.4, pit: 4 })))]),
    back: [S(60), J(sq().table(tbl('gr-7', { h: 3.6, k: 26 })).run(60).table(tbl('gr-8', { h: 4 }))), S(40), T(-30, 100)] });
    defs.push({ name: 'Gap Run', level: 'medium', desc: 'Tables, a step-up and whoops, then your first real gaps.', W: 8.5, bermH: 10, ...t });
  }

  // Ridge Line (hard, south-west): tight berms, a built ridge (step up, along the top, drop off)
  {
    const a0 = 318, [x, z] = at(a0 - 14, 170);
    const ridge = sq().gap(gap('rl-up', { h: 2.6, up: 2.4, after: 5, pit: 2 })).run(25).gap(gap('rl-top', { h: 2.6, pit: 6 })).run(20)
      .gap(gap('rl-drop', { h: 1.4, up: -2.6, after: 0, pit: 2, land: 60 }));
    const t = trail({ x, z, axis: a0, swing: 68, R: 34, side: -1, home: at(a0 + 16, 170), legs: [
      leg(170, [S(25), J(sq().table(tbl('rl-1', { h: 2.8 })))]),
      leg(190, [S(30), J(sq().table(tbl('rl-2', { h: 2.8 })))]),
      leg(260, [S(25), J(ridge)]),
      leg(190, [S(30), J(sq().gap(gap('rl-3', { h: 3.6, pit: 4 })))]),
      leg(180, [S(20), J(sq().rollers(7, 8, 0.45).run(20).table(tbl('rl-4', { h: 3 })))]),
      leg(190, [S(30), J(sq().table(tbl('rl-5', { h: 3 })))]),
    ], end: leg(260, [S(40), J(sq().gap(gap('rl-6', { h: 4.2, pit: 5 })))]),
    back: [S(60), J(sq().table(tbl('rl-7', { h: 4 }))), S(40), T(35, 70), S(30), T(-35, 70)] });
    defs.push({ name: 'Ridge Line', level: 'hard', desc: 'Tight berms and a built ridge: step up, gap along the top, drop off. Real gaps on the way back.', W: 8.5, bermH: 11, smooth: 6, ...t });
  }

  // The Gauntlet (hard, west): switchbacks with huge berms, a table then a gap on every other straight
  {
    const a0 = 252, [x, z] = at(a0 - 12, 210);
    const tb = (n, h) => J(sq().table(tbl(`ga-${n}`, { h })));
    const gp = (n, h, pit = 4) => J(sq().gap(gap(`ga-${n}`, { h, pit })));
    const t = trail({ x, z, axis: a0, swing: 66, R: 30, side: -1, home: at(a0 + 16, 170), legs: [
      leg(170, [S(30), tb(1, 2.6)]),
      leg(180, [S(30), gp(2, 3.4)]),
      leg(180, [S(30), tb(3, 2.8)]),
      leg(180, [S(30), gp(4, 3.6)]),
      leg(180, [S(30), tb(5, 3)]),
      leg(180, [S(30), gp(6, 4)]),
    ], end: leg(240, [S(40), tb(7, 3.2)]),
    back: [S(70), gp(8, 4.6, 5), S(40), T(-30, 90)] });
    defs.push({ name: 'The Gauntlet', level: 'hard', desc: 'Switchbacks round huge berms, tables and real gaps one after another.', W: 9, bermH: 12, smooth: 6, ...t });
  }

  // Send It (pro, east): across the mesa top heading south, off the edge and over the mega gap,
  // then west towards the hub through tight berms and big gaps
  {
    const hs = 345 * D, sx = MESA.x - Math.sin(hs) * (MESA.top - 12), sz = MESA.z - Math.cos(hs) * (MESA.top - 12);
    const toLip = 2 * MESA.top - 12 - 6 - 20;                             // metres on the mesa top before the lip
    const top = sq().run(toLip - 16).seg(16, 2.6, 'q').seg(4, 0, 'e');   // kicker at the edge: the mesa side is the landing
    const mega = sq().gap(gap('si-mega', { h: 6, pit: 9, land: 70 })).run(10);
    const gp = (n, h, pit = 5) => J(sq().gap(gap(`si-${n}`, { h, pit })));
    // then west to the hub: straights swinging either side, joined by bermed turns
    const t = turtle(sx, sz, hs, [S(20), J(top), S(MESA.slope + 10), J(mega), S(15), T(135, 34),
      ...leg(150, [S(25), gp(1, 4)]), T(-120, 32),
      ...leg(160, [S(25), J(sq().gap(gap('si-down', { h: 2.6, up: -4, after: -2, pit: 3 })).to(30, 0))]), T(120, 32),
      ...leg(150, [S(25), gp(2, 4.4)]), T(-60, 40), S(25)]);
    defs.push({ name: 'Send It', level: 'pro', padBack: 8, desc: 'Off the mesa and over the mega gap, then huge berms and big gaps back towards the hub.', W: 9, bermH: 12, smooth: 3, blend: 14, ...t });
  }
  return defs;
}
export const LINE_DEFS = lineDefs();

// Big smooth hills between the lines (x, z, radius, height)
const HILLS = [[-660, -800, 150, 24], [80, 760, 140, 20]].map(([x, z, r, h]) => ({ x, z, r, h }));

export const WOOD_RAMPS = [
  { x: -22, z: 50, a: Math.PI * 0.75, L: 6, W: 4, H: 1.6 },
  { x: 24, z: -52, a: -Math.PI * 0.25, L: 6, W: 4, H: 1.6 },
  { x: 320, z: 790, a: 0.6, L: 8, W: 4.5, H: 2.8 },
  { x: -560, z: 150, a: 2.4, L: 8, W: 4.5, H: 2.6 },
];

// Dirt paths from the hub out to the line starts (the line starts are right by the hub),
// plus the road up the mesa to Send It
const PATHS = [
  [[0, 0], [150, -260], [300, -520], [420, -560], [520, -520], [600, -480]],
];

const superR = (x, z) => Math.cbrt(Math.abs(x) ** 3 + Math.abs(z) ** 3);

function mesaH(x, z) {
  const d = Math.hypot(x - MESA.x, z - MESA.z);
  return MESA.h * (1 - ease(Math.min(1, Math.max(0, (d - MESA.top) / MESA.slope))));
}

function baseHeight(x, z, calm) {
  const rn = superR(x, z) + fbm(x * 0.0024 + 5, z * 0.0024 - 3, 3, 7) * 40 * SCALE;
  const edge = smoothstep(650 * SCALE, 810 * SCALE, rn);
  const mount = edge * (40 + fbm(x * 0.0036, z * 0.0036, 4, 3) * 40) + edge * edge * 60;
  const roll = (fbm(x * 0.003, z * 0.003, 4, 1) * 10 + fbm(x * 0.018, z * 0.018, 2, 11) * 0.9) * (1 - calm);
  let h = roll + mount;
  for (const b of HILLS) {
    const d = Math.hypot(x - b.x, z - b.z);
    if (d < b.r) h += b.h * ease(1 - d / b.r);
  }
  return h + mesaH(x, z);
}

// ---------------------------------------------------------------- generate
export function generate() {
  const t0 = performance.now();
  const heights = new Float32Array(N * N);
  const dirt = new Float32Array(N * N);
  const lines = LINE_DEFS.map((d) => makeLine(d, SIZE));

  // calm ground (no rolling noise) round the lines, the hub and the mesa, so jumps sit level
  const CS = 4, CN = SIZE / CS + 1;
  const calmIdx = lines.map((L) => new LineIndex(L.pts.filter((_, i) => i % 4 === 0), false, 170, SIZE));
  const calmAt = (x, z) => {
    let c = 1 - smoothstep(90, 200, Math.hypot(x - HUB.x, z - HUB.z));
    for (const I of calmIdx) if (I.near(x, z)) c = Math.max(c, 1 - smoothstep(50, 160, I.hit.d));
    return c;
  };
  const coarse = new Float32Array(CN * CN);
  for (let i = 0; i < CN; i++) for (let j = 0; j < CN; j++) { const x = -HALF + j * CS, z = -HALF + i * CS; coarse[i * CN + j] = baseHeight(x, z, calmAt(x, z)); }
  const baseAt = (x, z) => {
    const fx = Math.min(Math.max((x + HALF) / CS, 0), CN - 1.0001), fz = Math.min(Math.max((z + HALF) / CS, 0), CN - 1.0001);
    const j = Math.floor(fx), i = Math.floor(fz), tx = fx - j, tz = fz - i, k = i * CN + j;
    return (coarse[k] * (1 - tx) + coarse[k + 1] * tx) * (1 - tz) + (coarse[k + CN] * (1 - tx) + coarse[k + CN + 1] * tx) * tz;
  };
  const RS = 4, RN = SIZE / RS;
  const reserved = new Uint8Array(RN * RN);
  const reserve = (x0, z0, x1, z1) => {
    for (let i = Math.max(0, Math.floor((z0 + HALF) / RS)); i <= Math.min(RN - 1, Math.floor((z1 + HALF) / RS)); i++)
      for (let j = Math.max(0, Math.floor((x0 + HALF) / RS)); j <= Math.min(RN - 1, Math.floor((x1 + HALF) / RS)); j++) reserved[i * RN + j] = 1;
  };
  const heightAt = (x, z) => {
    const fx = Math.min(Math.max(x + HALF, 0), SIZE - 1e-4), fz = Math.min(Math.max(z + HALF, 0), SIZE - 1e-4);
    const j = Math.floor(fx), i = Math.floor(fz), tx = fx - j, tz = fz - i, k = i * N + j;
    return (heights[k] * (1 - tx) + heights[k + 1] * tx) * (1 - tz) + (heights[k + N] * (1 - tx) + heights[k + N + 1] * tx) * tz;
  };

  // --- 1. base ground
  for (let i = 0; i < N; i++) {
    const z = -HALF + i;
    for (let j = 0; j < N; j++) { const x = -HALF + j; heights[i * N + j] = baseAt(x, z) + fbm(x * 0.09, z * 0.09, 2, 9) * 0.1; }
  }

  // --- 2. paths (dirt, barely sunk)
  const paths = PATHS.map((c) => new LineIndex(smoothLine(c, false, 2).pts, false, 9, SIZE));
  for (const p of paths) {
    for (const [x, z] of p.pts) reserve(x - 7, z - 7, x + 7, z + 7);
    let X0 = Infinity, X1 = -Infinity, Z0 = Infinity, Z1 = -Infinity;
    for (const [x, z] of p.pts) { X0 = Math.min(X0, x); X1 = Math.max(X1, x); Z0 = Math.min(Z0, z); Z1 = Math.max(Z1, z); }
    for (let i = Math.floor(Z0 - 10 + HALF); i <= Math.ceil(Z1 + 10 + HALF); i++)
      for (let j = Math.floor(X0 - 10 + HALF); j <= Math.ceil(X1 + 10 + HALF); j++) {
        const x = -HALF + j, z = -HALF + i;
        if (!p.near(x, z)) continue;
        const k = i * N + j, w = 1 - smoothstep(2.6, 4.6, p.hit.d + fbm(x * 0.25, z * 0.25, 2, 35) * 1.2);
        heights[k] -= 0.08 * w;
        dirt[k] = Math.max(dirt[k], w * 0.9);
      }
  }

  // --- 3. the lines
  const g = { heights, road: dirt, N, half: HALF, reserve };
  for (const L of lines) rasterLine(L, g, heightAt);

  // --- 3b. start pads: a wide flat dirt area round every line's start gate
  for (const L of lines) rasterStartPad(L, g, heightAt);

  // --- 4. hub pad
  {
    const r1 = HUB.r + 14, hb = baseAt(HUB.x, HUB.z);
    reserve(HUB.x - r1 - 10, HUB.z - r1 - 10, HUB.x + r1 + 10, HUB.z + r1 + 10);
    for (let i = Math.floor(HUB.z - r1 + HALF); i <= Math.ceil(HUB.z + r1 + HALF); i++)
      for (let j = Math.floor(HUB.x - r1 + HALF); j <= Math.ceil(HUB.x + r1 + HALF); j++) {
        const x = -HALF + j, z = -HALF + i, k = i * N + j;
        const r = Math.hypot(x - HUB.x, z - HUB.z) + fbm(x * 0.08, z * 0.08, 2, 37) * 4;
        heights[k] = lerp(heights[k], hb - 0.1, 1 - smoothstep(HUB.r, r1, r));
        dirt[k] = Math.max(dirt[k], 1 - smoothstep(HUB.r - 2, HUB.r + 2, r));
      }
  }

  // --- 5. wooden ramp pads
  for (const r of WOOD_RAMPS) {
    const c = Math.cos(r.a), s = Math.sin(r.a);
    reserve(r.x - 16, r.z - 16, r.x + 16, r.z + 16);
    for (let i = Math.floor(r.z - 14 + HALF); i <= Math.ceil(r.z + 14 + HALF); i++)
      for (let j = Math.floor(r.x - 14 + HALF); j <= Math.ceil(r.x + 14 + HALF); j++) {
        const x = -HALF + j, z = -HALF + i, k = i * N + j;
        const dx = x - r.x, dz = z - r.z, u = dx * c + dz * s, v = Math.abs(-dx * s + dz * c);
        const du = u < -4 ? -4 - u : u > r.L + 3 ? u - r.L - 3 : 0;
        const w = 1 - smoothstep(1, 4, Math.hypot(du, Math.max(0, v - r.W / 2)) + fbm(x * 0.3, z * 0.3, 2, 36));
        dirt[k] = Math.max(dirt[k], w * 0.85);
      }
  }
  // the mesa top stays clear
  reserve(MESA.x - MESA.top, MESA.z - MESA.top, MESA.x + MESA.top, MESA.z + MESA.top);

  const gridIndex = (x, z) => {
    const j = Math.round(x + HALF), i = Math.round(z + HALF);
    return i < 0 || j < 0 || i >= N || j >= N ? -1 : i * N + j;
  };
  const isReserved = (x, z) => {
    const j = Math.floor((x + HALF) / RS), i = Math.floor((z + HALF) / RS);
    return i < 0 || j < 0 || i >= RN || j >= RN || reserved[i * RN + j] === 1;
  };
  const spawn = { x: HUB.x, z: HUB.z + 10, heading: Math.PI };       // facing north
  spawn.y = heightAt(spawn.x, spawn.z) + 1;

  return { heights, dirt, heightAt, gridIndex, isReserved, lines, paths, spawn, baseAt, time: performance.now() - t0 };
}


// Snow Mountain layout: a 2.5 km mountain built as big snowy shelves stepping up from the valley
// (lodge, frozen lake) to the summit in the north. No rendering in here, so it can run in Node.
//
//   valley   z > 470         lodge, frozen lake, ski lift base
//   lower    z -90..250      about 45 m up
//   upper    z -620..-340    about 100 m up
//   summit   z < -850        about 160 m up
//
// Five long LINES. Each starts on its own flat pad, then winds through huge bermed turns. Mostly
// tables (come up short and you land on the top); the harder lines mix in real gaps. Crevasses are
// real gaps: each one is cut across a line exactly as wide as the tuned gap.
//   Valley Flow    zig-zags across the valley and back: all tables               (easy)
//   Forest Run     across the lower shelf and back: tables, gaps and a crevasse   (medium)
//   Glacier Gap    across the upper shelf: big gaps and two crevasses            (hard)
//   Avalanche      down the west side: switchbacks, off two shelves, big gaps     (hard)
//   Big Mountain   off the summit, a mega crevasse, down every shelf, huge gaps   (pro)
// Gap sizes were tuned by driving every car over them in a simulation.

import { fbm, smoothstep, lerp } from '../noise.js';
import { Seq } from './shapes.js';
import { makeLine, rasterLine, turtle, rasterStartPad, START_STRAIGHT } from './lines.js';

export const SIZE = 2560;
export const HALF = SIZE / 2;
export const N = SIZE + 1;
export const TILE = 256;
export const SCALE = HALF / 768;

export const LODGE = { x: -480, z: 570, r: 30 };
export const LAKE = { x: -250, z: 1000, r: 120 };
export const SUMMIT = { x: -560, z: -930 };
export const LIFT = { x: -560, z0: 470, z1: -900 };

// shelves: [z where the slope down to the next shelf starts, z where it ends, height drop]
const STEPS = [[-850, -620, 60], [-340, -90, 55], [250, 470, 45]];

export const GAPS = {
  'vf-1': 45, 'vf-2': 43.5, 'vf-3': 42, 'vf-4': 45, 'vf-5': 52.5, 'vf-6': 53,
  'fr-1': 51, 'fr-2': 47.5, 'fr-3': 44.5, 'fr-crev': 46, 'fr-4': 54.5, 'fr-5': 52.5, 'fr-6': 60.5, 'fr-7': 62.5,
  'gg-1': 61.5, 'gg-crev1': 48.5, 'gg-2': 53, 'gg-4': 52, 'gg-crev2': 58,
  'av-t1': 60, 'av-1': 75, 'av-2': 91,
  'bm-crev': 84, 'bm-t1': 88.5, 'bm-1': 61, 'bm-3': 92,
};
const G = (k) => (globalThis.__GAPS && globalThis.__GAPS[k]) ?? GAPS[k];
const gap = (name, o) => ({ ...o, name, gap: G(name), land: o.land ?? Math.max(40, G(name)) });
const crev = (name, o) => ({ ...gap(name, { pit: 0, ...o }), tune: 'crevasse' });   // a crevasse gets cut under it

// ---------------------------------------------------------------- line building
const S = (s) => ({ s });
const T = (t, r) => ({ t, r });                      // turn (degrees), radius
const J = (seq) => ({ j: seq.profile() });
const sq = () => new Seq();
// tables: come up short and you land on the top (long gentle landing so overshooting is fine too)
const tbl = (name, o) => ({ land: Math.max(32, 12 * o.h), ...o, name, top: G(name) });
const opLen = (ops) => ops.reduce((a, o) => a + (o.s ?? 0) + (o.j ? o.j.length : 0), 0);
// a straight with jumps on it, padded to `len` (always 50 m+ after the last jump to land and brake for the berm)
const leg = (len, ops) => [...ops, S(Math.max(50, len - opLen(ops)))];
// zig-zag: legs swinging `swing` degrees either side of the way you're heading, joined by big bermed
// turns of radius R. Ends heading the same way it started (and level with the start for an even
// number of equal legs). side: which way the first swing turns (+1 / -1).
function zig(swing, R, legs, side = 1) {
  // pad every leg to the longest, so the zig-zag runs straight along its heading
  const L = Math.max(...legs.map(opLen));
  legs = legs.map((l) => opLen(l) < L ? [...l, S(L - opLen(l))] : l);
  const ops = [];
  let dir = side;
  ops.push(T(dir * swing, R));
  legs.forEach((l, i) => {
    ops.push(...l);
    if (i < legs.length - 1) { dir = -dir; ops.push(T(dir * 2 * swing, R)); }
  });
  ops.push(T(-dir * swing, R));
  return ops;
}
// a drop: a small kicker right where the shelf ends; the slope below is the landing
const dropKick = (seq) => seq.seg(14, 2.2, 'q').seg(4, 0, 'e');
const E = Math.PI / 2, W_ = -Math.PI / 2;            // headings: east, west (0 = south, downhill)

function lineDefs() {
  const defs = [];
  // (heading east a + turn swings south, +z; heading west it swings north; heading south it swings west)

  // Valley Flow (easy): zig-zags east across the valley floor through big berms, swings round and
  // comes back along the bottom of the valley. Everything's a table.
  {
    const t = turtle(-400, 620, E, [S(START_STRAIGHT), ...zig(55, 44, [
      leg(150, [S(30), J(sq().table(tbl('vf-1', { h: 1.8 })))]),
      leg(150, [S(30), J(sq().table(tbl('vf-2', { h: 2.2 })))]),
      leg(150, [S(30), J(sq().table(tbl('vf-3', { h: 2.4 })))]),
      leg(150, [S(30), J(sq().table(tbl('vf-4', { h: 2.6 })))]),
    ], -1), S(70), T(90, 70), S(80), T(90, 70), S(40), J(sq().rollers(5, 9, 0.35)), S(40),
      J(sq().table(tbl('vf-5', { h: 2.8 })).run(30).rollers(4, 18, 0.45)), S(40),
      J(sq().table(tbl('vf-6', { h: 3 }))), S(70)]);          // (a long run-out: the finish sits well after the last landing)
    defs.push({ name: 'Valley Flow', level: 'easy', desc: 'Rollers, whoops and tables round big berms across the valley. Everything clears.', W: 8, bermH: 9, ...t });
  }

  // Forest Run (medium): zig-zags west right across the lower shelf through the pines.
  // Tables, a real gap and a crevasse.
  {
    const t = turtle(450, 20, W_, [S(START_STRAIGHT), ...zig(50, 40, [
      [S(30), J(sq().table(tbl('fr-1', { h: 2.6 }))), S(50)],
      [S(30), J(sq().gap(gap('fr-2', { h: 3, pit: 3 }))), S(50)],
      [S(30), J(sq().table(tbl('fr-3', { h: 2.8 }))), S(50)],
      [S(30), J(sq().gap(crev('fr-crev', { h: 3.6 }))), S(50)],
    ], -1), S(30), J(sq().table(tbl('fr-4', { h: 3 }))), S(60), T(90, 45), S(0), T(90, 45),
      S(40), J(sq().table(tbl('fr-5', { h: 3.2 })).run(40).rollers(5, 10, 0.4)), S(60), J(sq().table(tbl('fr-6', { h: 3.4 }))), S(60),
      J(sq().gap(gap('fr-7', { h: 3.6, pit: 4 }))), S(70)]);
    defs.push({ name: 'Forest Run', level: 'medium', desc: 'Across the lower shelf through the pines and back: big berms, tables, gaps and a crevasse.', W: 8.5, bermH: 10, smooth: 6, ...t });
  }

  // Glacier Gap (hard): zig-zags east across the upper shelf: tables, a big gap and two crevasses
  {
    const t = turtle(-560, -540, E, [S(START_STRAIGHT), ...zig(50, 36, [
      [S(30), J(sq().table(tbl('gg-1', { h: 3.4 }))), S(50)],
      [S(30), J(sq().gap(crev('gg-crev1', { h: 4.6 }))), S(50)],
      [S(30), J(sq().table(tbl('gg-2', { h: 3.6 }))), S(50)],
      [S(30), J(sq().gap(gap('gg-4', { h: 4.6, pit: 5 }))), S(50)],
    ], 1), S(30), J(sq().gap(crev('gg-crev2', { h: 4.8 }))), S(70)]);
    defs.push({ name: 'Glacier Gap', level: 'hard', desc: 'Across the glacier round huge berms: tables, a big gap and two crevasses to clear.', W: 9, bermH: 11, smooth: 6, ...t });
  }

  // Avalanche (hard): down the west side. Switchbacks on each shelf, then off the edge of it with a
  // big gap at the bottom of the drop.
  {
    const x = -800;
    const mid = sq().run(20).gap(gap('av-1', { h: 4, pit: 5 })).run(20);
    const low = sq().gap(gap('av-2', { h: 4.4, pit: 5 })).run(20);
    const t = turtle(x, -600, 0, [S(START_STRAIGHT), ...zig(45, 36, [
      leg(120, [S(30), J(sq().table(tbl('av-t1', { h: 3.2 })))]),
      leg(120, [S(30)]),
    ], -1), { toZ: -90 + 10 }, J(mid), { toZ: 470 + 30 }, J(low), S(70)]);
    defs.push({ name: 'Avalanche', level: 'hard', desc: 'Down the west side: switchbacks round huge berms, off two shelves and big gaps at speed.', W: 9, bermH: 11, smooth: 3, ...t });
  }

  // Big Mountain (pro): off the summit, the mega crevasse, then down every shelf with switchbacks and huge gaps
  {
    const x = 640, z0 = -940;
    const t = turtle(x, z0, 0, [
      S(START_STRAIGHT), J(dropKick(sq().run(-850 - z0 - START_STRAIGHT - 18 - 4))), S(230 + 30),
      J(sq().gap(crev('bm-crev', { h: 5, land: 70 })).run(10)), S(40), ...zig(45, 38, [
        leg(130, [S(30), J(sq().table(tbl('bm-t1', { h: 4 })))]),
        leg(130, [S(30)]),
      ], -1), { toZ: -90 + 10 }, J(sq().table(tbl('bm-1', { h: 4.6 })).run(20)),
      { toZ: 470 + 30 }, J(sq().gap(gap('bm-3', { h: 5, pit: 6 })).run(10)), S(70)]);
    defs.push({ name: 'Big Mountain', level: 'pro', desc: 'Off the summit, over the mega crevasse and down every shelf round huge berms. Fastest cars only.', W: 10, bermH: 12, smooth: 3, ...t });
  }
  return defs;
}
export const LINE_DEFS = lineDefs();

// ---------------------------------------------------------------- ground
const superR = (x, z) => Math.cbrt(Math.abs(x) ** 3 + Math.abs(z) ** 3);
function shelfH(z) {
  let h = 0;
  for (const [a, b, dh] of STEPS) h += dh * smoothstep(b, a, z);
  return h;
}
function baseHeight(x, z, calm = 0) {
  let h = shelfH(z);
  h += (fbm(x * 0.0026, z * 0.0026, 3, 301) * 7 + fbm(x * 0.02, z * 0.02, 2, 302) * 1.2) * (1 - calm * 0.85);
  // jagged peaks all round the edge, tallest behind the summit
  const rn = superR(x, z) + fbm(x * 0.0024 + 3, z * 0.0024 + 8, 3, 303) * 50 * SCALE;
  const edge = smoothstep(640 * SCALE, 780 * SCALE, rn);
  h += edge * (70 + fbm(x * 0.005, z * 0.005, 4, 304) * 60) + edge * edge * 120;
  h += smoothstep(-1000, -1180, z) * (120 + fbm(x * 0.006, z * 0.006, 3, 305) * 60);
  return h;
}

// ---------------------------------------------------------------- generate
export function generate() {
  const t0 = performance.now();
  const heights = new Float32Array(N * N);
  const track = new Float32Array(N * N);      // packed snow (lines)
  const ice = new Float32Array(N * N);        // lake + crevasse walls
  const lines = LINE_DEFS.map((d) => makeLine(d, SIZE));

  // crevasses: a straight crack across each line where it has a crevasse gap
  const crevasses = [];
  for (const L of lines) for (const f of L.feats) for (const m of f.p.marks || []) {
    if (m.tune !== 'crevasse') continue;
    const s = f.s0 + (m.lipU + m.edgeU) / 2, p = L.pointAt(s);
    crevasses.push({ x: p.x, z: p.z, dx: Math.sin(p.heading), dz: Math.cos(p.heading), w: (m.edgeU - m.lipU) / 2 - 2, len: 45 + m.gap * 0.3, depth: 26 });
  }
  const crevAt = (x, z) => {            // [distance across, distance along the crack, crevasse] for the nearest one
    for (const c of crevasses) {
      const u = (x - c.x) * c.dx + (z - c.z) * c.dz, v = (x - c.x) * c.dz - (z - c.z) * c.dx;
      if (Math.abs(u) < c.w + 3 && Math.abs(v) < c.len + 20) return [Math.abs(u), Math.abs(v), c];
    }
    return null;
  };

  // calm ground round the lines so the jumps sit level
  const CS = 4, CN = SIZE / CS + 1;
  const calmPts = lines.flatMap((L) => L.pts.filter((_, i) => i % 6 === 0));
  const cell = new Map();
  for (const [x, z] of calmPts) { const k = Math.floor(x / 64) + ',' + Math.floor(z / 64); if (!cell.has(k)) cell.set(k, []); cell.get(k).push([x, z]); }
  const calmAt = (x, z) => {
    let d = 1e9;
    const cx = Math.floor(x / 64), cz = Math.floor(z / 64);
    for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) for (const [px, pz] of cell.get((cx + i) + ',' + (cz + j)) || []) d = Math.min(d, Math.hypot(x - px, z - pz));
    return 1 - smoothstep(40, 130, d);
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

  // --- 1. ground
  for (let i = 0; i < N; i++) {
    const z = -HALF + i;
    for (let j = 0; j < N; j++) { const x = -HALF + j; heights[i * N + j] = baseAt(x, z) + fbm(x * 0.09, z * 0.09, 2, 9) * 0.08; }
  }

  // --- 2. frozen lake: flat ice with soft snowy banks
  const lakeY = baseAt(LAKE.x, LAKE.z) - 1.5;
  reserve(LAKE.x - LAKE.r * 1.2 - 10, LAKE.z - LAKE.r - 10, LAKE.x + LAKE.r * 1.2 + 10, LAKE.z + LAKE.r + 10);
  for (let i = Math.floor(LAKE.z - LAKE.r - 30 + HALF); i <= Math.ceil(LAKE.z + LAKE.r + 30 + HALF); i++)
    for (let j = Math.floor(LAKE.x - LAKE.r * 1.2 - 30 + HALF); j <= Math.ceil(LAKE.x + LAKE.r * 1.2 + 30 + HALF); j++) {
      const x = -HALF + j, z = -HALF + i, k = i * N + j;
      const r = Math.hypot((x - LAKE.x) / 1.15, z - LAKE.z) + fbm(x * 0.02, z * 0.02, 2, 306) * 14;
      heights[k] = lerp(heights[k], lakeY, 1 - smoothstep(LAKE.r - 6, LAKE.r + 25, r));
      ice[k] = 1 - smoothstep(LAKE.r - 6, LAKE.r - 2, r);
    }

  // --- 3. lines (the crevasses are cut through them afterwards)
  const g = { heights, road: track, N, half: HALF, reserve };
  for (const L of lines) rasterLine(L, g, heightAt, (x, z) => { const c = crevAt(x, z); return c && c[0] < c[2].w - 0.5 && c[1] < c[2].len; });

  // --- 4. crevasses: deep cracks with icy walls, fading out at the ends
  for (const c of crevasses) {
    const R = c.len + 30;
    reserve(c.x - R, c.z - R, c.x + R, c.z + R);
    for (let i = Math.max(0, Math.floor(c.z - R + HALF)); i <= Math.min(N - 1, Math.ceil(c.z + R + HALF)); i++)
      for (let j = Math.max(0, Math.floor(c.x - R + HALF)); j <= Math.min(N - 1, Math.ceil(c.x + R + HALF)); j++) {
        const x = -HALF + j, z = -HALF + i, k = i * N + j;
        const u = Math.abs((x - c.x) * c.dx + (z - c.z) * c.dz), v = Math.abs((x - c.x) * c.dz - (z - c.z) * c.dx);
        const endFade = 1 - smoothstep(c.len - 30, c.len + 15, v + fbm(x * 0.05, z * 0.05, 2, 307) * 8);
        const straight = 1 - smoothstep(15, 35, v);            // straight edges where the line crosses
        const w = c.w * (0.3 + 0.7 * endFade) + fbm(x * 0.06, z * 0.06, 2, 308) * 1.5 * (1 - straight);
        if (u >= w || w < 1) continue;
        const t = u / w;                                       // 0 middle .. 1 edge
        const floor = heights[k] - c.depth * endFade;
        const h = floor + (heights[k] - floor) * smoothstep(0.35, 1, t) ** 0.6;
        if (h < heights[k]) heights[k] = h;
        ice[k] = Math.max(ice[k], 0.85 * (1 - smoothstep(0.85, 1, t)));
        track[k] = 0;
      }
  }

  // --- 4b. a wide flat packed-snow pad round every line's start
  for (const L of lines) rasterStartPad(L, g, heightAt);

  // --- 5. lodge pad + summit pad
  for (const pad of [{ ...LODGE, r1: LODGE.r + 14 }, { x: SUMMIT.x, z: SUMMIT.z, r: 50, r1: 90 }]) {
    const hb = baseAt(pad.x, pad.z);
    reserve(pad.x - pad.r1, pad.z - pad.r1, pad.x + pad.r1, pad.z + pad.r1);
    for (let i = Math.floor(pad.z - pad.r1 + HALF); i <= Math.ceil(pad.z + pad.r1 + HALF); i++)
      for (let j = Math.floor(pad.x - pad.r1 + HALF); j <= Math.ceil(pad.x + pad.r1 + HALF); j++) {
        const x = -HALF + j, z = -HALF + i, k = i * N + j;
        const r = Math.hypot(x - pad.x, z - pad.z) + fbm(x * 0.06, z * 0.06, 2, 37) * 5;
        heights[k] = lerp(heights[k], hb, 1 - smoothstep(pad.r, pad.r1, r));
        if (pad.r < 40) track[k] = Math.max(track[k], 1 - smoothstep(pad.r - 2, pad.r + 2, r));
      }
  }
  // ski lift corridor and lodge buildings stay clear of trees
  reserve(LIFT.x - 8, LIFT.z1 - 10, LIFT.x + 8, LIFT.z0 + 10);
  reserve(LODGE.x - 60, LODGE.z - 20, LODGE.x + 80, LODGE.z + 60);

  const gridIndex = (x, z) => {
    const j = Math.round(x + HALF), i = Math.round(z + HALF);
    return i < 0 || j < 0 || i >= N || j >= N ? -1 : i * N + j;
  };
  const isReserved = (x, z) => {
    const j = Math.floor((x + HALF) / RS), i = Math.floor((z + HALF) / RS);
    return i < 0 || j < 0 || i >= RN || j >= RN || reserved[i * RN + j] === 1;
  };
  const inCrevasse = (x, z) => { const c = crevAt(x, z); return !!c && c[1] < c[2].len + 15; };
  const spawn = { x: LODGE.x, z: LODGE.z - 8, heading: Math.PI };     // facing up the mountain
  spawn.y = heightAt(spawn.x, spawn.z) + 1;

  return { heights, track, ice, heightAt, gridIndex, isReserved, inCrevasse, lines, spawn, baseAt, lakeY, crevasses, time: performance.now() - t0 };
}

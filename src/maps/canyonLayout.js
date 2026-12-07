// Canyon Jump layout: a 2.5 km desert plateau split by a deep, terraced canyon running north-south.
// No rendering in here, so it can also run in Node for testing.
//
// Five long LINES (like a bike park). Each starts on its own flat dirt pad, then zig-zags across the
// plateau through huge bermed turns. Four of them cross the canyon with a real gap over it: come up
// short and you're at the bottom. The canyon is pinched in where each line crosses, and that width
// is what sets the gap. Everything else is mostly tables (come up short and you land on the top);
// the harder lines mix in real gaps.
//   Canyon Floor  drop in at the north end and ride the riverbed all the way south     (easy)
//   Hop Line      tables both sides, a step-up, a hop over a narrow bit of the canyon  (medium)
//   Canyon Gap    switchbacks, real gaps both sides, a proper gap over the canyon      (hard)
//   Double Cross  over the canyon, round the east side and back over uphill           (hard)
//   Mega Canyon   up onto the mesa and off its edge, way over the canyon               (pro)
// The west plateau is higher than the east, so west-to-east gaps clear downhill.
// Gap sizes were tuned by driving every car over them in a simulation.

import { fbm, smoothstep, lerp } from '../noise.js';
import { Seq, LineIndex, smoothLine } from './shapes.js';
import { makeLine, rasterLine, turtle, rasterStartPad, START_STRAIGHT } from './lines.js';

export const SIZE = 2560;
export const HALF = SIZE / 2;
export const N = SIZE + 1;
export const TILE = 256;
export const SCALE = HALF / 768;
const WEST_UP = 10;                        // west plateau is this much higher than the east

export const GAPS = {
  'hl-1': 49.5, 'hl-2': 57.5, 'hl-3': 49, 'hl-4': 56, 'hl-up': 55, 'hl-canyon': 84, 'hl-5': 48.5, 'hl-6': 48,
  'cg-1': 59, 'cg-2': 64.5, 'cg-3': 50, 'cg-4': 61.5, 'cg-canyon': 95, 'cg-5': 58, 'cg-6': 49.5, 'cg-7': 49.5, 'cg-8': 54,
  'mc-1': 59, 'mc-2': 53, 'mc-canyon': 119, 'mc-3': 58.5, 'mc-4': 54.5, 'mc-5': 50,
  'dc-1': 57.5, 'dc-2': 51, 'dc-canyon': 95, 'dc-3': 65.5, 'dc-4': 51.5, 'dc-back': 76.5, 'dc-5': 65, 'dc-6': 51.5,
};
const G = (k) => (globalThis.__GAPS && globalThis.__GAPS[k]) ?? GAPS[k];
// long landings, so a fast car on a gap sized for slower ones still comes down on a slope
const gap = (name, o) => ({ ...o, name, gap: G(name), land: o.land ?? Math.max(40, G(name)) });

// ---------------------------------------------------------------- canyon shape
export const canyonX = (z) => 110 * Math.sin(z * 0.0028 + 0.6) + 40 * Math.sin(z * 0.008 + 1.3);
// where lines cross: the canyon pinches in so the gap (lip to landing edge) is exactly the tuned size
const CROSS = [
  { line: 'Hop Line', z: -780, gap: 'hl-canyon' },
  { line: 'Canyon Gap', z: -470, gap: 'cg-canyon' },
  { line: 'Mega Canyon', z: 190, gap: 'mc-canyon' },
  { line: 'Double Cross', z: 560, gap: 'dc-canyon' },
  { line: 'Double Cross', z: 560 + 2 * 120 + 50, gap: 'dc-back', back: true },   // where the loop round brings it back
];
const RIM_GAP = 2;                         // lip and landing edge sit this far back from the rim
const NARROWS = [
  ...CROSS.map((c) => ({ z: c.z, w: (G(c.gap) - RIM_GAP * 2) / 2 })),
  { z: -200, w: 34 }, { z: 340, w: 34 },                      // bridges
];
export function halfWidth(z) {
  let w = 190 + 50 * Math.sin(z * 0.0045 + 2);
  for (const n of NARROWS) w = lerp(w, n.w, 1 - smoothstep(30, 130, Math.abs(z - n.z)));
  return w;
}
const straightRim = (z) => { let s = 0; for (const n of NARROWS) s = Math.max(s, 1 - smoothstep(24, 60, Math.abs(z - n.z))); return s; };
export const depthAt = (z) => 95 * (1 - smoothstep(560, 1060, Math.abs(z)));
const rimX = (z, side) => canyonX(z) + side * halfWidth(z);           // side -1 west, +1 east

// ---------------------------------------------------------------- lines
const D = Math.PI / 180;
// A line that crosses the canyon going east (or west if back): `before` is laid out backwards from
// the lip so the lip lands exactly on the rim, then `cross` (ends with the canyon gap) and `after`.
function crossing(c, before, cross, after) {
  const dir = c.back ? -1 : 1, z = c.z;
  const lipX = rimX(z, -dir) - dir * RIM_GAP, lipU = cross.marks.at(-1).lipU;
  // walk backwards from the lip to find where the line starts
  const back = (o) => {
    if (o.t) return [{ t: -o.t, r: o.r }];
    if (o.j && o.hip) {             // a hip: straight to its landing edge, turn, straight on (all reversed)
      const edge = o.j.marks.at(-1).edgeU, arc = Math.abs(o.hip) * D * (o.r ?? 70), rest = Math.max(0, o.j.length - edge - arc);
      return [{ s: rest }, { t: -o.hip, r: o.r ?? 70 }, { s: edge }];
    }
    return [{ s: (o.s ?? 0) + (o.j ? o.j.length : 0) }];
  };
  const rev = [{ s: lipU }, ...[...before].reverse().flatMap(back)].filter((o) => !(o.s === 0));
  const e = turtle(lipX, z, dir > 0 ? -Math.PI / 2 : Math.PI / 2, rev).end;
  return turtle(e.x, e.z, e.heading + Math.PI, [...before, { j: cross }, ...after]);
}

// ---------------------------------------------------------------- line building
const S = (s) => ({ s });
const T = (t, r) => ({ t, r });                      // turn (degrees, + = right), radius
const J = (seq) => ({ j: seq.profile() });
const sq = () => new Seq();
// tables: come up short and you land on the top (long gentle landing so overshooting is fine too)
const tbl = (name, o) => ({ land: Math.max(32, 12 * o.h), ...o, name, top: G(name) });
const opLen = (ops) => ops.reduce((a, o) => a + (o.s ?? 0) + (o.j ? o.j.length : 0), 0);
// a straight with jumps on it, padded to `len` (always 60 m+ after the last jump: you land fast out here
// and need room to brake for the berm)
const leg = (len, ops) => [...ops, S(Math.max(60, len - opLen(ops)))];
// zig-zag: legs swinging `swing` degrees either side of the way you're heading, joined by big bermed
// turns of radius R. Ends heading the same way it started. side +1: the first swing is to the right.
// (with an even number of equal legs it ends level with where it started, too)
function zig(swing, R, legs, side = 1) {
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

function lineDefs() {
  const defs = [];
  // (heading east, a right turn swings north (-z) and a left turn south (+z))

  // Hop Line (medium, north): tables zig-zagging across the west plateau, a step-up, a hop over a
  // narrow bit of the canyon, then more tables across the east side. Everything but the canyon is a table.
  {
    const cross = sq().table(tbl('hl-up', { h: 3, after: 2.4 })).run(30).to(24, 0).run(40)
      .gap(gap('hl-canyon', { h: 3.6, pit: 0, land: 50, wide: true }));
    const t = crossing(CROSS[0], [S(START_STRAIGHT), ...zig(62, 42, [
      leg(170, [S(30), J(sq().table(tbl('hl-1', { h: 2.4 })).run(30).table(tbl('hl-2', { h: 2.6 })))]),
      leg(170, [S(30), J(sq().rollers(4, 16, 0.45).run(20).table(tbl('hl-3', { h: 2.8 })))]),
    ], 1), S(40)], cross.profile(), [S(40), ...zig(55, 42, [
      leg(170, [S(30), J(sq().table(tbl('hl-4', { h: 3 })))]),
      leg(170, [S(30), J(sq().table(tbl('hl-5', { h: 3 })))]),
      leg(170, [S(30), J(sq().table(tbl('hl-6', { h: 3.2 })).run(25).rollers(6, 9, 0.35))]),
    ], 1), S(40)]);
    defs.push({ name: 'Hop Line', level: 'medium', desc: 'Tables round big berms, a step-up, then a hop over a narrow bit of the canyon.', W: 8, bermH: 9, smooth: 6, ...t });
  }

  // Canyon Gap (hard): tables and a real gap on the west side, a proper gap over the canyon, then
  // switchbacks and big gaps on the east side
  {
    const cross = sq().run(90).gap(gap('cg-canyon', { h: 4.6, pit: 0, land: 60, wide: true }));
    const t = crossing(CROSS[1], [S(START_STRAIGHT), ...zig(55, 36, [
      leg(230, [S(30), J(sq().table(tbl('cg-1', { h: 3 })).run(35).gap(gap('cg-2', { h: 4, pit: 5 })))]),
      leg(230, [S(30), J(sq().table(tbl('cg-3', { h: 3.2 })).run(35).gap(gap('cg-4', { h: 4.4, pit: 5 })))]),
    ], 1), S(40)], cross.profile(), [S(40), ...zig(60, 36, [
      leg(180, [S(30), J(sq().gap(gap('cg-5', { h: 4.6, pit: 6 })))]),
      leg(170, [S(30), J(sq().table(tbl('cg-6', { h: 3.6 })))]),
      leg(180, [S(30), J(sq().gap(gap('cg-7', { h: 4.8, pit: 6 })))]),
      leg(160, [S(30), J(sq().table(tbl('cg-8', { h: 4 })))]),
    ], 1), S(40)]);
    defs.push({ name: 'Canyon Gap', level: 'hard', desc: 'Switchbacks round huge berms, real gaps both sides, and a proper gap over the canyon.', W: 9, bermH: 11, smooth: 6, ...t });
  }

  // Mega Canyon (pro): big gaps across the west plateau, up the ramp onto the mesa, off its edge
  // over the canyon, then huge gaps across the east side
  {
    const mesa = sq().run(60).to(90, 12).run(180)
      .gap(gap('mc-canyon', { h: 4, pit: 0, up: -12, after: 0, land: 110, wide: true }));
    const t = crossing(CROSS[2], [S(START_STRAIGHT), ...zig(50, 40, [
      leg(180, [S(30), J(sq().table(tbl('mc-1', { h: 3.6 })))]),
      leg(190, [S(30), J(sq().gap(gap('mc-2', { h: 5, pit: 6 })))]),
    ], -1), S(40)], mesa.profile(), [S(40), ...zig(55, 40, [
      leg(190, [S(30), J(sq().gap(gap('mc-3', { h: 5, pit: 6 })))]),
      leg(180, [S(30), J(sq().table(tbl('mc-4', { h: 4 })))]),
      leg(190, [S(30), J(sq().gap(gap('mc-5', { h: 5.4, pit: 7 })))]),
    ], -1), S(40)]);
    defs.push({ name: 'Mega Canyon', level: 'pro', desc: 'Up onto the mesa and off the edge, 100 m over the canyon, then huge gaps round huge berms.', W: 10, bermH: 12, smooth: 4, blend: 14, ...t });
  }

  // Double Cross (hard): over the canyon, round the east side and back over it uphill
  {
    const a = sq().run(90).gap(gap('dc-canyon', { h: 4.6, pit: 0, land: 60, wide: true }));
    // uphill: the west rim is 10 m higher, so a tall kicker and the landing is the rim itself (a step-up)
    const back = sq().run(100).gap(gap('dc-back', { h: 6, k: 30, pit: 0, up: -6, deck: 30, land: 20 }));
    const out = crossing(CROSS[3], [S(START_STRAIGHT), ...zig(50, 36, [
      leg(170, [S(30), J(sq().table(tbl('dc-1', { h: 3 })))]),
      leg(180, [S(30), J(sq().gap(gap('dc-2', { h: 4.2, pit: 5 })))]),
    ], -1), S(40)], a.profile(), [S(40), ...zig(50, 36, [
      leg(170, [S(30), J(sq().table(tbl('dc-3', { h: 3.4 })))]),
      leg(170, [S(30), J(sq().gap(gap('dc-4', { h: 4.6, pit: 6 })))]),
    ], -1), S(30), T(90, 120), S(50), T(90, 120)]);
    // then straight back west to the second crossing (the loop round lines it up), and on across the west side
    const e = out.end, lipX = rimX(CROSS[4].z, 1) + RIM_GAP, runIn = e.x - lipX - back.marks.at(-1).lipU;
    const tail = turtle(e.x, e.z, e.heading, [S(Math.max(4, runIn)), { j: back.profile() }, S(60), ...zig(50, 36, [
      leg(170, [S(30), J(sq().table(tbl('dc-5', { h: 3.6 })))]),
      leg(170, [S(30), J(sq().gap(gap('dc-6', { h: 4.8, pit: 6 })))]),
    ], 1), S(40)]);
    const s0 = opLenPts(out.pts);
    const full = { pts: [...out.pts, ...tail.pts.slice(1)], features: [...out.features, ...tail.features.map((f) => ({ at: f.at + s0, p: f.p }))] };
    defs.push({ name: 'Double Cross', level: 'hard', desc: 'Over the canyon, round the east side and back over it uphill, round huge berms.', W: 9, bermH: 11, smooth: 6, ...full });
  }

  // Canyon Floor (easy): down into the riverbed at the north end and all the way south. All tables.
  {
    const pts = Array.from({ length: 45 }, (_, i) => { const z = -1100 + i * 50; return [canyonX(z), z]; });
    const Tb = (n, h) => sq().table({ h, k: 9 * h, land: 14 * h }).profile();     // (small mellow tables: fast cars just carry over them)
    defs.push({
      name: 'Canyon Floor', level: 'easy', desc: 'Drop in at the north end and ride the riverbed south, under both bridges. Everything clears.',
      pts, W: 6, smooth: 6, blend: 4, berms: false, floor: true, search: 0.04,
      avoid: (x, z) => Math.abs(z) > 900 || NARROWS.some((n) => Math.abs(z - n.z) < 40),
      features: [[0.2, sq().rollers(4, 20, 0.5).profile()], [0.3, Tb(1, 2)], [0.4, Tb(2, 2.6)], [0.5, Tb(3, 2.4)], [0.6, Tb(4, 3)], [0.7, sq().rollers(5, 20, 0.6).profile()], [0.8, Tb(5, 3.4)]].map(([atF, p]) => ({ atF, p })),
    });
  }
  return defs;
}
const opLenPts = (pts) => pts.reduce((a, p, i) => i ? a + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0, 0);
export const LINE_DEFS = lineDefs();

// buttes: tall flat-topped rock towers. r = radius, h = height (kept clear of the lines)
const BUTTES = [
  { x: -820, z: -130, r: 70, h: 80, sx: 1.4 }, { x: 760, z: -260, r: 90, h: 56, sx: 1.3 },
  { x: 700, z: 340, r: 46, h: 90 }, { x: -820, z: 520, r: 50, h: 70, sz: 1.3 }, { x: 860, z: -560, r: 50, h: 60 }, { x: -300, z: 1010, r: 44, h: 54 },
];
const DUNES = [{ x: 520, z: 0, r: 150 }, { x: -560, z: 300, r: 170 }, { x: -500, z: -620, r: 130 }];

export const WOOD_RAMPS = [
  { x: -520, z: -60, a: 0, L: 8, W: 4.5, H: 2.8 },
  { x: 560, z: 160, a: Math.PI, L: 7, W: 4, H: 2.4 },
  { x: -250, z: 300, a: -0.6, L: 7, W: 4, H: 2.2 },
];

// ---------------------------------------------------------------- base terrain
const superR = (x, z) => Math.cbrt(Math.abs(x) ** 3 + Math.abs(z) ** 3);
function baseHeight(x, z, calm = 0) {
  const side = smoothstep(-25, 25, x - canyonX(z));
  let h = WEST_UP * (1 - side);
  h += (fbm(x * 0.0026, z * 0.0026, 3, 201) * 5 + fbm(x * 0.02, z * 0.02, 2, 202) * 0.6) * (1 - calm * 0.85);
  // dunes: long sand waves
  for (const d of DUNES) {
    const r = Math.hypot(x - d.x, z - d.z);
    if (r > d.r) continue;
    const k = (1 - smoothstep(d.r * 0.55, d.r, r)) * (1 - calm);
    const wave = 0.5 + 0.5 * Math.sin(x * 0.05 + z * 0.018 + fbm(x * 0.01, z * 0.01, 2, 203) * 3);
    h += k * 3.6 * wave * wave;
  }
  // desert ridges round the edge
  const rn = superR(x, z) + fbm(x * 0.0024 + 9, z * 0.0024 - 2, 3, 204) * 40 * SCALE;
  const edge = smoothstep(640 * SCALE, 790 * SCALE, rn);
  h += edge * (36 + fbm(x * 0.0036, z * 0.0036, 4, 205) * 34) + edge * edge * 60;
  return h;
}

function butteHeight(x, z) {
  let h = 0;
  for (const b of BUTTES) {
    const dx = (x - b.x) / (b.sx ?? 1), dz = (z - b.z) / (b.sz ?? 1), d0 = Math.hypot(dx, dz);
    if (d0 > b.r * 1.85) continue;                     // (quick skip before the noise)
    const d = d0 + fbm(x * 0.03, z * 0.03, 2, 206) * b.r * 0.18;
    if (d > b.r * 1.6) continue;
    let y;
    if (d < b.r * 0.72) y = 1;                                                     // flat top
    else if (d < b.r * 0.9) y = 0.32 + 0.68 * (1 - smoothstep(b.r * 0.72, b.r * 0.9, d) ** 0.6); // cliff
    else y = 0.32 * (1 - smoothstep(b.r * 0.9, b.r * 1.6, d)) ** 1.6;              // scree slope
    // one ledge part way up the cliff
    if (y > 0.55 && y < 0.7) y = 0.55 + (y - 0.55) * 0.3;
    h = Math.max(h, b.h * y);
  }
  return h;
}

// stepped canyon wall: t 0 (floor) .. 1 (rim) -> height fraction
function terrace(t, n) {
  const s = t * n, step = Math.min(n - 1, Math.floor(s)), f = s - step;
  return (step + smoothstep(0.42, 0.97, f)) / n;
}

// ---------------------------------------------------------------- generate
export function generate() {
  const t0 = performance.now();
  const heights = new Float32Array(N * N);
  const sand = new Float32Array(N * N);      // 1 = loose sand (dust, sand colour), 0 = packed dirt road
  const road = new Float32Array(N * N);      // packed dirt (roads, jump lanes, canyon floor track)
  const rockM = new Float32Array(N * N);     // forced rock (buttes)
  const lines = LINE_DEFS.map((d) => makeLine(d, SIZE));
  const floorLine = lines.find((l) => l.floor), topLines = lines.filter((l) => !l.floor);

  // calm ground (less noise, no dunes) round the plateau lines, so jumps sit level
  const calmIdx = topLines.map((L) => new LineIndex(L.pts.filter((_, i) => i % 4 === 0), false, 160, SIZE));
  const calmAt = (x, z) => { let c = 0; for (const I of calmIdx) if (I.near(x, z)) c = Math.max(c, 1 - smoothstep(40, 150, I.hit.d)); return c; };
  const CS = 4, CN = SIZE / CS + 1;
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

  // ---- 1. base + buttes
  for (let i = 0; i < N; i++) {
    const z = -HALF + i;
    for (let j = 0; j < N; j++) {
      const x = -HALF + j, k = i * N + j;
      const bh = butteHeight(x, z);
      heights[k] = baseAt(x, z) + fbm(x * 0.09, z * 0.09, 2, 9) * 0.08 + bh;
      sand[k] = 1;
      if (bh > 0.5) rockM[k] = smoothstep(0.5, 3, bh);
    }
  }
  for (const b of BUTTES) reserve(b.x - b.r * 2.2, b.z - b.r * 2.2, b.x + b.r * 2.2, b.z + b.r * 2.2);

  // ---- 2. the plateau lines (the canyon is carved through them afterwards)
  const overCanyon = (x, z) => Math.abs(x - canyonX(z)) < halfWidth(z) - 0.5 && depthAt(z) > 1;
  const g = { heights, road, N, half: HALF, reserve };
  for (const L of topLines) rasterLine(L, g, heightAt, (x, z) => overCanyon(x, z));
  // a wide flat dirt pad round every line's start
  for (const L of topLines) rasterStartPad(L, g, heightAt);

  // ---- 3. carve the canyon (row by row: the centre line and width only change with z)
  for (let i = 0; i < N; i++) {
    const z = -HALF + i, cxz = canyonX(z), w = halfWidth(z), Dp = depthAt(z), st = straightRim(z);
    const f = Math.max(7, w * 0.3), n = w > 50 ? 3 : 2;
    const floorH = baseAt(cxz, z) - Dp;
    if (Dp < 0.2) continue;
    const j0 = Math.max(0, Math.floor(cxz - w - 14 + HALF)), j1 = Math.min(N - 1, Math.ceil(cxz + w + 14 + HALF));
    for (let j = j0; j <= j1; j++) {
      const x = -HALF + j, k = i * N + j;
      const d = Math.abs(x - cxz) + fbm(x * 0.03, z * 0.03, 2, 210) * 9 * (1 - st);
      if (d >= w) continue;
      const top = heights[k];
      let h;
      if (d <= f) {
        h = floorH - 1.2 * (1 - smoothstep(0, f * 0.6, d)) + fbm(x * 0.04, z * 0.04, 2, 211) * 0.6;   // dry riverbed
        road[k] = Math.max(road[k], 0.35 * (1 - smoothstep(f * 0.5, f, d)));
      } else {
        h = floorH + (top - floorH) * terrace((d - f) / (w - f), n);
      }
      if (h < top) heights[k] = h;
    }
  }

  // ---- 4. the canyon floor line, on the carved riverbed
  rasterLine(floorLine, g, heightAt);
  rasterStartPad(floorLine, g, heightAt);

  // ---- 5. base camp (spawn) on the west rim, looking over the canyon
  const campZ = -60, campX = rimX(campZ, -1) - 70;
  const camp = { x: campX, z: campZ, r: 28 };
  {
    const hb = baseAt(campX, campZ), r1 = camp.r + 12;
    reserve(campX - r1 - 8, campZ - r1 - 8, campX + r1 + 8, campZ + r1 + 8);
    for (let i = Math.floor(campZ - r1 + HALF); i <= Math.ceil(campZ + r1 + HALF); i++)
      for (let j = Math.floor(campX - r1 + HALF); j <= Math.ceil(campX + r1 + HALF); j++) {
        const x = -HALF + j, z = -HALF + i, k = i * N + j;
        const r = Math.hypot(x - campX, z - campZ) + fbm(x * 0.08, z * 0.08, 2, 37) * 4;
        heights[k] = lerp(heights[k], hb, 1 - smoothstep(camp.r, r1, r));
        road[k] = Math.max(road[k], 1 - smoothstep(camp.r - 2, camp.r + 2, r));
      }
  }
  for (const r of WOOD_RAMPS) reserve(r.x - 14, r.z - 14, r.x + 14, r.z + 14);

  // ---- helpers
  const gridIndex = (x, z) => {
    const j = Math.round(x + HALF), i = Math.round(z + HALF);
    return i < 0 || j < 0 || i >= N || j >= N ? -1 : i * N + j;
  };
  const isReserved = (x, z) => {
    const j = Math.floor((x + HALF) / RS), i = Math.floor((z + HALF) / RS);
    return i < 0 || j < 0 || i >= RN || j >= RN || reserved[i * RN + j] === 1;
  };
  const inCanyon = (x, z) => Math.abs(x - canyonX(z)) < halfWidth(z) + 2 && depthAt(z) > 2;

  // ---- 6. two bridges over the canyon: deck from just outside one rim to just outside the other
  const bridges = [-200, 340].map((bz) => ({ z: bz, x: canyonX(bz), w: halfWidth(bz) }));
  for (const b of bridges) {
    b.x0 = b.x - b.w - 10; b.x1 = b.x + b.w + 10;
    b.y0 = heightAt(b.x0, b.z); b.y1 = heightAt(b.x1, b.z);
    reserve(b.x0 - 20, b.z - 20, b.x1 + 20, b.z + 20);
    for (let i = Math.floor(b.z - 7 + HALF); i <= Math.ceil(b.z + 7 + HALF); i++)
      for (let j = Math.floor(b.x0 + HALF); j <= Math.ceil(b.x1 + HALF); j++) {
        const x = -HALF + j, k = i * N + j;
        const t = Math.min(1, Math.max(0, (x - b.x0) / (b.x1 - b.x0)));
        const deckY = b.y0 + (b.y1 - b.y0) * t - 0.35 - 0.6 * Math.min(1, Math.min(x - b.x0, b.x1 - x) / 3);
        if (heights[k] > deckY) heights[k] = deckY;
        road[k] = Math.max(road[k], 0.6 * (1 - smoothstep(4, 7, Math.abs(-HALF + i - b.z))));
      }
  }

  const spawn = { x: campX, z: campZ - 12, heading: 0 };   // facing south along the rim
  spawn.y = heightAt(spawn.x, spawn.z) + 1;
  return {
    heights, sand, road, rockM, heightAt, gridIndex, isReserved, inCanyon, lines, roadLine: floorLine,
    bridges, camp, spawn, baseAt, time: performance.now() - t0,
  };
}

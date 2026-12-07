// Lines: bike-park style routes. Each line is a dirt track along a path, with jumps (and
// their landings) placed along it, banked berms on the bends, and a start gate.
//
// def = {
//   name, desc, level: 'easy' | 'medium' | 'hard' | 'pro',
//   pts: [[x, z], ...]          path, smoothed into a curve (direction = order of points)
//   closed: false               true for a lap
//   W: 6                        half width of the dirt track
//   features: [{ p, at }]       p = profile (shapes.js), at = metres from the start,
//                               or atX = start where the path reaches this x, endX = end there
//   smooth: 12                  how much the track bed smooths out the ground (points either side, 2 m each)
//   blend: 10                   how far either side the ground is levelled to the track
//   berms: true                 bank the bends
//   bermH: 8                    proper berms instead: on tight bends the outside rises into a curved
//                               wall up to this high (metres), past the track edge, with a lip and a back slope
// }
//
// A feature can have two lanes side by side (big / small): { p, pB }. p is ridden on the left half
// of the track, pB on the right half, so you pick one as you come up to it.

import { fbm, smoothstep, lerp } from '../noise.js';
import { LineIndex, smoothLine, sub } from './shapes.js';

export function makeLine(def, size) {
  const closed = !!def.closed;
  const W = def.W ?? 6;
  const { pts } = smoothLine(def.pts, closed, 2);
  const idx = new LineIndex(pts, closed, W + 26 + (def.bermH ?? 0) * 1.2, size);   // (big berms reach further out)
  const n = pts.length, L = idx.length;

  // signed curvature (smoothed) for berms
  const curv = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = pts[closed ? (i - 6 + n) % n : Math.max(0, i - 6)], b = pts[i], c = pts[closed ? (i + 6) % n : Math.min(n - 1, i + 6)];
    const t1 = sub(b, a), t2 = sub(c, b), l1 = Math.hypot(...t1), l2 = Math.hypot(...t2);
    if (l1 < 1e-6 || l2 < 1e-6) continue;
    curv[i] = Math.atan2(t1[0] * t2[1] - t1[1] * t2[0], t1[0] * t2[0] + t1[1] * t2[1]) / (l1 + l2) * 2;
  }
  const curvS = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0, c = 0;
    for (let o = -16; o <= 16; o++) { const j = closed ? (i + o + n) % n : i + o; if (j < 0 || j >= n) continue; s += curv[j]; c++; }
    curvS[i] = s / c;
  }

  // s where the path first reaches a given x
  const sAt = (axis, v) => {
    for (let i = 0; i < n - 1; i++) {
      const a = pts[i][axis], b = pts[i + 1][axis];
      if ((a - v) * (b - v) <= 0 && a !== b) return idx.s[i] + (v - a) / (b - a) * (idx.s[i + 1] - idx.s[i]);
    }
    return null;
  };
  const sAtX = (x) => sAt(0, x);
  const pointAt = (s) => {
    s = closed ? ((s % L) + L) % L : Math.max(0, Math.min(L, s));
    let i = 0;
    while (i < n - 1 && idx.s[i + 1] < s) i++;
    const A = pts[i], B = pts[(i + 1) % n], seg = idx.s[i + 1] - idx.s[i] || 1, t = (s - idx.s[i]) / seg;
    return { x: A[0] + (B[0] - A[0]) * t, z: A[1] + (B[1] - A[1]) * t, heading: Math.atan2(B[0] - A[0], B[1] - A[1]) };
  };

  let lastEnd = -1e9;
  const feats = def.features.map((f) => {
    let s0 = f.at;
    if (f.atF !== undefined) {
      // a fraction of the lap: slide it to the straightest bit nearby (a kicker on a bend throws you sideways)
      let best = f.atF * L, score = Infinity;
      for (let c = (f.atF - (def.search ?? 0.03)) * L; c <= (f.atF + (def.search ?? 0.03)) * L; c += 4) {
        if (c < lastEnd + 40) continue;
        if (def.avoid) { let bad = false; for (let u = -25; u < f.p.length + 25 && !bad; u += 6) { const q = pointAt(c + u); bad = def.avoid(q.x, q.z); } if (bad) continue; }
        let worst = 0;
        for (let u = -20; u < f.p.length + 20; u += 4) {
          const ss = ((c + u) % L + L) % L;
          worst = Math.max(worst, Math.abs(curvS[Math.min(n - 1, Math.floor(ss / L * n))]));
        }
        const sc = worst + Math.abs(c / L - f.atF) * 0.01;
        if (sc < score) { score = sc; best = c; }
      }
      s0 = best;
    }
    if (f.atX !== undefined) s0 = sAtX(f.atX);
    if (f.endX !== undefined) s0 = sAtX(f.endX) - f.p.length;
    if (f.atZ !== undefined) s0 = sAt(1, f.atZ);
    if (f.endZ !== undefined) s0 = sAt(1, f.endZ) - f.p.length;
    const len = Math.max(f.p.length, f.pB ? f.pB.length : 0);
    lastEnd = s0 + len;
    return { s0, p: f.p, pB: f.pB, end: s0 + len };
  }).sort((a, b) => a.s0 - b.s0);

  const wrap = (s) => closed ? ((s % L) + L) % L : s;
  // height of the jumps at s; lat = metres to the side (<0 left, >0 right) picks the lane on a split
  const profileAt = (s, lat = 0) => {
    s = wrap(s);
    let h = null;                                        // (can go below 0: pits under gaps)
    for (const f of feats) {
      const u = s - f.s0;
      if (u <= 0 || u >= f.end - f.s0) continue;
      let v;
      if (f.pB) {
        const a = u < f.p.length ? f.p.f(u) : 0, b = u < f.pB.length ? f.pB.f(u) : 0;
        v = lerp(a, b, smoothstep(-1.6, 1.6, lat));        // the two lanes meet in the middle
      } else if (u < f.p.length) v = f.p.f(u);
      else continue;
      h = h === null ? v : Math.max(h, v);
    }
    return h ?? 0;
  };
  const onJump = (s) => { s = wrap(s); return feats.some((f) => s > f.s0 - 15 && s < f.end + 40); };
  // 0 on and around jumps, easing up to 1 over 40 m (berms fade in, no sudden step)
  // (proper berms come in tighter: right up to the landing, so a jump can lead straight into one)
  const [fb0, fb1, fbL] = def.bermH ? [10, 6, 30] : [15, 30, 40];
  const bermFade = (s) => {
    s = wrap(s);
    let k = 1;
    for (const f of feats) {
      const d = s < f.s0 - fb0 ? f.s0 - fb0 - s : s > f.end + fb1 ? s - f.end - fb1 : 0;
      k = Math.min(k, smoothstep(0, fbL, d));
    }
    return k;
  };
  // proper berms: wall height and side per path point. The height comes up and goes back down over a
  // long ramp (bermRamp metres) either side of the bend, so there's no lip to launch off going in or out
  let bermHs = null, bermSide = null;
  if (def.bermH) {
    const ds = L / Math.max(1, n - 1), ramp = def.bermRamp ?? Math.max(36, 4 * def.bermH);
    const at = (a, i) => a[closed ? (i + n) % n : Math.min(n - 1, Math.max(0, i))];
    const raw = new Float32Array(n);
    for (let i = 0; i < n; i++) raw[i] = def.bermH * smoothstep(def.bermFlat ?? 130, def.bermTight ?? 40, 1 / Math.max(1e-4, Math.abs(curvS[i])));
    // hold the full height right through the bend (running max), then ease it in and out (two box blurs)
    const wMax = Math.round(ramp * 0.5 / ds), wBlur = Math.max(1, Math.round(ramp * 0.5 / ds));
    let h = new Float32Array(n);
    for (let i = 0; i < n; i++) { let m = 0; for (let o = -wMax; o <= wMax; o++) m = Math.max(m, at(raw, i + o)); h[i] = m; }
    for (let pass = 0; pass < 2; pass++) {
      const o2 = new Float32Array(n);
      for (let i = 0; i < n; i++) { let t = 0; for (let o = -wBlur; o <= wBlur; o++) t += at(h, i + o); o2[i] = t / (2 * wBlur + 1); }
      h = o2;
    }
    // which side the wall is on: the way the nearby path bends (so it's still right on the ramps, where the path is straight)
    bermSide = new Int8Array(n);
    for (let i = 0; i < n; i++) { let t = 0; for (let o = -wMax * 2; o <= wMax * 2; o += 2) t += at(curvS, i + o) * at(raw, i + o); bermSide[i] = t > 0 ? 1 : t < 0 ? -1 : 0; }
    bermHs = h;
    for (let i = 0; i < n; i++) bermHs[i] *= bermFade(idx.s[i]);
  }
  return {
    ...def, W, closed, pts, idx, L, curvS, feats, profileAt, onJump, bermFade, pointAt, bermHs, bermSide,
    start: pointAt(def.startAt ?? 4),
  };
}

// Builds a line path like a turtle: straights, smooth turns, and jump sequences (Seq profiles)
// laid along straights. ops: { s: metres } | { t: degrees (+ = right), r: radius } |
// { j: profile, hip: degrees, r } (hip: the path starts turning at the last landing edge) |
// { j: profile, jB: profile } (a split: j on the left half of the track, jB on the right) |
// { toR: metres } (straight on until that close to the map centre) | { toZ: z } (straight on to that z) |
// { aim: [x, z], r } (turn until heading straight at that point) | { until: [x, z], within } (straight
// on until closest to that point).
// Returns { pts, features } ready for a line def.
const D2R = Math.PI / 180;
export function turtle(x, z, heading, ops) {
  const pts = [[x, z]], features = [];
  let s = 0, h = heading;
  const step = (len) => {
    const n = Math.max(1, Math.ceil(len / 4));
    for (let i = 0; i < n; i++) { x += Math.sin(h) * len / n; z += Math.cos(h) * len / n; pts.push([x, z]); }
    s += len;
  };
  const turn = (deg, R) => {
    const a = -deg * Math.PI / 180, len = Math.abs(a) * R, n = Math.max(2, Math.ceil(len / 4));
    for (let i = 0; i < n; i++) { h += a / n / 2; x += Math.sin(h) * len / n; z += Math.cos(h) * len / n; h += a / n / 2; pts.push([x, z]); }
    s += len;
    return len;
  };
  for (const op of ops) {
    if (op.s) step(op.s);
    else if (op.toR) { let n = 0; while (Math.hypot(x, z) > op.toR && n++ < 500) step(2); }   // straight on until this close to the map centre
    else if (op.toZ !== undefined) { let n = 0; while ((op.toZ - z) * Math.cos(h) > 1 && n++ < 1000) step(1); }   // straight on until z reaches this
    else if (op.t) turn(op.t, op.r ?? 80);
    else if (op.until) {
      // straight on until as close as we'll get to that point (or within `within` of it)
      let n = 0, d = Infinity;
      for (;;) {
        const nd = Math.hypot(op.until[0] - x - Math.sin(h) * 2, op.until[1] - z - Math.cos(h) * 2);
        if (nd >= d || nd < (op.within ?? 0) || n++ > 600) break;
        d = nd; step(2);
      }
    } else if (op.aim) {
      // turn (radius r) until heading straight at the point aim = [x, z]
      for (let n = 0; n < 400; n++) {
        const want = Math.atan2(op.aim[0] - x, op.aim[1] - z), d = Math.atan2(Math.sin(want - h), Math.cos(want - h));
        if (Math.abs(d) < 0.004) break;
        turn(-Math.sign(d) * Math.min(Math.abs(d) / D2R, 4), op.r ?? 80);
      }
    }
    else if (op.j) {
      features.push({ at: s, p: op.j, pB: op.jB });
      if (op.hip) {
        const edge = op.j.marks.at(-1).edgeU;
        step(edge);
        const arc = turn(op.hip, op.r ?? 70);
        if (op.j.length - edge - arc > 0) step(op.j.length - edge - arc);
      } else step(Math.max(op.j.length, op.jB ? op.jB.length : 0));
    }
  }
  return { pts, features, end: { x, z, heading: h } };
}

// Writes the line into the height grid. g = { heights, road, N, half, reserve }.
// bedAt(x, z) gives the ground the track follows (it gets smoothed along the path).
export function rasterLine(line, g, bedAt, skip = null) {
  const { pts, idx, W, curvS } = line, n = pts.length;
  const sm = line.smooth ?? 12, blend = line.blend ?? 10;
  const raw = pts.map(([x, z]) => bedAt(x, z));
  const bed = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0, c = 0;
    for (let o = -sm; o <= sm; o++) { const j = line.closed ? (i + o + n) % n : i + o; if (j < 0 || j >= n) continue; s += raw[j]; c++; }
    bed[i] = s / c - 0.15;
  }
  let X0 = Infinity, X1 = -Infinity, Z0 = Infinity, Z1 = -Infinity;
  for (const [x, z] of pts) { X0 = Math.min(X0, x); X1 = Math.max(X1, x); Z0 = Math.min(Z0, z); Z1 = Math.max(Z1, z); }
  const R = W + 26 + (line.bermH ?? 0) * 2, { N, half, heights, road } = g;
  // wide landings (over the canyon): broad gentle sides so they look like earth, not a rock tower
  const wide = line.feats.flatMap((f) => (f.p.marks || []).filter((m) => m.wide).map((m) => [f.s0 + m.lipU + 1, f.s0 + m.endU]));
  const wideAt = (s) => wide.some(([a, b]) => s > a && s < b);
  for (let i = 0; i < n; i++) { const [x, z] = pts[i], r = W + (line.onJump(idx.s[i]) ? 32 : line.bermH ? 6 + line.bermH * 3 : 10); g.reserve(x - r, z - r, x + r, z + r); }   // (pits and berms are wide)
  for (let i = Math.max(0, Math.floor(Z0 - R + half)); i <= Math.min(N - 1, Math.ceil(Z1 + R + half)); i++) {
    const z = -half + i;
    for (let j = Math.max(0, Math.floor(X0 - R + half)); j <= Math.min(N - 1, Math.ceil(X1 + R + half)); j++) {
      const x = -half + j;
      if (!idx.near(x, z)) continue;
      const H = idx.hit, k = i * N + j;
      if (skip && skip(x, z, H)) continue;
      const seg = idx.s[H.i + 1] - idx.s[H.i] || 1, t = Math.min(1, Math.max(0, (H.s - idx.s[H.i]) / seg));
      const bedH = bed[H.i] * (1 - t) + bed[(H.i + 1) % n] * t;
      heights[k] = lerp(heights[k], bedH, 1 - smoothstep(W + 1, W + blend, H.d));
      let dirtW = W;                                   // (dirt runs up the face of a big berm)
      if (line.bermH) {
        // proper berm: on a tight bend the outside curves up into a wall (steepest at the outer edge),
        // then rounds over into a back slope down to the ground
        const Hb = line.bermHs[H.i] * (1 - t) + line.bermHs[(H.i + 1) % n] * t;
        const out = -line.bermSide[H.i] * H.lat;
        // the wall starts a third of the way in from the inside edge and keeps rising well past the
        // outer edge (E metres of extra wall to ride high on), then rounds over into a back slope
        const x0 = -0.3 * W, E = 0.8 * Hb, x1 = W + E;
        if (Hb > 0.05 && out > 0) dirtW = W + E * 0.85;
        if (Hb > 0.05 && out > x0) {
          if (out <= x1) heights[k] += Hb * ((out - x0) / (x1 - x0)) ** 2;
          else heights[k] += Hb * (1 - smoothstep(x1, x1 + Hb * 2, out));
        }
      } else if (line.berms !== false) {
        // berm: bank the bend, rising across the track and easing back down well outside it (no lip to trip on)
        const c = curvS[H.i], bank = Math.min(0.2, Math.abs(c) * 16) * line.bermFade(H.s);
        const out = -Math.sign(c) * H.lat;
        if (bank > 0 && out > -W) heights[k] += bank * Math.min(out + W, 2 * W + 6) * (1 - smoothstep(W + 6, W + 24, out));
      }
      const ph = line.profileAt(H.s, H.lat);
      if (ph > 0) heights[k] += ph * (1 - smoothstep(W - 0.5, W + Math.max(3, ph * (wide.length && wideAt(H.s) ? 4 : 1.2)), H.d));
      // pits are wider than the track with gentle sides, so you can drive out if you come up short
      else if (ph < 0) heights[k] += ph * (1 - smoothstep(W + 1, W + 2 - ph * 3, H.d));
      if (!line.noTrack) road[k] = Math.max(road[k], 1 - smoothstep(dirtW, dirtW + 2.5, H.d + fbm(x * 0.3, z * 0.3, 2, 33) * 1.2));
    }
  }
}

// What the menu needs: name, level, description, start, and a path to fly the camera along
export function lineInfo(line, heightAt) {
  const path = [];
  for (let s = 0; s <= line.L; s += 4) { const p = line.pointAt(s); path.push([p.x, heightAt(p.x, p.z), p.z]); }
  return {
    name: line.name, desc: line.desc, level: line.level, length: Math.round(line.L), jumps: line.feats.reduce((n, f) => n + (f.p.jumps ?? (f.p.h > 1 ? 1 : 0)), 0),
    start: { ...line.start }, path, closed: line.closed,
    // for the line timer: start gate, finish gate (same gate for a lap), track half width
    key: line.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
    W: line.W, gateS: (line.startAt ?? 4) + 6, finishS: line.closed ? (line.startAt ?? 4) + 6 : finishAt(line),
    gatePt: line.pointAt((line.startAt ?? 4) + 6), finishPt: line.pointAt(line.closed ? (line.startAt ?? 4) + 6 : finishAt(line)),
  };
}

// where an open line's finish gate goes: near the end, but never on a jump, or right where you land
// off one (cars overshoot landings: give it 30 m)
export function finishAt(line) {
  const clear = (s) => line.feats.every((f) => s < f.s0 - 10 || s > f.end + 30);
  for (let s = line.L - 6; s > line.L - 80; s -= 2) if (clear(s)) return s;   // as near the end as possible
  let s = line.L - 12;
  for (const f of line.feats) if (s > f.s0 - 10 && s < f.end + 8) s = f.s0 - 12;
  return s;
}

// Marker poles along both edges every `every` metres, for a sense of direction
export function polePositions(line, every = 24, keep = () => true) {
  const out = [];
  for (let s = 10, side = 1; s < line.L - 5; s += every / 2, side = -side) {
    const p = line.pointAt(s), sx = Math.cos(p.heading), sz = -Math.sin(p.heading);
    const x = p.x + sx * (line.W + 1.6) * side, z = p.z + sz * (line.W + 1.6) * side;
    if (keep(x, z)) out.push([x, z]);
  }
  return out;
}

// ---------------------------------------------------------------- start pads
// Every line starts on a wide flat dirt pad (hay bales down the sides, the gate on it) and leaves it
// on a straight at least START_STRAIGHT long.
export const START_STRAIGHT = 60;
export const START_PAD = { back: 30, front: 42, half: 17 };   // metres behind / in front of the start, half width
// flatten and paint the pad round a line's start. g = { heights, road, N, half, reserve }; paint(k, a)
// is called with the paint amount 0..1 (default: road = max(road, a))
export function rasterStartPad(L, g, heightAt, paint) {
  const { heights, road, N, half, reserve } = g;
  const P = { ...START_PAD, back: L.padBack ?? START_PAD.back }, p = L.pointAt(0);
  const fx = Math.sin(p.heading), fz = Math.cos(p.heading), h0 = heightAt(p.x, p.z), r = Math.max(P.back, P.front) + P.half + 8;
  reserve(p.x - r, p.z - r, p.x + r, p.z + r);
  for (let i = Math.max(0, Math.floor(p.z - r + half)); i <= Math.min(N - 1, Math.ceil(p.z + r + half)); i++)
    for (let j = Math.max(0, Math.floor(p.x - r + half)); j <= Math.min(N - 1, Math.ceil(p.x + r + half)); j++) {
      const x = -half + j, z = -half + i, k = i * N + j, dx = x - p.x, dz = z - p.z;
      const u = dx * fx + dz * fz, v = Math.abs(dx * fz - dz * fx);
      const du = u < -P.back ? -P.back - u : u > P.front ? u - P.front : 0, dv = Math.max(0, v - P.half);
      const d = (du || dv ? Math.hypot(du, dv) : -Math.min(u + P.back, P.front - u, P.half - v)) + fbm(x * 0.2, z * 0.2, 2, 41) * 1.5;   // <0 inside
      heights[k] = lerp(heights[k], h0, 1 - smoothstep(0, u > P.front ? 30 : 7, Math.hypot(du, dv)));   // (long ease-out in front: no lip where the line leaves the pad)
      const a = 0.9 * (1 - smoothstep(-1, 1.5, d));
      if (paint) paint(k, a); else road[k] = Math.max(road[k], a);
    }
}

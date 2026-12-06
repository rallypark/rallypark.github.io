// Map 4: Unfinished Freeway — five raised carriageways across a city, none of them finished.
// Shapes live in freewayLayout.js; this file builds the meshes and the solid shapes for physics.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { fbm, smoothstep, makeRng } from '../noise.js';
import * as TX from '../textures.js';
import { generate, SIZE, N, TILE, DECK, CITY, AVENUES, ROAD_W, deckRuns, deckRibbon, barrierBlocks, lineHits } from './freewayLayout.js';
import { lineInfo } from './lines.js';
import { createMapKit, makeTent, startPadSpots } from './common.js';
import { makeBroadleaf, makePine } from './greenField.js';

export const FREEWAY_ENV = {
  fog: 0xcbd2da, sky: { turbidity: 3.2, rayleigh: 1.7 }, hemiSky: 0xdde7f2, hemiGround: 0x5d5a52,
  ground: 0x77766e, dust: 0x9b958b, sunElevation: 36,
};

const H = DECK.W + 2;                    // deck half width (barriers sit on the outer metre)
const superR = (x, z) => Math.cbrt(Math.abs(x) ** 3 + Math.abs(z) ** 3);

export function buildFreeway({ quality = 'high' } = {}) {
  const low = quality === 'low';
  const F = generate();
  const { heights, road, pave, heightAt, surfaceAt, gridIndex } = F;
  const rng = makeRng(404);
  const group = new THREE.Group();
  const kit = createMapKit({ group, heights, N, size: SIZE, low, tile: TILE });
  const night = { value: 0 };                       // lights the windows and street lamps
  const boxes = [];                                 // solid boxes for physics: { x, y, z, hx, hy, hz, yaw, pitch }
  const ramps = [];                                 // solid triangle meshes (the decks)
  const trees = [];                                 // solid poles

  // ---------------------------------------------------------------- terrain
  kit.buildTerrain(makeCityMaterial(), (x, z, k, slope, out) => { out[0] = road[k]; out[1] = pave[k]; out[2] = slope; });

  const conc = concreteMaterial(0xe0dcd4);
  const concDark = concreteMaterial(0xa8a49c);

  // ---------------------------------------------------------------- decks
  {
    const paved = deckMaterial(true), bare = deckMaterial(false);
    const shellParts = [], barrierParts = [], rebar = [];
    const jersey = [[0, 0], [0.07, 0.25], [0.25, 0.42], [0.38, DECK.barrier], [0.6, DECK.barrier], [0.6, 0]].map(([l, h]) => [DECK.W + 1.15 + l, h]);
    const jerseyL = jersey.map(([l, h]) => [-l, h]).reverse();
    for (const L of F.lines) {
      const tops = [], solidParts = [];
      const hazAt = (s) => (L.jumps.some((j) => (s > j.lip - 3 && s <= j.lip) || (!j.send && s >= j.edge && s < j.edge + 1.5)) ? 1 : 0);
      for (const run of deckRuns(L)) {
        const [s0, s1] = run;
        if (s1 - s0 < 2) continue;
        tops.push(deckTop(L, s0, s1, hazAt));
        shellParts.push(sweep(L, s0, s1, [[H, 0], [H, -DECK.thick], [-H, -DECK.thick], [-H, 0]], 2, true));
        // physics: the top, and the underside so you can't pop up through it from below
        const top = deckRibbon(L, run), under = deckRibbon(L, run, H);
        for (let i = 1; i < under.pos.length; i += 3) under.pos[i] -= DECK.thick;
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(concat(top.pos, under.pos), 3));
        const off = top.pos.length / 3;
        g.setIndex(new THREE.BufferAttribute(Uint32Array.from([...top.idx, ...Array.from(under.idx, (v) => v + off)]), 1));
        solidParts.push(g);
        // the unfinished ends: rebar sticking out into the gaps
        for (const j of L.jumps) {
          if (Math.abs(s1 - j.lip) < 1.5) rebar.push(...rebarAt(L, s1, 1));
          if (!j.send && Math.abs(s0 - j.edge) < 1.5) rebar.push(...rebarAt(L, s0, -1));
        }
      }
      const isPaved = L.key === 'express' || L.key === 'missing' || L.key === 'overpass';
      if (tops.length) addMesh(mergeGeometries(tops), isPaved ? paved : bare);
      for (const g of solidParts) ramps.push({ geometry: g, position: new THREE.Vector3(), rotationY: 0 });
    }
    // barriers (embankments too)
    for (const b of F.barriers) {
      const L = F.lines.find((l) => l.key === b.line);
      barrierParts.push(sweep(L, b.a, b.b, jersey, 2, true), sweep(L, b.a, b.b, jerseyL, 2, true));
      boxes.push(...barrierBlocks(L, b.a, b.b));
    }
    addMesh(mergeGeometries(shellParts), conc);
    addMesh(mergeGeometries(barrierParts), conc);
    if (rebar.length) addMesh(mergeGeometries(rebar), new THREE.MeshStandardMaterial({ color: 0x6b4a36, roughness: 0.7, metalness: 0.5 }), false);
  }

  // ---------------------------------------------------------------- pillars (two columns and a cap beam)
  {
    const unit = new THREE.BoxGeometry(1, 1, 1);
    const mats = [];
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
    const roll = new THREE.Quaternion(), fwd = new THREE.Vector3(0, 0, 1);
    for (const p of F.pillars) {
      const rx = -Math.cos(p.heading), rz = Math.sin(p.heading);
      const capH = 1.3, w = p.bare ? DECK.W * 2 + 1 : H * 2 - 1, b = p.bare ? 0 : p.bank;   // (on a bend the cap tilts with the deck)
      q.setFromAxisAngle(up, p.heading);
      for (const side of [-1, 1]) {
        const l = side * (DECK.W - 1.8), colH = p.y1 - capH + l * b - p.y0;
        if (colH < 0.5) continue;
        const x = p.x + rx * l, z = p.z + rz * l;
        mats.push(m.clone().compose(new THREE.Vector3(x, p.y0 + colH / 2, z), q, new THREE.Vector3(1.5, colH, 1.5)));
        boxes.push({ x, y: p.y0 + colH / 2, z, hx: 0.75, hy: colH / 2, hz: 0.75, yaw: p.heading, pitch: 0 });
      }
      if (p.y1 - capH - Math.abs(b) * w / 2 - p.y0 < 0.5) continue;
      roll.copy(q).multiply(new THREE.Quaternion().setFromAxisAngle(fwd, -Math.atan(b)));
      mats.push(m.clone().compose(new THREE.Vector3(p.x, p.y1 - capH / 2, p.z), roll, new THREE.Vector3(w, capH, 2.2)));
      // (physics boxes can't roll: keep it below the low edge of the deck)
      const top = p.y1 - Math.abs(b) * w / 2;
      boxes.push({ x: p.x, y: top - capH / 2, z: p.z, hx: w / 2, hy: capH / 2, hz: 1.1, yaw: p.heading, pitch: 0 });
    }
    const im = new THREE.InstancedMesh(unit, conc, mats.length);
    mats.forEach((mm, i) => im.setMatrixAt(i, mm));
    im.castShadow = im.receiveShadow = true;
    group.add(im);
  }

  // ---------------------------------------------------------------- buildings
  {
    const geo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    const mat = buildingMaterial(night);
    const list = [];
    const palette = [0xc9c2b4, 0xb7aa98, 0x9c6b55, 0x8d8f93, 0xd8d2c6, 0xa9b4bd, 0x7d7a74, 0xb88a6a];
    const col = new THREE.Color();
    for (const b of F.buildings) {
      const glass = b.h > 60;
      col.set(glass ? [0x6f8496, 0x587082, 0x8195a3][Math.floor(b.tone * 3)] : palette[Math.floor(b.tone * palette.length)]);
      list.push({ x: b.x, y: b.y, z: b.z, w: b.w, d: b.d, h: b.h, c: col.clone(), glass });
      boxes.push({ x: b.x, y: b.y + b.h / 2, z: b.z, hx: b.w / 2, hy: b.h / 2, hz: b.d / 2, yaw: 0, pitch: 0 });
      // towers step in near the top; low blocks get a lift room on the roof
      if (b.h > 45) list.push({ x: b.x, y: b.y + b.h, z: b.z, w: b.w * 0.7, d: b.d * 0.7, h: Math.round(b.h * 0.18), c: col.clone().multiplyScalar(0.95), glass });
      else if (b.tone > 0.4) list.push({ x: b.x + (b.tone - 0.7) * b.w * 0.6, y: b.y + b.h, z: b.z, w: 4 + b.tone * 4, d: 4, h: 3, c: new THREE.Color(0x8a8780), roof: true });
    }
    const im = new THREE.InstancedMesh(geo, mat, list.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
    const info = new Float32Array(list.length * 2);
    list.forEach((b, i) => {
      im.setMatrixAt(i, m.compose(p.set(b.x, b.y, b.z), q, s.set(b.w, b.h, b.d)));
      im.setColorAt(i, b.c);
      info[i * 2] = b.glass ? 1 : 0; info[i * 2 + 1] = b.roof ? 1 : rng();
    });
    geo.setAttribute('bInfo', new THREE.InstancedBufferAttribute(info, 2));
    im.castShadow = im.receiveShadow = true;
    group.add(im);
  }

  // ---------------------------------------------------------------- street lamps along the avenues
  {
    const pole = mergeGeometries([
      colorize(new THREE.CylinderGeometry(0.09, 0.13, 8, 6).translate(0, 4, 0), 0x55585c),
      colorize(new THREE.BoxGeometry(2.2, 0.12, 0.12).translate(1.0, 7.9, 0), 0x55585c),
      colorize(new THREE.BoxGeometry(0.7, 0.14, 0.32).translate(1.9, 7.8, 0), 0xfff1c8, 1),
    ]);
    const mat = lampMaterial(night);
    const list = [];
    for (const X of AVENUES) for (const side of [-1, 1]) {
      for (let z = -CITY; z < CITY; z += 42) {
        const x = X + side * (ROAD_W + 1.6);
        if (superR(x, z) > CITY - 20 || F.corridorBand(x, z) < 26) continue;
        const k = gridIndex(x, z);
        if (k < 0 || road[k] > 0.5) continue;
        list.push([x, z, side]);
        trees.push({ x, z, r: 0.2 });
      }
    }
    const q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), p3 = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
    kit.instanceByTile(pole, mat, list, ([x, z, side], m) => {
      q.setFromAxisAngle(up, side > 0 ? Math.PI : 0);
      m.compose(p3.set(x, heightAt(x, z), z), q, one);
    }, { shadow: false, dist: low ? 450 : 700 });
  }

  // ---------------------------------------------------------------- trees on the hills round the city
  {
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.9 });
    const lists = [[], []];
    for (let tries = 0; tries < 30000 && lists[0].length + lists[1].length < (low ? 700 : 1400); tries++) {
      const x = (rng() - 0.5) * SIZE * 0.97, z = (rng() - 0.5) * SIZE * 0.97;
      if (superR(x, z) < CITY + 40) continue;
      if (kit.slopeXZ(x, z) > 0.35 || rng() > smoothstep(-0.2, 0.3, fbm(x * 0.005, z * 0.005, 2, 31))) continue;
      if (F.corridorBand(x, z) < 40 || F.tunnels.some((t) => Math.abs(x - t.x) < 30 && Math.abs(z - t.z) < 60)) continue;
      const s = 0.8 + rng() * 0.6, kind = rng() < 0.6 ? 1 : 0;
      lists[kind].push([x, z, s]);
      trees.push({ x, z, r: 0.4 * s });
    }
    const q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), p = new THREE.Vector3(), sc = new THREE.Vector3();
    [makePine, makeBroadleaf].forEach((make, kind) => kit.instanceByTile(make(), mat, lists[kind], ([x, z, s], m, c) => {
      q.setFromAxisAngle(up, rng() * 6.3);
      m.compose(p.set(x, heightAt(x, z) - 0.2, z), q, sc.set(s, s, s));
      c.setHSL(0, 0, 0.85 + rng() * 0.25);
    }, { dist: low ? 650 : 950, lod: { geo: make(true), dist: low ? 160 : 240 } }));
  }

  // ---------------------------------------------------------------- tunnels where the avenues leave town
  {
    const parts = [], dark = [];
    for (const t of F.tunnels) {
      // built with the inside towards +z, then turned so the inside is away from town
      const sg = Math.sign(t.z), y0 = heightAt(t.x, t.z - sg * 10);
      const g = (geo) => geo.rotateY(sg < 0 ? Math.PI : 0).translate(t.x, y0, t.z);
      parts.push(
        g(new THREE.BoxGeometry(9, 15, 2).translate(-11.5, 7.5, 0)), g(new THREE.BoxGeometry(9, 15, 2).translate(11.5, 7.5, 0)),
        g(new THREE.BoxGeometry(14, 7, 2).translate(0, 11.5, 0)), g(new THREE.BoxGeometry(33, 1.2, 2.8).translate(0, 15.4, 0)),
      );
      // darkness: cars drive into it and vanish
      dark.push(g(new THREE.PlaneGeometry(14, 8).rotateY(Math.PI).translate(0, 4, 0.6)));
      for (const lx of [-11.5, 11.5]) boxes.push({ x: t.x + lx, y: y0 + 7.5, z: t.z, hx: 4.5, hy: 7.5, hz: 1, yaw: 0, pitch: 0 });
      boxes.push({ x: t.x, y: y0 + 4, z: t.z + sg * 1.2, hx: 7, hy: 4, hz: 0.5, yaw: 0, pitch: 0 });   // you can't drive in
    }
    addMesh(mergeGeometries(parts), concDark);
    group.add(new THREE.Mesh(mergeGeometries(dark), new THREE.MeshBasicMaterial({ color: 0x030303 })));
  }

  // ---------------------------------------------------------------- tower cranes over the unfinished bits
  {
    const yellow = new THREE.MeshStandardMaterial({ color: 0xe2a52a, roughness: 0.6, metalness: 0.3 });
    const parts = [];
    const spots = [];
    for (const L of F.lines) for (const j of L.jumps) if (['ms-3', 'fo-2', 'de-send', 'op-5'].includes(j.name)) spots.push([L, j]);
    for (const [L, j] of spots) {
      const p = L.pointAt(j.lip + j.gap / 2), rx = -Math.cos(p.heading), rz = Math.sin(p.heading);
      // beside the gap, clear of every deck (the stack is wide)
      const clearOf = (x, z) => F.lines.every((l) => lineHits(l, x, z, l.W + 6).every((h) => !l.solid[Math.round(h.s)] && !l.ground[Math.round(h.s)]));
      const lat = [18, -18, 40, -40, 62, -62, 84, -84].find((o) => clearOf(p.x + rx * o, p.z + rz * o)) ?? 90;
      const x = p.x + rx * lat, z = p.z + rz * lat, y0 = heightAt(x, z);
      const hgt = L.yAt(j.lip) + 34, yaw = rng() * 6.3;
      parts.push(lattice(1.9, hgt).translate(x, y0, z));
      const jib = new THREE.BoxGeometry(1.4, 1.4, 56).translate(0, hgt + 0.7, 14).rotateY(yaw).translate(x, y0, z);
      const cab = new THREE.BoxGeometry(2.6, 2.4, 2.6).translate(0, hgt - 1.2, 0).translate(x, y0, z);
      const weight = new THREE.BoxGeometry(3, 2.5, 4).translate(0, hgt - 0.6, -10).rotateY(yaw).translate(x, y0, z);
      const top = new THREE.CylinderGeometry(0.15, 0.6, 7, 4).translate(0, hgt + 4.8, 0).translate(x, y0, z);
      parts.push(jib, cab, weight, top);
      boxes.push({ x, y: y0 + hgt / 2, z, hx: 1, hy: hgt / 2, hz: 1, yaw: 0, pitch: 0 });
    }
    if (parts.length) addMesh(mergeGeometries(parts.map((g) => g.index ? g.toNonIndexed() : g)), yellow);
  }

  // ---------------------------------------------------------------- cones under the gaps, props on the start pads
  const coneParts = [];
  for (const L of F.lines) {           // cones lining the gaps' edges, down on the ground below
    for (const j of L.jumps) {
      if (j.send) continue;
      for (let s = j.lip + 4; s < j.edge - 4; s += 6) {
        const p = L.pointAt(s), x = p.x + (rng() - 0.5) * 8, z = p.z + (rng() - 0.5) * 8;
        if (rng() < 0.5) coneParts.push(cone().translate(x, heightAt(x, z), z));
      }
    }
  }
  addMesh(mergeGeometries(coneParts), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 }), false);

  // the start pads: bales down both sides, a tent by each back corner (like every map). Every
  // start and finish gate is on the ground (decks pass over some of them, so not surfaceAt)
  const pads = startPadSpots(F.lines, heightAt), tent = makeTent(group, heightAt, boxes);
  for (const [x, z, yaw] of pads.tents) tent(x, z, yaw);
  const baleSpots = [...kit.lineGates(heightAt, F.lines, () => []), ...pads.bales];
  const { bales, baleMesh } = kit.hayBales(heightAt, baleSpots, rng);

  // ---------------------------------------------------------------- lines, views
  const lines = F.lines.map((L) => {
    const info = lineInfo(L, heightAt);
    info.path.forEach((p, k) => { p[1] = L.yAt(k * 4); });             // deck height by distance along (loops pass over their own pads)
    info.start.y = L.yAt(L.startAt);                                   // (the start's own level: other decks pass over some pads)
    info.deck = true;
    return info;
  });

  function addMesh(geo, mat, shadow = true) {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = shadow; mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  }

  return {
    name: 'Unfinished Freeway', env: FREEWAY_ENV, group, heightAt, surfaceAt, heights, N, size: SIZE,
    spawn: F.spawn, viewpoints: [], ramps, boxes, trees, rocks: [], bales, baleMesh, lines,
    lanes: F.lanes, tunnels: F.tunnels,
    update: kit.update,
    setNight: (n) => { night.value = n; },
    menuOrbit: { radius: 760, height: 300, target: [0, 20, -220] },
    thumbView: { pos: [-610, 85, 250], look: [-770, 8, 20] },
    // up on a deck it's clean concrete, whatever's down below
    dirtAt: (x, z, y) => { if (y !== undefined && y > heightAt(x, z) + 1.5) return 0.08; const k = gridIndex(x, z); return k < 0 ? 0 : (road[k] > 0.5 || pave[k] > 0.5 ? 0.15 : 0.6); },
  };
}

// ---------------------------------------------------------------- geometry helpers
function concat(a, b) { const o = new Float32Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; }

// sweep a cross-section along a line from s0 to s1. profile: [lateral, up] points, clockwise round
// the solid (so faces point out). caps: close both ends.
function sweep(L, s0, s1, profile, step = 2, caps = false) {
  const n = Math.max(1, Math.ceil((s1 - s0) / step));
  const frames = [];
  for (let k = 0; k <= n; k++) {
    const s = s0 + (s1 - s0) * k / n, p = L.pointAt(s);
    frames.push({ x: p.x, y: L.yAt(s), z: p.z, rx: -Math.cos(p.heading), rz: Math.sin(p.heading), fx: Math.sin(p.heading), fz: Math.cos(p.heading), s, b: L.bankAt(s) });
  }
  const pos = [], uv = [];
  const P = (f, [l, h]) => [f.x + f.rx * l, f.y + h + l * f.b, f.z + f.rz * l];     // (banked: the deck leans across)
  let acc = 0;
  for (let i = 0; i < profile.length - 1; i++) {
    const a = profile[i], b = profile[i + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (let k = 0; k < n; k++) {
      const f0 = frames[k], f1 = frames[k + 1];
      const A = P(f0, a), B = P(f0, b), C = P(f1, a), D = P(f1, b);
      pos.push(...A, ...B, ...C, ...B, ...D, ...C);
      uv.push(acc, f0.s, acc + len, f0.s, acc, f1.s, acc + len, f0.s, acc + len, f1.s, acc, f1.s);
    }
    acc += len;
  }
  if (caps) {
    const cl = profile.reduce((a, p) => a + p[0], 0) / profile.length, ch = profile.reduce((a, p) => a + p[1], 0) / profile.length;
    const closed = [...profile, profile[0]];
    for (const [f, dir] of [[frames[n], 1], [frames[0], -1]]) {
      const c = P(f, [cl, ch]);
      for (let i = 0; i < closed.length - 1; i++) {
        const a = P(f, closed[i]), b = P(f, closed[i + 1]);
        if (dir > 0) pos.push(...c, ...a, ...b); else pos.push(...c, ...b, ...a);
        uv.push(0, 0, 1, 0, 0, 1);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}

// the deck's driving surface: uv = (metres across, metres along), haz = hazard stripes at the lips
function deckTop(L, s0, s1, hazAt) {
  const n = Math.max(1, Math.ceil(s1 - s0));
  const pos = [], uv = [], haz = [], idx = [];
  for (let k = 0; k <= n; k++) {
    const s = s0 + (s1 - s0) * k / n, p = L.pointAt(s), y = L.yAt(s), b = L.bankAt(s) * H;
    const rx = -Math.cos(p.heading), rz = Math.sin(p.heading);
    pos.push(p.x - rx * H, y - b, p.z - rz * H, p.x + rx * H, y + b, p.z + rz * H);
    uv.push(-H, s, H, s);
    const hz = hazAt(s);
    haz.push(hz, hz);
    if (k) { const a = (k - 1) * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('haz', new THREE.Float32BufferAttribute(haz, 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g.toNonIndexed();
}

// steel bars sticking out of a deck end. dir: +1 out of the far end, -1 out of the near end
function rebarAt(L, s, dir) {
  const p = L.pointAt(s), y = L.yAt(s), b = L.bankAt(s), rx = -Math.cos(p.heading), rz = Math.sin(p.heading);
  const out = [], r = makeRng(Math.round(s * 7));
  for (let l = -H + 0.8; l < H - 0.6; l += 1.3) for (const dy of [-0.45, -1.15]) {
    const len = 0.6 + r() * 1.4;
    const g = new THREE.CylinderGeometry(0.035, 0.035, len, 4).rotateX(Math.PI / 2).rotateX(-dir * (0.05 + r() * 0.25)).translate(0, 0, dir * len / 2);
    g.rotateY(p.heading).translate(p.x + rx * l, y + dy + l * b, p.z + rz * l);
    out.push(g.toNonIndexed());
  }
  return out;
}

// square lattice mast: four legs and zig-zag bracing on each face, base at y = 0
function lattice(w, h) {
  const parts = [];
  const legs = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  for (const [a, b] of legs) parts.push(new THREE.BoxGeometry(0.22, h, 0.22).translate(a * w / 2, h / 2, b * w / 2));
  const len = Math.hypot(w, 3);
  for (let y = 0, n = 0; y < h - 3; y += 3, n++) for (let i = 0; i < 4; i++) {
    const [a1, b1] = legs[i], [a2, b2] = legs[(i + 1) % 4];
    const ang = Math.atan2(w, 3) * (n % 2 ? 1 : -1), br = new THREE.BoxGeometry(0.1, len, 0.1);
    if (b1 === b2) br.rotateZ(ang); else br.rotateX(ang);
    parts.push(br.translate((a1 + a2) * w / 4, y + 1.5, (b1 + b2) * w / 4));
  }
  return mergeGeometries(parts.map((g) => g.toNonIndexed()));
}

function cone() {
  return mergeGeometries([
    colorize(new THREE.CylinderGeometry(0.04, 0.2, 0.7, 8).translate(0, 0.4, 0), 0xff6a1a).toNonIndexed(),
    colorize(new THREE.CylinderGeometry(0.11, 0.15, 0.14, 8).translate(0, 0.45, 0), 0xf4f4f4).toNonIndexed(),
    colorize(new THREE.BoxGeometry(0.5, 0.06, 0.5).translate(0, 0.03, 0), 0x2b2b2b).toNonIndexed(),
  ]);
}

// vertex colours, and glow (0..1) for the lamp shader
function colorize(geo, hex, glow = 0) {
  const c = new THREE.Color(hex), n = geo.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  geo.setAttribute('glow', new THREE.BufferAttribute(new Float32Array(n).fill(glow), 1));
  return geo;
}

// ---------------------------------------------------------------- materials
const glsl = {
  worldVary: (vs) => vs
    .replace('#include <common>', '#include <common>\nvarying vec3 vW;\nvarying vec3 vWN;')
    .replace('#include <begin_vertex>', `#include <begin_vertex>
      #ifdef USE_INSTANCING
        mat4 wm = modelMatrix * instanceMatrix;
      #else
        mat4 wm = modelMatrix;
      #endif
      vW = (wm * vec4(position, 1.0)).xyz;
      vWN = normalize(mat3(wm) * normal);`),
};

// concrete that textures itself from world position, so any shape gets the right scale
function concreteMaterial(hex) {
  const mat = new THREE.MeshStandardMaterial({ color: hex, roughness: 0.92 });
  const tex = TX.concreteTexture();
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.tConc = { value: tex };
    sh.vertexShader = glsl.worldVary(sh.vertexShader);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D tConc;\nvarying vec3 vW;\nvarying vec3 vWN;')
      .replace('#include <map_fragment>', `
        vec3 an = abs(vWN);
        vec3 tc = texture2D(tConc, vW.zy * 0.12).rgb * an.x + texture2D(tConc, vW.xy * 0.12).rgb * an.z + texture2D(tConc, vW.xz * 0.12).rgb * an.y;
        tc /= max(0.001, an.x + an.y + an.z);
        // rain streaks down the sides
        float streak = texture2D(tConc, vec2(dot(vW.xz, vec2(0.7, 0.7)) * 0.9, vW.y * 0.012)).r;
        diffuseColor.rgb *= tc * 1.25 * mix(1.0, 0.82 + streak * 0.25, 1.0 - an.y);
      `);
  };
  return mat;
}

// the deck's driving surface: asphalt with lane lines (paved) or plain concrete slab (bare)
function deckMaterial(paved) {
  const mat = new THREE.MeshStandardMaterial({ roughness: paved ? 0.9 : 0.93 });
  const tex = paved ? TX.asphaltTexture() : TX.concreteTexture();
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.tTex = { value: tex };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float haz;\nvarying float vHaz;\nvarying vec2 vDeck;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvHaz = haz;\nvDeck = uv;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D tTex;\nvarying float vHaz;\nvarying vec2 vDeck;')
      .replace('#include <map_fragment>', `
        float u = vDeck.x, v = vDeck.y;
        vec3 c = mix(texture2D(tTex, vec2(u, v) * 0.11).rgb, texture2D(tTex, vec2(u, v) * 0.021 + 0.4).rgb, 0.35);
        ${paved ? `
        c *= 0.9;
        // tyre-worn lanes
        float wear = smoothstep(0.6, 0.0, abs(abs(fract((u + 7.0) / 4.66) - 0.5) - 0.25) * 4.0);
        c *= 1.0 - wear * 0.06;
        float edge = 1.0 - smoothstep(0.07, 0.12, abs(abs(u) - 6.7));
        float dash = (1.0 - smoothstep(0.06, 0.11, abs(abs(u) - 2.33))) * step(fract(v / 12.0), 0.33);
        c = mix(c, vec3(0.92, 0.9, 0.84), max(edge, dash) * 0.9);
        ` : `
        c *= 1.05;
        // formwork joints across the slab, and a chalk line where the lanes will go
        float joint = 1.0 - smoothstep(0.03, 0.08, abs(fract(v / 15.0) - 0.5) * 15.0 - 7.4);
        c *= 1.0 - joint * 0.25;
        float chalk = (1.0 - smoothstep(0.04, 0.09, abs(abs(u) - 6.7))) * step(0.4, fract(v * 0.37 + sin(v * 0.13)));
        c = mix(c, vec3(0.85, 0.35, 0.3), chalk * 0.5);
        `}
        // yellow and black hazard stripes at the lips
        float hz = step(0.5, fract((u + v) / 1.6));
        c = mix(c, mix(vec3(0.08), vec3(0.95, 0.72, 0.1), hz), smoothstep(0.4, 0.9, vHaz));
        diffuseColor.rgb *= c;
      `);
  };
  return mat;
}

// the ground: grass in the hills, asphalt and concrete in the city, with road markings
function makeCityMaterial() {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0 });
  const tGrass = TX.grassTexture(), tDirt = TX.dirtTexture(), tConc = TX.concreteTexture(), tAsph = TX.asphaltTexture();
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { tGrass: { value: tGrass }, tDirt: { value: tDirt }, tConc: { value: tConc }, tAsph: { value: tAsph } });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 splat;\nvarying vec3 vSplat;\nvarying vec3 vW;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSplat = splat;\nvW = (modelMatrix * vec4(position, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D tGrass, tDirt, tConc, tAsph;\nvarying vec3 vSplat;\nvarying vec3 vW;')
      .replace('#include <map_fragment>', `
        vec2 xz = vW.xz;
        vec3 grass = mix(texture2D(tGrass, xz * 0.15).rgb, texture2D(tGrass, xz * 0.03 + 0.4).rgb, 0.4);
        vec3 d1 = texture2D(tDirt, xz * 0.18).rgb;
        vec3 dirtC = mix(d1, texture2D(tDirt, xz * 0.035 + 0.5).rgb, 0.4);
        vec3 conc = mix(texture2D(tConc, xz * 0.12).rgb, texture2D(tConc, xz * 0.02 + 0.3).rgb, 0.35) * 0.95;
        vec3 asph = mix(texture2D(tAsph, xz * 0.1).rgb, texture2D(tAsph, xz * 0.017 + 0.6).rgb, 0.35);
        float cityR = pow(pow(abs(vW.x), 3.0) + pow(abs(vW.z), 3.0), 1.0 / 3.0);
        float inCity = 1.0 - smoothstep(${CITY - 40}.0, ${CITY + 20}.0, cityR);
        // empty lots: dry, scrappy grass and dirt. Raised ground in town (the dirt landing) is all dirt
        vec3 lot = mix(grass, dirtC, inCity * (0.35 + 0.4 * smoothstep(0.35, 0.7, texture2D(tDirt, xz * 0.008).r)));
        lot = mix(lot, dirtC * vec3(1.05, 0.95, 0.85), inCity * smoothstep(0.6, 1.6, vW.y));
        vec3 col = mix(lot, conc, clamp(vSplat.y, 0.0, 1.0));
        col = mix(col, asph, smoothstep(0.35, 0.65, vSplat.x));
        // steep: retaining walls in town, bare dirt in the hills
        float steep = smoothstep(0.22, 0.4, vSplat.z);
        col = mix(col, mix(dirtC * 0.85, conc * 0.85, max(inCity, step(0.5, vSplat.y))), steep);
        // road markings (ground level, in town; pads are painted 0.62 so they get none)
        float onRoad = smoothstep(0.6, 0.85, vSplat.x) * (1.0 - step(0.35, vW.y)) * (1.0 - steep);
        float mx = mod(vW.x, 240.0), da = min(mx, 240.0 - mx);
        float mz = mod(vW.z - 100.0, 200.0), ds = min(mz, 200.0 - mz);
        float mark = 0.0; vec3 mcol = vec3(0.92);
        if (da < 8.0 && ds > 7.0) {
          float yl = 1.0 - smoothstep(0.07, 0.12, abs(da - 0.22));
          float edge = 1.0 - smoothstep(0.06, 0.11, abs(da - 6.4));
          mark = max(yl, edge); mcol = yl > edge ? vec3(0.95, 0.74, 0.16) : vec3(0.9);
          if (ds < 10.5) { mark = step(0.5, fract(vW.x / 1.1)) * step(da, 6.2); mcol = vec3(0.92); }    // crossing
        } else if (ds < 6.5 && da > 8.0) {
          mark = (1.0 - smoothstep(0.06, 0.11, ds)) * step(fract(vW.x / 9.0), 0.45);
          if (da < 11.0) mark = step(0.5, fract(vW.z / 1.1)) * step(ds, 5.2);
        }
        col = mix(col, mcol, mark * onRoad * 0.85);
        diffuseColor.rgb *= col;
      `);
  };
  return mat;
}

// buildings: windows drawn from world position, some lit at night
function buildingMaterial(night) {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.8 });
  const tex = TX.concreteTexture();
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uNight = night;
    sh.uniforms.tConc = { value: tex };
    sh.vertexShader = glsl.worldVary(sh.vertexShader)
      .replace('#include <common>', '#include <common>\nattribute vec2 bInfo;\nvarying vec2 vInfo;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvInfo = bInfo;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float uNight; uniform sampler2D tConc;
        varying vec3 vW; varying vec3 vWN; varying vec2 vInfo;
        float h21(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5); }`)
      .replace('#include <map_fragment>', `
        vec3 an = abs(vWN);
        float wall = 1.0 - step(0.5, an.y);
        float glass = vInfo.x;
        float along = an.x > 0.5 ? vW.z : vW.x;
        vec3 tc = texture2D(tConc, vec2(along, vW.y) * 0.08).rgb * 1.25;
        if (wall < 0.5) tc = texture2D(tConc, vW.xz * 0.1).rgb * 0.85;          // roof
        diffuseColor.rgb *= tc;
        float colW = glass > 0.5 ? 2.2 : 3.4, rowH = 3.6;
        vec2 cell = vec2(along / colW, vW.y / rowH);
        vec2 f = fract(cell);
        float win = wall * step(0.18, f.x) * step(f.x, glass > 0.5 ? 0.95 : 0.78) * step(0.3, f.y) * step(f.y, glass > 0.5 ? 0.97 : 0.82) * step(4.0, vW.y);
        win *= step(vInfo.y, 0.99);      // lift rooms have no windows
        float id = h21(floor(cell) + floor(vW.xz / 60.0) * 13.0 + vInfo.y * 7.0);
        vec3 glassC = mix(vec3(0.16, 0.2, 0.25), vec3(0.42, 0.5, 0.58), smoothstep(0.0, 1.0, f.y) * 0.6 + id * 0.25);
        diffuseColor.rgb = mix(diffuseColor.rgb, glassC, win);
      `)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        float lit = step(0.55, h21(floor(cell) * 1.7 + vInfo.y * 31.0));
        totalEmissiveRadiance += win * lit * uNight * mix(vec3(1.0, 0.78, 0.45), vec3(0.75, 0.85, 1.0), step(0.85, id)) * 1.1;
      `)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.25, win);');
  };
  return mat;
}

// street lamps: vertex colours, and the lamp heads (alpha = glow) shine at night
function lampMaterial(night) {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.3 });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uNight = night;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float glow;\nvarying float vGlow;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlow = glow;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uNight;\nvarying float vGlow;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vGlow * uNight * vec3(1.0, 0.85, 0.55) * 2.0;');
  };
  return mat;
}

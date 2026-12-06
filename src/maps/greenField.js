// Map 1: Green Field — a big free-drive meadow. The shapes (heights, jumps, zones) live in
// greenFieldLayout.js; this file turns them into meshes, trees, grass and props.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { fbm, smoothstep, makeRng } from '../noise.js';
import * as TX from '../textures.js';
import { generate, SIZE, HALF, N, HUB, WOOD_RAMPS, TILE, SCALE } from './greenFieldLayout.js';
import { createMapKit, colorGeo, makeRockGeo, makeTuftGeometry, bermFlags, makeTent, startPadSpots } from './common.js';
import { polePositions, lineInfo } from './lines.js';

const superR = (x, z) => Math.cbrt(Math.abs(x) ** 3 + Math.abs(z) ** 3);

export function buildGreenField({ quality = 'high' } = {}) {
  const low = quality === 'low';
  const L = generate();
  const { heights, dirt, heightAt, gridIndex } = L;
  const rng = makeRng(2024);
  const group = new THREE.Group();
  const kit = createMapKit({ group, heights, N, size: SIZE, low, tile: TILE });
  const { slopeAt, instanceByTile } = kit;

  // ---------------------------------------------------------------- terrain
  kit.buildTerrain(makeTerrainMaterial(), (x, z, k, slope, out) => {
    out[0] = dirt[k];
    out[1] = smoothstep(0.22, 0.4, slope + fbm(x * 0.05, z * 0.05, 2, 71) * 0.08) * smoothstep(640 * SCALE, 700 * SCALE, superR(x, z)) * (1 - dirt[k]);
    out[2] = smoothstep(-0.1, 0.45, fbm(x * 0.012, z * 0.012, 3, 81));
  });

  // ---------------------------------------------------------------- placement helpers
  const clear = (x, z, slopeMax = 0.35) => {
    const k = gridIndex(x, z);
    if (k < 0 || dirt[k] > 0.02 || L.isReserved(x, z)) return false;
    return slopeAt(Math.round(x + HALF), Math.round(z + HALF)) < slopeMax;
  };

  // ---------------------------------------------------------------- trees
  const trees = [];
  {
    const pine = makePine(), broad = makeBroadleaf();
    const pineFar = makePine(true), broadFar = makeBroadleaf(true);
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.9 });
    const pines = [], broads = [];
    const add = (x, z, s, pineChance) => {
      (rng() < pineChance ? pines : broads).push([x, z, s]);
      trees.push({ x, z, r: (pineChance > 0.5 ? 0.45 : 0.5) * s });
    };
    // forest round the edge, thinning out up the mountains
    const want = low ? 2400 : 4600;
    for (let n = 0, tries = 0; n < want && tries < 120000; tries++) {
      const x = (rng() - 0.5) * SIZE * 0.99, z = (rng() - 0.5) * SIZE * 0.99;
      const rn = (superR(x, z) + fbm(x * 0.0036, z * 0.0036, 2, 12) * 80) / SCALE;
      if (rn < 610 || !clear(x, z, 0.45)) continue;
      const dens = smoothstep(610, 650, rn) * (1 - smoothstep(740, 800, rn) * 0.7) * (0.45 + 0.55 * fbm(x * 0.02, z * 0.02, 2, 5) + 0.3);
      if (rng() > dens) continue;
      add(x, z, 0.8 + rng() * 0.75, 0.75);
      n++;
    }
    // groves out in the meadows
    for (let c = 0, tries = 0; c < (low ? 36 : 54) && tries < 900; tries++) {
      const cx = (rng() - 0.5) * 1100 * SCALE, cz = (rng() - 0.5) * 1100 * SCALE;
      if (superR(cx, cz) > 560 * SCALE || !clear(cx, cz)) continue;
      const count = 4 + Math.floor(rng() * 9), pineChance = rng();
      for (let t = 0; t < count; t++) {
        const x = cx + (rng() - 0.5) * 34, z = cz + (rng() - 0.5) * 34;
        if (clear(x, z)) add(x, z, 0.75 + rng() * 0.6, pineChance);
      }
      c++;
    }
    // a few lone trees
    for (let n = 0, tries = 0; n < 90 && tries < 5000; tries++) {
      const x = (rng() - 0.5) * 1100 * SCALE, z = (rng() - 0.5) * 1100 * SCALE;
      if (superR(x, z) > 570 * SCALE || !clear(x, z)) continue;
      add(x, z, 0.9 + rng() * 0.6, 0.3);
      n++;
    }
    const q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), p = new THREE.Vector3(), sc = new THREE.Vector3();
    const place = ([x, z, s], m, col) => {
      q.setFromAxisAngle(up, rng() * Math.PI * 2);
      m.compose(p.set(x, heightAt(x, z) - 0.2, z), q, sc.set(s, s * (0.9 + rng() * 0.25), s));
      col.setHSL(0, 0, 0.82 + rng() * 0.3);
    };
    const far = low ? 700 : 1000;
    const nearDist = low ? 160 : 240;
    instanceByTile(pine, mat, pines, place, { dist: far, lod: { geo: pineFar, dist: nearDist } });
    instanceByTile(broad, mat, broads, place, { dist: far, lod: { geo: broadFar, dist: nearDist } });
  }

  // ---------------------------------------------------------------- rocks
  const rocks = [];
  {
    const geo = makeRockGeo();
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.95 });
    const list = [];
    for (let tries = 0; list.length < (low ? 360 : 700) && tries < 40000; tries++) {
      const x = (rng() - 0.5) * SIZE * 0.97, z = (rng() - 0.5) * SIZE * 0.97;
      const rn = superR(x, z) / SCALE;
      if (!clear(x, z, 0.9)) continue;
      if (rn < 600 && rng() > 0.06) continue;           // mostly up in the hills, a few in the field
      list.push([x, z, rn < 600 ? 0.4 + rng() * 0.7 : 0.9 + rng() * 2.8]);
    }
    const im = new THREE.InstancedMesh(geo, mat, list.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), col = new THREE.Color();
    list.forEach(([x, z, s], idx) => {
      q.setFromEuler(e.set(rng() * 0.4, rng() * 6.3, rng() * 0.4));
      m.compose(new THREE.Vector3(x, heightAt(x, z) - s * 0.25, z), q, new THREE.Vector3(s * (1 + rng() * 0.6), s * (0.6 + rng() * 0.4), s));
      im.setMatrixAt(idx, m);
      if (s > 0.7) rocks.push({ x, y: heightAt(x, z), z, r: s * 0.8 });
      col.setHSL(0.08, 0.05, 0.5 + rng() * 0.25);
      im.setColorAt(idx, col);
    });
    im.castShadow = true; im.receiveShadow = true;
    group.add(im);
  }

  // ---------------------------------------------------------------- grass tufts (near tiles only)
  {
    const geo = makeTuftGeometry();
    const mat = new THREE.MeshStandardMaterial({ ...TX.tuftTextures(), alphaTest: 0.45, roughness: 1 });
    const perTile = low ? 1700 : 4200;
    const list = [];
    for (let t = 0; t < kit.TN * kit.TN; t++) {
      const [cx, cz] = kit.tileCentre(t);
      const TILE = kit.TILE;
      for (let n = 0, tries = 0; n < perTile && tries < perTile * 3; tries++) {
        const x = cx + (rng() - 0.5) * TILE, z = cz + (rng() - 0.5) * TILE;
        if (superR(x, z) > 700 * SCALE) continue;
        const k = gridIndex(x, z);
        if (k < 0 || dirt[k] > 0.01 || slopeAt(Math.round(x + HALF), Math.round(z + HALF)) > 0.2) continue;
        if (rng() > smoothstep(-0.25, 0.35, fbm(x * 0.04, z * 0.04, 3, 99))) continue;
        list.push([x, z]);
        n++;
      }
    }
    const q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), p = new THREE.Vector3(), sc = new THREE.Vector3();
    instanceByTile(geo, mat, list, ([x, z], m, col) => {
      const s = 0.55 + rng() * 0.75;
      q.setFromAxisAngle(up, rng() * Math.PI * 2);
      m.compose(p.set(x, heightAt(x, z) - 0.05, z), q, sc.set(s, s * (0.7 + rng() * 0.6), s));
      const dry = smoothstep(-0.1, 0.45, fbm(x * 0.012, z * 0.012, 3, 81));
      col.setRGB(0.85 + dry * 0.35, 0.9 + dry * 0.1, 0.7 - dry * 0.15);
    }, { shadow: false, dist: low ? 150 : 240 });
  }

  // ---------------------------------------------------------------- bushes (clumps out in the meadows)
  {
    const geo = colorGeo(new THREE.IcosahedronGeometry(1, 1), 0x4f7a32, rng, 0.25);
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.95 });
    const list = [];
    for (let c = 0, tries = 0; c < (low ? 140 : 260) && tries < 6000; tries++) {
      const cx = (rng() - 0.5) * 1200 * SCALE, cz = (rng() - 0.5) * 1200 * SCALE;
      if (superR(cx, cz) > 620 * SCALE || !clear(cx, cz)) continue;
      const count = 2 + Math.floor(rng() * 5);
      for (let t = 0; t < count; t++) {
        const x = cx + (rng() - 0.5) * 12, z = cz + (rng() - 0.5) * 12;
        if (clear(x, z)) list.push([x, z, 0.7 + rng() * 0.8]);
      }
      c++;
    }
    const q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), p = new THREE.Vector3(), sc = new THREE.Vector3();
    instanceByTile(geo, mat, list, ([x, z, k], m, col) => {
      q.setFromAxisAngle(up, rng() * Math.PI * 2);
      m.compose(p.set(x, heightAt(x, z) + 0.25 * k, z), q, sc.set(k * (1.1 + rng() * 0.5), k * (0.7 + rng() * 0.3), k * (1.1 + rng() * 0.5)));
      col.setHSL(0.25 + rng() * 0.06, 0.35, 0.75 + rng() * 0.3);
    }, { dist: low ? 400 : 600 });
  }

  // ---------------------------------------------------------------- wildflowers (patches of colour in the grass, near tiles only)
  {
    const geo = new THREE.IcosahedronGeometry(0.2, 0).scale(1, 0.55, 1).translate(0, 0.38, 0);
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.8 });
    const COLS = [0xffffff, 0xffd93b, 0xc77dff, 0xff6b8a, 0x6ec6ff, 0xffa53b];
    const list = [];
    for (let t = 0; t < kit.TN * kit.TN; t++) {
      const [cx, cz] = kit.tileCentre(t);
      for (let n = 0; n < (low ? 6 : 14); n++) {
        const px = cx + (rng() - 0.5) * kit.TILE, pz = cz + (rng() - 0.5) * kit.TILE;
        if (superR(px, pz) > 640 * SCALE || !clear(px, pz, 0.2)) continue;
        const colr = COLS[Math.floor(rng() * COLS.length)], count = 40 + Math.floor(rng() * 60), r = 4 + rng() * 8;
        for (let f = 0; f < count; f++) {
          const a = rng() * Math.PI * 2, d = Math.sqrt(rng()) * r, x = px + Math.cos(a) * d, z = pz + Math.sin(a) * d;
          if (clear(x, z, 0.25)) list.push([x, z, colr]);
        }
      }
    }
    const q = new THREE.Quaternion(), p = new THREE.Vector3(), sc = new THREE.Vector3();
    instanceByTile(geo, mat, list, ([x, z, colr], m, col) => {
      const k = 0.7 + rng() * 0.6;
      m.compose(p.set(x, heightAt(x, z) - 0.05, z), q, sc.set(k, k * (0.6 + rng() * 0.8), k));
      col.setHex(colr);
    }, { shadow: false, dist: low ? 140 : 220 });
  }

  // ---------------------------------------------------------------- flags along the top of every big berm
  bermFlags(kit, heightAt, L.lines, low);

  // ---------------------------------------------------------------- pop-up tents: round the hub (the "pits")
  // and one each side of every start pad
  const boxes = [], tent = makeTent(group, heightAt, boxes);
  {
    const r = HUB.r + 16;
    const exits = [...L.paths.map((pp) => Math.atan2(pp.pts[12][1] - HUB.z, pp.pts[12][0] - HUB.x)),
      ...L.lines.flatMap((l) => [l.pointAt(0), l.pointAt(l.L)]).filter((pp) => Math.hypot(pp.x - HUB.x, pp.z - HUB.z) < 260).map((pp) => Math.atan2(pp.z - HUB.z, pp.x - HUB.x))];
    for (let a = 0.1; a < Math.PI * 2; a += Math.PI / 10) {
      if (exits.some((e) => Math.abs(Math.atan2(Math.sin(a - e), Math.cos(a - e))) < 0.3)) continue;
      tent(HUB.x + Math.cos(a) * r, HUB.z + Math.sin(a) * r, -a);
    }
  }
  const pads = startPadSpots(L.lines, heightAt);
  for (const [x, z, yaw] of pads.tents) tent(x, z, yaw);

  // ---------------------------------------------------------------- hay bales
  const baleSpots = [];
  {
    // ring round the hub, with gaps where the paths leave
    // gaps where the mesa road leaves and towards every line start and finish
    const exits = [...L.paths.map((p) => Math.atan2(p.pts[12][1] - HUB.z, p.pts[12][0] - HUB.x)),
      ...L.lines.flatMap((l) => [l.pointAt(0), l.pointAt(l.L)]).filter((p) => Math.hypot(p.x - HUB.x, p.z - HUB.z) < 260).map((p) => Math.atan2(p.z - HUB.z, p.x - HUB.x))];
    for (let a = 0; a < Math.PI * 2; a += Math.PI / 18) {
      if (exits.some((e) => Math.abs(Math.atan2(Math.sin(a - e), Math.cos(a - e))) < 0.3)) continue;
      const r = HUB.r + 4;
      baleSpots.push([HUB.x + Math.cos(a) * r, HUB.z + Math.sin(a) * r, a + Math.PI / 2]);
    }
    baleSpots.push(...kit.lineGates(heightAt, L.lines, polePositions), ...pads.bales);   // (+ a row down each side of every start pad)
  }
  const { bales, baleMesh } = kit.hayBales(heightAt, baleSpots, rng);

  // ---------------------------------------------------------------- wooden kickers
  const ramps = kit.woodRamps(heightAt, WOOD_RAMPS);

  // ---------------------------------------------------------------- banners
  const banner = (x, z, yaw, text) => kit.banner(heightAt, x, z, yaw, text);
  banner(HUB.x, HUB.z - HUB.r + 2, Math.PI, 'RALLY PARK');

  // ---------------------------------------------------------------- views
  const spawn = L.spawn;
  const viewpoints = [];
  const lines = L.lines.map((l) => lineInfo(l, heightAt));

  return {
    name: 'Green Field', group, heightAt, heights, N, size: SIZE,
    spawn, viewpoints, ramps, trees, rocks, bales, baleMesh, lines, boxes, update: kit.update,
    menuOrbit: { radius: 640, height: 190, target: [0, 0, 0] },
    thumbView: { pos: [-330, 170, 330], look: [60, 0, -120] },
    dirtAt: (x, z) => { const k = gridIndex(x, z); return k < 0 ? 0 : dirt[k]; },
  };
}

// ---------------------------------------------------------------- materials & props
function makeTerrainMaterial() {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.97, metalness: 0 });
  const tGrass = TX.grassTexture(), tDirt = TX.dirtTexture(), tRock = TX.rockTexture();
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.tGrass = { value: tGrass };
    shader.uniforms.tDirt = { value: tDirt };
    shader.uniforms.tRock = { value: tRock };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 splat;\nvarying vec3 vSplat;\nvarying vec2 vXZ;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSplat = splat;\nvXZ = (modelMatrix * vec4(position, 1.0)).xz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D tGrass, tDirt, tRock;\nvarying vec3 vSplat;\nvarying vec2 vXZ;')
      .replace('#include <map_fragment>', `
        vec3 g1 = texture2D(tGrass, vXZ * 0.22).rgb;
        vec3 g2 = texture2D(tGrass, vXZ * 0.031 + 0.37).rgb;
        vec3 grass = mix(g1, g2, 0.4);
        grass *= mix(vec3(0.92, 1.0, 0.9), vec3(1.25, 1.08, 0.7), vSplat.z);
        vec3 d1 = texture2D(tDirt, vXZ * 0.2).rgb;
        vec3 d2 = texture2D(tDirt, vXZ * 0.043 + 0.5).rgb;
        vec3 dirtC = mix(d1, d2, 0.35);
        vec3 rockC = mix(texture2D(tRock, vXZ * 0.09).rgb, texture2D(tRock, vXZ * 0.021).rgb, 0.4);
        float wd = smoothstep(0.35, 0.65, vSplat.x + (d1.r - g1.g) * 0.8);
        vec3 col = mix(grass, dirtC, wd);
        col = mix(col, rockC, smoothstep(0.3, 0.7, vSplat.y));
        diffuseColor.rgb *= col;
      `);
  };
  return mat;
}

export function makePine(far = false) {
  const rng = makeRng(41);
  const parts = [colorGeo(new THREE.CylinderGeometry(0.22, 0.34, 3.2, far ? 4 : 7).translate(0, 1.6, 0), 0x4a3423, rng)];
  const tiers = far ? [[2.8, 5.4, 5.0], [1.8, 5.2, 8.4]] : [[2.9, 4.2, 4.2], [2.3, 3.8, 6.6], [1.6, 3.4, 8.8], [0.9, 2.6, 10.6]];
  tiers.forEach(([r, h, y], i) => parts.push(colorGeo(new THREE.ConeGeometry(r, h, far ? 6 : 9, 1).translate(0, y, 0), i % 2 ? 0x2f5a2c : 0x29502a, rng, far ? 0 : 0.35)));
  return mergeGeometries(parts);
}

export function makeBroadleaf(far = false) {
  const rng = makeRng(42);
  const parts = [colorGeo(new THREE.CylinderGeometry(0.25, 0.4, 4.4, far ? 4 : 7).translate(0, 2.2, 0), 0x51392a, rng)];
  const blobs = [[2.8, 0, 6.0, 0, 0x4f7a32], [2.1, 1.6, 5.2, 0.6, 0x5a8638], [2.0, -1.3, 5.4, -0.9, 0x46712d], [1.8, 0.2, 7.6, -0.4, 0x5d8a3a]];
  for (const [r, x, y, z, col] of far ? [[3.3, 0, 6.2, 0, 0x4f7a32]] : blobs)
    parts.push(colorGeo(new THREE.IcosahedronGeometry(r, far ? 0 : 1).translate(x, y, z), col, rng, far ? 0 : 0.5));
  return mergeGeometries(parts);
}


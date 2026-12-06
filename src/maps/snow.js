// Map 3: Snow Mountain. Shapes live in snowLayout.js; this file builds the snow, ice,
// snowy pines, ski lift and lodge. The frozen lake is slippery (see gripAt).

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { fbm, smoothstep, makeRng } from '../noise.js';
import * as TX from '../textures.js';
import { generate, SIZE, HALF, N, TILE, SCALE, LODGE, LAKE, LIFT, SUMMIT } from './snowLayout.js';
import { createMapKit, colorGeo, makeRockGeo, bermFlags, makeTent, startPadSpots } from './common.js';
import { polePositions, lineInfo } from './lines.js';

const superR = (x, z) => Math.cbrt(Math.abs(x) ** 3 + Math.abs(z) ** 3);

export const SNOW_ENV = {
  fog: 0xdde7f2, sky: { turbidity: 1.6, rayleigh: 1.6 }, hemiSky: 0xeaf3ff, hemiGround: 0x8f9bb0,
  ground: 0xe4ebf4, dust: 0xf6f9ff, sunElevation: 32, fogScale: 1.35,
};

export function buildSnowMountain({ quality = 'high' } = {}) {
  const low = quality === 'low';
  const L = generate();
  const { heights, track, ice, heightAt, gridIndex } = L;
  const rng = makeRng(91);
  const group = new THREE.Group();
  const kit = createMapKit({ group, heights, N, size: SIZE, low, tile: TILE });
  const { slopeXZ, instanceByTile } = kit;

  // ---------------------------------------------------------------- terrain
  kit.buildTerrain(makeSnowMaterial(), (x, z, k, slope, out) => {
    out[0] = track[k];
    out[1] = ice[k];
    out[2] = slope + smoothstep(700 * SCALE, 800 * SCALE, superR(x, z)) * 0.2;       // steep = bare rock (worked out per pixel)
  });

  const clear = (x, z, slopeMax = 0.42) => {
    const k = gridIndex(x, z);
    if (k < 0 || track[k] > 0.05 || ice[k] > 0.05 || L.isReserved(x, z) || L.inCrevasse(x, z)) return false;
    return slopeXZ(x, z) < slopeMax;
  };

  // ---------------------------------------------------------------- snowy pines
  const trees = [];
  {
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.9 });
    const list = [];
    const want = low ? 2300 : 4500;
    for (let n = 0, tries = 0; n < want && tries < 160000; tries++) {
      const x = (rng() - 0.5) * SIZE * 0.98, z = (rng() - 0.5) * SIZE * 0.98;
      if (!clear(x, z)) continue;
      const up = smoothstep(470, -700, z);                              // 0 valley .. 1 summit
      const forest = 0.55 + 0.45 * (1 - smoothstep(60, 200, Math.abs(z - 80)));   // thickest on the lower shelf
      const rs = superR(x, z) / SCALE, edge = smoothstep(620, 720, rs) * (1 - smoothstep(740, 800, rs));
      const dens = Math.max(edge * 0.8, (1 - smoothstep(0.45, 0.85, up)) * 0.55 * forest) * (0.4 + 0.6 * (fbm(x * 0.015, z * 0.015, 2, 92) * 0.5 + 0.5));
      if (rng() > dens) continue;
      const s = 0.8 + rng() * 0.7;
      list.push([x, z, s]);
      trees.push({ x, z, r: 0.45 * s });
      n++;
    }
    const q = new THREE.Quaternion(), upV = new THREE.Vector3(0, 1, 0), p = new THREE.Vector3(), sc = new THREE.Vector3();
    instanceByTile(makeSnowPine(), mat, list, ([x, z, s], m, col) => {
      q.setFromAxisAngle(upV, rng() * Math.PI * 2);
      m.compose(p.set(x, heightAt(x, z) - 0.2, z), q, sc.set(s, s * (0.9 + rng() * 0.25), s));
      col.setHSL(0, 0, 0.85 + rng() * 0.25);
    }, { dist: low ? 700 : 1000, lod: { geo: makeSnowPine(true), dist: low ? 160 : 240 } });
  }

  // ---------------------------------------------------------------- rocks
  const rocks = [];
  {
    const geo = makeRockGeo(0x7d828c, 45);
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.95 });
    const list = [];
    for (let tries = 0; list.length < (low ? 360 : 660) && tries < 60000; tries++) {
      const x = (rng() - 0.5) * SIZE * 0.97, z = (rng() - 0.5) * SIZE * 0.97;
      const rn = superR(x, z) / SCALE;
      if (!clear(x, z, 0.9)) continue;
      if (rn < 620 && rng() > 0.08) continue;
      list.push([x, z, rn < 620 ? 0.4 + rng() * 0.9 : 1 + rng() * 3]);
    }
    const im = new THREE.InstancedMesh(geo, mat, list.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), col = new THREE.Color();
    list.forEach(([x, z, s], idx) => {
      q.setFromEuler(e.set(rng() * 0.4, rng() * 6.3, rng() * 0.4));
      m.compose(new THREE.Vector3(x, heightAt(x, z) - s * 0.3, z), q, new THREE.Vector3(s * (1 + rng() * 0.6), s * (0.6 + rng() * 0.4), s));
      im.setMatrixAt(idx, m);
      if (s > 0.7) rocks.push({ x, y: heightAt(x, z), z, r: s * 0.8 });
      col.setHSL(0.6, 0.05, 0.5 + rng() * 0.2);
      im.setColorAt(idx, col);
    });
    im.castShadow = true; im.receiveShadow = true;
    group.add(im);
  }

  // ---------------------------------------------------------------- ski lift: towers, cables, chairs
  const ramps = [];
  {
    const steel = new THREE.MeshStandardMaterial({ color: 0x5b6470, roughness: 0.5, metalness: 0.6 });
    const towerGeo = mergeGeometries([
      new THREE.CylinderGeometry(0.3, 0.4, 12, 8).translate(0, 6, 0),
      new THREE.BoxGeometry(5.2, 0.35, 0.35).translate(0, 11.8, 0),
    ]);
    const tops = [];
    const zs = [];
    for (let z = LIFT.z0; z >= LIFT.z1; z -= 70) zs.push(z);
    if (zs.at(-1) !== LIFT.z1) zs.push(LIFT.z1);
    for (const z of zs) {
      if (L.inCrevasse(LIFT.x, z)) continue;
      const y = heightAt(LIFT.x, z);
      const t = new THREE.Mesh(towerGeo, steel);
      t.position.set(LIFT.x, y, z);
      t.castShadow = true;
      group.add(t);
      trees.push({ x: LIFT.x, z, r: 0.45 });
      tops.push(new THREE.Vector3(LIFT.x, y + 11.6, z));
    }
    // two cables, and a chair every so often hanging off them
    const cableMat = new THREE.LineBasicMaterial({ color: 0x2a2e34 });
    const chairGeo = mergeGeometries([
      new THREE.BoxGeometry(0.06, 2.4, 0.06).translate(0, -1.2, 0),
      new THREE.BoxGeometry(1.6, 0.12, 0.7).translate(0, -2.4, 0),
      new THREE.BoxGeometry(1.6, 0.7, 0.1).translate(0, -2.05, 0.32),
    ]);
    const chairs = [];
    for (const side of [-2.4, 2.4]) {
      const pts = tops.map((v) => new THREE.Vector3(v.x + side, v.y, v.z));
      group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), cableMat));
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1], len = a.distanceTo(b);
        for (let u = 12; u < len - 6; u += 26) chairs.push(new THREE.Vector3().lerpVectors(a, b, u / len));
      }
    }
    const im = new THREE.InstancedMesh(chairGeo, new THREE.MeshStandardMaterial({ color: 0x2f6fd0, roughness: 0.6 }), chairs.length);
    const m = new THREE.Matrix4();
    chairs.forEach((c, i) => { m.makeTranslation(c.x, c.y, c.z); im.setMatrixAt(i, m); });
    im.castShadow = true;
    group.add(im);
    // lift stations at both ends
    const stMat = new THREE.MeshStandardMaterial({ color: 0x9aa3ad, roughness: 0.7 });
    for (const z of [LIFT.z0 + 14, LIFT.z1 - 8]) {
      const y = heightAt(LIFT.x, z);
      const st = new THREE.Mesh(new THREE.BoxGeometry(9, 5, 8), stMat);
      st.position.set(LIFT.x, y + 2.3, z);
      st.castShadow = st.receiveShadow = true;
      group.add(st);
      const geo = new THREE.BoxGeometry(9, 5, 8).translate(LIFT.x, y + 2.3, z);
      ramps.push({ geometry: geo, position: new THREE.Vector3(), rotationY: 0 });
    }
  }

  // ---------------------------------------------------------------- lodge + cabins
  {
    const wood = TX.woodTexture();
    wood.repeat.set(0.25, 0.25);
    const wallMat = new THREE.MeshStandardMaterial({ map: wood, color: 0xb98b62, roughness: 0.85 });
    const roofMat = new THREE.MeshStandardMaterial({ color: 0xf2f6fb, roughness: 0.8 });
    const winMat = new THREE.MeshStandardMaterial({ color: 0xffd27a, emissive: 0xffb347, emissiveIntensity: 0.6 });
    const cabin = (x, z, w, d, h, yaw) => {
      const y = Math.min(heightAt(x - w / 2, z - d / 2), heightAt(x + w / 2, z + d / 2), heightAt(x, z)) - 0.3;
      const g = new THREE.Group();
      const walls = new THREE.Mesh(new THREE.BoxGeometry(w, h, d).translate(0, h / 2, 0), wallMat);
      const shape = new THREE.Shape([new THREE.Vector2(-w / 2 - 0.8, 0), new THREE.Vector2(w / 2 + 0.8, 0), new THREE.Vector2(0, h * 0.7)]);
      const roof = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: d + 1.6, bevelEnabled: false }).translate(0, h, -d / 2 - 0.8), roofMat);
      g.add(walls, roof);
      for (let i = -1; i <= 1; i++) {
        const win = new THREE.Mesh(new THREE.PlaneGeometry(w * 0.16, h * 0.3), winMat);
        win.position.set(i * w * 0.3, h * 0.5, d / 2 + 0.02);
        g.add(win);
      }
      g.position.set(x, y, z); g.rotation.y = yaw;
      g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
      group.add(g);
      ramps.push({ geometry: new THREE.BoxGeometry(w, h + h * 0.5, d).translate(0, (h * 1.5) / 2, 0), position: g.position.clone(), rotationY: yaw });
    };
    cabin(LODGE.x + 48, LODGE.z + 26, 22, 12, 7, Math.PI);
    cabin(LODGE.x + 10, LODGE.z + 48, 9, 8, 5, Math.PI + 0.2);
    cabin(LODGE.x - 26, LODGE.z + 40, 8, 7, 4.5, Math.PI - 0.3);
  }

  // ---------------------------------------------------------------- berm flags, tents at the start pads
  bermFlags(kit, heightAt, L.lines, low);
  const boxes = [], tent = makeTent(group, heightAt, boxes), pads = startPadSpots(L.lines, heightAt);
  for (const [x, z, yaw] of pads.tents) tent(x, z, yaw);

  // ---------------------------------------------------------------- gates, poles, banner
  const gateBales = kit.lineGates(heightAt, L.lines, polePositions);
  kit.banner(heightAt, LODGE.x, LODGE.z - LODGE.r + 2, Math.PI, 'RALLY PARK');
  const { bales, baleMesh } = kit.hayBales(heightAt, [...gateBales, ...pads.bales], rng);

  const lines = L.lines.map((l) => lineInfo(l, heightAt));
  return {
    name: 'Snow Mountain', env: SNOW_ENV, group, heightAt, heights, N, size: SIZE,
    spawn: L.spawn, viewpoints: [], ramps, trees, rocks, bales, baleMesh, lines, boxes, update: kit.update,
    menuOrbit: { radius: 900, height: 380, target: [0, 60, -150] },
    thumbView: { pos: [380, 190, 330], look: [-80, 70, -420] },
    // the frozen lake (and the ice in the crevasse) is slippery
    gripAt: (x, z) => { const k = gridIndex(x, z); return k < 0 ? 1 : 1 - ice[k] * 0.68; },
    dirtAt: (x, z) => { const k = gridIndex(x, z); return k < 0 ? 0 : 0.7 - ice[k] * 0.55; },
  };
}

// ---------------------------------------------------------------- materials & props
function makeSnowMaterial() {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0 });
  const tSnow = TX.snowTexture(), tDirt = TX.dirtTexture(), tRock = TX.rockTexture();
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.tSnow = { value: tSnow };
    shader.uniforms.tDirt = { value: tDirt };
    shader.uniforms.tRock = { value: tRock };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 splat;\nvarying vec3 vSplat;\nvarying vec3 vW;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSplat = splat;\nvW = (modelMatrix * vec4(position, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D tSnow, tDirt, tRock;\nvarying vec3 vSplat;\nvarying vec3 vW;')
      .replace('#include <map_fragment>', `
        vec2 xz = vW.xz;
        vec3 s1 = texture2D(tSnow, xz * 0.14).rgb;
        vec3 snow = mix(s1, texture2D(tSnow, xz * 0.023 + 0.4).rgb, 0.45);
        float d = dot(texture2D(tDirt, xz * 0.22).rgb, vec3(0.333));
        vec3 packed = snow * vec3(0.74, 0.79, 0.88) * (0.86 + d * 0.28);
        float g = dot(mix(texture2D(tRock, xz * 0.07 + vW.y * 0.04).rgb, texture2D(tRock, vW.xy * 0.05).rgb, 0.5), vec3(0.333));
        vec3 rockC = vec3(0.47, 0.49, 0.53) * (0.6 + g * 0.8);
        float cr = texture2D(tRock, xz * 0.05).r;
        vec3 iceC = vec3(0.58, 0.76, 0.9) * (0.82 + cr * 0.3) + smoothstep(0.62, 0.7, texture2D(tRock, xz * 0.11).g) * 0.18;
        vec3 col = mix(snow, packed, smoothstep(0.35, 0.65, vSplat.x + (d - 0.5) * 0.5));
        float rockAmt = smoothstep(0.34, 0.5, vSplat.z + (g - 0.5) * 0.15);
        col = mix(col, rockC, rockAmt);
        float iceAmt = smoothstep(0.4, 0.6, vSplat.y);
        col = mix(col, iceC, iceAmt);
        diffuseColor.rgb *= col;
      `)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.22, iceAmt);');
  };
  return mat;
}

function makeSnowPine(far = false) {
  const rng = makeRng(71);
  const seg = far ? 6 : 9;
  const parts = [colorGeo(new THREE.CylinderGeometry(0.22, 0.34, 3, far ? 4 : 7).translate(0, 1.5, 0), 0x4a3423, rng)];
  const tiers = far ? [[2.8, 5.4, 4.8], [1.8, 5, 8.2]] : [[3, 4.2, 4.1], [2.4, 3.8, 6.4], [1.7, 3.4, 8.6], [1, 2.6, 10.4]];
  for (const [r, h, y] of tiers) {
    parts.push(colorGeo(new THREE.ConeGeometry(r, h, seg, 1).translate(0, y, 0), 0x2c4a32, rng, far ? 0 : 0.3));
    // snow sitting on each tier
    parts.push(colorGeo(new THREE.ConeGeometry(r * 0.78, h * 0.55, seg, 1).translate(0, y + h * 0.3, 0), 0xf3f7fc, rng, far ? 0 : 0.25));
  }
  return mergeGeometries(parts);
}

// Live traffic on the freeway map: the game's own car models driving up and down the avenues.
//
// Every car's position comes from the clock (the server clock when online), so everyone in the
// lobby sees the same traffic at the same moment without sending anything. Each lane moves in
// stop-and-go waves; cars loop round by driving into a tunnel at one end of town and out of the
// tunnel at the other.
//
// The few cars nearest you are solid. Hit one and it gets knocked about (a physics body of its
// own, just on your screen) and then goes back to its lane. It doesn't count as a crash.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { restWheels } from './ui/garage.js';

const SPACING = 75;           // metres between cars in a lane (low quality: wider)
const SOLID = 10;             // how many of the nearest cars are solid
const SOLID_RANGE = 90;       // ... and only within this distance
const DRAW_RANGE = 950;       // further than this they aren't drawn (it's all fog out there)
const LITE_RANGE = 320;       // beyond this a car is just a coloured box (a few pixels anyway)
const FULL = 5;               // the nearest few get the full-detail model (the rest a light version)
const FULL_RANGE = 90;
const WAVE = 38;              // seconds per stop-and-go wave
const KNOCK_TIME = 9;         // seconds a knocked car stays knocked

const hash = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };

export class Traffic {
  constructor({ scene, RAPIER, world, lanes, vehicles, envMap, now, heightAt, quality = 'high' }) {
    Object.assign(this, { RAPIER, world, now, heightAt });
    const spacing = quality === 'low' ? SPACING * 1.5 : SPACING;
    // the models: one merged mesh per material per model, instanced for every car using it
    this.models = vehicles.map((def) => modelOf(def, envMap));
    this.lanes = lanes.map((ln, i) => ({ ...ln, len: Math.abs(ln.z1 - ln.z0), v: 8.5 + hash(i + 1) * 3.5, phase: hash(i * 3 + 7) * Math.PI * 2 }));
    this.cars = [];
    this.lanes.forEach((ln, li) => {
      const n = Math.max(2, Math.floor(ln.len / spacing));
      for (let k = 0; k < n; k++) {
        const model = Math.floor(hash(li * 17 + k * 5 + 3) * vehicles.length);
        this.cars.push({ ln, off: (k + hash(li * 31 + k) * 0.4) * ln.len / n, model, pos: new THREE.Vector3(), yaw: 0, body: null, knock: null });
      }
    });
    for (const m of this.models) m.count = 0;
    for (const c of this.cars) c.slot = this.models[c.model].count++;
    this.group = new THREE.Group();
    const inst = (geo, mat, n) => {
      const im = new THREE.InstancedMesh(geo, mat, Math.max(1, n));
      im.count = 0; im.visible = false;
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.castShadow = true; im.receiveShadow = true;
      im.frustumCulled = false;
      this.group.add(im);
      return im;
    };
    const liteMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.25, envMap, envMapIntensity: 0.8 });
    for (const m of this.models) {
      m.full = m.parts.map(({ geo, mat }) => inst(geo, mat, FULL));
      m.lite = inst(m.liteGeo, liteMat, m.count);
    }
    // far away: one box per car, all in one mesh
    this.far = inst(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ roughness: 0.5 }), this.cars.length);
    this.far.castShadow = false;
    this.far.setColorAt(0, new THREE.Color(1, 1, 1));     // (makes the per-car colour buffer up front)
    this._v = new THREE.Vector3();
    scene.add(this.group);
    // a pool of physics bodies for the cars nearest you
    this.pool = [];
    for (let i = 0; i < SOLID; i++) this.pool.push({ body: null, col: null, car: null, model: -1 });
    this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion(); this._s = new THREE.Vector3(1, 1, 1); this._zero = new THREE.Matrix4().makeScale(0, 0, 0);
    this._up = new THREE.Vector3(0, 1, 0);
  }

  // where every car is at clock time t (seconds)
  place(t) {
    for (const c of this.cars) {
      if (c.knock) continue;
      const ln = c.ln, w = (Math.PI * 2) / WAVE;
      // distance driven: speed swings between 0 and twice the lane's speed (stop, go, stop...)
      const d = ln.v * (t - Math.sin(w * t + ln.phase) / w);
      const u = ((d + c.off) % ln.len + ln.len) % ln.len;
      const z = ln.dir > 0 ? ln.z0 + u : ln.z1 - u;
      c.pos.set(ln.x, Math.min(1, this.heightAt(ln.x, z)) + this.models[c.model].lift, z);    // (inside the tunnel it stays at road level)
      c.yaw = ln.dir > 0 ? 0 : Math.PI;
    }
  }

  clock() { return this.now() / 1000; }

  // before each physics step: move the solid cars, notice when you've hit one
  step(dt, player) {
    const t = this.clock();
    this.place(t);
    const pp = player.body.translation();
    // the nearest cars get the bodies
    const near = this.cars.filter((c) => !c.knock && Math.abs(c.pos.x - pp.x) < SOLID_RANGE && Math.abs(c.pos.z - pp.z) < SOLID_RANGE)
      .sort((a, b) => dist2(a.pos, pp) - dist2(b.pos, pp)).slice(0, SOLID);
    for (const s of this.pool) if (s.car && !s.car.knock && !near.includes(s.car)) { s.car.body = null; s.car = null; this.park(s); }
    for (const c of near) {
      if (c.body) continue;
      const s = this.pool.find((x) => !x.car);
      if (!s) break;
      this.attach(s, c);
    }
    for (const s of this.pool) {
      if (!s.car || s.car.knock) continue;
      const c = s.car;
      this._q.setFromAxisAngle(this._up, c.yaw);
      s.body.setNextKinematicTranslation({ x: c.pos.x, y: c.pos.y, z: c.pos.z });
      s.body.setNextKinematicRotation({ x: this._q.x, y: this._q.y, z: this._q.z, w: this._q.w });
      // touched (or about to)? then it's knocked loose, before the two can get tangled up
      const m = this.models[c.model], ph = player.spec?.half ?? { x: 1, z: 2 };
      let hit = Math.abs(pp.x - c.pos.x) < m.half.x + Math.max(ph.x, ph.z * 0.6) + 0.15 && Math.abs(pp.z - c.pos.z) < m.half.z + ph.z + 0.25 && Math.abs(pp.y - c.pos.y) < 2.5;
      for (let i = 0; !hit && i < player.body.numColliders(); i++) this.world.contactPair(player.body.collider(i), s.col, () => { hit = true; });
      if (hit) this.knock(s, c, t, player);
    }
    // knocked cars: after a while they go back to their lane
    for (const s of this.pool) {
      const c = s.car;
      if (!c?.knock) continue;
      const k = c.knock;
      k.t += dt;
      const p = s.body.translation();
      if (k.t > KNOCK_TIME || p.y < -30) { c.knock = null; c.body = null; s.car = null; this.park(s); }
    }
  }

  attach(s, c) {
    const R = this.RAPIER, m = this.models[c.model];
    if (s.model !== c.model) {
      if (s.body) this.world.removeRigidBody(s.body);
      s.body = this.world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(c.pos.x, c.pos.y, c.pos.z));
      s.col = this.world.createCollider(R.ColliderDesc.cuboid(m.half.x, m.half.y, m.half.z).setTranslation(0, m.centreY, 0)
        .setDensity(m.density).setFriction(0.6).setRestitution(0.1), s.body);
      s.model = c.model;
    } else {
      s.body.setBodyType(R.RigidBodyType.KinematicPositionBased, true);
      s.body.setTranslation({ x: c.pos.x, y: c.pos.y, z: c.pos.z }, true);
    }
    this._q.setFromAxisAngle(this._up, c.yaw);
    s.body.setRotation({ x: this._q.x, y: this._q.y, z: this._q.z, w: this._q.w }, true);
    s.car = c; c.body = s.body;
  }

  park(s) {
    if (!s.body) return;
    s.body.setBodyType(this.RAPIER.RigidBodyType.KinematicPositionBased, true);
    s.body.setTranslation({ x: 0, y: -500, z: 0 }, true);
  }

  knock(s, c, t, player) {
    const ln = c.ln, w = (Math.PI * 2) / WAVE, speed = ln.v * (1 - Math.cos(w * t + ln.phase));
    // shoved away from you: as hard as you hit it, plus its own speed
    const pp = player.body.translation(), pv = player.body.linvel();
    let dx = c.pos.x - pp.x, dz = c.pos.z - pp.z;
    const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
    const rel = Math.max(0, (pv.x * dx + pv.z * dz) - speed * ln.dir * dz);
    const push = 2 + rel * 0.7;
    s.body.setBodyType(this.RAPIER.RigidBodyType.Dynamic, true);
    s.body.setLinvel({ x: dx * push, y: Math.min(4, rel * 0.12), z: speed * ln.dir + dz * push }, true);
    s.body.setAngvel({ x: 0, y: (Math.random() - 0.5) * rel * 0.15, z: 0 }, true);
    s.body.setLinearDamping(0.4); s.body.setAngularDamping(0.6);
    c.knock = { t: 0 };
  }

  // every frame: draw the cars where they are. The nearest few in full detail, the rest light.
  render(cam) {
    this.place(this.clock());
    const m = this._m;
    for (const mod of this.models) { mod.nFull = 0; mod.nLite = 0; }
    let nFar = 0;
    const near = [];
    for (const c of this.cars) {
      if (c.knock && c.body) { const p = c.body.translation(); c.pos.set(p.x, p.y, p.z); }
      c.d2 = (c.pos.x - cam.x) ** 2 + (c.pos.z - cam.z) ** 2;
      c.full = false;
      if (c.d2 < FULL_RANGE * FULL_RANGE) near.push(c);
    }
    near.sort((a, b) => a.d2 - b.d2);
    for (let i = 0; i < Math.min(FULL, near.length); i++) near[i].full = true;
    for (const c of this.cars) {
      if (c.d2 > DRAW_RANGE * DRAW_RANGE) continue;
      const mod = this.models[c.model];
      if (c.knock && c.body) { const r = c.body.rotation(); this._q.set(r.x, r.y, r.z, r.w); }
      else this._q.setFromAxisAngle(this._up, c.yaw);
      m.compose(c.pos, this._q, this._s);
      if (c.full) { for (const im of mod.full) im.setMatrixAt(mod.nFull, m); mod.nFull++; }
      else if (c.d2 < LITE_RANGE * LITE_RANGE) mod.lite.setMatrixAt(mod.nLite++, m);
      else {
        this._v.copy(mod.boxCentre).applyQuaternion(this._q).add(c.pos);
        this.far.setMatrixAt(nFar, m.compose(this._v, this._q, mod.boxSize));
        this.far.setColorAt(nFar++, mod.boxColor);
      }
    }
    this.far.count = nFar; this.far.visible = nFar > 0; this.far.instanceMatrix.needsUpdate = true;
    if (this.far.instanceColor) this.far.instanceColor.needsUpdate = true;
    for (const mod of this.models) {
      for (const im of mod.full) { im.count = mod.nFull; im.visible = mod.nFull > 0; im.instanceMatrix.needsUpdate = true; }
      mod.lite.count = mod.nLite; mod.lite.visible = mod.nLite > 0; mod.lite.instanceMatrix.needsUpdate = true;
    }
  }
}

const dist2 = (a, b) => (a.x - b.x) ** 2 + (a.z - b.z) ** 2;

// one car model as a few merged meshes (one per material), wheels set at rest
function modelOf(def, envMap) {
  const vis = def.build(def.spec, undefined, envMap);
  const sag = restWheels(vis, def.spec);
  const w = def.spec.wheels;
  vis.root.position.set(0, 0, 0);
  vis.root.updateMatrixWorld(true);
  const groups = new Map(), lite = [];
  const wheelMeshes = new Set();
  for (const wh of vis.wheels || []) wh.steer.traverse((o) => wheelMeshes.add(o));
  // every mesh, split by material: a mesh with several materials (car bodies: paint, glass, trim)
  // becomes one piece per material. (Skipping those used to leave cars with no bodywork.)
  vis.root.traverse((o) => {
    if (!o.isMesh || !o.visible || o.isInstancedMesh) return;
    let g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
    g.applyMatrix4(o.matrixWorld);
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const total = g.attributes.position.count;
    const pieces = Array.isArray(o.material) && g.groups.length ? g.groups : [{ start: 0, count: total, materialIndex: 0 }];
    for (const grp of pieces) {
      const mat = mats[grp.materialIndex ?? 0];
      if (!mat || mat.visible === false) continue;
      const a0 = grp.start, n = Math.min(grp.count, total - a0);
      if (n <= 0) continue;
      const slice = (attr) => attr && new THREE.BufferAttribute(attr.array.slice(a0 * attr.itemSize, (a0 + n) * attr.itemSize), attr.itemSize);
      if (!g.attributes.normal) g.computeVertexNormals();
      const keep = new THREE.BufferGeometry();
      keep.setAttribute('position', slice(g.attributes.position));
      keep.setAttribute('normal', slice(g.attributes.normal));
      keep.setAttribute('uv', slice(g.attributes.uv) ?? new THREE.BufferAttribute(new Float32Array(n * 2), 2));
      if (mat.vertexColors) keep.setAttribute('color', g.attributes.color?.itemSize === 3 ? slice(g.attributes.color) : new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3));
      const key = mat.uuid;
      if (!groups.has(key)) groups.set(key, { mat, geos: [] });
      groups.get(key).geos.push(keep);
      // light version: plain colours, no decals, simple wheels (added below)
      if (wheelMeshes.has(o) || mat.map || !mat.color) continue;
      const col = mat.color.clone();
      if (mat.transparent) col.multiplyScalar(0.25);
      const lg = new THREE.BufferGeometry();
      lg.setAttribute('position', keep.attributes.position);
      lg.setAttribute('normal', keep.attributes.normal);
      lg.setAttribute('uv', keep.attributes.uv);
      const ca = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { ca[i * 3] = col.r; ca[i * 3 + 1] = col.g; ca[i * 3 + 2] = col.b; }
      lg.setAttribute('color', new THREE.BufferAttribute(ca, 3));
      lite.push(lg);
    }
  });
  for (const wh of vis.liteWheels === false ? [] : vis.wheels || []) {
    const p = new THREE.Vector3();
    wh.steer.getWorldPosition(p);
    const r = Math.abs(wh.steer.position.z - w.zFront) < 0.01 ? w.radius : (w.radiusRear ?? w.radius);
    const g = new THREE.CylinderGeometry(r, r, r * 0.7, 12).rotateZ(Math.PI / 2).translate(p.x, p.y, p.z).toNonIndexed();
    const n = g.attributes.position.count, ca = new Float32Array(n * 3).fill(0.07);
    g.setAttribute('color', new THREE.BufferAttribute(ca, 3));
    lite.push(g);
  }
  const parts = [...groups.values()].map(({ mat, geos }) => ({ mat, geo: mergeGeometries(geos) })).filter((p) => p.geo);
  const box = new THREE.Box3().setFromObject(vis.root);
  const size = box.getSize(new THREE.Vector3()), centre = box.getCenter(new THREE.Vector3());
  // far-away stand-in: a box the size of the car, in its main paint colour (the biggest bright part)
  let boxColor = new THREE.Color(0x777777), most = 0;
  for (const { mat, geo } of parts) {
    const n = geo.attributes.position.count, c = mat.color;
    if (c && !mat.map && !mat.transparent && c.r + c.g + c.b > 0.45 && n > most) { most = n; boxColor = c.clone(); }
  }
  // body origin height above the road with the wheels at rest
  const lift = w.rest - sag + w.radius;
  const half = { x: Math.max(0.5, size.x / 2 - 0.05), y: Math.max(0.4, size.y / 2 - 0.05), z: Math.max(0.8, size.z / 2 - 0.05) };
  return { parts, liteGeo: mergeGeometries(lite), lift, half, centreY: centre.y, boxSize: size.clone().multiply(new THREE.Vector3(0.9, 0.75, 0.95)), boxCentre: centre.clone(), boxColor, density: 900 / (8 * half.x * half.y * half.z), count: 0 };
}

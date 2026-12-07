// Multiplayer: other players' cars, their nametags, and sending our own car.
//
// Each player drives their own car on their own computer and sends where it is 10 times a
// second. Other cars are drawn smoothly between updates (we predict ahead with their speed),
// and each one is a solid "kinematic" body, so you crash into them. You can't shove them
// though: their owner's physics decides where they go.

import * as THREE from 'three';
import { MAX_PLAYERS } from './config.js';
import { pickTransport } from './transport.js';

const SEND_MOVING = 0.1, SEND_IDLE = 0.5;       // seconds between updates
const STALE = 12, GONE = 45;                     // hide / remove a player who stops updating (s)
const r = (v, d = 100) => Math.round(v * d) / d;

export class Multiplayer {
  constructor({ scene, RAPIER, world, vehicles, envMap, camera, params }) {
    Object.assign(this, { scene, RAPIER, world, vehicles, envMap, camera });
    this.t = pickTransport(params);
    this.status = this.t ? 'idle' : 'off';
    this.remotes = new Map();
    this.lobby = null;
    this.sendT = 0;
    this.tagsEl = document.getElementById('tags');
    this.toastEl = document.getElementById('toast');
    this.onChange = () => {};
    if (!this.t) return;
    this.t.onPlayer = (pid, info) => this.playerInfo(pid, info);
    this.t.onState = (pid, s) => this.playerState(pid, s);
    this.t.onLeave = (pid) => this.remove(pid, true);
    this.t.onRace = (r) => this.onRace(r);
    this.t.onSay = (pid, m) => { const p = this.remotes.get(pid); if (p) this.toast(`🎉 ${p.info.name} ${m}`); };
    this.onRace = () => {};
  }

  get joined() { return this.status === 'online'; }
  get count() { let n = 1; for (const p of this.remotes.values()) if (p.seen && !p.stale) n++; return n; }

  statusText() {
    if (this.status === 'off') return 'Single player';
    if (this.status === 'connecting') return 'Connecting…';
    if (this.status === 'error') return 'Offline: couldn’t connect';
    if (this.status === 'online') return `Lobby ${this.lobby.n} · ${this.count}/${MAX_PLAYERS} online`;
    return '';
  }

  async join(mapId, me) {
    if (!this.t || this.status === 'online' || this.status === 'connecting') return;
    this.status = 'connecting'; this.onChange();
    try {
      this.lobby = await this.t.join(mapId, me);
      this.status = 'online';
    } catch (e) {
      console.warn('multiplayer:', e);
      this.status = 'error';
    }
    this.onChange();
  }

  leave() {
    if (!this.t || this.status !== 'online') return;
    this.t.leave();
    for (const pid of [...this.remotes.keys()]) this.remove(pid, false);
    this.status = 'idle'; this.lobby = null;
    this.onChange();
  }

  updateMe(me) { if (this.joined) this.t.update(me); }
  say(text) { if (this.joined) this.t.say(text); }

  // ---------------------------------------------------------------- incoming
  playerInfo(pid, info) {
    let p = this.remotes.get(pid);
    if (!p) p = this.create(pid, info);
    const changedCar = p.info.car !== info.car;
    p.info = { ...info, name: String(info.name || 'Player').slice(0, 16) };
    p.tag.textContent = p.info.name;
    if (changedCar) this.buildCar(p);
    if (!p.announced && p.info.name !== '…') { p.announced = true; this.toast(`${p.info.name} joined`); }
  }

  playerState(pid, s) {
    let p = this.remotes.get(pid);
    if (!p) p = this.create(pid, { name: '…', car: 'rally' });
    const a = String(s).split(',').map(Number);
    if (a.length < 17 || a.some((v) => !Number.isFinite(v))) return;
    // only values a real car can have: anything else is junk or a cheat, so it's ignored or clipped
    if (Math.abs(a[0]) > 3000 || Math.abs(a[2]) > 3000 || a[1] < -200 || a[1] > 2000) return;
    if (Math.hypot(a[3], a[4], a[5], a[6]) < 0.5) return;
    const T = p.target, now = performance.now() / 1000;
    _q.set(a[3], a[4], a[5], a[6]).normalize();
    // spinning faster than any flip for a while (a "spinbot"): show the car upright for a few seconds instead
    if (p.seen && !p.stale) {
      const gap = Math.max(0.05, now - p.recvT), rate = T.quat.angleTo(_q) / gap;
      p.spinT = rate > 12.5 ? (p.spinT ?? 0) + gap : Math.max(0, (p.spinT ?? 0) - gap * 0.5);   // (real flips and rolls peak about 11 rad/s)
      if (p.spinT > 0.4) p.spoofUntil = now + 3;
    }
    T.pos.set(a[0], a[1], a[2]); T.quat.copy(_q);
    T.vel.set(clip(a[7], 120), clip(a[8], 120), clip(a[9], 120)); T.wy = clip(a[10], 12); T.steer = clip(a[11], 1);
    T.wheelY = [a[12], a[13], a[14], a[15]].map((y) => clip(y, 2)); T.air = a[16] > 0;
    const horn = a[17] > 0;
    if (horn && !p.horn && this.audio) p.horn = this.audio.makeHorn(p.info.car);
    p.hornOn = horn;
    p.recvT = performance.now() / 1000;
    if (!p.seen || p.stale) { p.pos.copy(T.pos); p.quat.copy(T.quat); p.ghost = true; p.wasSolid = false; }
    p.seen = true; p.stale = false;
    p.vis.root.visible = true;
    this.onChange();
  }

  create(pid, info) {
    const tag = document.createElement('div');
    tag.className = 'tag';
    tag.textContent = info.name;
    this.tagsEl.appendChild(tag);
    const p = {
      pid, info, tag, seen: false, stale: false, announced: false, recvT: 0, spin: 0,
      target: { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), vel: new THREE.Vector3(), wy: 0, steer: 0, wheelY: [0, 0, 0, 0], air: false },
      pos: new THREE.Vector3(), quat: new THREE.Quaternion(), vis: null, body: null,
    };
    this.remotes.set(pid, p);
    this.buildCar(p);
    return p;
  }

  buildCar(p) {
    p.horn?.dispose(); p.horn = null;          // a different car has a different horn
    if (p.vis) { this.scene.remove(p.vis.root); p.vis.root.traverse((o) => o.geometry?.dispose()); }
    if (p.body) this.world.removeRigidBody(p.body);
    const def = this.vehicles.find((v) => v.id === p.info.car) || this.vehicles[0];
    const sp = def.spec, w = sp.wheels;
    p.def = def; p.spec = sp;
    p.vis = def.build(sp, undefined, this.envMap);
    p.vis.root.visible = p.seen;
    p.vis.root.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    this.scene.add(p.vis.root);
    const xr = w.xRear ?? w.x;
    p.layout = [[w.x, w.zFront], [-w.x, w.zFront], [xr, w.zRear], [-xr, w.zRear]];
    p.radius = [w.radius, w.radius, w.radiusRear ?? w.radius, w.radiusRear ?? w.radius];
    // height for the nametag: top of the model
    const box = new THREE.Box3().setFromObject(p.vis.root);
    p.tagH = box.max.y - p.vis.root.position.y + 0.7;
    // solid body you can crash into: chassis + a box down to the wheels + the cabin
    const R = this.RAPIER, h = sp.half;
    p.body = this.world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(p.pos.x, p.pos.y, p.pos.z));
    const col = (desc) => this.world.createCollider(desc.setFriction(0.5).setRestitution(0.15), p.body);
    col(R.ColliderDesc.cuboid(h.x, h.y, h.z));
    const bottom = (w.y ?? 0) - w.rest * 0.75 - w.radius;
    const lowHalf = Math.max(0.1, (-h.y - bottom) / 2);
    col(R.ColliderDesc.cuboid(Math.max(h.x, w.x + 0.12), lowHalf, Math.max(h.z, (w.zFront - w.zRear) / 2 + w.radius * 0.8))
      .setTranslation(0, -h.y - lowHalf, (w.zFront + w.zRear) / 2));
    if (sp.cabin) col(R.ColliderDesc.cuboid(sp.cabin.x, sp.cabin.y, sp.cabin.z).setTranslation(0, sp.cabin.oy, sp.cabin.oz ?? 0));
    p.body.setEnabled(false);
    p.ghost = true; p.wasSolid = false;
  }

  remove(pid, announce) {
    const p = this.remotes.get(pid);
    if (!p) return;
    if (announce && p.announced) this.toast(`${p.info.name} left`);
    this.scene.remove(p.vis.root);
    p.vis.root.traverse((o) => o.geometry?.dispose());
    if (p.body) this.world.removeRigidBody(p.body);
    p.horn?.dispose();
    p.tag.remove();
    this.remotes.delete(pid);
    this.onChange();
  }

  // ---------------------------------------------------------------- every physics step
  // predict where each car is now from its last update + speed, and ease towards it
  // `local` = our car's position. A car that appears or teleports on top of us stays a ghost
  // (no collisions) until we're apart, otherwise the overlap would fling us into the sky.
  stepPhysics(dt, local) {
    const now = performance.now() / 1000, k = 1 - Math.exp(-dt * 12);
    const jumped = local && this.lastLocal && this.lastLocal.distanceToSquared(local) > 100;
    if (local) (this.lastLocal ??= new THREE.Vector3()).copy(local);
    for (const p of this.remotes.values()) {
      if (!p.seen) continue;
      const age = now - p.recvT;
      if (age > GONE) { this.remove(p.pid, true); continue; }
      if (age > STALE && !p.stale) { p.stale = true; p.vis.root.visible = false; p.body.setEnabled(false); this.onChange(); }
      if (p.stale) continue;
      const a = Math.min(age, 0.35), T = p.target;
      _v.copy(T.vel).multiplyScalar(a).add(T.pos);
      if (p.pos.distanceToSquared(_v) > 144) { p.pos.copy(_v); p.ghost = true; } else p.pos.lerp(_v, k);
      if (jumped || this.ghostAll) p.ghost = true;
      if (local) {
        const near = p.pos.distanceToSquared(local) < 36;
        if (p.ghost && !near) p.ghost = false;
        if (!p.wasSolid && !p.ghost) p.ghost = near;     // just became visible right on top of us
      }
      p.body.setEnabled(!p.ghost);
      p.wasSolid = !p.ghost;
      if (p.spoofUntil > now) _q.setFromAxisAngle(_up, Math.atan2(T.vel.x, T.vel.z) || 0);   // spinbot: just show it upright
      else _q.setFromAxisAngle(_up, T.wy * a).multiply(T.quat);
      // never turn faster than a real flip (so faked spins can't whirl about on your screen)
      const ang = p.quat.angleTo(_q), maxTurn = 14 * dt;
      p.quat.slerp(_q, ang > maxTurn / k ? maxTurn / ang : k);
      p.body.setNextKinematicTranslation(p.pos);
      p.body.setNextKinematicRotation(p.quat);
    }
  }

  // ---------------------------------------------------------------- every frame
  render(dt, showTags) {
    const cam = this.camera, W = innerWidth, H = innerHeight;
    for (const p of this.remotes.values()) {
      if (!p.seen || p.stale) { p.tag.style.display = 'none'; p.horn?.set(false); continue; }
      if (p.horn) p.horn.set(p.hornOn, Math.max(0, 1 - p.pos.distanceTo(cam.position) / 300) ** 1.5);
      const v = p.vis, T = p.target;
      v.root.position.copy(p.pos);
      v.root.quaternion.copy(p.quat);
      // wheels: suspension from the update, steering on the fronts, spin from speed
      _f.set(0, 0, 1).applyQuaternion(p.quat);
      const fwd = T.vel.dot(_f);
      p.spin += (fwd / p.radius[0]) * dt;
      for (let i = 0; i < 4; i++) {
        const wl = v.wheels[i];
        wl.steer.position.set(p.layout[i][0], T.wheelY[i], p.layout[i][1]);
        wl.steer.rotation.y = i < 2 ? T.steer : 0;
        wl.spin.rotation.x = p.spin * (p.radius[0] / p.radius[i]);
      }
      v.update?.({ dt, steer: T.steer, accL: 0, speed: fwd, air: T.air, throttle: 0.5, brake: 0 });
      // nametag
      _v.copy(p.pos); _v.y += p.tagH;
      const d = _v.distanceTo(cam.position);
      _v.project(cam);
      if (!showTags || _v.z > 1 || d > 260) { p.tag.style.display = 'none'; continue; }
      p.tag.style.display = '';
      p.tag.style.opacity = (1 - Math.max(0, Math.min(1, (d - 140) / 120))).toFixed(2);
      p.tag.style.transform = `translate(${((_v.x + 1) / 2 * W).toFixed(1)}px, ${((1 - _v.y) / 2 * H).toFixed(1)}px) translate(-50%, -100%)`;
    }
  }

  // ---------------------------------------------------------------- outgoing
  sendLocal(dt, s) {
    if (!this.joined) return;
    this.sendT += dt;
    const moving = Math.hypot(s.vel.x, s.vel.y, s.vel.z) > 0.3 || Math.abs(s.wy) > 0.1;
    const hornChanged = !!s.horn !== !!this.hornSent;
    if (this.sendT < (moving ? SEND_MOVING : SEND_IDLE) && !hornChanged) return;
    this.hornSent = !!s.horn;
    this.sendT = 0;
    this.t.send([
      r(s.pos.x), r(s.pos.y), r(s.pos.z), r(s.quat.x, 1e4), r(s.quat.y, 1e4), r(s.quat.z, 1e4), r(s.quat.w, 1e4),
      r(s.vel.x, 10), r(s.vel.y, 10), r(s.vel.z, 10), r(s.wy), r(s.steer), ...s.wheelY.map((y) => r(y)), s.air ? 1 : 0, s.horn ? 1 : 0,
    ].join(','));
  }

  toast(text, secs = 2.8) {
    const el = document.createElement('div');
    el.textContent = text;
    this.toastEl.appendChild(el);
    while (this.toastEl.children.length > 4) this.toastEl.firstChild.remove();     // never a wall of messages
    setTimeout(() => el.classList.add('out'), secs * 1000);
    setTimeout(() => el.remove(), secs * 1000 + 600);
  }
}

const _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _f = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);
const clip = (v, m) => Math.max(-m, Math.min(m, v));

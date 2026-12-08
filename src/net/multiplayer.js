// Multiplayer: other players' cars, their nametags, and sending our own car.
//
// Each player drives their own car on their own computer and sends where it is 10 times a
// second. Other cars are drawn smoothly between updates (we predict ahead with their speed).
// They're see-through: no collisions between players, so nobody gets launched in a race.

import { MOVE } from './moveCheck.js';
export const WATCH = { WINDOW: 1000, SPEED: 62, AIR_H: 5, AIR_T: 8000 };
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
    this.everyone = new Map();       // everyone online on every map but you: pid -> { name, car, map, lobby }
    this.blocked = new Map();        // players an admin has blocked: pid -> name (hidden, and the rules refuse their writes)
    this.pending = new Map();        // positions of players not (yet) in the lobby list
    this.raceAds = new Map();        // races being hosted anywhere (every map): host pid -> { id, name, map, lobby, line, lineName, at }
    this.hidden = new Map();         // players this game caught moving in ways no car can (pid -> { name, why }): not shown
    this.reports = new Map();        // (admins) players other games reported: pid -> { name, why: Set, n }
    this.lobby = null;
    this.sendT = 0;
    this.tagsEl = document.getElementById('tags');
    this.toastEl = document.getElementById('toast');
    this.onChange = () => {};
    if (!this.t) return;
    this.t.onPlayer = (pid, info) => this.playerInfo(pid, info);
    this.t.onState = (pid, s) => this.playerState(pid, s);
    this.t.onLeave = (pid) => { this.pending.delete(pid); this.remove(pid, true); };
    this.t.onRace = (r) => this.onRace(r);
    this.t.onPresence = (all) => this.presence(all);
    this.t.onChat = (pid, v) => this.chatIn(pid, v);
    this.t.onBlocked = (list) => this.blockList(list);
    this.t.onRaceAds = (all) => this.adsIn(all);
    this.t.onReports = (all) => this.reportsIn(all);
    this.t.onMods = (all) => { this.mods = new Set(Object.keys(all || {})); this.onChange(); };
    this.mods = new Set();           // (admins) the players they've made mods
    this.t.onSendFail = () => { this.mv.needTp = true; };     // (the database said no: next one goes as a teleport)
    this.onChat = () => {};
    this.t.onSay = (pid, m) => { const p = this.remotes.get(pid); if (p && !this.blocked.has(pid)) this.toast(`🎉 ${p.info.name} ${m}`); };
    this.onRace = () => {};
  }

  get joined() { return this.status === 'online'; }
  get count() { let n = 1; for (const p of this.remotes.values()) if (p.seen && !p.stale) n++; return n; }
  // everyone online on every map (you included); never less than your own lobby
  get total() { let n = 1; for (const [pid] of this.everyone) if (!this.remotes.has(pid) || this.remotes.get(pid).seen) n++; return Math.max(n, this.count); }

  statusText() {
    if (this.status === 'off') return 'Single player';
    if (this.status === 'connecting') return 'Connecting…';
    if (this.status === 'error') return 'Offline: couldn’t connect';
    if (this.status === 'blocked') return 'Blocked from playing online';
    if (this.status === 'online') return `Lobby ${this.lobby.n} · ${this.count}/${MAX_PLAYERS} online`;
    return '';
  }

  async join(mapId, me, lobby = null) {
    if (!this.t || this.status === 'online' || this.status === 'connecting') return;
    this.status = 'connecting'; this.onChange();
    try {
      this.mv = { k: 0, kt: -1e12, last: null, needTp: false, resets: null };
      this.lobby = await this.t.join(mapId, me, lobby);
      // your last position in this lobby (from an earlier visit): the next one must follow on from it
      const o = this.t.lastState;
      if (o && typeof o === 'object' && [o.x, o.y, o.z, o.c, o.k, o.kt].every(Number.isFinite)) Object.assign(this.mv, { k: o.k, kt: o.kt, last: { x: o.x, y: o.y, z: o.z, c: o.c } });
      this.status = 'online';
    } catch (e) {
      console.warn('multiplayer:', e);
      this.status = e?.blocked ? 'blocked' : 'error';
      if (e?.blocked) this.toast('You’ve been blocked from playing online', 6);
    }
    this.onChange();
  }

  leave() {
    if (!this.t || this.status !== 'online') return;
    this.t.leave();
    for (const pid of [...this.remotes.keys()]) this.remove(pid, false);
    this.pending.clear();
    this.status = 'idle'; this.lobby = null;
    this.onChange();
  }

  updateMe(me) { if (this.joined) this.t.update(me); }

  // races hosted on any map (from other players, so checked before use)
  adsIn(all) {
    this.raceAds.clear();
    for (const [pid, a] of Object.entries(all || {})) {
      if (pid === this.t.pid || this.blocked.has(pid) || !a || typeof a !== 'object') continue;
      const lobby = Number(a.l), at = Number(a.at);
      if (!/^(green|canyon|snow|freeway)$/.test(a.m) || !Number.isInteger(lobby) || lobby < 1 || lobby > 49 || !Number.isFinite(at) || typeof a.id !== 'string' || typeof a.line !== 'string') continue;
      this.raceAds.set(pid, { id: a.id.slice(0, 12), name: String(a.n || 'Player').slice(0, 16), map: a.m, lobby, line: a.line.slice(0, 32), lineName: String(a.ln || '').slice(0, 40), at });
    }
    this.onChange();
  }

  // you've just teleported to this player (the database checks you landed near them)
  teleportedTo(pid) { if (this.mv) this.mv.to = pid; }

  // ---------------------------------------------------------------- watching other players
  // Every game checks everyone else's car against what a car can actually do, using the times
  // their own game stamped on each position. Nothing a cheater does on their computer stops this:
  // it runs on everyone else's. Caught: hidden here, and reported to the admins.
  //   speed:  more than WATCH.SPEED m/s across the ground over a whole second (cars top out at 200 km/h)
  //   flying: more than WATCH.AIR_H m above whatever's below it for WATCH.AIR_T ms (the longest jump is ~5.5 s)
  watch(p, s) {
    const w = p.watch ||= { hist: [], airSince: null, k: s.k };
    if (s.k !== w.k) { w.k = s.k; w.hist = []; w.airSince = null; }        // (teleported: start again)
    w.hist.push({ c: s.c, x: s.x, z: s.z });
    while (w.hist.length > 2 && s.c - w.hist[1].c >= WATCH.WINDOW) w.hist.shift();
    const o = w.hist[0], dt = (s.c - o.c) / 1000;
    if (dt >= WATCH.WINDOW / 1000 && Math.hypot(s.x - o.x, s.z - o.z) / dt > WATCH.SPEED) return this.caught(p, 'speed');
    const ground = this.groundBelow(s.x, s.y, s.z);
    if (s.y - ground > WATCH.AIR_H) { w.airSince ??= s.c; if (s.c - w.airSince > WATCH.AIR_T) return this.caught(p, 'flying'); }
    else w.airSince = null;
    return false;
  }
  groundBelow(x, y, z) {
    const R = this.RAPIER, hit = this.world.castRay(new R.Ray({ x, y: y + 0.5, z }, { x: 0, y: -1, z: 0 }), 600, true);
    return hit ? y + 0.5 - hit.timeOfImpact : y;                       // (nothing found below: don't count it as flying)
  }
  caught(p, why) {
    const name = p.info.name, what = why === 'speed' ? 'going faster than any car can' : 'flying';
    this.hidden.set(p.pid, { name, why });
    this.remove(p.pid, false);
    // admins' and mods' games ban on the spot (for everyone); anyone else's hides them and reports them
    if (this.canBan && !this.mods.has(p.pid)) { this.t.block(p.pid, name, why); this.toast(`Banned ${name}: ${what}`, 5); }
    else { this.t.report?.(p.pid, name, why); this.toast(`Hid ${name}: ${what}`, 5); }
    return true;
  }
  get canBan() { return !!(this.t?.isAdmin || this.t?.isMod); }
  get isMod() { return !!this.t?.isMod; }
  setMod(pid, on) { if (this.isAdmin) this.t.setMod(pid, on); }
  reportsIn(all) {
    this.reports.clear();
    for (const [pid, byWho] of Object.entries(all || {})) {
      if (this.blocked.has(pid) || !byWho || typeof byWho !== 'object') continue;
      const rows = Object.values(byWho).filter((r) => r && typeof r === 'object');
      if (!rows.length) continue;
      this.reports.set(pid, { name: String(rows[0].n || 'Player').slice(0, 16), why: new Set(rows.map((r) => r.r).filter((r) => r === 'speed' || r === 'flying')), n: rows.length });
    }
    // caught by two or more different players' games: the admin's game bans them (one report alone
    // could be someone trying to get a friend banned)
    if (this.isAdmin) for (const [pid, r] of this.reports) {
      if (r.n >= 2 && !this.blocked.has(pid) && !this.mods.has(pid)) { this.t.block(pid, r.name, 'reports'); this.clearReports(pid); this.toast(`Banned ${r.name}: reported by ${r.n} players`, 5); }
    }
    this.onChange();
  }
  clearReports(pid) { if (this.isAdmin) this.t.clearReports?.(pid); }

  // ---------------------------------------------------------------- blocking (admins only)
  get isAdmin() { return !!this.t?.isAdmin; }
  block(pid) {
    const name = this.remotes.get(pid)?.info.name ?? this.everyone.get(pid)?.name ?? 'Player';
    const name2 = name === 'Player' ? this.reports.get(pid)?.name ?? name : name;
    if (this.isAdmin && pid !== this.t.pid) { this.t.block(pid, name2); this.clearReports(pid); }
  }
  unblock(pid) { if (this.isAdmin) this.t.unblock(pid); }
  blockList(list) {
    this.blocked.clear();
    for (const [pid, e] of Object.entries(list || {})) this.blocked.set(pid, String(e?.n || 'Player').slice(0, 16));
    if (this.t.pid && this.blocked.has(this.t.pid) && this.joined) {       // you've just been banned
      const r = list[this.t.pid]?.r;
      this.leave();
      this.status = 'blocked';
      this.toast(r ? `You’ve been banned from playing online: ${r === 'speed' ? 'going faster than a car can' : r === 'flying' ? 'flying' : 'reported by other players'}` : 'You’ve been blocked from playing online', 8);
    }
    for (const pid of this.blocked.keys()) { if (this.remotes.has(pid)) this.remove(pid, false); this.everyone.delete(pid); }
    this.onChange();
  }

  // the presence list (from other players, so it's checked before use)
  presence(all) {
    const cars = new Set(this.vehicles.map((v) => v.id));
    this.everyone.clear();
    for (const [pid, e] of Object.entries(all || {})) {
      if (pid === this.t.pid || this.blocked.has(pid) || !e || typeof e !== 'object' || pid.length > 64) continue;
      const lobby = Number(e.l), map = String(e.m);
      if (!/^(green|canyon|snow|freeway)$/.test(map) || !Number.isInteger(lobby) || lobby < 1 || lobby > 49) continue;
      this.everyone.set(pid, { name: String(e.n || 'Player').slice(0, 16), car: cars.has(e.c) ? e.c : 'rally', map, lobby });
    }
    this.onChange();
  }
  say(text) { if (this.joined) this.t.say(text); }

  // chat (to everyone online, on every map)
  chat(text) { if (this.joined) this.t.chat(text); }
  chatIn(pid, v) {
    if (!v || typeof v !== 'object' || typeof v.m !== 'string' || this.blocked.has(pid)) return;
    const text = v.m.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim().slice(0, 100);
    if (!text) return;
    const map = /^(green|canyon|snow|freeway)$/.test(v.p) ? v.p : null;
    this.onChat({ pid, name: String(v.n || 'Player').slice(0, 16), text, map });
  }

  // ---------------------------------------------------------------- incoming
  playerInfo(pid, info) {
    if (this.blocked.has(pid) || this.hidden.has(pid)) return;
    let p = this.remotes.get(pid);
    if (!p) { p = this.create(pid, info); const s = this.pending.get(pid); this.pending.delete(pid); if (s) setTimeout(() => this.playerState(pid, s), 0); }
    const changedCar = p.info.car !== info.car;
    p.info = { ...info, name: String(info.name || 'Player').slice(0, 16) };
    p.tag.textContent = p.info.name;
    if (changedCar) this.buildCar(p);
    if (!p.announced && p.info.name !== '…') { p.announced = true; this.toast(`${p.info.name} joined`); }
  }

  playerState(pid, s) {
    if (this.blocked.has(pid) || this.hidden.has(pid) || !s || typeof s !== 'object' || typeof s.s !== 'string') return;
    let p = this.remotes.get(pid);
    // positions stay in the database after players leave: only show players who are in the lobby
    if (!p) { this.pending.set(pid, s); return; }
    const a = [s.x, s.y, s.z, ...s.s.split(',')].map(Number);
    if (this.watch(p, s)) return;                                         // (caught: hidden now)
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
    const jump = T.pos.distanceTo(_f.set(a[0], a[1], a[2])) > 40;          // (a teleport: no sliding across the map)
    T.pos.set(a[0], a[1], a[2]); T.quat.copy(_q);
    T.vel.set(clip(a[7], 120), clip(a[8], 120), clip(a[9], 120)); T.wy = clip(a[10], 12); T.steer = clip(a[11], 1);
    T.wheelY = [a[12], a[13], a[14], a[15]].map((y) => clip(y, 2)); T.air = a[16] > 0;
    const horn = a[17] > 0;
    if (horn && !p.horn && this.audio) p.horn = this.audio.makeHorn(p.info.car);
    p.hornOn = horn;
    p.recvT = performance.now() / 1000;
    if (!p.seen || p.stale || jump) { p.pos.copy(T.pos); p.quat.copy(T.quat); }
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
    // (other players are see-through: no collisions, so nobody gets launched when cars touch)
  }

  remove(pid, announce) {
    const p = this.remotes.get(pid);
    if (!p) return;
    if (announce && p.announced) this.toast(`${p.info.name} left`);
    this.scene.remove(p.vis.root);
    p.vis.root.traverse((o) => o.geometry?.dispose());
    p.horn?.dispose();
    p.tag.remove();
    this.remotes.delete(pid);
    this.onChange();
  }

  // ---------------------------------------------------------------- every physics step
  // predict where each car is now from its last update + speed, and ease towards it
  stepPhysics(dt) {
    const now = performance.now() / 1000, k = 1 - Math.exp(-dt * 12);
    for (const p of this.remotes.values()) {
      if (!p.seen) continue;
      const age = now - p.recvT;
      if (age > GONE) { this.remove(p.pid, true); continue; }
      if (age > STALE && !p.stale) { p.stale = true; p.vis.root.visible = false; this.onChange(); }
      if (p.stale) continue;
      const a = Math.min(age, 0.35), T = p.target;
      _v.copy(T.vel).multiplyScalar(a).add(T.pos);
      if (p.pos.distanceToSquared(_v) > 144) p.pos.copy(_v); else p.pos.lerp(_v, k);
      if (p.spoofUntil > now) _q.setFromAxisAngle(_up, Math.atan2(T.vel.x, T.vel.z) || 0);   // spinbot: just show it upright
      else _q.setFromAxisAngle(_up, T.wy * a).multiply(T.quat);
      // never turn faster than a real flip (so faked spins can't whirl about on your screen)
      const ang = p.quat.angleTo(_q), maxTurn = 14 * dt;
      p.quat.slerp(_q, ang > maxTurn / k ? maxTurn / ang : k);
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
    // the database checks every position (moveCheck.js): no faster than a car can go, and a teleport
    // (respawn, restart, teleport to someone) at most every 3 s, sent as one by counting it in k
    const mv = this.mv, c = Math.round(this.t.now()), x = r(s.pos.x), y = r(s.pos.y), z = r(s.pos.z);
    if (s.resets !== mv.resets) { if (mv.resets !== null) mv.needTp = true; mv.resets = s.resets; }
    if (mv.last && !mv.needTp) {
      const dt = Math.min(c - mv.last.c, MOVE.MAX_GAP), d = (MOVE.SPEED * dt + MOVE.SLACK) * 0.85;
      if (Math.hypot(x - mv.last.x, y - mv.last.y, z - mv.last.z) > d) mv.needTp = true;
    }
    if (mv.last && c - mv.last.c < MOVE.MIN_GAP + 5) return;           // (the database refuses them closer together)
    let k = mv.k, kt = mv.kt;
    if (mv.needTp && mv.last) {
      if (c - mv.kt < MOVE.TP_GAP + 150) return;            // (too soon after the last one: wait, others see you where you were)
      k = mv.k + 1; kt = c;
    }
    if (!mv.last) kt = c - 10000;
    this.hornSent = !!s.horn;
    this.sendT = 0;
    const to = k !== mv.k && mv.to ? mv.to : undefined;               // (a teleport to a player says who to)
    Object.assign(mv, { k, kt, needTp: false, to: null, last: { x, y, z, c } });
    this.t.send({ x, y, z, c, k, kt, ...(to ? { to } : {}), s: [
      r(s.quat.x, 1e4), r(s.quat.y, 1e4), r(s.quat.z, 1e4), r(s.quat.w, 1e4),
      r(s.vel.x, 10), r(s.vel.y, 10), r(s.vel.z, 10), r(s.wy), r(s.steer), ...s.wheelY.map((y) => r(y)), s.air ? 1 : 0, s.horn ? 1 : 0,
    ].join(',') });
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

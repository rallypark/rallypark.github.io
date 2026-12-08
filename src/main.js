import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { MAP_DEFS } from './maps/index.js';
import { MEDALS } from './maps/medals.js';
import { FlyCamera } from './flyCam.js';
import { ChaseCamera } from './chaseCam.js';
import { createPhysics } from './physics.js';
import { CarPhysics, NITRO } from './carPhysics.js';
import { VEHICLES } from './vehicles/index.js';
import { Dust } from './dust.js';
import { CarAudio } from './audio/carAudio.js';
import { createUI, MAPS } from './ui/menu.js';
import { Chat } from './ui/chat.js';
import { createGarage, restWheels } from './ui/garage.js';
import { CinematicCamera } from './cinematicCam.js';
import { Weather } from './weather.js';
import { LineTimer, fmtTime } from './lineTimer.js';
import { createLeaderboard } from './net/leaderboard.js';
import { Multiplayer } from './net/multiplayer.js';
import { Race, RACE_LOCK } from './race.js';
import { Traffic } from './traffic.js';
import { RunGuard } from './runGuard.js';

// ---------------------------------------------------------------- quality
const params = new URLSearchParams(location.search);
// Debug hooks (window.__rp and friends, used by the test tools) only exist when the game runs on
// this computer with ?debug. Never on the live site, so console cheat scripts have nothing to grab.
// (location.hostname can't be faked by a script; a debug game also never goes online: see net/)
const DEV = (location.hostname === 'localhost' || location.hostname === '127.0.0.1') && params.has('debug');
const quality = params.get('q') || localStorage.getItem('rp-quality') || 'high';
const MAP_ID = MAP_DEFS[params.get('map')] ? params.get('map') : MAP_DEFS[localStorage.getItem('rp-map')] ? localStorage.getItem('rp-map') : 'green';
const ENV = MAP_DEFS[MAP_ID].env;
const BOARD_ID = MAP_DEFS[MAP_ID].board ?? MAP_ID;   // bumped when a map's lines are rebuilt: fresh times + ghosts
const Q = quality === 'low'
  ? { pixelRatio: 1, shadowMap: 1024, shadowRange: 50, antialias: false, dust: 200, smoke: 160 }
  : { pixelRatio: Math.min(devicePixelRatio, 1.5), shadowMap: 2048, shadowRange: 70, antialias: true, dust: 500, smoke: 420 };


// ---------------------------------------------------------------- renderer
const renderer = new THREE.WebGLRenderer({ antialias: Q.antialias, powerPreference: 'high-performance' });
renderer.setPixelRatio(Q.pixelRatio);
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.9;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.1, 2000);

// ---------------------------------------------------------------- sky + light
const sunDir = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - ENV.sunElevation), THREE.MathUtils.degToRad(145));
const sky = new Sky();
sky.scale.setScalar(1800);
const su = sky.material.uniforms;
su.turbidity.value = ENV.sky.turbidity;
su.rayleigh.value = ENV.sky.rayleigh;
su.mieCoefficient.value = 0.004;
su.mieDirectionalG.value = 0.8;
su.sunPosition.value.copy(sunDir);
scene.add(sky);

// sky reflection map for shiny surfaces (car paint, glass)
const pmrem = new THREE.PMREMGenerator(renderer);
const envScene = new THREE.Scene();
const envSky = new Sky();
envSky.scale.setScalar(1000);
for (const k of ['turbidity', 'rayleigh', 'mieCoefficient', 'mieDirectionalG']) envSky.material.uniforms[k].value = su[k].value;
envSky.material.uniforms.sunPosition.value.copy(sunDir);
envScene.add(envSky);
const envGround = new THREE.Mesh(new THREE.CircleGeometry(2000, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: ENV.ground }));
envGround.position.y = -2;
envScene.add(envGround);
const envMap = pmrem.fromScene(envScene, 0, 0.1, 2000).texture;
const fs = ENV.fogScale ?? 1;
const fogNear = (quality === 'low' ? 170 : 230) * fs, fogFar = (quality === 'low' ? 760 : 1050) * fs;
scene.fog = quality === 'low' ? new THREE.Fog(ENV.fog, 170 * fs, 760 * fs) : new THREE.Fog(ENV.fog, 230 * fs, 1050 * fs);
const hemi = new THREE.HemisphereLight(ENV.hemiSky, ENV.hemiGround, 1.1);
scene.add(hemi);

const sun = new THREE.DirectionalLight(0xfff0d8, 3.2);
sun.castShadow = true;
sun.shadow.mapSize.set(Q.shadowMap, Q.shadowMap);
const sc = sun.shadow.camera;
sc.left = sc.bottom = -Q.shadowRange; sc.right = sc.top = Q.shadowRange;
sc.near = 1; sc.far = 600;
sun.shadow.bias = -0.0004;
// small offset: a big one shifts shadows away from whatever casts them and cars look like they float
sun.shadow.normalBias = quality === 'low' ? 0.25 : 0.12;
scene.add(sun, sun.target);
// day/night + weather (same for everyone on the map: it runs off the clock)
const weather = new Weather({ scene, sky, sun, hemi, fog: scene.fog, env: ENV, mapId: MAP_ID, quality, params });
const wxEl = document.getElementById('wx');
let wxText = '';

// ---------------------------------------------------------------- world
const map = MAP_DEFS[MAP_ID].build({ quality });
scene.add(map.group);
const phys = await createPhysics(map);
// the ground under a point: on the freeway that's the highest deck at or below height y, else the terrain
const carPos = new THREE.Vector3();
const groundAt = map.surfaceAt ? (x, z, y = Infinity) => map.surfaceAt(x, z, y) : (x, z) => map.heightAt(x, z);
const { RAPIER, world } = phys;

const dust = new Dust(scene, Q.dust, { color: ENV.dust });
const smoke = new Dust(scene, Q.smoke, { color: 0xe9e9e6, grow: 3.4, rise: 0.7, drag: 1.6, alpha: 0.5 });   // tyre smoke
const audio = new CarAudio();
let hornWas = false;
const mp = new Multiplayer({ scene, RAPIER, world, vehicles: VEHICLES, envMap, camera, params });
// (offline mode runs the database's movement check itself: it needs the map's start points and where others are)
if (mp.t) mp.t.moveCtx = { starts: [map.spawn, ...map.lines.map((l) => l.start)].map((p) => [p.x, p.z]), player: (pid) => mp.remotes.get(pid)?.target.pos ?? null };
mp.audio = audio;
// live traffic (freeway map): runs off the server clock so everyone sees the same cars
const traffic = map.lanes?.length ? new Traffic({ scene, RAPIER, world, lanes: map.lanes, vehicles: VEHICLES, envMap, now: () => mp.t?.now?.() ?? Date.now(), heightAt: map.heightAt, quality }) : null;
if (DEV) window.__rpTraffic = traffic;

// ---------------------------------------------------------------- line times + live leaderboards
// medal times + the cars that can clear each line's gaps
for (const l of map.lines) {
  const m = MEDALS[MAP_ID]?.[l.name];
  if (!m) continue;
  l.medals = m.medals;
  l.minT = m.min;
  l.carNames = m.cars.length >= VEHICLES.length ? null : m.cars.map((id) => VEHICLES.find((v) => v.id === id)?.name).filter(Boolean);
}
const MEDAL = [['🥇', 'Gold'], ['🥈', 'Silver'], ['🥉', 'Bronze']];
const medalOf = (line, t) => (t === null || !line.medals ? -1 : line.medals.findIndex((m) => t <= m));
const timer = new LineTimer(map.lines);
const MIN_T = Object.freeze(Object.fromEntries(map.lines.map((l) => [l.key, l.minT ?? 0])));   // (a private copy: changing l.minT does nothing)
const guard = new RunGuard();
const lb = createLeaderboard(params);
let boards = null;                         // { lineKey: [{ uid, n, t, c }] fastest first }
let boardLine = null, boardUntil = 0, boardDirty = true;
const runEl = document.getElementById('run'), boardEl = document.getElementById('board');
let runMsgUntil = 0;
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const lineByKey = (k) => map.lines.find((l) => l.key === k);
const myBest = (key) => boards?.[key]?.find((r) => r.uid === lb.uid)?.t ?? null;
let rawBoards = null;
// times from players an admin has blocked don't show
const unblocked = (b) => Object.fromEntries(Object.entries(b).map(([k, rows]) => [k, rows.filter((r) => !mp.blocked.has(r.uid))]));
function reboard() { if (rawBoards) { boards = unblocked(rawBoards); boardDirty = true; if (state === 'lines') ui.setLineBoard(pickerHtml(map.lines[lineIdx])); } }
lb.watch(BOARD_ID, (raw) => {
  rawBoards = raw;
  const b = unblocked(raw);
  // tell everyone about new records (not on the first load, and not your own)
  if (boards) for (const [key, rows] of Object.entries(b)) {
    const was = boards[key]?.[0], now = rows[0], line = lineByKey(key);
    if (!now || !line || now.uid === lb.uid) continue;
    if (!was || was.uid !== now.uid || was.t !== now.t) mp.toast(`🏆 ${now.n} set the record on ${line.name}: ${fmtTime(now.t)}`);
    else {
      const mine = boards[key].findIndex((r) => r.uid === lb.uid), mineNow = rows.findIndex((r) => r.uid === lb.uid);
      if (mine >= 0 && mineNow > mine) mp.toast(`${rows[mineNow - 1].n} beat your time on ${line.name}`);
    }
  }
  boards = b; boardDirty = true;
  if (state === 'lines') ui.setLineBoard(pickerHtml(map.lines[lineIdx]));
});
function pickerHtml(line) {
  const mine = medalOf(line, myBest(line.key));
  const medals = line.medals ? `<div class="l-medals">${line.medals.map((t, i) => `<div class="${i === mine ? 'got' : i > mine && mine >= 0 ? 'got dim' : ''}">${MEDAL[i][0]}<b>${fmtTime(t)}</b></div>`).join('')}</div>` : '';
  return `${medals}<div class="eyebrow">Best times</div>${boardHtml(line, 3)}`;
}
function boardHtml(line, top = 5) {
  const rows = boards?.[line.key] || [], mi = rows.findIndex((r) => r.uid === lb.uid);
  const list = rows.slice(0, top).map((r, i) => [i, r]);
  if (mi >= top) list.push([mi, rows[mi]]);
  if (!list.length) return `<div class="b-empty">No times yet. Set the first one!</div>`;
  return list.map(([i, r]) => `<div class="b-row${r.uid === lb.uid ? ' me' : ''}"><span>${i + 1}</span>${carIcon(r.c)}<b>${esc(r.n)}</b><i>${fmtTime(r.t)}</i></div>`).join('');
}
function nearestLine() {
  const p = car.body.translation();
  let best = map.lines[0], bd = Infinity;
  for (const l of map.lines) for (let k = 0; k < l.path.length; k += 3) { const q = l.path[k], d = (q[0] - p.x) ** 2 + (q[2] - p.z) ** 2; if (d < bd) { bd = d; best = l; } }
  return best;
}
// ---- off-line warning: amber "head back" when you drift away from the line, then a red 3-2-1
// countdown (with beeps) once you're far enough off that the run will be cancelled, and a big
// "Run cancelled" banner if it is. The arrow points back to the line.
const offEl = document.getElementById('offwarn');
const offPart = Object.fromEntries(['arrow', 'title', 'count', 'sub', 'bar'].map((k) => [k, offEl.querySelector('.o-' + k)]));
let offCancelUntil = 0, offShown = '', offTick = 0;
const camDir = new THREE.Vector3();
function offSet(level, title, count, sub) {
  const key = level + '|' + title + '|' + count + '|' + sub;
  if (key === offShown) return;
  offShown = key;
  offEl.className = level ? 'show ' + level : '';
  document.body.classList.toggle('off-warn', !!level);
  offPart.title.textContent = title; offPart.count.textContent = count; offPart.sub.innerHTML = sub;
}
function offCancel(name, reason, hint) {
  offCancelUntil = performance.now() + 3000; offTick = 0;
  offSet('cancel', 'Run cancelled', '', `${esc(name)} · ${esc(reason)}<div class="o-hint">${esc(hint)}</div>`);
  audio.chime('cancel');
}
function offWarnFrame(now) {
  if (now < offCancelUntil) return;                      // (the cancelled banner stays up for a moment)
  const w = state === 'playing' && timer.running ? timer.warn : null;
  if (!w) { offSet('', '', '', ''); offTick = 0; return; }
  // arrow: which way the line is, seen from the camera (straight up = ahead)
  const p = car.body.translation();
  camera.getWorldDirection(camDir);
  const dx = w.to.x - p.x, dz = w.to.z - p.z, ang = Math.atan2(dx * -camDir.z + dz * camDir.x, dx * camDir.x + dz * camDir.z);
  offPart.arrow.style.transform = `rotate(${ang.toFixed(3)}rad)`;
  if (w.level === 'near') { offSet('near', 'Head back to the line', '', ''); offTick = 0; return; }
  const n = Math.ceil(w.left);
  offSet('off', 'Off the line', String(n), 'Get back on the line or your run is cancelled');
  offEl.classList.toggle('blink', (now % 500) < 250);
  offPart.bar.firstChild.style.width = (w.left / w.total * 100).toFixed(1) + '%';
  if (n !== offTick) { offTick = n; audio.chime('warn'); }
}
function runMsg(html, secs) { runEl.innerHTML = html; runEl.classList.add('show'); runMsgUntil = performance.now() + secs * 1000; }
function timerFrame(dt) {
  const ev = state === 'playing' && !flying ? timer.update(dt, carPos) : (timer.jump(), null);
  if (ev?.type === 'start') { boardLine = ev.line; boardDirty = true; runMsgUntil = 0; offCancelUntil = 0; ghostStart(ev.line); guard.start(car); runNitro = performance.now() - nitroAt < 4000; }
  if (ev?.type === 'cancel') ghostStop();
  // fell off a freeway deck, or your run ended in a race: straight back to the start of the line
  // (in a race the clock keeps going, so it's back on the line fast rather than a lost time)
  const inRace = race.racing && race.line?.key === ev?.line?.key;
  if (ev?.type === 'cancel') {
    const li = map.lines.findIndex((l) => l.key === ev.line.key), auto = ev.reason.startsWith('Fell') || inRace;
    if (li >= 0) rideIdx = li;                     // (so R takes you back to this line)
    runMsgUntil = 0;
    offCancel(ev.line.name, ev.reason, inRace ? 'Back to the start · the race clock keeps going' : auto ? 'Back to the start' : 'Press R to try again');
    if (auto) setTimeout(() => { if (state === 'playing' && !timer.running && (inRace || !race.riding)) { rideIdx = li; restartLine(); } }, 1400);
  }
  if (ev?.type === 'finish') {
    const line = ev.line, prev = myBest(line.key), t = ev.time;
    const gap = (ms) => ms < 60000 ? (ms / 1000).toFixed(2) : fmtTime(ms);
    const verdict = prev === null ? 'First time on this line!' : t < prev ? `New best! −${gap(prev - t)}s` : `+${gap(t - prev)}s off your best`;
    const got = medalOf(line, t), had = medalOf(line, prev);
    const medal = got >= 0 ? `<div class="r-medal">${MEDAL[got][0]} ${MEDAL[got][1]}${had < 0 || got < had ? ' medal!' : ''}</div>` : line.medals ? `<div class="r-sub">Bronze is ${fmtTime(line.medals[2])}</div>` : '';
    runMsg(`<div class="r-name">${esc(line.name)}</div><div class="r-time">${fmtTime(t)}</div>${medal}<div class="r-sub${prev === null || t < prev ? ' good' : ''}">${verdict}</div>`, 5);
    const minT = MIN_T[line.key], cheat = guard.finish(car);
    if (runNitro && !cheat) {
      // nitro run (a race, or boosted into the start): counts for the race, but not for times or the ghost
      runMsg(`<div class="r-name">${esc(line.name)}</div><div class="r-time">${fmtTime(t)}</div><div class="r-sub">Nitro used · not saved to the leaderboard</div>`, 5);
      ghostStop();
      race.finished(line.key);
      runNitro = car.nitroOn;                                  // (a lap starts again straight away)
      return;
    }
    if ((minT && t < minT) || cheat) {
      // quicker than any car can really do it, or the car did something impossible: don't save it
      runMsg(`<div class="r-name">${esc(line.name)}</div><div class="r-time">${fmtTime(t)}</div><div class="r-sub">${cheat ? `Not saved · ${cheat}` : 'Too quick to be real · not saved'}</div>`, 5);
      ghostStop(); return;
    }
    lb.submit(BOARD_ID, line.key, { n: me().name, t, c: VEHICLES[vehicleIdx].id });
    ghostFinish(line, t, ev.splits);
    race.finished(line.key);
    boardLine = line; boardUntil = performance.now() + 9000; boardDirty = true;
  }
  if (!timer.running && (ghost.vis || ghost.rec)) ghostStop();
  // live clock
  const now = performance.now();
  if (timer.running) {
    const best = myBest(timer.line.key);
    const L = timer.line, m = medalOf(L, timer.time);
    const target = m >= 0 ? `<div class="r-target">${MEDAL[m][0]} ${fmtTime(L.medals[m])}</div>` : '';
    // split: ahead (green) or behind (red) your best at the last checkpoint
    const sp = timer.split, ref = sp && ghost.best?.s?.[sp.i];
    const split = ref != null ? `<div class="r-split ${sp.t <= ref ? 'good' : 'bad'}">${sp.t <= ref ? '−' : '+'}${((Math.abs(sp.t - ref)) / 1000).toFixed(2)}</div>` : '';
    const sub = runNitro ? '<div class="r-sub">Nitro used · this time won’t be saved</div>' : best !== null ? `<div class="r-sub">Best ${fmtTime(best)}</div>` : '';
    runEl.innerHTML = `<div class="r-name">${esc(L.name)}</div><div class="r-time">${fmtTime(timer.time)}</div>${split}${target}${sub}`;
    ghostFrame();
    runEl.classList.add('show');
  } else if (now > runMsgUntil) runEl.classList.remove('show');
  offWarnFrame(now);
  // leaderboard: during a run, just after one, or while Tab is held
  const tab = keys.has('Tab') && state === 'playing';
  const show = state === 'playing' && (timer.running || now < boardUntil || tab);
  if (tab && !timer.running && now > boardUntil) { const l = nearestLine(); if (l !== boardLine) { boardLine = l; boardDirty = true; } }
  if (show && boardDirty && boardLine) {
    boardEl.innerHTML = `<div class="b-head">${esc(boardLine.name)}<small>${lb.online ? 'live' : 'saved on this device'}</small></div>${boardHtml(boardLine)}`;
    boardDirty = false;
  }
  boardEl.classList.toggle('show', show && !!boardLine);
}
// (names: up to 16 characters, none of < > & — the database refuses those)
const cleanName = (n) => String(n ?? '').replace(/[<>&]/g, '').trim().slice(0, 16) || 'Player';
const me = () => ({ name: cleanName(localStorage.getItem('rp-name')), car: VEHICLES[vehicleIdx].id });
const carIcon = (c) => { const v = VEHICLES.find((x) => x.id === c); return v ? `<img class="b-car" src="assets/cars/${v.id}.png" alt="" title="${v.name}">` : '<span class="b-car"></span>'; };

// ---------------------------------------------------------------- lobby races
const race = new Race(mp, {
  name: () => me().name,
  car: () => VEHICLES[vehicleIdx].id,
  lineByKey,
  playing: () => state === 'playing',
  icon: carIcon, fmt: fmtTime, esc,
  // a race being hosted on another map or lobby: an invite, and J (or a click) goes there and joins
  otherInvite() {
    const b = otherRace();
    return b ? `🏁 <b>${esc(b.a.name)}</b> is hosting a race on <b>${esc(b.a.lineName)}</b> · ${b.a.map === MAP_ID ? 'another lobby' : esc(MAPS.find((m) => m.id === b.a.map)?.name ?? b.a.map)} · <u>Join</u> (J) · ${Math.ceil(b.left / 1000)}s` : '';
  },
  joinOther() {
    const b = otherRace();
    if (!b) return;
    goTo({ pid: b.pid, name: b.a.name, map: b.a.map, lobby: b.a.lobby, race: b.a.id, at: Date.now() });
  },
  // put the car in its start-grid slot: side by side across the track, rows behind the start
  place(line, slot) {
    if (!line) return;
    const s = line.start, cols = Math.max(1, Math.floor((line.W * 2) / 4)), col = slot % cols, row = Math.floor(slot / cols);
    const lat = (col - (cols - 1) / 2) * 4, back = row * 7 + 2;
    const fx = Math.sin(s.heading), fz = Math.cos(s.heading);
    const x = s.x + fz * lat - fx * back, z = s.z - fx * lat - fz * back;
    if (rideIdx !== map.lines.indexOf(line)) { rideIdx = map.lines.indexOf(line); ridden = true; }
    car.reset({ x, y: groundAt(x, z, s.y ?? Infinity) + rideHeight(spec) + 0.3, z }, s.heading);   // (s.y: the start's own level, for decks that pass over it)
    capturePose(curPos, curQuat); prevPos.copy(curPos); prevQuat.copy(curQuat);
    timer.cancel(); timer.jump();
    chase.snap();
  },
});

// ---------------------------------------------------------------- ghost of your best run (saved on this device)
// While you ride a line the car's pose is recorded 10 times a second. Beat your best and the recording
// (plus your checkpoint splits) is saved; next run a see-through copy of that car drives it alongside you.
const GHOST_HZ = 10;
const ghost = { on: localStorage.getItem('rp-ghost') !== 'off', best: null, rec: null, models: new Map(), vis: null };
const ghostKey = (line) => `rp-ghost-${BOARD_ID}-${line.key}`;
const r2 = (v) => Math.round(v * 100) / 100, r3 = (v) => Math.round(v * 1000) / 1000;
function ghostModel(id) {
  if (ghost.models.has(id)) return ghost.models.get(id);
  const def = VEHICLES.find((v) => v.id === id);
  if (!def) return null;
  const vis = def.build(def.spec, undefined, envMap);
  restWheels(vis, def.spec);
  vis.root.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = o.receiveShadow = false;
    if (o.userData.cockpitSkin) { o.visible = false; return; }        // see-through ghost: no inside
    const fade = (m) => { m = m.clone(); m.transparent = true; m.opacity = 0.35; m.depthWrite = false; return m; };
    o.material = Array.isArray(o.material) ? o.material.map(fade) : fade(o.material);
  });
  vis.root.visible = false;
  scene.add(vis.root);
  ghost.models.set(id, vis);
  return vis;
}
function ghostStart(line) {
  ghostStop();
  try { ghost.best = JSON.parse(localStorage.getItem(ghostKey(line)) || 'null'); } catch { ghost.best = null; }
  ghost.rec = { f: [] };
  if (ghost.on && ghost.best?.f?.length) ghost.vis = ghostModel(ghost.best.c);
}
function ghostStop() {
  if (ghost.vis) ghost.vis.root.visible = false;
  ghost.vis = null; ghost.rec = null;
}
function ghostFrame() {
  const tt = timer.time / 1000 * GHOST_HZ;
  // record
  const rec = ghost.rec;
  if (rec) while (rec.f.length / 7 <= tt) rec.f.push(r2(carPos.x), r2(carPos.y), r2(carPos.z), r3(carQuat.x), r3(carQuat.y), r3(carQuat.z), r3(carQuat.w));
  // play back
  const vis = ghost.vis;
  if (!vis) return;
  if (race.racing) { vis.root.visible = false; return; }        // (no ghost in a race: it gets confused with the real riders)
  const f = ghost.best.f, n = f.length / 7, i = Math.floor(tt);
  if (i >= n - 1) { vis.root.visible = false; return; }
  const k = tt - i, a = i * 7, b = a + 7;
  vis.root.position.set(f[a] + (f[b] - f[a]) * k, f[a + 1] + (f[b + 1] - f[a + 1]) * k, f[a + 2] + (f[b + 2] - f[a + 2]) * k);
  _gq.set(f[a + 3], f[a + 4], f[a + 5], f[a + 6]);
  _gq2.set(f[b + 3], f[b + 4], f[b + 5], f[b + 6]);
  vis.root.quaternion.slerpQuaternions(_gq, _gq2, k);
  vis.root.visible = true;
}
const _gq = new THREE.Quaternion(), _gq2 = new THREE.Quaternion();
function ghostFinish(line, t, splits) {
  const rec = ghost.rec, prev = ghost.best;
  ghostStop();
  if (rec && (!prev || t < prev.t)) {
    const best = { t, c: VEHICLES[vehicleIdx].id, s: splits.map(Math.round), f: rec.f };
    try { localStorage.setItem(ghostKey(line), JSON.stringify(best)); } catch { /* storage full: keep the old ghost */ }
  }
  // a lap starts again straight away
  if (timer.running) ghostStart(line);
}
function toggleGhost() {
  ghost.on = !ghost.on;
  localStorage.setItem('rp-ghost', ghost.on ? 'on' : 'off');
  if (!ghost.on && ghost.vis) { ghost.vis.root.visible = false; ghost.vis = null; }
  else if (ghost.on && timer.running && ghost.best?.f?.length) ghost.vis = ghostModel(ghost.best.c);
  camLabel.textContent = !ghost.on ? 'Ghost off' : race.racing ? 'Ghost on (hidden in races)' : 'Ghost on'; camLabel.classList.add('show');
  clearTimeout(camLabelT); camLabelT = setTimeout(() => camLabel.classList.remove('show'), 1300);
}

// ---------------------------------------------------------------- vehicles
let vehicleIdx = Math.max(0, VEHICLES.findIndex((v) => v.id === localStorage.getItem('rp-vehicle')));
let car = null, carVis = null, spec = null;
const rideHeight = (sp) => sp.wheels.rest + sp.wheels.radius + 0.15;     // body origin height above ground

// soft dark patch on the ground right under the car: sits it on the ground (fades as you get air)
const contactShadow = (() => {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d'), grd = g.createRadialGradient(32, 32, 4, 32, 32, 32);
  grd.addColorStop(0, 'rgba(0,0,0,1)'); grd.addColorStop(0.55, 'rgba(0,0,0,.6)'); grd.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grd; g.fillRect(0, 0, 64, 64);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({
    map: new THREE.CanvasTexture(c), color: 0x000000, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
  }));
  m.renderOrder = 1;
  scene.add(m);
  return m;
})();
const _up = new THREE.Vector3(0, 1, 0), _n = new THREE.Vector3(), _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _f = new THREE.Vector3();
function updateContactShadow() {
  const w = spec.wheels, x = carPos.x, z = carPos.z, cy = carPos.y + 0.5, h = groundAt(x, z, cy);
  const clear = carPos.y - h - (w.rest + w.radius);              // how high the car is above where it'd sit
  const o = Math.max(0, Math.min(1, 1 - clear / 3.5));
  contactShadow.visible = o > 0.02;
  if (!contactShadow.visible) return;
  contactShadow.material.opacity = 0.5 * o;
  _n.set(groundAt(x - 1, z, cy) - groundAt(x + 1, z, cy), 2, groundAt(x, z - 1, cy) - groundAt(x, z + 1, cy)).normalize();
  if (_n.y < 0.7) _n.set(0, 1, 0);                                // straddling a deck edge
  _f.set(0, 0, 1).applyQuaternion(carQuat);
  _q1.setFromUnitVectors(_up, _n);
  _q2.setFromAxisAngle(_up, Math.atan2(_f.x, _f.z));
  contactShadow.quaternion.multiplyQuaternions(_q1, _q2);
  contactShadow.position.set(x, h + 0.06, z);
  const s = 1 + Math.max(0, clear) * 0.12;                        // spreads out a little higher up
  contactShadow.scale.set((Math.abs(w.x) * 2 + w.radius * 1.4) * 1.15 * s, 1, (w.zFront - w.zRear + w.radius * 2.2) * 1.1 * s);
}

function spawnVehicle(idx, pos, yaw) {
  const def = VEHICLES[idx];
  if (car) car.destroy();
  if (carVis) {
    scene.remove(carVis.root);
    carVis.root.traverse((o) => { o.geometry?.dispose(); });
  }
  vehicleIdx = idx;
  spec = def.spec;
  timer.cancel(); timer.jump();
  car = new CarPhysics(RAPIER, world, { x: pos.x, y: groundAt(pos.x, pos.z, pos.y ?? Infinity) + rideHeight(spec), z: pos.z, heading: yaw }, spec);
  carVis = def.build(spec, undefined, envMap);
  scene.add(carVis.root);
  audio.setVehicle(def.sound, def.id);
  chase?.setVehicle(spec.camera, new THREE.Box3().setFromObject(carVis.root), carVis.root, carVis.cockpit && { ...carVis.cockpit, frame: carVis.body });
  chase?.snap();
  localStorage.setItem('rp-vehicle', def.id);
  capturePose(curPos, curQuat); prevPos.copy(curPos); prevQuat.copy(curQuat);
  mp.updateMe(me());
}
function switchVehicle() {
  const p = car.body.translation();
  spawnVehicle((vehicleIdx + 1) % VEHICLES.length, p, car.yaw());
}
const startAudio = () => audio.start().then(() => audio.setActive(state === 'playing')).catch((e) => console.warn('audio failed', e));

// ---------------------------------------------------------------- cameras
// cameras keep above whatever the car is on (a deck, or the street under it)
const camGround = (x, z) => groundAt(x, z, carPos.y + 2);
const chase = new ChaseCamera(camera, camGround);
const fly = new FlyCamera(camera, renderer.domElement, map.heightAt);
const cine = new CinematicCamera(camera, camGround, map.trees);
let flying = false;
// C cycles: chase → first person → cinematic
const CAM_NAMES = ['Chase cam', 'First person', 'Cinematic'];
let camMode = Math.min(2, +localStorage.getItem('rp-cam') || 0);
const camLabel = document.getElementById('camlabel');
let camLabelT = 0;
function setCam(m, announce = true) {
  camMode = m;
  localStorage.setItem('rp-cam', m);
  if (m < 2) chase.setMode(m); else cine.reset();
  if (m !== 1 && camera.near !== 0.1) { camera.near = 0.1; camera.updateProjectionMatrix(); }   // first person pulls it in close
  if (announce) { camLabel.textContent = CAM_NAMES[m]; camLabel.classList.add('show'); clearTimeout(camLabelT); camLabelT = setTimeout(() => camLabel.classList.remove('show'), 1300); }
  if (announce) { localStorage.setItem('rp-cam-tip', '1'); renderControls(); }   // they've found C: no tip needed
}
setCam(camMode, false);

// ---------------------------------------------------------------- input
const keys = new Set();
// chat with everyone online (every map): T, Enter or the Chat button. Typing stops the car's keys.
const chat = new Chat({ send: (t) => mp.chat(t), onOpen: () => keys.clear(), mapName: (id) => MAPS.find((m) => m.id === id)?.name ?? id, myMap: MAP_ID });
mp.onChat = (m) => chat.add(m);
{
  const b = document.getElementById('chatBtn');
  b.hidden = !chat.enabled;
  b.addEventListener('pointerdown', (e) => e.preventDefault());               // (never takes the keyboard focus)
  b.addEventListener('click', (e) => { e.preventDefault(); b.blur(); if (state === 'playing') chat.open(); });
}
let chatTipShown = false;
addEventListener('keydown', (e) => {
  if (e.code === 'Escape') { e.preventDefault(); onEscape(); return; }
  if (e.code === 'Tab') e.preventDefault();
  if (state === 'lines') {
    if (e.code === 'ArrowLeft' || e.code === 'KeyA') lineStep(-1);
    if (e.code === 'ArrowRight' || e.code === 'KeyD') lineStep(1);
    if (e.code === 'Enter') lineRide();
    return;
  }
  if (state === 'garage') {
    if (e.code === 'ArrowLeft' || e.code === 'KeyA') garageStep(-1);
    if (e.code === 'ArrowRight' || e.code === 'KeyD') garageStep(1);
    if (e.code === 'Enter') garageSelect();
    return;
  }
  if (state !== 'playing') return;
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
  if (e.repeat) return;
  // T or Enter: chat (preventDefault so the T isn't typed into the box)
  if ((e.code === 'KeyT' || e.code === 'Enter') && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); chat.open(); return; }
  keys.add(e.code);
  if (e.code === 'KeyM') { audio.setMuted(!audio.muted); updateMuteLabel(); }
  if (e.code === 'KeyR' && !race.backToGrid()) restartLine();
  if (e.code === 'KeyJ') race.join();
  if (e.code === 'KeyG') toggleGhost();
  if (e.code === 'KeyC' && !flying) setCam((camMode + 1) % 3);
  if (e.code === 'KeyH') { controlsOpen = !controlsOpen; localStorage.setItem('rp-controls', controlsOpen ? 'open' : 'hidden'); renderControls(); }
  if (e.code === 'KeyF') {
    flying = !flying;
    fly.active = flying;
    if (flying) fly.setView(camera.position.clone(), carPos.clone());
    else { document.exitPointerLock?.(); chase.snap(); }
  }
});
addEventListener('keyup', (e) => { keys.delete(e.code); carried.delete(e.code); });
addEventListener('blur', () => keys.clear());
const down = (...codes) => codes.some((c) => keys.has(c));

// ---------------------------------------------------------------- nitro (Shift)
// Free roam and races only: never on a timed run (it would beat everyone who rode it without).
// A run that used it (a race, or boosting into the start gate) isn't saved to the leaderboard.
let nitroAt = -1e9, runNitro = false;
const nitroAllowed = () => !timer.running || race.racing;
const nitroEl = document.getElementById('nitro'), nitroBar = nitroEl.querySelector('.n-bar i'), nitroName = nitroEl.querySelector('.n-name');
let nitroShown = '';
function nitroFrame(now) {
  const on = car.nitroOn && state === 'playing';
  if (on) { nitroAt = now; if (timer.running) runNitro = true; }
  audio.nitro(on);
  chase.boost = on;
  const allowed = nitroAllowed(), cls = !allowed ? 'off' : on ? 'on' : car.nitroFuel < NITRO.min ? 'low' : '';
  if (cls !== nitroShown) { nitroShown = cls; nitroEl.className = cls; nitroName.textContent = allowed ? 'Nitro' : 'No nitro in timed runs'; }
  nitroBar.style.width = (car.nitroFuel * 100).toFixed(1) + '%';
}
function readInput() {
  if (DEV && window.__rpFrozen) return;
  const inp = car.input;
  if (flying || state !== 'playing') { Object.assign(inp, { throttle: 0, brake: 0, steer: 0, handbrake: false, pitch: 0, roll: 0, nitro: false }); return; }
  if (race.frozen) { Object.assign(inp, { throttle: 0, brake: 0, steer: 0, handbrake: true, pitch: 0, roll: 0, nitro: false }); return; }
  const up = down('KeyW', 'ArrowUp') ? 1 : 0;
  const dn = down('KeyS', 'ArrowDown') ? 1 : 0;
  const left = down('KeyA', 'ArrowLeft') ? 1 : 0;
  const right = down('KeyD', 'ArrowRight') ? 1 : 0;
  inp.throttle = up;
  inp.brake = dn;
  inp.steer = left - right;
  inp.handbrake = down('Space');
  inp.nitro = down('ShiftLeft', 'ShiftRight') && nitroAllowed();
  // in the air W / S flip and A / D roll, but only keys pressed after take-off: holding the throttle
  // (or steering) over a jump mustn't flip you. Let go and press again to flip.
  const inAir = car.grounded === 0 && car.airTime > 0.05;
  if (!inAir) carried.clear();
  else if (!keysInAir) for (const k of keys) carried.add(k);
  keysInAir = inAir;
  const fresh = (...codes) => codes.some((c) => keys.has(c) && !carried.has(c)) ? 1 : 0;
  inp.pitch = fresh('KeyW', 'ArrowUp') - fresh('KeyS', 'ArrowDown');
  inp.roll = fresh('KeyA', 'ArrowLeft') - fresh('KeyD', 'ArrowRight');
}
const carried = new Set();     // keys already held when the car left the ground (see readInput)
let keysInAir = false;

function resetCar(toSpawn) {
  if (toSpawn) {
    timer.cancel(); timer.jump();
    car.reset({ x: map.spawn.x, y: groundAt(map.spawn.x, map.spawn.z, map.spawn.y ?? Infinity) + rideHeight(spec) + 0.2, z: map.spawn.z }, map.spawn.heading);
  } else {
    const p = car.body.translation();
    car.reset({ x: p.x, y: groundAt(p.x, p.z, p.y + 1) + rideHeight(spec) + 0.3, z: p.z }, car.yaw());
  }
  chase.snap();
}
// R: back to the start of the line you're on (or last picked) and cancel the clock
function restartLine() {
  if (!map.lines.length) { resetCar(false); return; }       // free-drive map: just put the car back on its wheels
  const i = timer.line ? map.lines.findIndex((l) => l.key === timer.line.key) : rideIdx;
  const s = map.lines[i < 0 ? rideIdx : i].start;
  if (timer.running) runMsg(`<div class="r-name">${esc(timer.line.name)}</div><div class="r-sub">Restarted</div>`, 1.2);
  timer.cancel(); timer.jump();
  car.reset({ x: s.x, y: groundAt(s.x, s.z, s.y ?? Infinity) + rideHeight(spec) + 0.3, z: s.z }, s.heading);
  capturePose(curPos, curQuat); prevPos.copy(curPos); prevQuat.copy(curQuat);
  chase.snap();
}

// ---------------------------------------------------------------- per-frame helpers
const carQuat = new THREE.Quaternion();
const prevPos = new THREE.Vector3(), prevQuat = new THREE.Quaternion();
const curPos = new THREE.Vector3(), curQuat = new THREE.Quaternion();
function capturePose(pos, quat) {
  const t = car.body.translation(), r = car.body.rotation();
  pos.set(t.x, t.y, t.z); quat.set(r.x, r.y, r.z, r.w);
}
spawnVehicle(vehicleIdx, map.spawn, map.spawn.heading);

function updateWheels() {
  const v = car.vehicle;
  for (let i = 0; i < 4; i++) {
    const c = v.wheelChassisConnectionPointCs(i);
    const len = v.wheelSuspensionLength(i) ?? spec.wheels.rest;
    const w = carVis.wheels[i];
    w.steer.position.set(c.x, c.y - len, c.z);
    w.steer.rotation.y = v.wheelSteering(i) ?? 0;
    w.spin.rotation.x = v.wheelRotation(i) ?? 0;
  }
}

// body lean: roll outward in corners, squat when accelerating, dive when braking (visual only)
const lean = { roll: 0, rollV: 0, pitch: 0, pitchV: 0, lastFwd: 0, accF: 0, accL: 0 };
function updateLean(dt) {
  if (dt <= 0) return;
  const lv = car.body.linvel(), av = car.body.angvel(), q = car.body.rotation();
  const fx = 2 * (q.x * q.z + q.w * q.y), fz = 1 - 2 * (q.x * q.x + q.y * q.y);   // car forward (x,z)
  const fwdSpeed = lv.x * fx + lv.z * fz;
  const grounded = car.grounded >= 2;
  const accF = grounded ? (fwdSpeed - lean.lastFwd) / dt : 0;
  lean.lastFwd = fwdSpeed;
  const accL = grounded ? Math.hypot(lv.x, lv.z) * av.y : 0;          // sideways (cornering) acceleration
  lean.accF += (accF - lean.accF) * Math.min(1, dt * 8);
  lean.accL += (accL - lean.accL) * Math.min(1, dt * 8);
  const targetRoll = Math.max(-0.085, Math.min(0.085, lean.accL * 0.007));
  const targetPitch = Math.max(-0.05, Math.min(0.06, -lean.accF * 0.006));
  // landing: the body dips on its springs and wobbles a couple of times (the physics soaks up the hit)
  if (car.airTime === 0 && lean.air > 0.3) { lean.pitchV += Math.min(1.1, 0.35 + lean.air * 0.25) * (Math.random() < 0.5 ? 1 : 0.7); lean.rollV += (Math.random() - 0.5) * 0.8; }
  lean.air = car.airTime;
  // springy so it settles with a little bounce
  lean.rollV += ((targetRoll - lean.roll) * 120 - lean.rollV * 14) * dt;
  lean.pitchV += ((targetPitch - lean.pitch) * 120 - lean.pitchV * 14) * dt;
  lean.roll += lean.rollV * dt;
  lean.pitch += lean.pitchV * dt;
  carVis.body.rotation.set(lean.pitch, 0, lean.roll);
  // vehicle-specific animation (suspension arms, rider)
  carVis.update?.({ dt, steer: car.steerAngle, accL: lean.accL, air: car.airTime > 0.15, throttle: car.input.throttle, brake: car.input.brake });
  // cockpit: the steering wheel turns with the front wheels; in first person the driver's head is hidden
  const cp = carVis.cockpit;
  if (cp) {
    if (cp.wheel) cp.wheel.rotation.z = -(car.steerAngle ?? 0) * 3.2;
    const fp = state === 'playing' && camMode === 1 && !flying;
    for (const o of cp.hide || []) o.visible = !fp;
    weather.shelter = fp && !cp.hide?.length ? 1.7 : 0;                 // closed cab: no rain inside it
  }
}

const tmpM = new THREE.Matrix4(), tmpV = new THREE.Vector3(), tmpQ = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1);
function syncBales() {
  phys.bales.forEach((b, i) => {
    if (b.isSleeping()) return;
    const t = b.translation(), r = b.rotation();
    tmpM.compose(tmpV.set(t.x, t.y, t.z), tmpQ.set(r.x, r.y, r.z, r.w), one);
    map.baleMesh.setMatrixAt(i, tmpM);
    map.baleMesh.instanceMatrix.needsUpdate = true;
  });
}

let wasAir = 0;
const airEl = document.getElementById('air');
let airHide = 0;
function effects(dt) {
  const v = car.vehicle;
  const lv = car.body.linvel();
  const speed = Math.hypot(lv.x, lv.z);
  const slide = car.input.handbrake || Math.abs(car.speed) < speed * 0.85;
  for (let i = 0; i < 4; i++) {
    if (!v.wheelIsInContact(i)) continue;
    const p = v.wheelContactPoint(i);
    if (!p) continue;
    if (map.cleanAt?.(p.x, p.z)) continue;          // no dust off concrete
    const dirty = map.dirtAt(p.x, p.z, p.y);
    const rate = (speed > 5 ? speed * 0.25 : 0) + (slide && speed > 3 ? 6 : 0) + (car.input.throttle && speed < 8 ? 3 : 0);
    const n = rate * dt * (0.2 + dirty * 0.8) * (i >= 2 ? 1.6 : 0.6);
    const count = Math.floor(n) + (Math.random() < n % 1 ? 1 : 0);
    for (let k = 0; k < count; k++) {
      dust.emit(p.x + (Math.random() - 0.5) * 0.4, p.y + 0.15, p.z + (Math.random() - 0.5) * 0.4,
        -lv.x * 0.15 + (Math.random() - 0.5) * 2, 0.6 + Math.random() * 1.2, -lv.z * 0.15 + (Math.random() - 0.5) * 2,
        dirty > 0.3 ? 1.3 : 0.8, dirty > 0.3 ? 1.6 : 0.8);
    }
  }
  // tyre smoke: drifting, handbrake slides and wheelspin
  {
    const q = car.body.rotation();
    const lx = 1 - 2 * (q.y * q.y + q.z * q.z), lz = 2 * (q.x * q.z - q.w * q.y);      // car's left axis
    const side = Math.abs(lv.x * lx + lv.z * lz);
    let amt = Math.max(0, (side - 2.5) / 6) + car.drift * 0.6;
    if (car.input.handbrake && speed > 4) amt += 0.6;
    const spin = car.input.throttle && speed < 9 ? 0.8 * (1 - speed / 9) : 0;
    amt = Math.min(1.5, amt + spin);
    if (amt > 0.05) {
      for (let i = 2; i < 4; i++) {
        if (!v.wheelIsInContact(i)) continue;
        const p = v.wheelContactPoint(i);
        if (!p) continue;
        const n = amt * 34 * dt;
        const count = Math.floor(n) + (Math.random() < n % 1 ? 1 : 0);
        for (let k = 0; k < count; k++) {
          smoke.emit(p.x + (Math.random() - 0.5) * 0.5, p.y + 0.25, p.z + (Math.random() - 0.5) * 0.5,
            lv.x * 0.3 + (Math.random() - 0.5) * 2.5, 0.4 + Math.random() * 0.9, lv.z * 0.3 + (Math.random() - 0.5) * 2.5,
            1.0 + spec.wheels.radius, 2.6);
        }
      }
    }
  }
  // landing puff + air time callout
  if (car.grounded > 0 && wasAir > 0.6) {
    const p = car.body.translation();
    for (let k = 0; k < (map.cleanAt?.(p.x, p.z) ? 0 : 26); k++) {
      const a = Math.random() * Math.PI * 2;
      dust.emit(p.x + Math.cos(a) * 1.5, groundAt(p.x, p.z, p.y) + 0.2, p.z + Math.sin(a) * 1.8,
        Math.cos(a) * 4 + lv.x * 0.2, 0.5 + Math.random(), Math.sin(a) * 4 + lv.z * 0.2, 1.8, 1.8);
    }
    airEl.textContent = (airTricks.length ? trickText() + ' · ' : '') + `AIR ${wasAir.toFixed(1)}s`;
    airEl.classList.add('show');
    airHide = 1.6;
  }
  if (car.grounded > 0) airTricks = [];
  wasAir = car.airTime;
  if (airHide > 0 && (airHide -= dt) <= 0) airEl.classList.remove('show');
  // a trick just finished (or was landed on the last bit of it)
  if (car.trick) {
    if (car.trick.ok) {
      airTricks.push(car.trick.name);
      airEl.textContent = trickText() + '!';
      airEl.classList.add('show'); airHide = 1.4;
      audio.chime('letter');
    }
    car.trick = null;
  }
}
let airTricks = [];
function trickText() {
  // "Front flip", "Front flip x2", "Backflip + Front flip"
  const out = [];
  for (const n of airTricks) { const last = out.at(-1); if (last && last.n === n) last.c++; else out.push({ n, c: 1 }); }
  return out.map((o) => (o.c > 1 ? `${o.n} x${o.c}` : o.n)).join(' + ').toUpperCase();
}

// keep the shadow box centred just ahead of the camera, snapped to texels to stop shimmering
const focus = new THREE.Vector3(), fwd = new THREE.Vector3();
function updateSun() {
  camera.getWorldDirection(fwd);
  fwd.y = 0; fwd.normalize();
  focus.copy(camera.position).addScaledVector(fwd, Q.shadowRange * 0.5);
  const texel = (Q.shadowRange * 2) / Q.shadowMap;
  focus.x = Math.round(focus.x / texel) * texel;
  focus.z = Math.round(focus.z / texel) * texel;
  focus.y = map.heightAt(focus.x, focus.z);
  sun.target.position.copy(focus);
  sun.position.copy(focus).addScaledVector(weather.lightDir || sunDir, 300);
}

// ---------------------------------------------------------------- sound
let sinceLanding = 1;
function detectImpacts(pv, wasGrounded, airBefore) {
  const v = car.body.linvel();
  sinceLanding += STEP;
  if (wasGrounded === 0 && car.grounded > 0 && airBefore > 0.25) {
    audio.land(Math.min(1, Math.max(0, -pv.y) / 11));
    sinceLanding = 0;
  }
  const dv = Math.hypot(v.x - pv.x, v.y - pv.y + 9.81 * STEP, v.z - pv.z);
  const q = car.body.rotation(), upY = 1 - 2 * (q.x * q.x + q.z * q.z);
  // big landings wheels-down are soaked up by the suspension: thud, not crash
  if (dv > (sinceLanding < 0.35 ? (upY > 0.55 ? 14 : 6) : 1.6)) audio.crash(Math.min(1, dv / 9));
}

const muteEl = document.getElementById('mute');
// on-screen Menu button: does what Esc does (some players don't know about Esc). It never takes the
// keyboard focus, so Space (handbrake) can't press it again by accident
{
  const b = document.getElementById('menuBtn');
  b.addEventListener('pointerdown', (e) => e.preventDefault());
  b.addEventListener('click', (e) => { e.preventDefault(); b.blur(); if (state === 'playing') onEscape(); });
}
function updateMuteLabel() { muteEl.textContent = audio.muted ? 'Muted' : ''; muteEl.style.display = audio.muted ? '' : 'none'; }
updateMuteLabel();

function soundUpdate(dt) {
  const v = car.vehicle, lv = car.body.linvel(), q = car.body.rotation();
  const hSpeed = Math.hypot(lv.x, lv.z);
  let contact = 0, dirt = 0;
  for (let i = 0; i < 4; i++) {
    if (!v.wheelIsInContact(i)) continue;
    contact++;
    const p = v.wheelContactPoint(i);
    if (p) dirt += map.dirtAt(p.x, p.z, p.y);
  }
  dirt = contact ? dirt / contact : 0;
  // sideways speed = sliding
  const lx = 1 - 2 * (q.y * q.y + q.z * q.z), lz = 2 * (q.x * q.z - q.w * q.y); // car's left axis (x,z)
  const side = Math.abs(lv.x * lx + lv.z * lz);
  let slide = Math.max(0, (side - 1.5) / 5);
  if (car.input.handbrake && hSpeed > 4) slide += 0.5;
  if (car.input.throttle && hSpeed < 7 && contact) slide += 0.45 * (1 - hSpeed / 7);   // wheelspin on launch
  audio.update(dt, {
    speed: car.speed, hSpeed, throttle: car.input.throttle, brake: car.input.brake,
    grounded: contact >= 2, handbrake: car.input.handbrake, contact: contact / 4, dirt, slide,
  });
  const st = audio.state;
  gearEl.textContent = st.gear === -1 ? 'R' : st.gear;
  const lim = audio.gearbox.c.limit;
  rpmEl.style.width = `${Math.min(100, (st.rpm / lim) * 100)}%`;
  rpmEl.classList.toggle('red', st.rpm > lim - 600);
}
const gearEl = document.getElementById('gear'), rpmEl = document.getElementById('rpmfill');

// ---------------------------------------------------------------- loop
const STEP = 1 / 60;
let acc = 0, last = performance.now();
const fpsEl = document.getElementById('fps'), kmhEl = document.getElementById('kmh');
let frames = 0, fpsT = 0, slowT = 0, stuckT = 0, stuckTipAt = 0;

// ---------------------------------------------------------------- flip tutorial: the first real air, time slows and a card shows the keys
let timeScale = 1, tut = null;
const tutEl = document.getElementById('tut');
function tutorialFrame(dt, p) {
  if (tut) {
    tut.t += dt;
    // ease time down to slow-mo, then hold, then back to normal
    const target = tut.ending ? 1 : 0.18;
    timeScale += (target - timeScale) * Math.min(1, dt * 8);
    if (!tut.ending && (car.input.pitch || car.input.roll)) endTutorial(true);       // (they've started a trick)
    if (!tut.ending && (tut.t > 4 || car.grounded > 0 || state !== 'playing')) endTutorial(false);
    if (tut.ending && Math.abs(timeScale - 1) < 0.02) { timeScale = 1; tut = null; }
    return;
  }
  if (state !== 'playing' || flying || race.riding || localStorage.getItem('rp-flip-tut')) return;
  // only for a proper bit of air: well off the ground and still going up (time to do a flip)
  if (car.airTime > 0.2 && p.y - groundAt(p.x, p.z, p.y) > 3.5 && car.body.linvel().y > 1.5) {
    localStorage.setItem('rp-flip-tut', '1');
    tut = { t: 0, ending: false };
    tutEl.classList.add('show');
  }
}
function endTutorial(flipped) {
  if (!tut || tut.ending) return;
  tut.ending = true;
  tutEl.classList.remove('show');
  if (flipped) localStorage.setItem('rp-flip-tut', '1');
}

function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  requestAnimationFrame(frame);

  if (state === 'garage') { garage.render(dt); return; }

  readInput();
  acc += dt * timeScale;
  let steps = 0;
  if ((DEV && window.__rpPause) || state !== 'playing') acc = 0;
  while (acc >= STEP && steps < 5) {
    prevPos.copy(curPos); prevQuat.copy(curQuat);
    const pv = car.body.linvel(), wasGrounded = car.grounded, airBefore = car.airTime;
    const cp = car.body.translation();
    car.surfaceGrip = (map.gripAt ? map.gripAt(cp.x, cp.z) : 1) * weather.grip;   // snow and sandstorms are slippy (rain isn't)
    car.step(STEP);
    if (race.frozen) { const v = car.body.linvel(); car.body.setLinvel({ x: v.x * 0.8, y: v.y, z: v.z * 0.8 }, true); }   // parked on the grid
    mp.stepPhysics(STEP);
    traffic?.step(STEP, car);
    world.step();
    if (timer.running) guard.step(car, STEP);
    detectImpacts(pv, wasGrounded, airBefore);
    capturePose(curPos, curQuat);
    acc -= STEP; steps++;
  }
  if (steps === 5) acc = 0;
  if (steps === 0) mp.stepPhysics(dt);       // keep other players moving while we're paused

  // auto-recover: stuck upside down, fell off the world, or left the map
  const p = car.body.translation();
  if (state === 'playing' && car.upsideDownTime > 2) resetCar(false);
  tutorialFrame(dt, p);
  if (state === 'playing' && !flying && !localStorage.getItem('rp-cam-tip')) {
    camTipT += dt;
    if (camTipT > 40) {
      localStorage.setItem('rp-cam-tip', '1');
      camLabel.innerHTML = 'Press <kbd>C</kbd> to try the cinematic camera';
      camLabel.classList.add('show'); clearTimeout(camLabelT); camLabelT = setTimeout(() => camLabel.classList.remove('show'), 5000);
    }
  }
  // beached on something (wheels off the ground, not moving): remind them R gets them out
  if (state === 'playing' && !flying && Math.abs(car.speed) < 0.6 && car.grounded < 3 && car.airTime === 0 && car.upsideDownTime === 0) stuckT += dt; else stuckT = 0;
  if (stuckT > 2.5 && performance.now() > stuckTipAt) {
    stuckTipAt = performance.now() + 12000;
    camLabel.textContent = map.lines.length ? 'Stuck? Press R' : 'Stuck? Press R to reset';
    camLabel.classList.add('show'); clearTimeout(camLabelT); camLabelT = setTimeout(() => camLabel.classList.remove('show'), 2500);
  }
  const edge = map.size / 2 - 3;
  if (p.y < map.heightAt(p.x, p.z) - 15 || Math.abs(p.x) > edge || Math.abs(p.z) > edge) { if (map.lines.length) restartLine(); else resetCar(true); }

  // interpolate between physics steps for smooth motion
  const a = acc / STEP;
  carPos.lerpVectors(prevPos, curPos, a);
  carQuat.slerpQuaternions(prevQuat, curQuat, a);
  carVis.root.position.copy(carPos);
  carVis.root.quaternion.copy(carQuat);
  updateContactShadow();
  updateWheels();
  updateLean(dt);
  syncBales();
  mp.render(dt, state === 'playing' || state === 'lines');
  const hornOn = state === 'playing' && keys.has('KeyE');
  if (hornOn !== hornWas) { audio.horn(hornOn); hornWas = hornOn; }
  mp.sendLocal(dt, { pos: carPos, quat: carQuat, vel: car.body.linvel(), wy: car.body.angvel().y, steer: car.steerAngle ?? 0,
    wheelY: carVis.wheels.map((w) => w.steer.position.y), air: car.airTime > 0.15, horn: hornOn, resets: car.resets ?? 0 });
  effects(dt);
  timerFrame(dt * timeScale);
  goFrame();
  race.update(carPos);
  if (state === 'lines') ui.setHostBtn(...race.hostButton());          // (always there: greyed out with the reason when you can't)
  soundUpdate(dt);
  dust.update(dt, renderer.domElement.height / Q.pixelRatio);
  smoke.update(dt, renderer.domElement.height / Q.pixelRatio);

  const lv = car.body.linvel();
  if (MENU_STATES.has(state)) orbitCamera(dt);
  else if (state === 'lines') lineCamera(dt);
  else if (state === 'playing') {
    if (flying) fly.update(dt);
    else if (camMode === 2) cine.update(dt, carPos, carQuat, lv);
    else chase.update(dt, carPos, carQuat, lv, car.speed);
  }
  weather.update(dt, camera.position, audio);
  const wl = weather.label, wt = `${wl.icon} ${wl.text}`;
  if (wt !== wxText) { wxText = wt; wxEl.textContent = wt; }
  updateSun();
  map.update(camera.position);
  map.setNight?.(weather.night);
  traffic?.render(camera.position);
  sky.position.copy(camera.position);       // the sky box travels with you (out near the map edge you used to leave it: black sky)
  renderer.render(scene, camera);

  kmhEl.textContent = Math.round(Math.abs(car.speed) * 3.6);
  nitroFrame(now);
  frames++; fpsT += dt;
  if (fpsT >= 0.5) {
    const fps = frames / fpsT;
    fpsEl.textContent = `${Math.round(fps)} fps`; frames = 0; fpsT = 0;
    // running slowly on High graphics? suggest Low, once
    if (state === 'playing' && quality === 'high' && !localStorage.getItem('rp-slow-tip')) {
      slowT = fps < 28 ? slowT + 0.5 : Math.max(0, slowT - 0.5);
      if (slowT >= 8) { localStorage.setItem('rp-slow-tip', '1'); mp.toast('Running slow? Try Graphics: Low in Settings (Esc)', 7); }
    }
  }
}
requestAnimationFrame((t) => { last = t; frame(t); });

// menus and HUD scale with the window: 1 at 1366 x 768, bigger on big screens, a bit smaller on small ones
const uiScale = () => document.documentElement.style.setProperty('--ui', Math.min(1.6, Math.max(innerHeight < 560 ? 0.6 : 0.78, Math.min(innerWidth / 1366, innerHeight / 768))).toFixed(3));
uiScale();
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  uiScale();
});
// switching tab or window mid-drive pauses the game, so you don't come back to a crash
document.addEventListener('visibilitychange', () => { if (document.hidden && state === 'playing') setState('paused'); });
// phones and tablets: say it needs a keyboard
if (matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches) document.getElementById('touchnote').hidden = false;

// ---------------------------------------------------------------- menus
// states: name → menu → maps → playing ⇄ paused.  garage + settings open from menu or pause.
var state = 'menu';
const MENU_STATES = new Set(['name', 'menu', 'maps', 'settings-menu']);
let returnTo = 'menu';                      // where garage / settings go back to
const hintEl = document.getElementById('hint');
if (map.freeride) document.body.classList.add('freeride');

// ---------------------------------------------------------------- controls panel (bottom left, H hides it)
// open unless you've hidden it (on short screens it starts hidden: it would cover half the view)
let controlsOpen = localStorage.getItem('rp-controls') ? localStorage.getItem('rp-controls') !== 'hidden' : innerHeight >= 560;
function renderControls() {
  const k = (...keys) => keys.map((x) => `<kbd>${x}</kbd>`).join('');
  const row = (keys, label, cls = '') => `<div class="c-row ${cls}"><span class="c-keys">${keys}</span><span>${label}</span></div>`;
  if (!controlsOpen) { hintEl.innerHTML = `<div class="c-closed">${k('H')} Controls</div>`; hintEl.classList.add('closed'); return; }
  hintEl.classList.remove('closed');
  hintEl.innerHTML = `
    <div class="c-head"><span>Controls</span><span class="c-hide">${k('H')} hide</span></div>
    ${row('<kbd class="wide">W A S D</kbd>', 'Drive')}
    ${row(k('Space'), 'Handbrake')}
    ${row(k('C'), `Camera: <b>${['Chase', 'First person', 'Cinematic'][camMode]}</b>`, 'c-cam')}
    ${row(k('R'), map.lines.length ? 'Restart line' : 'Reset car')}
    ${row(k('E'), 'Horn')}
    ${row('<kbd class="wide">Shift</kbd>', 'Nitro <span class="c-dim">(not in timed runs)</span>')}
    ${chat.enabled ? row(k('T'), 'Chat') : ''}
    ${row('<kbd class="wide">Drag</kbd>', 'Look around')}
    ${row('<kbd class="wide">W S</kbd>', 'Flip <span class="c-dim">(hold, in the air)</span>', 'c-flip')}
    ${row('<kbd class="wide">A D</kbd>', 'Barrel roll <span class="c-dim">(hold, in the air)</span>', 'c-flip')}
    ${map.lines.length ? row(k('Tab'), 'Best times') + row(k('G'), 'Ghost') : ''}
    ${row(k('Esc'), 'Pause')}`;
}
renderControls();
// first few drives: nudge them towards the cinematic camera once
let camTipT = 0;
const garage = createGarage(renderer, envMap, VEHICLES);
let garageIdx = vehicleIdx;
let orbitA = 0.6;
function orbitCamera(dt) {
  orbitA += dt * 0.045;
  const o = map.menuOrbit;
  camera.position.set(o.target[0] + Math.cos(orbitA) * o.radius, o.height, o.target[2] + Math.sin(orbitA) * o.radius);
  camera.lookAt(o.target[0], o.target[1], o.target[2]);
  if (camera.fov !== 55) { camera.fov = 55; camera.updateProjectionMatrix(); }
}

// ---------------------------------------------------------------- lines picker: the camera flies along each line
let lineIdx = 0, lineT = 0, rideIdx = 0, ridden = false;
const lcPos = new THREE.Vector3(), lcLook = new THREE.Vector3(), lcWantP = new THREE.Vector3(), lcWantL = new THREE.Vector3();
function showLines(first = null) {
  // start on the line nearest the car (or a given one)
  const p = car.body.translation();
  let best = 0, bd = Infinity;
  if (first === null) map.lines.forEach((l, i) => { for (let k = 0; k < l.path.length; k += 5) { const q = l.path[k], d = (q[0] - p.x) ** 2 + (q[2] - p.z) ** 2; if (d < bd) { bd = d; best = i; } } });
  else best = first;
  lineIdx = best; lineT = 0;
  lcPos.copy(camera.position);
  camera.getWorldDirection(lcLook).multiplyScalar(30).add(camera.position);
  ui.setLine(map.lines[lineIdx], lineIdx, map.lines.length);
  ui.setLineBoard(pickerHtml(map.lines[lineIdx]));
}
function lineStep(d) {
  lineIdx = (lineIdx + d + map.lines.length) % map.lines.length;
  lineT = 0;
  ui.setLine(map.lines[lineIdx], lineIdx, map.lines.length);
  ui.setLineBoard(pickerHtml(map.lines[lineIdx]));
}
function lineRide() {
  race.leave();
  rideIdx = lineIdx; ridden = true;
  const s = map.lines[lineIdx].start;
  car.reset({ x: s.x, y: groundAt(s.x, s.z, s.y ?? Infinity) + rideHeight(spec) + 0.3, z: s.z }, s.heading);
  capturePose(curPos, curQuat); prevPos.copy(curPos); prevQuat.copy(curQuat);
  timer.cancel(); timer.jump();
  setState('playing');
}
function lineCamera(dt) {
  const path = map.lines[lineIdx].path, total = (path.length - 1) * 4;
  lineT += dt * 24;
  if (lineT > total) lineT = 0;
  const f = lineT / 4, i = Math.min(path.length - 2, Math.floor(f)), t = f - i, a = path[i], b = path[i + 1];
  const px = a[0] + (b[0] - a[0]) * t, py = a[1] + (b[1] - a[1]) * t, pz = a[2] + (b[2] - a[2]) * t;
  const ah = path[Math.min(path.length - 1, i + 8)], look = path[Math.min(path.length - 1, i + 16)];
  let dx = ah[0] - px, dz = ah[2] - pz;
  const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
  // behind, to one side and above the point, looking ahead along the line
  lcWantP.set(px - dx * 38 + dz * 16, Math.max(py, ah[1]) + 15, pz - dz * 38 - dx * 16);
  lcWantP.y = Math.max(lcWantP.y, groundAt(lcWantP.x, lcWantP.z) + 10);
  lcWantL.set(look[0], look[1] + 1, look[2]);
  // fly over to it: rise up while far away so the move between lines reads as a swoop
  const far = lcPos.distanceTo(lcWantP);
  lcWantP.y += Math.min(140, far * 0.35);
  const k = 1 - Math.exp(-dt * 2.2);
  lcPos.lerp(lcWantP, k); lcLook.lerp(lcWantL, k);
  lcPos.y = Math.max(lcPos.y, groundAt(lcPos.x, lcPos.z) + 8);
  camera.position.copy(lcPos);
  camera.lookAt(lcLook);
  if (camera.fov !== 55) { camera.fov = 55; camera.updateProjectionMatrix(); }
}

const ui = createUI({
  name(n) { n = cleanName(n); localStorage.setItem('rp-name', n); ui.setName(n); setState('menu'); },
  go(target) {
    if (target === 'garage' || target === 'settings') returnTo = state;
    if (target === 'menu' && (state === 'paused')) { flying = fly.active = false; document.exitPointerLock?.(); mp.leave(); }
    if (target === 'garage') { garageIdx = vehicleIdx; showGarage(); }
    if (target === 'lines') showLines();
    setState(target === 'settings' ? (state === 'paused' ? 'settings-pause' : 'settings-menu') : target);
  },
  back() { onEscape(); },
  play(id) {
    if (!id || id === MAP_ID) { startGame(); return; }
    switchMap(id);
  },
  resume() { setState('playing'); },
  reset(toStart) { resetCar(toStart); setState('playing'); },
  garageStep: (d) => garageStep(d),
  lineStep: (d) => lineStep(d),
  lineRide: () => lineRide(),
  hostRace() {
    if (race.canJoin) { setState('playing'); race.join(); }
    else if (race.canHost) { lineRide(); race.host(map.lines[lineIdx]); }
  },
  garageSelect: () => garageSelect(),
  setting(k, v) {
    if (k === 'quality') {
      if (v !== quality) { localStorage.setItem('rp-quality', v); if (params.has('q')) location.search = ''; else location.reload(); }
    } else if (k === 'sound') { audio.setMuted(v === 'off'); updateMuteLabel(); }
    else if (k === 'fps') { localStorage.setItem('rp-fps', v); fpsEl.style.display = v === 'on' ? '' : 'none'; }
    else if (k === 'chat') { chat.setEnabled(v === 'on'); document.getElementById('chatBtn').hidden = v !== 'on'; renderControls(); }
    refreshSettings();
  },
});
function refreshSettings() {
  ui.setSettings({ quality, sound: audio.muted ? 'off' : 'on', fps: localStorage.getItem('rp-fps') === 'on' ? 'on' : 'off', chat: chat.enabled ? 'on' : 'off',
    pid: mp.t?.pid ?? null, admin: mp.isAdmin, mod: mp.isMod,
    note: 'Use Low on slower laptops. Changing graphics reloads the game.' });
}
function showGarage() {
  garage.show(garageIdx);
  ui.setGarage(VEHICLES[garageIdx], garageIdx, VEHICLES.length, garageIdx === vehicleIdx);
}
function garageStep(d) { garageIdx = (garageIdx + d + VEHICLES.length) % VEHICLES.length; showGarage(); }
function garageSelect() {
  if (returnTo === 'paused') {
    if (garageIdx !== vehicleIdx) { const p = car.body.translation(); spawnVehicle(garageIdx, p, car.yaw()); }
    setState('playing');
  } else {
    vehicleIdx = garageIdx;
    localStorage.setItem('rp-vehicle', VEHICLES[vehicleIdx].id);
    ui.setCarName(VEHICLES[vehicleIdx].name);
    showGarage();
    setTimeout(() => { if (state === 'garage') setState('menu'); }, 350);
  }
}
// free look: drag on the game with the mouse (or a finger) to look around
{
  let drag = null;
  renderer.domElement.addEventListener('pointerdown', (e) => {
    if (state !== 'playing' || camMode === 2 || flying || drag) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
    document.body.classList.add('looking');
  });
  addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    chase.drag(e.clientX - drag.x, e.clientY - drag.y);
    drag.x = e.clientX; drag.y = e.clientY;
  });
  const end = (e) => { if (!drag || e.pointerId !== drag.id) return; drag = null; chase.release(); document.body.classList.remove('looking'); };
  addEventListener('pointerup', end);
  addEventListener('pointercancel', end);
  renderer.domElement.addEventListener('contextmenu', (e) => e.preventDefault());
}

// entering a map opens the lines picker first, so new players see the lines straight away
let hintPending = false;
function startGame(toLines = true) {
  // spread players out round the start so they don't land on top of each other
  const a = Math.random() * Math.PI * 2, rr = 6 + Math.random() * 12;
  spawnVehicle(vehicleIdx, { x: map.spawn.x + Math.cos(a) * rr, z: map.spawn.z + Math.sin(a) * rr * 0.5 }, map.spawn.heading);
  mp.join(MAP_ID, me(), pendingGo?.lobby);
  flying = fly.active = false;
  startAudio();
  hintPending = true; ridden = false;
  document.getElementById('p-line').hidden = !map.lines.length;
  ui.setFreeride(!!map.freeride);
  if (toLines && map.lines.length) { showLines(0); setState('lines'); }
  else setState('playing');
}
function showHint() {
  hintPending = false;
  hintEl.classList.add('show');
  renderControls();
}
function onEscape() {
  if (state === 'playing') setState('paused');
  else if (state === 'paused') setState('playing');
  else if (state === 'garage' || state === 'settings-pause' || state === 'settings-menu') setState(returnTo);
  else if (state === 'lines') { if (ridden) setState('paused'); else { mp.leave(); setState('menu'); } }
  else if (state === 'maps') setState('menu');
  else if (state === 'name' && localStorage.getItem('rp-name')) setState('menu');
}
function setState(s) {
  state = s;
  if (s !== 'playing') chat.close();
  ui.setCarName(VEHICLES[vehicleIdx].name);
  keys.clear();
  if (s !== 'playing') document.exitPointerLock?.();
  const screen = s === 'playing' ? null : s.startsWith('settings') ? 'settings' : s;
  if (screen === 'settings') refreshSettings();
  ui.show(screen);
  document.body.classList.toggle('playing', s === 'playing');
  document.body.classList.toggle('paused', s === 'paused' || s === 'lines' || s === 'settings-pause' || (s === 'garage' && returnTo === 'paused'));
  audio.setActive(s === 'playing');
  const preview = MENU_STATES.has(s) || s === 'lines';
  scene.fog.near = preview ? 900 : fogNear; scene.fog.far = preview ? 2600 : fogFar;
  if (s === 'playing') { chase.snap(); cine.reset(); last = performance.now(); if (hintPending) showHint(); }
}

// map pictures for the map picker (saved images, so every map shows one)
for (const id of Object.keys(MAP_DEFS)) ui.setMapThumb(id, `assets/thumbs/${id}.jpg`);
// the free-drive map's card shows how today's word is going
// dev helper: renders the map's thumbnail view (used to make those images)
function renderThumb() {
  camera.position.set(...map.thumbView.pos); camera.lookAt(...map.thumbView.look); camera.fov = 50; camera.updateProjectionMatrix();
  updateSun();
  map.update(camera.position);
  sky.position.copy(camera.position);
  const fogFar = scene.fog.far, fogNear = scene.fog.near;
  scene.fog.near = 900; scene.fog.far = 2600;
  renderer.render(scene, camera);
  scene.fog.near = fogNear; scene.fog.far = fogFar;
  return renderer.domElement.toDataURL('image/jpeg', 0.82);
}
ui.setMapName(map.name);
// a different map: save the choice and reload straight into it
function switchMap(id) {
  localStorage.setItem('rp-map', id);
  sessionStorage.setItem('rp-autoplay', '1');
  if (params.has('map')) { params.set('map', id); location.search = params.toString(); } else location.reload();
}
const onlineEl = document.getElementById('online'), playersEl = document.getElementById('players');
// the "N online" pill opens a list of everyone online on every map. Players in your lobby get a
// Teleport button; players somewhere else (another map or lobby) get Go: it takes you to their map
// and lobby, then teleports you to them when they show up
const playersOpen = () => !playersEl.hidden;
const MAP_NAME = Object.fromEntries(MAPS.map((m) => [m.id, m.name]));
function drawPlayers() {
  const carName = (id) => VEHICLES.find((v) => v.id === id)?.name ?? '';
  const off = '';                                                    // (always there: using one in a race drops you out of it)
  const row = (name, car, btn) => `<div class="p-row"><div><div class="p-name">${esc(name)}</div><div class="p-car">${esc(carName(car))}</div></div>${btn}</div>`;
  const here = [...mp.remotes.values()].filter((p) => p.seen && !p.stale);
  // admins (you, set in the Firebase console) also get Block on everyone, and the blocked list
  const blk = (pid) => mp.isAdmin ? `<button class="mod${mp.mods.has(pid) ? ' on' : ''}" data-mod="${esc(pid)}" title="${mp.mods.has(pid) ? 'Mod: their game bans cheaters it catches (click to remove)' : 'Make a mod: their game will ban cheaters it catches'}">${mp.mods.has(pid) ? 'Mod ✓' : 'Mod'}</button><button class="blk" data-block="${esc(pid)}" title="Block from online play">Block</button>` : '';
  let html = `<div class="p-head">In your lobby</div>` + (here.length
    ? here.map((p) => row(p.info.name, p.info.car, `<span class="p-btns">${blk(p.pid)}<button data-pid="${esc(p.pid)}"${off}>Teleport</button></span>`)).join('')
    : `<div class="p-empty">No one else here yet</div>`);
  // everyone else, by map (your map's other lobbies first)
  const groups = new Map();
  for (const [pid, e] of mp.everyone) {
    if (mp.remotes.has(pid) || (e.map === MAP_ID && e.lobby === mp.lobby?.n)) continue;
    const key = e.map + '-' + e.lobby;
    if (!groups.has(key)) groups.set(key, { e, list: [] });
    groups.get(key).list.push([pid, e]);
  }
  const order = [...groups.values()].sort((a, b) => (b.e.map === MAP_ID) - (a.e.map === MAP_ID) || a.e.map.localeCompare(b.e.map) || a.e.lobby - b.e.lobby);
  for (const { e, list } of order) {
    html += `<div class="p-head">${esc(MAP_NAME[e.map] ?? e.map)}${e.map === MAP_ID || [...groups.values()].filter((g) => g.e.map === e.map).length > 1 ? ` · lobby ${e.lobby}` : ''}</div>`;
    html += list.map(([pid, p]) => row(p.name, p.car, `<span class="p-btns">${blk(pid)}<button class="go" data-go="${esc(pid)}"${off}>Go</button></span>`)).join('');
  }
  // players your game caught moving in ways no car can (hidden here); and, for admins, everyone's reports
  const whyText = (w) => (w === 'speed' ? 'too fast' : 'flying');
  if (mp.hidden.size) html += `<div class="p-head">Hidden (caught cheating)</div>` + [...mp.hidden].map(([pid, h]) =>
    row(h.name, null, `<span class="p-btns"><span class="p-why">${whyText(h.why)}</span>${blk(pid)}</span>`)).join('');
  const reps = [...mp.reports].filter(([pid]) => !mp.hidden.has(pid));
  if (mp.isAdmin && reps.length) html += `<div class="p-head">⚠ Reported by other players</div>` + reps.map(([pid, r]) =>
    row(r.name, null, `<span class="p-btns"><span class="p-why">${[...r.why].map(whyText).join(', ')} · ${r.n}×</span>${blk(pid)}<button class="unblk" data-clear="${esc(pid)}" title="Ignore these reports">Clear</button></span>`)).join('');
  if (mp.isAdmin && mp.blocked.size) {
    html += `<div class="p-head">Blocked</div>` + [...mp.blocked].map(([pid, name]) =>
      `<div class="p-row"><div><div class="p-name">${esc(name)}</div><div class="p-car">Can’t play online</div></div><button class="unblk" data-unblock="${esc(pid)}">Unblock</button></div>`).join('');
  }
  if (html !== playersEl._html) playersEl.innerHTML = playersEl._html = html;   // (only when it changes, so the buttons stay clickable)
}
const showPlayers = (on) => { playersEl.hidden = !on; document.body.classList.toggle('players-open', on); if (on) drawPlayers(); };
onlineEl.addEventListener('click', () => showPlayers(!playersOpen()));
playersEl.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-pid], button[data-go], button[data-block], button[data-unblock], button[data-clear], button[data-mod]');
  if (!btn) return;
  btn.blur();                                     // (so Space doesn't press it again)
  if (btn.dataset.block) {
    const pid = btn.dataset.block, name = mp.remotes.get(pid)?.info.name ?? mp.everyone.get(pid)?.name ?? mp.hidden.get(pid)?.name ?? mp.reports.get(pid)?.name ?? 'this player';
    if (confirm(`Block ${name}? They'll vanish for everyone and won't be able to play online, chat or set times until you unblock them.`)) { mp.block(pid); mp.toast(`Blocked ${name}`); }
    return;
  }
  if (btn.dataset.unblock) { mp.unblock(btn.dataset.unblock); mp.toast('Unblocked'); return; }
  if (btn.dataset.clear) { mp.clearReports(btn.dataset.clear); return; }
  if (btn.dataset.mod) {
    const pid = btn.dataset.mod, name = mp.remotes.get(pid)?.info.name ?? mp.everyone.get(pid)?.name ?? 'this player', on = mp.mods.has(pid);
    if (on) { mp.setMod(pid, false); mp.toast(`${name} isn’t a mod any more`); }
    else if (confirm(`Make ${name} a mod? Their game will ban anyone it catches flying or speeding. Only do this for people you trust.`)) { mp.setMod(pid, true); mp.toast(`${name} is a mod now`); }
    return;
  }
  if (btn.dataset.go) goToPlayer(btn.dataset.go); else teleportTo(btn.dataset.pid);
  showPlayers(false);
});
addEventListener('pointerdown', (e) => { if (playersOpen() && !e.target.closest('#onlineWrap')) showPlayers(false); });
// put the car a few metres behind another player, facing the same way. Cancels any line run.
function teleportTo(pid) {
  const p = mp.remotes.get(pid);
  if (!p || !p.seen || p.stale || state !== 'playing') return;
  race.quit();                                     // (teleporting away from a race drops you out of it)
  const f = new THREE.Vector3(0, 0, 1).applyQuaternion(p.quat);
  const yaw = Math.atan2(f.x, f.z), back = Math.hypot(f.x, f.z) > 0.2 ? 9 : 0;
  const x = p.pos.x - Math.sin(yaw) * back, z = p.pos.z - Math.cos(yaw) * back;
  if (timer.running) runMsg(`<div class="r-name">${esc(timer.line.name)}</div><div class="r-sub">Run cancelled: teleported</div>`, 1.5);
  timer.cancel(); timer.jump();
  car.reset({ x, y: groundAt(x, z, p.pos.y + 2) + rideHeight(spec) + 0.3, z }, yaw);
  mp.teleportedTo(pid);
  capturePose(curPos, curQuat); prevPos.copy(curPos); prevQuat.copy(curQuat);
  chase.snap();
  mp.toast(`Teleported to ${p.info.name}`);
}
let blockedSeen = 0;
// Go: to a player on another map (reload into that map, then their lobby) or in another lobby here
// (switch lobby). Once they show up in the new lobby, goFrame teleports you to them.
let pendingGo = null;
try {
  const g = JSON.parse(sessionStorage.getItem('rp-goto') || 'null');
  sessionStorage.removeItem('rp-goto');
  if (g && g.map === MAP_ID && Date.now() - g.at < 60000 && typeof g.pid === 'string' && Number.isInteger(g.lobby)) pendingGo = { ...g, race: typeof g.race === 'string' ? g.race : null, at: Date.now() };
} catch { /* nothing to go to */ }
function goToPlayer(pid) {
  const e = mp.everyone.get(pid);
  if (!e || state !== 'playing') return;
  goTo({ pid, name: e.name, map: e.map, lobby: e.lobby, at: Date.now() });
}
// go to a map and lobby (go.race: and join that race there, else teleport to go.pid)
function goTo(go) {
  race.quit();
  if (timer.running) { timer.cancel(); timer.jump(); }
  if (go.map === MAP_ID) {
    mp.leave(); pendingGo = go; mp.join(MAP_ID, me(), go.lobby);
    mp.toast(go.race ? `Joining ${go.name}’s race…` : `Going to ${go.name}…`);
    return;
  }
  sessionStorage.setItem('rp-goto', JSON.stringify(go));
  switchMap(go.map);
}
// the soonest race being hosted somewhere else that you can still get to in time
function otherRace() {
  if (!mp.joined || race.racing) return null;
  const now = race.now;
  let best = null;
  for (const [pid, a] of mp.raceAds) {
    if (a.map === MAP_ID && a.lobby === mp.lobby?.n) continue;             // (this lobby's own race has its own invite)
    const left = a.at - now - RACE_LOCK - (a.map === MAP_ID ? 2000 : 10000);   // (time to get there: switching map reloads the game)
    if (left > 0 && (!best || a.at < best.a.at)) best = { pid, a, left };
  }
  return best;
}
let adsSeen = new Set();
function goFrame() {
  // a new race somewhere else: say so once
  const b = mp.joined && otherRace();
  if (b && !adsSeen.has(b.a.id)) { adsSeen.add(b.a.id); mp.toast(`🏁 ${b.a.name} is hosting a race on ${b.a.lineName} · press J to join`, 4); }
  if (!pendingGo || !mp.joined || state !== 'playing') return;
  if (pendingGo.race) {                            // arrived to join a race: join it as soon as it shows up
    if (race.riding) { pendingGo = null; return; }
    if (race.race?.id === pendingGo.race) {
      if (race.canJoin) race.join(); else mp.toast('Too late: that race has already started', 4);
      pendingGo = null;
    } else if (Date.now() - pendingGo.at > 15000) { mp.toast('Couldn’t join that race: it may have been cancelled', 4); pendingGo = null; }
    return;
  }
  const p = mp.remotes.get(pendingGo.pid);
  if (p?.seen && !p.stale) { pendingGo = null; teleportTo(p.pid); return; }
  if (Date.now() - pendingGo.at > 20000) { mp.toast(`Couldn't find ${pendingGo.name}: they may have left or their lobby is full`, 4); pendingGo = null; }
}
mp.onChange = () => {
  chat.canSend = mp.joined;
  if (mp.joined && !chatTipShown) { chatTipShown = true; chat.system('💬 Press T (or the Chat button) to talk to everyone online, on every map'); }
  if (mp.blocked.size !== blockedSeen) { blockedSeen = mp.blocked.size; reboard(); }
  if (state.startsWith('settings')) refreshSettings();
  ui.setLobby(mp.statusText());
  onlineEl.textContent = mp.joined ? `${mp.total} online` : mp.status === 'connecting' ? 'Connecting…' : '';
  onlineEl.style.display = onlineEl.textContent ? '' : 'none';
  onlineEl.classList.toggle('drop', mp.joined);
  if (!mp.joined) showPlayers(false);
  else if (playersOpen()) drawPlayers();
};
mp.onChange();
fpsEl.style.display = localStorage.getItem('rp-fps') === 'on' ? '' : 'none';
ui.setCarName(VEHICLES[vehicleIdx].name);
const savedName = localStorage.getItem('rp-name');
if (savedName) ui.setName(cleanName(savedName));
setState(savedName ? 'menu' : 'name');
if (savedName && sessionStorage.getItem('rp-autoplay')) { sessionStorage.removeItem('rp-autoplay'); startGame(!pendingGo); }   // (going to a player: straight in, no lines picker)

document.getElementById('loading').classList.add('hide');
if (DEV) window.__rp = { race, ghost, weather, timer, lb, get boards() { return boards; }, renderer, setCam, cine, mp, renderThumb, lineStep, lineRide, setState: (x) => setState(x), get state() { return state; }, startGame: (toLines = false) => startGame(toLines), audio, map, camera, get car() { return car; }, get carVis() { return carVis; }, switchVehicle, setVehicle: (id) => { const p = car.body.translation(); spawnVehicle(VEHICLES.findIndex((v) => v.id === id), p, car.yaw()); }, keys, chase, fly, setFly: (v) => { flying = fly.active = v; }, resetCar, world, ff: (n, inp) => { for (let i = 0; i < n; i++) { Object.assign(car.input, inp); car.step(STEP); mp.stepPhysics(STEP); world.step(); } capturePose(curPos, curQuat); prevPos.copy(curPos); prevQuat.copy(curQuat); } }; // for debugging in the console

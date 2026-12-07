// How players talk to each other. Two versions with the same shape:
//   Firebase Realtime Database (the real thing)
//   BroadcastChannel (browser tabs on one computer, for testing: add ?net=local to the URL)
//
// transport.join(mapId, me)  -> { lobby, n } and starts events
// transport.send(stateString), transport.update(me), transport.leave()
// events: onPlayer(pid, info), onState(pid, string), onLeave(pid)
//
// Races (one at a time per lobby): race = { id, host, hn, line, at (server ms), riders: {pid: {n, c}}, results: {pid: {n, t, c}} }
// transport.now() server clock · raceHost(race) · raceRide(id, info) · raceUnride() · raceResult(id, r) · raceEnd()
// event: onRace(race | null)
// transport.say(text) tells the lobby something (e.g. "spelled DRIFT!") -> onSay(pid, text)

import { FIREBASE_CONFIG, MAX_PLAYERS } from './config.js';
import { getDb } from './firebase.js';

const newId = () => Math.random().toString(36).slice(2, 10);
const timeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${what} timed out`)), ms))]);

export function pickTransport(params) {
  if (params.get('net') === 'local' || params.has('debug')) return localTransport();   // (debug games never go online)
  if (FIREBASE_CONFIG) return firebaseTransport();
  return null;
}

function firebaseTransport() {
  let db, F, pid = null, base = null, unsubs = [], meRef, stateRef, raceRef, riderRef, offset = 0, race = null;
  const t = {
    kind: 'online', pid,
    onPlayer() {}, onState() {}, onLeave() {}, onRace() {}, onSay() {},
    now: () => Date.now() + offset,
    say(m) { if (base) F.set(F.ref(db, `${base}/feed/${pid}`), { m: String(m).slice(0, 60), t: F.serverTimestamp() }).catch(() => {}); },
    raceHost(r) { F.set(raceRef, r).catch(() => {}); F.onDisconnect(raceRef).remove(); },
    raceRide(id, info) {
      if (race?.id !== id) return;
      riderRef = F.ref(db, `${base}/race/riders/${pid}`);
      F.set(riderRef, { ...info, j: F.serverTimestamp() }).catch(() => {}); F.onDisconnect(riderRef).remove();
    },
    raceUnride() { if (riderRef) { F.onDisconnect(riderRef).cancel(); F.remove(riderRef).catch(() => {}); riderRef = null; } },
    raceResult(id, r) { if (race?.id === id) F.set(F.ref(db, `${base}/race/results/${pid}`), r).catch(() => {}); },
    raceEnd() { if (raceRef) { F.onDisconnect(raceRef).cancel(); F.remove(raceRef).catch(() => {}); } },
    async join(mapId, me) {
      if (!db) ({ F, db, uid: pid } = await timeout(getDb(), 10000, 'Loading'));
      t.pid = pid;                                   // your sign-in id: the rules only let you write your own entries
      // first lobby for this map with room in it
      let n = 1;
      for (; n < 50; n++) {
        const snap = await timeout(F.get(F.ref(db, `v2/lobbies/${mapId}-${n}/players`)), 8000, 'Connecting');
        if (snap.size < MAX_PLAYERS) break;
      }
      base = `v2/lobbies/${mapId}-${n}`;
      meRef = F.ref(db, `${base}/players/${pid}`);
      stateRef = F.ref(db, `${base}/state/${pid}`);
      await F.onDisconnect(meRef).remove();
      await F.onDisconnect(stateRef).remove();
      await F.set(meRef, { name: me.name, car: me.car, t: F.serverTimestamp() });
      const players = F.ref(db, `${base}/players`), states = F.ref(db, `${base}/state`);
      const each = (fn) => (snap) => { if (snap.key !== pid) fn(snap.key, snap.val()); };
      unsubs = [
        F.onChildAdded(players, each((k, v) => t.onPlayer(k, v))),
        F.onChildChanged(players, each((k, v) => t.onPlayer(k, v))),
        F.onChildRemoved(players, each((k) => t.onLeave(k))),
        F.onChildAdded(states, each((k, v) => t.onState(k, v))),
        F.onChildChanged(states, each((k, v) => t.onState(k, v))),
        F.onValue(F.ref(db, '.info/serverTimeOffset'), (s) => { offset = s.val() || 0; }),
        F.onValue(raceRef = F.ref(db, `${base}/race`), (s) => { race = s.val(); t.onRace(race); }),
        // shout-outs: only fresh ones (not whatever was said before we joined)
        ...['onChildAdded', 'onChildChanged'].map((ev) => F[ev](F.ref(db, `${base}/feed`), (s) => {
          const v = s.val();
          if (s.key !== pid && v && typeof v.m === 'string' && t.now() - (v.t || 0) < 15000) t.onSay(s.key, v.m);
        })),
      ];
      return { lobby: `${mapId}-${n}`, n };
    },
    send(s) { if (stateRef) F.set(stateRef, s).catch(() => {}); },
    update(me) { if (meRef) F.update(meRef, { name: me.name, car: me.car }).catch(() => {}); },
    leave() {
      if (race?.host === pid) t.raceEnd();
      unsubs.forEach((u) => u()); unsubs = [];
      t.raceUnride(); race = null;
      if (meRef) { F.onDisconnect(meRef).cancel(); F.onDisconnect(stateRef).cancel(); F.remove(meRef); F.remove(stateRef); }
      meRef = stateRef = null;
    },
  };
  return t;
}

function localTransport() {
  let ch = null, me = null, race = null;
  const pid = newId();
  const copy = () => race && JSON.parse(JSON.stringify(race));
  // race changes are applied here and posted to the other tabs, which apply them the same way
  const apply = (m) => {
    if (m.type === 'race') race = m.r;
    else if (m.type === 'raceEnd') race = null;
    else if (!race || race.id !== m.id) return;
    else if (m.type === 'rider') { race.riders = race.riders || {}; if (m.info) race.riders[m.pid] = m.info; else delete race.riders[m.pid]; }
    else if (m.type === 'result') { race.results = race.results || {}; race.results[m.pid] = m.r; }
    t.onRace(copy());
  };
  const post = (m) => { ch?.postMessage(m); apply(m); };
  const t = {
    kind: 'local', pid,
    onPlayer() {}, onState() {}, onLeave() {}, onRace() {}, onSay() {},
    now: () => Date.now(),
    say(m) { ch?.postMessage({ type: 'say', pid, m: String(m).slice(0, 60) }); },
    raceHost(r) { post({ type: 'race', r }); },
    raceRide(id, info) { post({ type: 'rider', id, pid, info: { ...info, j: Date.now() } }); },
    raceUnride() { if (race?.riders?.[pid]) post({ type: 'rider', id: race.id, pid, info: null }); },
    raceResult(id, r) { post({ type: 'result', id, pid, r }); },
    raceEnd() { post({ type: 'raceEnd' }); },
    async join(mapId, info) {
      me = info;
      ch = new BroadcastChannel(`rp-${mapId}`);
      ch.onmessage = ({ data: m }) => {
        if (m.pid === pid) return;
        if (m.type === 'hello' || m.type === 'info') { t.onPlayer(m.pid, m.info); if (m.type === 'hello') ch.postMessage({ type: 'info', pid, info: me }); }
        else if (m.type === 'state') t.onState(m.pid, m.s);
        else if (m.type === 'bye') { t.onLeave(m.pid); if (race?.host === m.pid) apply({ type: 'raceEnd' }); else if (race?.riders?.[m.pid]) apply({ type: 'rider', id: race.id, pid: m.pid, info: null }); }
        else if (m.type === 'say') t.onSay(m.pid, m.m);
        else if (m.type.startsWith('race') || m.type === 'rider' || m.type === 'result') apply(m);
        if (m.type === 'hello' && race) ch.postMessage({ type: 'race', r: race });
      };
      addEventListener('pagehide', () => ch?.postMessage({ type: 'bye', pid }));
      ch.postMessage({ type: 'hello', pid, info: me });
      return { lobby: `${mapId}-1`, n: 1 };
    },
    send(s) { ch?.postMessage({ type: 'state', pid, s }); },
    update(info) { me = info; ch?.postMessage({ type: 'info', pid, info }); },
    leave() { ch?.postMessage({ type: 'bye', pid }); ch?.close(); ch = null; race = null; },
  };
  return t;
}

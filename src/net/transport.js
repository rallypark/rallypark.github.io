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
//
// Presence (everyone online, on every map): while you're in a lobby you're listed under
// v2/presence/{you} = { n: name, c: car, m: map, l: lobby number }. event: onPresence({ pid: entry })
// join(mapId, me, lobby) tries that lobby number first (used to go to a player on another map).
//
// Chat (everyone online, every map): transport.chat(text) -> onChat(pid, { n: name, m: text, p: map }).
// Each player has one slot, v2/chat/{you} = { n, m, p, t }: a new message replaces your last one,
// and the rules only allow one every 1.5 s.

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
  let db, F, pid = null, base = null, unsubs = [], meRef, stateRef, raceRef, riderRef, presRef, chatRef, offset = 0, race = null, curMap = null, curName = '';
  const t = {
    kind: 'online', pid,
    onPlayer() {}, onState() {}, onLeave() {}, onRace() {}, onSay() {}, onPresence() {}, onChat() {},
    now: () => Date.now() + offset,
    chat(m) { if (chatRef) F.set(chatRef, { n: curName, m: String(m).slice(0, 100), p: curMap, t: F.serverTimestamp() }).catch(() => {}); },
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
    async join(mapId, me, want = null) {
      if (!db) ({ F, db, uid: pid } = await timeout(getDb(), 10000, 'Loading'));
      t.pid = pid;                                   // your sign-in id: the rules only let you write your own entries
      // the lobby asked for (to go to a friend) if it has room, else the first lobby for this map with room in it
      const room = async (k) => (await timeout(F.get(F.ref(db, `v2/lobbies/${mapId}-${k}/players`)), 8000, 'Connecting')).size < MAX_PLAYERS;
      let n = 1;
      if (want >= 1 && want < 50 && await room(want)) n = want;
      else for (; n < 50; n++) if (await room(n)) break;
      base = `v2/lobbies/${mapId}-${n}`;
      meRef = F.ref(db, `${base}/players/${pid}`);
      stateRef = F.ref(db, `${base}/state/${pid}`);
      await F.onDisconnect(meRef).remove();
      await F.onDisconnect(stateRef).remove();
      await F.set(meRef, { name: me.name, car: me.car, t: F.serverTimestamp() });
      // presence: who's online on every map
      presRef = F.ref(db, `v2/presence/${pid}`);
      await F.onDisconnect(presRef).remove();
      F.set(presRef, { n: me.name, c: me.car, m: mapId, l: n, t: F.serverTimestamp() }).catch(() => {});
      curMap = mapId; curName = me.name;
      chatRef = F.ref(db, `v2/chat/${pid}`);
      await F.onDisconnect(chatRef).remove();
      const players = F.ref(db, `${base}/players`), states = F.ref(db, `${base}/state`);
      const each = (fn) => (snap) => { if (snap.key !== pid) fn(snap.key, snap.val()); };
      unsubs = [
        F.onChildAdded(players, each((k, v) => t.onPlayer(k, v))),
        F.onChildChanged(players, each((k, v) => t.onPlayer(k, v))),
        F.onChildRemoved(players, each((k) => t.onLeave(k))),
        F.onChildAdded(states, each((k, v) => t.onState(k, v))),
        F.onChildChanged(states, each((k, v) => t.onState(k, v))),
        F.onValue(F.ref(db, '.info/serverTimeOffset'), (s) => { offset = s.val() || 0; }),
        F.onValue(F.ref(db, 'v2/presence'), (s) => t.onPresence(s.val() || {})),
        // chat: only fresh messages (not whatever was said before we joined)
        ...['onChildAdded', 'onChildChanged'].map((ev) => F[ev](F.ref(db, 'v2/chat'), (s) => {
          const v = s.val();
          if (s.key !== pid && v && t.now() - (v.t || 0) < 15000) t.onChat(s.key, v);
        })),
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
    update(me) {
      if (meRef) F.update(meRef, { name: me.name, car: me.car }).catch(() => {});
      if (presRef) F.update(presRef, { n: me.name, c: me.car, t: F.serverTimestamp() }).catch(() => {});
      curName = me.name;
    },
    leave() {
      if (race?.host === pid) t.raceEnd();
      unsubs.forEach((u) => u()); unsubs = [];
      t.raceUnride(); race = null;
      if (meRef) { F.onDisconnect(meRef).cancel(); F.onDisconnect(stateRef).cancel(); F.remove(meRef); F.remove(stateRef); }
      if (presRef) { F.onDisconnect(presRef).cancel(); F.remove(presRef).catch(() => {}); }
      if (chatRef) { F.onDisconnect(chatRef).cancel(); F.remove(chatRef).catch(() => {}); }
      meRef = stateRef = presRef = chatRef = null;
      t.onPresence({});
    },
  };
  return t;
}

function localTransport() {
  let ch = null, pch = null, cch = null, me = null, race = null, mine = null, pres = {};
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
    onPlayer() {}, onState() {}, onLeave() {}, onRace() {}, onSay() {}, onPresence() {}, onChat() {},
    now: () => Date.now(),
    chat(m) { if (mine) cch?.postMessage({ pid, v: { n: mine.n, m: String(m).slice(0, 100), p: mine.m } }); },
    say(m) { ch?.postMessage({ type: 'say', pid, m: String(m).slice(0, 60) }); },
    raceHost(r) { post({ type: 'race', r }); },
    raceRide(id, info) { post({ type: 'rider', id, pid, info: { ...info, j: Date.now() } }); },
    raceUnride() { if (race?.riders?.[pid]) post({ type: 'rider', id: race.id, pid, info: null }); },
    raceResult(id, r) { post({ type: 'result', id, pid, r }); },
    raceEnd() { post({ type: 'raceEnd' }); },
    async join(mapId, info) {
      me = info;
      // presence: every tab on every map shares one channel
      mine = { n: info.name, c: info.car, m: mapId, l: 1 };
      pres = { [pid]: mine };
      pch = new BroadcastChannel('rp-presence');
      pch.onmessage = ({ data: m }) => {
        if (m.pid === pid) return;
        if (m.e) pres[m.pid] = m.e; else delete pres[m.pid];
        if (m.hello && mine) pch.postMessage({ pid, e: mine });
        t.onPresence({ ...pres });
      };
      pch.postMessage({ pid, e: mine, hello: true });
      cch = new BroadcastChannel('rp-chat');
      cch.onmessage = ({ data: m }) => { if (m.pid !== pid) t.onChat(m.pid, m.v); };
      t.onPresence({ ...pres });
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
      addEventListener('pagehide', () => { ch?.postMessage({ type: 'bye', pid }); pch?.postMessage({ pid, e: null }); });
      ch.postMessage({ type: 'hello', pid, info: me });
      return { lobby: `${mapId}-1`, n: 1 };
    },
    send(s) { ch?.postMessage({ type: 'state', pid, s }); },
    update(info) {
      me = info; ch?.postMessage({ type: 'info', pid, info });
      if (mine) { mine = { ...mine, n: info.name, c: info.car }; pres[pid] = mine; pch?.postMessage({ pid, e: mine }); t.onPresence({ ...pres }); }
    },
    leave() {
      ch?.postMessage({ type: 'bye', pid }); ch?.close(); ch = null; race = null;
      pch?.postMessage({ pid, e: null }); pch?.close(); pch = null; mine = null; pres = {}; t.onPresence({});
      cch?.close(); cch = null;
    },
  };
  return t;
}

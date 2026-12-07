// Line leaderboards: everyone's best time on every line of a map, updated live.
// Online: Firebase at v2/times/{map}/{line}/{uid} = { n: name, t: ms, c: car } (uid = your anonymous sign-in id)
// Offline / ?net=local: kept in this browser (localStorage); other tabs see changes for testing.
//
// const lb = createLeaderboard(params)
// lb.watch(mapId, (boards) => ...)   boards = { lineKey: [{ uid, n, t, c }, ...fastest first] }
// lb.submit(mapId, lineKey, { n, t, c }) -> Promise<boolean> (true = it was a new best)

import { getDb } from './firebase.js';
import { FIREBASE_CONFIG } from './config.js';

function myUid() {
  const test = new URLSearchParams(location.search).get('uid');      // testing several players in one browser
  if (test) return test;
  let id = localStorage.getItem('rp-uid');
  if (!id) { id = Math.random().toString(36).slice(2, 12); localStorage.setItem('rp-uid', id); }
  return id;
}

function toBoards(val) {
  const out = {};
  for (const [line, runs] of Object.entries(val || {})) {
    out[line] = Object.entries(runs || {})
      .filter(([, r]) => r && Number.isFinite(r.t))
      .map(([uid, r]) => ({ uid, n: String(r.n || 'Player').slice(0, 16), t: r.t, c: r.c }))
      .sort((a, b) => a.t - b.t);
  }
  return out;
}

export function createLeaderboard(params) {
  const local = params.get('net') === 'local' || params.has('debug') || !FIREBASE_CONFIG;   // (debug games never go online)
  return local ? localBoard() : onlineBoard();
}

function onlineBoard() {
  let unsub = null;
  const lb = {
    uid: null, online: true,
    async watch(mapId, cb) {
      lb.unwatch();
      try {
        const { F, db, uid } = await getDb();
        lb.uid = uid;
        unsub = F.onValue(F.ref(db, `v2/times/${mapId}`), (snap) => cb(toBoards(snap.val())), () => {});
      } catch (e) { console.warn('leaderboard offline', e); lb.online = false; }
    },
    unwatch() { unsub?.(); unsub = null; },
    async submit(mapId, line, run) {
      try {
        const { F, db } = await getDb();
        const res = await F.runTransaction(F.ref(db, `v2/times/${mapId}/${line}/${lb.uid}`), (cur) =>
          !cur || run.t < cur.t ? { n: run.n, t: Math.round(run.t), c: run.c } : undefined);
        return res.committed;
      } catch (e) { console.warn('could not save time', e); return false; }
    },
  };
  return lb;
}

function localBoard() {
  let map = null, cb = null;
  const read = (m) => { try { return JSON.parse(localStorage.getItem('rp-times-' + m)) || {}; } catch { return {}; } };
  const emit = () => cb && cb(toBoards(read(map)));
  addEventListener('storage', (e) => { if (map && e.key === 'rp-times-' + map) emit(); });   // other tabs
  const lb = {
    uid: myUid(), online: false,
    watch(mapId, fn) { map = mapId; cb = fn; emit(); },
    unwatch() { cb = null; },
    async submit(mapId, line, run) {
      const all = read(mapId), cur = all[line]?.[lb.uid];
      if (cur && cur.t <= run.t) return false;
      (all[line] ||= {})[lb.uid] = { n: run.n, t: Math.round(run.t), c: run.c };
      localStorage.setItem('rp-times-' + mapId, JSON.stringify(all));
      if (mapId === map) emit();
      return true;
    },
  };
  return lb;
}

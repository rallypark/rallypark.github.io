// Lobby races: one player hosts a race on a line, everyone in the lobby gets an invite,
// riders line up on the start grid, a 3-2-1 countdown (on the server clock, so it's the
// same for everyone) holds the cars, then it's first to the FINISH banner.
//
// The race lives in the lobby on the server (see transport.js). The host's game ends it
// when everyone has finished, or a minute after the winner. Every race is also announced to
// players on every map and lobby (v2/raceads), so they can come over and join it.

const JOIN_TIME = 30000;        // ms from hosting to GO (time for players on other maps to get here)
const LOCK = 3000;              // joining closes (and the grid is final) this long before GO
const AFTER_WINNER = 60000;     // ms the others get after the winner finishes
const MAX_RACE = 600000;
const SHOW_RESULTS = 10000;     // ms the final results stay up

export const RACE_LOCK = LOCK;

export class Race {
  // hooks: name(), car(), lineByKey(key), place(line, slot), playing(), icon(carId), fmt(ms), esc(text),
  // otherInvite() -> html for a race somewhere else (or ''), joinOther() goes and joins it
  constructor(mp, hooks) {
    this.mp = mp; this.h = hooks;
    this._race = null;          // current race from the server (see the race getter)
    this.rodeId = null;         // the race we were on the grid for at GO (our time still counts if we drop off the list)
    this.wantJoin = null;       // race id we asked to host (join it when it arrives)
    this.slot = -1;             // grid slot we were placed in
    this.locked = false;        // grid re-placed at the lock
    this.sentResult = null;     // race id we've sent a time for
    this.ended = null;          // final race kept on screen after it's gone
    this.endedUntil = 0;
    this.progT = 0; this.prog = new Map();
    this.el = {
      count: document.getElementById('countdown'),
      invite: document.getElementById('invite'),
      board: document.getElementById('raceboard'),
    };
    this.el.invite.onclick = () => this.join();
    mp.onRace = (r) => this.onRace(r);
  }

  // the race, unless it's long dead (a host whose game crashed can leave one behind)
  get race() { const r = this._race; return r && this.now - r.at < MAX_RACE + 60000 ? r : null; }
  set race(r) { this._race = r; }
  get t() { return this.mp.t; }
  get pid() { return this.t?.pid; }
  get now() { return this.t ? this.t.now() : Date.now(); }
  get active() { return !!this.race; }
  get riding() { return !!this.race?.riders?.[this.pid]; }
  // in this race: on the grid, or were at GO (and haven't sent a time yet)
  get racing() { const r = this.race; return !!r && (this.riding || this.rodeId === r.id) && this.sentResult !== r.id; }
  get line() { return this.race ? this.h.lineByKey(this.race.line) : null; }
  // hold the car still while the countdown runs
  get frozen() { return this.riding && this.now < this.race.at; }
  get canHost() { return this.mp.joined && !this.race; }
  get canJoin() { return !!this.race && !this.riding && this.race.at - this.now > LOCK; }

  host(line) {
    if (!this.canHost) return false;
    const id = Math.random().toString(36).slice(2, 10), at = this.now + JOIN_TIME;
    this.wantJoin = id;
    this.t.raceHost({ id, host: this.pid, hn: this.h.name(), line: line.key, at });
    this.t.raceAd?.({ id, n: this.h.name(), line: line.key, ln: line.name, at });       // (tell every map)
    return true;
  }

  join() {
    if (!this.h.playing()) return;
    if (!this.canJoin) { this.h.joinOther?.(); return; }                  // (a race on another map or lobby)
    const r = this.race;
    this.t.raceRide(r.id, { n: this.h.name(), c: this.h.car() });   // (transport adds j = join time)
    this.wantJoin = null;
  }

  leave() { if (this.riding) this.t.raceUnride(); }

  // drop out of the race you're in (teleporting somewhere else, say)
  quit() {
    const r = this.race;
    if (!r || !this.racing) return false;
    this.leave();
    this.rodeId = null; this.sentResult = r.id; this.wantJoin = null;
    this.mp.toast('You left the race');
    return true;
  }

  // grid slot: in the order people joined (ties by id), so every player works out the same grid
  // and nobody already on the grid gets moved when someone new joins
  mySlot() {
    const rs = Object.entries(this.race?.riders || {});
    rs.sort(([a, x], [b, y]) => (x.j ?? 0) - (y.j ?? 0) || (a < b ? -1 : 1));
    return rs.findIndex(([pid]) => pid === this.pid);
  }

  // R during the countdown puts you back in your grid slot instead of the line start
  backToGrid() {
    if (!this.frozen) return false;
    this.slot = this.mySlot();
    this.h.place(this.line, this.slot);
    return true;
  }

  onRace(r) {
    const was = this.race;
    if (was && (!r || r.id !== was.id)) {
      if (was.host === this.pid) this.t.raceAdClear?.();
      // the race we were watching is over (or replaced)
      const done = Object.keys(was.results || {}).length > 0;
      if (done) { this.ended = was; this.endedUntil = performance.now() + SHOW_RESULTS; }
      else if (was.riders?.[this.pid] && was.host !== this.pid) this.mp.toast('Race cancelled');
      this.slot = -1; this.locked = false;
    }
    if (r && (!was || r.id !== was.id)) {
      this.ended = null; this.sentResult = null; this.slot = -1; this.locked = false;
      const line = this.h.lineByKey(r.line);
      if (r.host !== this.pid && line) this.mp.toast(`🏁 ${r.hn} is hosting a race on ${line.name}`);
    }
    this.race = r;
    if (r && this.wantJoin === r.id) this.join();
    // just got on the grid
    if (r && this.riding && this.slot < 0) { this.slot = this.mySlot(); this.h.place(this.line, this.slot); }
  }

  // what the race button under "Ride this line" says: [text, can press it]
  hostButton() {
    if (this.canJoin) return [`🏁 Join ${this.race.hn}'s race on ${this.line?.name ?? ''}`, true];
    if (this.canHost) return ['🏁 Host a race on this line', true];
    if (this.mp.status === 'connecting' || this.mp.status === 'idle') return ['🏁 Host a race · connecting…', false];
    if (!this.mp.joined) return ['🏁 Races need you online', false];
    return [`🏁 Race on ${this.line?.name ?? 'a line'} in progress · wait for it to finish`, false];
  }

  // the line timer finished a run
  finished(lineKey) {
    const r = this.race;
    if (!r || !(this.riding || this.rodeId === r.id) || r.line !== lineKey || this.sentResult === r.id || this.now < r.at) return;
    this.sentResult = r.id;
    this.t.raceResult(r.id, { n: this.h.name(), t: Math.round(this.now - r.at), c: this.h.car() });
  }

  // how far along the line each rider is (path index), for the live order
  progress(pid, pos, line) {
    const P = line.path;
    let best = this.prog.get(pid) ?? 0, bd = Infinity;
    // search near where they were last time (lines can cross themselves)
    const from = Math.max(0, best - 30), to = Math.min(P.length, best + 60);
    for (let i = from; i < to; i++) { const d = (P[i][0] - pos.x) ** 2 + (P[i][2] - pos.z) ** 2; if (d < bd) { bd = d; best = i; } }
    if (bd > 80 * 80) for (let i = 0; i < P.length; i++) { const d = (P[i][0] - pos.x) ** 2 + (P[i][2] - pos.z) ** 2; if (d < bd) { bd = d; best = i; } }
    this.prog.set(pid, best);
    return best;
  }

  standings(r, carPos) {
    const line = this.h.lineByKey(r.line), res = r.results || {};
    const rows = Object.entries(r.riders || {}).map(([pid, v]) => ({ pid, n: v.n, c: v.c }));
    for (const [pid, v] of Object.entries(res)) if (!rows.some((x) => x.pid === pid)) rows.push({ pid, n: v.n, c: v.c });
    for (const row of rows) {
      row.t = res[row.pid]?.t ?? null;
      const pos = row.pid === this.pid ? carPos : this.mp.remotes.get(row.pid)?.pos;
      row.p = line && pos && this.now > r.at ? this.progress(row.pid, pos, line) : 0;
    }
    return rows.sort((a, b) => (a.t ?? Infinity) - (b.t ?? Infinity) || b.p - a.p);
  }

  boardHtml(r, rows, title) {
    const { esc, fmt, icon } = this.h, line = this.h.lineByKey(r.line);
    return `<div class="b-head">${title}<small>${esc(line?.name ?? '')}</small></div>` + rows.map((x, i) =>
      `<div class="b-row${x.pid === this.pid ? ' me' : ''}"><span>${i + 1}</span>${icon(x.c)}<b>${esc(x.n)}</b><i>${x.t !== null ? fmt(x.t) : x.dnf ? 'DNF' : '…'}</i></div>`).join('');
  }

  update(carPos) {
    // the host left the lobby (or their game died): the race is over, nobody's going to end it
    const r0 = this.race;
    if (r0 && r0.host !== this.pid && this.mp.joined && !this.mp.remotes.has(r0.host)) {
      this.hostGone ??= performance.now();
      if (performance.now() - this.hostGone > 8000) { this.hostGone = null; if (this.riding) this.t.raceUnride(); this.onRace(null); this.mp.toast('Race over: the host left'); }
    } else this.hostGone = null;
    const r = this.race, now = this.now, playing = this.h.playing();
    let count = '', invite = '', board = '';
    if (r) {
      const d = r.at - now, line = this.line;
      if (this.riding && d <= 0) this.rodeId = r.id;
      if (this.riding) {
        // grid is final: everyone moves into their slot
        if (!this.locked && d < LOCK) { this.locked = true; const s = this.mySlot(); if (s !== this.slot) { this.slot = s; this.h.place(line, s); } }
        const n = Object.keys(r.riders || {}).length;
        if (d > LOCK) count = `<div class="c-small">Race on ${this.h.esc(line?.name ?? '')}</div><div class="c-mid">Starts in ${Math.ceil(d / 1000)}</div><div class="c-small">${n} racer${n === 1 ? '' : 's'} on the grid</div>`;
        else if (d > 0) count = `<div class="c-big">${Math.ceil(d / 1000)}</div>`;
        else if (d > -1000) count = '<div class="c-big go">GO!</div>';
      } else if (d > LOCK) invite = `🏁 <b>${this.h.esc(r.hn)}</b> is hosting a race on <b>${this.h.esc(line?.name ?? '')}</b> · <u>Join</u> (J) · ${Math.ceil((d - LOCK) / 1000)}s`;
      // live order once it's started (riders and anyone who's finished)
      if (d < 0 && (this.riding || this.rodeId === r.id || r.results?.[this.pid])) {
        const rows = this.standings(r, carPos);
        board = `${this.boardHtml(r, rows, `Race · ${this.h.fmt(Math.max(0, -d))}`)}`;
        // host ends it: everyone done, a minute after the winner, or way too long
        if (r.host === this.pid) {
          const times = rows.filter((x) => x.t !== null).map((x) => x.t);
          const allIn = rows.length > 0 && rows.every((x) => x.t !== null || !r.riders?.[x.pid]);
          if ((allIn && -d > Math.max(...times, 0) + 4000) || (times.length && -d > Math.min(...times) + AFTER_WINNER) || -d > MAX_RACE) this.t.raceEnd();
        }
      }
    } else if (this.ended && performance.now() < this.endedUntil) {
      const rows = this.standings(this.ended, carPos);
      for (const x of rows) x.dnf = x.t === null;
      board = this.boardHtml(this.ended, rows, 'Race results');
    }
    if (!invite && !this.racing) invite = this.h.otherInvite?.() || '';            // (a race on another map or lobby)
    if (!playing) { count = ''; invite = ''; }
    set(this.el.count, count); set(this.el.invite, invite); set(this.el.board, board);
  }
}

function set(el, html) {
  if (el._html === html) return;
  el._html = html;
  el.innerHTML = html;
  el.classList.toggle('show', !!html);
}

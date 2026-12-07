// Line timer: drive through a line's start banner and the clock starts; reach the FINISH banner
// (or come back round to the start on a lap) and it stops. Checkpoints along the way make sure
// you rode the line instead of cutting across. Leave the line for too long, reset, or teleport
// and the run is cancelled.

const CHECK_EVERY = 10;      // path points (4 m each) between checkpoints = 40 m
const WARN_LINE = 45;        // metres from the line before the "head back" warning shows
const OFF_LINE = 65;         // metres from the line before the "off line" countdown starts
const OFF_TIME = 3;          // seconds you can be off the line before the run is cancelled
const LOW_TIME = 0.5;        // seconds below a freeway deck before the run is cancelled

export class LineTimer {
  constructor(lines) {
    this.lines = lines.map((l) => {
      const path = l.path, n = path.length;
      const iGate = Math.round(l.gateS / 4), iFin = Math.min(n - 1, Math.round(l.finishS / 4));
      // checkpoints from the start gate to the finish (all the way round on a lap)
      const checks = [];
      const span = l.closed ? n - 1 : iFin - iGate;
      for (let k = CHECK_EVERY; k < span - 4; k += CHECK_EVERY) checks.push(path[(iGate + k) % (n - 1 || 1)]);
      const gate = (p) => ({ x: p.x, z: p.z, dx: Math.sin(p.heading), dz: Math.cos(p.heading), half: l.W + 5 });
      return { info: l, checks, start: gate(l.gatePt), finish: gate(l.finishPt) };
    });
    this.run = null;
    this.prev = null;
  }

  // where p is relative to a gate: along = metres past it, lat = metres to the side
  side(g, p) { const x = p.x - g.x, z = p.z - g.z; return { along: x * g.dx + z * g.dz, lat: Math.abs(x * g.dz - z * g.dx) }; }

  // crossed gate g going forwards between a and b? returns the fraction (0..1) of the step where it happened
  crossed(g, a, b) {
    const sa = this.side(g, a), sb = this.side(g, b);
    if (!(sa.along < 0 && sb.along >= 0)) return null;
    const f = sa.along / (sa.along - sb.along);
    const lat = sa.lat + (sb.lat - sa.lat) * f;
    return lat <= g.half ? f : null;
  }

  cancel(reason = null) {
    const had = this.run;
    this.run = null;
    return had && reason ? { type: 'cancel', line: had.line.info, reason } : null;
  }

  // forget where the car was (after a teleport, so it can't count as crossing a gate)
  jump() { this.prev = null; }

  // call every frame while driving. Returns an event or null:
  // { type: 'start' | 'finish' | 'cancel', line, time? (ms), reason? }
  update(dt, pos) {
    const p = { x: pos.x, z: pos.z };
    const prev = this.prev;
    this.prev = p;
    if (!prev || Math.hypot(p.x - prev.x, p.z - prev.z) > 40) return null;   // teleported
    const r = this.run;
    let ev = null;

    if (r) {
      r.t += dt;
      // tick off checkpoints in order (flat distance, so flying over one counts)
      // (one missed checkpoint is forgiven, e.g. after a wide landing)
      const C = r.line.checks, near = (c) => c && Math.hypot(p.x - c[0], p.z - c[2]) < r.line.info.W + 16;
      for (;;) {
        // splits: run time (ms) at each checkpoint
        if (near(C[r.next])) r.splits[r.next++] = r.t * 1000;
        else if (near(C[r.next + 1])) { r.splits[r.next] = r.splits[r.next + 1] = r.t * 1000; r.next += 2; r.missed++; }
        else break;
      }
      // finished?
      const f = this.crossed(r.line.finish, prev, p);
      if (f !== null && (r.next >= C.length - 1 || !r.line.info.closed)) {
        if (r.next + 1 < C.length || r.missed + C.length - r.next > 1) return this.cancel('Missed part of the line');
        const time = (r.t - dt * (1 - f)) * 1000, splits = r.splits;
        // on a lap the next lap starts straight away
        this.run = r.line.info.closed ? { line: r.line, t: dt * (1 - f), next: 0, off: 0, missed: 0, splits: [], near: Math.round(r.line.info.gateS / 4) } : null;
        return { type: 'finish', line: r.line.info, time, splits };
      }
      // wandered off?
      const a = r.next > 0 ? r.line.checks[r.next - 1] : [r.line.start.x, 0, r.line.start.z];
      const b = r.next < r.line.checks.length ? r.line.checks[r.next] : [r.line.finish.x, 0, r.line.finish.z];
      const d = segDist(p, a, b);
      r.dist = d; r.back = closest(p, a, b);      // (for the "head back" warning)
      if (d > OFF_LINE) { r.off += dt; if (r.off > OFF_TIME) return this.cancel('You went too far off the line'); }
      else r.off = 0;
      // raised lines (freeway decks): dropping well below the deck ends the run
      if (r.line.info.deck && pos.y !== undefined) {
        const P = r.line.info.path; let bi = 0, bd = Infinity;
        for (let k = Math.max(0, r.near - 12); k < Math.min(P.length, r.near + 13); k++) { const d = (P[k][0] - p.x) ** 2 + (P[k][2] - p.z) ** 2; if (d < bd) { bd = d; bi = k; } }
        r.near = bi;
        if (pos.y < P[bi][1] - 7) { r.low = (r.low || 0) + dt; if (r.low > LOW_TIME) return this.cancel('Fell off the freeway'); }
        else r.low = 0;
      }
      if (r.t > 600) return this.cancel('Too slow');
    }

    // start gates (only when not on a run, or to restart the same open line)
    for (const L of this.lines) {
      if (r && this.run && L !== r.line) continue;
      if (this.run && L.info.closed) continue;            // a lap is finished at its start, not restarted
      const f = this.crossed(L.start, prev, p);
      if (f === null) continue;
      this.run = { line: L, t: dt * (1 - f), next: 0, off: 0, missed: 0, splits: [], near: Math.round(L.info.gateS / 4) };
      ev = { type: 'start', line: L.info };
      break;
    }
    return ev;
  }

  get running() { return !!this.run; }
  get time() { return this.run ? this.run.t * 1000 : 0; }
  get line() { return this.run?.line.info ?? null; }
  // the latest checkpoint passed this run: { i, t (ms) } or null
  // off-line warning for the HUD: null, or { level: 'near' | 'off', left (seconds until the run is
  // cancelled, 'off' only), total (the full countdown), to: { x, z } the nearest point back on the line }
  get warn() {
    const r = this.run;
    if (!r || r.dist === undefined || r.dist < WARN_LINE) return null;
    return { level: r.off > 0 ? 'off' : 'near', left: Math.max(0, OFF_TIME - r.off), total: OFF_TIME, to: r.back };
  }
  get split() { const r = this.run; return r && r.next > 0 ? { i: r.next - 1, t: r.splits[r.next - 1] } : null; }
}

// nearest point to p on the segment a-b (flat)
function closest(p, a, b) {
  const ax = a[0], az = a[2], bx = b[0] - ax, bz = b[2] - az, L2 = bx * bx + bz * bz || 1;
  const t = Math.max(0, Math.min(1, ((p.x - ax) * bx + (p.z - az) * bz) / L2));
  return { x: ax + bx * t, z: az + bz * t };
}
function segDist(p, a, b) { const c = closest(p, a, b); return Math.hypot(p.x - c.x, p.z - c.z); }

export function fmtTime(ms) {
  const s = ms / 1000, m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(2).padStart(5, '0')}`;
}

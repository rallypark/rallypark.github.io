// Movement check: the same test the database rules run on every position a player sends
// (firebase-rules.json, v2/lobbies/$lobby/state/$pid, made from these numbers by tools/rules).
// It stops anyone moving faster than a car can, climbing like they're flying, or teleporting
// anywhere the game itself never sends you, as far as everyone else is concerned.
//
// A position is { x, y, z, s, c, k, kt, to? }:
//   x, y, z  where the car is (metres)
//   s        the rest of it as text (rotation, speed, steering, wheels…)
//   c        the sender's clock (server time, ms): close to the real time, always going up
//   k        how many times the car has been teleported (respawn, restart, teleport to someone…)
//   kt       the clock (c) at the last teleport
//   to       (teleports to a player) who to
// Between two positions (at least MIN_GAP ms apart) the car may cover H m/ms across the ground,
// climb UP m/ms and fall DOWN m/ms, plus SLACK m across and VSLACK m up or down (for up to MAX_GAP ms).
// A teleport: k goes up by one, kt = c, at least TP_GAP ms after the last one, and it has to land
// near where the car was, near the map's spawn or a line start (a square NEAR_START each way:
// start grids included), or near
// the player it says it's going to. A first position in a lobby has to land in one of the last two.
export const MOVE = {
  H: 0.06, UP: 0.026, DOWN: 0.045, SLACK: 1, VSLACK: 0.3, MIN_GAP: 80, MAX_GAP: 1500, TP_GAP: 3000,
  PAST: 2000, FUTURE: 1000, NEAR_SELF: 25, NEAR_START: 45, NEAR_PLAYER: 60,
};

// ctx: { starts: [[x, z], …] (spawn and line starts), player(pid) -> { x, z } of their last position, or null }
export function moveOK(prev, next, now, ctx = { starts: [], player: () => null }) {
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  if (!next || ![next.x, next.y, next.z, next.c, next.k, next.kt].every(num) || typeof next.s !== 'string') return false;
  if (next.to !== undefined && (typeof next.to !== 'string' || next.to.length > 64)) return false;
  if (Math.abs(next.x) > 3000 || Math.abs(next.y) > 3000 || Math.abs(next.z) > 3000) return false;
  if (next.c > now + MOVE.FUTURE || next.c < now - MOVE.PAST) return false;
  const near = (x, z, r) => (next.x - x) ** 2 + (next.z - z) ** 2 <= r * r;
  const box = (x, z, r) => Math.abs(next.x - x) <= r && Math.abs(next.z - z) <= r;
  const dest = () => ctx.starts.some(([x, z]) => box(x, z, MOVE.NEAR_START))
    || (next.to !== undefined && !!ctx.player(next.to) && near(ctx.player(next.to).x, ctx.player(next.to).z, MOVE.NEAR_PLAYER));
  if (!prev || ![prev.c, prev.k, prev.kt].every(num)) return dest();        // (first position here)
  if (next.k === prev.k + 1) return next.kt === next.c && next.c - prev.kt >= MOVE.TP_GAP && (near(prev.x, prev.z, MOVE.NEAR_SELF) || dest());
  if (next.k !== prev.k || next.kt !== prev.kt || next.c - prev.c < MOVE.MIN_GAP) return false;
  const G = Math.min(next.c - prev.c, MOVE.MAX_GAP), h = MOVE.H * G + MOVE.SLACK, dy = next.y - prev.y;
  return (next.x - prev.x) ** 2 + (next.z - prev.z) ** 2 <= h * h && dy <= MOVE.UP * G + MOVE.VSLACK && -dy <= MOVE.DOWN * G + MOVE.VSLACK;
}

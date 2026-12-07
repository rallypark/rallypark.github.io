// Movement check: the same test the database rules run on every position a player sends
// (firebase-rules.json, v2/lobbies/$lobby/state/$pid). It stops anyone moving faster than a car can,
// or teleporting more often than the game itself does, as far as everyone else is concerned.
//
// A position is { x, y, z, s, c, k, kt }:
//   x, y, z  where the car is (metres)
//   s        the rest of it as text (rotation, speed, steering, wheels…)
//   c        the sender's clock (server time, ms): must be close to the real time and always go up
//   k        how many times the car has been teleported (respawn, restart, teleport to a player…)
//   kt       the clock (c) at the last teleport
// Between two positions the car may move SPEED m/s plus SLACK m (for up to MAX_GAP ms), unless it's
// a teleport: k goes up by one, kt = c, and the last teleport was at least TP_GAP ms ago.
export const MOVE = { SPEED: 0.065, SLACK: 3, MAX_GAP: 1500, TP_GAP: 3000, PAST: 2000, FUTURE: 1000 };

export function moveOK(prev, next, now) {
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  if (!next || ![next.x, next.y, next.z, next.c, next.k, next.kt].every(num) || typeof next.s !== 'string') return false;
  if (Math.abs(next.x) > 3000 || Math.abs(next.y) > 3000 || Math.abs(next.z) > 3000) return false;
  if (next.c > now + MOVE.FUTURE || next.c < now - MOVE.PAST) return false;
  if (!prev) return true;                                         // (first position after joining: anywhere)
  if (next.k === prev.k + 1) return next.kt === next.c && next.c - prev.kt >= MOVE.TP_GAP;
  if (next.k !== prev.k || next.kt !== prev.kt || next.c <= prev.c) return false;
  const dt = Math.min(next.c - prev.c, MOVE.MAX_GAP), d = MOVE.SPEED * dt + MOVE.SLACK;
  const dx = next.x - prev.x, dy = next.y - prev.y, dz = next.z - prev.z;
  return dx * dx + dy * dy + dz * dz <= d * d;
}

// Anti-cheat for timed line runs: watches the car every physics step and, if it does something no
// real drive can (teleports, goes far faster than the car can, rockets upwards, has its gravity
// changed, or the car's settings were tuned), the run's time isn't saved.
//
//   guard.start(car)        when a run starts
//   guard.step(car, dt)     every physics step while the run's going
//   (a car.reset() by the game itself moves the car too: car.resets counts them, so that's no teleport)
//   guard.finish(car)       -> null if the run was clean, else the reason

export class RunGuard {
  constructor() { this.bad = null; this.prev = null; this.snap = null; this.spec = null; this.car = null; this.resets = 0; }

  start(car) {
    this.bad = null; this.prev = null; this.car = car; this.resets = car.resets;
    this.spec = car.spec; this.snap = JSON.stringify(car.spec);
  }

  step(car, dt) {
    if (this.bad) return;
    if (car !== this.car) { this.bad = 'changed car mid-run'; return; }
    if (car.resets !== this.resets) { this.resets = car.resets; this.prev = null; }
    const b = car.body, p = b.translation(), v = b.linvel();
    const flat = Math.hypot(v.x, v.z), speed = Math.hypot(v.x, v.y, v.z), top = car.spec.engine.topSpeed;
    if (b.gravityScale() !== 1) { this.bad = 'gravity was changed'; return; }
    if (flat > top * 1.5 + 10) { this.bad = 'impossible speed'; return; }
    if (v.y > 30) { this.bad = 'launched into the sky'; return; }        // (the biggest kickers throw you up at ~15 m/s)
    if (this.prev) {
      const d = Math.hypot(p.x - this.prev.x, p.y - this.prev.y, p.z - this.prev.z);
      if (d > Math.max(speed, this.prev.speed) * dt * 1.6 + 1.5) { this.bad = 'teleported'; return; }
    }
    this.prev = { x: p.x, y: p.y, z: p.z, speed };
  }

  finish(car) {
    if (!this.bad && (car.spec !== this.spec || JSON.stringify(car.spec) !== this.snap)) this.bad = 'the car was modified';
    return this.bad;
  }
}

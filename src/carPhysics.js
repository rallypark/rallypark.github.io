// Car physics on top of Rapier's ray-cast vehicle, plus arcade helpers:
// low centre of mass, anti-roll, speed-sensitive steering, air control and auto-levelling.
// Car local axes: +z forward, +y up, +x left.

export const RALLY_CAR = {
  driven: 'awd',
  camera: { dist: 7.2, height: 2.5, look: 1.3, bonnet: [0, 0.62, 0.75] },
  mass: 1050,
  half: { x: 0.88, y: 0.32, z: 1.95 },     // chassis box half-size (m)
  boxOffsetY: 0.0,                          // main box height relative to the body origin
  cabin: { x: 0.62, y: 0.2, z: 1.0, oy: 0.54, oz: -0.35 },   // roof/cabin collider (no mass, stops the roof sinking into the ground)
  comY: -0.2,                               // centre of mass offset (below origin = more stable)
  inertiaScale: 0.95,                       // lower = turns in quicker / feels lighter
  wheels: { x: 0.80, zFront: 1.28, zRear: -1.22, y: 0.0, radius: 0.36, rest: 0.42, travel: 0.32 },
  suspension: { stiffness: 30, compression: 4.4, relaxation: 3.6, maxForce: 100000 },
  grip: { front: 1.45, rear: 1.45, side: 1.0, handbrakeRear: 0.5, driftRear: 0.82 },
  engine: { force: 3300, topSpeed: 41, reverseSpeed: 13 },   // force per wheel (AWD), m/s
  brake: 60, handbrake: 10,
  steer: { max: 0.6, highSpeed: 0.26, driftLock: 0.5, rate: 5.5 },
  turnRate: 1.5,               // rad/s the arcade turning assist aims for at full lock  // radians; lock at top speed; lock allowed while drifting; per second
  air: { pitch: 1.9, roll: 1.4, yaw: 0.8, damping: 1.0, level: 1.0 },
  antiRoll: 8000,
  slideRecovery: 3.2,          // pulls the nose back toward where the car is going
  spinAngle: 1.45,             // past this slide angle (radians, ~83°) you spin out
  driftPush: 4.5,             // m/s² of extra drive along your path while drifting on throttle
  driftAssist: 1.0,           // how much the game helps you hold a drift
  maxYawRate: 2.6,             // rad/s soft cap on rotation
  downforce: 3.0,              // N per (m/s)^2
};

// every car builds speed this much slower than its full engine force (jumps are about timing your run-up)
export const ACCEL = 0.5;
// nitro (Shift, with the throttle on): much more push and a higher top speed while the tank lasts.
// force: engine force × this · top: top speed × this · burn: seconds a full tank lasts ·
// refill: seconds to fill it from empty · wait: seconds after letting go before it refills ·
// min: how full it has to be to start boosting again
// no car ever goes faster than this across the ground (m/s): 200 km/h. Nitro on a long downhill
// would otherwise reach ~220. The database refuses positions much past it (see net/moveCheck.js).
export const MAX_SPEED = 200 / 3.6;
export const NITRO = { force: 1.9, top: 1.35, burn: 3.5, refill: 12, wait: 0.8, min: 0.15 };

export class CarPhysics {
  constructor(RAPIER, world, spawn, spec = RALLY_CAR) {
    this.R = RAPIER;
    this.world = world;
    this.spec = spec;
    const s = spec;

    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(spawn.x, spawn.y, spawn.z)
      .setRotation(yawQuat(spawn.heading))
      .setCanSleep(false)
      .setCcdEnabled(true)
      .setAngularDamping(0.25)
      .setLinearDamping(0.02);
    this.body = world.createRigidBody(bodyDesc);

    const { x: hx, y: hy, z: hz } = s.half;
    const k = s.inertiaScale;
    const inertia = {
      x: (s.mass / 12) * ((2 * hy) ** 2 + (2 * hz) ** 2) * k,
      y: (s.mass / 12) * ((2 * hx) ** 2 + (2 * hz) ** 2) * k,
      z: (s.mass / 12) * ((2 * hx) ** 2 + (2 * hy) ** 2) * k,
    };
    const colDesc = RAPIER.ColliderDesc.roundCuboid(hx - 0.1, hy - 0.1, hz - 0.1, 0.1)
      .setTranslation(0, s.boxOffsetY, 0)
      .setMassProperties(s.mass, { x: 0, y: s.comY - s.boxOffsetY, z: -0.05 }, inertia, { w: 1, x: 0, y: 0, z: 0 })
      .setFriction(0.4)
      .setRestitution(0.05);
    this.collider = world.createCollider(colDesc, this.body);
    const cb = s.cabin;
    world.createCollider(RAPIER.ColliderDesc.roundCuboid(cb.x - 0.08, cb.y - 0.08, cb.z - 0.08, 0.08)
      .setTranslation(0, cb.oy, cb.oz).setDensity(0).setFriction(0.4), this.body);

    const v = world.createVehicleController(this.body);
    v.indexUpAxis = 1;
    v.setIndexForwardAxis = 2;
    const w = s.wheels;
    const xr = w.xRear ?? w.x;
    this.wheelPos = [
      { x: w.x, y: w.y, z: w.zFront, front: true },   // front left
      { x: -w.x, y: w.y, z: w.zFront, front: true },  // front right
      { x: xr, y: w.y, z: w.zRear, front: false },    // rear left
      { x: -xr, y: w.y, z: w.zRear, front: false },   // rear right
    ];
    this.wheelPos.forEach((p, i) => {
      const radius = !p.front && w.radiusRear ? w.radiusRear : w.radius;   // optional bigger rear tyres
      const rest = !p.front && w.radiusRear ? w.rest - (w.radiusRear - w.radius) : w.rest;
      v.addWheel({ x: p.x, y: p.y, z: p.z }, { x: 0, y: -1, z: 0 }, { x: -1, y: 0, z: 0 }, rest, radius);
      v.setWheelSuspensionStiffness(i, s.suspension.stiffness);
      v.setWheelSuspensionCompression(i, s.suspension.compression);
      v.setWheelSuspensionRelaxation(i, s.suspension.relaxation);
      v.setWheelMaxSuspensionTravel(i, w.travel);
      v.setWheelMaxSuspensionForce(i, s.suspension.maxForce);
      v.setWheelFrictionSlip(i, p.front ? s.grip.front : s.grip.rear);
      v.setWheelSideFrictionStiffness(i, s.grip.side);
    });
    this.vehicle = v;

    this.input = { throttle: 0, brake: 0, steer: 0, handbrake: false, pitch: 0, roll: 0, nitro: false };
    this.soak = 0;            // seconds of extra shock damping left after a landing
    this.flip = null;         // a trick in progress (see startFlip)
    this.trick = null;        // the last trick: { name, ok } (main.js reads and clears it)
    this.steerAngle = 0;
    this.grounded = 0;     // number of wheels touching
    this.airTime = 0;
    this.upsideDownTime = 0;
    this.drift = 0;        // 0..1, how "in a drift" the car is
    this.boost = 0;        // turbo boost 0..1 (cars with turboLag)
    this.nitroFuel = 1;    // nitro tank 0..1
    this.nitroOn = false;  // boosting right now
    this.nitroIdle = 0;    // seconds since the last boost
    this.slip = 0;         // slide angle in radians
    this.prevSlip = 0;
    this.prevVh = null;    // direction of travel going into the last physics step (cornering cap)
  }

  get speed() { return this.vehicle.currentVehicleSpeed(); }   // m/s, signed (forward +)

  // Call once per fixed physics step, before world.step().
  step(dt) {
    const s = this.spec, v = this.vehicle, b = this.body, inp = this.input;
    const speed = this.speed, aspeed = Math.abs(speed);
    const q = b.rotation();
    const up = rotate(q, { x: 0, y: 1, z: 0 });
    const fwd = rotate(q, { x: 0, y: 0, z: 1 });
    const left = rotate(q, { x: 1, y: 0, z: 0 });

    // --- steering: smooth, and less lock at speed
    let maxSteer = s.steer.max + (s.steer.highSpeed - s.steer.max) * Math.min(1, aspeed / s.engine.topSpeed);
    maxSteer += (Math.max(maxSteer, s.steer.driftLock) - maxSteer) * this.drift;   // more lock while drifting so you can counter-steer
    const target = inp.steer * maxSteer;
    const rate = s.steer.rate * (inp.steer === 0 ? 1.6 : 1);
    this.steerAngle += clamp(target - this.steerAngle, -rate * dt, rate * dt);
    v.setWheelSteering(0, this.steerAngle);
    v.setWheelSteering(1, this.steerAngle);
    if (s.rearSteer) {                                // four-wheel steering (monster truck)
      v.setWheelSteering(2, -this.steerAngle * s.rearSteer);
      v.setWheelSteering(3, -this.steerAngle * s.rearSteer);
    }

    // --- throttle / brake / reverse
    let engine = 0, brake = 0;
    if (inp.throttle > 0) {
      if (speed < -1) brake = s.brake;
      else engine = s.engine.force * ACCEL * inp.throttle * Math.max(0, 1 - (speed / s.engine.topSpeed) ** 4);
    }
    if (inp.brake > 0) {
      if (speed > 1) brake = s.brake * inp.brake;
      else engine = -s.engine.force * 0.7 * inp.brake * Math.max(0, 1 - (-speed / s.engine.reverseSpeed) ** 2);
    }
    if (inp.throttle === 0 && inp.brake === 0) brake = 1.2;  // gentle rolling resistance
    // nitro: more push and a higher top speed while it lasts (needs the throttle on and going forwards)
    this.nitroOn = !!inp.nitro && inp.throttle > 0 && speed > -1 && this.nitroFuel >= (this.nitroOn ? 0.001 : NITRO.min);
    if (this.nitroOn) {
      this.nitroFuel = Math.max(0, this.nitroFuel - dt / NITRO.burn);
      this.nitroIdle = 0;
      // (the extra push builds up over the first ~60 km/h, so light cars don't wheelie off the line)
      const extra = (NITRO.force - 1) * Math.min(1, Math.max(0, (speed - 5) / 12));
      engine = s.engine.force * ACCEL * (1 + extra) * inp.throttle * Math.max(0, 1 - (speed / (s.engine.topSpeed * NITRO.top)) ** 4);
    } else if ((this.nitroIdle += dt) > NITRO.wait) this.nitroFuel = Math.min(1, this.nitroFuel + dt / NITRO.refill);
    // turbo lag: power builds as the turbo spools up, and drops off fast when you lift
    if (s.turboLag) {
      const want = inp.throttle > 0 || inp.brake > 0 ? 1 : 0;
      this.boost += (want - this.boost) * Math.min(1, dt / (want > this.boost ? s.turboLag : s.turboLag * 0.25));
      engine *= 0.5 + 0.6 * this.boost;
    }
    // wheelie control: if the front lifts off while the rear is planted, cut power
    if (this.wheelie) engine *= 0.3;
    // all-wheel drive splits power to 4 wheels; rear-wheel drive puts it all through the back
    const rwd = s.driven === 'rwd';
    for (let i = 0; i < 4; i++) {
      v.setWheelEngineForce(i, rwd ? (i >= 2 ? engine * 2 : 0) : engine);
      v.setWheelBrake(i, brake);
    }
    // handbrake locks the rear; while drifting the rear stays loose (and looser on throttle)
    const hb = inp.handbrake;
    let driftGrip = s.grip.rear + (s.grip.driftRear * (1 - 0.12 * inp.throttle) - s.grip.rear) * this.drift;
    if (s.powerOversteer && this.drift > 0.05 && inp.throttle > 0 && Math.abs(inp.steer) > 0.4 && aspeed > 9) driftGrip *= 0.78;   // power oversteer (keeps a Space-started drift going)
    // surface grip from the map (ice is slippery). 1 = normal
    const sg = this.surfaceGrip ?? 1;
    v.setWheelFrictionSlip(0, s.grip.front * sg); v.setWheelFrictionSlip(1, s.grip.front * sg);
    for (const i of [2, 3]) {
      v.setWheelFrictionSlip(i, (hb ? s.grip.handbrakeRear : driftGrip) * sg);
      if (hb) v.setWheelBrake(i, s.handbrake);
    }

    v.updateVehicle(dt);

    let contacts = 0;
    for (let i = 0; i < 4; i++) if (v.wheelIsInContact(i)) contacts++;
    this.grounded = contacts;
    const frontUp = !v.wheelIsInContact(0) && !v.wheelIsInContact(1), rearDown = v.wheelIsInContact(2) || v.wheelIsInContact(3);
    this.wheelie = frontUp && rearDown && fwd.y > 0.08;
    const airBefore = this.airTime;
    this.airTime = contacts === 0 ? this.airTime + dt : 0;
    this.groundTime = contacts >= 2 ? (this.groundTime ?? 0) + dt : 0;   // (the cornering caps let a landing straighten up first)
    // touched down in the middle of a flip: the trick's over and physics takes it from here
    if (this.flip && contacts > 0) {
      const done = this.flip.t / this.flip.T;
      this.trick = { name: this.flip.name, ok: done > 0.9 };
      this.flip = null;
    }

    // landing assist: after a big jump, the suspension soaks up most of the hit if you land
    // roughly wheels-down, so huge jumps are landable (landing upside down still hurts)
    if (contacts > 0 && airBefore > 0.3 && up.y > 0.55) {
      const lv = b.linvel();
      const vn = lv.x * up.x + lv.y * up.y + lv.z * up.z;      // speed into the ground (negative)
      const cap = s.landingCap ?? 4.5;
      if (vn < -cap) {
        const k = -cap - vn;
        b.setLinvel({ x: lv.x + up.x * k, y: lv.y + up.y * k, z: lv.z + up.z * k }, true);
        const w = b.angvel();
        b.setAngvel({ x: w.x * 0.5, y: w.y, z: w.z * 0.5 }, true);
      }
    }
    // after a landing the shocks soak it up: much more rebound damping for a moment, and the body
    // isn't allowed to spring back up off the ground. It still pitches and rolls a little.
    if (contacts > 0 && airBefore > 0.3) this.soak = Math.min(1.4, 0.6 + airBefore * 0.35);
    if (this.soak > 0) {
      this.soak = Math.max(0, this.soak - dt);
      const f = Math.min(1, this.soak / 0.6), sp = s.suspension;
      for (let i = 0; i < 4; i++) {
        v.setWheelSuspensionRelaxation(i, sp.relaxation * (1 + 3.5 * f));
        v.setWheelSuspensionCompression(i, sp.compression * (1 + 0.9 * f));
      }
      if (contacts > 0) {
        const lv = b.linvel(), vn = lv.x * up.x + lv.y * up.y + lv.z * up.z;
        if (vn > 0.2) { const k = (vn - 0.2) * 0.4 * f; b.setLinvel({ x: lv.x - up.x * k, y: lv.y - up.y * k, z: lv.z - up.z * k }, true); }
      }
    }

    const av = b.angvel();
    if (contacts >= 2) {
      // ground slope under the wheels (average contact normal)
      const gn = { x: 0, y: 0, z: 0 };
      for (let i = 0; i < 4; i++) if (v.wheelIsInContact(i)) { const n = v.wheelContactNormal(i); if (n) { gn.x += n.x; gn.y += n.y; gn.z += n.z; } }
      { const l = Math.hypot(gn.x, gn.y, gn.z) || 1; gn.x /= l; gn.y /= l; gn.z /= l; }
      // anti-roll: resist rolling over in hard corners (level with the ground, so on a berm it leans with the wall)
      // (only on a real side slope: the ground triangles under the wheels tilt a little on any ramp, and
      // levelling to that tiny tilt would twist the car on the way up a kicker)
      const gRoll = left.x * gn.x + left.y * gn.y + left.z * gn.z, sideK = Math.min(1, Math.max(0, (Math.abs(gRoll - left.y) - 0.1) / 0.15));
      const roll = left.y + (gRoll - left.y) * sideK * sideK * (3 - 2 * sideK);   // >0 means left side up
      const torque = scale(fwd, -roll * s.antiRoll);
      b.applyTorqueImpulse(scale(torque, dt), true);
      // bikes: the rider keeps it upright (the lean into corners is only drawn), so damp any rocking too
      if (s.bike) {
        const rollRate = av.x * fwd.x + av.y * fwd.y + av.z * fwd.z;
        b.applyTorqueImpulse(scale(fwd, -rollRate * s.bike.rollDamp * dt), true);
        // and it can't be tipped over sideways on the ground (berm walls, cambers): steer the roll
        // straight back to square with the ground under the wheels
        if (Math.abs(roll) > 0.2) {                  // (only once it's really leaning: leaves normal riding alone)
          const w = b.angvel(), rr = w.x * fwd.x + w.y * fwd.y + w.z * fwd.z, want = -(roll - Math.sign(roll) * 0.2) * 10, k = Math.min(1, 15 * dt) * (want - rr);
          b.setAngvel({ x: w.x + fwd.x * k, y: w.y + fwd.y * k, z: w.z + fwd.z * k }, true);
        }
      }
      // speed-based downforce keeps it planted
      const df = s.downforce * speed * speed;
      b.applyImpulse(scale(up, -df * dt), true);
      // slide angle + drift state
      const lv = b.linvel();
      const hs = Math.hypot(lv.x, lv.z);
      let slip = 0;
      if (hs > 3) {
        slip = Math.atan2(lv.x, lv.z) - Math.atan2(fwd.x, fwd.z);
        slip = Math.atan2(Math.sin(slip), Math.cos(slip));
      }
      this.slip = slip;
      const as = Math.abs(slip);
      // a drift only lasts while you hold it (gas + steering into the slide). Let go of the steering,
      // counter-steer, or get the nose mostly pointing forward and the grip comes back
      const holding = -inp.steer * Math.sign(slip) > 0.3;
      // a drift only ever STARTS from the handbrake (Space): sliding wide on a berm or a fast corner
      // never turns into one on its own
      if (hb && hs > 7) this.drift = 1;
      else if (this.drift > 0.05 && s.powerOversteer && inp.throttle > 0 && as > 0.2 && hs > 8 && holding) this.drift = Math.max(this.drift, 0.75);
      else if (this.drift > 0.05 && as > 0.3 && inp.throttle > 0 && hs > 6 && holding) this.drift = Math.max(this.drift - dt * 0.15, 0);
      else this.drift = Math.max(0, this.drift - dt * (as < 0.35 ? 3.5 : 1.2));

      const slipRate = (slip - this.prevSlip) / dt;
      this.prevSlip = slip;

      // cornering limit: how hard the car can turn (m/s² sideways). Banked turns and berms raise it a
      // lot, off-camber lowers it, so you brake for flat corners and carry speed round the berms.
      // dir: +1 / -1 = which way the car is turning
      const latG = (s.latGrip ?? 20 * (s.turnRate ?? 1.4) / 1.5) * (this.surfaceGrip ?? 1);
      const vh = Math.atan2(lv.x, lv.z);
      const settled = this.groundTime > 0.35;
      const latLimit = (dir) => {
        if (!settled) return 1e9;
        const bank = dir * (gn.x * Math.cos(vh) - gn.z * Math.sin(vh));     // >0: the ground leans into the turn (a berm)
        return latG * Math.min(2.6, Math.max(0.5, 1 + (bank > 0 ? 2.5 : 1) * bank));
      };

      // arcade turning: help the car rotate at the rate your steering asks for, so throttle doesn't
      // make it push wide (only ever adds rotation, never fights it, and stays out of drifts)
      if (hs > 2 && !hb && this.drift < 0.3 && inp.steer !== 0) {
        const dirSign = speed < -0.5 ? -1 : 1;
        const rate = (s.turnRate ?? 1.4) * Math.min(1, hs / 8) * (1 - 0.15 * Math.min(1, Math.max(0, (hs - 15) / 25))) * (1 + 0.1 * inp.throttle);
        const steerFrac = Math.max(-1, Math.min(1, this.steerAngle / Math.max(0.05, maxSteer)));   // follows the smoothed steering
        const target = Math.sign(steerFrac * dirSign) * Math.min(Math.abs(steerFrac) * rate, latLimit(Math.sign(steerFrac * dirSign)) / hs);
        if (Math.sign(target - av.y) === Math.sign(target) && Math.abs(av.y) < Math.abs(target)) {
          av.y += (target - av.y) * Math.min(1, (s.turnAssist ?? 25) * (0.3 + 0.7 * (this.surfaceGrip ?? 1)) * dt);
          b.setAngvel(av, true);
        }
      }

      // arcade grip: bend the direction of travel toward where the car points (skipped while drifting),
      // so turns keep their speed instead of scrubbing sideways
      if (hs > 2 && !hb && this.drift < 0.3 && as > 0.002 && as < 1.2 && Math.abs(speed) > 1) {
        const back = speed < 0 ? Math.PI : 0;                 // reversing: align with the tail instead
        let err = Math.atan2(Math.sin(slip - back), Math.cos(slip - back));
        const maxRot = Math.min((s.gripAssist ?? 3) * (this.surfaceGrip ?? 1) ** 2, latLimit(-Math.sign(err)) / hs) * dt;
        const th = Math.max(-maxRot, Math.min(maxRot, -err));
        const c = Math.cos(th), sn = Math.sin(th);
        const nv = { x: lv.x * c + lv.z * sn, y: lv.y, z: -lv.x * sn + lv.z * c };
        b.setLinvel(nv, true);
      }

      if (hs > 5 && !hb && as > 0.12 && as < s.spinAngle) {
        if (this.drift > 0.05) {
          // drift assist: hold a slide angle you choose with the steering —
          // steer into the turn for more angle, counter-steer to straighten out
          const into = -inp.steer * Math.sign(slip);                  // +1 = steering into the drift
          const target = Math.max(0, 0.2 + 0.5 * into) * Math.sign(slip);      // no steering = ease out of it
          const k = this.drift * s.driftAssist;
          av.y += (2.5 * slipRate - 10 * (target - slip)) * k * dt;
          b.setAngvel(av, true);
          // keep momentum through a drift on throttle (real tyres scrub too much speed for an arcade game)
          const push = s.mass * s.driftPush * this.drift * inp.throttle * dt / hs;
          b.applyImpulse({ x: lv.x * push, y: 0, z: lv.z * push }, true);
        } else if (as > 0.25) {
          // normal driving: ease the nose back toward the direction of travel
          const k = s.slideRecovery * (as - 0.25) * Math.sign(slip) * Math.min(1, hs / 15);
          av.y += k * dt;
          b.setAngvel(av, true);
        }
      }
      // spin-out assist: softly cap how fast the car can rotate on the ground
      if (Math.abs(av.y) > s.maxYawRate) {
        const ny = Math.sign(av.y) * (s.maxYawRate + (Math.abs(av.y) - s.maxYawRate) * 0.85);
        b.setAngvel({ x: av.x, y: ny, z: av.z }, true);
      }
      // and the nose can't swing round much faster than the path bends (outside a drift or handbrake
      // turn), so going in too fast pushes wide instead of spinning
      if (!hb && this.drift < 0.3 && hs > 8) {
        const w = b.angvel(), cap = latLimit(Math.sign(w.y)) / hs * 1.4 + 0.15;
        if (Math.abs(w.y) > cap) b.setAngvel({ x: w.x, y: Math.sign(w.y) * (cap + (Math.abs(w.y) - cap) * 0.6), z: w.z }, true);
      }
      // hard cap on cornering grip: if the tyres bent the path more than the limit allows since the
      // last step, the car runs wide instead (too fast for a flat corner = you slide out to the edge)
      if (this.prevVh !== null && hs > 6) {
        const cv = b.linvel(), nh = Math.atan2(cv.x, cv.z);              // (after the assists above)
        const d = Math.atan2(Math.sin(nh - this.prevVh), Math.cos(nh - this.prevVh));
        const maxD = latLimit(Math.sign(d)) * 1.1 / hs * dt;
        if (Math.abs(d) > maxD) {
          const th = -(Math.abs(d) - maxD) * Math.sign(d), c = Math.cos(th), sn = Math.sin(th);
          b.setLinvel({ x: cv.x * c + cv.z * sn, y: cv.y, z: -cv.x * sn + cv.z * c }, true);
        }
      }
    } else if (contacts === 0 && this.flip) {
      // a flip: one full turn about the car's own side axis, smooth in and out, taking FLIP_TIME.
      // It always ends exactly how the car was when it started, so start it too late and you land on your roof.
      const F = this.flip;
      F.t += dt;
      const k = Math.min(1, F.t / F.T), e = k * k * (3 - 2 * k), rate = (6 * k * (1 - k)) / F.T;
      const h = F.dir * Math.PI * e;                                  // half the angle so far
      b.setRotation(qmul(F.q0, { x: F.local.x * Math.sin(h), y: 0, z: F.local.z * Math.sin(h), w: Math.cos(h) }), true);
      const w = F.dir * Math.PI * 2 * rate;
      b.setAngvel({ x: F.axis.x * w + F.w0.x, y: F.axis.y * w + F.w0.y, z: F.axis.z * w + F.w0.z }, true);
      if (k >= 1) { b.setRotation(F.q0, true); b.setAngvel(F.w0, true); this.trick = { name: F.name, ok: true, air: true }; this.flip = null; }
    } else if (contacts === 0 && this.airTime > 0.12) {
      // air control (pitch with throttle/brake keys, roll with steer) + gentle auto-level
      const want = add(add(scale(left, inp.pitch * s.air.pitch), scale(fwd, -inp.roll * s.air.roll)), scale(up, inp.roll * s.air.yaw * 0.3));
      const lvl = cross(up, { x: 0, y: 1, z: 0 });     // axis that rotates up toward world up
      const lvlAmt = inp.pitch === 0 && inp.roll === 0 ? s.air.level : s.air.level * 0.3;
      const dv = {
        x: (want.x + lvl.x * lvlAmt - av.x * s.air.damping) * dt,
        y: (want.y + lvl.y * lvlAmt - av.y * s.air.damping) * dt,
        z: (want.z + lvl.z * lvlAmt - av.z * s.air.damping) * dt,
      };
      b.setAngvel({ x: av.x + dv.x, y: av.y + dv.y, z: av.z + dv.z }, true);
    }

    { const cv = b.linvel(); this.prevVh = contacts >= 2 && Math.hypot(cv.x, cv.z) > 3 ? Math.atan2(cv.x, cv.z) : null; }
    // speed limit across the ground (falling isn't limited)
    { const cv = b.linvel(), h = Math.hypot(cv.x, cv.z); if (h > MAX_SPEED) { const k = MAX_SPEED / h; b.setLinvel({ x: cv.x * k, y: cv.y, z: cv.z * k }, true); } }

    // track how long we've been stuck upside down
    if (up.y < 0.3 && aspeed < 3) this.upsideDownTime += dt; else this.upsideDownTime = 0;
  }

  // tricks, only in the air and one at a time:
  //   kind 'flip': dir +1 front flip, -1 backflip (about the car's side axis)
  //   kind 'roll': dir +1 barrel roll to the right, -1 to the left (about the car's length)
  startFlip(dir, kind = 'flip') {
    if (this.flip || this.grounded > 0 || this.airTime < 0.1) return false;
    const b = this.body, q0 = b.rotation(), av = b.angvel();
    const roll = kind === 'roll';
    const local = roll ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
    const axis = rotate(q0, local);
    // keep any yaw spin the car already has, drop the tumble: the flip does the rotating
    const along = av.x * axis.x + av.y * axis.y + av.z * axis.z;
    const w0 = { x: (av.x - axis.x * along) * 0.3, y: (av.y - axis.y * along) * 0.3, z: (av.z - axis.z * along) * 0.3 };
    const name = roll ? 'Barrel roll' : dir > 0 ? 'Front flip' : 'Backflip';
    this.flip = { dir, t: 0, T: roll ? ROLL_TIME : FLIP_TIME, q0: { x: q0.x, y: q0.y, z: q0.z, w: q0.w }, local, axis, w0, name };
    return true;
  }

  reset(pos, yaw) {
    this.resets = (this.resets ?? 0) + 1;          // (the run anti-cheat ignores the jump a reset makes)
    this.flip = null;
    this.body.setTranslation(pos, true);
    this.body.setRotation(yawQuat(yaw), true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.steerAngle = 0;
    this.drift = 0;
  }

  destroy() {
    this.world.removeVehicleController(this.vehicle);
    this.world.removeRigidBody(this.body);
  }

  yaw() {
    const f = rotate(this.body.rotation(), { x: 0, y: 0, z: 1 });
    return Math.atan2(f.x, f.z);
  }
}

// ---------------------------------------------------------------- small vector helpers
export const FLIP_TIME = 1.0;     // seconds for a full flip
export const ROLL_TIME = 0.85;    // seconds for a barrel roll (rolling round the long axis is quicker)
function qmul(a, b) {
  return {
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  };
}
export function yawQuat(yaw) { return { w: Math.cos(yaw / 2), x: 0, y: Math.sin(yaw / 2), z: 0 }; }
export function rotate(q, v) {
  const { x, y, z, w } = q;
  const ix = w * v.x + y * v.z - z * v.y, iy = w * v.y + z * v.x - x * v.z;
  const iz = w * v.z + x * v.y - y * v.x, iw = -x * v.x - y * v.y - z * v.z;
  return {
    x: ix * w + iw * -x + iy * -z - iz * -y,
    y: iy * w + iw * -y + iz * -x - ix * -z,
    z: iz * w + iw * -z + ix * -y - iy * -x,
  };
}
const scale = (v, k) => ({ x: v.x * k, y: v.y * k, z: v.z * k });
const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const cross = (a, b) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

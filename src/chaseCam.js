// Chase camera (from behind) and first-person camera (from the driver's eyes).
// Drag the mouse to look around; let go and the view eases back behind the car.
import * as THREE from 'three';

let MODES = [];

export class ChaseCamera {
  constructor(camera, heightAt) {
    this.camera = camera;
    this.heightAt = heightAt;
    this.mode = 0;
    this.yaw = 0;
    this.pos = new THREE.Vector3();
    this.first = true;
    this.lookYaw = 0; this.lookPitch = 0;   // free look offsets (radians)
    this.held = false; this.idle = 0;
  }

  // free look: dx/dy in pixels while the mouse is dragged
  drag(dx, dy) {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    this.held = true; this.idle = 0;
    this.lookYaw -= dx * 0.006;
    this.lookPitch = THREE.MathUtils.clamp(this.lookPitch + dy * 0.005, -0.9, 1.1);
  }
  release() { this.held = false; }

  // after letting go, wait a moment then ease back to the normal view
  relax(dt) {
    this.lookYaw = Math.atan2(Math.sin(this.lookYaw), Math.cos(this.lookYaw));
    if (this.held) return;
    this.idle += dt;
    if (this.idle < 0.6) return;
    const k = Math.exp(-dt * 4);
    this.lookYaw *= k; this.lookPitch *= k;
    if (Math.abs(this.lookYaw) < 1e-3 && Math.abs(this.lookPitch) < 1e-3) this.lookYaw = this.lookPitch = 0;
  }

  // camera distances come from each vehicle's spec
  // box = the car model's size (local space); cockpit = where the driver's eyes are (from the model).
  // Anything without a cockpit falls back to a camera on the roof.
  setVehicle(cam, box, model, cockpit) {
    const len = box.max.z - box.min.z, midZ = (box.max.z + box.min.z) / 2;
    MODES = [
      { dist: cam.dist, height: cam.height, look: cam.look },
      cockpit?.eye ? { fp: cockpit, model } : roofMode(box, len, midZ, model, cam.pov),
    ];
    this.roofQ = null;
    this.first = true;
  }

  setMode(m) { this.mode = m; this.first = true; this.lookYaw = this.lookPitch = 0; }

  snap() { this.first = true; }

  update(dt, carPos, carQuat, vel, speed) {
    const m = MODES[this.mode];
    const cam = this.camera;
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(carQuat);
    this.relax(dt);

    if (m.fp) {
      // first person: at the eyes, facing the way the car faces (rolls and flips with it).
      // A touch of smoothing on the turn so every bump doesn't shake the view.
      m.fp.eye.getWorldPosition(cam.position);
      // facing: mostly the drawn body (so you feel the springs, and lean with a bike), a bit of the real car
      m.model.getWorldQuaternion(_q);
      if (m.fp.frame) _q.slerp(m.fp.frame.getWorldQuaternion(_q3), 0.6);
      const pitch = THREE.MathUtils.clamp((m.fp.pitch ?? -0.03) - this.lookPitch * 0.8, -0.9, 0.9);
      _e.set(pitch, Math.PI + this.lookYaw * 1.3, 0, 'YXZ');
      _q.multiply(_q2.setFromEuler(_e));
      if (this.first) cam.quaternion.copy(_q);
      else cam.quaternion.slerp(_q, 1 - Math.exp(-dt * 22));
      this.first = false;
      if (cam.near !== 0.04) { cam.near = 0.04; }
      this.fov(dt, speed, m.fp.fov ?? 74);
      return;
    }
    if (cam.near !== 0.1) cam.near = 0.1;

    if (m.roof) {
      // fixed to the car, with a touch of smoothing on the rotation so bumps don't shake you
      const p = new THREE.Vector3(...m.roof).applyQuaternion(carQuat).add(carPos);
      const dir = new THREE.Vector3(m.look[0] - m.roof[0], m.look[1] - m.roof[1], m.look[2] - m.roof[2]);
      if (this.lookYaw || this.lookPitch) {
        dir.applyAxisAngle(_x, THREE.MathUtils.clamp(-this.lookPitch * 0.8, -0.6, 0.9));
        dir.applyAxisAngle(_y, this.lookYaw);
      }
      const look = dir.applyQuaternion(carQuat).add(p);
      cam.position.copy(p);
      const prev = cam.quaternion.clone();
      cam.lookAt(look);
      if (this.roofQ && !this.first) cam.quaternion.copy(prev.slerp(cam.quaternion, 1 - Math.exp(-dt * 18)));
      this.roofQ = true; this.first = false;
      this.fov(dt, speed, 70);
      return;
    }

    // which way should the camera face? car heading, or travel direction when moving fast/flying
    const carYaw = Math.atan2(fwd.x, fwd.z);
    const hs = Math.hypot(vel.x, vel.z);
    let targetYaw = carYaw;
    if (hs > 4 && speed > -2) {
      const velYaw = Math.atan2(vel.x, vel.z);
      targetYaw = lerpAngle(carYaw, velYaw, Math.min(1, (hs - 4) / 10) * 0.6);
    }
    if (this.first) this.yaw = targetYaw;
    this.yaw = lerpAngle(this.yaw, targetYaw, 1 - Math.exp(-dt * 4.5));

    const back = new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    const want = carPos.clone().addScaledVector(back, -m.dist);
    want.y = carPos.y + m.height;
    const ground = this.heightAt(want.x, want.z) + 0.8;
    if (want.y < ground) want.y = ground;

    if (this.first) { this.pos.copy(want); this.first = false; }
    const k = 1 - Math.exp(-dt * 10);
    this.pos.x += (want.x - this.pos.x) * k;
    this.pos.z += (want.z - this.pos.z) * k;
    this.pos.y += (want.y - this.pos.y) * (1 - Math.exp(-dt * 5));
    // never let the camera get too far from the car (big jumps)
    const off = this.pos.clone().sub(carPos);
    const maxD = m.dist * 1.6;
    if (off.length() > maxD) this.pos.copy(carPos).addScaledVector(off.normalize(), maxD);

    cam.position.copy(this.pos);
    if (this.lookYaw || this.lookPitch) {
      // free look: swing the camera round the car (same distance), never into the ground
      const off = this.pos.clone().sub(carPos), r = off.length();
      const yaw = Math.atan2(off.x, off.z) + this.lookYaw;
      const el = THREE.MathUtils.clamp(Math.atan2(off.y, Math.hypot(off.x, off.z)) + this.lookPitch, -0.1, 1.35);
      cam.position.set(carPos.x + Math.sin(yaw) * Math.cos(el) * r, carPos.y + Math.sin(el) * r, carPos.z + Math.cos(yaw) * Math.cos(el) * r);
      const g = this.heightAt(cam.position.x, cam.position.z) + 0.6;
      if (cam.position.y < g) cam.position.y = g;
    }
    cam.lookAt(carPos.x, carPos.y + m.look, carPos.z);
    this.fov(dt, speed);
  }

  fov(dt, speed, base = 62) {
    const target = base + Math.min(16, Math.abs(speed) * 0.4) + (this.boost ? 9 : 0);   // (boost: nitro widens the view)
    this.camera.fov += (target - this.camera.fov) * (1 - Math.exp(-dt * 3));
    this.camera.updateProjectionMatrix();
  }
}

// roof camera: finds the roof by scanning the model's top outline down the middle,
// sits just above the front of the roof and tilts down so the bonnet and nose fill
// the bottom of the screen with the road ahead filling the rest
const _x = new THREE.Vector3(1, 0, 0), _y = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion(), _e = new THREE.Euler();
const _ray = new THREE.Raycaster(), _o = new THREE.Vector3(), _down = new THREE.Vector3(0, -1, 0);
function roofMode(box, len, midZ, model, pov) {
  const h = box.max.y - box.min.y;
  const top = [];                                                     // [z, top height] along the centre
  if (model) {
    model.updateMatrixWorld(true);
    for (let z = box.max.z; z >= box.min.z; z -= 0.05) {
      let y = -Infinity;
      for (const x of [-0.25, 0, 0.25]) {
        _ray.set(_o.set(x, box.max.y + 1, z), _down);
        const hit = _ray.intersectObject(model, true)[0];
        if (hit) y = Math.max(y, hit.point.y);
      }
      top.push([z, y]);
    }
  }
  let roofH = -Infinity;
  for (const [z, y] of top) if (z > midZ - len * 0.3 && z < midZ + len * 0.15) roofH = Math.max(roofH, y);
  if (!isFinite(roofH)) roofH = box.max.y;
  let roofZ = midZ;
  for (const [z, y] of top) if (y >= roofH - 0.08) { roofZ = z; break; }   // frontmost point of the roof
  let noseY = -Infinity;
  for (const [z, y] of top) if (z > box.max.z - len * 0.15 && isFinite(y)) noseY = Math.max(noseY, y);
  if (!isFinite(noseY)) noseY = box.min.y + h * 0.45;
  // vehicles with a rider (quad, bike): sit just over the rider's right shoulder instead
  // (pov can say how far: { x, up, back })
  const P = pov ? { x: 0.55, up: 0.45, back: 0.9, ...(typeof pov === 'object' ? pov : {}) } : null;
  const cx = P ? P.x : 0, cy = P ? roofH + P.up : roofH + 0.42, cz = P ? roofZ - P.back : roofZ - 0.15;
  const nose = Math.atan2(cy - noseY, box.max.z - cz);               // how far below level the nose is
  const pitch = THREE.MathUtils.clamp(nose - Math.atan(0.55 * Math.tan(THREE.MathUtils.degToRad(35))), 0.1, 0.42);
  return { roof: [cx, cy, cz], look: [cx * 0.5, cy - Math.sin(pitch) * 10, cz + Math.cos(pitch) * 10] };
}

function lerpAngle(a, b, t) {
  let d = b - a;
  d = Math.atan2(Math.sin(d), Math.cos(d));
  return a + d * t;
}

// Every car drives the same. One set of performance numbers (the Rally Hatch's: engine, top speed,
// grip, brakes, steering, suspension, weight, air control) goes on every car, so every car can clear
// every line and races are fair. What's left from each car's own spec is its shape: body size,
// cabin, wheel positions and sizes, centre of mass and camera. The Dirt Bike keeps its balancing
// (without it a bike just falls over), but nothing makes it quicker.

import { RALLY_CAR } from '../carPhysics.js';
import { TROPHY_TRUCK } from './truckSpec.js';
import { RETRO_RALLY } from './retroSpec.js';
import { QUAD } from './quadSpec.js';
import { BUGGY } from './buggySpec.js';
import { MONSTER } from './monsterSpec.js';
import { DRIFT_COUPE } from './driftSpec.js';
import { MUSCLE } from './muscleSpec.js';
import { DIRT_BIKE } from './dirtBikeSpec.js';

// the numbers every car shares
const SHARED = ['driven', 'mass', 'suspension', 'grip', 'engine', 'brake', 'handbrake', 'steer', 'turnRate', 'air', 'antiRoll',
  'slideRecovery', 'spinAngle', 'driftPush', 'driftAssist', 'maxYawRate', 'downforce'];
// special handling some cars used to have (turbo lag, power oversteer, extra grip, rear-wheel steering)
const EXTRAS = ['turboLag', 'powerOversteer', 'gripAssist', 'rearSteer'];

export function sameStats(own) {
  const s = { ...own };
  for (const k of EXTRAS) delete s[k];
  for (const k of SHARED) s[k] = structuredClone(RALLY_CAR[k]);
  return s;
}

export const SPECS = {
  rally: sameStats(RALLY_CAR), retro: sameStats(RETRO_RALLY), drift: sameStats(DRIFT_COUPE), muscle: sameStats(MUSCLE),
  quad: sameStats(QUAD), bike: sameStats(DIRT_BIKE), buggy: sameStats(BUGGY), trophy: sameStats(TROPHY_TRUCK), monster: sameStats(MONSTER),
};

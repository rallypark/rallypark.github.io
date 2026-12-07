// Every drivable vehicle: physics spec, model builder and sound. Every car drives the same (see
// stats.js): the specs here are the shared stats on each car's own body and wheels.
import { SPECS } from './stats.js';
import { buildRallyCar } from './rallyCar.js';
import { buildTrophyTruck } from './trophyTruck.js';
import { buildRetroRally } from './retroRally.js';
import { buildQuad } from './quad.js';
import { buildBuggy } from './buggy.js';
import { buildMonsterTruck } from './monsterTruck.js';
import { buildDriftCoupe } from './driftCoupe.js';
import { buildMuscleCar } from './muscleCar.js';
import { buildDirtBike } from './dirtBike.js';

export const VEHICLES = [
  { id: 'rally', name: 'Rally Hatch', spec: SPECS.rally, build: buildRallyCar, sound: { engine: 'rally4', gearbox: 'rally', volume: 0.85 },
    desc: 'The classic rally hatch. Where it all started.' },
  { id: 'retro', name: '80s Turbo Rally', spec: SPECS.retro, build: buildRetroRally, sound: { engine: 'i5', gearbox: 'retro', volume: 0.9 },
    desc: 'Boxy 80s turbo rally legend.' },
  { id: 'drift', name: 'Drift Coupe', spec: SPECS.drift, build: buildDriftCoupe, sound: { engine: 'i6turbo', gearbox: 'drift', volume: 0.9 },
    desc: 'Low, wide drift coupe.' },
  { id: 'muscle', name: 'Muscle Car', spec: SPECS.muscle, build: buildMuscleCar, sound: { engine: 'v8muscle', gearbox: 'muscle', volume: 1.0 },
    desc: 'Big American muscle car.' },
  { id: 'quad', name: 'Quad Bike', spec: SPECS.quad, build: buildQuad, sound: { engine: 'single', gearbox: 'quad', volume: 0.85 },
    desc: 'Chunky quad bike. You ride it out in the open.' },
  { id: 'bike', name: 'Dirt Bike', spec: SPECS.bike, build: buildDirtBike, sound: { engine: 'mx', gearbox: 'bike', volume: 0.85 },
    desc: 'Motocross bike. Leans into every turn.' },
  { id: 'buggy', name: 'Dune Buggy', spec: SPECS.buggy, build: buildBuggy, sound: { engine: 'boxer4', gearbox: 'buggy', volume: 0.9 },
    desc: 'Tube-frame dune buggy.' },
  { id: 'trophy', name: 'Trophy Truck', spec: SPECS.trophy, build: buildTrophyTruck, sound: { engine: 'v8', gearbox: 'truck', volume: 1.05 },
    desc: 'Long-travel desert trophy truck.' },
  { id: 'monster', name: 'Monster Truck', spec: SPECS.monster, build: buildMonsterTruck, sound: { engine: 'v8blown', gearbox: 'monster', volume: 1.0 },
    desc: 'Lifted pickup on giant tyres.' },
];

// quick facts for the garage screen: the same for every car (measured in the car sim)
for (const v of VEHICLES) v.facts = { top: 145, zeroTo100: '4.9', drive: 'AWD' };

// All maps. Each entry: build(opts) -> map, env = sky/fog/light colours.
import { buildGreenField } from './greenField.js';
import { buildCanyon, CANYON_ENV } from './canyon.js';
import { buildSnowMountain, SNOW_ENV } from './snow.js';
import { buildFreeway, FREEWAY_ENV } from './freeway.js';

export const GREEN_ENV = {
  fog: 0xc2d3e3, sky: { turbidity: 2.2, rayleigh: 2.2 }, hemiSky: 0xcfe3ff, hemiGround: 0x5b5236,
  ground: 0x4d5a34, dust: 0xa88563, sunElevation: 38,
};

export const MAP_DEFS = {
  green: { build: buildGreenField, env: GREEN_ENV, board: 'green4' },   // board: leaderboard key (bumped when the lines are rebuilt: green4 = Dec 2026)
  canyon: { build: buildCanyon, env: CANYON_ENV, board: 'canyon2' },   // (canyon2 = rebuilt lines, Dec 2026)
  snow: { build: buildSnowMountain, env: SNOW_ENV, board: 'snow2' },   // (snow2 = rebuilt lines, Dec 2026)
  freeway: { build: buildFreeway, env: FREEWAY_ENV, board: 'freeway2' },   // (freeway2 = rebuilt as an interchange, Dec 2026)
};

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
  green: { build: buildGreenField, env: GREEN_ENV, board: 'green5' },   // board: leaderboard key (bumped when the lines or cars change: 5 = every car the same stats, Dec 2026)
  canyon: { build: buildCanyon, env: CANYON_ENV, board: 'canyon3' },   // (canyon3 = same stats for every car)
  snow: { build: buildSnowMountain, env: SNOW_ENV, board: 'snow3' },   // (snow3 = same stats for every car)
  freeway: { build: buildFreeway, env: FREEWAY_ENV, board: 'freeway3' },   // (freeway3 = same stats for every car)
};

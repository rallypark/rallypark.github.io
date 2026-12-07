// Per line: medal times (ms), the fastest believable time (ms) and the cars that clear every gap.
// Made by riding every car down every line in the simulator (tools/gaptune.mjs medals):
// gold is just off the fastest clean run, silver +10%, bronze +30%. min is 70% of the fastest
// finish by any car: anything quicker isn't saved (the database rules check it too).
// Every car has the same stats now, so every car clears every line.
export const MEDALS = {
  green: {
    'Meadow Flow': { medals: [103500, 114000, 135000], min: 67000, cars: ["rally", "retro", "drift", "muscle", "quad", "bike", "buggy", "trophy", "monster"] },
    'Gap Run': { medals: [91500, 101000, 119000], min: 59000, cars: ["rally", "retro", "drift", "muscle", "quad", "bike", "buggy", "trophy", "monster"] },
    'Ridge Line': { medals: [104000, 114500, 135500], min: 67000, cars: ["rally", "retro", "drift", "muscle", "quad", "bike", "buggy", "trophy", "monster"] },
    'The Gauntlet': { medals: [89000, 98000, 116000], min: 57000, cars: ["rally", "retro", "drift", "muscle", "quad", "bike", "buggy", "trophy", "monster"] },
    'Send It': { medals: [50000, 55500, 65000], min: 32000, cars: ["rally", "retro", "drift", "muscle", "quad", "bike", "buggy", "trophy", "monster"] },
  },
  canyon: {
    'Hop Line': { medals: [75000, 82500, 97500], min: 48000, cars: ["rally", "retro", "drift", "muscle", "quad", "bike", "buggy", "trophy", "monster"] },
    'Canyon Gap': { medals: [86500, 95500, 112500], min: 55500, cars: ["rally", "retro", "drift", "muscle", "quad", "bike", "buggy", "trophy", "monster"] },
    'Mega Canyon': { medals: [73500, 81000, 96000], min: 47000, cars: ["rally", "retro", "drift", "muscle", "quad", "bike", "buggy", "trophy", "monster"] },
    'Double Cross': { medals: [104000, 114500, 135500], min: 67000, cars: ["rally", "retro", "drift", "muscle", "quad", "bike", "buggy", "trophy", "monster"] },
    'Canyon Floor': { medals: [66000, 73000, 86000], min: 42500, cars: ["rally", "retro", "drift", "muscle", "quad", "bike", "buggy", "trophy", "monster"] },
  },
  snow: {
    'Valley Flow': { medals: [67000, 74000, 87500], min: 43000, cars: ["rally", "retro", "drift", "muscle", "quad", "bike", "buggy", "trophy", "monster"] },
    'Forest Run': { medals: [73000, 80500, 95000], min: 47000, cars: ["rally", "retro", "drift", "muscle", "quad", "bike", "buggy", "trophy", "monster"] },
    'Glacier Gap': { medals: [49000, 54000, 64000], min: 31000, cars: ["rally", "retro", "drift", "muscle", "quad", "bike", "buggy", "trophy", "monster"] },
    'Avalanche': { medals: [45500, 50500, 59500], min: 29000, cars: ["rally", "retro", "drift", "muscle", "quad", "bike", "buggy", "trophy", "monster"] },
    'Big Mountain': { medals: [57000, 63000, 74500], min: 36500, cars: ["rally", "retro", "drift", "muscle", "quad", "bike", "buggy", "trophy", "monster"] },
  },
  freeway: {
    'Express Lane': { medals: [80000, 88000, 104000], min: 51500, cars: ["rally", "retro", "drift", "muscle", "quad", "bike", "buggy", "trophy", "monster"] },
    'Missing Span': { medals: [90500, 100000, 118000], min: 58000, cars: ["rally", "retro", "drift", "muscle", "quad", "bike", "buggy", "trophy", "monster"] },
    'Overpass': { medals: [100000, 110500, 130000], min: 64500, cars: ["rally", "retro", "drift", "muscle", "quad", "bike", "buggy", "trophy", "monster"] },
    'Flyover': { medals: [91000, 100500, 118500], min: 58500, cars: ["rally", "retro", "drift", "muscle", "quad", "bike", "buggy", "trophy", "monster"] },
    'Dead End': { medals: [98500, 108500, 128500], min: 63500, cars: ["rally", "retro", "drift", "muscle", "quad", "bike", "buggy", "trophy", "monster"] },
  },
};

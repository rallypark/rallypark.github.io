// Per line: medal times (ms), the fastest believable time (ms) and the cars that clear every gap.
// Made by riding every car down every line in the simulator (tools/gaptune.mjs medals):
// gold is just off the fastest clean run, silver +15%, bronze +35%. min is 70% of the fastest
// finish by any car: anything quicker isn't saved (the database rules check it too).
export const MEDALS = {
  green: {
    'Meadow Flow': { medals: [94000, 104000, 122000], min: 63000, cars: ["retro", "drift", "bike", "trophy", "muscle", "rally", "buggy", "monster", "quad"] },
    'Gap Run': { medals: [85500, 94000, 111000], min: 57000, cars: ["retro", "drift", "bike", "trophy", "muscle", "buggy", "rally"] },
    'Ridge Line': { medals: [97500, 107000, 126000], min: 65000, cars: ["drift", "retro", "bike", "rally", "trophy", "muscle"] },
    'The Gauntlet': { medals: [82000, 90000, 106000], min: 54000, cars: ["retro", "drift", "rally", "trophy"] },
    'Send It': { medals: [48000, 53000, 62000], min: 31000, cars: ["drift", "bike", "retro", "rally", "trophy"] },
  },
  canyon: {
    'Hop Line': { medals: [67000, 74000, 86000], min: 44000, cars: ["retro", "drift", "bike", "rally", "trophy", "buggy", "muscle", "monster", "quad"] },
    'Canyon Gap': { medals: [79500, 88000, 103000], min: 53000, cars: ["retro", "drift", "bike", "rally", "trophy"] },
    'Mega Canyon': { medals: [66500, 73000, 86000], min: 44000, cars: ["retro", "drift", "muscle", "trophy"] },
    'Double Cross': { medals: [94500, 104000, 122000], min: 63000, cars: ["retro", "drift", "trophy", "muscle"] },
    'Canyon Floor': { medals: [58500, 65000, 76000], min: 39000, cars: ["retro", "trophy", "drift", "muscle", "rally", "buggy", "bike", "monster", "quad"] },
  },
  snow: {
    'Valley Flow': { medals: [61500, 68000, 79000], min: 39000, cars: ["drift", "bike", "trophy", "rally", "muscle", "buggy", "retro", "monster", "quad"] },
    'Forest Run': { medals: [66500, 74000, 86000], min: 44000, cars: ["retro", "drift", "bike", "rally", "trophy", "buggy"] },
    'Glacier Gap': { medals: [38500, 42000, 50000], min: 25000, cars: ["retro", "drift", "bike", "rally", "trophy", "buggy"] },
    'Avalanche': { medals: [41000, 45000, 53000], min: 27000, cars: ["retro", "drift", "muscle", "trophy"] },
    'Big Mountain': { medals: [57000, 63000, 73000], min: 38000, cars: ["muscle", "trophy"] },
  },
  freeway: {
    'Express Lane': { medals: [78000, 86000, 101500], min: 50000, cars: ["drift", "trophy", "bike", "rally", "retro", "buggy", "quad"] },
    'Missing Span': { medals: [83000, 91500, 108000], min: 53500, cars: ["retro", "muscle", "drift", "trophy", "bike", "rally", "buggy"] },
    'Overpass': { medals: [91500, 101000, 119000], min: 59000, cars: ["retro", "muscle", "drift", "trophy", "bike", "rally"] },
    'Flyover': { medals: [83000, 91500, 108000], min: 53500, cars: ["retro", "muscle", "drift", "trophy"] },
    'Dead End': { medals: [89500, 98500, 116500], min: 57500, cars: ["retro", "muscle"] },
  },
};

// Circuit catalogue. Layouts are generated from radial harmonics so every loop
// is guaranteed to be a clean, non-self-intersecting closed circuit.
//
// Each circuit has its own width, gate count, scenery theme and palette. The
// resulting layouts drive very differently: long flowing curves, tight technical
// complexes, fast sweepers and stop-and-go industrial corners.

function radial({
  radius = 200,
  squashX = 1,
  squashZ = 1,
  harmonics = [],
  points = 36,
  rotate = 0,
  wobble = 0,
}) {
  const cp = [];
  for (let i = 0; i < points; i++) {
    const a = (i / points) * Math.PI * 2 + rotate;
    let r = radius;
    for (const [freq, amp, phase = 0] of harmonics) {
      r += radius * amp * Math.sin(freq * a + phase);
    }
    if (wobble) r += radius * wobble * Math.sin(a * 17.3 + 1.7);
    cp.push([Math.cos(a) * r * squashX, Math.sin(a) * r * squashZ]);
  }
  return cp;
}

function polylineLength(cp) {
  let total = 0;
  for (let i = 0; i < cp.length; i++) {
    const a = cp[i];
    const b = cp[(i + 1) % cp.length];
    total += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return total;
}

const PALETTES = {
  gp: {
    skyTop: '#16203f', skyMid: '#3b4f86', skyLow: '#c9876a', skyHorizon: '#ffcf8a',
    sun: '#fff8e6', sunGlow: '#ffb466', fog: 0xb59a86, fogNear: 220, fogFar: 1050,
    ground: '#3f5a2e', groundStyle: 'grass', env: 0.6,
    hemiSky: 0xffe2b8, hemiGround: 0x23301c, sunLight: 0xffcf96, fillLight: 0x7f9cff, bounceLight: 0xff9a5f,
    road: '#2f3036', line: '#f4f1e8', curbA: '#f2efe6', curbB: '#d8262f',
    barrier: 0xd9dde6, marker: 0xd8262f, accent: 0xff3d4a,
  },
  coast: {
    skyTop: '#120d26', skyMid: '#43204a', skyLow: '#b9505a', skyHorizon: '#ff9a5f',
    sun: '#fff3d6', sunGlow: '#ff7a46', fog: 0xd98a68, fogNear: 190, fogFar: 980,
    ground: '#b98d63', groundStyle: 'sand', env: 0.5,
    hemiSky: 0xffc49a, hemiGround: 0x3a2436, sunLight: 0xffb37c, fillLight: 0x8f6bff, bounceLight: 0xff7a45,
    road: '#33323a', line: '#efe6d4', curbA: '#e7e0d1', curbB: '#cf3f2f',
    barrier: 0xd8c3a6, marker: 0xff6a2f, accent: 0xff7a45,
  },
  city: {
    skyTop: '#070912', skyMid: '#181a34', skyLow: '#3b2c63', skyHorizon: '#d1608a',
    sun: '#ffe2f2', sunGlow: '#ff5fa2', fog: 0x2a2340, fogNear: 150, fogFar: 980,
    ground: '#8d8d99', groundStyle: 'city', env: 0.7,
    hemiSky: 0x9db4ff, hemiGround: 0x241a33, sunLight: 0xffb8d8, fillLight: 0x3f7bff, bounceLight: 0xff3d7f,
    road: '#2b2b34', line: '#e8e2f2', curbA: '#e6e0f0', curbB: '#2c50c8',
    barrier: 0x6d7189, marker: 0x5ce1e6, accent: 0x5ce1e6,
  },
  forest: {
    skyTop: '#101a1a', skyMid: '#253a2f', skyLow: '#6b7350', skyHorizon: '#e0a86a',
    sun: '#fff3cf', sunGlow: '#ffb45f', fog: 0x6b7a5e, fogNear: 120, fogFar: 700,
    ground: '#33422c', groundStyle: 'grass', env: 0.4,
    hemiSky: 0xc8e0a8, hemiGround: 0x1d2419, sunLight: 0xffd49a, fillLight: 0x5f8f6a, bounceLight: 0xff9a5f,
    road: '#35343a', line: '#e7ead9', curbA: '#e9e6d1', curbB: '#2f6f45',
    barrier: 0x8a7a5e, marker: 0xffb45f, accent: 0x8dffb0,
  },
  desert: {
    skyTop: '#180d20', skyMid: '#5a2948', skyLow: '#c8655c', skyHorizon: '#ffb066',
    sun: '#fff7dd', sunGlow: '#ff8a4a', fog: 0xd9a06a, fogNear: 230, fogFar: 1100,
    ground: '#b0845d', groundStyle: 'sand', env: 0.55,
    hemiSky: 0xffd2a0, hemiGround: 0x3d2720, sunLight: 0xffc078, fillLight: 0x9b6bff, bounceLight: 0xff7a3f,
    road: '#3a3638', line: '#f2e6cf', curbA: '#efe4cf', curbB: '#d05a35',
    barrier: 0xc9a982, marker: 0xff8f45, accent: 0xffb23d,
  },
  mountain: {
    skyTop: '#0a1024', skyMid: '#1d2c50', skyLow: '#5f6f9a', skyHorizon: '#f0b9a0',
    sun: '#fff2e4', sunGlow: '#ff9f78', fog: 0x8a8fa8, fogNear: 180, fogFar: 900,
    ground: '#4b5560', groundStyle: 'rock', env: 0.65,
    hemiSky: 0xd0dcff, hemiGround: 0x1e2430, sunLight: 0xffd4b8, fillLight: 0x6f8cff, bounceLight: 0xff7a5f,
    road: '#31333c', line: '#e6eaf2', curbA: '#e8edf2', curbB: '#3d5db8',
    barrier: 0x9aa3b5, marker: 0x5ce1e6, accent: 0x9db8ff,
  },
  industrial: {
    skyTop: '#120e0c', skyMid: '#2e231f', skyLow: '#6d4a3b', skyHorizon: '#d99a63',
    sun: '#ffe9c9', sunGlow: '#ff8a4a', fog: 0x6a5a50, fogNear: 130, fogFar: 760,
    ground: '#3a3630', groundStyle: 'asphalt', env: 0.45,
    hemiSky: 0xffc79a, hemiGround: 0x241d19, sunLight: 0xffb87f, fillLight: 0x5f7f9a, bounceLight: 0xff6a3f,
    road: '#302e30', line: '#e8ddc9', curbA: '#e4d6bd', curbB: '#b8492f',
    barrier: 0x8c7a5f, marker: 0xffc46b, accent: 0xffc46b,
  },
  airport: {
    skyTop: '#16223f', skyMid: '#4a5f92', skyLow: '#c58a70', skyHorizon: '#ffd49c',
    sun: '#fff6e0', sunGlow: '#ffb46a', fog: 0xbfa78f, fogNear: 260, fogFar: 1450,
    ground: '#46552f', groundStyle: 'grass', env: 0.55,
    hemiSky: 0xffe6c4, hemiGround: 0x2a3220, sunLight: 0xffd9a8, fillLight: 0x7f9cff, bounceLight: 0xff9a5f,
    road: '#34343a', line: '#f4f1e8', curbA: '#e9e6df', curbB: '#c9c6bf',
    barrier: 0xd9dde6, marker: 0xffc46b, accent: 0xffc46b,
    // The test strip is longer than a race circuit, so its grass apron has to
    // stretch with it (the default ground disc is 1250 m across the radius).
    groundRadius: 2300,
  },
};

// A runway is a stadium: one very long straight out, a wide turnaround and a
// return straight. `straight` is the length of the flat-out run in metres, so
// the player can hold the throttle long enough to find the car's top speed.
function runwayControlPoints({ straight = 3600, radius = 120, gridRun = 200, spacing = 450 } = {}) {
  const x0 = -straight / 2;
  const x1 = straight / 2;
  const cp = [];
  // Start a little way up the main straight so the grid lines up on tarmac.
  for (let x = x0 + gridRun; x < x1 - 1; x += spacing) cp.push([x, -radius]);
  cp.push([x1, -radius]);
  // Right-hand turnaround (a semicircle bulging past the end of the straight).
  for (let k = 1; k < 6; k++) {
    const a = -Math.PI / 2 + (k / 6) * Math.PI;
    cp.push([x1 + Math.cos(a) * radius, Math.sin(a) * radius]);
  }
  cp.push([x1, radius]);
  // Return straight, then the left-hand turnaround.
  for (let x = x1 - spacing; x > x0 + 1; x -= spacing) cp.push([x, radius]);
  cp.push([x0, radius]);
  for (let k = 1; k < 6; k++) {
    const a = Math.PI / 2 + (k / 6) * Math.PI;
    cp.push([x0 + Math.cos(a) * radius, Math.sin(a) * radius]);
  }
  cp.push([x0, -radius]);
  for (let x = x0 + spacing; x < x0 + gridRun - 1; x += spacing) cp.push([x, -radius]);
  return cp;
}

// A city street loop: long straights joined by rounded 90° corners. Each
// corner is a quadratic Bezier sampled every few metres so no single control
// point turns sharply enough for the road ribbon to fold (see tests/circuits).
function streetLoop(corners, { corner = 52, step = 42, arcSteps = 10 } = {}) {
  const n = corners.length;
  const exits = [];
  const entries = [];
  for (let i = 0; i < n; i++) {
    const p = corners[i];
    const prev = corners[(i - 1 + n) % n];
    const next = corners[(i + 1) % n];
    const inLen = Math.hypot(p[0] - prev[0], p[1] - prev[1]) || 1;
    const outLen = Math.hypot(next[0] - p[0], next[1] - p[1]) || 1;
    const r = Math.min(corner, inLen * 0.4, outLen * 0.4);
    entries.push([p[0] - ((p[0] - prev[0]) / inLen) * r, p[1] - ((p[1] - prev[1]) / inLen) * r]);
    exits.push([p[0] + ((next[0] - p[0]) / outLen) * r, p[1] + ((next[1] - p[1]) / outLen) * r]);
  }
  const cp = [];
  const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  for (let i = 0; i < n; i++) {
    // Straight in from the previous corner.
    const from = exits[(i - 1 + n) % n];
    const to = entries[i];
    const run = Math.hypot(to[0] - from[0], to[1] - from[1]);
    const steps = Math.max(1, Math.round(run / step));
    for (let k = 1; k < steps; k++) cp.push(lerp(from, to, k / steps));
    // Quadratic corner: from the straight's end, through the waypoint, to the
    // next straight. It never touches the waypoint, so the turn stays smooth.
    const p = corners[i];
    for (let k = 0; k <= arcSteps; k++) {
      const t = k / arcSteps;
      const u = 1 - t;
      cp.push([
        u * u * to[0] + 2 * u * t * p[0] + t * t * exits[i][0],
        u * u * to[1] + 2 * u * t * p[1] + t * t * exits[i][1],
      ]);
    }
  }
  return cp;
}

// A four-kilometre downtown street circuit: long boulevards, twelve 90° city
// corners and a few tight in-field blocks. This is the "open world" venue.
const DOWNTOWN_CP = streetLoop([
  [-410, -370], [380, -370], [380, -100], [220, -100], [220, 100], [410, 100],
  [410, 370], [80, 370], [80, 200], [-140, 200], [-140, 380], [-410, 380],
  [-410, 50], [-240, 50], [-240, -170], [-410, -170],
]);

// SABLE RING: the centreline of the Circuit de Spa-Francorchamps (from the
// MIT-licensed bacinger/f1-circuits GeoJSON), projected to metres, scaled to
// 0.66, smoothed and resampled every ~22 m. The track is flat, so Eau Rouge
// is a fast left-right kink rather than a climb.
const SABLE_CP = [
  [-132, -629.6], [-142.9, -648.7], [-153.9, -667.9], [-164.9, -687], [-175.9, -706.1],
  [-186.9, -725.2], [-197.8, -744.2], [-208.8, -763.3], [-219.8, -782.4], [-230.7, -801.6],
  [-241.4, -820.9], [-241.4, -831.1], [-240, -835.3], [-237.5, -838.1], [-233.3, -838],
  [-228.2, -836.5], [-216.9, -831.5], [-197.1, -821.8], [-177.2, -812.3], [-157.4, -802.7],
  [-137.8, -792.5], [-119, -781.1], [-100.9, -768.6], [-83.3, -755.3], [-66.3, -741.3],
  [-50.2, -726.2], [-35.5, -709.8], [-21.2, -693.1], [-6.9, -676.3], [7.3, -659.5],
  [21.6, -642.7], [35.8, -625.9], [50, -609.1], [64.3, -592.3], [78.7, -575.6], [95.9, -562],
  [114.5, -550.2], [131.8, -536.7], [144.4, -518.6], [152.5, -498.2], [156.2, -476.5],
  [159.7, -454.8], [168.7, -434.8], [180.3, -416], [192, -397.4], [203.7, -378.7],
  [215.4, -360.1], [227.2, -341.4], [238.9, -322.8], [250.6, -304.1], [261.9, -285.2],
  [271.6, -265.4], [279.5, -244.9], [285.7, -223.7], [291.9, -202.6], [298, -181.4],
  [304.1, -160.2], [310.2, -139.1], [316.3, -117.9], [322.4, -96.7], [328.6, -75.6],
  [334.7, -54.4], [340.9, -33.3], [347, -12.1], [353.2, 9], [359.3, 30.2], [365.5, 51.3],
  [371.7, 72.5], [377.8, 93.6], [384, 114.8], [390.1, 136], [396.2, 157.1], [402.3, 178.3],
  [408.4, 199.5], [414.1, 220.7], [416.2, 242.4], [404.1, 260.3], [386.3, 273], [378.3, 293.2],
  [381.8, 314.9], [386.5, 336.4], [391, 358], [390.6, 379.7], [377.9, 397.3], [359.9, 410.1],
  [341.8, 422.6], [323.6, 435.1], [305.5, 447.6], [287.3, 460], [269.1, 472.5], [250.9, 484.9],
  [232.6, 497.2], [214.2, 509.3], [193.1, 512.7], [174.7, 501.4], [167.8, 480.9],
  [175.1, 460.6], [192.4, 447.2], [211.1, 435.6], [229.9, 424], [248.5, 412.2], [263.6, 396.6],
  [264.9, 375.1], [258.4, 354], [251.3, 333.2], [244.3, 312.3], [237.5, 291.3], [231.5, 270.1],
  [226.8, 248.6], [222.4, 227], [218.1, 205.4], [214, 183.8], [210, 162.1], [206.1, 140.4],
  [202.4, 118.7], [198.7, 97], [192.9, 75.8], [180, 58.1], [162.3, 45.2], [141.3, 39],
  [119.4, 37.1], [97.4, 36.1], [75.6, 38.9], [54.9, 46.5], [36.7, 58.8], [21.7, 74.8],
  [10.7, 93.9], [1.9, 114.1], [-6.5, 134.5], [-14.7, 154.9], [-22.9, 175.3], [-31.2, 195.8],
  [-39.4, 216.2], [-47.7, 236.6], [-56, 257], [-64.5, 277.3], [-74.8, 296.7], [-91.9, 310.4],
  [-113.1, 315.7], [-134.5, 311.3], [-153.4, 300.2], [-174.1, 292.9], [-195.9, 295],
  [-214.5, 306.2], [-227.7, 323.9], [-239.7, 342.3], [-251.6, 360.8], [-263.5, 379.4],
  [-275.5, 397.9], [-287.7, 416.3], [-303.2, 431.3], [-324.7, 433.5], [-343.8, 422.8],
  [-361.7, 409.9], [-379.5, 397], [-397.3, 383.9], [-412, 367.8], [-421, 347.8], [-422.8, 326],
  [-417.6, 304.6], [-409.9, 284], [-401.7, 263.6], [-391.3, 244.2], [-379.2, 225.7],
  [-365.6, 208.4], [-350.9, 192], [-335.5, 176.3], [-319.7, 160.9], [-303.5, 146],
  [-286.3, 132.2], [-267.9, 120.2], [-248.5, 109.8], [-228.9, 99.6], [-209.4, 89.4],
  [-189.8, 79.3], [-170.3, 69.1], [-150.9, 58.7], [-132.4, 46.7], [-115.6, 32.5],
  [-100.6, 16.4], [-87.4, -1.2], [-76.5, -20.3], [-66.7, -40.1], [-57.6, -60.1],
  [-48.5, -80.2], [-39.4, -100.3], [-30.9, -120.6], [-26.4, -142.1], [-27.2, -164.1],
  [-33.9, -185], [-41.8, -205.6], [-49.8, -226.1], [-57.8, -246.7], [-65.6, -267.2],
  [-73.4, -287.9], [-80.8, -308.6], [-86.9, -329.8], [-91.4, -351.3], [-94.8, -373.1],
  [-97.1, -395], [-98.8, -417], [-100.3, -438.9], [-101.8, -460.9], [-103.1, -482.9],
  [-99.5, -492.3], [-93, -498.8], [-81.8, -498.5], [-76.1, -498], [-71.1, -498.4],
  [-67.9, -501.6], [-65.9, -505.9], [-64.8, -515.8], [-69.3, -525.2], [-76, -534.8],
  [-87.5, -553.5], [-98.8, -572.5], [-109.9, -591.5], [-121, -610.5],
];

const RAW = [
  {
    id: 'sunset-coast',
    name: 'SUNSET COAST',
    location: 'Costa Dorada',
    subtitle: 'The original. Long straights, a fast infield and a sunset you can taste.',
    theme: 'coast',
    unlockRank: 0,
    difficulty: 1,
    width: 7.4,
    gates: 8,
    laps: 3,
    pads: [0.055, 0.30, 0.545, 0.79],
    features: ['Fast sweepers', 'Long main straight', 'Forgiving run-off'],
    cp: [
      [-92, -256], [-10, -268], [68, -272], [138, -252], [180, -208],
      [206, -152], [214, -84], [186, -28], [126, 26], [54, 38],
      // Hairpin (~16 m radius). This used to be a single 136° kink, so the
      // road edges and barriers folded across the corner.
      [24, 30], [8, 24], [3, 12], [8, 1], [22, -3],
      [70, 6], [135, -12], [172, -62], [158, -120], [100, -146],
      [58, -122], [18, -148], [-28, -190], [-92, -206], [-148, -176],
      [-164, -116], [-202, -78], [-250, -102], [-266, -164], [-236, -220],
      [-168, -242],
    ],
  },
  {
    id: 'neon-city',
    name: 'NEON MILE',
    location: 'Kowloon Heights',
    subtitle: 'A tight downtown loop under a wall of neon. Brake late and pray.',
    theme: 'city',
    unlockRank: 1,
    difficulty: 2,
    width: 7.8,
    gates: 9,
    laps: 3,
    pads: [0.09, 0.34, 0.58, 0.82],
    features: ['Technical corners', 'Short straights', 'Concrete walls'],
    cp: radial({
      radius: 168, squashX: 1.18, squashZ: 0.9, points: 40, rotate: 0.18,
      harmonics: [[2, 0.13], [3, 0.09, 0.6], [5, 0.045, 1.4]],
    }),
  },
  {
    id: 'downtown-run',
    name: 'DOWNTOWN RUN',
    location: 'Sunset City',
    subtitle: 'Four kilometres of boulevard, city blocks and late-braking nineties. The whole downtown is the circuit.',
    theme: 'city',
    unlockRank: 0,
    difficulty: 2,
    width: 10.5,
    gates: 12,
    laps: 2,
    pads: [0.055, 0.17, 0.29, 0.41, 0.54, 0.66, 0.78, 0.9],
    features: ['4 km street circuit', 'Houses & city blocks', 'Traffic-light corners'],
    cp: DOWNTOWN_CP,
  },
  {
    id: 'neon-drift',
    name: 'NEON SKIDPAD',
    location: 'Kowloon Docks',
    subtitle: 'A wide walled drift park: long sweepers, one big hairpin and nothing but angle to chase.',
    theme: 'city',
    drift: true,
    unlockRank: 0,
    difficulty: 1,
    width: 15.5,
    gates: 5,
    laps: 3,
    pads: [0.08, 0.33, 0.58, 0.83],
    features: ['15 m wide tarmac', 'Long drift sweepers', 'Free drift mode'],
    cp: radial({
      radius: 235, squashX: 1.18, squashZ: 0.92, points: 48, rotate: 0.7,
      harmonics: [[2, 0.18], [3, 0.12, 0.8], [4, 0.05, 2.1]],
    }),
  },
  {
    id: 'redwood-run',
    name: 'REDWOOD RUN',
    location: 'Cedar Valley',
    subtitle: 'A dark forest ribbon that rewards rhythm, patience and clean lines.',
    theme: 'forest',
    unlockRank: 1,
    difficulty: 2,
    width: 7.0,
    gates: 9,
    laps: 3,
    pads: [0.12, 0.38, 0.64, 0.88],
    features: ['Blind crests', 'Flowing esses', 'Narrow racing line'],
    cp: radial({
      radius: 196, squashX: 1.0, squashZ: 1.08, points: 43, rotate: 2.1,
      harmonics: [[2, 0.10], [4, 0.07, 0.9], [7, 0.035, 2.2]],
      wobble: 0.006,
    }),
  },
  {
    id: 'dust-basin',
    name: 'DUST BASIN',
    location: 'Mojave Flats',
    subtitle: 'The fastest track in the game. Huge sweepers, huge speed, zero shade.',
    theme: 'desert',
    unlockRank: 2,
    difficulty: 2,
    width: 8.6,
    gates: 6,
    laps: 3,
    pads: [0.07, 0.26, 0.52, 0.76],
    features: ['Flat-out sweepers', 'Wide surface', 'Huge top-speed reward'],
    cp: radial({
      radius: 244, squashX: 1.12, squashZ: 0.84, points: 34, rotate: 0.9,
      harmonics: [[2, 0.16], [3, 0.05, 1.1]],
    }),
  },
  {
    id: 'sable-ring',
    name: 'SABLE RING',
    location: 'Erg Sable',
    subtitle: 'A legendary Belgian grand-prix layout moved to the dunes: the hairpin, the flat-out kink, the long straight, the double-left and the bus-stop chicane.',
    theme: 'desert',
    unlockRank: 0,
    difficulty: 3,
    width: 8,
    gates: 12,
    laps: 2,
    pads: [0.05, 0.17, 0.29, 0.41, 0.53, 0.65, 0.77, 0.89],
    features: ['Real GP layout', '4.6 km lap', 'Flat-out kink'],
    // The lap reaches ~900 m from the centre: more sand to the horizon.
    paletteOverrides: { groundRadius: 2300 },
    cp: SABLE_CP,
  },
  {
    id: 'velocity-park',
    name: 'VELOCITY PARK',
    location: 'Autodromo Nazionale',
    subtitle: 'A purpose-built grand prix venue: a long pit straight, a late-braking chicane and a fast back loop.',
    theme: 'gp',
    unlockRank: 2,
    difficulty: 2,
    width: 8.4,
    gates: 9,
    laps: 3,
    pads: [0.12, 0.4, 0.62, 0.86],
    features: ['400 m pit straight', 'Chicane + hairpin', 'Wide run-off, tyre walls'],
    // Starts mid pit-straight so the whole grid lines up on tarmac, not a corner.
    cp: [
      [0, -254], [80, -252], [160, -248],
      [215, -225], [238, -175], [222, -125], [180, -100], [120, -96],
      [80, -74], [45, -100], [8, -80], [-30, -48], [-42, 0], [-22, 48],
      [30, 88], [100, 108], [170, 130], [218, 172], [230, 230], [192, 272], [120, 280], [40, 264],
      [-40, 242], [-110, 222], [-160, 182], [-152, 124], [-192, 72], [-250, 42],
      [-286, -18], [-292, -100], [-282, -180], [-266, -228],
      [-240, -250], [-160, -252], [-80, -254],
    ],
  },
  {
    id: 'coral-bay',
    name: 'CORAL BAY',
    location: 'Isla Turquesa',
    subtitle: 'A tight harbour loop at twilight. Esses, a hairpin and walls close enough to touch.',
    theme: 'coast',
    // Twilight over the water: cooler sky and turquoise light than Sunset Coast.
    paletteOverrides: {
      skyTop: '#0b1430', skyMid: '#1f3a6b', skyLow: '#5f6fa8', skyHorizon: '#ffb38a',
      sunGlow: '#ff9a6a', fog: 0x7f8fb5, ground: '#c9b08a',
      hemiSky: 0xb9d4ff, fillLight: 0x3fd6c8, bounceLight: 0x5ce1e6,
      curbB: '#1fa4b8', marker: 0x29c3d4, accent: 0x5ce1e6,
    },
    unlockRank: 3,
    difficulty: 3,
    width: 7.8,
    gates: 7,
    laps: 3,
    pads: [0.12, 0.38, 0.64, 0.86],
    features: ['Harbour esses', 'Tight hairpin', 'Narrow track'],
    cp: radial({
      radius: 176, squashX: 1.18, squashZ: 0.8, points: 38, rotate: 2.2,
      harmonics: [[2, 0.12], [3, 0.13, 0.4], [5, 0.06, 1.7]],
    }),
  },
  {
    id: 'alpine-pass',
    name: 'ALPINE PASS',
    location: 'Col du Glacier',
    subtitle: 'Hairpins, elevation fakery and a razor-thin ribbon of mountain road.',
    theme: 'mountain',
    unlockRank: 3,
    difficulty: 3,
    width: 7.1,
    gates: 10,
    laps: 3,
    pads: [0.10, 0.32, 0.56, 0.80],
    features: ['Hairpin complex', 'Narrow walls', 'Rewards traction'],
    cp: radial({
      radius: 182, squashX: 0.9, squashZ: 1.24, points: 46, rotate: 3.7,
      harmonics: [[3, 0.16, 0.3], [5, 0.075, 1.9], [8, 0.03, 0.4]],
    }),
  },
  {
    id: 'dockyard',
    name: 'DOCKYARD GP',
    location: 'Pier 19',
    subtitle: 'Containers, concrete and 90-degree punishment. Nowhere to hide.',
    theme: 'industrial',
    unlockRank: 4,
    difficulty: 3,
    width: 8.0,
    gates: 8,
    laps: 4,
    pads: [0.08, 0.29, 0.51, 0.74],
    features: ['Stop-and-go corners', 'Container chicanes', 'Heavy walls'],
    cp: radial({
      radius: 174, squashX: 1.22, squashZ: 0.92, points: 32, rotate: 1.35,
      harmonics: [[4, 0.17, 0.8], [6, 0.06, 2.4], [2, 0.08]],
    }),
  },
  {
    id: 'runway-01',
    name: 'RUNWAY 01',
    location: 'Test Strip',
    subtitle: 'A wide, empty runway with a 3.6 km straight. Practice only: hold the throttle and find the limiter.',
    theme: 'airport',
    practiceOnly: true,
    runway: true,
    unlockRank: 0,
    difficulty: 1,
    width: 14,
    gates: 4,
    laps: 3,
    // Bottles all the way down the main straight, so a top-speed run can keep
    // the nitro topped up without touching the brakes.
    pads: [0.03, 0.10, 0.17, 0.24, 0.31, 0.38],
    features: ['3.6 km runway', 'Top-speed testing', 'Practice only'],
    cp: runwayControlPoints(),
  },
];

/** A reverse layout drives the same ribbon the other way round. Keep the
 *  original first point as the start so the arch and grid stay in the same
 *  place, then mirror nitro strips so they remain at the same landmarks. */
function reverseVariant(raw) {
  const variant = {
    ...raw,
    id: `${raw.id}-reverse`,
    name: `${raw.name} REVERSE`,
    reverseOf: raw.id,
    cp: [raw.cp[0], ...raw.cp.slice(1).reverse()],
    features: ['REVERSE', ...(raw.features || [])],
  };
  if (Array.isArray(raw.pads)) {
    variant.pads = raw.pads.map((t) => (1 - t) % 1).sort((a, b) => a - b);
  }
  return variant;
}

// The practice-only runway stays a single test straight; every race circuit
// gets a forward and a reverse layout with separate records.
const LAYOUTS = RAW.flatMap((raw) => (raw.practiceOnly ? [raw] : [raw, reverseVariant(raw)]));

export const CIRCUITS = LAYOUTS.map((raw) => {
  const length = polylineLength(raw.cp);
  const palette = { ...(PALETTES[raw.theme] || PALETTES.coast), ...(raw.paletteOverrides || {}) };
  return {
    ...raw,
    palette,
    length,
    lengthKm: Math.round((length / 1000) * 10) / 10,
    rankLabel: ['Rookie', 'Club', 'Pro', 'Elite', 'Legend'][raw.unlockRank] || 'Legend',
    difficultyLabel: ['', 'Beginner', 'Intermediate', 'Expert'][raw.difficulty] || 'Expert',
  };
});

export function getCircuit(id) {
  return CIRCUITS.find((c) => c.id === id) || CIRCUITS[0];
}

export function circuitPalette(theme) {
  return PALETTES[theme] || PALETTES.coast;
}

// Rendu de contrôle en Node : la bouche vue de loin et pendant la traversée,
// deux ciels de test (A : damier bleu, B : damier orangé, avec un « F » dans
// la direction −z de B pour vérifier qu'on ne voit pas l'ailleurs en miroir).
//   node portal/tools/cpu-lens.mjs <sortie.ppm> <famille> <ℓc ou distance> [largeur]
import fs from 'node:fs';
import { makeThroat, buildTables, enterRay, exitRay, mirror } from '../src/gen/wormhole.js';

const [out, fam = 'franc', posArg = '6', wArg = '320'] = process.argv.slice(2);
const P = { franc: { rho: 1.06, a: 0, W: 0.82 }, tunnel: { rho: 0.83, a: 1.2, W: 1.2 }, oeil: { rho: 0.3, a: 0, W: 2.45 } }[fam];
const T = makeThroat(P);
const Tb = buildTables(T, { rows: 48, N: 1024 });
const W = +wArg, H = Math.round(W * 0.625), fov = 60 * Math.PI / 180;

const sky = (d, world) => {
  // horizon, sol, damier en azimut / hauteur
  const az = Math.atan2(d[0], -d[2]), el = Math.asin(Math.max(-1, Math.min(1, d[1])));
  // « F » autour de −z dans le monde B (bloc de 8° × 12°)
  if (world === 'B') {
    const x = az * 180 / Math.PI, y = el * 180 / Math.PI;
    if ((x > -4 && x < -2 && y > -6 && y < 6) || (x > -4 && x < 4 && y > 4 && y < 6) || (x > -4 && x < 2 && y > -1 && y < 1)) return [0.05, 0.05, 0.05];
  }
  const ck = (Math.floor(az / (Math.PI / 12)) + Math.floor(el / (Math.PI / 24))) & 1;
  if (el < 0) return world === 'A' ? (ck ? [0.25, 0.28, 0.35] : [0.18, 0.2, 0.25]) : (ck ? [0.45, 0.35, 0.2] : [0.35, 0.25, 0.12]);
  return world === 'A' ? (ck ? [0.55, 0.7, 1] : [0.85, 0.9, 1]) : (ck ? [1, 0.75, 0.35] : [1, 0.92, 0.7]);
};

const img = Buffer.alloc(W * H * 3);
const pos = +posArg;
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const sx = (2 * (x + 0.5) / W - 1) * Math.tan(fov / 2), sy = (1 - 2 * (y + 0.5) / H) * Math.tan(fov / 2) * H / W;
  let d = [sx, sy, -1]; const l = Math.hypot(...d); d = d.map((v) => v / l);
  let c;
  if (pos > T.ls) {
    // caméra dehors, côté A, à la distance pos du centre, sur +z, visée −z
    const o = [0, 0, T.Rs + (pos - T.ls)];
    const e = enterRay(T, Tb, o, d, 1);
    c = !e ? sky(d, 'A') : e.side > 0 ? sky(e.dir, 'A') : sky(mirror(e.dir), 'B');
  } else {
    // caméra dans le col, en ℓ = pos, au pôle +z, visée vers le col (−radial)
    const e = exitRay(T, Tb, pos, [0, 0, 1], d);
    c = e.side > 0 ? sky(e.dir, 'A') : sky(mirror(e.dir), 'B');
  }
  const o = (y * W + x) * 3;
  for (let k = 0; k < 3; k++) img[o + k] = Math.round(255 * Math.min(1, c[k]) ** (1 / 2.2));
}
fs.writeFileSync(out, Buffer.concat([Buffer.from(`P6 ${W} ${H} 255\n`), img]));
console.log(fam, 'ρ', T.rho, 'Rs', T.Rs.toFixed(3), 'ℓs', T.ls.toFixed(3));

// Aperçu du modèle de Werner : relief ombré (lumière rasante), en PPM.
//   node portal/tools/dunes-preview.mjs <sortie.ppm> [sand] [iters] [N]
import fs from 'node:fs';
import { werner } from '../src/gen/dunes.js';
const [out, sand = '6', iters = '200', N = '160'] = process.argv.slice(2);
const t0 = performance.now();
const D = werner({ seed: 'x', N: +N, sand: +sand, iters: +iters });
const n = D.N; let mn = Infinity, mx = -Infinity; for (const v of D.h) { mn = Math.min(mn, v); mx = Math.max(mx, v); }
console.log('ms', (performance.now() - t0).toFixed(0), 'min', mn.toFixed(2), 'max', mx.toFixed(2));
const S = 2, W = n * S, img = Buffer.alloc(W * W * 3);
for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
  const i = Math.floor(y / S) * n + Math.floor(x / S), xr = Math.floor(x / S), yr = Math.floor(y / S);
  const hx = D.h[yr * n + ((xr + 1) % n)] - D.h[yr * n + ((xr - 1 + n) % n)], hy = D.h[((yr + 1) % n) * n + xr] - D.h[((yr - 1 + n) % n) * n + xr];
  const nx = -hx / 2, ny = -hy / 2, nz = 1, l = Math.hypot(nx, ny, nz);
  const lam = Math.max(0, (nx * 0.8 + ny * 0.2 + nz * 0.55) / l / Math.hypot(0.8, 0.2, 0.55));
  const v = Math.round(255 * Math.min(1, 0.1 + 0.9 * lam) * (0.6 + 0.4 * (D.h[i] - mn) / (mx - mn + 1e-6)));
  const p = (y * W + x) * 3; img[p] = v; img[p + 1] = Math.round(v * 0.97); img[p + 2] = Math.round(v * 0.92);
}
fs.writeFileSync(out, Buffer.concat([Buffer.from(`P6 ${W} ${W} 255\n`), img]));

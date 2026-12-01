// Aperçu du ciel calculé (gen/sky.js) : panorama équirectangulaire, exposé et
// tone-mappé grossièrement, en PPM.  node portal/tools/sky-preview.mjs <sortie.ppm> <élévation°> [turb] [alt]
import fs from 'node:fs';
import { buildSky } from '../src/gen/sky.js';
const [out, elArg = '40', turb = '1', alt = '1200'] = process.argv.slice(2);
const t0 = performance.now();
const S = buildSky({ sun: [0.3, +elArg * Math.PI / 180], turb: +turb, alt: +alt, albedo: [0.8, 0.8, 0.8], W: 512 });
console.log('ms', (performance.now() - t0).toFixed(0), 'Esky', S.Esky.map((x) => x.toFixed(3)), 'sunGround', S.sunGround.map((x) => x.toFixed(3)));
const { W, H, data } = S, img = Buffer.alloc(W * H * 3);
const k = 3.0 / Math.max(0.05, S.Eground[1]) * 0.6;
for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
  const o = ((H - 1 - j) * W + i) * 4, p = (j * W + i) * 3;
  for (let c = 0; c < 3; c++) { const x = data[o + c] * k; img[p + c] = Math.round(255 * Math.min(1, (x / (1 + x)) ** (1 / 2.2))); }
}
fs.writeFileSync(out, Buffer.concat([Buffer.from(`P6 ${W} ${H} 255\n`), img]));

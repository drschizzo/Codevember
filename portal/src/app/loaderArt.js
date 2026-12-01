// Portal — dessin de l'écran de chargement (dans le worker de loaderWorker.js).
//
// Le col de cette graine dans son diagramme de plongement : la surface de
// révolution dont la géométrie est celle de l'espace autour de la bouche
// (dz/dℓ = √(1 − r′²)), deux feuilles (ici, là-bas) reliées par la gorge.
// Sur elle, des rayons de lumière arrivent en faisceau parallèle et suivent
// leurs géodésiques, intégrées ici même avec les équations du shader
// (gen/wormhole.js) : ceux qui passent sous le rayon critique descendent par
// la gorge vers l'autre feuille (dorés), les autres s'enroulent et repartent
// (pâles). Les rayons arrivent au fil du chargement ; la vue tourne lentement.
//
// Contrat : createArt(S) → { data(d, S), draw(ctx, S) } ; pas de texte, rien
// sous ~88 % de la hauteur, < 3 ms par image.
import { makeThroat } from '../gen/wormhole.js';

export default function createArt() {
  let T = makeThroat({ rho: 1.25, a: 0, W: 0.32 });
  let rays = [], sheet = null;
  function build(th) {
    T = makeThroat(th);
    // profil de plongement z(ℓ), ℓ ∈ [0, ℓmax]
    const lMax = T.ls + 4.4, n = 160;
    const prof = [];
    let z = 0;
    for (let i = 0; i <= n; i++) {
      const l = (i / n) * lMax;
      if (i) { const r1 = T.r1(l - lMax / n / 2); z += Math.sqrt(Math.max(0, 1 - r1 * r1)) * (lMax / n); }
      prof.push([l, T.r(l), z]);
    }
    sheet = { prof, lMax };
    // faisceau parallèle venu de −x sur la feuille A : chaque rayon part de la
    // droite x = −X0 (espace plat), à la hauteur y = b, vers +x
    rays = [];
    const NR = 30, X0 = T.Rs + 2.4;
    for (let k = 0; k < NR; k++) {
      const b = ((k + 0.5) / NR - 0.5) * 2 * (T.Rs + 1.0);
      const r0 = Math.hypot(X0, b);
      let l = T.ls + (r0 - T.Rs), phi = Math.atan2(b, -X0);
      let p = -X0 / r0; // (composante radiale de la direction +x)
      const bb = -b; // (moment cinétique signé : dφ/dt = bb/r²)
      const pts = [];
      const h = 0.02;
      const f = (l, p) => { const r = T.r(l); return [p, (bb * bb * T.r1(l)) / (r * r * r), bb / (r * r)]; };
      for (let s = 0; s < 1600; s++) {
        pts.push([l, phi]);
        const k1 = f(l, p), k2 = f(l + h * k1[0] / 2, p + h * k1[1] / 2), k3 = f(l + h * k2[0] / 2, p + h * k2[1] / 2), k4 = f(l + h * k3[0], p + h * k3[1]);
        l += (h / 6) * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]);
        p += (h / 6) * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]);
        phi += (h / 6) * (k1[2] + 2 * k2[2] + 2 * k3[2] + k4[2]);
        if (Math.abs(l) > lMax && s > 10) break;
      }
      rays.push({ pts, through: Math.abs(b) < T.rho, b });
    }
  }
  build({ rho: 1.25, a: 0, W: 0.32 });

  return {
    data(d) { if (d.throat) build(d.throat); },
    draw(ctx, S) {
      const { w, h, dpr } = S, fade = 1 - S.done;
      const cx = w / 2, cy = h * 0.43;
      const scale = Math.min(w, h * 1.4) / (2 * (T.Rs + 3.6)) * 0.62;
      const yaw = S.t * 0.07, tilt = 0.42;
      const cy0 = Math.cos(yaw), sy0 = Math.sin(yaw), ct = Math.cos(tilt), st = Math.sin(tilt);
      // point (ℓ, φ) → écran : feuille A en haut (z > 0), B en bas
      const zmax = sheet.prof[sheet.prof.length - 1][2];
      // (un col court plonge à peine : sa profondeur est exagérée pour que les
      // deux feuilles se séparent à l'œil ; la forme reste la sienne)
      const zk = Math.max(1, (0.9 * T.Rs) / Math.max(0.05, zmax));
      const zOf = (l) => {
        const L = Math.min(Math.abs(l), sheet.lMax), i = Math.min(sheet.prof.length - 2, Math.floor((L / sheet.lMax) * (sheet.prof.length - 1)));
        const a = sheet.prof[i], b = sheet.prof[i + 1], t = (L - a[0]) / Math.max(1e-9, b[0] - a[0]);
        return Math.sign(l || 1) * (a[2] + (b[2] - a[2]) * t);
      };
      const P = (l, phi) => {
        const r = T.r(l), x = r * Math.cos(phi), y = r * Math.sin(phi), z = zOf(l) * zk;
        const X = x * cy0 - y * sy0, Y = x * sy0 + y * cy0;
        return [cx + X * scale, cy - (z * ct + Y * st) * scale * 0.9 + zmax * 0 ];
      };
      ctx.lineCap = 'round';
      // la surface : méridiens et parallèles, très légers
      ctx.lineWidth = dpr;
      for (const sg of [1, -1]) {
        ctx.strokeStyle = sg > 0 ? `rgba(170, 190, 230, ${0.16 * fade})` : `rgba(240, 200, 150, ${0.14 * fade})`;
        for (let k = 0; k < 9; k++) {
          const l = sg * (k / 8) * sheet.lMax;
          ctx.beginPath();
          for (let i = 0; i <= 64; i++) { const [x, y] = P(l, (i / 64) * Math.PI * 2); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
          ctx.stroke();
        }
        for (let m = 0; m < 24; m++) {
          const phi = (m / 24) * Math.PI * 2;
          ctx.beginPath();
          for (let i = 0; i <= 40; i++) { const [x, y] = P(sg * (i / 40) * sheet.lMax, phi); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
          ctx.stroke();
        }
      }
      // les rayons : arrivés au fil du chargement, tracés jusqu'à leur tête
      const shown = Math.ceil(rays.length * Math.min(1, 0.15 + S.p * 1.05));
      const head = (S.t * 0.55) % 1.6;
      ctx.lineWidth = 1.5 * dpr;
      for (let k = 0; k < rays.length; k++) {
        if (k % 2 && k >= shown) continue;
        if (k >= shown) continue;
        const R = rays[k];
        const n = R.pts.length, end = Math.min(n, Math.floor(n * Math.min(1, head)));
        ctx.strokeStyle = R.through ? `rgba(244, 205, 140, ${0.8 * fade})` : `rgba(205, 222, 250, ${0.55 * fade})`;
        ctx.beginPath();
        for (let i = 0; i < end; i += 2) { const [x, y] = P(R.pts[i][0], R.pts[i][1]); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
        ctx.stroke();
      }
      // la gorge
      ctx.strokeStyle = `rgba(255, 240, 215, ${0.5 * fade})`;
      ctx.lineWidth = 1.2 * dpr;
      ctx.beginPath();
      for (let i = 0; i <= 64; i++) { const [x, y] = P(0, (i / 64) * Math.PI * 2); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
      ctx.stroke();
    },
  };
}

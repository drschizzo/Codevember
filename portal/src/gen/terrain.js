// Le sol d'un monde : relief, maillage et lumière cuite.
//
// Deux champs de hauteur : un proche (64 m autour de la bouche, ~12 cm par
// texel) et un lointain (8 km, ~16 m par texel), lus par une seule fonction
// H(x, z) qui les raccorde. Le maillage est polaire : des anneaux serrés près
// de la bouche (8 cm), qui s'espacent ensuite jusqu'à 4 km, avec la courbure
// de la Terre. La même fonction H sert au maillage, aux cartes de lumière et
// à poser tout ce qui touche le sol (la dune de dépôt, la caméra).
//
// Lumière cuite (le décor est immobile) : visibilité du soleil (ou de la
// lune) par marche sur le relief vers la source, avec pénombre ; visibilité
// du ciel (part de l'hémisphère au-dessus de l'horizon local, pondérée par le
// cosinus) sur huit directions. Le matériau les applique à la lumière directe
// et à l'environnement.
//
// Repère : origine au pied de la bouche (x, z horizontaux, y vers le haut) ;
// la bouche est au-dessus de (0, 0).
//
// Module pur.

import { createRng, createNoise3 } from '../../../shared/rng.js';
import { werner } from './dunes.js';

const R_EARTH = 6.36e6;
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// bilinéaire périodique ou bornée sur une grille N×N de pas d (origine au centre)
function sampler(h, N, size, periodic = false) {
  const d = size / N;
  return (x, z) => {
    let fx = x / d + N / 2 - 0.5, fz = z / d + N / 2 - 0.5;
    if (!periodic) { fx = Math.min(N - 1.001, Math.max(0, fx)); fz = Math.min(N - 1.001, Math.max(0, fz)); }
    const x0 = Math.floor(fx), z0 = Math.floor(fz), tx = fx - x0, tz = fz - z0;
    const ix = (i) => (periodic ? ((i % N) + N) % N : i);
    const a = h[ix(z0) * N + ix(x0)], b = h[ix(z0) * N + ix(x0 + 1)], c = h[ix(z0 + 1) * N + ix(x0)], e = h[ix(z0 + 1) * N + ix(x0 + 1)];
    return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + e * tx) * tz;
  };
}
// Catmull-Rom 2D (bicubique) périodique : les crêtes de dunes restent vives
function bicubic(h, N, cell) {
  const cr = (p0, p1, p2, p3, t) => p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
  const at = (i, j) => h[(((j % N) + N) % N) * N + (((i % N) + N) % N)];
  return (x, z) => {
    const fx = x / cell, fz = z / cell, x0 = Math.floor(fx), z0 = Math.floor(fz), tx = fx - x0, tz = fz - z0;
    const row = (j) => cr(at(x0 - 1, j), at(x0, j), at(x0 + 1, j), at(x0 + 2, j), tx);
    return cr(row(z0 - 1), row(z0), row(z0 + 1), row(z0 + 2), tz);
  };
}

// Le relief d'un monde, comme fonction continue H(x, z) (m), plus ce qu'il
// faut pour le décrire (rotation des motifs, etc.)
export function makeRelief(spec) {
  const R = baseRelief(spec);
  if (!spec.pile) return { ...R, mask: () => 0 };
  // Ce qui passe par la bouche, posé sur le sol : une langue de l'autre monde
  // qui en déborde. Son sommet touche le bas de la sphère (sous elle, là où le
  // sable vu dans la bouche continue celui du dehors), puis elle s'étale en
  // éventail dans le sens où les grains ressortent (dir), en pente douce
  // (cône de déjection) ; au-delà, un voile strié par le vent, de quelques
  // millimètres, s'étire sur le sol d'ici (masque seulement).
  const { dir, start, len, w0, w1, height } = spec.pile;
  const N3p = createNoise3(`pile:${spec.seed}`).noise;
  const fan = (x, z) => {
    const u = x * dir[0] + z * dir[1] - start, v = -x * dir[1] + z * dir[0];
    if (u < -0.6) return { h: 0, d: 0 };
    const X = Math.max(0, u) / len;
    const w = w0 + (w1 - w0) * Math.min(1, X);
    const lat = Math.max(0, 1 - (v / w) ** 2);
    const back = u < 0 ? Math.max(0, 1 + u / 0.6) ** 2 : 1;
    const along = X < 1 ? (1 - X) ** 1.5 : 0;
    const h = height * along * lat ** 1.2 * back;
    // voile : deux fois plus long, strié dans le sens du flot
    const Xd = Math.max(0, u) / (len * 2.4), wd = w * 1.4 + Math.max(0, u) * 0.12;
    const streak = 0.55 + 0.45 * N3p(u / 1.2, 0.5, v / 0.12);
    const d = Xd < 1 ? (1 - Xd) ** 1.2 * Math.max(0, 1 - (v / wd) ** 2) * streak * back : 0;
    return { h, d };
  };
  return {
    ...R,
    H: (x, z) => R.H(x, z) + fan(x, z).h,
    mask: (x, z) => { const f = fan(x, z); return Math.max(sstep(0.003, 0.025, f.h), 0.6 * f.d); },
  };
}
function baseRelief(spec) {
  const rng = createRng(`relief:${spec.seed}:${spec.kind}`);
  const N3 = createNoise3(`relief:${spec.seed}`).noise;
  const fbm = (x, z, oct, lac = 2, gain = 0.5) => { let s = 0, a = 1, f = 1, n = 0; for (let i = 0; i < oct; i++) { s += a * N3(x * f, 0.37 * i, z * f); n += a; a *= gain; f *= lac; } return s / n; };
  const ridge = (x, z, oct) => { let s = 0, a = 1, f = 1, n = 0; for (let i = 0; i < oct; i++) { s += a * (1 - Math.abs(N3(x * f, 11.3 + i, z * f))); n += a; a *= 0.5; f *= 2.1; } return s / n; };

  if (spec.kind === 'snow') {
    // plateau : grandes ondulations, congères allongées dans le vent, collines
    // basses à l'horizon (2 à 5 km)
    const wind = spec.windAz ?? 0, cw = Math.cos(wind), sw = Math.sin(wind);
    const H = (x, z) => {
      const r = Math.hypot(x, z);
      // repère du vent : u le long, v en travers (congères étirées le long du vent)
      const u = x * cw + z * sw, v = -x * sw + z * cw;
      let y = 1.6 * fbm(x / 70, z / 70, 4) + 0.35 * fbm(u / 26, v / 9, 3);
      // congères : des vagues de neige douces, allongées dans le vent (3 à 5 m
      // de long, 1 à 2 m de large), à crête arrondie, de 15 à 25 cm ; ce sont
      // leurs ombres de lune, longues et bleues, qui dessinent la nuit
      // (crête : 1 − |bruit| relevé à la puissance 5, une vague étroite et ronde
      // entre de larges creux ; la hauteur varie par plages)
      const q = 1 - Math.min(1, Math.abs(N3(u / 4.6, 3.7, v / 1.9)) * 1.3);
      const dn = Math.pow(q * q * (3 - 2 * q), 2.2); // (crête ronde, ≥ 0,5 m de large : le maillage la suit)
      const patch = 0.6 + 0.8 * Math.max(0, fbm(x / 22, z / 22, 2) + 0.1);
      y += 0.26 * dn * patch;
      // collines lointaines (hors du cercle de 900 m), sans toucher au proche
      const far = sstep(700, 2600, r);
      if (far > 0) y += far * (180 * Math.pow(Math.max(0, ridge(x / 2600, z / 2600, 5) - 0.35), 1.6) + 40 * fbm(x / 900, z / 900, 4));
      // replat sous la bouche et sur le trajet de la caméra (léger)
      y *= 0.55 + 0.45 * sstep(4, 16, r);
      return y;
    };
    return { H, flat: 0 };
  }
  if (spec.kind === 'dunes') {
    // champ de Werner (tuile périodique), pas de 1,4 m ; hauteur ×1,4 m par
    // unité de cellule. Le pied de la bouche dans un couloir interdunaire.
    const cell = 1.35;
    const W = werner({ seed: spec.seed, N: 176, sand: spec.sand ?? 4.5, iters: 380 });
    // lissage léger (le pas des plaques), sans émousser les crêtes
    const N = W.N, hs = new Float32Array(N * N);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      let s = 0, w = 0;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const k = (di === 0 ? 2 : 1) * (dj === 0 ? 2 : 1); s += k * W.h[((j + dj + N) % N) * N + ((i + di + N) % N)]; w += k; }
      hs[j * N + i] = (s / w) * cell;
    }
    const tile = bicubic(hs, N, cell);
    // le pied de la bouche : dans un couloir (bas et plat sur 8 m), au pied
    // d'une dune (haute entre 16 et 30 m) — elle fera l'horizon proche
    let best = Infinity, bx = 0, bz = 0;
    const hsAt = (i, j) => hs[(((j % N) + N) % N) * N + (((i % N) + N) % N)];
    for (let j = 0; j < N; j += 2) for (let i = 0; i < N; i += 2) {
      let low = 0, n = 0, high = 0;
      for (let dj = -22; dj <= 22; dj += 2) for (let di = -22; di <= 22; di += 2) {
        const r = Math.hypot(di, dj) * cell;
        const v = hsAt(i + di, j + dj);
        if (r < 8) { low += v; n++; } else if (r > 16 && r < 30) high = Math.max(high, v);
      }
      low /= n;
      const score = low * 1.6 - Math.min(high - low, 7) * 0.5;
      if (score < best) { best = score; bx = i * cell; bz = j * cell; }
    }
    const base = tile(bx, bz);
    // vent : le champ de Werner souffle selon +x ; la tuile est tournée de windAz
    const wind = spec.windAz ?? 0, cw = Math.cos(wind), sw = Math.sin(wind);
    const H = (x, z) => {
      const r = Math.hypot(x, z);
      const u = x * cw + z * sw, v = -x * sw + z * cw;
      // modulation à grande échelle (la répétition de la tuile ne se lit pas)
      const amp = 0.75 + 0.5 * fbm(x / 900, z / 900, 3);
      let y = (tile(bx + u, bz + v) - base) * amp + 2.5 * fbm(x / 400, z / 400, 3);
      // le fond du couloir (une croûte de gypse damée) sous la bouche
      const k = sstep(7, 15, r);
      y = y * k + Math.min(y, 0.3) * (1 - k) * 0.5;
      // montagnes lointaines (San Andres) : un horizon bas, très voilé
      const far = sstep(2500, 4000, r);
      if (far > 0) y += far * 90 * Math.pow(Math.max(0, ridge(x / 3000, z / 3000, 4) - 0.3), 1.3);
      return y;
    };
    return { H, flat: 0, cell };
  }
  if (spec.kind === 'salt') {
    // plaine parfaitement plate (le salar varie de moins d'un mètre sur 100 km)
    const H = (x, z) => {
      const r = Math.hypot(x, z);
      // volcans à l'horizon (au-delà de 3 km, voilés)
      const far = sstep(3000, 4200, r);
      return far > 0 ? far * 260 * Math.pow(Math.max(0, ridge(x / 5000, z / 5000, 4) - 0.45), 1.5) : 0;
    };
    return { H, flat: 1 };
  }
  throw new Error(`sol inconnu : ${spec.kind}`);
}

// Maillage polaire : anneaux de pas dr0 jusqu'à r1, puis géométriques
export function terrainMesh(relief, { seg = 1024, dr0 = 0.08, r1 = 22, rMax = 4200, grow = 1.035, lite = false } = {}) {
  if (lite) { seg = 512; dr0 = 0.16; grow = 1.06; }
  const rings = [0];
  let r = 0;
  while (r < r1) { r += dr0; rings.push(r); }
  let dr = dr0;
  while (r < rMax) { dr *= grow; r += dr; rings.push(r); }
  const nR = rings.length;
  const nV = 1 + (nR - 1) * seg;
  const pos = new Float32Array(nV * 3), nrm = new Int8Array(nV * 4);
  const { H } = relief;
  const put = (i, x, z) => {
    const rr = Math.hypot(x, z);
    pos[i * 3] = x; pos[i * 3 + 1] = H(x, z) - (rr * rr) / (2 * R_EARTH); pos[i * 3 + 2] = z;
  };
  put(0, 0, 0);
  for (let k = 1; k < nR; k++) {
    for (let s = 0; s < seg; s++) {
      // (anneaux décalés d'un demi-pas : des triangles presque équilatéraux)
      const a = ((s + (k % 2) * 0.5) / seg) * Math.PI * 2;
      put(1 + (k - 1) * seg + s, Math.cos(a) * rings[k], Math.sin(a) * rings[k]);
    }
  }
  // normales : produit des différences le long de l'anneau et en travers
  // (voisins du maillage : aucune évaluation de plus du relief)
  const P = (i) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
  const setN = (i, n) => { const l = Math.hypot(n[0], n[1], n[2]) || 1; nrm[i * 4] = Math.round((n[0] / l) * 127); nrm[i * 4 + 1] = Math.round((n[1] / l) * 127); nrm[i * 4 + 2] = Math.round((n[2] / l) * 127); };
  setN(0, [0, 1, 0]);
  for (let k = 1; k < nR; k++) {
    for (let s = 0; s < seg; s++) {
      const i = 1 + (k - 1) * seg + s;
      const a = P(1 + (k - 1) * seg + ((s + 1) % seg)), b = P(1 + (k - 1) * seg + ((s - 1 + seg) % seg));
      const kin = Math.max(1, k - 1), kout = Math.min(nR - 1, k + 1);
      const c = kout === k ? P(i) : P(1 + (kout - 1) * seg + s), e = kin === k ? P(i) : (k === 1 ? P(0) : P(1 + (kin - 1) * seg + s));
      const t = [a[0] - b[0], a[1] - b[1], a[2] - b[2]], rv = [c[0] - e[0], c[1] - e[1], c[2] - e[2]];
      // n = rv × t (vers le haut)
      let n = [rv[1] * t[2] - rv[2] * t[1], rv[2] * t[0] - rv[0] * t[2], rv[0] * t[1] - rv[1] * t[0]];
      if (n[1] < 0) n = [-n[0], -n[1], -n[2]];
      setN(i, n);
    }
  }
  // indices
  const tri = [];
  for (let s = 0; s < seg; s++) tri.push(0, 1 + ((s + 1) % seg), 1 + s);
  for (let k = 1; k + 1 < nR; k++) {
    const a0 = 1 + (k - 1) * seg, b0 = 1 + k * seg, odd = k % 2;
    for (let s = 0; s < seg; s++) {
      const a = a0 + s, a1 = a0 + ((s + 1) % seg), b = b0 + s, b1 = b0 + ((s + 1) % seg);
      if (odd) { tri.push(a, a1, b1, a, b1, b); } else { tri.push(a, a1, b, a1, b1, b); }
    }
  }
  // (orientation vers le haut : y de la normale du triangle > 0)
  const idx = new Uint32Array(tri);
  for (let t = 0; t < idx.length; t += 3) {
    const i0 = idx[t] * 3, i1 = idx[t + 1] * 3, i2 = idx[t + 2] * 3;
    const ux = pos[i1] - pos[i0], uz = pos[i1 + 2] - pos[i0 + 2], vx = pos[i2] - pos[i0], vz = pos[i2 + 2] - pos[i0 + 2];
    if (uz * vx - ux * vz < 0) { const tmp = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = tmp; }
  }
  return { position: pos, normal: nrm, index: idx, rings: nR, seg };
}

// Le relief échantillonné sur une grille N×N de côté size (origine au centre)
export function sampleGrid(H, N, size) {
  const g = new Float32Array(N * N), d = size / N;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) g[j * N + i] = H((i + 0.5 - N / 2) * d, (j + 0.5 - N / 2) * d);
  return g;
}

// Cartes cuites sur la grille proche (ou lointaine) : RGBA = [hauteur,
// visibilité de la source, visibilité du ciel, pente]. Les marches lisent
// les grilles (proche tant qu'on y est, lointaine au-delà), pas le relief.
// src : direction de la source (unitaire, y vers le haut) ; srcSize : demi-
// angle apparent (rad) pour la pénombre.
export function bakeMaps({ near, far }, { which = 'near', src, srcSize = 0.0047, skyDirs = 8, mask = null } = {}) {
  const Hn = sampler(near.h, near.N, near.size), Hf = sampler(far.h, far.N, far.size);
  const half = near.size / 2 - near.size / near.N;
  const Hg = (x, z) => (Math.abs(x) < half && Math.abs(z) < half ? Hn(x, z) : Hf(x, z));
  const G = which === 'near' ? near : far;
  const N = G.N, d = G.size / N;
  const out = new Float32Array(N * N * 4);
  const sh = Math.hypot(src[0], src[2]) || 1e-6;
  const tanSrc = src[1] / sh;
  const sdx = src[0] / sh, sdz = src[2] / sh;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const x = (i + 0.5 - N / 2) * d, z = (j + 0.5 - N / 2) * d;
    const y0 = G.h[j * N + i];
    let maxT = -Infinity, t = Math.max(0.05, d * 0.7);
    while (t < 4000) {
      const e = (Hg(x + sdx * t, z + sdz * t) - y0 - (t * t) / (2 * R_EARTH)) / t;
      if (e > maxT) maxT = e;
      t = t * 1.1 + d * 0.25;
    }
    const ang = Math.atan(tanSrc) - Math.atan(maxT);
    const vis = sstep(-srcSize, srcSize, ang);
    let sky = 0;
    for (let k = 0; k < skyDirs; k++) {
      const a = ((k + 0.5) / skyDirs) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      let m = 0, tt = Math.max(0.05, d * 0.7);
      while (tt < 800) { const e = (Hg(x + ca * tt, z + sa * tt) - y0) / tt; if (e > m) m = e; tt = tt * 1.25 + d * 0.3; }
      const sn = Math.sin(Math.atan(m));
      sky += 1 - sn * sn;
    }
    const ip = Math.min(N - 1, i + 1), im = Math.max(0, i - 1), jp = Math.min(N - 1, j + 1), jm = Math.max(0, j - 1);
    const dx = (G.h[j * N + ip] - G.h[j * N + im]) / ((ip - im) * d), dz = (G.h[jp * N + i] - G.h[jm * N + i]) / ((jp - jm) * d);
    const o = (j * N + i) * 4;
    // (w : la pente, ou −masque sur le tas venu de l'autre monde)
    const mk = mask ? mask(x, z) : 0;
    out[o] = y0; out[o + 1] = vis; out[o + 2] = sky / skyDirs; out[o + 3] = mk > 0.02 ? -mk : Math.hypot(dx, dz);
  }
  // (visibilité de la source lissée sur 3 × 3 texels, deux passes : les bords
  // d'ombre ne dessinent plus l'escalier de la grille)
  for (let pass = 0; pass < 2; pass++) {
    const v = new Float32Array(N * N);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      let acc = 0, w = 0;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        const ii = Math.min(N - 1, Math.max(0, i + di)), jj = Math.min(N - 1, Math.max(0, j + dj));
        const k = (di === 0 ? 2 : 1) * (dj === 0 ? 2 : 1);
        acc += k * out[(jj * N + ii) * 4 + 1]; w += k;
      }
      v[j * N + i] = acc / w;
    }
    for (let k = 0; k < N * N; k++) out[k * 4 + 1] = v[k];
  }
  return { data: out, N, size: G.size };
}

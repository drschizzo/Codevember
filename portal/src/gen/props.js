// Les décors de chaque monde : sapins sous la neige, yuccas du gypse,
// flamants roses du salar. Dessinés comme dans un film d'animation : silhouettes simples
// et lisibles (un sapin est une pile d'étages en jupe, un yucca une boule
// d'aiguilles sur un tronc hirsute), détail réel au gros plan (lobes,
// épaisseur, neige qui déborde, feuilles une à une).
//
// Tout est fusionné en un maillage par famille, posé sur le relief H(x, z)
// du monde (la même fonction que le sol). Attribut `pa` (u8 × 4, normalisé) :
//   x : la partie (0 tronc, 1 dessous des branches, 2 dessus enneigé,
//       3 feuille, 4 fleur, 5 sel, 6 feuilles sèches, 7 plumage, 8 bec,
//       9 patte, 10 rémiges, 11 herbe sèche),
//   y : occlusion cuite (0 au cœur, 1 dehors),
//   z : tirage propre à l'objet (nuance),
//   w : position le long de la pièce (0 base, 1 pointe).
// Module pur.

import { createRng } from '../../../shared/rng.js';

const TAU = Math.PI * 2;

class Mesh {
  constructor() { this.p = []; this.n = []; this.a = []; this.i = []; }
  // (a[0] : numéro de la partie, tel quel ; le reste dans [0, 1])
  v(p, n, a) { this.p.push(p[0], p[1], p[2]); const l = Math.hypot(n[0], n[1], n[2]) || 1; this.n.push(n[0] / l, n[1] / l, n[2] / l); this.a.push(a[0], ...a.slice(1).map((x) => Math.max(0, Math.min(255, Math.round(x * 255))))); return this.p.length / 3 - 1; }
  t(a, b, c) { this.i.push(a, b, c); }
  out() {
    const nV = this.p.length / 3;
    return { position: new Float32Array(this.p), normal: new Float32Array(this.n), pa: new Uint8Array(this.a), index: nV > 65535 ? new Uint32Array(this.i) : new Uint16Array(this.i) };
  }
}
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const nrm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// grille (u, v) → surface ; normales par différences de la grille
function grid(M, nu, nv, f, attr, { closeU = true, flip = false } = {}) {
  const base = M.p.length / 3;
  const P = [];
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) P.push(f(i / nu, j / nv));
  const at = (i, j) => P[j * (nu + 1) + i];
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
    const iu0 = closeU ? (i - 1 + nu) % nu : Math.max(0, i - 1), iu1 = closeU ? (i + 1) % nu : Math.min(nu, i + 1);
    const du = sub(at(iu1, j), at(iu0, j)), dv = sub(at(i, Math.min(nv, j + 1)), at(i, Math.max(0, j - 1)));
    let n = cross(dv, du);
    if (flip) n = [-n[0], -n[1], -n[2]];
    M.v(at(i, j), n, attr(i / nu, j / nv));
  }
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const a = base + j * (nu + 1) + i, b = a + 1, c = a + nu + 1, d = c + 1;
    if (flip) { M.t(a, b, c); M.t(b, d, c); } else { M.t(a, c, b); M.t(b, c, d); }
  }
}

// ── Sapin ──
// Étages en jupe tombante, de plus en plus petits vers la pointe ; bord en
// lobes ; dessus couvert d'une couche de neige qui déborde un peu et se casse
// en festons ; tronc visible au pied.
function fir(M, x0, y0, z0, h, rng, lod) {
  const seg = lod ? 18 : 36;
  const tiers = Math.round(h * (lod ? 1.4 : 2.0)) + 3;
  const rBase = h * rng.range(0.26, 0.34), lean = [rng.range(-0.02, 0.02), rng.range(-0.02, 0.02)];
  const tone = rng.next(), rot = rng.range(0, TAU);
  // tronc
  grid(M, 8, 1, (u, v) => { const a = u * TAU, r = h * 0.035 * (1 - v * 0.5); return [x0 + Math.cos(a) * r, y0 - 0.3 + v * h * 0.35, z0 + Math.sin(a) * r]; }, () => [0, 0.4, tone, 0]);
  for (let k = 0; k < tiers; k++) {
    const f = k / (tiers - 1); // 0 bas, 1 haut
    const yTop = y0 + h * (0.18 + 0.8 * Math.pow(f, 0.92)) + h * 0.06;
    const R = rBase * Math.pow(1 - f * 0.92, 1.1) * rng.range(0.9, 1.1);
    const drop = R * rng.range(0.55, 0.75); // (la jupe tombe)
    const lobes = Math.round(rng.range(7, 11)), ph = rng.range(0, TAU), lobeA = rng.range(0.1, 0.16);
    const sx = lean[0] * (yTop - y0), sz = lean[1] * (yTop - y0);
    const rim = (a, t) => {
      // t ∈ [0, 1] du tronc au bord ; le bord ondule en lobes
      const lob = 1 + lobeA * Math.sin(a * lobes + ph) + 0.05 * Math.sin(a * lobes * 2.7 + ph * 2);
      const r = R * t * lob;
      const y = yTop - drop * Math.pow(t, 1.4) * (1 - 0.15 * Math.sin(a * lobes + ph));
      // (les branches basses reposent sur la neige : elles s'y enfoncent de 20 cm au plus)
      return [x0 + sx + Math.cos(a + rot) * r, Math.max(y, y0 - 0.2), z0 + sz + Math.sin(a + rot) * r];
    };
    // dessous (branches sombres) : légèrement sous la surface du dessus
    grid(M, seg, 3, (u, v) => { const p = rim(u * TAU, 0.08 + v * 0.95); return [p[0], p[1] - 0.06 * R * (1 - v), p[2]]; }, (u, v) => [1, 0.25 + 0.75 * v, tone, f], { flip: true });
    // dessus enneigé : une couche bombée qui déborde du bord
    grid(M, seg, 4, (u, v) => {
      const a = u * TAU;
      const t = 0.02 + v * 1.0;
      const p = rim(a, Math.min(t, 1.02));
      const bulge = Math.sin(Math.PI * Math.min(1, v)) * 0.08 * R;
      return [p[0], p[1] + bulge + 0.02 * R, p[2]];
    }, (u, v) => [2, 0.45 + 0.55 * v, tone, f]);
  }
  // pointe
  grid(M, 8, 1, (u, v) => { const a = u * TAU, r = h * 0.03 * (1 - v); return [x0 + lean[0] * h + Math.cos(a) * r, y0 + h * 0.98 + v * h * 0.1, z0 + lean[1] * h + Math.sin(a) * r]; }, () => [2, 1, tone, 1]);
}

// ── Yucca (Yucca elata, le yucca des dunes de gypse) ──
// Un tronc couvert d'une jupe de feuilles sèches, une boule de feuilles
// étroites et rigides en éventail, parfois une hampe florale de clochettes
// crème. Une à trois têtes.
function yucca(M, x0, y0, z0, h, rng, lod) {
  const heads = rng.pick([1, 1, 1, 2, 3]);
  const tone = rng.next();
  for (let k = 0; k < heads; k++) {
    const ang = rng.range(0, TAU), lean = heads > 1 ? rng.range(0.15, 0.35) : rng.range(0, 0.08);
    const th = h * rng.range(0.55, 1);
    const top = [x0 + Math.cos(ang) * lean * th, y0 + th, z0 + Math.sin(ang) * lean * th];
    // tronc et jupe sèche (un fuseau hirsute brun-gris)
    grid(M, 10, 4, (u, v) => {
      const a = u * TAU, r = (0.07 + 0.1 * v + 0.03 * Math.sin(a * 5 + v * 9)) * (0.6 + 0.4 * h / 1.5);
      return [x0 + (top[0] - x0) * v + Math.cos(a) * r, y0 - 0.1 + (top[1] - y0 + 0.1) * v - 0.12 * v, z0 + (top[2] - z0) * v + Math.sin(a) * r];
    }, (u, v) => [6, 0.5 + 0.4 * v, tone, v], {});
    // feuilles : lames étroites, épaisses, rayonnant d'un point
    const n = lod ? 70 : 150;
    for (let i = 0; i < n; i++) {
      // directions réparties sur une sphère un peu aplatie, plus vers le haut
      const y = 1 - 1.75 * ((i + 0.5) / n), r0 = Math.sqrt(Math.max(0, 1 - y * y)), a = i * 2.39996 + k;
      const dir = nrm([Math.cos(a) * r0, y * 0.9 + 0.12, Math.sin(a) * r0]);
      const len = rng.range(0.5, 0.72) * (0.75 + 0.3 * h / 1.5) * (y < -0.3 ? 0.8 : 1);
      const w = 0.022, droop = y < 0 ? 0.25 : 0.06;
      const side = nrm(cross(dir, [0, 1, 0.001]));
      const leafPt = (t) => [top[0] + dir[0] * len * t, top[1] + dir[1] * len * t - droop * len * t * t, top[2] + dir[2] * len * t];
      const nn = nrm(cross(side, dir));
      const segs = lod ? 2 : 4;
      const base = M.p.length / 3;
      for (let s = 0; s <= segs; s++) {
        const t = s / segs, p = leafPt(t), ww = w * (1 - t * 0.85);
        // (lame à section en V : trois sommets, deux faces)
        M.v([p[0] - side[0] * ww, p[1] - side[1] * ww, p[2] - side[2] * ww], [nn[0] - side[0] * 0.4, nn[1] - side[1] * 0.4, nn[2] - side[2] * 0.4], [3, 0.5 + 0.5 * t, tone, t]);
        M.v([p[0] + nn[0] * ww * 0.5, p[1] + nn[1] * ww * 0.5, p[2] + nn[2] * ww * 0.5], nn, [3, 0.55 + 0.45 * t, tone, t]);
        M.v([p[0] + side[0] * ww, p[1] + side[1] * ww, p[2] + side[2] * ww], [nn[0] + side[0] * 0.4, nn[1] + side[1] * 0.4, nn[2] + side[2] * 0.4], [3, 0.5 + 0.5 * t, tone, t]);
      }
      for (let s = 0; s < segs; s++) {
        const a0 = base + s * 3;
        M.t(a0, a0 + 3, a0 + 1); M.t(a0 + 1, a0 + 3, a0 + 4);
        M.t(a0 + 1, a0 + 4, a0 + 2); M.t(a0 + 2, a0 + 4, a0 + 5);
        // dessous
        M.t(a0, a0 + 2, a0 + 3); M.t(a0 + 2, a0 + 5, a0 + 3);
      }
    }
    // hampe florale
    if (rng.next() < 0.45) {
      const sh = rng.range(0.7, 1.3);
      grid(M, 6, 1, (u, v) => { const a = u * TAU, r = 0.016 * (1 - v * 0.6); return [top[0] + Math.cos(a) * r, top[1] + v * sh, top[2] + Math.sin(a) * r]; }, (u, v) => [0, 0.7, tone, v]);
      const nf = lod ? 10 : 26;
      for (let i = 0; i < nf; i++) {
        const t = 0.45 + 0.55 * (i / nf), a = i * 2.4;
        const c = [top[0] + Math.cos(a) * 0.07 * (1.1 - t), top[1] + sh * t, top[2] + Math.sin(a) * 0.07 * (1.1 - t)];
        // clochette : un petit fuseau pendant
        grid(M, 6, 2, (u, v) => { const b = u * TAU, r = 0.03 * Math.sin(Math.PI * (0.15 + 0.85 * v)); return [c[0] + Math.cos(b) * r, c[1] - v * 0.05, c[2] + Math.sin(b) * r]; }, () => [4, 0.8, tone, t]);
      }
    }
  }
}

// ── Touffe d'herbe sèche ──
// Une touffe de 14 à 30 brins fins (lames à section en V, 3 à 5 mm), qui
// partent d'une souche et s'arquent vers l'extérieur ; au premier plan, elles
// donnent l'échelle et accrochent la lumière (givre sur la neige, or sur le
// gypse).
function blade(M, base, dir, len, w, droop, segs, attr) {
  const side = nrm(cross(dir, [0, 1, 0.001]));
  const nn = nrm(cross(side, dir));
  const b0 = M.p.length / 3;
  for (let s = 0; s <= segs; s++) {
    const t = s / segs, ww = w * (1 - t * 0.9);
    const p = [base[0] + dir[0] * len * t, base[1] + dir[1] * len * t - droop * len * t * t, base[2] + dir[2] * len * t];
    const a = attr(t);
    M.v([p[0] - side[0] * ww, p[1] - side[1] * ww, p[2] - side[2] * ww], [nn[0] - side[0] * 0.4, nn[1] - side[1] * 0.4, nn[2] - side[2] * 0.4], a);
    M.v([p[0] + nn[0] * ww * 0.5, p[1] + nn[1] * ww * 0.5, p[2] + nn[2] * ww * 0.5], nn, a);
    M.v([p[0] + side[0] * ww, p[1] + side[1] * ww, p[2] + side[2] * ww], [nn[0] + side[0] * 0.4, nn[1] + side[1] * 0.4, nn[2] + side[2] * 0.4], a);
  }
  for (let s = 0; s < segs; s++) {
    const a0 = b0 + s * 3;
    M.t(a0, a0 + 3, a0 + 1); M.t(a0 + 1, a0 + 3, a0 + 4);
    M.t(a0 + 1, a0 + 4, a0 + 2); M.t(a0 + 2, a0 + 4, a0 + 5);
    M.t(a0, a0 + 2, a0 + 3); M.t(a0 + 2, a0 + 5, a0 + 3);
  }
}
function tuft(M, x0, y0, z0, h, rng, lod) {
  const n = lod ? 10 : rng.int(14, 30), tone = rng.next();
  for (let i = 0; i < n; i++) {
    const a = rng.range(0, TAU), splay = rng.range(0.15, 0.75);
    const dir = nrm([Math.cos(a) * splay, 1, Math.sin(a) * splay]);
    const r0 = rng.range(0, 0.035);
    const base = [x0 + Math.cos(a) * r0, y0 - 0.04, z0 + Math.sin(a) * r0];
    const len = h * rng.range(0.55, 1.1);
    blade(M, base, dir, len, rng.range(0.003, 0.005), splay * rng.range(0.4, 0.9), lod ? 2 : 4, (t) => [11, 0.35 + 0.65 * t, tone, t]);
  }
}

// ── Flamant (Phoenicoparrus jamesi, le flamant des salars andins) ──
// Un corps en œuf, pointu à la queue, la ligne noire des rémiges sur le
// flanc, un cou en S, une petite tête et le bec coudé à mi-longueur, noir
// au bout ; deux pattes fines aux talons saillants. Trois attitudes : debout
// tête haute, sur une patte, ou en train de filtrer l'eau (cou plongé, tête
// à l'envers au ras de l'eau). Environ 1,1 m de haut.

// interpolation de Catmull-Rom d'une polyligne (points [x, y, z]), n par segment
function spline(P, n) {
  const out = [];
  for (let k = 0; k < P.length - 1; k++) {
    const p0 = P[Math.max(0, k - 1)], p1 = P[k], p2 = P[k + 1], p3 = P[Math.min(P.length - 1, k + 2)];
    for (let i = 0; i < n; i++) {
      const t = i / n, t2 = t * t, t3 = t2 * t;
      out.push([0, 1, 2].map((c) => 0.5 * (2 * p1[c] + (-p0[c] + p2[c]) * t + (2 * p0[c] - 5 * p1[c] + 4 * p2[c] - p3[c]) * t2 + (-p0[c] + 3 * p1[c] - 3 * p2[c] + p3[c]) * t3)));
    }
  }
  out.push(P[P.length - 1]);
  return out;
}
// tube le long d'une courbe, rayon r(t), repères transportés (sans torsion)
function tube(M, C, r, seg, attr) {
  const n = C.length;
  const T = C.map((_, i) => nrm(sub(C[Math.min(n - 1, i + 1)], C[Math.max(0, i - 1)])));
  let N = nrm(cross(T[0], Math.abs(T[0][1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
  const F = [];
  for (let i = 0; i < n; i++) {
    if (i) { const b = cross(T[i - 1], T[i]); if (Math.hypot(...b) > 1e-6) { const t = T[i]; N = nrm(sub(N, t.map((x) => x * (N[0] * t[0] + N[1] * t[1] + N[2] * t[2])))); } }
    F.push([N, cross(T[i], N)]);
  }
  grid(M, seg, n - 1, (u, v) => {
    const i = Math.round(v * (n - 1)), a = u * TAU, [Ni, Bi] = F[i], rr = r(i / (n - 1));
    return [0, 1, 2].map((c) => C[i][c] + (Ni[c] * Math.cos(a) + Bi[c] * Math.sin(a)) * rr);
  }, (u, v) => attr(v));
}
function flamingo(M, x0, y0, z0, rng, lod, pose, yaw) {
  const s = rng.range(0.9, 1.08), tone = rng.next();
  const f = [Math.cos(yaw), 0, Math.sin(yaw)], sd = [-Math.sin(yaw), 0, Math.cos(yaw)];
  const at = (a, b, c) => [x0 + (f[0] * a + sd[0] * c) * s, y0 + b * s, z0 + (f[2] * a + sd[2] * c) * s];
  const seg = lod ? 7 : 12;
  const hb = pose === 'feed' ? 0.66 : 0.74; // (le flamant qui filtre plie un peu les pattes)
  const tilt = pose === 'feed' ? 0.18 : 0.05; // (corps penché en avant)
  // corps : un œuf (rond au poitrail, pointu à la queue), dos un peu plat
  grid(M, lod ? 10 : 18, lod ? 8 : 14, (u, v) => {
    const sx = 1 - 2 * v; // +1 poitrail, −1 queue
    const prof = sx > 0 ? Math.sqrt(1 - sx * sx) : Math.pow(1 - sx * sx, 0.75) * (1 + 0.15 * sx);
    const a = u * TAU, ca = Math.cos(a), sa = Math.sin(a);
    const w = 0.125 * prof, hgt = (sa > 0 ? 0.13 : 0.15) * prof;
    const along = sx * 0.27;
    return at(along, hb + along * tilt + sa * hgt + (sx < 0 ? -sx * sx * 0.02 : 0), ca * w);
  }, (u, v) => [7, 0.45 + 0.55 * Math.max(0, Math.sin(u * TAU)), tone, 0.3 + 0.7 * Math.max(0, Math.sin(u * TAU))], { closeU: true });
  // rémiges noires : une lame le long de chaque flanc, vers la queue
  for (const side of [-1, 1]) {
    grid(M, 6, 4, (u, v) => {
      const a = -0.25 + 0.5 * u, along = -0.07 - 0.22 * v;
      const hh = 0.035 * Math.sin(Math.PI * (0.15 + 0.85 * v)) * (1 - v * 0.4);
      return at(along, hb + 0.05 + along * tilt + a * hh * 2, side * (0.112 * Math.sqrt(Math.max(0, 1 - Math.pow(along / 0.29, 2))) + 0.012));
    }, () => [10, 0.6, tone, 0], { closeU: false, flip: side < 0 });
  }
  // cou en S puis tête et bec
  let neck, dHead, upHead;
  if (pose === 'feed') {
    neck = [[0.22, hb + 0.06, 0], [0.36, hb + 0.08, 0], [0.48, hb - 0.12, 0], [0.5, hb - 0.42, 0], [0.47, 0.1, 0]];
    dHead = nrm([-0.6, -0.5, 0]); upHead = nrm([-0.5, 0.6, 0]); // (tête à l'envers, bec vers l'arrière)
  } else {
    neck = [[0.22, hb + 0.06, 0], [0.3, hb + 0.2, 0], [0.22, hb + 0.38, 0], [0.2, hb + 0.52, 0], [0.26, hb + 0.62, 0]];
    dHead = nrm([1, -0.15, 0]); upHead = nrm([0.15, 1, 0]);
  }
  neck = neck.map(([a, b]) => at(a, b, 0));
  const C = spline(neck, lod ? 3 : 6);
  tube(M, C, (t) => 0.04 * (1 - t) + 0.02 * t, lod ? 6 : 9, (t) => [7, 0.7, tone, 0.15 + 0.2 * t]);
  const H = C[C.length - 1];
  const W = (a, b) => [f[0] * a, b, f[2] * a]; // (direction locale → monde)
  const dH = nrm(W(dHead[0], dHead[1])), uH = nrm(W(upHead[0], upHead[1]));
  const head = [0, 1, 2].map((c) => H[c] + dH[c] * 0.02 * s);
  grid(M, 10, 6, (u, v) => {
    const a = u * TAU, b = Math.PI * v, r = 0.032 * s;
    return [0, 1, 2].map((c) => head[c] + dH[c] * Math.cos(b) * r * 1.3 + (uH[c] * Math.cos(a) + sd[c] * Math.sin(a)) * Math.sin(b) * r);
  }, () => [7, 0.8, tone, 0.2], { closeU: true });
  // bec : droit jusqu'au coude, puis plié vers le bas
  const bk = [[0.02, 0], [0.07, 0.0], [0.1, -0.012], [0.125, -0.045], [0.135, -0.07]].map(([a, b]) => [0, 1, 2].map((c) => head[c] + (dH[c] * a + uH[c] * b) * s));
  tube(M, spline(bk, 3), (t) => (0.022 * (1 - t) + 0.004 * t) * s, 7, (t) => [8, 0.8, tone, t]);
  // pattes : hanche → talon (qui plie vers l'arrière) → pied dans l'eau
  const leg = (c, tucked) => {
    const P = tucked
      ? [[-0.02, hb - 0.08, c], [-0.06, hb - 0.32, c * 0.5], [0.06, hb - 0.18, c * 0.3]]
      : [[-0.02, hb - 0.08, c], [-0.06 + (pose === 'feed' ? 0.04 : 0), hb * 0.5, c * 1.1], [-0.02, -0.03, c * 1.2]];
    tube(M, spline(P.map(([a, b, cc]) => at(a, b, cc)), lod ? 3 : 6), (t) => 0.011 + 0.006 * Math.exp(-Math.pow((t - 0.5) / 0.08, 2)), 6, (t) => [9, 0.6, tone, t]);
  };
  leg(-0.045, false);
  leg(0.045, pose === 'one');
}

// Placement : en bosquets (sapins), épars (yuccas), en troupes (flamants). Rien
// sur le trajet de la caméra (cercle de 12 m autour de la bouche, élargi du
// côté de son lobe) ni sous la bouche.
export function buildProps(kind, relief, seed, { lite = false, side = 1 } = {}) {
  const rng = createRng(`props:${seed}:${kind}`);
  const { H } = relief;
  const M = new Mesh();
  const clear = (x, z) => {
    const r = Math.hypot(x, z);
    // (le lobe de la caméra est du côté z·side > 0, jusqu'à ~11 m)
    return r > 13 && !(z * side > 0 && r < 17 && Math.abs(x) < 9);
  };
  const place = [];
  if (kind === 'firs') {
    const groves = 16;
    for (let g = 0; g < groves; g++) {
      // bosquets : derrière la bouche (silhouettes sur les aurores) et sur les côtés
      const a = g < 6 ? -Math.PI / 2 * side + rng.range(-1.1, 1.1) : rng.range(0, TAU);
      const d = g < 3 ? rng.range(22, 40) : rng.range(35, 260);
      const cx = Math.cos(a) * d, cz = Math.sin(a) * d;
      const n = Math.round(rng.range(4, 14));
      for (let i = 0; i < n; i++) {
        const x = cx + rng.gauss() * (4 + d * 0.04), z = cz + rng.gauss() * (4 + d * 0.04);
        if (!clear(x, z)) continue;
        place.push([x, z, rng.range(3, 9) * (rng.next() < 0.15 ? 1.4 : 1)]);
      }
    }
    // quelques isolés plus près, pour le premier plan
    for (let i = 0; i < 6; i++) { const a = rng.range(0, TAU), d = rng.range(15, 26); const x = Math.cos(a) * d, z = Math.sin(a) * d; if (clear(x, z)) place.push([x, z, rng.range(2.2, 5)]); }
    for (const [x, z, h] of place) fir(M, x, H(x, z), z, h, rng, lite || Math.hypot(x, z) > 45);
  } else if (kind === 'yuccas') {
    for (let i = 0; i < 110; i++) {
      // (un tiers près du trajet, pour le premier plan ; le reste en semis)
      const a = rng.range(0, TAU), d = i < 35 ? rng.range(13, 32) : 13 + Math.pow(rng.next(), 1.6) * 180;
      const x = Math.cos(a) * d, z = Math.sin(a) * d;
      if (!clear(x, z)) continue;
      // (les yuccas tiennent les creux et les flancs doux, pas les faces d'avalanche)
      const e = 0.4, slope = Math.hypot(H(x + e, z) - H(x - e, z), H(x, z + e) - H(x, z - e)) / (2 * e);
      if (slope > 0.35) continue;
      place.push([x, z, rng.range(0.9, 2.2)]);
    }
    for (const [x, z, h] of place) yucca(M, x, H(x, z), z, h, rng, lite || Math.hypot(x, z) > 45);
  } else if (kind === 'flamingos') {
    // des troupes qui marchent dans le même sens en filtrant l'eau, plus
    // serrées au loin ; une troupe proche pour le premier plan
    const birds = [];
    for (let g = 0; g < 7; g++) {
      const a = g < 2 ? -Math.PI / 2 * side + rng.range(-1.2, 1.2) : rng.range(0, TAU);
      const d = g === 0 ? rng.range(14, 19) : g < 3 ? rng.range(26, 45) : rng.range(45, 160);
      const cx = Math.cos(a) * d, cz = Math.sin(a) * d, dir = rng.range(0, TAU);
      const n = Math.round(rng.range(g === 0 ? 10 : 7, g < 3 ? 16 : 30)), spread = rng.range(1.6, 3.2) + d * 0.02;
      for (let i = 0; i < n; i++) {
        const x = cx + rng.gauss() * spread * 1.4, z = cz + rng.gauss() * spread;
        // (pas deux oiseaux à moins de 0,9 m)
        if (!clear(x, z) || birds.some(([bx, bz]) => Math.hypot(bx - x, bz - z) < 0.9)) continue;
        const r = rng.next();
        birds.push([x, z, dir + rng.gauss() * 0.4, r < 0.45 ? 'feed' : r < 0.65 ? 'one' : 'stand']);
      }
    }
    for (const [x, z, head, pose] of birds) { place.push([x, z]); flamingo(M, x, H(x, z), z, rng, lite || Math.hypot(x, z) > 40, pose, head); }
  }
  // touffes d'herbe sèche (neige et gypse) : semées en taches, du premier
  // plan (sous la caméra : elles sont plus basses qu'elle) jusqu'à 60 m ; rien
  // sur la langue venue de l'autre monde ni sous la bouche
  if (kind === 'firs' || kind === 'yuccas') {
    const sand = kind === 'yuccas';
    for (let c = 0; c < 70; c++) {
      const a = rng.range(0, TAU), d = 6 + Math.pow(rng.next(), 1.3) * 55;
      const cx = Math.cos(a) * d, cz = Math.sin(a) * d, m = rng.int(2, 7);
      for (let i = 0; i < m; i++) {
        const x = cx + rng.gauss() * 1.2, z = cz + rng.gauss() * 1.2;
        if (Math.hypot(x, z) < 6) continue;
        if (sand) {
          const e = 0.4, slope = Math.hypot(H(x + e, z) - H(x - e, z), H(x, z + e) - H(x, z - e)) / (2 * e);
          if (slope > 0.4) continue;
        }
        place.push([x, z]);
        tuft(M, x, H(x, z), z, rng.range(0.22, sand ? 0.5 : 0.38), rng, lite || Math.hypot(x, z) > 30);
      }
    }
  }
  return { ...M.out(), count: place.length };
}

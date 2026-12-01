// Le trou de ver : la forme du col et le trajet de la lumière.
//
// Métrique de Morris-Thorne, statique et à symétrie sphérique :
//   ds² = −dt² + dℓ² + r(ℓ)² (dθ² + sin²θ dφ²)
// ℓ est la distance propre le long du col (ℓ > 0 du côté A, ℓ < 0 du côté B),
// r(ℓ) le rayon des sphères. Le profil (voir docs/concept.md) :
//   |ℓ| ≤ a          r = ρ                       col cylindrique de longueur 2a
//   a ≤ |ℓ| ≤ a + W  r' = S((|ℓ| − a) / W)       S quintique, de 0 à 1
//   |ℓ| ≥ a + W      r' = 1                      espace exactement plat
// Le profil d'Interstellar (James et al. 2015) a une queue en arctangente qui
// courbe la lumière jusqu'à l'infini ; celui-ci rejoint l'espace plat à la
// distance finie ℓs = a + W, au rayon Rs = ρ + W/2 : hors de la sphère de
// rayon Rs, chaque monde se dessine par le rendu ordinaire, sans erreur.
//
// Un rayon lumineux reste dans le plan qui contient le centre et sa direction.
// Dans ce plan (James et al., éq. A.7, à θ = π/2), pour un paramètre affine t :
//   dℓ/dt = p,  dφ/dt = b / r²,  dp/dt = b² r' / r³,   avec p² + b²/r² = 1
// b est le paramètre d'impact (conservé). Le destin du rayon est analytique :
// en allant vers le col, b < ρ traverse, b > ρ rebrousse chemin où r = b.
// Seul l'angle balayé Δφ demande une intégration : c'est lui que les tables
// donnent au shader.
//
// Module pur (pas de three) : importé par le worker, les tests et les démos.

export const TAU = Math.PI * 2;

// S et ses primitives (smoothstep quintique : S(0) = 0, S(1) = 1, S', S'' nuls aux bouts)
const S = (x) => x * x * x * (x * (x * 6 - 15) + 10);
const S1 = (x) => x * x * x * x * (x * (x - 3) + 2.5); // ∫₀ˣ S
const dS = (x) => 30 * x * x * (x - 1) * (x - 1);

// Forme du col : { rho, a, W } → fonctions et grandeurs dérivées
export function makeThroat({ rho, a = 0, W }) {
  const ls = a + W, Rs = rho + W / 2;
  // r(ℓ) pour ℓ ≥ 0 (paire en ℓ)
  const r = (l) => {
    l = Math.abs(l);
    if (l <= a) return rho;
    if (l >= ls) return Rs + (l - ls);
    return rho + W * S1((l - a) / W);
  };
  // r'(ℓ) pour ℓ ≥ 0 (impaire en ℓ : le signe est rendu par dr)
  const r1 = (l) => {
    const s = Math.sign(l) || 1; l = Math.abs(l);
    if (l <= a) return 0;
    if (l >= ls) return s;
    return s * S((l - a) / W);
  };
  const r2 = (l) => {
    l = Math.abs(l);
    if (l <= a || l >= ls) return 0;
    return dS((l - a) / W) / W;
  };
  // ℓ ≥ 0 tel que r(ℓ) = R (R ≥ ρ) : point de rebroussement d'un rayon b = R
  const lOf = (R) => {
    if (R <= rho) return a;
    if (R >= Rs) return ls + (R - Rs);
    let lo = a, hi = ls;
    for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (r(m) < R) lo = m; else hi = m; }
    return (lo + hi) / 2;
  };
  return { rho, a, W, ls, Rs, r, r1, r2, lOf };
}

// ── Intégration d'un rayon ──────────────────────────────────────────────────
// État y = [ℓ, p, φ], paramètre affine ; Dormand-Prince 5(4) à pas adaptatif.
// Départ en ℓ0 avec p0 = ±√(1 − b²/r²) ; arrêt quand |ℓ| atteint ℓs (sortie
// d'un côté ou de l'autre). Renvoie { side: +1 (A) | −1 (B), dphi, steps }.
const DP = {
  c: [0, 1 / 5, 3 / 10, 4 / 5, 8 / 9, 1, 1],
  a: [[], [1 / 5], [3 / 40, 9 / 40], [44 / 45, -56 / 15, 32 / 9], [19372 / 6561, -25360 / 2187, 64448 / 6561, -212 / 729],
    [9017 / 3168, -355 / 33, 46732 / 5247, 49 / 176, -5103 / 18656], [35 / 384, 0, 500 / 1113, 125 / 192, -2187 / 6784, 11 / 84]],
  b5: [35 / 384, 0, 500 / 1113, 125 / 192, -2187 / 6784, 11 / 84, 0],
  b4: [5179 / 57600, 0, 7571 / 16695, 393 / 640, -92097 / 339200, 187 / 2100, 1 / 40],
};

export function traceRay(T, l0, b, inward, { tol = 1e-10, maxSteps = 200000, lEnd = T.ls } = {}) {
  const r0 = T.r(l0);
  const side0 = l0 >= 0 ? 1 : -1;
  const pr = Math.sqrt(Math.max(0, 1 - (b * b) / (r0 * r0)));
  // « vers le col » : p de signe opposé à ℓ
  let y = [l0, inward ? -side0 * pr : side0 * pr, 0];
  const f = (y) => { const r = T.r(y[0]); return [y[1], (b * b * T.r1(y[0])) / (r * r * r), b / (r * r)]; };
  let h = 0.01 * (T.ls + 1), steps = 0;
  const k = new Array(7);
  while (steps < maxSteps) {
    steps++;
    // pas qui ne dépasse pas la sortie de beaucoup
    k[0] = f(y);
    for (let s = 1; s < 7; s++) {
      const yi = [0, 0, 0];
      for (let j = 0; j < 3; j++) { let acc = y[j]; for (let m = 0; m < s; m++) acc += h * DP.a[s][m] * k[m][j]; yi[j] = acc; }
      k[s] = f(yi);
    }
    const y5 = [0, 0, 0], err = [0, 0, 0];
    for (let j = 0; j < 3; j++) {
      let s5 = 0, s4 = 0;
      for (let s = 0; s < 7; s++) { s5 += DP.b5[s] * k[s][j]; s4 += DP.b4[s] * k[s][j]; }
      y5[j] = y[j] + h * s5; err[j] = h * (s5 - s4);
    }
    const e = Math.max(Math.abs(err[0]), Math.abs(err[1]), Math.abs(err[2])) / tol;
    if (e <= 1) {
      // franchissement de la sortie : interpolation linéaire sur le dernier pas
      if (Math.abs(y5[0]) >= lEnd) {
        // pas trop long : on le raccourcit jusqu'à tomber sur la sortie
        // (|ℓ| croît linéairement près d'elle : quelques sécantes suffisent)
        const gap = lEnd - Math.abs(y[0]);
        if (gap < 1e-11) return { side: y[0] > 0 ? 1 : -1, dphi: y[2], steps };
        h *= Math.min(0.999, gap / (Math.abs(y5[0]) - Math.abs(y[0])));
        continue;
      }
      y = y5;
      if (lEnd - Math.abs(y[0]) < 1e-11) return { side: y[0] > 0 ? 1 : -1, dphi: y[2], steps };
    }
    h *= Math.min(4, Math.max(0.2, 0.9 * Math.pow(Math.max(e, 1e-12), -0.2)));
    // ne pas sauter la sortie d'un bond : en espace plat le rayon file en ligne droite
    h = Math.min(h, 0.5 * T.ls + 0.1);
  }
  return { side: 0, dphi: NaN, steps };
}

// ── Angle balayé par quadrature (référence rapide pour les tables) ──────────
// Δφ = ∫ b dℓ / (r √(r² − b²)) le long du trajet. Rebroussement en ℓt (r = b) :
// la substitution ℓ = ℓt + σ² retire la singularité en 1/√. Gauss-Legendre
// composite adaptatif.
const GL = (() => {
  // 16 points
  const x = [0.0950125098376374, 0.2816035507792589, 0.4580167776572274, 0.6178762444026438, 0.7554044083550030, 0.8656312023878318, 0.9445750230732326, 0.9894009349916499];
  const w = [0.1894506104550685, 0.1826034150449236, 0.1691565193950025, 0.1495959888165767, 0.1246289712555339, 0.0951585116824928, 0.0622535239386479, 0.0271524594117541];
  return { x, w };
})();
function gauss(fn, lo, hi) {
  const m = (lo + hi) / 2, h = (hi - lo) / 2;
  let s = 0;
  for (let i = 0; i < 8; i++) { const d = h * GL.x[i]; s += GL.w[i] * (fn(m - d) + fn(m + d)); }
  return s * h;
}
// (tolérance relative : près du cercle critique l'intégrale vaut des
// centaines de radians, une tolérance absolue ferait descendre la récursion
// jusqu'à la précision des flottants)
function adapt(fn, lo, hi, tol, depth = 0, whole = gauss(fn, lo, hi)) {
  const m = (lo + hi) / 2;
  const left = gauss(fn, lo, m), right = gauss(fn, m, hi);
  const err = Math.abs(left + right - whole);
  if (depth >= 24 || err < Math.max(tol, 1e-12 * Math.abs(left + right))) return left + right;
  return adapt(fn, lo, m, tol / 2, depth + 1, left) + adapt(fn, m, hi, tol / 2, depth + 1, right);
}

// ∫ de ℓ1 à ℓ2 (0 ≤ ℓ1 ≤ ℓ2, r > b sur l'intervalle) de b / (r √(r² − b²))
function swept(T, b, l1, l2, tol) {
  if (b === 0 || l2 <= l1) return 0;
  const g = (l) => { const r = T.r(l); return b / (r * Math.sqrt(Math.max(1e-300, r * r - b * b))); };
  // découpe aux raccords du profil (dérivées discontinues)
  const cuts = [l1, ...[T.a, T.ls].filter((c) => c > l1 && c < l2), l2];
  let s = 0;
  for (let i = 0; i + 1 < cuts.length; i++) s += adapt(g, cuts[i], cuts[i + 1], tol);
  return s;
}
// même intégrale depuis le rebroussement ℓt (r(ℓt) = b) jusqu'à ℓ2, en σ = √(ℓ − ℓt)
function sweptFromTurn(T, b, lt, l2, tol) {
  const g = (s) => {
    const l = lt + s * s, r = T.r(l);
    const d = r * r - b * b;
    if (d <= 0) {
      // au rebroussement : r² − b² ≈ 2 b r'(ℓt) σ²
      const k = 2 * b * T.r1(lt);
      return k > 0 ? (2 * b) / (r * Math.sqrt(k)) : 0;
    }
    return (2 * s * b) / (r * Math.sqrt(d));
  };
  const s2 = Math.sqrt(Math.max(0, l2 - lt));
  const cuts = [0, ...[T.ls].filter((c) => c > lt && c < l2).map((c) => Math.sqrt(c - lt)), s2];
  let s = 0;
  for (let i = 0; i + 1 < cuts.length; i++) s += adapt(g, cuts[i], cuts[i + 1], tol);
  return s;
}

// Angle balayé et côté de sortie d'un rayon parti de ℓ0 ≥ 0 (côté A ; le côté
// B s'en déduit par symétrie), de paramètre b ≤ r(ℓ0), vers le col ou non.
export function sweep(T, l0, b, inward, tol = 1e-9) {
  l0 = Math.abs(l0);
  const lsEnd = T.ls;
  if (!inward) return { side: 1, dphi: swept(T, b, l0, lsEnd, tol) };
  if (b < T.rho) return { side: -1, dphi: swept(T, b, 0, l0, tol) + swept(T, b, 0, lsEnd, tol) };
  const lt = T.lOf(b);
  return { side: 1, dphi: sweptFromTurn(T, b, lt, l0, tol) + sweptFromTurn(T, b, lt, lsEnd, tol) };
}

// ── Tables pour le shader ───────────────────────────────────────────────────
// Une ligne par position de la caméra ℓc ∈ [0, ℓs] (ligne 0 : ℓc = ℓs, la
// caméra hors de la bouche ; dernière ligne : ℓc = 0, au milieu du col) ;
// colonnes j = 0 … N − 1, c = j/(N−1), trois fonctions (RGBA, A inutilisé) :
//   R : vers le col, b < ρ (traverse)   b = ρ (1 − e^(−w)),  w = c · WMAX
//   G : vers le col, b > ρ (rebrousse)  b = ρ + (rc − ρ) exp(−K c² / (1 − c²))
//   B : en s'éloignant du col           b = rc sin(c π/2)
// Les coordonnées résolvent les deux singularités : en b → ρ (cercle critique,
// Δφ y croît comme un logarithme) et au rasant b → rc (Δφ en √(rc − b) : en
// c² ou en sin, la courbe redevient droite au départ).
export const WMAX = 16, DPHI_MAX = 60;
export function tableRowL(T, i, rows) { return T.ls * (1 - i / (rows - 1)); }
export const KREF = 1.5;
export function tableB(T, rc, which, j, N) {
  const c = j / (N - 1);
  if (which === 0) return T.rho * (1 - Math.exp(-c * WMAX));
  if (which === 1) return c >= 1 ? T.rho : T.rho + (rc - T.rho) * Math.exp((-KREF * c * c) / (1 - c * c));
  return rc * Math.sin(c * Math.PI / 2);
}
// colonne (fractionnaire) d'un paramètre b : l'inverse de tableB
export function tableCol(T, rc, which, b, N) {
  let c;
  if (which === 0) c = -Math.log(Math.max(1e-30, 1 - b / T.rho)) / WMAX;
  else if (which === 1) {
    const L = -Math.log(Math.max(1e-30, (b - T.rho) / Math.max(1e-30, rc - T.rho))); // = K c²/(1 − c²)
    c = Math.sqrt(Math.max(0, L / (KREF + L)));
  } else c = Math.asin(Math.min(1, b / rc)) / (Math.PI / 2);
  return Math.min(N - 1, Math.max(0, c * (N - 1)));
}
export function buildTables(T, { rows = 48, N = 1024, tol = 1e-9, onRow = null } = {}) {
  const data = new Float32Array(rows * N * 4);
  for (let i = 0; i < rows; i++) {
    const lc = tableRowL(T, i, rows), rc = T.r(lc);
    // (Δφ borné à DPHI_MAX : au-delà, les anneaux sont plus fins qu'un pixel ;
    // Δφ croît avec w, la suite de la colonne est alors saturée sans calcul)
    let sat0 = false, sat1 = !(rc > T.rho * (1 + 1e-9));
    for (let j = 0; j < N; j++) {
      const o = (i * N + j) * 4;
      // (intégration de l'équation du rayon : près du cercle critique elle coûte
      // un nombre de pas proportionnel aux tours, la quadrature bien plus)
      const ray = (bb, inw) => Math.min(DPHI_MAX, traceRay(T, lc, bb, inw, { tol }).dphi);
      if (!sat0) { data[o] = ray(tableB(T, rc, 0, j, N), true); sat0 = data[o] >= DPHI_MAX; } else data[o] = DPHI_MAX;
      if (!sat1) { data[o + 1] = ray(tableB(T, rc, 1, j, N), true); sat1 = data[o + 1] >= DPHI_MAX; } else data[o + 1] = rc > T.rho * (1 + 1e-9) ? DPHI_MAX : 0;
      data[o + 2] = sweep(T, lc, tableB(T, rc, 2, j, N), false, tol).dphi;
      data[o + 3] = 0;
    }
    onRow?.(i, rows);
  }
  return { data, rows, N };
}

// Lecture des tables (même interpolation que le shader : bilinéaire, ligne
// d'après ℓc, colonne d'après w ou b). Pour les tests et le rendu en Node.
export function lookup(Tb, T, lc, b, inward) {
  const { data, rows, N } = Tb;
  lc = Math.min(T.ls, Math.abs(lc));
  const fi = (1 - lc / T.ls) * (rows - 1);
  const i0 = Math.min(rows - 2, Math.floor(fi)), ti = fi - i0;
  // (la colonne se calcule avec le rc de la caméra, pas celui de chaque
  // ligne : on interpole les deux lignes à la même coordonnée réduite, qui
  // va du rasant au cercle critique ; avec le rc de chaque ligne, un rayon
  // rasant pour l'une sortirait du domaine de l'autre)
  const rcC = T.r(lc);
  const at = (i, ch) => {
    const x = tableCol(T, rcC, ch, b, N);
    const j0 = Math.min(N - 2, Math.floor(x)), t = x - j0;
    const v0 = data[(i * N + j0) * 4 + ch], v1 = data[(i * N + j0 + 1) * 4 + ch];
    return v0 + (v1 - v0) * t;
  };
  const ch = !inward ? 2 : b < T.rho ? 0 : 1;
  return at(i0, ch) * (1 - ti) + at(i0 + 1, ch) * ti;
}

// ── Géométrie de sortie ─────────────────────────────────────────────────────
// Un rayon part du point n·r(ℓc) (n unitaire, repère local de la bouche, côté
// de ℓc) dans la direction d (unitaire, dans le repère orthonormé local :
// composante radiale = dℓ, tangentielle = r dφ). Sortie : le côté (+1 A, −1 B),
// le point de sortie sur la sphère de rayon Rs et la direction, dans le repère
// local du côté de sortie, AVANT l'identification M (voir exitToWorld).
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
export function exitRay(T, Tb, lc, n, d) {
  const side0 = lc >= 0 ? 1 : -1;
  const rc = T.r(lc);
  const dr = dot(d, n); // composante radiale (vers l'extérieur du côté de départ)
  const tv = [d[0] - dr * n[0], d[1] - dr * n[1], d[2] - dr * n[2]];
  const st = Math.hypot(tv[0], tv[1], tv[2]);
  const e2 = st > 1e-12 ? [tv[0] / st, tv[1] / st, tv[2] / st] : orth(n);
  const b = rc * Math.min(1, st);
  const inward = dr < 0;
  const dphi = Tb ? lookup(Tb, T, lc, b, inward) : sweep(T, lc, b, inward).dphi;
  const side = inward && b < T.rho ? -side0 : side0;
  const c = Math.cos(dphi), s = Math.sin(dphi);
  const q = [c * n[0] + s * e2[0], c * n[1] + s * e2[1], c * n[2] + s * e2[2]];
  const tq = [-s * n[0] + c * e2[0], -s * n[1] + c * e2[1], -s * n[2] + c * e2[2]];
  const sa = b / T.Rs, ca = Math.sqrt(Math.max(0, 1 - sa * sa));
  return {
    side, b, dphi,
    pos: [q[0] * T.Rs, q[1] * T.Rs, q[2] * T.Rs],
    dir: [ca * q[0] + sa * tq[0], ca * q[1] + sa * tq[1], ca * q[2] + sa * tq[2]],
  };
}
function orth(n) {
  const a = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const c = [n[1] * a[2] - n[2] * a[1], n[2] * a[0] - n[0] * a[2], n[0] * a[1] - n[1] * a[0]];
  return norm(c);
}

// Rayon venu de l'espace plat (point o, direction d, repère local de la bouche
// du côté `side`) : entrée dans la sphère de rayon Rs, puis exitRay depuis ℓs.
// null si le rayon manque la bouche.
export function enterRay(T, Tb, o, d, side = 1) {
  const bq = dot(o, d), c = dot(o, o) - T.Rs * T.Rs;
  const disc = bq * bq - c;
  if (disc <= 0) return null;
  const t = -bq - Math.sqrt(disc);
  if (t < 0 && c > 0) return null;
  const p = [o[0] + t * d[0], o[1] + t * d[1], o[2] + t * d[2]];
  const n = norm(p);
  return { t, ...exitRay(T, Tb, side * T.ls, n, d) };
}

// L'identification des deux bouches : un point de la sphère de sortie, côté B,
// a pour coordonnées M·x dans le repère local de la bouche B, M = diag(1, 1, −1).
// Avec M = identité, un voyageur ressortirait retourné en miroir ; avec cette
// réflexion, il entre par le nord de A et ressort par le sud de B dans la même
// direction, à l'endroit.
export const M_ID = [1, 1, -1];
export const mirror = (v) => [v[0] * M_ID[0], v[1] * M_ID[1], v[2] * M_ID[2]];

// Familles de cols (docs/concept.md, « Déclinaison »). Rs ≈ 1,5 m.
export const FAMILIES = {
  // col large, lentille étroite : l'ailleurs remplit la bouche, cerclé d'un anneau fin
  franc: { label: 'Passage franc', rho: [1.2, 1.32], a: [0, 0.05], W: [0.25, 0.4] },
  // col long : l'ailleurs et ici en anneaux alternés, une traversée en couloir
  tunnel: { label: 'Tunnel', rho: [0.78, 0.88], a: [0.9, 1.5], W: [1.1, 1.3] },
  // col fin, lentille large : un grand fisheye d'ici, une pupille d'ailleurs
  oeil: { label: 'Œil', rho: [0.26, 0.34], a: [0, 0.05], W: [2.3, 2.6] },
};

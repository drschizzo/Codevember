// Le chemin de la caméra : un huit qui traverse deux fois le col.
//
// Coordonnées « partagées » de la bouche : un point hors du col s'écrit
// (ℓ, n), n unitaire, ℓ > ℓs côté A, ℓ < −ℓs côté B. Côté A, la position
// locale (repère de la bouche A, origine au centre) est r(ℓ)·n ; côté B, c'est
// M·(r(|ℓ|)·n) dans le repère de la bouche B (M = diag(1, 1, −1), voir
// wormhole.js). Dans le col (|ℓ| < ℓs) seule la paire (ℓ, n) a un sens.
//
// Le huit, en coordonnées partagées (vu de dessus, z vers l'avant) :
//   - lobe A (ℓ > 0) : on sort par n₂, on s'éloigne, on vire, on revient par n₁ ;
//   - traversée 1 : radiale le long de n₁, de ℓs à −ℓs (une géodésique, b = 0) ;
//   - lobe B (ℓ < 0) : on sort par n₁, on vire, on revient par n₂ ;
//   - traversée 2 : radiale le long de n₂, de −ℓs à ℓs.
// n₁, n₂ sont horizontaux, à ±γ de l'axe +z. Dans le repère local de B, le
// lobe B est du côté z < 0 (M retourne z) : on ressort de l'autre côté.
//
// La boucle est parfaite par construction : la courbe est fermée, échantillonnée
// à pas d'arc constant, et u ↦ s(u) est périodique (respirations K₇ qui
// retombent sur leurs pieds). Module pur, sans three.

import { makeThroat } from './wormhole.js';

const TAU = Math.PI * 2;
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const nrm = (a) => mul(a, 1 / (len(a) || 1));
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

// noyau de respiration (loop.md) : K(x) = x − 3x³ + 3x⁵ − x⁷ sur [−1, 1]
const K7 = (x) => (Math.abs(x) >= 1 ? 0 : x - 3 * x ** 3 + 3 * x ** 5 - x ** 7);

// Catmull-Rom centripète (α = 1/2) entre p1 et p2
function catmull(p0, p1, p2, p3, t) {
  const tj = (a, b) => Math.sqrt(len(sub(b, a))) || 1e-6;
  const t0 = 0, t1 = t0 + tj(p0, p1), t2 = t1 + tj(p1, p2), t3 = t2 + tj(p2, p3);
  const tt = t1 + (t2 - t1) * t;
  const A1 = add(mul(p0, (t1 - tt) / (t1 - t0)), mul(p1, (tt - t0) / (t1 - t0)));
  const A2 = add(mul(p1, (t2 - tt) / (t2 - t1)), mul(p2, (tt - t1) / (t2 - t1)));
  const A3 = add(mul(p2, (t3 - tt) / (t3 - t2)), mul(p3, (tt - t2) / (t3 - t2)));
  const B1 = add(mul(A1, (t2 - tt) / (t2 - t0)), mul(A2, (tt - t0) / (t2 - t0)));
  const B2 = add(mul(A2, (t3 - tt) / (t3 - t1)), mul(A3, (tt - t1) / (t3 - t1)));
  return add(mul(B1, (t2 - tt) / (t2 - t1)), mul(B2, (tt - t1) / (t2 - t1)));
}
function spline(pts, perSeg = 64) {
  const out = [];
  for (let i = 1; i + 2 < pts.length; i++) {
    for (let k = 0; k < perSeg; k++) out.push(catmull(pts[i - 1], pts[i], pts[i + 1], pts[i + 2], k / perSeg));
  }
  out.push(pts[pts.length - 2]);
  return out;
}
// rééchantillonnage à pas d'arc constant
function resample(pts, step) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + len(sub(pts[i], pts[i - 1])));
  const L = cum[cum.length - 1], n = Math.max(2, Math.round(L / step));
  const out = [];
  let j = 0;
  for (let k = 0; k <= n; k++) {
    const s = (k / n) * L;
    while (j + 1 < cum.length - 1 && cum[j + 1] < s) j++;
    const t = (s - cum[j]) / Math.max(1e-12, cum[j + 1] - cum[j]);
    out.push(lerp(pts[j], pts[j + 1], Math.min(1, Math.max(0, t))));
  }
  return { pts: out, L };
}

// Un lobe dans le repère partagé d'un côté : sortie radiale par nOut (au rayon
// Rs), une jambe droite, un grand virage, une jambe droite, retour radial par
// nIn (nIn et nOut horizontaux, symétriques par rapport à l'axe +z).
// Le virage a une courbure en fenêtre de Tukey (nulle aux raccords : pas
// d'à-coup) qui fait tourner le cap de π + 2γ ; la moitié du lobe est
// construite puis reflétée par rapport à l'axe, ce qui le ferme exactement.
// La longueur du virage est cherchée pour que le milieu tombe sur l'axe, celle
// des jambes pour que le plus loin soit à la distance L.far.
// Positions cartésiennes partagées (origine au centre de la bouche, y = 0 à la
// hauteur du centre).
function tukey(x, al = 0.8) {
  // fenêtre de Tukey sur [0, 1], normalisée en intégrale 1
  const w = (x) => (x < al / 2 ? 0.5 * (1 - Math.cos((2 * Math.PI * x) / al)) : x > 1 - al / 2 ? 0.5 * (1 - Math.cos((2 * Math.PI * (1 - x)) / al)) : 1);
  return w(x) / (1 - al / 2);
}
function halfLobe(Rs, g, sg, Lg, Lt, ds) {
  // départ au rayon Rs sur la ligne d'angle −sg·g, cap radial sortant ;
  // le cap tourne de (π + 2g)/2 sur la moitié du virage, du côté de l'axe
  let a = -sg * g, x = Rs * Math.sin(a), z = Rs * Math.cos(a), psi = a;
  const pts = [[x, z, 0]];
  const Ltot = Lg + Lt / 2, n = Math.max(4, Math.ceil(Ltot / ds));
  const dpsi = Math.PI + 2 * g;
  for (let i = 1; i <= n; i++) {
    const s0 = ((i - 0.5) / n) * Ltot, h = Ltot / n;
    if (s0 > Lg) { const u = (s0 - Lg) / Lt; psi += sg * (dpsi / Lt) * tukey(u) * h; }
    x += Math.sin(psi) * h; z += Math.cos(psi) * h;
    pts.push([x, z, (s0 + h / 2) / Ltot]);
  }
  return { pts, psi, x, z };
}
function lobe(Rs, nOut, nIn, L, ds = 0.01) {
  const g = Math.abs(Math.atan2(nOut[0], nOut[2]));
  const sg = Math.sign(Math.atan2(nIn[0], nIn[2]) - Math.atan2(nOut[0], nOut[2])) || 1;
  // longueur du virage : le milieu sur l'axe (x = 0)
  const solveLt = (Lg) => {
    let lo = 0.5, hi = 80;
    for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; const r = halfLobe(Rs, g, sg, Lg, m, 0.05); if (sg * r.x < 0) lo = m; else hi = m; }
    return (lo + hi) / 2;
  };
  // longueur des jambes : le plus loin à L.far
  let lo = 0, hi = 3 * L.far, Lt = 0;
  for (let i = 0; i < 40; i++) {
    const m = (lo + hi) / 2; Lt = solveLt(m);
    const r = halfLobe(Rs, g, sg, m, Lt, 0.05);
    if (Math.hypot(r.x, r.z) < L.far) lo = m; else hi = m;
  }
  const Lg = (lo + hi) / 2; Lt = solveLt(Lg);
  const h = halfLobe(Rs, g, sg, Lg, Lt, ds);
  // hauteur : du centre de la bouche (sur les jambes près de la bouche) aux
  // yeux d'un opérateur (au loin)
  const yEye = L.eye - L.mouthH;
  const yOf = (t) => { const k = Math.min(1, Math.max(0, (t - 0.05) / 0.5)); return yEye * k * k * (3 - 2 * k) + (L.rise ?? 0) * Math.max(0, (t - 0.6) / 0.4) ** 2; };
  const first = h.pts.map(([x, z, t]) => [x, yOf(t), z]);
  // seconde moitié : réflexion x → −x, parcourue à l'envers
  const second = first.slice(0, -1).reverse().map(([x, y, z]) => [-x, y, z]);
  // (le milieu est sur l'axe à 1e-3 près : on le recale exactement)
  first[first.length - 1][0] = 0;
  return { pts: [...first, ...second], Lg, Lt };
}

// P : { throat: {rho, a, W}, gamma, lobes: [LA, LB], duration, breathe }
// Renvoie un échantillonnage dense : chaque échantillon k (pas d'arc constant)
//   l   : position le long du col (ℓ), n : direction partagée,
//   fwd : direction de visée (repère partagé du point : au point (ℓ, n), la
//         base locale orthonormée est (n radial, tangentes)),
// et at(u) qui interpole.
export function buildPath(P, { step = 0.01 } = {}) {
  const T = makeThroat(P.throat);
  const g = P.gamma;
  // n₁ (aller) et n₂ (retour) ; dir = ±1 retourne le huit en miroir
  const s = P.dir ?? 1;
  const n1 = [Math.sin(s * g), 0, Math.cos(s * g)], n2 = [Math.sin(-s * g), 0, Math.cos(-s * g)];

  // lobes (cartésiennes partagées), du rayon Rs au rayon Rs
  const LA = lobe(T.Rs, n2, n1, P.lobes[0]), LB = lobe(T.Rs, n1, n2, P.lobes[1]);
  const lobeA = resample(LA.pts, step);
  const lobeB = resample(LB.pts, step);
  // échantillons unifiés : { l, n, side } ; dehors, ℓ = ±(|x| − Rs + ℓs)
  const S = [];
  const pushCart = (x, side) => {
    const d = len(x);
    // (les lobes commencent et finissent radialement au rayon Rs : d ≥ Rs)
    S.push({ l: side * (Math.max(d, T.Rs) - T.Rs + T.ls), n: nrm(x) });
  };
  const nCross = (L) => Math.max(2, Math.round(L / step));
  // traversée 1 : ℓ de ℓs à −ℓs le long de n₁ ; traversée 2 : de −ℓs à ℓs le long de n₂
  const cross = (n, from, to) => {
    const m = nCross(Math.abs(to - from));
    for (let k = 1; k < m; k++) S.push({ l: from + ((to - from) * k) / m, n });
  };
  // ordre : lobe A (n₂ → n₁), traversée 1, lobe B (n₁ → n₂), traversée 2
  for (const x of lobeA.pts) pushCart(x, 1);
  cross(n1, T.ls, -T.ls);
  for (const x of lobeB.pts) pushCart(x, -1);
  cross(n2, -T.ls, T.ls);
  const N = S.length;

  // abscisse curviligne (pas constant à 1 % près : les lobes et les traversées
  // sont échantillonnés au même pas)
  const Ltot = N * step;
  // origine u = 0 : au plus loin du lobe A (le plan large d'ouverture)
  let k0 = 0, best = -1;
  for (let k = 0; k < lobeA.pts.length; k++) { const d = len(lobeA.pts[k]); if (d > best) { best = d; k0 = k; } }
  let kFarB = lobeA.pts.length + nCross(2 * T.ls) - 1, bestB = -1;
  for (let k = 0; k < lobeB.pts.length; k++) { const d = len(lobeB.pts[k]); if (d > bestB) { bestB = d; kFarB = lobeA.pts.length + nCross(2 * T.ls) - 1 + k; } }

  // position cartésienne locale du côté (pour les échantillons hors du col)
  const cart = (e) => mul(e.n, T.r(e.l));
  // tangente (différences centrées, en coordonnées partagées ; dans le col,
  // la tangente est radiale)
  const tang = (k) => {
    const a = S[(k - 1 + N) % N], b = S[(k + 1) % N], c = S[k];
    if (Math.abs(c.l) < T.ls + 1e-9 || Math.sign(a.l) !== Math.sign(b.l)) {
      // radial : vers le col si |ℓ| décroît
      const dl = Math.abs(b.l) - Math.abs(a.l);
      return mul(c.n, dl >= 0 ? 1 : -1);
    }
    return nrm(sub(cart(b), cart(a)));
  };
  // visée : la tangente juste après la sortie (on découvre l'autre monde),
  // puis, en virant, la bouche (le centre) ; dans le col et à l'approche, la
  // tangente et la direction du centre se confondent (trajet radial).
  const aimW = new Float32Array(N);
  const exits = [];
  for (let k = 0; k < N; k++) {
    const a = S[k], b = S[(k + 1) % N];
    if (Math.abs(a.l) < T.ls && Math.abs(b.l) >= T.ls) exits.push((k + 1) % N);
  }
  // On se retourne vers la bouche pendant la jambe de sortie, où le chemin
  // est droit : la visée ne tourne que d'elle-même (180° en une douzaine de
  // secondes, la caméra ralentit pour regarder autour d'elle, voir les
  // respirations), puis elle suit la bouche pendant le virage, ce qui tourne
  // lentement (la bouche est loin).
  const turnLen = (P.turn ?? 1.0) * Math.min(LA.Lg, LB.Lg) + 1.0;
  for (let k = 0; k < N; k++) {
    // distance (en arc) depuis la dernière sortie
    let d = Infinity;
    for (const e of exits) d = Math.min(d, ((k - e + N) % N) * step);
    const x = Math.min(1, d / turnLen);
    aimW[k] = x * x * (3 - 2 * x);
  }
  // sens du virage de chaque lobe (signe de la courbure peu après la sortie) :
  // la visée tourne du même côté que le chemin, jamais à contresens
  const turnSign = new Map();
  for (const e of exits) {
    const a = tang((e + 20) % N), b = tang((e + 220) % N);
    turnSign.set(e, Math.sign(a[2] * b[0] - a[0] * b[2]) || 1);
  }
  const yaw = (v) => Math.atan2(v[0], v[2]);
  const fwd0 = [];
  for (let k = 0; k < N; k++) {
    const t = tang(k), e = S[k];
    if (Math.abs(e.l) < T.ls) { fwd0.push(t); continue; }
    const toC = mul(e.n, -1);
    // dernière sortie
    let eBest = exits[0], dBest = Infinity;
    for (const x of exits) { const d = (k - x + N) % N; if (d < dBest) { dBest = d; eBest = x; } }
    const sg = turnSign.get(eBest);
    // lacet : de la tangente vers le centre, du côté du virage ; tangage linéaire
    let dy = yaw(toC) - yaw(t);
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    if (Math.sign(dy) !== sg && Math.abs(dy) > Math.PI / 2) dy += sg * TAU;
    const w = aimW[k];
    const y = yaw(t) + w * dy;
    const pt = Math.asin(Math.max(-1, Math.min(1, t[1]))) * (1 - w) + Math.asin(Math.max(-1, Math.min(1, toC[1]))) * w;
    fwd0.push([Math.sin(y) * Math.cos(pt), Math.sin(pt), Math.cos(y) * Math.cos(pt)]);
  }
  // la visée tombe un peu vers le sol au loin (la bouche et ce qu'elle porte)
  // — déjà portée par la position : la caméra est plus basse que le centre.

  // lissage gaussien périodique de la visée (σ en mètres d'arc), partout, col
  // compris : on lisse dans une base continue à travers le col (composante
  // radiale portée par ∂ℓ, donc retournée côté B), puis on revient à la base
  // locale. La trajectoire reste radiale dans le col ; la visée, elle, peut
  // s'en écarter de quelques degrés, ce qui évite le coude à la sortie.
  const sig = Math.max(1, Math.round((P.aimSmooth ?? 1.2) / step));
  const toCont = (k, v) => { const r = dot(v, S[k].n); return S[k].l < 0 ? add(v, mul(S[k].n, -2 * r)) : v; };
  const c0 = fwd0.map((v, k) => toCont(k, v));
  const fwd = new Array(N);
  const ker = [];
  for (let j = -3 * sig; j <= 3 * sig; j++) ker.push(Math.exp(-(j * j) / (2 * sig * sig)));
  for (let k = 0; k < N; k++) {
    let acc = [0, 0, 0];
    for (let j = -3 * sig; j <= 3 * sig; j++) acc = add(acc, mul(c0[(k + j + N) % N], ker[j + 3 * sig]));
    fwd[k] = toCont(k, nrm(acc)); // (toCont est son propre inverse)
  }

  // respirations : la caméra ralentit pendant qu'elle se retourne (milieu de
  // chaque jambe de sortie) ; positions en u avant déformation (k − k0)/N
  const uA = 0, uB = ((kFarB - k0 + N) % N) / N;
  const br = P.breathe ?? { a: 0.65, w: 0.2 };
  const uTurn = exits.map((e) => (((e + Math.round(turnLen / 2 / step)) - k0 + N) % N) / N);
  const warp = (u) => {
    let t = u;
    for (const uk of uTurn) for (const o of [-1, 0, 1]) t -= br.a * br.w * K7((u - uk - o) / br.w);
    return t;
  };
  const ux = (x) => x - Math.floor(x);
  // traversées : instant (u) de chaque passage du centre du col
  const crossU = [];
  for (let k = 0; k < N; k++) { const a = S[k], b = S[(k + 1) % N]; if ((a.l > 0) !== (b.l > 0) && Math.abs(a.l) < T.ls) crossU.push(k); }
  const kOf = (u) => k0 + ux(warp(ux(u))) * N;
  const uOfK = (k) => {
    // inverse de kOf (dichotomie : warp est croissant)
    const target = ux((k - k0) / N);
    let lo = 0, hi = 1;
    for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (ux(warp(m)) < target || (warp(m) - Math.floor(warp(m)) > target && m < 1e-9)) lo = m; else hi = m; }
    return (lo + hi) / 2;
  };

  function at(u) {
    const kf = kOf(u);
    const ka = Math.floor(kf) % N, kb = (ka + 1) % N, t = kf - Math.floor(kf);
    const a = S[ka], b = S[kb];
    let l = a.l + (b.l - a.l) * t;
    // (au franchissement du centre du col, ℓ change de signe continûment : pas de saut)
    const n = nrm(lerp(a.n, b.n, t));
    // au centre du col, la base locale se retourne (le radial « vers
    // l'extérieur » de A est −∂ℓ vu de B) : on garde la visée de l'échantillon
    // du même côté que ℓ
    const f = Math.sign(a.l) === Math.sign(b.l) ? nrm(lerp(fwd[ka], fwd[kb], t)) : (Math.sign(l) === Math.sign(a.l) ? fwd[ka] : fwd[kb]);
    return { l, n, fwd: f, side: Math.abs(l) >= T.ls ? Math.sign(l) : 0 };
  }

  return {
    T, N, L: Ltot, step, at, n1, n2,
    samples: S, fwd,
    farU: [uA, uB],
    crossU: crossU.map((k) => uOfK(k)),
  };
}

// Position locale (repère de la bouche du côté de l'échantillon) d'un point
// hors du col ; null dans le col.
export function localPos(T, e) {
  if (Math.abs(e.l) < T.ls) return null;
  const r = T.r(e.l);
  const p = [e.n[0] * r, e.n[1] * r, e.n[2] * r];
  if (e.l < 0) p[2] = -p[2]; // M : côté B
  return p;
}
// direction partagée → repère local du côté (M côté B)
export function localDir(side, d) { return side < 0 ? [d[0], d[1], -d[2]] : d; }

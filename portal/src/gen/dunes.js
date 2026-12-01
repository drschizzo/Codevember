// Les dunes : le modèle à plaques de B. T. Werner (« Eolian dunes:
// computer simulations and attractor interpretation », Geology 23, 1995).
//
// Le sable est empilé en plaques sur une grille périodique. Une plaque prise
// au hasard (au sommet d'une colonne qui n'est pas abritée du vent) est
// emportée de L cellules sous le vent ; elle s'y dépose avec une probabilité
// ps sur du sable, pns sur le sol nu (le sable accroche le sable), et à coup
// sûr dans une zone d'ombre (l'abri d'une crête, sous 15°) ; sinon elle
// repart de L cellules. Après chaque dépôt ou prélèvement, les pentes plus
// raides que l'angle de talus s'éboulent (≈ 33° : au plus 2 plaques d'écart
// entre voisines). De ces règles locales naissent des dunes transverses, des
// barkhanes (sable rare) ou des dunes en réseau, avec un flanc au vent en
// pente douce et une face d'avalanche à l'angle de talus.
//
// La grille est périodique : le champ se répète sans couture et pave la
// plaine jusqu'à l'horizon. Module pur.

import { createRng } from '../../../shared/rng.js';

// spec : { seed, N (cellules), sand (plaques moyennes par cellule), L, ps, pns, iters }
export function werner(spec) {
  const N = spec.N ?? 192;
  const rng = createRng(`werner:${spec.seed}`);
  const h = new Int16Array(N * N);
  const sand = spec.sand ?? 6;
  // lit de sable initial : uniforme et un peu bruité
  for (let i = 0; i < N * N; i++) h[i] = Math.max(0, Math.round(sand + (rng.next() - 0.5) * 2));
  const L = spec.L ?? 5, ps = spec.ps ?? 0.6, pns = spec.pns ?? 0.4;
  const TAN_SHADOW = Math.tan((15 * Math.PI) / 180), slab = spec.slab ?? 0.33; // (hauteur d'une plaque, en cellules)
  const idx = (x, y) => ((y + N) % N) * N + ((x + N) % N);

  // zone d'ombre : une cellule est abritée si une crête au vent la domine sous 15°
  const shadowed = (x, y) => {
    const hc = h[idx(x, y)] * slab;
    for (let d = 1; d < 40; d++) {
      const hu = h[idx(x - d, y)] * slab;
      if (hu - hc > d * TAN_SHADOW) return true;
      if (hu - hc < -2) break;
    }
    return false;
  };
  // éboulement : de la cellule (x, y), une plaque descend vers la plus basse
  // des voisines tant que l'écart dépasse 2 plaques (angle de talus)
  const NB = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  function avalanche(x, y, up) {
    // up : on vient de retirer une plaque (les voisines peuvent s'ébouler vers nous)
    for (let guard = 0; guard < 200; guard++) {
      const i = idx(x, y);
      if (up) {
        let best = -1, bd = 2;
        for (const [dx, dy] of NB) { const j = idx(x + dx, y + dy); const d = h[j] - h[i]; if (d > bd) { bd = d; best = j; } }
        if (best < 0) return;
        h[best]--; h[i]++;
        x = best % N; y = Math.floor(best / N);
      } else {
        let best = -1, bd = 2, bx = 0, by = 0;
        for (const [dx, dy] of NB) { const j = idx(x + dx, y + dy); const d = h[i] - h[j]; if (d > bd) { bd = d; best = j; bx = x + dx; by = y + dy; } }
        if (best < 0) return;
        h[i]--; h[best]++;
        x = (bx + N) % N; y = (by + N) % N;
      }
    }
  }

  const iters = spec.iters ?? 300;
  const events = iters * N * N;
  for (let e = 0; e < events; e++) {
    const x = (rng.next() * N) | 0, y = (rng.next() * N) | 0;
    const i = idx(x, y);
    if (h[i] <= 0 || shadowed(x, y)) continue;
    h[i]--;
    avalanche(x, y, true);
    // transport
    let cx = x;
    for (let hop = 0; hop < 400; hop++) {
      cx += L;
      const j = idx(cx, y);
      if (shadowed(cx, y) || rng.next() < (h[j] > 0 ? ps : pns)) {
        h[j]++;
        avalanche(cx % N, y, false);
        break;
      }
    }
  }
  // champ continu (en cellules, échelle verticale : plaques × slab)
  const out = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) out[i] = h[i] * slab;
  return { N, h: out };
}

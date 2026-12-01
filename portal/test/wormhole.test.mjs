// Invariants du trou de ver : profil, géodésiques, tables, géométrie de sortie.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeThroat, traceRay, sweep, buildTables, lookup, exitRay, enterRay, FAMILIES } from '../src/gen/wormhole.js';

const throats = {
  franc: makeThroat({ rho: 1.06, a: 0, W: 0.82 }),
  tunnel: makeThroat({ rho: 0.83, a: 1.2, W: 1.2 }),
  oeil: makeThroat({ rho: 0.3, a: 0, W: 2.45 }),
};

test('profil : continu, r′ ∈ [0, 1], plat au-delà de ℓs', () => {
  for (const T of Object.values(throats)) {
    let prev = T.r(0);
    for (let i = 1; i <= 4000; i++) {
      const l = (i / 4000) * (T.ls + 2);
      const r = T.r(l), d = T.r1(l);
      assert.ok(r >= prev - 1e-12, 'r croissant');
      assert.ok(d >= 0 && d <= 1 + 1e-12);
      assert.ok(Math.abs(r - prev) < 0.01);
      // dérivée numérique = r′
      const h = 1e-6, num = (T.r(l + h) - T.r(l - h)) / (2 * h);
      if (l > h) assert.ok(Math.abs(num - d) < 1e-5, `r′(${l})`);
      prev = r;
    }
    assert.ok(Math.abs(T.r(T.ls) - T.Rs) < 1e-12);
    assert.equal(T.r1(T.ls + 0.3), 1);
    assert.ok(Math.abs(T.r(T.ls + 0.7) - (T.Rs + 0.7)) < 1e-12, 'espace plat : r = ℓ + cte');
    assert.equal(T.r(-0.4), T.r(0.4));
  }
});

test('géodésique : invariant p² + b²/r² = 1 et accord ODE / quadrature', () => {
  for (const [name, T] of Object.entries(throats)) {
    for (const bf of [0, 0.1, 0.5, 0.9, 0.97, 1.03, 1.2, 1.8, 2.3]) {
      const b = bf * T.rho;
      if (b > T.Rs) continue;
      const q = sweep(T, T.ls, b, true);
      const o = traceRay(T, T.ls, b, true);
      assert.equal(o.side, q.side, `${name} b=${bf}ρ côté`);
      assert.ok(Math.abs(o.dphi - q.dphi) < 2e-5 * (1 + q.dphi), `${name} b=${bf}ρ : ${o.dphi} vs ${q.dphi}`);
    }
    // départ à l'intérieur du col, en s'éloignant et en s'approchant
    for (const lf of [0, 0.3, 0.7]) {
      const lc = lf * T.ls, rc = T.r(lc);
      for (const sf of [0.2, 0.6, 0.95]) {
        const b = sf * rc;
        for (const inward of [true, false]) {
          const q = sweep(T, lc, b, inward), o = traceRay(T, lc, b, inward);
          assert.equal(o.side, q.side);
          assert.ok(Math.abs(o.dphi - q.dphi) < 2e-5 * (1 + q.dphi), `${name} ℓc=${lf} b=${sf} ${inward}`);
        }
      }
    }
  }
});

test('destin : b < ρ traverse, b > ρ rebrousse (vers le col) ; en s\'éloignant, on sort du même côté', () => {
  const T = throats.franc;
  assert.equal(sweep(T, T.ls, 0.99 * T.rho, true).side, -1);
  assert.equal(sweep(T, T.ls, 1.01 * T.rho, true).side, 1);
  assert.equal(sweep(T, 0.3, 0.2, false).side, 1);
  // radial : Δφ = 0
  assert.equal(sweep(T, T.ls, 0, true).dphi, 0);
  // rasant au bord de la bouche : aucune déviation (le bord est invisible)
  const g = sweep(T, T.ls, T.Rs * 0.99999, true);
  assert.ok(g.dphi < 0.02, `rasant : Δφ = ${g.dphi}`);
});

test('tables : lecture interpolée fidèle (hors des anneaux sous le pixel)', () => {
  for (const [name, T] of Object.entries(throats)) {
    const Tb = buildTables(T, { rows: 48, N: 1024, tol: 1e-9 });
    let worst = 0;
    for (let k = 0; k < 300; k++) {
      const lc = T.ls * (k % 3 === 0 ? 1 : ((k * 0.618) % 1));
      const rc = T.r(lc);
      const b = rc * ((k * 0.377 + 0.01) % 1);
      const inward = k % 2 === 0;
      // les rayons qui frôlent le cercle critique (Δφ > 8 rad, plus d'un tour)
      // tombent dans des anneaux plus fins qu'un pixel : non comptés
      const ref = sweep(T, lc, b, inward).dphi;
      if (ref > 8) continue;
      const v = lookup(Tb, T, lc, b, inward);
      // (les lignes sont espacées en ℓc : l'erreur entre deux lignes reste petite)
      worst = Math.max(worst, Math.abs(v - ref));
    }
    assert.ok(worst < 0.05, `${name} : erreur max ${worst}`);
  }
});

test('sortie : la direction ressort à l\'angle d\'entrée, sur la sphère de rayon Rs', () => {
  const T = throats.franc;
  const o = [0.3, 0.2, 5], d = [-0.05, -0.04, -1];
  const l = Math.hypot(...d); d[0] /= l; d[1] /= l; d[2] /= l;
  const e = enterRay(T, null, o, d, 1);
  assert.ok(e);
  assert.ok(Math.abs(Math.hypot(...e.pos) - T.Rs) < 1e-9);
  assert.ok(Math.abs(Math.hypot(...e.dir) - 1) < 1e-9);
  // angle avec la normale sortante = angle d'incidence (b conservé, espace plat)
  const n = e.pos.map((x) => x / T.Rs);
  const sa = Math.sqrt(1 - (n[0] * e.dir[0] + n[1] * e.dir[1] + n[2] * e.dir[2]) ** 2);
  assert.ok(Math.abs(sa * T.Rs - e.b) < 1e-9);
  // rayon presque radial : il traverse vers B et ressort presque en face du point d'entrée
  assert.equal(e.side, -1);
  assert.ok(n[2] > 0.85);
  // le rayon qui manque la bouche
  assert.equal(enterRay(T, null, [3, 0, 5], [0, 0, -1], 1), null);
});

test('familles : rayon de bouche entre 1,3 et 1,9 m', () => {
  for (const F of Object.values(FAMILIES)) {
    for (const x of [0, 1]) {
      const T = makeThroat({ rho: F.rho[x], a: F.a[x], W: F.W[x] });
      assert.ok(T.Rs > 1.3 && T.Rs < 1.9, `${F.label} Rs=${T.Rs}`);
    }
  }
});

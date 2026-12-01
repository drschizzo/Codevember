// Le chemin de la caméra : fermé, continu, calme, radial dans le col.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPath, localPos } from '../src/gen/path.js';

const lobe = (far, eye = 1.65, mouthH = 2.2) => ({ far, eye, mouthH, spread: 0.55, sweep: 0.4, skew: 0.1, rise: 0.25 });
const P = (throat, dir = 1) => ({ throat, gamma: 0.3, dir, lobes: [lobe(8.5), lobe(7.5)], duration: 48 });
const cases = [
  P({ rho: 1.06, a: 0, W: 0.82 }),
  P({ rho: 0.83, a: 1.2, W: 1.2 }, -1),
  P({ rho: 0.3, a: 0, W: 2.45 }),
];

// direction de visée dans un repère continu : composante radiale exprimée
// sur ∂ℓ (côté B : signe inversé), pour mesurer la rotation à travers le col
const cont = (e) => { const r = e.fwd[0] * e.n[0] + e.fwd[1] * e.n[1] + e.fwd[2] * e.n[2]; const k = e.l < 0 ? -2 * r : 0; return [e.fwd[0] + k * e.n[0], e.fwd[1] + k * e.n[1], e.fwd[2] + k * e.n[2]]; };

test('chemin : fermé (u = 0 et u = 1 identiques)', () => {
  for (const c of cases) {
    const p = buildPath(c);
    const a = p.at(0), b = p.at(1 - 1e-9);
    assert.ok(Math.abs(a.l - b.l) < 0.02, `${a.l} ${b.l}`);
    for (let i = 0; i < 3; i++) assert.ok(Math.abs(a.n[i] - b.n[i]) < 0.01 && Math.abs(a.fwd[i] - b.fwd[i]) < 0.01);
  }
});

test('chemin : deux traversées radiales du col, une dans chaque sens', () => {
  for (const c of cases) {
    const p = buildPath(c);
    assert.equal(p.crossU.length, 2);
    let inside = 0;
    for (let i = 0; i < 4000; i++) {
      const e = p.at(i / 4000);
      if (Math.abs(e.l) < p.T.ls) {
        inside++;
        // visée radiale (|composante radiale| = 1) et n horizontal fixe
        const r = Math.abs(e.fwd[0] * e.n[0] + e.fwd[1] * e.n[1] + e.fwd[2] * e.n[2]);
        assert.ok(r > 0.96, `visée presque radiale dans le col : ${r}`);
        assert.ok(Math.abs(e.n[1]) < 1e-9);
      }
    }
    assert.ok(inside > 0);
  }
});

test('caméra : vitesse et rotation bornées (120 i/s, 48 s)', () => {
  for (const c of cases) {
    const p = buildPath(c);
    const n = 48 * 120;
    let vmax = 0, wmax = 0, prev = p.at(0), prevF = cont(prev);
    for (let i = 1; i <= n; i++) {
      const e = p.at(i / n), f = cont(e);
      // vitesse physique : dans le col |Δℓ|, dehors l'écart des positions locales
      const xa = localPos(p.T, prev), xb = localPos(p.T, e);
      const dl = xa && xb && (prev.l > 0) === (e.l > 0) ? Math.hypot(xb[0] - xa[0], xb[1] - xa[1], xb[2] - xa[2]) : Math.abs(e.l - prev.l);
      vmax = Math.max(vmax, dl * 120);
      const ang = Math.acos(Math.min(1, f[0] * prevF[0] + f[1] * prevF[1] + f[2] * prevF[2])) * 180 / Math.PI;
      wmax = Math.max(wmax, ang * 120);
      prev = e; prevF = f;
    }
    assert.ok(vmax < 4, `vitesse ${vmax.toFixed(2)} m/s`);
    assert.ok(wmax < 25, `rotation ${wmax.toFixed(1)}°/s`);
  }
});

test('caméra : jamais sous 1,2 m du sol ni dans la bouche hors du trajet radial', () => {
  for (const c of cases) {
    const p = buildPath(c);
    for (let i = 0; i < 3000; i++) {
      const e = p.at(i / 3000);
      const x = localPos(p.T, e);
      if (!x) continue;
      const mouthH = c.lobes[e.l > 0 ? 0 : 1].mouthH;
      assert.ok(x[1] + mouthH > 1.2, `hauteur ${x[1] + mouthH}`);
    }
  }
});

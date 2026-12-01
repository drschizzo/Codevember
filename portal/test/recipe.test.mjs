// Invariants de la recette, du décor et de la direction artistique, vérifiés
// sans navigateur : node --test 'portal/test/*.test.mjs'
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generate, upgrade, WORLDS, PAIRS, FAMILIES, pathSpec } from '../src/recipe.js';
import { makeThroat } from '../src/gen/wormhole.js';
import { buildPath, localPos } from '../src/gen/path.js';
import { flowDir } from '../src/flow.js';

const SEEDS = Array.from({ length: 400 }, (_, i) => `t${i}`);

test('une graine donne toujours la même recette', () => {
  for (const s of SEEDS.slice(0, 50)) assert.deepEqual(generate(s), generate(s));
});

test('la recette est du JSON pur (partage par lien)', () => {
  const R = generate('json');
  assert.deepEqual(JSON.parse(JSON.stringify(R)), R);
  assert.deepEqual(upgrade(JSON.parse(JSON.stringify(R))), R);
});

test('chaque paire et chaque famille sont tirées', () => {
  const pairs = new Set(), fams = new Set();
  for (const s of SEEDS) { const R = generate(s); pairs.add(R.pair); fams.add(R.family); }
  for (const p of PAIRS) assert.ok(pairs.has(p.join('-')), `paire jamais tirée : ${p}`);
  for (const f of Object.keys(FAMILIES)) assert.ok(fams.has(f), `famille jamais tirée : ${f}`);
});

test('direction artistique : les deux côtés d\'une scène ne sont jamais le même monde, et contrastent en valeur', () => {
  // (valeur d'un monde : son éclairement au sol, en diaphragmes)
  const stops = (k) => Math.log2(WORLDS[k].E * Math.sin(WORLDS[k].el[1]) * (WORLDS[k].lightTint ? 1 : 1));
  for (const [a, b] of PAIRS) {
    assert.notEqual(a, b);
    assert.ok(Math.abs(stops(a) - stops(b)) > 0.4 || WORLDS[a].light !== WORLDS[b].light, `${a}/${b} : pas assez de contraste`);
  }
});

test('la bouche frôle le sol : son bas entre 10 et 30 cm', () => {
  for (const s of SEEDS) {
    const R = generate(s), T = makeThroat(R.throat);
    for (const k of ['A', 'B']) {
      const lift = R.worlds[k].mouthH - T.Rs;
      assert.ok(lift > 0.1 && lift < 0.3, `${s} ${k} : ${lift}`);
    }
  }
});

test('le flot : toujours d\'un monde qui a quelque chose à emporter, vers l\'autre', () => {
  for (const s of SEEDS) {
    const R = generate(s);
    if (!R.flow) { assert.ok(!WORLDS[R.worlds.A.key].wind.carries && !WORLDS[R.worlds.B.key].wind.carries); continue; }
    assert.ok(WORLDS[R.worlds[R.flow.from].key].wind.carries);
    assert.notEqual(R.flow.from, R.flow.to);
    const d = flowDir(R);
    assert.ok(Math.abs(Math.hypot(d[0], d[1]) - 1) < 1e-9);
  }
});

test('la caméra ne passe ni dans le tas, ni au ras du sol (40 graines × 400 instants)', () => {
  for (const s of SEEDS.slice(0, 40)) {
    const R = generate(s), P = buildPath(pathSpec(R)), T = P.T;
    for (let i = 0; i < 400; i++) {
      const e = P.at(i / 400), x = localPos(T, e);
      if (!x) continue;
      const k = e.l > 0 ? 'A' : 'B';
      const y = x[1] + R.worlds[k].mouthH; // (hauteur au-dessus du pied de la bouche)
      assert.ok(y > 1.15, `${s} : caméra à ${y.toFixed(2)} m`);
      if (R.flow && R.flow.to === k) {
        // le tas (≤ 0,45 m) est sous la caméra, de loin
        assert.ok(y > 0.45 + 0.6);
      }
    }
  }
});

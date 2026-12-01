// Recette d'une scène : tout ce qui découle de la graine. Une recette est un
// objet JSON (partageable par lien, « Copier le lien ») ; le panneau la modifie
// en place. Le rendu ne lit QUE la recette et la phase : même recette, même
// phase → même image.
//
// Une scène, c'est une paire de mondes (ici, là-bas), une famille de col
// (sa forme), la lumière de chaque monde orientée par rapport au regard, le
// vent, et le dessin du huit que parcourt la caméra.
//
// Repères : chaque monde a son origine au pied de la bouche, y vers le haut ;
// le repère local de la bouche y est aligné (pas de rotation). Côté A, la
// caméra tourne du côté z > 0 et regarde la bouche vers −z ; côté B, du côté
// z < 0, vers +z (voir gen/path.js).
import { createRng } from '../../shared/rng.js';
import { WORLDS, PAIRS } from './worlds.js';
import { FAMILIES, makeThroat } from './gen/wormhole.js';

const r2 = (x) => Math.round(x * 100) / 100 || 0; // (|| 0 : jamais de −0, que JSON ne garde pas)
const r3 = (x) => Math.round(x * 1000) / 1000 || 0;

export { WORLDS, PAIRS, FAMILIES };
// (le panneau choisit une paire par son nom)
export const pairKey = (p) => `${p[0]}-${p[1]}`;
export const PAIR_KEYS = PAIRS.map(pairKey);

function worldRecipe(key, side, rng) {
  const W = WORLDS[key];
  // regard au plan large : vers −z côté A, vers +z côté B (azimut, convention
  // atan2(z, x) des cartes de ciel)
  const viewAz = side > 0 ? -Math.PI / 2 : Math.PI / 2;
  // la source sur le côté, un peu devant ou un peu derrière (jamais dans l'axe)
  const rel = rng.pick([-1, 1]) * rng.range(...(W.rel ?? [0.9, 2.1]));
  const el = rng.range(...W.el);
  return {
    key,
    light: { az: r3(viewAz + rel), el: r3(el), E: W.E },
    // vent : en travers du regard, vers la bouche ou en s'en éloignant
    wind: { az: r3(viewAz + rng.pick([-1, 1]) * Math.PI / 2 + rng.range(-0.35, 0.35)), speed: r2(rng.range(...W.wind.speed)) },
    lift: r2(rng.range(0.14, 0.28)), // (garde au sol du bas de la bouche, m)
    sand: r2(rng.range(3.6, 5.2)),
    exposure: W.exposure,
  };
}

export function generate(seed, overrides = {}) {
  const rng = createRng(seed);
  const rp = rng.fork('pair');
  const pair = overrides.pair ? overrides.pair.split('-') : rp.next() < 0.3 ? PAIRS[0] : rp.pick(PAIRS);
  const rf = rng.fork('family');
  const family = overrides.family ?? rf.pick(['franc', 'franc', 'tunnel', 'oeil']);
  const F = FAMILIES[family];
  const throat = { rho: r3(rf.range(...F.rho)), a: r3(rf.range(...F.a)), W: r3(rf.range(...F.W)) };
  const rw = rng.fork('worlds');
  const A = worldRecipe(pair[0], 1, rw), B = worldRecipe(pair[1], -1, rw);
  // la bouche frôle le sol : son bas à quelques décimètres (là où le sable saute)
  const Rs = makeThroat(throat).Rs;
  for (const w of [A, B]) { w.mouthH = r2(Rs + w.lift); delete w.lift; }
  // ce que le vent fait passer : le monde qui a quelque chose à emporter
  // (là-bas d'abord) le pousse dans la bouche ; il ressort de l'autre côté,
  // retombe et forme un petit tas
  const carries = (w) => WORLDS[w.key].wind.carries;
  const from = carries(B) ? 'B' : carries(A) ? 'A' : null;
  const flow = from ? { from, to: from === 'A' ? 'B' : 'A', matter: carries(from === 'A' ? A : B), rate: r2(rw.range(0.7, 1)) } : null;
  const rc = rng.fork('camera');
  const lobe = (w) => ({ far: r2(rc.range(8.2, 10)), eye: r2(rc.range(1.55, 1.8)), mouthH: w.mouthH, rise: r2(rc.range(0, 0.35)) });
  return {
    v: 1, seed, pair: pairKey(pair), family,
    loop: { duration: rc.pick([48, 54, 60]) },
    throat,
    worlds: { A, B }, flow,
    path: { gamma: r3(rc.range(0.26, 0.34)), dir: rc.pick([1, -1]), lobes: [lobe(A), lobe(B)] },
    camera: { fov: r2(rc.range(44, 50)) },
  };
}

// Recette ancienne (lien partagé) → recette courante : compléter les champs
// ajoutés depuis, sans rien tirer de nouveau.
export function upgrade(R) {
  const D = generate(R.seed, { pair: R.pair, family: R.family });
  for (const k of Object.keys(D)) if (R[k] === undefined) R[k] = D[k];
  return R;
}

// Le chemin de la caméra (gen/path.js) à partir de la recette
export const pathSpec = (R) => ({ throat: R.throat, gamma: R.path.gamma, dir: R.path.dir, lobes: R.path.lobes, duration: R.loop.duration });

// Portal comme jour de la méga-scène (mega/, le relais). La scène et le rendu
// d'une phase sont ceux de la page : core.js, la source unique. Ce module ne
// fait que brancher le cœur sur le kit du relais (réglages par défaut, pas de
// mode léger, cible du jour). Contrat et pièges : mega/README.md.
//
// À régler au livrable :
// - seed : la scène d'ouverture de la page (DEFAULT_SEED de main.js) ;
// - enter : le passage par lequel on entre dans ce jour, tiré de son geste
//   (mega/src/transitions.js : heat, shatter, melt, bolt, ripple, wave,
//   rivulets, moss, spore, feather, cocoon, twist, cables, rust… ou un passage
//   nouveau, écrit sur leur modèle) ;
// - la place du jour dans l'ordre du relais (DAYS, mega/src/main.js).
import { generate } from './recipe.js';
import { createCore } from './core.js';
import { defaultsFor } from './app/settings.js';
import { generatorFor, makeDay } from '../../mega/src/kit.js';

export const meta = { id: 'portal', name: 'Portal', subtitle: 'ici, ailleurs', seed: 'ix', enter: 'lens' };

export async function createDay({ renderer, pipes, width, height, seed = meta.seed }) {
  // (autant de workers que la page au bureau)
  const gen = generatorFor('portal', Math.max(2, Math.min(6, (navigator.hardwareConcurrency || 4) - 1)));
  const RENDER = defaultsFor(false);
  const core = await createCore({ renderer, width, height, gen, lite: false, RENDER });
  core.applyRender();
  core.setRecipe(generate(seed));
  // Les captures cubiques et la lumière qui passe par la bouche se refont à
  // chaque rendu pendant le préchauffage (leurs pipelines se compilent de
  // façon asynchrone), puis deux fois après, comme dans la page (main.js).
  let armed = false;
  const day = makeDay({
    meta, renderer, pipes, width, height, gen,
    scene: core.scene, camera: core.camera, post: core.post,
    duration: core.duration, progress: core.progress, warmPhases: core.warmPhases,
    isReady: () => { const r = core.isReady(); if (r && !armed) { armed = true; core.recapture(Infinity); } return r; },
    renderAt: (u, { push = 0 } = {}) => core.renderAt(u, { push }),
  });
  const prepare = day.prepare.bind(day);
  // (et le ciel de chaque monde, préfiltré pendant des dessins sautés, est
  // refiltré une fois le préchauffage fini — le kit ne refiltre que
  // scene.environment, et Portal en a un par monde)
  day.prepare = async (o) => {
    const ok = await prepare(o);
    if (!ok) return ok;
    for (const t of core.envs()) if (t) t.needsPMREMUpdate = true;
    core.recapture(2);
    for (let i = 0; i < 3; i++) { day.render(day.u ?? 0); await o.yieldFn(); }
    return ok;
  };
  return day;
}

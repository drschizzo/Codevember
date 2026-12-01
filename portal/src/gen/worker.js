// Worker de génération : tout ce qui est lourd se calcule ici, hors du fil
// principal, à partir d'une spécification JSON ; les tampons sont transférés
// sans copie. Les constructeurs sont des fonctions pures, importables depuis
// Node (tests, bancs d'essai).
//
//   noise   volume de bruit périodique (matériaux)
//   tables  angle balayé par les rayons dans le col (gen/wormhole.js)
//   sky     ciel calculé d'un monde (gen/sky.js)
//   ground  relief, maillage et lumière cuite d'un monde (gen/terrain.js)
import { buildNoiseVolume } from '../../../shared/gen/noisevol.js';
import { makeThroat, buildTables } from './wormhole.js';
import { buildSky, toHalf } from './sky.js';
import { makeRelief, terrainMesh, sampleGrid, bakeMaps } from './terrain.js';
import { buildProps } from './props.js';

let progressId = 0;
const progress = (f, label) => self.postMessage({ id: progressId, progress: f, label });

function build({ spec, what }) {
  switch (what) {
    case 'noise': return buildNoiseVolume(spec.seed);
    case 'tables': {
      const T = makeThroat(spec.throat);
      const Tb = buildTables(T, { rows: spec.rows ?? 48, N: spec.N ?? 1024, onRow: (i, n) => progress((i + 1) / n) });
      return { data: Tb.data, rows: Tb.rows, N: Tb.N };
    }
    case 'sky': {
      const S = buildSky(spec);
      return { data: toHalf(S.data), W: S.W, H: S.H, sunDir: S.sunDir, sunGround: S.sunGround, Esky: S.Esky, Eground: S.Eground };
    }
    case 'ground': {
      const R = makeRelief(spec);
      progress(0.25);
      const M = terrainMesh(R, { lite: spec.lite });
      progress(0.45);
      const near = { h: sampleGrid(R.H, spec.nearN, spec.nearSize), N: spec.nearN, size: spec.nearSize };
      const far = { h: sampleGrid(R.H, spec.farN, spec.farSize), N: spec.farN, size: spec.farSize };
      progress(0.55);
      const bn = bakeMaps({ near, far }, { which: 'near', src: spec.src, srcSize: spec.srcSize, mask: R.mask });
      progress(0.85);
      const bf = bakeMaps({ near, far }, { which: 'far', src: spec.src, srcSize: spec.srcSize, skyDirs: 6 });
      const props = spec.props ? buildProps(spec.props, R, spec.seed, { lite: spec.lite, side: spec.side }) : null;
      return {
        position: M.position, normal: M.normal, index: M.index, props,
        near: { data: toHalf(bn.data), N: bn.N, size: bn.size },
        far: { data: toHalf(bf.data), N: bf.N, size: bf.size },
        h0: R.H(0, 0),
      };
    }
    default: throw new Error(`inconnu : ${what}`);
  }
}

self.onmessage = ({ data }) => {
  progressId = data.id;
  try {
    const out = build(data);
    const transfer = [];
    const walk = (o) => { if (!o) return; for (const v of Object.values(o)) { if (ArrayBuffer.isView(v)) transfer.push(v.buffer); else if (v && typeof v === 'object') walk(v); } };
    walk(out);
    self.postMessage({ id: data.id, out }, transfer);
  } catch (e) {
    self.postMessage({ id: data.id, error: `${e.message}\n${e.stack}` });
  }
};

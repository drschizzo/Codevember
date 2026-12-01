// Les mondes : un lieu de chaque côté de la bouche. Module pur (catalogue lu
// par la recette, le worker, les tests et le panneau).
//
// Direction artistique : un réalisme stylisé, celui des décors d'un long
// métrage d'animation. La lumière est physique (ciel calculé, ombres, lumière
// cuite), mais chaque monde a une heure forte et une palette composée à la
// main, comme dans un « color script » : une couleur dominante, une
// complémentaire dans les ombres, une brume en couches qui sépare les plans.
// Entre les deux côtés d'une scène, le contraste chaud / froid fait de la
// bouche le point focal de l'image.
//
// Les éclairements sont en unités de scène ; la nuit est une « nuit
// américaine » : la lune éclaire comme un soleil voilé et bleu (lightTint),
// le ciel est assombri à part (skyGain), l'étalonnage fait le reste.
//
// mist : la brume basse (hauteur d'échelle h en m, densité d par m, couleur
// ajoutée à celle du ciel) ; glow : le halo de la source dans la brume.

export const WORLDS = {
  neige: {
    label: 'Neige', ground: 'snow', props: 'firs',
    // nuit bleue, lune basse et rasante, aurores au nord ; sapins chargés de neige
    // (rel : écart d'azimut de la source au regard du plan large, en rad ;
    // petit = contre-jour, ~π/2 = de côté)
    light: 'moon', el: [0.14, 0.24], rel: [0.65, 1.2], E: 3.6, skyGain: 0.11, lightTint: [0.6, 0.8, 1.28],
    alt: 1450, turb: 0.35, g: 0.76, albedo: [0.88, 0.9, 0.96],
    haze: 1 / 2600, stars: 1, aurora: 1, mouthGlow: 0.05,
    // (envGain : la part du ciel dans l'éclairage du sol et des décors ; la nuit,
    // la lune doit dominer pour que les congères portent des ombres lisibles)
    envGain: 0.3,
    mist: { h: 1.6, d: 1 / 160, color: [0.03, 0.06, 0.12] }, glow: 0.5,
    wind: { carries: 'snow', speed: [1, 3] },
    exposure: 2.0,
    grade: { contrast: 1.1, saturation: 1.05, shadows: [0.78, 0.92, 1.22], highlights: [0.98, 1.0, 1.05] },
  },
  gypse: {
    label: 'Gypse', ground: 'dunes', props: 'yuccas',
    // fin d'après-midi : soleil chaud de côté, crêtes dorées, ombres lavande
    light: 'sun', el: [0.28, 0.42], rel: [1.15, 1.7], E: 3.2, lightTint: [1.25, 0.96, 0.66],
    alt: 1200, turb: 1.6, g: 0.8, albedo: [0.82, 0.79, 0.73],
    haze: 1 / 2200, stars: 0, mouthGlow: 0.02,
    mist: { h: 4, d: 1 / 260, color: [0.5, 0.36, 0.24] }, glow: 1.2,
    clouds: { cover: 0.22, soft: 0.12 }, // (cumulus de beau temps)
    wind: { carries: 'sand', speed: [6, 9] },
    exposure: 1.5,
    grade: { contrast: 1.12, saturation: 1.22, shadows: [0.84, 0.82, 1.14], highlights: [1.08, 1.0, 0.86] },
  },
  salar: {
    label: 'Salar', ground: 'salt', props: 'flamingos',
    // aube rose : soleil au ras de l'horizon, miroir d'eau entre les bourrelets
    // de sel, troupes de flamants ; brume rose au ras de l'eau, ombres lilas
    light: 'sun', el: [0.035, 0.08], rel: [0.35, 0.8], E: 3.2,
    alt: 3650, turb: 0.6, g: 0.78, albedo: [0.72, 0.72, 0.74],
    haze: 1 / 5000, stars: 0.2, mouthGlow: 0.06,
    mist: { h: 2.2, d: 1 / 420, color: [0.5, 0.26, 0.3] }, glow: 1.6,
    clouds: { cover: 0.32, soft: 0.3 }, // (altocumulus voilés, roses sous le soleil levant)
    wind: { carries: null, speed: [0, 0] },
    exposure: 1.5,
    grade: { contrast: 1.06, saturation: 1.22, shadows: [1.02, 0.88, 1.1], highlights: [1.1, 0.97, 0.92] },
  },
};

// [ici, là-bas] ; la première est la scène d'ouverture
export const PAIRS = [
  ['neige', 'gypse'],
  ['gypse', 'neige'],
  ['salar', 'neige'],
  ['neige', 'salar'],
  ['gypse', 'salar'],
  ['salar', 'gypse'],
];

// Le flot de matière à travers la bouche (module pur).
//
// Direction (x, z) dans laquelle les grains ressortent de la bouche d'arrivée.
// Un grain entre par le côté au vent de la bouche de départ (point n) et suit
// une géodésique presque radiale : il ressort au point n des coordonnées
// partagées, en s'éloignant du centre. Côté départ A : n = (−wx, ·, −wz) ;
// côté B : n = M·(−wx, ·, −wz). Dans les deux cas, vu de la bouche
// d'arrivée : (−wx, +wz).
export const flowDir = (R) => {
  const w = R.worlds[R.flow.from].wind.az;
  return [-Math.cos(w), Math.sin(w)];
};

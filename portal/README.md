# Portal

*ici, ailleurs.* Une sphère de trois mètres flotte au ras du sol, sur un plateau enneigé, la nuit, sous des aurores. Elle n'a ni surface ni reflet : c'est la bouche d'un trou de ver. On y voit un autre lieu, des dunes de gypse en fin d'après-midi, courbé comme dans une boule de cristal. Autour de son bord, la neige et le ciel d'ici se replient en un anneau. Le vent de là-bas pousse son sable dans la bouche. Le désert déborde ici : une langue de sable crème sort de sous la bouche et s'étale en éventail sur la neige, éclairée par le jour qui passe par le trou, et des grains la dévalent. La caméra tourne autour, s'approche, traverse le col, ressort dans les dunes, se retourne vers la bouche (qui montre maintenant la nuit) et y replonge par l'autre face. Son chemin, sur une boucle, est un huit.

![La nuit sur un plateau enneigé, des aurores vertes au-dessus de sapins chargés de neige ; une sphère flotte au ras du sol et montre des dunes de gypse sous un ciel de jour ; une langue de sable crème en déborde sur la neige, de la poudre de diamant scintille dans l’air (graine ix)](docs/capture.jpg)

Rendu physique en three.js (WebGPU, TSL). La scène est entièrement procédurale : une graine produit une scène. La démarche est dans [docs/concept.md](docs/concept.md) ; les défis techniques dans [explainer.html](explainer.html).

## Utilisation

| Touche | Action |
| --- | --- |
| N | nouvelle scène (nouvelle graine) |
| Espace | pause / lecture |
| ← / → | avancer ou reculer dans la boucle |
| H | masquer l'interface |
| F | plein écran |

Sur écran tactile : une touche met en pause, deux touches tirent une nouvelle scène, un appui long masque l'interface.

Paramètres d'URL : `?seed=…` (une scène), `#r=…` (une scène retouchée, produite par « Copier le lien »), `?ui=0` (sans panneau), `?mobile=1` / `?mobile=0` (version mobile imposée / interdite), `?handheld=0` (sans la caméra tenue), `?debug` (outils dans `window.portal` : `shot(phase)`, `send(nom)`, `film(u0, u1, n)`, `meter()`, `bench(phase, n)`, `seam()` ; `core.lens.U.debug` vaut 1 pour colorer chaque pixel de la bouche selon son monde de sortie, 2 pour montrer les pixels repris de l'image tramée).

Le panneau règle la paire de mondes et la famille du col (nouvelle scène de la même graine), la durée de la boucle, la forme du col (ρ, a, W), le champ de la caméra, l'exposition de chaque monde, puis le rendu. L'export produit une boucle MP4 (H.264) rendue image par image, éventuellement accumulée, et une image PNG.

## Principe : un trou dans l'espace

**La liberté** (la seule chose impossible du film) : une bouche de trou de ver, immobile au-dessus du sol. Tout le reste suit la relativité générale et la physique ordinaire : l'image courbée par les géodésiques de la lumière, le jour d'un monde qui éclaire le sol de l'autre, le vent et le sable qui traversent.

### La forme du col

Métrique de Morris et Thorne, statique et à symétrie sphérique : ds² = −dt² + dℓ² + r(ℓ)²dΩ². ℓ est la distance propre le long du col (positive du côté d'ici, A ; négative du côté de là-bas, B) et r(ℓ) le rayon des sphères. Le profil (`src/gen/wormhole.js`) :

| Zone | Profil |
| --- | --- |
| \|ℓ\| ≤ a | r = ρ : un col cylindrique de longueur 2a |
| a ≤ \|ℓ\| ≤ a + W | r′ = S((\|ℓ\| − a)/W), S quintique de 0 à 1 (r″ continue) |
| \|ℓ\| ≥ a + W | r′ = 1 : l'espace est exactement plat |

Le trou de ver d'*Interstellar* (James, von Tunzelmann, Franklin, Thorne, 2015) a une queue en arctangente qui courbe la lumière jusqu'à l'infini. Celui-ci rejoint l'espace plat à la distance finie ℓs = a + W, au rayon Rs = ρ + W/2. Hors de la sphère de rayon Rs, chaque monde se dessine par le rendu ordinaire, sans erreur, et le bord de la bouche est invisible : un rayon qui la frôle n'est pas dévié.

### La lumière

Un rayon reste dans le plan qui contient le centre et sa direction. Avec b, son paramètre d'impact (conservé) :

dℓ/dt = p, dφ/dt = b/r², dp/dt = b²r′/r³, avec p² + b²/r² = 1.

En allant vers le col, b < ρ traverse et b > ρ rebrousse chemin où r = b : le destin d'un rayon est analytique. Seul l'angle balayé Δφ demande un calcul. Il est intégré au chargement (Dormand-Prince 5(4)) et rangé dans une table de 48 lignes (la position ℓ de la caméra, pour la traversée) sur 1 024 colonnes (b, dans des coordonnées qui défont les deux singularités : en √ au rasant, en logarithme au cercle critique). Le shader en déduit le point et la direction de sortie sur la sphère de rayon Rs, du côté de sortie.

Les deux bouches sont identifiées par la réflexion M = diag(1, 1, −1) : un voyageur qui entre par le nord de A ressort par le sud de B, à l'endroit (avec l'identité, il ressortirait retourné en miroir ; le test du « F » le vérifie).

### La boucle

La caméra est décrite dans les coordonnées de la bouche, (ℓ, n), où n est une direction sur la sphère unité : sa position est r(ℓ)·n côté A, M·(r(\|ℓ\|)·n) côté B. Le chemin (`src/gen/path.js`) est un huit : dans chaque monde, une jambe droite qui sort radialement de la bouche, un grand virage à courbure en fenêtre de Tukey (le cap tourne de π + 2γ), une jambe droite qui y rentre ; dans le col, deux traversées radiales (des géodésiques, b = 0) le long de deux directions n₁ et n₂ à ±γ de l'axe. La moitié de chaque lobe est construite puis reflétée par rapport à l'axe, ce qui le ferme exactement ; le tout est échantillonné à pas d'arc constant et parcouru par une phase périodique, avec deux respirations K₇ (la caméra ralentit pendant qu'elle se retourne vers la bouche). Les mondes sont immobiles ; les grains et les aurores sont des fonctions périodiques de la phase. **La boucle est parfaite par construction.**

| u | Temps |
| --- | --- |
| autour de 0 | ici, plan large : la bouche, l'autre monde dedans, l'anneau d'ici, la langue de l'autre monde qui déborde et la lumière sous elle |
| ~0,25 | la traversée : l'autre monde se redresse, ici se resserre en anneau derrière |
| ~0,5 | là-bas, plan large : la bouche montre ici ; le vent y pousse le sable |
| ~0,72 | la traversée du retour, par l'autre face |

## Génération (`src/gen/`, dans des Web Workers)

| Calcul | Module | Méthode |
| --- | --- | --- |
| Tables du col | `wormhole.js` | équation des rayons intégrée, 48 × 1 024 angles balayés, ~1,5 s |
| Ciel | `sky.js` | atmosphère de Hillaire (2020) : Rayleigh, Mie (Cornette-Shanks), ozone, diffusion multiple par la table Ψ_ms ; carte équirectangulaire 512 × 256 vue depuis l'altitude du lieu (1 200 à 3 650 m) |
| Dunes | `dunes.js` | modèle à plaques de Werner (1995) : transport sous le vent par sauts de 5 cellules, dépôt (0,6 sur sable, 0,4 sur sol nu, toujours à l'abri d'une crête sous 15°), éboulement au-delà de deux plaques d'écart (~33°) ; grille périodique 176², 380 passes |
| Relief et maillage | `terrain.js` | relief H(x, z) propre au sol, maillage polaire de 500 000 sommets (anneaux de 8 cm jusqu'à 22 m, puis +3,5 % par anneau jusqu'à 4,2 km, courbure de la Terre) |
| Lumière cuite | `terrain.js` | visibilité de la source (marche vers le soleil, pénombre du disque) et du ciel (huit horizons), sur une grille proche (64 m, 512²) et une lointaine (8,4 km, 512²) |
| Décors | `props.js` | sapins à étages en jupe enneigés, yuccas (boule de 150 feuilles, jupe sèche, hampe florale), flamants des Andes (corps en œuf, rémiges noires, cou en S, bec coudé noir au bout, trois attitudes : debout, sur une patte, en train de filtrer l'eau) en troupes, touffes d'herbe sèche (givrées sur la neige, dorées sur le gypse) ; placés sur H, hors du trajet de la caméra ; éclairés aussi par le rebond du sol blanc |
| La langue qui déborde | `terrain.js` | cône de déjection dont le sommet touche le bas de la sphère (le sable vu dans la bouche continue celui du dehors), étalé en éventail dans la direction où les grains ressortent, puis un voile strié par le vent ; ajouté à H (le maillage, la lumière cuite et la matière le voient) |

## Les mondes (`src/worlds.js`)

Réalisme stylisé : la lumière est physique, mais chaque monde a une heure forte et une palette composée comme un « color script » de film d'animation.

| Monde | Sol | Lumière | Décor | Le vent emporte |
| --- | --- | --- | --- | --- |
| **Neige** | plateau, congères en vagues (15 à 25 cm, portées par le maillage : leurs ombres de lune, longues et douces, dessinent la nuit), coussins, paillettes denses qui scintillent quand la caméra bouge, lumière diffusée dans la neige | lune basse, de côté, bleue (« nuit américaine »), aurores, Voie lactée | bosquets de sapins, herbes givrées | de la neige |
| **Gypse** | dunes de Werner, rides de vent dissymétriques par plages (rien sur les faces d'avalanche), crêtes des rides plus claires, sable crème à pêche, éclats de sélénite | soleil de fin d'après-midi, de côté, crêtes dorées, ombres lavande, cumulus de beau temps | yuccas, touffes d'herbe dorée | du sable |
| **Salar** | croûte en polygones irréguliers (cellules gauchies de 1 à 2 m) bordés de bourrelets de sel blanc et grenu ; plages sèches pailletées et plages sous 1 cm d'eau qui font miroir (ciel, nuages, flamants) | aube rose, soleil au ras de l'horizon, altocumulus roses, brume rose au ras de l'eau | troupes de flamants roses | rien |

Six paires, composées à la main (les deux côtés contrastent toujours en valeur). Trois familles de col :

| Famille | ρ | a | W | À l'image |
| --- | --- | --- | --- | --- |
| **Passage franc** | 1,20–1,32 m | 0 | 0,25–0,40 m | l'ailleurs remplit la bouche, cerclé d'un anneau fin ; traversée brève |
| **Tunnel** | 0,78–0,88 m | 0,9–1,5 m | 1,1–1,3 m | ici et l'ailleurs en anneaux alternés ; traversée en couloir |
| **Œil** | 0,26–0,34 m | 0 | 2,3–2,6 m | un grand fisheye d'ici, une pupille d'ailleurs |

## La bouche à l'image (`src/scene/lens.js`)

La bouche est une passe de la chaîne d'image, après l'anticrénelage temporel (une variante locale de `shared/render/post.js` y ajoute une seule option, `lens`). Pour chaque pixel dont le rayon entre dans la sphère et que rien ne cache : la sortie (table), puis la couleur de ce que voit le rayon dans le monde de sortie, par trois sources, de la plus exacte à la plus générale :

1. **l'image tramée elle-même**, quand le rayon ressort dans le monde courant et que le point qu'il touche est visible à l'écran (critère d'angle : le point tramé est sur le rayon de sortie à 0,7° près). Au bord de la bouche, où la déviation s'annule, c'est le pixel lui-même : aucun cercle ne se voit ;
2. **la fenêtre** : quand la bouche remplit l'écran (traversée, approche), l'autre monde est rendu à chaque image, en 1 536², depuis le point de sortie du rayon central, avec une ouverture qui couvre les coins de l'écran ;
3. **les captures cubiques** de chaque monde (couleur avec mips, distance au centre de la bouche), prises au chargement depuis le centre de la bouche ; une marche le long du rayon de sortie (22 pas géométriques, 14 dichotomies) corrige la parallaxe. Le niveau de mip suit la variation de la direction de sortie d'un pixel à l'autre, ce qui efface les anneaux plus fins que le pixel.

**Les raccords.** Rien ne doit changer d'un coup quand une source en remplace une autre :

- la fenêtre remplace le cube en fondu enchaîné, pendant que le rayon apparent de la bouche passe de 0,17 à 0,34 rad (3 à 4 s d'approche) ;
- ce qui bouge (poudre de diamant, poussières, grains) n'entre pas dans les cubes, capturés une seule fois : il y resterait figé. Ces particules ne se voient pas non plus à travers la bouche, où la reprojection les disperserait : elles montent en fondu sur les quatre premiers mètres après la sortie du col, et s'effacent de même avant d'y entrer ;
- les paillettes du sol font au moins 0,8 pixel, dans la fenêtre comme à l'écran : plus petites, l'anticrénelage temporel les effacerait en vue directe, et la neige cesserait de scintiller au moment où l'on sort du col.

Le salar reflète la bouche : le rayon réfléchi par l'eau suit la même géodésique. Il reflète aussi les nuages (calculés dans la direction du reflet) et les flamants (réflexions en espace écran, portées à 30 m).

## Ce qui traverse (`src/scene/photons.js`, `src/scene/stream.js`)

- **La lumière** : un million de photons par source, en faisceau parallèle sur la bouche, suivent leur géodésique et tombent sur le sol du monde où ils ressortent ; ils s'additionnent dans une carte d'éclairement de 32 m de côté (Jensen 1996). Le faisceau dévié sans traverser dessine un anneau de lumière autour de l'ombre de la bouche ; celui qui traverse, une tache du jour de l'autre monde. S'y ajoute le ciel de l'autre monde vu à travers la bouche, rassemblé pour chaque texel du sol sur 64 directions de la calotte qu'elle occupe.
- **La matière** : des grains en saltation (bonds de 0,5 à 1,2 m, de quelques centimètres à 30 cm de haut) traversent le champ. Dans le monde du vent, un ruisseau de grains au ras du sol converge vers la bouche : l'air qui traverse le trou les aspire, ils montent vers le bas de la sphère et y entrent. De l'autre côté, ils ressortent sous la sphère, au sommet de la langue de sable (du côté où une géodésique presque radiale les ramène, `src/flow.js`), et la dévalent en sautillant, de plus en plus lentement. Chaque grain est une traînée de la longueur parcourue en 1/30 s (le flou d'une vraie prise de vue), plus claire à contre-jour.

## L'air et la lumière de la bouche (`src/scene/motes.js`, `src/scene/lens.js`)

- **Ce qui flotte** : chaque monde a ses particules en suspension, celles qu'une lumière rasante révèle. La nuit, de la poudre de diamant (des cristaux de glace qui dérivent, tombent lentement et scintillent quand une face renvoie la lune, plus vifs près de la bouche, éclairés par le jour qui en sort). Dans le gypse, des poussières dorées à contre-jour. Dans le salar, quelques grains de sel. Elles traversent leur boîte de 30 m un nombre entier de fois par boucle ; leurs scintillements sont à fréquences entières. Elles n'apparaissent qu'à quelques mètres du col (voir « Les raccords »).
- **La lueur** : la lumière de l'autre monde, diffusée par l'air autour de la bouche, décroît avec la distance du rayon de vue au bord de la sphère (forte la nuit, presque nulle à midi).

## Scène

- **Ciel** : dôme qui lit la carte du ciel, disque du soleil (assombrissement centre-bord) ou de la lune (ses mers), étoiles en trois grilles de cellules, Voie lactée, aurores (draperies sur une surface à ~100 km, pied vert, sommet violet, plis périodiques), nuages (une couche à ~3 km, bruit fractal seuillé par la couverture du monde, éclairés par la source avec leur ombre propre et un liseré à contre-jour, immobiles).
- **Air** : perspective aérienne (la couleur du ciel près de l'horizon en proportion de l'air traversé), brume basse en couche de hauteur d'échelle propre au monde, halo de la source (Henyey-Greenstein, g = 0,8).
- **Lumière** : une source par monde (calque propre, carte d'ombre statique de 4 096² sur ±45 m pour la bouche et les décors), environnement préfiltré du ciel calculé, lumière cuite du relief, éclairement venu par la bouche.
- **Exposition** : propre à chaque monde, et qui glisse de l'une à l'autre selon la position dans le col (un diaphragme qui suit) ; étalonnage par monde.
- **Caméra** : le huit, plus la caméra tenue commune (`shared/scene/handheld.js`, niveau 1), coupée dans le col.

## Tests

```bash
node --test 'portal/test/*.test.mjs'
```

- `wormhole.test.mjs` : profil continu et plat au-delà de ℓs ; accord de l'équation des rayons et de la quadrature à 2·10⁻⁵ près ; destin des rayons (traverse sous ρ, rebrousse au-dessus, aucune déviation au rasant) ; tables relues à 0,05 rad près hors des anneaux plus fins que le pixel ; direction de sortie à l'angle d'entrée ; rayon des bouches des trois familles.
- `path.test.mjs` : huit fermé ; deux traversées radiales ; vitesse et rotation de la caméra bornées (< 25°/s, mesurées à 120 i/s) ; jamais sous 1,2 m.
- `props.test.mjs` : aucun décor sous le sol au-delà de 12 cm (pieds des flamants, souches des herbes ; 45 cm pour le tronc et les branches basses d'un sapin, qui reposent dans la neige), aucun à moins de 5,5 m de la bouche.
- `recipe.test.mjs` : déterminisme, JSON pur, toutes les paires et familles tirées sur 400 graines, contraste entre les deux côtés, garde au sol de la bouche (10 à 30 cm), flot de matière cohérent, caméra au-dessus de la langue qui déborde.

## Performances

Mesuré en 1 920 × 1 080 (qualité Haute, GPU de portable, graine a1, neige → gypse) : 16,0 ms au plan large d'ici, 15,6 ms là-bas, 17,4 ms dans le col. Le salar est le plus coûteux (18 à 22 ms) : sa croûte, son miroir et les nuages qu'il reflète sont calculés au pixel. Les nuages ne sont calculés que dans les mondes qui en ont (une variante du dôme sans eux). Chargement : 6 s environ (les deux mondes en parallèle dans les workers ; captures, photons et rassemblement du ciel sous l'écran de chargement).

## Version mobile

Chaîne d'image allégée (sans pré-passe, GTAO, SSR ni TRAA), sol en 512 segments, décors au niveau de détail grossier, captures en 512, fenêtre en 768, photons 512². Mesuré à 4,8 ms en 1 280 × 720 sur le même GPU (7,1 ms dans le salar). Différences visibles : pas d'occlusion ambiante, cube moins fin dans la bouche quand elle est petite.

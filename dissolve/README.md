# Dissolve

*cette page, sous l'eau.* Le jour 30 n'a pas de scène à lui : c'est la page d'accueil qui se dissout. On appuie sur la carte du jour 30, puis on verse de l'eau sur la page en gardant le doigt ou le bouton enfoncé. Les gouttes grossissent le texte qu'elles recouvrent, se rejoignent et suivent le doigt. Sous l'eau, les lettres se décollent, se tordent en filets puis se défont en fumée ; les vignettes se défont en marbrures de couleur. Quand on lâche, l'eau sèche, chaque nuage d'encre revient à l'endroit d'où il est parti et la page se reforme, puis elle redevient une page ordinaire.

![Une goutte sur le haut de la page d'accueil : les lignes du paragraphe tordues en filets et défaites en fumée, la fin du titre dissoute](docs/capture.jpg)

La page reste une vraie page pendant tout ce temps : les liens, le survol des cartes, le défilement et l'accessibilité continuent de fonctionner. Elle est peinte dans un canvas grâce à HTML-in-Canvas, puis vue à travers une simulation de gouttes en WebGPU. Les défis techniques sont dans [explainer.html](explainer.html).

## Utilisation

| Geste | Effet |
| --- | --- |
| appui sur la carte du jour 30 | la page passe dans le canvas, une première goutte tombe sur la carte |
| appui prolongé, glisser | verse de l'eau ; le débit augmente tant qu'on tient |
| molette, barre de défilement | la page défile, l'eau reste collée à la page (elle survit hors de l'écran sur une hauteur et demie de fenêtre) |
| curseur « Goutte » (panneau en bas à droite) | largeur du bec, de 0,5 à 3 fois la largeur de départ ; le débit suit la surface ; le réglage est gardé par le navigateur |
| « Quitter » ou Échap | l'eau sèche et la page se reforme en accéléré, puis redevient une page ordinaire |

Sans contact pendant 2,5 s, la page sèche d'elle-même. Quand il ne reste ni eau ni encre déplacée et qu'aucun geste n'a eu lieu depuis 3 s, le contenu revient dans la page ordinaire, au même défilement.

## Navigateurs

Il faut HTML-in-Canvas (`<canvas content="drawable">`, `GPUQueue.drawElementImageToTexture`) et WebGPU : Chrome 157 ou plus récent, sur ordinateur et sur Android. Ailleurs, la page d'accueil reste telle quelle et la carte du jour 30 mène à cette documentation.

## Fichiers

| Fichier | Rôle |
| --- | --- |
| `dissolve.js` | la bascule de la page dans le canvas, la session (gestes, défilement, retour), le pilotage des passes GPU |
| `sim.wgsl.js` | la simulation (forme des gouttes, ligne de contact, écoulement, encre, caustique) et le rendu, en WGSL |
| `explainer.html` | les défis techniques |

Le module n'est chargé par `index.html` que si le navigateur a l'API ; le GPU est préparé pendant un moment d'inactivité, pour que le premier appui soit immédiat.

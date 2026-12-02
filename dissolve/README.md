# Dissolve

*cette page, dans l'eau.* Le jour 30 n'a pas de scène à lui : c'est la page d'accueil qui se dissout. On appuie sur la carte du jour 30, puis on promène le doigt ou la souris, bouton enfoncé, sur la page. La page devient la paroi du fond d'un bassin : sous le doigt, l'encre des lettres et des vignettes se décolle et tombe dans l'eau. Elle est plus lourde que l'eau, alors elle coule en panaches, s'enroule en champignons et en volutes, arrache au passage les lettres qu'elle frôle et s'amasse au fond. Quand on lâche, l'eau s'évapore : la fumée s'amincit et les lettres recristallisent sur place, le long de leurs traits, depuis les fragments restés sur la page ; la page se recompose, puis redevient une page ordinaire.

![Le titre, le paragraphe et les liens dissous : l'encre claire et l'or des pastilles tombent en voiles devant la page trouée](docs/capture.jpg)

La page reste une vraie page pendant tout ce temps : les liens, le survol des cartes, le défilement et l'accessibilité continuent de fonctionner. Elle est peinte dans un canvas grâce à HTML-in-Canvas, puis vue à travers une simulation de fluide en WebGPU. Les défis techniques sont dans [explainer.html](explainer.html).

## Utilisation

| Geste | Effet |
| --- | --- |
| appui sur la carte du jour 30 | la page passe dans le canvas ; l'encre de la carte se décolle aussitôt |
| appui prolongé, glisser | l'encre se décolle sous le doigt, sur un rayon qui grandit tant qu'on tient ; le doigt entraîne l'eau dans sa direction, à sa vitesse : un geste rapide étire la fumée en sillage plus qu'il ne dissout |
| molette, barre de défilement | l'eau et la fumée défilent avec la page (elles survivent trois quarts d'écran au-dessus et au-dessous) |
| curseur « Largeur » (panneau en bas à droite) | rayon du doigt, de 0,5 à 3 fois la largeur de départ ; le réglage est gardé par le navigateur |
| « Quitter » ou Échap | l'évaporation commence tout de suite, trois fois plus vite, puis la page redevient une page ordinaire |

Sans contact pendant 2,2 s, l'eau s'évapore d'elle-même, en trois secondes environ ; un contact l'interrompt. Quand tout est rentré et qu'aucun geste n'a eu lieu depuis 3 s, le contenu revient dans la page ordinaire, au même défilement.

## Navigateurs

Il faut HTML-in-Canvas (`<canvas content="drawable">`, `GPUQueue.drawElementImageToTexture`) et WebGPU : Chrome 157 ou plus récent, sur ordinateur et sur Android. Ailleurs, la page d'accueil reste telle quelle et la carte du jour 30 mène à cette documentation.

## Fichiers

| Fichier | Rôle |
| --- | --- |
| `dissolve.js` | la bascule de la page dans le canvas, la session (gestes, défilement, retour), le pilotage des passes GPU |
| `ink.wgsl.js` | la simulation (arrachement de l'encre, teinture, eau, recristallisation) et le rendu, en WGSL |
| `explainer.html` | les défis techniques |

Le module n'est chargé par `index.html` que si le navigateur a l'API ; le GPU est préparé pendant un moment d'inactivité, pour que le premier appui soit immédiat.

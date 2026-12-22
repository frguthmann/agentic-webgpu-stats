# La boucle en chiffres

La page qui suit une boucle d'agents IA en train d'écrire un moteur WebGPU : <https://frguthmann.github.io/boucle-en-chiffres/>

- `site/index.html` : la page.
- `site/loop.json` : les chiffres. `.github/workflows/numbers.yml` les recalcule toutes les heures avec le script
  `scripts/loop-stats.mjs` du moteur, dont le dépôt est privé.
- `site/changes.json` : les changements faits à la boucle, écrits à la main.
- `alarm.sh` : ouvre une issue quand la boucle n'a rien écrit depuis 90 minutes, et la ferme quand elle repart.
- `stopped.txt` : l'heure du dernier arrêt voulu de la boucle. L'alarme ne dit rien du silence qui le suit.

Le secret `ENGINE_READ_TOKEN` donne un accès en lecture au dépôt du moteur (contenu et pull requests).

Chaque mise à jour lance la suivante. L'environnement `hourly` du dépôt la fait attendre 60 minutes (réglage « Wait timer »).

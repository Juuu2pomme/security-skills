# 0002. Deux écarts voulus à la procédure de Cloudflare : la seconde vérification et l'emplacement de nos tests

- **Statut** : acceptée
- **Date** : 16/12/2026

## Contexte

`/security:full` suit la procédure de Cloudflare (`upstream/cloudflare/skills/security-audit/UNIT-REVIEW.md`) et lance ses scripts. La règle de `UPSTREAM.md` veut qu'un fichier amont ne change que pour poser un point d'accroche, listé et marqué. Deux de nos choix s'écartent pourtant de ce que Cloudflare prévoit, sans aucun point d'accroche dans ses fichiers. Cette note les consigne pour qu'une relecture ne les prenne pas pour des oublis.

## Décision 1 : notre seconde vérification remplace celle de Cloudflare, sans point d'accroche

Cloudflare revérifie chaque faille par un vérificateur à lui : la fusion d'une étape reçoit `--check-packets <dossier> --check-severity low`, un agent reçoit 10 failles par prompt, puis la fusion relue avec `--verdicts`.

Chez nous, après la fusion de chaque étape, `plugins/security/skills/full/scripts/second-check.cjs` écrit les prompts à la place de `--check-packets` :

- chaque faille moyenne ou plus grave part chez un nouvel agent avec notre méthode de vérification (brique `element-security:verify-finding`), 5 par prompt, avec son fait de déploiement et les chaînes que l'agent voit ;
- chaque faille basse garde le vérificateur de Cloudflare, 10 par prompt.

`second-check.cjs accept` traduit les réponses dans le format des verdicts de Cloudflare, et la fusion de Cloudflare les lit par `--verdicts` comme les siens. Le texte de `plugins/security/skills/full/SKILL.md` (section `Second check`) dit au pilote où placer cette étape.

Aucun fichier de Cloudflare ne change pour cela : la fusion lit déjà des verdicts venus d'ailleurs. Mais ses scripts continuent d'annoncer leur propre seconde vérification par des lignes `next:` (`merge-units: next: the second check ...`, `cross-unit: next: the second check ...`). Le pilote doit les ignorer : `full/SKILL.md` le dit à l'étape 4, à côté de la règle générale sur les lignes `next:`.

Options écartées :

- **Un point d'accroche dans `merge-units.cjs` et `cross-unit.cjs`** pour qu'ils écrivent nos prompts : deux gros fichiers amont modifiés de plus, donc plus de conflits à chaque fusion hebdomadaire, pour un gain nul puisque l'entrée `--verdicts` suffit.
- **Faire taire les lignes `next:`** : même coût, et elles restent justes pour qui suit la procédure de Cloudflare seule.

## Décision 2 : nos tests vivent dans `tests/`, hors de la suite de Cloudflare

Nos ajouts au dossier du skill de Cloudflare (`security-skills/rubrics.cjs` et les points d'accroche listés dans `UPSTREAM.md`) et nos scripts de `/security:full` sont testés par `tests/*.test.cjs` et `tests/test_*.py`, à la racine du dépôt. Ces tests lancent les scripts de Cloudflare par leur ligne de commande, au travers du lien `plugins/security/skills/full/.cloudflare`, comme `/security:full` les lance.

La suite de Cloudflare (`upstream/cloudflare/skills/security-audit/**/*.test.cjs`) reste telle quelle : la CI la lance avec les mêmes commandes que son propre workflow (`.github/workflows/ci.yml`, tâche `Cloudflare tests`), pour vérifier que nos points d'accroche ne cassent rien chez eux.

Option écartée : **ajouter nos cas aux fichiers de test de Cloudflare**. Chaque fichier touché deviendrait un fichier amont modifié de plus, sans être un point d'accroche, et chaque mise à jour de leurs tests entrerait en conflit avec nos ajouts.

## Conséquences

- Une relecture qui compare `/security:full` à `UNIT-REVIEW.md` trouve un écart à la seconde vérification : il est voulu, et il est ici.
- Si Cloudflare change le format de ses verdicts, la fusion refusera les nôtres : les tests de `tests/second-check.test.cjs` et `tests/fake-audit.cjs`, qui passent par la fusion de Cloudflare, échouent alors dans la CI de la mise à jour amont, qui reste en PR.
- Un changement de la suite de Cloudflare n'est jamais un conflit pour nous.

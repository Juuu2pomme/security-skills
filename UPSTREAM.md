# Upstream

Ce dépôt est un fork de deux sources. La branche `upstream` en garde des copies brutes, octet pour octet, licences comprises, sans leur dossier `.git`. `main` reçoit leurs mises à jour par fusion de cette branche, jamais par copie.

## Sources

| Dossier | Dépôt | Licence | Commit de base |
|---|---|---|---|
| `upstream/cloudflare/` | [cloudflare/security-audit-skill](https://github.com/cloudflare/security-audit-skill) | MIT (`upstream/cloudflare/LICENSE`) | `0f8d276b99c3d6ad50bd37c919d8ee76f92c5ba9` (16/12/2026) |
| `upstream/vibe-security/` | [raroque/vibe-security-skill](https://github.com/raroque/vibe-security-skill) | MIT (`upstream/vibe-security/LICENSE`) | `850938f20f6915e7c3688d85c0a838f7909c87bb` (15/03/2026) |

Chaque dossier contient l'arbre du commit de base tel quel : `git rev-parse upstream:upstream/cloudflare` donne le même arbre que le commit de base de Cloudflare dans son propre dépôt.

## Méthodes reprises sans suivi

Ces sources ont inspiré une méthode, réécrite dans nos mots. Aucun texte n'en est copié et elles ne sont pas suivies par la branche `upstream`.

| Méthode | Source | Licence | Commit lu | Où |
|---|---|---|---|---|
| Vérification d'une faille (`fp-check`) : reformulation, suivi de la donnée, avocat du diable, deux voies, chaînes en lot | [trailofbits/skills](https://github.com/trailofbits/skills), plugin `fp-check` | CC BY-SA 4.0 | `c8b882174a4a67ef0ff56ea9eb1f02fd62e764e5` (10/12/2026) | `plugins/element-security/skills/verify-finding/` |

## Règle

On modifie le moins possible les fichiers amont. Nos ajouts vivent dans nos propres fichiers, hors de `upstream/`. Un fichier amont ne change que pour poser un point d'accroche, et chaque fichier modifié figure dans la liste ci-dessous.

`scripts/check_structure.py`, lancé par la CI, échoue si un fichier sous `upstream/` diffère de la branche `upstream` (modifié, ajouté ou supprimé) sans figurer dans cette liste.

## Mise à jour automatique

Chaque lundi à 6 h UTC, et à la main depuis l'onglet Actions, `.github/workflows/upstream-update.yml` :

1. récupère la branche par défaut des deux sources et prépare le nouveau miroir sur la branche `upstream-next` ;
2. tente la fusion dans `main`, met à jour les commits de base du tableau ci-dessus et pousse le résultat sur la branche `upstream-update` ;
3. fait tourner la CI sur ce résultat ;
4. décide avec `scripts/upstream_update.py`, dont l'en-tête liste ce qui bloque.

Si la décision est « fusionner », `main` avance sur `upstream-update`, `upstream` sur `upstream-next`, et l'étiquette `upstream-<AAAA-MM-JJ>` marque le commit de fusion, qui porte aussi les nouveaux commits de base. Sinon, une PR de `upstream-update` vers `main` reste ouverte avec les raisons. Après sa fusion à la main, l'exécution suivante avance `upstream` sur `upstream-next`.

Pour annuler une fusion automatique : `git revert -m 1 upstream-<date>` sur `main`, puis remettre le miroir d'avant avec `git push --force origin upstream-<date>^2^:upstream` et supprimer `upstream-next`. Tant que l'amont n'a pas changé, l'exécution suivante repropose la même mise à jour : désactiver l'Action en attendant.

Un message Telegram part après chaque fusion, blocage ou échec, si les secrets `TELEGRAM_BOT_TOKEN` et `TELEGRAM_CHAT_ID` existent (`TELEGRAM_THREAD_ID` en plus pour un fil de groupe). Sans eux, l'Action tourne et n'envoie rien.

## Points d'accroche

Une ligne de liste par fichier amont modifié : le chemin entre accents graves, depuis la racine du dépôt, puis deux-points et ce que nous changeons, avec la raison. Par exemple, pour un fichier de Cloudflare, la ligne commence par un tiret suivi de `` `upstream/cloudflare/skills/security-audit/<fichier>` : ``. Seules les lignes de liste de cette section comptent.

Aucun pour l'instant.

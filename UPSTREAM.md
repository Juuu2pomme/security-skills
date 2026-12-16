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

## Points d'accroche

Une ligne de liste par fichier amont modifié : le chemin entre accents graves, depuis la racine du dépôt, puis deux-points et ce que nous changeons, avec la raison. Par exemple, pour un fichier de Cloudflare, la ligne commence par un tiret suivi de `` `upstream/cloudflare/skills/security-audit/<fichier>` : ``. Seules les lignes de liste de cette section comptent.

Aucun pour l'instant.

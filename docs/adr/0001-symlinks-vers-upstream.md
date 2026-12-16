# 0001. Les skills atteignent les fichiers amont par des liens symboliques

- **Statut** : acceptée
- **Date** : 16/12/2026

## Contexte

Les fichiers de Cloudflare et de vibe-security vivent sous `upstream/`, à la racine du dépôt, pour que la branche miroir `upstream` les mette à jour par simple fusion (voir `UPSTREAM.md`). Nos skills vivent dans `plugins/security/` et `plugins/element-security/`.

Or un plugin installé ne voit que son propre dossier :

- Claude Code recopie chaque plugin d'un marketplace dans son cache (`~/.claude/plugins/cache/<marketplace>/<plugin>/<version>/`) et le charge depuis cette copie. Un chemin qui remonte hors du plugin, comme `../../upstream/`, ne mène à rien.
- `npx skills add` (Codex et les autres outils) ne recopie que le dossier de chaque skill.

Les deux outils traitent pourtant les liens symboliques de la même façon : un lien placé dans le plugin, ou dans le dossier d'un skill, dont la cible reste dans le dépôt est remplacé à l'installation par le contenu de sa cible. Un lien qui sort du dépôt est ignoré. Sources : documentation de Claude Code, « Share files within a marketplace with symlinks » (`plugins/host-marketplace`) et « Find plugins on disk » (`plugins/loading`) ; code de `vercel-labs/skills` (`src/agents/installer.ts`, `src/skills/hash.ts`).

## Décision

Un skill atteint un fichier amont par un **lien symbolique relatif placé dans son propre dossier**, qui pointe dans `upstream/`. Exemple : `plugins/element-security/skills/checklist/vibe-security` pointe vers `../../../../upstream/vibe-security/vibe-security/references`, et la checklist cite ses fiches par `vibe-security/<fiche>.md`.

On lie le plus petit dossier utile (ici les fiches, pas le skill vibe-security entier, pour ne pas exposer son `SKILL.md` comme un second skill).

Quand le dossier utile contient malgré tout un `SKILL.md`, le lien porte un nom caché. C'est le cas de `/security:full`, qui a besoin du dossier entier du skill de Cloudflare : `plugins/security/skills/full/.cloudflare`. Une fois installé par `npx skills`, le dossier d'un skill est copié avec le contenu de ses liens, et Codex le parcourt récursivement (6 niveaux) : un `SKILL.md` sous `full/cloudflare/` y deviendrait un sixième skill, `security-audit`, vérifié sur une installation depuis GitHub. Codex écarte les dossiers cachés (`codex-rs/ext/skills/src/loader/discovery.rs`) ; `npx skills` et Claude Code les copient (vérifié dans le cache d'un plugin installé).

`scripts/check_structure.py` vérifie que chaque lien sous `plugins/` est relatif, reste dans le dépôt et mène à un fichier ou dossier existant, et que chaque lien Markdown relatif des plugins mène à un fichier, au travers de ces liens compris. Une fusion amont qui renomme une fiche fait donc échouer la CI au lieu de casser un skill en silence. Il vérifie aussi qu'aucun `SKILL.md` n'est visible sous le dossier d'un skill hors des dossiers cachés, et que `npx skills` trouverait exactement les skills des deux plugins.

## Options écartées

- **Copier les fichiers amont dans les plugins** : deux copies à tenir synchronisées, et la fusion automatique de `upstream` ne mettrait plus les skills à jour.
- **Déplacer le miroir dans un plugin** (`plugins/element-security/upstream/...`) : la branche miroir n'aurait plus des dossiers bruts à la racine, et chaque skill de l'autre plugin aurait encore besoin d'un lien.
- **Un seul plugin dont la source est la racine du dépôt** : tout le dépôt, `bench/` de Cloudflare compris, serait recopié dans le cache, et le `SKILL.md` de Cloudflare et celui de vibe-security deviendraient des skills visibles. On perdrait aussi la séparation entre commandes et briques masquées.

## Conséquences

- Sous Windows, git ne crée de vrais liens symboliques qu'avec `core.symlinks` et le mode développeur ; sans eux, un clone a des fichiers texte à la place, peut-être aussi le clone que fait l'outil d'installation. Ce cas n'est pas vérifié.
- Un marketplace ajouté depuis un dossier local charge les plugins sur place : les liens se résolvent directement.
- `npx skills add <dossier local>` ne copie pas les liens qui sortent du dossier du skill : seule une source clonée (GitHub) prend la racine du dépôt comme limite. Une installation de test depuis un dossier local arrive donc sans les fichiers amont.
- Les scripts de Cloudflare préviennent quand leur dossier est atteint par un lien symbolique, et sa procédure demande alors d'en faire une copie (`cp -rL`) avant l'audit. Les skills qui lancent ces scripts en tiennent compte.

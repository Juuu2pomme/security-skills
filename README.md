# security-skills

Skills d'audit de sécurité pour Claude Code et Codex, par Node Studio. Ils lisent le code de votre dépôt, trouvent les failles, vérifient qu'elles sont réelles et écrivent un rapport en français, hors du dépôt.

Trois commandes :

| Commande | Ce qu'elle fait | Durée |
|---|---|---|
| `/security:quick` | Audit express par un seul agent qui voit tout le dépôt. Lance l'audit des dépendances de votre stack (`npm audit`, `pip-audit`...), gitleaks et Semgrep s'ils sont installés, puis revérifie en version légère les failles critiques et hautes. | environ 5 minutes |
| `/security:full` | Audit complet. Une carte du dépôt, puis l'audit de base de Cloudflare : un agent par bloc de fichiers, une passe transverse, le scan des dépendances. Chaque faille moyenne ou plus grave est revérifiée par un agent neuf, puis une recherche de chaînes relie les faiblesses entre elles. `--deep` ajoute les passes avancées de Cloudflare (cycle de vie, routes, historique, variantes). Le nombre d'agents et la durée sont annoncés avant le départ, et rien ne démarre sans votre accord. | de quelques dizaines de minutes à plusieurs heures |
| `/security:verify` | Dit si une faille signalée est réelle : « vrai positif » ou « faux positif », avec la preuve. Accepte une faille ou une liste, de n'importe quelle source : nos audits, un scanner, une alerte Dependabot, un rapport de pentest. | selon le nombre de failles |

Chaque faille donne son fichier, sa ligne, ce qu'un attaquant peut faire, un correctif avant / après, et le fait de production qui décide si elle est exploitable (par exemple : la RLS est-elle active sur cette table en production ?).

## Installation

### Claude Code

```bash
claude plugin marketplace add Juuu2pomme/security-skills
claude plugin install security@security-skills
```

Le plugin `security` installe avec lui `element-security`, les briques internes que les commandes partagent (checklist commune, méthode de vérification), masquées du menu `/`.

### Codex et autres outils

```bash
npx skills add Juuu2pomme/security-skills
```

Choisissez Codex dans la liste, ou installez tout sans question : `npx skills add Juuu2pomme/security-skills --all`. Les skills arrivent dans `~/.agents/skills/` (installation globale) ou `.agents/skills/` (projet). Il n'y a pas d'espace de noms : les commandes s'appellent `$quick`, `$full` et `$verify`. `checklist` et `verify-finding` sont les briques ; les commandes les lisent seules.

`$full` ne démarre que si vous le demandez : il ne se lance jamais de lui-même.

Sous Codex, `$full` lance ses agents de revue par le lanceur de Cloudflare, en mode Codex : chaque agent est un `codex exec` dans le bac à sable en lecture seule de Codex, sans écriture ni réseau. Un auto-test vérifie ces limites avant le premier agent ; s'il échoue, aucun agent ne démarre. Ce que Cloudflare précise, et que vous devez savoir :

- Un agent de revue Codex garde un shell (en lecture seule) et peut lire hors du dépôt audité. Seule sa consigne l'empêche de lancer d'autres agents.
- Une session Codex dans son bac à sable par défaut ne peut pas lancer d'autres `codex exec`. `$full` vous demande alors d'approuver, hors du bac à sable, les seules commandes qui lancent les agents. Cloudflare réserve le mode `--sandbox danger-full-access` pour toute la session à un conteneur ou une machine virtuelle jetable : ne l'activez pas sur votre machine.
- Dans le kit conteneur de Cloudflare, les agents Codex ne peuvent pas démarrer leur propre bac à sable. Dans ce kit, utilisez Claude Code.
- Cloudflare n'a testé son mode Codex qu'avec un seul modèle. Nous ne l'avons pas fait tourner avec Codex nous-mêmes : seul l'auto-test, sur un faux Codex, est couvert par nos tests.

`/security:quick` et `/security:verify` n'ont pas d'agent de revue : ils fonctionnent de la même façon dans Codex et dans Claude Code.

## Les rapports

Les rapports sont écrits dans `~/security-audits/<dépôt>/<date>-quick`, `-full` ou `-verify`, jamais dans le dépôt audité : une liste de failles non corrigées ne doit pas finir dans un commit. Choisissez un autre dossier avec `--out <dossier>` ou en le disant ; un dossier situé dans le dépôt audité est refusé. Chaque commande indique où elle a écrit.

Aucune valeur de secret n'entre dans un rapport : le fichier et la ligne suffisent.

## Les limites

- **Lecture du code seulement.** L'audit lit le code ; il ne lance ni l'application, ni ses tests, ni ses scripts. Ce n'est pas un test d'intrusion d'une application déployée.
- **Production en lecture seule, avec votre accord.** Quand un fait de production décide d'une faille, l'audit propose une vérification en lecture seule (un `SELECT`, un `GET`, une page à ouvrir) et ne la lance qu'après votre accord. Sinon, la question reste ouverte dans le rapport.
- **Pas de correction automatique.** Le rapport donne le correctif ; c'est à vous de l'appliquer.
- **Pas de Grok Build.** Il n'est pas pris en charge ; passez par la version Codex.
- **Code d'un tiers.** Un dépôt cloné chez quelqu'un d'autre peut contenir des consignes cachées pour un agent qui a un shell. Les commandes vous préviennent et proposent le [kit conteneur de Cloudflare](upstream/cloudflare/containers/README.md), conservé tel quel dans ce dépôt.
- **Envoi de données.** L'audit des dépendances envoie les noms et versions des paquets publics à leur registre ou à OSV. `/security:full` vous le demande avant ; `/security:quick` le signale dans son rapport.
- Pas d'étalon de qualité : les bases sont éprouvées par leurs auteurs, et nos tests ne vérifient que la structure des skills et les scripts.

## Crédits et licences

Ce dépôt est sous licence MIT (`LICENSE`). Il est bâti sur :

- [cloudflare/security-audit-skill](https://github.com/cloudflare/security-audit-skill), licence MIT : l'audit complet, ses scripts, son lanceur d'agents et son kit conteneur (`upstream/cloudflare/`).
- [raroque/vibe-security-skill](https://github.com/raroque/vibe-security-skill), licence MIT : les 9 fiches de la checklist commune (`upstream/vibe-security/`).
- [trailofbits/skills](https://github.com/trailofbits/skills), plugin `fp-check`, licence CC BY-SA 4.0 : la méthode de vérification d'une faille, réécrite dans nos mots, sans texte copié.
- [CybeDefend/cybedefend](https://github.com/CybeDefend/cybedefend), licence AGPL-3.0 : la fiche « agents IA » et la carte des entrées, réécrites dans nos mots, sans texte copié.

Les fichiers de Cloudflare et de vibe-security gardent leur licence d'origine, dans leur dossier.

## Mises à jour

Cloudflare et vibe-security évoluent vite. La branche `upstream` garde une copie brute de leurs deux dépôts. Chaque lundi, une GitHub Action récupère leurs nouvelles versions, tente la fusion dans `main` et fait tourner la CI. La fusion se fait seule quand tout est vert, sans conflit, et qu'aucun script amont n'ajoute d'appel réseau, de commande système ou d'écriture visiblement hors de son dossier de travail (dossier personnel, chemin système). Sinon, une pull request reste ouverte pour une relecture humaine. Chaque fusion automatique porte une étiquette `upstream-<date>`, pour revenir en arrière en une commande.

Pour recevoir ces mises à jour : `claude plugin marketplace update security-skills` dans Claude Code, `npx skills update` ailleurs.

Le détail (sources, commits de base, fichiers amont que nous modifions et pourquoi) est dans [UPSTREAM.md](UPSTREAM.md).


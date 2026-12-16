# Report template

Write `RAPPORT.md` in this shape. Keep the headings; drop a severity section that has no finding, and write "Aucune" under "Écartées" or "Questions ouvertes" when empty. Number findings across the whole report (1, 2, 3...). French text uses no em dash and no en dash. If the user asked for another language, translate the headings too.

````markdown
# Audit de sécurité express : <nom du dépôt>

- **Date** : <JJ/MM/AAAA>
- **Commit** : `<sha court>` sur `<branche>` (<"arbre propre" ou "modifications non commitées incluses">)
- **Stack** : <langages, frameworks, base de données, hébergement, fournisseurs d'IA>
- **Fiches lues** : <liste des fiches de la checklist>
- **Audit des dépendances** : <commande lancée par fichier de verrouillage, ou "non fait pour <fichier> : <outil> absent"> (les noms et versions des paquets ont été envoyés à <registre ou OSV>)
- **Scanners optionnels** : gitleaks <lancé | absent>, Semgrep <lancé | absent>
- **Non couvert** : <ce qui n'a pas été lu, ou "rien">

## Synthèse

<3 à 5 lignes : le niveau de risque global et les deux ou trois corrections à faire d'abord.>

| Gravité | Failles |
|---|---|
| Critique | <n> |
| Haute | <n> |
| Moyenne | <n> |
| Basse | <n> |

## Critiques

### 1. <Nom court de la faille>

- **Fichier** : `<chemin>:<ligne>` (plusieurs si la faille traverse plusieurs fichiers)
- **Attaquant et impact** : <qui peut le faire et ce qu'il obtient, concrètement>
- **Vérification légère** : <vrai positif | à confirmer> : <le chemin suivi de l'entrée à l'action, avec les protections rencontrées>
- **Fait de déploiement** : <la question, ce que chaque réponse implique, comment la vérifier en lecture seule> ou "Aucun : exploitable tel quel"

Avant :

```<langage>
<code actuel>
```

Après :

```<langage>
<code corrigé>
```

## Hautes

<même format>

## Moyennes

<même format, avec "Vérification légère : non vérifiée">

## Basses

<même format, avec "Vérification légère : non vérifiée">

## Dépendances

<Nombre d'alertes par gravité et par fichier de verrouillage. Pour chaque alerte critique ou haute : paquet, version installée, version corrigée, identifiant de l'alerte, et si le code semble utiliser la partie vulnérable ("atteignabilité non vérifiée" sinon).>

## Écartées

<Les failles candidates jugées faux positif : une ligne chacune, avec la protection qui les bloque (`fichier:ligne`). Puis le nombre d'alertes de scanner écartées.>

## Questions ouvertes

<Les faits de déploiement à vérifier par le propriétaire, un par ligne, avec le numéro de la faille concernée.>
````

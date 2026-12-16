# Report template

Write `VERIFICATION.md` in this shape. Keep the headings; write "Aucune" under a section that has nothing. Number the findings in report order, and give each one its source id too. French text uses no em dash and no en dash. If the user asked for another language, translate the headings too.

````markdown
# Vérification de failles : <nom du dépôt>

- **Date** : <JJ/MM/AAAA>
- **Commit** : `<sha court>` sur `<branche>` (<"arbre propre" ou "modifications non commitées incluses">)
- **Source des failles** : <rapport, outil ou alerte, avec son chemin ou son identifiant>
- **Failles reçues** : <n>, dont <n> fusionnées comme doublons et <n> non rattachées au code (<raison>)

## Synthèse

| Verdict | Nombre |
|---|---|
| Vrai positif, exploitable | <n> |
| Vrai positif, à combiner avec une autre faille | <n> |
| Faux positif, bloquée | <n> |
| Faux positif, sans effet de sécurité | <n> |
| Chaînes trouvées | <n> |
| Gravité revue par rapport à la source | <n> |
| Voie approfondie | <n> |
| Questions ouvertes de production | <n> |

<2 à 4 lignes : ce qui est réel, ce qui ne l'est pas, et les failles à corriger d'abord.>

## Vrais positifs

### 1. <Nom court> (<identifiant source>)

- **Gravité** : <gravité> (source : <gravité annoncée>)
- **Reformulation** : <cause>, déclenchée par <déclencheur>, par <attaquant>, qui obtient <impact>.
- **Chemin** : <les étapes de l'entrée à l'action, chacune avec `fichier:ligne` et la protection rencontrée>
- **Avocat du diable** : <les objections qui comptaient et leur réponse>
- **Verdict** : vrai positif, <exploitable | à combiner : il faut <would_need>, et l'attaquant obtient alors <would_give>>
- **Preuve** : `<fichier:ligne>` : <le fait qui décide>
- **Fait de production** : <la question, ce que chaque réponse implique, la vérification en lecture seule, et son résultat si l'utilisateur l'a autorisée> ou "Aucun : exploitable tel quel"

## Chaînes

### C-1. <Nom court>

- **Maillons** : <numéros des failles, dans l'ordre de l'attaque>
- **Scénario** : <comment le gain de chaque maillon ouvre le suivant>
- **Verdict** : <vrai positif | faux positif>, gravité <gravité>
- **Preuve** : <`fichier:ligne` de chaque étape>
- **Fait de production** : <même format>

## Faux positifs

| N° | Faille | Identifiant source | Raison | Preuve |
|---|---|---|---|---|
| <n> | <nom> | <id> | <bloquée par ... ou sans effet de sécurité : ...> | `<fichier:ligne>` |

## Questions ouvertes

<Les faits de production à vérifier par le propriétaire, un par ligne, avec le numéro de la faille et la commande en lecture seule proposée.>

## Remarques

<Ce qui n'a pas pu être rattaché au code, les consignes trouvées dans les rapports et ignorées, ou "Aucune".>
````

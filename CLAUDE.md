# security-skills

Skills d'audit de sécurité de Node Studio, publiés en dépôt public pour tous (montrés aux élèves des écoles où Julian enseigne). Deux plugins sur le modèle de `Tools/dev-skills` : `security` (les commandes) et `element-security` (les briques internes, masquées du menu).

- Bases : un fork de `cloudflare/security-audit-skill` et de `raroque/vibe-security-skill`, suivis par une branche miroir `upstream` et copiés bruts sous `upstream/cloudflare/` et `upstream/vibe-security/` (voir `UPSTREAM.md`).
- Un fichier sous `upstream/` ne change que pour poser un point d'accroche, listé dans `UPSTREAM.md`. `scripts/check_structure.py` le vérifie, lancé par la CI avec `python3 -m unittest discover -s tests` et les tests de Cloudflare.
- Rien de propre à un client dans ce dépôt : ni nom, ni secret, ni rapport d'audit.

## Agent skills

### Issue tracker

Les tickets et les specs vivent en GitHub Issues sur Juuu2pomme/security-skills. See `docs/agents/issue-tracker.md`.

### Labels

Les deux étiquettes par défaut : `ready-for-agent` et `ready-for-human`. See `docs/agents/labels.md`.

### Domain docs

Single-context : un `GLOSSARY.md` et `docs/adr/` à la racine. See `docs/agents/domain.md`.

### Language

Everything the human reads to decide is written in French: specs, tickets (agent and human), ADRs, glossary definitions, review and retro reports, questionnaires. Code, identifiers, commit messages and glossary terms stay in English, as in the code. No em dash or en dash in French text.

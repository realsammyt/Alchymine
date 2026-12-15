# healing-swarm-skills

Placeholder for the upstream `github.com/realsammyt/healing-swarm-skills` git submodule.
It holds no skill files today.

## Intended Integration

When the upstream repository is available, this directory will be replaced by a git submodule:

```bash
git submodule add https://github.com/realsammyt/healing-swarm-skills.git skills/healing-swarm-skills
```

## How It Works

`build_skill_registry()` in `alchymine/engine/healing/skills/loader.py` loads the
bundled skills from `alchymine/engine/healing/skills/yaml/` first, then every
`*.yaml` file in the directory named by `HEALING_SKILLS_EXTERNAL_DIR`. A skill name
that appears in both is an error. The API builds the registry at startup and the
MCP server builds the same one, so both serve the same skills.

```env
HEALING_SKILLS_EXTERNAL_DIR=/absolute/path/to/healing-swarm-skills
```

Leave the variable empty to serve the bundled skills only. A relative path resolves
against the API process's working directory, so prefer an absolute one.

Once set, the directory is treated as required. The API refuses to start, with an
ERROR log naming the variable, if the path is missing, is not a directory, cannot
be read, holds no `*.yaml` files, or holds any skill that fails validation. Nothing
is skipped. Do not point the variable at this directory until it contains skills:
today it holds only this README, so startup would fail.

## Adding Skills

Each skill is one YAML file validated by `SkillDefinition` in
`alchymine/engine/healing/skills/schema.py`. Unknown fields are rejected.

Required for every skill:

- `name`: unique slug using `a-z`, `0-9` and dashes, across all directories
- `modality`: one of the 15 keys in `alchymine/engine/healing/modalities.py`
- `title`, `description`
- `steps`: a list of at least one non-empty string
- `evidence_rating`: `A`, `B`, `C` or `D` (scale in the `SkillDefinition` docstring)
- `duration_minutes`: a positive whole number

Also required for a skill in this (external) directory:

- `bundled: false`. It defaults to `true`, which is only accepted from the bundled
  directory.
- `license` and `attribution`, declared in the file. The bundled defaults
  (`CC-BY-NC-SA-4.0`, `Alchymine Contributors`) are never inherited by content
  Alchymine did not write.

Optional:

- `contraindications`: a list of strings. The skill drawer shows them under
  "Check before you start", before the steps.
- `source_url`: must start with `http://` or `https://`.

```yaml
name: example-quiet-sitting
modality: somatic_practice
title: Quiet Sitting
description: >-
  Sit still for a few minutes and notice what is holding you up.
steps:
  - Sit or lie however is comfortable.
  - Notice where your body is supported.
  - Stop whenever you want to.
evidence_rating: D
contraindications:
  - recent injury that makes sitting painful (lie down instead)
duration_minutes: 5
bundled: false
license: CC-BY-4.0
attribution: Example Author
source_url: https://example.org/quiet-sitting
```

## Writing the content

The schema has no separate fields for consent or alternatives, so they belong in
`steps` and `description`. The bundled skills follow these rules:

- Plain, nonclinical language. Describe what to do, not what it will cure.
- No outcome promises. State the evidence honestly, including when there is little.
- Say how to stop, and offer an easier or different option where one exists.
- Credit the tradition or author accurately, and say when a version is simplified.
- Keep every safety caution as a contraindication, with what to do instead in
  parentheses where that helps.

Check a directory loads, with the same rules the API applies at startup:

```bash
python -c "from pathlib import Path; from alchymine.engine.healing.skills import build_skill_registry; print(len(build_skill_registry(Path('skills/healing-swarm-skills'))), 'skills')"
```

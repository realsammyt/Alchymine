# Reviewing the practice library

The [15 bundled exercises](../../alchymine/engine/healing/skills/yaml) each cover one modality. Someone testing a direction might rehearse a backup plan, ask a friend to listen, or write privately about what happened. No exercise is required to unlock a plan. The library does not assess or treat a condition.

## Reading the labels

The [skill schema](../../alchymine/engine/healing/skills/schema.py) uses grades A through D. They are editorial judgments about the **specific exercise**. Evidence for a whole program or tradition does not establish an effect for a short variation. The current bundled exercises use C for limited, indirect or preliminary evidence and D for traditional, anecdotal or contemplative work. A stronger label would need evidence matching the actual steps and stated outcome. Keep research notes here and retain each practice's attribution and license alongside its text.

| Reader's aim | Practices in the library | Boundaries for future edits |
| --- | --- | --- |
| Find a point of attention | Box breathing, focused breathing, sensory grounding | Offer ordinary breathing, optional pauses and alternatives for unavailable senses. Give permission to stop. |
| Reflect independently | A free writing exercise, a letter to a loss, a question about identity, reframing a thought | Name the source of the approach. Keep writing private and allow a short answer or a pass. Avoid interpreting grief or telling a reader how they should feel. |
| Explore a setting or sound | Forest walk, gentle humming, warm water | Retain accessible alternatives, including an indoor option. Avoid claims about nerves, immune function or a guaranteed mood change. |
| Make room for rest | Body scan and intention, stress and recovery map, evening wind-down | Describe an optional routine. Avoid diagnosing a sleep problem or claiming a biological result. |
| Try an idea with support | Paired listening, rehearsing a backup plan | Obtain consent to listen, allow each person to decline and leave the choice of next step with the participant. A small interruption is enough to use for rehearsal. |

## Reasons for the changes

- [NHS inform](https://www.nhsinform.scot/healthy-living/mental-wellbeing/breathing-and-relaxation-exercises/grounding-exercises) describes the sensory sequence. A [review of how grounding is defined](https://pmc.ncbi.nlm.nih.gov/articles/PMC13578657/) identifies gaps in systematic effectiveness research. Teaching a technique and demonstrating a clinical effect are distinct. The 5-4-3-2-1 exercise is rated C.
- [NHS breathing guidance](https://www.nhs.uk/mental-health/self-help/guides-tools-and-activities/breathing-exercises-for-stress/) emphasizes comfort. The scripts allow normal breathing without forcing a count or a breath hold.
- The [sleep guideline](https://pubmed.ncbi.nlm.nih.gov/33164742/) distinguishes a structured treatment for insomnia from sleep hygiene alone. The evening routine is labelled as a wind-down. Its historical file identifier remains stable.
- A [systematic review of cold-water immersion](https://journals.plos.org/plosone/article?id=10.1371%2Fjournal.pone.0317615) describes limitations in the available studies. The old escalating exposure exercise has been replaced by rehearsing an ordinary interruption. The new practice asks what someone could try when their original plan no longer fits.
- [NCCIH's discussion of meditation](https://www.nccih.nih.gov/health/meditation-and-mindfulness-effectiveness-and-safety/) covers limits and possible adverse experiences. Keep sitting, closing the eyes and internal attention optional. Readers can stop or switch to an ordinary activity.

## Before changing a practice

1. Write down the reader's concrete choice after the exercise. Remove predictions about their identity, health or finances. Keep practices, safety information and personal writing separate from promotion.
2. Check the original source, cultural context, contributor permissions and the proposed distribution. A pack loading successfully says nothing about commercial rights. Follow the [external skill instructions](../../skills/healing-swarm-skills/README.md). Never point the loader at a directory containing only a README.
3. Review new health, evidence or safety claims with an appropriate professional. Preserve reasonable alternatives, relevant cautions ahead of the steps and a way out. Get editorial review before publishing.
4. Run `python -m pytest tests/engine/healing`, `python scripts/check_pack_boundary.py` and `npm test -- --runInBand SkillLibrary SkillDetailDrawer` from the web directory for the last command. Check one long title, keyboard focus, Escape, restored focus, link credit and reflow at 320 pixels.

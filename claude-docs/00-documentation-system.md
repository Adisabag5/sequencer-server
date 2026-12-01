---
id: documentation-system
title: How this documentation works
status: current
updated: 2026-12-01
verified: 2026-12-01
artifact: null
---

# How this documentation works

> Document 0 of 6. The convention the rest of this folder follows.
> Status: **Current.** Last updated 2026-12-01 (folder created, split out of a single file).

This folder mirrors `visual-sequencer/claude-docs/`, so one tool — or one person — can read
both repositories the same way.

## The division of labour

| Where | Job | Lifespan |
|---|---|---|
| `CLAUDE.md` | The index an agent loads **every session**. Rules that affect code, and pointers to everything else. | Changes when the code's shape changes |
| `DEPLOY.md` | The runbook. Commands to operate the thing, always describing the present. | Changes when commands change |
| `claude-docs/` | Why things are the way they are, what went wrong, what is outstanding. | Appended to as decisions are made |
| A published page | The readable rendering of `claude-docs/`, for a human. | Regenerated from this folder |

**`CLAUDE.md` is the only file where length is a cost.** It is read in full on every
session, so everything in it competes with the actual task for the model's attention. Files
in this folder cost **zero** until something opens them.

So the rule is not "keep documents short". It is:

- `CLAUDE.md` — thin, ruthlessly.
- Everything here — **addressable**. Can the one relevant section be retrieved without
  loading the rest? That is a property of structure, not of length.

## The convention

**One file per topic, numbered.** Numbers give reading order and a stable filename. A topic
file may be long; what matters is that its sections are findable.

**Front matter**, so a tool does not have to parse prose:

```yaml
---
id: deployment-decisions     # stable, never renamed
title: Deployment decisions
status: current              # current | superseded | draft
updated: 2026-12-01          # last edit
verified: 2026-12-01         # last time the claims were checked against reality
artifact: null               # the published page built from this file, once it exists
---
```

`verified` is the field that matters most and the one usually missing from documentation.
A claim with no verification date cannot be distinguished from a claim that was true in
September. Three statements in the first draft of `02-deployment-decisions.md` were wrong,
and all three were caught by measuring the running system rather than by re-reading.

**A human header after the front matter**, matching `visual-sequencer/claude-docs/`:
document number, status, last-updated and *what changed*.

**Stable ids for individual decisions.** Each entry in `02-deployment-decisions.md` carries
one (`D-01`…). They are never renumbered. This is what lets a generator say "`D-14` changed,
the rest did not" instead of republishing a whole page, and it gives the published version
something to deep-link to.

**A `Changes` list at the end of each file.** Dated, newest first, one line each. This is
the part that makes these files a *record* rather than a snapshot: the current state is the
prose, the history is the list.

## `.published.json`

```json
{ "artifact": null, "builtFromCommit": null, "builtAt": null, "files": {} }
```

The contract for a future publishing step. Without recording **which commit a page was
built from**, nothing can answer "what changed since the last publish?", and every update
has to rebuild the entire page. With it, the step is: diff this folder against
`builtFromCommit`, update only the sections whose files or decision ids changed, write the
new commit back.

It is currently all `null` because nothing has been published yet. The shape is here so the
publishing step has something to read rather than something to invent.

## The intended workflow

```
   develop  →  record it here  →  regenerate the page
```

Documenting in the repository comes *before* publishing, always, because the repository is
the thing under version control and the page is a rendering of it. A page edited directly
is a fact that exists nowhere in git.

## What was deliberately not done

**One file per decision** (classic ADRs). Tempting, and it is the standard pattern — but 18
decisions would become 18 files each needing its own header, and a decision rarely stands
alone. Someone asking "why is TLS like this?" wants the TLS section, not four scattered
files. Topic files with stable ids inside them give the same retrievability for far less
bookkeeping.

**Metadata for a generator that does not exist yet.** Front matter plus stable ids is enough
to build one. Anything more elaborate would be guessing at an API that has not been written.

## What makes these documents worth having

Carried over from the first version of this material, and the reason the folder is shaped
this way:

1. **The rejected alternative is more useful than the choice.** "Traefik" says nothing.
   "Traefik, because certbot's renewal fails silently and routing would live outside the
   repo" tells you whether the decision still holds when your constraints change.
2. **Record how a decision fails, not just what it does.** Every "how it bites" note is a
   future outage someone will now avoid.
3. **Say which machine a command runs on.** This was the single biggest source of confusion
   during the deployment, and it is invisible in a bare code block.
4. **Verify before writing, and date the verification.** A documented reason is a claim, not
   a fact.
5. **Keep corrections visible.** The two corrections in `D-05` are more instructive than
   clean statements would have been.
6. **Separate "how to do it" from "why it is like that".** Different readers, different
   lifespans.
7. **An "open items" list stops being a lie only if it is maintained.** It is the first file
   to rot, which is why it is its own file and not a section.

## Changes

- **2026-12-01** — Folder created. Split out of a single 743-line `DEPLOYMENT-DECISIONS.md`
  into topic files with front matter and stable decision ids, to mirror
  `visual-sequencer/claude-docs/` and to make a future publishing step possible.

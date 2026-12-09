# Pond: architecture

Pond is a curated, verified, searchable bank of things worth building from: open-source repos, techniques, visual assets and system designs. Claude Code, Codex or any MCP client recalls from it and builds on it.

**Goldfish remembers you. Pond remembers the world's best building blocks, and which ones worked.** Windex sends agents to Pond.

## Principles
1. **Lean.** Store a card (about 1–3 KB of text) and a link, never a copy of the source. Clone on demand, shallow, into a cache that can be deleted.
2. **Verified beats collected.** A card says whether anyone ran it, when, and on what versions.
3. **Provenance always.** Source URL, commit SHA, license and credit requirement on every card.
4. **Composable.** Cards link to other cards. Recipes assemble them into systems.
5. **$0 to run.** Local files, SQLite, and your subscription CLIs for the digest step.
6. **Engine and content are separate.** The engine is this repo; your vault is your own private content.

## Layout
```
~/Developer/pond        engine (git, shippable): CLI, MCP server, schema, tests
~/pond-vault            the content (git, private): cards + recipes, plain markdown
~/.pond/cache            disposable: shallow clones, thumbnails, index.sqlite
```

## Card
One markdown file per item at `vault/<type>/<slug>.md`.

```yaml
---
id: three-instanced-points        # stable slug
type: repo | technique | asset | system | invention | recipe
title: GPU-instanced point clouds in three.js
summary: One line, written to match how you'd search for it.
source: https://github.com/…      # canonical link
ref: a1b2c3d                      # commit SHA or version captured
license: MIT                      # SPDX
credit: "keep LICENSE notice"     # what reuse requires
tags: [3d, particles, webgl]
synonyms: [dots, point sprites, glowing particles]   # for search
status: seed | reviewed | verified | stale | rejected
verified: {date: 2026-11-03, how: "ran demo", env: "three@0.170, node 22"}
quality: 4                        # 1-5, your or agent's judgement
links: [r3f-globe, shader-glow]   # related cards
added_by: user | claude | codex
added: 2026-11-03
---
## What it is
## Why it's good
## How to use it (key files, entry points, minimal snippet)
## Gotchas
## Used in    # appended automatically by pond_use
```

Types: **repo** (a whole project worth studying), **technique** (a pattern or snippet), **asset** (3D model, render, shader, ASCII animation; link and thumbnail only), **system** (how LLMs, data pipelines, full apps are built), **invention** (things you and the agents made), **recipe** (ordered steps that combine cards to build something).

## Catalog
SQLite at `~/.pond/index.sqlite`, rebuilt from the vault at any time, so it is never the source of truth. Tables: `cards`, `fts` (full text over title, summary, synonyms, tags, body), `links`, `uses` (card, project, date, outcome), `inbox`. Reserve an `embedding` column for later vector search.

## Capture (the part that decides whether Pond works)
All routes land in an **inbox**, then a **digest** step turns a link into a card.

| route | how |
| --- | --- |
| `pond add <url>` | terminal, any link (GitHub, X, Reddit, YouTube, article) |
| `pbpaste \| pond add` / `pond add --clip` | from clipboard |
| drop folder `~/pond-inbox` | save a link or file on any device, picked up on next run |
| `/pond <url>` skill | inside Claude or Codex: agent digests and saves in one go |
| agents themselves | `pond_save` when they find or build something good |
| inventions | at the end of a task, agent proposes a card from the diff |

**Digest** (subscription CLI, falls back like Windex): fetch the page or README, read the repo tree and license from the GitHub API, then write the card: summary, how to use, gotchas, synonyms, tags. Anything it could not confirm is marked `unverified`. It dedupes against existing cards by source URL.

## Recall (MCP server, same in Claude and Codex)
| tool | does |
| --- | --- |
| `pond_search(query, type?, tag?)` | ranked cards, short snippets, license shown |
| `pond_get(id)` | full card plus linked cards |
| `pond_recipe(goal)` | best matching recipe, or the cards to combine |
| `pond_fetch(id)` | shallow-clone the source into the cache, return the path |
| `pond_save(...)` | add a card (agents use this) |
| `pond_use(id, project, outcome)` | log reuse; appends to "Used in", updates quality |
| `pond_status` | counts, stale cards, inbox size |

Search order for an agent: Pond first, then GitHub and the web, then save what is new back.

## Seeding
1. **System design:** the well-known "build X from scratch" repos and references (LLMs, databases, search, queues, auth, payments, data pipelines, app patterns), each as a `system` card with a minimal reading path.
2. **Visual:** top open-source 3D, shader, particle, ASCII and animation repos and demos.
3. **Yours:** an import of links you already have (bookmarks, saved posts, starred repos via `gh api user/starred`).
4. **Agents:** a research pass per topic (one agent per topic, results reviewed in batches, not trusted blindly).
Seed cards start as `status: seed`. Only `verified` and `reviewed` rank high.

## Quality loop (where the value compounds)
- `pond_use` records outcomes; cards that ship rise, cards that fail get flagged.
- Staleness check: repo archived, license changed, or no commits in 18 months, and the card is marked `stale`.
- License gate: agents are told the license and credit before reuse; `unknown` or copyleft is flagged.
- Weekly digest: new cards, dead links, unverified cards worth a test run.

## Fit with the rest
- **Windex:** adds `pond_search` to "Look up first" for build tasks, ahead of the web search rule.
- **Goldfish:** untouched. Cards link to projects by name; `pond_use` can write a Goldfish note when a card shaped a decision.

## Build order
1. Card schema, vault, validator, `pond add` (manual and digest), SQLite index, `pond search` / `get`.
2. MCP server for Claude and Codex, `/pond` skill, Windex hook.
3. Inbox, clipboard and starred-repo import. Seed 100 cards across the three seed areas.
4. `pond_fetch`, `pond_use`, staleness and license checks.
5. Recipes. Then vector search and a read-only web view if it earns it.

## Open questions
- Vault location and privacy: private git repo (suggested) vs. only local.
- Sharing later: a curated public subset or a hosted commons. Keep the private/public flag on every card.
- Anything copyrighted (images, models) is link-only, never stored.

## Update 2026-11-04: ranking and learnings

- **Ranking.** `score` (0-100) is computed from GitHub facts: popularity 40, freshness 25, licence 20, not archived 10, README 5. Tiers: top pick 82+, solid 65+, ok 45+, weak below. Search multiplies relevance by a score weight; list, browse and the generated `INDEX.md` / `catalog/<category>.md` are best-first. Agents read top-down and open only the top few cards.
- **Learnings.** Card type `learning` (folder `learning/`, body must contain `## Lesson`). Written by agents through `pond_learn` or by hand with `pond learn`. `links` holds the card ids a learning concerns; `pond_get` lists them under the card. `pond_learn` rejects text that looks like a secret. Learning categories: context-docs, business-startup, brand-design, ops-deploy, ui-ux, agent-workflow.
- **Concurrency.** The SQLite index is a rebuildable cache opened with busy_timeout and WAL, so several seeding jobs can run alongside an MCP server.
- **Still to build:** `pond_use` outcome tracking, `pond_fetch`, run-verification of cards, deeper mining of Goldfish history for learnings, recipes, `/pond` skill.

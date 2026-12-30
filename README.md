<h1><img src=".github/banner.png" width="100%" alt="Pond: building blocks an agent checks before it codes"></h1>

A local, verified bank of building blocks for coding agents: open-source repos, techniques, assets, system designs and lessons learned. Claude Code, Codex or any MCP client searches Pond before it builds something from scratch, and saves what it finds back.

Goldfish remembers you. Pond remembers the world's best building blocks, and which ones worked.

## Why

Coding agents start every task with no memory of what worked last time. They search the web, pick a library on vibes, and learn the same gotcha twice. Pond gives them a ranked, sourced shelf to check first:

- **Cards, not copies.** Each item is a small markdown card with a link, licence, commit SHA and credit requirement. Sources are never stored.
- **Ranked.** Repo cards get a 0-100 score from live GitHub data (popularity, freshness, licence, archived, README). Lessons get a trust grade from E0 (unsourced) to E4 (held up in real work).
- **Feedback loop.** `pond use <id> worked|failed` records outcomes, so cards that ship rise and cards that fail drop.
- **Local first.** Plain markdown in a git repo you own, plus a rebuildable SQLite index. No server, no account.

## Install

Requires Node.js 24 or newer (Pond uses the built-in `node:sqlite`). No npm dependencies.

```sh
git clone https://github.com/lucasjamesss/pond.git
cd pond
npm link            # puts `pond` on your PATH
pond init           # creates the vault at ~/pond-vault (a git repo)
```

Set a different vault with `POND_VAULT=/path` or `"vault"` in `~/.pond/config.json`.

## Connect your agent

Claude Code:

```sh
claude mcp add pond -- node /path/to/pond/bin/pond.js mcp
```

Codex (`~/.codex/config.toml`):

```toml
[mcp_servers.pond]
command = "node"
args = ["/path/to/pond/bin/pond.js", "mcp"]
```

Then run `pond rules` to add a short marked block to `CLAUDE.md` / `AGENTS.md` telling agents to search Pond before building and to log what they learn. `pond rules remove` takes it out again.

### MCP tools

| tool | does |
| --- | --- |
| `pond_search` | ranked cards with score, tier and licence |
| `pond_get` | the full card plus linked cards and lessons |
| `pond_browse` | categories with counts, or the best cards in one |
| `pond_save` | add a card (agents use this when they find something good) |
| `pond_learn` | log a lesson: a gotcha, a decision and its reason, a setup that worked |
| `pond_use` | record how a card did in real work |
| `pond_status` | counts and health |

## Use it from the terminal

```sh
pond add https://github.com/pmndrs/drei       # digest a link into a card
pond search "particle background"             # best matches first
pond get drei                                 # the full card
pond learn "Vercel serves static files before catch-all rewrites" -c ops-deploy
pond use drei worked --project my-site
pond discover "gaussian splatting" --stars 500 --add
```

`pond --help` lists every command.

## Mining lessons

`pond mine` turns long text into small graded lessons. It works on docs pages, `llms.txt` indexes, local notes (`learnings.md`, `CLAUDE.md`) and your own Claude Code and Codex session history. Every lesson must carry a short quote, and the quote must appear in the source text, or the lesson is rejected. Text passes through a redaction step before any model sees it, and `pond sync` refuses to commit a card that contains credential-shaped text.

Digest and mining run through the AI CLIs you already have (`claude`, `codex` or `gemini`), so there are no API keys to manage.

Optional automation:

- `pond schedule` installs a nightly launchd job (macOS) that mines new sources, grades, catalogs and commits the vault.
- `pond hook` adds a Claude Code SessionEnd hook that mines each session in the background as it ends.

Both are opt-in and have a `remove` form.

## How it works

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the card schema, index, capture routes and quality loop.

## Limits

- Search is SQLite full text, not embeddings. That is fine to tens of thousands of cards.
- Scores and grades are computed from evidence, but a seed card has not been run by anyone yet. Check `status` before you trust it.
- The nightly job uses launchd, so it is macOS only. Everything else runs anywhere Node 24 runs.
- Your vault is yours. Pond ships with no cards.

## Licence

MIT. Card content in your vault keeps the licence of its source; Pond records it on every card.

---

Made by [Lucas James](https://github.com/lucasjamesss), co-founder of [autyr](https://autyr.com).

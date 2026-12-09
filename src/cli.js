import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadConfig, POND_HOME } from './config.js';
import { openIndex, search, getCard, findBySource, stats, checkVault, browse, checkpoint } from './index.js';
import { writeCard, readVault, normalizeUrl, parseCard, serializeCard, slugify, validateCard } from './card.js';
import { scoreRepo, CATEGORIES, normalizeCategory, categoryList, worthDigesting } from './quality.js';
import { ask as askModel, extractJSON } from './engines.js';
import { parseGithubUrl, githubFacts } from './fetch.js';
import { digest } from './digest.js';
import { serve } from './mcp.js';
import { searchGithub } from './fetch.js';
import { install, uninstall } from './rules.js';
import { writeCatalog } from './catalog.js';
import { learningsAbout, recentLearnings } from './index.js';
import { tier } from './quality.js';
import { recordUse } from './use.js';
import { collect, pending, mineSources, adoptLegacy, loadManifest, sessionSource, KINDS } from './sources.js';
import { lock, syncVault, scanVault, vaultPending, readState, writeState, scheduleInstall, scheduleRemove, scheduleLoaded, hookInstall, hookRemove, hookInstalled, nightlyStale, PLIST } from './nightly.js';
import { condenseCodex, codexFiles, gotchaScore, indexLinks, extractLessons, saveLesson, chunk, fetchDocText, condenseSession, sessionFiles, pool as minePool } from './mine.js';

const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const w = (a, b) => (s) => (tty ? `\x1b[${a}m${s}\x1b[${b}m` : String(s));
const c = { bold: w(1, 22), dim: w(2, 22), cyan: w(36, 39), green: w(32, 39), yellow: w(33, 39), red: w(31, 39) };
const out = (s = '') => process.stdout.write(s + '\n');
const err = (s = '') => process.stderr.write(s + '\n');

const HELP = `${c.bold('pond')} · a bank of verified building blocks for coding agents

${c.bold('Find')}
  pond search <words>       best matches (-t type, -c category, --tag tag, -n count, --status s)
  pond get <id>             the full card
  pond browse [category]    categories with counts, or the best cards in one (quality-ranked)
  pond list [type]          every card ranked best first, with score, tier and description
  pond catalog              write INDEX.md + catalog/<category>.md into the vault (ranked, described)
  pond mine <url…>          extract graded lessons from docs/pages (--stack name, --dry, -j 3, --max-chunks n)
  pond mine --files <f…>    same, from local files (learnings.md, CLAUDE.md, notes)
  pond mine --codex         same, from Codex session history (live and archived)
  pond mine --sessions      same, from Claude Code session history (--since date, --project name, -n sessions)
  pond mine --all           everything new since last time: Goldfish notes, claude-mem, .agents/*.md, Claude Code + Codex sessions, brain lake
                            (--only note,mem,agents,claude,codex,lake  --budget chunks  --force  --dry; remembers what it read)
  pond mine --session <f>   one finished Claude Code transcript (what the SessionEnd hook calls)
  pond use <id> <worked|partly|failed|outdated> [note]   record how a card did in real work (--project p); lessons that work reach E4
  pond learn ["lesson"]     log a learning by hand (--title, -c category, --tag, --about card-id); no text lists recent ones
  pond status               counts and health

${c.bold('Add')}
  pond add <url> [url…]     digest a link into a card (GitHub, X, Reddit, YouTube, article)
  pond add --file urls.txt  many links, one per line (-j 3 runs 3 at once)
  pbpaste | pond add --source <url>   when a page can't be fetched, paste its text
  options: -t type, -e claude|codex|gemini, --dry (print, don't save)

  pond discover "<words>"   search GitHub for new candidates (--stars 300, --lang, -n, --add to digest them)

${c.bold('Agents')}
  pond rules [remove]       make every agent use Pond on its own (writes a marked block into CLAUDE.md / AGENTS.md)
  pond mcp                  start the MCP server (stdio) for Claude Code / Codex

${c.bold('Maintain')}
  pond init [path]          create the vault (default ~/pond-vault) as a git repo
  pond grade                score every repo card 0-100 from live GitHub data (stars, freshness, licence, archived)
  pond classify             file every uncategorised card into a category
  pond grow [--rounds 3]    keep finding good new repos by exploring the tags of your best cards
  pond check                validate every card (missing licence, broken links…)
  pond nightly              mine everything new, grade, classify, catalog, then commit + push the vault (--no-push, --budget n, --max-mins 45: mining time cap)
  pond sync                 commit + push the vault now (refuses cards that contain credential-shaped text)
  pond schedule [remove]    install the nightly launchd job (03:30; --hour/--minute) or remove it
  pond hook [remove]        install the Claude Code SessionEnd hook that mines each session as it ends
  pond reindex              rebuild the search index

Vault: set POND_VAULT or "vault" in ${path.join(POND_HOME, 'config.json')}`;

function parse(argv) {
  const o = { _: [] };
  const val = (i, a) => { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); return argv[i + 1]; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-t' || a === '--type') o.type = val(i++, a);
    else if (a === '--tag') o.tag = val(i++, a);
    else if (a === '--title') o.title = val(i++, a);
    else if (a === '--about') o.about = val(i++, a);
    else if (a === '--status') o.status = val(i++, a);
    else if (a === '-n') o.n = Number(val(i++, a));
    else if (a === '-e' || a === '--engine') o.engine = val(i++, a);
    else if (a === '-j') o.jobs = Number(val(i++, a));
    else if (a === '--file') o.file = val(i++, a);
    else if (a === '--source') o.source = val(i++, a);
    else if (a === '--by') o.by = val(i++, a);
    else if (a === '--stars') o.stars = Number(val(i++, a));
    else if (a === '--lang') o.lang = val(i++, a);
    else if (a === '--add') o.addTop = true;
    else if (a === '--stack') o.stack = val(i++, a);
    else if (a === '--since') o.since = val(i++, a);
    else if (a === '--project') o.project = val(i++, a);
    else if (a === '--max-chunks') o.maxChunks = Number(val(i++, a));
    else if (a === '--sessions') o.sessions = true;
    else if (a === '--all') o.all = true;
    else if (a === '--session') o.session = val(i++, a);
    else if (a === '--only') o.only = val(i++, a);
    else if (a === '--budget') o.budget = Number(val(i++, a));
    else if (a === '--max-mins') o.maxMins = Number(val(i++, a));
    else if (a === '--hour') o.hour = Number(val(i++, a));
    else if (a === '--minute') o.minute = Number(val(i++, a));
    else if (a === '--no-push') o.noPush = true;
    else if (a === '--no-mine') o.noMine = true;
    else if (a === '--codex') o.codex = true;
    else if (a === '--top') o.top = Number(val(i++, a));
    else if (a === '--index') o.index = true;
    else if (a === '--files') o.files = true;
    else if (a === '--rounds') o.rounds = Number(val(i++, a));
    else if (a === '--category' || a === '-c') o.category = val(i++, a);
    else if (a === '--quiet') o.quiet = true;
    else if (a === '--force') o.force = true;
    else if (a === '--dry') o.dry = true;
    else if (a === '--json') o.json = true;
    else if (a === '-h' || a === '--help') o.help = true;
    else if (a.startsWith('-') && a.length > 1) throw new Error(`unknown option ${a}`);
    else o._.push(a);
  }
  return o;
}

function line(r) {
  const st = { verified: c.green('verified'), reviewed: c.cyan('reviewed'), seed: c.dim('seed'), stale: c.yellow('stale'), rejected: c.red('rejected') }[r.status] || r.status;
  const lic = r.type === 'learning' ? 'learning' : r.license && r.license !== 'unknown' ? r.license : c.yellow('licence?');
  return `${c.bold(r.id)}  ${c.dim(`${r.type} · ${r.category || 'other'} · ${st}${r.score != null && r.type !== 'learning' ? ` · ${r.score}/100 ${tier(r.score)}` : ''}${r.grade ? ` · ${r.grade}` : ''} · ${lic}${r.stars ? ` · ★${r.stars}` : ''}`)}\n  ${r.summary}\n  ${c.dim(r.source || '')}`;
}

function cmdSearch(o) {
  const q = o._.slice(1).join(' ');
  if (!q) { err('Usage: pond search <words>'); return 2; }
  const cfg = loadConfig();
  const rows = search(openIndex(cfg), q, { type: o.type, tag: o.tag, status: o.status, category: o.category, limit: o.n || 8 });
  if (o.json) { out(JSON.stringify(rows, null, 2)); return 0; }
  if (!rows.length) { out(c.dim('No matches. Try other words, or find one and run: pond add <url>')); return 1; }
  for (const r of rows) out(line(r) + '\n');
  return 0;
}

function cmdGet(o) {
  const card = getCard(openIndex(loadConfig()), o._[1]);
  if (!card) { err(`No card "${o._[1]}". Try: pond search <words>`); return 1; }
  if (o.json) { out(JSON.stringify(card.meta, null, 2)); return 0; }
  out(fs.readFileSync(card.file, 'utf8'));
  return 0;
}

function cmdList(o) {
  const db = openIndex(loadConfig());
  const rows = (o._[1] ? db.prepare('select * from cards where type = ?').all(o._[1]) : db.prepare('select * from cards').all())
    .sort((a, b) => (a.category || '').localeCompare(b.category || '') || (b.score ?? -1) - (a.score ?? -1));
  let cat = null;
  for (const r of rows) {
    if (r.category !== cat) { cat = r.category; out('\n' + c.bold(cat || 'other')); }
    out(`  ${String(r.score ?? '?').padStart(3)}  ${tier(r.score).padEnd(8)} ${r.id.padEnd(38)} ${r.license.padEnd(12)} ${r.summary.slice(0, 90)}`);
  }
  out(c.dim(`\n${rows.length} cards, best first within each category. Score 0-100: stars, freshness, licence, maintenance.`));
}

function cmdCatalog() {
  const cfg = loadConfig();
  const r = writeCatalog(openIndex(cfg), cfg.vault);
  out(`Wrote ${path.join(cfg.vault, 'INDEX.md')} and catalog/ (${r.cards} cards, ${r.categories} categories)`);
  return 0;
}

// Log a learning by hand: pond learn "<lesson>" [--title t] [-c category] [--tag t] [--about id]
function cmdLearn(o) {
  const cfg = loadConfig();
  if (o.file) {
    const db0 = openIndex(cfg);
    let n = 0, skipped = 0;
    for (const it of JSON.parse(fs.readFileSync(o.file, 'utf8'))) {
      const id = slugify(it.title);
      if (getCard(db0, id) || fs.existsSync(path.join(cfg.vault, 'learning', `${id}.md`))) { skipped++; continue; }
      const parts = [`## Lesson\n${it.lesson}`];
      if (it.happened) parts.push(`## What happened\n${it.happened}`);
      if (it.applies_when) parts.push(`## Applies when\n${it.applies_when}`);
      if (it.evidence) parts.push(`## Evidence\n${it.evidence}`);
      const meta = { id, type: 'learning', title: it.title, summary: it.lesson.slice(0, 220), category: normalizeCategory(it.category) || 'agent-workflow',
        tags: (it.tags || []).map((t) => slugify(t, 30)), synonyms: it.synonyms || [], status: 'seed', visibility: 'private', added_by: it.by || 'user', added: new Date().toISOString().slice(0, 10) };
      const card = { meta, body: parts.join('\n\n') };
      const { errors } = validateCard(card);
      if (errors.length) { err(`skip ${id}: ${errors.join('; ')}`); continue; }
      writeCard(cfg.vault, card); n++;
    }
    out(`Logged ${n} learnings (${skipped} already there)`);
    return 0;
  }
  const lesson = o._.slice(1).join(' ').trim();
  if (!lesson) {
    const rows = recentLearnings(openIndex(cfg), o.n || 15);
    if (!rows.length) { out(c.dim('No learnings yet. Add one: pond learn "<what you learned>"')); return 0; }
    for (const r of rows) out(`${c.bold(r.id)}  ${c.dim(`${r.category || 'other'} · ${r.status} · ${r.added}`)}\n  ${r.summary}\n`);
    return 0;
  }
  const db = openIndex(cfg);
  const title = o.title || lesson.split(/[.!?]/)[0].slice(0, 70);
  let id = slugify(title);
  for (let n = 2; getCard(db, id); n++) id = `${slugify(title)}-${n}`;
  const meta = { id, type: 'learning', title, summary: lesson.slice(0, 220), category: normalizeCategory(o.category) || undefined, tags: o.tag ? [o.tag] : [], links: o.about ? [o.about] : [], status: 'seed', visibility: 'private', added_by: 'user', added: new Date().toISOString().slice(0, 10) };
  writeCard(cfg.vault, { meta, body: `## Lesson\n${lesson}` });
  out(`Logged ${id}`);
  return 0;
}

// Mine lessons: docs/pages, local files, or session history. Every lesson must quote its source; see mine.js.
async function cmdMine(o) {
  const cfg = loadConfig();
  const db = openIndex(cfg);
  const jobs = [];
  const args = o._.slice(1);
  if (o.all || o.session) return mineIncremental(cfg, db, o);
  if (o.codex) {
    let used = 0;
    for (const f of codexFiles({ since: o.since })) {
      if (o.n && used >= o.n) break;
      let s; try { s = condenseCodex(f.file); } catch { continue; }
      if (s.turns < 6) continue;
      used++;
      chunk(s.text, 12000, 0).slice(0, o.maxChunks || 3).forEach((t, i) => jobs.push({ text: t, label: `session:codex-${f.id}`, url: '', key: `${f.id}#${i}` }));
    }
  } else if (o.sessions) {
    let files = sessionFiles({ since: o.since, project: o.project });
    if (o.n) files = files.slice(0, o.n);
    for (const f of files) {
      const s = condenseSession(f.file);
      if (s.turns < 6) continue;
      chunk(s.text, 12000, 0).slice(0, o.maxChunks || 3).forEach((t, i) => jobs.push({ text: t, label: `session:${f.id} (project ${f.project})`, url: '', key: `${f.id}#${i}` }));
    }
  } else if (o.files) {
    for (const p of args) {
      const t = fs.readFileSync(p, 'utf8');
      chunk(t, 10000, 400).slice(0, o.maxChunks || 40).forEach((x, i) => jobs.push({ text: x, label: path.basename(path.dirname(path.resolve(p))) + '/' + path.basename(p), url: '', key: `${p}#${i}` }));
    }
  } else {
    let urls = o.file ? fs.readFileSync(o.file, 'utf8').split('\n').map((l) => l.trim()).filter((l) => /^https?:/.test(l)) : args;
    if (o.index) { const all = []; for (const u of urls) { try { all.push(...await indexLinks(u, { limit: o.maxChunks || 80 })); } catch (e) { err(`skip index ${u}: ${e.message}`); } } urls = [...new Set(all)]; err(`${urls.length} pages from index`); }
    await minePool(urls, 6, async (u) => {
      try {
        const t = await fetchDocText(u);
        chunk(t, 8000, 300).forEach((x, i) => jobs.push({ text: x, label: u, url: u, key: `${u}#${i}`, score: gotchaScore(x) }));
      } catch (e) { err(`skip ${u}: ${e.message.slice(0, 80)}`); }
    });
    if (o.top) { jobs.sort((a, b) => b.score - a.score); jobs.length = Math.min(jobs.length, o.top); }
    else if (o.maxChunks) jobs.length = Math.min(jobs.length, o.maxChunks * Math.max(1, urls.length));
  }
  if (!jobs.length) { err('nothing to mine'); return 1; }
  err(`${jobs.length} chunks to read`);
  const tally = { added: 0, corroborated: 0, dup: 0, invalid: 0, rejected: 0, failed: 0 };
  let done = 0;
  await minePool(jobs, o.jobs || 3, async (j) => {
    try {
      const { cards, rejected } = await extractLessons(cfg, { ...j, stack: o.stack, engine: o.engine });
      tally.rejected += rejected.length;
      for (const card of cards) {
        if (o.dry) { out(`${c.bold(card.meta.title)}\n  ${card.meta.summary}\n  ${c.dim(card.body.match(/> .*/)?.[0] || '')}\n`); tally.added++; continue; }
        const r = saveLesson(cfg, db, card);
        tally[r.status] = (tally[r.status] || 0) + 1;
      }
    } catch (e) { tally.failed++; err(`fail ${j.key}: ${e.message.split('\n')[0].slice(0, 120)}`); }
    if (++done % 10 === 0) err(`${done}/${jobs.length} chunks · ${JSON.stringify(tally)}`);
  });
  out(`Mined ${jobs.length} chunks: ${JSON.stringify(tally)}`);
  return 0;
}

function cmdStatus() {
  const cfg = loadConfig();
  const s = stats(openIndex(cfg));
  const { problems } = checkVault(cfg.vault);
  out(`${c.bold('Pond')}  ${c.dim(cfg.vault)}`);
  out(`${s.total} cards  ${Object.entries(s.byType).map(([k, n]) => `${k} ${n}`).join(' · ')}`);
  out(`${Object.entries(s.byStatus).map(([k, n]) => `${k} ${n}`).join(' · ')}`);
  const errs = problems.filter((p) => p.errors.length).length;
  out(errs ? c.red(`${errs} cards with errors: run pond check`) : c.green('no card errors'));
  const st = readState(), vp = vaultPending(cfg.vault), man = loadManifest(cfg) || {};
  const ago = (t) => { if (!t) return 'never'; const h = (Date.now() - Date.parse(t)) / 36e5; return h < 1 ? `${Math.round(h * 60)}m ago` : h < 48 ? `${Math.round(h)}h ago` : `${Math.round(h / 24)}d ago`; };
  out(`nightly ${scheduleLoaded() ? c.green('scheduled') : c.red('not scheduled')} · last run ${ago(st.nightlyAt)}${st.nightlyError ? c.red(` · failed: ${st.nightlyError}`) : ''}`);
  const stale = nightlyStale(st); if (stale) out(c.red(stale));
  out(`session hook ${hookInstalled() ? c.green('on') : c.red('off')} · ${Object.keys(man).length} sources mined · last session mined ${ago(st.hookAt)}`);
  out(vp.dirty || vp.ahead ? c.yellow(`vault: ${vp.dirty} uncommitted, ${vp.ahead} unpushed (pond sync)`) : c.green('vault: committed and pushed'));
  if (st.blocked?.length) out(c.red(`blocked from commit (credential-shaped text): ${st.blocked.join(', ')}`));
}

// Incremental mining across every source Lucas's knowledge lives in. See sources.js.
async function mineIncremental(cfg, db, o) {
  const log = o.quiet ? () => {} : err;
  if (o.session) {
    if (!fs.existsSync(o.session)) { err(`no such file ${o.session}`); return 1; }
    const { tally } = await mineSources(cfg, db, [sessionSource(path.resolve(o.session))], { jobs: 1, engine: o.engine, dry: o.dry, log });
    if (!o.dry) writeState({ hookAt: new Date().toISOString() });
    out(`session: ${JSON.stringify(tally)}`);
    return 0;
  }
  const release = o.locked ? () => {} : lock(cfg.work);
  if (!release) { err('another mining run is in progress'); return 0; }
  try { return await mineAll(cfg, db, o, log); } finally { release(); }
}

async function mineAll(cfg, db, o, log) {
  const n = adoptLegacy(cfg);
  if (n) log(c.dim(`first run: ${n} sources already covered by the hand-run campaigns`));
  const kinds = o.only ? o.only.split(',').map((x) => x.trim()).filter((x) => KINDS.includes(x)) : KINDS;
  const todo = pending(cfg, collect(cfg, { kinds, since: o.since, project: o.project }), { force: o.force });
  if (o.n) todo.length = Math.min(todo.length, o.n);
  const byKind = todo.reduce((m, s) => ((m[s.kind] = (m[s.kind] || 0) + 1), m), {});
  out(`${todo.length} sources to read: ${JSON.stringify(byKind)}`);
  if (o.dry) { for (const s of todo.slice(0, 15)) out(c.dim(`  ${s.key}  ${s.label}`)); if (todo.length > 15) out(c.dim(`  … ${todo.length - 15} more`)); return 0; }
  if (!todo.length) return 0;
  const { tally, left } = await mineSources(cfg, db, todo, { jobs: o.jobs || 3, budget: o.budget ?? Infinity, deadline: o.deadline ?? Infinity, awakeMs: o.awakeMs ?? Infinity, engine: o.engine, dry: o.dry, log });
  out(`Mined: ${JSON.stringify(tally)}${left > 0 ? ` · ${left} sources left for the next run` : ''}`);
  return tally.failed && !tally.chunks ? 1 : 0;
}

// While old history is still unread, nights work harder; once caught up they drop back to a light run.
function backlog() { const cfg = loadConfig(); try { return pending(cfg, collect(cfg)).length > 50; } catch { return false; } }

async function cmdNightly(o) {
  const cfg = loadConfig();
  const release = lock(cfg.work);
  if (!release) { err('another nightly run is in progress'); return 0; }
  const t0 = Date.now();
  const stamp = () => `=== ${new Date().toTimeString().slice(0, 8)}`;
  try {
    let failed = null;
    const step = async (name, fn) => { out(`${stamp()} ${name}`); try { await fn(); } catch (e) { failed ||= `${name}: ${e.message.split('\n')[0]}`; err(c.red(`${name} failed: ${e.message.split('\n')[0]}`)); } };
    if (!o.noMine) await step('mine', async () => { const cfg2 = loadConfig(); await mineIncremental(cfg2, openIndex(cfg2), { all: true, budget: o.budget ?? (backlog() ? 400 : 150), awakeMs: (o.maxMins ?? 45) * 60000, jobs: backlog() ? 3 : 2, quiet: true, locked: true }); });
    await step('grade', () => cmdGrade({}));
    await step('classify', () => cmdClassify({}));
    await step('catalog', () => cmdCatalog());
    let sync = {};
    await step('sync', async () => { sync = syncVault(cfg, { push: !o.noPush, message: `Nightly ${new Date().toISOString().slice(0, 10)}` }); out(JSON.stringify(sync)); if (sync.pushError) throw new Error(`push: ${sync.pushError}`); });
    const dbEnd = openIndex(cfg);
    const s = stats(dbEnd);
    checkpoint(dbEnd);
    writeState({ nightlyAt: new Date().toISOString(), nightlyError: failed, nightlySecs: Math.round((Date.now() - t0) / 1000), cards: s.total, blocked: sync.blocked || [] });
    out(`${stamp()} done in ${Math.round((Date.now() - t0) / 1000)}s, ${s.total} cards${failed ? c.red(` · ${failed}`) : ''}`);
    return failed ? 1 : 0;
  } finally { release(); }
}

function cmdSync(o) {
  const r = syncVault(loadConfig(), { push: !o.noPush });
  if (r.error) { err(c.red(r.error)); return 1; }
  out(`${r.files} files · ${r.committed ? 'committed' : 'nothing to commit'} · ${r.pushed ? 'pushed' : r.pushError ? c.red(`push failed: ${r.pushError}`) : 'nothing to push'}`);
  for (const b of r.blocked) out(c.red(`blocked (credential-shaped text): ${b}`));
  return r.pushError || r.blocked.length ? 1 : 0;
}

function cmdSchedule(o) {
  if (o._[1] === 'remove') { scheduleRemove(); out('Nightly job removed.'); return 0; }
  scheduleInstall({ hour: o.hour ?? 3, minute: o.minute ?? 30 });
  out(`Nightly job installed (${String(o.hour ?? 3).padStart(2, '0')}:${String(o.minute ?? 30).padStart(2, '0')} daily): ${PLIST}\nRemove with: pond schedule remove. Run it now with: launchctl kickstart gui/${process.getuid()}/com.pond.nightly`);
  return 0;
}

function cmdHook(o) {
  if (o._[1] === 'remove') { out(hookRemove() ? 'SessionEnd hook removed.' : 'No Pond hook was installed.'); return 0; }
  const r = hookInstall();
  out(`${r.added ? 'SessionEnd hook added to ~/.claude/settings.json' : 'SessionEnd hook already installed'}: ${r.file}`);
  return 0;
}

function cmdCheck() {
  const { count, problems } = checkVault(loadConfig().vault);
  for (const p of problems) {
    out(c.bold(p.file));
    for (const e of p.errors) out(`  ${c.red('error')}   ${e}`);
    for (const x of p.warnings) out(`  ${c.yellow('warn')}    ${x}`);
  }
  const errs = problems.reduce((n, p) => n + p.errors.length, 0);
  out(`${count} cards, ${errs} errors, ${problems.reduce((n, p) => n + p.warnings.length, 0)} warnings`);
  return errs ? 1 : 0;
}

function cmdInit(o) {
  const vault = path.resolve(o._[1] || loadConfig().vault);
  fs.mkdirSync(vault, { recursive: true });
  for (const t of ['repo', 'technique', 'asset', 'system', 'invention', 'recipe']) fs.mkdirSync(path.join(vault, t), { recursive: true });
  const readme = path.join(vault, 'README.md');
  if (!fs.existsSync(readme)) fs.writeFileSync(readme, '# Pond vault\n\nPrivate content for [pond](https://github.com/): one markdown card per item in `repo/`, `technique/`, `asset/`, `system/`, `invention/`, `recipe/`. Edit freely; run `pond check` after.\n');
  fs.writeFileSync(path.join(vault, '.gitignore'), '.DS_Store\n');
  if (!fs.existsSync(path.join(vault, '.git'))) execFileSync('git', ['init', '-q'], { cwd: vault });
  fs.mkdirSync(POND_HOME, { recursive: true });
  const cfgFile = path.join(POND_HOME, 'config.json');
  let user = {};
  try { user = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); } catch {}
  fs.writeFileSync(cfgFile, JSON.stringify({ ...user, vault }, null, 2) + '\n');
  out(`Vault ready: ${vault}`);
}

// Repos that match searches but are not building blocks for Pond: engine-locked, scrapers, tutorials in one-off formats.
const JUNK = /\b(unity|unreal|godot|roblox|minecraft|tiktok|douyin|bilibili|downloader?|crack|keygen|leetcode|interview|cheat ?sheet|wechat|telegram bot|discord bot)\b/i;

async function cmdDiscover(o) {
  const cfg = loadConfig();
  const queries = o._.slice(1);
  if (!queries.length) { err('Usage: pond discover "<github search words>" [--stars 300] [--lang js] [-n 10] [--add]'); return 2; }
  const db = openIndex(cfg);
  const seen = new Set();
  const fresh = [];
  for (const q of queries) {
    let hits;
    try { hits = searchGithub(q, { minStars: o.stars ?? 300, language: o.lang, limit: 30 }); } catch (e) { err(c.red(`search "${q}" failed: ${e.message.split('\n')[0]}`)); continue; }
    for (const h of hits) {
      if (seen.has(h.url) || findBySource(db, h.url) || JUNK.test(`${h.name} ${h.description}`) || !worthDigesting(h)) continue;
      seen.add(h.url);
      fresh.push({ ...h, q });
    }
  }
  fresh.sort((a, b) => b.stars - a.stars);
  const top = fresh.slice(0, o.n || 15);
  if (!top.length) { if (!o.quiet) out(c.dim('Nothing new that clears the quality bar.')); return 0; }
  if (!o.quiet) for (const h of top) out(`${c.bold(h.name)}  ${c.dim(`★${h.stars} · ${h.license} · pushed ${h.pushedAt.slice(0, 10)}`)}\n  ${h.description.slice(0, 120)}\n  ${c.dim(h.url)}`);
  if (!o.addTop) { out(c.dim(`\n${top.length} new candidates. Add them all with the same command plus --add, or: pond add <url>`)); return 0; }
  const results = await pool(top, o.jobs || 3, async (h) => {
    const r = await addOne(cfg, db, h.url, o);
    err(`${{ added: c.green('added '), exists: c.dim('exists'), failed: c.red('failed') }[r.status]} ${r.id || h.name} ${r.error ? c.dim(r.error) : ''}`);
    return r;
  });
  const n = results.filter((r) => r.status === 'added').length;
  err(c.dim(`${n} added`));
  return n;
}

function patchCardFile(file, patch) {
  const card = parseCard(fs.readFileSync(file, 'utf8'));
  Object.assign(card.meta, patch);
  fs.writeFileSync(file, serializeCard(card));
}

async function cmdGrade(o) {
  const cfg = loadConfig();
  const cards = readVault(cfg.vault).filter((c) => c.meta.type && parseGithubUrl(c.meta.source || '') && (o.force || c.meta.score == null));
  err(c.dim(`grading ${cards.length} repo cards from live GitHub data…`));
  let done = 0, failed = 0;
  await pool(cards, 4, async (card) => {
    try {
      const f = githubFacts(parseGithubUrl(card.meta.source), { light: true });
      const q = scoreRepo({ stars: f.stars, pushedAt: f.pushedAt, license: f.license, archived: f.archived });
      const patch = { ...q, stars: f.stars, pushed: String(f.pushedAt).slice(0, 10), graded: new Date().toISOString().slice(0, 10) };
      if (f.license !== 'unknown' && (!card.meta.license || card.meta.license === 'unknown')) patch.license = f.license;
      if (f.archived) patch.status = card.meta.status === 'verified' ? 'verified' : 'stale';
      patchCardFile(card.file, patch);
      done++;
    } catch (e) { failed++; err(c.red(`  ${card.meta.id}: ${e.message.split('\n')[0].slice(0, 100)}`)); }
  });
  out(`graded ${done}, failed ${failed}`);
  return 0;
}

async function cmdClassify(o) {
  const cfg = loadConfig();
  const todo = readVault(cfg.vault).filter((c) => c.meta.id && (o.force || !c.meta.category));
  if (!todo.length) { out('Every card already has a category.'); return 0; }
  err(c.dim(`classifying ${todo.length} cards…`));
  const batches = [];
  for (let i = 0; i < todo.length; i += 30) batches.push(todo.slice(i, i + 30));
  const system = `You file cards into a library. Assign each card exactly one category key from this list, by what the thing is mainly for:\n${categoryList()}\n\nReturn only one JSON object mapping card id to category key, e.g. {"some-id":"shaders"}. Every id must appear.`;
  let done = 0;
  await pool(batches, 3, async (batch) => {
    const user = batch.map((x) => `${x.meta.id} | ${x.meta.title} | ${x.meta.summary} | tags: ${(x.meta.tags || []).join(', ')}`).join('\n');
    try {
      const { text } = await askModel(cfg, { system, user });
      const map = extractJSON(text);
      for (const x of batch) { const cat = normalizeCategory(map[x.meta.id]); if (cat) { patchCardFile(x.file, { category: cat }); done++; } }
    } catch (e) { err(c.red(`batch failed: ${e.message.split('\n')[0]}`)); }
  });
  out(`classified ${done} of ${todo.length}`);
  return 0;
}

function cmdBrowse(o) {
  const db = openIndex(loadConfig());
  const cat = o._[1] || o.category;
  if (!cat) {
    for (const r of browse(db)) out(`${c.bold((r.category || 'other').padEnd(18))} ${String(r.n).padStart(4)} cards   avg score ${r.avg ?? '-'}   ${c.dim(CATEGORIES[r.category] || '')}`);
    return 0;
  }
  if (!normalizeCategory(cat)) { err(`Unknown category "${cat}". Run: pond browse`); return 1; }
  for (const r of browse(db, cat, { limit: o.n || 10, type: o.type })) out(line(r) + '\n');
  return 0;
}

async function cmdGrow(o) {
  const cfg = loadConfig();
  const usedFile = path.join(POND_HOME, 'grow-used.json');
  let used = [];
  try { used = JSON.parse(fs.readFileSync(usedFile, 'utf8')); } catch {}
  const rounds = o.rounds || 3;
  let total = 0;
  for (let r = 1; r <= rounds; r++) {
    const db = openIndex(cfg);
    const freq = new Map();
    for (const row of db.prepare('select tags, score from cards where coalesce(score,0) >= 55').all()) for (const t of row.tags.split(' ').filter((x) => x.length > 2)) freq.set(t, (freq.get(t) || 0) + 1);
    const queries = [...freq.entries()].filter(([t]) => !used.includes(t)).sort((a, b) => b[1] - a[1]).slice(0, o.n || 20).map(([t]) => t);
    if (!queries.length) { err(c.dim('no new tags to explore')); break; }
    err(c.bold(`round ${r}/${rounds}`) + c.dim(`  exploring: ${queries.join(', ')}`));
    let added = 0;
    for (const q of queries) {
      used.push(q);
      fs.writeFileSync(usedFile, JSON.stringify(used));
      added += await cmdDiscover({ ...o, _: ['discover', q.replace(/-/g, ' ')], addTop: true, quiet: true, n: 6, jobs: 3, by: 'claude', stars: o.stars ?? 1500 });
    }
    total += added;
    err(c.green(`round ${r}: +${added}`));
    if (added < 5) break;
  }
  out(`grow finished: +${total} cards`);
  return 0;
}

async function pool(items, jobs, fn) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(jobs, items.length) }, async () => {
    while (next < items.length) { const i = next++; results[i] = await fn(items[i], i); }
  }));
  return results;
}

async function addOne(cfg, db, url, o, text) {
  const dup = findBySource(db, url);
  if (dup && !o.dry) return { url, status: 'exists', id: path.basename(dup.file, '.md') };
  try {
    const { card, engine } = await digest(cfg, url, { text, engine: o.engine, type: o.type, addedBy: o.by || 'user' });
    if (o.dry) return { url, status: 'dry', card, engine };
    let id = card.meta.id;
    const taken = (x) => getCard(db, x) || fs.existsSync(path.join(cfg.vault, card.meta.type, `${x}.md`));
    for (let n = 2; taken(id); n++) id = `${card.meta.id}-${n}`;
    card.meta.id = id;
    writeCard(cfg.vault, card);
    return { url, status: 'added', id, engine, card };
  } catch (e) { return { url, status: 'failed', error: e.message.split('\n')[0] }; }
}

async function cmdAdd(o) {
  const cfg = loadConfig();
  if (!fs.existsSync(cfg.vault)) { err(`No vault at ${cfg.vault}. Run: pond init`); return 1; }
  let urls = o._.slice(1);
  if (o.file) urls.push(...fs.readFileSync(o.file, 'utf8').split('\n').map((l) => l.trim()).filter((l) => /^https?:\/\//.test(l)));
  let text;
  if (!process.stdin.isTTY && !urls.length && !o.file) {
    text = fs.readFileSync(0, 'utf8').trim();
    const m = text.match(/^https?:\/\/\S+$/);
    if (m) { urls = [text]; text = undefined; } else if (o.source) urls = [o.source]; else { err('Pasted text needs --source <url>'); return 2; }
  }
  urls = [...new Set(urls.map((u) => u.trim()))];
  if (!urls.length) { err('Usage: pond add <url> [url…]'); return 2; }
  const db = openIndex(cfg);
  let failed = 0;
  const results = await pool(urls, o.jobs || 1, async (u) => {
    const r = await addOne(cfg, db, u, o, text);
    const tag = { added: c.green('added '), exists: c.dim('exists'), failed: c.red('failed'), dry: c.cyan('dry   ') }[r.status];
    err(`${tag} ${r.id || ''} ${c.dim(r.status === 'failed' ? `${u} · ${r.error}` : r.engine ? `(${r.engine})` : '')}`);
    return r;
  });
  failed = results.filter((r) => r.status === 'failed').length;
  if (o.dry) for (const r of results) if (r.card) out(`${JSON.stringify(r.card.meta, null, 1)}\n\n${r.card.body}`);
  err(c.dim(`${results.filter((r) => r.status === 'added').length} added, ${results.filter((r) => r.status === 'exists').length} already there, ${failed} failed`));
  return failed && failed === results.length ? 1 : 0;
}

export async function main(argv) {
  let o;
  try { o = parse(argv); } catch (e) { err(c.red(e.message)); return 2; }
  const cmd = o._[0];
  if (o.help || !cmd || cmd === 'help') { out(HELP); return 0; }
  try {
    switch (cmd) {
      case 'search': case 's': return cmdSearch(o);
      case 'get': return cmdGet(o);
      case 'list': case 'ls': return cmdList(o) ?? 0;
      case 'status': return cmdStatus() ?? 0;
      case 'check': return cmdCheck();
      case 'init': return cmdInit(o) ?? 0;
      case 'rules': { for (const r of (o._[1] === 'remove' ? uninstall() : install())) out(`${r.status.padEnd(18)} ${r.file}`); return 0; }
      case 'grade': return await cmdGrade(o);
      case 'classify': return await cmdClassify(o);
      case 'browse': return cmdBrowse(o);
      case 'catalog': return cmdCatalog();
      case 'learn': return cmdLearn(o);
      case 'use': { const r = recordUse(loadConfig(), openIndex(loadConfig()), { id: o._[1], outcome: o._[2], note: o._.slice(3).join(' '), project: o.project, agent: o.by }); if (r.error) { err(r.error); return 1; } out(`Recorded. grade ${r.grade || '-'} status ${r.status}`); return 0; }
      case 'mine': return await cmdMine(o);
      case 'nightly': return await cmdNightly(o);
      case 'sync': return cmdSync(o);
      case 'schedule': return cmdSchedule(o);
      case 'hook': return cmdHook(o);
      case 'grow': return await cmdGrow(o);
      case 'add': return await cmdAdd(o);
      case 'discover': return await cmdDiscover(o);
      case 'mcp': serve(); return new Promise(() => {});
      case 'reindex': { const cfg = loadConfig(); fs.rmSync(cfg.db, { force: true }); out(`Indexed ${stats(openIndex(cfg)).total} cards`); return 0; }
      default: err(`Unknown command "${cmd}". Run pond --help`); return 2;
    }
  } catch (e) { err(c.red(e.message)); return 1; }
}

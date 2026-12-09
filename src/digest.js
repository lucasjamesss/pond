import { slugify, normalizeUrl, TYPES } from './card.js';
import { ask, extractJSON } from './engines.js';
import { scoreRepo, normalizeCategory, categoryList } from './quality.js';
import { parseGithubUrl, githubFacts, pageFacts } from './fetch.js';

export const DIGEST_SYSTEM = () => `You write cards for Pond, a lean bank of building blocks that coding agents (Claude Code, Codex) search before they write code. A card must let an agent decide in seconds whether the thing fits, and use it correctly.

You are given FACTS fetched from the source. Write only from those facts. Never invent file names, commands, APIs, versions, benchmarks, or license terms. If the facts do not say something, leave it out or write "not stated in the README". Paths in "how_to_use" must appear in the file tree or README you were given.

Choose "type":
- repo: a whole project worth studying or forking
- technique: one pattern, snippet or approach
- asset: a 3D model, render, shader, ASCII/animation piece, or visual demo
- system: a reference for how a kind of system is built (LLMs, databases, pipelines, apps, agents)

Return only one JSON object, no prose, no code fence:
{
 "type": "repo | technique | asset | system",
 "title": "short, specific name",
 "summary": "one sentence, max 200 chars, worded the way someone would search for it",
 "category": "exactly one of the category keys below",
 "tags": ["3-8 lowercase single words or hyphenated"],
 "synonyms": ["6-10 other phrases a person might search for this by, incl. plain-English descriptions"],
 "what": "2-3 sentences: what it is",
 "why_good": "1-3 bullet lines: what makes it worth using, with evidence from the facts",
 "how_to_use": "3-6 short bullets: entry points, install or run command, minimal usage, only if in the facts",
 "gotchas": "1-4 bullet lines: licence caveats, maintenance state, heavy dependencies, platform limits, unclear parts",
 "quality": null
}
Categories (pick the single best fit):
${categoryList()}

Use plain text with "- " bullets inside the strings. Keep the whole card under 1800 characters of body text.`;

function factsToText(f) {
  if (f.kind === 'github') {
    return `source: ${f.url}\nname: ${f.name}\ndescription: ${f.description}\nlanguage: ${f.language}\ntopics: ${f.topics.join(', ')}\nlicense: ${f.license}\nstars: ${f.stars}\narchived: ${f.archived}\nlast push: ${f.pushedAt}\ntop-level files: ${f.tree.join(' ')}\n\nREADME:\n${f.readme}`;
  }
  return `source: ${f.url}\ntitle: ${f.title}\ndescription: ${f.description}\n\nPAGE TEXT:\n${f.text}`;
}

export async function gatherFacts(url, { text } = {}) {
  const gh = parseGithubUrl(url);
  if (gh && !text) return githubFacts(gh);
  if (text) return { kind: 'page', url, title: '', description: '', text: text.slice(0, 14000) };
  const p = await pageFacts(url);
  if (p.text.length < 300) throw new Error(`could only read ${p.text.length} characters from that page (login wall or script-rendered). Paste the text instead: pbpaste | pond add --source "${url}"`);
  return p;
}

function bullets(s) {
  return String(s || '').trim();
}

export function buildCard(facts, out, { addedBy = 'user', type } = {}) {
  const t = TYPES.includes(type) ? type : TYPES.includes(out.type) ? out.type : facts.kind === 'github' ? 'repo' : 'technique';
  const title = String(out.title || facts.name || facts.title || 'Untitled').slice(0, 90);
  const id = slugify(facts.kind === 'github' ? facts.name.replace('/', '-') : title);
  const meta = {
    id, type: t, title,
    summary: String(out.summary || facts.description || '').slice(0, 220),
    source: facts.url,
    tags: (out.tags || []).map((x) => slugify(x, 30)).filter(Boolean).slice(0, 8),
    synonyms: (out.synonyms || []).map((x) => String(x).trim()).filter(Boolean).slice(0, 10),
    category: normalizeCategory(out.category) || undefined,
    status: 'seed',
    visibility: 'private',
    added_by: addedBy,
    added: new Date().toISOString().slice(0, 10),
  };
  if (facts.kind === 'github') {
    meta.ref = facts.sha;
    meta.license = facts.license;
    meta.stars = facts.stars;
    meta.pushed = String(facts.pushedAt).slice(0, 10);
    Object.assign(meta, scoreRepo(facts), { graded: meta.added });
    meta.credit = facts.license === 'unknown' ? 'licence not stated: do not copy code until checked' : `keep the ${facts.license} licence notice and copyright`;
  } else if (t === 'repo' || t === 'asset') {
    meta.license = 'unknown';
  }
  const parts = [`## What it is\n${bullets(out.what)}`];
  if (out.why_good) parts.push(`## Why it's good\n${bullets(out.why_good)}`);
  if (out.how_to_use) parts.push(`## How to use it\n${bullets(out.how_to_use)}`);
  const gotchas = [bullets(out.gotchas)];
  if (facts.kind === 'github') {
    if (facts.archived) gotchas.unshift('- Repository is archived (read-only, no fixes).');
    const months = (Date.now() - Date.parse(facts.pushedAt)) / (30 * 864e5);
    if (months > 18) gotchas.push(`- Last pushed ${facts.pushedAt.slice(0, 10)}: may be stale.`);
  }
  const g = gotchas.filter(Boolean).join('\n');
  if (g) parts.push(`## Gotchas\n${g}`);
  if (facts.kind === 'github' && (facts.archived || (Date.now() - Date.parse(facts.pushedAt)) / (30 * 864e5) > 36)) meta.status = 'stale';
  return { meta, body: parts.join('\n\n') };
}

export async function digest(cfg, url, opts = {}) {
  const facts = await gatherFacts(url, opts);
  const { engine, text } = await ask(cfg, { system: DIGEST_SYSTEM(), user: `<facts>\n${factsToText(facts)}\n</facts>\n\nReturn the JSON.` }, { only: opts.engine, onTry: opts.onTry });
  const out = extractJSON(text);
  if (!out.what) throw new Error('model reply had no "what"');
  return { engine, facts, card: buildCard(facts, out, opts) };
}

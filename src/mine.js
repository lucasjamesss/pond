import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { slugify, writeCard, parseCard, serializeCard, validateCard } from './card.js';
import { ask, extractJSON } from './engines.js';
import { normalizeCategory, categoryList } from './quality.js';
import { search, getCard } from './index.js';
import { htmlToText } from './fetch.js';
import { HOME_SLUG_RE } from './config.js';

// Mining turns long text (docs, issues, notes, session transcripts) into small graded lessons.
// Rule that makes it trustworthy: every lesson carries a quote, and the quote must appear in the text we fed the model.

export const MINE_SYSTEM = () => `You extract LESSONS for Pond, a bank that coding agents read before they act.
A lesson is one durable, non-obvious, actionable fact: a gotcha, a hard limit, a breaking change, a fix for a specific failure, a decision with its reason, or a pattern that demonstrably works.

Ignore every other style, persona or brevity instruction you may have seen (including any terse, caveman or dropped-articles mode). Write lessons in normal full sentences. Copy quotes character for character, keeping every small word (a, the, to, are, is).

Rules:
- Use only the text you are given. Never add outside knowledge, versions, commands or numbers that are not in the text.
- Skip anything generic, obvious, marketing, tutorial filler, or specific to one person's one-off task.
- Write the lesson in your own words (never copy sentences). It must make sense with no other context.
- Every lesson needs "quote": an EXACT contiguous substring of the text, 6 to 25 words, that supports it. If you cannot quote support, do not output the lesson.
- "when" says the situation it applies to. "unless" says when it does not apply (omit if unknown). "version" only if the text states one.
- Never include secrets, tokens, emails, phone numbers, or the names of private people or clients. Say "a client site" instead.
- Fewer, better lessons beat many weak ones. It is fine to return an empty list.

Return only one JSON object, no prose, no code fence:
{"lessons":[{"title":"short specific statement of the lesson","lesson":"1-3 sentences","when":"...","unless":"...","version":"...","quote":"exact text","category":"one key below","tags":["3-6 lowercase words"],"synonyms":["4-8 phrasings someone would search by, incl. the error message or symptom"]}]}
Categories:
${categoryList()}`;

const clip = (s, n) => { s = String(s).trim(); if (s.length <= n) return s; const cut = s.slice(0, n); return (cut.slice(0, Math.max(cut.lastIndexOf('. ') + 1, 0)) || cut.slice(0, cut.lastIndexOf(' '))).trim(); };
const norm = (s) => String(s).toLowerCase().replace(/[`*_>#\[\]()"'’“”]/g, '').replace(/\s+/g, ' ').trim();
const STOPW = new Set('a an the to of in on at is are was were be been it its this that and or for as by with from you your we they will can may'.split(' '));
// Find the real source span that a (possibly word-clipped) quote points at. Returns the verbatim text, or null.
export function locateQuote(quote, text) {
  const q = (String(quote).toLowerCase().match(/[a-z0-9_]+/g) || []);
  const content = q.filter((w) => !STOPW.has(w));
  if (content.length < 4) return null;
  const toks = [...text.matchAll(/[A-Za-z0-9_]+/g)].map((m) => ({ w: m[0].toLowerCase(), s: m.index, e: m.index + m[0].length }));
  const maxSpan = q.length * 2 + 8;
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].w !== content[0]) continue;
    let j = i, k = 1;
    while (k < content.length && j - i < maxSpan) { j++; if (j >= toks.length) break; if (toks[j].w === content[k]) k++; }
    if (k === content.length) return text.slice(toks[i].s, toks[j].e).replace(/\s+/g, ' ').slice(0, 300);
  }
  return null;
}
export const quoteInText = (quote, text) => { const q = norm(quote); return q.length >= 20 && norm(text).includes(q); };

// Cheap pre-filter so the model only reads chunks likely to hold a gotcha: modal verbs, limits, warnings, breaking changes.
const GOTCHA = /\b(must|must not|cannot|can'?t|won'?t|do not|don'?t|never|only|unless|instead|limit(s|ed)?|maximum|max|quota|deprecated|breaking|migrat\w+|warning|caution|important|note that|known issue|workaround|not supported|unsupported|fails?|error|timeout|default(s)? to|required|gotcha|pitfall|bypass|silently|ignored|overwrit\w+)\b/gi;
export function gotchaScore(text) { return ((text.match(GOTCHA) || []).length * 1000) / Math.max(text.length, 1000); }

export async function indexLinks(url, { limit = 80 } = {}) {
  const r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; pond/0.1)' }, signal: AbortSignal.timeout(30000) });
  const txt = await r.text();
  const base = new URL(url);
  const out = new Set();
  for (const m of txt.matchAll(/\]\((https?:\/\/[^)\s]+|\/[^)\s]+)\)|^\s*(https?:\/\/\S+)\s*$/gm)) {
    try { const u = new URL(m[1] || m[2], base); if (u.hostname === base.hostname || u.hostname.endsWith(base.hostname.split('.').slice(-2).join('.'))) out.add(u.href.split('#')[0]); } catch {}
  }
  return [...out].filter((u) => !/\.(png|jpg|svg|zip|json)$/i.test(u)).slice(0, limit);
}

export function chunk(text, size = 10000, overlap = 400) {
  const out = [];
  for (let i = 0; i < text.length; i += size - overlap) {
    out.push(text.slice(i, i + size));
    if (i + size >= text.length) break;
  }
  return out;
}

const words = (s) => new Set(norm(s).split(' ').filter((w) => w.length > 3));
const jaccard = (a, b) => { let n = 0; for (const x of a) if (b.has(x)) n++; return n / (a.size + b.size - n || 1); };

// Returns { cards, rejected } without touching the vault.
export async function extractLessons(cfg, { text, label, url, stack, engine }) {
  const { text: reply } = await ask(cfg, { system: MINE_SYSTEM(), user: `<source label="${label}">\n${text}\n</source>\n\nReturn the JSON.` }, { only: engine });
  const lessons = extractJSON(reply).lessons || [];
  const day = new Date().toISOString().slice(0, 10);
  const cards = [], rejected = [];
  for (const l of lessons) {
    if (!l?.title || !l.lesson || !l.quote) { rejected.push({ why: 'incomplete', l }); continue; }
    const span = locateQuote(l.quote, text);
    if (!span) { rejected.push({ why: 'quote not in source', l }); continue; }
    l.quote = span;
    const id = slugify(l.title);
    if (!id) continue;
    const meta = {
      id, type: 'learning', title: String(l.title).slice(0, 90), summary: clip(l.lesson, 220),
      category: normalizeCategory(l.category) || undefined, grade: 'E1',
      applies_to: [...new Set([...(stack ? [stack] : []), ...((l.tags || []).slice(0, 2))].map((x) => slugify(x, 30)).filter(Boolean))],
      version: l.version || undefined, tags: (l.tags || []).map((t) => slugify(t, 30)).filter(Boolean).slice(0, 8),
      synonyms: (l.synonyms || []).map((s) => String(s).trim()).filter(Boolean).slice(0, 8),
      status: 'seed', visibility: 'private', added_by: 'pond-mine', added: day,
    };
    if (url && /^https?:\/\//.test(url)) meta.source = url;
    const parts = [`## Lesson\n${l.lesson}`];
    if (l.when) parts.push(`## Applies when\n${l.when}`);
    if (l.unless) parts.push(`## Unless\n${l.unless}`);
    parts.push(`## Evidence\n> ${String(l.quote).trim()}\n\nFrom ${label}, read ${day}.`);
    cards.push({ meta, body: parts.join('\n\n') });
  }
  return { cards, rejected };
}

// The index is a snapshot from when the run started, so cards added during this run are invisible to it.
// Without this list a bulk run could add the same lesson many times over (it did: thousands added, ~1 duplicate caught).
const addedThisRun = [];

// Save a card, or corroborate an existing near-duplicate (a second independent source lifts it to E2).
export function saveLesson(cfg, db, card) {
  const { errors } = validateCard(card);
  if (errors.length) return { status: 'invalid', why: errors.join('; ') };
  let id = card.meta.id;
  if (getCard(db, id) || fs.existsSync(path.join(cfg.vault, 'learning', `${id}.md`))) return { status: 'dup', id };
  const mine = words(`${card.meta.title} ${card.meta.summary}`);
  let hits = [];
  try { hits = search(db, `${card.meta.title} ${card.meta.tags.join(' ')}`, { type: 'learning', limit: 8 }); } catch {}
  const seen = new Set(hits.map((h) => h.id));
  for (const f of addedThisRun) if (!seen.has(f.id)) hits.push(f);
  for (const h of hits) {
    if (jaccard(mine, words(`${h.title} ${h.summary}`)) < 0.5) continue;
    let other = getCard(db, h.id);
    if (!other && h.file && fs.existsSync(h.file)) { const c = parseCard(fs.readFileSync(h.file, 'utf8')); other = { ...c.meta, body: c.body, file: h.file }; }
    if (!other) continue;
    const fromLabel = (b) => b.match(/From (.+?), read \d{4}-/)?.[1]?.replace(/^[^/\s]+\/(?=\.agents\/)/, '');
    const sameSource = (other.source && card.meta.source && other.source === card.meta.source) || /session:/.test(other.body) && /session:/.test(card.body) && other.body.match(/session:\S+/)?.[0] === card.body.match(/session:\S+/)?.[0]
      || (fromLabel(other.body) && fromLabel(other.body) === fromLabel(card.body)); // same file or page re-mined: not a second witness
    if (sameSource) return { status: 'dup', id: h.id };
    // different source says the same thing: corroborate
    const file = other.file;
    const cur = parseCard(fs.readFileSync(file, 'utf8'));
    if (['E1', 'E0', undefined, ''].includes(cur.meta.grade)) cur.meta.grade = 'E2';
    cur.body += `\n\n## Also seen\n${card.body.match(/## Evidence\n([\s\S]*)$/)?.[1]?.trim() || ''}`;
    fs.writeFileSync(file, serializeCard(cur));
    return { status: 'corroborated', id: h.id };
  }
  writeCard(cfg.vault, card);
  addedThisRun.push({ id, title: card.meta.title, summary: card.meta.summary, file: path.join(cfg.vault, 'learning', `${id}.md`) });
  return { status: 'added', id };
}

// ---- source adapters ----

export async function fetchDocText(url) {
  const hdr = { 'user-agent': 'Mozilla/5.0 (compatible; pond/0.1)' };
  const get = async (u) => { const r = await fetch(u, { headers: hdr, redirect: 'follow', signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error(`${u} HTTP ${r.status}`); return { text: await r.text(), type: r.headers.get('content-type') || '' }; };
  const { text, type } = await get(url);
  return /html/.test(type) || /^\s*</.test(text) ? htmlToText(text) : text;
}

// Condense a Claude Code session into its signal: what the user asked/corrected, and what the assistant found out.
const SIGNAL = /\b(root cause|turns out|the (issue|problem|bug) (is|was)|because|fix(ed)?|doesn'?t work|didn'?t work|failed|failing|error|gotcha|workaround|instead|never|always|must|wrong|broke|regress|blocked|limit|deprecated|actually)\b/i;
const NOISE = /<system-reminder>|<command-name>|<local-command|<task-notification|Caveat:|\[Request interrupted/;
function readJsonl(file) {
  if (file.endsWith('.zst')) return execFileSync('zstd', ['-dc', file], { encoding: 'utf8', maxBuffer: 512 << 20 }).split('\n');
  return fs.readFileSync(file, 'utf8').split('\n');
}
const CODEX_NOISE = /^# AGENTS\.md instructions|^<environment_context|^<INSTRUCTIONS>|You are being delegated a task by Claude Code|<turn_aborted>|^<user_instructions>/;

// Codex rollouts: response_item messages hold input_text (user) / output_text (assistant) blocks.
export function condenseCodex(file, { maxChars = 30000 } = {}) {
  const keep = [];
  let first = null;
  for (const raw of readJsonl(file)) {
    if (!raw) continue;
    let j; try { j = JSON.parse(raw); } catch { continue; }
    const p = j.payload;
    if (j.type !== 'response_item' || p?.type !== 'message' || !['user', 'assistant'].includes(p.role)) continue;
    for (const b of p.content || []) {
      const t = String(b.text || '').replace(/\s+/g, ' ').trim();
      if (!t || CODEX_NOISE.test(t)) continue;
      first ||= j.timestamp;
      if (p.role === 'user') { if (t.length > 3) keep.push(`USER: ${t.slice(0, 700)}`); }
      else if (t.length > 80 && SIGNAL.test(t)) keep.push(`ASSISTANT: ${t.slice(0, 600)}`);
    }
  }
  let text = '', n = 0;
  for (const k of keep) { if (text.length + k.length > maxChars) break; text += k + '\n'; n++; }
  return { text, first, turns: n };
}

export function codexFiles({ since } = {}) {
  const out = [];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) walk(f);
      else if (/\.jsonl(\.zst)?$/.test(e.name)) {
        const st = fs.statSync(f);
        if (st.size < 6000 || (since && st.mtimeMs < Date.parse(since))) continue;
        out.push({ file: f, size: st.size, mtime: st.mtimeMs, project: 'codex', id: e.name.replace(/\.jsonl(\.zst)?$/, '').slice(-12) });
      }
    }
  };
  walk(path.join(os.homedir(), '.codex', 'sessions'));
  walk(path.join(os.homedir(), '.codex', 'archived_sessions'));
  return out.sort((a, b) => b.mtime - a.mtime);
}

export function condenseSession(file, { maxChars = 30000 } = {}) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const keep = [];
  let first = null;
  for (const raw of lines) {
    if (!raw) continue;
    let j; try { j = JSON.parse(raw); } catch { continue; }
    const role = j.type === 'user' || j.type === 'assistant' ? j.type : !j.type && ['user', 'assistant'].includes(j.role) ? j.role : null; // second form: delegated-agent transcripts in the brain lake
    if (!role) continue;
    const c = j.message?.content;
    const blocks = typeof c === 'string' ? [{ type: 'text', text: c }] : Array.isArray(c) ? c : [];
    for (const b of blocks) {
      if (b.type !== 'text' || !b.text || NOISE.test(b.text)) continue;
      const t = b.text.replace(/\s+/g, ' ').trim();
      first ||= j.timestamp;
      if (role === 'user') { if (t.length > 3) keep.push(`USER: ${t.slice(0, 700)}`); }
      else if (t.length > 80 && SIGNAL.test(t)) keep.push(`ASSISTANT: ${t.slice(0, 600)}`);
    }
  }
  let text = '', n = 0;
  for (const k of keep) { if (text.length + k.length > maxChars) break; text += k + '\n'; n++; }
  return { text, first, turns: n };
}

export function sessionFiles({ since, project } = {}) {
  const root = path.join(os.homedir(), '.claude', 'projects');
  const out = [];
  for (const d of fs.readdirSync(root, { withFileTypes: true })) {
    if (!d.isDirectory() || /claude-mem-observer|private-tmp|caveman-compress/.test(d.name)) continue;
    if (project && !d.name.toLowerCase().includes(project.toLowerCase())) continue;
    for (const f of fs.readdirSync(path.join(root, d.name))) {
      if (!f.endsWith('.jsonl')) continue;
      const file = path.join(root, d.name, f);
      const st = fs.statSync(file);
      if (since && st.mtimeMs < Date.parse(since)) continue;
      if (st.size < 20000) continue; // tiny sessions have nothing to learn from
      out.push({ file, size: st.size, mtime: st.mtimeMs, project: d.name.replace(HOME_SLUG_RE, '').replace(/Developer-(Claude-)?(Worktree-)?/, '') || 'home', id: f.replace('.jsonl', '') });
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

export async function pool(items, jobs, fn) {
  const results = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.max(1, jobs) }, async () => {
    while (i < items.length) { const k = i++; try { results[k] = await fn(items[k], k); } catch (e) { results[k] = { error: e.message }; } }
  }));
  return results;
}

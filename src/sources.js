import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { chunk, condenseSession, condenseCodex, sessionFiles, codexFiles, extractLessons, saveLesson, pool } from './mine.js';
import { redact } from './redact.js';
import { HOME_SLUG_RE } from './config.js';

// Every place Lucas's knowledge lives, read incrementally. A manifest remembers what was mined so each night only reads what is new.
// Order is priority: curated notes first, raw transcripts last (newest first), so a limited budget goes to the densest sources.

const HOME = os.homedir();
const CAMPAIGN_END = Date.parse('2026-11-04T18:05:00+11:00'); // everything older than this was mined by the hand-run campaigns
const ACTIVE_MS = 30 * 60 * 1000; // a transcript touched in the last 30 minutes is still being written

const manifestFile = (cfg) => path.join(cfg.work, 'mined.json');

export function loadManifest(cfg) {
  try { return JSON.parse(fs.readFileSync(manifestFile(cfg), 'utf8')); } catch { return null; }
}

// Merge-on-write so a session-end hook and the nightly job do not clobber each other.
export function markMined(cfg, key, entry) {
  fs.mkdirSync(cfg.work, { recursive: true });
  const m = loadManifest(cfg) || {};
  m[key] = { ...entry, at: new Date().toISOString() };
  const tmp = `${manifestFile(cfg)}.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(m));
  fs.renameSync(tmp, manifestFile(cfg));
}

// First run: record what the hand-run campaigns already covered (found from the labels on the lessons they wrote), so nothing is read twice.
export function adoptLegacy(cfg) {
  if (loadManifest(cfg)) return 0;
  const dir = path.join(cfg.vault, 'learning');
  const ids = new Set(), notes = new Set(), agentFiles = new Set();
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const body = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of body.matchAll(/From session:([^\s,]+)/g)) ids.add(m[1].replace(/^codex-/, 'codex:'));
    for (const m of body.matchAll(/From memory\/([^,\s]+\.md), read/g)) notes.add(m[1]);
    for (const m of body.matchAll(/From (\.agents\/[^,\s]+\.md), read/g)) agentFiles.add(path.basename(m[1]));
  }
  fs.mkdirSync(cfg.work, { recursive: true });
  const m = {};
  for (const id of ids) m[id.startsWith('codex:') ? id : `claude:${id}`] = { legacy: true };
  for (const n of notes) m[`note:${n}`] = { legacy: true };
  // .agents/*.md files the campaigns read under a bare label: skip same-named files that have not changed since
  for (const a of learningsSources()) if (agentFiles.has(path.basename(a.file)) && a.mtime <= CAMPAIGN_END) m[a.key] = { legacy: true };
  fs.writeFileSync(manifestFile(cfg), JSON.stringify(m));
  return Object.keys(m).length;
}

const sha = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);

// A source is { key, kind, sig, label, size?, mtime?, load() -> [{ text, label, key }] }.
function noteSources() {
  const dir = path.join(HOME, '.goldfish', 'memory');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.md') && f !== 'MEMORY.md' && f !== 'PERSONA.md').map((f) => {
    const file = path.join(dir, f);
    const st = fs.statSync(file);
    return { key: `note:${f}`, kind: 'note', file, mtime: st.mtimeMs, sig: String(st.size) + ':' + String(Math.round(st.mtimeMs)), label: `memory/${f}`,
      load: () => chunk(redact(fs.readFileSync(file, 'utf8')), 10000, 400).slice(0, 6).map((t, i) => ({ text: t, label: `memory/${f}`, key: `${f}#${i}` })) };
  });
}

function learningsSources() {
  const out = [];
  const roots = [path.join(HOME, 'Developer'), HOME];
  for (const root of roots) {
    let dirs = []; try { dirs = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const d of dirs) {
      if (!d.isDirectory() || d.name.startsWith('.') && d.name !== '.agents') continue;
      const agents = path.join(root, d.name, '.agents');
      let files = []; try { files = fs.readdirSync(agents).filter((f) => f.endsWith('.md')); } catch { continue; }
      for (const f of files) {
        const file = path.join(agents, f);
        const st = fs.statSync(file);
        if (st.size < 400) continue;
        const label = `${d.name}/.agents/${f}`;
        out.push({ key: `agents:${label}`, kind: 'agents', file, mtime: st.mtimeMs, sig: `${st.size}:${Math.round(st.mtimeMs)}`, label,
          load: () => chunk(redact(fs.readFileSync(file, 'utf8')), 10000, 400).slice(0, 12).map((t, i) => ({ text: t, label, key: `${label}#${i}` })) });
      }
    }
  }
  return out;
}

// claude-mem keeps per-session summaries plus an observation stream; both are already distilled, so they make rich lesson sources.
function memSources() {
  const file = path.join(HOME, '.claude-mem', 'claude-mem.db');
  if (!fs.existsSync(file)) return [];
  let db;
  try { db = new DatabaseSync(file, { readOnly: true }); db.exec('pragma busy_timeout = 5000'); } catch { return []; }
  try {
    const sess = db.prepare(`select memory_session_id id, project, count(*) n, max(created_at_epoch) last from observations group by memory_session_id`).all();
    const sums = db.prepare(`select memory_session_id id, count(*) n, max(created_at_epoch) last from session_summaries group by memory_session_id`).all();
    const sumMap = new Map(sums.map((s) => [s.id, s]));
    const ids = new Map(sess.map((s) => [s.id, s]));
    for (const s of sums) if (!ids.has(s.id)) ids.set(s.id, { id: s.id, project: '?', n: 0, last: s.last });
    return [...ids.values()].map((s) => {
      const sm = sumMap.get(s.id);
      const label = `claude-mem/${s.project}-${String(s.id).slice(0, 8)}`;
      return { key: `mem:${s.id}`, kind: 'mem', mtime: s.last, sig: `${s.n}:${sm?.n || 0}:${s.last}`, label,
        load: () => {
          const d = new DatabaseSync(file, { readOnly: true });
          try {
            const parts = [];
            for (const r of d.prepare('select request, investigated, learned, completed, notes from session_summaries where memory_session_id = ? order by created_at_epoch').all(s.id))
              parts.push(['request', 'investigated', 'learned', 'completed', 'notes'].filter((k) => r[k]).map((k) => `${k}: ${r[k]}`).join('\n'));
            for (const r of d.prepare('select title, narrative, facts from observations where memory_session_id = ? order by created_at_epoch').all(s.id))
              parts.push([r.title, r.narrative, r.facts].filter(Boolean).join(' — '));
            return chunk(redact(parts.filter(Boolean).join('\n\n')), 10000, 400).slice(0, 5).map((t, i) => ({ text: t, label, key: `${label}#${i}` }));
          } finally { d.close(); }
        } };
    }).filter((s) => s.sig !== '0:0:0');
  } catch { return []; } finally { try { db.close(); } catch {} }
}

function claudeSources(opts) {
  return sessionFiles({ since: opts.since, project: opts.project }).map((f) => ({
    key: `claude:${f.id}`, kind: 'claude', file: f.file, size: f.size, mtime: f.mtime, sig: String(f.size), label: `session:${f.id} (project ${f.project})`,
    load: () => {
      const s = condenseSession(f.file, { maxChars: 60000 });
      return s.turns < 6 ? [] : chunk(redact(s.text), 12000, 0).slice(0, 5).map((t, i) => ({ text: t, label: `session:${f.id} (project ${f.project})`, key: `${f.id}#${i}` }));
    },
  }));
}

function codexSources(opts) {
  return codexFiles({ since: opts.since }).map((f) => ({
    key: `codex:${f.id}`, kind: 'codex', file: f.file, size: f.size, mtime: f.mtime, sig: String(f.size), label: `session:codex-${f.id}`,
    load: () => {
      const s = condenseCodex(f.file, { maxChars: 60000 });
      return s.turns < 6 ? [] : chunk(redact(s.text), 12000, 0).slice(0, 5).map((t, i) => ({ text: t, label: `session:codex-${f.id}`, key: `${f.id}#${i}` }));
    },
  }));
}

// The brain lake (~/.brain/lake) keeps copies of Claude Code transcripts whose originals were since deleted. Only those are read here;
// the rest are already covered by claudeSources. Each session can have several generation files (.gN.jsonl): the largest is the fullest.
function lakeSources() {
  const dir = path.join(HOME, '.brain', 'lake', 'cc_transcript');
  if (!fs.existsSync(dir)) return [];
  const have = new Set(sessionFiles({}).map((f) => f.id));
  try { for (const d of fs.readdirSync(path.join(HOME, '.claude', 'projects'))) for (const f of fs.readdirSync(path.join(HOME, '.claude', 'projects', d))) if (f.endsWith('.jsonl')) have.add(f.slice(0, -6)); } catch {}
  const best = new Map();
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.jsonl')) continue;
    const id = f.split('.')[0];
    if (have.has(id)) continue;
    const st = fs.statSync(path.join(dir, f));
    if (st.size < 20000) continue;
    if (!best.has(id) || st.size > best.get(id).size) best.set(id, { file: path.join(dir, f), size: st.size, mtime: st.mtimeMs });
  }
  return [...best].map(([id, f]) => ({ key: `claude:${id}`, kind: 'lake', file: f.file, size: f.size, mtime: f.mtime, sig: String(f.size), label: `session:${id} (brain lake)`,
    load: () => {
      const s = condenseSession(f.file, { maxChars: 60000 });
      return s.turns < 6 ? [] : chunk(redact(s.text), 12000, 0).slice(0, 5).map((t, i) => ({ text: t, label: `session:${id} (brain lake)`, key: `${id}#${i}` }));
    } }));
}

// A single transcript, e.g. handed over by the SessionEnd hook.
export function sessionSource(file) {
  const id = path.basename(file).replace(/\.jsonl$/, '');
  const st = fs.statSync(file);
  const project = path.basename(path.dirname(file)).replace(HOME_SLUG_RE, '').replace(/Developer-(Claude-)?(Worktree-)?/, '') || 'home';
  return { key: `claude:${id}`, kind: 'claude', file, size: st.size, mtime: st.mtimeMs, sig: String(st.size), label: `session:${id} (project ${project})`,
    load: () => {
      if (st.size < 20000) return [];
      const s = condenseSession(file, { maxChars: 60000 });
      return s.turns < 6 ? [] : chunk(redact(s.text), 12000, 0).slice(0, 5).map((t, i) => ({ text: t, label: `session:${id} (project ${project})`, key: `${id}#${i}` }));
    } };
}

export const KINDS = ['note', 'mem', 'agents', 'claude', 'codex', 'lake'];

export function collect(cfg, { kinds = KINDS, since, project } = {}) {
  const all = [];
  const add = (k, fn) => { if (kinds.includes(k)) try { all.push(...fn()); } catch {} };
  add('note', noteSources);
  add('mem', memSources);
  add('agents', learningsSources);
  add('claude', () => claudeSources({ since, project }).sort((a, b) => b.mtime - a.mtime));
  add('codex', () => codexSources({ since }).sort((a, b) => b.mtime - a.mtime));
  add('lake', () => lakeSources().sort((a, b) => b.mtime - a.mtime));
  return all;
}

// Which sources still need reading. Transcripts count as changed only once they grew meaningfully; curated notes on any edit.
export function pending(cfg, sources, { force } = {}) {
  const man = loadManifest(cfg) || {};
  const out = [];
  for (const s of sources) {
    const e = man[s.key];
    if (!force && ['claude', 'codex', 'lake'].includes(s.kind) && Date.now() - s.mtime < ACTIVE_MS) continue;
    if (!force && e) {
      if (e.legacy) { if (s.mtime <= CAMPAIGN_END) continue; }
      else if (['claude', 'codex', 'lake'].includes(s.kind)) { if (s.size <= (e.size || 0) * 1.3 + 5000) continue; }
      else if (e.sig === s.sig) continue;
    }
    out.push(s);
  }
  return out;
}

// Mine a list of sources. Progress is saved per source, so a crash or a budget stop loses nothing.
// Time the machine was actually awake. Timers do not fire during sleep, so a long gap between ticks is sleep and counts as one tick at most.
// A wall-clock deadline expired while the laptop slept at 03:30, so nightly runs mined one source and gave up.
export function awakeClock(tickMs = 15000) {
  let total = 0, last = Date.now();
  const bump = () => { const now = Date.now(); total += Math.min(Math.max(now - last, 0), tickMs * 2); last = now; };
  const timer = setInterval(bump, tickMs);
  timer.unref?.();
  return { ms: () => { bump(); return total; }, stop: () => clearInterval(timer) };
}

export async function mineSources(cfg, db, sources, { jobs = 3, budget = Infinity, deadline = Infinity, awakeMs = Infinity, maxStreak = 8, engine, dry, log = () => {} } = {}) {
  const clock = awakeMs === Infinity ? null : awakeClock();
  const tally = { sources: 0, chunks: 0, added: 0, corroborated: 0, dup: 0, invalid: 0, rejected: 0, failed: 0, skipped: 0 };
  let spent = 0;
  // Two brakes. deadline: a run never mines past its time budget (one night ran 8.5 hours).
  // streak: several failures in a row mean the engine is rate-limited or down, so stop spending quota on it.
  let streak = 0, stopped = null;
  const queue = [];
  for (const s of sources) {
    let chunks;
    try { chunks = s.load(); } catch (e) { log(`skip ${s.key}: ${e.message.split('\n')[0]}`); tally.skipped++; continue; }
    if (!chunks.length) { if (!dry) markMined(cfg, s.key, { sig: s.sig, size: s.size, added: 0, empty: true }); tally.skipped++; continue; }
    if (spent && spent + chunks.length > budget) break;
    spent += chunks.length;
    queue.push({ s, chunks });
  }
  await pool(queue, jobs, async ({ s, chunks }) => {
    let bad = 0, added = 0;
    if (stopped) return; // untouched: stays pending for the next run
    for (const j of chunks) {
      if (!stopped && Date.now() > deadline) stopped = 'time budget reached';
      if (!stopped && clock && clock.ms() > awakeMs) stopped = 'time budget reached';
      if (!stopped && streak >= maxStreak) stopped = `${streak} failures in a row`;
      if (stopped) { bad++; break; } // not marked mined, so the next run picks it up
      try {
        const { cards, rejected } = await extractLessons(cfg, { ...j, url: '', engine });
        tally.rejected += rejected.length;
        for (const card of cards) {
          if (dry) { log(`  ${card.meta.title}`); tally.added++; continue; }
          const r = saveLesson(cfg, db, card);
          tally[r.status] = (tally[r.status] || 0) + 1;
          if (r.status === 'added') added++;
        }
        tally.chunks++; streak = 0;
      } catch (e) { bad++; streak++; tally.failed++; log(`fail ${j.key}: ${e.message.split('\n')[0].slice(0, 120)}`); }
    }
    if (!dry && !bad) markMined(cfg, s.key, { sig: s.sig, size: s.size, added });
    tally.sources++;
    log(`${s.key}: ${chunks.length} chunks${bad ? `, ${bad} failed` : ''}`);
  });
  if (stopped) { tally.stopped = stopped; log(`stopped early: ${stopped}`); }
  return { tally, left: sources.length - tally.sources - tally.skipped };
}

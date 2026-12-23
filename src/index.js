import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readVault, validateCard, normalizeUrl, TYPES } from './card.js';

// Lessons rank by how well they are evidenced. <1 strengthens, >1 weakens (same convention as the score weight below).
// E1 is a single unconfirmed sighting. It ranks a little under a proven lesson, no more: in 60 graded searches these lessons were
// useful 44% of the time and repos 16%.
const GRADE_WEIGHT = { E4: 0.7, E3: 0.8, E2: 0.92, E1: 1.1, E0: 1.6 };
const STATUS_BOOST = { verified: 0.85, reviewed: 0.92, seed: 1, stale: 1.6, rejected: 8 };

function signature(vault) {
  let n = 0, newest = 0, size = 0;
  if (!fs.existsSync(vault)) return '0';
  for (const t of fs.readdirSync(vault, { withFileTypes: true })) {
    if (!t.isDirectory() || !TYPES.includes(t.name)) continue;
    for (const f of fs.readdirSync(path.join(vault, t.name))) {
      if (!f.endsWith('.md')) continue;
      const st = fs.statSync(path.join(vault, t.name, f));
      n++; newest = Math.max(newest, st.mtimeMs); size += st.size;
    }
  }
  return `v4:${n}:${Math.round(newest)}:${size}`;
}

// The SQLite file is a cache of the vault. It is rebuilt whenever the vault changes, never edited by hand.
export function openIndex(cfg) {
  fs.mkdirSync(path.dirname(cfg.db), { recursive: true });
  const db = new DatabaseSync(cfg.db);
  // The busy timeout does not cover the switch to WAL: two processes opening a new index together got "database is locked".
  // Retry it in short steps, for 20 seconds in all, so that a database that stays locked still ends in an error.
  db.exec('pragma busy_timeout = 100; pragma journal_size_limit = 16777216');
  for (const end = Date.now() + 20000; ;) {
    try { db.exec('pragma journal_mode = wal'); break; } catch (e) {
      if (Date.now() > end || !/locked|busy/i.test(e.message)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  db.exec('pragma busy_timeout = 20000');
  db.exec('create table if not exists meta(k text primary key, v text)');
  const sig = signature(cfg.vault);
  const have = db.prepare("select v from meta where k='sig'").get()?.v;
  if (have !== sig) rebuild(db, cfg.vault, sig);
  return db;
}

// Fold the write-ahead log back into the database file. Long-lived readers (the MCP servers) stop SQLite doing this on its own,
// and the log once grew larger than the database. Best effort: a busy reader just means it happens next time.
export function checkpoint(db) {
  try { db.exec('pragma wal_checkpoint(TRUNCATE)'); return true; } catch { return false; }
}

function rebuild(db, vault, sig) {
  // One writer at a time, and the schema change is inside the transaction. Two processes starting together (session-end hooks)
  // used to interleave drop/create and fail with "table cards already exists" or "no such table: fts".
  db.exec('begin immediate');
  try {
    if (db.prepare("select v from meta where k='sig'").get()?.v === sig) { db.exec('commit'); return; } // another process rebuilt it while we waited
    rebuildLocked(db, vault, sig);
    db.exec('commit');
  } catch (e) { try { db.exec('rollback'); } catch {} throw e; }
  checkpoint(db);
}

function rebuildLocked(db, vault, sig) {
  db.exec(`drop table if exists cards; drop table if exists fts;
    create table cards(id text primary key, type text, title text, summary text, source text, source_norm text, ref text, license text,
      status text, category text, grade text, score integer, quality integer, stars integer, tags text, synonyms text, links text, verified_on text, added text, file text, body text, meta text);
    create virtual table fts using fts5(id unindexed, title, summary, synonyms, tags, body, tokenize='porter unicode61');`);
  const ins = db.prepare('insert or replace into cards values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  const insF = db.prepare('insert into fts(id,title,summary,synonyms,tags,body) values(?,?,?,?,?,?)');
  for (const c of readVault(vault)) {
    const m = c.meta;
    if (c.parseError || !m.id || !m.type) continue;
    ins.run(m.id, m.type, m.title || '', m.summary || '', m.source || '', m.source ? normalizeUrl(m.source) : '', m.ref || '', m.license || '',
      m.status || 'seed', m.category || 'other', m.grade || '', m.score ?? null, m.quality ?? null, m.stars ?? null, (m.tags || []).join(' '), (m.synonyms || []).join(' | '), (m.links || []).join(' '),
      m.verified_on || '', m.added || '', c.file, c.body, JSON.stringify(m));
    insF.run(m.id, m.title || '', m.summary || '', (m.synonyms || []).join(' '), (m.tags || []).join(' '), c.body);
  }
  db.prepare("insert or replace into meta values('sig', ?)").run(sig);
}

const STOP = new Set('a an and the of for to in on with is it that this how what i me my want need find show get use using make build like some any'.split(' '));

export function ftsQuery(q) {
  const toks = String(q).toLowerCase().match(/[a-z0-9][a-z0-9.+#-]*/g) || [];
  const keep = toks.filter((t) => !STOP.has(t)).map((t) => t.replace(/[.+#-]+$/, '')).filter(Boolean);
  return [...new Set(keep.length ? keep : toks)].map((t) => `"${t.replace(/"/g, '')}"*`).join(' OR ');
}

const simWords = (r) => new Set(`${r.title} ${r.summary}`.toLowerCase().match(/[a-z0-9]{4,}/g) || []);
const overlap = (a, b) => { let n = 0; for (const x of a) if (b.has(x)) n++; return n / (Math.min(a.size, b.size) || 1); };

// Lessons that say the same thing in other words take one slot, not eight. The best-ranked one stays and counts the rest.
export function collapseSimilar(rows, threshold = 0.6) {
  const kept = [];
  for (const r of rows) {
    if (r.type !== 'learning') { kept.push(r); continue; }
    const w = simWords(r);
    const twin = kept.find((k) => k.type === 'learning' && overlap(w, k._w ||= simWords(k)) >= threshold);
    if (twin) { twin.similar = (twin.similar || 0) + 1; continue; }
    r._w = w; kept.push(r);
  }
  for (const k of kept) delete k._w;
  return kept;
}

export function search(db, q, { type, tag, status, category, limit = 8 } = {}) {
  const match = ftsQuery(q);
  if (!match) return [];
  const SQL = (extra) => `select c.id, c.type, c.title, c.summary, c.source, c.license, c.status, c.category, c.grade, c.score, c.quality, c.stars, c.tags, c.verified_on,
      bm25(fts, 0, 10, 6, 5, 4, 1) as rank from fts join cards c on c.id = fts.id where fts match ? ${extra} order by rank limit 60`;
  const rows = db.prepare(SQL(type ? 'and c.type = ?' : '')).all(...(type ? [match, type] : [match]));
  // Lessons outnumber building blocks ~14 to 1 and would fill every slot, so blocks (repos, techniques, assets, systems) get their own pass.
  if (!type) {
    const have = new Set(rows.map((r) => r.id));
    for (const r of db.prepare(SQL("and c.type != 'learning'")).all(match)) if (!have.has(r.id)) rows.push(r);
  }
  const ranked = rows
    .filter((r) => (!type || r.type === type) && (!category || r.category === category) && (!status || r.status === status) && (!tag || r.tags.split(' ').includes(tag.toLowerCase())))
    .map((r) => {
      // bm25 is negative; closer to zero is weaker. Multiply by a boost >1 to weaken, <1 to strengthen.
      // Relevance first, then quality: a 100-score card is weakened by 0.8x, a 0-score card by 1.3x. Unscored cards sit in the middle.
      const q = r.score != null ? 1.3 - r.score / 200 : r.type === 'learning' ? (GRADE_WEIGHT[r.grade] ?? 1.05) : 1.05;
      return { ...r, relevance: -r.rank / ((STATUS_BOOST[r.status] ?? 1) * q) };
    })
    .sort((a, b) => b.relevance - a.relevance);
  const all = collapseSimilar(ranked);
  if (type) return all.slice(0, limit);
  // Up to half the slots are held for building blocks that are a real match (at least half as relevant as the top hit,
  // so a gotcha query is not padded with unrelated repos), then best-first overall.
  const top = all[0]?.relevance || 0;
  const blocks = all.filter((r) => r.type !== 'learning' && r.relevance >= top * 0.5).slice(0, Math.ceil(limit / 2));
  const held = new Set(blocks.map((r) => r.id));
  const rest = all.filter((r) => !held.has(r.id)).slice(0, limit - blocks.length);
  return [...blocks, ...rest].sort((a, b) => b.relevance - a.relevance);
}

export function browse(db, category, { limit = 10, type } = {}) {
  if (!category) return db.prepare('select category, count(*) n, round(avg(score)) avg from cards group by category order by n desc').all();
  return db.prepare(`select id, type, title, summary, source, license, status, category, grade, score, quality, stars from cards where category = ? ${type ? 'and type = ?' : ''}
    order by (status='rejected'), (status='stale'), coalesce(score, 0) desc, coalesce(stars, 0) desc limit ?`).all(...(type ? [category, type, limit] : [category, limit]));
}

export function getCard(db, id) {
  const r = db.prepare('select * from cards where id = ?').get(id);
  if (!r) return null;
  return { ...r, meta: JSON.parse(r.meta) };
}

export function findBySource(db, url) {
  return db.prepare('select id, file from cards where source_norm = ?').get(normalizeUrl(url)) || null;
}

export function stats(db) {
  const by = (col) => Object.fromEntries(db.prepare(`select ${col} k, count(*) n from cards group by ${col}`).all().map((r) => [r.k, r.n]));
  return { total: db.prepare('select count(*) n from cards').get().n, byType: by('type'), byStatus: by('status') };
}

export function checkVault(vault) {
  const cards = readVault(vault);
  const ids = new Set(cards.map((c) => c.meta.id).filter(Boolean));
  const seen = new Map();
  const out = [];
  for (const c of cards) {
    const rel = path.relative(vault, c.file);
    if (c.parseError) { out.push({ file: rel, errors: [c.parseError], warnings: [] }); continue; }
    const v = validateCard(c, { file: c.file, ids });
    if (seen.has(c.meta.id)) v.errors.push(`duplicate id (also ${seen.get(c.meta.id)})`);
    seen.set(c.meta.id, rel);
    if (v.errors.length || v.warnings.length) out.push({ file: rel, ...v });
  }
  return { count: cards.length, problems: out };
}

// Learnings that point at a card (their `links` field holds the card ids they are about).
export function learningsAbout(db, id) {
  return db.prepare("select id, summary, status, grade from cards where type = 'learning' and (' ' || links || ' ') like ? order by (status='verified') desc, added desc limit 5").all(`% ${id} %`);
}

export function recentLearnings(db, limit = 10) {
  return db.prepare("select id, title, summary, status, category, added from cards where type = 'learning' order by added desc, id limit ?").all(limit);
}

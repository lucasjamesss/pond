import fs from 'node:fs';
import path from 'node:path';

export const TYPES = ['repo', 'technique', 'asset', 'system', 'invention', 'recipe', 'learning'];
export const VISIBILITY = ['private', 'public'];
export const STATUSES = ['seed', 'reviewed', 'verified', 'stale', 'rejected'];
// Serialisation order. Anything not listed is kept after these, so unknown fields survive a round trip.
export const FIELD_ORDER = ['id', 'type', 'title', 'summary', 'source', 'ref', 'license', 'credit', 'tags', 'synonyms',
  'category', 'grade', 'applies_to', 'version', 'status', 'visibility', 'contributor', 'score', 'pushed', 'graded', 'verified_on', 'verified_how', 'verified_env', 'quality', 'stars', 'links', 'added_by', 'added'];
const LIST_FIELDS = new Set(['tags', 'synonyms', 'links', 'applies_to']);
export const GRADES = ['E0', 'E1', 'E2', 'E3', 'E4'];
const NUM_FIELDS = new Set(['quality', 'stars', 'score']);

export function slugify(s, max = 60) {
  return String(s).toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '');
}

function parseValue(key, raw) {
  const v = raw.trim();
  if (LIST_FIELDS.has(key) || v.startsWith('[')) {
    if (v === '' || v === '[]') return [];
    try { const a = JSON.parse(v); if (Array.isArray(a)) return a.map(String); } catch {}
    return v.replace(/^\[|\]$/g, '').split(',').map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
  }
  if (v.startsWith('"')) { try { return JSON.parse(v); } catch {} }
  if (NUM_FIELDS.has(key)) { const n = Number(v); return v !== '' && Number.isFinite(n) ? n : null; }
  if (v === 'null' || v === '~') return '';
  return v.replace(/^'(.*)'$/, '$1');
}

export function parseCard(text) {
  const m = text.replace(/\r/g, '').match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) throw new Error('missing --- frontmatter');
  const meta = {};
  for (const line of m[1].split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const kv = line.match(/^([A-Za-z_][\w-]*):(.*)$/);
    if (!kv) throw new Error(`bad frontmatter line: ${line.slice(0, 60)}`);
    meta[kv[1]] = parseValue(kv[1], kv[2]);
  }
  return { meta, body: m[2].trim() };
}

function fmt(key, v) {
  if (Array.isArray(v)) return JSON.stringify(v);
  if (typeof v === 'number') return String(v);
  const s = String(v ?? '');
  return /^[\w./@+-][\w ./@+-]*$/.test(s) && !/^(null|~|true|false)$/i.test(s) && !/^\d+$/.test(s) || key === 'added' ? s : JSON.stringify(s);
}

export function serializeCard({ meta, body }) {
  const keys = [...FIELD_ORDER.filter((k) => k in meta), ...Object.keys(meta).filter((k) => !FIELD_ORDER.includes(k))];
  const lines = keys.filter((k) => meta[k] !== undefined && meta[k] !== null && meta[k] !== '' && !(Array.isArray(meta[k]) && !meta[k].length))
    .map((k) => `${k}: ${fmt(k, meta[k])}`);
  return `---\n${lines.join('\n')}\n---\n\n${body.trim()}\n`;
}

const NEEDS_SOURCE = new Set(['repo', 'asset', 'technique']);
const NEEDS_LICENSE = new Set(['repo', 'asset']);

// Returns { errors, warnings }. Errors block indexing; warnings are advice.
export function validateCard(card, { file, ids } = {}) {
  const errors = [], warnings = [];
  const m = card.meta;
  for (const k of ['id', 'type', 'title', 'summary']) if (!m[k]) errors.push(`missing ${k}`);
  if (m.type && !TYPES.includes(m.type)) errors.push(`bad type "${m.type}"`);
  if (m.status && !STATUSES.includes(m.status)) errors.push(`bad status "${m.status}"`);
  if (m.visibility && !VISIBILITY.includes(m.visibility)) errors.push(`bad visibility "${m.visibility}"`);
  if (m.id && m.id !== slugify(m.id)) errors.push(`id "${m.id}" is not a slug`);
  if (file && m.id && path.basename(file, '.md') !== m.id) errors.push(`id "${m.id}" does not match filename`);
  if (file && m.type && path.basename(path.dirname(file)) !== m.type) warnings.push(`file is not in ${m.type}/`);
  if (NEEDS_SOURCE.has(m.type) && !m.source) errors.push('missing source link');
  if (m.source && !/^https?:\/\//.test(m.source)) errors.push('source must be an http(s) link');
  if (NEEDS_LICENSE.has(m.type) && !m.license) errors.push('missing license (use "unknown" if you cannot tell)');
  if (m.license === 'unknown' || m.license === 'NOASSERTION') warnings.push('license unknown: do not reuse code until checked');
  if (m.quality != null && !(m.quality >= 1 && m.quality <= 5)) errors.push('quality must be 1-5');
  if (m.grade && !GRADES.includes(m.grade)) errors.push(`bad grade "${m.grade}" (E0-E4)`);
  if (m.type === 'learning' && m.grade && m.grade !== 'E0' && !/## Evidence/.test(card.body)) warnings.push('graded lesson has no Evidence section');
  if (m.type === 'learning' && !/## Lesson/.test(card.body)) errors.push('learning needs a "## Lesson" section');
  if (m.status === 'verified' && !(m.verified_on && m.verified_how)) errors.push('verified cards need verified_on and verified_how');
  if (!m.tags?.length) warnings.push('no tags');
  if (!m.synonyms?.length) warnings.push('no synonyms (search will miss alternate wording)');
  if ((m.summary || '').length > 220) warnings.push('summary over 220 chars');
  if (card.body.length > 6000) warnings.push('body over 6 KB: keep cards lean');
  if (ids) for (const l of m.links || []) if (!ids.has(l)) warnings.push(`link to unknown card "${l}"`);
  return { errors, warnings };
}

export function readVault(vault) {
  const cards = [];
  if (!fs.existsSync(vault)) return cards;
  for (const type of fs.readdirSync(vault, { withFileTypes: true })) {
    if (!type.isDirectory() || !TYPES.includes(type.name)) continue;
    const dir = path.join(vault, type.name);
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.md')) continue;
      const file = path.join(dir, f);
      try {
        const card = parseCard(fs.readFileSync(file, 'utf8'));
        cards.push({ ...card, file });
      } catch (e) { cards.push({ meta: {}, body: '', file, parseError: e.message }); }
    }
  }
  return cards;
}

export function writeCard(vault, card) {
  const dir = path.join(vault, card.meta.type);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${card.meta.id}.md`);
  fs.writeFileSync(file, serializeCard(card));
  return file;
}

export function normalizeUrl(u) {
  try {
    const x = new URL(u);
    x.hash = '';
    for (const k of [...x.searchParams.keys()]) if (/^(utm_|ref$|fbclid|gclid)/.test(k)) x.searchParams.delete(k);
    return (x.origin.toLowerCase() + x.pathname.replace(/\/+$/, '') + x.search).replace(/\.git$/, '');
  } catch { return String(u).trim(); }
}

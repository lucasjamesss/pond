import fs from 'node:fs';
import { parseCard, serializeCard } from './card.js';
import { getCard } from './index.js';
import { settle } from './owed.js';

const OUTCOMES = ['worked', 'partly', 'failed', 'outdated'];
const LADDER = ['E0', 'E1', 'E2', 'E3', 'E4'];

// Outcome feedback is the moat: a lesson only reaches E4 when it held in real work, and drops when it did not.
export function recordUse(cfg, db, { id, outcome, project, note, agent }) {
  if (!OUTCOMES.includes(outcome)) return { error: `outcome must be one of ${OUTCOMES.join(', ')}` };
  const row = getCard(db, id);
  if (!row) return { error: `no card "${id}"` };
  if (/(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY)/.test(`${note || ''}`)) return { error: 'note looks like it contains a secret' };
  const card = parseCard(fs.readFileSync(row.file, 'utf8'));
  const m = card.meta;
  const day = new Date().toISOString().slice(0, 10);
  const who = ['claude', 'codex'].includes(agent) ? agent : 'agent';
  const line = `- ${day} ${outcome}${project ? ` in ${project}` : ''} (${who})${note ? `: ${String(note).replace(/\s+/g, ' ').slice(0, 200)}` : ''}`;
  card.body = /## Used in/.test(card.body) ? card.body.replace(/(## Used in\n)/, `$1${line}\n`) : `${card.body.trim()}\n\n## Used in\n${line}`;
  const log = card.body.match(/## Used in\n([\s\S]*?)(?:\n## |$)/)?.[1] || '';
  const fails = (log.match(/ (failed|outdated) /g) || []).length;
  if (m.type === 'learning') {
    const cur = LADDER.indexOf(m.grade) >= 0 ? LADDER.indexOf(m.grade) : 1;
    if (outcome === 'worked') m.grade = 'E4';
    else if (outcome === 'failed' || outcome === 'outdated') m.grade = LADDER[Math.max(0, Math.min(cur, 3) - 1)];
  }
  if ((outcome === 'failed' || outcome === 'outdated') && fails >= 2 && m.status !== 'rejected') m.status = 'stale';
  if (outcome === 'worked' && m.status === 'stale' && fails < 2) m.status = 'seed';
  fs.writeFileSync(row.file, serializeCard(card));
  settle(id);
  return { grade: m.grade, status: m.status };
}

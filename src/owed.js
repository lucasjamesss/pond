import fs from 'node:fs';
import path from 'node:path';
import { POND_HOME } from './config.js';

// Outcome feedback is what turns an unconfirmed lesson into a trusted one, and agents almost never sent it
// (16 pond_use calls against 53 pond_get). So Pond remembers which cards were opened and asks for the result
// on a later search. Each card is asked about at most twice, then dropped: a reminder, not a nag.
const file = () => path.join(POND_HOME, 'owed.json');
const MAX_ASKS = 2, MIN_AGE_MS = 30 * 60000, MAX_AGE_MS = 14 * 864e5;

const load = () => { try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { return {}; } };
const save = (o) => { try { fs.mkdirSync(POND_HOME, { recursive: true }); fs.writeFileSync(file(), JSON.stringify(o, null, 2)); } catch {} };

export function noteFetch(id) {
  const o = load();
  if (!o[id]) { o[id] = { at: new Date().toISOString(), asked: 0 }; save(o); }
}

export function settle(id) {
  const o = load();
  if (o[id]) { delete o[id]; save(o); }
}

// Cards opened a while ago with no outcome reported. Calling this counts as one ask for each id returned.
export function owed(limit = 3, now = Date.now()) {
  const o = load(), due = [];
  let changed = false;
  for (const [id, v] of Object.entries(o)) {
    const age = now - Date.parse(v.at);
    if (!(age < MAX_AGE_MS) || v.asked >= MAX_ASKS) { delete o[id]; changed = true; continue; }
    if (age >= MIN_AGE_MS && due.length < limit) { due.push(id); v.asked++; changed = true; }
  }
  if (changed) save(o);
  return due;
}

export const owedCount = () => Object.keys(load()).length;

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pond-rank-'));
process.env.POND_HOME = home;
const { openIndex, search, collapseSimilar } = await import('../src/index.js');
const { writeCard } = await import('../src/card.js');
const { noteFetch, settle, owed, owedCount } = await import('../src/owed.js');
const { nightlyStale } = await import('../src/nightly.js');

const lesson = (id, title, summary, grade = 'E1') => ({ meta: { id, type: 'learning', title, summary, grade, status: 'seed' }, body: `## Lesson\n${summary}` });

test('collapseSimilar folds reworded lessons into the best-ranked one and leaves other types alone', () => {
  const rows = [
    { id: 'a', type: 'learning', title: 'Free plan database has a daily rows read cap', summary: 'Hitting the cap blocks reads until reset.' },
    { id: 'b', type: 'learning', title: 'Database free plan daily rows read cap blocks reads', summary: 'Reads stay blocked until the daily reset.' },
    { id: 'r', type: 'repo', title: 'Free plan database has a daily rows read cap', summary: 'Hitting the cap blocks reads until reset.' },
    { id: 'c', type: 'learning', title: 'Add an index on the sort columns', summary: 'An unindexed order by scans every row.' },
  ];
  const out = collapseSimilar(rows);
  assert.deepEqual(out.map((r) => r.id), ['a', 'r', 'c']);
  assert.equal(out[0].similar, 1);
});

test('search holds slots for matching building blocks and ranks a proven lesson above unconfirmed ones', () => {
  const cfg = { vault: path.join(home, 'vault'), db: path.join(home, 'i.sqlite') };
  for (let i = 0; i < 12; i++) writeCard(cfg.vault, lesson(`gotcha-${i}`, `Globe shader gotcha number ${i} about ${'xyzabcdefghijkl'[i]}${i}tokens`, `Unique note ${i}: globe shader breaks when option${i} is set.`));
  writeCard(cfg.vault, lesson('proven', 'Globe shader needs a depth pass', 'The globe shader flickers without a depth pass.', 'E4'));
  writeCard(cfg.vault, { meta: { id: 'globe-repo', type: 'repo', title: 'Globe shader library', summary: 'A globe shader you can drop in.', source: 'https://github.com/x/globe', license: 'MIT', status: 'seed', score: 90 }, body: '## What\nGlobe shader.' });
  const db = openIndex(cfg);
  const hits = search(db, 'globe shader', { limit: 6 });
  assert.ok(hits.some((h) => h.id === 'globe-repo'), 'the repo is not crowded out by lessons');
  const lessons = hits.filter((h) => h.type === 'learning');
  assert.equal(lessons[0].id, 'proven');
  assert.ok(search(db, 'globe shader', { type: 'learning', limit: 20 }).every((h) => h.type === 'learning'));
});

test('an unconfirmed lesson that fits the request beats a verified card that only touches it', () => {
  const cfg = { vault: path.join(home, 'vault-weights'), db: path.join(home, 'w.sqlite') };
  writeCard(cfg.vault, lesson('fits', 'Queue retries need jitter', 'Without jitter all queue retries land at once.'));
  writeCard(cfg.vault, { meta: { ...lesson('touches', 'Queue names are case sensitive', 'A queue lookup fails on the wrong case.', 'E3').meta, status: 'verified' }, body: '## Lesson\nCheck the case.' });
  for (let i = 0; i < 8; i++) writeCard(cfg.vault, lesson(`other-${i}`, `Unrelated note ${i} about colour`, `Nothing to see in note ${i}.`));
  assert.equal(search(openIndex(cfg), 'queue retries')[0].id, 'fits');
});

test('owed asks for an outcome only after a while, at most twice, and stops once reported', () => {
  noteFetch('card-a'); noteFetch('card-b');
  assert.deepEqual(owed(3), [], 'too soon to ask');
  const later = Date.now() + 60 * 60000;
  assert.deepEqual(owed(3, later).sort(), ['card-a', 'card-b']);
  settle('card-a');
  assert.deepEqual(owed(3, later), ['card-b']);
  assert.deepEqual(owed(3, later), [], 'asked twice, dropped');
  assert.equal(owedCount(), 0);
});

test('nightlyStale warns only when the last finished run is older than 48 hours', () => {
  assert.equal(nightlyStale({}), null);
  assert.equal(nightlyStale({ nightlyAt: new Date(Date.now() - 3 * 36e5).toISOString() }), null);
  assert.match(nightlyStale({ nightlyAt: new Date(Date.now() - 60 * 36e5).toISOString() }), /no nightly run has completed in 60 hours/);
});

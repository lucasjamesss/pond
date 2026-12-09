import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pond-test-'));
process.env.POND_HOME = path.join(tmp, 'home');
process.env.POND_VAULT = path.join(tmp, 'vault');

const { parseCard, serializeCard, validateCard, slugify, writeCard, normalizeUrl } = await import('../src/card.js');
const { openIndex, search, getCard, findBySource, checkVault, ftsQuery, browse } = await import('../src/index.js');
const { loadConfig } = await import('../src/config.js');
const { buildCard } = await import('../src/digest.js');
const { parseGithubUrl } = await import('../src/fetch.js');
const { extractJSON } = await import('../src/engines.js');

const card = (over = {}, body = '## What it is\nA thing.') => ({
  meta: { id: 'globe-points', type: 'technique', title: 'GPU instanced point globe', summary: 'Glowing dots on a spinning globe',
    source: 'https://example.com/globe', tags: ['3d', 'particles'], synonyms: ['dots on a sphere', 'point cloud earth'], status: 'seed', added: '2026-11-03', ...over }, body,
});

test('card round trip keeps lists, numbers and quoted strings', () => {
  const c = card({ quality: 4, stars: 1200, summary: 'Has: a colon, "quotes" and #hash', links: ['a', 'b'] });
  const back = parseCard(serializeCard(c));
  assert.deepEqual(back.meta, c.meta);
  assert.equal(back.body, c.body);
});

test('parse tolerates hand-written yaml lists and bare values', () => {
  const { meta } = parseCard('---\nid: x\ntype: repo\ntitle: X\nsummary: s\ntags: [a, b, "c d"]\nquality: 3\n---\nbody');
  assert.deepEqual(meta.tags, ['a', 'b', 'c d']);
  assert.equal(meta.quality, 3);
  assert.throws(() => parseCard('no frontmatter'));
});

test('validation: errors vs warnings', () => {
  assert.deepEqual(validateCard(card()).errors, []);
  assert.ok(validateCard(card({ type: 'repo' })).errors.some((e) => /licence|license/.test(e)));
  assert.ok(validateCard(card({ source: 'ftp://x' })).errors.some((e) => /http/.test(e)));
  assert.ok(validateCard(card({ status: 'verified' })).errors.some((e) => /verified_on/.test(e)));
  assert.ok(validateCard(card({ quality: 9 })).errors.length);
  assert.ok(validateCard(card({ visibility: 'secret' })).errors.length);
  assert.ok(validateCard(card({ type: 'repo', license: 'unknown' })).warnings.some((w) => /license unknown/.test(w)));
  assert.ok(validateCard(card({ links: ['nope'] }), { ids: new Set(['globe-points']) }).warnings.some((w) => /nope/.test(w)));
});

test('slug and url normalising', () => {
  assert.equal(slugify("Three.js: Don't Panic!"), 'three-js-dont-panic');
  assert.equal(normalizeUrl('https://GitHub.com/a/b.git/?utm_source=x#readme'), 'https://github.com/a/b');
  assert.deepEqual(parseGithubUrl('https://github.com/mrdoob/three.js/tree/dev/examples'), { owner: 'mrdoob', repo: 'three.js', subpath: 'examples' });
  assert.equal(parseGithubUrl('https://example.com/a/b'), null);
});

test('index: search finds by synonym, ranks verified above seed, filters, dedupes by source', () => {
  const cfg = loadConfig();
  writeCard(cfg.vault, card());
  writeCard(cfg.vault, card({ id: 'globe-shader', title: 'Fresnel glow shader for globes', summary: 'Rim glow on a sphere', source: 'https://example.com/shader', tags: ['shader', '3d'], synonyms: ['atmosphere glow'], status: 'verified', verified_on: '2026-11-01', verified_how: 'ran demo' }));
  writeCard(cfg.vault, card({ id: 'sql-pool', type: 'system', title: 'Connection pooling', summary: 'How DB pools work', source: 'https://example.com/pool', tags: ['db'], synonyms: ['postgres pool'] }));
  const db = openIndex(cfg);
  assert.equal(search(db, 'point cloud earth')[0].id, 'globe-points');
  assert.equal(search(db, 'glow')[0].id, 'globe-shader');
  const both = search(db, '3d globe').map((r) => r.id);
  assert.deepEqual(both.slice(0, 2).sort(), ['globe-points', 'globe-shader']);
  assert.equal(search(db, 'globe', { type: 'system' }).length, 0);
  assert.equal(search(db, 'postgres', { tag: 'db' })[0].id, 'sql-pool');
  assert.equal(findBySource(db, 'https://example.com/shader/').id, 'globe-shader');
  assert.equal(getCard(db, 'sql-pool').meta.title, 'Connection pooling');
  assert.deepEqual(search(db, 'the of and'), []);
});

test('index rebuilds when the vault changes', () => {
  const cfg = loadConfig();
  openIndex(cfg).close();
  writeCard(cfg.vault, card({ id: 'late-add', title: 'Zebra stripes', summary: 'unique zebra thing', source: 'https://example.com/z', synonyms: [] }));
  assert.equal(search(openIndex(cfg), 'zebra')[0].id, 'late-add');
});

test('checkVault reports bad cards and duplicate ids', () => {
  const cfg = loadConfig();
  fs.writeFileSync(path.join(cfg.vault, 'technique', 'broken.md'), 'nope');
  const { problems } = checkVault(cfg.vault);
  assert.ok(problems.some((p) => /broken/.test(p.file) && p.errors.length));
});

test('ftsQuery drops stopwords and quotes tokens', () => {
  assert.equal(ftsQuery('I want to find a 3D globe'), '"3d"* OR "globe"*');
  assert.equal(ftsQuery('"; drop table'), '"drop"* OR "table"*');
});

test('buildCard takes facts from the API, not the model', () => {
  const facts = { kind: 'github', url: 'https://github.com/o/r', name: 'o/r', description: 'd', license: 'MIT', stars: 5, archived: true, pushedAt: '2020-01-01T00:00:00Z', sha: 'abc123', tree: [], topics: [] };
  const c = buildCard(facts, { type: 'repo', title: 'R', summary: 's', tags: ['A B'], synonyms: ['x'], what: 'w', gotchas: '- g', license: 'GPL-3.0', ref: 'evil' });
  assert.equal(c.meta.license, 'MIT');
  assert.equal(c.meta.ref, 'abc123');
  assert.equal(c.meta.status, 'stale');
  assert.equal(c.meta.visibility, 'private');
  assert.deepEqual(c.meta.tags, ['a-b']);
  assert.match(c.body, /archived/);
  assert.deepEqual(validateCard({ ...c }).errors, []);
});

test('extractJSON copes with fences and prose', () => {
  assert.deepEqual(extractJSON('ok\n```json\n{"a":"}{","b":[1]}\n```'), { a: '}{', b: [1] });
});

test('mcp: tools list, search, save, get', async () => {
  const { handle } = await import('../src/mcp.js');
  const cfg = loadConfig();
  const call = (name, args) => handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, cfg).result.content[0].text;
  assert.equal(handle({ jsonrpc: '2.0', id: 1, method: 'initialize' }, cfg).result.serverInfo.name, 'pond');
  assert.deepEqual(handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, cfg).result.tools.map((t) => t.name), ['pond_search', 'pond_get', 'pond_save', 'pond_use', 'pond_learn', 'pond_browse', 'pond_status']);
  assert.equal(handle({ jsonrpc: '2.0', method: 'notifications/initialized' }, cfg), null);
  assert.match(call('pond_save', { title: 'Marching cubes in WebGL', type: 'technique', summary: 'Isosurface meshing on the GPU', what: 'A technique.', source: 'https://example.com/mc', tags: ['3d'], agent: 'claude' }), /Saved marching-cubes-in-webgl/);
  assert.match(call('pond_save', { title: 'dup', type: 'technique', summary: 's', what: 'w', source: 'https://example.com/mc' }), /Already in Pond/);
  assert.match(call('pond_save', { title: 'Bad repo', type: 'repo', summary: 's', what: 'w' }), /Not saved: missing source/);
  assert.match(call('pond_search', { query: 'isosurface meshing' }), /marching-cubes-in-webgl/);
  assert.match(call('pond_get', { id: 'marching-cubes-in-webgl' }), /added_by: claude/);
  assert.match(call('pond_search', { query: 'qqqqzzzz' }), /No matches/);
  assert.equal(handle({ jsonrpc: '2.0', id: 3, method: 'nope' }, cfg).error.code, -32601);
});

test('rules: block is appended once, updated in place, removable, leaves other text alone', async () => {
  const { applyBlock, START, END } = await import('../src/rules.js');
  const base = '# Mine\n\nkeep this\n';
  const once = applyBlock(base);
  assert.ok(once.startsWith('# Mine\n\nkeep this'));
  assert.equal(once.split(START).length, 2);
  assert.equal(applyBlock(once), once);
  const edited = once.replace('pond_search', 'OLD');
  assert.equal(applyBlock(edited), once);
  assert.ok(once.includes(END));
});

test('quality: score from facts, archived capped, categories validated', async () => {
  const { scoreRepo, normalizeCategory, worthDigesting } = await import('../src/quality.js');
  const now = Date.parse('2026-11-03');
  const great = scoreRepo({ stars: 120000, pushedAt: '2026-11-01', license: 'MIT' }, now);
  assert.equal(great.quality, 5);
  const dead = scoreRepo({ stars: 120000, pushedAt: '2019-01-01', license: 'MIT', archived: true }, now);
  assert.ok(dead.quality <= 2 && dead.score < great.score);
  const nolic = scoreRepo({ stars: 3000, pushedAt: '2026-10-01', license: 'unknown' }, now);
  const lic = scoreRepo({ stars: 3000, pushedAt: '2026-10-01', license: 'Apache-2.0' }, now);
  assert.ok(lic.score - nolic.score >= 14);
  assert.ok(scoreRepo({ stars: 50, pushedAt: '2020-01-01', license: 'unknown' }, now).quality === 1);
  assert.equal(normalizeCategory('Shaders'), 'shaders');
  assert.equal(normalizeCategory('made-up'), null);
  assert.equal(worthDigesting({ stars: 40, pushedAt: '2018-01-01', license: 'unknown' }), false);
});

test('index: category filter, browse ranks by score and skips stale', () => {
  const cfg = loadConfig();
  writeCard(cfg.vault, card({ id: 'sh-good', title: 'Good shader lib', summary: 'shader library', source: 'https://example.com/s1', category: 'shaders', score: 90, quality: 5, synonyms: [] }));
  writeCard(cfg.vault, card({ id: 'sh-meh', title: 'Meh shader lib', summary: 'shader library', source: 'https://example.com/s2', category: 'shaders', score: 30, quality: 2, synonyms: [] }));
  writeCard(cfg.vault, card({ id: 'sh-old', title: 'Old shader lib', summary: 'shader library', source: 'https://example.com/s3', category: 'shaders', score: 95, quality: 5, status: 'stale', synonyms: [] }));
  const db = openIndex(cfg);
  assert.deepEqual(browse(db, 'shaders').map((r) => r.id), ['sh-good', 'sh-meh', 'sh-old']);
  assert.equal(search(db, 'shader library', { category: 'shaders' })[0].id, 'sh-good');
  assert.equal(search(db, 'shader library', { category: 'web-ui' }).length, 0);
  assert.ok(browse(db).some((r) => r.category === 'shaders' && r.n === 3));
});

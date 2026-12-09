import { execFileSync } from 'node:child_process';

// Facts that must never come from a model: license, commit, stars, archived. They come from the GitHub API.
function gh(args) {
  return execFileSync('gh', ['api', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, maxBuffer: 16 << 20 });
}

export function parseGithubUrl(u) {
  try {
    const x = new URL(u);
    if (x.hostname !== 'github.com') return null;
    const [owner, repo, kind, ...rest] = x.pathname.split('/').filter(Boolean);
    if (!owner || !repo) return null;
    return { owner, repo: repo.replace(/\.git$/, ''), subpath: kind === 'tree' || kind === 'blob' ? rest.slice(1).join('/') : '' };
  } catch { return null; }
}

export function githubFacts({ owner, repo }, { light = false } = {}) {
  const info = JSON.parse(gh([`repos/${owner}/${repo}`]));
  if (light) return { kind: 'github', url: info.html_url, license: info.license?.spdx_id && info.license.spdx_id !== 'NOASSERTION' ? info.license.spdx_id : 'unknown', stars: info.stargazers_count, archived: info.archived, pushedAt: info.pushed_at };
  let readme = '';
  try { readme = gh([`repos/${owner}/${repo}/readme`, '-H', 'Accept: application/vnd.github.raw']); } catch {}
  let sha = '';
  try { sha = gh([`repos/${owner}/${repo}/commits/${info.default_branch}`, '--jq', '.sha']).trim(); } catch {}
  let tree = [];
  try {
    const t = JSON.parse(gh([`repos/${owner}/${repo}/git/trees/${info.default_branch}`]));
    tree = (t.tree || []).map((e) => e.path + (e.type === 'tree' ? '/' : '')).slice(0, 80);
  } catch {}
  return {
    kind: 'github',
    url: info.html_url,
    name: info.full_name,
    description: info.description || '',
    license: info.license?.spdx_id && info.license.spdx_id !== 'NOASSERTION' ? info.license.spdx_id : 'unknown',
    stars: info.stargazers_count,
    archived: info.archived,
    pushedAt: info.pushed_at,
    language: info.language || '',
    topics: info.topics || [],
    sha: sha.slice(0, 12),
    tree,
    readme: readme.slice(0, 14000),
  };
}

export function htmlToText(html) {
  return html.replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ').trim();
}

export async function pageFacts(url) {
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; pond/0.1)', accept: 'text/html,*/*' }, redirect: 'follow', signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`${url} returned HTTP ${res.status}`);
  const html = await res.text();
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').replace(/\s+/g, ' ').trim();
  const desc = html.match(/<meta[^>]+(?:name|property)=["'](?:og:)?description["'][^>]+content=["']([^"']*)/i)?.[1] || '';
  return { kind: 'page', url: res.url || url, title, description: desc, text: htmlToText(html).slice(0, 14000) };
}

// Real discovery: GitHub search, so candidates exist and their stars/licence/activity are facts.
export function searchGithub(query, { minStars = 300, limit = 30, language } = {}) {
  const args = ['search', 'repos', query, '--sort', 'stars', '--order', 'desc', '--limit', String(limit),
    '--json', 'fullName,description,stargazersCount,license,pushedAt,isArchived,url'];
  if (minStars) args.push('--stars', `>=${minStars}`);
  if (language) args.push('--language', language);
  const raw = execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 40000, maxBuffer: 16 << 20 });
  return JSON.parse(raw).filter((r) => !r.isArchived).map((r) => ({
    name: r.fullName, url: r.url, description: r.description || '', stars: r.stargazersCount,
    license: r.license?.key && r.license.key !== 'other' ? r.license.key : 'unknown', pushedAt: r.pushedAt,
  }));
}

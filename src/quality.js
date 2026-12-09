// Quality is computed from facts, never from a model's opinion, so it is comparable across the whole vault.
// score 0-100 -> quality 1-5. Weights: popularity 40, freshness 25, licence 20, not archived 10, docs/metadata 5.

export const CATEGORIES = {
  'graphics-3d': '3D engines, scenes, models, rendering, Gaussian splats / NeRF',
  'shaders': 'GLSL/WGSL shaders, raymarching, shader libraries',
  'creative-coding': 'generative art, particles, canvas/p5-style sketching, physics toys',
  'animation-motion': 'animation and motion libraries, video-from-code, scroll/page animation',
  'ascii-terminal': 'ASCII art, terminal UIs, CLI rendering and recording',
  'dataviz-maps': 'charts, globes, maps, diagrams, whiteboards',
  'llm-training': 'building, training and fine-tuning models; learning resources for how LLMs work',
  'llm-inference': 'serving, quantisation, speed and cost of running models',
  'llm-agents': 'agent frameworks, coding agents, multi-agent, computer use, voice agents',
  'llm-usage': 'prompting, evals, observability, caching, prompt compression, structured output, gateways',
  'mcp-skills': 'MCP servers, skills and plugins for Claude Code / Codex / other agents',
  'rag-data': 'retrieval, vector stores, embeddings, document parsing, scraping for LLMs',
  'system-design': 'reference material on how systems are designed, scaled and built from scratch',
  'app-templates': 'starters, boilerplates and full open-source apps to learn from or fork',
  'web-ui': 'UI component libraries, design systems, frontend frameworks',
  'backend-infra': 'databases, queues, auth, payments, workflows, observability, deployment',
  'devtools': 'CLIs, build tools, editors, testing, automation',
  'audio-media': 'speech, audio, image and video generation / processing',
  'context-docs': 'learnings: how to write and manage CLAUDE.md / AGENTS.md, memory, specs and context docs for agents',
  'business-startup': 'learnings: starting and running ventures, pricing, launch, legal/admin, go-to-market',
  'brand-design': 'learnings: logos, brand identity, visual taste, design rules that held up',
  'ops-deploy': 'learnings: Vercel, Supabase, Cloudflare, Stripe, domains, deploys, env vars, incidents',
  'ui-ux': 'learnings: building interfaces and experience flows, what looked and worked right',
  'agent-workflow': 'learnings: how to work with coding agents, prompting habits, failure modes, review loops',
  'other': 'does not fit any category above',
};

const PERMISSIVE = /^(mit|apache-2\.0|bsd-[23]-clause|bsd|isc|unlicense|wtfpl|cc0-1\.0|0bsd|zlib|bsl-1\.0|cc-by-4\.0|mit-0|python-2\.0)$/i;
const COPYLEFT = /^(gpl|agpl|lgpl|mpl|epl|eupl|cc-by-sa|osl)/i;

export function scoreRepo({ stars = 0, pushedAt, license = 'unknown', archived = false, hasReadme = true }, now = Date.now()) {
  const pop = Math.max(0, Math.min(40, 15 * Math.log10(Math.max(stars, 1) / 100)));
  const months = pushedAt ? (now - Date.parse(pushedAt)) / (30.4 * 864e5) : 99;
  const fresh = months <= 3 ? 25 : months <= 12 ? 18 : months <= 24 ? 8 : months <= 48 ? 2 : 0;
  const lic = PERMISSIVE.test(license) ? 20 : COPYLEFT.test(license) ? 10 : license && license !== 'unknown' ? 6 : 0;
  const live = archived ? 0 : 10;
  const docs = hasReadme ? 5 : 0;
  const score = Math.round(pop + fresh + lic + live + docs);
  let quality = score < 25 ? 1 : score < 45 ? 2 : score < 65 ? 3 : score < 82 ? 4 : 5;
  if (archived) quality = Math.min(quality, 2);
  return { score, quality };
}

export const normalizeCategory = (c) => (c && Object.hasOwn(CATEGORIES, String(c).toLowerCase()) ? String(c).toLowerCase() : null);
export const categoryList = () => Object.entries(CATEGORIES).map(([k, v]) => `- ${k}: ${v}`).join('\n');

// Cheap pre-check on a search hit so low-value repos are never digested at all.
export const worthDigesting = (h) => scoreRepo({ stars: h.stars, pushedAt: h.pushedAt, license: h.license, archived: false }).score >= 38;

// Plain-word tier so an agent can stop reading at the top of a list: open "top pick" and "solid" first, skip "weak".
export function tier(score) {
  if (score == null) return 'unrated';
  return score >= 82 ? 'top pick' : score >= 65 ? 'solid' : score >= 45 ? 'ok' : 'weak';
}

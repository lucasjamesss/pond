// Secrets must never reach a model prompt or the vault (the vault is pushed to GitHub).
// STRICT patterns catch credentials only; LOOSE adds emails and long hex, which are fine in a vault (commit SHAs) but not in mined text.

export const STRICT = [
  /\bsk-ant-[A-Za-z0-9_-]{20,}/g,
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/g,
  /\bEA[A-Za-z0-9]{50,}/g, // Meta / Instagram tokens
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
  /\b(?:sk|pk|rk|whsec)_(?:live|test)?_?[A-Za-z0-9]{20,}/g,
  /\beyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}/g, // JWT
  /\bAKIA[0-9A-Z]{16}\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\bBearer\s+[A-Za-z0-9_\-.=]{24,}/g,
  /\bre_[A-Za-z0-9]{20,}/g, // Resend
  /(?:api[_-]?key|secret|token|password|passwd|authorization)["']?\s*[:=]\s*["']?[A-Za-z0-9_\-./+=]{20,}/gi,
];

const LOOSE = [
  ...STRICT,
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z0-9.-]+[A-Za-z]/g,
  /\b[0-9a-f]{40,}\b/gi,
];

export function redact(text) {
  let s = String(text);
  for (const p of LOOSE) s = s.replace(p, '[redacted]');
  return s;
}

// Returns the strict patterns' matches (first 8 chars only, never the whole secret) so a push can be refused.
export function findSecrets(text) {
  const hits = [];
  for (const p of STRICT) {
    p.lastIndex = 0;
    for (const m of String(text).matchAll(p)) hits.push(m[0].slice(0, 8) + '…');
  }
  return hits;
}

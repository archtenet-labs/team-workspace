/**
 * Removes secrets from a document before anything is indexed.
 *
 * A token pasted into a doc is one mistake; the index would copy it into the
 * keyword vocabulary, the vector store and the snippets an agent receives. This
 * is a net under the hook that keeps secrets out of commits
 * (scripts/hooks/guard-secrets.mjs), not a replacement for rotating the token.
 *
 * The rules match shapes that are secrets and nothing else. A general "looks
 * random" rule would eat image digests and commit ids, which people search for.
 * Line numbers never change, because results point at lines of the real file.
 */

const MARK = '[redacted]';

const RULES = [
  { name: 'private key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g },
  { name: 'GitLab token', re: /\bgl(?:pat|oas|dt|rt|rtr|cbt|ptt|ft|imt|agent|soat|ffct)-[A-Za-z0-9_-]{20,}/g },
  { name: 'GitHub token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})/g },
  { name: 'Grafana token', re: /\bglsa_[A-Za-z0-9_]{20,}/g },
  { name: 'Slack token', re: /\bxox[abeprs]-[A-Za-z0-9-]{10,}/g },
  { name: 'AWS access key id', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: 'JWT', re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{16,}/g },
  // user:password@host. A password that starts like a placeholder ($VAR, <pass>, ***) stays readable.
  { name: 'password in an address', re: /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/?#@]*:)(?![$<{*[])[^\s/?#@]+(?=@)/gi, keep: 1 },
];

/** @returns {{ text: string, found: Record<string, number> }} the text without secrets, and how many of each kind it had */
export function redactSecrets(text) {
  const found = {};
  for (const { name, re, keep } of RULES) {
    text = text.replace(re, (match, ...groups) => {
      found[name] = (found[name] || 0) + 1;
      return (keep ? groups[keep - 1] : '') + MARK + '\n'.repeat(match.split('\n').length - 1);
    });
  }
  return { text, found };
}

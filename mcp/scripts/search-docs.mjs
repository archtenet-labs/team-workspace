#!/usr/bin/env node
/**
 * Run a docs_search query from the terminal — the same code path the MCP tool
 * uses, without an agent in the loop. With `--work`, a docs_search_work query.
 *
 * This is the debugging tool for retrieval quality. When someone says "the
 * agent could not find X", the question is whether retrieval missed it or the
 * agent ignored it, and those have completely different fixes. Running the
 * query here answers that in one step.
 *
 * `--explain` additionally names the exact names it saw in the question, and which
 * results come first because they hold one (see src/docs/ranking.js). A setting that
 * no passage holds is one the documentation doesn't mention.
 *
 * Run:
 *   yarn docs:query "how does authentication work"
 *   yarn docs:query --limit 10 --explain "role:workspace:team_lead"
 *   yarn docs:query --work "is anyone changing the checkout price check"
 */

import { EMBED_DIM } from '../src/docs/embedder.js';
import { exactNames } from '../src/docs/names.js';
import { DocsQdrant } from '../src/docs/qdrant.js';
import { RARE } from '../src/docs/ranking.js';
import { findSections } from '../src/docs/search.js';
import { INDEXES } from '../src/docs/sources.js';

const QDRANT_URL = process.env.QDRANT_URL || 'http://127.0.0.1:6333';

// ── args ────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const explain = argv.includes('--explain');
const index = argv.includes('--work') ? INDEXES.work : INDEXES.docs;
const limitIdx = argv.indexOf('--limit');
const limit = limitIdx >= 0 ? Number(argv[limitIdx + 1]) : 5;
// Drop flags, and the value that follows --limit — but only when --limit is
// actually present, or index -1 + 1 would silently eat the first query word.
const limitValueIdx = limitIdx >= 0 ? limitIdx + 1 : -1;
const query = argv.filter((a, i) => !a.startsWith('--') && i !== limitValueIdx).join(' ').trim();

if (!query) {
  console.error('Usage: yarn docs:query [--work] [--limit N] [--explain] "your question"');
  process.exit(1);
}

// ── query ───────────────────────────────────────────────────────────────────
const qdrant = new DocsQdrant({ url: QDRANT_URL, dim: EMBED_DIM, alias: index.alias });

await findSections(qdrant, 'warm up', 1); // loads the model, which would hide the time of the search
const t0 = Date.now();
const sections = await findSections(qdrant, query, limit);
const ms = Date.now() - t0;

// ── output ──────────────────────────────────────────────────────────────────
console.log(`\n${index.tool}: "${query}" (${ms} ms)\n`);

if (sections.length === 0) {
  console.log('No results. Check `yarn docs:health`.');
  process.exit(0);
}

sections.forEach(({ score, filePath, headingPath, startLine, endLine, text }, i) => {
  const snippet = text.replace(/\s+/g, ' ').trim().slice(0, 200);
  console.log(`${String(i + 1).padStart(2)}. [${score.toFixed(3)}] ${filePath}:${startLine}-${endLine}`);
  console.log(`    ${headingPath}`);
  console.log(`    ${snippet}${text.length > 200 ? '…' : ''}\n`);
});

if (explain) {
  console.log('─'.repeat(72));
  const names = exactNames(query);
  if (names.length === 0) console.log('No exact names in the question: the order is the score alone.');
  for (const name of names) {
    const count = await qdrant.countWithName(name);
    const effect =
      count === 0 ? 'no passage holds it'
      : count > RARE ? `${count} passages hold it, too many to put them first`
      : `${count} passage(s) hold it and come first: ${sections.flatMap((s, i) => (s.names.includes(name) ? [i + 1] : [])).join(', ')}`;
    console.log(`Exact name "${name}": ${effect}.`);
  }
}

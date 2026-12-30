#!/usr/bin/env node
/**
 * Measure retrieval quality against a golden set — the periodic health check
 * for *answers*, as opposed to `docs:health`, which checks the *plumbing*.
 *
 * WHY THIS EXISTS. Retrieval quality degrades silently as a corpus grows. Every
 * document added is another candidate competing for the same five result slots,
 * so a query that ranked the right section first at 300 chunks can rank it
 * fourth at 3,000 without anything breaking, erroring, or looking different.
 * Nobody notices, because a plausible-but-worse result is indistinguishable
 * from a good one until you check what you expected to get.
 *
 * Run it on a schedule (monthly is a reasonable default) and after any change
 * to the corpus, the chunker, the tokenizer, or the model. Compare against the
 * previous run — the trend matters far more than the absolute numbers, which
 * are only meaningful relative to your own corpus.
 *
 * Golden set: mcp/docs-eval.json. Every case names the SECTION that answers the
 * question, not only the file. A result is a pointer into a file, so the right
 * file with the wrong section still sends the reader to the wrong place, and a
 * score that counts files calls that a success. Both scores are printed; the
 * thresholds apply to the section score. A case asks docs_search unless it says
 * `"tool": "find_work"`; each tool is scored on its own, against its own thresholds.
 *
 * Run:
 *   yarn docs:eval                 # summary + failures
 *   yarn docs:eval --verbose       # every case, with the ranked results
 *   yarn docs:eval --json          # machine-readable, for trend tracking in CI
 *
 * Exit: 0 all thresholds met · 1 below threshold · 2 could not run
 */

import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Bm25, tokenize } from '../src/docs/bm25.js';
import { chunkMarkdown } from '../src/docs/chunker.js';
import { collectDocFiles, INDEXES } from '../src/docs/sources.js';
import { embedQuery, EMBED_DIM } from '../src/docs/embedder.js';
import { DocsQdrant } from '../src/docs/qdrant.js';
import { RECIPE } from '../src/docs/recipe.js';

const MCP_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WORKSPACE_ROOT = process.env.DOCS_RAG_WORKSPACE || join(MCP_ROOT, '..');
const INDEX_DIR = process.env.DOCS_RAG_INDEX_DIR || join(MCP_ROOT, '.docs-index');
const EVAL_PATH = process.env.DOCS_EVAL_SET || join(MCP_ROOT, 'docs-eval.json');
const QDRANT_URL = process.env.QDRANT_URL || 'http://127.0.0.1:6333';
const LIMIT = 5;

const args = new Set(process.argv.slice(2));
const verbose = args.has('--verbose');
const asJson = args.has('--json');

if (!existsSync(EVAL_PATH)) {
  console.error(`Golden set not found at ${EVAL_PATH}`);
  process.exit(2);
}
const spec = JSON.parse(readFileSync(EVAL_PATH, 'utf8'));
const cases = (spec.cases ?? []).map((c) => ({ tool: INDEXES.docs.tool, ...c }));
const thresholdsOf = (tool) => ({ recallAt1: 0.5, recallAt5: 0.8, mrr: 0.6, ...(spec.thresholds?.[tool] ?? {}) });
const indexes = Object.values(INDEXES).filter(({ tool }) => cases.some((c) => c.tool === tool));

const log = (m = '') => { if (!asJson) console.log(m); };

/**
 * A section is known by its own heading: the last one in the heading path. Where a
 * file repeats a heading, the label adds the one above it: "Requirement 1 > Acceptance Criteria".
 */
const isSection = (heading, { headingPath }) => ` > ${headingPath}`.endsWith(` > ${heading}`);
const answers = (expect, chunk) =>
  expect.some(({ file, sections }) => file === chunk.filePath && sections.some((s) => isSection(s, chunk)));
const nameOf = ({ filePath, headingPath }) => `${filePath}#${headingPath.split(' > ').pop()}`;

// ── Check the labels ────────────────────────────────────────────────────────
// A renamed heading would turn its case into a permanent miss that looks like a
// retrieval failure, so a label that matches nothing stops the run.
const corpus = new Map(
  indexes.map(({ tool, sources }) => [
    tool,
    collectDocFiles(WORKSPACE_ROOT, sources).flatMap(({ abs, rel }) => chunkMarkdown(readFileSync(abs, 'utf8'), rel)),
  ])
);
const unknown = cases.flatMap((c) =>
  c.expect.flatMap(({ file, sections }) =>
    sections
      .filter((s) => !corpus.get(c.tool)?.some((chunk) => answers([{ file, sections: [s] }], chunk)))
      .map((s) => `  "${c.query}"\n     ${c.tool} has no section "${s}" in ${file}`)
  )
);
if (unknown.length > 0) {
  console.error(`${unknown.length} label(s) in ${EVAL_PATH} match no section:\n${unknown.join('\n')}`);
  process.exit(2);
}

// ── Open the indexes ────────────────────────────────────────────────────────
const halves = new Map(); // tool -> { bm25, qdrant }
for (const { tool, alias, bm25File } of indexes) {
  const bm25Path = join(INDEX_DIR, bm25File);
  if (!existsSync(bm25Path)) {
    console.error(`${tool}: BM25 model not found at ${bm25Path}. Run: cd mcp && yarn docs:ingest`);
    process.exit(2);
  }
  const qdrant = new DocsQdrant({ url: QDRANT_URL, dim: EMBED_DIM, alias });

  // Scores of an index built with other settings say nothing about this code.
  const recipe = await qdrant.liveRecipe();
  if (recipe !== RECIPE) {
    console.error(`${tool}: the index was built with "${recipe ?? 'unrecorded settings'}", this code uses "${RECIPE}".`);
    console.error('Run: cd mcp && yarn docs:ingest');
    process.exit(2);
  }
  halves.set(tool, { qdrant, bm25: Bm25.fromJSON(JSON.parse(readFileSync(bm25Path, 'utf8'))) });
}

// ── Run every case ──────────────────────────────────────────────────────────
const results = [];

for (const c of cases) {
  const { bm25, qdrant } = halves.get(c.tool);
  const files = c.expect.map((e) => e.file);
  const t0 = Date.now();
  const dense = await embedQuery(c.query);
  const sparse = bm25.encodeQuery(tokenize(c.query));
  const points = await qdrant.hybridSearch({ dense, sparse, limit: LIMIT });
  const ms = Date.now() - t0;

  const paths = points.map((p) => p.payload.filePath);
  const right = points.map((p) => answers(c.expect, p.payload));

  results.push({
    query: c.query,
    tool: c.tool,
    note: c.note,
    expect: c.expect.flatMap((e) => e.sections.map((s) => `${e.file}#${s}`)),
    // Rank (1-based) of the first result that answers; 0 = not found.
    rank: right.indexOf(true) + 1,
    fileRank: paths.findIndex((p) => files.includes(p)) + 1,
    // Distinct files in the top-5. A single file monopolising every slot means
    // the agent gets one document's view of the answer and no cross-reference.
    distinctFiles: new Set(paths).size,
    lexicalTerms: sparse.indices.length,
    ms,
    found: points.map((p, i) => ({ section: nameOf(p.payload), answers: right[i] })),
  });
}

// ── Metrics ─────────────────────────────────────────────────────────────────
const mean = (values) => values.reduce((sum, v) => sum + v, 0) / (values.length || 1);
const score = (ranks) => {
  const hit = (k) => mean(ranks.map((r) => (r > 0 && r <= k ? 1 : 0)));
  return {
    recallAt1: hit(1),
    recallAt3: hit(3),
    recallAt5: hit(5),
    // Mean Reciprocal Rank: rewards ranking the right answer HIGH, not merely
    // including it. A drop here with recall@5 flat is the classic signal that new
    // documents are crowding the top of the list.
    mrr: mean(ranks.map((r) => (r > 0 ? 1 / r : 0))),
  };
};
const metrics = Object.fromEntries(
  indexes.map(({ tool }) => {
    const own = results.filter((r) => r.tool === tool);
    return [
      tool,
      {
        cases: own.length,
        section: score(own.map((r) => r.rank)),
        file: score(own.map((r) => r.fileRank)),
        avgDistinctFilesTop5: mean(own.map((r) => r.distinctFiles)),
        avgLatencyMs: Math.round(mean(own.map((r) => r.ms))),
      },
    ];
  })
);
const passed = Object.entries(metrics).every(([tool, { section }]) => {
  const thresholds = thresholdsOf(tool);
  return ['recallAt1', 'recallAt5', 'mrr'].every((name) => section[name] >= thresholds[name]);
});

if (asJson) {
  console.log(JSON.stringify({ timestamp: new Date().toISOString(), metrics, results }, null, 2));
  process.exit(passed ? 0 : 1);
}

// ── Report ──────────────────────────────────────────────────────────────────
const pct = (x) => `${(x * 100).toFixed(0)}%`;

log(`\nRetrieval evaluation — ${results.length} cases, top-${LIMIT}\n`);

if (verbose) {
  for (const r of results) {
    const mark = r.rank === 1 ? ' ✔ ' : r.rank > 0 ? ` ${r.rank}. ` : ' ✘ ';
    log(`${mark} ${r.tool} "${r.query}"`);
    log(`     expect: ${r.expect.join(' | ')}`);
    r.found.forEach((f, i) => log(`     ${i + 1}. ${f.answers ? '→' : ' '} ${f.section}`));
    if (r.note) log(`     note: ${r.note}`);
    log('');
  }
}

const misses = results.filter((r) => r.rank === 0);
const demoted = results.filter((r) => r.rank > 1);

if (misses.length > 0) {
  log(`MISSED — no section that answers in the top ${LIMIT} (${misses.length}):`);
  for (const r of misses) {
    log(`  ${r.tool} "${r.query}"`);
    log(`     expected: ${r.expect.join(' | ')}`);
    log(`     got:      ${r.found[0]?.section ?? '(nothing)'}`);
    if (r.fileRank > 0) log(`     the right file is at rank ${r.fileRank}, with the wrong section`);
  }
  log('');
}

if (!verbose && demoted.length > 0) {
  log(`NOT FIRST — found, but below rank 1 (${demoted.length}):`);
  for (const r of demoted) log(`  rank ${r.rank}: ${r.tool} "${r.query}"`);
  log('');
}

const dec = (x) => x.toFixed(3);

for (const [tool, m] of Object.entries(metrics)) {
  const thresholds = thresholdsOf(tool);
  const row = (label, name, fmt) =>
    log(`  ${label.padEnd(9)} ${fmt(m.section[name]).padStart(7)} ${fmt(m.file[name]).padStart(7)}` +
      (thresholds[name] === undefined ? '' : `   (section threshold ${fmt(thresholds[name])})`));

  log(`${tool} — ${m.cases} cases`);
  log('             section    file');
  row('recall@1', 'recallAt1', pct);
  row('recall@3', 'recallAt3', pct);
  row('recall@5', 'recallAt5', pct);
  row('MRR', 'mrr', dec);
  log(`  distinct files in top-${LIMIT}, avg  ${m.avgDistinctFilesTop5.toFixed(1)}`);
  log(`  latency, avg  ${m.avgLatencyMs} ms`);
  log('');
}

if (passed) {
  log('PASS — retrieval is within thresholds.');
  log('Record these numbers. The trend over months is the signal; a single run is not.');
} else {
  log('BELOW THRESHOLD.');
  log('');
  log('Did the CODE change since the last passing run (chunker, passage, model, search)?');
  log('Then start there: an index can be well-formed and still built from the wrong text.');
  log('');
  log('If only the DOCUMENTS changed, check them first:');
  log('  1. yarn docs:sources   — did something get indexed that should not be?');
  log('     Specs, task tickets, changelogs and templates describe INTENT or');
  log('     history, and outrank reference docs on the queries they share words with.');
  log('  2. Are two documents covering the same topic? Duplicates split the ranking');
  log('     between them, so neither wins.');
  log('  3. Do the missed queries hit sections with vague headings? The heading path is');
  log('     part of the indexed text, so a heading that names the topic is the cheapest');
  log('     ranking fix available.');
  log('  4. Only then consider chunk size, the model, or the tokenizer.');
}
process.exit(passed ? 0 : 1);

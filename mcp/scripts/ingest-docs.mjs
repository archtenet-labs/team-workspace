#!/usr/bin/env node
/**
 * Ingest the workspace knowledge base into Qdrant for hybrid search, one index
 * after the other (docs_search, then find_work):
 *   collect sources (see src/docs/sources.js) -> remove secrets -> chunk -> fit BM25
 *   -> embed (dense) -> upsert (dense + sparse)
 *
 * A passage that has not changed keeps the vector it has in the live index, so a
 * run embeds only what is new. When the recipe changes (src/docs/recipe.js) no
 * vector can be kept, and the run embeds everything. `--full` does so on demand.
 *
 * Paths are stored workspace-relative so results point at the real file.
 * Re-runnable: deterministic point ids mean re-ingestion upserts in place.
 * Run:  yarn docs:ingest
 */

import { readFileSync, mkdirSync, writeFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { chunkMarkdown } from '../src/docs/chunker.js';
import { Bm25, tokenize } from '../src/docs/bm25.js';
import { embedPassages, EMBED_DIM } from '../src/docs/embedder.js';
import { passageText } from '../src/docs/passage.js';
import { RECIPE, vectorsFor } from '../src/docs/recipe.js';
import { redactSecrets } from '../src/docs/redact.js';
import { DocsQdrant, pointId } from '../src/docs/qdrant.js';
import { markIngestSuccess } from '../src/docs/ingest-state.js';
import { collectDocFiles, INDEXES } from '../src/docs/sources.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
// mcp/scripts -> workspace root
const WORKSPACE_ROOT = process.env.DOCS_RAG_WORKSPACE || join(__dirname, '..', '..');
const INDEX_DIR = process.env.DOCS_RAG_INDEX_DIR || join(__dirname, '..', '.docs-index');
const QDRANT_URL = process.env.QDRANT_URL || 'http://127.0.0.1:6333';
// Points per write to Qdrant, and passages per progress line.
const BATCH = 32;
const full = process.argv.includes('--full');

async function main() {
  console.log(`[ingest] workspace root: ${WORKSPACE_ROOT}`);
  for (const index of Object.values(INDEXES)) await ingest(index);
  // Record the successful run so the daily auto-ingest scheduler skips for 24h.
  markIngestSuccess();
}

async function ingest(index) {
  const startedAt = Date.now();
  const files = collectDocFiles(WORKSPACE_ROOT, index.sources);

  const chunks = [];
  for (const { abs, rel, kind } of files) {
    const { text, found } = redactSecrets(readFileSync(abs, 'utf8'));
    for (const [name, count] of Object.entries(found)) {
      console.warn(`[ingest] ${rel}: left out ${count} × ${name}. If it is real, rotate it and remove it from the file.`);
    }
    chunks.push(...chunkMarkdown(text, rel).map((c) => ({ ...c, kind })));
  }
  console.log(`[ingest] ${index.tool}: ${files.length} files -> ${chunks.length} chunks`);

  // Fit + persist the BM25 model (needed at query time).
  const passages = chunks.map(passageText);
  const tokensPerChunk = passages.map(tokenize);
  const bm25 = new Bm25().fit(tokensPerChunk);
  mkdirSync(INDEX_DIR, { recursive: true });
  writeFileSync(join(INDEX_DIR, index.bm25File), JSON.stringify(bm25.toJSON()));
  console.log(`[ingest] BM25 model saved (vocab ${bm25.vocab.size})`);

  // Create a new collection for this ingest run; search keeps querying the old
  // one via the alias until we atomically swap at the end (zero downtime).
  const qdrant = new DocsQdrant({ url: QDRANT_URL, dim: EMBED_DIM, alias: index.alias });
  // Clean up any collections leaked by previous failed runs before we start.
  await qdrant.sweepOrphans().catch(() => {});
  const known = full ? new Map() : await qdrant.loadVectors(RECIPE);
  await qdrant.prepareNewCollection();
  let embedded = 0;

  try {
    for (let i = 0; i < chunks.length; i += BATCH) {
      const batch = chunks.slice(i, i + BATCH);
      const dense = await vectorsFor(passages.slice(i, i + BATCH), known, embedPassages);
      embedded += dense.embedded;
      const points = batch.map((c, j) => ({
        id: pointId(`${c.filePath}#${c.headingPath}#${c.startLine}`),
        vector: {
          dense: dense.vectors[j],
          lexical: bm25.encodeDocument(tokensPerChunk[i + j]),
        },
        payload: {
          filePath: c.filePath,
          headingPath: c.headingPath,
          text: c.text,
          startLine: c.startLine,
          endLine: c.endLine,
          kind: c.kind,
          hash: dense.hashes[j],
          recipe: RECIPE,
        },
      }));
      await qdrant.upsert(points);
      const done = Math.min(i + BATCH, chunks.length);
      const pct = Math.round((done / chunks.length) * 100);
      const elapsed = (Date.now() - startedAt) / 1000;
      console.log(`[ingest] ${done}/${chunks.length} chunks (${pct}%), ${embedded} embedded — ${elapsed.toFixed(0)}s elapsed`);
    }

    // Atomically swap the alias to point at the new collection; deletes the old.
    await qdrant.swapAlias();
  } catch (err) {
    // Drop the half-built collection so it isn't left orphaned in Qdrant.
    await qdrant.dropIngestCollection().catch(() => {});
    throw err;
  }

  const totalSec = ((Date.now() - startedAt) / 1000).toFixed(0);
  console.log(`[ingest] ${index.tool} done in ${totalSec}s: ${embedded} chunks embedded, ${chunks.length - embedded} reused`);
}

main().catch((err) => {
  console.error('[ingest] FAILED:', err.message);
  console.error('[ingest] You can retry manually with: cd mcp && yarn docs:ingest');
  process.exit(1);
});

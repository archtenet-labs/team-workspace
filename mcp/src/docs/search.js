import { embedQuery, EMBED_DIM } from './embedder.js';
import { exactNames } from './names.js';
import { DocsQdrant } from './qdrant.js';
import { RECIPE } from './recipe.js';
import { INDEXES } from './sources.js';
import { logger } from '../utils/logger.js';

const MAX_LIMIT = 20;

/**
 * The best sections of one index for a question. The MCP tools, `yarn docs:query`
 * and `yarn docs:eval` all come through here, so what is measured is what is used.
 *
 * Qdrant adds up one similarity per token of the question. Divided by their number
 * the score is the average, near 1 when every word of the question has a match.
 */
export async function findSections(qdrant, question, limit = 5) {
  const tokens = await embedQuery(question);
  const points = await qdrant.search({ tokens, names: exactNames(question), limit });
  return points.map((p) => ({ ...p.payload, score: p.score / tokens.length }));
}

/** One search tool over one index: docs_search by default, docs_search_work with INDEXES.work. */
export class DocsSearchTools {
  constructor(config = {}, index = INDEXES.docs) {
    this.index = index;
    this.qdrantUrl = config.qdrantUrl || process.env.QDRANT_URL || 'http://127.0.0.1:6333';
    this.qdrant = new DocsQdrant({ url: this.qdrantUrl, dim: EMBED_DIM, alias: index.alias });
    this.ready = null;
  }

  async initialize() {
    // No-op: Qdrant connection + index validation happen in bootstrapDocsSearch
    // on startup; the embedding model loads lazily on first query.
  }

  createResponse(success, data = null, message = '') {
    return { success, data, message };
  }

  /** Lazy one-time setup: connect to Qdrant and check that its index fits this code. */
  async _ensureReady() {
    if (!this.ready) {
      this.ready = (async () => {
        await this.qdrant.connect();
        await this.qdrant.ensureAlias();
        if ((await this.qdrant.isIndexReady()) && (await this.qdrant.liveRecipe()) !== RECIPE) {
          throw new Error('The index was made by another version of the search. It is rebuilt when the MCP server starts; to rebuild it now, run "yarn docs:ingest".');
        }
      })().catch((error) => {
        this.ready = null; // try again on the next question: a rebuild may have finished
        throw error;
      });
    }
    return this.ready;
  }

  async search(query, limit = 5) {
    try {
      if (!query || !query.trim()) throw new Error('query is required');
      await this._ensureReady();

      const q = query.trim();
      const sections = await findSections(this.qdrant, q, Math.min(limit || 5, MAX_LIMIT));

      const results = sections.map((s) => ({
        score: Number(s.score.toFixed(3)),
        ...(s.kind && { kind: s.kind }),
        filePath: s.filePath,
        heading: s.headingPath,
        lines: `${s.startLine}-${s.endLine}`,
        snippet: snippet(s.text),
      }));

      return this.createResponse(true, { query: q, results }, `${results.length} matching sections`);
    } catch (error) {
      logger.error(`${this.index.tool} failed:`, error.message);
      return this.createResponse(false, null, error.message);
    }
  }
}

function snippet(text, n = 200) {
  const s = text.replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

/**
 * Qdrant access for docs search.
 *
 * One instance serves one index, named by its alias (see INDEXES in sources.js).
 *
 * Uses a blue-green alias pattern for zero-downtime re-indexing:
 *   - Search always queries the ALIAS (e.g. "workspace_docs").
 *   - Ingest creates a NEW timestamped collection, upserts into it, then
 *     atomically swaps the alias to point at the new collection.
 *   - The old collection is deleted after the swap.
 *
 * This means search stays available throughout the entire ingest process.
 */

import { createHash } from 'crypto';
import { logger } from '../utils/logger.js';
import { bestSections, RARE } from './ranking.js';

/** Deterministic UUID from a chunk key, so re-ingestion upserts in place. */
export function pointId(key) {
  const h = createHash('sha1').update(key).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/**
 * Is this collection one of the alias's own builds? Exact on purpose: the other
 * index's alias may start with the same words, and its builds must survive.
 */
export function isBuildOf(alias, name) {
  return name.startsWith(`${alias}_`) && /^(\d{14}|bootstrap|migrated)$/.test(name.slice(alias.length + 1));
}

/**
 * One point per passage, with one vector per token. Qdrant scores a passage by
 * adding up, for each token of the question, its closest token in the passage.
 *
 * `hnsw_config.m: 0` switches the approximate index off, so every search compares
 * with every passage. That is exact, and at a thousand passages it takes a few
 * milliseconds; building the graph over every token would take longer than it
 * ever saves. See docs/architecture/docs-rag.md for when that stops being true.
 */
const vectorsConfig = (dim) => ({
  tokens: {
    size: dim,
    distance: 'Dot',
    datatype: 'float16',
    multivector_config: { comparator: 'max_sim' },
    hnsw_config: { m: 0 },
  },
});

export class DocsQdrant {
  constructor({ url, dim, alias }) {
    this.url = url;
    this.dim = dim;
    this.alias = alias;
    this.client = null;
    // The actual collection name used during ingestion (timestamped).
    this._ingestCollection = null;
    // The collection that vectors are reused from, and its points by passage hash.
    this._live = null;
    this._liveIds = new Map();
  }

  async connect() {
    if (!this.client) {
      const { QdrantClient } = await import('@qdrant/js-client-rest');
      this.client = new QdrantClient({ url: this.url, checkCompatibility: false });
    }
    return this.client;
  }

  // ─── Search (queries the alias) ────────────────────────────────────────────

  /**
   * The `limit` best sections for a question. Queries the alias.
   *
   * One request, several searches: the question against every passage, and for each
   * exact name in it, against the passages that hold that name. ranking.js makes one
   * list of them. More passages than `limit` are fetched because a section can be
   * several passages and is answered once.
   */
  async search({ tokens, names = [], limit = 5 }) {
    const client = await this.connect();
    const query = { query: tokens, using: 'tokens', with_payload: true };
    const searches = [
      { ...query, limit: limit * 4 },
      ...names.map((name) => ({ ...query, limit: RARE + 1, filter: { must: [{ key: 'names', match: { value: name } }] } })),
    ];
    const res = await withRetry(() => client.queryBatch(this.alias, { searches }), 'query');
    const [byMeaning, ...byName] = res.map(({ points }) => points);
    return bestSections(byMeaning, byName, limit);
  }

  /** How many passages hold this exact name. */
  async countWithName(name) {
    const client = await this.connect();
    const { count } = await client.count(this.alias, { filter: { must: [{ key: 'names', match: { value: name } }] } });
    return count;
  }

  // ─── Health ────────────────────────────────────────────────────────────────

  /**
   * True only if the alias resolves to a collection that actually has points.
   * Detects a wiped/missing Qdrant volume so startup can rebuild proactively.
   */
  async isIndexReady() {
    const client = await this.connect();
    const col = await this._resolveAlias(client);
    if (!col) return false;
    try {
      const info = await client.getCollection(col);
      const count = info?.points_count ?? info?.pointsCount ?? 0;
      return count > 0;
    } catch {
      return false;
    }
  }

  /** The recipe the live index was built with, or null if it has none (see recipe.js). */
  async liveRecipe() {
    const client = await this.connect();
    const live = await this._resolveAlias(client);
    if (!live) return null;
    const { points } = await client.scroll(live, { limit: 1, with_payload: ['recipe'] });
    return points[0]?.payload?.recipe ?? null;
  }

  // ─── Ingest (blue-green via alias swap) ────────────────────────────────────

  /**
   * Prepare a fresh collection for ingestion. Creates a new timestamped
   * collection; subsequent `upsert()` calls write to it. Call `swapAlias()`
   * when ingestion is complete to atomically make it live.
   */
  async prepareNewCollection() {
    const client = await this.connect();
    const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    this._ingestCollection = `${this.alias}_${ts}`;
    await client.createCollection(this._ingestCollection, { vectors: vectorsConfig(this.dim) });
    await client.createPayloadIndex(this._ingestCollection, { field_name: 'names', field_schema: 'keyword', wait: true });
    logger.info(`[docs-rag] Created new collection "${this._ingestCollection}" (dim=${this.dim})`);
    return this._ingestCollection;
  }

  /** Remember which passages of the live index have vectors made with `recipe`. */
  async openForReuse(recipe) {
    const client = await this.connect();
    this._liveIds.clear();
    this._live = await this._resolveAlias(client);
    if (!this._live) return;

    let offset;
    do {
      const page = await withRetry(
        () => client.scroll(this._live, { limit: 1000, offset, with_payload: ['hash', 'recipe'] }),
        'scroll'
      );
      for (const { id, payload } of page.points) {
        if (payload?.recipe === recipe && payload.hash) this._liveIds.set(payload.hash, id);
      }
      offset = page.next_page_offset;
    } while (offset !== null && offset !== undefined);
  }

  /**
   * The vectors the live index has for these passage hashes. Read batch by batch:
   * a passage has a vector per token, so all of them at once would fill the memory.
   */
  async reusableVectors(hashes) {
    const byId = new Map(hashes.filter((h) => this._liveIds.has(h)).map((h) => [this._liveIds.get(h), h]));
    if (byId.size === 0) return new Map();
    const client = await this.connect();
    const points = await withRetry(
      () => client.retrieve(this._live, { ids: [...byId.keys()], with_payload: false, with_vector: ['tokens'] }),
      'retrieve'
    );
    return new Map(points.map(({ id, vector }) => [byId.get(id), vector.tokens]));
  }

  /** Upsert points into the current ingest collection. */
  async upsert(points) {
    const col = this._ingestCollection;
    if (!col) throw new Error('Call prepareNewCollection() before upsert()');
    const client = await this.connect();
    await withRetry(() => client.upsert(col, { wait: true, points }), 'upsert');
  }

  /**
   * Atomically swap the alias from whatever it currently points at to the new
   * collection, then delete the old one. Search sees zero downtime.
   *
   * Handles the migration case where a legacy collection with the alias name
   * exists (pre-alias setup) — deletes it first to free the name.
   */
  async swapAlias() {
    const newCol = this._ingestCollection;
    if (!newCol) throw new Error('No ingest collection to swap to');
    const client = await this.connect();

    // Migration: if a real collection with the alias name exists (pre-alias era),
    // delete it — Qdrant won't allow an alias with the same name as a collection.
    const { exists: legacyExists } = await client.collectionExists(this.alias);
    if (legacyExists) {
      // Check it's NOT just our alias resolving — aliases don't show in collectionExists,
      // so if this returns true, it's a real collection blocking us.
      const currentAlias = await this._resolveAlias(client);
      // If the alias doesn't resolve (i.e., there's no alias yet), the
      // collection with its name is a legacy one that must be removed.
      if (!currentAlias || currentAlias === this.alias) {
        logger.info(`[docs-rag] Deleting legacy collection "${this.alias}" to free the alias name...`);
        await client.deleteCollection(this.alias);
      }
    }

    // Find what the alias currently points at (if anything).
    const oldCol = await this._resolveAlias(client);

    // Atomic alias update: always delete then create to avoid "Conflict".
    await client.updateCollectionAliases({
      actions: [
        { delete_alias: { alias_name: this.alias } },
        { create_alias: { collection_name: newCol, alias_name: this.alias } },
      ],
    });
    logger.info(`[docs-rag] Alias "${this.alias}" now points to "${newCol}"${oldCol ? ` (was "${oldCol}")` : ''}`);

    // Cleanup: delete the previous collection (retry transient errors; a
    // failure here is non-fatal — the alias already points at the new one).
    if (oldCol && oldCol !== newCol) {
      try {
        await withRetry(() => client.deleteCollection(oldCol), 'deleteCollection');
        logger.info(`[docs-rag] Deleted old collection "${oldCol}"`);
      } catch (e) {
        logger.warn(`[docs-rag] Failed to delete old collection "${oldCol}": ${e.message}`);
      }
    }

    this._ingestCollection = null;

    // Best-effort sweep of any leaked collections from previously failed runs.
    await this.sweepOrphans().catch(() => {});
  }

  /**
   * Delete the half-built ingest collection. Called when an ingest run fails
   * before `swapAlias()` so a partial collection isn't left behind orphaned.
   */
  async dropIngestCollection() {
    const col = this._ingestCollection;
    if (!col) return;
    const client = await this.connect();
    await client.deleteCollection(col).catch((e) =>
      logger.warn(`[docs-rag] Failed to drop partial collection "${col}": ${e.message}`)
    );
    logger.info(`[docs-rag] Dropped partial ingest collection "${col}"`);
    this._ingestCollection = null;
  }

  /**
   * Delete stray "<alias>_*" collections that aren't the live alias target,
   * the bootstrap, or the collection currently being ingested. These accumulate
   * when an ingest run dies between prepareNewCollection() and swapAlias().
   */
  async sweepOrphans() {
    const client = await this.connect();
    const live = await this._resolveAlias(client);
    const keep = new Set([live, this._ingestCollection, `${this.alias}_bootstrap`].filter(Boolean));
    const { collections = [] } = await client.getCollections();
    for (const { name } of collections) {
      if (isBuildOf(this.alias, name) && !keep.has(name)) {
        await client.deleteCollection(name).catch((e) =>
          logger.warn(`[docs-rag] Failed to sweep orphan collection "${name}": ${e.message}`)
        );
        logger.info(`[docs-rag] Swept orphan collection "${name}"`);
      }
    }
  }

  /**
   * Ensure at least one collection exists behind the alias so search doesn't
   * blow up before the first ingest completes. Called on server startup.
   *
   * Also handles migration from the old pre-alias setup where a *collection*
   * named "workspace_docs" existed directly (alias name conflicts with collection name).
   */
  async ensureAlias() {
    const client = await this.connect();

    // Check if the alias already exists and resolves to a collection.
    const existing = await this._resolveAlias(client);
    if (existing) return; // alias works — nothing to do.

    // Migration: if a real collection with the alias name exists (pre-alias
    // setup), rename it so we can create the alias.
    const { exists: collisionExists } = await client.collectionExists(this.alias);
    if (collisionExists) {
      const migratedName = `${this.alias}_migrated`;
      logger.info(`[docs-rag] Found legacy collection "${this.alias}"; renaming to "${migratedName}" to free the alias name.`);
      // Qdrant doesn't support rename, so: create alias pointing at the old
      // collection (which IS the data we want to keep queryable).
      // Actually — Qdrant allows an alias to share the name with a collection
      // only if the collection is deleted first. So we need to recreate:
      // 1. Create a temporary alias pointing at the old collection under a new name? No.
      // The simplest correct path: just delete the old collection and let the
      // first ingest rebuild. The user will have search unavailable only until
      // the background ingest finishes (one time migration).
      await client.deleteCollection(this.alias).catch(() => {});
      logger.info(`[docs-rag] Deleted legacy collection "${this.alias}"; first ingest will rebuild the index.`);
    }

    // No alias yet — create an empty bootstrap collection and point the alias.
    const bootstrap = `${this.alias}_bootstrap`;
    const { exists } = await client.collectionExists(bootstrap);
    if (!exists) {
      await client.createCollection(bootstrap, { vectors: vectorsConfig(this.dim) });
    }
    // Use delete + create to avoid conflict if a stale alias entry exists.
    await client.updateCollectionAliases({
      actions: [
        { delete_alias: { alias_name: this.alias } },
        { create_alias: { collection_name: bootstrap, alias_name: this.alias } },
      ],
    });
    logger.info(`[docs-rag] Bootstrapped alias "${this.alias}" -> "${bootstrap}" (empty, first ingest will replace it)`);
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  /** Resolve which collection the alias currently points at, or null. */
  async _resolveAlias(client) {
    try {
      const aliases = await client.getAliases();
      const entry = aliases?.aliases?.find((a) => a.alias_name === this.alias);
      return entry?.collection_name || null;
    } catch {
      return null;
    }
  }
}

/**
 * Retry transient failures. WSL's localhost port-forwarding can reset a
 * keep-alive socket mid-stream ("fetch failed"); a short backoff recovers it.
 */
async function withRetry(fn, label, attempts = 4) {
  let lastErr;
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const transient = /fetch failed|ECONNRESET|socket hang up|ECONNREFUSED|EPIPE/i.test(
        `${err?.message} ${err?.cause?.code || ''}`
      );
      if (!transient || i === attempts) throw err;
      const delay = 250 * 2 ** (i - 1);
      logger.warn(`[docs-rag] Qdrant ${label} failed (attempt ${i}/${attempts}), retrying in ${delay}ms`);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw lastErr;
}

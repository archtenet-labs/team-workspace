/**
 * What a stored vector depends on, and when it can be used again.
 *
 * A vector is only comparable with vectors made the same way. The RECIPE names
 * everything that decides how a passage becomes a vector, and every point in the
 * index carries it. The hash names the passage. Together they answer the two
 * questions an ingest has: is this index still comparable with the queries this
 * code makes, and has this passage changed since it was embedded.
 */

import { createHash } from 'crypto';
import { DTYPE, EMBED_DIM, MODEL_ID, MODEL_REVISION } from './embedder.js';
import { PASSAGE_FORMAT } from './passage.js';

export const RECIPE = [MODEL_ID, MODEL_REVISION.slice(0, 8), DTYPE, EMBED_DIM, PASSAGE_FORMAT].join(' | ');

export const passageHash = (passage) => createHash('sha256').update(passage).digest('hex');

/**
 * The vectors of every passage, embedding only those that `known` does not have.
 * `known` maps a passage hash to its vectors, and gains the new ones. A passage's
 * vectors depend on nothing but the passage, so this is safe for any part of the
 * index, in any order.
 */
export async function vectorsFor(passages, known, embed) {
  const hashes = passages.map(passageHash);
  const missing = new Map();
  hashes.forEach((hash, i) => {
    if (!known.has(hash)) missing.set(hash, passages[i]);
  });

  const fresh = missing.size > 0 ? await embed([...missing.values()]) : [];
  [...missing.keys()].forEach((hash, i) => known.set(hash, fresh[i]));

  return { hashes, vectors: hashes.map((hash) => known.get(hash)), embedded: missing.size };
}

/**
 * Embeddings for docs search, via Transformers.js (ONNX in-process, no Python).
 *
 * The model is a late-interaction model: it gives a text one short vector per
 * token, not one vector for everything. A search then finds, for each token of
 * the question, the closest token of the passage, and adds the results up
 * (MaxSim, computed by Qdrant). One vector per passage has to average all its
 * sentences; here a single sentence that answers can win on its own.
 *
 * What belongs to the model is code, not configuration: its id and revision, the
 * markers for questions and passages, the vector size, and the punctuation that
 * passages leave out. A wrong value in any of them raises no error, it only makes
 * the results worse. To change the model, read its card, change all of them here,
 * and run `yarn docs:eval`.
 */

import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { logger } from '../utils/logger.js';

export const MODEL_ID = 'lightonai/LateOn';
export const MODEL_REVISION = '62911e105059585d244384c7d17826e35f669c17';
export const DTYPE = 'int8';

/** Numbers per token vector (must match the Qdrant collection). */
export const EMBED_DIM = 128;

const QUESTION = '[Q] ';
const PASSAGE = '[D] ';
const PUNCTUATION = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~';

/** A longer text goes through the model in pieces of this many tokens: memory grows with the square of the length. */
const WINDOW = 1024;

// Model cache is hardcoded to mcp/.cache (git-ignored, self-contained in the
// project — same pattern as the docs index), one folder per model revision.
const __dirname = dirname(fileURLToPath(import.meta.url));
const MODEL_CACHE_DIR = join(__dirname, '..', '..', '.cache', MODEL_REVISION.slice(0, 8));

let modelPromise = null;

/** The model is loaded lazily, once. */
async function getModel() {
  if (!modelPromise) {
    modelPromise = (async () => {
      const { AutoModel, AutoTokenizer, env, Tensor } = await import('@huggingface/transformers');
      env.cacheDir = MODEL_CACHE_DIR;
      env.allowRemoteModels = process.env.TRANSFORMERS_OFFLINE !== '1';
      // The revision is pinned here and not with the `revision` option: Transformers.js
      // 4.2 forgets that option when it looks for the tokenizer, and then needs the
      // network on every start.
      env.remotePathTemplate = `{model}/resolve/${MODEL_REVISION}/`;
      logger.info(`[docs-rag] Loading embedding model ${MODEL_ID} (dtype=${DTYPE}, cache=${MODEL_CACHE_DIR})`);

      const options = { progress_callback: downloadLog() };
      const tokenizer = await AutoTokenizer.from_pretrained(MODEL_ID, options);
      // The repository keeps its ONNX files in the root folder, not in onnx/.
      const model = await AutoModel.from_pretrained(MODEL_ID, { ...options, dtype: DTYPE, subfolder: '' });
      const punctuation = new Set([...PUNCTUATION].map((c) => tokenizer(c, { add_special_tokens: false }).input_ids.data[0]));
      logger.info('[docs-rag] Embedding model ready');

      /** Token ids in, one vector per token out. */
      const run = async (ids) => {
        const row = (values) => new Tensor('int64', BigInt64Array.from(values), [1, values.length]);
        const { output } = await model({ input_ids: row(ids), attention_mask: row(ids.map(() => 1n)) });
        return output.tolist()[0];
      };
      return { tokenizer, run, punctuation };
    })();
  }
  return modelPromise;
}

/**
 * Surface download/load progress so a fresh run (which fetches about 150 MB of
 * model weights) isn't a silent multi-minute freeze.
 */
function downloadLog() {
  const seen = new Set();
  const once = (key, message) => {
    if (seen.has(key)) return;
    seen.add(key);
    logger.info(`[docs-rag] ${message}`);
  };
  return ({ status, file, progress }) => {
    if (!file) return;
    if (status === 'progress') {
      const pct = Math.round(progress || 0);
      once(`${file}:${pct - (pct % 25)}`, `Downloading ${file}: ${pct}%`); // log at ~0/25/50/75/100%
    } else if (status === 'done') {
      once(`done:${file}`, `Fetched ${file}`);
    }
  };
}

/**
 * One unit-length vector per token of `text`, except the tokens in `skip`.
 *
 * Every token gets its vector, however long the text is: a passage is a set of token
 * vectors, so the pieces of a long table simply add up. Never use the tokenizer's own
 * `truncation` for this. It stops at the 299 tokens written in this model's tokenizer
 * file, whatever `max_length` says, and the rest of the passage cannot be found.
 */
async function tokenVectors(text, skip) {
  const { tokenizer, run } = await getModel();
  const ids = [...tokenizer(text).input_ids.data];
  const [start, end] = [ids.slice(0, 2), ids.slice(-1)]; // what the model expects around a text
  const body = ids.slice(2, -1);

  const vectors = [];
  for (let i = 0; i === 0 || i < body.length; i += WINDOW) {
    const piece = [...start, ...body.slice(i, i + WINDOW), ...end];
    const rows = await run(piece);
    vectors.push(...rows.filter((_, j) => !skip.has(piece[j])).map(unitLength));
  }
  return vectors;
}

/** Five decimals are more than the int8 model has, and keep the request to Qdrant small. */
function unitLength(vector) {
  const length = Math.hypot(...vector) || 1;
  return vector.map((x) => Math.round((x / length) * 1e5) / 1e5);
}

/**
 * Embed an array of passage texts -> one array of token vectors each.
 *
 * One at a time on purpose. A batch pads every text to the longest one, and the
 * int8 model picks its integer scale from the whole padded input, so the same
 * passage gets different vectors depending on what it was batched with. Alone,
 * a passage always gets the same vectors.
 */
export async function embedPassages(texts) {
  const { punctuation } = await getModel();
  const vectors = [];
  for (const text of texts) vectors.push(await tokenVectors(PASSAGE + text, punctuation));
  return vectors;
}

/** Embed a single question -> its token vectors. */
export async function embedQuery(text) {
  return tokenVectors(QUESTION + text, new Set());
}

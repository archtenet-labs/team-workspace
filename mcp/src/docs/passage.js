/**
 * The text that stands for a chunk in BOTH halves of the index: its heading
 * path, then its own text.
 *
 * A section's topic is usually in its heading and often nowhere else, so a
 * passage indexed without it cannot be found by its own title. The heading path
 * is also stored beside the text for display, which is why leaving it out here
 * is easy to miss: every result still shows the heading.
 *
 * Everything that embeds or tokenizes a chunk goes through this function. The
 * payload keeps `text` and `headingPath` apart. PASSAGE_FORMAT names the format
 * in the index (recipe.js): change both together, and the next ingest rebuilds
 * every vector.
 */
export const PASSAGE_FORMAT = 'heading path + text';

export function passageText({ headingPath, text }) {
  return `${headingPath}\n\n${text}`;
}

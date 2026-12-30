/**
 * From the passages Qdrant returns to the sections a search answers with.
 */

/**
 * A name decides the order only when at most this many passages hold it. A name
 * that is everywhere says nothing about which passage answers.
 */
export const RARE = 5;

/**
 * @param {object[]} byMeaning passages with their score, from the whole index
 * @param {object[][]} byName for each name in the question, the passages that hold it
 *   (one more than RARE when there are more)
 *
 * Passages that hold a rare name of the question come first; inside both groups the
 * model's score decides. A long section is several passages, and one section would
 * fill the list with them, so only its best passage stays.
 */
export function bestSections(byMeaning, byName, limit) {
  const points = new Map(byMeaning.map((p) => [p.id, p]));
  const held = new Map();
  for (const passages of byName) {
    if (passages.length > RARE) continue;
    for (const p of passages) {
      points.set(p.id, p);
      held.set(p.id, (held.get(p.id) ?? 0) + 1);
    }
  }

  const names = ({ id }) => held.get(id) ?? 0;
  const sorted = [...points.values()].sort(
    (a, b) => names(b) - names(a) || b.score - a.score || (a.id < b.id ? -1 : 1)
  );

  const seen = new Set();
  return sorted
    .filter(({ payload }) => {
      const section = `${payload.filePath}#${payload.headingPath}`;
      return !seen.has(section) && seen.add(section);
    })
    .slice(0, limit);
}

/**
 * Exact names in a text: settings, functions, files, keys, error codes.
 *
 * The model compares meaning, and a name such as FLUSHALL has hardly any. A
 * question about one passage of a long page can then miss the only passage that
 * holds the name. So every passage is stored with the names in it, and a search
 * for a rare name puts the passages that hold it first (see ranking.js).
 *
 * A name is a word that ordinary writing does not produce: it has `_`, `:`, `/`
 * or `.` inside, a capital after a small letter, or only capitals. A word with a
 * hyphen alone is no name: "end-to-end" is ordinary writing.
 */

const WORD = /[A-Za-z0-9][\w.:/-]*[A-Za-z0-9]/g;

const isName = (word) =>
  /[_:/.]/.test(word) || (!word.includes('-') && (/[a-z][A-Z]/.test(word) || /^[A-Z][A-Z0-9]{2,}$/.test(word)));

/** The names in `text`, in lower case, each once. */
export function exactNames(text) {
  const names = (text.match(WORD) || []).filter(isName);
  // `UsersService.create` also holds `UsersService`, `docs/README.md` also `README`.
  const parts = names.flatMap((name) => name.split(/[:/.]+/)).filter((part) => part.length > 2 && isName(part));
  return [...new Set([...names, ...parts].map((name) => name.toLowerCase()))];
}

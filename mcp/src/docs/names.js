/**
 * Exact names in a text: settings, functions, files, keys, error and ticket codes.
 *
 * The model compares meaning, and a name such as FLUSHALL has hardly any. A
 * question about one passage of a long page can then miss the only passage that
 * holds the name. So every passage is stored with the names in it, and a search
 * for a rare name puts the passages that hold it first (see ranking.js).
 *
 * A name is a word that ordinary writing does not produce: it has `_`, `:`, `/`
 * or `.` inside, a capital after a small letter, or only capitals. A word with a
 * hyphen alone is no name, because "end-to-end" is ordinary writing. Two kinds of
 * hyphenated word are: a ticket code such as TW-42, also inside a longer word, and
 * a header such as x-trace-id. A number alone is no name either.
 */

const WORD = /[A-Za-z0-9][\w.:/-]*[A-Za-z0-9]/g;
const CODE = /(?<![\w-])[A-Z]{2,}-\d+(?!\w)/g;
const HEADER = /^x-\w+-\w/i;

const isName = (word) =>
  /[_:/.]/.test(word) || HEADER.test(word) || (!word.includes('-') && (/[a-z][A-Z]/.test(word) || /^[A-Z][A-Z0-9]{2,}$/.test(word)));

/** The names in `text`, in lower case, each once. */
export function exactNames(text) {
  const names = (text.match(WORD) || []).filter(isName);
  // `UsersService.create` also holds `UsersService`, `docs/README.md` also `README`.
  const parts = names.flatMap((name) => name.split(/[:/.]+/)).filter((part) => part.length > 2 && isName(part));
  const codes = text.match(CODE) || [];
  return [...new Set([...names, ...parts, ...codes].map((name) => name.toLowerCase()))];
}

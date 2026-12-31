/**
 * Which workspace files feed the two indexes: docs_search, for how things
 * work today, and docs_search_work, for planned and past work.
 *
 * This is a DECLARATIVE corpus definition, deliberately hand-curated rather
 * than "index every .md in the workspace". A workspace with a dozen cloned
 * repos contains a lot of markdown that is not team knowledge — vendored docs,
 * generated changelogs, scaffolding templates — and indiscriminate indexing
 * drowns our own docs in noise.
 *
 * Curate with two questions:
 *   1. Would a teammate ever ask a question this file answers?
 *   2. If it ranks first, is that a good answer or a distraction?
 *
 * Paths are workspace-relative (posix). Inspect the resolved list any time:
 *   cd mcp && yarn docs:sources
 */

import { existsSync, readdirSync } from 'fs';
import { join, relative, sep } from 'path';

// Dirs we never descend into, anywhere.
const IGNORE_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'coverage',
  '.cache', '.docs-index', '.qdrant-storage', '.next', '.turbo',
]);

/**
 * Corpus definition. Each entry is one of four shapes:
 *   { file }                          — a single markdown file
 *   { base, match: 'all' }            — every *.md under base (recursive)
 *   { base, match: 'readme' }         — every README.md under base (recursive)
 *   { base, match: 'readme', depth }  — README.md limited to `depth` dir levels
 *
 * Any `base` entry also accepts `exclude: ['dirName', ...]` — directory names
 * skipped at any depth beneath that base — and `omit: ['path', ...]`, single
 * files left out, relative to the base.
 */

/**
 * The folders of docs/ that hold plans and dated records, by the kind of work a
 * file in them describes. They feed docs_search_work; only their READMEs, which say how
 * the folder is used, feed docs_search.
 */
const WORK_KINDS = {
  SPECs: 'spec',
  tasks: 'task',
  release: 'runbook',
  spikes: 'spike',
  incidents: 'incident',
};

// Shared-backend packages whose READMEs carry context worth retrieving.
// Hand-picked rather than globbed: most packages are thin wrappers whose
// READMEs are one line of install instructions, and they take result slots
// without ever being the right answer. This example does not carry that library:
// a path that does not exist is skipped.
const COMMON_BACKEND_PACKAGES = [
  'exception-handler',
  'cache-manager',
  'database-access',
  'authorization',
  'translations',
];

export const SOURCES = [
  // ── Primary corpus ────────────────────────────────────────────────────────
  // Everything under docs/ — guides, business flows, architecture — EXCEPT the
  // folders of plans and dated records. See the note below on why those must not
  // share a ranked list with it.
  { base: 'docs', match: 'all', exclude: Object.keys(WORK_KINDS) },
  ...Object.keys(WORK_KINDS).map((dir) => ({ file: `docs/${dir}/README.md` })),

  // ── In docs_search_work, not here: specs, tasks and dated records ────────
  //
  // Specs (docs/SPECs/) and task one-pagers (docs/tasks/) describe INTENT — what
  // someone plans to build. Release runbooks, spikes and incidents describe ONE
  // DAY. The rest of docs/ describes REALITY — what exists. All of them in one
  // index is actively harmful, in a way that gets worse as the backlog grows:
  //
  //   1. Duplication. A spec and the doc written after it cover the same
  //      feature in similar words, so a query matches both. The agent spends
  //      context reading two accounts of one thing.
  //   2. Tense collapse. Retrieval has no notion of "planned" vs "shipped". A
  //      spec for an UNIMPLEMENTED feature reads exactly like documentation of
  //      a working one, and the agent answers as though the feature exists.
  //      That is a wrong answer delivered confidently — the failure mode this
  //      whole design exists to avoid.
  //   3. Fact-checking tax. Once burned, you cannot trust any result without
  //      opening it to check whether it is a plan or a description. That
  //      erases the point of a retrieval layer.
  //
  // They are still worth finding, so WORK_SOURCES below puts them into a SEPARATE
  // collection behind a separate tool: the caller chooses between "what is
  // planned, or was done?" and "what is true?", and never gets a blend.
  //
  // A delivered spec's durable output is the code, plus whatever it moved into
  // these indexed docs. The spec itself stays as the decision record — the "why
  // we rejected X" that reference documentation never carries well.
  //
  // This is why the docs/ entry above carries an exclude rather than specs living
  // outside docs/. Specifications are team knowledge and belong in docs/ next to
  // everything else; the split is a RETRIEVAL decision, not a statement about
  // where the files should live.

  // ── In neither index: agent skills and rules ─────────────────────────────────────────────────────────
  // Connector docs describe real, runnable tooling and its output contract —
  // genuine knowledge, worth retrieving.
  //
  // `skills` and `rules` are excluded, for the same reason. Both are
  // INSTRUCTIONS ADDRESSED TO AN AGENT, not knowledge about the system, and
  // every agent already receives them: skills through its own wrapper
  // (.github/skills, .kiro/skills, .agents/skills, .claude/commands) routing to
  // the canonical body in .ai/skills, and rules through its pointer file
  // (AGENTS.md, CLAUDE.md, .github/copilot-instructions.md, …) routing to
  // CONTRIBUTING.md and .ai/rules. They are delivered by the agent runtime, so
  // indexing them adds a second, worse delivery path: procedural text competing
  // with reference docs in a ranked list, matching on the domain words it
  // necessarily contains.
  //
  // The rules are the sharper case of the two. `.ai/rules/environments-and-
  // ownership.md` says what dev/test/prod MEAN; `infra/git-ops/README.md` says
  // what is actually deployed to them. Both answer "how do environments work
  // here" on the same vocabulary, and only one of them is a fact about the
  // system — so a ranked list that can return either is a list that sometimes
  // answers a factual question with a policy.
  //
  // `.ai/whoami.example.md` is a template and stays all the same: it is where "how do
  // I tell the agent who I am" is answered.
  { base: '.ai', match: 'all', exclude: ['skills', 'rules'] },

  // ── Service READMEs ───────────────────────────────────────────────────────
  // depth: 1 means a newly cloned service is picked up on the next ingest with
  // no edit to this file, while nested per-module READMEs stay out. Where
  // auto-discovery is safe, use it; where it isn't, enumerate.
  { base: 'frontend', match: 'readme', depth: 1 },
  { base: 'backend', match: 'readme', depth: 1 },
  { base: 'libs', match: 'readme', depth: 1 },

  // Hand-picked shared-backend package READMEs (deeper than depth: 1 above).
  ...COMMON_BACKEND_PACKAGES.map((pkg) => ({
    file: `libs/tw-common-backend/packages/${pkg}/README.md`,
  })),

  // ── Infra & workspace tooling ─────────────────────────────────────────────
  { base: 'infra', match: 'readme' },
  { base: 'configs', match: 'readme' },
  { base: 'scripts', match: 'readme' },

  // ── Individual files ──────────────────────────────────────────────────────
  { file: 'README.md' },      // workspace overview
  { file: 'mcp/README.md' },  // this MCP server
];

/** The corpus of docs_search_work. Templates and the folders' own READMEs are not work. */
export const WORK_SOURCES = Object.entries(WORK_KINDS).map(([dir, kind]) => ({
  base: `docs/${dir}`,
  match: 'all',
  exclude: ['_template'],
  omit: ['README.md', '_template.task.md'],
  kind,
}));

/** The two indexes: the tool that searches each, its files, and its Qdrant collection. */
export const INDEXES = {
  docs: {
    tool: 'docs_search',
    sources: SOURCES,
    alias: process.env.DOCS_RAG_COLLECTION || 'workspace_docs',
  },
  work: {
    tool: 'docs_search_work',
    sources: WORK_SOURCES,
    alias: process.env.DOCS_RAG_WORK_COLLECTION || 'workspace_work',
  },
};

const isMarkdown = (name) => name.toLowerCase().endsWith('.md');
const isReadme = (name) => name.toLowerCase() === 'readme.md';

function walk(absDir, { accept, maxDepth = Infinity, exclude }, depth = 0, out = []) {
  if (!existsSync(absDir)) return out;
  for (const e of readdirSync(absDir, { withFileTypes: true })) {
    const abs = join(absDir, e.name);
    if (e.isDirectory()) {
      if (IGNORE_DIRS.has(e.name) || e.name.startsWith('.')) continue;
      if (exclude?.has(e.name)) continue;
      if (depth < maxDepth) walk(abs, { accept, maxDepth, exclude }, depth + 1, out);
    } else if (accept(e.name)) {
      out.push(abs);
    }
  }
  return out;
}

/**
 * Resolve a corpus definition against the workspace root into a de-duplicated,
 * sorted list of { abs, rel, kind } markdown files (rel = workspace-relative
 * posix path; kind only for docs_search_work).
 *
 * Missing paths are skipped silently: entries may point at repos that this
 * developer has not cloned yet, and a partial corpus is the normal state.
 */
export function collectDocFiles(workspaceRoot, sources = SOURCES) {
  const found = new Map(); // abs -> kind

  for (const src of sources) {
    if (src.file) {
      const abs = join(workspaceRoot, src.file);
      if (existsSync(abs)) found.set(abs, src.kind);
      continue;
    }
    const base = join(workspaceRoot, src.base);
    const accept = src.match === 'readme' ? isReadme : isMarkdown;
    // depth counts directory levels below `base`: depth 1 = base + one level.
    const maxDepth = src.depth ?? Infinity;
    const exclude = src.exclude ? new Set(src.exclude) : null;
    const omit = new Set((src.omit ?? []).map((path) => join(base, path)));
    for (const abs of walk(base, { accept, maxDepth, exclude })) if (!omit.has(abs)) found.set(abs, src.kind);
  }

  return [...found.keys()]
    .sort()
    .map((abs) => ({ abs, rel: relative(workspaceRoot, abs).split(sep).join('/'), kind: found.get(abs) }));
}

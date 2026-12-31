# RAG over the Team Documentation

How the workspace makes its own markdown searchable by an AI agent: a local
retrieval layer that compares a question with the text word by word, exposed as two MCP tools:
`docs_search` for how things work now, `docs_search_work` for plans and past work.

- **Operations and troubleshooting:** [Docs Search Operations](../guides/docs-rag-operations.md)
- **What triggers a rebuild:** [Workspace Automation](../guides/workspace-automation.md)
- **Setup and tool catalogue:** [MCP Server Guide](../guides/mcp-server.md)

---

## The 60-second version

Documentation is markdown spread across the workspace: `docs/`, feature specs,
agent connector docs, and the README of every service and lib. Rich, but too
large for a human or an LLM to scan. Without a retrieval layer an agent `grep`s
its way around — slow, context-expensive, and blind to anything phrased
differently from the query.

The agent gets a tool it calls **before opening any file**: it asks *"where is X
documented?"* and gets back a short ranked list of **pointers** — file path,
heading path, line range, snippet, score — then reads the real file itself.

Two things decide the ranking:

- **Every word gets a vector.** A small local model turns a passage into one vector
  **per token**, not one vector for the whole text. A passage scores well when each word
  of the question finds something close in it: *"how does login work?"* finds a section
  titled *"M2M Authentication"*, and one sentence that answers is enough, however long the
  passage around it is.
- **Rare exact names come first.** When the question holds a name such as
  `OPERATIONAL_STATUS_TRANSITION`, and only a few passages contain it, those passages lead
  the list.

What the model reads is the section's **heading path, then its body**. The vectors live
in a Qdrant collection, and Qdrant does the comparing. Everything runs **locally**: the
model inside Node (ONNX), Qdrant in a local container. No Python, no cloud API, no data
leaving the machine.

It looks after itself: the index rebuilds when docs change on pull, at most once
a day otherwise, and self-heals if the Qdrant volume is wiped. Rebuilds are
**zero-downtime** via a blue-green alias swap. The feature is **opt-in and
isolated** — off by default, and when it breaks, only this one tool breaks.

---

## Why one small model, and no keyword index

Three properties of a team-docs corpus drive every decision below. If your
corpus differs, revisit these first.

**It is a routing problem, not a scale problem.** A few thousand chunks is
nothing. The consumer is already a strong LLM that can judge relevance itself
and issue query variants. Retrieval does not need to be clever — it needs to be
a **precise router**. That rules out query-rewriting layers and multi-stage
pipelines: they add latency and failure modes. A second embedding model was measured
beside this one. It put the right section first for 66 of 82 questions instead of 59, for
twice the memory in every agent session, and the answer was in the top five almost as
often without it: 75 questions instead of 76. We left it out.

**It is identifier- and table-heavy.** Role values, env var names, market codes,
file paths, project IDs. One vector for a whole passage blurs them:
`role:workspace:team_lead` and `role:workspace:regional_admin` look nearly identical.
The usual answer is a keyword index (BM25) beside the embeddings, and this workspace had
one. With a vector per token it no longer pays. It added nothing to the answers to questions
in plain words, made them worse with more weight, and was a second artefact that had to match the index. What it was needed
for is exact names, and [one rule](#exact-names) does that better.

**Hand-maintained index files drift.** A `docs/README.md` full of links rots the
moment a file is renamed. Any tool that reads *the real files* on every ingest
is immune to that class of rot.

---

## Two tools, deliberately layered

The two layers are an outline and a search. The search comes as a pair of tools over
two separate corpora, so that a plan never answers a question about the present.

| Tool | What it returns | Infra needed | Always on? |
| --- | --- | --- | --- |
| `docs_map` | Table of contents of `docs/`: every file → H2/H3 sections → line ranges + a one-line summary each | none | ✅ yes |
| `docs_search` | Ranked section pointers across the curated corpus of how things work **now** | embedding model + Qdrant | ⛳ opt-in (`DOCS_SEARCH_ENABLED`) |
| `docs_search_work` | The same pointers, each with its `kind`, across specs, task plans, release runbooks, spikes and incidents | the same | ⛳ the same switch |

`docs_map` is the zero-dependency fallback. It parses markdown headings on
demand (milliseconds) and is *always* available, so a team gets most of the
value with no infrastructure at all. It is also the honest answer to *"do we
even need RAG?"* — ship `docs_map` first, use it, and only then build
`docs_search` for the conceptual queries an outline cannot route.

All obey the same contract: **pointers, not prose.** No tool answers the
question. They locate the section; the agent reads the file and answers. This
keeps the retrieval layer dumb, debuggable, and free of the
"summarise-then-hallucinate" failure mode.

Note the scope difference: `docs_map` covers `docs/` only; `docs_search` covers
the wider curated corpus below.

---

## Architecture

```txt
        ┌───────────────────── AI agent (Claude, Kiro, Cline…) ───────────────┐
        │                    calls tools over MCP (stdio)                     │
        └──────────────┬───────────────────────────────────────┬──────────────┘
                       │ docs_search, docs_search_work         │ docs_map(filter)
                       ▼                                       ▼
   ┌────────────────────────────────────────────┐   ┌──────────────────────────┐
   │ QUERY PATH  (src/docs/search.js)           │   │ OUTLINE PATH (tools.js)  │
   │ 1. embedQuery()  → one vector per token    │   │ walk docs/ → headings →  │
   │ 2. exactNames()  → names in the question   │   │ table of contents        │
   │ 3. qdrant.search() → passages, by MaxSim   │   │ (no deps, no state)      │
   │ 4. bestSections() → {path, heading, …}     │   └──────────────────────────┘
   └───────────────┬────────────────────────────┘
                   │ query ALIAS "workspace_docs" or "workspace_work"
                   ▼
        ┌──────────────────────┐   blue-green   ┌──────────────────────────────────┐
        │ Qdrant               │◄───────────────│ INGEST PATH                      │
        │ 1 collection / index │  alias swap    │ (scripts/ingest-docs.mjs)        │
        │ • tokens (128 each)  │                │ collect → redact → chunk →       │
        │ • names in the chunk │                │ embed what changed →             │
        │ • payload per chunk  │                │ upsert → swap → cleanup          │
        └──────────────────────┘                └──────────────────────────────────┘
                                                              ▲
                                                              │ five triggers
                                          startup self-heal · daily staleness ·
                                          git post-merge/post-rewrite hooks ·
                                          daily workspace setup · manual
```

Each module is one responsibility, which is what makes the design portable:

| File | Responsibility |
| --- | --- |
| `mcp/src/docs/sources.js` | Corpus definition: which files feed which of the two indexes |
| `mcp/src/docs/redact.js` | Takes secrets out of a file before anything is indexed |
| `mcp/src/docs/chunker.js` | Heading-aware markdown chunking, atomic tables/code |
| `mcp/src/docs/passage.js` | The text the model reads: heading path, then body |
| `mcp/src/docs/names.js` | Finds the exact names in a passage and in a question |
| `mcp/src/docs/embedder.js` | One vector per token, via Transformers.js (ONNX, in-process) |
| `mcp/src/docs/recipe.js` | The settings a vector was made with, and which stored vectors can be reused |
| `mcp/src/docs/qdrant.js` | Client, query, blue-green alias lifecycle, retries |
| `mcp/src/docs/ranking.js` | From passages to sections: rare names first, one result per section |
| `mcp/src/docs/search.js` | Query-time orchestration (`docs_search`, `docs_search_work`) |
| `mcp/src/docs/bootstrap.js` | Startup: auto-start Qdrant, validate index, auto-rebuild |
| `mcp/src/docs/qdrant-runtime.js` | Auto-start the local Qdrant container |
| `mcp/src/docs/ingest-state.js` | Daily-refresh bookkeeping |
| `mcp/src/docs/outline.js` + `tools.js` | `docs_map` |
| `mcp/src/docs/schemas.js` | MCP tool declarations |
| `mcp/scripts/ingest-docs.mjs` | The ingestion pipeline |

The retrieval logic proper is a few hundred lines. Most of the rest is the
reliability engineering below — which is the part that turns a working prototype
into something that runs unattended on every machine.

---

## The corpus — declared, not discovered

`sources.js` is a **declarative corpus definition**, deliberately a hand-curated
list rather than "index every `.md` in the workspace". This is the single
highest-leverage decision in the whole design, and the one most often skipped.

Each entry is one of four shapes:

```javascript
{ file }                          // a single markdown file
{ base, match: 'all' }            // every *.md under base (recursive)
{ base, match: 'readme' }         // every README.md under base (recursive)
{ base, match: 'readme', depth }  // README.md limited to `depth` dir levels
// any `base` entry also accepts `exclude: ['dirName', …]` and `omit: ['file.md', …]`
```

There are two such lists: `SOURCES` for `docs_search` and `WORK_SOURCES` for
`docs_search_work`. Inspect both, resolved to files, at any time — it is instant, and it is the
only way to see what a `depth` or `exclude` rule actually did:

```bash
cd mcp && yarn docs:sources
```

### Curate by asking two questions

For every candidate file:

1. **Would a teammate ever ask a question this file answers?**
2. **If it ranks first, is that a good answer — or a distraction?**

Question 2 is the one that gets skipped. A file can be genuinely useful to read
and still be harmful in a ranked list, because retrieval does not present it
with any of the context that makes it useful. It arrives as "here is the answer",
stripped of "…according to a plan from last quarter".

### What this workspace deliberately keeps out

Out of `docs_search`, and searched with `docs_search_work` instead:

| Kept apart | Why |
| --- | --- |
| **Feature specs** (`docs/SPECs/`) | Describe *intent*, not reality — see below |
| **Task documents** (`docs/tasks/`) | Same, plus they are numerous and short-lived |
| **Release runbooks, spikes, incidents** | True on one day, and written in the present tense of that day |

Out of both:

| Excluded | Why |
| --- | --- |
| **Agent skills** (`.ai/skills/`, and every mirror) | Instructions *to* an agent, not knowledge *about* the system |
| **`CHANGELOG.md`** (anywhere) | Rewritten by CI on every pipeline; never searched |
| **Scaffolding templates** (`_template/`) | Placeholder prose that matches structural queries |
| **`.github/`, `.kiro/`, `.agents/` skill mirrors** | Thin wrappers carrying a skill's *name* but none of its content |
| **`node_modules/`, `dist/`, vendored docs** | Other people's words, in volume |

### Case study: why specs and tasks are the worst offenders

This is worth spelling out, because specs look like exactly the kind of rich
internal documentation a retrieval layer should love. Indexing them alongside
reference docs causes three compounding problems.

**1. Duplication inflates the agent's context.** A spec and the documentation
written after it describe the same feature in similar language. A query about
that feature matches both, so the agent burns two of its five result slots — and
then a chunk of its context window — reading two accounts of one thing. The
second adds nothing but costs the same.

**2. Tense collapse — the dangerous one.** Retrieval has no concept of
*planned* versus *shipped*. A spec for a feature that **was never built** reads
exactly like documentation of one that works: same domain vocabulary, same
confident declarative sentences, often more detail than the real docs because it
was written when someone was thinking hard about it. The agent retrieves it,
believes it, and answers that a feature exists. **That is a wrong answer
delivered with full confidence** — precisely the failure this design exists to
prevent, reintroduced through the corpus instead of the code.

It is worse than a missing answer. A missing answer is visible; the agent says
it could not find anything. A confident description of a non-existent feature is
invisible until it reaches production.

**3. Trust erosion imposes a fact-checking tax.** Once someone has been burned
by (2), no result can be trusted without opening it to check whether it is a
plan or a description. That erases the entire value of a pointer-based
retrieval layer, whose premise is that a ranked pointer is cheap enough to act
on.

**What to do instead.** Specs stay in the repo and stay findable, through a tool
of their own. `docs_search_work` searches a **separate collection**: specs, task plans,
release runbooks, spikes and incidents. The caller chooses between *"what is
true?"* and *"what is planned, or was done?"*, and every `docs_search_work` result names
its kind. The two never compete in one undifferentiated ranked list.

The example in this repository shows why. Ask `docs_search` what happens when a
price changes during checkout, and the answer is the 409 that customers get today.
Ask `docs_search_work` whether anybody wants to change that, and the answer is
[TW-42](../SPECs/TW-42-price-lock/README.md), a plan to hold the price. In one
list, the plan would answer the first question too, with more detail and no hint
that it was never built.

Note where they live: **inside `docs/`, not in a tool's directory.** Editors and
assistants change; specifications outlive them, so they belong with the rest of
the team's knowledge. Keeping them out of `docs_search` is a *retrieval* decision,
expressed as an `exclude` on the `docs` entry — not a statement that
they are second-class documents.

The same reasoning applies to incident write-ups about since-fixed bugs, runbooks
of past releases, meeting notes and ADR drafts: **recency and specificity are
not relevance.** A high-detail historical or hypothetical document is exactly
what a naive corpus over-retrieves, because detail is what embeddings reward.

### Case study: why agent skills do not belong either

Skill files (`.ai/skills/*/SKILL.md`) are step-by-step instructions addressed to
an AI agent — "ask the user for the ticket ID, then query Grafana, then…". Two
reasons they stay out:

- **The agent already has them.** Every tool picks skills up through its own
  wrapper (`.github/skills`, `.kiro/skills`, `.agents/skills`,
  `.claude/commands`), which routes to the canonical body in `.ai/skills/`.
  Indexing them adds a *second, worse* delivery path for content the runtime
  already delivers correctly.
- **They pollute ranking.** A skill about debugging production issues is dense
  with the vocabulary of production issues, so it competes with the
  architecture doc that actually explains the system — and wins on
  vocabulary while answering a different question. The agent receives
  procedure where it asked for facts.

Their connector docs are a different matter and **are** indexed: those describe
real, runnable tooling and its output contract, which is knowledge.

### Where auto-discovery is safe, use it

Not every rule should be a hand-written list. Two decisions worth stealing:

- **`depth: 1` on `frontend`, `backend` and `libs`** means a newly cloned
  service's README is picked up on the next ingest without anyone editing
  `sources.js`, while nested per-module READMEs stay out. Enumerate where
  enumeration is the point; auto-discover where the shape is predictable.
- **`exclude: ['skills']` on `.ai`** keeps the connector docs and drops the
  agent instructions with one word, instead of listing every connector by hand
  and forgetting the next one.

`IGNORE_DIRS` skips `node_modules`, `.git`, `dist`, `build`, `coverage`,
`.cache`, `.docs-index`, `.qdrant-storage`, `.next`, `.turbo`, and any dotted
directory, at any depth.

### Corpus hygiene is not a one-time decision

A corpus curated correctly at 200 files degrades on its own as the repo grows:
someone adds a docs directory, a new repo arrives with its own conventions, a
`depth: 1` rule quietly starts matching six new services. Nothing breaks — the
results just get a little worse each month.

Two habits keep it honest, both cheap:

- **Read `yarn docs:sources` whenever you change `sources.js`,** and skim it
  quarterly regardless. The list is short enough to actually read, which is the
  reason it is a declaration rather than a glob.
- **Measure retrieval against a golden set on a schedule.** See
  [Evaluating Retrieval Quality](../guides/docs-rag-evaluation.md) — the
  degradation described above is invisible without it.

## The pipeline, stage by stage

### 1. Chunking — heading-aware, tables and code atomic

`chunker.js` segments a document into `heading | code | table | paragraph`
segments, then assembles chunks while tracking the heading stack. The rules, in
priority order:

1. **Split on markdown headings**, so every chunk has one clear topic.
2. **Tables and fenced code blocks are atomic** — never split, even when that
   overshoots the size cap.
3. Oversized sections sub-split **on paragraph boundaries only**.
4. Every chunk carries its **full heading path** (`H1 > H2 > H3`), and the path is
   the first line of the text that is embedded (`passage.js`), so a three-line
   paragraph still brings its topic with it.

Check rule 4 in your own code rather than in its documentation. This page claimed it
from the start, while the ingest indexed the body alone and kept the path for
display. Nothing failed. The results were plausible, and the evaluation of the day
counted files, so it could not see that the right file often came with the wrong
section. What the fix changed is measured in
[Evaluating Retrieval Quality](../guides/docs-rag-evaluation.md#worked-example-the-heading-path-that-was-never-indexed).

Rule 2 matters most and is the single most important thing to copy. **A
half-table chunk reads as complete.** The agent retrieves a status table cut off
after four of nine rows, has no signal that anything is missing, and confidently
answers with a subset. That is the worst failure mode a docs assistant has, and
it is silent. Splitting mid-code-fence has the same shape: syntactically
plausible, semantically wrong.

`DOCS_RAG_CHUNK_MAX` (default 1,000 characters) is a *target*, not a hard limit,
precisely so rule 2 can win.

Chunk payload stored per point: `filePath`, `headingPath`, `text`, `startLine`,
`endLine`, `names`, `hash` and `recipe`, plus `kind` in the `docs_search_work` index. The line range
is what lets the agent read exactly the right slice of the file afterwards; the hash
and the recipe are what let the next ingest
[reuse the vectors](#6-ingestion-end-to-end).

### 2. Local embedding generation — ONNX, in-process, no Python

This is the part teams usually assume needs a Python service or a cloud API. It
does not. `@huggingface/transformers` runs ONNX models directly in Node via the
`onnxruntime-node` backend: one npm dependency, no sidecar process, no HTTP hop,
no Python toolchain on developer machines.

**Model:** `lightonai/LateOn` — Apache-2.0, English, trained for search. The `int8` ONNX
weights are ~150 MB on disk. It did better than thirteen others that run the same way, on
questions about this documentation; how that was measured is in the
[evaluation guide](../guides/docs-rag-evaluation.md#worked-example-choosing-the-model).

Seven non-obvious details, each of which costs a day if you get it wrong:

- **A question and a passage are marked differently.** This model expects `[Q]` and `[D]`
  in front, other models a sentence in front of the question only. A missing marker raises
  no error, it silently lowers recall.
- **Check what the tokenizer cuts.** This model's tokenizer file says 299 tokens, and
  Transformers.js stops there whatever `max_length` you pass, without a word. 89 of the 767
  passages were longer, so their ends could not be found. `embedder.js` never asks it to
  truncate, and sends a long passage through the model in pieces.
- **Each passage is embedded on its own.** A batch pads every text to the longest
  one, and the `int8` model picks its integer scale from the whole padded input, so
  the same passage gets slightly different vectors depending on its neighbours. Alone,
  a passage always gets the same vectors, which is what makes them safe to
  reuse. It is faster too: there is no padding to compute.
- **Quantization is selected via `dtype`**, not the v2-era `{ quantized: true }`.
  Passing the old option is accepted and ignored, giving you fp32 weights and 4×
  the memory with no warning.
- **The revision is pinned, and the model is code, not configuration.** Its markers,
  vector size and punctuation list belong together. A variable that changes only the name
  leaves the rest wrong, and nothing fails.
- **The model is a lazy singleton.** One promise, loaded on first use, reused for
  the life of the process. Loading per call would be catastrophic (~1 s each).
- **Progress must be surfaced.** A first run downloads the weights; without a
  `progress_callback` that is a silent multi-minute freeze that looks like a
  hang, and people kill it.

Pre-warm the cache on a fresh machine so the first real query isn't slow:

```bash
cd mcp && yarn docs:download-model
```

### 3. One vector per token — late interaction

Most embedding models give a text **one** vector. A passage about three things gets the
average of the three, and a sentence that answers the question is a small part of it. The
longer the passage, the more of it is averaged away.

A **late-interaction** model (ColBERT is the first of the family) keeps one short vector
per token, and the comparison happens at search time:

1. for each token of the question, find the most similar token of the passage;
2. add these similarities up. That sum, **MaxSim**, is the passage's score.

Each vector is made with the whole passage in view, so *cache* beside *Redis* and *cache*
beside *browser* are different vectors: this is not keyword matching. But every word of the
question has to find its own evidence, which is what a routing problem needs.

The method, and not only a newer model, makes the difference. The same team published
two models trained on the same data, one with a vector per token and one with a vector per
passage. On the 120 questions used for choosing, the first put the right section first for
85, the second for 75.

The price is storage and arithmetic: this corpus has about 165 vectors per passage instead
of one. For 800 passages that is about 110 MB on disk, and Qdrant needs a few milliseconds to
compare a question with all of them.

### 4. Storage — one collection, one point per passage

Each index is one collection. Each chunk is a single Qdrant point holding its token
vectors and the payload:

```jsonc
{
  "vectors": {
    "tokens": {
      "size": 128,
      "distance": "Dot",                                 // the vectors have length 1
      "datatype": "float16",                             // half the space, the same score
      "multivector_config": { "comparator": "max_sim" }, // Qdrant computes MaxSim itself
      "hnsw_config": { "m": 0 }                          // no approximate index: compare with everything
    }
  }
}
```

**No approximate index.** Comparing with every passage is exact and takes a few
milliseconds at this size, while a graph over every token vector is expensive to build. It
stops being the right choice somewhere in the tens of thousands of passages. The usual next
step there is a first selection with one vector per passage, and MaxSim over the few hundred
that survive.

Point ids are **deterministic** — a SHA-1 of `filePath#headingPath#startLine`
formatted as a UUID — so re-ingestion upserts in place instead of duplicating.
Idempotency is what makes a re-ingest safe to trigger from a git hook, a daily
timer, and a human, all without coordination.

### 5. The query — every passage, then exact names

`qdrant.js` sends one request with several searches in it: the question against every
passage, and for each exact name in the question, against the passages that hold that name.
`ranking.js` makes one list of them:

1. passages that hold a **rare name** of the question, the ones with more of the names first;
2. everything else by score;
3. **one result per section**, its best passage. A long section is several passages, and
   without this rule it can fill all five places.

Ties are settled by point id: the same question gives the same list every time.

**Why no reranker:** a cross-encoder that reads the question together with each of the first
results is the usual way to a better order. Three small ones were tried behind the earlier
search. The best one helped, and added about half a second to each search. Comparing word by
word gives a better order without that wait.

#### Exact names

A model that compares meaning has little to say about `FLUSHALL`. So the ingest stores the
names each passage contains, and a search puts a passage first when it holds a name from the
question that **at most five passages hold**. A name that is everywhere says nothing about
which passage answers, and changes nothing.

`names.js` calls a word a name when ordinary writing would not produce it: `_`, `:`, `/` or
`.` inside, a capital after a small letter, or only capitals. A hyphen alone does not make a
name, except in a ticket code such as `TW-42` and a header such as `x-trace-id`. A service
name such as `products-service`, or a number, is left to the model. Two hundred names were taken
from this documentation and searched for, each on its own. A passage that holds the name came
first for 175 of them and was in the top five for 192. For the BM25 and embeddings pair this
workspace had before, it was 131 and 187.

#### What comes back

The response is deliberately minimal — pointers plus a 200-character snippet:

```json
{
  "score": 0.889,
  "filePath": "docs/architecture/api-contracts.md",
  "heading": "API Contracts > Response Format",
  "lines": "117-140",
  "snippet": "All responses follow this envelope: …"
}
```

`limit` defaults to 5, capped at 20. The snippet exists to let the agent decide
*whether to open the file*, not to answer from. The score is the average over the words of the
question, near 1 when every word has a match.

Run the same search from the terminal, and see which names it found:

```bash
cd mcp && yarn docs:query --explain "how do services report errors"
```

### 6. Ingestion end to end

`scripts/ingest-docs.mjs`: **collect → redact → chunk → embed what changed →
upsert → atomic alias swap**, with progress. It runs once for `docs_search` and once for
`docs_search_work`.

**Secrets are taken out first.** `redact.js` replaces private keys, provider tokens
and the password in a URL before the text is chunked, so neither the index nor a
snippet can repeat one. The ingest names the file and the kind of secret, never the
value: a secret in a committed file is already leaked, and has to be rotated.

**Only changed passages are embedded.** Every point stores a hash of its passage and
the recipe its vectors were made with: model, revision, `dtype`, dimensions and passage
format. The next ingest reads the live collection and reuses the vectors of each passage whose
hash and recipe both match. Change any part of the recipe and everything is embedded
again, without anybody having to remember to ask for it; `yarn docs:ingest --full`
forces the same.

This works because a passage's vectors depend on that passage and nothing else. A keyword
index is different: its weights depend on the whole corpus, so it is fit again on every run
and has to match the collection it was made with. Without one, the Qdrant collection is the
whole index, and there is nothing beside it that can be from another day.

---

## Blue-green index updates — zero-downtime re-indexing

This is the design point most worth copying, and the reason a rebuild is safe to
fire from a git hook while someone is actively using the tool.

### The problem with the obvious approach

The naive rebuild is "delete the collection, re-create it, re-upsert
everything." That leaves a multi-minute window during which the index is
**empty or partial**. A search issued then returns nothing, or worse, a
plausible subset. Neither failure announces itself: the agent gets a well-formed
response with fewer results and answers from what it got.

Deterministic point ids make upsert-in-place possible, which avoids the empty
window — but not the *partial* one. Re-indexing in place also cannot express
deletion: a chunk whose heading was renamed gets a new id, and the old point
stays behind forever as a phantom result pointing at a line range that no longer
means what it says.

### The pattern

**Search always queries an alias. Ingest always builds a new collection.**

```txt
before:  alias "workspace_docs" ──► collection "workspace_docs_20260904113335"  ← all reads
during:  alias "workspace_docs" ──► collection "workspace_docs_20260904113335"  ← reads unaffected
                                    collection "workspace_docs_20260905072557"  ← writes only
after:   alias "workspace_docs" ──► collection "workspace_docs_20260905072557"  ← reads, atomically
                                    (old collection deleted)
```

Readers never observe an intermediate state. The alias update is a single atomic
metadata operation; there is no moment when it points at a half-built collection
or at nothing. It also gives deletion for free: the new collection contains
exactly the current corpus, so removed and renamed chunks simply don't exist any
more.

### The write-path operations

**`prepareNewCollection()`** creates a UTC-timestamped collection and remembers
it as the ingest target. Every subsequent `upsert()` writes there.

**`swapAlias()`** is the atomic cutover, then cleanup. Two details worth lifting
verbatim:

- **`delete_alias` + `create_alias` in one `actions` array.** Both are applied
  atomically, and the delete makes the create idempotent. Creating an alias that
  already exists returns a Conflict, so the "obvious" single create fails on
  every run after the first.
- **Cleanup failure is logged, not thrown.** The swap already succeeded; the
  index is live and correct. Throwing would mark a successful ingest as failed
  and trigger a pointless retry.

**`dropIngestCollection()`** is called from the ingest's `catch`. If a run dies
between prepare and swap, the half-built collection is deleted instead of
leaked. The alias never moved, so the old index is still serving.

### Orphan sweeping — self-healing after crashes

A process killed hard (Ctrl+C, machine sleep, OOM) never reaches its `catch`, so
the partial collection survives. `sweepOrphans()` runs **both** at the start of
every ingest and after every successful swap, deleting any build of its own index
(`workspace_docs_<timestamp>`) that isn't the live target, the current ingest
target, or the bootstrap. The name is matched exactly, so one index never sweeps
away the other's builds.

The generalised lesson: **any blue-green scheme needs a sweeper**, not just a
happy-path cleanup — the failure that leaks is by definition the one that
skipped your cleanup code.

### Bootstrap and the alias/collection name collision

Qdrant will not let an alias share a name with an existing collection. That
bites in two places, both handled in `ensureAlias()`:

- **First ever run.** No alias and no collection, so a search before the first
  ingest would throw "collection not found". `ensureAlias()` creates an empty
  `workspace_docs_bootstrap` collection and points the alias at it, so the query
  path returns *zero results* instead of an error while the first ingest runs.
- **Migrating an existing deployment.** If `workspace_docs` was previously a
  real collection, the name is now needed for the alias, so the legacy
  collection is deleted and the first ingest rebuilds.

An alias left pointing at `workspace_docs_bootstrap` is therefore "reachable and
completely useless" — `yarn docs:health` calls this out explicitly, because it
is the failure that looks healthiest from the outside.

### Transient failure retry

Localhost port-forwarding (notably under WSL) can reset keep-alive sockets
mid-stream, showing up as a bare `fetch failed` partway through a long ingest.
Every Qdrant call goes through `withRetry` — 4 attempts, exponential backoff
from 250 ms, and **only for errors that are actually transient**. The allowlist
matters: retrying a schema error or a 4xx just delays the real failure and hides
it behind three misleading warnings.

### Verifying it in a live system

```bash
yarn --cwd mcp docs:health
```

One alias and one collection per index, timestamps matching the last ingest. Anything else —
two collections, or an alias pointing at yesterday's timestamp — tells you
precisely which stage failed.

---

## MCP integration — safe by construction

The feature is opt-in and isolated, which is what makes it acceptable to ship
into a server everyone depends on for GitLab, Jira, Grafana and Mongo tooling.

1. **Feature-flagged, off by default** (`DOCS_SEARCH_ENABLED`).
2. **When disabled, the search tools do not exist.** They are omitted from
   `ListTools`, so the model never sees them and cannot call them — no "tool failed" turns, no
   wasted context.
3. **Blast radius is contained.** `@huggingface/transformers` and
   `@qdrant/js-client-rest` are declared as **`optionalDependencies`** and
   loaded via dynamic `import()` at first use. If the model is missing, or
   Qdrant is down, or the container engine doesn't exist on this machine, **only
   `docs_search` and `docs_search_work` fail** — every other tool is untouched, and `docs_map`
   keeps working with no dependencies at all.
4. **Errors are values, not exceptions.** Every tool returns
   `{ success, data, message }`, so a failure is a readable message the agent can
   act on ("Run `yarn docs:ingest` first") rather than a protocol-level error.

The three-layer laziness is deliberate: heavy deps import on first *enabled
startup*, the Qdrant connection initialises on first *query*, and
the ONNX session loads on first *embed*. A server that is enabled but never
searched pays almost nothing.

---

## Resource footprint

The fair objection to running an embedding model plus a vector DB on every
developer machine. Short answer: it does not hurt.

| State | CPU | GPU | RAM added | Frequency |
| --- | --- | --- | --- | --- |
| Feature disabled | 0 | 0 | 0 | — |
| Enabled, idle | ~0% | 0 | ~500 MB (after first search) | continuous |
| Single query | about 60 ms on a recent laptop | 0 | no growth | per query |
| First search (cold ONNX load) | brief blip | 0 | +500 MB | once per server start |
| Background ingest | several cores, while it embeds changed passages | 0 | ~1 GB in a **child**, freed on exit | ≤ 1×/day + on doc pulls |

**GPU: none, ever.** `onnxruntime-node` uses the CPU execution provider. No
CUDA, no WebGPU (browser-only), no drivers, no contention with anything else the
developer is doing.

**RAM loads once and stays flat** — almost all of it native memory, so it does
not pressure V8's GC, and it does not grow with use.

**The first ingest takes well under a minute on a recent laptop:** 39 seconds for the 859
passages of both indexes, with the model already downloaded. The next one embeds only what
changed, and took 10 seconds with nothing changed.

**Every agent session has its own server.** Each client starts its own MCP process, so two
sessions that have both searched hold the model twice, about 1 GB together.

**Two processes load the model; don't double-count.** The long-lived MCP server
loads it lazily on the first search and holds it until restart. The
short-lived ingest child loads its **own** copy, embeds the corpus, and exits,
releasing it.

**Qdrant storage grows with the corpus.** A vector per token is about 40 KB per passage in
`float16`. With Qdrant's own files, the 800 passages of this workspace take about 110 MB. It is
the real price of this design, and at the size of a team's documentation a small one.

**Network:** the model download on first use, then nothing. Fully
offline-capable afterwards; `TRANSFORMERS_OFFLINE=1` enforces it.

### Tuning knobs for constrained machines

| Knob | Effect |
| --- | --- |
| `DOCS_SEARCH_ENABLED=false` | turn it all off; `docs_map` still works at zero cost |
| `OMP_NUM_THREADS` | cap ONNX threads — bounds the ingest CPU spike, trading speed |
| 24 h refresh window | the only recurring spike; can be widened |

---

## Known limitations

Stated plainly, because a design that only lists strengths is not useful to
someone deciding whether to adopt it.

1. **Every ingest writes a whole new collection.** Unchanged passages keep their
   vectors, so the expensive part is limited to what changed, but every point is
   still written again. That is a choice, not a need: no passage depends on another, so
   changed points could be updated in place. Fine at a few thousand chunks; the first
   thing to look at beyond that.
2. **Local edits are not picked up automatically.** Triggers are git activity
   and staleness, not the filesystem. Run `yarn docs:ingest` after editing docs
   you want searchable right now. This is a conscious trade: a file watcher
   would either debounce into minute-long delays anyway or thrash a multi-minute
   CPU job on every keystroke.
3. **Every developer embeds the same corpus once, and every change to it.** Wasteful, and it means two
   machines can hold slightly different indexes. See
   [Scaling](#scaling-when-to-move-the-index-off-developer-machines).
4. **English only.** The model is trained on English, and `names.js` assumes ASCII
   names. Its authors publish a multilingual version, mLateOn, which was not measured here.
5. **No access control.** Correct today — local stdio MCP, local Qdrant, no
   network exposure — but it is the first thing that changes when Qdrant becomes
   shared.
6. **`docs_map` and `docs_search` have different scopes.** `docs_map` covers
   `docs/` only (rooted at `DOCS_RAG_PATH`) and reports headings down to
   `DOCS_MAP_MAX_HEADING_LEVEL` (default H3); `docs_search` covers the wider
   curated corpus at every heading level. Occasionally surprising — a section
   findable by search may be absent from the outline.
7. **Stale collection directories can survive below the sweeper.** On
   bind-mounted volumes (notably Windows→WSL), Qdrant may drop a collection from
   its registry at the API level while leaving the directory on disk.
   `sweepOrphans()` enumerates via the API, so it cannot see these. Correctness
   is unaffected — the cost is disk. `yarn docs:reset --yes` clears them.

---

## Scaling: when to move the index off developer machines

The local-first design here — every laptop runs its own Qdrant and embeds the
whole corpus — is the **right default**, not a stepping stone. It has no
infrastructure, no access control to get wrong, no shared thing to break, and it
works offline. Most teams should stay here.

But it does not scale indefinitely, and the point at which it stops being right
is worth recognising *before* everyone is quietly annoyed.

### Signals it is time to move

| Signal | Why it matters |
| --- | --- |
| **A full rebuild takes long enough to notice** | Every developer pays it on the first ingest and after a change of model, to produce the same index. At 10 minutes nobody minds; at 30 it becomes a thing people complain about, then disable. |
| **Rebuild spikes interrupt people** | The ingest is several cores for its duration. On a constrained laptop, mid-morning is the wrong time to find that out. |
| **Machines disagree** | Two developers with differently-timed rebuilds get different search results for the same question, which is confusing in a way that is hard to even describe out loud. |
| **The corpus spans repos not everyone clones** | A partial checkout produces a partial index, silently. Colleagues get different answers and nobody knows why. |
| **Onboarding waits on an index** | A new joiner's first hour is a model download and a full embed. |

Note that none of these are about corpus *size* on its own. They are about
**duplicated work** and **divergence** — which is why the fix is centralisation,
not a bigger machine.

### Cheaper steps to try first

Centralising is not the only lever, and the others cost far less:

1. **Shrink the corpus.** Most indexes that feel slow are indexing things they
   should not. Re-read the [hygiene rules](#the-corpus--declared-not-discovered)
   and `yarn docs:sources` before buying infrastructure — this is free and
   usually the actual problem.
2. **Widen the refresh window.** The 24-hour ceiling is a default, not a law.
3. **Cap ONNX threads** with `OMP_NUM_THREADS` so the ingest spike stops being
   noticeable, trading rebuild speed for a machine that stays responsive.
4. **Check that vectors are being reused.** The last lines of an ingest say how many
   passages were embedded and how many reused. After a small edit nearly all should
   be reused; if they are not, something in the recipe differs between runs.

If the signals persist after these, move up the ladder below — one step at a time.

### The ladder: two steps, each a deployment change

Moving off the laptop is two separate decisions, and the second does not follow from the
first:

1. **Step 1 — a shared index.** Qdrant becomes one shared instance with CI as its only
   writer. Everything else — the MCP server, and the credentials every tool call runs under —
   stays on the developer's machine.
2. **Step 2 — a shared MCP server.** The server itself moves off the laptop, behind a remote
   transport. This changes who the tools act *as*, which step 1 never touches.

A team that outgrows the local default usually needs step 1 and nothing more.

### Step 1 — a shared, CI-built index

**Designed, not built, apart from `QDRANT_ENGINE=external`** — the status of each piece is
listed under [Implemented today, and designed](#implemented-today-and-designed). What follows
is the design.

Promote Qdrant to a single shared instance and make CI the only writer:

- **One writer.** A CI job runs the same `ingest-docs.mjs` on merge to the docs
  default branch and on a daily schedule. Laptops never write. The pipeline is
  unchanged — this is a deployment change, not a redesign, which is exactly why
  it is safe to defer until the signals appear.
- **Read-only readers.** Developer MCP clients query through a gateway that
  validates the team's existing auth and injects a read-only key. Qdrant itself
  stays private, with no public ingress.
- **The MCP server stays local.** It is still the stdio process each developer's agent
  starts from the workspace config, and every GitLab, Jira, Grafana and MongoDB call still
  runs under that developer's own credentials from their `.env`. Only the search
  query crosses the network. This is what makes step 1 cheap: nothing about identity
  changes.
- **Queries are still embedded on the laptop.** Qdrant stores and compares vectors; it does not
  compute them. The query's vectors come from the same local model, so a laptop still
  downloads it and loads it on first search — it just never ingests.
- **Set `QDRANT_ENGINE=external`** on developer machines, so nothing tries to
  start or repair a shared instance locally. See
  [Running Qdrant](../guides/qdrant-runtimes.md#external--qdrant-managed-elsewhere).
- **No backups.** The index is reproducible from the markdown; recovery is
  re-running the pipeline. This is worth stating explicitly to whoever asks
  about disaster recovery.

**Sizing is genuinely small** — about 100 to 150 MB of disk per thousand passages, and twice
that while a rebuild writes the new collection beside the old one. A 2 GB volume covers
several thousand passages comfortably. The reason to do this is developer
experience, not capacity.

#### What you give up

Being honest about the trade, because it is a real one:

- **Offline stops working.** No network, no search. For a laptop-first team that
  is a meaningful regression.
- **A stale index becomes someone's job.** Today a laptop notices and self-heals.
  In remote mode a stale index is a CI failure, and it needs an owner and an
  alert, or it rots.
- **Access control appears.** Today there is none and none is needed: local
  stdio MCP, local Qdrant, nothing exposed. A shared instance holding internal
  documentation is a different conversation, and it is the first thing to get
  wrong.
- **A local escape hatch is still required.** Someone editing docs needs to
  search their own edits before merging. Keep local mode working and switchable.

<a id="the-one-non-obvious-blocker-the-bm25-model"></a>

#### What the code still needs

A `DOCS_RAG_REMOTE` flag that skips the local container start and skips background
ingest entirely — in remote mode a stale index is a CI concern surfaced as a clear
error, not something a laptop tries to fix. Local mode stays the default, so nothing
breaks for anyone who does not opt in.

Nothing else stands in the way. The earlier design had one more obstacle, the BM25 model: a
local file that had to match the shared collection. It left with the keyword index. The index
is now the Qdrant collection and nothing beside it, and every point carries the recipe its
vectors were made with, so a laptop with another model version can see that it does not match.

### Step 2 — a shared MCP server

**Designed, not built — and nothing in the current code path assumes it.** The server speaks
stdio only (`StdioServerTransport` in `mcp/src/index.js`), reads credentials from the local
`.env`, and has no notion of who is calling.

Step 2 is one server for the whole team, reached over a remote MCP transport (Streamable HTTP)
instead of being started per laptop. It removes the last per-machine piece — no local Node
process, no `.env` on every laptop — and it has two costs step 1 does not:

- **An auth layer in front of MCP itself.** Today the only caller is the agent that spawned
  the process, so there is nothing to authenticate. A network-reachable server that can push
  branches, approve merge requests and query databases has to know who is calling, and refuse
  everyone else.
- **The credentials model changes.** Today every action on the repo host and the tracker is
  attributable to a person, because it runs under their PAT. A shared server has two options,
  and neither is free:
  - **A service account.** Pushes, approvals and ticket edits all happen under a bot
    identity, and "who approved this MR?" answers "the bot". That is a governance problem
    before it is a technical one.
  - **Identity pass-through.** The server exchanges each caller's identity for a per-user
    token on the repo host, the tracker, Grafana and the databases, and acts as them.
    Attribution survives — and this is most of the work of step 2.

### What each option costs

| | Local (today) | Step 1 · shared index | Step 2 · shared MCP server |
| --- | --- | --- | --- |
| **Compute** | The laptop, on demand; the ingest child's memory is freed on exit | A Qdrant service allocated 24/7 regardless of use; the laptop still embeds queries but never ingests | Qdrant and the MCP server, both allocated 24/7 regardless of use |
| **Access control** | None needed | A gateway and a read-only key | Auth on MCP itself, plus a credential model |
| **Operations owner** | Nobody — the laptop self-heals | A stale index is a CI failure that needs an owner and an alert | The same, plus the server's uptime |
| **Offline** | Works | No | No |
| **Consistency across machines** | Can diverge | One index | One index |
| **Onboarding** | Model download and a full embed on the first day | Model download only — queries are still embedded locally | None |
| **Per-user attribution of actions** | Yes — every call runs under the developer's own PAT | Yes — unchanged | Only with identity pass-through |

### Implemented today, and designed

Stated separately, because a design section that blurs the two gets read as a feature list.

- **Implemented:** `QDRANT_ENGINE=external`. The MCP server and `yarn qdrant` treat Qdrant as
  managed elsewhere and never try to start or repair it — see
  [Running Qdrant](../guides/qdrant-runtimes.md#external--qdrant-managed-elsewhere). It is the
  only piece of remote mode that is code today.
- **Designed, not built:** the CI job that is the index's only writer; the `DOCS_RAG_REMOTE` flag that turns off the local container start and
  background ingest; the read-only gateway; and all of step 2, including the remote MCP
  transport.

### The position

For most teams the local option is the cheapest one. Its
[footprint](#resource-footprint) — ~500 MB loaded once on first search, CPU only, idle
between queries — does not load the host, and it needs no service, no owner and no access
control. The reason to move is **duplicated work and divergence between machines, never
capacity**.

Each step is a deployment change, not a redesign: the ingest pipeline, the corpus and the
query path are the same code at every rung, and what step 2 adds sits around the server — a
transport, an auth layer, a credential model — not inside it. That is why deferring the move
is safe: a team can take step 1 in the week the signals appear, and step 2 only if it ever
needs the server itself off the laptop.

## If you want this in your own team

The design is corpus-shaped, not workspace-shaped. A rough port order, cheapest
first:

1. **Start with the outline tool.** ~200 lines, zero infrastructure. Walk your
   markdown, parse headings, return path + heading path + line range + first
   content line. Ship it, use it for a week. You may find you need nothing else
   — and if you do need more, you now know which queries fail.
2. **Declare your corpus explicitly.** Resist "index everything"; that is how a
   monorepo drowns your own docs in other teams' noise. Add a `docs:sources`
   command so the corpus is inspectable.
3. **Get chunking right before anything else.** Heading-aware, **tables and code
   atomic**, full heading path in the text you index. This has more impact on answer
   quality than the model choice, and a half-table bug is invisible in testing.
4. **Write 30 questions with their answers before you choose a model.** Half an hour of
   work, and the only way to know whether a change helps on *your* documents.
5. **Add the model.** ~100 lines: a late-interaction model, `dtype: 'int8'`, its markers for
   questions and passages, nothing cut off, pinned revision and cache dir, lazy singleton,
   progress callback. Let the store compute MaxSim.
6. **Add the rule for exact names.** ~60 lines with the ranking. Then search for twenty names
   from your own documents and look.
7. **Adopt blue-green from day one.** Retrofitting it after you have built
   rebuild-in-place is more work than doing it first.
8. **Automate on staleness *and* change**, validate health rather than trusting
   the timer, and record only successes.
9. **Make it opt-in and isolated.** Optional deps, dynamic imports, tool omitted
   from the list when disabled. This is what makes it shippable into a server
   other people rely on.

Two things worth knowing at the start:

- **The retrieval is the easy part.** The majority of the code is blue-green,
  orphan sweeping, health validation, retries, locks, progress reporting and
  platform quirks — and that is what makes it something people forget is there,
  which is the goal.
- **Every failure mode here is silent.** A missing marker, a passage cut at 299 tokens, a
  heading path that is stored but never indexed, half tables, wiped volume, stale-but-"fresh" index, leaked collections. None of them throw.
  Budget your effort for detecting wrong answers, not for handling errors.

---

## Reference

**External**

- [Qdrant multivectors](https://qdrant.tech/documentation/concepts/vectors/#multivectors)
- [Qdrant collection aliases](https://qdrant.tech/documentation/concepts/collections/#collection-aliases)
- [Transformers.js](https://huggingface.co/docs/transformers.js)
- [LateOn](https://huggingface.co/lightonai/LateOn), the model
- [ColBERT](https://arxiv.org/abs/2004.12832), the paper behind late interaction

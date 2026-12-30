# Evaluating Retrieval Quality

A periodic check that `docs_search` and `find_work` still return *good answers* — as opposed to
[`docs:health`](./docs-rag-operations.md), which only checks that the plumbing
works.

```bash
yarn docs:eval              # summary + failures
yarn docs:eval --verbose    # every case, with the ranked results
yarn docs:eval --json       # machine-readable, for tracking the trend
```

---

## Why this is a scheduled ritual, not a one-off

**Retrieval quality degrades on its own as a corpus grows, and the degradation
is silent.**

Every document you add to an index is another candidate competing for the same five
result slots. A query that ranked the right section first at 300 chunks can rank it
fourth at 3,000 — without anything breaking, erroring, or looking different.
Every response is still well-formed. Every result is still plausible. The agent
still answers confidently.

Nobody notices, because a plausible-but-worse result is indistinguishable from a
good one **unless you wrote down what you expected to get**. That is all a
golden set is.

The effect compounds with poor corpus hygiene. Indexing everything with a `.md`
extension does not merely add noise linearly — it adds documents that are
*especially* good at ranking:

- **Specs and task tickets** are dense with the exact domain vocabulary of the
  questions people ask, and often more detailed than the reference docs, because
  they were written while someone was thinking hard about the problem. They
  outrank the docs on the topics they share.
- **Templates and scaffolding** match structural queries about the section names
  every real document shares.
- **Changelogs and migration runbooks** are highly specific and historical —
  and specificity is what embeddings reward.

So a corpus that doubles in size with unhygienic content degrades much faster
than one that doubles with reference documentation. See
[corpus hygiene](../architecture/docs-rag.md#the-corpus--declared-not-discovered)
for what to keep out and why.

---

## When to run it

| Trigger | Why |
|---|---|
| **Monthly** | The default cadence. Frequent enough to catch a trend, rare enough that nobody resents it. |
| **After the corpus grows noticeably** | A new repo, a new docs directory, a `depth` rule that started matching more than you expected. |
| **After editing `sources.js`** | Always. This is the change most likely to move the numbers. |
| **After changing the chunker, tokenizer, or model** | These change ranking globally, and the effect is not predictable by reading the diff. |
| **When someone reports a bad result** | Reproduce it, then add it as a case so it can never regress unnoticed. |

Adjust the cadence to your growth rate: a corpus that gains a handful of files a
month can be checked quarterly; one absorbing a new repo every sprint deserves
attention every sprint.

---

## What it measures

A result counts as right when it is the **section** that answers, not only the right file.
A result is a pointer into a file: the right file with the wrong section still sends the
reader to the wrong lines. The report prints the score by file next to it, for comparison
only. A wide gap between the two means that search finds the right document and points at
the wrong part of it.

Each tool is scored on its own, against its own thresholds.

| Metric | Meaning | Watch for |
|---|---|---|
| **recall@1** | Fraction of queries where a section that answers ranked **first** | The most sensitive number. Drops first. |
| **recall@5** | Fraction where it appeared in the top 5 at all | Falling here means content is genuinely missing or unfindable, not merely demoted. |
| **MRR** | Mean reciprocal rank — rewards ranking high, not merely including | **The key trend metric.** |
| **distinct files in top-5** | How many different documents the results span | Very low = one document monopolises every slot; very high = nothing is confidently relevant. |
| **latency** | Embed + fuse, per query | Should stay flat. It is not the thing that degrades. |

**The pattern to watch for is MRR falling while recall@5 stays flat.** That is
the signature of a crowding corpus: the right answer is still there, just pushed
down by new competitors. It is the earliest warning you get, and it appears long
before anyone complains.

Absolute numbers mean little across teams — they depend entirely on your corpus
and how you wrote your cases. **The trend over months is the signal.** Record
each run.

> **Small sets are noisy — read them accordingly.** With 80 cases, one query
> moving between rank 1 and rank 2 shifts recall@1 by about 1 point and MRR by less than 0.01.
> Editing a single document can do it. So a one-run wobble is not a regression:
> look for a **consistent direction across three or more runs**, and treat a
> single bad month as a prompt to look, not a verdict. Enlarging the set reduces
> the noise, but a set nobody maintains is worse than a small honest one.

```bash
# Append a dated snapshot for trend tracking
yarn docs:eval --json > "eval-$(date +%Y-%m).json"
```

---

## Writing the golden set

The set lives in [`mcp/docs-eval.json`](../../mcp/docs-eval.json).

```jsonc
{
  "thresholds": {
    "docs_search": { "recallAt1": 0.55, "recallAt5": 0.8, "mrr": 0.65 }
  },
  "cases": [
    {
      "query": "what happens when a price changes during checkout",
      "expect": [
        { "file": "docs/business/checkout-flow.md", "sections": ["Why stage 4 exists", "Stages"] }
      ],
      "note": "Semantic: the answering section shares almost no words with the question."
    },
    {
      "query": "what did we decide about Redis Streams",
      "tool": "find_work",
      "expect": [
        { "file": "docs/spikes/2026-08-20-redis-streams-for-recalculations.md", "sections": ["The Verdict"] }
      ]
    }
  ]
}
```

`expect` names every section that answers the question on its own, and a case passes
if **any** of them is retrieved. A section is named by its own heading, exactly as it is
written. Where a file repeats a heading, add the one above it:
`"Requirement 1 > Acceptance Criteria"`. A label that matches no section stops the run,
so a renamed heading cannot turn into a silent miss. A case asks `docs_search` unless it
names the other tool.

Principles that keep the set useful:

- **Real questions only.** Write what a teammate actually asked in chat, not
  what you imagine someone might type. Invented queries measure your imagination.
- **Small.** 30–80 cases you genuinely care about beat 200 synthetic ones. A set
  nobody maintains is worse than none, because its green result is misleading.
- **Label before you search.** Read the documents and write down the answering sections
  first. Labels written with the results on the screen describe what the search already
  finds. Have somebody else check a sample of them.
- **Cover both halves.** Include conceptual questions (dense retrieval) *and*
  bare identifiers like `WS_SETUP_ACTIVE` (lexical retrieval). A set of only
  prose questions will not notice the day the tokenizer stops preserving your
  identifier punctuation.
- **Add a case for every reported failure.** This is how the set stays honest
  about *your* corpus rather than about retrieval in the abstract, and it is the
  only mechanism that stops the same complaint recurring.
- **Set thresholds from your own baseline**, a little below current numbers.
  They exist to catch regression, not to assert a universal standard.

---

## When it fails

**Ask first what changed since the last passing run.** If it was the code — the
chunker, the passage text, the model, the query — look there. An index can be complete,
healthy and built from the wrong text, and the
[third example](#worked-example-the-heading-path-that-was-never-indexed) below is one.

If only the documents changed, check them before touching retrieval, because the content
fixes are much cheaper:

1. **`yarn docs:sources`** — did something get indexed that should not be? Specs,
   task documents, changelogs and templates describe intent or history and
   outrank reference docs on the queries they share words with.
2. **Look for duplicates.** Two documents covering one topic split the ranking
   between them, so neither wins. This is the most common cause of a single case
   regressing while everything else holds.
3. **Check the headings of the missed sections.** The heading path is part of the
   text that both halves index, so a heading that names the topic is the
   cheapest ranking fix available — often a one-line change.
4. **Only then** consider chunk size, the embedding model, or the tokenizer.
   These are global changes with unpredictable effects: measure them on the whole
   set, never on the one query that made you look.

### Two worked examples

Both are from building this workspace, and in both the fix was **content, not
retrieval**. The third, below, was the opposite.

**1. A section with the wrong heading.** *"What stops two ingests running at the
same time"* did not surface the ingest lock. The lock was documented — inside a
long bullet list under a heading about something else, so one chunk spoke about three
things. Giving each guard its own heading made each a chunk of its own, and moved that
section from **unranked to first**.

**2. Content that did not exist.** *"How do I add a new repo to the workspace"*
returned nothing relevant. Investigating showed the obvious cause: `scripts/README.md`
documented adding a *script* but never adding a *repo*. Writing the missing
section moved the case from **missed entirely to rank 3**, and lifted recall@5
across the whole set to 100%.

That second one is the more valuable habit. A golden set is not only a
regression test for retrieval — **it is a coverage report for your
documentation**. A question your team actually asks that retrieval cannot answer
is, more often than not, a question your docs do not answer either.

### Worked example: the heading path that was never indexed

The design said that every chunk carries its heading path into its embedding. The code
stored the path for display and embedded the body alone. For the search, a paragraph
under *Checkout Flow > Idempotency* was a paragraph about some header.

Nothing pointed at it. Search answered, health was green, and this evaluation scored
well, because at that time it counted files:

| 80 questions, 767 passages | Before | Headings indexed | The model's own pooling too |
|---|---|---|---|
| The right section in the top 5 | 62 | 67 | 71 |
| The right section first | 41 | 46 | 47 |
| MRR, by section | 0.612 | 0.679 | 0.699 |

*Measured in December 2026. Of the 80 questions, 30 were written after the change, with
their labels set before any search. On those alone the top 5 went from 22 to 27.*

The questions with no right section in the top 5 fell from 18 to 9. Embedding each
passage on its own, the last change, moved only three ranks and made a full ingest
more than twice as fast. With it, 28 questions rank better than before and 8 rank worse, and all
of it cost a few lines. Three things are worth taking from it:

- **A score by file would have hidden all of it.** On the first 50 questions the right
  *file* was in the top 5 for 47 before and 48 after. Measure the thing the reader uses.
  Here that is the section, because the agent opens the lines it is given.
- **Read what is embedded, not what the design says is embedded.** Print one passage
  exactly as the model receives it. It takes a minute, and no metric replaces it.
- **Keep some questions back.** A reranker was tried next, in nine settings. The best one
  took the right section first from 32 to 36 of the first 50 questions, and from 16 down
  to 13 of the 30 new ones. The best of nine is partly luck, and only questions that
  played no part in the choice can show it. Another of the nine, its order fused with the
  hybrid one, did better on both sets. It was noticed only afterwards, so it needs new
  questions before anyone relies on it.

### The crowding effect, observed

Adding four new guides to this workspace — good documentation, correctly
curated — moved the metrics on an unchanged golden set, scored by file:

| | Before | After |
|---|---|---|
| chunks | 259 | 310 |
| recall@1 | 60% | 55% |
| MRR | 0.750 | 0.729 |

Nothing broke. Nothing was mis-indexed. The new documents simply discussed
overlapping topics and competed for the same slots. **This is the baseline decay
that happens with a well-maintained corpus** — the floor, not the failure case.
A corpus absorbing specs, task tickets and changelogs degrades considerably
faster, which is the whole argument for
[hygiene](../architecture/docs-rag.md#the-corpus--declared-not-discovered).

The response is not to write fewer docs. It is to notice, and to react —
sharpen headings, merge overlapping documents, split what became two topics.
Which requires measuring.

---

## Investigating a single case

`docs:eval` tells you *that* something regressed. `docs:query --explain` tells
you *why*, by scoring the two halves separately:

```bash
yarn docs:query --limit 10 --explain "what stops two ingests running at the same time"
```

| What you see | What it means |
|---|---|
| Only the **dense** half ranks it | The identifier never entered the BM25 vocabulary — check `tokenize()` |
| Only the **lexical** half ranks it | The chunk lacks the vocabulary of the question — the doc needs a sentence a human would search for |
| Neither half ranks it | Not in the corpus, or the index is stale |
| Both rank it, but something else wins | A competing document — usually the one that should not be indexed |

---

## Automating it

The exit code is CI-friendly: `0` within thresholds, `1` below, `2` could not run.

```yaml
# Run monthly on a schedule; a regression opens an issue rather than blocking a merge.
- run: yarn docs:ingest
- run: yarn docs:eval --json > eval.json
```

Keep it **off** the per-merge path. Retrieval quality is a slow-moving property,
and a red build on a docs typo teaches people to ignore the check — which costs
you the one signal that was going to catch the silent degradation.

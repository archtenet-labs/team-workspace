import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { isBuildOf } from '../src/docs/qdrant.js';
import { collectDocFiles, INDEXES } from '../src/docs/sources.js';

const filesOf = (root, index) => collectDocFiles(root, index.sources).map(({ rel }) => rel);

test('plans and dated records go to docs_search_work, and nothing is in both indexes', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'docs-sources-'));
  t.after(() => rmSync(root, { recursive: true }));
  for (const file of [
    'docs/architecture/cache.md',
    'docs/SPECs/README.md',
    'docs/SPECs/_template/design.md',
    'docs/SPECs/TW-1-lock/README.md',
    'docs/tasks/_template.task.md',
    'docs/tasks/TW-2.task.md',
    'docs/release/1.2.3/backfill.md',
    'docs/spikes/2026-01-01-streams.md',
    'docs/incidents/README.md',
    'docs/incidents/2026-01-02-outage/README.md',
  ]) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), '# Title\n');
  }

  assert.deepEqual(filesOf(root, INDEXES.docs), ['docs/SPECs/README.md', 'docs/architecture/cache.md', 'docs/incidents/README.md']);
  assert.deepEqual(filesOf(root, INDEXES.work), [
    'docs/SPECs/TW-1-lock/README.md',
    'docs/incidents/2026-01-02-outage/README.md',
    'docs/release/1.2.3/backfill.md',
    'docs/spikes/2026-01-01-streams.md',
    'docs/tasks/TW-2.task.md',
  ]);
  assert.deepEqual(
    collectDocFiles(root, INDEXES.work.sources).map(({ kind }) => kind),
    ['spec', 'incident', 'runbook', 'spike', 'task']
  );
});

test("one index never takes the other's builds for its own", () => {
  assert.equal(isBuildOf('docs', 'docs_20260905101500'), true);
  assert.equal(isBuildOf('docs', 'docs_bootstrap'), true);
  assert.equal(isBuildOf('docs', 'docs_work_20260905101500'), false);
  assert.equal(isBuildOf('docs', 'docs_work'), false);
});

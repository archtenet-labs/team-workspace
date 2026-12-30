import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Bm25, tokenize } from '../src/docs/bm25.js';
import { chunkMarkdown } from '../src/docs/chunker.js';
import { passageText } from '../src/docs/passage.js';

const doc = ['# Checkout', '', '## Refunds', '', '### Time limit', '', 'Thirty days from delivery.'].join('\n');

test('a passage starts with its whole heading path', () => {
  const [chunk] = chunkMarkdown(doc, 'docs/checkout.md');
  assert.equal(passageText(chunk), 'Checkout > Refunds > Time limit\n\nThirty days from delivery.');
});

test('a passage can be found by a word that only its heading has', () => {
  const [chunk] = chunkMarkdown(doc, 'docs/checkout.md');
  assert.ok(!chunk.text.includes('efund'));

  const bm25 = new Bm25().fit([tokenize(passageText(chunk))]);
  assert.equal(bm25.encodeQuery(tokenize('refunds')).indices.length, 1);
});

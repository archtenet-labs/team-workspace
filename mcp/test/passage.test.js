import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chunkMarkdown } from '../src/docs/chunker.js';
import { passageText } from '../src/docs/passage.js';

const doc = ['# Checkout', '', '## Refunds', '', '### Time limit', '', 'Thirty days from delivery.'].join('\n');

test('a passage starts with its whole heading path', () => {
  const [chunk] = chunkMarkdown(doc, 'docs/checkout.md');
  assert.ok(!chunk.text.includes('efund'));
  assert.equal(passageText(chunk), 'Checkout > Refunds > Time limit\n\nThirty days from delivery.');
});

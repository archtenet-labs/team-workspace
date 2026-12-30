import assert from 'node:assert/strict';
import { test } from 'node:test';
import { vectorsFor } from '../src/docs/recipe.js';

/** Stands in for the model: a vector that names its passage, and a list of what was embedded. */
function fakeEmbed() {
  const calls = [];
  const embed = async (passages) => {
    calls.push(...passages);
    return passages.map((p) => [p.length]);
  };
  return { calls, embed };
}

test('a second run embeds nothing', async () => {
  const known = new Map();
  await vectorsFor(['one', 'three'], known, fakeEmbed().embed);

  const { calls, embed } = fakeEmbed();
  const { vectors, embedded } = await vectorsFor(['one', 'three'], known, embed);
  assert.deepEqual(calls, []);
  assert.equal(embedded, 0);
  assert.deepEqual(vectors, [[3], [5]]);
});

test('only a changed passage is embedded, and every vector stays with its passage', async () => {
  const known = new Map();
  await vectorsFor(['one', 'three', 'seven'], known, fakeEmbed().embed);

  const { calls, embed } = fakeEmbed();
  const { vectors } = await vectorsFor(['one', 'eleven', 'seven'], known, embed);
  assert.deepEqual(calls, ['eleven']);
  assert.deepEqual(vectors, [[3], [6], [5]]);
});

test('the same passage twice is embedded once', async () => {
  const { calls, embed } = fakeEmbed();
  const { vectors, embedded } = await vectorsFor(['one', 'one'], new Map(), embed);
  assert.deepEqual(calls, ['one']);
  assert.equal(embedded, 1);
  assert.deepEqual(vectors, [[3], [3]]);
});

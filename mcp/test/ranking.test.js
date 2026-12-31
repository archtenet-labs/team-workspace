import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exactNames } from '../src/docs/names.js';
import { bestSections, RARE } from '../src/docs/ranking.js';

const passage = (id, score, section = id) => ({ id, score, payload: { filePath: 'a.md', headingPath: section } });
const order = (sections) => sections.map(({ id }) => id);

test('settings, functions, paths and error codes are names', () => {
  assert.deepEqual(exactNames('Set `CACHE_TTL`, then ensureTraceId() fails with ECONNREFUSED in docs/setup.md.'), [
    'cache_ttl',
    'ensuretraceid',
    'econnrefused',
    'docs/setup.md',
  ]);
  assert.deepEqual(exactNames('role:workspace:team_lead'), ['role:workspace:team_lead', 'team_lead']);
  assert.deepEqual(exactNames('UsersService.create'), ['usersservice.create', 'usersservice']);
});

test('ticket codes and headers are names, although they have a hyphen', () => {
  assert.deepEqual(exactNames('Is TW-42 done, and who sends x-trace-id or X-Client-Id?'), ['x-trace-id', 'x-client-id', 'tw-42']);
  assert.deepEqual(exactNames('Branch feat/TW-57-cart-badge'), ['feat/tw-57-cart-badge', 'tw-57']);
});

test('ordinary writing has no names', () => {
  assert.deepEqual(exactNames('Page-3 of the top-5, on the x-axis, for products-service and project 2002.'), []);
  assert.deepEqual(exactNames('How do end-to-end tests work? Who is on call, and does it cost us a day.'), []);
});

test('without a name the score decides', () => {
  assert.deepEqual(order(bestSections([passage('a', 3), passage('b', 5), passage('c', 4)], [], 2)), ['b', 'c']);
});

test('the passages that hold a rare name come first, also when the score left them out', () => {
  const found = bestSections([passage('a', 9), passage('b', 8)], [[passage('z', 1)]], 3);
  assert.deepEqual(order(found), ['z', 'a', 'b']);
});

test('the passage that holds more of the names comes first', () => {
  const [y, z] = [passage('y', 5), passage('z', 1)];
  assert.deepEqual(order(bestSections([], [[y, z], [z]], 3)), ['z', 'y']);
});

test('a name that many passages hold changes nothing', () => {
  const common = Array.from({ length: RARE + 1 }, (_, i) => passage(`n${i}`, 1));
  assert.deepEqual(order(bestSections([passage('a', 9)], [common], 5)), ['a']);
});

test('a section is answered once, by its best passage', () => {
  const found = bestSections([passage('a1', 5, 'A'), passage('a2', 7, 'A'), passage('b', 6, 'B')], [], 5);
  assert.deepEqual(order(found), ['a2', 'b']);
});

test('equal scores always come in the same order', () => {
  const [a, b, c] = [passage('a', 1), passage('b', 1), passage('c', 1)];
  assert.deepEqual(order(bestSections([c, a, b], [], 3)), order(bestSections([b, c, a], [], 3)));
});

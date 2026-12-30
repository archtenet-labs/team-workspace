import assert from 'node:assert/strict';
import { test } from 'node:test';
import { redactSecrets } from '../src/docs/redact.js';

// Built from parts, so that no secret scanner stops on this file.
const secrets = {
  'GitLab token': ['glpat', '-', 'a1B2'.repeat(5)].join(''),
  'GitHub token': ['ghp', '_', 'a1B2'.repeat(9)].join(''),
  'Grafana token': ['glsa', '_', 'a1B2'.repeat(8)].join(''),
  'Slack token': ['xoxb', '-', '1234567890-abcdef'].join(''),
  'AWS access key id': ['AKIA', 'ABCDEFGH12345678'].join(''),
  JWT: ['eyJhbGciOiJI', 'eyJzdWIiOiIx', 'c2lnbmF0dXJlLXRleHQ'].join('.'),
};

for (const [name, secret] of Object.entries(secrets)) {
  test(`a ${name} is removed`, () => {
    const { text, found } = redactSecrets(`Use \`${secret}\` to sign in.`);
    assert.equal(text, 'Use `[redacted]` to sign in.');
    assert.deepEqual(found, { [name]: 1 });
  });
}

test('a private key is removed and the lines below it keep their numbers', () => {
  const key = ['-----BEGIN RSA', 'PRIVATE KEY-----\nMIIabc\nMIIdef\n-----END RSA', 'PRIVATE KEY-----'].join(' ');
  const { text } = redactSecrets(`before\n${key}\nafter`);
  assert.ok(!text.includes('MII'));
  assert.equal(text.split('\n').indexOf('after'), 5);
});

test('only the password of an address is removed', () => {
  assert.equal(redactSecrets('redis://shop:s3cret@cache:6379/0').text, 'redis://shop:[redacted]@cache:6379/0');
});

test('what is not a secret stays as it is', () => {
  const text = [
    'redis://users-service:$(CACHE_PASSWORD)@cache:6379 and mongodb://<user>:<password>@host',
    'http://localhost:4001/v1/users mails alice@example.com',
    'sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
    'glpat-… and docs/glossary-of-terms-in-this-workspace.md',
  ].join('\n');
  assert.deepEqual(redactSecrets(text), { text, found: {} });
});

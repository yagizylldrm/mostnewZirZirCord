import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseServerEnv, planServerEnv, renderServerEnv, serverEnvText, validateServerEnv } from './server-env.mjs';

const good = {
  API_DOMAIN: 'api.example.dev',
  PUBLIC_API_URL: 'https://api.example.dev',
  CORS_ORIGINS: 'https://app.example.dev,http://localhost:5173,https://app-*-team.vercel.app',
  DATABASE_URL: 'postgresql://u:p@db.example:5432/postgres',
  JWT_SECRET: 'x'.repeat(48),
  S3_ENDPOINT: 'https://s3.example',
  S3_REGION: 'auto',
  S3_ACCESS_KEY: 'a',
  S3_SECRET_KEY: 'b',
  LIVEKIT_URL: 'wss://livekit.example.dev',
  LIVEKIT_API_KEY: 'k',
  LIVEKIT_API_SECRET: 's',
};

test('parse and render round-trip, quotes stripped, comments ignored', () => {
  const text = `# managed\nA='1'\nB=2\nC="three"\n\nbad line\n`;
  assert.deepEqual(parseServerEnv(text), { A: '1', B: '2', C: 'three' });
  assert.deepEqual(parseServerEnv(renderServerEnv({ X: 'https://a,b', Y: '' })), { X: 'https://a,b', Y: '' });
  assert.throws(() => renderServerEnv({ Q: "it's" }));
});

test('validation names keys, never values', () => {
  assert.deepEqual(validateServerEnv(good), []);
  const bad = { ...good, PUBLIC_API_URL: 'http://api.example.dev', LIVEKIT_URL: 'https://x', JWT_SECRET: 'short-secret-value', CORS_ORIGINS: 'https://ok.dev,not a url', BOTS_ENABLED: 'yes' };
  const problems = validateServerEnv(bad);
  assert.equal(problems.length, 5);
  for (const p of problems) {
    assert.ok(!p.includes('short-secret-value') && !p.includes('not a url'), `leaks a value: ${p}`);
  }
  assert.ok(validateServerEnv({ ...good, DATABASE_URL: '<fill me>' }).some((p) => p.startsWith('DATABASE_URL')));
});

test('first deploy writes everything', () => {
  const plan = planServerEnv(null, good);
  assert.equal(plan.action, 'write');
  assert.deepEqual(plan.next, good);
});

test('by default the server configuration is kept; only missing keys are added', () => {
  const current = { ...good, CORS_ORIGINS: 'https://prod.example', LIVEKIT_URL: 'wss://prod-livekit.example' };
  const desired = { ...good, BOTS_ENABLED: 'false' };
  const plan = planServerEnv(current, desired);
  assert.equal(plan.action, 'append');
  assert.deepEqual(plan.added, ['BOTS_ENABLED']);
  assert.deepEqual(plan.differing.sort(), ['CORS_ORIGINS', 'LIVEKIT_URL']);
  assert.equal(plan.next.CORS_ORIGINS, 'https://prod.example'); // untouched
  assert.equal(plan.next.LIVEKIT_URL, 'wss://prod-livekit.example');
  assert.equal(plan.next.BOTS_ENABLED, 'false');
  assert.equal(planServerEnv(current, good).action, 'keep');
});

test('--update-config replaces, reporting what changes', () => {
  const current = { ...good, CORS_ORIGINS: 'https://prod.example', OLD_SETTING: '1' };
  const plan = planServerEnv(current, good, { updateConfig: true });
  assert.equal(plan.action, 'replace');
  assert.deepEqual(plan.changed, ['CORS_ORIGINS']);
  assert.deepEqual(plan.removed, ['OLD_SETTING']);
  assert.deepEqual(plan.next, good);
  assert.equal(planServerEnv(good, good, { updateConfig: true }).action, 'keep');
});

test('appending keeps the server file byte for byte and adds only new lines', () => {
  const currentText = `# production\nexport TRUST_PROXY='1'\nS3_SECRET_KEY=value # rotated\n${renderServerEnv(good)}`;
  const current = parseServerEnv(currentText);
  assert.equal(current.TRUST_PROXY, '1'); // export lines are read
  const plan = planServerEnv(current, { ...good, BOTS_ENABLED: 'false' });
  const text = serverEnvText(plan, currentText);
  assert.ok(text.startsWith(currentText));
  assert.ok(text.endsWith("BOTS_ENABLED='false'\n"));
});

test('numeric settings and the public S3 URL are validated', () => {
  const problems = validateServerEnv({ ...good, MAX_UPLOAD_MB: 'oops', S3_PUBLIC_ENDPOINT: 'broken' });
  assert.equal(problems.length, 2);
});

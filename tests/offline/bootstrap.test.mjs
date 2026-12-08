import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, copyFile, mkdir, readFile, writeFile, stat, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

async function fixture(fn) {
  const root = await mkdtemp(join(tmpdir(), 'modalplane-bootstrap-'));
  try { await fn(root); } finally { await rm(root, { recursive: true, force: true }); }
}
test('local setup generates private random credentials and never overwrites them', () => fixture(async (root) => {
  await mkdir(join(root, 'config'));
  for (const file of ['.env.example', 'config/models.example.json']) await copyFile(resolve(file), join(root, file));
  const script = resolve('scripts/init-env.mjs');
  const firstOutput = execFileSync(process.execPath, [script], { cwd: root, encoding: 'utf8' });
  const first = await readFile(join(root, '.env'), 'utf8');
  const secret = first.match(/^BETTER_AUTH_SECRET=(.+)$/m)[1];
  assert.match(secret, /^[a-f0-9]{96}$/);
  assert.ok(!firstOutput.includes(secret));
  assert.equal((await stat(join(root, '.env'))).mode & 0o777, 0o600);
  execFileSync(process.execPath, [script], { cwd: root, encoding: 'utf8' });
  assert.equal(await readFile(join(root, '.env'), 'utf8'), first);
}));

// This fake CLI never makes a network request. It only records CLI arguments.
async function mockPublisher(root, flags = {}) {
  await mkdir(join(root, 'scripts')); await mkdir(join(root, 'bin'));
  await copyFile(resolve('scripts/publish-github.sh'), join(root, 'scripts/publish-github.sh'));
  await writeFile(join(root, 'README.md'), '# Bootstrap test\n');
  await writeFile(join(root, '.gitignore'), 'bin/\ngh-call.log\n');
  await writeFile(join(root, 'bin/gh'), `#!/usr/bin/env bash
set -euo pipefail
if [[ "$1 $2" == "auth status" ]]; then exit 0; fi
if [[ "$1 $2" == "api user" ]]; then echo "\${FAKE_LOGIN:-asharca}"; exit 0; fi
if [[ "$1 $2" == "repo view" ]]; then
  if [[ "$*" == *"--json"* ]]; then echo '{"repository":"asharca/ModalPlane","private":true}'; exit 0; fi
  [[ "\${FAKE_EXISTS:-false}" == "true" ]] && exit 0
  exit 1
fi
if [[ "$1 $2" == "repo create" ]]; then printf '%s\\n' "$*" > gh-call.log; exit 0; fi
exit 90
`, { mode: 0o700 });
  return spawnSync('bash', ['scripts/publish-github.sh'], { cwd: root, encoding: 'utf8', env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, ...flags } });
}
test('publisher refuses a different authenticated GitHub account', () => fixture(async (root) => {
  const result = await mockPublisher(root, { FAKE_LOGIN: 'someone-else' });
  assert.notEqual(result.status, 0); assert.match(result.stderr, /Expected GitHub account/);
  await assert.rejects(access(join(root, '.git'))); await assert.rejects(access(join(root, 'gh-call.log')));
}));
test('publisher refuses an existing repository without modifications', () => fixture(async (root) => {
  const result = await mockPublisher(root, { FAKE_EXISTS: 'true' });
  assert.notEqual(result.status, 0); assert.match(result.stderr, /already exists/);
  await assert.rejects(access(join(root, '.git'))); await assert.rejects(access(join(root, 'gh-call.log')));
}));
test('publisher asks the mocked CLI for a private repository without force push', () => fixture(async (root) => {
  const result = await mockPublisher(root);
  assert.equal(result.status, 0, result.stderr);
  const call = await readFile(join(root, 'gh-call.log'), 'utf8');
  assert.match(call, /^repo create asharca\/ModalPlane /); assert.match(call, /--private/); assert.match(call, /--push/); assert.doesNotMatch(call, /--public|--force/);
}));

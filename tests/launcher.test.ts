import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executePlan, launchExecutable, openUri, uriOpenerCommand, validateExecutable, type Runner } from '../src/core/launcher/launcher.ts';
import { redact } from '../src/core/services/log.ts';

function fakeRunner() {
  const calls: { file: string; args: string[] }[] = [];
  const runner: Runner = { async run(file, args) { calls.push({ file, args }); return { ok: true }; } };
  return { calls, runner };
}

test('URIs: only allowlisted schemes pass, and never through a shell', async () => {
  const { calls, runner } = fakeRunner();
  const ok = await openUri('steam://rungameid/620', runner, 'win32');
  assert.equal(ok.ok, true);
  assert.deepEqual(calls[0], { file: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', 'steam://rungameid/620'] });
  for (const bad of ['file:///C:/Windows/System32/calc.exe', 'javascript:alert(1)', 'steam://x; calc', 'http://evil.example', 'steam://a b', 'cmd /c calc']) {
    const r = await openUri(bad, runner, 'win32');
    assert.equal(r.ok, false, bad);
  }
  assert.equal(calls.length, 1); // nothing blocked ever reached the runner
});

test('opener command per OS', () => {
  assert.equal(uriOpenerCommand('steam://x', 'darwin').file, 'open');
  assert.equal(uriOpenerCommand('steam://x', 'linux').file, 'xdg-open');
});

test('executable validation', () => {
  assert.match(validateExecutable('relative/path')!, /absolute/);
  assert.match(validateExecutable('/definitely/not/here')!, /does not exist/);
  assert.match(validateExecutable(tmpdir())!, /not a file/);
  const f = join(mkdtempSync(join(tmpdir(), 'x-')), 'noexec'); writeFileSync(f, 'x'); chmodSync(f, 0o644);
  assert.match(validateExecutable(f, 'linux')!, /not executable/);
  assert.match(validateExecutable(f, 'win32')!, /\.exe/);
});

test('REAL launch of a manually chosen executable, with playtime callback', async () => {
  if (process.platform === 'win32') return;
  const script = join(mkdtempSync(join(tmpdir(), 'game-')), 'game.sh');
  writeFileSync(script, '#!/bin/sh\nsleep 0.2\n'); chmodSync(script, 0o755);
  let seconds = -1;
  const done = new Promise<void>(res => {
    launchExecutable(script, undefined, s => { seconds = s; res(); }).then(r => assert.equal(r.ok, true));
  });
  await done;
  assert.ok(seconds >= 0.15, `tracked ${seconds}s`);
});

test('a missing executable reports failure instead of success', async () => {
  const r = await launchExecutable('/no/such/game.exe');
  assert.equal(r.ok, false);
});

test('launcher-only plan reports it only opened the launcher', async () => {
  const { runner } = fakeRunner();
  const exe = join(mkdtempSync(join(tmpdir(), 'l-')), 'launcher'); writeFileSync(exe, '#!/bin/sh\n'); chmodSync(exe, 0o755);
  const r = await executePlan({ kind: 'launcher-only', reason: 'no direct launch' }, exe, runner, 'linux');
  assert.equal(r.ok, true); assert.equal(r.method, 'launcher-only'); assert.match(r.message, /launcher only/i);
  const none = await executePlan({ kind: 'launcher-only', reason: 'x' }, null, runner, 'linux');
  assert.equal(none.ok, false);
});

test('log redaction hides secrets', () => {
  const r = redact({ user: 'a', password: 'p', nested: { apiKey: 'k', authToken: 't', ok: 1 } }) as any;
  assert.equal(r.password, '[redacted]'); assert.equal(r.nested.apiKey, '[redacted]');
  assert.equal(r.nested.authToken, '[redacted]'); assert.equal(r.nested.ok, 1); assert.equal(r.user, 'a');
});

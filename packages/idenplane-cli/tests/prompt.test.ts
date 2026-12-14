import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { Command } from 'commander';
import { registerClientCommands } from '../src/commands/client.js';
import { registerGroupCommands } from '../src/commands/group.js';
import { registerRealmCommands } from '../src/commands/realm.js';
import { registerRoleCommands } from '../src/commands/role.js';
import { registerUserCommands } from '../src/commands/user.js';
import { ask, askPassword } from '../src/prompt.js';

function mockStdin(t: TestContext, isTTY = false) {
  const modes: boolean[] = [];
  const input = Object.assign(new PassThrough(), {
    isTTY,
    isRaw: false,
    setRawMode(mode: boolean) { modes.push(mode); },
  });
  const descriptor = Object.getOwnPropertyDescriptor(process, 'stdin')!;
  Object.defineProperty(process, 'stdin', { configurable: true, value: input });
  t.after(() => {
    input.destroy();
    Object.defineProperty(process, 'stdin', descriptor);
  });
  return { input, modes };
}

test('askPassword handles pasted characters, both backspaces, and CRLF within one raw chunk', async (t) => {
  const { input, modes } = mockStdin(t, true);
  const endListeners = input.listenerCount('end');
  const write = t.mock.method(process.stdout, 'write', (_chunk: string) => true);
  t.mock.method(console, 'log', () => {});
  const answer = askPassword('Password: ');
  input.write('ab😀\u007fcx\bd\r\nignored');
  assert.equal(await answer, 'abcd');
  assert.deepEqual(write.mock.calls.map((call) => call.arguments[0]), [
    'Password: ', '*', '*', '*', '\b \b', '*', '*', '\b \b', '*',
  ]);
  assert.deepEqual(modes, [true, false]);
  assert.equal(input.listenerCount('data'), 0);
  assert.equal(input.listenerCount('end'), endListeners);
});

test('askPassword interrupts and restores raw mode when Ctrl+C follows pasted characters', async (t) => {
  const { input, modes } = mockStdin(t, true);
  t.mock.method(process.stdout, 'write', () => true);
  const answer = askPassword('Password: ');
  input.write('abc\u0003\n');
  await assert.rejects(answer, /Interrupted/);
  assert.deepEqual(modes, [true, false]);
});

test('piped prompts read consecutive lines, preserving password spaces and a final unterminated line', async (t) => {
  const { input } = mockStdin(t);
  const write = t.mock.method(process.stdout, 'write', (_chunk: string) => true);
  const username = ask('Username: ');
  input.end(' alice \r\n  secret  \r\n123456');
  assert.equal(await username, 'alice');
  assert.equal(await askPassword('Password: '), '  secret  ');
  assert.equal(await ask('Code: '), '123456');
  assert.deepEqual(write.mock.calls.map((call) => call.arguments[0]), ['Username: ', 'Password: ', 'Code: ']);
});

test('an empty pipe still reports EOF for password and ordinary prompts', async (t) => {
  const { input } = mockStdin(t);
  t.mock.method(process.stdout, 'write', () => true);
  const answer = askPassword('Password: ');
  input.end();
  await assert.rejects(answer, /stdin closed unexpectedly \(EOF\)/);
  await assert.rejects(ask('Username: '), /stdin closed unexpectedly \(EOF\)/);
});

test('all delete commands fail fast with use --yes on an open non-TTY stdin', { timeout: 1_000 }, async (t) => {
  const { input } = mockStdin(t);
  const program = new Command().exitOverride();
  registerClientCommands(program);
  registerGroupCommands(program);
  registerRealmCommands(program);
  registerRoleCommands(program);
  registerUserCommands(program);
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected request'); });
  for (const command of ['client', 'group', 'realm', 'role', 'user']) {
    const realm = command === 'realm' ? [] : ['--realm', 'demo'];
    await assert.rejects(program.parseAsync(['node', 'idenplane', command, 'delete', 'example', ...realm]), /use --yes/);
  }
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(input.listenerCount('data'), 0);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { orcaCli } from '../src/orca.mjs';
import { startHttp } from '../src/http.mjs';

function fakeRun(results) {
  const calls = [];
  const run = async (cli, args, options) => {
    calls.push({ cli, args, path: options.env.PATH });
    return { stdout: JSON.stringify(results.shift()) };
  };
  return { run, calls };
}

test('send targets the Orca chat on the local host and returns the request id', async () => {
  const { run, calls } = fakeRun([{ ok: true, result: { status: 'accepted', receipt: { requestId: 'r1' } } }]);
  assert.equal(await orcaCli('/x/orca', run).send('abc', 'hello'), 'r1');
  assert.deepEqual(calls[0].args, ['agent', 'send', 'orca_session_id:abc', 'hello', '--environment', 'local', '--json']);
  assert.match(calls[0].path, /\/usr\/local\/bin/);
});

test('send fails unless Orca accepted it', async () => {
  const { run } = fakeRun([{ ok: true, result: { status: 'refused' } }, { ok: false, error: { message: 'no such chat' } }]);
  const orca = orcaCli('orca', run);
  await assert.rejects(orca.send('abc', 'x'), /未接收/);
  await assert.rejects(orca.send('abc', 'x'), /no such chat/);
});

test('register and inspect bot tools by name', async () => {
  const { run, calls } = fakeRun([
    { ok: true, result: { bots: [{ name: '执政官', specialty: 'lead', id: 'x' }] } },
    { ok: true, result: { own: [{ name: 'orca-dsh-bridge' }] } },
    { ok: true, result: {} },
    { ok: true, result: {} },
  ]);
  const orca = orcaCli('orca', run);
  assert.deepEqual(await orca.bots(), [{ name: '执政官', specialty: 'lead' }]);
  assert.equal(await orca.registered('执政官', 'orca-dsh-bridge-mozi'), false);
  await orca.register('执政官', 'orca-dsh-bridge-mozi', 'node /p/mcp.mjs --state /s');
  await orca.unregister('执政官', 'orca-dsh-bridge-mozi');
  assert.deepEqual(calls.map(c => c.args), [
    ['bot', 'list', '--json'],
    ['bot', 'tools', '--bot', '执政官', '--json'],
    ['bot', 'tools', 'add', 'node /p/mcp.mjs --state /s', '--name', 'orca-dsh-bridge-mozi', '--bot', '执政官', '--json'],
    ['bot', 'tools', 'rm', 'orca-dsh-bridge-mozi', '--bot', '执政官', '--json'],
  ]);
});

test('rpc requires the token and dispatches only known methods', async () => {
  const http = await startHttp('secret-token', { health: () => ({ up: true }), boom: () => { throw Object.assign(new Error('bad'), { code: 'X' }); } });
  const post = (body, token = 'secret-token') => fetch(http.url, {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body),
  }).then(async r => [r.status, await r.json()]);
  try {
    assert.deepEqual(await post({ method: 'health' }), [200, { result: { up: true } }]);
    assert.equal((await post({ method: 'health' }, 'wrong'))[0], 401);
    assert.equal((await post({ method: 'toString' }))[0], 404);
    assert.deepEqual(await post({ method: 'boom' }), [400, { error: 'bad', code: 'X' }]);
  } finally { await http.close(); }
});

test('a cli getter is read on every call, so a saved setting applies at once', async () => {
  const { run, calls } = fakeRun([{ ok: true, result: { bots: [] } }, { ok: true, result: { bots: [] } }]);
  let cli = 'orca';
  const orca = orcaCli(() => cli, run);
  await orca.bots();
  cli = '/opt/orca';
  await orca.bots();
  assert.deepEqual(calls.map(c => c.cli), ['orca', '/opt/orca']);
});

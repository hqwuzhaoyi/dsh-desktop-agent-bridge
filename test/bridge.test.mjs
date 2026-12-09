import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bridge, hostLabel } from '../src/bridge.mjs';

const ORCA = '3540ecf3-47c3-4876-b825-81bf5d6b3595';

function fakes() {
  const log = [];
  const held = new Map();
  const dsh = {
    created: 0,
    async createSession() { this.created++; return `new-${this.created}`; },
    async prompt(sessionId, input) { log.push(['prompt', sessionId, input.messageId, input.mode]); },
    async cancel(sessionId) { log.push(['cancel', sessionId]); },
    running: () => false,
    pending: sessionId => [...held.values()].filter(i => i.sessionId === sessionId),
    async respond(sessionId, id, value) { held.delete(id); log.push(['respond', id, value]); },
    async readSession() { return { messages: [{ role: 'user', text: 'q' }, { role: 'assistant', text: '最终答复' }] }; },
  };
  const sent = [];
  const orca = { failures: 0, async send(target, text) {
    if (this.failures-- > 0) throw new Error('orca down');
    sent.push({ target, text });
    return `req-${sent.length}`;
  } };
  return { dsh, orca, log, held, sent };
}

async function withBridge(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'odb-'));
  try {
    const f = fakes();
    const bridge = await new Bridge(f.dsh, f.orca, dir, 'mozi-desktop').init();
    await fn({ bridge, dir, ...f });
  } finally { await rm(dir, { recursive: true, force: true }); }
}

test('send creates once per requestId, binds the Orca chat and rejects reuse', () => withBridge(async ({ bridge, dsh, log }) => {
  const input = { requestId: 'r1', text: 'hi', workspaceId: 'w', mode: 'queue', orcaSessionId: ORCA };
  assert.deepEqual(await bridge.send(input), { sessionId: 'new-1', following: ORCA });
  assert.deepEqual(await bridge.send(input), { sessionId: 'new-1', following: ORCA });
  assert.equal(dsh.created, 1);
  assert.deepEqual(log.map(e => e.slice(0, 3)), [['prompt', 'new-1', 'r1'], ['prompt', 'new-1', 'r1']]);
  await assert.rejects(bridge.send({ ...input, text: 'other' }), { code: 'IDEMPOTENCY_CONFLICT' });
}));

test('state survives a restart', () => withBridge(async ({ bridge, dir, dsh, orca }) => {
  await bridge.send({ requestId: 'r1', text: 'hi', sessionId: 's1', orcaSessionId: ORCA });
  const again = await new Bridge(dsh, orca, dir).init();
  assert.equal(again.following('s1'), ORCA);
  assert.equal(again.state.requests.r1.sessionId, 's1');
}));

test('unfollowed sessions are left to the desktop', () => withBridge(async ({ bridge }) => {
  assert.equal(bridge.decide({ kind: 'approval', sessionId: 's1', toolName: 'bash' }), 'pass');
}));

test('always approves the same tool later; once and reject do not', () => withBridge(async ({ bridge, held, log }) => {
  await bridge.send({ requestId: 'r1', text: 'hi', sessionId: 's1', orcaSessionId: ORCA });
  const ask = (id, toolName) => {
    const item = { id, kind: 'approval', sessionId: 's1', toolName };
    held.set(id, item);
    return bridge.decide(item);
  };
  assert.equal(ask('a1', 'bash'), 'hold');
  await bridge.answer({ sessionId: 's1', interactionId: 'a1', response: { kind: 'approval', decision: 'always' } });
  assert.deepEqual(log.at(-1), ['respond', 'a1', 'allowed-once']);
  assert.equal(bridge.decide({ kind: 'approval', sessionId: 's1', toolName: 'bash' }), 'allow');
  assert.equal(ask('a2', 'write'), 'hold');
  await bridge.answer({ sessionId: 's1', interactionId: 'a2', response: { kind: 'approval', decision: 'once' } });
  assert.equal(ask('a3', 'write'), 'hold');
  await bridge.answer({ sessionId: 's1', interactionId: 'a3', response: { kind: 'approval', decision: 'reject' } });
  assert.deepEqual(log.at(-1), ['respond', 'a3', 'rejected']);
  await bridge.unfollow('s1');
  assert.equal(bridge.decide({ kind: 'approval', sessionId: 's1', toolName: 'bash' }), 'pass');
}));

test('questions must answer every question id', () => withBridge(async ({ bridge, held }) => {
  held.set('q1', { id: 'q1', kind: 'question', sessionId: 's1', questions: [{ id: 'a' }, { id: 'b' }] });
  await assert.rejects(bridge.answer({ sessionId: 's1', interactionId: 'q1',
    response: { kind: 'question', answers: [{ id: 'a', selected: ['x'] }] } }), { code: 'INTERACTION_INVALID_RESPONSE' });
  await assert.rejects(bridge.answer({ sessionId: 's1', interactionId: 'q1',
    response: { kind: 'approval', decision: 'once' } }), { code: 'INTERACTION_INVALID_RESPONSE' });
  assert.deepEqual(await bridge.answer({ sessionId: 's1', interactionId: 'q1',
    response: { kind: 'question', answers: [{ id: 'a', selected: ['x'] }, { id: 'b', selected: [], custom: 'y' }] } }), { submitted: true });
}));

test('turn end calls back once with the last reply, retrying until Orca accepts', () => withBridge(async ({ bridge, orca, sent }) => {
  await bridge.send({ requestId: 'r1', text: 'hi', sessionId: 's1', orcaSessionId: ORCA });
  await bridge.onTurnEnd('s2', { seq: 1 });
  const end = { seq: 9, data: { reason: { kind: 'completed' } } };
  await bridge.onTurnEnd('s1', end);
  await bridge.onTurnEnd('s1', end);
  assert.equal(bridge.state.outbox.length, 1);
  orca.failures = 1;
  await bridge.deliver(1000);
  assert.equal(bridge.state.outbox[0].status, 'queued');
  await bridge.deliver(2000);
  assert.equal(sent.length, 0, 'backoff holds the retry');
  await bridge.deliver(1000 + 5000);
  assert.equal(bridge.state.outbox[0].status, 'sent');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].target, ORCA);
  assert.match(sent[0].text, /本轮结束：completed/);
  assert.match(sent[0].text, /最终答复/);
  assert.match(sent[0].text, /^\[orca-dsh-bridge mozi-desktop\]/);
  assert.match(sent[0].text, /host=mozi-desktop sessionId=s1 key=s1:turn:9/);
}));

test('held approvals and questions call back with their interaction id', () => withBridge(async ({ bridge, sent }) => {
  await bridge.send({ requestId: 'r1', text: 'hi', sessionId: 's1', orcaSessionId: ORCA });
  await bridge.onHeld({ id: 'i1', kind: 'approval', sessionId: 's1', toolName: 'bash', reason: 'run tests' });
  await bridge.onHeld({ id: 'i2', kind: 'question', sessionId: 's1', questions: [{ id: 'q', question: '查日志还是配置？', options: [{ label: '日志' }, { label: '配置' }] }] });
  await bridge.deliver();
  assert.equal(sent.length, 2);
  assert.match(sent[0].text, /等待审批：工具 bash，原因：run tests/);
  assert.match(sent[0].text, /interactionId=i1/);
  assert.match(sent[1].text, /\[q\] 查日志还是配置？（选项：日志 \/ 配置）/);
}));

test('host label comes from hostLabel, else the DSH_HOME folder name', () => {
  assert.equal(hostLabel('', '/Users/me/.mozi-desktop'), 'mozi-desktop');
  assert.equal(hostLabel('', '/Users/me/.dsh'), 'dsh');
  assert.equal(hostLabel('Buddy Web', '/Users/me/.dsh'), 'buddy-web');
  assert.equal(hostLabel('', '/'), 'dsh');
});

test('a rename re-registers the bots this host registered', () => withBridge(async ({ bridge }) => {
  const calls = [];
  const orca = {
    async register(bot, name, command) { calls.push(['add', bot, name, command]); if (bot === 'broken') throw new Error('no'); },
    async unregister(bot, name) { calls.push(['rm', bot, name]); },
  };
  assert.deepEqual(await bridge.migrateRegistrations(orca, 'orca-dsh-bridge-dsh', 'cmd'), []);
  await bridge.recordRegistration('执政官', true);
  await bridge.recordRegistration('broken', true);
  await bridge.recordRegistration('gone', true);
  await bridge.recordRegistration('gone', false);
  assert.deepEqual(await bridge.migrateRegistrations(orca, 'orca-dsh-bridge-dsh', 'cmd'), ['执政官', 'broken']);
  assert.deepEqual(calls, [], 'nothing changed, nothing to move');
  assert.deepEqual(await bridge.migrateRegistrations(orca, 'orca-dsh-bridge-buddy', 'cmd'), ['执政官']);
  assert.deepEqual(calls, [
    ['rm', '执政官', 'orca-dsh-bridge-dsh'], ['add', '执政官', 'orca-dsh-bridge-buddy', 'cmd'],
    ['rm', 'broken', 'orca-dsh-bridge-dsh'], ['add', 'broken', 'orca-dsh-bridge-buddy', 'cmd'],
  ]);
  assert.deepEqual(bridge.state.registration, { toolName: 'orca-dsh-bridge-buddy', command: 'cmd', bots: ['执政官'] });
}));

test('callbacks use the current host label', () => withBridge(async ({ dsh, orca, dir, sent }) => {
  let label = 'mozi-desktop';
  const bridge = await new Bridge(dsh, orca, dir, () => label).init();
  await bridge.send({ requestId: 'r1', text: 'hi', sessionId: 's1', orcaSessionId: ORCA });
  label = 'mozi';
  await bridge.onHeld({ id: 'i1', kind: 'approval', sessionId: 's1', toolName: 'bash' });
  await bridge.deliver();
  assert.match(sent[0].text, /^\[orca-dsh-bridge mozi\]/);
}));

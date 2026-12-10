import assert from 'node:assert/strict';
import test from 'node:test';
import { createDsh } from '../src/dsh.mjs';

function fakeDsh({ search } = {}) {
  const headers = [
    { id: 's1', cwd: '/w', createdAt: 3 },
    { id: 's2', cwd: '/w', createdAt: 2 },
    { id: 's3', cwd: '/w', createdAt: 1 },
  ];
  const names = { s1: '订单到达状态异常排查', s2: '询价接口超时' };
  const query = {
    listSessions: async () => headers.map(header => ({ header, live: false })),
    readTitleSnapshots: async ids => ids.map(id => ({ status: 'fulfilled', value: { session: { id }, ...(names[id] ? { title: names[id] } : {}) } })),
  };
  const ctx = {
    connection: { createPeer: () => ({}) },
    typertGateway: { invoke: async ({ method }) => {
      assert.equal(method, 'search');
      if (!search) throw new Error('no search backend');
      return search;
    } },
    get: name => (name === 'sessionQuery' ? query : undefined),
  };
  return createDsh(ctx);
}

test('lists sessions with their titles', async () => {
  const { sessions } = await fakeDsh().listSessions({ limit: 50 });
  assert.deepEqual(sessions.map(s => [s.sessionId, s.title]), [['s1', '订单到达状态异常排查'], ['s2', '询价接口超时'], ['s3', undefined]]);
});

test('query matches titles, falling back to title only without a search backend', async () => {
  const { sessions } = await fakeDsh().listSessions({ query: '询价', limit: 50 });
  assert.deepEqual(sessions.map(s => s.sessionId), ['s2']);
});

test('query also matches message content through the desktop search', async () => {
  const dsh = fakeDsh({ search: { items: [{ sessionId: 's3', snippet: '帮我看下这单询价' }], hasMore: false } });
  const { sessions } = await dsh.listSessions({ query: '询价', limit: 50 });
  assert.deepEqual(sessions.map(s => [s.sessionId, s.snippet]), [['s2', undefined], ['s3', '帮我看下这单询价']]);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { createDsh } from '../src/dsh.mjs';

const header = (id, createdAt, extra = {}) => ({ id, cwd: '/w', createdAt, isSeeded: false, ...extra });

function fakeDsh({ search, list, queryExtra = {} } = {}) {
  const headers = [header('s1', 3), header('s2', 2), header('s3', 1), header('s4', 4)];
  const names = { s1: '订单到达状态异常排查', s2: '询价接口超时', s4: '空会话' };
  const query = {
    listSessions: async () => headers.map(h => ({ header: h, live: false })),
    readTitleSnapshots: async ids => ids.map(id => ({ status: 'fulfilled', value: { session: { id }, ...(names[id] ? { title: names[id] } : {}) } })),
    ...queryExtra,
  };
  const ctx = {
    connection: { createPeer: () => ({}) },
    typertGateway: { invoke: async ({ method }) => {
      const value = { search, list }[method];
      if (!value) throw new Error(`no ${method}`);
      return value;
    } },
    get: name => (name === 'sessionQuery' ? query : undefined),
  };
  return createDsh(ctx);
}

const desktopList = { items: [
  { sessionId: 's3', updatedAt: 9, running: true, blank: false, projections: { values: { sessionListMetadata: { lastPromptAt: 9 } } } },
  { sessionId: 's4', updatedAt: 4, running: false, blank: true },
] };

test('lists sessions with titles, newest activity first', async () => {
  const { sessions } = await fakeDsh({ list: desktopList }).listSessions({});
  assert.deepEqual(sessions.map(s => [s.sessionId, s.title, s.running, s.lastPromptAt]),
    [['s3', undefined, true, 9], ['s1', '订单到达状态异常排查', false, undefined], ['s2', '询价接口超时', false, undefined]]);
});

test('blank sessions only on request, and paging continues by activity', async () => {
  const dsh = fakeDsh({ list: desktopList });
  assert.equal((await dsh.listSessions({ includeBlank: true })).sessions.length, 4);
  const first = await dsh.listSessions({ limit: 2 });
  assert.deepEqual(first.next, { updatedAt: 3, sessionId: 's1' });
  assert.deepEqual((await dsh.listSessions({ limit: 2, after: first.next })).sessions.map(s => s.sessionId), ['s2']);
});

test('query matches titles without a desktop search backend', async () => {
  const { sessions } = await fakeDsh().listSessions({ query: '询价' });
  assert.deepEqual(sessions.map(s => s.sessionId), ['s2']);
});

test('query also matches message content through the desktop search', async () => {
  const dsh = fakeDsh({ search: { items: [{ sessionId: 's3', snippet: '帮我看下这单询价' }], hasMore: false } });
  const { sessions } = await dsh.listSessions({ query: '询价' });
  assert.deepEqual(sessions.map(s => [s.sessionId, s.snippet]), [['s2', undefined], ['s3', '帮我看下这单询价']]);
});

test('event search falls back to a literal filter when full-text search is off', async () => {
  let filters;
  const dsh = fakeDsh({ queryExtra: {
    searchEvents: async () => { throw Object.assign(new Error('off'), { code: 'SESSION_QUERY_SEARCH_DISABLED' }); },
    filterEvents: async (_id, f) => { filters = f; return [{ seq: 1, type: 'user/message', time: 1, text: '询价' }, { seq: 5, type: 'assistant/message', time: 2, text: '好的' }]; },
  } });
  const { events } = await dsh.findEvents({ sessionId: 's1', query: '询价', types: ['user/message'], fromSeq: 1, limit: 30 });
  assert.deepEqual(filters, [{ kind: 'type', values: ['user/message'] }, { kind: 'seq', from: 1 }, { kind: 'text', text: '询价' }]);
  assert.deepEqual(events.map(e => e.seq), [5, 1]);
});

test('event detail clips long strings', async () => {
  const big = 'x'.repeat(5000);
  const dsh = fakeDsh({ queryExtra: { readEvent: async () => ({ target: { seq: 2, data: { output: big } }, events: [], startSeq: 1, endSeq: 3 }) } });
  const { target } = await dsh.readEvent({ sessionId: 's1', seq: 2 });
  assert.match(target.data.output, /截断，原长 5000/);
});

test('trace returns ancestors and a titled child tree', async () => {
  const rec = (id, extra) => ({ header: header(id, 1, extra) });
  const dsh = fakeDsh({ queryExtra: { traceSession: async () => ({
    target: rec('s1'), ancestors: [], complete: true, root: rec('s1'),
    descendants: [{ session: rec('s2', { origin: 'subagent', delegationDepth: 1 }), descendants: [] }],
  }) } });
  const trace = await dsh.traceSession('s1');
  assert.equal(trace.session.title, '订单到达状态异常排查');
  assert.deepEqual(trace.children.map(c => [c.sessionId, c.title, c.depth]), [['s2', '询价接口超时', 1]]);
});

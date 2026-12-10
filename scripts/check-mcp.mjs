// Smoke-test the built stdio MCP against a mock DSH host.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const directory = await mkdtemp(join(tmpdir(), 'orca-dsh-bridge-smoke-'));
const token = 'smoke-token-0123456789abcdef';
const orca = '3540ecf3-47c3-4876-b825-81bf5d6b3595';
const calls = [];
const host = createServer(async (req, res) => {
  assert.equal(req.headers.authorization, `Bearer ${token}`);
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const { method, params } = JSON.parse(Buffer.concat(chunks).toString());
  calls.push({ method, params });
  res.setHeader('content-type', 'application/json');
  if (method === 'health') return res.end(JSON.stringify({ result: { version: 'smoke' } }));
  if (method === 'send') return res.end(JSON.stringify({ result: { sessionId: 's1', following: params.orcaSessionId } }));
  res.statusCode = 400;
  res.end(JSON.stringify({ code: 'SESSION_NOT_FOUND', error: 'no such session' }));
});
const client = new Client({ name: 'smoke', version: '1' });
try {
  await new Promise(done => host.listen(0, '127.0.0.1', done));
  await writeFile(join(directory, 'endpoint.json'), JSON.stringify({ url: `http://127.0.0.1:${host.address().port}/rpc`, token }));
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../dist/mcp.mjs', import.meta.url)), '--state', directory],
    env: { ...process.env, ORCA_AGENT_SESSION_ID: `orca_session_id:${orca}` },
    stderr: 'pipe',
  }));
  const tools = (await client.listTools()).tools.map(t => t.name).sort();
  assert.deepEqual(tools, ['dsh_answer', 'dsh_cancel', 'dsh_catalog', 'dsh_event', 'dsh_events', 'dsh_health', 'dsh_read', 'dsh_send', 'dsh_sessions', 'dsh_status', 'dsh_trace', 'dsh_unfollow']);
  assert.deepEqual((await client.callTool({ name: 'dsh_health', arguments: {} })).structuredContent, { version: 'smoke' });
  const sent = await client.callTool({ name: 'dsh_send', arguments: { requestId: 'r1', text: 'hi', workspaceId: 'w1' } });
  assert.equal(sent.structuredContent.following, orca, 'dsh_send must bind the calling Orca chat');
  const denied = await client.callTool({ name: 'dsh_status', arguments: { sessionId: 'nope' } });
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /^SESSION_NOT_FOUND:/);
  assert(!JSON.stringify(denied).includes(token));
  console.log(`Built stdio MCP: ${tools.length} tools, Orca binding, error propagation PASS (mock host)`);
} finally {
  await client.close();
  host.closeAllConnections();
  await new Promise(done => host.close(done));
  await rm(directory, { recursive: true, force: true });
}

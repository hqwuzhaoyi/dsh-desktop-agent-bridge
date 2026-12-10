import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { VERSION, answerSchema, eventSchema, eventsSchema, listSchema, readSchema, sendBase, sessionSchema } from './protocol.mjs';

/** Calls the DSH host named by `<stateDirectory>/endpoint.json`. */
export function hostCaller(stateDirectory) {
  return async function call(method, params = {}) {
    let endpoint;
    try { endpoint = JSON.parse(await readFile(join(stateDirectory, 'endpoint.json'), 'utf8')); }
    catch { throw new Error('DSH 宿主未运行，或插件未启用。'); }
    const url = new URL(endpoint.url);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') throw new Error('桥接端点必须是本机 127.0.0.1。');
    const response = await fetch(url, {
      method: 'POST', redirect: 'error',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${endpoint.token}` },
      body: JSON.stringify({ method, params }),
      signal: AbortSignal.timeout(35000),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(`${body.code ?? response.status}: ${body.error}`);
    return body.result;
  };
}

export function createMcpServer(call, orcaSessionId) {
  const server = new McpServer({ name: 'orca-dsh-bridge', version: VERSION });
  const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
  function tool(name, description, shape, method, annotations = {}, prepare = args => args) {
    server.registerTool(name, { description, inputSchema: shape, annotations }, async args => {
      try {
        const data = await call(method, prepare(args));
        return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data };
      } catch (error) {
        return { isError: true, content: [{ type: 'text', text: error.message }] };
      }
    });
  }
  const { orcaSessionId: _, ...sendShape } = sendBase.shape;
  tool('dsh_health', '检查 DSH 桌面宿主是否在线。', {}, 'health', readOnly);
  tool('dsh_catalog', '列出新建会话可用的工作区、能力包和模型。', {}, 'catalog', readOnly);
  tool('dsh_sessions',
    '分页列出本机所有 DSH 会话，按最近活跃排序：标题、最近发消息时间、是否运行中、子会话层级等。传 query 按标题或对话内容查找；默认不含空会话。',
    listSchema.shape, 'sessions', readOnly);
  tool('dsh_read', '分页读取会话对话，从最新页开始；向前翻页时沿用 throughSeq 并传 nextBeforeSeq。', readSchema.shape, 'read', readOnly);
  tool('dsh_events', '在一个会话内按内容、事件类型或 seq 范围查找事件，返回 seq，可再用 dsh_event 看详情。', eventsSchema.shape, 'events', readOnly);
  tool('dsh_event', '读取一个事件的完整内容及前后几条，例如某次工具调用的输入和输出。', eventSchema.shape, 'event', readOnly);
  tool('dsh_trace', '读取会话树：祖先链和它派生的所有子会话。', sessionSchema.shape, 'trace', readOnly);
  tool('dsh_send',
    '向 DSH 会话发消息；省略 sessionId 时在 workspaceId 新建会话。发送后该会话跟随当前 Orca 对话：每轮结束、审批和提问都会回调到这里。重试同一请求保持 requestId 不变。',
    sendShape, 'send', {}, args => ({ ...args, ...(orcaSessionId ? { orcaSessionId } : {}) }));
  tool('dsh_status', '读取会话是否运行、是否跟随，以及待回答的审批和提问。', sessionSchema.shape, 'status', readOnly);
  tool('dsh_answer', '回答一个待处理的审批或提问。审批 decision 默认 always（本会话内同一工具以后自动允许），也可 once 或 reject。', answerSchema.shape, 'answer');
  tool('dsh_cancel', '停止会话当前的轮次；已做的文件改动不会回滚。', sessionSchema.shape, 'cancel', { destructiveHint: true });
  tool('dsh_unfollow', '停止向 Orca 回调此会话。', sessionSchema.shape, 'unfollow');
  return server;
}

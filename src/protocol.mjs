import { z } from 'zod';

export const PACKAGE_NAME = 'orca-dsh-bridge';
export const VERSION = '0.3.1';
/** The Orca bot tool name for one host, so a bot can hold several DSH hosts. */
export const toolName = label => `orca-dsh-bridge-${label}`;
const id = z.string().min(1).max(200);

export const listSchema = z.object({
  cwd: z.string().min(1).max(8192).optional().describe('只列出此工作目录下的会话'),
  query: z.string().trim().min(1).max(500).optional().describe('按标题（不分大小写的子串）或对话内容查找，例如「询价」'),
  includeBlank: z.boolean().default(false).describe('是否包含从未发过消息的空会话'),
  after: z.object({ updatedAt: z.number(), sessionId: id }).strict().optional().describe('上一页返回的 next'),
  limit: z.number().int().min(1).max(100).default(50),
}).strict();
const eventType = z.string().min(1).max(100);
export const eventsSchema = z.object({
  sessionId: id,
  query: z.string().trim().min(1).max(500).optional().describe('在本会话内按内容查找'),
  types: z.array(eventType).min(1).max(20).optional().describe('只要这些事件类型，例如 user/message、assistant/message、tool/call、tool/result'),
  fromSeq: z.number().int().nonnegative().optional(),
  toSeq: z.number().int().nonnegative().optional(),
  limit: z.number().int().min(1).max(100).default(30),
}).strict();
export const eventSchema = z.object({
  sessionId: id,
  seq: z.number().int().nonnegative(),
  before: z.number().int().min(0).max(20).default(2).describe('目标事件之前带几条'),
  after: z.number().int().min(0).max(20).default(2).describe('目标事件之后带几条'),
}).strict();
export const readSchema = z.object({
  sessionId: id,
  throughSeq: z.number().int().min(-1).optional().describe('翻页时沿用首页返回的 throughSeq'),
  beforeSeq: z.number().int().nonnegative().optional().describe('上一页返回的 nextBeforeSeq'),
  limit: z.number().int().min(1).max(100).default(50),
}).strict();
export const selectionSchema = z.object({
  provider: id, model: id, reasoningEffort: z.string().max(80).optional(),
}).strict();
export const sendBase = z.object({
  requestId: id.describe('幂等键：重试同一请求时保持不变'),
  text: z.string().min(1).max(50000),
  sessionId: id.optional().describe('继续已有会话；省略则在 workspaceId 新建会话'),
  workspaceId: id.optional(),
  preset: z.string().max(200).optional(),
  selection: selectionSchema.optional(),
  title: z.string().min(1).max(120).optional(),
  mode: z.enum(['queue', 'steer']).default('queue').describe('queue 排在当前轮之后，steer 插入正在运行的轮次'),
  orcaSessionId: z.string().uuid().optional(),
}).strict();
export const sendSchema = sendBase.refine(r => r.sessionId || r.workspaceId, '需要 sessionId 或 workspaceId');
export const sessionSchema = z.object({ sessionId: id }).strict();
export const answerSchema = z.object({
  sessionId: id,
  interactionId: id,
  response: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('approval'),
      decision: z.enum(['always', 'once', 'reject']).default('always')
        .describe('always：允许，并在本会话内自动允许同一工具；once：只允许这一次；reject：拒绝'),
    }).strict(),
    z.object({
      kind: z.literal('question'),
      answers: z.array(z.object({
        id, selected: z.array(z.string().max(2000)).max(100), custom: z.string().max(10000).optional(),
      }).strict()).min(1).max(100),
    }).strict(),
  ]),
}).strict();

// Desktop UI <-> host service.
export const actionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('register'), bot: z.string().min(1).max(200) }).strict(),
  z.object({ type: z.literal('unregister'), bot: z.string().min(1).max(200) }).strict(),
  z.object({ type: z.literal('unfollow'), sessionId: id }).strict(),
]);
const snapshotSchema = z.object({
  version: z.string(),
  host: z.string(),
  toolName: z.string(),
  command: z.string(),
  bots: z.array(z.object({ name: z.string(), registered: z.boolean() }).passthrough()),
  botsError: z.string().optional(),
  follows: z.array(z.object({ sessionId: id, orcaSessionId: z.string() }).passthrough()),
  outbox: z.array(z.object({ key: z.string(), status: z.string() }).passthrough()),
});
const codec = (symbol, schema) => ({ mode: 'strict', typeSymbol: `${PACKAGE_NAME}#${symbol}`, create: () => schema });
export const clientDescriptors = [
  {
    id: `${PACKAGE_NAME}#orcaDshBridge/snapshot`,
    service: 'orcaDshBridge', namespace: 'orcaDshBridge', method: 'snapshot',
    invocation: { kind: 'direct' }, parameters: [], result: codec('Snapshot', snapshotSchema),
  },
  {
    id: `${PACKAGE_NAME}#orcaDshBridge/action`,
    service: 'orcaDshBridge', namespace: 'orcaDshBridge', method: 'action',
    invocation: { kind: 'direct' },
    parameters: [{ name: 'request', wire: 'request', source: 'json', codec: codec('Action', actionSchema) }],
    result: codec('ActionResult', z.record(z.string(), z.unknown())),
  },
];
export const hostManifest = {
  package: PACKAGE_NAME, face: 'host', schemas: [], invocations: clientDescriptors,
  model: { services: [], events: [], objects: [] },
};

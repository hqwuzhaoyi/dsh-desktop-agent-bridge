import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createMcpServer, hostCaller } from './mcp-server.mjs';

const index = process.argv.indexOf('--state');
if (index < 0 || !process.argv[index + 1]) throw new Error('用法: node mcp.mjs --state <桥接状态目录>');
// Orca sets this for the chat whose agent started us; DSH calls back to it.
const orcaSessionId = process.env.ORCA_AGENT_SESSION_ID?.replace(/^orca_session_id:/, '') || undefined;
const server = createMcpServer(hostCaller(process.argv[index + 1]), orcaSessionId);
await server.connect(new StdioServerTransport());
process.stdin.on('end', () => { server.close().catch(() => {}); });

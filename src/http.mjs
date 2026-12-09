import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

const envelope = z.object({ method: z.string().min(1).max(50), params: z.record(z.string(), z.unknown()).default({}) }).strict();

/** Loopback-only JSON RPC: POST /rpc with a bearer token, `handlers[method](params)`. */
export async function startHttp(token, handlers) {
  const expected = Buffer.from(`Bearer ${token}`);
  let host;
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const reply = (status, body) => { res.writeHead(status); res.end(JSON.stringify(body)); };
    const auth = Buffer.from(req.headers.authorization ?? '');
    if (req.headers.host !== host || req.headers.origin !== undefined) return reply(403, { error: '来源不允许。' });
    if (req.method !== 'POST' || req.url !== '/rpc') return reply(404, { error: '接口不存在。' });
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) return reply(401, { error: '接入凭据无效。' });
    try {
      const chunks = [];
      let length = 0;
      for await (const chunk of req) {
        if ((length += chunk.length) > 128 * 1024) return reply(413, { error: '请求过大。' });
        chunks.push(chunk);
      }
      const { method, params } = envelope.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      if (!Object.hasOwn(handlers, method)) return reply(404, { error: '未提供此操作。' });
      reply(200, { result: await handlers[method](params) });
    } catch (error) {
      reply(400, { error: error.message, code: error.code ?? 'REQUEST_FAILED' });
    }
  });
  server.requestTimeout = 30000;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  host = `127.0.0.1:${server.address().port}`;
  return {
    url: `http://${host}/rpc`,
    close: () => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); },
  };
}

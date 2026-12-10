import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { mkdir, open, readFile, unlink } from 'node:fs/promises';
import Schema from '@deepseek-ai/schemastery';
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { createDsh } from './dsh.mjs';
import { orcaCli } from './orca.mjs';
import { Bridge, atomicJson, dshHome, hostLabel } from './bridge.mjs';
import { startHttp } from './http.mjs';
import { VERSION, toolName, hostManifest, actionSchema, answerSchema, eventSchema, eventsSchema, listSchema, readSchema, sendSchema, sessionSchema } from './protocol.mjs';

export const name = 'orca-dsh-bridge';
export const inject = ['typert', 'connection', 'typertGateway', 'sessionController', 'sessions', 'agents', 'permissionPresets', 'llm'];
export const Config = Schema.object({
  hostLabel: Schema.string().default('').volatile().description('宿主标识，用于 Orca bot 工具名和回调；留空取 DSH_HOME 目录名，如 mozi-desktop'),
  stateDirectory: Schema.string().default(join(dshHome(), 'orca-dsh-bridge')).description('桥接状态与本机连接信息目录'),
  orcaCli: Schema.string().default('orca').volatile().description('Orca CLI 命令或绝对路径'),
});

// Volatile fields are live references; read them on use so edits apply without a remount.
const read = value => typeof value?.get === 'function' ? value.get() : value;

const quote = value => /[\s"]/.test(value) ? JSON.stringify(value) : value;

/** The stdio command an Orca bot runs to reach this host. */
export function mcpCommand(stateDirectory) {
  const node = /^node(\.exe)?$/i.test(basename(process.execPath)) ? process.execPath : 'node';
  const script = fileURLToPath(new URL('./mcp.mjs', import.meta.url));
  return [node, script, '--state', stateDirectory].map(quote).join(' ');
}

class BridgeService extends TypertRemoteService {
  constructor(ctx, ready) { super(ctx, 'orcaDshBridge'); this.ready = ready; }
  async snapshot() { return (await this.ready).snapshot(); }
  async action(request) { return (await this.ready).action(actionSchema.parse(request)); }
}

async function acquireLock(path) {
  try { return await open(path, 'wx'); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const pid = Number(await readFile(path, 'utf8'));
    try { process.kill(pid, 0); throw new Error('已有 DSH 宿主在使用此桥接目录。'); }
    catch (e) { if (e.code !== 'ESRCH') throw e; }
    await unlink(path);
    return open(path, 'wx');
  }
}

export function apply(ctx, config) {
  let resolveReady, rejectReady;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  ready.catch(() => {});
  new BridgeService(ctx, ready);
  ctx.effect(() => ctx.typert.register(hostManifest), 'orca-dsh-bridge.remote');
  // The Plugins row page renders this plugin's own form, so Settings should not generate one.
  ctx.inject(['settings'], child => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)); });
  ctx.effect(async function* () {
    const dir = config.stateDirectory;
    const endpoint = join(dir, 'endpoint.json');
    const lockPath = join(dir, 'host.lock');
    const dsh = createDsh(ctx);
    const orca = orcaCli(() => read(config.orcaCli));
    const command = mcpCommand(dir);
    const host = () => hostLabel(read(config.hostLabel));
    const tool = () => toolName(host());
    let lock, http, timer, offEvent;
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      lock = await acquireLock(lockPath);
      await lock.writeFile(String(process.pid));
      const bridge = await new Bridge(dsh, orca, dir, host).init();
      const deliver = () => bridge.deliver().catch(error => ctx.logger?.warn?.(`orca-dsh-bridge delivery: ${error.message}`));

      const token = randomBytes(32).toString('base64url');
      http = await startHttp(token, {
        health: () => ({ version: VERSION, host: host(), toolName: tool(), desktopPid: process.pid }),
        catalog: () => dsh.catalog(),
        sessions: params => dsh.listSessions(listSchema.parse(params)),
        read: params => dsh.readSession(readSchema.parse(params)),
        events: params => dsh.findEvents(eventsSchema.parse(params)),
        event: params => dsh.readEvent(eventSchema.parse(params)),
        trace: params => dsh.traceSession(sessionSchema.parse(params).sessionId),
        send: params => bridge.send(sendSchema.parse(params)),
        status: params => bridge.status(sessionSchema.parse(params).sessionId),
        answer: params => bridge.answer(answerSchema.parse(params)),
        cancel: params => bridge.cancel(sessionSchema.parse(params).sessionId),
        unfollow: params => bridge.unfollow(sessionSchema.parse(params).sessionId),
      });
      await atomicJson(endpoint, { url: http.url, token, pid: process.pid, version: VERSION });

      // Without the interaction stream, approvals and questions stay in the desktop; the rest still works.
      await dsh.watchInteractions(item => bridge.decide(item), item => { void bridge.onHeld(item).then(deliver); })
        .catch(error => ctx.logger?.warn?.(`orca-dsh-bridge: approvals stay in the desktop: ${error.message}`));
      offEvent = ctx.on('session/event', (session, event) => {
        if (event.type === 'turn/end' && bridge.following(session.id)) void bridge.onTurnEnd(session.id, event).then(deliver);
      }, { global: true });
      timer = setInterval(deliver, 3000);
      timer.unref?.();
      // After a rename, move this host's registrations to the new tool name before reading bot state.
      const syncRegistrations = () => bridge.migrateRegistrations(orca, tool(), command, message => ctx.logger?.warn?.(`orca-dsh-bridge re-register ${message}`));
      void syncRegistrations();

      let bots = { at: 0 };
      const loadBots = async () => {
        try {
          const list = await orca.bots();
          bots = { at: Date.now(), list: await Promise.all(list.map(async bot => ({ ...bot, registered: await orca.registered(bot.name, tool()) }))) };
        } catch (error) { bots = { at: Date.now(), list: [], error: error.message }; }
      };
      resolveReady({
        async snapshot() {
          if (bridge.state.registration?.toolName !== tool()) { await syncRegistrations(); bots.at = 0; }
          if (Date.now() - bots.at > 30000) await loadBots();
          return {
            version: VERSION, host: host(), toolName: tool(), command, bots: bots.list, ...(bots.error ? { botsError: bots.error } : {}),
            follows: Object.entries(bridge.state.follows).map(([sessionId, f]) => ({ sessionId, ...f })),
            outbox: bridge.state.outbox.slice(-20).map(({ text, ...entry }) => entry),
          };
        },
        async action(request) {
          if (request.type === 'unfollow') return bridge.unfollow(request.sessionId);
          if (request.type === 'register') await orca.register(request.bot, tool(), command);
          else await orca.unregister(request.bot, tool());
          await bridge.recordRegistration(request.bot, request.type === 'register');
          await loadBots();
          return { ok: true };
        },
      });
    } catch (error) {
      rejectReady(error);
      clearInterval(timer);
      offEvent?.();
      await http?.close();
      await dsh.dispose();
      if (lock) { await lock.close(); await unlink(lockPath).catch(() => {}); }
      throw error;
    }
    yield async () => {
      clearInterval(timer);
      offEvent?.();
      await http.close();
      await dsh.dispose();
      await unlink(endpoint).catch(() => {});
      await lock.close();
      await unlink(lockPath).catch(() => {});
    };
  }, 'orca-dsh-bridge.host');
}

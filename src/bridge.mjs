import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

export async function atomicJson(file, value) {
  const temp = `${file}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  await rename(temp, file);
}

export const dshHome = () => process.env.DSH_HOME || join(homedir(), '.dsh');

/** `hostLabel`, else the DSH_HOME folder name: ~/.mozi-desktop -> mozi-desktop, ~/.dsh -> dsh. */
export function hostLabel(configured, home = dshHome()) {
  const label = (configured || basename(home)).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return label || 'dsh';
}

function fail(message, code) {
  throw Object.assign(new Error(message), { code });
}

const EXCERPT = 1500;
const MAX_ATTEMPTS = 20;

/**
 * Orca -> DSH commands and the DSH -> Orca callback outbox.
 * A followed session reports every turn end and every native approval or question
 * to its Orca chat; delivery is at-least-once and each message carries a dedup key.
 */
export class Bridge {
  constructor(dsh, orca, directory, host = 'dsh') {
    this.host = typeof host === 'function' ? host : () => host;
    this.dsh = dsh;
    this.orca = orca;
    this.file = join(directory, 'state.json');
  }

  async init() {
    try { this.state = JSON.parse(await readFile(this.file, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    this.state ??= {};
    this.state.follows ??= {};
    this.state.always ??= [];
    this.state.requests ??= {};
    this.state.outbox ??= [];
    return this;
  }

  save() { return atomicJson(this.file, this.state); }

  following(sessionId) { return this.state.follows[sessionId]?.orcaSessionId; }

  // ---- Orca -> DSH ----

  async send({ requestId, text, sessionId, workspaceId, preset, selection, title, mode, orcaSessionId }) {
    const hash = createHash('sha256').update(JSON.stringify({ text, sessionId, workspaceId, preset, selection, title, mode })).digest('hex');
    const seen = this.state.requests[requestId];
    if (seen && seen.hash !== hash) fail('This requestId was already used for a different request.', 'IDEMPOTENCY_CONFLICT');
    let target = seen?.sessionId ?? sessionId;
    if (!target) target = await this.dsh.createSession({ workspaceId, preset, selection, title });
    if (!seen) {
      this.state.requests[requestId] = { sessionId: target, hash, at: Date.now() };
      const ids = Object.keys(this.state.requests);
      for (const old of ids.slice(0, Math.max(0, ids.length - 1000))) delete this.state.requests[old];
    }
    if (orcaSessionId) this.state.follows[target] = { orcaSessionId, since: new Date().toISOString() };
    await this.save();
    await this.dsh.prompt(target, { text, mode, messageId: requestId });
    return { sessionId: target, following: this.following(target) ?? null };
  }

  status(sessionId) {
    return {
      sessionId, running: this.dsh.running(sessionId), following: this.following(sessionId) ?? null,
      pending: this.dsh.pending(sessionId),
    };
  }

  async answer({ sessionId, interactionId, response }) {
    const item = this.dsh.pending(sessionId).find(entry => entry.id === interactionId);
    if (!item) fail('This interaction is no longer pending.', 'INTERACTION_NOT_PENDING');
    if (item.kind !== response.kind) fail(`This interaction is a ${item.kind}.`, 'INTERACTION_INVALID_RESPONSE');
    let value;
    if (response.kind === 'approval') {
      value = response.decision === 'reject' ? 'rejected' : 'allowed-once';
      if (response.decision === 'always' && !this.allowsAlways(sessionId, item.toolName)) {
        this.state.always.push({ sessionId, toolName: item.toolName });
        await this.save();
      }
    } else {
      const missing = item.questions.filter(q => !response.answers.some(a => a.id === q.id));
      if (missing.length) fail(`Answer every question: ${missing.map(q => q.id).join(', ')}`, 'INTERACTION_INVALID_RESPONSE');
      value = { answers: response.answers };
    }
    await this.dsh.respond(sessionId, interactionId, value);
    return { submitted: true };
  }

  async cancel(sessionId) {
    await this.dsh.cancel(sessionId);
    return { cancelled: true };
  }

  async unfollow(sessionId) {
    delete this.state.follows[sessionId];
    this.state.always = this.state.always.filter(rule => rule.sessionId !== sessionId);
    await this.save();
    return { following: null };
  }

  // ---- Orca bot registration ----

  /** Remember which bots this host registered, so a rename can move them. */
  async recordRegistration(bot, registered) {
    const bots = new Set(this.state.registration?.bots);
    if (registered) bots.add(bot); else bots.delete(bot);
    this.state.registration = { ...this.state.registration, bots: [...bots] };
    await this.save();
  }

  /** After the tool name or command changes, re-register the bots registered under the old ones. */
  async migrateRegistrations(orca, toolName, command, warn = () => {}) {
    const previous = this.state.registration ?? { bots: [] };
    if (previous.toolName === toolName && previous.command === command) return previous.bots;
    const moved = [];
    if (previous.toolName && (previous.toolName !== toolName || previous.command !== command)) {
      for (const bot of previous.bots ?? []) {
        try { await orca.unregister(bot, previous.toolName); } catch (error) { warn(`${bot}: ${error.message}`); }
        try { await orca.register(bot, toolName, command); moved.push(bot); } catch (error) { warn(`${bot}: ${error.message}`); }
      }
    } else moved.push(...previous.bots ?? []);
    this.state.registration = { toolName, command, bots: moved };
    await this.save();
    return moved;
  }

  // ---- DSH -> Orca ----

  allowsAlways(sessionId, toolName) {
    return this.state.always.some(rule => rule.sessionId === sessionId && rule.toolName === toolName);
  }

  /** Verdict for a native approval or question; see dsh.watchInteractions. */
  decide(item) {
    if (!this.following(item.sessionId)) return 'pass';
    if (item.kind === 'approval' && this.allowsAlways(item.sessionId, item.toolName)) return 'allow';
    return 'hold';
  }

  async onHeld(item) {
    const lines = item.kind === 'approval'
      ? [`DSH 会话 ${item.sessionId} 等待审批：工具 ${item.toolName}${item.reason ? `，原因：${item.reason}` : ''}。`,
        `用 dsh_answer 回答：interactionId=${item.id}，decision 为 always（本会话内该工具自动允许）、once 或 reject。`]
      : [`DSH 会话 ${item.sessionId} 提出问题：`,
        ...item.questions.map(q => `- [${q.id}] ${q.question ?? q.header ?? ''}${q.options?.length ? `（选项：${q.options.map(o => o.label).join(' / ')}）` : ''}`),
        `用 dsh_answer 回答：interactionId=${item.id}。`];
    await this.enqueue(item.sessionId, `${item.sessionId}:ask:${item.id}`, lines);
  }

  async onTurnEnd(sessionId, event) {
    if (!this.following(sessionId)) return;
    const key = `${sessionId}:turn:${event.seq}`;
    if (this.state.outbox.some(entry => entry.key === key)) return;
    let excerpt = '';
    try {
      const { messages } = await this.dsh.readSession({ sessionId, limit: 20 });
      excerpt = messages.findLast(m => m.role === 'assistant' && m.text)?.text ?? '';
    } catch { /* The callback still goes out; Orca can read the session itself. */ }
    if (excerpt.length > EXCERPT) excerpt = `${excerpt.slice(0, EXCERPT)}…`;
    await this.enqueue(sessionId, key, [
      `DSH 会话 ${sessionId} 本轮结束：${event.data?.reason?.kind ?? 'unknown'}。`,
      ...(excerpt ? ['回复摘录：', excerpt] : []),
      '用 dsh_read 读取全文，dsh_send 继续。',
    ]);
  }

  async enqueue(sessionId, key, lines) {
    if (this.state.outbox.some(entry => entry.key === key)) return;
    const host = this.host();
    const text = [`[orca-dsh-bridge ${host}]`, ...lines, `(host=${host} sessionId=${sessionId} key=${key})`].join('\n');
    this.state.outbox.push({ key, sessionId, orcaSessionId: this.following(sessionId), text, status: 'queued', attempts: 0, retryAt: 0 });
    const done = this.state.outbox.filter(entry => entry.status !== 'queued');
    if (done.length > 200) this.state.outbox = this.state.outbox.filter(entry => !done.slice(0, done.length - 200).includes(entry));
    await this.save();
  }

  /** Send due callbacks one at a time; a failed send is retried with backoff. */
  async deliver(now = Date.now()) {
    if (this.delivering) return;
    this.delivering = true;
    try {
      for (const entry of this.state.outbox) {
        if (entry.status !== 'queued' || entry.retryAt > now) continue;
        try {
          entry.requestId = await this.orca.send(entry.orcaSessionId, entry.text);
          entry.status = 'sent';
          entry.sentAt = new Date().toISOString();
        } catch (error) {
          entry.attempts++;
          entry.error = error.message;
          entry.retryAt = now + Math.min(entry.attempts, 12) * 5000;
          if (entry.attempts >= MAX_ATTEMPTS) entry.status = 'failed';
        }
        await this.save();
      }
    } finally { this.delivering = false; }
  }
}

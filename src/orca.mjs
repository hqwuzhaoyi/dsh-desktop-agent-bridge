import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
export function localOrca(cli = 'orca') {
  async function command(args) {
    let stdout;
    try { ({ stdout } = await exec(cli, ['agent', ...args, '--environment', 'local', '--json'], { timeout: 12000, maxBuffer: 256 * 1024 })); }
    catch (error) {
      if (!error.stdout) throw error;
      stdout = error.stdout;
    }
    const reply = JSON.parse(stdout);
    if (!reply.ok) throw new Error('Orca 拒绝本机投递或回执查询。');
    return reply.result;
  }
  return {
    async send(target, payload) {
      const result = await command(['send', `orca_session_id:${target}`, JSON.stringify(payload)]);
      const receipt = result.receipt;
      if (result.status !== 'accepted' || receipt?.orcaSessionId !== target || !receipt.requestId) throw new Error('Orca 未确认目标对话。');
      return receipt.requestId;
    },
    async receipt(target, requestId) {
      const result = await command(['wait', requestId, '--timeout', '1']);
      if (result.requestId !== requestId || result.orcaSessionId !== target) return 'unproven';
      if (result.status === 'done') return result.outcome === 'success' ? 'delivered' : 'failed';
      return result.status === 'timed_out' ? 'accepted' : 'unproven';
    },
  };
}

// Bound a notification to the exact admitted input. A newer user input or turn
// must never supply this run's questions, final text, or ending reason.
export function admittedTurn(run, events) {
  const index = events.findIndex(e => e.type === 'user/message' && (e.data.id === run.messageId || e.data.source?.rpcId === run.messageId));
  if (index < 0) return;
  const turn = [];
  let started = events.slice(0, index).findLast(e => e.type === 'turn/start' || e.type === 'turn/end')?.type === 'turn/start';
  for (const event of events.slice(index + 1)) {
    const newInput = event.type === 'user/message' && ['user', 'dsh-collaboration', 'retry'].includes(event.data.source?.kind);
    if (newInput || (started && event.type === 'turn/start')) return;
    if (event.type === 'turn/start') started = true;
    turn.push(event);
    if (event.type === 'turn/end') break;
  }
  return turn;
}

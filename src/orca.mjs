import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';

// GUI apps on macOS do not inherit the login shell PATH; add the usual CLI locations.
const searchPath = [process.env.PATH, '/usr/local/bin', '/opt/homebrew/bin', join(homedir(), '.local/bin')]
  .filter(Boolean).join(delimiter);

/** `cli` may be a function, read on every call. */
export function orcaCli(cli = 'orca', run = promisify(execFile)) {
  async function command(args) {
    let stdout;
    try {
      ({ stdout } = await run(typeof cli === 'function' ? cli() : cli, [...args, '--json'], {
        timeout: 15000, maxBuffer: 1024 * 1024, env: { ...process.env, PATH: searchPath },
      }));
    } catch (error) {
      if (!error.stdout) throw error;
      stdout = error.stdout;
    }
    const reply = JSON.parse(stdout);
    if (!reply.ok) throw new Error(reply.error?.message ?? `orca ${args.slice(0, 2).join(' ')} 失败`);
    return reply.result;
  }
  return {
    /** Queue text in an Orca chat; it wakes the chat's agent as a new turn. */
    async send(orcaSessionId, text) {
      const result = await command(['agent', 'send', `orca_session_id:${orcaSessionId}`, text, '--environment', 'local']);
      const requestId = result.receipt?.requestId ?? result.requestId;
      if (result.status !== 'accepted' || !requestId) throw new Error('Orca 未接收回调消息。');
      return requestId;
    },
    async bots() {
      return (await command(['bot', 'list'])).bots.map(({ name, specialty }) => ({ name, specialty }));
    },
    async registered(bot, name) {
      return (await command(['bot', 'tools', '--bot', bot])).own.some(tool => tool.name === name);
    },
    register(bot, name, line) { return command(['bot', 'tools', 'add', line, '--name', name, '--bot', bot]); },
    unregister(bot, name) { return command(['bot', 'tools', 'rm', name, '--bot', bot]); },
  };
}

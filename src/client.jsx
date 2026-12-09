import React, { useCallback, useEffect, useState } from 'react';
import { clientDescriptors, PACKAGE_NAME } from './protocol.mjs';

const PANEL_ID = 'orca-dsh-bridge';
const STATUS = { queued: '待发送', sent: '已送达 Orca', failed: '发送失败' };

const css = `
.odb{padding:24px;max-width:760px;overflow:auto;height:100%;box-sizing:border-box;font-size:13px}
.odb h2{font-size:18px;margin:8px 0 4px}.odb h3{font-size:14px;margin:20px 0 8px}
.odb p{color:var(--text-secondary,#888);margin:4px 0}
.odb code{font-size:12px;word-break:break-all}
.odb ul{list-style:none;padding:0;margin:0}
.odb li{display:flex;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid var(--border,#8883)}
.odb li span.grow{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.odb button{cursor:pointer}.odb .err{color:#d33}.odb .ok{color:#2a8}
.odb-icon{display:flex;align-items:center;justify-content:center;width:32px;height:32px;border:0;background:none;color:inherit;cursor:pointer}
`;

function Icon() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
    <circle cx="6" cy="12" r="3" /><circle cx="18" cy="12" r="3" /><path d="M9 12h6" />
  </svg>;
}

export function Settings({ remote, back }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(() => remote('snapshot').then(value => { setData(value); setError(''); }, e => setError(e.message)), [remote]);
  useEffect(() => {
    void refresh();
    const timer = setInterval(refresh, 5000);
    return () => clearInterval(timer);
  }, [refresh]);
  const act = async (request, question) => {
    if (question && !window.confirm(question)) return;
    setBusy(true);
    try { await remote('action', request); await refresh(); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  };
  return <main className="odb">
    <style>{css}</style>
    <button type="button" onClick={back}>← 返回对话</button>
    <h2>Orca ↔ DSH Bridge</h2>
    <p>Orca bot 通过 MCP 调用 DSH；跟随的会话在每轮结束、审批和提问时回调到发起的 Orca 对话。</p>
    {error && <p className="err" role="alert">{error}</p>}
    {!data && !error && <p role="status">正在读取…</p>}
    {data && <>
      <h3>注册到 Orca bot</h3>
      <p>本宿主：<code>{data.host}</code>。注册会执行 <code>orca bot tools add</code>，把下面的命令以 <code>{data.toolName}</code> 加为该 bot 的 MCP 工具；同一个 bot 可以同时注册多个宿主。</p>
      <p><code>{data.command}</code></p>
      {data.botsError && <p className="err">读取 Orca bot 失败：{data.botsError}</p>}
      <ul>{data.bots.map(bot => <li key={bot.name}>
        <span className="grow" title={bot.specialty}>{bot.name}</span>
        {bot.registered ? <>
          <span className="ok">已注册</span>
          <button type="button" disabled={busy} onClick={() => act({ type: 'unregister', bot: bot.name }, `从 ${bot.name} 移除 ${data.toolName}？`)}>移除</button>
        </> : <button type="button" disabled={busy} onClick={() => act({ type: 'register', bot: bot.name },
          `将 ${data.toolName} 注册为 ${bot.name} 的 MCP 工具？\n\n${data.command}`)}>注册</button>}
      </li>)}</ul>

      <h3>跟随中的会话</h3>
      {!data.follows.length && <p>暂无。Orca bot 调用 dsh_send 后自动跟随。</p>}
      <ul>{data.follows.map(f => <li key={f.sessionId}>
        <span className="grow"><code>{f.sessionId}</code> → Orca <code>{f.orcaSessionId}</code></span>
        <button type="button" disabled={busy} onClick={() => act({ type: 'unfollow', sessionId: f.sessionId })}>取消跟随</button>
      </li>)}</ul>

      <h3>最近回调</h3>
      {!data.outbox.length && <p>暂无。</p>}
      <ul>{[...data.outbox].reverse().map(entry => <li key={entry.key}>
        <span className="grow"><code>{entry.key}</code></span>
        <span className={entry.status === 'failed' ? 'err' : entry.status === 'sent' ? 'ok' : ''} title={entry.error}>{STATUS[entry.status] ?? entry.status}</span>
      </li>)}</ul>
    </>}
  </main>;
}

export const inject = ['slots', 'remote', 'layout'];

export function apply(ctx) {
  let mount;
  const remote = async (method, ...args) => {
    mount ||= ctx.remote.$mount({ package: PACKAGE_NAME, descriptors: clientDescriptors });
    try { await mount; } catch (error) { mount = undefined; throw error; }
    const result = await ctx.get('remote.orcaDshBridge')[method](...args);
    if (!result.ok) throw new Error(`${result.error?.code || '请求失败'}：${result.error?.message || '桥接服务未返回结果'}`);
    return result.value;
  };
  const face = () => ({
    remote,
    open: () => ctx.layout.selectPanel(PANEL_ID),
    back: () => ctx.layout.selectPanel(null),
  });
  ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action', id: PANEL_ID, order: 10, inject: face,
  }, ({ open }) => <button type="button" className="odb-icon" onClick={open} title="Orca ↔ DSH Bridge" aria-label="打开 Orca ↔ DSH Bridge">
    <style>{css}</style><Icon />
  </button>));
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, inject: face }, Settings));
}

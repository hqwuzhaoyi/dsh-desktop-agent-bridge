// The plugin's own row page on the DSH Plugins page: its Config form, then Orca registration and callback status.
// Components come from the host's @deepseek-ai/dsh-client-ui-primitives, as the official settings pages use them.
import React, { useCallback, useEffect, useState } from 'react';
import {
  Button, Modal, SettingsForm, SettingsFormModel, SettingsValueField, settingsTextField,
} from '@deepseek-ai/dsh-client-ui-primitives';
import { clientDescriptors, PACKAGE_NAME } from './protocol.mjs';

/** Row id from cordis.patch.yml; the Host serves this row's Config under the same namespace. */
export const ROW = 'orca-dsh-bridge';
export const ROW_KEY = `${PACKAGE_NAME}#${ROW}`;
const NS = 'orcaDshBridge';
const FIELDS = ['hostLabel', 'orcaCli', 'stateDirectory'];

export const zh = {
  summary: 'Orca bot 通过 MCP 调用 DSH；跟随的会话在每轮结束、审批和提问时回调到发起的 Orca 对话。',
  hostLabel: '宿主标识', hostLabelHint: '决定注册到 Orca bot 的工具名和回调前缀。留空取 DSH_HOME 目录名，如 mozi-desktop。改名后已注册的 bot 自动重新注册。',
  orcaCli: 'Orca CLI', orcaCliHint: '命令或绝对路径。会自动补上 /usr/local/bin、/opt/homebrew/bin、~/.local/bin。',
  stateDirectory: '状态目录', stateDirectoryHint: '跟随关系、回调队列和本机连接信息。两个宿主不能共用。',
  overridden: '已修改', reset: '恢复默认', invalid: '无效的值', save: '保存', saving: '保存中…', saveFailed: '保存失败',
  unavailable: '配置不可用', readOnly: '配置只读',
  bots: 'Orca bot', botsHint: '注册会执行 orca bot tools add，同一个 bot 可以同时注册多个宿主。工具名',
  register: '注册', unregister: '移除', registered: '已注册',
  confirmRegister: '注册到 {bot}', confirmUnregister: '从 {bot} 移除', confirmCommand: '将执行：', cancel: '取消', confirm: '确认',
  follows: '跟随中的会话', followsEmpty: '暂无。Orca bot 调用 dsh_send 后自动跟随。', unfollow: '取消跟随',
  outbox: '最近回调', outboxEmpty: '暂无。', queued: '待发送', sent: '已送达', failed: '发送失败',
  loading: '正在读取…', botsError: '读取 Orca bot 失败：',
};
export const en = {
  summary: 'Orca bots drive DSH over MCP; followed sessions call back to the Orca chat on turn end, approval and question.',
  hostLabel: 'Host label', hostLabelHint: 'Names the Orca bot tool and callback prefix. Empty uses the DSH_HOME folder name, such as mozi-desktop. Registered bots are re-registered after a rename.',
  orcaCli: 'Orca CLI', orcaCliHint: 'Command or absolute path. /usr/local/bin, /opt/homebrew/bin and ~/.local/bin are searched too.',
  stateDirectory: 'State directory', stateDirectoryHint: 'Follows, callback queue and local connection. Two hosts cannot share it.',
  overridden: 'Changed', reset: 'Reset to default', invalid: 'Invalid value', save: 'Save', saving: 'Saving…', saveFailed: 'Save failed',
  unavailable: 'Configuration unavailable', readOnly: 'Configuration is read-only',
  bots: 'Orca bots', botsHint: 'Registering runs orca bot tools add; one bot can hold several hosts. Tool',
  register: 'Register', unregister: 'Remove', registered: 'Registered',
  confirmRegister: 'Register with {bot}', confirmUnregister: 'Remove from {bot}', confirmCommand: 'Runs:', cancel: 'Cancel', confirm: 'Confirm',
  follows: 'Followed sessions', followsEmpty: 'None. A session is followed after an Orca bot calls dsh_send.', unfollow: 'Unfollow',
  outbox: 'Recent callbacks', outboxEmpty: 'None.', queued: 'Queued', sent: 'Delivered', failed: 'Failed',
  loading: 'Loading…', botsError: 'Could not read Orca bots: ',
};

const css = `
.odb{display:flex;flex-direction:column;gap:24px}
.odb section{display:flex;flex-direction:column;gap:8px}
.odb h4{margin:0;font-size:14px;font-weight:600}
.odb p{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.odb ul{list-style:none;margin:0;padding:0}
.odb li{display:flex;align-items:center;gap:8px;min-height:36px;border-bottom:1px solid var(--dsw-alias-separator-primary,#8883);font-size:13px}
.odb .grow{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.odb code{font-size:12px;overflow-wrap:anywhere}
.odb .muted{color:var(--dsw-alias-label-secondary)}
.odb .bad{color:var(--dsw-alias-label-danger,#d33)}
`;

const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, key) => values[key] ?? '');

/** Stages the row's Config until Save, like the official settings pages. */
export function createConfigForm(scope) {
  const form = new SettingsFormModel(scope, FIELDS.map(name => settingsTextField(name)));
  const store = form.bind(() => ({ ...form.shell(), ...Object.fromEntries(FIELDS.map(name => [name, form.field(name)])) }));
  return { inject: () => ({ hooks: { bridgeForm: store }, ...form.actions() }), dispose: () => form.dispose() };
}

export function Status({ remote, t }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const refresh = useCallback(() => remote('snapshot').then(value => { setData(value); setError(''); }, e => setError(e.message)), [remote]);
  useEffect(() => {
    void refresh();
    const timer = setInterval(refresh, 5000);
    return () => clearInterval(timer);
  }, [refresh]);
  const act = async request => {
    setConfirm(null);
    setBusy(true);
    try { await remote('action', request); await refresh(); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  };
  if (!data) return <p role="status" className={error ? 'bad' : ''}>{error || t('loading')}</p>;
  return <>
    {error && <p className="bad" role="alert">{error}</p>}
    <section>
      <h4>{t('bots')}</h4>
      <p>{t('botsHint')} <code>{data.toolName}</code></p>
      {data.botsError && <p className="bad">{t('botsError')}{data.botsError}</p>}
      <ul>{data.bots.map(bot => <li key={bot.name}>
        <span className="grow" title={bot.specialty}>{bot.name}</span>
        {bot.registered && <span className="muted">{t('registered')}</span>}
        <Button size="sm" variant="outline" disabled={busy}
          onClick={() => setConfirm({ type: bot.registered ? 'unregister' : 'register', bot: bot.name })}>
          {t(bot.registered ? 'unregister' : 'register')}
        </Button>
      </li>)}</ul>
    </section>
    <section>
      <h4>{t('follows')}</h4>
      {!data.follows.length && <p>{t('followsEmpty')}</p>}
      <ul>{data.follows.map(f => <li key={f.sessionId}>
        <span className="grow"><code>{f.sessionId}</code> → <code>{f.orcaSessionId}</code></span>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => act({ type: 'unfollow', sessionId: f.sessionId })}>{t('unfollow')}</Button>
      </li>)}</ul>
    </section>
    <section>
      <h4>{t('outbox')}</h4>
      {!data.outbox.length && <p>{t('outboxEmpty')}</p>}
      <ul>{[...data.outbox].reverse().map(entry => <li key={entry.key}>
        <span className="grow"><code>{entry.key}</code></span>
        <span className={entry.status === 'failed' ? 'bad' : 'muted'} title={entry.error}>{t(entry.status)}</span>
      </li>)}</ul>
    </section>
    <Modal open={confirm !== null} onClose={() => setConfirm(null)} closeLabel={t('cancel')}
      title={confirm ? fill(t(confirm.type === 'register' ? 'confirmRegister' : 'confirmUnregister'), { bot: confirm.bot }) : ''}
      footer={<>
        <Button variant="outline" onClick={() => setConfirm(null)}>{t('cancel')}</Button>
        <Button variant="primary" autoFocus onClick={() => act(confirm)}>{t('confirm')}</Button>
      </>}>
      {confirm && <p>{t('confirmCommand')} <code>{confirm.type === 'register'
        ? `orca bot tools add "${data.command}" --name ${data.toolName} --bot ${confirm.bot}`
        : `orca bot tools rm ${data.toolName} --bot ${confirm.bot}`}</code></p>}
    </Modal>
  </>;
}

export function RowPage(props) {
  const { t } = props;
  const state = props.useBridgeForm(value => value);
  if (props.view === 'summary') return t('summary');
  const disabled = !state.writable || state.saving;
  const labels = { unavailable: t('unavailable'), readOnly: t('readOnly'), saveFailed: t('saveFailed'), save: t('save'), saving: t('saving') };
  return <div className="odb">
    <style>{css}</style>
    <SettingsForm labels={labels} state={state} onSave={props.save} onDiscard={props.discard}>
      {FIELDS.map(name => <SettingsValueField key={name} id={`plugin-config-orca-dsh-bridge-${name}`}
        label={t(name)} hint={t(`${name}Hint`)} overriddenLabel={t('overridden')} resetLabel={t('reset')}
        invalidLabel={t('invalid')} disabled={disabled} {...state[name]}
        onEdit={text => props.edit(name, text)} onReset={() => props.resetField(name)} />)}
    </SettingsForm>
    <Status remote={props.remote} t={t} />
  </div>;
}

export const inject = ['slots', 'remote', 'locale', 'configForms'];

export function apply(ctx) {
  let mount;
  const remote = async (method, ...args) => {
    mount ||= ctx.remote.$mount({ package: PACKAGE_NAME, descriptors: clientDescriptors });
    try { await mount; } catch (error) { mount = undefined; throw error; }
    const result = await ctx.get('remote.orcaDshBridge')[method](...args);
    if (!result.ok) throw new Error(`${result.error?.code || 'ERROR'}: ${result.error?.message || ''}`);
    return result.value;
  };
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'orca-dsh-bridge: dictionaries');
  const form = createConfigForm(ctx.configForms.get(ROW));
  ctx.effect(() => () => form.dispose(), 'orca-dsh-bridge: config form');
  ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
    name: 'plugins.row.config', key: ROW_KEY, locale: NS, inject: () => ({ ...form.inject(), remote }),
  }, RowPage));
}

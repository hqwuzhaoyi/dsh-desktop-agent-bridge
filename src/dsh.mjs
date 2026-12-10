import { randomUUID } from 'node:crypto';

// Everything that touches DSH host internals lives here; incompatible hosts fail loudly.
function fail(message, code = 'HOST_INCOMPATIBLE') {
  throw Object.assign(new Error(message), { code });
}

function text(content) {
  return content?.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? '';
}

export function createDsh(ctx) {
  const peer = ctx.connection.createPeer({ principal: { kind: 'owner' }, interactions: 'none' });
  let disposed = false;
  let stream;

  const invoke = (namespace, method, args) => {
    if (disposed) fail('Bridge is disposed.', 'HOST_DISPOSED');
    return ctx.typertGateway.invoke({ namespace, method, args, peer });
  };

  async function first(namespace, method, args) {
    const abort = new AbortController();
    let iterator;
    try {
      const frames = await ctx.typertGateway.stream({ namespace, method, args, peer, signal: abort.signal });
      iterator = frames[Symbol.asyncIterator]();
      const result = await iterator.next();
      if (result.done) fail(`${namespace}.${method} returned no baseline.`);
      return result.value;
    } finally {
      abort.abort();
      await iterator?.return?.();
    }
  }

  async function agentFor(sessionId) {
    const found = await ctx.sessionController.resolveAgent(sessionId);
    if ('error' in found) throw found.error;
    return found.agent;
  }

  function sessionQuery() {
    const query = ctx.get?.('sessionQuery');
    if (!query?.listSessions) fail('This host does not expose the session directory.');
    return query;
  }

  async function catalog() {
    const [workspaceFrame, modelCatalog, presetCatalog] = await Promise.all([
      first('workspace', 'follow', {}),
      invoke('session', 'modelCatalog', {}),
      invoke('agentPresets', 'list', {}),
    ]);
    if (workspaceFrame.type !== 'baseline') fail('workspace.follow returned an incompatible baseline.');
    return {
      workspaces: workspaceFrame.value.items.map(({ workspaceId, path, title }) => ({ workspaceId, path, title })),
      presets: presetCatalog.presets.filter(preset => !preset.broken).map(preset => ({
        id: preset.id, label: preset.name ?? preset.id, default: preset.isDefault === true,
      })),
      models: modelCatalog.groups.flatMap(group => group.models.map(model => ({
        provider: group.id, model: model.id,
        reasoningEfforts: model.reasoning?.efforts.map(effort => effort.id) ?? [],
        default: group.id === modelCatalog.default?.provider && model.id === modelCatalog.default?.model,
      }))),
    };
  }

  async function titles(query, ids) {
    if (!query.readTitleSnapshots || !ids.length) return new Map();
    const results = await query.readTitleSnapshots(ids);
    return new Map(results.flatMap(result => result.status === 'fulfilled' && result.value.title
      ? [[result.value.session.id, result.value.title]] : []));
  }

  /** Best-effort calls into the desktop's own session API; empty when this host lacks them. */
  async function optional(method, request, empty) {
    try { return await invoke('session', method, { request }); } catch { return empty; }
  }

  /** Sessions ordered by latest activity, with the desktop's list metadata when it has it. */
  async function listSessions({ cwd, query: search, includeBlank = false, after, limit = 50 }) {
    const query = sessionQuery();
    const [records, summaries, hits] = await Promise.all([
      query.listSessions(),
      optional('list', {}, { items: [] }),
      search ? optional('search', { query: search }, { items: [] }) : { items: [] },
    ]);
    const summary = new Map(summaries.items.map(item => [item.sessionId, item]));
    const snippets = new Map(hits.items.map(({ sessionId, snippet }) => [sessionId, snippet]));
    let rows = records.map(({ header, live }) => {
      const item = summary.get(header.id);
      return {
        sessionId: header.id, cwd: header.cwd, parentSession: header.parentSession, origin: header.origin,
        depth: header.delegationDepth ?? 0, preset: header.agentPreset, forked: header.isSeeded,
        createdAt: header.createdAt, updatedAt: item?.updatedAt ?? header.createdAt,
        lastPromptAt: item?.projections?.values?.sessionListMetadata?.lastPromptAt ?? undefined,
        running: item?.running ?? false, blank: item?.blank, live,
      };
    }).filter(row => (!cwd || row.cwd === cwd) && (includeBlank || row.blank !== true) &&
      (!after || row.updatedAt < after.updatedAt ||
        (row.updatedAt === after.updatedAt && row.sessionId.localeCompare(after.sessionId) > 0)))
      .sort((a, b) => b.updatedAt - a.updatedAt || a.sessionId.localeCompare(b.sessionId));
    let named;
    if (search) {
      const needle = search.toLowerCase();
      named = await titles(query, rows.map(row => row.sessionId));
      rows = rows.filter(row => named.get(row.sessionId)?.toLowerCase().includes(needle) || snippets.has(row.sessionId));
    } else {
      named = await titles(query, rows.slice(0, limit).map(row => row.sessionId));
    }
    const sessions = rows.slice(0, limit).map(row => ({
      ...row, title: named.get(row.sessionId),
      ...(snippets.has(row.sessionId) ? { snippet: snippets.get(row.sessionId) } : {}),
    }));
    const last = sessions.at(-1);
    return { sessions, next: rows.length > limit ? { updatedAt: last.updatedAt, sessionId: last.sessionId } : null };
  }

  const clip = (value, max = 4000) => typeof value === 'string' && value.length > max
    ? `${value.slice(0, max)}…（截断，原长 ${value.length}）` : value;
  /** JSON-safe copy with long strings clipped, so one tool output cannot flood the caller. */
  const compact = value => JSON.parse(JSON.stringify(value, (_, v) => clip(v)));

  /** Events inside one session by content, type or seq range. */
  async function findEvents({ sessionId, query: search, types, fromSeq, toSeq, limit = 30 }) {
    const query = sessionQuery();
    const filters = [
      ...(types ? [{ kind: 'type', values: types }] : []),
      ...(fromSeq !== undefined || toSeq !== undefined ? [{ kind: 'seq', ...(fromSeq === undefined ? {} : { from: fromSeq }), ...(toSeq === undefined ? {} : { to: toSeq }) }] : []),
    ];
    let items;
    if (search && query.searchEvents) {
      try {
        items = (await query.searchEvents({ sessionId, query: search, filters, limit })).items
          .map(({ seq, type, time, snippet }) => ({ seq, type, time, snippet }));
      } catch (error) {
        if (error?.code !== 'SESSION_QUERY_SEARCH_DISABLED') throw error;
      }
    }
    if (!items) {
      if (!query.filterEvents) fail('This host cannot filter session events.');
      const documents = await query.filterEvents(sessionId, [...filters, ...(search ? [{ kind: 'text', text: search }] : [])]);
      items = documents.slice(-limit).reverse().map(({ seq, type, time, text }) => ({ seq, type, time, snippet: clip(text, 240) }));
    }
    return { sessionId, events: items };
  }

  async function readEvent({ sessionId, seq, before = 2, after = 2 }) {
    const query = sessionQuery();
    if (!query.readEvent) fail('This host cannot read single events.');
    const window = await query.readEvent({ sessionId, seq, before, after });
    return compact({ sessionId, target: window.target, events: window.events, startSeq: window.startSeq, endSeq: window.endSeq });
  }

  async function traceSession(sessionId) {
    const query = sessionQuery();
    if (!query.traceSession) fail('This host cannot trace sessions.');
    const trace = await query.traceSession(sessionId);
    const ids = [trace.target, ...trace.ancestors].map(record => record.header.id);
    const walk = nodes => nodes.flatMap(node => [node.session.header.id, ...walk(node.descendants)]);
    const named = await titles(query, [...ids, ...walk(trace.descendants)]);
    const brief = ({ header }) => ({
      sessionId: header.id, title: named.get(header.id), cwd: header.cwd, origin: header.origin,
      depth: header.delegationDepth ?? 0, createdAt: header.createdAt,
    });
    const tree = nodes => nodes.map(node => ({ ...brief(node.session), children: tree(node.descendants) }));
    return {
      session: brief(trace.target), ancestors: trace.ancestors.map(brief), children: tree(trace.descendants),
      complete: trace.complete,
    };
  }

  /** Visible conversation text plus native questions and answers, newest page first. */
  async function readSession({ sessionId, throughSeq, beforeSeq, limit = 50 }) {
    const query = sessionQuery();
    const record = (await query.listSessions()).find(row => row.header.id === sessionId);
    if (!record) fail('Session not found.', 'SESSION_NOT_FOUND');
    const address = record.header.origin === 'subagent'
      ? { kind: 'subagent', parentSessionId: record.header.parentSession, childSessionId: sessionId, mode: 'unknown' }
      : { kind: 'session', sessionId };
    const page = await invoke('session', 'events', { request: {
      address, maxMessages: limit,
      ...(throughSeq === undefined ? {} : { throughSeq }), ...(beforeSeq === undefined ? {} : { beforeSeq }),
    } });
    const messages = [];
    const questionCalls = new Set();
    let fullLog;
    for (const { event } of page.records) {
      const { data } = event;
      if (event.type === 'tool/call' && data.name === 'ask_user_question') {
        questionCalls.add(`${data.turn}/${data.step}/${data.callId}`);
        try {
          const { questions } = JSON.parse(data.arguments);
          if (Array.isArray(questions)) messages.push({ seq: event.seq, role: 'assistant', questions });
        } catch { /* Malformed arguments are not a native question. */ }
        continue;
      }
      if (event.type === 'tool/result' && !data.message?.isError) {
        const body = data.message?.content?.find(block => block.type === 'text')?.text;
        if (!body?.includes('"answers"')) continue;
        let answers;
        try { ({ answers } = JSON.parse(body)); } catch { continue; }
        if (!Array.isArray(answers)) continue;
        const callId = data.message.toolCallId;
        if (!questionCalls.has(`${data.turn}/${data.step}/${callId}`)) {
          // The question and its answer can fall on different pages.
          fullLog ??= (await query.readSession(sessionId)).events;
          if (!fullLog.some(e => e.seq < event.seq && e.type === 'tool/call' && e.data.name === 'ask_user_question' &&
            e.data.turn === data.turn && e.data.step === data.step && e.data.callId === callId)) continue;
        }
        messages.push({ seq: event.seq, role: 'user', answers });
        continue;
      }
      if ((event.type !== 'user/message' && event.type !== 'assistant/message') || event.surfaceOp !== 'append') continue;
      const assistant = event.type === 'assistant/message';
      const body = text(assistant ? data.message?.content : data.content);
      if (body) messages.push({ seq: event.seq, role: assistant ? 'assistant' : 'user', text: body });
    }
    const oldest = page.records[0]?.event.seq;
    if (page.hasMore && (!Number.isSafeInteger(oldest) || oldest < 1 || oldest >= (beforeSeq ?? Infinity))) {
      fail('Session history pagination made no progress.');
    }
    return { sessionId, messages, throughSeq: page.cursor, nextBeforeSeq: page.hasMore ? oldest : null };
  }

  async function createSession({ workspaceId, preset, selection, title }) {
    const available = await catalog();
    if (!available.workspaces.some(w => w.workspaceId === workspaceId)) fail('Unknown DSH workspace.', 'INVALID_WORKSPACE');
    const presetId = preset || available.presets.find(p => p.default)?.id;
    if (!available.presets.some(p => p.id === presetId)) fail('Unknown DSH preset.', 'INVALID_PRESET');
    const created = await invoke('session', 'create', { request: { workspaceId, agentPreset: presetId } });
    const agent = await agentFor(created.sessionId);
    // Approvals must be asked so they can reach Orca.
    ctx.permissionPresets.set(agent.session, 'workspace-write');
    if (selection) {
      if (!available.models.some(m => m.provider === selection.provider && m.model === selection.model)) {
        fail('Unknown DSH model.', 'INVALID_MODEL');
      }
      const resolved = await ctx.llm.resolveCallConfig(selection);
      const next = { provider: resolved.provider, model: resolved.model,
        ...(resolved.reasoningEffort === undefined ? {} : { reasoningEffort: resolved.reasoningEffort }) };
      if (typeof agent.model?.select === 'function') agent.model.select(next);
      else ctx.sessionController.agents.selectForNextRequest(agent, next);
    }
    if (title) await invoke('session', 'rename', { request: { sessionId: created.sessionId, title } });
    await ctx.sessions.flush(agent.session);
    return created.sessionId;
  }

  /** Idempotent by messageId: a replay returns without sending again. */
  async function prompt(sessionId, { text: body, mode = 'queue', messageId }) {
    const agent = await agentFor(sessionId);
    const { events } = await sessionQuery().readSession(sessionId);
    const pending = [...agent.inbox.nextTurn, ...agent.inbox.nextStep];
    const seen = [...pending, ...events.flatMap(e => e.type === 'agent/inbox/spliced' ? e.data.inserted
      : e.type === 'user/message' ? [e.data] : [])];
    if (seen.some(message => message.id === messageId || message.source?.rpcId === messageId)) return;
    const message = Object.freeze({
      id: messageId, role: 'user',
      content: Object.freeze([Object.freeze({ type: 'text', text: body })]),
      source: Object.freeze({ kind: 'orca-dsh-bridge', principal: 'orca', rpcId: messageId }),
    });
    if (mode === 'steer') agent.steer(message);
    else agent.followup(message);
    await ctx.sessions.flush(agent.session);
  }

  async function cancel(sessionId) {
    (await agentFor(sessionId)).cancel({ kind: 'user' });
  }

  function running(sessionId) {
    const agent = ctx.agents.get(sessionId);
    return agent?.status === 'running' || (agent?.inbox.nextTurn.length ?? 0) + (agent?.inbox.nextStep.length ?? 0) > 0;
  }

  /**
   * Native approval and question requests. `decide(item)` returns:
   *   'hold'  keep it for Orca to answer via respond();
   *   'allow' answer allowed-once now;
   *   'pass'  leave it to the desktop.
   */
  async function watchInteractions(decide, onHeld) {
    if (typeof ctx.typertGateway.wireStream?.open !== 'function' || typeof ctx.typertGateway.dispatchRpc !== 'function') {
      fail('This DSH version lacks the native interaction stream.');
    }
    const state = stream = {
      peer: ctx.connection.createPeer({ principal: { kind: 'owner' }, interactions: 'answer' }),
      abort: new AbortController(), pending: new Map(), byNative: new Map(),
    };
    const submit = (eventId, outcome) => ctx.typertGateway.dispatchRpc('$events/result', {
      args: { clientId: state.clientId, eventId, outcome },
    }, state.abort.signal, state.peer);
    state.submit = submit;
    // shortcut: DSH 0.2.x native wire transport; fail closed if its reserved endpoints change.
    const frames = await ctx.typertGateway.wireStream.open('$events', { args: {} }, undefined, state.peer, state.abort.signal);
    state.iterator = frames[Symbol.asyncIterator]();
    const deadline = setTimeout(() => state.abort.abort(), 5000);
    const ready = await state.iterator.next().finally(() => clearTimeout(deadline));
    if (state.abort.signal.aborted || ready.done || ready.value?.type !== 'ready' || !ready.value.clientId) fail('The native interaction stream returned no ready frame.');
    state.clientId = ready.value.clientId;
    state.loop = (async () => {
      try {
        for (;;) {
          const { done, value: frame } = await state.iterator.next();
          if (done || state.abort.signal.aborted) break;
          if (frame.type === 'cancel') {
            state.pending.delete(state.byNative.get(frame.eventId));
            state.byNative.delete(frame.eventId);
            continue;
          }
          if (frame.type !== 'waterfall') continue;
          const kind = frame.event === 'approval/request' ? 'approval' : frame.event === 'user-questions/request' ? 'question' : null;
          const sessionId = ctx.agents.get(frame.agentId)?.session.id;
          const request = frame.request ?? {};
          const item = {
            id: randomUUID(), nativeId: frame.eventId, kind, sessionId,
            ...(kind === 'approval'
              ? { toolName: request.toolName, callId: request.callId, reason: request.reason }
              : { questions: structuredClone(request.questions ?? []) }),
          };
          const verdict = kind && sessionId ? decide(item) : 'pass';
          if (verdict === 'allow') await submit(frame.eventId, { kind: 'result', value: 'allowed-once' });
          else if (verdict === 'hold' && !state.byNative.has(frame.eventId)) {
            state.pending.set(item.id, item);
            state.byNative.set(frame.eventId, item.id);
            onHeld(item);
          } else if (verdict === 'pass') await submit(frame.eventId, { kind: 'next' });
        }
      } catch (error) {
        if (!state.abort.signal.aborted) ctx.logger?.warn?.(`orca-dsh-bridge interaction stream: ${error.message}`);
      } finally {
        state.pending.clear();
        state.byNative.clear();
      }
    })();
  }

  function pending(sessionId) {
    return [...(stream?.pending.values() ?? [])].filter(item => item.sessionId === sessionId)
      .map(({ nativeId, ...item }) => structuredClone(item));
  }

  async function respond(sessionId, interactionId, value) {
    const item = stream?.pending.get(interactionId);
    if (!item || item.sessionId !== sessionId) fail('This interaction is no longer pending.', 'INTERACTION_NOT_PENDING');
    stream.pending.delete(interactionId);
    stream.byNative.delete(item.nativeId);
    const result = await stream.submit(item.nativeId, { kind: 'result', value });
    if (result?.ok !== true) fail('DSH did not accept the answer.', 'INTERACTION_SUBMISSION_FAILED');
    return item;
  }

  async function dispose() {
    if (disposed) return;
    disposed = true;
    if (stream) {
      stream.abort.abort();
      await stream.iterator?.return?.();
      await stream.peer.dispose();
    }
    await peer.dispose();
  }

  return { catalog, listSessions, findEvents, readEvent, traceSession, readSession, createSession, prompt, cancel, running, watchInteractions, pending, respond, dispose };
}

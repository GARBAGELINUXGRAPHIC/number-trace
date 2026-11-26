import { executable } from './desktop.mjs';
import { connect } from './rpc.mjs';
import { challenge } from './challenge.mjs';
import { score } from './scorer.mjs';

const textItems = new Set(['userMessage', 'agentMessage', 'reasoning', 'hookPrompt', 'contextCompaction']);

export async function oneTurn(client, threadId, prompt, timeout = 90000) {
  // Notifications can race the turn/start reply. Keep events keyed by turn so older
  // messages or unrelated turns cannot supply the number sequence.
  const turns = new Map();
  let active, resolve, reject;
  const done = new Promise((yes, no) => { resolve = yes; reject = no; });
  done.catch(() => {});
  function settle() {
    const data = turns.get(active);
    if (!data) return;
    if (data.error) reject(new Error(data.error));
    else if (data.complete) {
      const text = data.final ?? data.plain;
      if (text?.trim()) resolve(text);
      else reject(new Error('Completed fork turn had no final text reply'));
    }
  }
  function onMessage({ method, params: p }) {
    if (p?.threadId !== threadId) return;
    const id = p.turnId || p.turn?.id;
    if (!id || (active && active !== id)) return;
    const data = turns.get(id) || {};
    turns.set(id, data);
    const item = p.item;
    if (method === 'item/started' && !textItems.has(item?.type)) {
      data.error = 'Fork attempted a non-text action: ' + item?.type;
    }
    if (method === 'item/completed' && item?.type === 'agentMessage') {
      if (item.phase === 'final_answer' || item.phase === 'final') data.final = item.text;
      else if (!item.phase) data.plain = item.text;
    }
    if (method === 'turn/completed') {
      data.complete = p.turn.status === 'completed';
      if (!data.complete) data.error = p.turn.error?.message || 'Fork turn ' + p.turn.status;
      for (const msg of p.turn.items || []) {
        if (msg.type === 'agentMessage' && msg.phase === 'final_answer') data.final = msg.text;
      }
    }
    if (method === 'error' && !p.willRetry) data.error = p.error?.message || 'Codex inference failed';
    settle();
  }
  const timer = setTimeout(() => reject(new Error('Timed out waiting for the single fork reply')), timeout);
  client.on('notification', onMessage);
  client.on('disconnect', reject);
  try {
    const { turn } = await client.request('turn/start', { threadId, input: [{ type: 'text', text: prompt }] });
    if (!turn?.id) throw new Error('turn/start returned no turn ID');
    active = turn.id;
    settle();
    return await done;
  } finally {
    clearTimeout(timer);
    client.off('notification', onMessage);
    client.off('disconnect', reject);
  }
}

export async function probe(sourceId, hookModel, config, env, open = connect) {
  const client = await open(executable(config, env), { ...env, NUMBER_TRACE_CHILD: '1', MODELTRACE_PROBE_PROCESS: '1' });
  try {
    const { thread } = await client.request('thread/read', { threadId: sourceId, includeTurns: false });
    if (thread?.id !== sourceId) throw new Error('Desktop returned a different source thread');
    const model = hookModel || thread.model;
    if (!model || !thread.modelProvider) throw new Error('Source model or provider missing from Desktop metadata and hook');
    const params = {
      threadId: sourceId, ephemeral: true, excludeTurns: true, model, modelProvider: thread.modelProvider,
      cwd: thread.cwd, sandbox: 'read-only', approvalPolicy: 'never',
      ...(thread.reasoningEffort ? { config: { model_reasoning_effort: thread.reasoningEffort } } : {}),
    };
    const fork = await client.request('thread/fork', params);
    const child = fork.thread;
    if (!child?.id || child.id === sourceId || child.forkedFromId !== sourceId || child.ephemeral !== true) {
      throw new Error('Codex did not return an ephemeral child of the requested thread');
    }
    if (fork.model !== model || fork.modelProvider !== thread.modelProvider) throw new Error('Fork model or provider differs from source');
    const sample = challenge(config.language);
    const reply = await oneTurn(client, child.id, sample.text);
    return await score(reply, sample.expectedCount);
  } finally {
    await client.close();
  }
}

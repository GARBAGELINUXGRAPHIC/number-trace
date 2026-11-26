// Runs only when explicitly selected. The provider and conversation are entirely local fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { connect } from '../marketplace/plugins/number-trace/src/rpc.mjs';
import { executable } from '../marketplace/plugins/number-trace/src/desktop.mjs';
import { openState } from '../marketplace/plugins/number-trace/src/state.mjs';

const marketplace = fileURLToPath(new URL('../marketplace', import.meta.url));
const sample = JSON.parse(readFileSync(new URL('./fixtures/luna.json', import.meta.url))).replies[0].text;

function respond(res, item) {
  const id = randomUUID();
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  function emit(type, fields) { res.write('data: ' + JSON.stringify({ type, ...fields }) + '\n\n'); }
  emit('response.created', { response: { id, status: 'in_progress' } });
  emit('response.output_item.added', { output_index: 0, item });
  emit('response.output_item.done', { output_index: 0, item });
  emit('response.completed', { response: { id, status: 'completed', output: [item],
    usage: { input_tokens: 50, output_tokens: 10, total_tokens: 60 } } });
  res.end();
}
function answer(text) {
  return { type: 'message', id: randomUUID(), role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text }] };
}

test('installed Desktop hooks fork during a live paginated parent turn and score one fixture reply', { timeout: 150000 }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'number trace native '));
  const work = path.join(root, 'work'), home = path.join(root, 'codex');
  mkdirSync(work);
  mkdirSync(home);
  const seed = 'synthetic parent ' + randomUUID();
  const probes = [];
  const probedAt = [];
  const parentInputs = [];
  const server = createServer(async (req, res) => {
    if (!req.url.endsWith('/responses')) { res.writeHead(404).end(); return; }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    const history = JSON.stringify(body.input);
    if (history.includes('integers from 1 to 355')) {
      probes.push(history);
      probedAt.push(parentInputs.length);
      respond(res, answer(sample));
    } else {
      parentInputs.push(history);
      if (parentInputs.length <= 16) {
        respond(res, { type: 'function_call', id: randomUUID(), call_id: randomUUID(), name: 'exec_command',
          arguments: JSON.stringify({ cmd: 'echo number-trace-fixture', yield_time_ms: 10, login: false }) });
      } else respond(res, answer('Synthetic parent complete.'));
    }
  });
  let parent;
  try {
    await new Promise((ok, no) => { server.once('error', no); server.listen(0, '127.0.0.1', ok); });
    const configPath = path.join(home, 'config.toml');
    writeFileSync(configPath, [
      'model = "gpt-5.4"', 'model_provider = "fixture"', '[model_providers.fixture]',
      'name = "local fixture"', 'wire_api = "responses"',
      'base_url = "http://127.0.0.1:' + server.address().port + '/v1"',
      'supports_websockets = false', 'request_max_retries = 0', 'stream_max_retries = 0',
      '[projects.' + JSON.stringify(work) + ']', 'trust_level = "trusted"', '',
    ].join('\n'));
    const env = { ...process.env, CODEX_HOME: home, HOME: root, USERPROFILE: root, NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' };
    for (const key of ['OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_SESSION_ID', 'CODEX_THREAD_ID',
      'CODEX_INTERNAL_ORIGINATOR_OVERRIDE', 'CODEX_APP_TOOLS_PIPE_PATH', 'NUMBER_TRACE_CHILD']) delete env[key];
    const binary = executable({}, env);
    for (const args of [['marketplace', 'add', marketplace], ['add', 'number-trace@number-trace-local']]) {
      execFileSync(binary, ['plugin', ...args, '--json'], { env, cwd: work, stdio: ['ignore', 'pipe', 'pipe'], timeout: 25000 });
    }
    parent = await connect(binary, env);
    const list = await parent.request('hooks/list', { cwds: [work] });
    const hooks = list.data.flatMap(row => row.hooks).filter(h => h.pluginId === 'number-trace@number-trace-local');
    assert.equal(hooks.length, 1, JSON.stringify(list));
    // Use the same config API as the hook review screen, scoped to this temporary home.
    const reviewed = Object.fromEntries(hooks.map(h => [h.key, { trusted_hash: h.currentHash }]));
    await parent.request('config/batchWrite', { edits: [{ keyPath: 'hooks.state', value: reviewed, mergeStrategy: 'upsert' }], reloadUserConfig: true });
    const state = path.join(home, 'number-trace');
    mkdirSync(state, { recursive: true });
    const { thread } = await parent.request('thread/start', { cwd: work, approvalPolicy: 'never', sandbox: 'read-only', historyMode: 'paginated' });
    const activeList = await parent.request('hooks/list', { threadId: thread.id });
    const enabled = activeList.data.flatMap(row => row.hooks).filter(h => h.pluginId === 'number-trace@number-trace-local');
    assert.equal(enabled.filter(h => h.enabled && h.trustStatus === 'trusted').length, 1, JSON.stringify(activeList));
    const hookEvents = [];
    parent.on('notification', m => { if (m.method.toLowerCase().includes('hook')) hookEvents.push(m); });
    const done = new Promise((resolve, reject) => {
      parent.once('disconnect', reject);
      parent.on('notification', m => {
        if (m.method === 'turn/completed' && m.params.threadId === thread.id) resolve(m.params.turn);
      });
    });
    await parent.request('turn/start', { threadId: thread.id, input: [{ type: 'text', text: seed }] });
    const turn = await done;
    assert.equal(turn.status, 'completed', JSON.stringify(turn.error));
    const db = openState(state);
    try {
      const results = db.prepare('SELECT calls, result FROM checks WHERE thread = ?').all(thread.id);
      assert.equal(results.length, 1, 'Missing checkpoint: ' + JSON.stringify({ threads: db.prepare('SELECT * FROM threads').all(), hookEvents }).slice(-5000));
      assert.equal(results[0].calls, 16);
      const result = JSON.parse(results[0].result);
      assert.equal(result.status, 'downgrade', JSON.stringify(result));
    } finally { db.close(); }
    assert.equal(parentInputs.length, 17);
    assert.deepEqual(probedAt, [16]);
    assert.equal(probes.length, 1);
    assert.ok(probes[0].includes(seed), 'fork includes active parent conversation');
    assert.ok(probes[0].includes('function_call_output'), 'fork includes earlier tool output from the active turn');
    assert.ok(parentInputs[16].includes('downgrade'), 'result reaches the parent before its next response');
  } finally {
    if (parent) await parent.close();
    server.closeAllConnections();
    server.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

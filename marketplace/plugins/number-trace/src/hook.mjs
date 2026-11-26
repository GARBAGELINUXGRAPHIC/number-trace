import { readFileSync } from 'node:fs';
import { stateDirectory, readConfig, decide } from './config.mjs';
import { openState, countCall, finish } from './state.mjs';
import { probe } from './probe.mjs';

function report(message) {
  return { systemMessage: message, hookSpecificOutput: {
    hookEventName: 'PreToolUse', additionalContext: 'Report this check result to the user: ' + message,
  } };
}

export async function handle(event, env = process.env, run = probe) {
  if (env.NUMBER_TRACE_CHILD === '1') {
    if (event.hook_event_name === 'PreToolUse') return { hookSpecificOutput: {
      hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Number Trace forks answer the number prompt directly.',
    } };
    return {};
  }
  if (event.hook_event_name !== 'PreToolUse' || event.agent_id) return {};
  const thread = event.thread_id || event.session_id;
  if (!thread) throw new Error('PreToolUse did not include a conversation ID');
  const directory = stateDirectory(env);
  const config = readConfig(directory);
  const db = openState(directory);
  try {
    const calls = countCall(db, thread, event.tool_use_id || event.tool_call_id, config.interval);
    if (calls === null) return {};
    let result, summary;
    try {
      const sample = await run(thread, event.model, config, env);
      const decision = decide(sample, config.rules);
      result = { ...sample, ...decision };
      const rules = decision.matched.map(rule => {
        const names = rule.models.join(' + ');
        if (rule.type === 'topModel') return 'top model in [' + names + ']';
        return names + (rule.type === 'probabilityAbove' ? ' > ' : ' < ') + rule.percent + '%';
      });
      summary = decision.status + ' | Luna ' + (decision.luna * 100).toFixed(2) + '% | top ' + sample.top
        + ' | ' + sample.tier + (rules.length ? ' | matched ' + rules.join(', ') : '');
    } catch (error) {
      result = { status: 'failed', reason: error.message };
      summary = 'failed | ' + error.message;
    }
    finish(db, thread, calls, result);
    return report('Number Trace · tool call ' + calls + ' · ' + summary);
  } finally { db.close(); }
}

export async function main() {
  try {
    const event = JSON.parse(readFileSync(0, 'utf8'));
    process.stdout.write(JSON.stringify(await handle(event)) + '\n');
  } catch (error) {
    process.stdout.write(JSON.stringify({ systemMessage: 'Number Trace error: ' + error.message }) + '\n');
  }
}

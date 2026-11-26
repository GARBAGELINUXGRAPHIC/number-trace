import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { modelIds } from './scorer.mjs';

export const defaults = {
  interval: 16, language: 'en',
  rules: [{ type: 'probabilityAbove', models: ['luna'], percent: 25 }],
};

export function stateDirectory(env) {
  return path.join(env.CODEX_HOME || path.join(homedir(), '.codex'), 'number-trace');
}

function resolveModels(rule) {
  if (!Array.isArray(rule.models) || !rule.models.length) throw new Error('A rule needs at least one model');
  const ids = new Set();
  for (const name of rule.models) {
    if (name === 'luna') {
      for (const id of modelIds.filter(id => id.endsWith('-luna'))) ids.add(id);
    } else if (modelIds.includes(name)) ids.add(name);
    else throw new Error(`Unknown model selector: ${name}`);
  }
  return Array.from(ids);
}

export function validate(settings) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('Expected a JSON configuration object');
  for (const key of Object.keys(settings)) {
    if (!['interval', 'language', 'rules', 'codexPath'].includes(key)) throw new Error('Unknown setting: ' + key);
  }
  const config = { ...defaults, ...settings };
  if (!Number.isSafeInteger(config.interval) || config.interval < 1) throw new Error('interval must be a positive integer');
  if (!['zh', 'en'].includes(config.language)) throw new Error('language must be en or zh');
  if (config.codexPath !== undefined && (typeof config.codexPath !== 'string' || !path.isAbsolute(config.codexPath))) {
    throw new Error('codexPath must be an absolute path to the native Desktop Codex executable');
  }
  if (!Array.isArray(config.rules) || !config.rules.length) throw new Error('rules must be a nonempty array');
  for (const rule of config.rules) {
    if (!['probabilityAbove', 'probabilityBelow', 'topModel'].includes(rule?.type)) throw new Error('Unknown rule type');
    if (rule.type !== 'topModel' && !(Number.isFinite(rule.percent) && rule.percent >= 0 && rule.percent <= 100)) {
      throw new Error('percent must be a number from 0 to 100');
    }
    resolveModels(rule);
  }
  return config;
}

export function readConfig(directory) {
  try {
    return validate(JSON.parse(readFileSync(path.join(directory, 'config.json'), 'utf8')));
  } catch (error) {
    if (error.code === 'ENOENT') return validate({});
    throw error;
  }
}

export function decide(result, rules) {
  const matched = [];
  for (const rule of rules) {
    const ids = resolveModels(rule);
    const probability = ids.reduce((sum, id) => sum + result.probabilities[id], 0);
    const fired = rule.type === 'topModel' ? ids.includes(result.top)
      : rule.type === 'probabilityAbove' ? probability > rule.percent / 100 : probability < rule.percent / 100;
    if (fired) matched.push(rule);
  }
  const luna = resolveModels({ models: ['luna'] }).reduce((sum, id) => sum + result.probabilities[id], 0);
  return { status: matched.length ? 'downgrade' : 'normal', luna, matched };
}

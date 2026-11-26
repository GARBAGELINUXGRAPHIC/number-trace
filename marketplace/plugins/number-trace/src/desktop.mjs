import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

function windowsStoreLocation(env) {
  if (!env.SystemRoot) return '';
  const powershell = path.win32.join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    return execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command',
      '(Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1).InstallLocation'], {
      env, encoding: 'utf8', windowsHide: true, timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch { return ''; }
}

// Hooks can inherit a different PATH from the app that created the conversation.
export function executable(config, env = process.env, platform = process.platform, exists = existsSync, list = readdirSync, storeLocation = windowsStoreLocation) {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const explicit = config.codexPath || env.CODEX_APP_RUNTIME_CLI_PATH;
  if (explicit) {
    if (!paths.isAbsolute(explicit) || !exists(explicit)) throw new Error('Desktop Codex executable does not exist: ' + explicit);
    return explicit;
  }
  const candidates = [];
  if (platform === 'darwin') {
    for (const base of ['/Applications', ...(env.HOME ? [paths.join(env.HOME, 'Applications')] : [])]) {
      for (const app of ['Codex', 'ChatGPT']) {
        const resources = paths.join(base, app + '.app', 'Contents', 'Resources');
        candidates.push(paths.join(resources, 'codex-cli/CodexCLI.app/Contents/MacOS/codex'), paths.join(resources, 'codex'));
      }
    }
  } else if (platform === 'win32' && env.LOCALAPPDATA) {
    const root = paths.join(env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin');
    candidates.push(paths.join(root, 'codex.exe'));
    if (exists(root)) {
      let entries = [];
      try { entries = list(root, { withFileTypes: true }); } catch { /* Continue with other installations. */ }
      const versions = entries.filter(entry => entry.isDirectory())
        .map(entry => entry.name).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
      for (const name of versions) candidates.push(paths.join(root, name, 'codex.exe'));
    }
    for (const app of ['Codex', 'ChatGPT']) {
      candidates.push(paths.join(env.LOCALAPPDATA, 'Programs', app, 'resources', 'codex.exe'));
    }
  } else if (platform === 'linux') {
    candidates.push('/usr/lib/chatgpt/resources/codex', '/usr/lib/codex/resources/codex', '/opt/Codex/resources/codex');
  }
  const found = candidates.find(file => exists(file));
  if (found) return found;
  if (platform === 'win32') {
    const store = storeLocation(env);
    if (store && paths.isAbsolute(store)) {
      for (const relative of ['app/resources/codex.exe', 'resources/codex.exe']) {
        const binary = paths.join(store, relative);
        if (exists(binary)) return binary;
      }
    }
    return 'codex.exe';
  }
  return 'codex';
}

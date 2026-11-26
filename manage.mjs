import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { defaults, readConfig, stateDirectory } from './marketplace/plugins/number-trace/src/config.mjs';

const directory = stateDirectory(process.env);
const settings = path.join(directory, 'config.json');
try {
  if (process.argv[2] === 'config') {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    try {
      writeFileSync(settings, JSON.stringify(defaults, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    } catch (error) { if (error.code !== 'EEXIST') throw error; }
    console.log(settings);
    console.log(JSON.stringify(readConfig(directory), null, 2));
  } else if (process.argv[2] === 'status') {
    const filename = path.join(directory, 'checks.sqlite');
    if (!existsSync(filename)) console.log('No tool calls recorded in ' + directory);
    else {
      const db = new DatabaseSync(filename, { readOnly: true });
      try {
        const recent = db.prepare(`SELECT thread, calls, started, result FROM checks
          ORDER BY started DESC LIMIT 20`).all();
        if (!recent.length) console.log('No checkpoint reached.');
        for (const row of recent) {
          const result = row.result && JSON.parse(row.result);
          const status = result?.status || (Date.now() - row.started > 180000 ? 'interrupted' : 'running');
          const detail = result?.reason || (result?.top ? result.top + ' | Luna ' + (100 * result.luna).toFixed(2) + '%' : '');
          console.log(new Date(row.started).toISOString(), row.thread, 'call', row.calls, status, detail);
        }
        for (const row of db.prepare('SELECT id, calls FROM threads ORDER BY calls DESC LIMIT 20').all()) {
          console.log('Chat', row.id, '| tool calls', row.calls);
        }
      } finally { db.close(); }
    }
  } else throw new Error('Use node manage.mjs config or node manage.mjs status');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

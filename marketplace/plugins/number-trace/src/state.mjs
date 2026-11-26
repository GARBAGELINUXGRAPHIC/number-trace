import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openState(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(directory, 'checks.sqlite'));
  db.exec(`
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, calls INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS seen (thread TEXT, call TEXT, PRIMARY KEY (thread, call)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS checks (
      thread TEXT, calls INTEGER, started INTEGER NOT NULL, result TEXT, PRIMARY KEY(thread, calls)
    );
  `);
  return db;
}

export function countCall(db, thread, callId, interval) {
  db.exec('BEGIN IMMEDIATE');
  try {
    let checkpoint = null;
    if (!callId || db.prepare('INSERT OR IGNORE INTO seen VALUES (?, ?)').run(thread, callId).changes) {
      const { calls } = db.prepare(`INSERT INTO threads VALUES (?, 1)
        ON CONFLICT (id) DO UPDATE SET calls = calls + 1 RETURNING calls`).get(thread);
      if (calls > 1 && calls % interval === 0) {
        db.prepare('INSERT INTO checks VALUES (?, ?, ?, NULL)').run(thread, calls, Date.now());
        checkpoint = calls;
      }
    }
    db.exec('COMMIT');
    return checkpoint;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function finish(db, thread, calls, result) {
  db.prepare('UPDATE checks SET result = ? WHERE thread = ? AND calls = ?')
    .run(JSON.stringify(result), thread, calls);
}

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { EventEmitter } from 'node:events';

// One private stdio app-server per checkpoint. Closing it disposes of the in-memory fork.
export class Connection extends EventEmitter {
  constructor(child) {
    super();
    this.child = child;
    this.pending = new Map();
    this.next = 0;
    this.stderr = '';
    child.stderr.on('data', data => { this.stderr = (this.stderr + data).slice(-2000); });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('line', line => {
      let msg;
      try { msg = JSON.parse(line); }
      catch { return this.fail(new Error('Invalid JSON from Codex app-server')); }
      if (msg.method) {
        if (msg.id !== undefined) this.send({ id: msg.id, error: { code: -32601, message: 'Number Trace only accepts text' } });
        else this.emit('notification', msg);
        return;
      }
      const waiter = this.pending.get(msg.id);
      if (!waiter) return;
      this.pending.delete(msg.id);
      clearTimeout(waiter.timer);
      if (msg.error) waiter.reject(new Error(waiter.method + ': ' + msg.error.message));
      else waiter.resolve(msg.result);
    });
    this.closed = new Promise(resolve => child.once('close', (code, signal) => {
      this.fail(new Error('Desktop Codex exited (' + (signal || code) + ')' + (this.stderr ? ': ' + this.stderr.trim().split('\n').at(-1) : '')));
      resolve();
    }));
    child.once('error', error => this.fail(error));
    child.stdin.on('error', error => this.fail(error));
  }
  fail(error) {
    if (this.failure) return;
    this.failure = error;
    for (const waiter of this.pending.values()) { clearTimeout(waiter.timer); waiter.reject(error); }
    this.pending.clear();
    this.emit('disconnect', error);
  }
  send(message) {
    if (!this.failure) this.child.stdin.write(JSON.stringify(message) + '\n');
  }
  request(method, params, ms = 20000) {
    if (this.failure) return Promise.reject(this.failure);
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(method + ' timed out'));
      }, ms);
      this.pending.set(id, { resolve, reject, timer, method });
      this.send({ id, method, params });
    });
  }
  async close() {
    this.child.stdin.end();
    const kill = setTimeout(() => this.child.kill('SIGKILL'), 1500);
    try { await this.closed; }
    finally { clearTimeout(kill); }
  }
}

export async function connect(binary, env) {
  const child = spawn(binary, ['app-server', '--stdio'], {
    stdio: 'pipe', windowsHide: true,
    env,
  });
  const client = new Connection(child);
  try {
    await client.request('initialize', { clientInfo: { name: 'number_trace', version: '1.0.0' }, capabilities: { experimentalApi: true } });
    client.send({ method: 'initialized' });
    return client;
  } catch (error) { await client.close(); throw error; }
}

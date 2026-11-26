import test from 'node:test';
import assert from 'node:assert/strict';
import { closeSync, cpSync, openSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { validate, defaults, decide } from '../marketplace/plugins/number-trace/src/config.mjs';
import { openState } from '../marketplace/plugins/number-trace/src/state.mjs';
import { handle } from '../marketplace/plugins/number-trace/src/hook.mjs';
import { executable } from '../marketplace/plugins/number-trace/src/desktop.mjs';
import { modelIds, score } from '../marketplace/plugins/number-trace/src/scorer.mjs';
import { challenge } from '../marketplace/plugins/number-trace/src/challenge.mjs';
import { oneTurn, probe } from '../marketplace/plugins/number-trace/src/probe.mjs';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/luna.json', import.meta.url)));
const plugin = fileURLToPath(new URL('../marketplace/plugins/number-trace', import.meta.url));
const zero = Object.fromEntries(modelIds.map(id => [id, 0]));
const sample = {top:'gpt-6-luna', tier:'match', parsed:300, probabilities:{...zero,'gpt-6-luna':0.9}};
const hook = {hook_event_name:'PreToolUse',session_id:'parent',model:'gpt-6-sol'};
function temp(t) {
  const dir = mkdtempSync(path.join(tmpdir(),'number trace '));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test('single browser reply matches every published model probability and tier',async () => {
  const {text,expected_count} = fixture.replies[0];
  const result = await score(text,expected_count);
  assert.equal(result.tier,fixture.expected.tier);
  assert.equal(result.top,modelIds[fixture.expected.top]);
  assert.equal(result.parsed,fixture.expected.diagnostics[0].parsed);
  modelIds.forEach((id,i) => assert.ok(Math.abs(result.probabilities[id]-fixture.expected.probs[i])<1e-6,id));
  await assert.rejects(score('1, 2, 3',300),/3 parsed, 165 required/);
});
test('strict unrounded Luna group boundary, exact models and alternative rules', () => {
  const check = (p,rules=defaults.rules) => decide({...sample,probabilities:{...zero,'gpt-6-luna':p,'gpt-5.6-luna':0.125}},rules).status;
  assert.equal(check(0.125),'normal');
  assert.equal(check(0.125000001),'downgrade');
  assert.equal(check(0.15,[{type:'probabilityAbove',models:['gpt-6-luna'],percent:25}]),'normal');
  assert.equal(check(0.125,[{type:'probabilityAbove',models:['luna','gpt-6-luna'],percent:25}]),'normal');
  assert.equal(check(0.125,[{type:'probabilityBelow',models:['luna'],percent:25}]),'normal');
  assert.equal(check(0.124,[{type:'probabilityBelow',models:['luna'],percent:25}]),'downgrade');
  assert.equal(check(0.125,[{type:'topModel',models:['gpt-6-sol']},{type:'topModel',models:['luna']}]),'downgrade');
});
test('invalid config surfaces useful errors', () => {
  for (const value of [{interval:0},{interval:1.5},{rules:[]},{rules:[{type:'bogus'}]},
    {rules:[{type:'topModel',models:['typo']}]},{rules:[{type:'probabilityAbove',models:['luna'],percent:101}]}]) {
    assert.throws(() => validate(value));
  }
});
test('one challenge uses browser range and direct-response instructions',() => {
  for (const language of ['en','zh']) for (let i=0;i<50;i++) {
    const {text,expectedCount} = challenge(language);
    assert.ok(expectedCount>=292 && expectedCount<=332);
    assert.ok(text.includes(String(expectedCount)));
    assert.match(text,/355/);
    assert.match(text,/Python/);
  }
});
test('per-chat, persistent counts run once at 16 and 32 across replays and child events',async t => {
  const env = {CODEX_HOME:temp(t)};
  const runs = [];
  const run = async id => { runs.push(id); return sample; };
  for (let i=1;i<=32;i++) {
    const event = {...hook,tool_use_id:'call-'+i};
    assert.deepEqual(await handle({...event,hook_event_name:'PostToolUse'},env,run),{});
    const output = await handle(event,env,run);
    if (i%16) assert.deepEqual(output,{});
    else assert.match(output.systemMessage,new RegExp('tool call '+i+' · downgrade'));
    assert.deepEqual(await handle(event,env,run),{});
    assert.deepEqual(await handle({...event,session_id:'other', tool_use_id:'same'},env,run),{});
    assert.equal((await handle(event,{...env,NUMBER_TRACE_CHILD:'1'},run)).hookSpecificOutput.permissionDecision,'deny');
  }
  assert.deepEqual(runs,['parent','parent']);
});
test('interval one skips the first call and an inference error consumes the checkpoint',async t => {
  const env = {CODEX_HOME:temp(t)};
  const dir = path.join(env.CODEX_HOME,'number-trace');
  mkdirSync(dir);
  writeFileSync(path.join(dir,'config.json'),'{"interval":1}');
  let count = 0;
  const run = async () => { count++; throw new Error('thread/fork: fixture failure'); };
  for (const id of ['1','2','2']) {
    const result = await handle({...hook,tool_use_id:id},env,run);
    if (result.systemMessage) assert.match(result.systemMessage,/failed.*thread\/fork/);
  }
  assert.equal(count,1);
  const db = openState(dir);
  try { assert.equal(JSON.parse(db.prepare('SELECT result FROM checks').get().result).status,'failed'); } finally { db.close(); }
});
test('overlapping hook processes reserve unique checkpoints',async t => {
  const dir = temp(t);
  const module = new URL('../marketplace/plugins/number-trace/src/state.mjs',import.meta.url).href;
  const script = 'import {openState,countCall} from '+JSON.stringify(module)+';const db=openState(process.argv[1]); for(let i=0;i<8;i++)countCall(db,"thread",process.argv[2]+i,16); db.close();';
  const launch = promisify(execFile);
  await Promise.all(['a','b','c','d','a','b'].map(prefix =>
    launch(process.execPath,['--no-warnings','--input-type=module','-e',script,dir,prefix])));
  const db=openState(dir);
  try {
    assert.equal(db.prepare('SELECT calls FROM threads').get().calls,32);
    assert.deepEqual(db.prepare('SELECT calls FROM checks ORDER BY calls').all().map(r=>r.calls),[16,32]);
  } finally {db.close();}
});
test('the installed command reads hook JSON with spaces in the plugin path', t => {
  const root = temp(t);
  const installed = path.join(root, 'plugin with spaces');
  cpSync(plugin, installed, { recursive: true });
  const env = { ...process.env, CODEX_HOME: root, PLUGIN_ROOT: installed, NUMBER_TRACE_CHILD: '1' };
  const hooks = JSON.parse(readFileSync(path.join(installed, 'hooks', 'hooks.json'))).hooks;
  const input = path.join(root, 'event.json'), output = path.join(root, 'reply.json');
  writeFileSync(input, JSON.stringify({ hook_event_name: 'PreToolUse' }));
  const stdin = openSync(input, 'r'), stdout = openSync(output, 'w');
  try {
    const result = spawnSync(hooks.PreToolUse[0].hooks[0].command, {
      shell: true, env, stdio: [stdin, stdout, 'pipe'], encoding: 'utf8', timeout: 10000,
    });
    assert.equal(result.status, 0, result.error?.message || result.stderr);
  } finally { closeSync(stdin); closeSync(stdout); }
  assert.equal(JSON.parse(readFileSync(output, 'utf8')).hookSpecificOutput.permissionDecision, 'deny');
});
test('desktop binary discovery on Linux, macOS and Windows', () => {
  const mac='/Applications/Codex.app/Contents/Resources/codex';
  const win=String.raw`C:\Users\Test User\AppData\Local`;
  const bin=path.win32.join(win,'OpenAI','Codex','bin');
  const latest=path.win32.join(bin,'10','codex.exe');
  assert.equal(executable({}, {}, 'darwin', f=>f===mac),mac);
  assert.equal(executable({}, {}, 'linux', f=>f==='/usr/lib/chatgpt/resources/codex'),'/usr/lib/chatgpt/resources/codex');
  assert.equal(executable({}, {LOCALAPPDATA:win},'win32', f=>[bin,latest].includes(f), ()=>
    ['2','10'].map(name=>({name,isDirectory:()=>true}))),latest);
  for (const [platform,custom] of [['win32',latest],['darwin',mac],['linux','/a b/codex']]) {
    assert.equal(executable({}, {CODEX_APP_RUNTIME_CLI_PATH:custom},platform,()=>true),custom);
    assert.throws(()=>executable({codexPath:custom},{},platform,()=>false),/does not exist/);
  }
  const msix = path.win32.join('C:/Program Files/WindowsApps', 'OpenAI.Codex_example');
  const storeBin = path.win32.join(msix, 'app', 'resources', 'codex.exe');
  assert.equal(executable({}, {}, 'win32', f => f === storeBin, undefined, () => msix), storeBin);
  assert.equal(executable({}, {}, 'win32', () => false, undefined, () => ''), 'codex.exe');
});
test('single fork accepts early events for its own turn and ignores commentary and other threads',async () => {
  const calls=[];
  const client=new EventEmitter();
  client.request=async (method,p) => {
    calls.push(method);
    if (method==='thread/read') return {thread:{id:'p',model:'model',modelProvider:'provider',cwd:process.cwd()}};
    if (method==='thread/fork') {
      assert.equal(p.threadId,'p'); assert.equal(p.ephemeral,true);
      return {thread:{id:'f',ephemeral:true,forkedFromId:'p'},model:'model',modelProvider:'provider'};
    }
    assert.equal(p.input.length,1);
    const item=(threadId,turnId,phase,text) => client.emit('notification',{method:'item/completed',params:{
      threadId,turnId,item:{type:'agentMessage',phase,text}}});
    item('p','new','final_answer','wrong parent');
    item('f','old','final_answer','wrong turn');
    item('f','new','commentary','working');
    item('f','new','final_answer',fixture.replies[0].text);
    client.emit('notification',{method:'turn/completed',params:{threadId:'f',turn:{id:'new',status:'completed'}}});
    return {turn:{id:'new'}};
  };
  client.close=async()=>calls.push('close');
  const result=await probe('p',null,defaults,{},async()=>client);
  assert.equal(result.top,'gpt-6-luna');
  assert.deepEqual(calls,['thread/read','thread/fork','turn/start','close']);
});
test('failed forks never send a turn to the parent',async () => {
  const methods=[];
  const client={request:async method=>{
    methods.push(method);
    if(method==='thread/read') return {thread:{id:'p',model:'x',modelProvider:'p'}};
    return {thread:{id:'p',ephemeral:false}};
  },close:async()=>methods.push('close')};
  await assert.rejects(probe('p','x',defaults,{},async()=>client),/ephemeral child/);
  assert.deepEqual(methods,['thread/read','thread/fork','close']);
});
test('a timeout or tool use fails the only turn',async () => {
  for (const issue of ['timeout','tool']) {
    const c=new EventEmitter();
    let count=0;
    c.request=async()=>{
      count++;
      if(issue==='tool') c.emit('notification',{method:'item/started',params:{threadId:'f',turnId:'t',item:{type:'commandExecution'}}});
      return {turn:{id:'t'}};
    };
    await assert.rejects(oneTurn(c,'f','prompt',15),issue==='tool'?/non-text action/:/Timed out/);
    assert.equal(count,1);
  }
});

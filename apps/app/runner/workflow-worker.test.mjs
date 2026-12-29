import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';

const staged = process.env.CLAWER_BUNDLED_RUNNER ?? fileURLToPath(new URL('./dist/',import.meta.url));
test('staged runner excludes development files and release originals',async()=>{
  const files = await readdir(staged,{withFileTypes:true});
  for (const file of files)
    assert.ok(!/dev-ai|workflow-fixture|sign-workflow|^releases$|\.pem$|\.map$/.test(file.name),file.name);
  for (const file of files.filter(f=>f.isFile() && /\.(js|mjs|json)$/.test(f.name))) {
    const data=await readFile(join(staged,file.name),'utf8');
    assert.ok(!data.includes('__workflow_dev_ai'),file.name);
    assert.ok(!data.includes('想报名短视频剪辑课的初学者'),file.name);
  }
});

const cases = ['completed','stopped','killed','tampered'];
const {publicKey,privateKey} = generateKeyPairSync('ed25519');
const marker = 'CLAWER_PRIVATE_WORKFLOW_' + Math.random().toString(36).slice(2);
const source = JSON.stringify({
  schemaVersion:1,id:'douyin.keyword',name:marker,version:'1.0.0',minEngineVersion:'1.0.0',
  inputs:{keyword:{type:'string',required:false},targetCount:{type:'integer',min:1,max:10000},
    ai:{type:'aiSettings'},channel:{type:'enum',values:['manual']}},
  settings:{timeoutMs:12000,maxSteps:20},handlers:{default:{action:'fail'}},
  nodes:[{id:'start',type:'start',config:{}},{id:'owner',type:'account.verify',config:{}},
    {id:'done',type:'end',config:{result:'completed'}}],
  edges:[{source:'start',target:'owner'},{source:'owner',target:'done'}],
});
const bytes = Buffer.byteLength(source);
const sha256 = createHash('sha256').update(source).digest('hex');
const signature = sign(null,Buffer.from(['clawer-workflow-v1','douyin.keyword','1.0.0',1,bytes,sha256].join('\n')),privateKey).toString('base64');
const packet = {entry:'douyin.keyword',source,revision:'1.0.0',engine:1,bytes,sha256,signature};
const config = JSON.stringify({platform:'douyin',mode:'keyword',channel:'manual',
  ai:{target:'test',send:false,strict:true,rules:[]},source:'test',target:1,keywords:[]});

async function assertNoScript(directory) {
  for (const item of await readdir(directory,{withFileTypes:true})) {
    const path = join(directory,item.name);
    if (item.isDirectory()) await assertNoScript(path);
    else {
      const file = await readFile(path);
      for (const secret of [marker,Buffer.from(source).toString('base64'),signature])
        assert.ok(!file.includes(secret),`unexpected workflow content in ${item.name}`);
    }
  }
}

for (const scenario of cases) test(`leased worker leaves no workflow copy when ${scenario}`,{timeout:15000},async()=>{
  const folder = await mkdtemp(join(tmpdir(),'clawer-worker-'));
  let child;
  try {
    const runtime = join(folder,'runner'), store = join(folder,'store');
    await mkdir(join(runtime,'node_modules','playwright'),{recursive:true});
    await mkdir(store);
    for (const file of await readdir(staged,{withFileTypes:true}))
      if (file.isFile() && /\.(js|mjs|json)$/.test(file.name))
        await cp(join(staged,file.name),join(runtime,file.name));
    await writeFile(join(runtime,'publisher.pub'),publicKey.export({type:'spki',format:'pem'}));
    // Replace only platform I/O in the temporary test copy. The packaged main
    // worker, frame parser, signature check and engine run unmodified.
    await writeFile(join(runtime,'node_modules','playwright','package.json'),'{"type":"module","exports":"./index.js"}');
    await writeFile(join(runtime,'node_modules','playwright','index.js'),`
      import {EventEmitter} from 'node:events';
      const page=Object.assign(new EventEmitter(),{
        url:()=> 'https://www.douyin.com/',context:()=>({cookies:async()=>[{name:'sessionid',value:'synthetic'}]})
      });
      export const chromium={launchPersistentContext:async()=>({pages:()=>[page],on:()=>{},close:async()=>{}})};
    `);
    await writeFile(join(runtime,'workflow-platform.mjs'),`
      import {setTimeout as delay} from 'node:timers/promises';
      export function browserWorkflow(host) {
        return {
          inputs:{keyword:host.task.source,targetCount:host.task.target,ai:host.task.ai,channel:host.task.channel},
          operations:{'account.verify':async ()=>{
            await host.commitIdentity({web_id:'owner',display_name:'test'});
            await delay(${scenario === 'completed' ? 600 : 10000},undefined,{signal:host.signal});
            return {port:'ok'};
          }},
          close:async()=>{},
        };
      }
    `);
    const db = new DatabaseSync(join(store,'collection.sqlite'));
    db.exec(`CREATE TABLE jobs(id INTEGER PRIMARY KEY, platform TEXT, config TEXT, owner TEXT,
      account_id TEXT,schedule_id TEXT,workflow_sha TEXT,workflow_revision TEXT,root_job INTEGER,attempt_id TEXT,state TEXT,
      workflow_steps INTEGER DEFAULT 0,workflow_ms INTEGER DEFAULT 0,workflow_node TEXT,ai_wait TEXT,
      stage TEXT,reads INTEGER DEFAULT 0,diagnostic TEXT,nickname TEXT,verified INTEGER DEFAULT 0,
      comment_days INTEGER,comment_regions TEXT,video_ids TEXT,search_progress TEXT,search_cache TEXT,
      skipped INTEGER NOT NULL DEFAULT 0,skip_reason TEXT,renewal_stop INTEGER NOT NULL DEFAULT 0,
      keyword_stats_ack TEXT,keyword_stats_final INTEGER NOT NULL DEFAULT 1,keyword_stats_retry INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE platform_accounts(id TEXT,platform TEXT,owner TEXT,removed INTEGER,nickname TEXT,verified_at INTEGER);
      CREATE TABLE platform_account_policies(account_id TEXT PRIMARY KEY,server_id TEXT NOT NULL,paused INTEGER NOT NULL,
        reason TEXT NOT NULL,lead INTEGER NOT NULL,comment INTEGER NOT NULL,message INTEGER NOT NULL,
        interval_min INTEGER NOT NULL,interval_max INTEGER NOT NULL,revision INTEGER NOT NULL);
      CREATE TABLE keyword_entries(kind TEXT NOT NULL,platform TEXT NOT NULL,text TEXT NOT NULL,PRIMARY KEY(kind,platform,text));
      CREATE TABLE workspace_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE leads(job INTEGER,subject TEXT,name TEXT,comment TEXT,profile TEXT,source TEXT,comment_id TEXT,
        published TEXT,detail TEXT,local_path TEXT,workflow_pending INTEGER DEFAULT 0,workflow_scenario INTEGER NOT NULL DEFAULT 0,
        acquisition_attempt TEXT,PRIMARY KEY(job,subject));
      CREATE TABLE deliveries(platform TEXT NOT NULL,owner TEXT NOT NULL,subject TEXT NOT NULL,job INTEGER NOT NULL,
        PRIMARY KEY(platform,owner,subject));
      CREATE TABLE workflow_ai(job INTEGER,fingerprint TEXT,request_id TEXT,result TEXT,probe TEXT,PRIMARY KEY(job,fingerprint));
      INSERT INTO platform_accounts VALUES('legacy-douyin','douyin','owner',0,NULL,0);
      INSERT INTO leads(job,subject) VALUES(1,'prior-result');`);
    db.prepare("INSERT INTO jobs(id,platform,config,owner,account_id,workflow_sha,workflow_revision,attempt_id,state) VALUES(1,'douyin',?,'owner','legacy-douyin',?,?,'attempt','running')")
      .run(config,sha256,packet.revision);
    db.close();
    const binary = join(staged,process.platform==='win32'?'node.exe':'node');
    const env = {...process.env,NODE_DISABLE_COMPILE_CACHE:'1'};
    for (const key of ['NODE_OPTIONS','NODE_PATH','NODE_V8_COVERAGE','NODE_COMPILE_CACHE']) delete env[key];
    child = spawn(binary,[join(runtime,'worker.js'),store,'1'],{stdio:['pipe','ignore','pipe'],env});
    const exit = once(child,'exit');
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data',(v)=>{ stderr+=v; });
    const body = scenario === 'tampered' ? {...packet,source:source+' '} : packet;
    child.stdin.write(JSON.stringify({op:'start',adding:false,leaseMs:11000,scriptVersion:5,scripts:body})+'\n');
    if (scenario !== 'tampered') {
      let verification;
      for (let attempt=0;attempt<100;attempt++) {
        const state = new DatabaseSync(join(store,'collection.sqlite'),{readOnly:true,timeout:2000});
        verification = state.prepare('SELECT stage,verified FROM jobs WHERE id=1').get();
        state.close();
        if (verification.verified === 1) break;
        await sleep(25);
      }
      assert.equal(verification.stage,'已核验账号 · 第 1 轮 · 搜索词 1/1',stderr);
      assert.equal(verification.verified,1);
      await assertNoScript(store);
      if (scenario === 'stopped') child.stdin.write('stop\n');
      if (scenario === 'killed') child.kill('SIGKILL');
    }
    const [code,signal] = await exit;
    if (scenario === 'killed') assert.equal(signal,'SIGKILL');
    else assert.equal(code,0,stderr);
    assert.ok(!stderr.includes(marker));
    const final = new DatabaseSync(join(store,'collection.sqlite'),{readOnly:true,timeout:2000});
    const result = final.prepare("SELECT state,stage,json_extract(diagnostic,'$.code') AS code FROM jobs WHERE id=1").get();
    final.close();
    assert.equal(result.state,({completed:'done',stopped:'stopped',killed:'running',tampered:'failed'})[scenario],result.stage);
    if (scenario === 'tampered') assert.equal(result.code,'SCRIPT_INVALID');
    if (scenario === 'stopped') assert.equal(result.code,'STOP');
    await assertNoScript(folder);
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await once(child,'exit');
    }
    await rm(folder,{recursive:true,force:true});
  }
});

const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{fork}=require('node:child_process');
const {Registry,validatePackage}=require('../electron/plugin-registry.cjs'),{BackendManager}=require('../electron/backend-manager.cjs');
function nodeFork(entry){const child=fork(entry,[],{stdio:['ignore','ignore','ignore','ipc']});child.postMessage=message=>child.send(message);return child;}
test('host contains no Git application implementation or business IPC surface',async()=>{const root=path.resolve(__dirname,'..');const main=await fs.readFile(path.join(root,'electron/main.cjs'),'utf8'),preload=await fs.readFile(path.join(root,'electron/plugin-preload.cjs'),'utf8');assert.doesNotMatch(main,/case 'git\.|gitService|gitWorker|githubLogin/);assert.doesNotMatch(preload,/\bgit\s*:/);for(const name of ['git-service.cjs','git-worker.cjs','github-login.cjs','github-access.cjs'])await assert.rejects(()=>fs.access(path.join(root,'electron',name)));});
function pkg(version='1.0.0'){return {manifest:{id:'sample-native',name:'独立后台测试',version,apiVersion:1,entry:'index.html',backend:'backend/index.cjs',permissions:['native.backend']},files:{'index.html':'<p>test</p>','backend/index.cjs':`const fs=require('node:fs/promises'),path=require('node:path');exports.create=async ctx=>({async request(method,args){if(method==='save'){await fs.writeFile(path.join(ctx.dataDir,'value'),args[0]);return true;}if(method==='read')return fs.readFile(path.join(ctx.dataDir,'value'),'utf8');if(method==='host')return ctx.host('echo',args[0]);if(method==='wait')return new Promise(()=>{});if(method==='crash')process.exit(3);return '${version}';}});`}};}
test('native manifest requires explicit full-trust permission and hides backend resources',async()=>{const base=await fs.mkdtemp(path.join(os.tmpdir(),'wb-native-manifest-'));try{const invalid=pkg();invalid.manifest.permissions=[];assert.throws(()=>validatePackage(invalid));const reg=new Registry(base);await reg.init();await reg.install(pkg());await assert.rejects(()=>reg.asset('sample-native','backend/index.cjs'));assert.ok((await reg.backendPath('sample-native')).endsWith('index.cjs'));}finally{await fs.rm(base,{recursive:true,force:true});}});
test('generic runtime installs unrelated native plugin, isolates identity, updates backend only, preserves data and stops',async()=>{
 const base=await fs.mkdtemp(path.join(os.tmpdir(),'wb-native-'));const reg=new Registry(path.join(base,'packages'));await reg.init();await reg.install(pkg());const calls=[];
 const manager=new BackendManager({registry:reg,dataDir:path.join(base,'data'),fork:nodeFork,host:async(id,method,args)=>{calls.push({id,method});return args[0];}});
 try{
  assert.equal(manager.jobs.size,0);assert.equal(await manager.request('sample-native','version',[]),'1.0.0');assert.equal(await manager.request('sample-native','host',['value']),'value');assert.deepEqual(calls,[{id:'sample-native',method:'echo'}]);await manager.request('sample-native','save',['keep']);
  await reg.install(pkg('1.1.0'));assert.equal(await manager.request('sample-native','version',[]),'1.1.0');assert.equal(await manager.request('sample-native','read',[]),'keep');
  const blocked=manager.request('sample-native','wait',[]);await new Promise(r=>setTimeout(r,20));manager.stop('sample-native');await assert.rejects(()=>blocked,/停止/);assert.equal(await manager.request('sample-native','version',[]),'1.1.0');
  await assert.rejects(()=>manager.request('sample-native','crash',[]),/停止/);assert.equal(await manager.request('sample-native','version',[]),'1.1.0');
  await reg.setEnabled('sample-native',false);manager.stop('sample-native');await assert.rejects(()=>manager.request('sample-native','version',[]),/未启用/);
 }finally{manager.dispose();await Promise.all([...manager.jobs.values()].map(job=>job.stopped));await fs.rm(base,{recursive:true,force:true});}
});
test('Git backend migrates only its own legacy data and lives entirely in installed plugin package',async()=>{
 const base=await fs.mkdtemp(path.join(os.tmpdir(),'wb-native-git-'));const reg=new Registry(path.join(base,'packages'));await reg.init();
 const pack=JSON.parse(await fs.readFile(path.join(__dirname,'../plugin-packages/git-workbench-2.0.0.wbplugin'),'utf8'));await reg.install(pack);
 const legacy={accounts:[{id:'account',owner:'git-workbench',name:'账号',provider:'github',server:'https://github.com',auth:'system',githubLogin:'octocat'},{id:'private',owner:'other-plugin',name:'private',provider:'github',auth:'system'}],repos:[]};await fs.writeFile(path.join(base,'git-v1.json'),JSON.stringify(legacy));
 const manager=new BackendManager({registry:reg,dataDir:path.join(base,'plugin-data'),fork:nodeFork,host:async()=>{throw Error('未授权');}});
 try{const accounts=await manager.request('git-workbench','accounts.list',[]);assert.equal(accounts.length,1);assert.equal(accounts[0].name,'账号');assert.equal((await manager.request('git-workbench','repos.list',[])).length,0);assert.equal((JSON.parse(await fs.readFile(path.join(base,'git-v1.json'),'utf8'))).accounts.length,2);}
 finally{manager.dispose();await Promise.all([...manager.jobs.values()].map(job=>job.stopped));await fs.rm(base,{recursive:true,force:true});}
});

test('staged update waits for disposal and invalidates outstanding host capabilities',async()=>{
 const base=await fs.mkdtemp(path.join(os.tmpdir(),'wb-generation-')),reg=new Registry(path.join(base,'packages'));await reg.init();
 const old=pkg();old.files['backend/index.cjs']="exports.create=async ctx=>({request:async()=>ctx.host('delayed'),dispose:async()=>new Promise(resolve=>setTimeout(resolve,80))});";await reg.install(old);
 let guard,entered;const started=new Promise(resolve=>{entered=resolve;});
 const manager=new BackendManager({registry:reg,dataDir:path.join(base,'data'),fork:nodeFork,host:async(id,method,args,assertCurrent)=>{guard=assertCurrent;entered();return true;}});
 try{await manager.request('sample-native','host',[]);await started;guard();let stopping;
 const upgrade=reg.install(pkg('1.1.0'),{beforeCommit:async()=>{const job=manager.jobs.get('sample-native');manager.stop('sample-native');stopping=job.stopped;assert.throws(()=>guard(),/停止/);assert.equal(reg.get('sample-native').version,'1.0.0');await stopping;}});
 await upgrade;assert.equal(reg.get('sample-native').version,'1.1.0');assert.equal(manager.jobs.size,0);assert.throws(()=>guard(),/停止/);
 await assert.rejects(()=>reg.install(pkg('1.2.0'),{beforeCommit:async()=>{throw Error('commit rejected');}}),/rejected/);assert.equal(reg.get('sample-native').version,'1.1.0');
 }finally{await manager.shutdown();await fs.rm(base,{recursive:true,force:true});}
});

test('API 2 admission, cooperative cancellation, large results and crash backoff are bounded',async()=>{
 const base=await fs.mkdtemp(path.join(os.tmpdir(),'wb-governance-')),reg=new Registry(path.join(base,'packages'));await reg.init();const p=pkg();p.manifest.apiVersion=2;
 p.files['backend/index.cjs']="exports.create=async()=>({request:async(method,args,ctx)=>{if(method==='large')return 'x'.repeat(8*1024*1024+1);if(method==='crash')process.exit(3);if(method==='hold')return new Promise((resolve,reject)=>{ctx.signal.addEventListener('abort',()=>reject(Object.assign(Error('cancelled'),{name:'AbortError'})),{once:true});});return true;}});";await reg.install(p);
 const manager=new BackendManager({registry:reg,dataDir:path.join(base,'data'),fork:nodeFork,host:async()=>true});
 try{await manager.request('sample-native','ready',[]);const calls=[];for(let i=0;i<16;i++){const call=manager.request('sample-native','hold',[],{requestKey:'r'+i});call.catch(()=>{});calls.push(call);}await new Promise(resolve=>setTimeout(resolve,30));await assert.rejects(()=>manager.request('sample-native','extra',[]),e=>e.code==='BUSY');assert.equal(manager.diagnostics()[0].pending,16);for(let i=0;i<16;i++)assert.equal(manager.cancel('sample-native','r'+i),true);for(const call of calls)await assert.rejects(()=>call,e=>e.code==='CANCELLED');assert.equal(manager.cancel('sample-native','absent'),false);await assert.rejects(()=>manager.request('sample-native','large',[]),e=>e.code==='RESULT_TOO_LARGE');for(let i=0;i<3;i++)await assert.rejects(()=>manager.request('sample-native','crash',[]));await assert.rejects(()=>manager.request('sample-native','ready',[]),e=>e.code==='BACKOFF');assert.equal(manager.jobs.size,0);
 }finally{await manager.shutdown();await fs.rm(base,{recursive:true,force:true});}
});

test('governed timeout keeps execution admission occupied until actual completion or cancellation',async()=>{
 const base=await fs.mkdtemp(path.join(os.tmpdir(),'wb-timeout-')),reg=new Registry(path.join(base,'packages'));await reg.init();const p=pkg();p.manifest.apiVersion=2;p.files['backend/index.cjs']="exports.create=async()=>({request:async(method,args,ctx)=>new Promise((resolve,reject)=>ctx.signal.addEventListener('abort',()=>reject(Object.assign(Error('cancelled'),{name:'AbortError'}))))});";await reg.install(p);const manager=new BackendManager({registry:reg,dataDir:path.join(base,'data'),fork:nodeFork,host:async()=>true,requestTimeoutMs:20});
 try{await assert.rejects(()=>manager.request('sample-native','hold',[],{requestKey:'timed'}),e=>e.code==='TIMEOUT');assert.equal(manager.jobs.get('sample-native').pending.size,1);assert.equal(manager.cancel('sample-native','timed'),true);for(let i=0;i<100&&manager.jobs.get('sample-native').pending.size;i++)await new Promise(resolve=>setTimeout(resolve,5));assert.equal(manager.jobs.get('sample-native').pending.size,0);}finally{await manager.shutdown();await fs.rm(base,{recursive:true,force:true});}
});

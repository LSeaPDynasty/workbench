const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {Registry,validatePackage,newer}=require('../electron/plugin-registry.cjs');
const pkg=()=>({manifest:{id:'recover-test',name:'恢复测试',version:'1.0.0',apiVersion:1,entry:'index.html',permissions:[]},files:{'index.html':'original'}});
test('package preflight rejects Windows characters, prefix conflicts and serialized container overflow',()=>{
 for(const name of ['a?b','a*b','a|b','a<b','a\u0001b']){const p=pkg();p.files[name]='x';assert.throws(()=>validatePackage(p));}
 const p=pkg();p.files.a='x';p.files['a/b']='x';assert.throws(()=>validatePackage(p));
 const q=pkg();q.files['index.html']='\u0001'.repeat(1024*1024+1);assert.throws(()=>validatePackage(q),/6 MiB/);
 assert.equal(newer('999999999999999999999.0.0','999999999999999999998.0.0'),true);const future=pkg();future.manifest.requirements={minHost:'0.6.0',capabilities:[],capabilityVersions:{'backend.cancel':2}};assert.throws(()=>validatePackage(future),e=>e.code==='INCOMPATIBLE_HOST');
});
test('registry preserves legacy backup, quarantines tampering and recovers only journal-owned staging',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'wb-recovery-'));try{
 await fs.writeFile(path.join(dir,'registry.json'),'[]');const reg=new Registry(dir);await reg.init();await reg.install(pkg());
 assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir,'registry.backup.json'),'utf8')),[]);
 assert.equal(JSON.parse(await fs.readFile(path.join(dir,'registry.json'),'utf8')).schemaVersion,1);
 const folder=reg.get('recover-test').folder;await fs.writeFile(path.join(dir,'recover-test',folder,'index.html'),'tampered');
 await assert.rejects(()=>reg.asset('recover-test','index.html'),/损坏/);const restart=new Registry(dir);await restart.init();assert.equal(restart.list()[0].broken,true);assert.throws(()=>restart.get('recover-test'));
 const abandoned='1.1.0-abcdef',dest=path.join(dir,'recover-test',abandoned);await fs.mkdir(dest);await fs.writeFile(path.join(dest,'part'),'partial');await fs.writeFile(path.join(dir,'install-journal.json'),JSON.stringify({schemaVersion:1,id:'recover-test',folder:abandoned}));
 await new Registry(dir).init();await assert.rejects(()=>fs.access(dest));assert.equal((await fs.readFile(path.join(dir,'recover-test',folder,'index.html'),'utf8')),'tampered');
 const raw='{"schemaVersion":99,"items":[]}';await fs.writeFile(path.join(dir,'registry.json'),raw);await assert.rejects(()=>new Registry(dir).init(),/版本/);assert.equal(await fs.readFile(path.join(dir,'registry.json'),'utf8'),raw);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
test('failed registry commit keeps old registration and restart removes uncommitted files',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'wb-commit-'));try{const reg=new Registry(dir);await reg.init();await reg.install(pkg());const save=reg.save.bind(reg);reg.save=async()=>{throw Error('disk full');};const p=pkg();p.manifest.version='1.1.0';await assert.rejects(()=>reg.install(p),/disk full/);assert.equal(reg.get('recover-test').version,'1.0.0');reg.save=save;const restart=new Registry(dir);await restart.init();assert.equal(restart.get('recover-test').version,'1.0.0');assert.equal((await fs.readdir(path.join(dir,'recover-test'))).length,1);}finally{await fs.rm(dir,{recursive:true,force:true});}
});

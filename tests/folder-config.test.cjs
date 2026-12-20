const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {FileService}=require('../electron/file-service.cjs');
async function fixture(){const base=await fs.mkdtemp(path.join(os.tmpdir(),'wb-folder-config-'));return {base,file:path.join(base,'folders.json'),async close(){assert.ok(path.resolve(base).startsWith(path.resolve(os.tmpdir())+path.sep));await fs.rm(base,{recursive:true,force:true});}};}
const record=()=>({id:'retained-root',owner:'media',name:'Music',path:'Z:\\music',enabled:true});
function mappedFS(t,{redirect=false}={}){
 const originalRealpath=fs.realpath.bind(fs),originalStat=fs.stat.bind(fs),calls=[];let share='\\\\nas\\share';
 t.mock.method(fs,'realpath',async value=>{const name=String(value);calls.push(name);if(/^z:\\$/i.test(name))return share;if(/^z:\\music(?:\\|$)/i.test(name))return (redirect?'\\\\nas\\share\\outside':share+'\\music')+name.slice('Z:\\music'.length);if(name.startsWith('\\\\nas\\'))return name;return originalRealpath(value);});
 t.mock.method(fs,'stat',async(value,...args)=>String(value).startsWith('\\\\nas\\')?{isDirectory:()=>true}:originalStat(value,...args));
 return {calls,remap:()=>share='\\\\nas\\different'};
}
test('folder config accepts UTF8 BOM without erasing records, but rejects corrupt input unchanged',async()=>{
 const f=await fixture();try{const records=[record(),{...record(),id:'other',owner:'another',enabled:false}];const original='\uFEFF'+JSON.stringify(records);await fs.writeFile(f.file,original);const service=new FileService(f.file);await service.init();assert.deepEqual(service.roots,records);assert.equal(await fs.readFile(f.file,'utf8'),original);
  for(const broken of ['\uFEFF{','\uFEFF{}','\uFEFF[{}]']){await fs.writeFile(f.file,broken);await assert.rejects(()=>new FileService(f.file).init(),/配置损坏/);assert.equal(await fs.readFile(f.file,'utf8'),broken);}
 }finally{await f.close();}
});
test('legacy mapped roots canonicalize on access, retain IDs and stay pinned after drive remapping',{skip:process.platform!=='win32'},async t=>{
 const f=await fixture();try{const mock=mappedFS(t);await fs.writeFile(f.file,'\uFEFF'+JSON.stringify([record()]));const service=new FileService(f.file);await service.init();assert.equal(mock.calls.length,0);
  assert.equal(await service.resolve('media','retained-root','song.mp3'),'\\\\nas\\share\\music\\song.mp3');const saved=JSON.parse(await fs.readFile(f.file,'utf8'));assert.equal(saved[0].id,'retained-root');assert.equal(saved[0].path,'\\\\nas\\share\\music');
  mock.remap();const restart=new FileService(f.file);await restart.init();assert.equal(await restart.resolve('media','retained-root','song.mp3'),'\\\\nas\\share\\music\\song.mp3');await assert.rejects(()=>restart.resolve('another','retained-root','song.mp3'),/未加载/);await assert.rejects(()=>restart.resolve('media','retained-root','../outside.mp3'),/路径无效/);await restart.change('media','retained-root',false);await assert.rejects(()=>restart.resolve('media','retained-root','song.mp3'),/未加载/);
 }finally{await f.close();}
});
test('selecting a legacy mapped folder again reuses its original authorization and leaves other owners intact',{skip:process.platform!=='win32'},async t=>{
 const f=await fixture();try{mappedFS(t);const other={...record(),id:'other-root',owner:'another'};await fs.writeFile(f.file,JSON.stringify([record(),other]));const service=new FileService(f.file);await service.init();const roots=await service.add('media','Z:\\music');assert.equal(roots.length,1);assert.equal(roots[0].id,'retained-root');assert.equal(roots[0].path,'\\\\nas\\share\\music');assert.deepEqual(service.listRoots('another'),[other]);
 }finally{await f.close();}
});
test('mapped-path repair never accepts a redirected child and failed persistence rolls back',{skip:process.platform!=='win32'},async t=>{
 const f=await fixture();try{mappedFS(t,{redirect:true});const original=JSON.stringify([record()]);await fs.writeFile(f.file,original);const service=new FileService(f.file);await service.init();await assert.rejects(()=>service.resolve('media','retained-root'),/位置已改变/);assert.equal(await fs.readFile(f.file,'utf8'),original);assert.equal(service.roots[0].path,'Z:\\music');t.mock.restoreAll();mappedFS(t);service.save=async()=>{throw Error('write failed');};await assert.rejects(()=>service.resolve('media','retained-root'),/write failed/);assert.equal(service.roots[0].path,'Z:\\music');assert.equal(await fs.readFile(f.file,'utf8'),original);
 }finally{await f.close();}
});

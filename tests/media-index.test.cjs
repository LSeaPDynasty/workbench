const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{createHash}=require('node:crypto');
const {Catalog,legacyId}=require('../plugins/media/backend/catalog.cjs'),{MediaServer}=require('../plugins/media/backend/server.cjs');
const hash=value=>createHash('sha256').update(value).digest('hex');
async function fixture(){
 const base=await fs.mkdtemp(path.join(os.tmpdir(),'wb-hash-')),roots={one:path.join(base,'one'),two:path.join(base,'two')},dataDir=path.join(base,'data');await Promise.all([...Object.values(roots),dataDir].map(p=>fs.mkdir(p)));let choice='one';
 const context={dataDir,host:async(method,id,relative='')=>{if(method==='dialog.directory')return {id:choice,name:choice,path:roots[choice]};if(method==='folders.resolve'){if(!roots[id])throw Error('root');const real=await fs.realpath(path.join(roots[id],relative)),rel=path.relative(roots[id],real);if(rel.startsWith('..')||path.isAbsolute(rel))throw Error('boundary');return real;}throw Error(method);}};
 const catalog=new Catalog(context);await catalog.init();return {base,roots,dataDir,context,catalog,choose:id=>choice=id,close:async()=>{await catalog.dispose();await fs.rm(base,{recursive:true,force:true});}};
}
async function scan(c,options){c.start(options);await Promise.all([...c.tasks]);assert.equal(c.scan.running,false);assert.equal(c.scan.error,undefined);}
test('full SHA256 identity survives rename, directory move and timestamp edits while metadata and playlist persist',async()=>{
 const f=await fixture();try{const file=path.join(f.roots.one,'song.wav');await fs.writeFile(file,'original bytes');await f.catalog.add('music');await Promise.all([...f.catalog.tasks]);const item=f.catalog.list().items[0];assert.equal(item.id,hash('original bytes'));
  const p=await f.catalog.playlistCreate('通勤');await f.catalog.playlistTrack(p,item.id,'add');await f.catalog.favorite(item.id,true);await f.catalog.edit(item.id,{title:'自定义歌名',artist:'我的歌手',album:'我的专辑'});
  await fs.mkdir(path.join(f.roots.one,'new'));const renamed=path.join(f.roots.one,'new','renamed.wav');await fs.rename(file,renamed);await fs.utimes(renamed,new Date(1000),new Date(2000));await scan(f.catalog);
  const next=f.catalog.list({playlist:p}).items[0];assert.equal(next.id,item.id);assert.equal(next.title,'自定义歌名');assert.equal(next.artist,'我的歌手');assert.equal(next.filename,'renamed.wav');assert.equal(next.favorite,true);assert.equal(f.catalog.state.items.length,1);
  const restored=new Catalog(f.context);await restored.init();assert.equal(restored.list({playlist:p}).items[0].album,'我的专辑');assert.equal(await fs.readFile(renamed,'utf8'),'original bytes');
 }finally{await f.close();}
});
test('equal contents across roots deduplicate, use fallback copies and respect disabled roots',async()=>{
 const f=await fixture();try{await fs.writeFile(path.join(f.roots.one,'a.wav'),'same');await fs.writeFile(path.join(f.roots.two,'b.wav'),'same');await f.catalog.add('all');await Promise.all([...f.catalog.tasks]);f.choose('two');await f.catalog.add('all');await Promise.all([...f.catalog.tasks]);assert.equal(f.catalog.list().total,1);const id=hash('same');assert.equal(f.catalog.item(id).copies,2);assert.equal(f.catalog.list({library:'two'}).items[0].filename,'b.wav');
  await fs.unlink(path.join(f.roots.one,'a.wav'));const resolved=await f.catalog.resolve(id);assert.equal(resolved.item.rootId,'two');await resolved.file.close();await f.catalog.change('two',false);await assert.rejects(()=>f.catalog.resolve(id));await scan(f.catalog);assert.equal(f.catalog.list().total,0);await f.catalog.change('two',true);await Promise.all([...f.catalog.tasks]);assert.equal(f.catalog.list().total,1);
 }finally{await f.close();}
});
test('same path and same size changed bytes produce a new identity and never inherit playlist/favorites',async()=>{
 const f=await fixture();try{const file=path.join(f.roots.one,'song.wav');await fs.writeFile(file,'aaaa');await f.catalog.add('music');await Promise.all([...f.catalog.tasks]);const old=hash('aaaa'),p=await f.catalog.playlistCreate('保留');await f.catalog.playlistTrack(p,old,'add');await f.catalog.favorite(old,true);const stat=await fs.stat(file);await fs.writeFile(file,'bbbb');await fs.utimes(file,stat.atime,stat.mtime);await assert.rejects(()=>f.catalog.resolve(old));await scan(f.catalog);
  assert.equal(f.catalog.list().items[0].id,hash('bbbb'));assert.equal(f.catalog.list().items[0].favorite,false);assert.equal(f.catalog.list({playlist:p}).items[0].id,old);assert.equal(f.catalog.list({playlist:p}).items[0].available,false);
  await fs.writeFile(path.join(f.roots.one,'returned.wav'),'aaaa');await scan(f.catalog);assert.equal(f.catalog.list({playlist:p}).items[0].available,true);assert.equal(f.catalog.list({playlist:p}).items[0].favorite,true);
 }finally{await f.close();}
});
test('repeat scans reuse stored hashes for unchanged files and only read changed ones',async()=>{
 const f=await fixture();try{await fs.writeFile(path.join(f.roots.one,'a.wav'),'alpha');await fs.writeFile(path.join(f.roots.one,'b.wav'),'bravo');await f.catalog.add('music');await Promise.all([...f.catalog.tasks]);assert.equal(f.catalog.scan.hashedBytes,10);assert.equal(f.catalog.scan.reused,0);
  await scan(f.catalog);assert.equal(f.catalog.scan.reused,2);assert.equal(f.catalog.scan.hashedBytes,0);assert.equal(f.catalog.list().total,2);
  const stat=await fs.stat(path.join(f.roots.one,'a.wav'));await fs.writeFile(path.join(f.roots.one,'a.wav'),'ALPHA');await fs.utimes(path.join(f.roots.one,'a.wav'),stat.atime,stat.mtime);await scan(f.catalog);assert.equal(f.catalog.scan.reused,1);assert.equal(f.catalog.scan.hashedBytes,5);assert.equal(f.catalog.list().total,2);assert.equal(f.catalog.item(hash('ALPHA')).copies,1);assert.equal(f.catalog.state.items.some(i=>i.id===hash('alpha')&&!i.locations.length),true);
  await scan(f.catalog,{rehash:true});assert.equal(f.catalog.scan.reused,0);assert.equal(f.catalog.scan.hashedBytes,10);assert.equal(f.catalog.list().total,2);
 }finally{await f.close();}
});
test('playlist operations persist order, deduplicate membership, handle missing files and validate edits',async()=>{
 const f=await fixture();try{await fs.writeFile(path.join(f.roots.one,'a.wav'),'a');await fs.writeFile(path.join(f.roots.one,'b.wav'),'b');await fs.writeFile(path.join(f.roots.one,'v.webm'),'v');await f.catalog.add('all');await Promise.all([...f.catalog.tasks]);const p=await f.catalog.playlistCreate('歌单');await f.catalog.playlistTrack(p,hash('a'),'add');await f.catalog.playlistTrack(p,hash('b'),'add');await f.catalog.playlistTrack(p,hash('a'),'add');await f.catalog.playlistTrack(p,hash('b'),'up');assert.deepEqual(f.catalog.list({playlist:p}).items.map(i=>i.id),[hash('b'),hash('a')]);await f.catalog.playlistRename(p,'重命名');
  await assert.rejects(()=>f.catalog.playlistCreate(' '));await assert.rejects(()=>f.catalog.playlistTrack(p,hash('v'),'add'));await assert.rejects(()=>f.catalog.edit(hash('a'),{relative:'../escape'}));await assert.rejects(()=>f.catalog.edit(hash('a'),{title:''}));await f.catalog.edit(hash('a'),{title:'编辑'});await f.catalog.edit(hash('a'),{title:null});assert.equal(f.catalog.item(hash('a')).title,'a');
  await f.catalog.remove('one');assert.equal(f.catalog.list({playlist:p}).total,2);assert.equal(f.catalog.playlists()[0].available,0);const restored=new Catalog(f.context);await restored.init();assert.equal(restored.playlists()[0].name,'重命名');await restored.playlistTrack(p,hash('b'),'remove');assert.equal(restored.playlists()[0].count,1);await restored.playlistRemove(p);assert.equal(restored.playlists().length,0);assert.equal(await fs.readFile(path.join(f.roots.one,'a.wav'),'utf8'),'a');
 }finally{await f.close();}
});
test('v1 migration keeps original index, maps old IDs/favorites after hashing and survives restart',async()=>{
 const f=await fixture();try{await fs.writeFile(path.join(f.roots.one,'a.wav'),'a');const oldId=legacyId('one','a.wav'),v1=JSON.stringify({version:1,libraries:[{id:'one',name:'one',kind:'all',enabled:true}],items:[{id:oldId,rootId:'one',relative:'a.wav'}],favorites:[oldId]});await fs.writeFile(path.join(f.dataDir,'catalog-v1.json'),v1);
  const c=new Catalog(f.context);await c.init();assert.equal(c.state.legacy.length,1);await scan(c);assert.equal(c.item(oldId).id,hash('a'));assert.equal(c.list().items[0].favorite,true);assert.deepEqual(c.list().items[0].legacyIds,[oldId]);assert.equal(await fs.readFile(path.join(f.dataDir,'catalog-v1.json'),'utf8'),v1);const restored=new Catalog(f.context);await restored.init();assert.equal(restored.item(oldId).id,hash('a'));
 }finally{await f.close();}
});
test('cancel and file changes during hashing never commit a partial identity; in-flight edits survive a scan',async()=>{
 const f=await fixture();try{await fs.writeFile(path.join(f.roots.one,'a.wav'),'a');await f.catalog.add('music');await Promise.all([...f.catalog.tasks]);const original=f.catalog.hashFile.bind(f.catalog);let release,entered;const gate=new Promise(r=>release=r),ready=new Promise(r=>entered=r);f.catalog.hashFile=async(...args)=>{entered();await gate;return original(...args);};f.catalog.start({rehash:true});await ready;await f.catalog.edit(hash('a'),{title:'扫描中修改'});f.catalog.cancel();release();await Promise.all([...f.catalog.tasks]);assert.equal(f.catalog.item(hash('a')).title,'扫描中修改');assert.equal(f.catalog.state.items.length,1);
  f.catalog.hashFile=original;await scan(f.catalog);assert.equal(f.catalog.item(hash('a')).title,'扫描中修改');
  const host=f.context.host;let resolveCount=0;f.context.host=async(method,...args)=>{const value=await host(method,...args);if(method==='folders.resolve'&&args[1]==='a.wav'&&++resolveCount===2)await fs.writeFile(value,'changed while hashing');return value;};await scan(f.catalog,{rehash:true});assert.equal(f.catalog.scan.errors,1);assert.equal(f.catalog.state.items.length,1);assert.equal(f.catalog.state.items[0].id,hash('a'));await assert.rejects(()=>f.catalog.resolve(hash('a')));
 }finally{await f.close();}
});
test('shared playlists are authenticated read-only and do not expose disabled item metadata',async()=>{
 const f=await fixture(),s=new MediaServer(f.catalog,f.context);try{await fs.writeFile(path.join(f.roots.one,'a.wav'),'a');await f.catalog.add('music');await Promise.all([...f.catalog.tasks]);const p=await f.catalog.playlistCreate('歌单');await f.catalog.playlistTrack(p,hash('a'),'add');const state=await s.start(false),url='http://127.0.0.1:'+state.port;assert.equal((await fetch(url+'/api/playlists')).status,401);const auth=await fetch(url+'/api/session',{method:'POST',body:JSON.stringify({token:state.secret})}),headers={Cookie:auth.headers.get('set-cookie').split(';')[0]};assert.equal((await (await fetch(url+'/api/library?playlist='+p,{headers})).json()).items[0].id,hash('a'));assert.equal((await fetch(url+'/api/playlists',{method:'POST',headers})).status,405);await f.catalog.change('one',false);assert.equal((await (await fetch(url+'/api/library?playlist='+p,{headers})).json()).total,0);assert.equal((await (await fetch(url+'/api/playlists',{headers})).json())[0].count,0);
 }finally{await s.dispose();await f.close();}
});

test('completed files are visible, playable and checkpointed while a later file is still hashing',async()=>{
 const f=await fixture();let release;try{await fs.writeFile(path.join(f.roots.one,'a.wav'),'completed');await fs.writeFile(path.join(f.roots.one,'b.wav'),'unfinished');const original=f.catalog.hashFile.bind(f.catalog);let entered;const gate=new Promise(r=>release=r),ready=new Promise(r=>entered=r);let calls=0;
  f.catalog.hashFile=async(...args)=>{if(++calls===2){entered();await gate;}return original(...args);};await f.catalog.add('music');await ready;assert.equal(f.catalog.scan.running,true);assert.equal(f.catalog.list().total,1);const item=f.catalog.list().items[0],resolved=await f.catalog.resolve(item.id);await resolved.file.close();await f.catalog.scanJob.persist;const restart=new Catalog(f.context);await restart.init();assert.equal(restart.list().total,1);await restart.dispose();
  await f.catalog.edit(item.id,{title:'扫描中编辑'});await f.catalog.favorite(item.id,true);const p=await f.catalog.playlistCreate('扫描中歌单');await f.catalog.playlistTrack(p,item.id,'add');f.catalog.cancel();release();await Promise.all([...f.catalog.tasks]);await f.catalog.tail;const restored=new Catalog(f.context);await restored.init();assert.equal(restored.list().total,1);assert.equal(restored.list().items[0].title,'扫描中编辑');assert.equal(restored.list().items[0].favorite,true);assert.equal(restored.list({playlist:p}).items[0].id,item.id);await restored.dispose();
  f.catalog.hashFile=original;await scan(f.catalog);assert.equal(f.catalog.scan.reused,1);assert.equal(f.catalog.scan.hashedBytes,Buffer.byteLength('unfinished'));assert.equal(f.catalog.list().total,2);
 }finally{release?.();await f.close();}
});

test('cancel flushes completed pending files but never admits an unfinished file or deletes unvisited records',async()=>{
 const f=await fixture();let release;try{for(const name of ['a','b','c'])await fs.writeFile(path.join(f.roots.one,name+'.wav'),name);const original=f.catalog.hashFile.bind(f.catalog);let entered,calls=0;const gate=new Promise(r=>release=r),ready=new Promise(r=>entered=r);f.catalog.hashFile=async(...args)=>{if(++calls===3){entered();await gate;}return original(...args);};await f.catalog.add('music');await ready;f.catalog.cancel();release();await Promise.all([...f.catalog.tasks]);await f.catalog.scanJob.persist;assert.equal(f.catalog.list().total,2);const restored=new Catalog(f.context);await restored.init();assert.equal(restored.list().total,2);await restored.dispose();f.catalog.hashFile=original;await scan(f.catalog);assert.equal(f.catalog.scan.reused,2);assert.equal(f.catalog.list().total,3);
 }finally{release?.();await f.close();}
});

test('quiet scanning paces reads and unchanged scans do not read file content again',async()=>{
 const f=await fixture();try{const data=Buffer.alloc(8*1024*1024,7);await fs.writeFile(path.join(f.roots.one,'large.wav'),data);const started=performance.now();await f.catalog.add('music');await Promise.all([...f.catalog.tasks]);assert.ok(performance.now()-started>=750,'8 MiB must not be read as an unlimited burst');assert.equal(f.catalog.scan.speed,'quiet');assert.equal(f.catalog.scan.hashedBytes,data.length);assert.equal(f.catalog.list().items[0].id,hash(data));await scan(f.catalog);assert.equal(f.catalog.scan.hashedBytes,0);assert.equal(f.catalog.scan.reused,1);
 }finally{await f.close();}
});

test('pause stops further reads, speed can change and cancel wakes a paused scan',async()=>{
 const f=await fixture();try{await fs.writeFile(path.join(f.roots.one,'large.wav'),Buffer.alloc(4*1024*1024,3));await f.catalog.add('music');for(let n=0;n<300&&!f.catalog.scan.hashedBytes;n++)await new Promise(r=>setTimeout(r,2));assert.ok(f.catalog.scan.hashedBytes>0);assert.equal(f.catalog.pause().paused,true);await new Promise(r=>setTimeout(r,50));const held=f.catalog.scan.hashedBytes;await new Promise(r=>setTimeout(r,100));assert.equal(f.catalog.scan.hashedBytes,held);assert.throws(()=>f.catalog.setScanSpeed('bad'),/速度无效/);f.catalog.setScanSpeed('unlimited');assert.equal(f.catalog.resume().paused,false);await Promise.all([...f.catalog.tasks]);assert.equal(f.catalog.list().total,1);assert.equal(f.catalog.scan.speed,'unlimited');f.catalog.start({rehash:true});f.catalog.pause();f.catalog.cancel();await Promise.all([...f.catalog.tasks]);assert.equal(f.catalog.scan.running,false);assert.equal(f.catalog.scan.paused,false);
 }finally{await f.close();}
});

test('a replacement scan waits for the cancelled reader and never hashes two files concurrently',async()=>{
 const f=await fixture();let release;try{await fs.writeFile(path.join(f.roots.one,'a.wav'),'one');const original=f.catalog.hashFile.bind(f.catalog);let entered,calls=0,active=0,maximum=0;const gate=new Promise(r=>release=r),ready=new Promise(r=>entered=r);f.catalog.hashFile=async(...args)=>{active++;maximum=Math.max(maximum,active);try{if(++calls===1){entered();await gate;}return await original(...args);}finally{active--;}};await f.catalog.add('music');await ready;f.catalog.start();await new Promise(r=>setTimeout(r,20));assert.equal(calls,1);release();await Promise.all([...f.catalog.tasks]);assert.equal(maximum,1);assert.equal(f.catalog.list().total,1);
 }finally{release?.();await f.close();}
});

test('progress checkpoints avoid rewriting the index for each completed file',async()=>{
 const f=await fixture();try{for(let n=0;n<40;n++)await fs.writeFile(path.join(f.roots.one,n+'.wav'),'file '+n);const original=f.catalog.save.bind(f.catalog);let writes=0;f.catalog.save=()=>{writes++;return original();};f.catalog.setScanSpeed('unlimited');await f.catalog.add('music');await Promise.all([...f.catalog.tasks]);assert.equal(f.catalog.list().total,40);assert.ok(writes<=4,'checkpoints are time based, not one disk write per file');
 }finally{await f.close();}
});

test('pause publishes a completed pending batch and a saving error stops further scan work',async()=>{
 const f=await fixture();let release;try{for(const name of ['a','b','c'])await fs.writeFile(path.join(f.roots.one,name+'.wav'),name);const original=f.catalog.hashFile.bind(f.catalog);let entered,calls=0;const gate=new Promise(r=>release=r),ready=new Promise(r=>entered=r);f.catalog.hashFile=async(...args)=>{if(++calls===3){entered();await gate;}return original(...args);};await f.catalog.add('music');await ready;f.catalog.pause();assert.equal(f.catalog.list().total,2);await f.catalog.scanJob.persist;const restored=new Catalog(f.context);await restored.init();assert.equal(restored.list().total,2);await restored.dispose();f.catalog.cancel();release();await Promise.all([...f.catalog.tasks]);
  f.catalog.hashFile=original;const save=f.catalog.save.bind(f.catalog);f.catalog.save=()=>Promise.reject(Error('disk unavailable'));f.catalog.start({rehash:true});await Promise.all([...f.catalog.tasks]);assert.equal(f.catalog.scan.running,false);assert.match(f.catalog.scan.error,/保存失败/);f.catalog.save=save;
 }finally{release?.();await f.close();}
});

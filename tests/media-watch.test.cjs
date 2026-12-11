const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{createHash}=require('node:crypto');
const {WatchStore}=require('../plugins/media/backend/watch.cjs'),{Catalog}=require('../plugins/media/backend/catalog.cjs');
const id=n=>createHash('sha256').update(String(n)).digest('hex');
test('watch records commit atomically, survive restart, reject corrupt/unknown data and invalid external input',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'wb-watch-'));try{
 const store=new WatchStore(dir);await store.init();await Promise.all([store.set(id(1),{position:32,duration:100,watched:false}),store.set(id(2),{position:0,duration:100,watched:true})]);
 const restored=new WatchStore(dir);await restored.init();assert.equal(restored.get(id(1)).position,32);assert.equal(restored.get(id(2)).watched,true);
 await assert.rejects(()=>store.set(id(1),{position:Infinity,duration:1,watched:false}));await assert.rejects(()=>store.set(id(1),{position:1,duration:1,watched:false,unknown:1}));
 await fs.mkdir(store.file+'.tmp');await assert.rejects(()=>store.set(id(1),{position:99,duration:100,watched:false}));assert.equal(store.get(id(1)).position,32);await fs.rmdir(store.file+'.tmp');
 await fs.writeFile(store.file,JSON.stringify({version:99,entries:{}}));await assert.rejects(()=>new WatchStore(dir).init());assert.equal(JSON.parse(await fs.readFile(store.file,'utf8')).version,99);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
test('natural episode ordering and watch filtering precede pagination; read-only lists do not expose desktop history',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'wb-watch-list-'));try{
 const catalog=new Catalog({dataDir:dir});await catalog.init();catalog.state.libraries=[{id:'root',enabled:true}];
 for(let n=1;n<=65;n++)catalog.state.items.push({id:id(n),defaults:{kind:'video',title:'剧集 E'+n,artist:'',album:''},overrides:{},locations:[{rootId:'root',relative:'episode'+n+'.webm'}]});
 catalog.reindex();assert.deepEqual(catalog.list().items.slice(0,3).map(i=>i.title),['剧集 E1','剧集 E2','剧集 E3']);
 await catalog.watch.set(id(65),{position:24,duration:100,watched:false});await catalog.watch.set(id(2),{position:0,duration:100,watched:true});
 assert.equal(catalog.list({watchFilter:'continue'}).items[0].id,id(65));assert.equal(catalog.list({watchFilter:'watched'}).items[0].id,id(2));assert.equal(catalog.list({watchFilter:'unwatched'}).total,64);
 assert.equal('watch' in catalog.list({readOnly:true}).items[0],false);
 catalog.state.libraries[0].enabled=false;assert.throws(()=>catalog.item(id(65)));assert.equal(catalog.list({watchFilter:'continue'}).total,0);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
test('watch write size is bounded before commit, preserving previous disk and memory state',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'wb-watch-size-'));try{const store=new WatchStore(dir);await store.init();await store.set(id(0),{position:1,duration:2,watched:false});const before=await fs.readFile(store.file,'utf8');
 for(let n=1;n<50000;n++)store.entries[id(n)]={position:604799.9999999999,duration:604799.9999999999,watched:false,updatedAt:Number.MAX_SAFE_INTEGER};
 await assert.rejects(()=>store.set(id(0),{position:2,duration:2,watched:true}),/8 MiB/);
 assert.equal(store.get(id(0)).position,1);assert.equal(await fs.readFile(store.file,'utf8'),before);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});

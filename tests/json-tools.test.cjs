const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {Registry}=require('../electron/plugin-registry.cjs');
const code=require('esbuild').buildSync({entryPoints:[path.join(__dirname,'../plugin-sources/json-tools/compare.ts')],bundle:true,platform:'node',format:'cjs',write:false}).outputFiles[0].text;
const sandbox={module:{exports:{}}};vm.runInNewContext(code,sandbox);const {compareJSON}=sandbox.module.exports;
test('JSON comparison ignores recursive object order but preserves arrays, types, and missing fields',()=>{
 assert.equal(compareJSON('{"a":1,"b":{"x":true,"y":null}}','{"b":{"y":null,"x":true},"a":1}').equal,true);
 for(const [a,b,kind] of [['{"a":null}','{}','left-only'],['{}','{"a":null}','right-only'],['1','"1"','type'],['[1,2]','[2,1]','value'],['{"a":"x"}','{"a":"y"}','value'],['[null]','[]','left-only']])assert.equal(compareJSON(a,b).differences[0].kind,kind);
 assert.equal(compareJSON('{"__proto__":{"a":1},"constructor":2}','{"constructor":2,"__proto__":{"a":1}}').equal,true);
 assert.equal(compareJSON('{"a.b":{"x[y]":1}}','{"a.b":{"x[y]":2}}').differences[0].path,'$["a.b"]["x[y]"]');
});
test('JSON numbers retain exact precision and normalize equivalent decimal representations',()=>{
 assert.equal(compareJSON('9007199254740992','9007199254740993').equal,false);
 for(const [a,b] of [['1','1.0'],['1000','1e3'],['0','-0'],['0.01','1e-2'],['1e400','10e399']])assert.equal(compareJSON(a,b).equal,true);
 assert.equal(compareJSON('1e400','2e400').equal,false);
});
test('JSON parsing rejects duplicates, invalid syntax and excessive input without quoting content',()=>{
 for(const value of ['','{"a":1,}','{"a":1,"\\u0061":2}',' '.repeat(1024*1024+1),'['.repeat(66)+'0'+']'.repeat(66)])assert.throws(()=>compareJSON(value,'{}'));
 assert.throws(()=>compareJSON('{}','{"secret-value": nope}'),e=>e.message.startsWith('右侧：')&&!e.message.includes('secret-value'));
 assert.equal(compareJSON('"\\\"中文\\n"','"\\\"中文\\n"').equal,true);
});
test('JSON difference output is bounded and reports truncation via total',()=>{
 const a=Object.fromEntries(Array.from({length:1100},(_,i)=>['k'+i,i]));const result=compareJSON(JSON.stringify(a),'{}');assert.equal(result.total,1100);assert.equal(result.differences.length,1000);
});
test('JSON plugin installs, updates, restarts and uninstalls with data preserved and no permissions',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'wb-json-tools-'));
 try{const pkg=JSON.parse(await fs.readFile(path.join(__dirname,'../plugin-packages/json-tools-1.0.0.wbplugin'),'utf8'));let registry=new Registry(path.join(root,'packages'));await registry.init();await registry.install(pkg);assert.equal(registry.get('json-tools').permissions.length,0);assert.match((await registry.asset('json-tools','worker.js')).toString(),/importScripts/);await fs.mkdir(path.join(root,'plugin-data/json-tools'),{recursive:true});await fs.writeFile(path.join(root,'plugin-data/json-tools/keep'),'keep');await registry.install({...pkg,manifest:{...pkg.manifest,version:'1.0.1'}});registry=new Registry(path.join(root,'packages'));await registry.init();assert.equal(registry.get('json-tools').version,'1.0.1');await registry.remove('json-tools');assert.equal(await fs.readFile(path.join(root,'plugin-data/json-tools/keep'),'utf8'),'keep');}finally{await fs.rm(root,{recursive:true,force:true});}
});

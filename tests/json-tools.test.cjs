const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {Registry}=require('../electron/plugin-registry.cjs');
const inputCode=require('esbuild').buildSync({entryPoints:[path.join(__dirname,'../plugin-sources/json-tools/input.ts')],bundle:true,platform:'node',format:'cjs',write:false}).outputFiles[0].text;
const inputSandbox={module:{exports:{}}};vm.runInNewContext(inputCode,inputSandbox);const {InputBuffer,MAX_INPUT}=inputSandbox.module.exports;
test('large input keeps full comparison content while bounding the displayed preview',()=>{
 const buffer=new InputBuffer(),left='{"value":"'+'x'.repeat(900000)+'"}';buffer.insert(left,0,0);
 assert.equal(buffer.large,true);assert.equal(buffer.preview.length,8000);assert.equal(buffer.value,left);
 const right=left.slice(0,-3)+'y"}';assert.equal(compareJSON(buffer.value,right).equal,false);
 buffer.insert('{"replacement":true}',0,8000);assert.equal(buffer.large,false);assert.equal(buffer.value,'{"replacement":true}');
});
test('input limits preserve existing content and respect selected text replacement',()=>{
 const buffer=new InputBuffer();buffer.set('abcd');buffer.insert('XY',1,3);assert.equal(buffer.value,'aXYd');
 assert.throws(()=>buffer.insert('x'.repeat(MAX_INPUT),0,0));assert.equal(buffer.value,'aXYd');
 buffer.set('x'.repeat(MAX_INPUT));assert.throws(()=>buffer.insert('x'.repeat(MAX_INPUT+1),0,8000));assert.equal(buffer.value.length,MAX_INPUT);
 buffer.set('');assert.equal(buffer.preview,'');assert.equal(buffer.large,false);
});
test('20 Mi character boundary accepts complete JSON and detects differences at the end',()=>{
 assert.equal(MAX_INPUT,20*1024*1024);
 const left='"'+'x'.repeat(MAX_INPUT-2)+'"',right=left.slice(0,-2)+'y"';
 const buffer=new InputBuffer();buffer.set(left);assert.equal(buffer.preview.length,8000);
 assert.equal(compareJSON(buffer.value,left).equal,true);
 assert.equal(compareJSON(buffer.value,right).equal,false);
 assert.throws(()=>compareJSON(left+' ',left),/20 Mi/);
 assert.throws(()=>buffer.set(left+' '),/原内容已保留/);assert.equal(buffer.value,left);
});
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
 for(const value of ['','{"a":1,}','{"a":1,"\\u0061":2}',' '.repeat(MAX_INPUT+1),'['.repeat(66)+'0'+']'.repeat(66)])assert.throws(()=>compareJSON(value,'{}'));
 assert.throws(()=>compareJSON('{}','{"secret-value": nope}'),e=>e.message.startsWith('右侧：')&&!e.message.includes('secret-value'));
 assert.equal(compareJSON('"\\\"中文\\n"','"\\\"中文\\n"').equal,true);
});
test('JSON difference output is bounded and reports truncation via total',()=>{
 const a=Object.fromEntries(Array.from({length:1100},(_,i)=>['k'+i,i]));const result=compareJSON(JSON.stringify(a),'{}');assert.equal(result.total,1100);assert.equal(result.differences.length,1000);
});
test('JSON plugin installs, updates, restarts and uninstalls with data preserved and no permissions',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'wb-json-tools-'));
 try{const pkg=JSON.parse(await fs.readFile(path.join(__dirname,'../plugin-packages/json-tools-1.0.2.wbplugin'),'utf8'));let registry=new Registry(path.join(root,'packages'));await registry.init();await registry.install({...pkg,manifest:{...pkg.manifest,version:'1.0.0'}});assert.equal(registry.get('json-tools').permissions.length,0);assert.match((await registry.asset('json-tools','worker.js')).toString(),/importScripts/);await fs.mkdir(path.join(root,'plugin-data/json-tools'),{recursive:true});await fs.writeFile(path.join(root,'plugin-data/json-tools/keep'),'keep');await registry.install({...pkg,manifest:{...pkg.manifest,version:'1.0.2'}});registry=new Registry(path.join(root,'packages'));await registry.init();assert.equal(registry.get('json-tools').version,'1.0.2');await registry.remove('json-tools');assert.equal(await fs.readFile(path.join(root,'plugin-data/json-tools/keep'),'utf8'),'keep');}finally{await fs.rm(root,{recursive:true,force:true});}
});

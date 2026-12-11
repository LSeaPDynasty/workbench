const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const load=()=>{const context=vm.createContext({});vm.runInContext(fs.readFileSync(path.join(__dirname,'../plugins/git/runtime.js'),'utf8'),context);return context.PluginRuntime.createClient;};
const initial={theme:'dark',file:null,capabilities:['backend.request','backend.governance'],capabilityVersions:{'backend.governance':1}};
test('packaged client gates capabilities before backend calls and shares initialization',async()=>{
 const create=load();let calls=0,boots=0;const old=create({initial:async()=>({theme:'light'}),backend:{request:async()=>{calls++;}}});await assert.rejects(()=>old.request('write'),/升级主体/);assert.equal(calls,0);
 const client=create({initial:async()=>{boots++;return initial;},backend:{request:async(method,args)=>{calls++;return {method,args};}}});const [a,b]=await Promise.all([client.request('one',[1]),client.request('two',[])]);assert.equal(boots,1);assert.equal(calls,2);assert.equal(a.method,'one');assert.equal(b.method,'two');
});
test('packaged client preserves stable error metadata and never retries writes',async()=>{
 const create=load();let calls=0;const client=create({initial:async()=>initial,backend:{request:async()=>{calls++;throw Object.assign(Error('internal'),{code:'TIMEOUT',requestId:'test-id'});}}});await assert.rejects(()=>client.request('write'),e=>e.code==='TIMEOUT'&&e.requestId==='test-id'&&e.message.includes('核对执行结果'));assert.equal(calls,1);
});

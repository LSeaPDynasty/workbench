const path=require('node:path'),fs=require('node:fs/promises');
class BackendManager{
 constructor({registry,dataDir,fork,host,requestTimeoutMs=150000}){Object.assign(this,{registry,dataDir,fork,host,requestTimeoutMs});this.jobs=new Map();this.sequence=0;this.admitted=new Map();this.failures=new Map();}
 async ensure(id){
  const manifest=this.registry.get(id);if(!manifest.backend||!manifest.permissions.includes('native.backend'))throw Error('此插件没有本机后台权限');
  const existing=this.jobs.get(id);if(existing){if(existing.stopping||existing.generation!==manifest.folder){this.stop(id);await existing.stopped;return this.ensure(id);}await existing.ready;return existing;}
  const failure=this.failures.get(id);if(failure?.until>Date.now())throw Object.assign(Error('插件后台连续失败，请稍后重试'),{code:'BACKOFF'});
  const job={pending:new Map(),generation:manifest.folder,stopping:false};job.stopped=new Promise(resolve=>{job.resolveStopped=resolve;});this.jobs.set(id,job);
  job.ready=this.launch(id,manifest,job);await job.ready;return job;
 }
 async launch(id,manifest,job){
  try{
   const entry=await this.registry.backendPath(id),dataDir=path.join(this.dataDir,id);await fs.mkdir(dataDir,{recursive:true});
   if(this.jobs.get(id)!==job||this.registry.get(id).folder!==manifest.folder)throw Error('插件后台已停止');
   job.child=this.fork(path.join(__dirname,'backend-runner.cjs'),[],{serviceName:'Plugin: '+manifest.name,stdio:'ignore'});
   await new Promise((resolve,reject)=>{
    job.rejectReady=reject;job.timer=setTimeout(()=>{reject(Error('插件后台启动超时'));this.stop(id);},15000);
    job.child.on('message',message=>{
     if(this.jobs.get(id)!==job)return;
     if(message.type==='ready'){clearTimeout(job.timer);resolve();}
     else if(message.type==='fatal'){reject(Error(message.error||'插件后台启动失败'));this.stop(id);}
     else if(message.type==='result'){const call=job.pending.get(message.id);if(call){job.pending.delete(message.id);clearTimeout(call.timer);if(call.governed&&Buffer.byteLength(JSON.stringify(message.data)??'null')>8*1024*1024)call.reject(Object.assign(Error('后台结果超过 8 MiB'),{code:'RESULT_TOO_LARGE'}));else message.error?call.reject(Object.assign(Error(message.error),{code:message.code||'PLUGIN_ERROR'})):call.resolve(message.data);}}
     else if(message.type==='host'){void (async()=>{try{if(this.registry.get(id).folder!==job.generation||job.stopping)throw Error('插件后台正在停止');const data=await this.host(id,message.method,message.args,()=>{if(this.jobs.get(id)!==job||job.stopping||this.registry.get(id).folder!==job.generation)throw Error('插件后台已停止');});if(this.jobs.get(id)===job&&!job.stopping)this.post(id,job,{type:'hostResult',id:message.id,data});}catch(error){if(this.jobs.get(id)===job)this.post(id,job,{type:'hostResult',id:message.id,error:error.message});}})();}
     else if(message.type==='stopped')this.finish(id,job);
    });
    job.child.on('exit',()=>this.finish(id,job));job.child.on('error',()=>this.finish(id,job));
    this.post(id,job,{type:'boot',pluginId:id,entry,dataDir,governed:manifest.apiVersion===2||!!manifest.requirements?.capabilities.includes('backend.governance')});
   });return job;
  }catch(error){this.finish(id,job);throw error;}
 }
 diagnostics(){return [...this.jobs].map(([id,job])=>({id,state:job.stopping?'stopping':'running',pending:job.pending.size}));}
 cancel(id,key){if(typeof key!=='string'||!key||key.length>100)throw Object.assign(Error('取消标识无效'),{code:'INVALID_INPUT'});const job=this.jobs.get(id);if(!job)return false;for(const [requestId,call]of job.pending){if(call.key===key){this.post(id,job,{type:'cancel',id:requestId});return true;}}return false;}
 async request(id,method,args,options={}){
  const manifest=this.registry.get(id),governed=manifest.apiVersion===2||manifest.requirements?.capabilities.includes('backend.governance');
  if(options===null||typeof options!=='object'||(options.requestKey!==undefined&&(typeof options.requestKey!=='string'||!options.requestKey||options.requestKey.length>100)))throw Object.assign(Error('请求选项无效'),{code:'INVALID_INPUT'});
  const count=this.admitted.get(id)||0;if(governed&&(count>=16||(this.jobs.get(id)?.pending.size||0)>=16))throw Object.assign(Error('后台请求繁忙'),{code:'BUSY'});this.admitted.set(id,count+1);
  try{return await this.execute(id,method,args,options,governed);}finally{const n=(this.admitted.get(id)||1)-1;if(n)this.admitted.set(id,n);else this.admitted.delete(id);}
 }
 async execute(id,method,args,options,governed){
  if(typeof method!=='string'||!method||method.length>100||!Array.isArray(args)||Buffer.byteLength(JSON.stringify(args))>65536)throw Object.assign(Error('后台请求参数无效'),{code:'INVALID_INPUT'});
  const job=await this.ensure(id);if(this.jobs.get(id)!==job||job.stopping)throw Error('插件后台已停止');
  if(governed&&job.pending.size>=16)throw Object.assign(Error('后台请求繁忙'),{code:'BUSY'});
  if(options.requestKey&&[...job.pending.values()].some(call=>call.key===options.requestKey))throw Object.assign(Error('请求标识重复'),{code:'INVALID_INPUT'});
  return new Promise((resolve,reject)=>{const requestId=++this.sequence;const timer=setTimeout(()=>{if(!governed)job.pending.delete(requestId);reject(Object.assign(Error('插件后台请求超时'),{code:'TIMEOUT'}));},this.requestTimeoutMs);job.pending.set(requestId,{resolve,reject,timer,key:options.requestKey,governed});this.post(id,job,{type:'request',id:requestId,method,args});});
 }
 post(id,job,message){if(job.finished)return false;try{job.child.postMessage(message);return true;}catch{this.finish(id,job);return false;}}
 finish(id,job){
  if(job.finished)return;job.finished=true;if(!job.stopping){const old=this.failures.get(id),count=old&&Date.now()-old.at<60000?old.count+1:1;this.failures.set(id,{count,at:Date.now(),until:count>=3?Date.now()+Math.min(30000,5000*2**Math.min(count-3,3)):0});}
  if(this.jobs.get(id)===job)this.jobs.delete(id);clearTimeout(job.timer);clearTimeout(job.killTimer);job.rejectReady?.(Error('插件后台已停止'));
  for(const call of job.pending.values()){clearTimeout(call.timer);call.reject(Error('插件后台已停止'));}job.pending.clear();job.resolveStopped();job.child?.kill();
 }
 stop(id){const job=this.jobs.get(id);if(!job||job.stopping)return;job.stopping=true;for(const call of job.pending.values()){clearTimeout(call.timer);call.reject(Error('插件后台已停止'));}job.pending.clear();if(job.child){this.post(id,job,{type:'stop'});job.killTimer=setTimeout(()=>this.finish(id,job),2000);job.killTimer.unref?.();}else this.finish(id,job);}
 dispose(){for(const id of this.jobs.keys())this.stop(id);}
 async shutdown(){const jobs=[...this.jobs.values()];this.dispose();await Promise.all(jobs.map(job=>job.stopped));}
}
module.exports={BackendManager};

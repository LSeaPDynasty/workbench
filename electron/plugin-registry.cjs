const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash,randomUUID} = require('node:crypto');
const HOST_VERSION=require('../package.json').version;
const {CAPABILITIES,CAPABILITY_VERSIONS,newer,compatible:isCompatible}=require('./plugin-contracts.cjs');
const compatible=value=>isCompatible(value,HOST_VERSION);
const PERMISSIONS = new Set(['folders.read', 'file.receive', 'git.manage', 'native.backend', 'browser.open', 'network.proxy']);
function safeRelative(name) {
  if (typeof name !== 'string' || name.length > 240 || name.includes('\\') || name.includes(':') || name.includes('\0') || /[<>"|?*\x01-\x1f]/.test(name) || name.startsWith('/') || name.split('/').some(x => !x || x === '.' || x === '..' || /[. ]$/.test(x) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(x))) throw Error('无效的插件路径');
  return name;
}
function validatePackage(pkg) {
  if(Buffer.byteLength(JSON.stringify(pkg)??'')>6*1024*1024)throw Error('插件包超过 6 MiB');
  const m = pkg?.manifest;
  if (!m || typeof m.id!=='string' || typeof m.version!=='string' || !/^[a-z][a-z0-9-]{1,40}$/.test(m.id) || typeof m.name !== 'string' || !m.name.trim() || m.name.length > 40 || !/^\d+\.\d+\.\d+$/.test(m.version) || ![1,2].includes(m.apiVersion)) throw Error('插件信息或 API 版本无效');
  if(!compatible(m))throw Object.assign(Error('插件需要更新的宿主或能力'),{code:'INCOMPATIBLE_HOST'});
  safeRelative(m.entry);
  if (!Array.isArray(m.permissions) || m.permissions.some(x=>!PERMISSIONS.has(x))) throw Error('不支持的插件权限');
  if (m.fileTypes !== undefined && (!Array.isArray(m.fileTypes) || m.fileTypes.length > 50 || m.fileTypes.some(x=>typeof x!=='string'||!/^\.[a-z0-9]{1,12}$/.test(x)))) throw Error('文件类型无效');
  if (m.fileTypes?.length && !m.permissions.includes('file.receive')) throw Error('缺少接收文件权限');
  if (!pkg.files || typeof pkg.files !== 'object' || Array.isArray(pkg.files)) throw Error('插件文件缺失');
  const keys=Object.keys(pkg.files), seen=new Set();let total=0;
  if (!keys.length || keys.length > 100) throw Error('插件文件数量超限');
  for (const k of keys) {
    safeRelative(k);const lower=k.toLowerCase();if(lower==='package.wbplugin')throw Error('插件资源使用保留文件名');if(seen.has(lower))throw Error('重复文件名');seen.add(lower);
    if (typeof pkg.files[k]!=='string')throw Error('文件内容无效');total+=Buffer.byteLength(pkg.files[k]);
  }
  for(const k of seen)for(const other of seen)if(other.startsWith(k+'/'))throw Error('插件文件与目录冲突');
  if(total>5*1024*1024 || !Object.hasOwn(pkg.files,m.entry))throw Error('入口缺失或插件包过大');
  if(m.backend!==undefined){safeRelative(m.backend);if(!m.backend.startsWith('backend/')||!m.backend.endsWith('.cjs')||!Object.hasOwn(pkg.files,m.backend)||!m.permissions.includes('native.backend'))throw Error('后台入口或本机代码权限无效');}
  if(m.permissions.includes('native.backend')&&!m.backend)throw Error('缺少后台入口');
  return {id:m.id,name:m.name.trim(),version:m.version,apiVersion:m.apiVersion,...(m.requirements?{requirements:m.requirements}:{}),entry:m.entry,permissions:[...new Set(m.permissions)],fileTypes:m.fileTypes||[],...(m.backend?{backend:m.backend}:{})};
}
const digest=value=>createHash('sha256').update(value).digest('hex');
class Registry {
  constructor(dir){this.dir=path.resolve(dir);this.items=new Map();this.tail=Promise.resolve();this.diagnostics=[];}
  async atomic(name,data){const target=path.join(this.dir,name),tmp=target+'.tmp';await fs.writeFile(tmp,JSON.stringify(data,null,2));await fs.rename(tmp,target);}
  parse(data){if(Array.isArray(data))return data;if(data?.schemaVersion!==1||!Array.isArray(data.items))throw Error('插件注册表版本或结构不支持');return data.items;}
  async init(){
    await fs.mkdir(this.dir,{recursive:true});let data=[];
    try{data=this.parse(JSON.parse(await fs.readFile(path.join(this.dir,'registry.json'),'utf8')));}catch(e){if(e.code!=='ENOENT')throw Error('插件注册表损坏或版本不支持；请保留原文件并从 registry.backup.json 恢复');}
    const ids=new Set();for(const item of data){
      if(!item||typeof item.id!=='string'||!/^[a-z][a-z0-9-]{1,40}$/.test(item.id)||typeof item.folder!=='string'||!/^\d+\.\d+\.\d+-[a-f0-9-]+$/.test(item.folder)||ids.has(item.id))throw Error('插件注册表条目无效或重复');ids.add(item.id);
      try{const raw=await fs.readFile(path.join(this.dir,item.id,item.folder,'package.wbplugin'));if(item.digest&&digest(raw)!==item.digest)throw Error('包摘要不一致');const pkg=JSON.parse(raw.toString('utf8')),manifest=validatePackage(pkg);if(manifest.id!==item.id)throw Error('插件身份不一致');this.items.set(item.id,{...manifest,folder:item.folder,enabled:item.enabled!==false,digest:digest(raw)});await this.verify(item.id);}
      catch{this.items.set(item.id,{id:item.id,name:typeof item.name==='string'?item.name.slice(0,40):item.id,version:typeof item.version==='string'&&/^\d+\.\d+\.\d+$/.test(item.version)?item.version:'0.0.0',folder:item.folder,permissions:[],fileTypes:[],enabled:false,broken:true});this.diagnostics.push({id:item.id,code:'PACKAGE_CORRUPT'});}
    }
    await this.recover();
  }
  list(){return [...this.items.values()].map(({folder,digest,...m})=>m);}
  get(id){const item=this.items.get(id);if(!item||!item.enabled||item.broken)throw Object.assign(Error('插件未启用或文件损坏'),{code:item?.broken?'PACKAGE_CORRUPT':'PLUGIN_DISABLED'});return item;}
  async save(){const target=path.join(this.dir,'registry.json');try{const raw=await fs.readFile(target);this.parse(JSON.parse(raw.toString('utf8')));await this.atomic('registry.backup.json',JSON.parse(raw.toString('utf8')));}catch(e){if(e.code!=='ENOENT')throw e;}await this.atomic('registry.json',{schemaVersion:1,items:[...this.items.values()]});}
  async recover(){let log;try{log=JSON.parse(await fs.readFile(path.join(this.dir,'install-journal.json'),'utf8'));}catch(e){if(e.code==='ENOENT')return;throw Error('插件安装日志损坏');}
    if(log.schemaVersion!==1||typeof log.id!=='string'||!/^[a-z][a-z0-9-]{1,40}$/.test(log.id)||typeof log.folder!=='string'||!/^\d+\.\d+\.\d+-[a-f0-9-]+$/.test(log.folder))throw Error('插件安装日志无效');
    if(this.items.get(log.id)?.folder!==log.folder){const dest=path.resolve(this.dir,log.id,log.folder);if(!dest.startsWith(this.dir+path.sep))throw Error('安装清理路径无效');const parent=await fs.realpath(path.join(this.dir,log.id)).catch(()=>null);if(parent&&parent!==path.join(this.dir,log.id))throw Error('安装清理路径无效');await fs.rm(dest,{recursive:true,force:true});}
    await fs.rm(path.join(this.dir,'install-journal.json'),{force:true});
  }
  async verify(id,resource){const m=this.items.get(id);if(!m||m.broken)throw Error('插件文件损坏');const base=await fs.realpath(path.join(this.dir,id,m.folder));if(base!==path.join(this.dir,id,m.folder))throw Error('插件路径无效');const raw=await fs.readFile(path.join(base,'package.wbplugin'));if(digest(raw)!==m.digest)throw Error('插件包摘要不一致');const pkg=JSON.parse(raw.toString('utf8'));validatePackage(pkg);if(resource&&!Object.hasOwn(pkg.files,resource))throw Error('插件资源未声明');for(const [name,content]of Object.entries(pkg.files).filter(([name])=>!resource||name===resource)){const target=await fs.realpath(path.join(base,name));if(!target.startsWith(base+path.sep)||digest(await fs.readFile(target))!==digest(Buffer.from(content)))throw Error('插件资源损坏，请重新安装');}return base;}
  serial(fn){const next=this.tail.then(fn);this.tail=next.catch(()=>{});return next;}
  install(pkg,options={}){return this.serial(async()=>{await this.recover();const m=validatePackage(pkg);const previous=this.items.get(m.id);const folder=m.version+'-'+randomUUID(),dest=path.join(this.dir,m.id,folder);await this.atomic('install-journal.json',{schemaVersion:1,id:m.id,folder,phase:'staging'});const parent=path.join(this.dir,m.id);await fs.mkdir(parent,{recursive:true});if(await fs.realpath(parent)!==parent)throw Error('插件安装目录不可为链接');await fs.mkdir(dest,{recursive:true});
    await fs.writeFile(path.join(dest,'package.wbplugin'),JSON.stringify(pkg));
    for(const [name,content] of Object.entries(pkg.files)){const out=path.join(dest,name);await fs.mkdir(path.dirname(out),{recursive:true});await fs.writeFile(out,content);}
    await options.beforeCommit?.();
    this.items.set(m.id,{...m,folder,digest:digest(Buffer.from(JSON.stringify(pkg))),enabled:options.preserveEnabled&&previous?previous.enabled:true});try{await this.save();}catch(e){if(previous)this.items.set(m.id,previous);else this.items.delete(m.id);throw e;}await fs.rm(path.join(this.dir,'install-journal.json'),{force:true}).catch(()=>this.diagnostics.push({id:m.id,code:'CLEANUP_PENDING'}));return m;
  });}
  setEnabled(id,enabled){return this.serial(async()=>{const item=this.items.get(id);if(!item||typeof enabled!=='boolean')throw Error('无效的插件');if(enabled&&item.broken)throw Object.assign(Error('插件文件损坏，请从文件重新安装'),{code:'PACKAGE_CORRUPT'});const old=item.enabled;item.enabled=enabled;try{await this.save();}catch(e){item.enabled=old;throw e;}});}
  remove(id){return this.serial(async()=>{const old=this.items.get(id);this.items.delete(id);try{await this.save();}catch(e){if(old)this.items.set(id,old);throw e;}});}
  handlers(name){const base=path.basename(name).toLowerCase();const ext=path.extname(base)||(/^\.[a-z0-9]+$/.test(base)?base:'');return this.list().filter(m=>m.enabled&&m.fileTypes.includes(ext));}
  async backendPath(id){const m=this.get(id);if(!m.backend)throw Error('此插件没有后台入口');const base=await this.verify(id),file=await fs.realpath(path.join(base,m.backend));const relative=path.relative(base,file);if(relative.startsWith('..')||path.isAbsolute(relative))throw Error('后台路径无效');return file;}
  async asset(id,rel){const m=this.get(id);safeRelative(rel);const base=await this.verify(id,rel);const file=await fs.realpath(path.join(base,rel));const relative=path.relative(base,file);if(relative.startsWith('..')||path.isAbsolute(relative)||rel==='package.wbplugin'||rel.toLowerCase().startsWith('backend/'))throw Error('禁止访问');return fs.readFile(file);}
}
module.exports={Registry,validatePackage,safeRelative,newer,compatible,CAPABILITIES,CAPABILITY_VERSIONS};

const {createHash}=require('node:crypto');
const {validatePackage,newer,compatible}=require('./plugin-registry.cjs');
const API='https://api.github.com/repos/LSeaPDynasty/workbench';
function catalogAssets(assets){
 const items=new Map();
 for(const asset of assets){
  const match=/^([a-z][a-z0-9-]{1,40})-(\d+\.\d+\.\d+)\.wbplugin$/.exec(asset.name||'');
  if(!match||!Number.isSafeInteger(asset.id)||asset.id<=0||!Number.isSafeInteger(asset.size)||asset.size<=0||asset.size>6*1024*1024||!/^sha256:[a-f0-9]{64}$/.test(asset.digest||''))continue;
  const [,id,version]=match;
  if(items.has(id)&&!newer(version,items.get(id).version))continue;
  const name=typeof asset.label==='string'&&asset.label.trim()&&asset.label.length<=40?asset.label.trim():id;
  items.set(id,{id,name,version,assetId:asset.id,digest:asset.digest,size:asset.size});
 }
 return [...items.values()];
}
function candidates(installed,assets){
 return catalogAssets(assets).flatMap(item=>{const old=installed.find(p=>p.id===item.id);return old&&newer(item.version,old.version)?[{...item,name:old.name,from:old.version}]:[];});
}
async function readLimited(response,limit){
 if(!response.ok)throw Error('更新源访问失败，请检查网络和 GitHub 仓库权限');
 const reader=response.body.getReader(),chunks=[];let length=0;
 try{for(;;){const {value,done}=await reader.read();if(done)break;length+=value.length;if(length>limit)throw Error('更新文件过大');chunks.push(Buffer.from(value));}}finally{await reader.cancel();}
 return Buffer.concat(chunks);
}
class PluginUpdates{
 constructor(registry,fetch,feed){this.registry=registry;this.fetch=fetch;this.feed=feed;this.pending=new Map();this.available=new Map();}
 async request(url,accept){const {token}=await this.feed();return this.fetch(url,{headers:{Authorization:'Bearer '+token,Accept:accept,'User-Agent':'ModularWorkbench','X-GitHub-Api-Version':'2022-11-28'},signal:AbortSignal.timeout(60000)});}
 async refresh(){
  const response=await this.request(API+'/releases/latest','application/vnd.github+json');
  const release=JSON.parse((await readLimited(response,2*1024*1024)).toString('utf8'));
  let assets=Array.isArray(release.assets)?release.assets:[];
  const index=assets.find(a=>a.name==='plugin-catalog.v1.json');
  if(index){if(!Number.isSafeInteger(index.id)||index.id<=0||!Number.isSafeInteger(index.size)||index.size>1024*1024||!/^sha256:[a-f0-9]{64}$/.test(index.digest||''))throw Error('插件目录索引无效');const body=await readLimited(await this.request(API+'/releases/assets/'+index.id,'application/octet-stream'),1024*1024);if(body.length!==index.size||'sha256:'+createHash('sha256').update(body).digest('hex')!==index.digest)throw Error('插件目录摘要无效');const catalog=JSON.parse(body.toString('utf8'));if(catalog.schemaVersion!==1||!Array.isArray(catalog.packages))throw Error('插件目录版本无效');const allowed=new Set();for(const entry of catalog.packages){if(typeof entry.assetName!=='string')throw Error('插件目录条目无效');if(compatible(entry))allowed.add(entry.assetName);}assets=assets.filter(a=>allowed.has(a.name));}
  const items=candidates(this.registry.list(),assets);
  this.available=new Map(catalogAssets(assets).map(item=>[item.id,item]));
  this.pending=new Map(items.map(item=>[item.id,item]));
 }
 async check(){await this.refresh();return [...this.pending.values()].map(({assetId,digest,size,...item})=>item);}
 async catalog(){await this.refresh();return [...this.available.values()].map(({id,name,version,size})=>({id,name,version,size}));}
 async download(id){
  const item=this.pending.get(id);if(!item)throw Error('请先检查插件更新');
  const old=this.registry.list().find(p=>p.id===id);if(!old||old.version!==item.from)throw Error('插件版本已改变，请重新检查');
  return this.downloadItem(item,old);
 }
 async downloadNew(id){
  const item=this.available.get(id);if(!item)throw Error('请先刷新在线插件列表');
  if(this.registry.list().some(p=>p.id===id))throw Error('插件已安装，请在已安装列表中更新');
  return this.downloadItem(item,null);
 }
 async downloadItem(item,old){
  const response=await this.request(API+'/releases/assets/'+item.assetId,'application/octet-stream');
  const body=await readLimited(response,6*1024*1024);
  if(body.length!==item.size||'sha256:'+createHash('sha256').update(body).digest('hex')!==item.digest)throw Error('插件校验失败');
  const pkg=JSON.parse(body.toString('utf8')),manifest=validatePackage(pkg);
  if(manifest.id!==item.id||manifest.version!==item.version)throw Error('插件身份或版本不匹配');
  return {pkg,manifest,old};
 }
}
module.exports={PluginUpdates,candidates,catalogAssets,newer,readLimited};

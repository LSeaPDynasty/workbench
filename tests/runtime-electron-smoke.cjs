// Run with Electron. Uses only an isolated userData directory and test packages.
const {app,BrowserWindow,webContents,dialog}=require('electron');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),http=require('node:http'),assert=require('node:assert/strict');
let server,base;
const timeout=setTimeout(()=>{console.error('Runtime smoke timed out');app.exit(1);},120000);
const delay=()=>new Promise(resolve=>setTimeout(resolve,30));
async function until(fn){for(let i=0;i<300;i++){const value=await fn();if(value)return value;await delay();}throw Error('Runtime condition timed out');}
(async()=>{
 base=require('node:fs').mkdtempSync(path.join(os.tmpdir(),'wb-runtime-electron-'));app.setPath('userData',base);
 process.env.MC_HANHUA_ROOT=path.join(base,'missing-tool');
 const fixture=path.join(base,'fixture.wbplugin');
 const write=version=>require('node:fs').writeFileSync(fixture,JSON.stringify({manifest:{id:'runtime-fixture',name:'运行时验证',version,apiVersion:2,entry:'index.html',backend:'backend/index.cjs',permissions:['native.backend']},files:{'index.html':'<p>运行时验证</p>','backend/index.cjs':`const fs=require('node:fs/promises'),path=require('node:path');exports.create=async ctx=>({request:async(method,args)=>{if(method==='save'){await fs.writeFile(path.join(ctx.dataDir,'test-value'),args[0]);return true;}if(method==='read')return fs.readFile(path.join(ctx.dataDir,'test-value'),'utf8');return '${version}';}});`}}));
 write('1.0.0');dialog.showMessageBox=async()=>({response:1});dialog.showOpenDialog=async()=>({canceled:false,filePaths:[fixture]});dialog.showErrorBox=(_title,message)=>{throw Error(message);};
 server=http.createServer((_request,response)=>{response.setHeader('Content-Type','text/html; charset=utf-8');response.end('<script>window.embedHost.report({title:"实际状态",paused:false})</script>');});server.listen(0,'127.0.0.1');
 app.setAppPath(path.resolve(__dirname,'..'));require('../electron/main.cjs');await app.whenReady();
 const win=await until(()=>BrowserWindow.getAllWindows()[0]);win.hide();await until(async()=>{try{return await win.webContents.executeJavaScript('typeof window.desktop === "object"');}catch{return false;}});
 const host=code=>win.webContents.executeJavaScript(code);
 await host('desktop.install()');await host('desktop.show("runtime-fixture",{x:0,y:0,width:900,height:600})');
 let plugin=await until(()=>webContents.getAllWebContents().find(w=>w.getURL().startsWith('wb-plugin://runtime-fixture/')));
 assert.equal(await plugin.executeJavaScript('workbench.backend.request("version")'),'1.0.0');await plugin.executeJavaScript('workbench.backend.request("save",["keep"])');
 await plugin.executeJavaScript('workbench.onEmbedState(state=>window.smokeState=state);true');
 const url='http://127.0.0.1:'+server.address().port+'/';await plugin.executeJavaScript('workbench.view.open('+JSON.stringify(url)+',{x:0,y:0,width:600,height:400})');
 const state=await until(()=>plugin.executeJavaScript('window.smokeState||null'));assert.equal(state.title,'实际状态');assert.equal(state.paused,false);
 await write('1.1.0');await host('desktop.install()');await host('desktop.show("runtime-fixture",{x:0,y:0,width:900,height:600})');
 plugin=await until(()=>webContents.getAllWebContents().find(w=>w.getURL().startsWith('wb-plugin://runtime-fixture/')));assert.equal(await plugin.executeJavaScript('workbench.backend.request("version")'),'1.1.0');assert.equal(await plugin.executeJavaScript('workbench.backend.request("read")'),'keep');
 await host('desktop.remove("runtime-fixture")');assert.equal(await fs.readFile(path.join(base,'plugin-data/runtime-fixture/test-value'),'utf8'),'keep');
 console.log('Base runtime install/upgrade/state PASS');
 for(const [name,method]of [['git','accounts.list'],['database','connections.list'],['media','libraries'],['mc-hanhua','status']]){
  console.log('Checking '+name);
  const manifest=JSON.parse(await fs.readFile(path.join(__dirname,'../plugins',name,'manifest.json'),'utf8'));
  const pack=JSON.parse(await fs.readFile(path.join(__dirname,'../plugin-packages',manifest.id+'-'+manifest.version+'.wbplugin'),'utf8'));
  await fs.writeFile(fixture,JSON.stringify(pack));await host('desktop.install()');await host('desktop.show('+JSON.stringify(manifest.id)+',{x:0,y:0,width:900,height:600})');
  const page=await until(()=>webContents.getAllWebContents().find(w=>w.getURL().startsWith('wb-plugin://'+manifest.id+'/')));
  await page.executeJavaScript('PluginRuntime.createClient(workbench).request('+JSON.stringify(method)+')');
  const dataDir=path.join(base,'plugin-data',manifest.id);await fs.mkdir(dataDir,{recursive:true});await fs.writeFile(path.join(dataDir,'smoke-retention'),'keep');
  await host('desktop.close('+JSON.stringify(manifest.id)+')');await host('desktop.show('+JSON.stringify(manifest.id)+',{x:0,y:0,width:900,height:600})');
  await host('desktop.remove('+JSON.stringify(manifest.id)+')');assert.equal(await fs.readFile(path.join(dataDir,'smoke-retention'),'utf8'),'keep');
 }
 console.log('Migrated Git / database / media / MC packaged UI + backend + restart + retention PASS');
 console.log('Runtime Electron '+process.versions.electron+': install / utility backend / actual IPC state / upgrade / uninstall / data retention PASS');
 clearTimeout(timeout);server.close();await new Promise(resolve=>setTimeout(resolve,100));win.destroy();await fs.rm(base,{recursive:true,force:true}).catch(()=>{});app.exit(0);
})().catch(error=>{console.error(error.stack);clearTimeout(timeout);server?.close();app.exit(1);});

const {app,BrowserWindow,ipcMain}=require('electron'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {Catalog}=require('../plugins/media/backend/catalog.cjs'),{MediaServer}=require('../plugins/media/backend/server.cjs');
const base=require('node:fs').mkdtempSync(path.join(os.tmpdir(),'wb-media-ui-'));app.setPath('userData',path.join(base,'user'));
const timeout=setTimeout(()=>app.exit(1),90000);
app.whenReady().then(async()=>{
 const root=path.join(base,'files'),dataDir=path.join(base,'data');await fs.mkdir(root);await fs.mkdir(dataDir);
 const win=new BrowserWindow({show:false,width:1200,height:850,webPreferences:{sandbox:true,contextIsolation:true}});
 await win.loadURL('about:blank');
 const bytes=await win.webContents.executeJavaScript(`new Promise(async resolve=>{const canvas=document.createElement('canvas');canvas.width=320;canvas.height=180;const ctx=canvas.getContext('2d');ctx.fillStyle='#285b55';ctx.fillRect(0,0,320,180);const stream=canvas.captureStream(10),recorder=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8'}),chunks=[];recorder.ondataavailable=e=>chunks.push(e.data);recorder.onstop=async()=>{resolve(Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer())));stream.getTracks().forEach(t=>t.stop());};recorder.start();const draw=setInterval(()=>{ctx.fillStyle='#285b55';ctx.fillRect(0,0,320,180);ctx.fillStyle='white';ctx.font='24px sans-serif';ctx.fillText('Video '+Date.now()%10000,30,100);},100);setTimeout(()=>{clearInterval(draw);recorder.stop();},3500);})`);
 await fs.writeFile(path.join(root,'测试.E1.webm'),Buffer.from(bytes));
 for(let n=2;n<=65;n++)await fs.writeFile(path.join(root,'测试.E'+n+'.webm'),Buffer.from([...bytes,n]));
 const context={dataDir,host:async(method,...args)=>{if(method==='dialog.directory')return{id:'review',name:'测试影视',path:root};if(method==='folders.resolve'){const file=path.resolve(root,args[1]||'');if(file!==root&&!file.startsWith(root+path.sep))throw Error('越界');return file;}throw Error(method);}};
 const catalog=new Catalog(context);await catalog.init();await catalog.add('video');await Promise.all([...catalog.tasks]);const server=new MediaServer(catalog,context),local=await server.start(false),origin='http://127.0.0.1:'+local.port;
 const run=s=>win.webContents.executeJavaScript(s),pause=ms=>new Promise(r=>setTimeout(r,ms));
 const until=async fn=>{for(let n=0;n<120;n++){if(await fn())return;await pause(50);}throw Error('UI condition timed out');};
 await win.loadURL(origin+'/#token='+local.secret);
 await until(()=>run('document.querySelectorAll("#items .card").length===60'));
 const last=catalog.list({kind:'video',page:1}).items[0];
 await run('favorites.add('+JSON.stringify(last.id)+');document.querySelector("#favorites").click()');
 await until(()=>run('document.querySelectorAll("#items .card").length===1'));
 assert.equal(await run('document.querySelector("#count").textContent'),'1 项');
 const ids=[...catalog.list({kind:'video'}).items,...catalog.list({kind:'video',page:1}).items].map(i=>i.id);
 await run('favorites.clear();'+JSON.stringify(ids)+'.forEach(id=>favorites.add(id));void load()');
 await until(()=>run('document.querySelectorAll("#items .card").length===60&&document.querySelector("#count").textContent==="65 项"'));
 await run('document.querySelector("#more").click()');await until(()=>run('document.querySelectorAll("#items .card").length===65'));
 const first=catalog.list({kind:'video'}).items[0];
 await run('play('+JSON.stringify(first)+')');
 await until(()=>run('document.querySelector("#video").readyState>=2')).catch(async e=>{console.error(await run('JSON.stringify({error:document.querySelector("#player-error").textContent,ready:document.querySelector("#video").readyState,mediaError:document.querySelector("#video").error?.message})'));throw e;});
 await run('document.querySelector("#play-gate").click()');await pause(200);
 assert.equal(await run('document.querySelector("#video").error===null'),true);
 await run('document.querySelector("#video").pause();document.querySelector("#video").currentTime=1;document.querySelector("#restart").click()');
 await pause(150);assert.ok(await run('document.querySelector("#video").currentTime<1'));
 for(const width of [480,960,1320]){win.setSize(width,850);for(const theme of ['light','dark']){await run('document.documentElement.dataset.theme='+JSON.stringify(theme));await pause(120);assert.equal(await run('document.documentElement.scrollWidth<=innerWidth'),true);await win.capturePage().then(i=>fs.writeFile(path.join(base,width+'-'+theme+'.png'),i.toPNG()));}}
 // Reopen a new embedded page and exercise the public report/command bridge using the real watch store.
 const preload=path.join(base,'preload.cjs');await fs.writeFile(preload,"const {contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('embedHost',{report:v=>ipcRenderer.send('report',v),onCommand:fn=>ipcRenderer.on('command',(_e,v)=>fn(v)),park:()=>{}});");
 const embed=new BrowserWindow({show:false,width:1200,height:850,webPreferences:{sandbox:true,contextIsolation:true,preload}});
 await catalog.watch.set(first.id,{position:1,duration:3.5,watched:false});
 const saves=[];ipcMain.on('report',(event,value)=>{if(event.sender!==embed.webContents)return;if(value.event==='watch.load')event.sender.send('command','watch:'+JSON.stringify({id:value.id,epoch:value.epoch,value:catalog.watch.get(value.id)}));if(value.event==='watch.save')saves.push(catalog.watch.set(value.id,{position:value.position,duration:value.duration,watched:value.watched}));});
 await embed.loadURL(origin+'/#token='+local.secret+'&play='+first.id);
 await until(()=>embed.webContents.executeJavaScript('document.querySelector("#video").currentTime>=1'));
 await embed.webContents.executeJavaScript('document.querySelector("#video").pause()');await pause(150);await Promise.all(saves);assert.ok(catalog.watch.get(first.id).position>=1);

 const pkg=JSON.parse(await fs.readFile(path.join(__dirname,'../plugin-packages/local-media-1.5.1.wbplugin'),'utf8')),packageDir=path.join(base,'package');await fs.mkdir(packageDir);
 for(const [name,body]of Object.entries(pkg.files)){const file=path.join(packageDir,name);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,body);}
 const backend=await require('../plugins/media/backend/index.cjs').create(context);
 const desktop=new BrowserWindow({show:false,width:1200,height:850,webPreferences:{sandbox:true,contextIsolation:true,preload:path.resolve(__dirname,'../electron/plugin-preload.cjs')}});
 ipcMain.removeAllListeners('report');ipcMain.on('report',(event,value)=>{if(event.sender===embed.webContents)desktop.webContents.send('plugin:embed-state',value);});
 ipcMain.handle('plugin:request',async(event,method,args)=>{if(event.sender!==desktop.webContents)throw Error('sender');try{let data;if(method==='initial')data={theme:'dark',capabilities:['backend.request','backend.governance'],capabilityVersions:{'backend.governance':1}};else if(method==='backend.request')data=await backend.request(args[0],args[1]);else if(method==='view.open'){await embed.loadURL(args[0]);data=true;}else if(method==='view.command'){embed.webContents.send('command',args[0]);data=true;}else if(method==='view.bounds'||method==='view.close')data=true;else throw Error(method);return {ok:true,data};}catch(e){return{ok:false,error:e.message};}});
 await desktop.loadFile(path.join(packageDir,'index.html'));
 await until(()=>desktop.webContents.executeJavaScript('document.querySelectorAll("#items .card").length===60'));
 await desktop.webContents.executeJavaScript('document.querySelector("#watch-filter").value="continue";document.querySelector("#watch-filter").dispatchEvent(new Event("change"))');
 await until(()=>desktop.webContents.executeJavaScript('document.querySelectorAll("#items .card").length===1'));
 for(const width of [800,1200]){desktop.setSize(width,850);await pause(150);assert.equal(await desktop.webContents.executeJavaScript('document.documentElement.scrollWidth<=innerWidth'),true);await desktop.capturePage().then(i=>fs.writeFile(path.join(base,'desktop-'+width+'.png'),i.toPNG()));}
 await desktop.webContents.executeJavaScript('document.querySelector(".art").click()');
 await until(()=>embed.webContents.executeJavaScript('document.querySelector("#video").currentTime>=1'));
 await embed.webContents.executeJavaScript('document.querySelector("#video").pause()');await pause(300);
 assert.ok((await backend.request('watch.get',[first.id])).position>=1);
 await backend.dispose();desktop.destroy();embed.destroy();win.destroy();await server.dispose();await catalog.dispose();clearTimeout(timeout);console.log('Media UI PASS: real WebM decode, desktop bridge and continue filter, restart, 65-item favorites, themes and 480/960/1320 layouts, embedded resume/save. Screenshots '+base);app.exit(0);
}).catch(e=>{console.error(e.stack);clearTimeout(timeout);app.exit(1)});

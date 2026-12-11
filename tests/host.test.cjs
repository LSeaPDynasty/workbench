const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');const {EventEmitter}=require('node:events'),{createRequire}=require('node:module');
test('host IPC authorizes senders and routes files to dynamically installed plugins',async()=>{
 const base=await fs.mkdtemp(path.join(os.tmpdir(),'wb-host-')),root=path.resolve(__dirname,'..'),callbacks=new Map(),sessions=new Map(),views=[],nativeChildren=[];let window,menu,selection=[],loaded=false,startError,consent=1,lastConsent,pickOverride;
 const onlinePackage={manifest:{id:'online-test',name:'在线测试',version:'1.0.0',apiVersion:1,entry:'index.html',backend:'backend/index.cjs',permissions:['native.backend']},files:{'index.html':'<p>test</p>','backend/index.cjs':'exports.create=async()=>({request:async()=>true})'}};
 const onlineBody=Buffer.from(JSON.stringify(onlinePackage)),onlineAsset={id:50,name:'online-test-1.0.0.wbplugin',label:'在线测试',size:onlineBody.length,digest:'sha256:'+require('node:crypto').createHash('sha256').update(onlineBody).digest('hex')};
 class WC extends EventEmitter {constructor(){super();this.mainFrame={url:''};this.events=[];}async loadURL(url){this.mainFrame.url=url;loaded=true;}setWindowOpenHandler(){}send(name,data){this.events.push({name,data});}close(){this.closed=true;}isDestroyed(){return !!this.closed;}}
 class Win extends EventEmitter {constructor(){super();window=this;this.webContents=new WC();this.contentView={addChildView(){},removeChildView(){}};}setTitleBarOverlay(value){this.overlay=value;}setBackgroundColor(){}hide(){this.hidden=true;}show(){this.hidden=false;}focus(){}isMinimized(){return false;}getContentSize(){return [1320,880];}isDestroyed(){return false;}async loadURL(url){await this.webContents.loadURL(url);}}
 class View {constructor(){this.webContents=new WC();views.push(this);}setVisible(v){this.visible=v;}setBounds(r){this.rect=r;}getBounds(){return this.rect;}}
 const electron={app:{commandLine:{appendSwitch(){}},whenReady:()=>Promise.resolve(),getPath:()=>base,getAppPath:()=>root,on(){},quit(){}},BrowserWindow:Win,WebContentsView:View,utilityProcess:{fork:entry=>{const child=require('node:child_process').fork(entry,[],{stdio:['ignore','ignore','ignore','ipc']});child.postMessage=message=>child.send(message);nativeChildren.push(child);return child;}},
  Tray:class extends EventEmitter {setToolTip(){}setContextMenu(){}destroy(){}},nativeImage:{createFromBitmap:()=>({})},ipcMain:{on:(key,fn)=>callbacks.set(key,fn),handle:(key,fn)=>callbacks.set(key,fn)},protocol:{registerSchemesAsPrivileged(){}},session:{fromPartition:id=>{if(!sessions.has(id))sessions.set(id,{setPermissionRequestHandler(){},setPermissionCheckHandler(){},webRequest:{onBeforeRequest(){}},protocol:{isProtocolHandled:async()=>false,handle(){},unhandle(){}}});return sessions.get(id);}},
  net:{fetch:async url=>url.endsWith('/latest')?new Response(JSON.stringify({assets:[onlineAsset]})):new Response(onlineBody)},dialog:{showOpenDialog:async()=>pickOverride?pickOverride():({canceled:false,filePaths:selection}),showMessageBox:async(win,options)=>{lastConsent=options;return {response:consent};},showErrorBox:(title,msg)=>{startError=msg;}},Menu:{buildFromTemplate:items=>{menu=items;return {popup(){}};}}
 };
 const req=createRequire(path.join(root,'electron/main.cjs'));const code=await fs.readFile(path.join(root,'electron/main.cjs'),'utf8');
 vm.runInNewContext(code,{require:id=>id==='electron'?electron:id==='./update-auth.cjs'?{privateFeed:async()=>({token:'test'})}:req(id),__dirname:path.join(root,'electron'),URL,Response,Buffer,console,setTimeout,clearTimeout});
 try{for(let i=0;i<100&&!loaded&&!startError;i++)await new Promise(r=>setTimeout(r,20));assert.equal(startError,undefined);assert.ok(window&&loaded);
  const event=wc=>({sender:wc,senderFrame:wc.mainFrame});const host=(method,...args)=>callbacks.get('host:request')(event(window.webContents),method,args);const plugin=(view,method,...args)=>callbacks.get('plugin:request')(event(view.webContents),method,args);
  assert.equal((await callbacks.get('host:request')({sender:{},senderFrame:{}},'list',[])).ok,false);
  assert.equal((await host('theme','dark')).ok,true);assert.equal(window.overlay.color,'#202723');assert.equal((await host('theme','invalid')).ok,false);let prevented=false;window.emit('close',{preventDefault(){prevented=true;}});assert.equal(prevented,true);assert.equal(window.hidden,true);
  const list=(await host('list')).data;assert.ok(list.some(p=>p.id==='builtin-files'));assert.equal(nativeChildren.length,0);const update=(await host('update.status')).data;assert.equal(update.phase,'unsupported');assert.equal((await host('update.install')).ok,false);
  assert.equal((await callbacks.get('host:request')({sender:{},senderFrame:{}},'plugins.installOnline',['online-test'])).ok,false);
  assert.equal((await host('plugins.installOnline','online-test')).ok,false);assert.equal((await host('plugins.catalog')).data[0].id,'online-test');
  consent=0;assert.equal((await host('plugins.installOnline','online-test')).data.some(p=>p.id==='online-test'),false);assert.match(lastConsent.detail,/运行本机后台代码/);assert.equal(nativeChildren.length,0);
  consent=1;assert.equal((await host('plugins.installOnline','online-test')).data.some(p=>p.id==='online-test'),true);assert.equal(nativeChildren.length,0);assert.equal((await host('plugins.installOnline','online-test')).ok,false);
  assert.equal((await host('show','builtin-files',{x:20,y:90,width:1000,height:600})).ok,true);const fileView=views.at(-1);
  assert.equal((await callbacks.get('plugin:request')({sender:fileView.webContents,senderFrame:{url:fileView.webContents.mainFrame.url}},'folders.list',[])).ok,false);
  const chosen=path.join(base,'chosen');await fs.mkdir(chosen);await fs.writeFile(path.join(chosen,'app.log'),'INFO hello\nERROR oops');selection=[chosen];const roots=(await plugin(fileView,'folders.choose')).data;assert.equal(roots.length,1);const listing=(await plugin(fileView,'files.list',roots[0].id,'',0)).data;const token=listing.entries[0].token;
  assert.equal((await plugin(fileView,'files.read',token,'text')).ok,false);
  const oldMenu=await plugin(fileView,'files.menu',token);assert.equal(oldMenu.ok,true);assert.ok(!menu[0].submenu.some(x=>x.label==='日志查看器'));
  selection=[path.join(root,'plugin-packages/log-viewer-1.0.0.wbplugin')];const installed=await host('install');assert.equal(installed.ok,true);assert.ok(installed.data.some(p=>p.id==='log-viewer'));
  await host('show','builtin-files',{x:20,y:90,width:1000,height:600});await plugin(fileView,'files.menu',token);await menu[0].submenu.find(x=>x.label==='日志查看器').click();assert.ok(window.webContents.events.some(e=>e.name==='host:navigate'&&e.data==='log-viewer'));
  await host('show','log-viewer',{x:20,y:90,width:1000,height:600});const logView=views.at(-1);const init=(await plugin(logView,'initial')).data;assert.equal(init.file.name,'app.log');assert.equal((await plugin(logView,'files.read',init.file.token,'text')).data.text,'INFO hello\nERROR oops');assert.equal((await plugin(logView,'folders.list')).ok,false);
  await host('show','builtin-files',{x:20,y:90,width:1000,height:600});await plugin(fileView,'folders.enable',roots[0].id,false);assert.equal((await plugin(logView,'files.read',init.file.token,'text')).ok,false);assert.equal(await fs.readFile(path.join(root,'electron/main.cjs'),'utf8'),code);
  assert.equal((await plugin(fileView,'backend.request','who',[])).ok,false);
  const nativePackage={manifest:{id:'native-example',name:'原生测试',version:'1.0.0',apiVersion:1,entry:'index.html',backend:'backend/index.cjs',permissions:['native.backend','folders.read']},files:{'index.html':'<p>native</p>','backend/index.cjs':"exports.create=async ctx=>({request:async(method,args)=>method==='who'?ctx.id:ctx.host(method,...args)})"}};
  const nativeFile=path.join(base,'example.wbplugin');await fs.writeFile(nativeFile,JSON.stringify(nativePackage));selection=[nativeFile];assert.equal((await host('install')).ok,true);await host('show','native-example',{x:20,y:90,width:1000,height:600});let nativeView=views.at(-1);
  assert.equal((await plugin(nativeView,'backend.request','who',[])).data,'native-example');assert.equal((await plugin(nativeView,'backend.request','folders.resolve',[roots[0].id,''])).ok,false);assert.equal((await plugin(nativeView,'backend.request','browser.open',['https://example.com'])).ok,false);
  let finishPick;pickOverride=()=>new Promise(resolve=>{finishPick=resolve;});const stalePick=plugin(nativeView,'folders.choose');await host('close','native-example');finishPick({canceled:false,filePaths:[chosen]});assert.equal((await stalePick).ok,false);pickOverride=null;await host('show','native-example',{x:20,y:90,width:1000,height:600});nativeView=views.at(-1);assert.equal((await plugin(nativeView,'folders.list')).data.length,0);
  selection=[chosen];const ownRoots=(await plugin(nativeView,'folders.choose')).data;assert.equal((await plugin(nativeView,'backend.request','folders.resolve',[ownRoots[0].id,''])).data,chosen);
  assert.ok((await plugin(nativeView,'initial')).data.capabilities.includes('view.command'));
  const rect={x:0,y:0,width:500,height:300};
  assert.equal((await plugin(fileView,'view.open','http://127.0.0.1:8098/',rect)).ok,false);
  assert.equal((await plugin(nativeView,'view.open','https://example.com',rect)).ok,false);
  assert.equal((await plugin(nativeView,'view.open','http://127.0.0.1:8098/#play=one',rect)).ok,true);
  let embedded=views.at(-1);const oldEmbedded=embedded;
  assert.equal((await plugin(nativeView,'view.open','http://127.0.0.1:8098/#play=two',rect)).ok,true);
  embedded=views.at(-1);assert.notEqual(embedded,oldEmbedded);oldEmbedded.webContents.emit('did-fail-load',{},-2,'late failure');oldEmbedded.webContents.emit('render-process-gone');assert.equal(embedded.webContents.closed,undefined);assert.equal(embedded.webContents.mainFrame.url,'http://127.0.0.1:8098/#play=two');
  assert.equal(embedded.webContents.events.some(e=>e.name==='embed:play'),false);
  assert.equal((await plugin(nativeView,'view.command',{invalid:true})).ok,false);
  assert.equal((await plugin(nativeView,'view.command','x'.repeat(65537))).ok,false);
  assert.equal((await plugin(nativeView,'view.command','custom:message')).ok,true);
  assert.deepEqual(embedded.webContents.events.at(-1),{name:'embed:command',data:'custom:message'});
  const report=callbacks.get('embed:state'),before=nativeView.webContents.events.length;
  report({...event(embedded.webContents),senderFrame:{url:'http://127.0.0.1:8098/'}},{title:'forged'});
  report(event(embedded.webContents),{title:'x'.repeat(65537)});
  assert.equal(nativeView.webContents.events.length,before);
  report(event(embedded.webContents),{title:'有效状态'});
  assert.equal(nativeView.webContents.events.at(-1).name,'plugin:embed-state');assert.equal(nativeView.webContents.events.at(-1).data.title,'有效状态');
  await host('hide');assert.equal(embedded.webContents.closed,undefined);
  assert.equal((await plugin(nativeView,'view.open','http://127.0.0.1:8098/',rect)).ok,false);
  await host('enable','native-example',false);assert.equal(embedded.webContents.closed,true);assert.equal((await plugin(nativeView,'backend.request','who',[])).ok,false);
 }finally{if(window)window.emit('closed');await Promise.all(nativeChildren.map(child=>child.exitCode!==null||child.signalCode!==null?Promise.resolve():new Promise(resolve=>child.once('exit',resolve))));await new Promise(r=>setTimeout(r,50));await fs.rm(base,{recursive:true,force:true});}
});

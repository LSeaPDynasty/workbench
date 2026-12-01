// Run with Electron, not node --test. Verifies the actual sandbox/CSP/Worker combination.
const {app,BrowserWindow,protocol,session,ipcMain}=require('electron');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'wb-json-electron-'));
app.setPath('userData',root);
protocol.registerSchemesAsPrivileged([{scheme:'wb-plugin',privileges:{standard:true,secure:true,supportFetchAPI:true}}]);
const preload=path.join(root,'preload.cjs');
fs.writeFileSync(preload,"require('electron').contextBridge.exposeInMainWorld('smoke',{done:value=>require('electron').ipcRenderer.send('smoke:done',value)});");
let window;
const timeout=setTimeout(()=>{console.error('JSON Worker smoke timed out');app.exit(1);},15000);
app.whenReady().then(async()=>{
 const pack=JSON.parse(fs.readFileSync(path.join(__dirname,'../plugin-packages/json-tools-1.0.1.wbplugin'),'utf8'));
 const isolated=session.fromPartition('json-smoke');
 const csp="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
 const files={...pack.files,'smoke.html':'<script src="smoke.js"></script>','smoke.js':`const worker=new Worker('worker.js');let step=0;worker.onerror=()=>window.smoke.done(false);worker.onmessage=event=>{if(step++===0){if(!event.data.result?.equal)return window.smoke.done(false);worker.postMessage({id:2,left:'{"a":1}',right:'{"a":2}'});}else{window.smoke.done(event.data.result?.differences[0]?.path==='$["a"]');worker.terminate();}};worker.postMessage({id:1,left:'{"a":1,"b":2}',right:'{"b":2,"a":1}'});`};
 isolated.protocol.handle('wb-plugin',request=>{const rel=new URL(request.url).pathname.slice(1);if(!Object.hasOwn(files,rel))return new Response('',{status:404});return new Response(files[rel],{headers:{'Content-Type':rel.endsWith('.html')?'text/html':'text/javascript','Content-Security-Policy':csp}});});
 ipcMain.once('smoke:done',(event,ok)=>{if(event.sender!==window.webContents)return;clearTimeout(timeout);console.log('JSON sandbox Worker smoke: '+(ok?'PASS':'FAIL'));app.exit(ok?0:1);});
 window=new BrowserWindow({show:false,webPreferences:{preload,session:isolated,nodeIntegration:false,contextIsolation:true,sandbox:true}});
 await window.loadURL('wb-plugin://json-tools/smoke.html');
}).catch(error=>{console.error(error.message);app.exit(1);});

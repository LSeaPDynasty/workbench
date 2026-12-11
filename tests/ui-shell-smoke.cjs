const {app,BrowserWindow}=require('electron');
const path=require('node:path'),fs=require('node:fs'),os=require('node:os'),assert=require('node:assert/strict');
const base=fs.mkdtempSync(path.join(os.tmpdir(),'wb-ui-'));
app.setPath('userData',base);
app.whenReady().then(async()=>{
 const win=new BrowserWindow({show:false,width:1200,height:850,webPreferences:{contextIsolation:true,sandbox:true}});
 await win.loadFile(path.resolve(__dirname,'../dist/index.html'));
 const run=s=>win.webContents.executeJavaScript(s);
 await new Promise(r=>setTimeout(r,500));
 for(const width of [800,1200]){
  win.setSize(width,850);
  for(const zoom of [1,1.25]){
   win.webContents.setZoomFactor(zoom);
   for(const theme of ['light','dark']){
    await run(`document.documentElement.dataset.theme='${theme}'`);
    await new Promise(r=>setTimeout(r,100));
    assert.equal(await run('document.documentElement.scrollWidth<=innerWidth'),true);
    await win.capturePage().then(img=>fs.writeFileSync(path.join(base,`${width}-${zoom}-${theme}.png`),img.toPNG()));
   }
  }
 }
 win.webContents.setZoomFactor(1);win.setSize(1200,850);
 const click=text=>run(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)}).click()`);
 assert.equal(await run('document.querySelector("main").querySelectorAll("button,input,textarea").length'),0);
 const first=await run('document.querySelector(".home-clock time").dateTime');
 await new Promise(r=>setTimeout(r,1200));
 assert.notEqual(await run('document.querySelector(".home-clock time").dateTime'),first);
 await click('笔记');await new Promise(r=>setTimeout(r,50));
 await click('新建笔记');
 await new Promise(r=>setTimeout(r,50));
 assert.equal(await run('!!document.querySelector("textarea[aria-label=笔记正文]")'),true);
 await click('待办清单');await new Promise(r=>setTimeout(r,50));
 await click('已完成');await new Promise(r=>setTimeout(r,50));
 assert.equal(await run('document.querySelector("[aria-pressed=true]").textContent'),'已完成');
 await run('document.querySelector("#search").focus()');
 win.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'});
 console.log('UI smoke PASS: clock ticks, home contains no actions, layout, themes, zoom, navigation, note creation, task filters. Screenshots: '+base);
 win.destroy();app.exit(0);
}).catch(e=>{console.error(e);app.exit(1)});

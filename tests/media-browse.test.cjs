const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),sandbox={module:{exports:{}}};
vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../plugins/media/web/browse.js'),'utf8'),sandbox);const {Pager}=sandbox.module.exports;
const item=id=>({id,title:id}),page=(ids,next=null,total=ids.length)=>({items:ids.map(item),next,total});
test('browse coalesces automatic requests, de-duplicates overlapping pages and stops at the end',async()=>{
 const p=new Pager(),calls=[];const fetch=n=>{calls.push(n);return n===0?page(['a','b'],1,3):page(['b','c'],null,3);};
 await p.load('music',fetch);const first=p.load('music',fetch,{more:true}),second=p.load('music',fetch,{more:true});assert.equal(first,second);await first;assert.deepEqual(Array.from(p.items,i=>i.id),['a','b','c']);assert.equal(await p.load('music',fetch,{more:true}),false);assert.deepEqual(calls,[0,1]);
});
test('late pages cannot overwrite a new filter or a pending search',async()=>{
 const p=new Pager();let resolve;const old=p.load('old',()=>new Promise(r=>resolve=r));await Promise.resolve();await p.load('new',()=>page(['new']));resolve(page(['old']));assert.equal(await old,false);assert.equal(p.items[0].id,'new');let release;const pending=p.load('new',()=>new Promise(r=>release=r),{preserve:true});await Promise.resolve();p.invalidate();release(page(['stale']));await pending;assert.equal(p.items[0].id,'new');assert.equal(p.next,null);
});
test('scan refresh keeps the loaded page extent, merges new results and preserves data if refresh fails',async()=>{
 const p=new Pager();let revised=false;const fetch=n=>n===0?page(revised?['new','a']:['a'],1,3):page(['b'],null,3);await p.load('music',fetch);await p.load('music',fetch,{more:true});revised=true;await p.load('music',fetch,{preserve:true});assert.deepEqual(Array.from(p.items,i=>i.id),['new','a','b']);assert.equal(p.pages,2);await p.load('music',()=>{throw Error('offline');},{preserve:true});assert.equal(p.error,'offline');assert.equal(p.items.length,3);assert.equal(p.loading,false);assert.equal(p.pending,null);await p.load('music',fetch,{preserve:true});assert.equal(p.error,'');
});
test('failed automatic page retains playable rows and retries the same page once',async()=>{
 const p=new Pager();await p.load('music',()=>page(['a'],1,2));let fail=true,calls=[];const fetch=n=>{calls.push(n);if(fail)throw Error('offline');return page(['b'],null,2);};await p.load('music',fetch,{more:true});assert.equal(p.error,'offline');assert.deepEqual(Array.from(p.items,i=>i.id),['a']);assert.equal(p.next,1);fail=false;await p.load('music',fetch,{more:true});assert.deepEqual(calls,[1,1]);assert.deepEqual(Array.from(p.items,i=>i.id),['a','b']);assert.equal(p.error,'');
});
test('refresh cancellation and invalid pagination leave the current selection intact',async()=>{
 const p=new Pager();await p.load('one',()=>page(['a'],1,2));await p.load('one',()=>page(['bad'],1,2),{more:true});assert.match(p.error,/响应无效/);assert.equal(p.items[0].id,'a');assert.equal(await p.load('other',()=>page(['wrong']),{more:true}),false);await p.load('other',()=>page(['other']));assert.deepEqual(Array.from(p.items,i=>i.id),['other']);
});

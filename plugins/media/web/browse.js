(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.MediaBrowse=factory();})(typeof globalThis==='object'?globalThis:this,()=>{
 class Pager{
  constructor(){this.version=0;this.key='';this.items=[];this.next=null;this.total=0;this.pages=0;this.loading=false;this.error='';this.pending=null;}
  invalidate(){this.version++;this.pending=null;this.loading=false;this.next=null;}
  load(key,fetchPage,{more=false,preserve=false}={}){
   if(more&&(key!==this.key||this.next===null))return Promise.resolve(false);
   if(more&&this.pending)return this.pending;
   const same=key===this.key,keep=same&&(more||preserve),target=preserve&&same?Math.max(1,this.pages):1,version=++this.version;
   const start=more?this.next:0;this.key=key;this.loading=true;this.error='';
   if(!keep){this.items=[];this.next=null;this.total=0;this.pages=0;}
   const task=(async()=>{try{
    let collected=more?[...this.items]:[],result,page=start,count=more?this.pages:0;
    do{result=await Promise.resolve().then(()=>fetchPage(page));if(version!==this.version)return false;
     if(!result||!Array.isArray(result.items)||!Number.isInteger(result.total)||result.total<0||(result.next!==null&&(!Number.isInteger(result.next)||result.next<=page)))throw Error('媒体列表响应无效');
     const ids=new Set(collected.map(item=>item.id));for(const item of result.items)if(!ids.has(item.id)){ids.add(item.id);collected.push(item);}count++;page=result.next;
    }while(!more&&count<target&&page!==null);
    this.items=collected;this.next=result.next;this.total=result.total;this.pages=count;return true;
   }catch(error){if(version===this.version)this.error=error.message;return false;}
   finally{if(version===this.version){this.loading=false;this.pending=null;}}})();this.pending=task;return task;
  }
 }
 // The sentinel stays outside the list so appending rows never moves keyboard focus.
 function follow(node,{root=null,ready,load}){
  let frame=0,disposed=false;
  function check(){frame=0;if(disposed||document.hidden||!ready()||!node.getClientRects().length)return;const rect=node.getBoundingClientRect(),bounds=root?root.getBoundingClientRect():{top:0,bottom:innerHeight};if(rect.top<=bounds.bottom+240&&rect.bottom>=bounds.top)void Promise.resolve(load()).then(schedule,()=>{});}
  function schedule(){if(!disposed&&!frame)frame=requestAnimationFrame(check);}
  const observer=new IntersectionObserver(schedule,{root,rootMargin:'240px'});observer.observe(node);
  (root||window).addEventListener('scroll',schedule,{passive:true});window.addEventListener('resize',schedule);document.addEventListener('visibilitychange',schedule);
  return {check:schedule,dispose(){disposed=true;cancelAnimationFrame(frame);observer.disconnect();(root||window).removeEventListener('scroll',schedule);window.removeEventListener('resize',schedule);document.removeEventListener('visibilitychange',schedule);}};
 }
 return {Pager,follow};
});

import {useEffect,useState} from 'react';

export function HomeClock(){
 const [now,setNow]=useState(()=>new Date());
 useEffect(()=>{
  const refresh=()=>setNow(new Date());
  const timer=window.setInterval(refresh,1000);
  document.addEventListener('visibilitychange',refresh);
  return()=>{window.clearInterval(timer);document.removeEventListener('visibilitychange',refresh);};
 },[]);
 const time=now.toLocaleTimeString('zh-CN',{hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit'});
 return <section className="home-clock" aria-label="时钟">
  <time dateTime={now.toISOString()} aria-label={time}>{time}</time>
  <p>{now.toLocaleDateString('zh-CN',{year:'numeric',month:'long',day:'numeric',weekday:'long'})}</p>
 </section>;
}

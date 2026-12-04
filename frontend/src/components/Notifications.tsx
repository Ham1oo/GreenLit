import {useEffect, useRef, useState} from "react";
import {api} from "../lib/api";
import {timeLeft} from "../lib/funding";
import {useCampaignTime} from "./SettlementPanel";
import {message} from "../lib/wallet";

type Notice = {id:string; chainId:number; project:string; title:string; body:string; action:string; url:string; time:number; deadline?:number; transaction?:string; read:boolean};
type Feed = {items:Notice[]; unread:number; reminders:boolean;clockTime?:number};
const date = (at:number) => new Date(at*1000).toLocaleString("ru-RU",{timeZoneName:"short"});

export function Notifications({signedIn,address,chainId,revision,onLogin}:{signedIn:boolean;address:string;chainId:number;revision:number;onLogin:()=>void}) {
 const dialog=useRef<HTMLDialogElement>(null);
 const [data,setData]=useState<Feed>(),[error,setError]=useState(""),[retry,setRetry]=useState(0),[busy,setBusy]=useState(false);
 const now=useCampaignTime(data?.clockTime);
 const mutation=useRef(false);
 useEffect(()=>{
  if(!signedIn)return;
  const controller=new AbortController();let loading=false;
  async function load(){
   if(loading||controller.signal.aborted)return;loading=true;
   try{const feed=await api<Feed>("me/notifications",{signal:controller.signal,headers:{"X-GreenLit-Account":address}});if(!controller.signal.aborted){setData(feed);setError("");}}
   catch(e){if(!controller.signal.aborted)setError(message(e));}finally{loading=false;}
  }
  void load();const timer=setInterval(()=>{if(!document.hidden)void load();},10000);
  const focus=()=>{if(!document.hidden)void load();};window.addEventListener("focus",focus);document.addEventListener("visibilitychange",focus);
  return()=>{controller.abort();clearInterval(timer);window.removeEventListener("focus",focus);document.removeEventListener("visibilitychange",focus);};
 },[signedIn,address,chainId,revision,retry]);

 async function post(path:string,body?:unknown){
  if(mutation.current)return;mutation.current=true;setBusy(true);
  try{await api(path,{method:"POST",headers:{"Content-Type":"application/json","X-GreenLit-Account":address},body:JSON.stringify(body??{})});setRetry(v=>v+1);}
  catch(e){setError(message(e));}finally{mutation.current=false;setBusy(false);}
 }
 return <>
  <button className="notification-button secondary" aria-label={`Уведомления: ${signedIn?data?.unread??0:0} непрочитанных`} onClick={()=>{dialog.current?.showModal();setRetry(v=>v+1);}}>Уведомления{signedIn&&!!data?.unread&&<span aria-hidden="true"> · {data.unread}</span>}</button>
  <dialog ref={dialog} className="notifications" aria-labelledby="notifications-title">
   <div className="title-row"><h2 id="notifications-title">Уведомления</h2><button autoFocus className="secondary" onClick={()=>dialog.current?.close()}>Закрыть</button></div>
   {!signedIn?<><p>Войдите с помощью кошелька, чтобы увидеть события поддержанных проектов.</p><button onClick={()=>{dialog.current?.close();onLogin();}}>Войти</button></>:<>
    <p className="meta">Постоянная история из подтверждённых событий. Доставка не означает прочтение или одобрение результата. Переходы и прочитанность не отправляют транзакции.</p>
    <div className="actions"><button disabled={busy||!data?.unread} onClick={()=>void post("me/notifications/read-all")}>Прочитать все</button><button className="secondary" onClick={()=>setRetry(v=>v+1)}>Обновить уведомления</button></div>
    {data&&<label><input type="checkbox" checked={data.reminders} disabled={busy} onChange={e=>void post("me/notification-settings",{reminders:e.target.checked})}/> Напоминания о сроках</label>}
    <p className="meta">Отключение напоминаний не меняет взносы, права, сроки, финансовую историю и состояние контракта.</p>
    {error&&<div role="alert">{error}<button onClick={()=>setRetry(v=>v+1)}>Повторить</button></div>}
    {!data&&!error&&<p role="status">Загружаем уведомления…</p>}
    {data&&data.items.length===0&&<p>Уведомлений пока нет. Финансовая подписка появляется после подтверждённого взноса; Say YES её не создаёт.</p>}
    <ol className="notice-list">{data?.items.map(n=><li key={n.id} className={n.read?"read":"unread"}>
     <small>{date(n.time)} · сеть {n.chainId}{n.read?" · Прочитано":" · Новое"}</small><p><b>{n.project}</b></p><h3>{n.title}</h3><p>{n.body}</p>
     {n.deadline&&<p>Срок: {date(n.deadline)} · {n.deadline<=now?"Срок истёк":timeLeft(n.deadline-now)}</p>}
     {n.chainId!==chainId&&<p>Для действий переключите кошелёк на сеть {n.chainId}.</p>}
     <p className="meta">Ссылка открывает актуальное состояние: действие уже могло быть выполнено или срок мог истечь.</p>
     <div className="actions"><a href={n.url}>{n.action}</a>{!n.read&&<button className="secondary" disabled={busy} onClick={()=>void post(`me/notifications/${n.id}/read`)}>Отметить прочитанным</button>}</div>
    </li>)}</ol>
   </>}
  </dialog>
 </>;
}

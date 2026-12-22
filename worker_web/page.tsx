import {createRoot} from "react-dom/client";
import {useEffect,useState,useRef,useMemo} from "react";
import { Package, Check, Search, X, PencilLine, CircleAlert, LogOut, MapPin, RotateCw, ListChecks, UserRound } from "lucide-react";

type Item={serial:string,pallet:string,model:string,store:string};
type Status="pending"|"found"|"missing";
type Mark={id:number,at:number,pos:number,status:Status,nick:string,note:string,actual:string,mine?:number};
type Job={title:string,total:number};
type Draft={pos:number,prev:number,status:Status,note:string,actual:string};
const labels={all:"Все",pending:"Осталось",found:"Найдено",missing:"Не найдено"};
const clean=(s:string)=>s.trim().replace(/^s\s*\/\s*n\s*[:#]?\s*|^sn(?:\s+|[:#]\s*)/i,"").replace(/\s/g,"").toUpperCase();
const time=(at:number)=>new Date(at).toLocaleString("ru-RU",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"});
class RequestError extends Error {constructor(public code:number,msg:string){super(msg)}}
type Reply={error?:string,session:string,items?:Item[],task:Job,nick:string,updates:Mark[],more:boolean,mark:Mark};
async function send(body:object){
  let r;
  try {
    r=await fetch("/api/check",{method:"POST",cache:"no-store",headers:{"Content-Type":"application/json"},
      body:JSON.stringify(body),signal:AbortSignal.timeout(40000)});
  }catch{throw new RequestError(0,"Нет связи с ПК руководителя. Проверьте интернет и уточните, открыта ли программа.");}
  const data=await r.json().catch(()=>null) as Reply|null;
  if(!data||!r.ok)throw new RequestError(r.status,data?.error||"Связь с ПК прервалась. Уточните у руководителя, действует ли ссылка.");
  return data;
}

// PalletFinder sends a separate block for every store, starting with its network name.
function Stores({value}:{value:string}){
  const kinds=new Map([["чижик","chizhik"],["перекресток","perek"],["пятерочка","five"],["ремонт","repair"]]);
  return <div className="stores">{value.trim().split(/\r?\n\s*\r?\n/).map((block,i)=>{
    const [name,...details]=block.split(/\r?\n/);
    const kind=kinds.get(name.trim().toLowerCase().replaceAll("ё","е"))||"other";
    return <div className={"shop "+kind} key={i}>
      <span>{name}</span>{details.length>0&&<div>{details.join("\n")}</div>}
    </div>;
  })}</div>;
}

export default function Page(){
  const [link,setLink]=useState(""), [ready,setReady]=useState(false),[session,setSession]=useState("");
  const [nick,setNick]=useState(""),[who,setWho]=useState(""),[error,setError]=useState(""),[fatal,setFatal]=useState("");
  const [job,setJob]=useState<Job|null>(null),[items,setItems]=useState<Item[]>([]),[marks,setMarks]=useState<Record<number,Mark>>({});
  const [query,setQuery]=useState(""),[tab,setTab]=useState<keyof typeof labels>("all"),[limit,setLimit]=useState(60);
  const [busy,setBusy]=useState(false),[draft,setDraft]=useState<Draft|null>(null),[last,setLast]=useState(0);
  const [notice,setNotice]=useState(""), [retry,setRetry]=useState(0);
  const modal=useRef<HTMLDialogElement>(null),search=useRef<HTMLInputElement>(null);
  const sessionKey=(code:string)=>"pf-access-"+code.slice(0,20);
  useEffect(()=>{
    const code=location.hash.slice(1);
    if(/^[a-f0-9]{64}$/.test(code)){
      setLink(code);
      try {setSession(localStorage.getItem(sessionKey(code))||"")}catch{}
    }
    setReady(true);
    function reload(){location.reload()}
    window.addEventListener("hashchange",reload);
    return ()=>window.removeEventListener("hashchange",reload);
  },[]);
  function leave(){
    try{localStorage.removeItem(sessionKey(link))}catch{}
    setSession("");setWho("");setJob(null);setItems([]);setMarks({});setDraft(null);setQuery("");setNick("");setLast(0);setError("");setNotice("");setTab("all");
  }
  function logout(){
    void send({cmd:"leave",link,session}).catch(()=>{});
    leave();
  }
  function report(e:unknown){
    const text=e instanceof Error?e.message:"Не удалось подключиться.";
    if(e instanceof RequestError && e.code===404){leave();setFatal(text);return}
    if(e instanceof RequestError && e.code===401)leave();
    setError(text);
  }
  async function register(){
    if(!nick.trim()||busy)return;
    setBusy(true);setError("");
    try{
      const data=await send({link,cmd:"register",nick:nick.trim()});
      try{localStorage.setItem(sessionKey(link),data.session)}catch{}
      setSession(data.session);
    }catch(e){report(e)}finally{setBusy(false)}
  }
  function merge(events:Mark[]){
    if(!events.length)return;
    setMarks(old=>{
      const next={...old};
      for(const row of events)if((next[row.pos]?.id||0)<row.id)next[row.pos]=row;
      return next;
    });
  }
  useEffect(()=>{
    if(!session)return;
    let active=true,after:number|undefined,loading=false;
    async function read(){
      if(loading||!active||document.hidden)return;
      loading=true;
      try{
        while(active){
          const res=await send({cmd:"read",session,link,after});
          if(!active)return;
          if(res.items){setItems(res.items);setJob(res.task);setWho(res.nick)}
          merge(res.updates);
          after=res.updates.at(-1)?.id??after??0;
          if(!res.more)break;
        }
        setLast(Date.now());
        setError(old=>old.startsWith("Нет связи")||old.startsWith("Связь")||old.startsWith("Сервис временно")?"":old);
      }catch(e){if(active)report(e)}
      finally{loading=false}
    }
    void read();
    const timer=setInterval(read,5000);
    document.addEventListener("visibilitychange",read);
    return ()=>{active=false;clearInterval(timer);document.removeEventListener("visibilitychange",read)};
  },[session,link,retry]);
  useEffect(()=>{
    if(draft&&!modal.current?.open)modal.current?.showModal();
    if(!draft)modal.current?.close();
  },[draft]);
  useEffect(()=>{if(notice){const t=setTimeout(()=>setNotice(""),3200);return ()=>clearTimeout(t)}},[notice]);
  async function save(change:Draft){
    if(busy)return;
    setBusy(true);setError("");
    try{
      const res=await send({cmd:"mark",link,session,...change,actual:change.status==="found"?change.actual:""});
      merge([res.mark]);setDraft(null);setNotice(items[change.pos].serial+" · "+labels[change.status]);setLast(Date.now());
    }catch(e){
      if(e instanceof RequestError&&e.code===409){setDraft(null);setRetry(v=>v+1)}
      report(e);
    }finally{setBusy(false)}
  }
  const counts={all:items.length,found:0,missing:0,pending:items.length};
  for(const m of Object.values(marks))if(m.status!=="pending"){counts[m.status]++;counts.pending--}
  const visible=useMemo(()=>{
    const q=clean(query);
    return items.map((item,pos)=>({item,pos,m:marks[pos]})).filter(({item,m})=>
      (tab==="all"||(m?.status||"pending")===tab) && (!q||
      [item.serial,item.pallet,item.model,item.store,m?.actual,m?.note,m?.nick].some(f=>f&&clean(f).includes(q))))
      .sort((a,b)=>Number(clean(b.item.serial)===q)-Number(clean(a.item.serial)===q));
  },[query,items,marks,tab]);
  const warning=error?<div className="warning" role="alert"><CircleAlert size={19}/>{error}<button onClick={()=>{setError("");setRetry(v=>v+1)}}>Обновить</button></div>:null;
  return <main>
    <header><span className="logo"><Package size={23}/></span><b>PalletFinder</b>
      {job&&<button className="who" disabled={busy} onClick={logout} aria-label={"Выйти · "+who}><span>{who}</span><LogOut size={17}/></button>}
    </header>
    {!job?<section className="welcome">
      <div className="emblem"><ListChecks size={34}/></div>
      <h1>{fatal?"Задание недоступно":"Проверка палет"}</h1>
      {fatal?<p>{fatal}</p>:!ready?<p>Открываем…</p>:!link?<p>Откройте ссылку от руководителя. У каждого задания своя ссылка.</p>:session?<p>Загружаем задание…</p>:
      <form onSubmit={e=>{e.preventDefault();void register()}}>
        <p>Введите ник. Ваши отметки и время работы увидит руководитель на своём ПК.</p>
        <label htmlFor="nick">Ваш ник</label><div className="search"><UserRound size={20}/><input id="nick" required maxLength={32} placeholder="Например, Саша" value={nick} onChange={e=>setNick(e.target.value)}/></div>
        <button className="primary" disabled={busy||!nick.trim()}>{busy?"Открываем…":"Начать проверку"}</button>
      </form>}{warning}
    </section>:<>
      <section className="overview">
        <h1>{job.title}</h1>
        <div className="totals"><span>Проверено <b>{items.length-counts.pending} из {items.length}</b></span>
          <small>{last?"Сверено в "+time(last).slice(-5):"Загрузка…"}</small></div>
        <div className="meter"><i style={{width:100*counts.found/items.length+"%"}}/><i style={{width:100*counts.missing/items.length+"%"}}/></div>
      </section>
      <section className="bar">
        <div className="search"><Search size={20}/><input ref={search} type="text" inputMode="search" autoComplete="off" autoCorrect="off" spellCheck={false} aria-label="Поиск по заданию" placeholder="Серийник, палета или магазин" value={query} onChange={e=>{setQuery(e.target.value);setLimit(60)}} onKeyDown={e=>{if(e.key==="Enter")search.current?.select()}}/>
          {query&&<button aria-label="Очистить" onClick={()=>{setQuery("");search.current?.focus()}}><X size={20}/></button>}</div>
        <nav>{(["all","pending","found","missing"] as const).map(t=>
          <button key={t} aria-pressed={tab===t} className={t} onClick={()=>{setTab(t);setLimit(60)}}>{labels[t]}<b>{counts[t]}</b></button>)}</nav>
        {!draft&&warning}
      </section>
      <div className="rows">
        {visible.slice(0,limit).map(({pos,item,m})=>{
          const status=m?.status||"pending";
          const start={pos,prev:m?.id||0,status,actual:m?.mine?m.actual:"",note:m?.mine?m.note:""};
          return <article key={pos} className={status}>
            <div className="line"><strong>{item.serial}</strong><span className="place"><MapPin size={16}/>{/^\d/.test(item.pallet)?"Палета ":""}{item.pallet||"Без палеты"}</span></div>
            {item.model&&<p>{item.model}</p>}
            {item.store&&<Stores value={item.store}/>}
            {m&&<div className="author">{m.nick} · {time(m.at)}{m.actual&&<b> · Фактически {m.actual}</b>}{m.note&&<p>{m.note}</p>}</div>}
            <div className="actions">
              <button disabled={busy} aria-pressed={status==="found"} onClick={()=>save({...start,status:status==="found"?"pending":"found"})}><span className="box">{status==="found"&&<Check size={17} strokeWidth={3}/>}</span>{status==="found"?"Найдено":"Нашёл"}</button>
              <button disabled={busy} aria-pressed={status==="missing"} onClick={()=>save({...start,status:status==="missing"?"pending":"missing"})}>{status==="missing"?<><RotateCw size={15}/>Не найдено</>:"Не нашёл"}</button>
              <button aria-label="Указать палету или комментарий" title="Палета и комментарий" disabled={busy} onClick={()=>setDraft(start)}><PencilLine size={20}/></button>
            </div>
          </article>})}
        {!visible.length&&<div className="empty">{query?"По этому запросу в разделе нет позиций.":tab==="pending"?"Все позиции проверены.":"Пока нет позиций."}
          {(tab!=="all"||query)&&<button onClick={()=>{setTab("all");setQuery("")}}>Показать весь список</button>}</div>}
        {limit<visible.length&&<button className="more" onClick={()=>setLimit(n=>n+60)}>Показать ещё · осталось {visible.length-limit}</button>}
      </div>
      <dialog ref={modal} onCancel={()=>setDraft(null)}>
        {draft&&<form onSubmit={e=>{e.preventDefault();void save(draft)}}>
          <div className="line"><strong>{items[draft.pos].serial}</strong><button type="button" aria-label="Закрыть" onClick={()=>setDraft(null)}><X/></button></div>
          <label>Результат<select value={draft.status} onChange={e=>setDraft({...draft,status:e.target.value as Status})}>
            <option value="pending">Ещё не проверено</option><option value="found">Найдено</option><option value="missing">Не найдено</option></select></label>
          {draft.status==="found"&&<label>Фактическая палета<input maxLength={48} placeholder="Номер палеты" value={draft.actual} onChange={e=>setDraft({...draft,actual:e.target.value})}/></label>}
          <label>Комментарий<textarea rows={3} maxLength={280} value={draft.note} onChange={e=>setDraft({...draft,note:e.target.value})}/></label>
          {warning}<button disabled={busy} className="primary">Сохранить</button>
        </form>}
      </dialog>
      {notice&&<output aria-live="polite">{notice}</output>}
    </>}
  </main>
}

createRoot(document.getElementById("root")!).render(<Page/>);

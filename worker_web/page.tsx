import {createRoot} from "react-dom/client";
import {useEffect,useState,useRef,useMemo} from "react";
import { Package, Check, Search, X, PencilLine, CircleAlert, LogOut, MapPin, RotateCw, ListChecks, UserRound, Copy, KeyRound } from "lucide-react";

type Item={serial:string,pallet:string,model:string,store:string};
type Status="pending"|"found"|"missing";
type Mark={id:number,at:number,pos:number,status:Status,nick:string,note:string,actual:string,mine?:number};
type Job={title:string,total:number};
type Draft={pos:number,prev:number,status:Status,note:string,actual:string};
const labels={all:"Все",pending:"Осталось",found:"Найдено",missing:"Не найдено"};
const clean=(s:string)=>s.trim().replace(/^s\s*\/\s*n\s*[:#]?\s*|^sn(?:\s+|[:#]\s*)/i,"").replace(/\s/g,"").toUpperCase();
const time=(at:number)=>new Date(at).toLocaleString("ru-RU",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"});
class RequestError extends Error {constructor(public code:number,msg:string){super(msg)}}
type Reply={error?:string,reason?:string,code:string,session:string,items?:Item[],task:Job,nick:string,updates:Mark[],more:boolean,mark:Mark};
const connectionError=()=>new RequestError(0,"Нет связи с ПК руководителя. Проверяем подключение. Если адрес сменился, попросите новую ссылку.");
async function send(body:{cmd:string;[key:string]:unknown}){
  let r:Response,data:Reply;
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),body.cmd==="mark"?15000:40000);
  try {
    r=await fetch("/api/check",{method:"POST",cache:"no-store",redirect:"error",headers:{"Content-Type":"application/json"},
      keepalive:body.cmd==="mark",body:JSON.stringify(body),signal:controller.signal});
    if(!r.headers.get("content-type")?.toLowerCase().startsWith("application/json"))throw connectionError();
    data=await r.json();
  }catch{throw connectionError()}
  finally{clearTimeout(timeout)}
  // A relay error page (even a 401 or 404) says nothing about the employee's access.
  if(!data||typeof data!=="object"||r.status>=500)throw connectionError();
  if(!r.ok){
    if((r.status===401&&data.reason!=="session_ended")||(r.status===404&&data.reason!=="link_closed")||
       typeof data.error!=="string")throw connectionError();
    throw new RequestError(r.status,data.error);
  }
  if(body.cmd==="mark"&&(!data.mark||data.mark.pos!==body.pos||data.mark.status!==body.status||!Number.isSafeInteger(data.mark.id)))throw connectionError();
  if(body.cmd==="read"&&(!Array.isArray(data.updates)||(body.after===undefined&&(!Array.isArray(data.items)||!data.task))))throw connectionError();
  if((body.cmd==="register"||body.cmd==="resume")&&!/^[a-f0-9]{64}$/.test(data.session))throw connectionError();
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
  const [pendingMark,setPendingMark]=useState<Draft|null>(null),[paused,setPaused]=useState(false);
  const [notice,setNotice]=useState(""), [retry,setRetry]=useState(0);
  const modal=useRef<HTMLDialogElement>(null),search=useRef<HTMLInputElement>(null);
  const [restore,setRestore]=useState(false),[loginCode,setLoginCode]=useState(""),[duplicate,setDuplicate]=useState(false);
  const [mine,setMine]=useState<Record<number,Mark>>({}),[historyLimit,setHistoryLimit]=useState(40);
  const [codeVisible,setCodeVisible]=useState(false),[myCode,setMyCode]=useState(""),[codeError,setCodeError]=useState(""),[copyText,setCopyText]=useState("");
  const personal=useRef<HTMLDialogElement>(null),codeSeq=useRef(0);
  function entry(back:boolean){
    setRestore(back);setError("");setLoginCode("");setDuplicate(false);
  }
  function hideCode(){
    codeSeq.current++;setCodeVisible(false);setMyCode("");setCodeError("");setCopyText("");
  }
  function closeProfile(){
    hideCode();setHistoryLimit(40);
  }
  function openProfile(){
    if(!personal.current?.open)personal.current?.showModal();
    if(personal.current)personal.current.scrollTop=0;
  }
  async function openCode(){
    openProfile();
    const seq=++codeSeq.current;
    setCodeVisible(true);setCodeError("");setCopyText("");
    try{
      const data=await send({cmd:"myCode",link,session});
      if(seq===codeSeq.current)setMyCode(data.code);
    }catch(e){
      if(seq!==codeSeq.current)return;
      if(e instanceof RequestError&&(e.code===401||e.code===404)){report(e);return}
      setCodeError("Не удалось получить код. Проверьте связь и попробуйте ещё раз.");
    }
  }
  async function copyCode(){
    const seq=codeSeq.current;
    try{await navigator.clipboard.writeText(myCode);if(seq===codeSeq.current)setCopyText("Код скопирован. Не передавайте его другим сотрудникам.")}
    catch{if(seq===codeSeq.current)setCopyText("Скопировать не удалось. Запишите эти 5 цифр.")}
  }
  useEffect(()=>{
    if(!myCode)return;
    const t=setTimeout(hideCode,60000);
    return ()=>clearTimeout(t);
  },[myCode]);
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
  const loginVersion=useRef(0);
  function leave(){
    loginVersion.current++;setBusy(false);setPendingMark(null);setPaused(false);
    try{if(localStorage.getItem(sessionKey(link))===session)localStorage.removeItem(sessionKey(link))}catch{}
    personal.current?.close();closeProfile();setMine({});entry(true);setLimit(60);
    setSession("");setWho("");setJob(null);setItems([]);setMarks({});setDraft(null);setQuery("");setNick("");setLast(0);setError("");setNotice("");setTab("all");
  }
  function logout(){
    if(!confirm("Выйти из профиля? Ваши отметки сохранены. Для возврата понадобится код из профиля или от руководителя."))return;
    void send({cmd:"leave",link,session}).catch(()=>{});
    leave();
  }
  function report(e:unknown){
    const text=e instanceof Error?e.message:"Не удалось подключиться.";
    if(e instanceof RequestError && e.code===423)setPaused(true);
    if(e instanceof RequestError && e.code===404){leave();setFatal(text);return}
    if(e instanceof RequestError && e.code===401)leave();
    setError(text);
  }
  async function register(distinct=false){
    if(busy||(restore ? ![5,10].includes(loginCode.length) : !nick.trim()||(duplicate&&!distinct)))return;
    setBusy(true);setError("");
    try{
      const data=await send(restore?{link,cmd:"resume",code:loginCode}:{link,cmd:"register",nick:nick.trim(),checkNick:!distinct});
      try{localStorage.setItem(sessionKey(link),data.session)}catch{}
      setSession(data.session);setLoginCode("");setDuplicate(false);
      if(restore)setNotice("Вы вернулись в свой профиль");
    }catch(e){
      if(!restore&&e instanceof RequestError&&e.code===409&&e.message.startsWith("Этот ник"))setDuplicate(true);
      else report(e);
    }finally{setBusy(false)}
  }
  function merge(events:Mark[]){
    if(!events.length)return;
    if(events.some(m=>m.mine))setMine(old=>{
      const next={...old};
      for(const row of events)if(row.mine&&(next[row.pos]?.id||0)<row.id)next[row.pos]=row;
      return next;
    });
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
        setLast(Date.now());setPaused(false);
        setError(old=>old.startsWith("Руководитель приостановил")||old.startsWith("Доступ по этому адресу")||old.startsWith("Нет связи")||old.startsWith("Связь")||old.startsWith("Сервис временно")?"":old);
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
  useEffect(()=>{
    if(!pendingMark)return;
    const mark=marks[pendingMark.pos];
    if(!mark||mark.id<=pendingMark.prev)return;
    const matches=mark.mine&&mark.status===pendingMark.status&&mark.note===pendingMark.note.trim()&&
      mark.actual===(pendingMark.status==="found"?pendingMark.actual.trim():"");
    setPendingMark(null);
    if(matches){
      setNotice("Сохранено · "+items[mark.pos].serial);
      setDraft(old=>old===pendingMark?null:old);
    }else setError("Позиция "+items[mark.pos].serial+" уже изменена. Проверьте её перед исправлением.");
  },[pendingMark,marks,items]);
  async function save(change:Draft){
    if(busy||paused)return;
    const generation=loginVersion.current,serial=items[change.pos].serial;
    const request={cmd:"mark",link,session,...change,retry:pendingMark===change,actual:change.status==="found"?change.actual:""};
    setBusy(true);setError("");setNotice("");
    try{
      let res:Reply;
      try{res=await send(request)}
      catch(e){
        if(!(e instanceof RequestError)||e.code!==0||generation!==loginVersion.current)throw e;
        setNotice("Проверяем сохранение · "+serial);
        await new Promise(resolve=>setTimeout(resolve,1200));
        if(generation!==loginVersion.current)return;
        res=await send({...request,retry:true});
      }
      if(generation!==loginVersion.current)return;
      setPendingMark(null);merge([res.mark]);setDraft(null);setNotice("Сохранено · "+serial+" · "+(change.status==="pending"?"Отметка снята":labels[change.status]));setLast(Date.now());
    }catch(e){
      if(generation!==loginVersion.current)return;
      setNotice("");
      if(e instanceof RequestError&&e.code===0){
        setPendingMark(change);
        return;
      }
      if(e instanceof RequestError&&e.code===409){setPendingMark(null);setDraft(null);setRetry(v=>v+1)}
      report(e);
    }finally{if(generation===loginVersion.current)setBusy(false)}
  }
  const mineList=useMemo(()=>Object.values(mine).sort((a,b)=>b.id-a.id),[mine]);
  const mineFound=mineList.filter(m=>m.status==="found").length,mineMissing=mineList.filter(m=>m.status==="missing").length;
  const counts={all:items.length,found:0,missing:0,pending:items.length};
  for(const m of Object.values(marks))if(m.status!=="pending"){counts[m.status]++;counts.pending--}
  const visible=useMemo(()=>{
    const q=clean(query);
    return items.map((item,pos)=>({item,pos,m:marks[pos]})).filter(({item,m})=>
      (tab==="all"||(m?.status||"pending")===tab) && (!q||
      [item.serial,item.pallet,item.model,item.store,m?.actual,m?.note,m?.nick].some(f=>f&&clean(f).includes(q))))
      .sort((a,b)=>Number(clean(b.item.serial)===q)-Number(clean(a.item.serial)===q));
  },[query,items,marks,tab]);
  const warning=pendingMark||error?<div className="warning" role="alert">
    <CircleAlert size={19}/>
    {pendingMark&&<>Нет подтверждения для {items[pendingMark.pos]?.serial}.
      <button type="button" disabled={busy||paused} onClick={()=>save(pendingMark)}>Повторить отправку</button>
      <button type="button" disabled={busy} onClick={()=>setPendingMark(null)}>Скрыть</button></>}
    {error&&<>{error}<button type="button" onClick={()=>{setError("");setRetry(v=>v+1)}}>Обновить</button></>}
  </div>:null;
  return <main>
    <header><span className="logo"><Package size={23}/></span><b>PalletFinder</b>
      {job&&<button className="who" disabled={busy} onClick={openProfile} aria-label={"Мой профиль · "+who}><UserRound size={17}/><span>{who}</span></button>}
    </header>
    {!job?<section className="welcome">
      <div className="emblem"><ListChecks size={34}/></div>
      <h1>{fatal?"Задание недоступно":"Проверка палет"}</h1>
      {fatal?<p>{fatal}</p>:!ready?<p>Открываем…</p>:!link?<p>Откройте ссылку от руководителя. У каждого задания своя ссылка.</p>:session?<p>Загружаем задание…</p>:
      <form onSubmit={e=>{e.preventDefault();void register()}}>
        <div className="entry-tabs" role="group" aria-label="Вход в задание">
          <button type="button" disabled={busy} aria-pressed={!restore} onClick={()=>entry(false)}>Впервые</button>
          <button type="button" disabled={busy} aria-pressed={restore} onClick={()=>entry(true)}>Вернуться в профиль</button>
        </div>
        {restore?<><p>Введите 5 цифр из своего профиля. Старый код из 10 цифр тоже действует. Если кода нет, попросите его у руководителя.</p>
          <label htmlFor="access">Код для возврата</label>
          <input id="access" type="text" inputMode="numeric" autoComplete="off" required maxLength={14} placeholder="5 цифр" value={loginCode}
            onChange={e=>{setLoginCode(e.target.value.replace(/[^0-9]/g,""));setError("")}}/>
        </>:<><p>Введите ник для нового профиля. Ваши отметки сохраняются на ПК руководителя.</p>
          <label htmlFor="nick">Ваш ник</label><div className="search"><UserRound size={20}/><input id="nick" required maxLength={32} placeholder="Например, Саша" value={nick} onChange={e=>{setNick(e.target.value);setDuplicate(false);setError("")}}/></div></>}
        {duplicate&&!restore?<div className="duplicate">
          <p>В этом задании уже есть такой ник. Чтобы сохранить историю в одном профиле, войдите по коду.</p>
          <button type="button" className="primary" disabled={busy} onClick={()=>entry(true)}>Вернуться в профиль</button>
          <button type="button" className="distinct" disabled={busy} onClick={()=>void register(true)}>Я другой сотрудник с таким ником</button>
        </div>:<button className="primary" disabled={busy||(restore?![5,10].includes(loginCode.length):!nick.trim())}>{busy?"Открываем…":restore?"Продолжить проверку":"Начать проверку"}</button>}
      </form>}{warning}
    </section>:<>
      <section className="overview">
        <h1>{job.title}</h1>
        <div className="totals"><span>Проверено <b>{items.length-counts.pending} из {items.length}</b></span>
          <small>{last?"Сверено в "+time(last).slice(-5):"Загрузка…"}</small></div>
        <div className="meter"><i style={{width:100*counts.found/items.length+"%"}}/><i style={{width:100*counts.missing/items.length+"%"}}/></div>
        <div className="my-tools">
          <button type="button" disabled={busy} onClick={openProfile}>Мои отметки · {mineList.length}</button>
          <button type="button" disabled={busy} onClick={openCode}><KeyRound size={15}/>Код для возврата</button>
        </div>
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
              <button disabled={busy||paused||!!pendingMark} aria-pressed={status==="found"} onClick={()=>save({...start,status:status==="found"?"pending":"found"})}><span className="box">{status==="found"&&<Check size={17} strokeWidth={3}/>}</span>{status==="found"?"Найдено":"Нашёл"}</button>
              <button disabled={busy||paused||!!pendingMark} aria-pressed={status==="missing"} onClick={()=>save({...start,status:status==="missing"?"pending":"missing"})}>{status==="missing"?<><RotateCw size={15}/>Не найдено</>:"Не нашёл"}</button>
              <button aria-label="Указать палету или комментарий" title="Палета и комментарий" disabled={busy||paused||!!pendingMark} onClick={()=>setDraft(start)}><PencilLine size={20}/></button>
            </div>
          </article>})}
        {!visible.length&&<div className="empty">{query?"По этому запросу в разделе нет позиций.":tab==="pending"?"Все позиции проверены.":"Пока нет позиций."}
          {(tab!=="all"||query)&&<button onClick={()=>{setTab("all");setQuery("")}}>Показать весь список</button>}</div>}
        {limit<visible.length&&<button className="more" onClick={()=>setLimit(n=>n+60)}>Показать ещё · осталось {visible.length-limit}</button>}
      </div>
      <dialog ref={personal} className="personal" aria-label="Мой профиль" onClose={closeProfile}>
        <div className="line"><strong>{who}</strong><button type="button" aria-label="Закрыть профиль" onClick={()=>personal.current?.close()}><X size={21}/></button></div>
        <div className="my-summary">
          <span>Найдено <b>{mineFound}</b></span><span>Не найдено <b>{mineMissing}</b></span>
        </div>
        {codeVisible?<section className="code-panel">
          <div className="line"><b>Код для возврата</b><button onClick={hideCode}>Скрыть</button></div>
          {myCode?<button type="button" className="code-value" aria-label="Скопировать код" onClick={copyCode}>
            {myCode} <Copy size={18}/></button>:<p>{codeError||"Получаем код…"}</p>}
          <p role="status">{copyText||"Сохраните код для себя. По действующей ссылке нажмите «Вернуться в профиль» и введите эти цифры."}</p>
        </section>:<button type="button" className="reveal" onClick={openCode}><KeyRound size={17}/>Код для возврата</button>}
        <button type="button" className="primary" onClick={()=>{personal.current?.close();setQuery("");setLimit(60);setTab(counts.pending?"pending":"all");window.scrollTo(0,0)}}>{counts.pending?"Осталось проверить · "+counts.pending:"Вернуться ко всем позициям"}</button>
        <h2>Мои отметки</h2>
        {!mineList.length?<p>После первой отметки здесь появятся ваши результаты.</p>:<>
          <p>Последняя отметка по каждому номеру. Новые сверху.</p>
          <div className="my-history">
            {mineList.slice(0,historyLimit).map(m=><div key={m.pos}>
              <b>{items[m.pos]?.serial}</b>
              <span className={m.status}>{m.status==="pending"?"Отметка снята":labels[m.status]}</span>
              <small>{time(m.at)}{m.actual?" · Палета "+m.actual:""}{marks[m.pos]?.id!==m.id?" · Изменено позже":""}</small>
              {m.note&&<small>{m.note}</small>}
            </div>)}
          </div>
          {mineList.length>historyLimit&&<button className="more" onClick={()=>setHistoryLimit(n=>n+40)}>Показать ещё</button>}
        </>}
        <button type="button" className="signout" onClick={logout}><LogOut size={17}/>Выйти из профиля</button>
      </dialog>
      <dialog ref={modal} onCancel={()=>setDraft(null)}>
        {draft&&<form onSubmit={e=>{e.preventDefault();void save(draft)}}>
          <div className="line"><strong>{items[draft.pos].serial}</strong><button type="button" aria-label="Закрыть" onClick={()=>setDraft(null)}><X/></button></div>
          <label>Результат<select disabled={busy||!!pendingMark} value={draft.status} onChange={e=>setDraft({...draft,status:e.target.value as Status})}>
            <option value="pending">Ещё не проверено</option><option value="found">Найдено</option><option value="missing">Не найдено</option></select></label>
          {draft.status==="found"&&<label>Фактическая палета<input disabled={busy||!!pendingMark} maxLength={48} placeholder="Номер палеты" value={draft.actual} onChange={e=>setDraft({...draft,actual:e.target.value})}/></label>}
          <label>Комментарий<textarea disabled={busy||!!pendingMark} rows={3} maxLength={280} value={draft.note} onChange={e=>setDraft({...draft,note:e.target.value})}/></label>
          {warning}<button disabled={busy||paused||!!pendingMark} className="primary">Сохранить</button>
        </form>}
      </dialog>
      {notice&&<output aria-live="polite">{notice}</output>}
    </>}
  </main>
}

createRoot(document.getElementById("root")!).render(<Page/>);

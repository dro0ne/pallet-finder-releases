/* Local EXE storage is primary; browser storage remains a compatible fallback. */
const LocalState=(()=>{
  const API='http://127.0.0.1:8875';let queue=Promise.resolve(),lastError='',available=false;
  async function request(path,options={}){
    const response=await fetch(API+path,{credentials:'omit',signal:AbortSignal.timeout(20000),...options});
    const data=await response.json();if(!response.ok)throw Error(data.error||'Локальное сохранение недоступно. Запустите приложение через EXE.');
    available=true;return data;
  }
  function save(state,reason,onComplete){
    const body=JSON.stringify({state,reason});
    queue=queue.catch(()=>{}).then(async()=>{
      try{const result=await request('/api/workspace',{method:'POST',headers:{'Content-Type':'application/json'},body});lastError='';onComplete?.(true,result);return true;}
      catch(error){lastError=error.message;onComplete?.(false,error);return false;}
    });return queue;
  }
  async function flush(){await queue;return !lastError&&available;}
  // The full state has already been saved while working; this small patch covers closing immediately after typing.
  function closing(draft){navigator.sendBeacon(API+'/api/workspace-draft',new Blob([JSON.stringify(draft)],{type:'text/plain'}));}
  return {save,flush,closing,load:()=>request('/api/workspace'),history:()=>request('/api/history'),get:id=>request('/api/history/'+encodeURIComponent(id)),clearHistory:()=>request('/api/history/clear',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({confirmed:true})})};
})();

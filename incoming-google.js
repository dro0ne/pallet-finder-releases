/* Independent online source for the second workflow step. */
window.IncomingOnline=(()=>{
  let key='',timer=null,controller=null,busy=false,phase='saved',error='',loadController=null;
  const source=()=>incoming?.online||null;
  const stamp=value=>new Date(value).toLocaleString('ru-RU');
  function render(){
    const online=source();$('incomingOnlineBar').hidden=!online;
    if(!busy||!online)Transfer.hide('listProgress');
    if(!online)return;
    $('incomingAuto').checked=!!online.auto;$('incomingRefresh').disabled=busy;
    $('incomingOnlineState').textContent=(phase==='loading'?'Обновляем список…':phase==='error'?'Сохранённая копия списка':phase==='live'?'Список обновлён из Google':'Google Таблица подключена')+` · ${stamp(online.lastSync)}`;
    $('incomingOnlineError').hidden=!error;$('incomingOnlineError').textContent=error;
  }
  function schedule(){clearTimeout(timer);timer=null;if(source()?.auto)timer=setTimeout(()=>{if(!document.hidden)void refresh(true);else schedule();},60000);}
  function changed(){
    const online=source(),next=online?online.id+'\n'+online.sheet:'';
    if(next!==key){key=next;controller?.abort();busy=false;error='';phase=online&&Date.now()-Date.parse(online.lastSync)<10000?'live':'saved';schedule();}
    render();
  }
  async function refresh(silent=false){
    if(!source()||busy)return false;
    const snapshot=incoming,online=source(),current=new AbortController();controller=current;busy=true;phase='loading';error='';render();
    try{
      if(!navigator.onLine)throw Error('Нет интернета. Используется сохранённый список магазинов.');
      PalletOnline.parseLink(online.url);const loaded=await PalletOnline.loadRows(online,current.signal,!silent,'listProgress');
      if(current.signal.aborted||incoming!==snapshot)return false;
      if(loaded.unchanged){online.lastSync=loaded.fetchedAt;phase='live';render();persist();if(!silent)toast('Изменений в списке нет.');return true;}
      Transfer.show('listProgress','apply');
      await new Promise(resolve=>setTimeout(resolve,0));
      if(current.signal.aborted||incoming!==snapshot)return false;
      const rows=loaded.rows;
      const config=Reconcile.resolve(rows,online.config||snapshot.config);
      const entries=Reconcile.parse(rows,config,{name:loaded.name,sheet:online.sheet,columnName});
      if(snapshot.checked&&results.filter(r=>r.origin!=='incoming').length+entries.length>10000)throw Error('Новый список не помещается в журнал. Скачайте результаты и очистите журнал.');
      phase='live';setIncomingSource({name:loaded.name,sheet:online.sheet,entries,config,online:{...online,config,rowSignature:loaded.signature,lastSync:loaded.fetchedAt}},{refresh:true});
      if(!silent)toast('Список обновлён. SAP, примечания и результаты сверки пересчитаны.');
      return true;
    }catch(e){if(!current.signal.aborted&&incoming===snapshot){phase='error';error=e.message+` Последняя успешная загрузка: ${stamp(online.lastSync)}.`;if(!silent)toast(e.message);}return false;}
    finally{if(controller===current){controller=null;busy=false;render();schedule();}}
  }
  $('incomingGoogleBtn').onclick=()=>{$('incomingGoogleLink').value=source()?.url||'';$('incomingGoogleAuto').checked=source()?.auto??true;$('incomingGoogleError').textContent='';$('incomingGoogleDialog').showModal();$('incomingGoogleLink').focus();};
  $('incomingGoogleForm').onsubmit=async event=>{
    event.preventDefault();loadController?.abort();const current=new AbortController();loadController=current;
    $('loadIncomingGoogle').disabled=true;$('incomingGoogleError').textContent='';
    try{
      const link=PalletOnline.parseLink($('incomingGoogleLink').value),loaded=await PalletOnline.loadWorkbook(link,current.signal);
      if(current.signal.aborted)return;
      const online={...link,auto:$('incomingGoogleAuto').checked,lastSync:new Date().toISOString()};
      $('incomingGoogleDialog').close();await beginImport({mode:'serials',name:loaded.name,book:loaded.book,rows:null,online});
    }catch(e){if(!current.signal.aborted)$('incomingGoogleError').textContent=e.message;}
    finally{if(loadController===current){$('loadIncomingGoogle').disabled=false;loadController=null;}}
  };
  $('incomingGoogleDialog').addEventListener('close',()=>{loadController?.abort();$('loadIncomingGoogle').disabled=false;});
  $('incomingRefresh').onclick=()=>void refresh();
  $('incomingAuto').onchange=()=>{if(source()){source().auto=$('incomingAuto').checked;persist();render();schedule();}};
  $('incomingDisconnect').onclick=()=>{if(incoming){controller?.abort();incoming={...incoming,online:null};changed();persist();toast('Обновление списка отключено. Строки и результаты сохранены.');}};
  window.addEventListener('online',()=>{if(source()?.auto)void refresh(true);});
  window.addEventListener('offline',()=>{if(source()){phase='error';error='Нет интернета. Используется последняя сохранённая копия списка.';render();}});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&source()?.auto&&Date.now()-Date.parse(source().lastSync)>60000)void refresh(true);});
  window.AppReady.then(()=>{changed();if(source()?.auto)void refresh(true);});
  return {changed,refresh};
})();

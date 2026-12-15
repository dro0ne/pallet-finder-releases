/* Google exports are read by our loopback helper to preserve every mixed-type serial. */
window.PalletOnline = (() => {
  const API='http://127.0.0.1:8875';
  let candidate=null, dialogController=null, dialogVersion=0;
  let timer=null, refreshController=null, busy=false, sourceKey='', phase='saved', lastError='';

  function parseLink(value) {
    let url;
    try {url=new URL(String(value).trim());}catch{throw Error('Вставьте полную ссылку на Google Таблицу.');}
    const match=url.pathname.match(/^\/spreadsheets\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{20,200})(?:\/|$)/);
    if(url.protocol!=='https:' || url.hostname!=='docs.google.com' || url.port || url.username || url.password || !match)throw Error('Нужна ссылка вида https://docs.google.com/spreadsheets/d/… из адресной строки Google Таблицы.');
    const resourceKey=url.searchParams.get('resourcekey')||'';
    if(resourceKey && !/^[A-Za-z0-9_-]{1,200}$/.test(resourceKey))throw Error('Ключ доступа в ссылке повреждён. Скопируйте ссылку заново.');
    const canonical=new URL(`https://docs.google.com/spreadsheets/d/${match[1]}/edit`);
    if(resourceKey)canonical.searchParams.set('resourcekey',resourceKey);
    return {id:match[1],resourceKey,url:canonical.href};
  }
  function source() {return base.payload.online || null;}
  function stamp(value) {
    const date=new Date(value);
    return Number.isNaN(date.getTime())?'ещё не обновлялась':date.toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'});
  }
  async function loadWorkbook(link,signal) {
    let response;
    try {
      response=await fetch(API+'/api/google-sheet',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'omit',cache:'no-store',body:JSON.stringify({id:link.id,resourceKey:link.resourceKey}),signal:AbortSignal.any([signal,AbortSignal.timeout(35000)].filter(Boolean))});
    } catch(error) {
      if(signal?.aborted)throw error;
      if(error.name==='TimeoutError')throw Error('Google долго отвечает. Повторите загрузку позже.');
      throw Error(navigator.onLine?'Нет связи с модулем подключения. Перезапустите приложение через ярлык «Поиск палет» на рабочем столе.':'Нет интернета. Сохранённая база остаётся доступной.');
    }
    if(!response.ok) {
      let message='Не удалось прочитать Google Таблицу. Проверьте ссылку и доступ на чтение по ссылке.';
      try {message=(await response.json()).error || message;}catch{}
      throw Error(message);
    }
    const blob=await response.blob();
    const book=await Excel.open(blob);
    let name='Google Таблица';
    try {name=decodeURIComponent(response.headers.get('X-Spreadsheet-Name')||'').replace(/\.xlsx$/i,'')||name;}catch{}
    return {book,name};
  }
  async function loadRows(online,signal,force=false,progressId='baseProgress') {
    Transfer.show(progressId,'connect');
    return Transfer.post(API+'/api/google-sheet/rows',{
      id:online.id,resourceKey:online.resourceKey||'',sheet:online.sheet,
      signature:online.rowSignature||'',force
    },AbortSignal.any([signal,AbortSignal.timeout(35000)].filter(Boolean)),progressId);
  }
  function render() {
    const online=source();
    $('onlineBar').hidden=!online;
    if(!busy||!online)Transfer.hide('baseProgress');
    $('connectionBadge').classList.toggle('is-stale',!!online && phase!=='live');
    $('connectionBadge').querySelector('b').textContent=!online?'Локальная база':phase==='loading'?'Обновляем базу…':phase==='live'?'Google Таблица': 'Сохранённая копия';
    $('privacyNote').textContent=online?'База читается из Google; поиск выполняется на компьютере':'Ваши файлы остаются на этом компьютере';
    if(!online)return;
    $('onlineStatus').textContent=phase==='loading'?'Загружаем изменения из Google…':phase==='error'?'Поиск по сохранённой копии':phase==='live'?'База обновлена из Google':'Google Таблица подключена';
    $('onlineTime').textContent=`Последняя загрузка: ${stamp(online.lastSync)}`;
    $('onlineAuto').checked=!!online.auto;
    $('refreshGoogle').disabled=busy;
    $('refreshGoogle').textContent=busy?'Обновление…':'Обновить';
    $('onlineError').hidden=!lastError;
    $('onlineError').textContent=lastError;
    try {$('openGoogle').href=parseLink(online.url).url;}catch{$('openGoogle').removeAttribute('href');}
  }
  function schedule(delay=60000) {
    clearTimeout(timer);timer=null;
    if(source()?.auto)timer=setTimeout(()=>{if(!document.hidden)void refresh(true);else schedule();},delay);
  }
  function baseChanged() {
    const online=source(), key=online?`${online.id}\n${online.sheet}\n${online.resourceKey||''}`:'';
    if(key!==sourceKey) {
      sourceKey=key;refreshController?.abort();busy=false;phase='saved';lastError='';
      clearTimeout(timer);timer=null;
      if(online?.auto)schedule(0);
    }
    render();
  }
  async function refresh(silent=false) {
    const online=source();
    if(!online || busy)return false;
    const payloadAtStart=base.payload;
    busy=true;phase='loading';lastError='';render();
    const controller=new AbortController();refreshController=controller;
    try {
      if(!navigator.onLine)throw Error('Нет интернета. Поиск выполняется по последней сохранённой копии.');
      parseLink(online.url);const loaded=await loadRows(online,controller.signal,!silent);
      if(controller.signal.aborted || base.payload!==payloadAtStart)return false;
      if(loaded.unchanged){online.lastSync=loaded.fetchedAt;phase='live';render();persist();if(!silent)toast('Изменений в базе нет.');return true;}
      Transfer.show('baseProgress','apply');
      await new Promise(resolve=>setTimeout(resolve,0));
      if(controller.signal.aborted || base.payload!==payloadAtStart)return false;
      const next=parseBase({name:loaded.name,sheet:online.sheet,rows:loaded.rows,online:{...online,rowSignature:loaded.signature,lastSync:loaded.fetchedAt}});
      base=next;
      results=results.map(r=>lookup(r.query,r.input,r.origin));
      phase='live';baseUI();renderTable();persist();
      if(resultQueries)renderBatchResult();else if(lastQuery)renderResult(lookup(lastQuery));
      if(!silent)toast('База обновлена из Google. Результаты поиска пересчитаны.');
      return true;
    }catch(error) {
      if(controller.signal.aborted || base.payload!==payloadAtStart)return false;
      phase='error';lastError=`${error.message} Последняя успешная загрузка: ${stamp(online.lastSync)}.`;
      if(!silent)toast(error.message);
      return false;
    }finally {
      if(refreshController===controller) {refreshController=null;busy=false;render();schedule();}
    }
  }
  function resetCandidate() {
    dialogController?.abort();dialogController=null;dialogVersion++;candidate=null;
    $('googleSheetWrap').hidden=true;$('connectGoogle').disabled=true;$('googleError').textContent='';
    $('loadGoogle').disabled=false;$('loadGoogle').textContent='Загрузить листы';
  }
  async function preview() {
    if(!candidate)return;
    const current=candidate, version=++dialogVersion;
    $('connectGoogle').disabled=true;$('googleError').textContent='';$('googlePreview').textContent='Читаем выбранный лист…';
    try {
      const index=Number($('googleSheet').value), sheet=current.book.sheets[index].name;
      const rows=await current.book.rows(index);
      if(version!==dialogVersion || candidate!==current)return;
      const parsed=parseBase({name:current.name,sheet,rows});
      current.parsed=parsed;
      $('googlePreview').textContent=`Товаров: ${format(parsed.records.length)}\nПалет: ${new Set(parsed.groups.filter(g=>g.pallet).map(g=>g.pallet)).size}\nБез подписи палеты: ${format(parsed.records.length-parsed.assigned)}\nПовторяющихся серийников: ${format(parsed.duplicateKeys)}\n\nПодписи «ПАЛЕТ … ⬆» относятся к товарам выше в каждой паре столбцов.`;
      $('connectGoogle').disabled=false;
    }catch(error) {if(version===dialogVersion){$('googleError').textContent=error.message;$('googlePreview').textContent='Выберите лист с товарами и подписями палет.';}}
  }
  async function loadLink(event) {
    event.preventDefault();resetCandidate();
    const controller=new AbortController();dialogController=controller;
    try {
      const link=parseLink($('googleLink').value);
      $('loadGoogle').disabled=true;$('loadGoogle').textContent='Загружаем таблицу…';
      const loaded=await loadWorkbook(link,controller.signal);
      if(controller.signal.aborted || !$('googleDialog').open)return;
      candidate={...loaded,link,loadedAt:new Date().toISOString()};
      $('googleSheet').innerHTML=loaded.book.sheets.map((s,i)=>`<option value="${i}">${esc(s.name)}</option>`).join('');
      const preferred=source()?.id===link.id?source().sheet:SEED.sheet;
      const index=loaded.book.sheets.findIndex(s=>s.name===preferred);
      if(index>=0)$('googleSheet').value=index;
      $('googleSheetWrap').hidden=false;
      await preview();
    }catch(error) {if(!controller.signal.aborted)$('googleError').textContent=error.message;}
    finally {if(dialogController===controller){$('loadGoogle').disabled=false;$('loadGoogle').textContent='Загрузить листы';}}
  }
  $('googleBtn').onclick=()=>{
    resetCandidate();$('googleLink').value=source()?.url||'';$('googleAuto').checked=source()?.auto??true;
    $('googleDialog').showModal();$('googleLink').focus();
  };
  $('googleLink').addEventListener('input',resetCandidate);
  $('googleLinkForm').addEventListener('submit',loadLink);
  $('googleSheet').addEventListener('change',()=>void preview());
  $('googleDialog').addEventListener('close',resetCandidate);
  $('connectGoogle').onclick=()=>{
    if(!candidate?.parsed || $('connectGoogle').disabled)return;
    const current=candidate, metadata={...current.link,sheet:current.parsed.payload.sheet,auto:$('googleAuto').checked,lastSync:current.loadedAt};
    current.parsed.payload.online=metadata;
    // Connecting a new source is explicit; periodic refresh preserves and recomputes results.
    setBase(current.parsed);phase='live';lastError='';render();schedule();persist();
    $('googleDialog').close();toast('Google Таблица подключена. Можно искать серийники.');
  };
  $('refreshGoogle').onclick=()=>void refresh();
  $('onlineAuto').onchange=()=>{if(source()){source().auto=$('onlineAuto').checked;persist();render();schedule();}};
  $('disconnectGoogle').onclick=()=>{
    if(!source())return;
    refreshController?.abort();clearTimeout(timer);timer=null;
    base.payload={...base.payload,name:base.payload.name+' (сохранённая копия)'};delete base.payload.online;
    baseUI();persist();toast('Автообновление отключено. Сохранённая база и результаты остались доступны.');
  };
  window.addEventListener('online',()=>{if(source()?.auto)void refresh(true);});
  window.addEventListener('offline',()=>{if(source()){phase='error';lastError='Нет интернета. Поиск выполняется по последней сохранённой копии.';render();}});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden && source()?.auto && Date.now()-Date.parse(source().lastSync)>60000)void refresh(true);});
  // Initialization runs after app.js has restored the saved workbook.
  window.AppReady.then(baseChanged);
  return {baseChanged,parseLink,loadWorkbook,loadRows,refresh};
})();

function initWorkspaceHistory(){
  const dialog=$('historyDialog'),status=$('historyStatus');let working=false;
  const stamp=value=>new Date(value).toLocaleString('ru-RU');
  async function refresh(){
    status.textContent='Читаем локальную историю…';
    try{
      await LocalState.flush();const {items}=await LocalState.history();
      $('historyList').innerHTML=items.map(item=>`<article class="workspace-snapshot"><div><b>${esc(stamp(item.savedAt))}</b><span>${esc(item.reason)}</span><p>${esc(item.base||'Без базы')}<br>${esc(item.incoming||'Без списка магазинов')}</p><small>${format(item.incomingRows)} строк списка · ${format(item.results)} результатов</small></div><button class="button" data-restore-workspace="${item.id}">Восстановить</button></article>`).join('');
      status.textContent=items.length?`Сохранений: ${items.length}. Хранятся на этом компьютере.`:'История появится после загрузки базы или первого поиска.';
    }catch(error){status.textContent=error.message;$('historyList').innerHTML='';}
  }
  async function recover(saved){
    const snapshot=JSON.parse(JSON.stringify(saved));
    // Historical Google contents should stay historical until the user explicitly updates them.
    if(snapshot.payload?.online)snapshot.payload.online.auto=false;
    if(snapshot.incoming?.online)snapshot.incoming.online.auto=false;
    persist('Перед восстановлением');await LocalState.flush();
    applyWorkspace(snapshot);renderWorkspace(snapshot,'Восстановлено из истории');persist('Восстановление истории');await LocalState.flush();
    dialog.close();toast('Работа восстановлена. Автообновление Google приостановлено, если таблицы были подключены.');
  }
  async function operation(action){
    if(working)return;working=true;dialog.querySelectorAll('button').forEach(button=>button.disabled=true);
    try{await action();}catch(error){status.textContent=error.message;}
    finally{working=false;dialog.querySelectorAll('button').forEach(button=>button.disabled=false);}
  }
  $('workspaceHistoryBtn').disabled=false;
  $('workspaceHistoryBtn').onclick=()=>{dialog.showModal();void refresh();};
  $('historyList').onclick=event=>{const button=event.target.closest('[data-restore-workspace]');if(button)void operation(async()=>{const saved=await LocalState.get(button.dataset.restoreWorkspace);await recover(saved.state);});};
  $('saveWorkspaceNow').onclick=()=>void operation(async()=>{persist('Ручное сохранение');if(!await LocalState.flush())throw Error('Не удалось сохранить историю. Скачайте резервную копию.');await refresh();});
  $('refreshWorkspaceHistory').onclick=()=>void refresh();
  $('clearWorkspaceHistory').onclick=()=>{
    if(working||!confirm('Удалить все сохранения из истории? Текущая база, список, результаты и введённые номера останутся. Удалённые сохранения нельзя будет восстановить.'))return;
    void operation(async()=>{
      persist('Перед очисткой истории');
      if(!await LocalState.flush())throw Error('Не удалось сохранить текущую работу. Очистка истории отменена.');
      await LocalState.clearHistory();await refresh();
      status.textContent='История очищена. Текущая работа сохранена; новые изменения будут записываться в историю.';
      toast('История очищена. Текущая работа сохранена.');
    });
  };
  $('exportWorkspace').onclick=()=>{
    const backup={format:'pallet-finder-backup',version:1,state:workspaceState()};
    download(new Blob([JSON.stringify(backup)],{type:'application/json'}),`Поиск палет — копия ${new Date().toLocaleDateString('ru-RU')}.json`);
  };
  $('importWorkspace').onclick=()=>$('workspaceBackupFile').click();
  $('workspaceBackupFile').onchange=event=>{
    const file=event.target.files[0];event.target.value='';if(!file)return;
    void operation(async()=>{if(file.size>64*1024*1024)throw Error('Размер копии больше 64 МБ.');const backup=JSON.parse(await file.text());if(backup.format!=='pallet-finder-backup'||backup.version!==1)throw Error('Выберите резервную копию приложения в формате JSON.');await recover(backup.state);});
  };
}

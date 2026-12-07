window.AppUpdates=(()=>{
  const API='http://127.0.0.1:8875',PREF='pallet-finder-update-check';let info=null,busy=false;
  function render(){
    $('updateCurrent').textContent=info?.currentVersion||document.querySelector('meta[name="app-version"]').content;
    $('updateLatest').textContent=info?.latestVersion||'—';
    $('installUpdate').hidden=!info?.available;$('installUpdate').disabled=busy;
    $('appUpdateBtn').classList.toggle('has-update',!!info?.available);
    $('updateDescription').textContent=info?.available?'Новая версия готова к установке. Данные сверки сохранятся, приложение перезапустится.':info?'Установлена актуальная версия.':'Проверяем новые версии на GitHub…';
  }
  async function check(force=false){
    if(busy)return;busy=true;$('checkUpdate').disabled=true;$('updateError').textContent='';
    try{
      const response=await fetch(API+'/api/app-update'+(force?'?force=1':''),{credentials:'omit',signal:AbortSignal.timeout(20000)}),data=await response.json();
      if(!response.ok)throw Error(data.error||'Не удалось проверить обновление.');
      info=data;render();
    }catch(e){if($('updateDialog').open)$('updateError').textContent='Не удалось проверить обновления. Проверьте интернет и запустите приложение через EXE.';}
    finally{busy=false;$('checkUpdate').disabled=false;render();}
  }
  $('appUpdateBtn').onclick=()=>{$('updateDialog').showModal();render();void check();};
  $('checkUpdate').onclick=()=>void check(true);
  $('installUpdate').onclick=async()=>{
    if(!info?.available||busy)return;
    busy=true;render();
    if(!await saveBeforeUpdate()){busy=false;$('updateError').textContent='Не удалось сохранить данные перед перезапуском. Откройте «История» и скачайте резервную копию.';render();return;}$('updateError').textContent='';$('updateDescription').textContent='Загружаем новую версию. После проверки файл запустится автоматически…';
    try{
      const response=await fetch(API+'/api/app-update/install',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',credentials:'omit',signal:AbortSignal.timeout(120000)}),data=await response.json();
      if(!response.ok)throw Error(data.error||'Не удалось установить обновление.');
      $('updateDescription').textContent='Данные сохранены. Закрываем текущее окно и перезапускаем приложение…';
    }catch(e){busy=false;$('updateError').textContent=e.message;render();}
  };
  try{$('autoUpdateCheck').checked=localStorage.getItem(PREF)!=='off';}catch{}
  $('autoUpdateCheck').onchange=()=>{try{localStorage.setItem(PREF,$('autoUpdateCheck').checked?'on':'off');}catch{}};
  setTimeout(()=>{if($('autoUpdateCheck').checked)void check();},15000);
  setInterval(()=>{if($('autoUpdateCheck').checked&&!document.hidden)void check();},3600000);
  return {check};
})();

// Every app window owns a lease. Closing/reloading one window leaves other windows alive.
(()=>{
  const endpoint='http://127.0.0.1:8875/api/app-session',token=crypto.randomUUID();let timer=null,closed=false;
  async function send(action){
    try{const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'text/plain'},body:JSON.stringify({token,action}),credentials:'omit',signal:AbortSignal.timeout(4000)});return response.ok;}catch{return false;}
  }
  function start(){closed=false;clearInterval(timer);void send('open');timer=setInterval(()=>{if(!closed)void send('ping');},10000);}
  addEventListener('pagehide',()=>{closed=true;clearInterval(timer);navigator.sendBeacon(endpoint,new Blob([JSON.stringify({token,action:'close'})],{type:'text/plain'}));});
  addEventListener('pageshow',event=>{if(event.persisted)start();});
  start();
})();

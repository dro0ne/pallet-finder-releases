/* The local bridge streams work stages and byte counts with the final answer. */
const Transfer = (() => {
  const labels={
    save:'Сохраняем результаты…',check:'Проверяем версию на GitHub…',
    connect:'Подключаемся к Google…',download:'Скачиваем файл…',
    read:'Читаем лист…',apply:'Пересчитываем результаты…',
    verify:'Проверяем контрольную сумму…',install:'Устанавливаем обновление…',
    restart:'Перезапускаем приложение…'
  };
  function amount(bytes){
    const mb=bytes>=1024*1024;
    return (bytes/(mb?1024*1024:1024)).toLocaleString('ru-RU',{maximumFractionDigits:1})+(mb?' МБ':' КБ');
  }
  function show(id,phase,received=0,total=0){
    const box=$(id),bar=$(id+'Bar'),value=$(id+'Value');
    box.hidden=false;
    $(id+'Label').textContent=labels[phase]||'Обновляем…';
    const measured=phase==='download'&&total>0;
    const percent=measured?Math.min(100,Math.floor(received*100/total)):null;
    if(measured||phase==='restart')bar.value=percent??100;
    else bar.removeAttribute('value');
    value.textContent=measured?`${percent}% · ${amount(received)} из ${amount(total)}`:
      phase==='download'&&received?amount(received):phase==='restart'?'100%':'';
  }
  function hide(id){$(id).hidden=true;}

  async function post(url,payload,signal,id){
    const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/x-ndjson'},
      body:JSON.stringify(payload),credentials:'omit',cache:'no-store',signal});
    if(!response.headers.get('Content-Type')?.startsWith('application/x-ndjson')){
      const data=await response.json();
      if(!response.ok)throw Error(data.error||'Не удалось выполнить обновление.');
      return data;
    }
    const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
    // A row set may span many chunks. Split only newly received text.
    let pending='';
    try{
      while(true){
        const {value,done}=await reader.read();
        if(done)throw Error('Соединение прервалось до завершения обновления.');
        const lines=value.split('\n');
        pending+=lines[0];
        for(let i=1;i<lines.length;i++){
          const frame=JSON.parse(pending);
          pending=lines[i];
          if(frame.error)throw Error(frame.error);
          if('result' in frame)return frame.result;
          if(!signal.aborted)show(id,frame.phase,frame.received,frame.total);
        }
      }
    }finally{reader.releaseLock();}
  }
  return {show,hide,post};
})();

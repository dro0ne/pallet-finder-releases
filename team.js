// Use the rendered section (including its search box), but keep every possible pallet for each serial.
function teamSnapshot(){
  const keys=new Set(tableRows.map(r=>r.key));
  const selected=scopedResults();
  const repeats=resultQueries?batchSummary(batchSource||resultQueries).duplicates:[];
  const expanded=expandResultRows(orderedRows(selected),repeats);
  return paperRows(expanded,activeFilter).filter(r=>keys.has(r.key)).map(({values:[serial,,pallet,model,store]})=>
    ({serial,pallet,model,store:store==='Нет данных'?'':store}));
}

function teamNeedsReview(item,mark){
  if(mark?.status==='missing'||mark?.note)return true;
  if(mark?.status!=='found')return false;
  const planned=item.pallet.split('\n')[0].trim();
  return !/^\d+$/.test(planned)||Boolean(mark.actual&&planned!==mark.actual.trim());
}

// Build one immutable checklist for the preview and Excel, even when the journal has several edits.
function teamPaperReport(title,items,marks,person=null,serials=null){
  const rows=[];
  let found=0,missing=0;
  items.forEach((item,pos)=>{
    const m=person?person.latest.get(pos):marks.get(pos);
    if((person&&!m)||(serials&&!serials.has(item.serial)))return;
    const checked=m?.status==='found';
    if(checked)found++;else if(m?.status==='missing')missing++;
    const planned=item.pallet==='Не найден'?'':item.pallet;
    const actual=checked?m.actual?.trim():'';
    const place=actual&&planned&&actual!==planned?actual+'\nВ базе · '+planned:actual||planned;
    const revised=person&&marks.get(pos)?.id!==m.id;
    const model=[item.model,revised?'Изменено позже':''].filter(Boolean).join('\n');
    rows.push({values:[item.serial,checked?'✓':'',place,model,item.store||'']});
  });
  const pending=rows.length-found-missing;
  return {title,rows,found,missing,pending,summary:'Всего '+format(rows.length)+' · Найдено '+format(found)+' · Не найдено '+format(missing)+' · Не проверено '+format(pending)};
}

function teamPrintHTML(report){
  const title=esc(report.title);
  const rows=report.rows.map(({values})=>'<tr>'+values.map((v,i)=>'<td'+(i===1?' class="mark"':'')+'>'+esc(v)+'</td>').join('')+'</tr>').join('');
  return '<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>'+title+'</title><style>'+
    '@page{size:A4 portrait;margin:11mm 10mm 12mm}*{box-sizing:border-box}body{margin:0;color:#111;background:white;font:10pt/1.26 Arial,sans-serif}'+
    'table{border-collapse:collapse;table-layout:fixed;width:100%}thead{display:table-header-group}tr{break-inside:avoid;page-break-inside:avoid}'+
    'th,td{border:.25mm solid #646464;vertical-align:middle;padding:1.55mm;overflow-wrap:anywhere;white-space:pre-line;text-align:left}'+
    'th{font-size:9pt;background:#edf0f2;print-color-adjust:exact}th.banner{padding:0 0 3mm;border:none;background:white;font-weight:400}'+
    'h1{font-size:14pt;margin:0 0 1.4mm}td{height:9mm}td:first-child{font-weight:bold;font-size:9.5pt}td:nth-child(3),th:nth-child(2),th:nth-child(3){text-align:center}'+
    '.mark{font:16pt/1 "Segoe UI Symbol",Arial,sans-serif;text-align:center;padding:0}'+
    '@media screen{body{padding:6mm;min-width:660px;max-width:210mm;margin:auto}}'+
    '</style></head><body><table><colgroup><col style="width:22%"><col style="width:6%"><col style="width:13%"><col style="width:34%"><col style="width:25%"></colgroup>'+
    '<thead><tr><th colspan="5" class="banner"><h1>'+title+'</h1>'+esc(report.summary)+'</th></tr>'+
    '<tr><th>Серийный номер</th><th aria-label="Найдено">✓</th><th>Палета</th><th>Оборудование</th><th>Магазин / ремонт</th></tr></thead>'+
    '<tbody>'+rows+'</tbody></table><\/body><\/html>';
}

function teamWorkbook(rows,report=null){
  const xml=s=>esc(String(s??'').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g,''));
  const prefix='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const ns='http://schemas.openxmlformats.org/';
  const rel=ns+'officeDocument/2006/relationships';
  function relationships(type,target){
    return prefix+'<Relationships xmlns="'+ns+'package/2006/relationships"><Relationship Id="rId1" Type="'+rel+'/'+type+'" Target="'+target+'"/></Relationships>';
  }
  const lines=rows.map((row,i)=>{
    const cells=row.map((s,j)=>'<c r="'+columnName(j)+(i+1)+'" t="inlineStr" s="'+(i?8:7)+'"><is><t xml:space="preserve">'+xml(s)+'</t></is></c>').join('');
    return '<row r="'+(i+1)+'">'+cells+'</row>';
  });
  const cols=[24,19,21,18,35,34,19,23,42,18].map((w,i)=>'<col min="'+(i+1)+'" max="'+(i+1)+'" width="'+w+'" customWidth="1"/>').join('');
  const types='application/vnd.openxmlformats-officedocument.spreadsheetml.';
  const main=ns+'spreadsheetml/2006/main';
  const files={
    '[Content_Types].xml':prefix+'<Types xmlns="'+ns+'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="'+types+'sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="'+types+'worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="'+types+'styles+xml"/></Types>',
    '_rels/.rels':relationships('officeDocument','xl/workbook.xml'),
    'xl/workbook.xml':prefix+'<workbook xmlns="'+main+'" xmlns:r="'+rel+'"><sheets><sheet name="Проверка" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':relationships('worksheet','worksheets/sheet1.xml').replace('</Relationships>','<Relationship Id="rId2" Type="'+rel+'/styles" Target="styles.xml"/></Relationships>'),
    'xl/styles.xml':workbookStyles(),
    'xl/worksheets/sheet1.xml':prefix+'<worksheet xmlns="'+main+'"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" state="frozen" topLeftCell="A2" activePane="bottomLeft"/></sheetView></sheetViews><cols>'+cols+'</cols><sheetData>'+lines.join('')+'</sheetData><autoFilter ref="A1:J'+rows.length+'"/></worksheet>'
  };
  if(report){
    files['[Content_Types].xml']=files['[Content_Types].xml'].replace('</Types>','<Override PartName="/xl/worksheets/sheet2.xml" ContentType="'+types+'worksheet+xml"/></Types>');
    files['xl/_rels/workbook.xml.rels']=files['xl/_rels/workbook.xml.rels'].replace('</Relationships>','<Relationship Id="rId3" Type="'+rel+'/worksheet" Target="worksheets/sheet2.xml"/></Relationships>');
    files['xl/workbook.xml']=files['xl/workbook.xml'].replace('</sheets>',`<sheet name="Для печати" sheetId="2" r:id="rId3"/></sheets><definedNames>
      <definedName name="_xlnm.Print_Titles" localSheetId="1">'Для печати'!$1:$1</definedName>
      <definedName name="_xlnm.Print_Area" localSheetId="1">'Для печати'!$A$1:$E$${report.rows.length+1}</definedName>
    </definedNames>`);
    files['xl/worksheets/sheet2.xml']=paperSheet(report.rows,xml,report);
  }
  return zipStored(files);
}

// Multiple people can share a nickname. Returning workers keep the same profile ID.
function teamPresence(p,now,windowMs,closed){
  p.contact=Math.max(p.seen||0,p.last);
  p.online=Boolean(!closed&&!p.departed&&p.contact&&now-p.contact<windowMs);
}

function teamPeopleModel(members,events,now,windowMs,closed,pcTask=false){
  const people=new Map(),authors=new Map(),names=new Map(),previous=new Map(),removed=new Set();
  function add(id,member){
    const p={...member,id,changes:[],latest:new Map(),found:0,missing:0};
    people.set(id,p);
    const key=p.nick.trim().toLocaleLowerCase('ru-RU');
    if(!names.has(key))names.set(key,[]);
    names.get(key).push(p);
    return p;
  }
  for(const member of members)add(member.profile||'old:'+member.nick,member);
  for(const m of events){
    const id=m.profile||'old:'+m.nick;
    if(pcTask&&m.profile&&!people.has(id)){
      // Preserve deleted authors in the log without resurrecting their staff cards.
      authors.set(m.id,{name:m.nick+' · удалён'});
      if(m.status==='pending'&&['missing','found'].includes(previous.get(m.pos)?.status))removed.add(m.id);
      previous.set(m.pos,m);continue;
    }
    const person=people.get(id)||add(id,{nick:m.nick,joined:null});
    person.changes.push(m);
    person.latest.set(m.pos,m);
    authors.set(m.id,person);
    if(m.status==='pending'&&['missing','found'].includes(previous.get(m.pos)?.status))removed.add(m.id);
    previous.set(m.pos,m);
  }
  for(const group of names.values()){
    group.forEach((p,index)=>{
      p.name=group.length>1?p.nick+' · №'+(index+1):p.nick;
      p.last=p.changes.at(-1)?.at||0;
      teamPresence(p,now,windowMs,closed);
      p.revised=0;
      for(const row of p.latest.values()){
        if(previous.get(row.pos)?.id!==row.id)p.revised++;
        if(row.status==='found')p.found++;
        if(row.status==='missing')p.missing++;
      }
    });
  }
  return {people,authors,removed};
}

function teamGroups(items,marks,events,person){
  const log=person?person.changes:events;
  const all=person
    ?[...person.latest.values()].sort((a,b)=>b.id-a.id).map(m=>({item:items[m.pos],m}))
    :items.map((item,pos)=>({item,m:marks.get(pos)}));
  const groups={all,pending:[],found:[],missing:[],review:[],events:log.slice().reverse().map(m=>({item:items[m.pos],m}))};
  for(const row of all){
    groups[row.m?.status||'pending'].push(row);
    if(teamNeedsReview(row.item,row.m))groups.review.push(row);
  }
  return groups;
}

(()=>{
  const dlg=$('teamDialog');
  const label={all:'Все',pending:'Осталось',found:'Найдено',missing:'Не найдено',review:'Сверить',events:'Журнал'};
  const status=m=>!m||m.status==='pending'?'Не проверено':label[m.status];
  const date=t=>new Date(t).toLocaleString('ru-RU');
  const heads=['Серийник','Палета по базе','Статус','Факт. палета','Оборудование','Магазин / ремонт','Ник','Время','Комментарий','Сверить'];
  const session=document.querySelector('meta[name="pf-window"]')?.content;
  if(!session)return;
  $('teamOpen').hidden=$('teamCreate').hidden=false;
  let generation=0,timer,task=null,items=[],members=[],marks=new Map(),events=[],filter='all',preview=[],output=[];
  let selectedPerson='',staff=teamPeopleModel([],[],0,0,false),unavailable=false;
  let hosting='pc',pendingAccess='',linkError='',fixed='',connectionSeq=0;
  const pc=()=>hosting==='pc';
  function describeHost(){
    $('teamConnection').hidden=!pc();
    $('teamHostNote').textContent=pc()?'Сервер на этом ПК. Оставьте программу открытой. Адрес '+(fixed||'временный, через localhost.run')+'.':
      'Задания прежних версий остаются в облаке. Сотрудники смогут работать и при выключенном ПК.';
    $('teamPcNotice').textContent='Список и отметки сохраняются на этом ПК. По ссылке любой получатель сможет ввести ник и отмечать позиции. '+
      (fixed?'Проверьте, что постоянный адрес ведёт на этот ПК.':'Запросы проходят через localhost.run. Используйте сервис, если это разрешено в вашей сети. При смене адреса понадобится ваше подтверждение.');
    $('teamTest').title=pc()?'Проверить подключение к этому ПК без отправки списка':'Проверить доступ к облаку без отправки списка';
  }
  async function connection(save=false){
    if(!pc())return;
    const seq=++connectionSeq, input=$('teamOrigin'), info=$('teamOriginInfo');
    $('teamOriginSave').disabled=input.disabled=true;
    info.textContent=save?'Сохраняем…':'Проверяем настройки…';
    try{
      const data=await request(save?'configureConnection':'connection',save?{origin:input.value.trim()}:{});
      if(seq!==connectionSeq)return;
      input.value=fixed=data.origin||'';
      describeHost();
      info.classList.toggle('failed',!!data.busy);
      info.textContent=data.busy?'Чтобы изменить адрес, приостановите все задания на этом ПК.':
        save?'Настройки сохранены. Доступ проверяется при включении задания.':'Изменения применяются ко всем заданиям на этом ПК.';
      $('teamOriginSave').disabled=input.disabled=!!data.busy;
    }catch(e){
      if(seq!==connectionSeq)return;
      info.textContent=e.message;info.classList.add('failed');
      $('teamOriginSave').disabled=input.disabled=!save;
    }
  }
  $('teamConnection').ontoggle=()=>{if($('teamConnection').open)void connection()};
  $('teamOriginSave').onclick=()=>connection(true);
  function chooseHost(next){
    hosting=next;
    $('teamConnection').open=false;
    for(const button of $('teamHosting').querySelectorAll('button')){
      button.setAttribute('aria-pressed',String(button.dataset.hosting===hosting));
    }
    describeHost();
    $('teamPcNotice').hidden=!pc();
    $('teamCloudNotice').hidden=pc();
    $('teamSubmit').textContent=pc()?'Создать интернет-ссылку':'Создать ссылку в облаке';
    $('teamStop').textContent=pc()?'Завершить задание':'Закрыть доступ';
  }
  let networkReading=false,networkInfo=null;
  function showNetworkStatus(){
    const n=networkInfo;
    const alert=n?.phase==='checking'?'У ссылки изменился адрес. Проверяем подключение…':
      n?.phase==='reconnecting'?'Связь с сервисом прервалась. Восстанавливаем доступ…':
      n?.phase==='uncertain'?'Не удалось проверить доступ сотрудников. Повторим автоматически.':
      n?.changed?(n.count>1?'Адрес изменился. Подтвердите смену ссылки в заданиях · '+n.count:'Адрес изменился. Откройте задание, чтобы обновить ссылку.'):'';
    $('teamOpen').classList.toggle('needs-attention',!!alert);
    for(const id of ['teamLinkAlert','teamDialogAlert']){
      const button=$(id);
      button.textContent=alert;
      button.hidden=!alert||(id==='teamDialogAlert'&&(!$('teamStart').hidden||
        (pc()&&task?.id===n?.taskId&&!selectedPerson&&!$('teamView').hidden)));
    }
  }
  async function checkNetwork(){
    if(networkReading)return;
    networkReading=true;
    try{
      networkInfo=await request('network',{hosting:'pc'});
      if(typeof networkInfo.fixed==='string'&&networkInfo.fixed!==fixed){fixed=networkInfo.fixed;describeHost()}
      showNetworkStatus();
    }catch{}finally{networkReading=false}
  }
  $('teamLinkAlert').onclick=$('teamDialogAlert').onclick=()=>{
    chooseHost('pc');showList(networkInfo?.taskId);
  };
  setInterval(()=>{if(!document.hidden)void checkNetwork()},10000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void checkNetwork()});
  function accessState(){
    if(!task)return;
    const visible=pc()&&!task.closed&&!selectedPerson, live=!!task.url;
    const sharing=live||!!task.sharing, info=task.network, pending=!!task.addressPending;
    $('teamUrl').value=task.url||'';
    $('teamUrl').hidden=$('teamCopy').hidden=!live;
    $('teamEnable').hidden=!visible||sharing;
    $('teamPause').hidden=!visible||!sharing;
    $('teamRotate').hidden=!visible||(!live&&!pending);
    $('teamRotate').classList.toggle('attention',pending);
    $('teamRotate').disabled=$('teamStop').disabled=$('teamEnable').disabled=$('teamPause').disabled=$('teamCopy').disabled=!!pendingAccess;
    $('teamPcState').hidden=!visible;
    showNetworkStatus();
    if(!visible)return;
    const note=$('teamPcState');
    note.classList.toggle('failed',!!linkError);
    note.classList.toggle('idle',!live||pending||info?.phase==='uncertain');
    note.textContent=linkError||(pendingAccess==='rotateLink'?'Обновляем ссылку…':
      pendingAccess==='pause'?'Приостанавливаем доступ…':
      pendingAccess?'Задание сохранено на ПК. Проверяем подключение…':
      info?.phase==='reconnecting'?(info.problem||'Связь с сервисом прервалась.')+' Восстанавливаем доступ. Ссылку не меняем.':
      info?.phase==='checking'?'Проверяем новый адрес. Доступ по нему пока закрыт.':
      pending?'Адрес сервера изменился. Доступ по новому адресу закрыт. Нажмите «Обновить ссылку» и передайте её сотрудникам.':
      info?.phase==='uncertain'?'Пока не удалось проверить связь с этим ПК. Проверка повторится автоматически.':
      live&&info?.recoveredAt&&info.reason==='connection'?'Доступ включён. Соединение восстановлено '+date(info.recoveredAt)+'.':
      live?'Доступ включён. Сервер на этом ПК. '+(info?.fixed?'Адрес постоянный.':'Сервис может сменить временный адрес. В этом случае потребуется ваше подтверждение.'):
      task.linkRef?'Доступ приостановлен. Если адрес прежний, после включения подойдёт та же ссылка.':
      members.length?'Задание возобновлено. Нажмите «Включить доступ». Отправьте новую ссылку и выдайте каждому сотруднику код из его карточки.':
      'Задание сохранено на ПК. Включите доступ и отправьте ссылку сотрудникам.');
  }
  async function setAccess(cmd){
    if(pendingAccess||!task||!pc())return;
    if(cmd==='pause'&&!confirm('Приостановить доступ к заданию? Отметки, профили и ключ ссылки сохранятся.'))return;
    const rotate=cmd==='rotateLink';
    if(rotate&&(!task.linkRef||!confirm('Обновить ссылку для задания «'+task.title+'»?\n\nСтарая ссылка и сеансы сотрудников перестанут действовать. Профили, коды и отметки сохранятся. Отправьте сотрудникам новую ссылку.')))return;
    clearTimeout(timer);
    const id=task.id,g=++generation;
    linkError='';pendingAccess=cmd;accessState();
    try{
      const data=await request(cmd,rotate?{id,previous:task.linkRef,revision:task.network?.revision}:{id});
      if(g!==generation)return;
      if(cmd==='pause'){
        task.url='';task.sharing=false;task.addressPending=false;task.network=null;
      }else task=data;
      if(rotate)toast('Старая ссылка отключена. Скопируйте новую ссылку для сотрудников.');
      void checkNetwork();
    }catch(err){
      if(g===generation)linkError=err.message+' Задание осталось на ПК. Повторно создавать его не нужно.';
    }finally{
      if(g===generation){
        pendingAccess='';accessState();
        timer=setTimeout(()=>refresh(id,false),500);
      }
    }
  }
  chooseHost('pc');
  const setError=s=>{$('teamError').textContent=s;$('teamError').hidden=!s};
  function formStatus(text,busy=false,failed=false){
    $('teamSubmit').disabled=$('teamTest').disabled=busy;
    for(const b of $('teamHosting').querySelectorAll('button'))b.disabled=busy;
    const message=$('teamResult');
    message.textContent=text;
    message.hidden=!text;
    message.classList.toggle('failed',failed);
    if(text)message.scrollIntoView({block:'nearest'});
  }
  async function request(cmd,params={}){
    let response;
    try{
      response=await fetch('http://127.0.0.1:8875/api/team',{method:'POST',credentials:'omit',
        headers:{'Content-Type':'application/json'},body:JSON.stringify({cmd,_window:session,...params,...(pc()?{hosting} : {})}),
        signal:AbortSignal.timeout(pc()&&['test','share'].includes(cmd)?75000:50000)});
    }catch(err){
      if(err.name==='TimeoutError')throw Error('Приложение не дождалось ответа. Проверьте подключение к рабочей сети.');
      throw Error('Нет связи с приложением. Откройте PalletFinder и повторите.');
    }
    const data=await response.json();
    if(!response.ok)throw Error(data.error||'Не удалось получить задание.');
    return data;
  }
  function change(next){
    hideCode();
    clearTimeout(timer);generation++;setError('');linkError='';pendingAccess='';
    for(const b of $('teamHosting').querySelectorAll('button'))b.disabled=false;
    $('teamStart').hidden=next!=='new';$('teamTools').hidden=next==='new';
    $('teamView').hidden=next!=='view';$('teamEmpty').hidden=next!=='wait';
    $('teamHeading').textContent=next==='new'?'Передать список сотруднику':'Проверки сотрудников';
    showNetworkStatus();
    if(!dlg.open){
      dlg.showModal();
      if(pc())void request('connection').then(data=>{fixed=data.origin||'';describeHost()}).catch(()=>{});
      void checkNetwork();
    }
    $('teamNew').disabled=!tableRows.length;
    return generation;
  }
  function table(id,headers,rows,styles=[]){
    const container=$(id),scroll=container.scrollTop;
    container.innerHTML=rows.length?'<table><thead><tr>'+headers.map(h=>'<th>'+esc(h)+'</th>').join('')+'</tr></thead><tbody>'+
      rows.map(row=>'<tr>'+row.map((v,i)=>'<td class="'+(styles[i]?.(v)||'')+'">'+esc(v)+'</td>').join('')+'</tr>').join('')+'</tbody></table>':
      '<p class="team-empty">В этом разделе нет позиций.</p>';
    container.scrollTop=scroll;
  }
  function showPreview(){
    const stores=$('teamStores').checked;
    table('teamPreview',['Серийник','Палета','Оборудование',...(stores?['Магазин / ремонт']:[])],
      preview.map(x=>[x.serial,x.pallet,x.model,...(stores?[x.store]:[])]),[()=>'tsn',()=>'tplace']);
  }
  function create(){
    preview=teamSnapshot();
    if(!preview.length){toast('Выберите непустой раздел результатов.');return}
    change('new');
    $('teamName').value='Проверка · '+new Date().toLocaleDateString('ru-RU');
    const q=$('resultSearch').value.trim();
    $('teamScope').textContent='Раздел «'+sectionLabels[activeFilter]+'»'+(q?' · поиск «'+q+'»':'')+
      ' · '+format(preview.length)+' уникальных номеров. Повторы объединены, все возможные палеты сохранены.';
    $('teamStores').checked=false;
    formStatus('');
    showPreview();$('teamName').select();
  }
  function presence(p){
    if(task.closed)return 'Задание закрыто';
    if(p.departed)return 'Вышел · '+date(p.departed);
    if(unavailable)return 'Нет связи с сервером';
    if(p.online)return 'В задании';
    if(p.contact)return 'Последняя связь · '+date(p.contact);
    return p.joined?'Вход · '+date(p.joined):'Ранние отметки';
  }
  function displayPeople(){
    const roster=$('teamRoster'),person=staff.people.get(selectedPerson);
    const people=[...staff.people.values()];
    accessState();
    $('teamShare').hidden=!!task.closed||!!person;
    $('teamClosed').hidden=!task.closed||!!person;
    $('teamReopen').hidden=!pc()||!task.closed||!!person;
    $('teamMeter').hidden=!!person;
    $('teamStaff').hidden=!people.length;
    $('teamProfile').hidden=!person;roster.hidden=!!person;
    $('teamPeople').textContent=people.length?'Сотрудники · '+people.length+
      (task.closed||unavailable?'':'   /   В задании · '+people.filter(p=>p.online).length):(events.length?'Нет активных профилей':'Пока никто не вошёл');
    $('teamPeople').title='В задании — страница сотрудника выходила на связь за последние 30 секунд.';
    $('teamRemoveMember').hidden=!pc()||!person?.profile;
    $('teamGetCode').hidden=!pc()||!person||!person.profile||!!task.closed;
    if($('teamGetCode').hidden&&!$('teamCodeBox').hidden)hideCode();
    if(person){
      $('teamWho').textContent=person.name;
      $('teamPresence').textContent=presence(person);
      $('teamPresence').classList.toggle('is-online',person.online&&!unavailable);
      $('teamHistoryInfo').textContent=[
        person.joined?'Вход · '+date(person.joined):'Старые отметки по нику',
        person.last?'Последнее действие · '+date(person.last):'Действий пока нет',
        'Проверено · '+format(person.found+person.missing),
        ...(person.revised?['Изменено позже · '+format(person.revised)]:[])
      ].join('   /   ');
      return;
    }
    const focused=roster.contains(document.activeElement)?document.activeElement.dataset.person:null;
    const html=people.sort((a,b)=>Number(b.online)-Number(a.online)).map(p=>
      '<button class="team-person" data-person="'+esc(p.id)+'" title="Открыть профиль '+esc(p.name)+'">'+
      '<span class="person-name">'+esc(p.name)+'</span><span class="person-state'+(p.online&&!unavailable?' is-online':'')+'">'+esc(presence(p))+'</span>'+
      '<span class="person-counts"><b>'+format(p.found)+'</b> найдено · <b>'+format(p.missing)+'</b> не найдено'+
      (p.revised?' · <em>позже изменено '+format(p.revised)+'</em>':'')+'</span></button>').join('');
    if(roster.innerHTML!==html){
      const scroll=roster.scrollTop;
      roster.innerHTML=html;roster.scrollTop=scroll;
      if(focused)Array.from(roster.children).find(b=>b.dataset.person===focused)?.focus({preventScroll:true});
    }
  }
  function choosePerson(id){
    if(id&&!staff.people.has(id))return;
    hideCode();
    const before=selectedPerson;
    selectedPerson=id;
    filter='all';$('teamSearch').value='';$('teamTable').scrollTop=0;
    render();
    if(id)$('teamBack').focus({preventScroll:true});
    else Array.from($('teamRoster').children).find(b=>b.dataset.person===before)?.focus({preventScroll:true});
  }
  function render(){
    const person=staff.people.get(selectedPerson);
    displayPeople();
    const groups=teamGroups(items,marks,events,person);
    const tabs=person?{...label,all:'Позиции',pending:'Без отметки'}:label;
    const ratio=k=>100*groups[k].length/items.length;
    $('teamMeter').innerHTML='<i style="width:'+ratio('found')+'%"></i><i style="width:'+ratio('missing')+'%"></i>';
    $('teamTabs').innerHTML=Object.entries(tabs).map(([k,v])=>'<button data-section="'+k+'" aria-pressed="'+(k===filter)+'">'+v+' <b>'+format(groups[k].length)+'</b></button>').join('');
    const q=normalize($('teamSearch').value);
    const rows=groups[filter].map(({item:x,m})=>{
      const later=m&&marks.get(m.pos)?.id!==m.id;
      const state=staff.removed.has(m?.id)?'Снято':status(m);
      return [x.serial,x.pallet,state+(later?'\nИзменено позже':''),m?.actual||'',x.model,x.store||'',
        staff.authors.get(m?.id)?.name||m?.nick||'',m?date(m.at):'',m?.note||'',teamNeedsReview(x,m)?'Да':''];
    });
    output=q?rows.filter(row=>row.some(v=>normalize(v).includes(q))):rows;
    const displayed=output.map(r=>[r[0],r[1],r[2],r[3],[r[6],r[7]].filter(Boolean).join('\n'),r[8],r[4],r[5]]);
    table('teamTable',['Серийник','Палета','Статус','Факт','Ник / время','Комментарий','Оборудование','Магазин / ремонт'],displayed,
      [()=>'tsn',v=>/^\d+$/.test(v)?'tplace':'tmiss',v=>v===label.found?'tfound':v===label.missing?'tmiss':'tmuted',()=>'tactual']);
    $('teamExport').disabled=!output.length;
    $('teamPrint').disabled=!groups.all.length;
    const hint=filter==='events'?'Все действия по времени, включая исправления и снятые отметки.':
      person?'По каждому номеру показано последнее действие сотрудника. Если его исправили, есть пометка «Изменено позже».':
        'Нажмите на сотрудника, чтобы посмотреть его отметки и журнал. В «Сверить» собраны расхождения и комментарии.';
    $('teamFoot').textContent='Показано '+format(output.length)+' из '+format(rows.length)+'. '+hint;
  }
  async function refresh(id,initial=true){
    if(!id)return;
    const g=initial?change('wait'):generation;
    if(initial){
      $('teamEmpty').textContent='Загружаем задание…';task=null;
      $('teamSearch').value='';filter='all';$('teamTable').scrollTop=0;
      marks=new Map();events=[];items=[];members=[];selectedPerson='';unavailable=false;
    }
    try{
      let draw=initial,now=0,windowMs=30000;
      const oldMembers=members;
      do{
        const r=await request('read',{id,after:items.length?(events.at(-1)?.id||0):undefined});
        if(g!==generation)return;
        task=r.task;
        if(r.items)items=r.items;
        members=r.members||[];
        now=r.serverTime||Date.now();windowMs=r.presenceWindow||30000;
        for(const m of r.updates){events.push(m);marks.set(m.pos,m);draw=true}
        if(!r.more)break;
      }while(true);
      unavailable=false;
      draw=draw||members.length!==oldMembers.length||members.some((m,i)=>m.profile!==oldMembers[i]?.profile);
      if(draw){
        staff=teamPeopleModel(members,events,now,windowMs,task.closed,pc());
        if(!staff.people.has(selectedPerson))selectedPerson='';
      }else{
        // Presence-only polls leave the rows, search and scroll position unchanged.
        for(const m of members){
          const p=staff.people.get(m.profile||'old:'+m.nick);
          if(!p)continue;
          p.seen=m.seen;p.departed=m.departed;
          teamPresence(p,now,windowMs,task.closed);
        }
      }
      if(task.url&&initial)linkError='';
      setError('');$('teamView').hidden=false;$('teamEmpty').hidden=true;
      accessState();
      $('teamSync').textContent=task.closed?'Закрыто '+date(task.closed):'Обновлено в '+new Date().toLocaleTimeString('ru-RU')+' · каждые 5 с';
      if(draw)render();else displayPeople();
    }catch(e){
      if(g===generation){unavailable=true;if(task)displayPeople();setError(e.message);$('teamSync').textContent='Данные могут быть устаревшими.';$('teamEmpty').textContent='Обновите список заданий.'}
    }finally{
      if(g===generation&&task&&!task.closed)timer=setTimeout(()=>refresh(id,false),5000);
    }
  }
  function fillPicker(tasks,preferred){
    $('teamPick').innerHTML=tasks.map(t=>'<option value="'+esc(t.id)+'">'+esc(t.title)+' · '+t.total+' шт. · '+date(t.created)+(t.closed?' · закрыто':'')+'</option>').join('');
    if(tasks.some(x=>x.id===preferred))$('teamPick').value=preferred;
  }
  async function showList(preferred){
    const g=change('wait');
    $('teamPick').replaceChildren();$('teamPick').disabled=true;
    $('teamEmpty').textContent='Загружаем задания…';
    try{
      const data=await request('list');
      if(g!==generation)return;
      fillPicker(data.tasks,preferred);$('teamPick').disabled=!data.tasks.length;
      if(!data.tasks.length){$('teamEmpty').textContent=pc()?'На этом ПК пока нет заданий. После сверки нажмите «Передать список». Задания прошлых версий находятся в разделе «Облако».':'В этом профиле Windows пока нет заданий. Найдите серийные номера и нажмите «Передать список». Задания с другого ПК сюда автоматически не переносятся.';return}

      await refresh($('teamPick').value);
    }catch(e){if(g===generation){setError(e.message);$('teamEmpty').textContent='Задания не загружены.'}}
  }
  $('teamTest').onclick=async()=>{
    if($('teamTest').disabled)return;
    const g=generation;
    formStatus('Проверяем связь без отправки списка…',true);
    try{
      await request(pc()?'test':'list');
      if(g===generation)formStatus(pc()?'Проверочный запрос через интернет дошёл до этого ПК. Список не отправлялся.':'Сервис ответил. Список не отправлялся, задание не создавалось.');
    }catch(err){if(g===generation)formStatus(err.message,false,true)}
  };
  $('teamStart').onsubmit=async e=>{
    e.preventDefault();
    const g=generation,title=$('teamName').value.trim();
    if($('teamSubmit').disabled)return;
    if(!title){formStatus('Введите название задания.',false,true);return}
    formStatus('Создаём ссылку…',true);
    try{
      const sent=preview.map(x=>({...x,store:$('teamStores').checked?x.store:''}));
      const created=await request('create',{title,items:sent});
      if(g!==generation)return;
      change('view');
      $('teamPick').disabled=false;
      selectedPerson='';staff=teamPeopleModel([],[],0,0,false);unavailable=false;
      task=created;items=sent;members=[];events=[];marks=new Map();filter='all';
      $('teamSearch').value='';$('teamTable').scrollTop=0;
      $('teamPick').innerHTML='<option value="'+esc(task.id)+'">'+esc(task.title)+' · '+task.total+' шт. · '+date(task.created)+'</option>';
      $('teamPeople').textContent='';$('teamSync').textContent=pc()?'Задание создано на этом ПК.':'Задание создано. Скопируйте ссылку для сотрудника.';
      $('teamShare').hidden=false;$('teamClosed').hidden=true;$('teamUrl').value=task.url||'';
      render();
      if(pc())void setAccess('share');
      else timer=setTimeout(()=>refresh(created.id,false),5000);
      const active=generation;
      // The confirmed link is usable even when loading earlier assignments fails.
      request('list').then(({tasks})=>{
        if(active===generation)fillPicker(tasks,created.id);
      }).catch(()=>{});
    }catch(err){
      if(g===generation)formStatus(err.message+' Перед повтором нажмите «К заданиям» и проверьте, появилась ли ссылка.',false,true);
    }
  };
  $('teamReopen').onclick=async()=>{
    if(!pc()||!task?.closed||$('teamReopen').disabled)return;
    const id=task.id,closedAt=task.closed;
    if(!confirm('Возобновить задание «'+task.title+'»?\n\nПрофили, отметки и журнал сохранятся. Доступ останется выключенным, пока вы не нажмёте «Включить доступ». Старые ссылка и коды больше не действуют.'))return;
    clearTimeout(timer);
    const g=++generation;
    $('teamReopen').disabled=$('teamDelete').disabled=true;
    try{
      await request('reopen',{id,closedAt});
      if(g!==generation)return;
      await showList(id);
      if(pc()&&task?.id===id&&!task.closed)toast('Задание возобновлено. Для сотрудников включите доступ.');
    }catch(e){if(g===generation)setError(e.message)}
    finally{$('teamReopen').disabled=$('teamDelete').disabled=false}
  };
  async function finish(remove){
    const id=task.id;
    if(!confirm((remove?'Удалить задание и все его отметки без возможности восстановления?':pc()?'Завершить задание? Ссылка и коды перестанут действовать. Профили и отметки сохранятся. Для временного отключения выберите «Приостановить».':'Закрыть ссылку для всех сотрудников? Итоги останутся в «Проверках».')+'\n'+task.title))return;
    clearTimeout(timer);const g=++generation;
    try{await request(remove?'delete':'close',{id});if(pc())void checkNetwork();if(g===generation)await showList(remove?null:id)}
    catch(e){if(g===generation){setError(e.message);if(!task.closed)timer=setTimeout(()=>refresh(id,false),5000)}}
  }
  $('teamHosting').onclick=e=>{
    const button=e.target.closest('button[data-hosting]');
    if(!button||button.disabled||button.dataset.hosting===hosting)return;
    chooseHost(button.dataset.hosting);
    if(!$('teamStart').hidden){generation++;formStatus('');return}
    showList();
  };
  $('teamEnable').onclick=()=>setAccess('share');
  $('teamPause').onclick=()=>setAccess('pause');
  $('teamRotate').onclick=()=>setAccess('rotateLink');
  $('teamCreate').onclick=()=>{chooseHost('pc');create()};
  $('teamNew').onclick=create;
  $('teamOpen').onclick=$('teamCancel').onclick=$('teamReload').onclick=()=>showList($('teamPick').value);
  $('teamPick').onchange=()=>refresh($('teamPick').value);
  $('teamStores').onchange=showPreview;
  $('teamStop').onclick=()=>finish(false);$('teamDelete').onclick=()=>finish(true);
  $('teamCopy').onclick=async()=>{
    const link=task.url;
    if(!link)return;
    try{
      await navigator.clipboard.writeText(link);
      if(task?.url!==link)return;
      $('teamCopy').textContent='Скопировано';
      setTimeout(()=>$('teamCopy').textContent='Скопировать ссылку',1800);
    }catch{
      $('teamUrl').select();setError('Ссылка выделена. Нажмите Ctrl+C для копирования.');return;
    }
  };
  $('teamRoster').onclick=e=>{
    const button=e.target.closest('button[data-person]');
    if(button)choosePerson(button.dataset.person);
  };
  $('teamRemoveMember').onclick=async()=>{
    const person=staff.people.get(selectedPerson);
    if(!pc()||!person?.profile||!task||$('teamRemoveMember').disabled)return;
    if(!confirm('Удалить сотрудника «'+person.name+'» из задания «'+task.title+'»?\n\nЕго вход и коды перестанут действовать. Отметки и автор останутся в журнале. Другие сотрудники продолжат работу.'+
       (task.closed?'':'\n\nПо общей ссылке можно создать новый профиль.')))return;
    hideCode();clearTimeout(timer);
    const id=task.id,g=++generation;
    $('teamRemoveMember').disabled=true;
    try{
      await request('removeMember',{id,profile:person.profile});
      if(g===generation){
        selectedPerson='';await refresh(id);
        toast('Профиль удалён. Отметки сохранены.');
      }
    }catch(err){
      if(g===generation){
        setError(err.message);
        if(!task.closed)timer=setTimeout(()=>refresh(id,false),5000);
      }
    }finally{$('teamRemoveMember').disabled=false}
  };
  let codeTimer,codeRequest=0;
  function hideCode(){
    clearTimeout(codeTimer);codeRequest++;
    $('teamCodeBox').hidden=true;$('teamCodeCopy').hidden=true;
    $('teamCodeDigits').textContent='';$('teamCodeHelp').textContent='';
    $('teamGetCode').setAttribute('aria-expanded','false');
  }
  $('teamCodeHide').onclick=hideCode;
  $('teamGetCode').onclick=async()=>{
    if(!$('teamCodeBox').hidden){hideCode();return}
    const person=staff.people.get(selectedPerson);
    if(!pc()||!person||!task||task.closed)return;
    const seq=++codeRequest;
    $('teamCodeBox').hidden=false;
    $('teamGetCode').setAttribute('aria-expanded','true');
    $('teamCodeHelp').textContent='Получаем код…';
    try{
      const data=await request('profileCode',{id:task.id,profile:person.id});
      if(seq!==codeRequest)return;
      if(!/^\d{5}$/.test(data.code))throw Error('Не удалось получить код.');
      $('teamCodeDigits').textContent=data.code;
      $('teamCodeCopy').hidden=false;
      $('teamCodeHelp').textContent='Передайте код лично сотруднику «'+person.name+'». По действующей ссылке нужно выбрать «Вернуться в профиль» и ввести код.'+
        (task.url?'':task.sharing?' Дождитесь восстановления связи.':' Чтобы получить ссылку, нажмите «Все сотрудники» → «Включить доступ».');
      codeTimer=setTimeout(hideCode,60000);
    }catch(e){if(seq===codeRequest)$('teamCodeHelp').textContent=e.message}
  };
  $('teamCodeCopy').onclick=async()=>{
    const seq=codeRequest,code=$('teamCodeDigits').textContent.replace(/ /g,'');
    if(!code)return;
    try{
      await navigator.clipboard.writeText(code);
      if(seq===codeRequest)$('teamCodeHelp').textContent='Код скопирован. Передайте его только сотруднику «'+staff.people.get(selectedPerson).name+'».';
    }catch{
      if(seq!==codeRequest)return;
      const r=document.createRange();r.selectNodeContents($('teamCodeDigits'));
      const s=getSelection();s.removeAllRanges();s.addRange(r);
      $('teamCodeHelp').textContent='Код выделен. Нажмите Ctrl+C.';
    }
  };
  $('teamBack').onclick=()=>choosePerson('');
  $('teamSearch').oninput=()=>{$('teamTable').scrollTop=0;render()};
  $('teamTabs').onclick=e=>{const b=e.target.closest('button');if(b){filter=b.dataset.section;$('teamTable').scrollTop=0;render()}};
  function printSnapshot(filtered){
    const person=staff.people.get(selectedPerson);
    const q=$('teamSearch').value.trim();
    const section=person&&filter==='pending'?'Без отметки':label[filter];
    const parts=[task.title,person?.name];
    if(filtered&&filter!=='all')parts.push(section);
    if(filtered&&q)parts.push('Поиск «'+q+'»');
    return teamPaperReport(parts.filter(Boolean).join(' · '),items,marks,person,
      filtered?new Set(output.map(row=>row[0])):null);
  }
  const printBox=$('teamPaperDialog'),frame=$('teamPrintFrame'),scope=$('teamPaperScope');
  let snapshots=null;
  function showPaper(){
    const report=snapshots[scope.value];
    $('teamPrintNow').disabled=true;
    frame.onload=()=>{
      if(snapshots&&frame.contentDocument?.querySelector('tbody tr'))$('teamPrintNow').disabled=false;
    };
    frame.srcdoc=teamPrintHTML(report);
    $('teamPaperInfo').textContent=(snapshots.stale?'Нет связи. Показаны последние полученные данные. ':'')+
      'Галочка — найдено. Пустая клетка — не нашли или ещё не проверили. Каждый номер указан один раз.';
  }
  $('teamPrint').onclick=()=>{
    const person=staff.people.get(selectedPerson);
    snapshots={all:printSnapshot(false),stale:unavailable};
    scope.replaceChildren(new Option((person?'Все позиции сотрудника':'Всё задание')+' · '+format(snapshots.all.rows.length),'all'));
    if((filter!=='all'||$('teamSearch').value.trim())&&output.length){
      snapshots.filtered=printSnapshot(true);
      scope.add(new Option('По текущему фильтру · '+format(snapshots.filtered.rows.length),'filtered'));
    }
    scope.value='all';
    printBox.showModal();
    showPaper();
  };
  scope.onchange=showPaper;
  $('teamPrintNow').onclick=()=>{frame.contentWindow.focus();frame.contentWindow.print()};
  printBox.addEventListener('close',()=>{snapshots=null;frame.onload=null;frame.removeAttribute('srcdoc')});
  $('teamExport').onclick=()=>{
    const person=staff.people.get(selectedPerson);
    const title=(task.title+(person?' — '+person.name:'')).replace(/[\\/:*?"<>|]/g,'_');
    download(teamWorkbook([heads,...output],printSnapshot(true)),title+' — '+(person&&filter==='pending'?'Без отметки':label[filter])+'.xlsx');
  };
  dlg.addEventListener('close',()=>{hideCode();generation++;clearTimeout(timer);$('teamUrl').value='';});
})();

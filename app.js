const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const format = n => new Intl.NumberFormat('ru-RU').format(n);
const icon = name => `<svg aria-hidden="true"><use href="#${name}"/></svg>`;
const columnName = n => { let s = ''; for (n++; n; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s; };
const INVALID = /^(?:N\/?A|НЕТ|БЕЗ\s*(?:С\/?Н|НОМЕРА)|Б\/?Н|[-—]+|NULL|NONE)$/i;
function normalize(value) {
  return String(value ?? '').trim().replace(/^['"]|['"]$/g, '').replace(/^S\s*\/\s*N\s*[:#]?\s*/i, '').replace(/^SN(?:\s+|[:#]\s*)/i, '').replace(/\s/g, '').toUpperCase();
}
const looseKey = value => normalize(value).replace(/[-_/.]/g, '');
const palletMarker = value => String(value ?? '').trim().match(/^(?:пал{1,2}ет[а-я]*|pallet)\s*[№#:]?\s*(\d+)\b/iu);
const isSerialHeader = value => /^(?:сери[а-я]*\s*(?:номер|номера)?(?:\s+s\s*\/\s*n)?|serial(?:\s*(?:number|no\.?|#))?|s\s*\/\s*n|с\s*\/?\s*н|sn)\s*$/iu.test(String(value ?? '').trim());

function parseBase(payload) {
  const rows = payload.rows;
  const rowNumbers = Object.keys(rows).map(Number).sort((a,b) => a-b);
  const headerRow = rowNumbers.slice(0,30).find(r => Object.values(rows[r]).some(isSerialHeader));
  if (!headerRow) throw Error('Не найдены столбцы серийных номеров. Выберите лист со структурой «Наименование товара / Серийный номер» и подписями «ПАЛЕТ … ⬆».');
  const serialCols = Object.entries(rows[headerRow]).filter(([,v]) => isSerialHeader(v)).map(([k]) => Number(k));
  const records = [], groups = [];
  let placeholders = 0;
  for (const col of serialCols) {
    const nameCol = Math.max(0, col-1), pair = `${columnName(nameCol)}:${columnName(col)}`;
    const owner = String(rows[headerRow-1]?.[nameCol] || rows[headerRow-1]?.[col] || pair).trim();
    let pending = [], model = '', modelCell = '', previousRow = 0;
    const flush = (pallet, markerRow) => {
      if (!pending.length && !pallet) return;
      groups.push({pallet, owner, pair, count:pending.length, marker: markerRow ? `${columnName(col)}${markerRow}` : ''});
      for (const item of pending) records.push({...item, pallet, marker:markerRow ? `${columnName(col)}${markerRow}` : ''});
      pending = []; model = ''; modelCell = '';
    };
    for (const r of rowNumbers) {
      if (r <= headerRow) continue;
      const row = rows[r], name = String(row[nameCol] ?? '').trim(), serial = String(row[col] ?? '').trim();
      const marker = palletMarker(name) || palletMarker(serial);
      if (marker) { flush(Number(marker[1]), r); previousRow=r; continue; }
      if (isSerialHeader(serial)) continue;
      if (r > previousRow+1) { model=''; modelCell=''; }
      if (name) { model=name; modelCell=`${columnName(nameCol)}${r}`; }
      if (serial) {
        const key = normalize(serial);
        if (!key || INVALID.test(serial) || INVALID.test(key)) { placeholders++; previousRow=r; continue; }
        pending.push({serial, key, model:model || 'Наименование не указано', inherited:!name && !!model, modelCell, owner, pair, cell:`${columnName(col)}${r}`, row:r});
      } else if (!name) { model=''; modelCell=''; }
      previousRow=r;
    }
    flush(null, null);
  }
  if (!records.length || !groups.some(g => g.pallet)) throw Error('На листе не найдены товары с подписями палет. Выберите нужный лист. База не изменена.');
  const exact = new Map(), loose = new Map();
  for (const r of records) {
    if (!exact.has(r.key)) exact.set(r.key, []);
    exact.get(r.key).push(r);
    const k=looseKey(r.key);
    if (!loose.has(k)) loose.set(k, []);
    loose.get(k).push(r);
  }
  const duplicateKeys = [...exact.values()].filter(r => r.length>1).length;
  const assigned=records.filter(r => r.pallet !== null).length;
  return {payload,records,groups,exact,loose,fuzzyIndex:SerialMatch.buildIndex(loose),placeholders,duplicateKeys,assigned};
}

function initialBase(payload) {
  return payload.empty===true ? {payload,records:[],groups:[],exact:new Map(),loose:new Map(),fuzzyIndex:SerialMatch.buildIndex(new Map()),placeholders:0,duplicateKeys:0,assigned:0} : parseBase(payload);
}
let base = initialBase(SEED), incoming=null, results = [], activeFilter='all', resultSort='recent', page=0, toastTimer;
let resultQueries=null,batchSource=null;
const PAGE_SIZE=60, STORAGE_KEY='pallet-finder-v1';
let booting=true,saveSequence=0,saveClock=0,lastQuery='',draftTimer,clearingFiles=false;
function toast(message) { $('toast').textContent=message; $('toast').hidden=false; clearTimeout(toastTimer); toastTimer=setTimeout(() => $('toast').hidden=true, 4500); }
function workspaceState() {
  saveClock=Math.max(Date.now(),saveClock+1);
  return {formatVersion:2,savedAt:new Date(saveClock).toISOString(),payload:base.payload,incoming,results:results.map(r=>({query:r.query,input:r.input,origin:r.origin})),sort:resultSort,manualText:$('batchInput').value,scanText:$('scanInput').value,ui:{step:$('step1Panel').hidden?2:1,batch:!$('batchPanel').hidden,filter:activeFilter,search:$('resultSearch').value,theme:document.documentElement.dataset.theme||'dark',lastQuery,page,resultQueries,batchSource:resultQueries?batchSource:null}};
}
function persist(reason='Автосохранение') {
  if(booting)return false;
  const state=workspaceState(),sequence=++saveSequence;let browserSaved=false;
  try {
    localStorage.setItem(STORAGE_KEY,JSON.stringify(state));browserSaved=true;
  } catch {}
  $('saveState').textContent='Сохраняем на компьютере…';
  void LocalState.save(state,reason,ok=>{
    if(sequence!==saveSequence)return;
    $('saveState').textContent=ok?'Сохранено на компьютере':browserSaved?'Сохранено в браузере':'Не удалось сохранить';
    $('storageWarning').hidden=ok;
    if(!ok)$('storageWarning').textContent=(browserSaved?'На компьютере сохранить не удалось; дополнительная копия осталась в браузере. ':'Не удалось сохранить работу. ')+'Откройте «История» и скачайте резервную копию перед выходом.';
  });return browserSaved;
}
function applyWorkspace(saved) {
  if(!saved||!saved.payload||!Array.isArray(saved.results||[]))throw Error('Некорректная копия приложения.');
  const nextBase=initialBase(saved.payload);
  if(saved.incoming&&(!Array.isArray(saved.incoming.entries)||saved.incoming.entries.length>10000||saved.incoming.entries.some(r=>!r||typeof r!=='object')))throw Error('Некорректный список магазинов.');
  if((saved.results||[]).length>10000||(saved.results||[]).some(r=>!r||typeof r.query!=='string'))throw Error('Некорректный журнал поиска.');
  const previous={base,incoming,results};
  try {
    base=nextBase;incoming=saved.incoming?{...saved.incoming,entries:saved.incoming.entries.map(Reconcile.clean)}:null;
    results=compactManualResults((saved.results||[]).map(r=>lookup(r.query,r.input,r.origin)));
  }catch(error){base=previous.base;incoming=previous.incoming;results=previous.results;throw error;}
  resultSort=['recent','asc','desc'].includes(saved.sort)?saved.sort:'recent';
  resultQueries=Array.isArray(saved.ui?.resultQueries)&&saved.ui.resultQueries.length>0&&saved.ui.resultQueries.length<=10000&&saved.ui.resultQueries.every(q=>typeof q==='string')?[...new Map(saved.ui.resultQueries.map(q=>[normalize(q),q])).values()]:null;
  $('batchInput').value=typeof saved.manualText==='string'?saved.manualText:'';$('scanInput').value=typeof saved.scanText==='string'?saved.scanText:'';
  const sameBatch=source=>Array.isArray(source)&&source.length<=10000&&source.every(q=>typeof q==='string')&&resultQueries&&JSON.stringify([...new Set(source.map(normalize))])===JSON.stringify(resultQueries.map(normalize));
  batchSource=sameBatch(saved.ui?.batchSource)?[...saved.ui.batchSource]:sameBatch(batchQueries())?batchQueries():resultQueries?[...resultQueries]:null;
  updateBatchCount();
  activeFilter=Object.hasOwn(sectionLabels,saved.ui?.filter)?saved.ui.filter:'all';
  $('resultSearch').value=String(saved.ui?.search||'');
  document.querySelectorAll('.filter').forEach(button=>button.classList.toggle('active',button.dataset.filter===activeFilter));
  document.documentElement.dataset.theme=saved.ui?.theme==='light'?'light':'dark';
  saveClock=Math.max(saveClock,Date.parse(saved.savedAt)||0);lastQuery=String(saved.ui?.lastQuery||'');
}
function restore() {
  try {const text=localStorage.getItem(STORAGE_KEY);if(text){const saved=JSON.parse(text);if(!saved.ui&&localStorage.getItem('pallet-theme')==='light')saved.ui={theme:'light'};applyWorkspace(saved);return saved;}}catch{}
  return null;
}
function renderWorkspace(saved,message='Работа восстановлена') {
  baseUI();renderTable();showWorkflowStep([1,2].includes(saved?.ui?.step)?saved.ui.step:base.records.length&&(incoming||results.length)?2:1);
  switchTab(!!saved?.ui?.batch);
  if(resultQueries)renderBatchResult();
  else if(lastQuery)renderResult(lookup(lastQuery));
  else if(base.records.length||incoming||results.length)$('resultCard').innerHTML=`<div class="result-content"><div class="eyebrow">${esc(message)}</div><h2>${format(results.length)} результатов</h2><p>${esc(base.payload.name)}</p><p>${esc(incoming?.name||'Список магазинов не загружен')}</p><p class="result-message">База, магазины и серийные номера восстановлены. Результаты показаны в таблице ниже.</p></div>`;
  if(Number.isInteger(saved?.ui?.page)&&saved.ui.page>0)goTablePage(saved.ui.page);
}
async function saveBeforeUpdate() {
  persist('Перед обновлением');return await LocalState.flush();
}
function lookup(query,input=null,origin='manual') {
  const options=origin==='incoming'?[]:incomingContexts(query);
  const context={input:options[0]||Reconcile.clean(input),inputOptions:options,origin:origin==='incoming'?'incoming':'manual'};
  const key=normalize(query);
  if (!key || INVALID.test(query) || INVALID.test(key)) return {query,...context,matches:[],kind:'missing',reason:'Вместо серийного номера указано пустое значение или заглушка'};
  let matches=base.exact.get(key) || [], relaxed=false, fuzzy=false;
  if (!matches.length) { matches=base.loose.get(looseKey(key)) || []; relaxed=matches.length>0; }
  if (!matches.length) { matches=SerialMatch.findLeadingZeros(base.fuzzyIndex,looseKey(key));fuzzy=matches.length>0; }
  if (!matches.length) { matches=SerialMatch.find(base.fuzzyIndex,looseKey(key));fuzzy=matches.length>0; }
  const leadingZeros=matches.some(r=>r.difference?.type==='leadingZeros');
  const kind=!matches.length ? 'missing' : fuzzy || relaxed || matches.length>1 || matches.some(r => r.pallet===null) ? 'review' : 'found';
  const reason=!matches.length ? 'Нет в выбранном листе базы' : leadingZeros ? 'Отличие в начальных нулях — проверить' : fuzzy ? matches.length>1?`Похожих вариантов: ${matches.length}`:'Отличие в 1 символ — проверить' : matches.length>1 ? `Совпадений в базе: ${matches.length}` : matches[0].pallet===null ? 'Палета не указана' : relaxed ? 'Совпадение без разделителей' : 'Найден';
  return {query,...context,matches,relaxed,fuzzy,leadingZeros,kind,reason};
}
function characterLabel(char) {
  const script=/[А-ЯЁ]/u.test(char)?' (кириллица)':/[A-Z]/u.test(char)?' (латиница)':'';
  return `«${char}»${script}`;
}
function differenceText(difference) {
  const d=difference,position=d.position+1;
  if(d.type==='leadingZeros')return d.queryLength?`В начале запроса больше нулей на ${d.queryLength}: «${d.queryChar}».`:`В начале номера в базе больше нулей на ${d.storedLength}: «${d.storedChar}».`;
  if(d.type==='extra')return `Позиция ${position}: лишний символ ${characterLabel(d.queryChar)} в запросе.`;
  if(d.type==='missing')return `Позиция ${position}: в запросе пропущен символ ${characterLabel(d.storedChar)}.`;
  return `Позиция ${position}: в запросе ${characterLabel(d.queryChar)}, в базе ${characterLabel(d.storedChar)}.`;
}
function highlightedSerial(text,position,gap=false,length=1) {
  const marked=gap?'<span class="diff-gap" aria-label="В этом месте нет символа">∅</span>':`<mark class="diff-char">${esc(text.slice(position,position+length))}</mark>`;
  return esc(text.slice(0,position))+marked+esc(text.slice(position+(gap?0:length)));
}
function serialDifference(record,compact=false) {
  const d=record.difference;
  if(!d)return '';
  return `<div class="serial-diff ${compact?'compact':''}"><div class="diff-line"><span>Запрос</span><code>${highlightedSerial(d.query,d.position,d.type==='missing'||d.queryLength===0,d.queryLength)}</code></div><div class="diff-line"><span>В базе</span><code>${highlightedSerial(d.stored,d.position,d.type==='extra'||d.storedLength===0,d.storedLength)}</code></div><p class="diff-description">${esc(differenceText(d))}</p>${compact?'':'<p class="diff-normalized">Сравнение без префикса SN, пробелов и разделителей. ∅ — символ отсутствует.</p>'}</div>`;
}
function baseUI() {
  $('baseName').textContent=base.records.length?base.payload.name:'Подключите базу для поиска';
  $('baseSheet').textContent=base.records.length?`Лист: ${base.payload.sheet}`:'Загрузите Excel или вставьте ссылку на Google Таблицу';
  $('baseCount').textContent=base.records.length?`${format(base.records.length)} товаров · ${new Set(base.groups.filter(g=>g.pallet).map(g=>g.pallet)).size} палет`:'База не выбрана';
  document.querySelector('footer span').textContent=base.records.length?`Поиск по листу «${base.payload.sheet}»`:'Подключите Excel или Google Таблицу';
  window.PalletOnline?.baseChanged();
  $('baseDuplicates').disabled=!base.records.length;
  $('baseDuplicates').textContent='Дубли в базе'+(base.records.length?' · '+format(base.duplicateKeys):'');
  $('stepNext').disabled=!base.records.length;
  $('secondBaseName').textContent=base.records.length?`База: ${base.payload.name} · ${format(base.records.length)} товаров`:'База палет не подключена';
  renderIncomingUI();
}
function showWorkflowStep(step) {
  $('step1Panel').hidden=step!==1;$('step2Panel').hidden=step!==2;
  for(const n of [1,2]){const button=$('step'+n+'Btn');button.classList.toggle('active',n===step);if(n===step)button.setAttribute('aria-current','step');else button.removeAttribute('aria-current');}
}
function renderIncomingUI() {
  $('incomingName').textContent=incoming?incoming.name:'Список ещё не загружен';
  $('incomingInfo').textContent=incoming?`${format(incoming.entries.length)} строк · Лист: ${incoming.sheet} · SAP / статус: ${format(incoming.entries.filter(r=>r.sap).length)} · Примечания: ${format(incoming.entries.filter(r=>r.note).length)} · ${networkSummary(incoming.entries)}`:'Загрузите файл или вставьте ссылку на Google Таблицу.';
  $('incomingDuplicates').disabled=!incoming?.entries.length;
  $('checkIncomingBtn').disabled=!incoming?.entries.length||!base.records.length;
  $('clearFilesBtn').disabled=clearingFiles||!(base.records.length||base.payload.online||incoming||results.length||$('batchInput').value||$('scanInput').value);
  $('clearIncomingBtn').disabled=clearingFiles||!(incoming||results.length||$('batchInput').value||$('scanInput').value);
  window.IncomingOnline?.changed();
}
function networkSummary(entries) {
  const counts=new Map();
  for(const entry of entries){const name=Reconcile.networkInfo(entry).name||'Не определено';counts.set(name,(counts.get(name)||0)+1);}
  return [...counts].map(([name,count])=>`${name} — ${format(count)}`).join(' · ');
}
function setIncomingSource(next,{refresh=false}={}) {
  const checked=refresh&&!!incoming?.checked;
  incoming={...next,entries:next.entries.map(Reconcile.clean),checked};
  if(!refresh){results=[];resultQueries=null;batchSource=null;lastQuery='';resetResultFilters();$('batchInput').value='';updateBatchCount();}
  renderIncomingUI();if(!refresh)showWorkflowStep(2);
  if(checked&&base.records.length)runIncoming({silent:true});else{renderTable();persist();}
}
function runIncoming({silent=false}={}) {
  if(!base.records.length){toast('На первом шаге подключите базу палет.');return false;}
  if(!incoming?.entries.length){toast('Загрузите список для сверки на втором шаге.');return false;}
  const incomingKeys=new Set(incoming.entries.map(r=>normalize(r.query)));
  const manual=compactManualResults(results).filter(r=>r.origin!=='incoming'&&!incomingKeys.has(normalize(r.query))).map(r=>lookup(r.query,null,'manual'));
  if(manual.length+incoming.entries.length>10000){toast('Скачайте результаты и очистите журнал: всего допускается 10 000 запросов.');return false;}
  const added=incoming.entries.map(row=>lookup(row.query,row,'incoming'));
  results=[...manual,...added];incoming.checked=true;page=0;
  if(!silent){resultQueries=null;batchSource=null;lastQuery='';resetResultFilters();}
  renderTable();persist('Сверка списка');
  if(silent&&resultQueries){renderBatchResult();return true;}
  if(silent&&lastQuery){renderResult(lookup(lastQuery));return true;}
  const found=added.filter(r=>r.kind==='found').length,near=added.filter(r=>r.fuzzy).length,missing=added.filter(r=>r.kind==='missing').length;
  $('resultCard').innerHTML=`<div class="result-content"><div class="eyebrow">СВЕРКА СЕРИЙНИКОВ И МАГАЗИНОВ</div><div class="pallet-number" style="font-size:44px;margin-top:18px">${format(added.length)} строк</div><h3>${esc(incoming.name)}</h3><div class="result-details"><div><span>Точно найдены</span><b>${format(found)}</b></div><div><span>Похожие номера</span><b>${format(near)}</b></div><div><span>Не найдены</span><b>${format(missing)}</b></div></div><p class="result-message">SAP, сеть или направление и комментарий сохранены отдельно для каждой строки. Полный текст магазина и места показан в «Комментарий».</p></div>`;
  if(!silent){toast(`Сверено строк: ${format(added.length)}. SAP и примечания сохранены.`);showEquipmentResults();}return true;
}
function inputDetails(input) {
  if(!input)return '';
  const network=Reconcile.networkInfo(input).name;
  return `<section class="input-details"><h3>Данные из списка магазинов</h3>${input.name?`<p>${esc(input.name)}</p>`:''}<div class="result-details"><div><span>Где числится/статус</span><b>${esc(input.sap||'Не передан')}</b></div><div><span>Сеть / направление</span><b>${esc(network||'Не определено')}</b></div><div><span>Ячейка списка</span><b>${esc(input.cell||'—')}</b></div></div><div class="input-note"><span>Комментарий</span><p>${esc(input.note||'Комментарий не указан')}</p></div></section>`;
}
function renderResult(result) {
  lastQuery=result.query;
  const top=`<div class="result-top"><div class="eyebrow">РЕЗУЛЬТАТ ПОИСКА</div><span class="status ${result.kind}">${esc(result.reason)}</span></div><div class="result-serial">${esc(result.query)}</div>`;
  let html=top;
  if (!result.matches.length) html+=`<h2 class="result-not-found">Товар не найден</h2><p class="result-message">Проверьте номер и актуальность базы. Поиск выполнен в листе «${esc(base.payload.sheet)}».</p>`;
  else if(result.matches.length===1) {
    const r=result.matches[0];
    html+=`<div class="pallet-number ${result.fuzzy?'suggested':''}" ${r.pallet===null?'style="font-size:32px;color:var(--warn);margin:18px 0"':''}>${r.pallet===null?'Палета не указана':`${result.fuzzy?'Возможная палета':'Палета'} ${r.pallet}`}</div><h3>${esc(r.model)}</h3>${serialDifference(r)}<div class="result-details"><div><span>Сотрудник</span><b>${esc(r.owner)}</b></div><div><span>Столбцы</span><b>${esc(r.pair)}</b></div><div><span>Ячейка Excel</span><b>${esc(r.cell)}</b></div>${r.marker?`<div><span>Подпись палеты</span><b>${esc(r.marker)}</b></div>`:''}</div>`;
    if (r.pallet===null) html+='<p class="result-message">Товар есть в базе, но после него нет закрывающей подписи палеты. Уточните место на складе.</p>';
    if(result.relaxed) html+='<p class="result-message">Номер найден после удаления разделителей. Сверьте номер на товаре: '+esc(r.serial)+'</p>';
    if(r.inherited) html+=`<p class="result-message">Модель взята из предыдущей заполненной строки ${esc(r.modelCell)} в том же блоке.</p>`;
  } else {
    html+=`<h2 style="margin-top:16px">${result.fuzzy?'Похожие номера — проверьте варианты':'Нужно проверить совпадения'}</h2><p class="result-message">${result.leadingZeros?'Найдены номера с отличием в начальных нулях. Ни один вариант не выбран автоматически.':result.fuzzy?'Найдены номера с отличием в один символ. Ни один вариант не выбран автоматически.':'Этот номер встречается в нескольких строках. Все места показаны ниже.'}</p><div class="match-list ${result.fuzzy?'near-list':''}">${result.matches.map(r=>`<div class="match-item"><strong>${r.pallet===null?'Без палеты':`${result.fuzzy?'Возможная палета':'Палета'} ${r.pallet}`}</strong><div>${esc(r.model)}<small>${esc(r.owner)} · ${esc(r.pair)} · ${esc(r.cell)}</small>${serialDifference(r,true)}</div></div>`).join('')}</div>`;
    if (result.relaxed) html+='<p class="result-message">Совпадения найдены после удаления разделителей. Сверьте исходные номера в результатах.</p>';
  }
  const contexts=result.inputOptions?.length?result.inputOptions:[result.input];
  $('resultCard').innerHTML=`<div class="result-content">${html}${contexts.length>1?'<p class="result-message">В списке несколько строк с этим SN. Показаны все магазины и примечания.</p>':''}${contexts.map(inputDetails).join('')}</div>`;
  $('resultCard').querySelectorAll('.input-details').forEach((section,i)=>{const label=section.querySelectorAll('.result-details b')[1];if(label)label.innerHTML=networkBadge(contexts[i]);});
}
let contextEntries=null,contextIndex=new Map();
function incomingContexts(query) {
  if(contextEntries!==incoming?.entries){
    contextEntries=incoming?.entries;contextIndex=new Map();
    for(const entry of contextEntries||[]){const key=normalize(entry.query);if(!contextIndex.has(key))contextIndex.set(key,[]);contextIndex.get(key).push(entry);}
  }
  return contextIndex.get(normalize(query))||[];
}
function networkBadge(input) {
  const info=Reconcile.networkInfo(input);
  return `<span class="network-tag ${info.kind}" title="${esc(info.source)}">${esc(info.name||'Не определено')}</span>${input&&info.name?`<span class="dim network-source">${esc(info.source)}</span>`:''}`;
}
// Group the two sources separately before pairing stores with base records.
// The saved journal and the lookup indexes must retain all original positions.
function groupOccurrences(items,key) {
  const groups=new Map();
  for(const item of items) {
    const id=JSON.stringify(key(item));
    if(!groups.has(id))groups.set(id,[]);
    groups.get(id).push(item);
  }
  return [...groups.values()];
}
function sourceCells(items,field='cell') {
  return [...new Set(items.map(item=>item?.[field]).filter(Boolean))].join(', ');
}
function distinctMatches(matches) {
  if(matches.length<2)return matches;
  const groups=groupOccurrences(matches,r=>[r.key,r.pallet,r.owner,r.pair,r.model]);
  return groups.map(group=>{
    const first=group[0];
    if(group.length===1)return first;
    const inherited=group.filter(r=>r.inherited);
    return {...first,records:group,occurrences:group.length,cell:sourceCells(group),marker:sourceCells(group,'marker'),
      inherited:!!inherited.length,modelCell:sourceCells(inherited,'modelCell')};
  });
}
function orderedRows(list,order=resultSort) {
  const contexts=[];
  for(const result of [...list].reverse()) {
    for(const input of result.inputOptions?.length?result.inputOptions:[result.input]) {
      contexts.push({result,input,key:normalize(result.query)});
    }
  }
  const groups=groupOccurrences(contexts,({key,input:i})=>[key,i?.name,i?.sap,i?.network,i?.note,i?.file,i?.sheet]);
  const rows=[],matchesByKey=new Map(),totals=new Map(),exactKeys=new Set();
  for(const group of groups) {
    if(group.length>1&&group[0].result.origin==='incoming')group.reverse();
    const {result:original,input:first,key}=group[0];
    if(!matchesByKey.has(key))matchesByKey.set(key,distinctMatches(original.matches));
    const matches=matchesByKey.get(key);
    const input=group.length===1?first:{...first,cell:sourceCells(group.map(c=>c.input))};
    const result={...original,input,matches};
    if(matches.length&&!result.fuzzy&&!result.relaxed)exactKeys.add(key);
    for(const record of matches.length?matches:[null]) {
      totals.set(key,(totals.get(key)||0)+1);
      rows.push({result,record,key,inputCount:group.length,contexts:group});
    }
  }
  const sorted=SerialMatch.sortRows(rows,order),positions=new Map();
  for(const row of sorted) {
    const {key,record,inputCount}=row,notes=[];
    if(record?.occurrences>1)notes.push(`Дубль в базе ×${record.occurrences}`);
    if(inputCount>1)notes.push(`Дубль в списке ×${inputCount}`);
    const index=(positions.get(key)||0)+1;
    positions.set(key,index);
    // A real zero-prefixed serial or an ambiguous suggestion gets its own primary row.
    const sameNumber=record?.difference?.type==='leadingZeros'&&exactKeys.has(record.key);
    row.duplicate=index>1||!!(sameNumber&&row.result.matches.every(m=>m.key===record.key));
    if(sameNumber&&row.duplicate)row.duplicateOf=record.key;
    if(sameNumber)notes.push(`Возможный дубль номера ${record.serial}`);
    if(totals.get(key)>1) {
      notes.push(`Вариант ${index} из ${totals.get(key)}`);
    }
    row.notice=notes.join(' · ');
  }
  return sorted;
}
function palletTag(record,fuzzy) {
  if(!record)return '<span class="dim">—</span>';
  if(!Number.isFinite(record.pallet))return '<span class="pallet-tag suggested">Не указана</span>';
  return `<span class="pallet-tag${fuzzy?' suggested':''}">${fuzzy?'Возможно: ':''}Палета ${record.pallet}</span>`;
}
const sectionLabels={all:'Все',found:'Найдены',similar:'Похожие',review:'Проверить',missing:'Не найдены',duplicates:'Дубли'};
function resultSection(result) {
  return result.fuzzy?'similar':result.kind;
}
function sectionMatches(result,filter) {
  return filter==='all'||resultSection(result)===filter||(filter==='review'&&result.fuzzy);
}
// Group the existing Excel markers without changing the order or the export itself.
function comparisonRows(expanded,duplicatesOnly,query) {
  const groups=new Map();
  for(const row of expanded) {
    if(!row.duplicate)groups.set(row.key,{...row,repeats:[]});
  }
  const duplicates=[];
  for(const row of expanded) {
    if(!row.duplicate)continue;
    const main=groups.get(row.duplicateOf)||groups.get(row.key);
    if(duplicatesOnly){
      if(matchesSearch(row.result,query,row.record,row.notice))duplicates.push({...row,primary:main});
    }else if(main)main.repeats.push(row);
  }
  if(duplicatesOnly)return duplicates;
  const matches=row=>matchesSearch(row.result,query,row.record,row.notice);
  return [...groups.values()].filter(row=>matches(row)||row.repeats.some(matches));
}
function compareLabel(row) {
  return row.primary?'Сравнить':`Дубли (${format(row.repeats.length)})`;
}
function compareButton(row,index) {
  if(!row.primary&&!row.repeats?.length)return '';
  const label=compareLabel(row);
  return `<button type="button" class="compare-toggle" data-compare="${index}" aria-expanded="false">
    <svg aria-hidden="true" viewBox="0 0 16 16"><path d="m3 6 5 5 5-5"/></svg><span>${label}</span></button>`;
}
function comparisonFields({result,record}) {
  const input=result.input,network=Reconcile.networkInfo(input);
  const fields=[];
  const add=(name,value,html)=>fields.push({name,value:value??'',html:html||esc(value||'—')});
  add('Серийный номер',result.query,`<code>${esc(result.query)}</code>`);
  add('Номер в базе',record?.serial);
  add('Палета',record?.pallet,palletTag(record,result.fuzzy));
  add('Наименование',record?.model);
  add('Название из списка',input?.name);
  add('Сеть / направление',network.name,input?networkBadge(input):'—');
  add('SAP / статус',input?.sap,input?.sap?`<span class="sap-cell ${network.kind}">${esc(input.sap)}</span>`:'');
  add('Сотрудник',record?.owner);
  add('Ячейка базы',record?.cell);
  add('Ячейка списка',input?.cell);
  add('Комментарий',input?.note);
  return fields;
}
function comparisonPair(original,repeat,index,total) {
  const other=comparisonFields(repeat);
  const fields=original.map((left,i)=>{
    const right=other[i];
    if(left.name==='Номер в базе'&&left.value===original[0].value&&right.value===other[0].value)return '';
    if(!left.value&&!right.value&&left.name!=='Палета')return '';
    const changed=left.value!==right.value;
    return `<div class="compare-field${changed?' changed':''}">
      <div class="compare-label">${left.name}${changed?' <span title="Значения отличаются" aria-label="Значения отличаются">≠</span>':''}</div>
      <div>${left.html}</div><div>${right.html}</div></div>`;
  }).join('');
  return `<article class="compare-pair">
    <header><strong>Основная запись</strong><strong>Дубль${total>1?' '+format(index+1)+' из '+format(total):''}</strong></header>
    ${fields}${repeat.notice?`<div class="compare-note">${esc(repeat.notice)}</div>`:''}
  </article>`;
}
function comparisonContent(row,start=0) {
  const original=comparisonFields(row.primary||row);
  const repeats=row.primary?[row]:row.repeats;
  const end=Math.min(start+10,repeats.length);
  const content=repeats.slice(start,end).map((repeat,i)=>comparisonPair(original,repeat,start+i,repeats.length)).join('');
  return content+(end<repeats.length?`<button class="button" type="button" data-more="${end}">Ещё дубли · осталось ${format(repeats.length-end)}</button>`:'');
}
function toggleComparison(button) {
  const index=Number(button.dataset.compare),row=tableRows[index];
  const anchor=button.closest('tr'),open=button.getAttribute('aria-expanded')==='true';
  if(open){
    anchor.nextElementSibling.remove();
    button.removeAttribute('aria-controls');
  }else{
    const id='compare-'+index;
    anchor.insertAdjacentHTML('afterend',`<tr class="compare-row" id="${id}"><td colspan="${anchor.cells.length}">
      <div class="compare-panel">${comparisonContent(row)}<button type="button" class="button compare-close" data-collapse>Свернуть сравнение</button></div></td></tr>`);
    button.setAttribute('aria-controls',id);
    const wrap=anchor.closest('.table-wrap');
    const top=wrap.getBoundingClientRect().top+wrap.querySelector('thead').offsetHeight;
    wrap.scrollTop+=button.getBoundingClientRect().top-top-10;
  }
  button.setAttribute('aria-expanded',String(!open));
  button.querySelector('span').textContent=open?compareLabel(row):'Свернуть';
}
function resultRow(row,index) {
  const {result,record:r,notice,duplicate}=row;
  const compare=compareButton(row,index);
  const input=result.input;
  return `<tr id="result-row-${index}" class="${result.fuzzy?'near-row':''}"><td class="serial">${compare?`<span class="duplicate-serial">${esc(result.query)}</span>`:esc(result.query)}${r?.difference?serialDifference(r,true):r && normalize(result.query)!==normalize(r.serial)?`<span class="dim">В базе: ${esc(r.serial)}</span>`:''}${notice?`<span class="dim row-notice">${duplicate?'Дубль · ':''}${esc(notice)}</span>`:''}${input?.cell?`<span class="dim${compare?' source-cell':''}">Список: ${esc(input.cell)}</span>`:''}${compare}</td><td>${palletTag(r,result.fuzzy)}</td><td class="model">${esc(input?.name||r?.model||'—')}${input?.name&&r?.model&&input.name!==r.model?`<span class="dim">В базе: ${esc(r.model)}</span>`:''}${r?.inherited?`<span class="dim">Модель из ${esc(r.modelCell)}</span>`:''}</td><td class="sap-cell ${Reconcile.networkInfo(input).kind}">${esc(input?.sap||'—')}</td><td>${networkBadge(input)}</td><td class="note-cell">${esc(input?.note||'—')}</td><td>${r?esc(r.owner):'—'}${r?`<span class="dim">${esc(r.pair)}</span>`:''}</td><td>${r&&compare?`<span class="source-cell">${esc(r.cell)}</span>`:r?esc(r.cell):'—'}${r?.marker?`<span class="dim">Подпись: ${esc(r.marker)}</span>`:''}</td><td><span class="status ${result.kind}">${esc(result.reason)}</span></td></tr>`;
}
let tableRows=[],tableLoaded=0,tableSerials=0,tableScrollFrame=0;
function updateTableNavigation() {
  const pages=Math.max(1,Math.ceil(tableRows.length/PAGE_SIZE));
  $('prevPage').disabled=page===0;$('nextPage').disabled=page>=pages-1;
  $('pageLabel').textContent=tableRows.length?`${page+1} / ${pages}`:'';
  $('tableSummary').textContent=results.length?`Загружено строк: ${format(tableLoaded)} из ${format(tableRows.length)} · Серийников: ${format(tableSerials)} · Листайте вниз`:'Результаты сохраняются в этом браузере';
}
function appendTableRows(limit=tableLoaded+PAGE_SIZE) {
  const end=Math.min(limit,tableRows.length);
  if(end>tableLoaded){$('resultsBody').insertAdjacentHTML('beforeend',tableRows.slice(tableLoaded,end).map((row,i)=>resultRow(row,tableLoaded+i)).join(''));tableLoaded=end;}
  updateTableNavigation();
}
function trackTableScroll() {
  const wrap=document.querySelector('.table-wrap'),top=wrap.getBoundingClientRect().top+wrap.querySelector('thead').offsetHeight;
  // Only inspect one anchor per page; row heights vary because comments wrap.
  for(let i=0;i<tableLoaded;i+=PAGE_SIZE){if($('result-row-'+i).getBoundingClientRect().top<=top+2)page=Math.floor(i/PAGE_SIZE);else break;}
  if(wrap.scrollHeight-wrap.scrollTop-wrap.clientHeight<220)appendTableRows();
  updateTableNavigation();
}
function goTablePage(direction) {
  const target=Math.max(0,Math.min(page+direction,Math.ceil(tableRows.length/PAGE_SIZE)-1));
  appendTableRows((target+1)*PAGE_SIZE);page=target;
  const wrap=document.querySelector('.table-wrap'),row=$('result-row-'+(target*PAGE_SIZE));
  if(row)wrap.scrollTop+=row.getBoundingClientRect().top-wrap.getBoundingClientRect().top-wrap.querySelector('thead').offsetHeight;
  updateTableNavigation();
}
function matchesSearch(r,q,record,notice) {
  if(!q)return true;
  const inputs=record===undefined&&r.inputOptions?.length?r.inputOptions:[r.input];
  const matches=record===undefined?r.matches:record?[record]:[];
  return [r.query,r.reason,notice,...inputs.flatMap(i=>[i?.name,i?.sap,Reconcile.networkInfo(i).name,i?.note,i?.cell]),
    ...matches.flatMap(m=>[m.serial,m.model,m.owner,m.cell,m.pallet===null?'не указана':`палета ${m.pallet}`])]
    .join(' ').toLocaleLowerCase().includes(q);
}
// Count input positions separately from the additional rows created by reconciliation.
function reconciliationSummary(queries,rows,filter,checklist) {
  const sources=new Map(),totals={batch:0,store:0,base:0,variant:0};
  for(const query of queries){
    const key=normalize(query);
    if(!sources.has(key))sources.set(key,{query,count:0,places:new Set(),matches:false,possible:false,unassigned:false});
    sources.get(key).count++;
  }
  const eligible=new Set(),exported=new Set();
  for(const row of rows){
    if(row.duplicate)totals[row.repeatSource||'variant']++;
    const entry=sources.get(row.key);
    if(!entry)continue;
    exported.add(row.key);
    if(inPrintSection(row,filter))eligible.add(row.key);
    if(row.record){
      entry.matches=true;
      entry.possible ||= row.result.fuzzy||row.result.relaxed;
      if(Number.isFinite(row.record.pallet))entry.places.add(row.record.pallet);
      else entry.unassigned=true;
    }
  }
  const printed=checklist?new Set(checklist.map(item=>item.key)):eligible;
  const frequency=new Map(),issues=[];
  let multi=0,missing=0,outside=0,lost=0;
  for(const [key,item] of sources){
    frequency.set(item.count,(frequency.get(item.count)||0)+1);
    const omitted=!exported.has(key)||(eligible.has(key)&&!printed.has(key));
    if(omitted)lost++;
    else if(!eligible.has(key))outside++;
    const places=[...item.places].sort((a,b)=>a-b);
    let issue='';
    if(omitted)issue='Нет в выгрузке';
    else if(!item.matches){missing++;issue='Не найден в базе';}
    else if(item.possible)issue='Возможное совпадение';
    else if(places.length>1){multi++;issue='Разные палеты';}
    else if(item.unassigned)issue='Палета не указана';
    if(issue)issues.push([item.query,places.join(' / ')||'—',issue+(printed.has(key)?' · в печати':omitted?'':' · вне фильтра')]);
  }
  const total=queries.length,unique=sources.size,extra=total-unique;
  const duplicateCount=totals.batch+totals.store+totals.base+totals.variant;
  const plural=new Intl.PluralRules('ru');
  const amount=(n,one,few,many)=>format(n)+' '+({one,few,many}[plural.select(n)]||many);
  const positions=n=>amount(n,'позиция','позиции','позиций');
  const formula=positions(total)+' − '+amount(extra,'повтор','повтора','повторов')+' = '+
    amount(unique,'уникальный номер','уникальных номера','уникальных номеров');
  const details=[
    ['Позиций в сверке',total,resultQueries?'Все позиции проверенного списка, включая повторы.':'Записи текущего журнала, включая повторные строки магазинов.'],
    ...[...frequency].sort(([a],[b])=>a-b).map(([n,count])=>[
      n===1?'Встречаются один раз':n===2?'Встречаются дважды':`Вхождений на номер: ${format(n)}`,
      count,`${format(count)} × ${format(n)} = ${positions(count*n)} в сверке.`
    ]),
    ['Повторных позиций',extra,'У каждого номера учитываем первое вхождение. Остальные объединяем с ним.'],
    ['Уникальных номеров',unique,formula+'.'],
    ['Вне фильтра',outside,`Выбран раздел «${sectionLabels[filter]}». Поиск по таблице не влияет на печать.`],
    ['Строк для печати',printed.size,'Один серийный номер занимает одну строку. Все его палеты и магазины указаны вместе.'],
    ['Потеряно номеров',lost,lost?'Проверьте список и результаты выгрузки.':'Все номера учтены. Объединённые повторы и фильтр не считаются потерями.'],
    ['Разные палеты',multi,'По всей сверке. Проверьте фактическое местонахождение оборудования.'],
    ['Не найдены в базе',missing,'По всей сверке. В разделе «Все» эти номера остаются на листе «Для печати».'],
    ['Строк в «Дублях»',duplicateCount,`Повторы ручного списка: ${totals.batch}. Повторы магазинов: ${totals.store}. Повторы в базе: ${totals.base}. Другие варианты совпадений: ${totals.variant}.`],
    ['Строк в результатах',rows.length,'Включены все варианты из базы и списка магазинов. Число «Дубли» не нужно вычитать из исходного списка.']
  ];
  return {formula,details,issues,total,unique,extra,printed:printed.size,outside,lost,multi,missing};
}
const countTable=(headers,rows)=>`<table><thead><tr>${headers.map(h=>`<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${row.map(v=>`<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
function renderReconciliation(summary) {
  $('verificationResult').textContent='';
  $('countReport').hidden=!summary.total;
  if(!summary.total){$('countReport').open=false;$('countDetails').innerHTML='';return;}
  $('resultScope').textContent=summary.formula;
  $('printTotal').textContent=`Для печати: ${format(summary.printed)}`;
  $('issueTotal').textContent=`Разные палеты: ${format(summary.multi)} · Не найдены: ${format(summary.missing)}`;
  $('coverage').textContent=summary.lost?`Не учтено: ${format(summary.lost)}`:summary.outside?`Вне фильтра: ${format(summary.outside)}`:'Все номера учтены';
  $('coverage').classList.toggle('count-error',!!summary.lost);

  $('countDetails').innerHTML=countTable(['Показатель','Кол-во','Как посчитано'],summary.details)+
    (summary.issues.length?countTable(['Серийный номер','Палеты','Что проверить'],summary.issues):'');
}
function inPrintSection(row,filter) {
  return filter==='duplicates'?row.duplicate:sectionMatches(row.result,filter);
}

function renderTable() {
  const selected=scopedResults();
  const report=resultQueries?batchSummary(batchSource||resultQueries):null;
  $('resultScope').textContent='Каждый серийник с его местом хранения';
  $('showAllResults').hidden=!resultQueries;
  $('showAllResults').textContent=`Весь журнал (${format(results.length)})`;
  for(const field of Object.keys(fieldTitles))$('heading_'+field).textContent=incoming?.config?.titles?.[field]||fieldTitles[field];
  for (const [kind,id] of [['found','foundCount'],['review','reviewCount'],['missing','missingCount']]) $(id).textContent=format(selected.filter(r=>r.kind===kind).length);
  $('allCount').textContent=$('historyCount').textContent=format(selected.length);
  $('nearCount').textContent=format(selected.filter(r=>r.fuzzy).length);
  $('clearBtn').disabled=!results.length;$('exportBtn').disabled=!selected.length;
  const ordered=orderedRows(selected);
  const expanded=expandResultRows(ordered,report?.duplicates||[]);
  const repeats=expanded.filter(row=>row.duplicate);
  $('duplicateCount').textContent=format(repeats.length);
  renderReconciliation(reconciliationSummary(sourceQueries(selected),expanded,activeFilter));
  for(const button of document.querySelectorAll('.filter')){
    const active=button.dataset.filter===activeFilter;
    button.classList.toggle('active',active);
    button.setAttribute('aria-pressed',String(active));
  }
  const q=$('resultSearch').value.trim().toLocaleLowerCase();
  let rows;
  if(activeFilter==='duplicates'||activeFilter==='all'){
    rows=comparisonRows(expanded,activeFilter==='duplicates',q);
    tableSerials=new Set(rows.map(row=>row.key)).size;
  }else{
    const filtered=selected.filter(result=>sectionMatches(result,activeFilter)&&matchesSearch(result,q));
    rows=filtered.length===selected.length?ordered:orderedRows(filtered);
    tableSerials=filtered.length;
  }
  $('teamCreate').disabled=!rows.length;
  tableRows=rows;tableLoaded=0;page=0;
  $('resultsBody').innerHTML='';document.querySelector('.table-wrap').scrollTop=0;appendTableRows(PAGE_SIZE);
  $('historyEmpty').hidden=rows.length>0;
  $('historyEmpty').innerHTML=results.length ? `${icon('search')}<b>Нет результатов по этому фильтру</b><span>Выберите другой фильтр или измените поиск</span>` : `${icon('scan')}<b>Готово к поиску</b><span>Отсканируйте первый товар или загрузите список серийников</span>`;
  updateTableNavigation();
  $('sortSelect').value=resultSort;
  $('palletHeading').setAttribute('aria-sort',resultSort==='asc'?'ascending':resultSort==='desc'?'descending':'none');
  $('palletSortBtn').dataset.direction=resultSort;
  $('palletSortBtn').setAttribute('aria-label',`Сортировать палеты ${resultSort==='asc'?'по убыванию':'по возрастанию'}`);
}
function compactManualResults(list) {
  const imported=new Set(list.filter(r=>r.origin==='incoming').map(r=>normalize(r.query))),seen=new Set();
  return [...list].reverse().filter(result=>{
    if(result.origin==='incoming')return true;
    const key=normalize(result.query);
    if(imported.has(key)||seen.has(key))return false;
    seen.add(key);return true;
  }).reverse();
}
function scopedResults() {
  // Re-run the requested numbers so each appears once, with all stores and pallet matches.
  return resultQueries?resultQueries.map(query=>lookup(query)):results;
}
function renderBatchResult() {
  const checked=scopedResults(),counts={found:0,review:0,missing:0};checked.forEach(r=>counts[r.kind]++);
  const original=batchSource||resultQueries||checked.map(r=>r.query);
  const report=batchSummary(original),byKey=new Map(checked.map(r=>[normalize(r.query),r]));
  const skipped=original.filter(q=>!byKey.has(normalize(q))).length;
  const duplicates=report.duplicates.length?`<details class="batch-duplicates" open><summary>Повторные позиции: ${format(report.duplicates.length)} — показать отдельно</summary><p>Эти позиции учтены вместе с первым вхождением того же номера. Регистр, пробелы и префикс SN при сравнении не учитываются.</p><div class="batch-duplicate-table"><table><thead><tr><th>№ позиции</th><th>Серийный номер</th><th>Первое вхождение</th><th>Результат</th></tr></thead><tbody>${report.duplicates.map(d=>`<tr><td>${d.position}</td><td class="serial">${esc(d.query)}</td><td>№ ${d.firstPosition}<span class="dim">${esc(d.firstQuery)}</span></td><td>${esc(byKey.get(normalize(d.query))?.reason||'Проверен вместе с первым вхождением')}</td></tr>`).join('')}</tbody></table></div></details>`:'';
  $('resultCard').innerHTML=`<div class="result-content"><div class="result-top"><div class="eyebrow">ПОИСК ПО СПИСКУ</div><span class="status${skipped?' review':''}">${skipped?'Есть пропуски':'Все позиции учтены'}</span></div><div class="pallet-number" style="font-size:48px;margin-top:24px">${format(report.total)}</div><h3>Позиций обработано</h3><p class="batch-accounting">Уникальных номеров: <b>${format(report.unique)}</b> · Повторных позиций: <b>${format(report.duplicates.length)}</b> · Пропущено: <b>${format(skipped)}</b></p><p class="result-message">Итог по ${format(checked.length)} уникальным номерам:</p><div class="result-details"><div><span>Найдены</span><b style="color:var(--accent)">${format(counts.found)}</b></div><div><span>Нужно проверить</span><b style="color:var(--warn)">${format(counts.review)}</b></div><div><span>Не найдены</span><b style="color:var(--red)">${format(counts.missing)}</b></div></div>${duplicates}<p class="result-message">На листе «Для печати» каждый номер указан один раз. Подсчёт и причины расхождений — на листе «Сводка».${report.duplicates.length?' Повторные позиции показаны отдельно здесь и на листе Excel «Повторы списка».':''} Предыдущие результаты доступны по кнопке «Весь журнал».</p></div>`;
}
function batchSummary(queries) {
  const first=new Map(),duplicates=[];
  queries.forEach((query,index)=>{const key=normalize(query),position=index+1;if(first.has(key)){const original=first.get(key);duplicates.push({query,position,firstPosition:original.position,firstQuery:original.query});}else first.set(key,{query,position});});
  return {total:queries.length,unique:first.size,duplicates};
}
function updateBatchCount() {
  const report=batchSummary(batchQueries());
  $('batchCount').textContent=`Позиций: ${format(report.total)} · уникальных: ${format(report.unique)}${report.duplicates.length?` · повторных: ${format(report.duplicates.length)}`:''}`;
}
function resetResultFilters() {
  activeFilter='all';page=0;$('resultSearch').value='';
  document.querySelectorAll('.filter').forEach(button=>button.classList.toggle('active',button.dataset.filter==='all'));
}
function showEquipmentResults() {
  document.querySelector('.history').scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'start'});
}
function search(queries, batch=false) {
  if (!base.records.length) {toast('Сначала загрузите базу Excel или подключите Google Таблицу.');return;}
  if (!queries.length) {toast('Введите серийный номер');return;}
  if(batch&&queries.length>10000){toast('В одном списке допускается до 10 000 позиций. Разделите список.');return;}
  const unique=new Map();for(const query of queries){const key=normalize(query);if(!unique.has(key))unique.set(key,query);}
  const checked=[...unique.values()].map(query=>lookup(query)),keys=new Set(unique.keys());
  const imported=new Set(results.filter(r=>r.origin==='incoming').map(r=>normalize(r.query)));
  const retained=compactManualResults(results).filter(r=>r.origin==='incoming'||!keys.has(normalize(r.query)));
  const added=checked.filter(r=>!imported.has(normalize(r.query)));
  if (retained.length+added.length>10000) {toast('В журнале помещается 10 000 запросов. Скачайте результаты и очистите журнал.');return;}
  results=[...retained,...added];resultQueries=batch?[...unique.values()]:null;batchSource=batch?[...queries]:null;resetResultFilters();renderTable();
  if (!batch) renderResult(checked[0]);
  else {
    lastQuery='';
    renderBatchResult();
    toast(`Учтено позиций: ${format(queries.length)} · уникальных номеров: ${format(checked.length)} · повторных: ${format(queries.length-checked.length)}`);showEquipmentResults();
  }
  persist('Поиск оборудования');
}
// Text parser preserves quoted fields, delimiters inside quotes and Windows line endings.
function parseDelimited(text, delimiter) {
  const rows=[]; let row=[],value='',quoted=false;
  for(let i=0;i<text.length;i++) {
    const c=text[i];
    if(c==='"') {if(quoted && text[i+1]==='"'){value+='"';i++;}else if(quoted||value==='')quoted=!quoted;else value+=c;}
    else if(!quoted && (c===delimiter||c==='\n'||c==='\r')) {
      row.push(value);value='';
      if(c!==delimiter) {rows.push(row);row=[];if(c==='\r'&&text[i+1]==='\n')i++;}
    } else value+=c;
  }
  row.push(value);if(row.some(v=>v.trim()))rows.push(row);
  return rows;
}
function textRows(text) {
  text=text.replace(/^\uFEFF/,'');
  if(!text.trim())return {};
  const first=text.split(/\r?\n/).find(x=>x.trim())||'';
  const delimiters=['\t',';',','];
  const delimiter=delimiters.sort((a,b)=>parseDelimited(first,b)[0].length-parseDelimited(first,a)[0].length)[0];
  const result={};parseDelimited(text,delimiter).forEach((row,i)=>{const cells={};row.forEach((v,c)=>{if(v.trim())cells[c]=v.trim();});if(Object.keys(cells).length)result[i+1]=cells;});
  return result;
}
function batchQueries() {return Object.values(textRows($('batchInput').value)).flatMap(r=>Object.values(r)).map(s=>s.trim()).filter(Boolean);}

let importing=null, previewRevision=0;
const importFields=[['serial','columnSelect'],['name','nameColumnSelect'],['sap','sapColumnSelect'],['note','noteColumnSelect'],['network','networkColumnSelect']];
const fieldTitles={serial:'Серийный номер',name:'Наименование',sap:'Где числится/статус',network:'Сеть / направление',note:'Комментарий'};
function saveImportDraft() {
  if(importing?.mode==='base'||!importing?.activeSheet)return;
  importing.drafts[importing.activeSheet]={columns:Object.fromEntries(importFields.map(([field,id])=>[field,$(id).value])),skipHeader:$('skipHeader').checked,titles:Object.fromEntries(Object.keys(fieldTitles).map(field=>[field,$('title_'+field).value]))};
}
function updateColumns(rows) {
  const cols=[...new Set(Object.values(rows).flatMap(row=>Object.keys(row).map(Number)))].sort((a,b)=>a-b);
  const guessed=Reconcile.guess(rows),header=rows[guessed.headerRow]||{};
  importing.headerRow=guessed.headerRow;
  const options=cols.map(c=>`<option value="${c}">${columnName(c)} · ${esc(String(header[c]||'Без заголовка').slice(0,70))}</option>`).join('');
  const saved=importing.drafts[importing.activeSheet];
  for(const [field,id] of importFields) {
    $(id).innerHTML=(field==='serial'?'':'<option value="">Не указан</option>')+options;
    $(id).value=saved?.columns[field]??guessed.columns[field]??'';
  }
  $('skipHeader').checked=saved?.skipHeader??guessed.skipHeader;
  for(const field of Object.keys(fieldTitles))$('title_'+field).value=saved?.titles[field]??importing.titles?.[field]??fieldTitles[field];
}
function currentImportConfig() {
  const columns={};
  for(const [field,id] of importFields)columns[field]=$(id).value===''?null:Number($(id).value);
  const titles=Object.fromEntries(Object.keys(fieldTitles).map(field=>[field,$('title_'+field).value.trim().slice(0,100)||fieldTitles[field]]));
  return {...Reconcile.config(importing.rows,columns,$('skipHeader').checked,importing.headerRow),titles};
}
function selectedIncomingEntries() {
  if(!importing?.rows)return [];
  return Reconcile.parse(importing.rows,currentImportConfig(),{name:importing.name,sheet:importing.book?importing.book.sheets[Number($('sheetSelect').value)].name:'Текстовый файл',columnName});
}
function selectedSerials() {
  return selectedIncomingEntries().map(r=>r.query);
}
async function updatePreview(sheetChanged=true) {
  if(!importing)return;
  if(sheetChanged){saveImportDraft();importing.titles=importing.drafts[importing.activeSheet]?.titles||importing.titles;}
  const rev=++previewRevision;
  $('confirmImport').disabled=true;$('importError').textContent='';$('importPreview').textContent='Читаем файл…';
  try {
    if(sheetChanged && importing.book) {
      const loadedRows=await importing.book.rows(Number($('sheetSelect').value));
      if(rev!==previewRevision)return;
      importing.rows=loadedRows;
    }
    if(rev!==previewRevision)return;
    if(importing.mode==='base') {
      const parsed=parseBase({name:importing.name,sheet:importing.book.sheets[Number($('sheetSelect').value)].name,rows:importing.rows});
      importing.parsed=parsed;
      $('importPreview').textContent=`Товаров: ${format(parsed.records.length)}\nПалет: ${new Set(parsed.groups.filter(g=>g.pallet).map(g=>g.pallet)).size}\nБез указанной палеты: ${format(parsed.records.length-parsed.assigned)}\nПовторяющихся серийников: ${format(parsed.duplicateKeys)}\n\nПодписи «ПАЛЕТ … ⬆» относятся к блоку выше в каждой паре столбцов.\nПосле загрузки текущие результаты поиска будут очищены.`;
    } else {
      if(sheetChanged){importing.activeSheet=String($('sheetSelect').value)+'@';updateColumns(importing.rows);}
      const entries=selectedIncomingEntries();
      $('importPreview').textContent=`Строк: ${format(entries.length)}\nSAP / статус: ${format(entries.filter(r=>r.sap).length)}\nПримечания: ${format(entries.filter(r=>r.note).length)}\n\n${networkSummary(entries)}\n\nПервые строки:\n${entries.slice(0,4).map(r=>`${r.query} · ${r.sap||'без SAP'} · ${Reconcile.networkInfo(r).name||'сеть не определена'}${r.note?'\nПримечание: '+r.note:''}`).join('\n')}\n\nНовый список заменит предыдущие результаты сверки.`;
    }
    $('confirmImport').disabled=false;
  } catch(e) {if(rev===previewRevision){$('importError').textContent=e.message;$('importPreview').textContent='Выберите подходящий лист или столбец.';}}
}
async function importFile(file,mode) {
  if(!file)return;
  try {
    if(file.size>40*1024*1024)throw Error('Размер файла больше 40 МБ. Разделите его на несколько файлов.');
    toast('Читаем файл…');
    const isExcel=/\.xlsx$/i.test(file.name);
    if(!isExcel && (mode==='base'||! /\.(csv|txt|tsv)$/i.test(file.name))) throw Error('Выберите XLSX для базы или XLSX, CSV, TXT для списка номеров.');
    const book=isExcel?await Excel.open(file):null;
    let rows=null;
    if(!book) {let text=new TextDecoder('utf-8').decode(await file.arrayBuffer());if(text.includes('\uFFFD'))text=new TextDecoder('windows-1251').decode(await file.arrayBuffer());rows=textRows(text);}
    await beginImport({mode,name:file.name,book,rows});
  }catch(e){toast(e.message);}
}
async function beginImport(context) {
  importing={...context,drafts:{},activeSheet:null};
  const {mode,book}=context;
  $('importTitle').textContent=mode==='base'?'Шаг 1 · База палет':'Шаг 2 · Серийники и магазины';
  $('columnWrap').hidden=mode==='base';
  $('sheetSelect').innerHTML=book?book.sheets.map((s,i)=>`<option value="${i}">${esc(s.name)}</option>`).join(''):'<option value="0">Текстовый файл</option>';
  $('sheetSelect').disabled=!book;
  if(book&&mode==='base'){const idx=book.sheets.findIndex(s=>s.name===SEED.sheet);if(idx>=0)$('sheetSelect').value=idx;}
  $('importDialog').showModal();
  await updatePreview(true);
}
function setBase(next,reason='Загрузка базы') {
  base=next;results=[];resultQueries=null;batchSource=null;lastQuery='';page=0;activeFilter='all';$('resultSearch').value='';
  if(incoming)incoming.checked=false;
  document.querySelectorAll('.filter').forEach(b=>b.classList.toggle('active',b.dataset.filter==='all'));
  baseUI();renderTable();
  $('resultCard').innerHTML=base.records.length?`<div class="result-empty"><div class="target-icon">${icon('check')}</div><h2>База готова к поиску</h2><p>Загружено товаров: ${format(base.records.length)}.<br>Отсканируйте серийный номер или загрузите список.</p></div>`:`<div class="result-empty"><div class="target-icon">${icon('box')}</div><h2>Подключите базу товаров</h2><p>Загрузите Excel или вставьте ссылку на Google Таблицу.<br>После подключения можно искать серийные номера.</p></div>`;
  showWorkflowStep(base.records.length?2:1);
  persist(reason);
}
async function clearWorkspaceFiles() {
  if(clearingFiles||booting)return false;
  if(!confirm('Убрать загруженную базу палет, список магазинов и результаты из приложения? Исходные Excel на диске останутся. Текущую работу можно будет вернуть из «Истории».'))return false;
  clearingFiles=true;$('clearFilesBtn').disabled=true;
  try {
    persist('Перед очисткой файлов');
    if(!await LocalState.flush()){toast('Не удалось сохранить текущую работу. Файлы не очищены.');return false;}
    incoming=null;clearTimeout(draftTimer);
    $('batchInput').value='';$('scanInput').value='';updateBatchCount();
    setBase(initialBase({name:'База не подключена',sheet:SEED.sheet||'Скан товаров для опалечивания',rows:{},empty:true}),'Очистка файлов');
    switchTab(false);
    const saved=await LocalState.flush();
    toast(saved?'Загруженные файлы убраны. Можно начать новую работу.':'Файлы убраны, но пустое состояние пока не удалось сохранить.');
    return saved;
  }finally{clearingFiles=false;renderIncomingUI();}
}
async function clearIncomingList() {
  if(clearingFiles||booting)return false;
  if(!confirm('Очистить список для проверки, результаты и введённые номера? База палет останется подключённой. Текущую проверку можно вернуть из «Истории».'))return false;
  clearingFiles=true;renderIncomingUI();
  try {
    persist('Перед очисткой списка');
    if(!await LocalState.flush()){toast('Не удалось сохранить текущую проверку. Список не очищен.');return false;}
    incoming=null;results=[];resultQueries=null;batchSource=null;lastQuery='';clearTimeout(draftTimer);
    $('batchInput').value='';$('scanInput').value='';updateBatchCount();
    resetResultFilters();renderIncomingUI();renderTable();showWorkflowStep(2);
    $('resultCard').innerHTML=`<div class="result-empty"><div class="target-icon">${icon('check')}</div><h2>Готово к новой проверке</h2><p>База палет сохранена. Загрузите новый список Excel или введите серийные номера.</p></div>`;
    persist('Очистка списка проверки');
    const saved=await LocalState.flush();
    toast(saved?'Список очищен. База палет сохранена — можно проверить следующий файл.':'Список убран, но пустую проверку пока не удалось сохранить.');
    return saved;
  }finally{clearingFiles=false;renderIncomingUI();}
}
function showSource() {
  const duplicatePallets=[...new Set(base.groups.filter(g=>g.pallet && base.groups.filter(x=>x.pallet===g.pallet).length>1).map(g=>g.pallet))];
  $('sourceDetails').innerHTML=`<p style="margin-top:0;font-size:14px">${esc(base.payload.name)}<br><span style="color:var(--muted)">${esc(base.payload.sheet)}</span></p>${[['Товаров с серийными номерами',base.records.length],['С указанной палетой',base.assigned],['Без подписи палеты',base.records.length-base.assigned],['Повторяющихся серийников',base.duplicateKeys],['Пропущено заглушек NA / нет',base.placeholders]].map(([label,n])=>`<div class="source-stat"><span>${label}</span><b>${format(n)}</b></div>`).join('')}<p class="source-notes">${duplicatePallets.length?`Повторяются номера палет: ${duplicatePallets.join(', ')}. При поиске показываются сотрудник, столбцы и ячейка, чтобы различать блоки.\n\n`:''}Товары после последней подписи «ПАЛЕТ … ⬆» не получают номер автоматически. Их место нужно уточнить.\n\nВ исходной книге есть похожий лист-копия. В поиск включён только выбранный лист.</p>`;
  $('sourceDialog').showModal();
}

function duplicateGroups(source) {
  if(source==='base') {
    return [...base.exact.values()].filter(group=>group.length>1)
      .map(group=>group.map((record,i)=>({record,result:{query:record.serial},duplicate:i>0})));
  }
  const entries=(incoming?.entries||[]).filter(({query})=>{
    const key=normalize(query);
    return key&&!INVALID.test(query)&&!INVALID.test(key);
  });
  return groupOccurrences(entries,item=>normalize(item.query)).filter(group=>group.length>1)
    .map(group=>group.map((input,i)=>({result:{query:input.query,input},duplicate:i>0})));
}

let duplicateView=null;
function duplicateRow({result,record,duplicate,notice}) {
  const {input,query,fuzzy}=result;
  const detail=value=>value?`<span class="dim">${esc(value)}</span>`:'';
  const cell=value=>value?`<span class="source-cell">Ячейка ${esc(value)}</span>`:'';
  const comparison=record?.difference?serialDifference(record,true):
    record&&record.serial!==query?detail(`В базе: ${record.serial}`):'';
  const sap=input?.sap?`<span class="sap-cell ${Reconcile.networkInfo(input).kind}">${esc(input.sap)}</span>`:'';
  const store=input?`${networkBadge(input)}${sap}${detail(input.note)}${cell(input.cell)}`:'—';
  return `<tr${fuzzy?' class="near-row"':''}>
    <td><code class="duplicate-serial">${esc(query)}</code>${comparison}
      <span class="dim ${duplicate?'row-notice':''}">${duplicate?'Дубль':'Основная строка'}</span>${detail(notice)}</td>
    <td>${esc(input?.name||record?.model||'—')}${detail(input?.name&&input.name!==record?.model?record?.model:'')}</td>
    ${duplicateView.source==='incoming'?'':`<td>${palletTag(record,fuzzy)}${detail(record?.owner)}${cell(record?.cell)}</td>`}
    ${duplicateView.source==='base'?'':`<td>${store}</td>`}
  </tr>`;
}
function showDuplicatePage(page) {
  const rows=duplicateView.rows,pages=Math.ceil(rows.length/PAGE_SIZE);
  duplicateView.page=Math.max(0,Math.min(page,pages-1));
  const start=duplicateView.page*PAGE_SIZE;
  $('duplicateRows').innerHTML=rows.slice(start,start+PAGE_SIZE).map(duplicateRow).join('');
  $('duplicateScroll').scrollTop=0;
  $('duplicatePage').textContent=pages?`${duplicateView.page+1} / ${pages}`:'';
  $('duplicatePrev').disabled=start===0;
  $('duplicateNext').disabled=start+PAGE_SIZE>=rows.length;
}
function filterDuplicates() {
  const q=normalize($('duplicateSearch').value);
  const groups=duplicateView.groups.filter(group=>!q||group.some(({result,record})=>
    normalize(result.query).includes(q)||normalize(record?.serial).includes(q)));
  const rows=duplicateView.rows=groups.flat();
  $('duplicateSummary').textContent=`Серийных номеров: ${format(groups.length)} · Дублей: ${format(rows.filter(row=>row.duplicate).length)}`;
  $('duplicateTable').hidden=!rows.length;
  $('duplicateEmpty').hidden=!!rows.length;
  $('duplicateEmpty').textContent=q?'По этому номеру ничего не найдено.':'Дублей нет.';
  showDuplicatePage(0);
}
function showDuplicates(source) {
  duplicateView={source,groups:duplicateGroups(source)};
  $('duplicateTitle').textContent={base:'Дубли в базе палет',incoming:'Дубли в списке'}[source];
  const headings=['Серийный номер','Наименование'];
  if(source!=='incoming')headings.push('Палета и ячейка базы');
  if(source!=='base')headings.push('Магазин и ячейка списка');
  $('duplicateColumns').innerHTML=headings.map(title=>`<th scope="col">${title}</th>`).join('');
  $('duplicateSearch').value='';
  filterDuplicates();
  $('duplicateDialog').showModal();
  $('duplicateSearch').focus();
}

// Use the same ungrouped rows for the duplicate filter and both Excel sheets.
// Each extra list position and each extra base address is emitted only once per query.
function expandResultRows(ordered,repeats) {
  const output=[],seenInputs=new Set(),seenRecords=new Map(),byKey=new Map();
  for(const item of repeats){
    const key=normalize(item.query);
    if(!byKey.has(key))byKey.set(key,[]);
    byKey.get(key).push(item);
  }
  for(const row of ordered) {
    const {contexts,key,record}=row;
    const records=record?.records||[record];
    const main={...row,record:records[0],result:{...row.result,input:contexts[0].input}};
    output.push(main);
    for(const item of byKey.get(key)||[]){
      output.push({...main,result:{...main.result,query:item.query},duplicate:true,repeatSource:'batch',notice:`Повтор в ручном списке · позиция ${item.position}`});
    }
    byKey.delete(key);
    if(records.length>1) {
      if(!seenRecords.has(key))seenRecords.set(key,new Set());
      const shown=seenRecords.get(key);
      if(!shown.has(record)){
        shown.add(record);
        for(const extra of records.slice(1))output.push({...main,record:extra,duplicate:true,repeatSource:'base',notice:'Повтор в базе палет'});
      }
    }
    if(contexts.length>1&&!seenInputs.has(contexts)){
      seenInputs.add(contexts);
      for(const {input,result} of contexts.slice(1)){
        output.push({...main,result:{...result,input},duplicate:true,repeatSource:'store',notice:'Повтор в списке магазинов'});
      }
    }
  }
  return output;
}

// The paper checklist groups only identical serials. Suggested matches stay separate.
function paperRows(rows,filter) {
  const groups=groupOccurrences(rows,row=>row.key);
  const items=[];
  for(const group of groups) {
    if(!group.some(row=>inPrintSection(row,filter)))continue;
    const first=group[0].result;
    const pallets=new Set(),models=new Set(),locations=new Map(),suggestions=new Set();
    let unassigned=false;
    for(const {record,result} of group) {
      if(Number.isFinite(record?.pallet))pallets.add(record.pallet);
      else if(record)unassigned=true;
      if(record?.difference||result.relaxed&&record)suggestions.add(record.serial);
      const input=result.input;
      const model=record?.model&&record.model!=='Наименование не указано'?record.model:input?.name;
      if(model)models.add(model.trim());
      if(!input)continue;
      const info=Reconcile.networkInfo(input);
      const network=info.name||'Сеть не указана';
      const sap=(input.sap||'').trim(),note=(input.note||'').trim();
      const status=!info.name&&/^(не найден|СПИС|ПРОД)$/iu.test(sap);
      const label=status?'Статус: '+sap:sap&&sap!==network?network+'\n'+sap:network;
      if(!locations.has(label))locations.set(label,new Set());
      if(note&&note!==network&&note!==sap)locations.get(label).add(note);
    }
    const numbers=[...pallets].sort((a,b)=>a-b);
    const warning=first.fuzzy||first.relaxed||numbers.length>1||unassigned;
    let place=numbers.length?numbers.join(' / '):unassigned?'Без палеты':'Не найден';
    if(numbers.length&&unassigned)place+='\n+ без палеты';
    if(first.fuzzy||first.relaxed)place='Возможно\n'+place;
    else if(numbers.length>1||numbers.length&&unassigned)place+='\nПроверить';
    let device=[...models].join('\n')||'—';
    if(suggestions.size)device+='\nВ базе: '+[...suggestions].join(', ');
    const stores=[...locations].map(([label,notes])=>[label,...notes].join('\n')).join('\n\n');
    items.push({key:group[0].key,order:numbers[0]??Infinity,warning,values:[first.query,'',place,device,stores||'Нет данных']});
  }
  return items.sort((a,b)=>a.order-b.order);
}

function sourceQueries(selected) {
  return resultQueries?(batchSource||resultQueries):selected.map(r=>r.query);
}
function auditPositions(queries,rows,filter,checklist) {
  const index=new Map(),first=new Map(),eligible=new Set();
  for(const row of rows)if(inPrintSection(row,filter))eligible.add(row.key);
  checklist.forEach((row,i)=>index.set(row.key,{line:i+2,serial:row.values[0]}));
  return queries.map((query,i)=>{
    const key=normalize(query);
    if(!first.has(key))first.set(key,i+1);
    const printed=index.get(key),original=first.get(key);
    return {position:i+1,query,original,repeat:original!==i+1,printed,
      status:printed?'В печати':filter==='all'||eligible.has(key)?'Нет в выгрузке':'Вне фильтра'};
  });
}
function auditSheet(positions,xml) {
  const header=['№ в списке','Исходный серийник','Первый раз, №','Вхождение','Строка печати','Серийник на печати','Итог'];
  const cols=[15,29,18,16,19,29,20].map((w,i)=>`<col min="${i+1}" max="${i+1}" width="${w}" customWidth="1"/>`).join('');
  const links=[];
  const data=[header,...positions.map(({position,query,original,repeat,printed,status})=>{
    if(printed)links.push(`<hyperlink ref="E${position+1}" location="'Для печати'!A${printed.line}" tooltip="Перейти к строке на листе «Для печати»"/>`);
    return [position,query,original,repeat?'Повтор':'Первое',printed?.line??'',printed?.serial??'',status];
  })];
  const body=data.map((row,i)=>{
    const cells=row.map((v,c)=>{
      const style=!i?7:c===4&&v?11:c===3&&v==='Повтор'?10:c===6&&v==='Нет в выгрузке'?4:8;
      const text=typeof v==='number'?`<v>${v}</v>`:`<is><t xml:space="preserve">${xml(v)}</t></is>`;
      return `<c r="${columnName(c)}${i+1}" s="${style}" t="${typeof v==='number'?'n':'inlineStr'}">${text}</c>`;
    }).join('');
    return `<row r="${i+1}" ht="${i?30:34}" customHeight="1">${cells}</row>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<cols>${cols}</cols><sheetData>${body}</sheetData><autoFilter ref="A1:G${data.length}"/>
${links.length?'<hyperlinks>'+links.join('')+'</hyperlinks>':''}</worksheet>`;
}

// Compare the actual paper worksheet to the source, without trusting the workbook's own totals.
function checkPrintedSerials(queries,rows,keys=null) {
  const column=Object.keys(rows[1]||{}).find(c=>isSerialHeader(String(rows[1][c]).trim()));
  if(column===undefined)throw Error('На листе «Для печати» не найден заголовок «Серийный номер» в первой строке.');
  const expected=new Map(),actual=new Map(),issues=[];
  queries.forEach((query,i)=>{
    const key=normalize(query);
    if(keys&&!keys.has(key))return;
    if(!expected.has(key))expected.set(key,{query,positions:[]});
    expected.get(key).positions.push(i+1);
  });
  for(const [line,values] of Object.entries(rows)){
    if(line==='1')continue;
    const serial=String(values[column]??'').trim();
    if(!serial){issues.push(['—',line,'Пустой серийный номер']);continue;}
    const key=normalize(serial);
    if(actual.has(key))issues.push([serial,line,'Повтор строки '+actual.get(key)]);
    else {
      actual.set(key,line);
      if(!expected.has(key))issues.push([serial,line,'Лишний номер в файле']);
    }
  }
  for(const [key,item] of expected)if(!actual.has(key))issues.push([item.query,'—','Нет в файле. Позиции: '+item.positions.join(', ')]);
  return {expected:expected.size,actual:actual.size,issues};
}
async function verifyPrintFile(file) {
  if(!file)return;
  const output=$('verificationResult'),button=$('verifyPrint');
  button.disabled=true;
  output.textContent='Читаем лист «Для печати»…';
  try {
    if(!/\.xlsx$/i.test(file.name)||file.size>40*1024*1024)throw Error('Выберите файл Excel (.xlsx) до 40 МБ.');
    const book=await Excel.open(file);
    const index=book.sheets.findIndex(s=>s.name.trim()==='Для печати');
    if(index<0)throw Error('В этой книге нет листа «Для печати». Выберите выгрузку PalletFinder.');
    const rows=await book.rows(index);
    const selected=scopedResults();
    const queries=sourceQueries(selected);
    let keys=null;
    if(activeFilter!=='all'){
      const expanded=expandResultRows(orderedRows(selected),resultQueries?batchSummary(queries).duplicates:[]);
      keys=new Set(expanded.filter(row=>inPrintSection(row,activeFilter)).map(row=>row.key));
    }
    const result=checkPrintedSerials(queries,rows,keys);
    const title=`${file.name} · раздел «${sectionLabels[activeFilter]}». Ожидалось уникальных номеров: ${format(result.expected)}. В файле: ${format(result.actual)}.`;
    output.innerHTML=`<p>${esc(title)}</p>`+(result.issues.length?
      `<strong class="count-error">Расхождений: ${format(result.issues.length)}</strong>`+
      countTable(['Серийный номер','Строка Excel','Причина'],result.issues):
      '<strong class="accent">Серийные номера совпадают. Пропусков, лишних строк и повторов нет.</strong>');
  }catch(error){output.textContent=error.message;}
  finally{button.disabled=false;}
}

function summarySheet(summary,xml) {
  const widths=[28,14,57],header=['Сверка','Кол-во','Пояснение'];
  const rows=[header,...summary.details,['Как проверить','→','Откройте лист «Проверка». Нажмите номер в столбце E для перехода к строке печати. После правок используйте «Проверить Excel» в программе.']];
  const issueHeader=rows.length;
  if(summary.issues.length)rows.push(['Серийный номер','Палеты','Что проверить'],...summary.issues);
  const columns=widths.map((w,i)=>`<col min="${i+1}" max="${i+1}" width="${w}" customWidth="1"/>`).join('');
  const body=rows.map((values,i)=>{
    const heading=i===0||i===issueHeader;
    const cells=values.map((value,c)=>{
      const style=heading?7:c===1?(i>issueHeader?10:9):8;
      const text=typeof value==='number'?`<v>${value}</v>`:`<is><t xml:space="preserve">${xml(value)}</t></is>`;
      return `<c r="${columnName(c)}${i+1}" s="${style}" t="${typeof value==='number'?'n':'inlineStr'}">${text}</c>`;
    }).join('');
    const height=heading?26:Math.min(405,8+paperHeight(values.map(String),widths));
    return `<row r="${i+1}" ht="${height}" customHeight="1">${cells}</row>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
<sheetViews><sheetView workbookViewId="0" showGridLines="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<cols>${columns}</cols><sheetData>${body}</sheetData>
<pageMargins left="0.35" right="0.35" top="0.42" bottom="0.52" header="0.2" footer="0.24"/>
<pageSetup paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="0"/>
<headerFooter><oddFooter>&amp;LСводка · ${sectionLabels[activeFilter]}&amp;RСтр. &amp;P из &amp;N</oddFooter></headerFooter>
</worksheet>`;
}

function workbookStyles() {
  return '<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="5"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><u/><sz val="11"/><color rgb="FF145B9E"/><name val="Calibri"/></font><font><sz val="16"/><name val="Segoe UI Symbol"/></font></fonts><fills count="9"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFE6B3"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FF17364D"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFD6F0DF"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFDAD6"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFD9E8FF"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE9DDF7"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE5E5E5"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color rgb="FF888888"/></left><right style="thin"><color rgb="FF888888"/></right><top style="thin"><color rgb="FF888888"/></top><bottom style="thin"><color rgb="FF888888"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="13"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="0" fillId="2" borderId="0" xfId="0" applyFill="1"/><xf numFmtId="0" fontId="1" fillId="3" borderId="0" xfId="0" applyFill="1" applyFont="1"/><xf numFmtId="0" fontId="0" fillId="4" borderId="0" xfId="0" applyFill="1"/><xf numFmtId="0" fontId="0" fillId="5" borderId="0" xfId="0" applyFill="1"/><xf numFmtId="0" fontId="0" fillId="6" borderId="0" xfId="0" applyFill="1"/><xf numFmtId="0" fontId="0" fillId="7" borderId="0" xfId="0" applyFill="1"/><xf numFmtId="0" fontId="1" fillId="3" borderId="1" xfId="0" applyBorder="1" applyFill="1" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyFill="1" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="2" fillId="0" borderId="1" xfId="0" applyBorder="1" applyFill="1" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="2" fillId="8" borderId="1" xfId="0" applyBorder="1" applyFill="1" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="3" fillId="0" borderId="1" xfId="0" applyBorder="1" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="4" fillId="0" borderId="1" xfId="0" applyBorder="1" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
}

function paperSheet(rows,xml,report=null) {
  const widths=[21,5,13,35,25];
  const columns=widths.map((w,i)=>`<col min="${i+1}" max="${i+1}" width="${w}" customWidth="1"/>`).join('');
  const header={values:['Серийный номер','✓','Палета','Оборудование','Магазин / ремонт']};
  const body=[header,...rows].map(({values,warning},i)=>{
    const cells=values.map((v,c)=>{
      const style=!i?7:c===2?(warning?10:9):report&&c===1?12:8;
      if(report&&i&&c===1&&!v)return '<c r="B'+(i+1)+'" s="12"/>';
      return `<c r="${columnName(c)}${i+1}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
    }).join('');
    return `<row r="${i+1}" ht="${i?paperHeight(values,widths):26}" customHeight="1">${cells}</row>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
<sheetViews><sheetView workbookViewId="0" showGridLines="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<cols>${columns}</cols><sheetData>${body}</sheetData>
<printOptions horizontalCentered="1" gridLines="0"/>
<pageMargins left="0.35" right="0.35" top="${report?'0.65':'0.42'}" bottom="0.52" header="0.2" footer="0.24"/>
<pageSetup paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="0"/>
<headerFooter>${report?'<oddHeader>&amp;L&amp;B'+xml(report.title.replaceAll('&','&&').slice(0,160))+'</oddHeader>':''}<oddFooter>&amp;L${report?xml(report.summary):'Сверка оборудования · '+sectionLabels[activeFilter]}&amp;RСтр. &amp;P из &amp;N</oddFooter></headerFooter>
</worksheet>`;
}

function paperHeight(values,widths) {
  // Excel does not reliably auto-fit wrapped rows on first print.
  const lines=values.map((value,i)=>{
    const limit=Math.floor(widths[i]*.9);
    return value.split(/\r?\n/).reduce((total,line)=>{
      let used=0,count=1;
      for(const token of line.split(/\s+/).filter(Boolean)) {
        const length=token.length;
        if(used&&used+1+length>limit){count++;used=0;}
        count+=Math.max(0,Math.ceil(length/limit)-1);
        used=used?used+1+length:length%limit||limit;
      }
      return total+count;
    },0);
  });
  return Math.min(405,Math.max(32,Math.max(...lines)*14+6));
}

// XLSX export uses uncompressed ZIP and explicit inline strings: serials never become numbers or formulas.
function exportXlsx() {
  const xml=s=>String(s??'').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g,'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
  const selected=scopedResults();
  const duplicates=resultQueries?batchSummary(batchSource||resultQueries).duplicates:[];
  const outputRows=expandResultRows(orderedRows(selected),duplicates);
  const titles=incoming?.config?.titles||{};
  const summary=[['Серийник','Палет','Название оборудования','Магазин / ремонт','Сотрудник','Найдено / нет','Ячейка','Раздел','Дубль']];
  const data=[['Запрос','Палета','Товар / модель в базе','Сотрудник','Столбцы','Ячейка Excel','Результат','Номер в базе','Лист базы','Подпись палеты','Модель из ячейки','Расхождение без SN, пробелов и разделителей','Позиция расхождения','Название из списка','SAP магазина / статус','Сеть / направление','Примечание из комментария','Ячейка списка','Источник списка','Раздел','Дубль']];
  for(const [col,field] of [[0,'serial'],[13,'name'],[14,'sap'],[15,'network'],[16,'note']])data[0][col]=titles[field]||fieldTitles[field];
  for(const {result,record:r,notice,duplicate} of outputRows){
    const section=sectionLabels[resultSection(result)],marker=duplicate?'Дубль':'';
    const input=result.input,network=Reconcile.networkInfo(input).name;
    const location=[network||'Не определено',input?.sap,input?.note].filter(Boolean).join('\n');
    const status=!result.matches.length?'Не найден':result.fuzzy?'Похожий номер — проверить':result.kind==='review'?'Найден — проверить':'Найден';
    const sourceInfo=notice.replace('Дубль в базе ×','Записей в базе: ').replace('Дубль в списке ×','Строк в списке: ');
    const details=[result.reason,sourceInfo].filter(Boolean).join('\n');
    const outcome=[result.reason===status?status:`${status}: ${result.reason}`,sourceInfo].filter(Boolean).join('\n');
    summary.push([result.query,r?.pallet??(r?'Не указана':''),r?.model||input?.name||'',location,r?.owner||'',outcome,r?.cell||'',section,marker]);
    data.push([result.query,r?.pallet??'',r?.model??'',r?.owner??'',r?.pair??'',r?.cell??'',details,r?.serial??'',base.payload.sheet,r?.marker??'',r?.inherited?r.modelCell:'',r?.difference?differenceText(r.difference):'',r?.difference?r.difference.position+1:'',input?.name||'',input?.sap||'',network,input?.note||'',input?.cell||'',input?[input.file,input.sheet].filter(Boolean).join(' · '):'',section,marker]);
  }
  // Keep the entire export in the workbook. Excel can clear or change the initial filter.
  const byDuplicate=activeFilter==='duplicates';
  const accepted=byDuplicate?['Дубль']:['found','similar','review','missing']
    .filter(kind=>sectionMatches({kind,fuzzy:kind==='similar'},activeFilter)).map(kind=>sectionLabels[kind]);
  function sheet(rows,widths,networkColumn) {
    const last=rows[0].length-1,filterColumn=byDuplicate?last:last-1;
    const filtered=activeFilter!=='all';
    const selection=filtered?`<filterColumn colId="${filterColumn}"><filters>${accepted.map(label=>`<filter val="${xml(label)}"/>`).join('')}</filters></filterColumn>`:'';
    const cols=widths.map((width,c)=>`<col min="${c+1}" max="${c+1}" width="${width}" customWidth="1"/>`).join('');
    const body=rows.map((row,i)=>{
      const result=outputRows[i-1]?.result;
      const hidden=i&&filtered&&!accepted.includes(row[filterColumn]);
      const normal=result?.fuzzy?1:0;
      const networkStyle=({'Перекрёсток':3,'Пятёрочка':4,'Ремонт':5,'Чижик':6}[Reconcile.networkInfo(result?.input).name]||normal);
      const cells=row.map((v,c)=>{
        const style=!i?2:c===last&&v==='Дубль'?1:c===networkColumn?networkStyle:normal;
        return `<c r="${columnName(c)}${i+1}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
      }).join('');
      return `<row r="${i+1}"${hidden?' hidden="1"':''}>${cells}</row>`;
    }).join('');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${filtered?'<sheetPr filterMode="1"/>':''}<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${cols}</cols><sheetData>${body}</sheetData><autoFilter ref="A1:${columnName(last)}${rows.length}">${selection}</autoFilter></worksheet>`;
  }
  const styles=workbookStyles();
  const files={
    '[Content_Types].xml':'<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    '_rels/.rels':'<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml':'<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Результаты поиска" sheetId="1" r:id="rId1"/><sheet name="Подробности" sheetId="2" r:id="rId3"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':'<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml':sheet(summary,[28,12,48,76,25,48,18,19,16],3),
    'xl/worksheets/sheet2.xml':sheet(data,[28,12,48,25,18,18,48,28,25,20,20,76,22,48,28,28,65,20,35,19,16],15),
    'xl/styles.xml':styles.replace(/<xf ([^>]+)\/>/g,'<xf $1 applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>')
  };
  files['[Content_Types].xml']=files['[Content_Types].xml'].replace('</Types>','<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>');
  files['xl/_rels/workbook.xml.rels']=files['xl/_rels/workbook.xml.rels'].replace('</Relationships>','<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>');
  files['[Content_Types].xml']=files['[Content_Types].xml'].replace('</Types>','<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>');
  if(duplicates.length) {
    const checked=new Map(selected.map(r=>[normalize(r.query),r]));
    const rows=[['№ позиции','Серийный номер','Первое вхождение, №','Номер в первом вхождении','Результат'],...duplicates.map(d=>[d.position,d.query,d.firstPosition,d.firstQuery,checked.get(normalize(d.query))?.reason||''])];
    files['xl/worksheets/sheet3.xml']=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${[16,30,24,30,55].map((w,c)=>`<col min="${c+1}" max="${c+1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${rows.map((row,i)=>`<row r="${i+1}">${row.map((v,c)=>`<c r="${columnName(c)}${i+1}" s="${i===0?2:0}" t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`).join('')}</row>`).join('')}</sheetData><autoFilter ref="A1:E${rows.length}"/></worksheet>`;
    files['xl/workbook.xml']=files['xl/workbook.xml'].replace('</sheets>','<sheet name="Повторы списка" sheetId="3" r:id="rId4"/></sheets>');
    files['xl/_rels/workbook.xml.rels']=files['xl/_rels/workbook.xml.rels'].replace('</Relationships>','<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/></Relationships>');
    files['[Content_Types].xml']=files['[Content_Types].xml'].replace('</Types>','<Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>');
  }
  const checklist=paperRows(outputRows,activeFilter);
  const localIndex=duplicates.length?3:2;
  files['xl/worksheets/sheet4.xml']=paperSheet(checklist,xml);
  files['xl/workbook.xml']=files['xl/workbook.xml'].replace('</sheets>',`<sheet name="Для печати" sheetId="4" r:id="rId5"/></sheets><definedNames>
    <definedName name="_xlnm.Print_Titles" localSheetId="${localIndex}">'Для печати'!$1:$1</definedName>
    <definedName name="_xlnm.Print_Area" localSheetId="${localIndex}">'Для печати'!$A$1:$E$${checklist.length+1}</definedName>
  </definedNames>`);
  files['xl/_rels/workbook.xml.rels']=files['xl/_rels/workbook.xml.rels'].replace('</Relationships>','<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet4.xml"/></Relationships>');
  files['[Content_Types].xml']=files['[Content_Types].xml'].replace('</Types>','<Override PartName="/xl/worksheets/sheet4.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>');
  const queries=sourceQueries(selected);
  const reconciliation=reconciliationSummary(queries,outputRows,activeFilter,checklist);
  files['xl/worksheets/sheet5.xml']=summarySheet(reconciliation,xml);
  files['xl/workbook.xml']=files['xl/workbook.xml'].replace('</sheets>','<sheet name="Сводка" sheetId="5" r:id="rId6"/></sheets>');
  files['xl/_rels/workbook.xml.rels']=files['xl/_rels/workbook.xml.rels'].replace('</Relationships>','<Relationship Id="rId6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet5.xml"/></Relationships>');
  files['[Content_Types].xml']=files['[Content_Types].xml'].replace('</Types>','<Override PartName="/xl/worksheets/sheet5.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>');
  files['xl/worksheets/sheet6.xml']=auditSheet(auditPositions(queries,outputRows,activeFilter,checklist),xml);
  files['xl/workbook.xml']=files['xl/workbook.xml'].replace('</sheets>','<sheet name="Проверка" sheetId="6" r:id="rId7"/></sheets>');
  files['xl/_rels/workbook.xml.rels']=files['xl/_rels/workbook.xml.rels'].replace('</Relationships>','<Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet6.xml"/></Relationships>');
  files['[Content_Types].xml']=files['[Content_Types].xml'].replace('</Types>','<Override PartName="/xl/worksheets/sheet6.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>');
  const blob=zipStored(files);
  download(blob,`Палеты — результаты ${new Date().toLocaleDateString('ru-RU')}.xlsx`);
  toast(`Лист «Для печати» · ${sectionLabels[activeFilter]} · строк: ${format(checklist.length)}. Подсчёт — на листе «Сводка».`);
}
function zipStored(files) {
  const enc=new TextEncoder(), chunks=[], central=[];let offset=0;
  const crc32=bytes=>{let crc=0xffffffff;for(const byte of bytes){crc^=byte;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0;};
  for(const [name,text] of Object.entries(files)) {
    const n=enc.encode(name),data=enc.encode(text),crc=crc32(data),local=new Uint8Array(30+n.length),v=new DataView(local.buffer);
    v.setUint32(0,0x04034b50,true);v.setUint16(4,20,true);v.setUint16(6,0x800,true);v.setUint16(12,33,true);v.setUint32(14,crc,true);v.setUint32(18,data.length,true);v.setUint32(22,data.length,true);v.setUint16(26,n.length,true);local.set(n,30);
    const c=new Uint8Array(46+n.length),cv=new DataView(c.buffer);cv.setUint32(0,0x02014b50,true);cv.setUint16(4,20,true);cv.setUint16(6,20,true);cv.setUint16(8,0x800,true);cv.setUint16(14,33,true);cv.setUint32(16,crc,true);cv.setUint32(20,data.length,true);cv.setUint32(24,data.length,true);cv.setUint16(28,n.length,true);cv.setUint32(42,offset,true);c.set(n,46);central.push(c);chunks.push(local,data);offset+=local.length+data.length;
  }
  const end=new Uint8Array(22),ev=new DataView(end.buffer);ev.setUint32(0,0x06054b50,true);ev.setUint16(8,central.length,true);ev.setUint16(10,central.length,true);ev.setUint32(12,central.reduce((n,c)=>n+c.length,0),true);ev.setUint32(16,offset,true);
  return new Blob([...chunks,...central,end],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
}
function download(blob,name) {const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);}

$('scanForm').addEventListener('submit',e=>{e.preventDefault();const query=$('scanInput').value.trim();$('scanInput').value='';search(query?[query]:[]);$('scanInput').focus();});
function switchTab(batch) {
  $('singlePanel').hidden=batch;$('batchPanel').hidden=!batch;
  for(const [id,selected] of [['singleTab',!batch],['batchTab',batch]]) {$(id).classList.toggle('active',selected);$(id).setAttribute('aria-selected',selected);$(id).tabIndex=selected?0:-1;}
  $(batch?'batchInput':'scanInput').focus();
}
$('singleTab').onclick=()=>switchTab(false);$('batchTab').onclick=()=>switchTab(true);
document.querySelector('.tabs').addEventListener('keydown',e=>{if(['ArrowLeft','ArrowRight','Home','End'].includes(e.key)){e.preventDefault();const batch=e.key==='Home'?false:e.key==='End'?true:$('batchPanel').hidden;switchTab(batch);$(batch?'batchTab':'singleTab').focus();}});
$('batchInput').addEventListener('input',()=>{updateBatchCount();scheduleDraft();});
$('batchSearch').onclick=()=>{const queries=batchQueries();if(!queries.length&&incoming?.entries.length)runIncoming();else search(queries,true);};
$('baseBtn').onclick=()=>$('baseFile').click();$('serialFileBtn').onclick=()=>$('serialFile').click();$('manualFileBtn').onclick=()=>$('serialFile').click();
$('baseFile').onchange=async e=>{await importFile(e.target.files[0],'base');e.target.value='';};
$('serialFile').onchange=async e=>{await importFile(e.target.files[0],'serials');e.target.value='';};
$('sheetSelect').onchange=()=>updatePreview(true);
for(const id of [...importFields.map(([,id])=>id),...Object.keys(fieldTitles).map(field=>'title_'+field),'skipHeader'])$(id).onchange=()=>updatePreview(false);
$('confirmImport').onclick=()=>{
  if(!importing||$('confirmImport').disabled)return;
  if(importing.mode==='base'){setBase(importing.parsed);toast('База палет обновлена');}
  else {const entries=selectedIncomingEntries(),config=currentImportConfig(),sheet=importing.book?importing.book.sheets[Number($('sheetSelect').value)].name:'Текстовый файл';setIncomingSource({name:importing.name,sheet,entries,config,online:importing.online?{...importing.online,sheet,config}:null});toast('Список загружен. Нажмите «Сверить серийники и магазины».');}
  $('importDialog').close();
};
document.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>b.closest('dialog').close());
$('importDialog').addEventListener('close',()=>{importing=null;previewRevision++;});
$('helpBtn').onclick=()=>$('helpDialog').showModal();$('sourceBtn').onclick=showSource;
$('restoreBtn').textContent=SEED.empty?'Сбросить базу':'Исходная база';
$('restoreBtn').onclick=()=>{if(confirm(SEED.empty?'Сбросить подключённую базу и результаты? После этого можно подключить другую таблицу.':'Вернуть исходную базу? Результаты поиска будут очищены.')){setBase(initialBase(SEED));$('sourceDialog').close();toast(SEED.empty?'База сброшена. Подключите Excel или Google Таблицу.':'Исходная база восстановлена.');}};
$('clearBtn').onclick=()=>{if(confirm('Очистить весь журнал результатов поиска? База палет сохранится.')){results=[];resultQueries=null;lastQuery='';page=0;renderTable();persist('Очистка результатов');$('resultCard').innerHTML='<div class="result-empty"><div class="target-icon">'+icon('scan')+'</div><h2>Готово к следующему поиску</h2><p>Отсканируйте товар или загрузите список серийников.</p></div>';}};
$('showAllResults').onclick=()=>{resultQueries=null;resetResultFilters();renderWorkspace(workspaceState(),'Весь журнал поиска');persist('Весь журнал поиска');};
$('exportBtn').onclick=exportXlsx;
$('verifyPrint').onclick=()=>$('verifyFile').click();
$('verifyFile').onchange=e=>{const file=e.target.files[0];e.target.value='';void verifyPrintFile(file);};
for(const source of ['base','incoming'])$(source+'Duplicates').onclick=()=>showDuplicates(source);
$('duplicateSearch').oninput=filterDuplicates;
$('duplicatePrev').onclick=()=>showDuplicatePage(duplicateView.page-1);
$('duplicateNext').onclick=()=>showDuplicatePage(duplicateView.page+1);
$('duplicateDialog').onclose=()=>{
  if(!$('duplicateDialog').open){duplicateView=null;$('duplicateRows').innerHTML='';}
};
$('theme').onclick=()=>{const light=document.documentElement.dataset.theme!=='light';document.documentElement.dataset.theme=light?'light':'dark';try{localStorage.setItem('pallet-theme',light?'light':'dark');}catch{}};
document.querySelectorAll('.filter').forEach(b=>b.onclick=()=>{activeFilter=b.dataset.filter;renderTable();});
$('resultsBody').addEventListener('click',event=>{
  const button=event.target.closest('button');
  if(!button)return;
  if(button.hasAttribute('data-compare'))return toggleComparison(button);
  const panel=button.closest('.compare-row');
  if(!panel)return;
  const toggle=panel.previousElementSibling.querySelector('[data-compare]');
  if(button.hasAttribute('data-collapse')){
    toggleComparison(toggle);
    toggle.focus();
  }else if(button.hasAttribute('data-more')){
    const row=tableRows[Number(toggle.dataset.compare)];
    const offset=Number(button.dataset.more);
    button.insertAdjacentHTML('beforebegin',comparisonContent(row,offset));
    button.remove();
    const next=panel.querySelectorAll('.compare-pair')[offset];
    next.tabIndex=-1;
    next.focus({preventScroll:true});
  }
});
$('resultSearch').addEventListener('input',()=>{page=0;renderTable();});$('prevPage').onclick=()=>goTablePage(-1);$('nextPage').onclick=()=>goTablePage(1);
document.querySelector('.table-wrap').addEventListener('scroll',()=>{if(!tableScrollFrame)tableScrollFrame=requestAnimationFrame(()=>{tableScrollFrame=0;trackTableScroll();});},{passive:true});
function setResultSort(order) {resultSort=order;page=0;renderTable();persist();}
$('sortSelect').onchange=()=>setResultSort($('sortSelect').value);
$('palletSortBtn').onclick=()=>setResultSort(resultSort==='asc'?'desc':'asc');
$('step1Btn').onclick=() => showWorkflowStep(1);$('step2Btn').onclick=() => showWorkflowStep(2);$('stepNext').onclick=() => showWorkflowStep(2);$('changeBaseBtn').onclick=() => showWorkflowStep(1);
$('checkIncomingBtn').onclick=runIncoming;
$('clearFilesBtn').onclick=()=>void clearWorkspaceFiles();
$('clearIncomingBtn').onclick=()=>void clearIncomingList();
function scheduleDraft(){if(booting)return;clearTimeout(draftTimer);draftTimer=setTimeout(()=>persist('Черновик'),350);}
$('scanInput').addEventListener('input',scheduleDraft);
for(const id of ['step1Btn','step2Btn','stepNext','changeBaseBtn','singleTab','batchTab','theme'])$(id).addEventListener('click',scheduleDraft);
$('resultSearch').addEventListener('input',scheduleDraft);
document.querySelectorAll('.filter').forEach(button=>button.addEventListener('click',scheduleDraft));
addEventListener('pagehide',()=>{if(!booting){const state=workspaceState();try{localStorage.setItem(STORAGE_KEY,JSON.stringify(state));}catch{}LocalState.closing({savedAt:state.savedAt,manualText:state.manualText,scanText:state.scanText,ui:state.ui});}});
document.querySelector('main').inert=true;
window.AppReady=(async()=>{
  let selected=restore(),native=false,migrate=false;
  try{
    const stored=await LocalState.load();native=true;
    if(stored.state&&(!selected?.savedAt||String(stored.state.savedAt||'')>=selected.savedAt)){applyWorkspace(stored.state);selected=stored.state;}
    else migrate=!!selected;
  }catch{}
  booting=false;document.querySelector('main').inert=false;renderWorkspace(selected);
  $('saveState').textContent=selected?(native?'Сохранено на компьютере':'Сохранено в браузере'):'Нет сохранённой работы';
  if(migrate)persist('Перенос сохранённой работы');
  initWorkspaceHistory();
})();

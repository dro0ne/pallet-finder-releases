const test=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');

function app(bindEvents=false){
  const elements=new Map();
  const element=id=>{
    if(!elements.has(id))elements.set(id,{value:'',textContent:'',innerHTML:'',hidden:false,dataset:{},addEventListener(){},classList:{toggle(){}},setAttribute(){},removeAttribute(){},querySelectorAll:()=>[],focus(){},scrollIntoView(){},insertAdjacentHTML(_,html){this.innerHTML+=html;}});
    return elements.get(id);
  };
  const template=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const filters=Array.from(template.matchAll(/data-filter="(\w+)"/g),([,kind])=>{
    const button=element('filter-'+kind);button.dataset.filter=kind;return button;
  });
  const scope={SEED:{empty:true},Intl,TextEncoder,Blob,setTimeout:()=>0,clearTimeout(){},matchMedia:()=>({matches:true}),window:{},addEventListener(){},document:{getElementById:element,querySelector:element,querySelectorAll:selector=>selector==='.filter'?filters:[],documentElement:{dataset:{theme:'dark'}}}};
  vm.createContext(scope);
  for(const name of ['matching.js','reconcile.js','app.js']){
    let code=fs.readFileSync(path.join(__dirname,'..',name),'utf8');
    if(name==='app.js'&&bindEvents)code=code.slice(0,code.indexOf("document.querySelector('main').inert=true;"));
    else if(name==='app.js')code=code.slice(0,code.indexOf("$('scanForm').addEventListener"))+code.slice(code.indexOf('function switchTab('),code.indexOf("$('singleTab').onclick"));
    vm.runInContext(code,scope);
  }
  vm.runInContext(fs.readFileSync(path.join(__dirname,'..','team.js'),'utf8'),scope);
  const run=code=>vm.runInContext(code,scope);
  run(`base=parseBase({name:'Demo',sheet:'Base',rows:{1:{0:'Model',1:'SN'},2:{0:'Scanner',1:'DEMO-SN-001'},3:{0:'Keyboard',1:'DEMO-SN-002'},4:{0:'ПАЛЕТ 2 ⬆'},5:{0:'Scanner',1:'DEMO-SN-001'},6:{0:'ПАЛЕТ 8 ⬆'}}});
    setIncomingSource({name:'Stores',sheet:'Stores',entries:[{query:'DEMO-SN-001',sap:'11CT0001',note:'Store A'},{query:'DEMO-SN-001',sap:'13CT0001',note:'Store B'},{query:'DEMO-SN-002',sap:'X0URSM2M',note:'Repair'}]});runIncoming();`);
  return {run,element};
}

async function workbookFiles(blob){
  const bytes=Buffer.from(await blob.arrayBuffer()),files={};
  for(let offset=0;bytes.readUInt32LE(offset)===0x04034b50;){
    assert.equal(bytes.readUInt16LE(offset+8),0);
    const size=bytes.readUInt32LE(offset+18),nameLength=bytes.readUInt16LE(offset+26),extraLength=bytes.readUInt16LE(offset+28);
    const start=offset+30+nameLength+extraLength;
    files[bytes.toString('utf8',offset+30,offset+30+nameLength)]=bytes.toString('utf8',start,start+size);
    offset=start+size;
  }
  return files;
}
function sheetRows(xml){
  const decode=s=>s.replace(/&(amp|lt|gt|quot|apos);/g,(_,name)=>({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"}[name]));
  return [...xml.matchAll(/<row\b[^>]*>(.*?)<\/row>/gs)].map(row=>[...row[1].matchAll(/<t\b[^>]*>(.*?)<\/t>/gs)].map(cell=>decode(cell[1])));
}

test('244 input positions account for 237 unique numbers and all seven repeats in a separate Excel sheet',async()=>{
  const {run,element}=app();
  run(`globalThis.source=Array.from({length:237},(_,i)=>'TEST-SN-'+String(i+1).padStart(6,'0'));source.push(...[0,0,1,1,2,3,4].map(i=>source[i]));$('batchInput').value=source.join('\\n');updateBatchCount();search(source,true);`);
  assert.match(element('batchCount').textContent,/Позиций: 244 · уникальных: 237 · повторных: 7/);
  assert.equal(run('resultQueries.length'),237);assert.equal(run('batchSource.length'),244);
  assert.match(element('resultCard').innerHTML,/Уникальных номеров: <b>237<\/b> · Повторных позиций: <b>7<\/b> · Пропущено: <b>0<\/b>/);
  assert.equal(run('batchSummary(batchSource).duplicates.map(d=>d.position).join(",")'),'238,239,240,241,242,243,244');
  assert.equal(run('batchSummary(batchSource).duplicates.map(d=>d.firstPosition).join(",")'),'1,1,2,2,3,4,5');
  run(`download=blob=>globalThis.exported=blob;exportXlsx();`);
  const files=await workbookFiles(run('exported')),rows=sheetRows(files['xl/worksheets/sheet3.xml']);
  assert.equal(rows.length,8);assert.deepEqual(rows.slice(1).map(r=>r[0]),['238','239','240','241','242','243','244']);
  assert.match(files['xl/workbook.xml'],/name="Повторы списка"/);
  for(const name of ['sheet1.xml','sheet2.xml']){
    const lines=sheetRows(files['xl/worksheets/'+name]).slice(1);
    assert.equal(lines.length,244);
    assert.equal(lines.filter(r=>r.at(-1)==='Дубль').length,7);
    assert.equal(new Set(lines.filter(r=>!r.at(-1)).map(r=>r[0])).size,237);
  }
});

test('repeat report survives draft editing and snapshots and migrates a matching old saved list',()=>{
  const {run,element}=app();
  run(`$('batchInput').value='DEMO-SN-001\\nDEMO-SN-001\\nDEMO-SN-002';search(batchQueries(),true);const old=workspaceState();delete old.ui.batchSource;applyWorkspace(old);renderWorkspace(old);`);
  assert.equal(run('batchSource.length'),3);
  run(`$('batchInput').value='UNRELATED-DRAFT';const savedReport=workspaceState();batchSource=null;applyWorkspace(savedReport);renderWorkspace(savedReport);`);
  assert.equal(run('batchSource.length'),3);assert.equal(element('batchInput').value,'UNRELATED-DRAFT');
  assert.match(element('resultCard').innerHTML,/Повторных позиций: <b>1<\/b>/);
  run(`setIncomingSource({name:'Next',sheet:'Sheet',entries:[{query:'DEMO-SN-002'}]});`);
  assert.equal(run('batchSource'),null);
});

test('normalized repeats and invalid serial placeholders remain visible and escaped in the repeat report',()=>{
  const {run,element}=app();
  run(`search(['DEMO-SN-001','sn: demo-sn-001','NA','NA','<img src=x>','<img src=x>'],true);`);
  assert.equal(run('batchSummary(batchSource).duplicates.length'),3);
  assert.equal(run('scopedResults().length'),3);
  assert.match(element('resultCard').innerHTML,/Вместо серийного номера/);
  assert.doesNotMatch(element('resultCard').innerHTML,/<img src=x>/);
  assert.match(element('resultCard').innerHTML,/&lt;img src=x&gt;/);
});

test('loading an MVZ list immediately summarizes store networks before reconciliation',()=>{
  const {run,element}=app();
  run(`const rows={1:{0:'Наименование',1:'ИН',2:'СН',3:'МВЗ / статус',4:'Комментарий'},2:{0:'Scanner',2:'DEMO-SN-001',3:'13CTX379'},3:{0:'Terminal',2:'DEMO-SN-002',3:'X0URSM2M'},4:{0:'Other',2:'MISSING-001',3:'ПРОД'}};
    const detected=Reconcile.guess(rows);const config=Reconcile.config(rows,detected.columns,detected.skipHeader,detected.headerRow);
    setIncomingSource({name:'Demo.xlsx',sheet:'Sheet1',config,entries:Reconcile.parse(rows,config)});`);
  assert.match(element('incomingInfo').textContent,/Пятёрочка — 1/);
  assert.match(element('incomingInfo').textContent,/Ремонт — 1/);
  assert.match(element('incomingInfo').textContent,/Не определено — 1/);
  assert.equal(run('incoming.checked'),false);
  run('runIncoming()');assert.match(element('resultsBody').innerHTML,/network-tag five/);
});

test('batch table excludes old results and retains every real store and pallet',()=>{
  const {run,element}=app();
  run(`search(['UNRELATED-NUMBER']);activeFilter='missing';$('resultSearch').value='old filter';search(['sn: demo-sn-001','DEMO-SN-001','UNKNOWN-REQUEST'],true);`);
  assert.equal(element('allCount').textContent,'2');
  assert.equal(element('reviewCount').textContent,'1');
  assert.equal(element('missingCount').textContent,'1');
  assert.equal(run('tableRows.length'),2);
  assert.equal(run("tableRows.find(r=>r.record).repeats.length"),4);
  assert.match(element('resultsBody').innerHTML,/Дубли \(4\)/);
  assert.equal(run('results.length'),5);
  assert.equal(run("tableRows.some(r=>r.result.query==='DEMO-SN-002'||r.result.query==='UNRELATED-NUMBER')"),false);
  assert.equal(run("tableRows.flatMap(r=>[r,...r.repeats]).filter(r=>r.record&&!r.notice.includes('ручном списке')).map(r=>r.result.input.note+':'+r.record.pallet).sort().join('|')"),'Store A:2|Store A:8|Store B:2|Store B:8');
  assert.equal(run("activeFilter==='all'&&$('resultSearch').value===''&&!$('showAllResults').hidden"),true);
  assert.match(element('resultCard').innerHTML,/Уникальных номеров: <b>2<\/b>/);
  run(`search(['DEMO-SN-002'],true);`);
  assert.equal(element('allCount').textContent,'1');
  assert.equal(run('tableRows.length'),1);
  assert.equal(run('tableRows[0].result.query'),'DEMO-SN-002');
});

test('scope survives snapshots and refresh while explicit full reconciliation and scans switch back',()=>{
  const {run,element}=app();
  run(`search(['DEMO-SN-002'],true);const saved=workspaceState();resultQueries=null;applyWorkspace(saved);renderWorkspace(saved);`);
  assert.equal(element('allCount').textContent,'1');
  assert.match(element('resultCard').innerHTML,/Уникальных номеров: <b>1<\/b>/);
  run(`incoming.entries[2].note='Changed note';runIncoming({silent:true});`);
  assert.equal(run('tableRows.length'),1);
  assert.equal(run('tableRows[0].result.input.note'),'Changed note');
  assert.match(element('resultCard').innerHTML,/ПОИСК ПО СПИСКУ/);
  run('runIncoming()');
  assert.equal(element('allCount').textContent,'3');
  assert.equal(run('resultQueries'),null);
  run(`search(['DEMO-SN-002'],true);search(['DEMO-SN-001']);`);
  assert.equal(run('resultQueries'),null);
  assert.equal(element('allCount').textContent,'3');
  run(`const legacy=workspaceState();delete legacy.ui.resultQueries;applyWorkspace(legacy);`);
  assert.equal(run('resultQueries'),null);
});

test('Excel exports only requested serials with full comments and pallet matches',async()=>{
  const {run}=app();
  run(`search(['DEMO-SN-001','NO-SUCH-SERIAL'],true);download=blob=>globalThis.exported=blob;exportXlsx();`);
  const files=await workbookFiles(run('exported'));
  const xml=files['xl/worksheets/sheet2.xml'];
  assert.equal(xml.includes('DEMO-SN-002'),false);
  assert.equal((xml.match(/Store A/g)||[]).length,2);
  assert.equal((xml.match(/Store B/g)||[]).length,2);
  assert.equal((xml.match(/NO-SUCH-SERIAL/g)||[]).length,1);
});

test('main Excel sheet leads with equipment and store, preserving every pallet and store row',async()=>{
  const {run}=app();
  run(`search(['DEMO-SN-001','DEMO-SN-002','NO-SUCH-SERIAL'],true);download=blob=>globalThis.exported=blob;exportXlsx();`);
  const files=await workbookFiles(run('exported')),rows=sheetRows(files['xl/worksheets/sheet1.xml']);
  assert.deepEqual(rows[0],['Серийник','Палет','Название оборудования','Магазин / ремонт','Сотрудник','Найдено / нет','Ячейка','Раздел','Дубль']);
  assert.equal(rows.length,7);
  assert.deepEqual(rows.filter(r=>r[0]==='DEMO-SN-001').map(r=>[r[1],r[2],r[3],r[4],r[6]]),[
    ['2','Scanner','Перекрёсток\n11CT0001\nStore A','A:B','B2'],
    ['8','Scanner','Перекрёсток\n11CT0001\nStore A','A:B','B5'],
    ['2','Scanner','Пятёрочка\n13CT0001\nStore B','A:B','B2'],
    ['8','Scanner','Пятёрочка\n13CT0001\nStore B','A:B','B5']
  ]);
  const repair=rows.find(r=>r[0]==='DEMO-SN-002'),missing=rows.find(r=>r[0]==='NO-SUCH-SERIAL');
  assert.equal(repair[3],'Ремонт\nX0URSM2M\nRepair');assert.equal(repair[5],'Найден');
  assert.equal(missing[3],'Не определено');assert.match(missing[5],/^Не найден/);
  assert.equal(missing[1],'');assert.equal(missing[6],'');
  assert.match(files['xl/workbook.xml'],/name="Подробности"/);
  assert.match(files['xl/worksheets/sheet1.xml'],/<autoFilter ref="A1:I7"/);
  assert.match(files['xl/worksheets/sheet2.xml'],/<autoFilter ref="A1:U7"/);
  assert.match(files['xl/styles.xml'],/wrapText="1"/);
});

test('restored results and both Excel sheets distinguish green 11CT from red 13CT',async()=>{
  const {run,element}=app();
  run(`setIncomingSource({name:'Stores',sheet:'Stores',entries:[
      {query:'DEMO-SN-001',sap:'13CTX379',network:'Перекрёсток'},
      {query:'DEMO-SN-001',sap:'11CT0001'},
      {query:'DEMO-SN-002',sap:'13СТ3828'}]});
    runIncoming();const saved=workspaceState();applyWorkspace(saved);renderWorkspace(saved);
    download=blob=>globalThis.exported=blob;exportXlsx();`);
  assert.match(element('incomingInfo').textContent,/Перекрёсток — 1/);
  assert.match(element('incomingInfo').textContent,/Пятёрочка — 2/);
  assert.match(element('resultsBody').innerHTML,/network-tag perek"[^>]*>Перекрёсток/);
  assert.match(element('resultsBody').innerHTML,/network-tag five"[^>]*>Пятёрочка/);
  const files=await workbookFiles(run('exported'));
  for(const [name,column,letter] of [['sheet1.xml',3,'D'],['sheet2.xml',15,'P']]) {
    const xml=files[`xl/worksheets/${name}`],rows=sheetRows(xml);
    assert.equal(rows.length,6);
    rows.slice(1).forEach((row,i)=>{
      const sap=column===3?row[column].split('\n')[1]:row[14];
      assert.match(sap,/^(11CT0001|13CTX379|13СТ3828)$/);
      const is11=sap.startsWith('11');
      assert.equal(row[column].split('\n')[0],is11?'Перекрёсток':'Пятёрочка');
      assert.ok(xml.includes(`<c r="${letter}${i+2}" s="${is11?3:4}"`));
    });
  }
});

test('Excel preserves text serials, full location notes and missing equipment names from the list',async()=>{
  const {run}=app();
  run(`base=parseBase({name:'Base',sheet:'Base',rows:{1:{0:'Employee'},2:{0:'Model',1:'SN'},3:{0:'Terminal',1:'001234567890123456789'},4:{0:'ПАЛЕТ 12 ⬆'}}});
    setIncomingSource({name:'Stores',sheet:'Stores',config:{titles:{sap:'Где числится/статус',note:'Комментарий склада'}},entries:[{query:'001234567890123456789',sap:'СПИС',note:'  Магазин & склад <1>\\nВход 2  '},{query:'=MISSING-12345',name:'Scanner from list',sap:'ПРОД'}]});
    runIncoming();download=blob=>globalThis.exported=blob;exportXlsx();`);
  const files=await workbookFiles(run('exported')),rows=sheetRows(files['xl/worksheets/sheet1.xml']);
  const found=rows.find(r=>r[0]==='001234567890123456789'),missing=rows.find(r=>r[0]==='=MISSING-12345');
  assert.equal(found[3],'Не определено\nСПИС\n  Магазин & склад <1>\nВход 2  ');
  assert.equal(found[4],'Employee');assert.equal(found[6],'B3');
  assert.equal(missing[2],'Scanner from list');assert.equal(missing[3],'Не определено\nПРОД');
  assert.match(missing[5],/^Не найден/);
  assert.equal(sheetRows(files['xl/worksheets/sheet2.xml'])[0][14],'Где числится/статус');
  assert.equal(sheetRows(files['xl/worksheets/sheet2.xml'])[0][16],'Комментарий склада');
  assert.doesNotMatch(files['xl/worksheets/sheet1.xml'],/<f[ >]/);
  assert.match(files['xl/worksheets/sheet1.xml'],/t="inlineStr"/);
});

test('zero-prefixed serials are review suggestions in batch, table and Excel',async()=>{
  const {run,element}=app();
  run(`search(['SN: 00DEMO-SN-001'],true);`);
  assert.equal(element('allCount').textContent,'1');
  assert.equal(element('nearCount').textContent,'1');
  assert.equal(element('reviewCount').textContent,'1');
  assert.equal(run('tableRows.length'),1);
  assert.equal(run("tableRows[0].repeats.length"),1);
  assert.match(run('comparisonContent(tableRows[0])'),/Палета 2.*Палета 8/s);
  assert.equal(run("scopedResults()[0].kind==='review'&&scopedResults()[0].leadingZeros"),true);
  assert.match(element('resultsBody').innerHTML,/<mark class="diff-char">00<\/mark>/);
  assert.match(element('resultsBody').innerHTML,/начальных нулях/);
  run(`download=blob=>globalThis.exported=blob;exportXlsx();`);
  const files=await workbookFiles(run('exported')),xml=files['xl/worksheets/sheet2.xml'];
  assert.match(xml,/В начале запроса больше нулей на 2/);
  assert.match(xml,/SN: 00DEMO-SN-001/);
  assert.equal(xml.includes('DEMO-SN-002'),false);
  const summary=sheetRows(files['xl/worksheets/sheet1.xml']);
  assert.match(summary[1][5],/^Похожий номер — проверить/);
  assert.match(files['xl/worksheets/sheet1.xml'],/r="A2" s="1"/);
});

test('exact serials with real leading zeros win and fallback works when zeros are in the base',()=>{
  const {run}=app();
  run(`base=parseBase({name:'Demo',sheet:'Base',rows:{1:{0:'Model',1:'SN'},2:{0:'Original',1:'ABC12345'},3:{0:'Padded',1:'00ABC12345'},4:{0:'ПАЛЕТ 3 ⬆'}}});`);
  assert.equal(run("lookup('00ABC12345').kind"),'found');
  assert.equal(run("lookup('00ABC12345').matches[0].serial"),'00ABC12345');
  assert.equal(run("lookup('ABC12345').kind"),'found');
  assert.equal(run("lookup('SN: 00ABC-12345').relaxed"),true);
  assert.equal(run("lookup('SN: 00ABC-12345').fuzzy"),false);
  run(`base=parseBase({name:'Demo',sheet:'Base',rows:{1:{0:'Model',1:'SN'},2:{0:'Padded',1:'00ABC12345'},3:{0:'ПАЛЕТ 3 ⬆'}}});search(['ABC12345']);`);
  assert.equal(run("lookup('ABC12345').kind"),'review');
  assert.equal(run("lookup('ABC12345').matches[0].difference.storedLength"),2);
  assert.equal(run("lookup('ABC12346').kind"),'missing');
});

test('Excel flags all additional rows and prefers the exact match even after the leading-zero suggestion',async()=>{
  const {run,element}=app();
  run(`base=parseBase({name:'Demo',sheet:'Base',rows:{
      1:{2:'Employee'},2:{2:'Model',3:'SN'},7:{2:'Printer',3:'123456789012'},8:{3:'123456789012'},10:{2:'ПАЛЕТА 11'}}});
    setIncomingSource({name:'Demo',sheet:'Stores',entries:[
      {query:'123456789012',name:'Register',cell:'C11',sap:'11CT0001'},
      {query:'00123456789012',name:'Printer',cell:'C12',sap:'11CT0001'}]});
    runIncoming();download=blob=>globalThis.exported=blob;exportXlsx();`);
  assert.equal(run('tableRows.length'),1);
  assert.equal(run('tableRows[0].repeats.length'),3);
  assert.match(element('resultsBody').innerHTML,/Дубль в базе ×2/);
  assert.match(run('comparisonContent(tableRows[0])'),/Возможный дубль номера 123456789012/);
  assert.equal(run("base.records.map(r=>r.cell).join(',')"),'D7,D8');
  assert.equal(run('results[0].matches.length'),2);
  const files=await workbookFiles(run('exported'));
  for(const [sheet,cell,status] of [[1,6,5],[2,5,6]]) {
    const rows=sheetRows(files['xl/worksheets/sheet'+sheet+'.xml']).slice(1);
    assert.equal(rows.length,4);
    assert.equal(rows[0][0],'00123456789012');
    assert.equal(rows.filter(row=>row.at(-1)==='Дубль').length,3);
    const kept=rows.filter(row=>!row.at(-1));
    assert.deepEqual(kept.map(r=>r[0]),['123456789012']);
    const exact=kept[0],near=rows.find(row=>row[0]==='00123456789012');
    assert.deepEqual(rows.map(row=>row[cell]),['D7','D8','D7','D8']);
    assert.match(exact[status],/Записей в базе: 2/);
    assert.doesNotMatch(exact[status],/Возможный дубль|Вариант/);
    assert.match(near[status],/начальных нулях/);
    assert.match(near[status],/Возможный дубль номера 123456789012/);
    if(sheet===2){assert.equal(rows.find(r=>r[cell]==='D8')[10],'C7');assert.equal(exact[17],'C11');assert.equal(near[17],'C12');}
  }
  run("search(['00123456789012'],true);exportXlsx()");
  assert.doesNotMatch((await workbookFiles(run('exported')))['xl/worksheets/sheet1.xml'],/Возможный дубль/);
});

test('repeated inputs and base cells are counted independently in the journal and batch export',async()=>{
  const {run}=app();
  run(`base=parseBase({name:'Demo',sheet:'Base',rows:{
      1:{0:'Model',1:'SN'},2:{0:'Printer',1:'DEMO-SN-001'},3:{0:'Printer',1:'DEMO-SN-001'},4:{0:'ПАЛЕТ 2'}}});
    setIncomingSource({name:'Demo',sheet:'Stores',entries:[
      {query:'DEMO-SN-001',sap:'11CT0001',note:'A',cell:'C3'},
      {query:'sn: demo-sn-001',sap:'11CT0001',note:'A',cell:'C4'},
      {query:'DEMO-SN-001',sap:'11CT0001',note:'A',cell:'C5'}]});
    runIncoming();download=blob=>globalThis.exported=blob;`);
  for(const batch of [false,true]) {
    if(batch)run("search(['DEMO-SN-001','DEMO-SN-001'],true)");
    run('applyWorkspace(workspaceState());renderTable();exportXlsx()');
    assert.equal(run('tableRows.length'),1);
    assert.equal(run('incoming.entries.length'),3);
    const files=await workbookFiles(run('exported'));
    const summary=sheetRows(files['xl/worksheets/sheet1.xml']),details=sheetRows(files['xl/worksheets/sheet2.xml']);
    for(const rows of [summary,details]){
      assert.equal(rows.length,batch?6:5);
      assert.equal(rows[0].at(-1),'Дубль');
      assert.equal(rows[1].at(-1),'');
      assert.equal(rows.slice(2).every(r=>r.at(-1)==='Дубль'),true);
    }
    assert.deepEqual([...new Set(summary.slice(1).map(r=>r[6]))],['B2','B3']);
    assert.deepEqual([...new Set(details.slice(1).map(r=>r[17]))].sort(),['C3','C4','C5']);
    for(const text of [summary[1][5],details[1][6]]) {
      assert.match(text,/Записей в базе: 2/);
      assert.match(text,/Строк в списке: 3/);
    }
    if(batch)assert.equal(sheetRows(files['xl/worksheets/sheet3.xml']).length,2);
    else assert.equal(files['xl/worksheets/sheet3.xml'],undefined);
  }
});

test('different models, staff, stores, comments and real zero-prefixed numbers remain distinct variants',async()=>{
  const {run}=app();
  run(`base=parseBase({name:'Demo',sheet:'Base',rows:{
      1:{0:'Team A',2:'Team B'},2:{0:'Model',1:'SN',2:'Model',3:'SN'},
      3:{0:'Printer',1:'12345678',2:'Printer',3:'12345678'},
      4:{0:'Register',1:'12345678'},5:{0:'Printer',1:'0012345678'},6:{0:'ПАЛЕТА 11',2:'ПАЛЕТА 11'}}});
    setIncomingSource({name:'Demo',sheet:'Stores',entries:[
      {query:'12345678',sap:'11CT0001',note:'A'},{query:'12345678',sap:'11CT0001',note:'B'},
      {query:'12345678',sap:'11CT0002',note:'A'},{query:'0012345678',sap:'11CT0001',note:'A'}]});
    runIncoming();download=blob=>globalThis.exported=blob;exportXlsx();`);
  const files=await workbookFiles(run('exported')),rows=sheetRows(files['xl/worksheets/sheet1.xml']).slice(1);
  assert.equal(rows.length,10);
  const variants=rows.filter(r=>r[0]==='12345678');
  assert.equal(new Set(variants.map(r=>JSON.stringify(r.slice(2,5)))).size,9);
  variants.forEach((r,i)=>assert.match(r[5],new RegExp('Вариант '+(i+1)+' из 9')));
  assert.equal(rows.find(r=>r[0]==='0012345678')[5],'Найден');
  assert.deepEqual(rows.filter(r=>!r.at(-1)).map(r=>r[0]).sort(),['0012345678','12345678']);
  assert.equal(rows.filter(r=>r.at(-1)==='Дубль').length,8);
});

test('missing numbers keep distinct notes and duplicate source addresses without changing filters or order',async()=>{
  const {run}=app();
  run(`setIncomingSource({name:'Demo',sheet:'Stores',entries:[
    {query:'UNKNOWN',note:'x',cell:'A2'},{query:'UNKNOWN',note:'x',cell:'A3'},
    {query:'UNKNOWN',note:'y',cell:'A4'},{query:'DEMO-SN-001'}]});
    resultSort='desc';runIncoming();download=blob=>globalThis.exported=blob;exportXlsx();`);
  const files=await workbookFiles(run('exported')),rows=sheetRows(files['xl/worksheets/sheet2.xml']).slice(1);
  assert.deepEqual(rows.map(r=>r[1]),['8','2','','','']);
  assert.deepEqual(rows.filter(r=>r[16]==='x').map(r=>r[17]).sort(),['A2','A3']);
  assert.deepEqual(rows.filter(r=>!r.at(-1)).map(r=>r[0]),['DEMO-SN-001','UNKNOWN']);
  assert.match(rows.find(r=>r[16]==='x')[6],/Строк в списке: 2/);
  run("activeFilter='missing';renderTable()");
  assert.equal(run('tableRows.length'),2);
});


test('duplicate preview lists exact source cells, escapes notes and skips missing or placeholder values',()=>{
  const {run,element}=app();
  element('duplicateDialog').showModal=()=>{};
  run("baseUI();showDuplicates('base')");
  assert.match(element('baseDuplicates').textContent,/· 1$/);
  assert.match(element('duplicateRows').innerHTML,/Палета 2.*B2.*Палета 8.*B5/s);
  assert.doesNotMatch(element('duplicateRows').innerHTML,/Keyboard/);
  run(`setIncomingSource({name:'Stores',sheet:'A',entries:[
    {query:'SN: A1',cell:'C2',note:'<img>'},{query:'a 1',cell:'C3',note:'<b>'},
    {query:'NA'},{query:'NA'},{query:'0A1'},{query:'A2'}]});showDuplicates('incoming')`);
  assert.equal(run('duplicateView.rows.length'),2);
  assert.match(element('duplicateRows').innerHTML,/&lt;img&gt;.*C2.*&lt;b&gt;.*C3/s);
  assert.doesNotMatch(element('duplicateRows').innerHTML,/<img>|0A1/);
  run("setIncomingSource({entries:[{query:'ONE'}]});showDuplicates('incoming')");
  assert.equal(element('duplicateTable').hidden,true);
  assert.equal(element('duplicateEmpty').textContent,'Дублей нет.');
});

test('duplicate filter counts the Excel markers and supports search, snapshots and switching back',async()=>{
  const {run,element}=app(true);
  run(`search(['DEMO-SN-001','DEMO-SN-001','UNIQUE','MISSING','MISSING'],true);
    $('batchInput').value='changed';download=blob=>globalThis.exported=blob;`);
  element('filter-duplicates').onclick();
  run('exportXlsx()');
  const files=await workbookFiles(run('exported'));
  const marked=sheetRows(files['xl/worksheets/sheet1.xml']).slice(1).filter(r=>r.at(-1)==='Дубль');
  assert.equal(element('duplicateCount').textContent,String(marked.length));
  assert.equal(run('tableRows.length'),marked.length);
  assert.ok(run('tableRows.every(row=>row.duplicate&&row.primary)'));
  assert.doesNotMatch(element('resultsBody').innerHTML,/UNIQUE/);
  assert.match(element('resultsBody').innerHTML,/позиция 2/);
  run("$('resultSearch').value='miss';renderTable();applyWorkspace(workspaceState());renderTable()");
  assert.equal(run('tableRows.length'),1);
  assert.equal(run('activeFilter'),'duplicates');
  assert.equal(run('scopedResults().length'),3);
  element('filter-all').onclick();
  assert.equal(run('activeFilter'),'all');
  run("$('resultSearch').value='';renderTable()");
  assert.match(element('resultsBody').innerHTML,/UNIQUE/);
});

test('duplicate filter pages long lists and keeps exact original for leading-zero matches',()=>{
  const {run,element}=app(true);
  run("search(Array(65).fill('MISSING'),true)");
  element('filter-duplicates').onclick();
  assert.equal(element('duplicateCount').textContent,'64');
  assert.equal(element('pageLabel').textContent,'1 / 2');
  run('appendTableRows()');
  assert.equal(run('tableLoaded'),64);
  run("$('resultSearch').value='zzz';renderTable()");
  assert.equal(element('historyEmpty').hidden,false);
  run(`base=parseBase({name:'Base',sheet:'A',rows:{1:{1:'SN'},2:{1:'12345678'},3:{0:'ПАЛЕТА 2'}}});
    search(['0012345678','12345678'],true)`);
  element('filter-duplicates').onclick();
  assert.equal(run('tableRows.length'),1);
  assert.equal(run('tableRows[0].primary.result.query'),'12345678');
  assert.match(element('resultsBody').innerHTML,/Возможный дубль/);
  run("search(['12345678'],true)");
  element('filter-duplicates').onclick();
  assert.equal(element('duplicateCount').textContent,'0');
  assert.equal(run('tableRows.length'),0);
});

test('all duplicate buttons open their own comparison and close without leaving old rows',()=>{
  const {element,run}=app(true);
  const dialog=element('duplicateDialog');
  dialog.showModal=()=>{dialog.open=true;};
  run('baseUI()');
  const template=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  for(const [source,count] of [['base',2],['incoming',2]]) {
    const id=source+'Duplicates';
    assert.ok(template.includes('id="'+id+'"'));
    assert.equal(element(id).disabled,false);
    element(id).onclick();
    assert.equal(dialog.open,true);
    assert.equal(run('duplicateView.rows.length'),count);
    element('duplicateSearch').value='404';
    element('duplicateSearch').oninput();
    assert.equal(element('duplicateTable').hidden,true);
    dialog.open=false;dialog.onclose();
    assert.equal(run('duplicateView'),null);
    assert.equal(element('duplicateRows').innerHTML,'');
  }
});

test('duplicates use the journal pallet, serial and network highlights in each view',()=>{
  const {run,element}=app(true);
  element('duplicateDialog').showModal=()=>{};
  const show=source=>{
    if(source==='result'){element('filter-duplicates').onclick();return element('resultsBody').innerHTML;}
    element(source+'Duplicates').onclick();return element('duplicateRows').innerHTML;
  };
  const baseRows=show('base');
  assert.match(baseRows,/<code class="duplicate-serial">DEMO-SN-001<\/code>/);
  assert.match(baseRows,/class="pallet-tag">Палета 2.*class="source-cell">Ячейка B2/s);
  assert.doesNotMatch(baseRows,/network-tag/);
  run(`setIncomingSource({entries:[
    {query:'DEMO-SN-001',sap:'11CT0001',cell:'D3'},
    {query:'DEMO-SN-001',sap:'13CT0001',cell:'D4'},
    {query:'DEMO-SN-001',sap:'X0URSM2M',cell:'D5'},
    {query:'DEMO-SN-001',sap:'<code>',network:'Чижик',cell:'D6'},
    {query:'DEMO-SN-001',network:'<img>',cell:'D7'}
  ]});runIncoming()`);
  for(const rows of [show('incoming'),show('result')]){
    for(const kind of ['perek','five','repair','chizhik']){
      assert.ok(rows.includes('class="network-tag '+kind+'"'));
      assert.ok(rows.includes('class="sap-cell '+kind+'"'));
    }
    assert.match(rows,/(Ячейка|Список:) D4/);
    assert.match(rows,/&lt;img&gt;/);
    assert.doesNotMatch(rows,/<img>|<code>/);
  }
  assert.doesNotMatch(show('incoming'),/pallet-tag/);
  assert.match(show('result'),/class="pallet-tag">Палета 8/);
});

test('duplicate comparisons mark only the differing characters and warn about unassigned pallets',()=>{
  const {run,element}=app(true);
  element('duplicateDialog').showModal=()=>{};
  run(`base=parseBase({name:'A',sheet:'B',rows:{1:{1:'SN'},2:{1:'TSD3003'},3:{0:'ПАЛЕТА 12'},4:{1:'TSD3003'}}});
    search(['TSD3008','TSD3008'],true)`);
  element('filter-duplicates').onclick();
  const html=element('resultsBody').innerHTML;
  assert.match(html,/class="near-row"/);
  assert.match(html,/TSD300<mark class="diff-char">8<\/mark>/);
  assert.match(html,/TSD300<mark class="diff-char">3<\/mark>/);
  assert.match(html,/class="pallet-tag suggested">Возможно: Палета 12/);
  assert.match(html,/class="pallet-tag suggested">Не указана/);
  assert.doesNotMatch(html,/class="pallet-tag">Палета 12/);
});

test('Excel opens on the selected section, retaining all rows and both independent filters',async()=>{
  const {run,element}=app(true);
  run(`search(['DEMO-SN-001','DEMO-SN-002','DEMO-SN-002','DEMO-SN-009','NO-SUCH-SERIAL'],true);
    download=blob=>globalThis.exported=blob;`);
  const filters={all:[],found:['Найдены'],similar:['Похожие'],review:['Похожие','Проверить'],missing:['Не найдены'],duplicates:['Дубль']};
  let baseline;
  for(const [key,labels] of Object.entries(filters)){
    element('filter-'+key).onclick();
    run('exportXlsx()');
    const files=await workbookFiles(run('exported'));
    for(const [sheet,columns] of [[1,9],[2,21]]){
      const xml=files['xl/worksheets/sheet'+sheet+'.xml'],rows=sheetRows(xml);
      assert.deepEqual(rows[0].slice(-2),['Раздел','Дубль']);
      const current=rows.slice(1).map(row=>[row[0],...row.slice(-2)]);
      baseline??=current;
      assert.deepEqual(current,baseline);
      const column=key==='duplicates'?columns-1:columns-2;
      if(key==='all')assert.doesNotMatch(xml,/filterColumn|hidden="1"|filterMode/);
      else {
        assert.ok(xml.includes('<filterColumn colId="'+column+'">'));
        assert.deepEqual(Array.from(xml.matchAll(/<filter val="([^"]+)"\/>/g),m=>m[1]),labels);
      }
      const hidden=Array.from(xml.matchAll(/<row\b([^>]*)>/g),m=>m[1].includes('hidden="1"'));
      assert.equal(hidden[0],false);
      assert.ok(hidden.slice(1).includes(false));
      rows.slice(1).forEach((row,i)=>assert.equal(hidden[i+1],key!=='all'&&!labels.includes(row[column])));
      if(key==='duplicates')assert.equal(hidden.slice(1).filter(h=>!h).length,run('tableRows.length'));
    }
  }
});

test('All groups exact copies with separate addresses and finds records inside a group',()=>{
  const {run,element}=app(true);
  run(`base=parseBase({name:'Stock',sheet:'A',rows:{1:{1:'SN'},2:{0:'Box',1:'AA123'},3:{0:'Box',1:'AA123'},4:{0:'ПАЛЕТА 7'}}});
    setIncomingSource({entries:[
      {query:'AA123',sap:'11CT12',note:'One',cell:'D3'},
      {query:'AA123',sap:'11CT12',note:'One',cell:'D4'},
      {query:'AA123',sap:'13CT19',note:'Hidden <img> '+ 'long text '.repeat(200)+'end!',cell:'D5'},
      {query:'UNIQUE',cell:'D6'}
    ]});runIncoming()`);
  const body=element('resultsBody');
  assert.equal((body.innerHTML.match(/class="compare-toggle"/g)||[]).length,1);
  assert.doesNotMatch(body.innerHTML,/compare-pair|duplicate-origin/);
  const count=element('duplicateCount').textContent;
  assert.ok(body.innerHTML.includes('Дубли ('+count+')'));
  run("$('resultSearch').value='D4';renderTable()");
  assert.equal(run('tableRows.length'),1);
  const html=run('comparisonContent(tableRows[0])');
  assert.equal((html.match(/<article/g)||[]).length,Number(count));
  for(const field of ['D3','D4','D5','B2','B3','13CT19','11CT12','&lt;img&gt;','end!','network-tag five','network-tag perek','compare-field changed','≠'])assert.ok(html.includes(field),field);
  assert.doesNotMatch(html,/<img>|UNIQUE/);
  run("$('resultSearch').value='unique';renderTable()");
  assert.doesNotMatch(body.innerHTML,/compare-toggle/);
  run("$('resultSearch').value='';renderTable()");
  element('filter-duplicates').onclick();
  assert.match(body.innerHTML,/Сравнить/);
  assert.equal(run('tableRows.length'),Number(count));
  assert.equal(run('comparisonContent(tableRows[0]).match(/<article/g).length'),1);
  element('filter-all').onclick();
  assert.ok(body.innerHTML.includes('Дубли ('+count+')'));
});

test('inline comparison spans all columns, closes on repeat click and follows the pallet order',()=>{
  const {run,element}=app(true);
  run("resultSort='desc';renderTable()");
  const index=run('tableRows.findIndex(r=>r.repeats.length)');
  assert.equal(run('tableRows['+index+'].record.pallet'),8);
  const button=element('test-toggle'),label={};
  let markup='',removed=false,attrs={'aria-expanded':'false'};
  const wrap={scrollTop:0,getBoundingClientRect:()=>({top:0}),querySelector:()=>({offsetHeight:44})};
  const anchor={cells:Array(9),insertAdjacentHTML(where,html){assert.equal(where,'afterend');markup=html;},
    nextElementSibling:{remove(){removed=true;}},closest:()=>wrap};
  Object.assign(button,{dataset:{compare:String(index)},closest:()=>anchor,querySelector:()=>label,
    getAttribute:name=>attrs[name],setAttribute:(name,value)=>attrs[name]=value,removeAttribute:name=>delete attrs[name],getBoundingClientRect:()=>({top:108})});
  run("toggleComparison($('test-toggle'))");
  assert.match(markup,/<td colspan="9">/);
  assert.match(markup,/Основная запись.*Дубль.*Палета 8.*Палета 2/s);
  assert.equal(attrs['aria-expanded'],'true');
  assert.equal(attrs['aria-controls'],'compare-'+index);
  assert.equal(label.textContent,'Свернуть');
  run("toggleComparison($('test-toggle'))");
  assert.equal(removed,true);
  assert.equal(attrs['aria-expanded'],'false');
  assert.equal(attrs['aria-controls'],undefined);
  assert.equal(label.textContent,'Дубли (3)');
  run("resultSort='asc';renderTable()");
  assert.equal(run('tableRows.find(r=>r.repeats.length).record.pallet'),2);
});

test('large groups load comparisons in batches and page anchors count only actual results',()=>{
  const {run,element}=app();
  run("search([...Array(23).fill('MISSING'),...Array.from({length:65},(_,i)=>'unique-'+i)],true)");
  assert.equal(run('tableRows.length'),66);
  assert.equal(element('duplicateCount').textContent,'22');
  const group='tableRows.find(r=>r.repeats.length)';
  for(const [offset,n] of [[0,10],[10,10],[20,2]]){
    const html=run('comparisonContent('+group+','+offset+')');
    assert.equal(html.match(/<article/g).length,n);
    assert.equal(html.includes('data-more='),offset<20);
  }
  const wrap=element('.table-wrap');
  Object.assign(wrap,{getBoundingClientRect:()=>({top:10}),querySelector:()=>({offsetHeight:44}),scrollTop:0,scrollHeight:10000,clientHeight:450});
  element('result-row-0').getBoundingClientRect=()=>({top:54-wrap.scrollTop});
  element('result-row-60').getBoundingClientRect=()=>({top:8054-wrap.scrollTop});
  run('goTablePage(1);trackTableScroll()');
  assert.equal(element('pageLabel').textContent,'2 / 2');
  assert.equal(wrap.scrollTop,8000);
  assert.match(element('resultsBody').innerHTML,/id="result-row-60"/);
  run('goTablePage(-1);trackTableScroll()');
  assert.equal(wrap.scrollTop,0);
  assert.equal(element('pageLabel').textContent,'1 / 2');
});

test('A4 checklist keeps a single serial and signs the store with its network, code and notes',async()=>{
  const {run}=app();
  run(`base=parseBase({name:'Stock',sheet:'A',rows:{1:{1:'SN'},2:{0:'Принтер HP',1:'DEMO000777'},3:{0:'ПАЛЕТА 15'}}});
    setIncomingSource({entries:[
      {query:'DEMO000777',sap:'13CT0007',cell:'C57',note:'Магазин у вокзала'},
      {query:'DEMO000777',sap:'13CT0007',cell:'C58',note:'Магазин у вокзала'}]});
    runIncoming();download=blob=>globalThis.exported=blob;exportXlsx()`);
  const files=await workbookFiles(run('exported'));
  const xml=files['xl/worksheets/sheet4.xml'],book=files['xl/workbook.xml'];
  assert.match(book,/name="Для печати"/);
  assert.match(book,/_xlnm.Print_Titles" localSheetId="2">'Для печати'!\$1:\$1/);
  assert.match(book,/_xlnm.Print_Area" localSheetId="2">'Для печати'!\$A\$1:\$E\$2/);
  assert.match(xml,/paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="0"/);
  assert.deepEqual(sheetRows(xml),[
    ['Серийный номер','✓','Палета','Оборудование','Магазин / ремонт'],
    ['DEMO000777','','15','Принтер HP','Пятёрочка\n13CT0007\nМагазин у вокзала']
  ]);
  assert.equal(sheetRows(files['xl/worksheets/sheet1.xml']).length,3);
});

test('paper checklist sorts numerically, keeps alternative pallets together, and follows filter',async()=>{
  const {run,element}=app(true);
  run(`base=parseBase({name:'Stock',sheet:'A',rows:{1:{1:'SN'},2:{0:'HP',1:'ABC12345'},3:{0:'ПАЛЕТА 23'},
    4:{0:'HP',1:'ABC12345'},5:{0:'HP',1:'ABC12345'},6:{0:'ПАЛЕТА 15'},7:{0:'Cisco',1:'00001234'},8:{0:'ПАЛЕТА 3'}}});
    setIncomingSource({entries:[{query:'ABC12345',sap:'11CT34',note:'Место А'},{query:'ABC12345',network:'Чижик',sap:'X0001',note:'Место Б'}]});
    search(['ABC12345','ABC12345','00001234','NO-MATCH'],true);download=blob=>globalThis.exported=blob;exportXlsx()`);
  const files=await workbookFiles(run('exported'));
  const xml=files['xl/worksheets/sheet4.xml'],rows=sheetRows(xml);
  assert.deepEqual(rows.slice(1).map(row=>row[0]),['00001234','ABC12345','NO-MATCH']);
  assert.equal(rows[2][2],'15 / 23\nПроверить');
  assert.match(xml,/r="C3" s="10"/);
  assert.match(rows[2][4],/Перекрёсток\n11CT34\nМесто А/);
  assert.match(rows[2][4],/Чижик\nX0001\nМесто Б/);
  assert.equal(rows[3][2],'Не найден');
  assert.match(files['xl/workbook.xml'],/_xlnm.Print_Titles" localSheetId="3"/);
  element('filter-duplicates').onclick();
  run('exportXlsx()');
  const filtered=await workbookFiles(run('exported'));
  assert.deepEqual(sheetRows(filtered['xl/worksheets/sheet4.xml']),[rows[0],rows[2]]);
});

test('paper checklist keeps possible matches distinct and avoids guessing an unknown network',async()=>{
  const {run}=app();
  run(`setIncomingSource({entries:[{query:'DEMO-SN-002',sap:'X0URSM2M'},{query:'00DEMO-SN-002',sap:'UNRESOLVED',note:'A & B'}]});
    runIncoming();download=blob=>globalThis.exported=blob;exportXlsx()`);
  const rows=sheetRows((await workbookFiles(run('exported')))['xl/worksheets/sheet4.xml']);
  assert.equal(rows.length,3);
  assert.equal(rows.find(r=>r[0]==='DEMO-SN-002')[4],'Ремонт\nX0URSM2M');
  const near=rows.find(r=>r[0]==='00DEMO-SN-002');
  assert.equal(near[2],'Возможно\n2');
  assert.match(near[3],/В базе: DEMO-SN-002/);
  assert.equal(near[4],'Сеть не указана\nUNRESOLVED\nA & B');
});

test('reconciliation separates input copies from Excel markers and records every original position',async()=>{
  const {run,element}=app();
  run(`search(['DEMO-SN-001','DEMO-SN-001','DEMO-SN-001','MISSING'],true);
    $('batchInput').value='changed';download=blob=>globalThis.exported=blob;exportXlsx()`);
  assert.equal(element('printTotal').textContent,'Для печати: 2');
  assert.match(element('issueTotal').textContent,/Разные палеты: 1 · Не найдены: 1/);
  assert.match(element('countDetails').innerHTML,/Вхождений на номер: 3/);
  assert.match(element('countDetails').innerHTML,/Повторы ручного списка: 2/);
  assert.equal(element('duplicateCount').textContent,'5');
  const files=await workbookFiles(run('exported'));
  assert.match(files['xl/workbook.xml'],/name="Сводка".*name="Проверка"/s);
  const summary=files['xl/worksheets/sheet5.xml'];
  assert.match(summary,/Потеряно номеров.*?<v>0<\/v>/s);
  assert.match(summary,/2 \/ 8/);
  const audit=files['xl/worksheets/sheet6.xml'];
  assert.match(audit,/autoFilter ref="A1:G5"/);
  assert.equal((audit.match(/<hyperlink ref=/g)||[]).length,4);
  assert.equal((audit.match(/location="'Для печати'!A2"/g)||[]).length,3);
  assert.equal((audit.match(/>Повтор<\/t>/g)||[]).length,2);
  assert.doesNotMatch(audit,/changed/);
});

test('filter exclusions are accounted for separately from actual losses on paper',async()=>{
  const {run,element}=app(true);
  run(`search(['DEMO-SN-001','DEMO-SN-002','MISSING'],true);download=blob=>globalThis.exported=blob;`);
  element('filter-missing').onclick();
  run('exportXlsx()');
  assert.equal(element('coverage').textContent,'Вне фильтра: 2');
  assert.equal(element('printTotal').textContent,'Для печати: 1');
  const files=await workbookFiles(run('exported'));
  const audit=files['xl/worksheets/sheet6.xml'];
  assert.equal((audit.match(/>Вне фильтра<\/t>/g)||[]).length,2);
  assert.equal((audit.match(/<hyperlink ref=/g)||[]).length,1);
  assert.match(audit,/ref="E4" location="'Для печати'!A2"/);
  assert.equal(run("reconciliationSummary(resultQueries,orderedRows(scopedResults()),'missing',[]).lost"),1);
  assert.equal(run("reconciliationSummary(resultQueries,orderedRows(scopedResults()),'all',[]).lost"),3);
});

test('independent file check catches same-size substitutions, repeats and empty serials',()=>{
  const {run}=app();
  run(`const expected=['00123','00123','A-2','CCC'];
    const inputRows={1:{0:'Серийный номер'},2:{0:'SN: 00123'},3:{0:'a-2'},4:{0:'ccc'}}`);
  assert.equal(run('checkPrintedSerials(expected,inputRows).issues.length'),0);
  run("inputRows[2][0]='123';");
  assert.equal(run('checkPrintedSerials(expected,inputRows).issues.length'),2);
  assert.equal(run('checkPrintedSerials(expected,inputRows).actual'),3);
  assert.match(run('JSON.stringify(checkPrintedSerials(expected,inputRows).issues)'),/Позиции: 1, 2/);
  run("inputRows[2][0]='CCC';inputRows[5]={2:'Палета'}");
  assert.match(run('JSON.stringify(checkPrintedSerials(expected,inputRows).issues)'),/Повтор строки 2/);
  assert.equal(run('checkPrintedSerials(expected,inputRows).issues.length'),3);
  assert.throws(()=>run('checkPrintedSerials(expected,{})'),/заголовок/);
  assert.equal(run("checkPrintedSerials(expected,{1:{0:'SN'},2:{0:'A-2'}},new Set(['A-2'])).issues.length"),0);
});

test('all 555 positions map to 536 paper rows, also after restoring the checked list',async()=>{
  const {run,element}=app();
  run(`const items=Array.from({length:536},(_,i)=>'CHECK'+i);
    search([...items,...items.slice(0,19)],true);applyWorkspace(workspaceState());renderTable();
    download=blob=>globalThis.exported=blob;exportXlsx()`);
  assert.equal(element('resultScope').textContent,'555 позиций − 19 повторов = 536 уникальных номеров');
  assert.equal(element('coverage').textContent,'Все номера учтены');
  const files=await workbookFiles(run('exported'));
  assert.equal(sheetRows(files['xl/worksheets/sheet4.xml']).length,537);
  const links=Array.from(files['xl/worksheets/sheet6.xml'].matchAll(/location="'Для печати'!A(\d+)"/g),m=>m[1]);
  assert.equal(links.length,555);
  assert.equal(new Set(links).size,536);
  assert.deepEqual(links.slice(-19),links.slice(0,19));
});
test('a team checklist respects the selected section and search, preserving potential pallets',()=>{
  const {run,element}=app();
  run("search(['DEMO-SN-001','DEMO-SN-002','DEMO-SN-001','MISSING'],true)");
  assert.equal(run("teamSnapshot().length"),3);
  assert.match(run("teamSnapshot().find(r=>r.serial==='DEMO-SN-001').pallet"),/2 \/ 8/);
  assert.equal(run("teamSnapshot().some(r=>Object.hasOwn(r,'input')||Object.hasOwn(r,'owner'))"),false);
  element('resultSearch').value='002';
  run('renderTable()');
  assert.equal(run("teamSnapshot().map(x=>x.serial).join()"),'DEMO-SN-002');
  element('resultSearch').value='';
  run("activeFilter='missing';renderTable()");
  assert.equal(run("teamSnapshot().map(x=>x.serial).join()"),'MISSING');
  run("activeFilter='duplicates';renderTable()");
  assert.equal(run("teamSnapshot().map(x=>x.serial).join()"),'DEMO-SN-001');
});
test('a pending check differs from a missing item and a different actual pallet requires review',()=>{
  const {run}=app();
  assert.equal(run("teamNeedsReview({pallet:'7'})"),false);
  assert.equal(run("teamNeedsReview({pallet:'7'},{status:'missing'})"),true);
  assert.equal(run("teamNeedsReview({pallet:'7'},{status:'found',actual:'7'})"),false);
  assert.equal(run("teamNeedsReview({pallet:'7'},{status:'found',actual:'15'})"),true);
  assert.equal(run("teamNeedsReview({pallet:'7 / 15'},{status:'found',actual:'7'})"),true);
  assert.equal(run("teamNeedsReview({pallet:'7'},{status:'pending',note:'проверить'})"),true);
});
test('team Excel exports literal strings with a filter and no executable formulas',async()=>{
  const {run}=app();
  const files=await workbookFiles(run("teamWorkbook([['SN','Note'],['00123','=1+2 & <x>']])"));
  const xml=files['xl/worksheets/sheet1.xml'];
  assert.match(xml,/A1:J2/);assert.match(xml,/00123/);
  assert.match(xml,/=1\+2 &amp; &lt;x&gt;/);assert.doesNotMatch(xml,/<f>/);
});
test('separate employee profiles retain overwritten marks and count each serial once',()=>{
  const {run}=app();
  run(`const staffRows=[{profile:'abc',nick:'Demo',seen:98000},{profile:'xyz',nick:'Demo',seen:99000}];
    const edits=[
      {pos:0,profile:'abc',nick:'Demo',at:10,id:1,status:'found'},
      {pos:0,profile:'abc',nick:'Demo',at:20,id:2,status:'found',note:'Comment'},
      {pos:0,profile:'xyz',nick:'Demo',at:30,id:3,status:'missing'},
      {pos:1,profile:'abc',nick:'Demo',at:40,id:4,status:'missing'},
      {pos:1,profile:'abc',nick:'Demo',at:50,id:5,status:'pending'}
    ];
    const people=teamPeopleModel(staffRows,edits,100000,30000,false);
    const one=people.people.get('abc'),two=people.people.get('xyz');
    const data=[{pallet:'1'},{pallet:'2'}];
    const lastMarks=new Map(edits.map(e=>[e.pos,e]));
    const mine=teamGroups(data,lastMarks,edits,one);
    const totals=teamGroups(data,lastMarks,edits,null);`);
  assert.equal(run('one.name!==two.name'),true);
  assert.equal(run('one.found+one.missing'),1);
  assert.equal(run('one.revised'),1);
  assert.equal(run('people.removed.has(5)'),true);
  assert.equal(run('mine.all.length'),2);
  assert.equal(run('mine.events.map(row=>row.m.id).join()'),'5,4,2,1');
  assert.equal(run('mine.found[0].m.note'),'Comment');
  assert.equal(run('totals.found.length'),0);
  assert.equal(run('totals.missing[0].m.id'),3);
  assert.equal(run('totals.pending.length'),1);
});
test('inactive, signed-out and closed profiles stay visible without an online indicator',()=>{
  const {run}=app();
  run(`const visitors=[{nick:'A',profile:'a',seen:90001},{nick:'B',profile:'b',seen:90000},{nick:'C',profile:'c',seen:119000,departed:119500}];`);
  assert.equal(run("Array.from(teamPeopleModel(visitors,[],120000,30000,false).people.values()).filter(x=>x.online).map(x=>x.name).join()"),'A');
  assert.equal(run("Array.from(teamPeopleModel(visitors,[],120000,30000,true).people.values()).filter(x=>x.online).length"),0);
  assert.equal(run("teamPeopleModel(visitors,[],120000,30000,true).people.size"),3);
});
test('team paper marks only confirmed finds and keeps untouched or undone checks empty',async()=>{
  const {run}=app();
  run(`const stock=Array.from({length:5},(_,i)=>({serial:'00'+i,pallet:'8',model:'<A&B>',store:'Чижик'}));
    const checks=new Map([[0,{status:'found',actual:'12'}],[1,{status:'missing'}],[2,{status:'pending'}]]);
    const paper=teamPaperReport('Проверка',stock,checks);`);
  assert.equal(run("paper.found+','+paper.missing+','+paper.pending"),'1,1,3');
  assert.equal(run("paper.rows.map(r=>r.values[1]).join(',')"),'✓,,,,');
  assert.match(run('paper.rows[0].values[2]'),/12.*\n.*8/);
  const html=run('teamPrintHTML(paper)');
  assert.ok(html.endsWith('</body></html>'));
  const client=fs.readFileSync(path.join(__dirname,'..','team.js'),'utf8');
  assert.doesNotMatch(client,/<\/(?:body|script)>/i,'The inline print template must not expose host closing tags to the launcher');
  assert.match(html,/&lt;A&amp;B&gt;/);
  assert.equal((html.match(/class="mark">✓/g)||[]).length,1);
  assert.equal((html.match(/class="mark"><\/td>/g)||[]).length,4);
  const files=await workbookFiles(run("teamWorkbook([['SN'],['000']],paper)"));
  const xml=files['xl/worksheets/sheet2.xml'];
  assert.match(xml,/paperSize="9" orientation="portrait" fitToWidth="1"/);
  assert.match(xml,/<c r="B2"[^>]*><is><t[^>]*>✓<\/t>/);
  assert.equal((xml.match(/<c r="B\d+" s="12"\/>/g)||[]).length,4);
  assert.match(files['xl/workbook.xml'],/name="Для печати"/);
  assert.match(files['xl/workbook.xml'],/Print_Titles" localSheetId="1"/);
  assert.match(files['xl/workbook.xml'],/\$E\$6/);
});

test('team print keeps profile and task results separate and prints one row per selected serial',()=>{
  const {run}=app();
  run(`const stock=['001','002','003'].map(serial=>({serial,pallet:'7',store:'Магазин',model:'Сканер'}));
    const finalMarks=new Map([[1,{id:5,status:'missing'}]]);
    const person={latest:new Map([[1,{id:3,status:'found'}]])};
    const byPerson=teamPaperReport('Иван',stock,finalMarks,person);
    const byTask=teamPaperReport('Все',stock,finalMarks,null,new Set(['002','002']));`);
  assert.equal(run('byPerson.rows.length'),1);
  assert.equal(run('byPerson.rows[0].values[1]'),'✓');
  assert.match(run('byPerson.rows[0].values[3]'),/Изменено позже/);
  assert.equal(run('byTask.rows.length'),1);
  assert.equal(run('byTask.rows[0].values[1]'),'');
});

const test=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');

function app(){
  const elements=new Map();
  const element=id=>{
    if(!elements.has(id))elements.set(id,{value:'',textContent:'',innerHTML:'',hidden:false,dataset:{},classList:{toggle(){}},setAttribute(){},removeAttribute(){},querySelectorAll:()=>[],focus(){},scrollIntoView(){},insertAdjacentHTML(_,html){this.innerHTML+=html;}});
    return elements.get(id);
  };
  const scope={SEED:{empty:true},Intl,TextEncoder,Blob,setTimeout:()=>0,clearTimeout(){},matchMedia:()=>({matches:true}),window:{},document:{getElementById:element,querySelector:element,querySelectorAll:()=>[],documentElement:{dataset:{theme:'dark'}}}};
  vm.createContext(scope);
  for(const name of ['matching.js','reconcile.js','app.js']){
    let code=fs.readFileSync(path.join(__dirname,'..',name),'utf8');
    if(name==='app.js')code=code.slice(0,code.indexOf("$('scanForm').addEventListener"))+code.slice(code.indexOf('function switchTab('),code.indexOf("$('singleTab').onclick"));
    vm.runInContext(code,scope);
  }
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
  assert.equal(sheetRows(files['xl/worksheets/sheet1.xml']).length,238);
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
  assert.match(element('incomingInfo').textContent,/Перекрёсток — 1/);
  assert.match(element('incomingInfo').textContent,/Ремонт — 1/);
  assert.match(element('incomingInfo').textContent,/Не определено — 1/);
  assert.equal(run('incoming.checked'),false);
  run('runIncoming()');assert.match(element('resultsBody').innerHTML,/network-tag perek/);
});

test('batch table excludes old results and retains every real store and pallet',()=>{
  const {run,element}=app();
  run(`search(['UNRELATED-NUMBER']);activeFilter='missing';$('resultSearch').value='old filter';search(['sn: demo-sn-001','DEMO-SN-001','UNKNOWN-REQUEST'],true);`);
  assert.equal(element('allCount').textContent,'2');
  assert.equal(element('reviewCount').textContent,'1');
  assert.equal(element('missingCount').textContent,'1');
  assert.equal(run('tableRows.length'),5);
  assert.equal(run('results.length'),5);
  assert.equal(run("tableRows.some(r=>r.result.query==='DEMO-SN-002'||r.result.query==='UNRELATED-NUMBER')"),false);
  assert.equal(run("tableRows.filter(r=>r.record).map(r=>r.result.input.note+':'+r.record.pallet).sort().join('|')"),'Store A:2|Store A:8|Store B:2|Store B:8');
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
  assert.deepEqual(rows[0],['Серийник','Палет','Название оборудования','Магазин / ремонт','Сотрудник','Найдено / нет','Ячейка']);
  assert.equal(rows.length,7);
  assert.deepEqual(rows.filter(r=>r[0]==='DEMO-SN-001').map(r=>[r[1],r[2],r[3],r[4],r[6]]),[
    ['2','Scanner','Перекрёсток\n11CT0001\nStore A','A:B','B2'],
    ['8','Scanner','Перекрёсток\n11CT0001\nStore A','A:B','B5'],
    ['2','Scanner','Перекрёсток\n13CT0001\nStore B','A:B','B2'],
    ['8','Scanner','Перекрёсток\n13CT0001\nStore B','A:B','B5']
  ]);
  const repair=rows.find(r=>r[0]==='DEMO-SN-002'),missing=rows.find(r=>r[0]==='NO-SUCH-SERIAL');
  assert.equal(repair[3],'Ремонт\nX0URSM2M\nRepair');assert.equal(repair[5],'Найден');
  assert.equal(missing[3],'Не определено');assert.match(missing[5],/^Не найден/);
  assert.equal(missing[1],'');assert.equal(missing[6],'');
  assert.match(files['xl/workbook.xml'],/name="Подробности"/);
  assert.match(files['xl/worksheets/sheet1.xml'],/<autoFilter ref="A1:G7"/);
  assert.match(files['xl/worksheets/sheet2.xml'],/<autoFilter ref="A1:S7"/);
  assert.match(files['xl/styles.xml'],/wrapText="1"/);
});

test('13CT codes without store descriptions stay green in results and both Excel sheets',async()=>{
  const {run,element}=app();
  run(`setIncomingSource({name:'Stores',sheet:'Stores',entries:[{query:'DEMO-SN-001',sap:'13CTX379'},{query:'DEMO-SN-001',sap:'13CTS155'},{query:'DEMO-SN-002',sap:'13CT3828'}]});
    runIncoming();download=blob=>globalThis.exported=blob;exportXlsx();`);
  assert.match(element('resultsBody').innerHTML,/network-tag perek/);
  assert.doesNotMatch(element('resultsBody').innerHTML,/Пятёрочка/);
  const files=await workbookFiles(run('exported'));
  for(const name of ['sheet1.xml','sheet2.xml']) {
    const xml=files[`xl/worksheets/${name}`],rows=sheetRows(xml);
    assert.equal(rows.length,6);
    assert.equal(rows.slice(1).every(row=>row.some(value=>value.startsWith('Перекрёсток'))),true);
    assert.doesNotMatch(xml,/Пятёрочка/);
    assert.equal((xml.match(/s="3"/g)||[]).length,5);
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
  assert.equal(run('tableRows.length'),2);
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

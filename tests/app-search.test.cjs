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
  assert.match(element('resultCard').innerHTML,/2 номеров/);
  run(`search(['DEMO-SN-002'],true);`);
  assert.equal(element('allCount').textContent,'1');
  assert.equal(run('tableRows.length'),1);
  assert.equal(run('tableRows[0].result.query'),'DEMO-SN-002');
});

test('scope survives snapshots and refresh while explicit full reconciliation and scans switch back',()=>{
  const {run,element}=app();
  run(`search(['DEMO-SN-002'],true);const saved=workspaceState();resultQueries=null;applyWorkspace(saved);renderWorkspace(saved);`);
  assert.equal(element('allCount').textContent,'1');
  assert.match(element('resultCard').innerHTML,/1 номеров/);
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
  const bytes=Buffer.from(await run('exported').arrayBuffer());
  const xml=bytes.toString('utf8');
  assert.equal(xml.includes('DEMO-SN-002'),false);
  assert.equal((xml.match(/Store A/g)||[]).length,2);
  assert.equal((xml.match(/Store B/g)||[]).length,2);
  assert.equal((xml.match(/NO-SUCH-SERIAL/g)||[]).length,1);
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
  const xml=Buffer.from(await run('exported').arrayBuffer()).toString('utf8');
  assert.match(xml,/В начале запроса больше нулей на 2/);
  assert.match(xml,/SN: 00DEMO-SN-001/);
  assert.equal(xml.includes('DEMO-SN-002'),false);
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

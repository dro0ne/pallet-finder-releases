const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');

function harness(){
  const controls={},states=[];
  const $=id=>controls[id]??={hidden:false,textContent:'',removeAttribute(k){delete this[k]},classList:{toggle(){}}};
  const scope={window:{},document:{querySelector:()=>({content:'2.2.9'})},$,TextDecoderStream,AbortSignal,
    setTimeout(){},setInterval(){},localStorage:{getItem(){}},saveBeforeUpdate:async()=>true};
  vm.createContext(scope);
  const run=script=>vm.runInContext(script,scope);
  for(const file of ['progress.js','updater.js'])run(fs.readFileSync(path.join(__dirname,'..',file),'utf8').split('// Every app window')[0]);
  const transfer=run('Transfer');
  Object.defineProperty($('appProgressValue'),'textContent',{set(value){
    states.push([$('appProgressLabel').textContent,$('appProgressBar').value,value]);
  }});
  return {scope,$,states,transfer};
}
function stream(frames){
  const bytes=new TextEncoder().encode(frames.map(f=>JSON.stringify(f)+'\n').join(''));
  const body=new ReadableStream({start(controller){
    for(let i=0;i<bytes.length;i+=7)controller.enqueue(bytes.slice(i,i+7));
    controller.close();
  }});
  return new Response(body,{headers:{'Content-Type':'application/x-ndjson; charset=utf-8'}});
}
test('update shows saved, received, verified and restart stages with real percentage',async()=>{
  const {scope,$,states}=harness();
  scope.fetch=async()=>Response.json({available:true,currentVersion:'2.2.9',latestVersion:'2.3.0'});
  await scope.window.AppUpdates.check();
  states.length=0;
  scope.fetch=async()=>stream([{phase:'check'},{phase:'download',received:262144,total:1048576},{phase:'verify'},{phase:'install'},{result:{restarting:true}}]);
  await $('installUpdate').onclick();
  assert.deepEqual(states.map(s=>s[0].split(' ')[0]),['Сохраняем','Проверяем','Проверяем','Скачиваем','Проверяем','Устанавливаем','Перезапускаем']);
  assert.equal(states[3][1],25);assert.match(states[3][2],/^25%/);
  assert.equal(states[4][1],undefined);
  assert.equal($('appProgressBar').value,100);
  assert.equal($('installUpdate').disabled,true);
});
test('failed update enables retry and never announces a restart',async()=>{
  const {scope,$,states}=harness();
  scope.fetch=async()=>Response.json({available:true});
  await scope.window.AppUpdates.check();
  scope.fetch=async()=>stream([{phase:'verify'},{error:'Ошибка проверки'}]);
  await $('installUpdate').onclick();
  assert.equal($('appProgress').hidden,true);
  assert.equal($('installUpdate').disabled,false);
  assert.equal($('updateError').textContent,'Ошибка проверки');
  assert.equal(states.some(s=>s[0].startsWith('Перезапускаем')),false);
});
test('independent table downloads handle unknown sizes, Unicode, interrupted streams and old bridges',async()=>{
  const {scope,$,transfer}=harness(),signal=new AbortController().signal;
  transfer.show('baseProgress','download',5,10);
  scope.fetch=async()=>stream([{phase:'download',received:32768,total:0},{result:{name:'Магазин № 2'}}]);
  const result=await transfer.post('url',{},signal,'listProgress');
  assert.equal(result.name,'Магазин № 2');
  assert.equal($('baseProgressBar').value,50);
  assert.equal($('listProgressBar').value,undefined);
  assert.equal($('listProgressValue').textContent,'32 КБ');
  scope.fetch=async()=>stream([{phase:'connect'}]);
  await assert.rejects(transfer.post('url',{},signal,'baseProgress'),/прервалось/);
  scope.fetch=async()=>Response.json({unchanged:true});
  assert.equal((await transfer.post('url',{},signal,'baseProgress')).unchanged,true);
});

const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const scope={};vm.createContext(scope);vm.runInContext(fs.readFileSync(path.join(__dirname,'..','reconcile.js'),'utf8')+';globalThis.R=Reconcile;',scope);const R=scope.R;
test('requested SAP rules and unknown status preservation',()=>{
  for(const [code,expected] of [['X0CTSM5U','Перекрёсток'],['11CT0001','Перекрёсток'],['13CT0001','Пятёрочка'],['X0CTSM4M','Пятёрочка'],[' x0ursm2m ','Ремонт'],['не найден',''],['СПИС',''],['X0CTSM4X',''],['','']])assert.equal(R.classifySap(code),expected);
});
test('Cyrillic and mixed serial headers are detected',()=>{
  for(const name of ['СН','С/Н','SN','S/N','Серийный номер S/N','Сериный номер S/N'])assert.equal(R.role(name),'serial');
  assert.equal(R.role('Где числится/статус'),'sap');assert.equal(R.role('Комментарий'),'note');
});
test('duplicate serials retain different SAP and exact comments',()=>{
  const rows={1:{0:'Наименование',1:'ИН',2:'СН',3:'Где числится/статус',4:'Сеть',5:'Комментарий'},2:{0:'Demo',2:'DEMO-SN-001',3:'11CT0001',5:'  Магазин A\nВход 2  '},3:{0:'Demo',2:'DEMO-SN-001',3:'X0URSM2M',5:'Мастерская B'}};
  const g=R.guess(rows);assert.equal(g.columns.serial,2);assert.equal(g.columns.sap,3);assert.equal(g.columns.note,5);
  const entries=R.parse(rows,R.config(rows,g.columns,g.skipHeader,g.headerRow));assert.equal(entries.length,2);assert.equal(entries[0].note,rows[2][5]);assert.equal(entries[1].sap,'X0URSM2M');assert.equal(entries[0].row,2);
});
test('online refresh follows moved headers and rejects renamed fields',()=>{
  const old={1:{0:'Название',1:'SN',2:'SAP',3:'Комментарий'}};const g=R.guess(old);const saved=R.config(old,g.columns,true,g.headerRow);
  const next={1:{0:'Комментарий',1:'SAP',2:'Название',3:'SN'},2:{0:'Store',1:'13CT0001',2:'Demo',3:'DEMO-SN-001'}};
  const config=R.resolve(next,saved),entry=R.parse(next,config)[0];assert.equal(entry.sap,'13CT0001');assert.equal(entry.note,'Store');assert.equal(entry.query,'DEMO-SN-001');
  assert.throws(()=>R.resolve({1:{0:'Other',1:'SAP',2:'Название',3:'SN'}},saved),/Комментарий/);
});

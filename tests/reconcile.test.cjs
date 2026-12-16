const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const scope={};vm.createContext(scope);vm.runInContext(fs.readFileSync(path.join(__dirname,'..','reconcile.js'),'utf8')+';globalThis.R=Reconcile;',scope);const R=scope.R;
test('requested SAP rules and unknown status preservation',()=>{
  for(const [code,expected] of [['X0CTSM5U','Перекрёсток'],['11CT0001','Перекрёсток'],['13CT0001','Пятёрочка'],['13AB0001','Пятёрочка'],['X0CTSM4M','Пятёрочка'],[' x0ursm2m ','Ремонт'],['не найден',''],['СПИС',''],['X0CTSM4X',''],['','']])assert.equal(R.classifySap(code),expected);
});
test('Cyrillic and mixed serial headers are detected',()=>{
  for(const name of ['СН','С/Н','SN','S/N','Серийный номер S/N','Сериный номер S/N'])assert.equal(R.role(name),'serial');
  assert.equal(R.role('Где числится/статус'),'sap');assert.equal(R.role('Комментарий'),'note');
});

test('MVZ status headers select the store column automatically, preserving the original values',()=>{
  for(const label of ['МВЗ / статус','МВЗ','МВЗ\n/ Статус','Код МВЗ','Место возникновения затрат / статус']) {
    const rows={1:{0:'Наименование',1:'ИН',2:'СН',3:label,4:'Комментарий'},2:{0:'Scanner',1:'130000000',2:'DEMO-SN-001',3:'13CTX379',4:''},3:{0:'Terminal',2:'DEMO-SN-002',3:'СПИС',4:'  Оборудка Чижика\nМесто 2  '}};
    const guessed=R.guess(rows),entries=R.parse(rows,R.config(rows,guessed.columns,guessed.skipHeader,guessed.headerRow));
    assert.equal(guessed.columns.serial,2);assert.equal(guessed.columns.sap,3,label);assert.equal(guessed.columns.note,4);
    assert.equal(entries[0].sap,'13CTX379');assert.equal(R.networkInfo(entries[0]).name,'Пятёрочка');
    assert.equal(entries[1].note,rows[3][4]);assert.equal(R.networkInfo(entries[1]).name,'Чижик');
  }
});

test('unknown headers use unambiguous store codes without confusing inventory numbers or comments',()=>{
  const rows={1:{0:'Наименование',1:'ИН',2:'СН',3:'Принадлежность',4:'Комментарий'},2:{0:'Scanner',1:'130000000',2:'13CT-SERIAL-001',3:'13CTX379',4:'Для 11CT0001'},3:{0:'Terminal',1:'130000001',2:'13CT-SERIAL-002',3:'не найден'},4:{2:'13CT-SERIAL-003',3:'СПИС'}};
  assert.equal(R.guess(rows).columns.sap,3);
  const renamed=JSON.parse(JSON.stringify(rows));renamed[1][3]='Номер документа';renamed[2][3]='130000002';renamed[3][3]='130000003';renamed[4][3]='130000004';
  assert.equal(R.guess(renamed).columns.sap,null);
  const ambiguous=JSON.parse(JSON.stringify(rows));ambiguous[1][5]='Архив';ambiguous[2][5]='13CTS155';ambiguous[3][5]='СПИС';ambiguous[4][5]='ПРОД';
  assert.equal(R.guess(ambiguous).columns.sap,null);
  ambiguous[1][3]='SAP';assert.equal(R.guess(ambiguous).columns.sap,3);
});

test('automatically selected MVZ column follows moved headers on Google refresh',()=>{
  const rows={1:{0:'СН',1:'МВЗ / статус',2:'Комментарий'},2:{0:'DEMO-SN-001',1:'13CTX379',2:'Место'}};
  const g=R.guess(rows),config=R.config(rows,g.columns,true,g.headerRow);
  const moved={1:{0:'Комментарий',1:'СН',2:'МВЗ / статус'},2:{0:'Место',1:'DEMO-SN-001',2:'13CTS155'}};
  const entry=R.parse(moved,R.resolve(moved,config))[0];
  assert.equal(entry.sap,'13CTS155');assert.equal(entry.note,'Место');assert.equal(R.networkInfo(entry).name,'Пятёрочка');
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

test('network uses status, explicit column and unambiguous comment with provenance',()=>{
  assert.equal(R.networkInfo({sap:'13AB0001',network:'Перекрёсток',note:'Перек'}).name,'Пятёрочка');
  assert.equal(R.networkInfo({sap:'не найден',network:'Перекрёсток'}).source,'из столбца «Сеть»');
  for(const [note,name] of [['Оборудка Перека','Перекрёсток'],['Был заказан для 11CT0001','Перекрёсток'],['Был заказан для 13CT0001','Пятёрочка'],['Был заказан для 13AB0001','Пятёрочка'],['Оборудка Чижика','Чижик']]) {
    const info=R.networkInfo({sap:'СПИС',note});assert.equal(info.name,name);assert.equal(info.source,'по примечанию');
  }
  assert.equal(R.networkInfo({sap:'XCCTAJNR'}).name,'');
  assert.equal(R.networkInfo({note:'Перекрёсток или Пятёрочка'}).name,'');
  assert.equal(R.networkInfo({note:'После ремонта'}).name,'');
  assert.equal(R.classifySap('SAP: Х0СTSM5U / спис'),'Перекрёсток');
});

test('11CT and 13CT use the same rules in SAP, the network column and comments',()=>{
  for(const [name,kind,codes] of [
    ['Перекрёсток','perek',['11CT','11CT0001','11СТВ450','11сT1234','11cтs150','11СТ']],
    ['Пятёрочка','five',['13CT','13СТ','13CTX379','13CTS155','13CTX378','13CT3828','13CTS150','13стs150','13сT1234']]
  ]){
    for(const code of codes){
      const info=R.networkInfo({sap:code});
      assert.equal(info.name,name,code);assert.equal(info.kind,kind);assert.equal(info.source,'по SAP');
      const comment=R.networkInfo({sap:'СПИС',note:`Для магазина ${code}, без адреса`});
      assert.equal(comment.name,name,code);assert.equal(comment.source,'по примечанию');
      assert.equal(R.networkInfo({network:code}).name,name);
    }
  }
  for(const code of [' 13ctx379 ','САП: 13СТS155 / спис','SAP: 13 CT 0001']){
    assert.equal(R.networkInfo({sap:code,network:'Перекрёсток',note:'Перек'}).name,'Пятёрочка');
  }
  assert.equal(R.networkInfo({sap:'11CT0001',network:'Пятёрочка'}).name,'Перекрёсток');
  assert.equal(R.networkInfo({note:'13CTX379 или 13AB0001'}).name,'Пятёрочка');
  assert.equal(R.networkInfo({note:'Пятёрочка 13CT0001'}).name,'Пятёрочка');
  assert.equal(R.networkInfo({note:'13CTX379 или 11CT0001'}).name,'');
  assert.equal(R.networkInfo({note:'A13CTX379B'}).name,'');
});

test('network column and custom captions survive header relocation',()=>{
  const rows={1:{0:'SN',1:'Где числится/статус',2:'Сеть',3:'Комментарий'},2:{0:'DEMO-SN-001',1:'СПИС',2:'Пятёрочка',3:'  Store A\nDoor 2  '}};
  const g=R.guess(rows),config={...R.config(rows,g.columns,true,g.headerRow),titles:{sap:'Где числится/статус',note:'Комментарий склада'}};
  assert.equal(g.columns.network,2);assert.equal(R.parse(rows,config)[0].network,'Пятёрочка');
  const moved={1:{0:'Сеть',1:'Комментарий',2:'SN',3:'Где числится/статус'},2:{0:'Пятёрочка',1:rows[2][3],2:'DEMO-SN-001',3:'СПИС'}};
  const resolved=R.resolve(moved,config);assert.equal(resolved.titles.note,'Комментарий склада');assert.equal(R.parse(moved,resolved)[0].note,rows[2][3]);
});

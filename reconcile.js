/* Incoming store data stays attached to its own row, including duplicate serials. */
const Reconcile = (() => {
  const header = value => String(value??'').trim().toLowerCase().replace(/[\s\/_\\.\-:*№]+/g,'');
  function role(value) {
    const h=header(value);
    if(/^(sn|сн|serial|serialnumber|серийник|сери[а-я]*(номер|номера)?(sn)?)$/u.test(h))return 'serial';
    if(/^(sap|сап|sapмагазина|сапмагазина|sapкод|кодsap|кодмагазина|магазинsap|мвз(?:статус|истатус)?|кодмвз|местовозникновениязатрат(?:статус)?|гдечислитсястатус|гдечислится|статус)$/.test(h))return 'sap';
    if(/^(комментарий|комментарии|примечание|примечания|comment|comments|note|notes)/.test(h))return 'note';
    if(/^(сеть|сетьнаправление|торговаясеть|network|chain)$/.test(h))return 'network';
    if(/^(название|наименование|товар|модель|name|product)/.test(h))return 'name';
    return '';
  }
  const sapCode=value=>String(value??'').normalize('NFKC').toUpperCase().replace(/^\s*(?:SAP|САП)\s*[:№#]?\s*/u,'').replace(/[\s\u200B-\u200D\uFEFF]/g,'').replace(/[ХСМТУР]/g,c=>({'Х':'X','С':'C','М':'M','Т':'T','У':'Y','Р':'P'}[c]));
  function classifySap(value) {
    const code=sapCode(value);
    if(/^X0URSM2M(?:$|[\/;,])/u.test(code))return 'Ремонт';
    if(/^X0CTSM5U(?:$|[\/;,])/u.test(code)||code.startsWith('11'))return 'Перекрёсток';
    if(/^X0CTSM4M(?:$|[\/;,])/u.test(code)||code.startsWith('13'))return 'Пятёрочка';
    return '';
  }
  function namedNetworks(value) {
    const text=String(value??'').toLowerCase().replace(/ё/g,'е'),found=new Set();
    if(/(?:^|[^а-яa-z0-9])перек(?:рест[а-я]*|а|у|ом|е)?(?=$|[^а-яa-z0-9])/u.test(text))found.add('Перекрёсток');
    if(/(?:^|[^а-яa-z0-9])(?:пятероч[а-я]*|пятерк[а-я]*)(?=$|[^а-яa-z0-9])/u.test(text))found.add('Пятёрочка');
    if(/(?:^|[^а-яa-z0-9])чижик[а-я]*(?=$|[^а-яa-z0-9])/u.test(text))found.add('Чижик');
    // Keep code boundaries in free text, but use the same network rules as the SAP column.
    const codes=/(?:^|[^а-яa-z0-9])((?:11|13)(?:[cс][tт][a-zа-я0-9]*|[a-zа-я0-9]{4,})|x0ctsm5u|x0ctsm4m)(?=$|[^а-яa-z0-9])/gu;
    for(const [,code] of text.matchAll(codes))found.add(classifySap(code));
    return [...found];
  }
  function networkInfo(entry) {
    const known=classifySap(entry?.sap);
    let name=known,source=known?'по SAP':'';
    if(!name&&entry?.network?.trim()) {
      const explicit=entry.network.trim(),names=namedNetworks(explicit);
      if(!/^(?:[-—]+|не\s*(?:найден[ао]?|определен[ао]?|указан[ао]?)|нет)$/iu.test(explicit)) {
        name=/^ремонт$/iu.test(explicit)?'Ремонт':names.length===1?names[0]:explicit;source='из столбца «Сеть»';
      }
    }
    if(!name){const names=namedNetworks(entry?.note);if(names.length===1){name=names[0];source='по примечанию';}}
    const kind=({'Перекрёсток':'perek','Пятёрочка':'five','Ремонт':'repair','Чижик':'chizhik'})[name]||'unknown';
    return {name,kind,source:source||'Нет однозначного SAP, сети или названия в примечании'};
  }
  function guess(rows) {
    const rowNumbers=Object.keys(rows).map(Number).sort((a,b)=>a-b);
    const detected=rowNumbers.slice(0,30).find(r=>Object.values(rows[r]).some(v=>role(v)==='serial'));
    const headerRow=detected??rowNumbers[0]??1,values=rows[headerRow]||{};
    const columns={serial:null,name:null,sap:null,note:null,network:null};
    for(const [col,value] of Object.entries(values)){const r=role(value);if(r&&columns[r]===null)columns[r]=Number(col);}
    const all=[...new Set(Object.values(rows).flatMap(r=>Object.keys(r).map(Number)))].sort((a,b)=>a-b);
    if(columns.serial===null)columns.serial=all.length>=3?all[1]:all[0]??0;
    if(detected!==undefined&&columns.sap===null) {
      const reserved=new Set(Object.values(columns).filter(c=>c!==null));
      const samples=rowNumbers.filter(r=>r>headerRow&&String(rows[r][columns.serial]??'').trim()).slice(0,200);
      const candidates=all.filter(c=>!reserved.has(c)).filter(c=>{
        const values=samples.map(r=>String(rows[r][c]??'').trim()).filter(Boolean);
        const codeLike=v=>/^(?:(?:11|13)[A-Z]{2}[A-Z0-9]{2,}|X0(?:CTSM5U|CTSM4M|URSM2M))(?:$|[\/;,])/u.test(sapCode(v));
        const recognized=values.filter(v=>codeLike(v)||/^(?:СПИС|ПРОД|НЕ\s*НАЙДЕН[АО]?)$/iu.test(v)).length;
        return values.length>=2&&recognized>=2&&recognized/values.length>=.6&&values.some(codeLike);
      });
      if(candidates.length===1)columns.sap=candidates[0];
    }
    if(!detected&&all.length>=3){columns.name=all[0];columns.sap=all[2];columns.note=all[3]??null;}
    return {headerRow,skipHeader:detected!==undefined,columns};
  }
  function config(rows,columns,skipHeader,headerRow=guess(rows).headerRow) {
    const labels={};
    for(const field of ['serial','name','sap','note','network']) {
      const col=columns[field];labels[field]=col===null||col===undefined?'':String(rows[headerRow]?.[col]??'');
    }
    return {headerRow,skipHeader:!!skipHeader,columns:{...columns},labels};
  }
  function resolve(rows,saved) {
    if(!saved.skipHeader)return {...saved,columns:{...saved.columns}};
    const serialLabel=header(saved.labels?.serial),numbers=Object.keys(rows).map(Number).sort((a,b)=>a-b);
    const headerRow=numbers.slice(0,30).find(r=>Object.values(rows[r]).some(v=>header(v)===serialLabel));
    if(headerRow===undefined)throw Error('Заголовок столбца SN изменился. Подключите список заново и проверьте столбцы.');
    const values=rows[headerRow],columns={};
    for(const field of ['serial','name','sap','note','network']) {
      const old=saved.columns[field];
      if(old===null||old===undefined){columns[field]=null;continue;}
      const label=header(saved.labels[field]);
      if(header(values[old])===label){columns[field]=old;continue;}
      const found=Object.entries(values).filter(([,v])=>header(v)===label);
      if(found.length!==1)throw Error(`Столбец «${saved.labels[field]}» изменился. Подключите список заново.`);
      columns[field]=Number(found[0][0]);
    }
    return {...config(rows,columns,true,headerRow),titles:{...saved.titles}};
  }
  function clean(entry) {
    if(!entry)return null;
    return {query:String(entry.query??'').trim(),name:String(entry.name??''),sap:String(entry.sap??'').trim(),network:String(entry.network??''),note:String(entry.note??''),row:Number(entry.row)||null,cell:String(entry.cell??''),file:String(entry.file??''),sheet:String(entry.sheet??'')};
  }
  function parse(rows,settings,source={}) {
    const entries=[],columns=settings.columns;
    if(columns.serial===null||columns.serial===undefined)throw Error('Выберите столбец с SN.');
    for(const r of Object.keys(rows).map(Number).sort((a,b)=>a-b)) {
      if(settings.skipHeader&&r<=settings.headerRow)continue;
      const values=rows[r],query=String(values[columns.serial]??'').trim();
      if(!query)continue;
      const value=field=>columns[field]===null||columns[field]===undefined?'':String(values[columns[field]]??'');
      entries.push(clean({query,name:value('name'),sap:value('sap'),network:value('network'),note:value('note'),row:r,cell:(source.columnName?.(columns.serial)||String(columns.serial+1))+r,file:source.name||'',sheet:source.sheet||''}));
    }
    if(!entries.length)throw Error('В выбранном столбце нет серийных номеров.');
    if(entries.length>10000)throw Error('В списке больше 10 000 номеров. Разделите его или выберите другой лист.');
    return entries;
  }
  return {role,header,classifySap,networkInfo,guess,config,resolve,clean,parse};
})();

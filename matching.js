/* Suggestions for leading zeros and single-character differences. Exact matches take precedence. */
const SerialMatch = (() => {
  function oneEdit(query, stored) {
    if(Math.abs(query.length-stored.length)>1 || query===stored)return null;
    let i=0;
    while(i<Math.min(query.length,stored.length) && query[i]===stored[i])i++;
    if(query.length===stored.length) {
      if(query.slice(i+1)!==stored.slice(i+1))return null;
      return {type:'replace',position:i,queryChar:query[i],storedChar:stored[i],query,stored};
    }
    if(query.length===stored.length+1 && query.slice(i+1)===stored.slice(i))return {type:'extra',position:i,queryChar:query[i],storedChar:'',query,stored};
    if(stored.length===query.length+1 && query.slice(i)===stored.slice(i+1))return {type:'missing',position:i,queryChar:'',storedChar:stored[i],query,stored};
    return null;
  }
  function buildIndex(canonical) {
    const deleted=new Map(),withoutLeadingZeros=new Map();
    for(const key of canonical.keys()) {
      const body=key.replace(/^0+/,'');
      if(body.length>=5){
        if(!withoutLeadingZeros.has(body))withoutLeadingZeros.set(body,new Set());
        withoutLeadingZeros.get(body).add(key);
      }
      if(key.length<5)continue;
      for(let i=0;i<key.length;i++) {
        const fragment=key.slice(0,i)+key.slice(i+1);
        if(!deleted.has(fragment))deleted.set(fragment,new Set());
        deleted.get(fragment).add(key);
      }
    }
    return {canonical,deleted,withoutLeadingZeros};
  }
  function findLeadingZeros(index,query) {
    const body=query.replace(/^0+/,'');
    if(body.length<5)return [];
    const matches=[];
    for(const stored of index.withoutLeadingZeros.get(body)||[]) {
      if(query===stored)continue;
      const queryLength=Math.max(0,query.length-stored.length),storedLength=Math.max(0,stored.length-query.length);
      const difference={type:'leadingZeros',position:0,queryLength,storedLength,queryChar:query.slice(0,queryLength),storedChar:stored.slice(0,storedLength),query,stored};
      for(const record of index.canonical.get(stored)||[])matches.push({...record,difference});
    }
    return matches;
  }
  function find(index,query) {
    if(query.length<5)return [];
    const candidates=new Set(index.deleted.get(query)||[]);
    for(let i=0;i<query.length;i++) {
      const fragment=query.slice(0,i)+query.slice(i+1);
      if(index.canonical.has(fragment))candidates.add(fragment);
      for(const key of index.deleted.get(fragment)||[])if(key.length===query.length)candidates.add(key);
    }
    const matches=[];
    for(const key of candidates) {
      if(key.length<5)continue;
      const difference=oneEdit(query,key);
      if(difference)for(const record of index.canonical.get(key)||[])matches.push({...record,difference});
    }
    return matches;
  }
  function sortRows(rows,order) {
    if(order!=='asc' && order!=='desc')return rows;
    return [...rows].sort((a,b)=>{
      const av=a.record?.pallet,bv=b.record?.pallet;
      const aKnown=Number.isFinite(av),bKnown=Number.isFinite(bv);
      if(!aKnown || !bKnown)return aKnown?-1:bKnown?1:0;
      return order==='asc'?av-bv:bv-av;
    });
  }
  return {oneEdit,buildIndex,findLeadingZeros,find,sortRows};
})();

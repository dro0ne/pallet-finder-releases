const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const scope={};vm.createContext(scope);
vm.runInContext(fs.readFileSync(path.join(__dirname,'..','matching.js'),'utf8')+';globalThis.Match=SerialMatch;',scope);
const M=scope.Match;
function index(keys){return M.buildIndex(new Map(keys.map((key,i)=>[key,[{serial:key,pallet:i+1}]])));}
function names(found){return [...found].map(r=>r.serial).sort();}

test('one replacement, extra or missing character and accurate position',()=>{
  assert.equal(M.oneEdit('ABCX2345','ABC12345').type,'replace');
  assert.equal(M.oneEdit('ABCX2345','ABC12345').position,3);
  assert.equal(M.oneEdit('SABC12345','ABC12345').type,'extra');
  assert.equal(M.oneEdit('SABC12345','ABC12345').position,0);
  assert.equal(M.oneEdit('ABC1234','ABC12345').type,'missing');
  assert.equal(M.oneEdit('ABC1234','ABC12345').position,7);
  assert.equal(M.oneEdit('ABC12345','ABC12345'),null);
  assert.equal(M.oneEdit('ABXX2345','ABC12345'),null);
  assert.equal(M.oneEdit('ABC13245','ABC12345'),null);
});
test('visually similar Latin and Cyrillic are a visible single-character difference',()=>{
  const d=M.oneEdit('ABC12345','ABС12345');
  assert.equal(d.type,'replace');assert.equal(d.position,2);
  assert.equal(d.queryChar,'C');assert.equal(d.storedChar,'С');
});
test('all equally near records and duplicate serial occurrences are kept',()=>{
  const records=new Map([['ABC12345',[{serial:'ABC12345',pallet:2},{serial:'ABC12345',pallet:10}]],['ABC12346',[{serial:'ABC12346',pallet:3}]]]);
  const found=M.find(M.buildIndex(records),'ABC12349');
  assert.equal(found.length,3);assert.deepEqual([...found].map(r=>r.pallet),[2,10,3]);
  assert.equal(M.find(index(['ABC12']),'ABC1').length,0);
});
test('numeric sorting flattens different candidates and keeps unknown pallets last',()=>{
  const rows=[10,2,null,1,20,null].map((pallet,i)=>({record:pallet===null?null:{pallet},id:i}));
  assert.deepEqual([...M.sortRows(rows,'asc')].map(r=>r.record?.pallet??null),[1,2,10,20,null,null]);
  assert.deepEqual([...M.sortRows(rows,'desc')].map(r=>r.record?.pallet??null),[20,10,2,1,null,null]);
  assert.deepEqual(rows.map(r=>r.record?.pallet??null),[10,2,null,1,20,null]);
});

test('leading zero suggestions work in either direction and preserve all pallets',()=>{
  const built=M.buildIndex(new Map([
    ['ABC12345',[{serial:'ABC12345',pallet:2},{serial:'ABC12345',pallet:10}]],
    ['0ABC12345',[{serial:'0ABC12345',pallet:3}]],
    ['0000ABC12345',[{serial:'0000ABC12345',pallet:4}]]
  ]));
  const found=M.findLeadingZeros(built,'00ABC12345');
  assert.deepEqual([...found].map(r=>r.pallet),[2,10,3,4]);
  assert.equal(found[0].difference.queryChar,'00');
  assert.equal(found[2].difference.queryChar,'0');
  assert.equal(found[3].difference.storedChar,'00');
  assert.equal(M.findLeadingZeros(index(['00ABC12345']),'ABC12345')[0].difference.storedLength,2);
  assert.equal(M.findLeadingZeros(index(['12345678']),'00012345678')[0].difference.queryLength,3);
  assert.deepEqual(names(M.findLeadingZeros(index(['00123456']),'000123456')),['00123456']);
});

test('leading zeros do not erase internal zeros, arbitrary prefixes or other differences',()=>{
  for(const [query,stored] of [['00ABC12345','ABC12346'],['ABC0012345','ABC12345'],['10ABC12345','ABC12345'],['00000','000000'],['00ABC','ABC'],['ABC12345','ABC12345']]){
    assert.equal(M.findLeadingZeros(index([stored]),query).length,0,query+' / '+stored);
  }
});
test('indexed candidates agree with independent Levenshtein distance',()=>{
  let state=12345;
  const next=()=>{state=(state*1664525+1013904223)>>>0;return state;};
  const alphabet='ABCD012345';
  const word=()=>Array.from({length:5+next()%6},()=>alphabet[next()%alphabet.length]).join('');
  const keys=[...new Set(Array.from({length:400},word))];
  function distance(a,b){let previous=Array.from({length:b.length+1},(_,i)=>i);for(let i=1;i<=a.length;i++){const row=[i];for(let j=1;j<=b.length;j++)row[j]=Math.min(row[j-1]+1,previous[j]+1,previous[j-1]+(a[i-1]===b[j-1]?0:1));previous=row;}return previous[b.length];}
  const built=index(keys);
  for(let i=0;i<100;i++){
    const stored=keys[next()%keys.length],pos=next()%stored.length;
    const query=i%3===0?stored.slice(0,pos)+'Z'+stored.slice(pos+1):i%3===1?'Z'+stored:stored.slice(0,pos)+stored.slice(pos+1);
    const expected=query.length<5?[]:keys.filter(k=>distance(query,k)===1).sort();
    assert.deepEqual(names(M.find(built,query)),expected,query);
  }
});

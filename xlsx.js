/* Minimal OOXML reader. Everything stays on this computer; no external libraries. */
const Excel = (() => {
  const decoder = new TextDecoder('utf-8');
  const nodes = (root, tag) => Array.from(root.getElementsByTagNameNS('*', tag));
  const parse = text => {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (nodes(doc, 'parsererror').length) throw Error('Повреждён XML внутри Excel. Пересохраните книгу в формате XLSX.');
    return doc;
  };
  const colIndex = ref => {
    let n = 0;
    for (const c of ref.replace(/[0-9]/g, '')) n = n * 26 + c.charCodeAt(0) - 64;
    return n - 1;
  };
  // Excel stores many serials as 1.0570184085E11 or 117664.0. Expand as text,
  // without Number() so long identifiers never pass through floating-point rounding.
  function decimalText(value) {
    const m=String(value).match(/^([+-]?)(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i);
    if(!m)return value;
    const exp=Number(m[4]||0);
    if(Math.abs(exp)>1000)throw Error('Недопустимый числовой формат в Excel. Сохраните серийники как текст.');
    const digits=m[2]+(m[3]||''), point=m[2].length+exp;
    let result=point<=0?'0.'+'0'.repeat(-point)+digits:point>=digits.length?digits+'0'.repeat(point-digits.length):digits.slice(0,point)+'.'+digits.slice(point);
    const parts=result.split('.');parts[0]=parts[0].replace(/^0+(?=\d)/,'');
    const fraction=(parts[1]||'').replace(/0+$/,'');
    return (m[1]==='-'?'-':'')+parts[0]+(fraction?'.'+fraction:'');
  }
  async function open(file) {
    if (file.size > 40 * 1024 * 1024) throw Error('Размер книги больше 40 МБ. Сохраните нужный лист в отдельную книгу.');
    const buffer = await file.arrayBuffer(), view = new DataView(buffer), bytes = new Uint8Array(buffer);
    let end = bytes.length - 22;
    while (end >= Math.max(0, bytes.length - 65557) && view.getUint32(end, true) !== 0x06054b50) end--;
    if (end < Math.max(0, bytes.length - 65557)) throw Error('Это не XLSX-книга. Старый XLS сохраните как XLSX.');
    const count = view.getUint16(end + 10, true), files = new Map();
    let p = view.getUint32(end + 16, true), total = 0;
    for (let i = 0; i < count; i++) {
      if (p + 46 > bytes.length || view.getUint32(p, true) !== 0x02014b50) throw Error('Повреждён архив XLSX.');
      const method = view.getUint16(p + 10, true), size = view.getUint32(p + 20, true), unpacked = view.getUint32(p + 24, true);
      const nl = view.getUint16(p + 28, true), el = view.getUint16(p + 30, true), cl = view.getUint16(p + 32, true);
      const offset = view.getUint32(p + 42, true), name = decoder.decode(bytes.subarray(p + 46, p + 46 + nl));
      total += unpacked;
      if (total > 180 * 1024 * 1024) throw Error('Слишком большая распакованная книга. Сохраните нужный лист отдельно.');
      files.set(name, {method, size, offset});
      p += 46 + nl + el + cl;
    }
    const cache = new Map();
    async function read(name) {
      if (cache.has(name)) return cache.get(name);
      const f = files.get(name);
      if (!f) throw Error('В книге отсутствует ' + name);
      const o = f.offset;
      if (o + 30 > bytes.length || view.getUint32(o, true) !== 0x04034b50) throw Error('Повреждён файл внутри XLSX.');
      const start = o + 30 + view.getUint16(o + 26, true) + view.getUint16(o + 28, true);
      if (start + f.size > bytes.length) throw Error('Неполный файл XLSX.');
      let raw = bytes.slice(start, start + f.size);
      if (f.method === 8) {
        try { raw = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer()); }
        catch { throw Error('Не удалось распаковать XLSX. Используйте актуальный Microsoft Edge или Chrome.'); }
      } else if (f.method !== 0) throw Error('Неподдерживаемое сжатие XLSX.');
      const result = decoder.decode(raw);
      cache.set(name, result);
      return result;
    }
    const wb = parse(await read('xl/workbook.xml')), rels = parse(await read('xl/_rels/workbook.xml.rels'));
    const targets = new Map(nodes(rels, 'Relationship').map(r => [r.getAttribute('Id'), r.getAttribute('Target')]));
    const sheets = nodes(wb, 'sheet').map(s => {
      const id = s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
      let target = targets.get(id) || '';
      target = target.startsWith('/') ? target.slice(1) : 'xl/' + target;
      const parts = [];
      for (const x of target.split('/')) { if (x === '..') parts.pop(); else if (x && x !== '.') parts.push(x); }
      return {name: s.getAttribute('name'), path: parts.join('/')};
    });
    let strings;
    async function rows(index) {
      if (!strings) strings = files.has('xl/sharedStrings.xml') ? nodes(parse(await read('xl/sharedStrings.xml')), 'si').map(si => nodes(si, 't').map(t => t.textContent).join('')) : [];
      const doc = parse(await read(sheets[index].path)), result = {};
      for (const row of nodes(doc, 'row')) {
        const values = {};
        for (const c of nodes(row, 'c')) {
          const type = c.getAttribute('t'), v = nodes(c, 'v')[0]?.textContent;
          let text = type === 'inlineStr' ? nodes(c, 't').map(t => t.textContent).join('') : type === 's' ? strings[Number(v)] : v;
          if((!type || type==='n') && text!==undefined)text=decimalText(text);
          if (text !== undefined && text !== '') values[colIndex(c.getAttribute('r'))] = text;
        }
        if (Object.keys(values).length) result[Number(row.getAttribute('r'))] = values;
      }
      return result;
    }
    return {sheets, rows};
  }
  return {open, colIndex};
})();

"""Read only cell values from one exported sheet, outside the browser UI thread."""
import hashlib
import io
import json
import posixpath
from decimal import Decimal
from xml.etree import ElementTree as ET
from zipfile import ZipFile

NS='{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
REL='{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'


def sheet_values(data,sheet_name):
    with ZipFile(io.BytesIO(data)) as book:
        if sum(f.file_size for f in book.infolist())>180*1024*1024:
            raise ValueError('Слишком большая книга. Сохраните нужный лист отдельно.')
        workbook=ET.fromstring(book.read('xl/workbook.xml'))
        relationships=ET.fromstring(book.read('xl/_rels/workbook.xml.rels'))
        targets={r.get('Id'):r.get('Target') for r in relationships}
        sheet=next((s for s in workbook.iter(NS+'sheet') if s.get('name')==sheet_name),None)
        if sheet is None:raise ValueError('Выбранный лист удалён или переименован. Подключите таблицу заново.')
        target=targets.get(sheet.get(REL+'id'),'')
        path=target.lstrip('/') if target.startswith('/') else posixpath.normpath('xl/'+target)
        strings=[]
        if 'xl/sharedStrings.xml' in book.namelist():
            with book.open('xl/sharedStrings.xml') as stream:
                for _,item in ET.iterparse(stream,events=('end',)):
                    if item.tag==NS+'si':
                        strings.append(''.join(n.text or '' for n in item.iter(NS+'t')));item.clear()
        rows={}
        with book.open(path) as stream:
            for _,row in ET.iterparse(stream,events=('end',)):
                if row.tag!=NS+'row':continue
                values={}
                for cell in row:
                    if cell.tag!=NS+'c':continue
                    kind=cell.get('t');v=cell.find(NS+'v')
                    text=v.text if v is not None else None
                    if kind=='inlineStr':text=''.join(n.text or '' for n in cell.iter(NS+'t'))
                    elif kind=='s':text=strings[int(text)] if text is not None else None
                    elif text is not None and kind in (None,'n'):
                        number=Decimal(text)
                        if abs(number.adjusted())>1000:raise ValueError('Недопустимый числовой формат серийника.')
                        text=format(number,'f')
                        if '.' in text:text=text.rstrip('0').rstrip('.')
                    if text is None or text=='':continue
                    letters=''.join(c for c in cell.get('r','') if 'A'<=c<='Z');col=0
                    for c in letters:col=col*26+ord(c)-64
                    if col:values[str(col-1)]=text
                if values:rows[str(int(row.get('r','1')))]=values
                row.clear()
        return rows


def signature(name,sheet,rows):
    return hashlib.sha256(json.dumps([name,sheet,rows],ensure_ascii=False,separators=(',',':'),sort_keys=True).encode()).hexdigest()

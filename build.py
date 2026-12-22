"""Build the public app without a bundled database by default."""
import argparse
import json
from pathlib import Path
from app_updater import CURRENT_VERSION

ROOT = Path(__file__).parent
DEFAULT_SHEET = 'Скан товаров для опалечивания'


def build(source=None):
    payload = {'name': 'База не подключена', 'sheet': DEFAULT_SHEET, 'rows': {}, 'empty': True}
    if source:
        from openpyxl import load_workbook
        workbook = load_workbook(source, read_only=True, data_only=True)
        sheet = next(s for s in workbook if s.title == DEFAULT_SHEET)
        rows = {}
        for r, values in enumerate(sheet.values, 1):
            cells = {str(c): str(int(v) if isinstance(v, float) and v.is_integer() else v) for c, v in enumerate(values) if v is not None}
            if cells:
                rows[str(r)] = cells
        workbook.close()
        payload = {'name': source.name, 'sheet': sheet.title, 'rows': rows}
    html = (ROOT / 'index.html').read_text(encoding='utf-8')
    for placeholder, filename in [('APP_CSS', 'styles.css'), ('XLSX_JS', 'xlsx.js'), ('MATCH_JS', 'matching.js'), ('RECONCILE_JS', 'reconcile.js'), ('LOCAL_STATE_JS','local-state.js'), ('HISTORY_JS','history.js'), ('PROGRESS_JS', 'progress.js'), ('APP_JS', 'app.js'), ('GOOGLE_JS', 'google.js'), ('INCOMING_GOOGLE_JS', 'incoming-google.js'), ('UPDATER_JS','updater.js'), ('TEAM_JS','team.js'), ('TEAM_CSS','team.css')]:
        html = html.replace('/* ' + placeholder + ' */', (ROOT / filename).read_text(encoding='utf-8'))
    html = html.replace('/* SEED_DATA */', json.dumps(payload, ensure_ascii=False).replace('<', '\\u003c'))
    html = html.replace('/* APP_VERSION */',CURRENT_VERSION)
    output = ROOT / 'Поиск палет.html'
    output.write_text(html, encoding='utf-8')
    print(json.dumps({'output': str(output), 'bundled_database': not payload.get('empty', False), 'bytes': output.stat().st_size}, ensure_ascii=True))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--workbook', type=Path, help='Optional database for a private build. Omit for public releases.')
    build(parser.parse_args().workbook)

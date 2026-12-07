"""Loopback-only bridge for Google Sheets exports; never authenticates or edits files."""
import json
import re
import socket
import threading
import time
from email.message import Message
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

HOST, PORT = '127.0.0.1', 8874
APP_ID = 'pallet-finder-google-v1'
MAX_BYTES = 40 * 1024 * 1024
ALLOWED_ORIGINS = {'null', f'http://127.0.0.1:{PORT}', f'http://localhost:{PORT}'}
slots = threading.BoundedSemaphore(2)


class AccessError(Exception):
    pass


class GoogleRedirects(HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, message, headers, new_url):
        parts = urlsplit(new_url)
        host = parts.hostname or ''
        if parts.scheme != 'https' or not (host == 'docs.google.com' or host.endswith('.googleusercontent.com')):
            raise AccessError('Google не разрешил чтение. Нужен доступ «Все, у кого есть ссылка → Читатель».')
        return super().redirect_request(request, fp, code, message, headers, new_url)


def download_workbook(sheet_id, resource_key=''):
    if not isinstance(sheet_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{20,200}', sheet_id):
        raise ValueError('Некорректная ссылка Google-таблицы.')
    if not isinstance(resource_key, str) or (resource_key and not re.fullmatch(r'[A-Za-z0-9_-]{1,200}', resource_key)):
        raise ValueError('Некорректный ключ доступа в ссылке.')
    # Construct the URL ourselves: no arbitrary hosts, ports, credentials or URLs.
    url = f'https://docs.google.com/spreadsheets/d/{sheet_id}/export?format=xlsx&_pf={time.time_ns()}'
    if resource_key:
        url += '&resourcekey=' + quote(resource_key, safe='')
    request = Request(url, headers={'User-Agent': 'PalletFinder/1.0'})
    opener = build_opener(GoogleRedirects())
    with opener.open(request, timeout=25) as response:
        if int(response.headers.get('Content-Length', 0)) > MAX_BYTES:
            raise ValueError('Книга больше 40 МБ. Выделите складские данные в отдельную таблицу.')
        data = response.read(MAX_BYTES + 1)
        if len(data) > MAX_BYTES:
            raise ValueError('Книга больше 40 МБ. Выделите складские данные в отдельную таблицу.')
        if not data.startswith(b'PK\x03\x04'):
            raise AccessError('Google не отдал таблицу. Проверьте ссылку и доступ «Все, у кого есть ссылка → Читатель».')
        header = Message()
        header['Content-Disposition'] = response.headers.get('Content-Disposition', '')
        name = header.get_filename() or 'Google Таблица.xlsx'
        return data, str(name).replace('\r', '').replace('\n', '')[:300]


class Handler(BaseHTTPRequestHandler):
    server_version = 'PalletFinder/1.0'

    def log_message(self, *args):
        pass

    def allowed(self):
        host = self.headers.get('Host', '')
        return host in {f'127.0.0.1:{PORT}', f'localhost:{PORT}'} and self.headers.get('Origin') in ALLOWED_ORIGINS | {None}

    def end_headers(self):
        origin = self.headers.get('Origin')
        if origin in ALLOWED_ORIGINS:
            self.send_header('Access-Control-Allow-Origin', origin)
            self.send_header('Vary', 'Origin')
            self.send_header('Access-Control-Allow-Methods', 'POST, GET, OPTIONS')
            self.send_header('Access-Control-Allow-Headers', 'Content-Type')
            self.send_header('Access-Control-Expose-Headers', 'X-Spreadsheet-Name')
            self.send_header('Access-Control-Allow-Private-Network', 'true')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        super().end_headers()

    def json(self, status, value):
        data = json.dumps(value, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        if not self.allowed():
            self.json(403, {'error': 'Недопустимый источник запроса.'})
            return
        self.send_response(204)
        self.send_header('Content-Length', '0')
        self.end_headers()

    def do_GET(self):
        if not self.allowed():
            self.json(403, {'error': 'Недопустимый источник запроса.'})
        elif self.path == '/health':
            self.json(200, {'app': APP_ID})
        else:
            self.json(404, {'error': 'Неизвестный запрос.'})

    def do_POST(self):
        if not self.allowed():
            self.json(403, {'error': 'Недопустимый источник запроса.'})
            return
        if self.path != '/api/google-sheet':
            self.json(404, {'error': 'Неизвестный запрос.'})
            return
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 < length <= 4096:
                raise ValueError('Некорректный запрос.')
            payload = json.loads(self.rfile.read(length))
            if not isinstance(payload, dict):
                raise ValueError('Некорректный запрос.')
            if not slots.acquire(blocking=False):
                self.json(429, {'error': 'Уже идёт загрузка таблицы. Повторите через несколько секунд.'})
                return
            try:
                data, name = download_workbook(payload.get('id'), payload.get('resourceKey', ''))
            finally:
                slots.release()
            self.send_response(200)
            self.send_header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
            self.send_header('X-Spreadsheet-Name', quote(name, safe=''))
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        except (ValueError, json.JSONDecodeError) as error:
            self.json(400, {'error': str(error)})
        except AccessError as error:
            self.json(403, {'error': str(error)})
        except HTTPError as error:
            message = 'Таблица недоступна. Проверьте ссылку и доступ «Все, у кого есть ссылка → Читатель».' if error.code in (401, 403, 404) else 'Google временно не отвечает. Повторите обновление позже.'
            self.json(403 if error.code in (401, 403, 404) else 502, {'error': message})
        except (TimeoutError, socket.timeout, URLError, OSError):
            self.json(502, {'error': 'Не удалось связаться с Google. Проверьте интернет и повторите обновление.'})


def main():
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    server.daemon_threads = True
    server.serve_forever()


if __name__ == '__main__':
    main()

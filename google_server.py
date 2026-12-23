"""Loopback-only bridge for Google Sheets exports; never authenticates or edits files."""
import json
import re
import socket
import threading
import time
from collections import OrderedDict
from datetime import datetime, timezone
from email.message import Message
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from google_rows import sheet_values, signature
import app_updater
import state_store
import team_check

HOST, PORT = '127.0.0.1', 8875
APP_ID = 'pallet-finder-google-v2'
MAX_BYTES = 40 * 1024 * 1024
ALLOWED_ORIGINS = {'null', f'http://127.0.0.1:{PORT}', f'http://localhost:{PORT}'}
slots = threading.BoundedSemaphore(2)
book_cache=OrderedDict()
book_locks={}
cache_lock=threading.Lock()


class WindowSessions:
    """Stop the bridge when its last window closes, allowing a short reload grace."""
    def __init__(self):
        self.lock=threading.Lock();self.sessions={};self.changed=time.monotonic();self.seen=False

    def touch(self,token,action,now=None):
        if not isinstance(token,str) or not re.fullmatch(r'[a-zA-Z0-9-]{16,80}',token) or action not in ('open','ping','close'):
            raise ValueError('Некорректный идентификатор окна.')
        now=time.monotonic() if now is None else now
        with self.lock:
            if action=='close':self.sessions.pop(token,None)
            else:self.sessions[token]=now;self.seen=True
            self.changed=now

    def expired(self,now=None):
        now=time.monotonic() if now is None else now
        with self.lock:
            self.sessions={key:last for key,last in self.sessions.items() if now-last<180}
            return not self.sessions and now-self.changed>(3 if self.seen else 60)


def should_stop(sessions, windows_open=None):
    if not sessions.expired():
        return False
    # A minimized or frozen browser can suspend timers for minutes. Require
    # the standalone Windows window to be gone as well as an expired lease.
    if windows_open is not None:
        try:
            if windows_open():
                return False
        except OSError:
            pass
    return True


def watch_windows(server, windows_open=None):
    server.window_sessions=WindowSessions()
    def watch():
        while not should_stop(server.window_sessions,windows_open):
            time.sleep(1)
        server.shutdown()
    threading.Thread(target=watch,daemon=True,name='Window lifetime').start()


class AccessError(Exception):
    pass


class GoogleRedirects(HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, message, headers, new_url):
        parts = urlsplit(new_url)
        host = parts.hostname or ''
        if parts.scheme != 'https' or not (host == 'docs.google.com' or host.endswith('.googleusercontent.com')):
            raise AccessError('Google не разрешил чтение. Нужен доступ «Все, у кого есть ссылка → Читатель».')
        return super().redirect_request(request, fp, code, message, headers, new_url)


def _download_workbook(sheet_id, resource_key='', progress=None):
    if not isinstance(sheet_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{20,200}', sheet_id):
        raise ValueError('Некорректная ссылка Google-таблицы.')
    if not isinstance(resource_key, str) or (resource_key and not re.fullmatch(r'[A-Za-z0-9_-]{1,200}', resource_key)):
        raise ValueError('Некорректный ключ доступа в ссылке.')
    # Construct the URL ourselves: no arbitrary hosts, ports, credentials or URLs.
    url = f'https://docs.google.com/spreadsheets/d/{sheet_id}/export?format=xlsx'
    if resource_key:
        url += '&resourcekey=' + quote(resource_key, safe='')
    request = Request(url, headers={'User-Agent': 'PalletFinder/2.0', 'Cache-Control':'no-cache'})
    opener = build_opener(GoogleRedirects())
    with opener.open(request, timeout=25) as response:
        total = int(response.headers.get('Content-Length') or 0)
        too_large = 'Книга больше 40 МБ. Выделите складские данные в отдельную таблицу.'
        if total > MAX_BYTES:
            raise ValueError(too_large)
        if progress:progress('download',0,total)
        chunks, size = [], 0
        while chunk := response.read(128 * 1024):
            size += len(chunk)
            if size > MAX_BYTES:
                raise ValueError(too_large)
            chunks.append(chunk)
            if progress:progress('download',size,total)
        data = b''.join(chunks)
        if not data.startswith(b'PK\x03\x04'):
            raise AccessError('Google не отдал таблицу. Проверьте ссылку и доступ «Все, у кого есть ссылка → Читатель».')
        header = Message()
        header['Content-Disposition'] = response.headers.get('Content-Disposition', '')
        name = header.get_filename() or 'Google Таблица.xlsx'
        return data, str(name).replace('\r', '').replace('\n', '')[:300]


def download_workbook(sheet_id,resource_key='',force=False,progress=None):
    if not isinstance(sheet_id,str) or not re.fullmatch(r'[A-Za-z0-9_-]{20,200}',sheet_id):raise ValueError('Некорректная ссылка Google-таблицы.')
    if not isinstance(resource_key,str):raise ValueError('Некорректный ключ доступа.')
    key=(sheet_id,resource_key);requested=time.time()
    with cache_lock:lock=book_locks.setdefault(key,threading.Lock())
    with lock:
        with cache_lock:
            cached=book_cache.get(key)
            if cached and ((not force and time.time()-cached['time']<15) or cached['time']>=requested):return cached['data'],cached['name']
        data,name=_download_workbook(sheet_id,resource_key,progress)
        with cache_lock:
            book_cache[key]={'data':data,'name':name,'time':time.time(),'parsed':{}}
            book_cache.move_to_end(key)
            while len(book_cache)>4 or sum(len(v['data']) for v in book_cache.values())>80*1024*1024:book_cache.popitem(last=False)
        return data,name


def selected_values(sheet_id,resource_key,sheet,previous,force=False,progress=None):
    if not isinstance(sheet,str) or not 1<=len(sheet)<=200:raise ValueError('Выберите лист Google-таблицы.')
    if progress:progress('connect')
    data,name=download_workbook(sheet_id,resource_key,force,progress)
    if progress:progress('read')
    with cache_lock:
        cached=book_cache.get((sheet_id,resource_key));parsed=cached['parsed'].get(sheet) if cached else None
        fetched=cached['time'] if cached else time.time()
    if parsed is None:
        rows=sheet_values(data,sheet);name=name.removesuffix('.xlsx');parsed={'rows':rows,'signature':signature(name,sheet,rows),'name':name}
        with cache_lock:
            current=book_cache.get((sheet_id,resource_key))
            if current and current['data'] is data:current['parsed'][sheet]=parsed
    result={'signature':parsed['signature'],'name':parsed['name'],'sheet':sheet,'fetchedAt':datetime.fromtimestamp(fetched,timezone.utc).isoformat(),'unchanged':previous==parsed['signature']}
    if not result['unchanged']:result['rows']=parsed['rows']
    return result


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

    # A client can request progress frames followed by a single result or error.
    # Older windows still receive the original JSON response and status code.
    def write_frame(self, frame):
        if getattr(self,'disconnected',False):return
        try:
            self.wfile.write(json.dumps(frame,ensure_ascii=False).encode('utf-8') + b'\n')
            self.wfile.flush()
        except OSError:
            # Losing the display must not interrupt verification or a pending restart.
            self.disconnected=True

    def progress(self, phase, received=0, total=0):
        if self.headers.get('Accept')!='application/x-ndjson':return
        if not getattr(self,'streaming',False):
            self.close_connection=True
            self.send_response(200)
            self.send_header('Content-Type','application/x-ndjson; charset=utf-8')
            self.send_header('Connection','close')
            self.end_headers()
            self.streaming=True
        self.write_frame({'phase':phase,'received':received,'total':total})

    def json(self, status, value):
        if getattr(self,'streaming',False):
            self.write_frame({'result':value} if status<400 else value)
            return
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
            self.json(200, {'app': APP_ID,'version':app_updater.CURRENT_VERSION})
        elif self.path=='/api/workspace' or self.path=='/api/history' or re.fullmatch(r'/api/history/\d+',self.path):
            try:
                store=state_store.StateStore()
                if self.path=='/api/workspace':data=store.current()
                elif self.path=='/api/history':data={'items':store.history()}
                else:data=store.get(int(self.path.rsplit('/',1)[1]))
                self.json(200,data)
            except ValueError as error:self.json(400,{'error':str(error)})
            except Exception:self.json(500,{'error':'Не удалось прочитать локальную историю. Данные не удалены.'})
        elif self.path in ('/api/app-update','/api/app-update?force=1'):
            try:self.json(200,app_updater.latest(force='force=1' in self.path))
            except Exception:self.json(502,{'error':'Не удалось проверить GitHub. Проверьте интернет и повторите позже.','currentVersion':app_updater.CURRENT_VERSION})
        else:
            self.json(404, {'error': 'Неизвестный запрос.'})

    def do_POST(self):
        if not self.allowed():
            self.json(403, {'error': 'Недопустимый источник запроса.'})
            return
        if self.path=='/api/team':
            team_check.handle(self)
            return
        if self.path=='/api/history/clear':
            try:
                length=int(self.headers.get('Content-Length','0'))
                if not 0<length<=1024:raise ValueError('Некорректный запрос очистки истории.')
                payload=json.loads(self.rfile.read(length))
                if not isinstance(payload,dict) or payload.get('confirmed') is not True:raise ValueError('Подтвердите очистку истории.')
                self.json(200,state_store.StateStore().clear_history())
            except (ValueError,TypeError):self.json(400,{'error':'Подтвердите очистку истории.'})
            except Exception:self.json(500,{'error':'Не удалось очистить историю. Повторите попытку.'})
            return
        if self.path in ('/api/workspace','/api/workspace-draft'):
            try:
                length=int(self.headers.get('Content-Length','0'))
                if not 0<length<=state_store.MAX_BYTES+4096:raise ValueError('Некорректный размер копии.')
                payload=json.loads(self.rfile.read(length))
                if self.path.endswith('-draft'):result=state_store.StateStore().save_draft(payload)
                else:result=state_store.StateStore().save(payload['state'],payload.get('reason','Автосохранение'))
                self.json(200,result)
            except (ValueError,TypeError,KeyError) as error:self.json(400,{'error':str(error)})
            except Exception:self.json(500,{'error':'Не удалось сохранить данные на компьютере. Скачайте резервную копию.'})
            return
        if self.path=='/api/app-session':
            try:
                length=int(self.headers.get('Content-Length','0'))
                if not 0<length<=512:raise ValueError('Некорректный запрос окна.')
                payload=json.loads(self.rfile.read(length))
                self.server.window_sessions.touch(payload.get('token'),payload.get('action'))
                self.json(200,{'ok':True})
            except (ValueError,TypeError,AttributeError):self.json(400,{'error':'Некорректный запрос окна.'})
            return
        if self.path=='/api/app-close':
            self.json(200,{'closing':True});threading.Timer(.6,self.server.shutdown).start();return
        if self.path=='/api/app-update/install':
            try:
                length=int(self.headers.get('Content-Length','0'))
                if not 0<=length<=1024:raise ValueError('Некорректный запрос обновления.')
                if length:self.rfile.read(length)
                version=app_updater.install(self.progress)
                self.json(200,{'installedVersion':version,'restarting':True})
                threading.Timer(.8,self.server.shutdown).start()
            except Exception as error:self.json(400,{'error':str(error)})
            return
        if self.path not in ('/api/google-sheet','/api/google-sheet/rows'):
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
                if self.path.endswith('/rows'):
                    result=selected_values(payload.get('id'),payload.get('resourceKey',''),payload.get('sheet'),payload.get('signature'),payload.get('force') is True,self.progress)
                    self.json(200,result);return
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

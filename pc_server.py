"""Temporary HTTPS access to the staff check page only. No desktop routes here."""
import atexit
import ctypes
from ctypes import wintypes
import gzip
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import subprocess
import tempfile
import threading
from http.client import HTTPException
from urllib.request import build_opener, HTTPRedirectHandler, Request

from pc_checks import Store, Problem

# Published Ed25519 host key, verified against https://localhost.run/docs/security
KNOWN_HOST = 'localhost.run ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAILVqOuSMnyeGDVO1lG6EaG5In/dXABCchhmHKkuRU2s9'
ADDRESS = re.compile(r'https://[a-z0-9-]{8,63}\.(?:app\.)?lhr\.life(?=[\s/]|$)')
ASSETS = {'/':('index.html','text/html'),'/check.css':('check.css','text/css'),'/check.js':('check.js','text/javascript')}
STATIC = Path(__file__).resolve().parent / 'worker_web'
UNAVAILABLE = ('Не удалось получить интернет-адрес. Задания на ПК сохранены. '
               'Проверьте, разрешён ли доступ к localhost.run в этой сети.')
PUBLIC_ERROR = ('ПК не получил проверочный запрос. Уточните у ИТ-специалиста, доступна ли ссылка HTTPS '
                'на домене lhr.life. Повторите подключение к тому же заданию.')


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class EmployeePage:
    def __init__(self, store):
        self.store = store
        self.origin = ''
        self.publication = secrets.token_hex(24)
        self.nonce = secrets.token_hex(24)
        self.check_path = '/ready/' + secrets.token_hex(24)
        self.files = {}
        for path,(name,mime) in ASSETS.items():
            raw = (STATIC/name).read_bytes()
            self.files[path] = (mime,raw,gzip.compress(raw,mtime=0))

    def __call__(self, env, start_response):
        from http import HTTPStatus
        headers = [('Cache-Control','private, no-store'),('Referrer-Policy','no-referrer'),
                   ('X-Content-Type-Options','nosniff'),('X-Frame-Options','DENY'),
                   ('Strict-Transport-Security','max-age=86400'),
                   ('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                    "connect-src 'self'; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")]

        def send(status, value, mime='application/json'):
            raw = value if isinstance(value,bytes) else json.dumps(value,ensure_ascii=False,separators=(',',':')).encode('utf-8')
            if mime=='application/json' and len(raw)>768 and 'gzip' in env.get('HTTP_ACCEPT_ENCODING',''):
                headers.append(('Content-Encoding','gzip'))
                raw = gzip.compress(raw,compresslevel=5,mtime=0)
            start_response(f'{status} {HTTPStatus(status).phrase}',headers+[
                ('Content-Type',mime+'; charset=utf-8'),('Content-Length',str(len(raw)))])
            return [raw]

        method,path = env.get('REQUEST_METHOD'),env.get('PATH_INFO')
        if not self.origin or env.get('HTTP_HOST') != self.origin[8:] or env.get('QUERY_STRING'):
            return send(404,{'error':'Адрес недоступен.'})
        if method=='GET' and path==self.check_path:
            return send(200,self.nonce.encode('ascii'),'text/plain')
        if method=='GET' and path in self.files:
            mime,raw,packed = self.files[path]
            if 'gzip' in env.get('HTTP_ACCEPT_ENCODING',''):
                headers.append(('Content-Encoding','gzip'))
                raw = packed
            return send(200,raw,mime)
        if method!='POST' or path!='/api/check':
            return send(404,{'error':'Страница не найдена.'})
        if env.get('HTTP_ORIGIN')!=self.origin or env.get('HTTP_AUTHORIZATION'):
            return send(403,{'error':'Откройте ссылку от руководителя.'})
        if env.get('CONTENT_TYPE','').split(';')[0] != 'application/json':
            return send(415,{'error':'Нужен JSON.'})
        try:
            n = int(env.get('CONTENT_LENGTH') or 0)
            if not 0<n<=4096:
                return send(413,{'error':'Слишком большой запрос.'})
            data = json.loads(env['wsgi.input'].read(n))
            if not isinstance(data,dict):
                raise ValueError()
            return send(200,self.store.worker(data,self.publication))
        except Problem as e:
            return send(e.status,{'error':str(e)})
        except (ValueError,TypeError,RecursionError):
            return send(400,{'error':'Некорректный запрос.'})
        except (OSError,sqlite3.Error):
            return send(503,{'error':'Сервис временно недоступен. Повторите попытку.'})


def bind_lifetime(process):
    """Stop the public forward even if Windows terminates the desktop abruptly."""
    if os.name != 'nt':
        return None
    kernel = ctypes.WinDLL('kernel32',use_last_error=True)
    handle = wintypes.HANDLE
    kernel.CreateJobObjectW.restype = handle
    job = kernel.CreateJobObjectW(None,None)
    if not job:
        raise OSError()
    job = handle(job)
    # JOBOBJECT_EXTENDED_LIMIT_INFORMATION begins with two LARGE_INTEGERs and LimitFlags.
    info = ctypes.create_string_buffer(144 if ctypes.sizeof(handle)==8 else 112)
    wintypes.DWORD.from_buffer(info,16).value = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if not (kernel.SetInformationJobObject(job,9,ctypes.byref(info),len(info))
            and kernel.AssignProcessToJobObject(job,handle(int(process._handle)))):
        kernel.CloseHandle(job)
        raise OSError()
    return job


class Publication:
    def __init__(self, store):
        self.page = EmployeePage(store)
        self.server = self.process = self.thread = self.job = self.work = None
        self.ready = threading.Event()
        self.stopping = threading.Event()
        self.address = ''

    def _serve(self, channels):
        from waitress import wasyncore
        try:
            while not self.stopping.is_set():
                wasyncore.loop(timeout=0.25,map=channels,count=1)
        finally:
            self.server.task_dispatcher.shutdown(timeout=2)
            wasyncore.close_all(map=channels,ignore_all=True)

    def _monitor(self):
        # Never pass along relay output, host details, or the user's SSH configuration.
        try:
            for raw in self.process.stdout:
                found = ADDRESS.search(raw.decode('utf8','replace'))
                if not found:
                    continue
                address = found.group(0)
                if self.address and address!=self.address:
                    break  # Expired address. Require an explicit action to publish again.
                self.address = self.page.origin = address
                self.ready.set()
        finally:
            self.page.origin = ''
            self.stopping.set()
            self.ready.set()
            if self.process.poll() is None:
                self.process.terminate()

    def online(self):
        return bool(self.page.origin and self.thread and self.thread.is_alive()
                    and self.process and self.process.poll() is None)

    def verify(self):
        if not self.online():
            return False
        url = self.address+self.page.check_path
        for delay in (0,1,2):
            if self.stopping.wait(delay) or not self.online():
                return False
            try:
                req = Request(url,headers={'User-Agent':'PalletFinder/Team','Cache-Control':'no-store'})
                with build_opener(NoRedirect()).open(req,timeout=6) as result:
                    if result.read(128)==self.page.nonce.encode('ascii') and self.online():
                        return True
            except (OSError,ValueError,HTTPException):
                continue
        return False

    def start(self):
        from waitress import create_server
        ssh = Path(os.environ.get('SystemRoot',r'C:\Windows'))/'System32'/'OpenSSH'/'ssh.exe'
        if not ssh.is_file():
            raise ValueError('Для интернет-ссылки нужен компонент Windows «Клиент OpenSSH». Обратитесь к ИТ-специалисту.')
        channels = {}
        self.server = create_server(self.page,host='127.0.0.1',port=0,map=channels,
                                    threads=5,connection_limit=64,max_request_body_size=8192,
                                    max_request_header_size=16384,channel_timeout=20,cleanup_interval=5,
                                    expose_tracebacks=False,ident='PalletFinder')
        self.thread = threading.Thread(target=self._serve,args=(channels,),daemon=True,name='Employee web')
        self.thread.start()
        self.work = tempfile.TemporaryDirectory(prefix='pf-check-',ignore_cleanup_errors=True)
        Path(self.work.name,'known_hosts').write_text(KNOWN_HOST+'\n',encoding='ascii')
        # Anonymous HTTP publishing. Never use keys, passwords, agents or a port from user input.
        args = [str(ssh),'-F','none','-T']
        for setting in ('BatchMode=yes','StrictHostKeyChecking=yes','UserKnownHostsFile=known_hosts',
                        'GlobalKnownHostsFile=none','HostKeyAlgorithms=ssh-ed25519','IdentityAgent=none',
                        'PubkeyAuthentication=no','PasswordAuthentication=no','ExitOnForwardFailure=yes',
                        'ConnectTimeout=12','ServerAliveInterval=20','ServerAliveCountMax=3'):
            args.extend(('-o',setting))
        args.extend(('-R','80:127.0.0.1:'+str(self.server.effective_port),'nokey@localhost.run'))
        self.process = subprocess.Popen(args,cwd=self.work.name,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,
                                       stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
        self.job = bind_lifetime(self.process)
        threading.Thread(target=self._monitor,daemon=True,name='Staff link status').start()
        if not self.ready.wait(24) or not self.online():
            raise ValueError(UNAVAILABLE)
        if not self.verify():
            raise ValueError(PUBLIC_ERROR)

    def stop(self):
        self.stopping.set()
        self.page.origin = ''
        if self.process is not None:
            if self.process.poll() is None:
                self.process.terminate()
            try:
                self.process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                self.process.kill()
            self.process.stdout.close()
        if self.job:
            ctypes.windll.kernel32.CloseHandle(self.job)
            self.job = None
        if self.thread and self.thread.is_alive():
            self.thread.join(timeout=3)
        if self.work:
            self.work.cleanup()

class DesktopHost:
    def __init__(self, path=None):
        self.store = Store(path)
        self.lock = threading.RLock()
        self.publisher = None

    def stop(self):
        with self.lock:
            if self.publisher:
                self.publisher.stop()
                self.publisher = None

    def owner(self, body):
        cmd = body.get('cmd')
        if cmd in ('list','create','profileCode'):
            return self.store.owner(body)
        if cmd=='read':
            current = self.publisher
            if current and current.online():
                return self.store.owner(body,current.page.publication,current.address)
            return self.store.owner(body)
        if cmd not in ('share','test','pause','close','delete'):
            raise ValueError('Неизвестная операция.')
        with self.lock:
            if cmd in ('pause','close','delete'):
                answer = self.store.owner(body)
                if self.publisher and not self.store.has_links(self.publisher.page.publication):
                    self.stop()
                return answer
            if cmd=='share':
                task = self.store.owner(dict(cmd='read',id=body.get('id'),after=0))['task']
                if task['closed']:
                    raise ValueError('Задание уже закрыто.')
            if self.publisher and not self.publisher.online():
                self.stop()
            if self.publisher is None:
                pending = Publication(self.store)
                try:
                    pending.start()
                except BaseException:
                    pending.stop()
                    raise
                self.publisher = pending
            elif not self.publisher.verify():
                raise ValueError(PUBLIC_ERROR)
            try:
                if cmd=='test':
                    return {'ok':True}
                return self.store.owner(body,self.publisher.page.publication,self.publisher.address)
            finally:
                if not self.store.has_links(self.publisher.page.publication):
                    self.stop()


_host = None
_lock = threading.Lock()


def call(body):
    global _host
    try:
        with _lock:
            if _host is None:
                _host = DesktopHost()
                atexit.register(_host.stop)
        return _host.owner(body)
    except sqlite3.Error:
        raise ValueError('Не удалось прочитать или сохранить задания на этом ПК. Проверьте место на диске и права профиля Windows.') from None
    except ImportError:
        raise ValueError('Компонент сервера недоступен. Обновите программу.') from None
    except OSError:
        raise ValueError('Не удалось запустить сервер на ПК. Проверьте права Windows и доступ к сети.') from None

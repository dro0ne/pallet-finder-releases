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
import time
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
        self.last_request = 0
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
        origin = self.origin
        if not origin or env.get('HTTP_HOST') != origin[8:] or env.get('QUERY_STRING'):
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
        if env.get('HTTP_ORIGIN')!=origin or env.get('HTTP_AUTHORIZATION'):
            return send(403,{'error':'Откройте ссылку от руководителя.'})
        if env.get('CONTENT_TYPE','').split(';')[0] != 'application/json':
            return send(415,{'error':'Нужен JSON.'})
        # An existing browser can reach the same host before the relay check finishes.
        if not self.publication:
            return send(503,{'error':'Восстанавливаем соединение.'})
        try:
            n = int(env.get('CONTENT_LENGTH') or 0)
            if not 0<n<=4096:
                return send(413,{'error':'Слишком большой запрос.'})
            data = json.loads(env['wsgi.input'].read(n))
            if not isinstance(data,dict):
                raise ValueError()
            reply = self.store.worker(data,self.publication,origin)
            self.last_request = time.monotonic()
            return send(200,reply)
        except Problem as e:
            # Only an explicit rejection by the task store may end a browser session.
            reason = {401:'session_ended',404:'link_closed'}.get(e.status,'request_failed')
            return send(e.status,{'error':str(e),'reason':reason})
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
        self.closed = False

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
                if self.stopping.is_set():
                    break
                # A free hostname may rotate on the same live connection.
                # Keep serving, and let the supervisor verify the new address.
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
        target = self.address
        url = target+self.page.check_path
        for delay in (0,1,2):
            if self.stopping.wait(delay) or not self.online():
                return False
            try:
                req = Request(url,headers={'User-Agent':'PalletFinder/Team','Cache-Control':'no-store'})
                with build_opener(NoRedirect()).open(req,timeout=6) as result:
                    if result.read(128)==self.page.nonce.encode('ascii') and self.online() and target==self.address:
                        return True
            except (OSError,ValueError,HTTPException):
                continue
        return False

    def _listen(self, port):
        from waitress import create_server
        channels = {}
        self.server = create_server(self.page,host='127.0.0.1',port=port,map=channels,
                                    threads=5,connection_limit=64,max_request_body_size=8192,
                                    max_request_header_size=16384,channel_timeout=20,cleanup_interval=5,
                                    expose_tracebacks=False,ident='PalletFinder')
        self.thread = threading.Thread(target=self._serve,args=(channels,),daemon=True,name='Employee web')
        self.thread.start()

    def start(self):
        ssh = Path(os.environ.get('SystemRoot',r'C:\Windows'))/'System32'/'OpenSSH'/'ssh.exe'
        if not ssh.is_file():
            raise ValueError('Для интернет-ссылки нужен компонент Windows «Клиент OpenSSH». Обратитесь к ИТ-специалисту.')
        self._listen(0)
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

    def cancel_start(self):
        self.stopping.set()
        self.ready.set()

    def stop(self):
        if self.closed:
            return
        self.closed=True
        self.cancel_start()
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

FIXED_PORT = 18876


def fixed_origin(raw):
    """Allow an HTTPS hostname only. The local staff listener is never user-selectable."""
    if raw == '':
        return ''
    value = raw.strip().lower().removesuffix('/') if isinstance(raw,str) else ''
    label = r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
    if (len(value)>261 or not re.fullmatch(r'https://(?:'+label+r'\.)+[a-z]{2,63}',value)
            or value.endswith(('.localhost','.local','.invalid'))):
        raise ValueError('Укажите постоянный HTTPS-адрес без порта и пути, например https://check.example.org.')
    return value


class FixedPublication(Publication):
    """Only serve staff over a preconfigured HTTPS frontend on this computer."""
    def __init__(self, store, origin):
        super().__init__(store)
        self.address = fixed_origin(origin)

    def start(self):
        try:
            self._listen(FIXED_PORT)
        except OSError:
            raise ValueError('Не удалось запустить страницу сотрудников на 127.0.0.1:18876. Проверьте, свободен ли порт.') from None
        self.page.origin = self.address
        if not self.verify():
            raise ValueError('Адрес не ведёт на этот ПК. Проверьте HTTPS и перенаправление на 127.0.0.1:18876 с исходным заголовком Host.')

    def online(self):
        return bool(self.page.origin and self.thread and self.thread.is_alive() and not self.stopping.is_set())


class DesktopHost:
    """One public address for the tasks explicitly shared during this app run."""
    def __init__(self, path=None):
        self.store = Store(path)
        self.fixed = fixed_origin(self.store.fixed_origin())
        self.lock = threading.RLock()
        self.publisher = None
        self.cancel = threading.Event()
        self.shared = set()
        self.notify = set()
        self.confirmed = ''
        self.reason = ''
        self.problem = ''
        self.revision = 0
        self.recovered_at = 0
        self.last_check = 0
        self.failed_checks = 0
        self.pending = None

    def stop(self):
        with self.lock:
            self.cancel.set()
            self.shared.clear()
            self.notify.clear()
            self.confirmed = self.reason = self.problem = ''
            self.recovered_at = 0
            self.failed_checks = 0
            if self.pending is not None:
                self.pending.cancel_start()
                self.pending = None
            if self.publisher:
                self.publisher.stop()
                self.publisher = None

    def _publisher(self):
        return FixedPublication(self.store,self.fixed) if self.fixed else Publication(self.store)

    def _phase(self):
        current = self.publisher
        if not current or not self.shared:
            return 'off'
        if not current.online():
            return 'reconnecting'
        if current.address != self.confirmed:
            return 'checking'
        return 'uncertain' if self.failed_checks else 'online'

    def _status(self, tid=None):
        phase = self._phase()
        alert = self.notify if phase == 'online' else self.shared
        return dict(phase=phase, fixed=self.fixed, changed=tid in self.notify if tid else bool(self.notify),
                    taskId=next(iter(alert),None), count=len(alert), revision=self.revision,
                    problem=self.problem, reason=self.reason, recoveredAt=self.recovered_at)

    def _accept(self, address, reason):
        if reason and (self.confirmed != address or reason=='connection'):
            self.recovered_at = time.time_ns()//1000000
        if self.confirmed and self.confirmed != address:
            self.notify = self.store.pending_links(self.publisher.page.publication,address) & self.shared
            self.revision += 1
        self.confirmed = address
        self.reason = reason
        self.problem = ''
        self.failed_checks = 0
        self.last_check = time.monotonic()

    def _watch(self, cancelled):
        attempts = 0
        while not cancelled.wait((2,5,15,30,60,120)[min(attempts,5)]):
            try:
                ok = self._check(cancelled)
            except Exception:
                # A failed check must not disable later attempts or expose private relay output.
                ok = False
                with self.lock:
                    if not cancelled.is_set():
                        self.problem = 'Проверка соединения прервалась. Повторим автоматически.'
            attempts = 0 if ok else attempts+1

    def _check(self, cancelled):
        with self.lock:
            current = self.publisher
            if cancelled.is_set() or not self.shared or current is None:
                return True
            online = current.online()
            address = current.address
            if online and address==self.confirmed:
                # Successful employee calls are also proof that the current address works.
                last = current.page.last_request
                if last>self.last_check:
                    self.last_check=last
                    self.failed_checks=0
                    self.problem=''
                if time.monotonic()-self.last_check < (45 if self.failed_checks else 120):
                    return True
            if not online:
                self.reason = 'connection'
                self.problem = 'Связь с сервисом прервалась.'
        # Network operations must never hold the owner lock during recovery.
        if not online:
            return self._reconnect(current,cancelled)
        ok = current.verify()
        with self.lock:
            if cancelled.is_set() or current is not self.publisher:
                return True
            if not current.online() or current.address!=address:
                return False
            if ok:
                if address!=self.confirmed:
                    self._accept(address,'address')
                else:
                    self.failed_checks=0
                    self.last_check=time.monotonic()
                    self.problem=''
                return True
            self.problem = 'Проверочный запрос пока не дошёл до ПК.'
            self.last_check=time.monotonic()
            self.failed_checks+=1
            # A local HTTPS timeout alone is not evidence that the tunnel is down.
            return False

    def _reconnect(self, previous, cancelled):
        with self.lock:
            if cancelled.is_set() or self.publisher is not previous or not self.shared:
                return True
            previous.stop()
            pending = self._publisher()
            pending.page.publication = ''
            self.pending = pending
        try:
            # Until verified the new endpoint has a fresh, empty publication.
            pending.start()
            with self.lock:
                if cancelled.is_set() or self.publisher is not previous or not self.shared:
                    return True
                if not pending.online():
                    return False
                pending.page.publication = previous.page.publication
                self.publisher = pending
                self._accept(pending.address,'connection')
                return True
        except (OSError,ValueError,HTTPException,subprocess.SubprocessError):
            with self.lock:
                if not cancelled.is_set():
                    self.problem='Не удалось восстановить связь. Повторим автоматически.'
            return False
        finally:
            with self.lock:
                if self.pending is pending:
                    self.pending=None
                if self.publisher is not pending:
                    pending.stop()

    def owner(self, body):
        cmd = body.get('cmd')
        if cmd in ('list','create','profileCode','removeMember','reopen'):
            return self.store.owner(body)
        with self.lock:
            tid = body.get('id')
            if cmd=='network':
                return self._status()
            if cmd=='connection':
                return {'origin':self.fixed,'busy':bool(self.shared)}
            if cmd=='configureConnection':
                if self.shared or self.publisher or self.pending:
                    raise ValueError('Сначала приостановите доступ ко всем заданиям на этом ПК.')
                new_origin = fixed_origin(body.get('origin'))
                self.store.set_fixed_origin(new_origin)
                self.fixed = new_origin
                return {'origin':self.fixed}
            if cmd=='rotateLink':
                if (tid not in self.shared or self._phase() not in ('online','uncertain')
                        or body.get('revision') != self.revision):
                    raise ValueError('Состояние доступа изменилось. Обновите задание и проверьте адрес.')
                result = self.store.owner(body,self.publisher.page.publication,self.confirmed)
                self.notify.discard(tid)
                result['network'] = self._status(tid)
                return result
            if cmd=='read':
                current = self.publisher
                if current is None or tid not in self.shared:
                    return self.store.owner(body)
                status = self._status(tid)
                origin = self.confirmed if status['phase'] in ('online','uncertain') else ''
                data = self.store.owner(body,current.page.publication,origin)
                data['task']['network'] = status
                return data
            if cmd in ('pause','close','delete'):
                answer = self.store.owner(body)
                self.shared.discard(tid)
                self.notify.discard(tid)
                if not self.shared:
                    self.stop()
                return answer
            if cmd not in ('share','test'):
                raise ValueError('Неизвестная операция.')
            if cmd=='share':
                task = self.store.owner(dict(cmd='read',id=tid,after=0))['task']
                if task['closed']:
                    raise ValueError('Задание уже закрыто.')
            if self.publisher is None:
                pending = self._publisher()
                try:
                    pending.start()
                except BaseException:
                    pending.stop()
                    raise
                self.publisher = pending
                self._accept(pending.address,'')
            elif self._phase() in ('checking','reconnecting'):
                raise ValueError('Восстанавливаем соединение. Дождитесь проверки нового адреса.')
            elif not self.publisher.verify():
                raise ValueError(PUBLIC_ERROR)
            try:
                if cmd=='test':
                    return {'ok':True,'fixed':self.fixed}
                result = self.store.owner(body,self.publisher.page.publication,self.confirmed)
                first = not self.shared
                self.shared.add(tid)
                if result.get('addressPending'):
                    self.notify.add(tid)
                if first:
                    self.cancel=threading.Event()
                    threading.Thread(target=self._watch,args=(self.cancel,),daemon=True,name='Staff link recovery').start()
                result['network'] = self._status(tid)
                return result
            finally:
                if not self.shared:
                    self.stop()


_host = None
_lock = threading.Lock()


def call(body):
    global _host
    try:
        with _lock:
            if _host is None:
                if body.get('cmd')=='network':
                    return {'phase':'off','changed':False}
                _host = DesktopHost()
                atexit.register(_host.stop)
        return _host.owner(body)
    except sqlite3.Error:
        raise ValueError('Не удалось прочитать или сохранить задания на этом ПК. Проверьте место на диске и права профиля Windows.') from None
    except ImportError:
        raise ValueError('Компонент сервера недоступен. Обновите программу.') from None
    except OSError:
        raise ValueError('Не удалось запустить сервер на ПК. Проверьте права Windows и доступ к сети.') from None

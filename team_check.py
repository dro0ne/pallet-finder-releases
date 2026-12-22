"""Owner-only bridge to the PalletFinder checklist service."""
import ctypes
from ctypes import wintypes
from contextlib import ExitStack
from functools import lru_cache
from http.client import HTTPException
import socket
import ssl
import sys
import threading
import hmac
import json
import re
import secrets
from urllib.error import HTTPError, URLError
from urllib.request import build_opener, HTTPRedirectHandler, Request, getproxies_environment

import state_store

HOST = 'palletfinder-check.ttxstm.chatgpt.site'
ORIGIN = 'https://' + HOST
WINDOW = secrets.token_hex(32)
_KEY_LOCK = threading.Lock()
MAX_BODY = 1100000
OPERATIONS = {'create', 'list', 'read', 'close', 'delete'}


class Blob(ctypes.Structure):
    _fields_ = [('size', wintypes.DWORD), ('data', ctypes.POINTER(ctypes.c_ubyte))]


def _protect(value, encrypt):
    source = Blob(len(value), (ctypes.c_ubyte * len(value)).from_buffer_copy(value))
    target = Blob()
    api = ctypes.WinDLL('crypt32', use_last_error=True)
    fn = api.CryptProtectData if encrypt else api.CryptUnprotectData
    if not fn(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(target)):
        raise OSError('Не удалось открыть ключ этого пользователя Windows.')
    try:
        return ctypes.string_at(target.data, target.size)
    finally:
        ctypes.windll.kernel32.LocalFree(target.data)


def _path():
    return state_store.directory() / 'team-owner.dat'


def has_owner():
    try:
        raw = _protect(_path().read_bytes(), False)
    except OSError:
        return False
    return re.fullmatch(b'[a-f0-9]{64}', raw) is not None


def _owner_key():
    """Keep the original 2.2.15 key, or provision one for this Windows profile."""
    path = _path()
    with _KEY_LOCK:
        if not path.exists():
            path.parent.mkdir(parents=True, exist_ok=True)
            sealed = _protect(secrets.token_hex(32).encode('ascii'), True)
            # Publish a complete key. On Windows rename refuses an existing file,
            # so concurrent launches cannot replace the winning profile key.
            tmp = path.with_suffix('.' + secrets.token_hex(12) + '.tmp')
            try:
                with tmp.open('xb') as f:
                    f.write(sealed)
                try:
                    tmp.rename(path)
                except FileExistsError:
                    pass
            finally:
                tmp.unlink(missing_ok=True)
        raw = _protect(path.read_bytes(), False)
    if not re.fullmatch(b'[a-f0-9]{64}', raw):
        raise ValueError('Не удалось прочитать ключ заданий. Проверьте профиль Windows.')
    return raw.decode('ascii')


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


# WinHTTP uses the active Windows proxy configuration, including automatic
# discovery and setup scripts. Keep a single destination for the manager key.
WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY = 4
WINHTTP_FLAG_SECURE = 0x00800000
WINHTTP_OPTION_DISABLE_FEATURE = 63
WINHTTP_DISABLE_REDIRECTS = 2
WINHTTP_QUERY_STATUS_CODE = 19
WINHTTP_QUERY_FLAG_NUMBER = 0x20000000
MAX_RESPONSE = 32 * 1024 * 1024


@lru_cache(maxsize=1)
def _winhttp():
    api = ctypes.WinDLL('winhttp.dll', use_last_error=True)
    ptr, text, n, ok = ctypes.c_void_p, wintypes.LPCWSTR, wintypes.DWORD, wintypes.BOOL
    def bind(name, result, *args):
        f = getattr(api, 'WinHttp' + name)
        f.argtypes, f.restype = args, result
    bind('Open', ptr, text, n, text, text, n)
    bind('SetTimeouts', ok, ptr, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int)
    bind('Connect', ptr, ptr, text, wintypes.WORD, n)
    bind('OpenRequest', ptr, ptr, text, text, text, text, ctypes.POINTER(text), n)
    bind('SetOption', ok, ptr, n, ptr, n)
    bind('SendRequest', ok, ptr, text, n, ptr, n, n, ctypes.c_size_t)
    bind('ReceiveResponse', ok, ptr, ptr)
    bind('QueryHeaders', ok, ptr, n, text, ptr, ptr, ptr)
    bind('ReadData', ok, ptr, ptr, n, ptr)
    bind('CloseHandle', ok, ptr)
    return api


def _windows_post(req, timeout):
    api = _winhttp()
    def check(value):
        if not value:
            raise ctypes.WinError(ctypes.get_last_error())
        return value

    with ExitStack() as stack:
        def handle(value):
            stack.callback(api.WinHttpCloseHandle, check(value))
            return value
        session = handle(api.WinHttpOpen('PalletFinder/Team', WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
                                         None, None, 0))
        ms = timeout * 1000
        check(api.WinHttpSetTimeouts(session, min(ms, 5000), min(ms, 8000), ms, ms))
        connection = handle(api.WinHttpConnect(session, HOST, 443, 0))
        request = handle(api.WinHttpOpenRequest(connection, 'POST', '/api/check', None,
                                                None, None, WINHTTP_FLAG_SECURE))
        flags = wintypes.DWORD(WINHTTP_DISABLE_REDIRECTS)
        check(api.WinHttpSetOption(request, WINHTTP_OPTION_DISABLE_FEATURE,
                                   ctypes.byref(flags), ctypes.sizeof(flags)))
        headers = 'Content-Type: application/json\r\nAuthorization: ' + req.get_header('Authorization') + '\r\n'
        size = len(req.data)
        check(api.WinHttpSendRequest(request, headers, len(headers), req.data, size, size, 0))
        check(api.WinHttpReceiveResponse(request, None))
        status = wintypes.DWORD()
        length = wintypes.DWORD(ctypes.sizeof(status))
        check(api.WinHttpQueryHeaders(request, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                                     None, ctypes.byref(status), ctypes.byref(length), None))
        buf, count = ctypes.create_string_buffer(65536), wintypes.DWORD()
        raw = bytearray()
        limit = MAX_RESPONSE if status.value == 200 else 4096
        while len(raw) <= limit:
            check(api.WinHttpReadData(request, buf, len(buf), ctypes.byref(count)))
            if not count.value:
                break
            raw.extend(buf[:count.value])
        return status.value, raw


def _post(req, timeout):
    # Honor an explicitly configured HTTPS_PROXY as before. Do not retry
    # through another transport if the selected proxy rejects the connection.
    if sys.platform == 'win32' and not getproxies_environment().get('https'):
        return _windows_post(req, timeout)
    try:
        with build_opener(NoRedirect()).open(req, timeout=timeout) as response:
            return response.getcode(), response.read(MAX_RESPONSE + 1)
    except HTTPError as exc:
        with exc:
            return exc.code, exc.read(4096)


def _network_error(exc):
    cause = exc.reason if isinstance(exc, URLError) else exc
    code = getattr(cause, 'winerror', None) or getattr(cause, 'errno', None)
    if isinstance(cause, socket.gaierror) or code in (12007, 11001, 11002, 11004):
        reason = 'Не удалось найти адрес сервиса (DNS).'
    elif isinstance(cause, TimeoutError) or code in (12002, 10060):
        reason = 'Сервис проверок не ответил вовремя.'
    elif isinstance(cause, ssl.SSLCertVerificationError) or code in (12037, 12038, 12045, 12057, 12170, 12175, 12179):
        reason = 'Не удалось проверить сертификат сервиса. Проверьте дату и время на ПК.'
    elif isinstance(cause, ssl.SSLError) or code in (12044, 12157):
        reason = 'Не удалось установить защищённое соединение (TLS).'
    elif code in (12015, 12166, 12167, 12178, 12180) or 'Tunnel connection failed' in str(cause):
        reason = 'Ошибка подключения через прокси. Уточните настройки у системного администратора.'
    elif code in (5, 10013):
        reason = 'Windows не разрешила подключение к сервису проверок.'
    elif code in (12030, 10053, 10054):
        reason = 'Соединение с сервисом прервалось.'
    else:
        reason = 'Не удалось подключиться к сервису проверок.'
    suffix = f' Код {code}.' if isinstance(code, int) else ''
    return f'{reason}{suffix} Проверьте доступ к {HOST} по HTTPS (порт 443).'


def _decode(status, raw, cmd):
    if len(raw) > MAX_RESPONSE:
        raise ValueError('Ответ сервиса слишком большой. Обратитесь к администратору.')
    try:
        result = json.loads(raw)
    except (ValueError, RecursionError):
        result = None
    if status != 200:
        message = result.get('error') if isinstance(result, dict) else None
        if isinstance(message, str) and 0 < len(message) <= 250:
            raise ValueError(message)
        if status == 407:
            reason = 'Прокси требует входа. Обратитесь к системному администратору.'
        elif 300 <= status < 400:
            reason = 'Получено перенаправление. Проверьте, нужен ли вход в рабочую сеть.'
        elif status in (401, 403, 451):
            reason = 'Доступ к сервису отклонён. Уточните у администратора сети, разрешён ли доступ.'
        elif status == 413:
            reason = 'Слишком большой список. Разделите его на части.'
        elif status == 429:
            reason = 'Слишком много запросов. Повторите через минуту.'
        else:
            reason = 'Сервис проверок временно недоступен. Повторите позже.'
        raise ValueError(f'{reason} {HOST} · HTTP {status}.')
    valid = isinstance(result, dict) and {
        'list': isinstance(result.get('tasks'), list),
        'read': isinstance(result.get('task'), dict),
        'create': isinstance(result.get('id'), str) and isinstance(result.get('link'), str)
                  and bool(re.fullmatch('[a-f0-9]{64}', result['link'])),
        'close': bool(result.get('closed')),
        'delete': result.get('removed') is True,
    }[cmd]
    if not valid:
        raise ValueError(f'Вместо ответа сервиса получены другие данные. Проверьте в браузере доступ к {HOST}.')
    return result


def call(body):
    if not isinstance(body, dict):
        raise ValueError('Некорректный запрос.')
    proof = body.pop('_window', '')
    if not isinstance(proof, str) or not proof.isascii() or not hmac.compare_digest(proof, WINDOW):
        raise ValueError('Откройте проверку через ярлык PalletFinder.')
    hosting = body.pop('hosting', 'cloud')
    if hosting == 'pc':
        import pc_server
        return pc_server.call(body)
    if hosting != 'cloud' or body.get('cmd') not in OPERATIONS:
        raise ValueError('Неизвестная операция.')
    try:
        key = _owner_key()
    except OSError:
        raise ValueError('Нет доступа к ключу заданий в этом профиле Windows. Проверьте права на папку PalletFinder.') from None
    data = json.dumps(body, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    if len(data) > MAX_BODY:
        raise ValueError('Слишком большой список. Разделите его на части.')
    req = Request(ORIGIN + '/api/check', data=data, headers={
        'Content-Type': 'application/json', 'Authorization': 'Bearer pf1_' + key,
        'User-Agent': 'PalletFinder/Team'})
    # Retry only reads after a transient connection failure. Creating a second
    # task would be unsafe if the first response was lost on the way back.
    cmd = body['cmd']
    for timeout in ([7, 12] if cmd in ('list', 'read') else [18]):
        try:
            status, raw = _post(req, timeout)
            break
        except (OSError, HTTPException) as exc:
            code = getattr(exc, 'winerror', None)
            if timeout != 7 or (code and code not in (12002, 12029, 12030, 10054, 10060)):
                raise ValueError(_network_error(exc)) from None
    result = _decode(status, raw, cmd)
    task = result.get('task', result)
    link = task.pop('link', None)
    if isinstance(link, str) and re.fullmatch('[a-f0-9]{64}', link):
        task['url'] = ORIGIN + '/#' + link
    return result


def handle(handler):
    try:
        size = int(handler.headers.get('Content-Length', '0'))
        if not 0 < size <= MAX_BODY or handler.headers.get_content_type() != 'application/json':
            raise ValueError('Проверьте размер и формат списка.')
        result = call(json.loads(handler.rfile.read(size)))
    except (ValueError, TypeError) as error:
        handler.json(400, {'error': str(error)})
    except Exception:
        handler.json(502, {'error': 'Сервис проверок недоступен. Повторите попытку.'})
    else:
        handler.json(200, result)

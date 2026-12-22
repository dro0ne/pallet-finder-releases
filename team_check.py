"""Owner-only bridge to the PalletFinder checklist service."""
import ctypes
from ctypes import wintypes
import threading
import hmac
import json
import re
import secrets
from urllib.error import HTTPError, URLError
from urllib.request import build_opener, HTTPRedirectHandler, Request

import state_store

ORIGIN = 'https://palletfinder-check.ttxstm.chatgpt.site'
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


def call(body):
    if not isinstance(body, dict):
        raise ValueError('Некорректный запрос.')
    proof = body.pop('_window', '')
    if not isinstance(proof, str) or not proof.isascii() or not hmac.compare_digest(proof, WINDOW):
        raise ValueError('Откройте проверку через ярлык PalletFinder.')
    if body.get('cmd') not in OPERATIONS:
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
    try:
        # Only repeat reads. Never replay a mutation after an uncertain response.
        for timeout in ([7, 12] if body['cmd'] in ('list','read') else [18]):
            try:
                with build_opener(NoRedirect()).open(req, timeout=timeout) as response:
                    result = json.load(response)
                break
            except HTTPError:
                raise
            except (URLError, OSError):
                if timeout != 7:
                    raise
    except HTTPError as exc:
        try:
            message = json.loads(exc.read(4096)).get('error')
        except (ValueError, AttributeError):
            message = None
        raise ValueError(message or 'Не удалось получить задание. Проверьте доступ и повторите.') from None
    except (ValueError, URLError, OSError):
        raise ValueError('Нет связи с сервисом проверок. Проверьте интернет и повторите.') from None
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

"""Portable Windows entry point. All writable files stay in the user's profile."""
import ctypes
import hashlib
import json
import os
import subprocess
import sys
import webbrowser
import time
from pathlib import Path
from urllib.request import urlopen,Request

from google_server import APP_ID, HOST, PORT, Handler, ThreadingHTTPServer,watch_windows
from app_updater import CURRENT_VERSION,active_update,version
import app_windows
import state_store
import team_check

VERSION = CURRENT_VERSION
FROZEN = bool(getattr(sys, 'frozen', False))
RESOURCES = Path(getattr(sys, '_MEIPASS', Path(__file__).parent))
SOURCE_NAME = 'Поиск палет.html'


def app_directory():
    if not FROZEN:
        return Path(__file__).parent
    # Never write alongside the EXE, in Program Files, or in a machine-wide profile.
    return Path(os.environ.get('LOCALAPPDATA') or Path.home() / 'AppData' / 'Local') / 'PalletFinder'


def prepare_html(window_key=None):
    source = RESOURCES / SOURCE_NAME
    destination = app_directory() / SOURCE_NAME
    if source.resolve() == destination.resolve():
        if not window_key:
            return source
        destination = app_directory() / 'build' / 'preview' / SOURCE_NAME
    destination.parent.mkdir(parents=True, exist_ok=True)
    data = source.read_bytes()
    if window_key:
        data = data.replace(b'<!-- TEAM_WINDOW -->', ('<meta name="pf-window" content="'+window_key+'">').encode('ascii'), 1)
    if not destination.exists() or hashlib.sha256(destination.read_bytes()).digest() != hashlib.sha256(data).digest():
        temporary = destination.with_name(destination.name + f'.{os.getpid()}.tmp')
        temporary.write_bytes(data)
        os.replace(temporary, destination)
    return destination


def server_ready():
    try:
        with urlopen(f'http://{HOST}:{PORT}/health', timeout=1) as response:
            return json.load(response).get('app') == APP_ID
    except Exception:
        return False


def open_window(html):
    browsers = [
        Path(os.environ.get('PROGRAMFILES(X86)', r'C:\Program Files (x86)')) / 'Microsoft/Edge/Application/msedge.exe',
        Path(os.environ.get('PROGRAMFILES', r'C:\Program Files')) / 'Microsoft/Edge/Application/msedge.exe',
        Path(os.environ.get('LOCALAPPDATA', str(Path.home() / 'AppData/Local'))) / 'Microsoft/Edge/Application/msedge.exe',
        Path(os.environ.get('PROGRAMFILES', r'C:\Program Files')) / 'Google/Chrome/Application/chrome.exe',
    ]
    for browser in browsers:
        if browser.exists():
            subprocess.Popen([str(browser), '--app=' + html.as_uri()], cwd=html.parent)
            return
    webbrowser.open(html.as_uri())


def self_check(output):
    html = prepare_html()
    # This runs inside the final EXE, and reports the real token used by that process.
    probe = app_directory() / f'.write-check-{os.getpid()}'
    probe.write_text('ok', encoding='utf-8')
    probe.unlink()
    with state_store.StateStore().connect() as history_db:history_db.execute('SELECT 1').fetchone()
    # Inspect the bundled employee assets without opening a port or the user's task database.
    import pc_server
    if FROZEN:
        from waitress import create_server
        if not callable(create_server):
            raise RuntimeError('Не удалось загрузить сервер для сотрудников.')
    web = pc_server.EmployeePage(None)
    if not all(raw for _,raw,_ in web.files.values()) or b'pf-window' in web.files['/'][1]:
        raise RuntimeError('Ошибка в файлах страницы сотрудника.')
    result = {
        'employee_page_bundled': True,
        'version': VERSION,
        'frozen': FROZEN,
        'elevated': bool(ctypes.windll.shell32.IsUserAnAdmin()),
        'profile_writable': True,
        'html': str(html),
        'html_size': html.stat().st_size,
        'html_sha256': hashlib.sha256(html.read_bytes()).hexdigest(),
        'google_module_bundled': Handler.__module__ == 'google_server',
        'local_history_module_bundled':state_store.StateStore.__module__=='state_store',
        'local_history_writable':True,
    }
    Path(output).write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')


def main():
    if len(sys.argv) == 3 and sys.argv[1] == '--self-check':
        self_check(sys.argv[2])
        return
    if len(sys.argv)==3 and sys.argv[1]=='--wait-for-pid':
        kernel=ctypes.WinDLL('kernel32',use_last_error=True)
        kernel.OpenProcess.restype=ctypes.c_void_p
        kernel.WaitForSingleObject.argtypes=[ctypes.c_void_p,ctypes.c_ulong]
        kernel.CloseHandle.argtypes=[ctypes.c_void_p]
        handle=kernel.OpenProcess(0x00100000,False,int(sys.argv[2]))
        if handle:
            try:kernel.WaitForSingleObject(handle,25000)
            finally:kernel.CloseHandle(handle)
        app_windows.close()
    if FROZEN:
        update=active_update(VERSION)
        if update:
            environment=os.environ.copy();environment['PYINSTALLER_RESET_ENVIRONMENT']='1'
            subprocess.Popen([str(update)],env=environment,creationflags=subprocess.CREATE_NO_WINDOW);return
    if server_ready():
        with urlopen(f'http://{HOST}:{PORT}/health',timeout=2) as response:state=json.load(response)
        if version(state.get('version','0.0.0'))>=version(VERSION):
            if app_windows.activate(timeout=2):return
            existing=app_directory()/SOURCE_NAME
            open_window(existing if existing.exists() else prepare_html());return
        with urlopen(Request(f'http://{HOST}:{PORT}/api/app-close',data=b'{}',headers={'Content-Type':'application/json'}),timeout=2):pass
        for _ in range(40):
            if not server_ready():break
            time.sleep(.2)
    # The old EXE can exit while its Edge window stays open. Close that window first.
    app_windows.close()
    html = prepare_html(team_check.WINDOW)
    try:
        server = ThreadingHTTPServer((HOST, PORT), Handler)
    except OSError:
        if server_ready():
            if not app_windows.activate(timeout=3):open_window(html)
            return
        raise RuntimeError('Не удалось запустить подключение Google-таблиц: порт 8875 занят другим приложением.') from None
    server.daemon_threads = True
    watch_windows(server, app_windows.windows)
    open_window(html)
    # Keep one GUI process alive for the local bridge. No child Python or installation.
    try:server.serve_forever()
    finally:server.server_close()


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        ctypes.windll.user32.MessageBoxW(0, str(error), 'Поиск палет', 0x10)

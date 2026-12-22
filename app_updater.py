"""Public GitHub releases, verified EXE staging, and standard-user restarts."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import threading
import time
from urllib.request import Request,urlopen

CURRENT_VERSION='2.2.18'
REPO='dro0ne/pallet-finder-releases'
MAX_EXE=50*1024*1024
_cache=None
_checked=0
_lock=threading.Lock()


def version(value):
    text=str(value).removeprefix('v')
    if not re.fullmatch(r'\d+\.\d+\.\d+',text):raise ValueError('Неподдерживаемая версия релиза.')
    return tuple(map(int,text.split('.')))


def directory():
    return Path(os.environ.get('LOCALAPPDATA') or Path.home()/'AppData/Local')/'PalletFinder'


def latest(force=False):
    global _cache,_checked
    if _cache is not None and not force and time.time()-_checked<600:return dict(_cache)
    request=Request(f'https://api.github.com/repos/{REPO}/releases/latest',headers={'User-Agent':'PalletFinder','Accept':'application/vnd.github+json'})
    with urlopen(request,timeout=15) as response:data=json.load(response)
    tag=data.get('tag_name','');new_version='.'.join(map(str,version(tag)))
    asset=next((a for a in data.get('assets',[]) if a.get('name')=='PalletFinder.exe'),None)
    if not asset:raise ValueError('В релизе отсутствует PalletFinder.exe.')
    asset_url=asset.get('browser_download_url','')
    expected=f'https://github.com/{REPO}/releases/download/{tag}/PalletFinder.exe'
    if asset_url!=expected:raise ValueError('Некорректная ссылка EXE в релизе.')
    digest=asset.get('digest','')
    if not re.fullmatch(r'sha256:[a-f0-9]{64}',digest):raise ValueError('GitHub не передал контрольную сумму EXE. Обновление не установлено.')
    _cache={'currentVersion':CURRENT_VERSION,'latestVersion':new_version,'available':version(new_version)>version(CURRENT_VERSION),'url':asset_url,'releaseUrl':data.get('html_url',''),'sha256':digest[7:],'size':asset.get('size',0)}
    _checked=time.time();return dict(_cache)


def stage(info, progress=None):
    if not info.get('available') or version(info['latestVersion'])<=version(CURRENT_VERSION):raise ValueError('Установлена актуальная версия.')
    if info['url']!=f'https://github.com/{REPO}/releases/download/v{info["latestVersion"]}/PalletFinder.exe':raise ValueError('Некорректный адрес обновления.')
    if not re.fullmatch('[a-f0-9]{64}',info['sha256']):raise ValueError('Нет контрольной суммы обновления.')
    target=directory()/'updates'/info['latestVersion']/'PalletFinder.exe';target.parent.mkdir(parents=True,exist_ok=True)
    temporary=target.with_suffix('.download')
    digest=hashlib.sha256();size=0
    total=int(info.get('size') or 0)
    if progress:progress('download',0,total)
    try:
        with urlopen(Request(info['url'],headers={'User-Agent':'PalletFinder'}),timeout=30) as response,temporary.open('wb') as output:
            if not total:total=int(getattr(response,'headers',{}).get('Content-Length') or 0)
            while True:
                chunk=response.read(128*1024)
                if not chunk:break
                size+=len(chunk)
                if size>MAX_EXE:raise ValueError('Размер обновления превышает 50 МБ.')
                digest.update(chunk);output.write(chunk)
                if progress:progress('download',size,total)
        if progress:progress('verify',size,total)
        if digest.hexdigest()!=info['sha256'] or temporary.read_bytes()[:2]!=b'MZ':raise ValueError('Контрольная сумма обновления не совпала. Установка отменена.')
        if progress:progress('install',size,total)
        os.replace(temporary,target)
        manifest=directory()/'updates'/'current.json';pending=manifest.with_suffix('.tmp')
        pending.write_text(json.dumps({'version':info['latestVersion'],'path':str(target),'sha256':info['sha256']}),encoding='utf-8');os.replace(pending,manifest)
        return target
    finally:
        if temporary.exists():temporary.unlink()


def active_update(current=CURRENT_VERSION):
    try:
        root=(directory()/'updates').resolve();data=json.loads((root/'current.json').read_text(encoding='utf-8'));path=Path(data['path']).resolve()
        if version(data['version'])<=version(current) or not path.is_relative_to(root) or path.name!='PalletFinder.exe':return None
        if hashlib.sha256(path.read_bytes()).hexdigest()!=data['sha256']:return None
        return path
    except (OSError,ValueError,KeyError,TypeError):return None


def start_restart(target,pid):
    environment=os.environ.copy();environment['PYINSTALLER_RESET_ENVIRONMENT']='1'
    subprocess.Popen([str(target),'--wait-for-pid',str(int(pid))],env=environment,creationflags=subprocess.CREATE_NO_WINDOW)


def install(progress=None):
    if not getattr(sys,'frozen',False):raise ValueError('Для обновления запустите приложение через EXE.')
    if not _lock.acquire(blocking=False):raise ValueError('Обновление уже загружается.')
    try:
        if progress:progress('check')
        info=latest(force=True)
        target=stage(info,progress)
        start_restart(target,os.getpid())
        return info['latestVersion']
    finally:_lock.release()

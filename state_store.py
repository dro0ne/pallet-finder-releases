"""Atomic, local-only workspaces and recovery history. Never part of a release asset."""
import copy
from contextlib import contextmanager
from datetime import datetime,timezone
import hashlib
import json
import os
from pathlib import Path
import sqlite3

MAX_BYTES=64*1024*1024
MAX_HISTORY=40


def directory():
    return Path(os.environ.get('LOCALAPPDATA') or Path.home()/'AppData/Local')/'PalletFinder'


def validate(state):
    if not isinstance(state,dict) or not isinstance(state.get('payload'),dict):raise ValueError('Некорректная копия данных приложения.')
    payload=state['payload']
    if not isinstance(payload.get('rows'),dict) or not isinstance(payload.get('name'),str) or not isinstance(payload.get('sheet'),str):raise ValueError('В копии отсутствует база палет.')
    if not payload.get('empty') and not payload['rows']:raise ValueError('База палет в копии пуста.')
    incoming=state.get('incoming')
    if incoming is not None and (not isinstance(incoming,dict) or not isinstance(incoming.get('entries'),list) or len(incoming['entries'])>10000 or any(not isinstance(row,dict) for row in incoming['entries'])):raise ValueError('Некорректный список магазинов.')
    if not isinstance(state.get('results',[]),list) or len(state.get('results',[]))>10000 or any(not isinstance(row,dict) for row in state.get('results',[])):raise ValueError('Некорректные результаты поиска.')
    if not isinstance(state.get('manualText',''),str):raise ValueError('Некорректный текст списка.')
    raw=json.dumps(state,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode('utf-8')
    if len(raw)>MAX_BYTES:raise ValueError('Копия данных больше 64 МБ.')
    return raw


def history_signature(state):
    # A minute-by-minute Google timestamp must not displace real work from history.
    stable=copy.deepcopy(state)
    stable.pop('savedAt',None)
    for source in [stable.get('payload',{}),stable.get('incoming') or {}]:
        if isinstance(source.get('online'),dict):
            for key in ('lastSync','rowSignature'):source['online'].pop(key,None)
    return hashlib.sha256(json.dumps(stable,ensure_ascii=False,sort_keys=True,separators=(',',':')).encode()).hexdigest()


def metadata(state):
    return {'base':state['payload'].get('name',''),'sheet':state['payload'].get('sheet',''),'baseRows':len(state['payload']['rows']),'incoming':(state.get('incoming') or {}).get('name',''),'incomingRows':len((state.get('incoming') or {}).get('entries',[])),'results':len(state.get('results',[]))}


class StateStore:
    def __init__(self,path=None):self.path=Path(path) if path else directory()/'workspaces.sqlite3'

    @contextmanager
    def connect(self):
        self.path.parent.mkdir(parents=True,exist_ok=True)
        db=sqlite3.connect(self.path,timeout=15)
        db.execute('PRAGMA synchronous=FULL')
        db.execute('CREATE TABLE IF NOT EXISTS current_state (id INTEGER PRIMARY KEY CHECK(id=1), saved_at TEXT NOT NULL, payload BLOB NOT NULL)')
        db.execute('CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY AUTOINCREMENT, saved_at TEXT NOT NULL, reason TEXT NOT NULL, signature TEXT NOT NULL, metadata TEXT NOT NULL, payload BLOB NOT NULL)')
        db.execute('CREATE TABLE IF NOT EXISTS draft (id INTEGER PRIMARY KEY CHECK(id=1), payload BLOB NOT NULL)')
        try:
            with db:yield db
        finally:db.close()

    def save(self,state,reason='Автосохранение'):
        raw=validate(state);signature=history_signature(state);stamp=datetime.now(timezone.utc).isoformat();meta=json.dumps(metadata(state),ensure_ascii=False)
        with self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            prior=db.execute('SELECT payload,saved_at FROM current_state WHERE id=1').fetchone()
            # A delayed request from before page close must not overwrite the final save.
            if prior:
                previous=json.loads(prior[0])
                if isinstance(previous.get('savedAt'),str) and isinstance(state.get('savedAt'),str) and previous['savedAt']>state['savedAt']:
                    return {'saved':True,'ignored':True,'savedAt':prior[1]}
            latest=db.execute('SELECT id,signature,reason FROM history ORDER BY id DESC LIMIT 1').fetchone()
            if latest and reason=='Черновик' and latest[2]=='Черновик':
                db.execute('UPDATE history SET saved_at=?,signature=?,metadata=?,payload=? WHERE id=?',(stamp,signature,meta,raw,latest[0]))
            elif (latest and latest[1]!=signature) or (not latest and (not prior or history_signature(previous)!=signature)) or reason in ('Ручное сохранение','Перед восстановлением'):
                db.execute('INSERT INTO history(saved_at,reason,signature,metadata,payload) VALUES(?,?,?,?,?)',(stamp,str(reason)[:120],signature,meta,raw))
            db.execute('INSERT OR REPLACE INTO current_state VALUES(1,?,?)',(stamp,raw))
            db.execute('DELETE FROM history WHERE id NOT IN (SELECT id FROM history ORDER BY id DESC LIMIT ?)',(MAX_HISTORY,))
            while db.execute('SELECT COALESCE(SUM(length(payload)),0) FROM history').fetchone()[0]>128*1024*1024 and db.execute('SELECT COUNT(*) FROM history').fetchone()[0]>1:
                db.execute('DELETE FROM history WHERE id=(SELECT MIN(id) FROM history)')
        return {'saved':True,'savedAt':stamp}

    def current(self):
        with self.connect() as db:
            draft=db.execute('SELECT payload FROM draft WHERE id=1').fetchone()
            try:draft=json.loads(draft[0]) if draft else {}
            except (ValueError,TypeError):draft={}
            def result(state,stamp,recovered=False):
                if draft.get('savedAt','')>state.get('savedAt',''):
                    for field in ('manualText','scanText','ui'):
                        if field in draft:state[field]=draft[field]
                    state['savedAt']=draft['savedAt']
                return {'state':state,'savedAt':stamp,'recovered':recovered}
            row=db.execute('SELECT payload,saved_at FROM current_state WHERE id=1').fetchone()
            if row:
                try:state=json.loads(row[0]);validate(state);return result(state,row[1])
                except (ValueError,TypeError):pass
            for row in db.execute('SELECT payload,saved_at FROM history ORDER BY id DESC'):
                try:state=json.loads(row[0]);validate(state);return result(state,row[1],True)
                except (ValueError,TypeError):continue
        return {'state':None}

    def save_draft(self,draft):
        if not isinstance(draft,dict) or not isinstance(draft.get('savedAt'),str) or any(not isinstance(draft.get(field,''),str) for field in ('manualText','scanText')) or not isinstance(draft.get('ui',{}),dict):raise ValueError('Некорректный черновик.')
        raw=json.dumps({key:draft[key] for key in ('savedAt','manualText','scanText','ui') if key in draft},ensure_ascii=False).encode('utf-8')
        if len(raw)>60000:raise ValueError('Черновик слишком большой.')
        with self.connect() as db:
            prior=db.execute('SELECT payload FROM draft WHERE id=1').fetchone()
            if not prior or json.loads(prior[0]).get('savedAt','')<=draft['savedAt']:db.execute('INSERT OR REPLACE INTO draft VALUES(1,?)',(raw,))
        return {'saved':True}

    def history(self):
        with self.connect() as db:
            return [{'id':row[0],'savedAt':row[1],'reason':row[2],**json.loads(row[3])} for row in db.execute('SELECT id,saved_at,reason,metadata FROM history ORDER BY id DESC')]

    def clear_history(self):
        with self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            deleted=db.execute('SELECT COUNT(*) FROM history').fetchone()[0]
            db.execute('DELETE FROM history')
        return {'cleared':True,'deleted':deleted}

    def get(self,identifier):
        with self.connect() as db:row=db.execute('SELECT payload,saved_at FROM history WHERE id=?',(identifier,)).fetchone()
        if not row:raise ValueError('Сохранение не найдено. Обновите список истории.')
        state=json.loads(row[0]);validate(state);return {'state':state,'savedAt':row[1]}

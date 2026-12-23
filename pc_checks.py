"""PC-hosted checks. Staff only have a task link and an individual session."""
from contextlib import contextmanager, closing
import hashlib
import json
from pathlib import Path
import re
import secrets
import sqlite3
import time
import uuid

import state_store

SCHEMA = """
CREATE TABLE IF NOT EXISTS tasks(
    id TEXT PRIMARY KEY, title TEXT NOT NULL, created INTEGER NOT NULL,
    total INTEGER NOT NULL, items TEXT NOT NULL, closed INTEGER,
    link TEXT UNIQUE, publication TEXT
);
CREATE TABLE IF NOT EXISTS members(
    profile TEXT PRIMARY KEY, task TEXT NOT NULL REFERENCES tasks ON DELETE CASCADE,
    session TEXT UNIQUE NOT NULL, nick TEXT NOT NULL,
    joined INTEGER NOT NULL, seen INTEGER, departed INTEGER
);
CREATE INDEX IF NOT EXISTS team_people ON members(task,joined);
CREATE TABLE IF NOT EXISTS profile_codes(
    profile TEXT PRIMARY KEY REFERENCES members(profile) ON DELETE CASCADE,
    task TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    prefix TEXT NOT NULL, sealed BLOB NOT NULL,
    UNIQUE(task,prefix)
);
CREATE TABLE IF NOT EXISTS profile_pins(
    profile TEXT PRIMARY KEY REFERENCES members(profile) ON DELETE CASCADE,
    task TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    sealed BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS pins_by_task ON profile_pins(task);
CREATE TABLE IF NOT EXISTS marks(
    id INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT NOT NULL REFERENCES tasks ON DELETE CASCADE,
    pos INTEGER NOT NULL, at INTEGER NOT NULL, status TEXT NOT NULL,
    actual TEXT NOT NULL, note TEXT NOT NULL, nick TEXT NOT NULL, profile TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS team_log ON marks(task,id);
CREATE INDEX IF NOT EXISTS team_latest ON marks(task,pos,id);
"""
HEADER = 'id,title,created,total,closed'
FIELDS = 'id,pos,at,status,nick,note,actual'
INVALID = 'Ссылка закрыта или недействительна. Уточните её у руководителя.'


class Problem(ValueError):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def field(value, limit, optional=False):
    if (not isinstance(value, str) or len(value) > limit or (not optional and not value.strip())
            or re.search(r'[\0-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff]', value)):
        raise Problem(400, 'Проверьте длину и формат полей.')
    return value.strip()


def number(value, upper=2**53-1):
    if type(value) is not int or not 0 <= value <= upper:
        raise Problem(400, 'Проверьте номер строки.')
    return value


def token(value):
    return value if isinstance(value, str) and re.fullmatch('[a-f0-9]{64}', value) else ''


def digest(session):
    return hashlib.sha256(session.encode('ascii')).hexdigest()


def now_ms():
    return time.time_ns() // 1_000_000


def profile_code(db, tid, profile):
    """Issue codes lazily, including for participants from older versions."""
    from team_check import _protect
    row = db.execute('SELECT profile FROM members WHERE task=? AND profile=?',(tid,profile)).fetchone()
    if not row:
        raise Problem(404, 'Сотрудник не найден в этом задании.')
    stored = db.execute('SELECT sealed FROM profile_pins WHERE task=? AND profile=?',(tid,profile)).fetchone()
    if stored:
        return {'code':_protect(stored['sealed'],False).decode('ascii')}
    # Keep short codes wholly protected by Windows. The transaction serializes
    # allocation for a maximum of 500 participants per task.
    used = {_protect(row['sealed'],False) for row in db.execute(
        'SELECT sealed FROM profile_pins WHERE task=?',(tid,))}
    for _ in range(32):
        code = f'{secrets.randbelow(100000):05d}'
        if code.encode('ascii') not in used:
            db.execute('INSERT INTO profile_pins(task,profile,sealed) VALUES(?,?,?)',
                       (tid,profile,_protect(code.encode('ascii'),True)))
            return {'code':code}
    raise Problem(503,'Не удалось подготовить код. Повторите попытку.')


def resume(db, tid, code, now, failures):
    from team_check import _protect
    # BEGIN IMMEDIATE serializes attempts. Failed transactions roll back so
    # the failure window deliberately lives outside the transaction.
    recent = [t for t in failures.get(tid,()) if t > now-900000]
    if len(recent)>=10 or sum(t>now-60000 for t in recent)>=5:
        wait = recent[0]+900000 if len(recent)>=10 else recent[-5]+60000
        raise Problem(429,f'Слишком много попыток. Повторите через {(wait-now)//1000+1} с.')
    code = re.sub(r'[\s-]', '', code) if isinstance(code,str) else ''
    if not re.fullmatch('[0-9]{5}([0-9]{5})?',code):
        raise Problem(400,'Введите 5 цифр кода профиля.')
    if len(code)==5:
        rows = db.execute('SELECT profile,sealed FROM profile_pins WHERE task=?',(tid,))
    else:
        # Keep issued 2.2.19 codes valid without truncating them or issuing new long codes.
        rows = db.execute('SELECT profile,sealed FROM profile_codes WHERE task=? AND prefix=?',(tid,code[:4]))
    entry = None
    for candidate in rows:
        if secrets.compare_digest(_protect(candidate['sealed'],False),code.encode('ascii')):
            entry = candidate
    if not entry:
        failures[tid] = recent+[now]
        raise Problem(403,'Код не подходит. Проверьте код и ссылку на задание у руководителя.')
    # Rotate the session, preserving the original profile, name and entire log.
    key = secrets.token_hex(32)
    row = db.execute('UPDATE members SET session=?,seen=?,departed=NULL WHERE task=? AND profile=? RETURNING nick',
                     (digest(key),now,tid,entry['profile'])).fetchone()
    if not row:
        raise Problem(403,'Код не подходит для этого задания.')
    return {'session':key,'nick':row['nick']}


def create(db, data, now):
    title = field(data.get('title'), 80)
    rows = data.get('items')
    if not isinstance(rows, list) or not 1 <= len(rows) <= 5000:
        raise Problem(400, 'В задании должно быть от 1 до 5000 серийных номеров.')
    items = []
    for row in rows:
        if not isinstance(row, dict):
            raise Problem(400, 'Проверьте список.')
        items.append(dict(serial=field(row.get('serial'), 300), pallet=field(row.get('pallet',''), 600, True),
                          model=field(row.get('model',''), 3000, True), store=field(row.get('store',''), 3000, True)))
    raw = json.dumps(items, ensure_ascii=False, separators=(',', ':'))
    if len(raw.encode('utf8')) > 1000000:
        raise Problem(413, 'Разделите задание на несколько списков.')
    tid = str(uuid.uuid4())
    db.execute('INSERT INTO tasks(id,title,created,total,items) VALUES(?,?,?,?,?)',
               (tid,title,now,len(items),raw))
    return dict(id=tid, title=title, created=now, total=len(items), closed=None)


class Store:
    def __init__(self, path=None):
        self.failures = {}
        self.path = Path(path) if path else state_store.directory() / 'checks.sqlite3'
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.path,timeout=10)) as db:
            db.execute('PRAGMA journal_mode=WAL')
            db.executescript(SCHEMA)
            # A new app instance must never expose an old list automatically.
            with db:
                db.execute('UPDATE tasks SET link=NULL,publication=NULL WHERE publication IS NOT NULL')
                db.execute('UPDATE members SET departed=coalesce(seen,joined) WHERE departed IS NULL')

    @contextmanager
    def connect(self, write=True):
        with closing(sqlite3.connect(self.path,timeout=8)) as db:
            db.row_factory = sqlite3.Row
            db.execute('PRAGMA foreign_keys=ON')
            with db:
                db.execute('BEGIN IMMEDIATE' if write else 'BEGIN')
                yield db

    def owner(self, body, publication='', origin=''):
        cmd = body.get('cmd')
        with self.connect(cmd not in ('list','read')) as db:
            now = now_ms()
            if cmd == 'create':
                return create(db,body,now)
            if cmd == 'list':
                return {'tasks':[dict(x) for x in db.execute('SELECT '+HEADER+' FROM tasks ORDER BY created DESC,rowid DESC')]}
            tid = field(body.get('id'),40)
            row = db.execute('SELECT '+HEADER+',publication,link FROM tasks WHERE id=?',(tid,)).fetchone()
            if not row:
                raise Problem(404, 'Задание не найдено на этом ПК.')
            task = dict(row)
            active, link = task.pop('publication'), task.pop('link')
            if cmd == 'profileCode':
                if task['closed']:
                    raise Problem(409, 'Задание завершено.')
                return profile_code(db,tid,field(body.get('profile'),64))
            if cmd == 'removeMember':
                profile = field(body.get('profile'),64)
                # The session and both generations of codes belong to the member.
                # Historical marks keep the original author and are never cascaded.
                if not db.execute('DELETE FROM members WHERE task=? AND profile=?',(tid,profile)).rowcount:
                    raise Problem(404, 'Сотрудник не найден в этом задании.')
                return {'removed':True}
            if cmd == 'delete':
                if not task['closed']:
                    raise Problem(409, 'Сначала закройте ссылку.')
                db.execute('DELETE FROM tasks WHERE id=?',(tid,))
                self.failures.pop(tid,None)
                return {'removed':True}
            if cmd in ('pause','close'):
                if cmd == 'close':
                    db.execute('DELETE FROM profile_codes WHERE task=?',(tid,))
                    db.execute('DELETE FROM profile_pins WHERE task=?',(tid,))
                    self.failures.pop(tid,None)
                db.execute('UPDATE members SET departed=? WHERE task=? AND departed IS NULL',(now,tid))
                db.execute('UPDATE tasks SET link=NULL,publication=NULL,closed=? WHERE id=?',
                           (task['closed'] or (now if cmd=='close' else None),tid))
                return {'ok':True}
            if cmd == 'share':
                if task['closed'] or not origin or not publication:
                    raise Problem(409, 'Невозможно открыть доступ к заданию.')
                if active != publication or not link:
                    db.execute('UPDATE members SET departed=? WHERE task=? AND departed IS NULL',(now,tid))
                    active, link = publication, secrets.token_hex(32)
                    db.execute('UPDATE tasks SET publication=?,link=? WHERE id=?',(active,link,tid))
            if link and active == publication and not task['closed']:
                task['sharing'] = True
                if origin:
                    task['url'] = origin + '/#' + link
            if cmd == 'share':
                return task
            if cmd != 'read':
                raise Problem(403, 'Действие недоступно.')
            return self.read(db,task,body,now)

    def has_links(self, publication):
        with self.connect(False) as db:
            return bool(db.execute('SELECT 1 FROM tasks WHERE publication=? LIMIT 1',(publication,)).fetchone())

    def worker(self, body, publication):
        cmd = body.get('cmd')
        if cmd not in ('read','register','leave','mark','myCode','resume'):
            raise Problem(403,'Действие недоступно.')
        if not publication or not token(body.get('link')):
            raise Problem(404, INVALID)
        with self.connect() as db:
            now = now_ms()
            row = db.execute('SELECT '+HEADER+' FROM tasks WHERE link=? AND publication=? AND closed IS NULL',
                             (body['link'],publication)).fetchone()
            if not row:
                raise Problem(404,INVALID)
            task = dict(row)
            tid = task['id']
            if cmd == 'resume':
                return resume(db,tid,body.get('code'),now,self.failures)
            if cmd == 'register':
                nick = field(body.get('nick'),32)
                if body.get('checkNick') is True:
                    existing = db.execute('SELECT nick FROM members WHERE task=?',(tid,))
                    if any(m['nick'].casefold()==nick.casefold() for m in existing):
                        raise Problem(409, 'Этот ник уже есть. Если вы работали здесь, вернитесь по коду.')
                if db.execute('SELECT count(*) FROM members WHERE task=?',(tid,)).fetchone()[0] >= 500:
                    raise Problem(409, 'Слишком много участников. Обратитесь к руководителю.')
                key = secrets.token_hex(32)
                db.execute('INSERT INTO members(profile,task,session,nick,joined,seen) VALUES(?,?,?,?,?,?)',
                           (uuid.uuid4().hex,tid,digest(key),nick,now,now))
                return {'session':key,'nick':nick}
            member = db.execute('SELECT profile,nick,seen FROM members WHERE session=? AND task=? AND departed IS NULL',
                                (digest(token(body.get('session'))),tid)).fetchone()
            if not member:
                raise Problem(401,'Вход завершён. Чтобы продолжить в своём профиле, введите код.')
            profile = member['profile']
            if cmd == 'myCode':
                return profile_code(db,tid,profile)
            if cmd == 'leave':
                db.execute('UPDATE members SET departed=? WHERE profile=?',(now,profile))
                return {'ok':True}
            if now-member['seen'] >= 10000:
                db.execute('UPDATE members SET seen=? WHERE profile=?',(now,profile))
            if cmd == 'read':
                return self.read(db,task,body,now,member)
            pos,prev = number(body.get('pos'),task['total']-1),number(body.get('prev'))
            status = field(body.get('status'),10)
            note,actual = field(body.get('note',''),280,True),field(body.get('actual',''),48,True)
            if status not in ('found','pending','missing') or (status!='found' and actual):
                raise Problem(400, 'Проверьте статус и фактическую палету.')
            # BEGIN IMMEDIATE serializes the comparison and insert with every close or correction.
            latest = db.execute('SELECT max(id) FROM marks WHERE task=? AND pos=?',(tid,pos)).fetchone()[0]
            if (latest or 0) != prev:
                # A reply may be lost after commit. A retry can only acknowledge
                # this member's exact change from the same previous revision.
                if latest and body.get('retry') is True:
                    rows = db.execute('SELECT '+FIELDS+',profile FROM marks WHERE task=? AND pos=? '
                                      'ORDER BY id DESC LIMIT 2',(tid,pos)).fetchall()
                    last = dict(rows[0])
                    prior = rows[1]['id'] if len(rows)>1 else 0
                    if (prior == prev and last.pop('profile') == profile and last['status'] == status
                            and last['note'] == note and last['actual'] == actual):
                        return {'mark':dict(last,mine=1)}
                raise Problem(409,'Отметка уже изменилась. Проверьте обновлённую строку.')
            saved = db.execute('INSERT INTO marks(task,pos,at,status,nick,note,actual,profile) VALUES(?,?,?,?,?,?,?,?) RETURNING '+FIELDS,
                               (tid,pos,now,status,member['nick'],note,actual,profile)).fetchone()
            return {'mark':dict(saved,mine=1)}

    @staticmethod
    def read(db,task,body,now,member=None):
        tid = task['id']
        after = number(body.get('after',0))
        result = {'task':task}
        if 'after' not in body:
            result['items'] = json.loads(db.execute('SELECT items FROM tasks WHERE id=?',(tid,)).fetchone()[0])
        if member is None:
            cols,args = 'profile',()
            result.update(serverTime=now,presenceWindow=30000,
                          members=[dict(x) for x in db.execute(
                              'SELECT nick,profile,joined,seen,departed FROM members WHERE task=? ORDER BY joined,rowid',(tid,))])
        else:
            cols,args = 'profile=? AS mine',(member['profile'],)
            result['nick'] = member['nick']
        rows = db.execute('SELECT '+FIELDS+','+cols+' FROM marks WHERE task=? AND id>? ORDER BY id LIMIT 1001',
                          (*args,tid,after)).fetchall()
        result.update(updates=[dict(x) for x in rows[:1000]],more=len(rows)>1000)
        return result

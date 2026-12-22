import io
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import pc_server
import team_check
from pc_checks import Store, Problem


class LocalChecksTest(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.file = Path(d.name)/'test.db'
        self.db = Store(self.file)
        self.web = pc_server.EmployeePage(self.db)
        self.origin = self.web.origin = 'https://example.test'
        self.id,self.link = self.new_task()

    def new_task(self):
        created = self.db.owner(dict(cmd='create',title='Тест',items=[
            dict(serial='QA-1',model='Сканер',store='Чижик',pallet='1 / 2'),
            dict(serial='QA-2',pallet='7')]))
        self.assertNotIn('url',created)
        tid = created['id']
        url = self.db.owner(dict(cmd='share',id=tid),self.web.publication,self.origin)['url']
        return tid,url.split('#')[1]

    def staff(self,cmd,**params):
        return self.db.worker(dict({'link':self.link,'cmd':cmd},**params),self.web.publication)

    def enroll(self):
        return self.staff('register',nick='Саша')['session']

    def http(self,path='/',data=None,origin=None,host='example.test'):
        method = 'POST' if data is not None else 'GET'
        raw = json.dumps(data).encode()
        env = dict(PATH_INFO=path,HTTP_HOST=host,HTTP_ORIGIN=origin or self.origin,REQUEST_METHOD=method,
                   CONTENT_LENGTH=str(len(raw)),CONTENT_TYPE='application/json')
        env['wsgi.input'] = io.BytesIO(raw)
        output = []
        result = self.web(env,lambda status,h:output.append((status,dict(h))))
        self.assertNotIn('Access-Control-Allow-Origin',output[0][1])
        return int(output[0][0][:3]),result[0]

    def test_staff_only_routes(self):
        for path in ('/','/check.css','/check.js'):
            status,raw=self.http(path)
            self.assertEqual(status,200)
            for needle in (b'/api/team',b'pf-window',self.link.encode(),b'QA-1'):
                self.assertNotIn(needle,raw)
        for path in ('/api/team','/api/state','/api/app-close','/api/app-update/install','/health','/../team_check.py'):
            self.assertEqual(self.http(path)[0],404)
            self.assertEqual(self.http(path,{'cmd':'list'})[0],404)
        for cmd in ('list','create','share','delete','close','pause','test'):
            self.assertEqual(self.http('/api/check',dict(cmd=cmd,link=self.link,_window='x'))[0],403)
        req = dict(cmd='register',nick='Тест',link=self.link)
        self.assertEqual(self.http('/api/check',req,origin='https://other.invalid')[0],403)
        self.assertEqual(self.http('/api/check',req,host='another.invalid')[0],404)
        self.assertEqual(self.http('/api/check',req)[0],200)

    def test_scoped_sessions_and_presence(self):
        a,b = self.enroll(),self.enroll()
        other_id,other_link = self.new_task()
        with self.assertRaises(Problem):
            self.staff('read',session=a,link=other_link)
        with self.assertRaises(Problem):
            self.staff('read',session=a,link='0'*64)
        self.staff('mark',pos=0,prev=0,status='found',actual='2',session=a,note='Проверено')
        self.assertEqual(self.staff('read',session=a)['updates'][0]['mine'],1)
        result = self.staff('read',session=b,after=0)
        self.assertNotIn('items',result)
        self.assertNotIn('members',result)
        self.assertNotIn('profile',result['updates'][0])
        self.assertEqual(result['updates'][0]['mine'],0)
        self.staff('leave',session=a)
        with self.assertRaises(Problem):
            self.staff('read',session=a)
        report = self.db.owner(dict(cmd='read',id=self.id))
        self.assertEqual(len(set(x['profile'] for x in report['members'])),2)
        self.assertEqual(report['updates'][0]['actual'],'2')
        self.assertNotIn(a,json.dumps(report))
        self.assertTrue(any(x['departed'] for x in report['members']))

    def test_atomic_edit_and_persistence(self):
        def mark(session):
            try:
                return self.staff('mark',pos=0,prev=0,status='found',session=session)['mark']['id']
            except Problem as e:
                return -e.status
        with ThreadPoolExecutor(max_workers=2) as pool:
            result = sorted(pool.map(mark,[self.enroll(),self.enroll()]))
        self.assertEqual(result[0],-409)
        self.assertGreater(result[1],0)
        db2 = Store(self.file)
        restored = db2.owner(dict(cmd='read',id=self.id),self.web.publication,self.origin)
        self.assertNotIn('url',restored['task'])
        self.assertEqual(len(restored['updates']),1)
        self.assertEqual(restored['items'][0]['store'],'Чижик')
        with self.assertRaises(Problem):
            self.enroll()

    def test_pause_resume_and_close(self):
        key = self.enroll()
        self.db.owner(dict(cmd='pause',id=self.id))
        with self.assertRaises(Problem):
            self.staff('read',session=key)
        fresh = self.db.owner(dict(cmd='share',id=self.id),self.web.publication,self.origin)['url'].split('#')[1]
        self.assertNotEqual(fresh,self.link)
        with self.assertRaises(Problem):
            self.staff('read',session=key,link=fresh)
        with self.assertRaises(Problem):
            self.db.owner(dict(cmd='delete',id=self.id))
        self.db.owner(dict(cmd='close',id=self.id))
        with self.assertRaises(Problem):
            self.staff('register',link=fresh,nick='Ник')
        self.db.owner(dict(cmd='delete',id=self.id))
        self.assertEqual(self.db.owner(dict(cmd='list'))['tasks'],[])

    def test_failure_keeps_one_draft_and_never_uses_cloud(self):
        host = pc_server.DesktopHost(self.file.parent/'fresh.db')
        def call(cmd,**params):
            return team_check.call(dict(_window=team_check.WINDOW,hosting='pc',cmd=cmd,**params))
        with patch.object(pc_server,'_host',host),patch.object(team_check,'_owner_key') as cloud, \
                patch.object(pc_server.Publication,'start',side_effect=ValueError('Ошибка сети')):
            with self.assertRaises(ValueError):
                team_check.call(dict(_window='bad',hosting='pc',cmd='list'))
            job = call('create',title='Один',items=[dict(serial='QA-9')])
            for i in range(2):
                with self.assertRaisesRegex(ValueError,'сети'):
                    call('share',id=job['id'])
            self.assertEqual(len(call('list')['tasks']),1)
            self.assertNotIn('url',call('read',id=job['id'])['task'])
            self.assertIsNone(host.publisher)
            cloud.assert_not_called()

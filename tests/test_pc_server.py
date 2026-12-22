import sys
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

    @unittest.skipUnless(sys.platform == 'win32','Uses Windows profile protection')
    def test_return_after_restart_reuses_profile_and_keeps_corrections(self):
        session = self.enroll()
        first = self.staff('mark',pos=0,prev=0,status='found',actual='7',session=session,note='С полки')['mark']
        owner = self.db.owner(dict(cmd='read',id=self.id))
        profile = owner['members'][0]['profile']
        user_code = self.staff('myCode',session=session)['code']
        self.assertRegex(user_code,r'^[0-9]{10}$')
        self.assertEqual(self.db.owner(dict(cmd='profileCode',id=self.id,profile=profile))['code'],user_code)
        self.assertNotIn(user_code,json.dumps(owner))
        self.assertNotIn(user_code,json.dumps(self.staff('read',session=session)))
        old_link = self.link
        self.db = Store(self.file)
        self.web = pc_server.EmployeePage(self.db)
        self.link = self.db.owner(dict(cmd='share',id=self.id),self.web.publication,self.origin)['url'].split('#')[1]
        with self.assertRaises(Problem):
            self.staff('resume',code=user_code,link=old_link)
        returned = self.staff('resume',code=user_code[:5]+' '+user_code[5:],nick='Подмена')
        self.assertEqual(returned['nick'],'Саша')
        current = returned['session']
        self.assertNotEqual(current,session)
        with self.assertRaises(Problem):
            self.staff('read',session=session)
        events = self.staff('read',session=current)['updates']
        self.assertEqual((events[0]['mine'],events[0]['actual'],events[0]['note']),(1,'7','С полки'))
        self.staff('mark',pos=0,prev=first['id'],status='missing',session=current)
        report = self.db.owner(dict(cmd='read',id=self.id))
        self.assertEqual(len(report['members']),1)
        self.assertIsNone(report['members'][0]['departed'])
        self.assertEqual(report['members'][0]['joined'],owner['members'][0]['joined'])
        self.assertEqual([x['profile'] for x in report['updates']],[profile,profile])

    @unittest.skipUnless(sys.platform == 'win32','Uses Windows profile protection')
    def test_manager_can_help_an_existing_member_without_a_saved_code(self):
        session=self.enroll()
        self.staff('mark',pos=1,prev=0,status='found',session=session)
        self.staff('leave',session=session)
        # Re-open a file from 2.2.18. Nothing should rewrite old marks or old IDs.
        with self.db.connect() as db:
            db.execute('DROP TABLE profile_codes')
        self.db=Store(self.file)
        person=self.db.owner(dict(cmd='read',id=self.id))['members'][0]
        request = dict(cmd='profileCode',id=self.id,profile=person['profile'])
        code=self.db.owner(request)['code']
        self.link=self.db.owner(dict(cmd='share',id=self.id),self.web.publication,self.origin)['url'].split('#')[1]
        restored=self.staff('resume',code=code)['session']
        self.assertEqual(self.staff('read',session=restored)['updates'][0]['mine'],1)
        self.db.owner(dict(cmd='close',id=self.id))
        with self.assertRaises(Problem):
            self.db.owner(request)
        with self.assertRaises(Problem):
            self.staff('resume',code=code)
        with self.db.connect(False) as db:
            self.assertEqual(db.execute('SELECT count(*) FROM profile_codes').fetchone()[0],0)

    @unittest.skipUnless(sys.platform == 'win32','Uses Windows profile protection')
    def test_same_name_kept_separate_and_wrong_assignment_denied(self):
        first=self.enroll()
        with self.assertRaises(Problem) as e:
            self.staff('register',nick='сАшА',checkNick=True)
        self.assertEqual(e.exception.status,409)
        other=self.enroll()
        code=self.staff('myCode',session=first)['code']
        profile=self.db.owner(dict(cmd='read',id=self.id))['members'][0]['profile']
        self.assertNotEqual(self.staff('myCode',session=other,profile=profile)['code'],code)
        for cmd in ('profileCode','myCode'):
            with self.assertRaises(Problem):
                self.staff(cmd,profile=profile)
        other_id,other_link=self.new_task()
        with self.assertRaises(Problem):
            self.db.owner(dict(cmd='profileCode',id=other_id,profile=profile))
        with self.assertRaises(Problem):
            self.staff('resume',code=code,link=other_link)
        current=self.staff('resume',code=code)['session']
        with self.assertRaises(Problem):
            self.staff('mark',session=first,pos=1,status='found',prev=0)
        self.staff('mark',session=current,pos=1,status='found',prev=0)
        self.assertEqual(self.staff('read',session=other)['updates'][0]['mine'],0)
        self.assertEqual(len(self.db.owner(dict(cmd='read',id=self.id))['members']),2)

    @unittest.skipUnless(sys.platform == 'win32','Uses Windows profile protection')
    def test_codes_are_private_and_failed_attempts_limited(self):
        session=self.enroll()
        with patch.object(pc_server.secrets,'randbelow',return_value=12345):
            code=self.staff('myCode',session=session)['code']
        self.assertEqual(code,'0000012345')
        with self.db.connect(False) as db:
            sealed=db.execute('SELECT sealed FROM profile_codes').fetchone()[0]
            self.assertNotIn(code.encode(),sealed)
        with patch('pc_checks.now_ms',return_value=100000):
            for i in range(8):
                with self.assertRaises(Problem) as e:
                    self.staff('resume',code='0000012346')
                self.assertEqual(e.exception.status,403)
            with self.assertRaises(Problem) as e:
                self.staff('resume',code=code)
            self.assertEqual(e.exception.status,429)
        with patch('pc_checks.now_ms',return_value=160001):
            self.assertEqual(self.staff('resume',code=code)['nick'],'Саша')

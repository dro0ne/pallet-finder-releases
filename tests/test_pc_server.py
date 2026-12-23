import sys
from contextlib import ExitStack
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
        return self.db.worker(dict({'link':self.link,'cmd':cmd},**params),self.web.publication,self.origin)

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
        for cmd in ('list','create','share','delete','close','pause','test','removeMember','network','linkCopied','rotateLink','configureConnection','connection','reopen'):
            self.assertEqual(self.http('/api/check',dict(cmd=cmd,link=self.link,_window='x'))[0],403)
        req = dict(cmd='register',nick='Тест',link=self.link)
        self.assertEqual(self.http('/api/check',req,origin='https://other.invalid')[0],403)
        self.assertEqual(self.http('/api/check',req,host='another.invalid')[0],404)
        self.assertEqual(self.http('/api/check',req)[0],200)

    def test_only_task_store_can_signal_link_or_session_loss(self):
        session = self.enroll()
        req = dict(cmd='mark',link=self.link,session=session,status='found',pos=0,prev=0)
        status,body = self.http('/api/check',req,host='stale.invalid')
        self.assertEqual(status,404)
        self.assertNotIn('reason',json.loads(body))
        with patch.object(self.web,'publication',''):
            status,body = self.http('/api/check',req)
            self.assertEqual(status,503)
            self.assertNotIn('reason',json.loads(body))
        self.assertEqual(self.http('/api/check',req)[0],200)
        self.staff('leave',session=session)
        status,body = self.http('/api/check',req)
        self.assertEqual((status,json.loads(body)['reason']),(401,'session_ended'))
        self.db.owner(dict(cmd='pause',id=self.id))
        status,body = self.http('/api/check',req)
        self.assertEqual(status,423)
        self.db.owner(dict(cmd='close',id=self.id))
        status,body = self.http('/api/check',req)
        self.assertEqual((status,json.loads(body)['reason']),(404,'link_closed'))

    def test_retry_after_lost_reply_does_not_duplicate_or_overwrite(self):
        session,other=self.enroll(),self.enroll()
        req = dict(pos=0,prev=0,session=session,status='found',actual='7',note='да')
        first = self.staff('mark',**req)
        self.assertEqual(self.staff('mark',**req,retry=True),first)
        self.assertNotIn('profile',first['mark'])
        for different in [dict(session=other),dict(actual='8'),dict(note='нет')]:
            with self.assertRaises(Problem) as e:
                self.staff('mark',**{**req,**different},retry=True)
            self.assertEqual(e.exception.status,409)
        correction = dict(req,prev=first['mark']['id'],actual='8')
        second = self.staff('mark',**correction,retry=True)
        self.assertEqual(self.staff('mark',**correction,retry=True),second)
        with self.assertRaises(Problem) as e:
            self.staff('mark',**dict(req,actual='8'),retry=True)
        self.assertEqual(e.exception.status,409)
        self.assertEqual(len(self.staff('read',session=session)['updates']),2)

    def test_legacy_task_waits_for_owner_and_preserves_results(self):
        session=self.enroll()
        self.staff('mark',pos=1,prev=0,session=session,status='found')
        # 2.2.21 recorded the secret but not the address used to issue it.
        with self.db.connect() as db:
            db.execute('ALTER TABLE tasks DROP COLUMN link_origin')
        reopened=Store(self.file)
        self.assertNotIn('url',reopened.owner(dict(cmd='read',id=self.id))['task'])
        task=reopened.owner(dict(cmd='share',id=self.id),self.web.publication,self.origin)
        self.assertTrue(task['addressPending'])
        self.assertNotIn('url',task)
        with self.assertRaises(Problem):
            reopened.worker(dict(link=self.link,session=session,cmd='read'),self.web.publication,self.origin)
        changed=reopened.owner(dict(cmd='rotateLink',id=self.id,previous=task['linkRef']),self.web.publication,self.origin)
        self.assertNotEqual(changed['url'].split('#')[1],self.link)
        data=reopened.owner(dict(cmd='read',id=self.id))
        self.assertEqual(len(data['members']),1)
        self.assertEqual([x['status'] for x in data['updates']],['found'])

    def test_concurrent_manager_windows_exactly_one_renewal(self):
        task=self.db.owner(dict(cmd='share',id=self.id),self.web.publication,self.origin)
        def rotate(_):
            try:
                new=self.db.owner(dict(cmd='rotateLink',id=self.id,previous=task['linkRef']),self.web.publication,self.origin)
                return new['url']
            except Problem as e:
                self.assertEqual(e.status,409)
        with ThreadPoolExecutor(max_workers=2) as pool:
            urls=list(filter(None,pool.map(rotate,range(2))))
        self.assertEqual(len(urls),1)
        self.assertEqual(self.db.owner(dict(cmd='share',id=self.id),self.web.publication,self.origin)['url'],urls[0])

    @unittest.skipUnless(sys.platform == 'win32','Uses Windows profile protection')
    def test_reopen_old_closed_task_locally_with_history(self):
        session=self.enroll()
        first=self.staff('mark',pos=0,prev=0,status='found',session=session,note='С полки')['mark']
        owner=self.db.owner(dict(cmd='read',id=self.id))
        profile=owner['members'][0]['profile']
        self.staff('myCode',session=session)
        self.db.owner(dict(cmd='close',id=self.id))
        with self.db.connect() as db:
            db.execute('ALTER TABLE tasks DROP COLUMN link_origin')
        host=pc_server.DesktopHost(self.file)
        self.addCleanup(host.stop)
        task=host.owner(dict(cmd='read',id=self.id))['task']
        self.assertTrue(task['closed'])
        args=dict(id=self.id,cmd='reopen',closedAt=task['closed'])
        with patch.object(pc_server,'_host',host),patch.object(pc_server,'Publication') as service:
            with self.assertRaises(ValueError):
                team_check.call(dict(args,hosting='pc',_window='bad'))
            with self.assertRaises(Problem):
                host.owner(dict(args,closedAt=task['closed']-1))
            self.assertTrue(team_check.call(dict(args,hosting='pc',_window=team_check.WINDOW))['reopened'])
            service.assert_not_called()
        with self.assertRaises(Problem):
            host.owner(args)
        result=host.owner(dict(cmd='read',id=self.id))
        self.assertFalse(result['task']['closed'])
        self.assertNotIn('url',result['task'])
        self.assertEqual(len(result['members']),1)
        self.assertEqual(result['members'][0]['profile'],profile)
        self.assertEqual(result['updates'],owner['updates'])
        self.assertEqual(len(host.owner(dict(cmd='list'))['tasks']),1)
        self.db=host.store
        fresh=self.db.owner(dict(cmd='share',id=self.id),self.web.publication,self.origin)['url'].split('#')[1]
        self.assertNotEqual(fresh,self.link)
        for link in (self.link,fresh):
            with self.assertRaises(Problem):
                self.staff('read',session=session,link=link)
        code=host.owner(dict(cmd='profileCode',id=self.id,profile=profile))['code']
        key=self.staff('resume',code=code,link=fresh)['session']
        self.assertEqual(self.staff('read',session=key,link=fresh)['updates'],[first])
        self.staff('mark',pos=1,prev=0,session=key,link=fresh,status='found')
        self.assertEqual(len(host.owner(dict(cmd='read',id=self.id))['updates']),2)
        host.owner(dict(cmd='close',id=self.id))
        host.owner(dict(cmd='delete',id=self.id))
        with self.assertRaises(Problem):
            host.owner(args)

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
        self.assertEqual(fresh,self.link)
        self.assertEqual(self.staff('read',session=key,link=fresh)['updates'],[])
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
        self.assertRegex(user_code,r'^[0-9]{5}$')
        self.assertEqual(self.db.owner(dict(cmd='profileCode',id=self.id,profile=profile))['code'],user_code)
        self.assertNotIn(json.dumps(user_code),json.dumps(owner))
        self.assertNotIn(json.dumps(user_code),json.dumps(self.staff('read',session=session)))
        old_link = self.link
        self.db = Store(self.file)
        self.web = pc_server.EmployeePage(self.db)
        self.link = self.db.owner(dict(cmd='share',id=self.id),self.web.publication,self.origin)['url'].split('#')[1]
        self.assertEqual(self.link,old_link)
        self.assertEqual(len(self.staff('read',session=session)['updates']),1)
        returned = self.staff('resume',code=user_code[:2]+' '+user_code[2:],nick='Подмена')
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
        with patch.object(pc_server.secrets,'randbelow',return_value=123):
            code=self.staff('myCode',session=session)['code']
        self.assertEqual(code,'00123')
        with self.db.connect(False) as db:
            sealed=db.execute('SELECT sealed FROM profile_pins').fetchone()[0]
            self.assertNotIn(code.encode(),sealed)
        with patch('pc_checks.now_ms',return_value=100000):
            for i in range(5):
                with self.assertRaises(Problem) as e:
                    self.staff('resume',code='00124')
                self.assertEqual(e.exception.status,403)
            with self.assertRaises(Problem) as e:
                self.staff('resume',code=code)
            self.assertEqual(e.exception.status,429)
        with patch('pc_checks.now_ms',return_value=160001):
            self.assertEqual(self.staff('resume',code=code)['nick'],'Саша')
    @unittest.skipUnless(sys.platform == 'win32','Uses Windows profile protection')
    def test_old_code_and_short_code_both_revoked_on_removal(self):
        session = self.enroll()
        other = self.enroll()
        profile = self.db.owner(dict(cmd='read',id=self.id))['members'][0]['profile']
        long_code = '0000100123'
        with self.db.connect() as db:
            db.execute('INSERT INTO profile_codes(task,profile,prefix,sealed) VALUES(?,?,?,?)',
                       (self.id,profile,long_code[:4],team_check._protect(long_code.encode(),True)))
        short = self.staff('myCode',session=session)['code']
        self.assertRegex(short,r'^[0-9]{5}$')
        self.staff('resume',code='00001 00123')
        restored = self.staff('resume',code=short)['session']
        self.staff('mark',pos=0,prev=0,status='found',session=restored)
        second,_ = self.new_task()
        with self.assertRaises(Problem):
            self.db.owner(dict(cmd='removeMember',id=second,profile=profile))
        with self.assertRaises(Problem):
            self.staff('removeMember',session=other,id=self.id,profile=profile)
        self.db.owner(dict(cmd='removeMember',id=self.id,profile=profile))
        for code in (short,long_code):
            with self.assertRaises(Problem):
                self.staff('resume',code=code)
        with self.assertRaises(Problem):
            self.staff('read',session=restored)
        with self.assertRaises(Problem):
            self.db.owner(dict(cmd='profileCode',id=self.id,profile=profile))
        report=self.db.owner(dict(cmd='read',id=self.id))
        self.assertEqual(len(report['members']),1)
        self.assertNotEqual(report['members'][0]['profile'],profile)
        self.assertEqual(report['updates'][0]['profile'],profile)
        self.assertEqual(self.staff('read',session=other)['updates'][0]['status'],'found')
        self.staff('mark',pos=1,prev=0,status='missing',session=other)
        with self.db.connect(False) as db:
            for table in ('profile_codes','profile_pins'):
                self.assertEqual(db.execute('SELECT count(*) FROM '+table+' WHERE profile=?',(profile,)).fetchone()[0],0)

    @unittest.skipUnless(sys.platform == 'win32','Uses Windows profile protection')
    def test_short_codes_do_not_collide_or_lose_zeroes(self):
        a,b = self.enroll(),self.enroll()
        with patch.object(pc_server.secrets,'randbelow',side_effect=[1,1,2]):
            self.assertEqual(self.staff('myCode',session=a)['code'],'00001')
            self.assertEqual(self.staff('myCode',session=b)['code'],'00002')
        self.db.owner(dict(cmd='close',id=self.id))
        with self.db.connect(False) as db:
            self.assertEqual(db.execute('SELECT count(*) FROM profile_pins').fetchone()[0],0)


class LinkRecoveryTests(unittest.TestCase):
    def setUp(self):
        d=tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.host=pc_server.DesktopHost(Path(d.name)/'recover.db')
        self.addCleanup(self.host.stop)
        self.stack=ExitStack()
        self.addCleanup(self.stack.close)
        self.stack.enter_context(patch.object(self.host,'_watch',lambda stop:None))
        class Fake:
            def __init__(self,store):
                self.page=pc_server.EmployeePage(store)
                self.address='https://first.example'
                self.up=True
                self.checked=True
            def online(self):return self.up
            def verify(self):return self.checked
            def start(self):pass
            def cancel_start(self):self.up=False
            def stop(self):self.up=False
        self.Fake=Fake
        self.stack.enter_context(patch.object(pc_server,'Publication',Fake))
        self.job=self.host.owner(dict(cmd='create',title='Test',items=[dict(serial='SN')]))['id']
        self.first=self.host.owner(dict(cmd='share',id=self.job))
        self.publisher=self.host.publisher
        self.cancel=self.host.cancel

    def test_address_change_requires_explicit_owner_approval(self):
        old=self.first['url']
        self.publisher.address='https://changed.example'
        self.publisher.checked=False
        self.assertFalse(self.host._check(self.cancel))
        task=self.host.owner(dict(cmd='read',id=self.job))['task']
        self.assertEqual(task['network']['phase'],'checking')
        self.assertNotIn('url',task)
        self.assertTrue(task['sharing'])
        self.publisher.checked=True
        self.assertTrue(self.host._check(self.cancel))
        task=self.host.owner(dict(cmd='read',id=self.job))['task']
        self.assertNotIn('url',task)
        self.assertTrue(task['addressPending'])
        self.assertTrue(task['network']['changed'])
        self.assertIs(self.host.publisher,self.publisher)
        self.assertTrue(self.host.owner(dict(cmd='network'))['changed'])
        with self.assertRaises(Problem):
            self.host.store.worker(dict(cmd='register',nick='Тест',link=old.split('#')[1]),
                                   self.publisher.page.publication,self.publisher.address)
        args=dict(cmd='rotateLink',id=self.job,previous=task['linkRef'],revision=task['network']['revision'])
        with self.assertRaises(ValueError):
            self.host.owner(dict(args,revision=0))
        approved = self.host.owner(args)
        self.assertTrue(approved['url'].startswith('https://changed.example/#'))
        self.assertNotEqual(approved['url'].split('#')[1],old.split('#')[1])
        self.assertFalse(self.host.owner(dict(cmd='network'))['changed'])
        with self.assertRaises(Problem):
            self.host.owner(args)

    def test_failure_then_recovery_survives_without_reopening_paused_tasks(self):
        another=self.host.owner(dict(cmd='create',title='Two',items=[dict(serial='SN2')]))['id']
        self.host.owner(dict(cmd='share',id=another))
        self.publisher.up=False
        with patch.object(self.Fake,'start',side_effect=ValueError('temporary')):
            self.assertFalse(self.host._check(self.cancel))
        self.assertEqual(self.host.owner(dict(cmd='network'))['phase'],'reconnecting')
        self.host.owner(dict(cmd='pause',id=another))
        self.assertTrue(self.host._check(self.cancel))
        self.assertIsNot(self.host.publisher,self.publisher)
        self.assertEqual(self.host.owner(dict(cmd='read',id=self.job))['task']['url'],self.first['url'])
        self.assertNotIn('url',self.host.owner(dict(cmd='read',id=another))['task'])
        self.host.owner(dict(cmd='close',id=self.job))
        self.assertTrue(self.cancel.is_set())
        self.host._check(self.cancel)
        self.assertIsNone(self.host.publisher)

    def test_manual_rotation_is_scoped_and_needs_local_proof(self):
        second=self.host.owner(dict(cmd='create',title='Two',items=[dict(serial='SN2')]))['id']
        other=self.host.owner(dict(cmd='share',id=second))
        old=self.first['url'].split('#')[1]
        db=self.host.store
        def call(cmd,link=old,**data):
            return db.worker(dict(cmd=cmd,link=link,**data),self.publisher.page.publication,self.publisher.address)
        session=call('register',nick='QA')['session']
        call('mark',pos=0,prev=0,session=session,status='found')
        args=dict(cmd='rotateLink',id=self.job,previous=self.first['linkRef'],revision=self.first['network']['revision'])
        with patch.object(pc_server,'_host',self.host):
            with self.assertRaises(ValueError):
                team_check.call(dict(args,hosting='pc',_window='bad'))
            with self.assertRaises(Problem):
                call('rotateLink',session=session,previous=args['previous'])
            self.assertEqual(self.host.owner(dict(cmd='read',id=self.job))['task']['url'],self.first['url'])
            new=team_check.call(dict(args,hosting='pc',_window=team_check.WINDOW))
        self.assertNotEqual(new['url'],self.first['url'])
        with self.assertRaises(Problem):
            call('read',session=session)
        with self.assertRaises(Problem):
            call('register',nick='QA')
        with self.assertRaises(Problem):
            call('read',link=new['url'].split('#')[1],session=session)
        self.assertEqual(self.host.owner(dict(cmd='read',id=second))['task']['url'],other['url'])
        state=self.host.owner(dict(cmd='read',id=self.job))
        self.assertEqual(len(state['members']),1)
        self.assertEqual(len(state['updates']),1)
        self.assertTrue(state['members'][0]['departed'])

    def test_stable_address_survives_pause_restart_and_network_change(self):
        with self.assertRaises(ValueError):
            self.host.owner(dict(cmd='configureConnection',origin='https://office.example.org'))
        self.host.owner(dict(cmd='pause',id=self.job))
        for bad in ('http://a.org','https://127.0.0.1','https://bad.org:8875','https://a.org/app',
                    'https://a.org#id','https://someone@a.org','https://a.org?q','https://x.localhost',None):
            with self.assertRaises(ValueError):
                self.host.owner(dict(cmd='configureConnection',origin=bad))
        self.host.owner(dict(cmd='configureConnection',origin='https://OFFICE.example.org/'))
        class Gateway(self.Fake):
            def __init__(self,store,origin):
                super().__init__(store)
                self.address=origin
        with patch.object(pc_server,'FixedPublication',Gateway):
            pending=self.host.owner(dict(cmd='share',id=self.job))
            self.assertTrue(pending['addressPending'])
            self.assertNotIn('url',pending)
            stable=self.host.owner(dict(cmd='rotateLink',id=self.job,previous=pending['linkRef'],
                                        revision=pending['network']['revision']))['url']
            self.assertTrue(stable.startswith('https://office.example.org/#'))
            self.host.publisher.up=False
            self.assertTrue(self.host._check(self.host.cancel))
            self.assertEqual(self.host.owner(dict(cmd='read',id=self.job))['task']['url'],stable)
            self.host.owner(dict(cmd='pause',id=self.job))
            self.assertEqual(self.host.owner(dict(cmd='share',id=self.job))['url'],stable)
            self.host.stop()
            again=pc_server.DesktopHost(self.host.store.path)
            self.addCleanup(again.stop)
            self.assertEqual(again.owner({'cmd':'connection'})['origin'],'https://office.example.org')
            task=again.owner(dict(cmd='read',id=self.job))['task']
            self.assertNotIn('url',task)
            self.assertFalse(task.get('sharing'))
            self.assertEqual(again.owner(dict(cmd='share',id=self.job))['url'],stable)

    def test_pause_while_reconnecting_wins(self):
        self.publisher.up=False
        def pause():
            self.host.owner(dict(cmd='pause',id=self.job))
        with patch.object(self.Fake,'start',side_effect=pause):
            self.host._check(self.cancel)
        self.assertIsNone(self.host.publisher)
        self.assertIsNone(self.host.pending)
        self.assertEqual(self.host.owner(dict(cmd='network'))['phase'],'off')
        self.assertNotIn('url',self.host.owner(dict(cmd='read',id=self.job))['task'])

    def test_slow_check_does_not_close_a_working_connection(self):
        self.host.last_check=-1000
        self.publisher.checked=False
        self.host._check(self.cancel)
        self.assertTrue(self.publisher.online())
        self.assertEqual(self.host.owner(dict(cmd='network'))['phase'],'uncertain')
        self.publisher.page.last_request=self.host.last_check+1
        self.host._check(self.cancel)
        self.assertEqual(self.host.owner(dict(cmd='network'))['phase'],'online')

    def test_announcement_does_not_terminate_healthy_connection(self):
        class Messages:
            def __iter__(self):
                yield b'Updated: https://aaaaaaaa.app.lhr.life\n'
                yield b'New domain: https://bbbbbbbb.app.lhr.life\n'
                self.assertion=True
        self.stack.close()
        real=pc_server.Publication(self.host.store)
        from unittest.mock import Mock
        messages=Messages()
        real.process=Mock(stdout=messages)
        real.process.poll.return_value=0
        real._monitor()
        self.assertTrue(messages.assertion)
        self.assertEqual(real.address,'https://bbbbbbbb.app.lhr.life')
        real.process.terminate.assert_not_called()

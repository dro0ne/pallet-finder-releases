import sys
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch, Mock

import team_check as team


class OwnerBridgeTest(unittest.TestCase):
    def test_invalid_window_or_unreadable_key_cannot_call_service(self):
        with patch.object(team,'_path') as path, patch.object(team,'_post') as opener:
            path.return_value.read_bytes.side_effect=FileNotFoundError()
            for payload in ({'cmd':'list'},{'cmd':'list','_window':'wrong'},
                            {'cmd':'list','_window':team.WINDOW},{'cmd':'mark','_window':team.WINDOW}):
                with self.assertRaises(ValueError):
                    team.call(payload)
            self.assertFalse(team.has_owner())
            opener.assert_not_called()

    def test_owner_key_is_not_in_the_share_url_or_request_body(self):
        key='1'*64
        link='2'*64
        opener=Mock()
        opener.return_value=(200,json.dumps({'task':{'link':link}}).encode())
        with patch.object(team,'_path') as path, patch.object(team,'_protect',return_value=key.encode()), patch.object(team,'_post',new=opener):
            path.return_value.read_bytes.return_value=b'opaque'
            answer=team.call(dict(_window=team.WINDOW,cmd='read',id='test'))
        req=opener.call_args.args[0]
        self.assertEqual(req.full_url,team.ORIGIN+'/api/check')
        self.assertEqual(json.loads(req.data),dict(cmd='read',id='test'))
        self.assertEqual(req.get_header('Authorization'),'Bearer pf1_'+key)
        self.assertEqual(answer,{'task':{'url':team.ORIGIN+'/#'+link}})

    @unittest.skipUnless(sys.platform=='win32','Requires Windows DPAPI')
    def test_first_use_without_registration_and_independent_profiles(self):
        with tempfile.TemporaryDirectory() as d:
            base=Path(d)
            first,second=base/'profile-a'/'team-owner.dat',base/'profile-b'/'team-owner.dat'
            with patch.object(team,'_path',return_value=first),patch.object(team,'_post') as opener:
                with self.assertRaises(ValueError):
                    team.call(dict(cmd='list',_window='wrong'))
                self.assertFalse(first.exists())
                opener.return_value=(200,b'{"tasks":[]}')
                self.assertEqual(team.call(dict(cmd='list',_window=team.WINDOW)),{'tasks':[]})
                self.assertTrue(team.has_owner())
                key=team._owner_key()
                self.assertNotIn(key.encode(),first.read_bytes())
                self.assertEqual(key,team._owner_key())
            with patch.object(team,'_path',return_value=second):
                self.assertNotEqual(team._owner_key(),key)
            with patch.object(team,'_path',return_value=first):
                self.assertEqual(team._owner_key(),key)

    @unittest.skipUnless(sys.platform=='win32','Requires Windows DPAPI')
    def test_preserves_legacy_and_never_resets_unreadable_keys(self):
        with tempfile.TemporaryDirectory() as d,patch.object(team,'_path',return_value=Path(d)/'team-owner.dat'):
            path=team._path()
            old=team._protect(b'1'*64,True)
            path.write_bytes(old)
            self.assertEqual(team._owner_key(),'1'*64)
            self.assertEqual(path.read_bytes(),old)
            path.write_bytes(b'damaged')
            with self.assertRaises(OSError):
                team._owner_key()
            self.assertEqual(path.read_bytes(),b'damaged')

    def test_application_opens_checks_on_clean_profile(self):
        import launcher
        from contextlib import ExitStack
        with ExitStack() as stack:
            stack.enter_context(patch.object(launcher,'server_ready',return_value=False))
            stack.enter_context(patch.object(launcher.app_windows,'close'))
            stack.enter_context(patch.object(launcher,'ThreadingHTTPServer'))
            stack.enter_context(patch.object(launcher,'watch_windows'))
            stack.enter_context(patch.object(launcher,'open_window'))
            stack.enter_context(patch.object(launcher,'FROZEN',False))
            stack.enter_context(patch.object(team,'has_owner',return_value=False))
            render=stack.enter_context(patch.object(launcher,'prepare_html'))
            launcher.main()
            render.assert_called_once_with(team.WINDOW)

    def test_owner_setup_is_separate_from_release_files(self):
        import launcher
        with tempfile.TemporaryDirectory() as d:
            base=Path(d)
            source=base/launcher.SOURCE_NAME
            source.write_bytes(b'<!-- TEAM_WINDOW -->')
            with patch.object(launcher,'RESOURCES',base),patch.object(launcher,'app_directory',return_value=base):
                self.assertEqual(launcher.prepare_html(),source)
                ready=launcher.prepare_html(team.WINDOW)
            self.assertNotEqual(ready,source)
            self.assertIn(team.WINDOW,ready.read_text())
            self.assertNotIn(team.WINDOW,source.read_text())

    def test_no_following_redirects_with_credentials(self):
        self.assertIsNone(team.NoRedirect().redirect_request(None,None,302,'',{},'https://example.com/'))

    def test_sanitized_network_diagnosis_and_no_replay_after_create(self):
        for code, text in [(12007, 'DNS'), (12002, 'вовремя'), (12175, 'сертификат'),
                           (12030, 'прервалось'), (12167, 'прокси'), (10013, 'разрешила'),
                           (12029, 'подключиться')]:
            error=OSError('private manager token')
            error.winerror=code
            with self.subTest(code=code), patch.object(team,'_owner_key',return_value='a'*64), \
                    patch.object(team,'_post',side_effect=error) as post:
                with self.assertRaisesRegex(ValueError,text) as failure:
                    team.call(dict(cmd='create',_window=team.WINDOW,items=[]))
                self.assertIn(str(code),str(failure.exception))
                self.assertIn(team.HOST,str(failure.exception))
                self.assertNotIn('private',str(failure.exception))
                post.assert_called_once()

    def test_html_proxy_responses_and_errors_do_not_become_links(self):
        for status, body, text in [
            (200,b'<html>private</html>','другие данные'), (200,b'{}','другие данные'),
            (200,b'{"id":"id","link":"private"}','другие данные'),
            (407,b'private','Прокси'), (403,b'private','HTTP 403'),
            (302,b'private','перенаправление'), (413,b'private','большой'),
            (503,b'private','HTTP 503'), (429,b'private','HTTP 429'),
            (400,json.dumps({'error':'Проверьте список.'}).encode(),'Проверьте список')]:
            with self.subTest(status=status), self.assertRaisesRegex(ValueError,text) as failure:
                team._decode(status,body,'create')
            self.assertNotIn('private',str(failure.exception))

    def test_transient_read_retry_sends_only_list(self):
        with patch.object(team,'_owner_key',return_value='a'*64), \
                patch.object(team,'_post',side_effect=[TimeoutError(), (200,b'{"tasks":[]}')]) as post:
            self.assertEqual(team.call(dict(cmd='list',_window=team.WINDOW)),{'tasks':[]})
        self.assertEqual(post.call_count,2)
        for args in post.call_args_list:
            self.assertEqual(json.loads(args.args[0].data),{'cmd':'list'})

    def test_explicit_proxy_kept_without_fallback(self):
        with patch.object(team,'getproxies_environment',return_value={'https':'http://proxy.test'}), \
                patch.object(team,'_windows_post') as win, patch.object(team,'build_opener') as opener:
            opener.return_value.open.side_effect=team.URLError('Tunnel connection failed: 407')
            with self.assertRaises(team.URLError):
                team._post(Mock(),8)
            win.assert_not_called()

    @unittest.skipUnless(sys.platform=='win32','Requires WinHTTP')
    def test_windows_automatic_proxy_and_redirect_guard(self):
        api=Mock()
        api.WinHttpOpen.return_value=1
        api.WinHttpConnect.return_value=2
        api.WinHttpOpenRequest.return_value=3
        api.WinHttpReceiveResponse.side_effect=ConnectionError()
        req=team.Request(team.ORIGIN+'/api/check',data=b'{}',headers={'Authorization':'Bearer demo'})
        with patch.object(team,'_winhttp',return_value=api), \
                patch.object(team,'getproxies_environment',return_value={}), self.assertRaises(ConnectionError):
            team._post(req,10)
        self.assertEqual(api.WinHttpOpen.call_args.args[1],team.WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY)
        api.WinHttpConnect.assert_called_once_with(1,team.HOST,443,0)
        api.WinHttpOpenRequest.assert_called_once_with(2,'POST','/api/check',None,None,None,team.WINHTTP_FLAG_SECURE)
        options=api.WinHttpSetOption.call_args.args
        self.assertEqual(options[:2],(3,team.WINHTTP_OPTION_DISABLE_FEATURE))
        self.assertEqual(options[2]._obj.value,team.WINHTTP_DISABLE_REDIRECTS)
        self.assertIn('Authorization: Bearer demo',api.WinHttpSendRequest.call_args.args[1])
        self.assertEqual([x.args[0] for x in api.WinHttpCloseHandle.call_args_list],[3,2,1])

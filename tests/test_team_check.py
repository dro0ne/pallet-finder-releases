import sys
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch, Mock

import team_check as team


class OwnerBridgeTest(unittest.TestCase):
    def test_invalid_window_or_unreadable_key_cannot_call_service(self):
        with patch.object(team,'_path') as path, patch.object(team,'build_opener') as opener:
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
        opener.open.return_value=io.BytesIO(json.dumps({'task':{'link':link}}).encode())
        with patch.object(team,'_path') as path, patch.object(team,'_protect',return_value=key.encode()), patch.object(team,'build_opener',return_value=opener):
            path.return_value.read_bytes.return_value=b'opaque'
            answer=team.call(dict(_window=team.WINDOW,cmd='read',id='test'))
        req=opener.open.call_args.args[0]
        self.assertEqual(req.full_url,team.ORIGIN+'/api/check')
        self.assertEqual(json.loads(req.data),dict(cmd='read',id='test'))
        self.assertEqual(req.get_header('Authorization'),'Bearer pf1_'+key)
        self.assertEqual(answer,{'task':{'url':team.ORIGIN+'/#'+link}})

    @unittest.skipUnless(sys.platform=='win32','Requires Windows DPAPI')
    def test_first_use_without_registration_and_independent_profiles(self):
        with tempfile.TemporaryDirectory() as d:
            base=Path(d)
            first,second=base/'profile-a'/'team-owner.dat',base/'profile-b'/'team-owner.dat'
            with patch.object(team,'_path',return_value=first),patch.object(team,'build_opener') as opener:
                with self.assertRaises(ValueError):
                    team.call(dict(cmd='list',_window='wrong'))
                self.assertFalse(first.exists())
                opener.return_value.open.return_value=io.BytesIO(b'{"tasks":[]}')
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


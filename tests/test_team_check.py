import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch, Mock

import team_check as team


class OwnerBridgeTest(unittest.TestCase):
    def test_owner_access_requires_window_and_machine_key(self):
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
        self.assertEqual(req.get_header('Authorization'),'Bearer '+key)
        self.assertEqual(answer,{'task':{'url':team.ORIGIN+'/#'+link}})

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


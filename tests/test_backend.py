import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
from zipfile import ZipFile

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import app_updater as updater
import google_rows
import google_server as server

_major,_minor,_patch=map(int,updater.CURRENT_VERSION.split('.'))
NEXT_VERSION=f'{_major}.{_minor}.{_patch+1}'
LATER_VERSION=f'{_major}.{_minor}.{_patch+2}'


def workbook():
    out=io.BytesIO()
    with ZipFile(out,'w') as z:
        z.writestr('xl/workbook.xml','<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Demo" r:id="rId1"/></sheets></workbook>')
        z.writestr('xl/_rels/workbook.xml.rels','<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>')
        z.writestr('xl/sharedStrings.xml','<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>SN</t></si><si><t xml:space="preserve">Store A\nEntrance 2 </t></si></sst>')
        z.writestr('xl/worksheets/sheet1.xml','<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="B1" t="s"><v>0</v></c></row><row r="2"><c r="B2"><v>9.87654321098765E14</v></c><c r="C2" t="s"><v>1</v></c></row><row r="3"><c r="B3" t="inlineStr"><is><t>00123ABC</t></is></c></row><row r="100"><c r="D100" s="1"/></row></sheetData></worksheet>')
    return out.getvalue()


class BackendTests(unittest.TestCase):
    def test_exact_values_and_no_formatting_only_rows(self):
        rows=google_rows.sheet_values(workbook(),'Demo')
        self.assertEqual(rows,{'1':{'1':'SN'},'2':{'1':'987654321098765','2':'Store A\nEntrance 2 '},'3':{'1':'00123ABC'}})
        with self.assertRaises(ValueError):google_rows.sheet_values(workbook(),'Removed')

    def test_same_book_requests_are_combined_and_signature_skips_rows(self):
        server.book_cache.clear();server.book_locks.clear();data=workbook();calls=[]
        def download(*_):calls.append(1);time.sleep(.03);return data,'Demo.xlsx'
        with patch.object(server,'_download_workbook',side_effect=download):
            with ThreadPoolExecutor(max_workers=2) as pool:list(pool.map(lambda _:server.download_workbook('demo_123456789012345678901'),range(2)))
            self.assertEqual(len(calls),1)
            first=server.selected_values('demo_123456789012345678901','','Demo','')
            second=server.selected_values('demo_123456789012345678901','','Demo',first['signature'])
            self.assertTrue(second['unchanged']);self.assertNotIn('rows',second)
            server.download_workbook('demo_123456789012345678901','',force=True)
            self.assertEqual(len(calls),2)

    def test_update_is_verified_and_older_launcher_finds_newer_binary(self):
        data=b'MZ-test-only';digest=hashlib.sha256(data).hexdigest()
        info={'available':True,'latestVersion':NEXT_VERSION,'url':f'https://github.com/{updater.REPO}/releases/download/v{NEXT_VERSION}/PalletFinder.exe','sha256':digest}
        with tempfile.TemporaryDirectory() as temp,patch.object(updater,'directory',return_value=Path(temp)),patch.object(updater,'urlopen',side_effect=lambda *_args,**_kwargs:io.BytesIO(data)):
            target=updater.stage(info);self.assertEqual(target.read_bytes(),data)
            self.assertEqual(updater.active_update('2.0.0'),target)
            self.assertIsNone(updater.active_update(NEXT_VERSION))
            with self.assertRaises(ValueError):updater.stage({**info,'latestVersion':LATER_VERSION,'url':f'https://github.com/{updater.REPO}/releases/download/v{LATER_VERSION}/PalletFinder.exe','sha256':'0'*64})
            target.write_bytes(b'changed');self.assertIsNone(updater.active_update('2.0.0'))

    def test_latest_release_and_restart_use_public_repo_and_fresh_process(self):
        data={'tag_name':'v'+NEXT_VERSION,'html_url':f'https://github.com/{updater.REPO}/releases/tag/v{NEXT_VERSION}','assets':[{'name':'PalletFinder.exe','browser_download_url':f'https://github.com/{updater.REPO}/releases/download/v{NEXT_VERSION}/PalletFinder.exe','digest':'sha256:'+'1'*64,'size':20}]}
        with patch.object(updater,'urlopen',return_value=io.BytesIO(json.dumps(data).encode())):
            self.assertTrue(updater.latest(force=True)['available'])
        with patch.object(updater.subprocess,'Popen') as launch:
            updater.start_restart(Path("C:/Users/O'Brien/App.exe"),12345)
            args,kwargs=launch.call_args
            self.assertEqual(args[0],[str(Path("C:/Users/O'Brien/App.exe")),"--wait-for-pid","12345"]);self.assertEqual(kwargs['env']['PYINSTALLER_RESET_ENVIRONMENT'],'1')


class LifetimeTests(unittest.TestCase):
    def test_window_keeps_silent_lease_alive_if_minimized(self):
        sessions=server.WindowSessions()
        sessions.touch('window-token-00001','open',sessions.changed-190)
        self.assertFalse(server.should_stop(sessions,lambda:[123]))
        self.assertTrue(server.should_stop(sessions,lambda:[]))

    def test_last_window_close_reload_and_crash_timeout(self):
        sessions=server.WindowSessions();start=sessions.changed
        self.assertFalse(sessions.expired(start+59));self.assertTrue(sessions.expired(start+61))
        sessions.touch('window-token-00001','open',start+1)
        sessions.touch('window-token-00002','open',start+2)
        sessions.touch('window-token-00001','close',start+3)
        self.assertFalse(sessions.expired(start+10))
        sessions.touch('window-token-00002','close',start+11)
        self.assertFalse(sessions.expired(start+13))
        sessions.touch('window-token-00002','open',start+13)
        self.assertFalse(sessions.expired(start+20))
        self.assertTrue(sessions.expired(start+194))
        with self.assertRaises(ValueError):sessions.touch('bad','open')


if __name__=='__main__':unittest.main()

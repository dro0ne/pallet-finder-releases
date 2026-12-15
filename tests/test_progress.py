import hashlib
import io
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch
from http.server import ThreadingHTTPServer
from http.client import HTTPConnection

import app_updater as updater
import google_server as server


class TransferTests(unittest.TestCase):
    def test_updater_counts_real_bytes_and_never_installs_a_corrupt_file(self):
        blob=b'MZ'+b'x'*300000
        version='9.9.9'
        info={'available':True,'latestVersion':version,'url':f'https://github.com/{updater.REPO}/releases/download/v{version}/PalletFinder.exe',
              'size':len(blob),'sha256':hashlib.sha256(blob).hexdigest()}
        events=[]
        with tempfile.TemporaryDirectory() as temp,patch.object(updater,'directory',return_value=Path(temp)),patch.object(updater,'urlopen',side_effect=lambda *a,**kw:io.BytesIO(blob)):
            target=updater.stage(info,lambda *e:events.append(e))
            self.assertEqual(target.read_bytes(),blob)
            self.assertEqual([e[1] for e in events if e[0]=='download'],[0,131072,262144,len(blob)])
            self.assertTrue(all(e[2]==len(blob) for e in events))
            self.assertEqual([e[0] for e in events[-2:]],['verify','install'])
            events.clear()
            with self.assertRaises(ValueError):
                updater.stage({**info,'sha256':'0'*64},lambda *e:events.append(e))
            self.assertNotIn('install',[e[0] for e in events])
            self.assertEqual(target.read_bytes(),blob)
            self.assertFalse(target.with_suffix('.download').exists())

    def test_google_download_without_length_reports_only_bytes(self):
        body=b'PK\x03\x04'+b'a'*160000
        data=io.BytesIO(body)
        data.headers={}
        events=[]
        with patch.object(server,'build_opener') as opener:
            opener.return_value.open.return_value=data
            result,_=server._download_workbook('demo_123456789012345678901','',lambda *e:events.append(e))
        self.assertEqual(result,body)
        self.assertEqual(events[-1],('download',len(body),0))

    def test_bridge_streams_before_the_result_and_keeps_plain_json_compatible(self):
        wait=threading.Event()
        def values(*args):
            args[-1]('download',10,40)
            if not wait.wait(4):raise ValueError('timeout')
            return {'unchanged':True}
        with ThreadingHTTPServer(('127.0.0.1',0),server.Handler) as httpd,patch.object(server,'selected_values',side_effect=values):
            worker=threading.Thread(target=httpd.serve_forever,daemon=True)
            worker.start()
            def post(accept):
                conn=HTTPConnection('127.0.0.1',httpd.server_port,timeout=5)
                conn.request('POST','/api/google-sheet/rows',b'{}',{'Host':f'127.0.0.1:{server.PORT}','Accept':accept})
                return conn.getresponse()
            try:
                with post('application/x-ndjson') as response:
                    self.assertEqual(json.loads(response.readline()),{'phase':'download','received':10,'total':40})
                    wait.set()
                    self.assertEqual(json.loads(response.readline()),{'result':{'unchanged':True}})
                with post('application/json') as response:
                    self.assertEqual(json.loads(response.read()),{'unchanged':True})
                def fail(progress):
                    progress('check')
                    raise ValueError('Тест ошибки')
                with patch.object(updater,'install',side_effect=fail):
                    conn=HTTPConnection('127.0.0.1',httpd.server_port,timeout=5)
                    conn.request('POST','/api/app-update/install',b'{}',{'Host':f'127.0.0.1:{server.PORT}','Accept':'application/x-ndjson'})
                    with conn.getresponse() as response:
                        self.assertEqual(json.loads(response.readline())['phase'],'check')
                        self.assertEqual(json.loads(response.readline()),{'error':'Тест ошибки'})
            finally:
                wait.set()
                httpd.shutdown()
                worker.join()

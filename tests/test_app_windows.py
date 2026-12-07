import sys
from pathlib import Path
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import app_windows


class WindowAPI:
    def __init__(self):
        self.items={1:(app_windows.TITLE,'Chrome_WidgetWin_1'),2:(app_windows.TITLE+' — Microsoft Edge','Chrome_WidgetWin_1'),3:('Другой сайт','Chrome_WidgetWin_1'),4:(app_windows.TITLE,'Notepad')}
        self.closed=[];self.restored=[];self.focused=[]
    def EnumWindows(self,callback,_):
        for handle in list(self.items):callback(handle,0)
    def GetWindowTextW(self,handle,buffer,_):buffer.value=self.items.get(handle,('',''))[0]
    def GetClassNameW(self,handle,buffer,_):buffer.value=self.items.get(handle,('',''))[1]
    def IsWindowVisible(self,handle):return handle in self.items
    def IsWindow(self,handle):return handle in self.items
    def PostMessageW(self,handle,message,*_):
        assert message==0x0010
        self.closed.append(handle);self.items.pop(handle)
    def IsIconic(self,handle):return True
    def ShowWindow(self,handle,command):self.restored.append((handle,command))
    def SetForegroundWindow(self,handle):self.focused.append(handle)


class AppWindowTests(unittest.TestCase):
    def test_restart_closes_only_our_standalone_windows(self):
        api=WindowAPI();api.items[5]=(app_windows.TITLE,'Chrome_WidgetWin_1')
        with patch.object(app_windows,'_api',return_value=api):app_windows.close()
        self.assertEqual(api.closed,[1,5]);self.assertEqual(set(api.items),{2,3,4})

    def test_repeat_launch_restores_existing_window(self):
        api=WindowAPI()
        with patch.object(app_windows,'_api',return_value=api):self.assertTrue(app_windows.activate())
        self.assertEqual(api.restored,[(1,9)]);self.assertEqual(api.focused,[1]);self.assertEqual(api.closed,[])

    def test_blocked_close_does_not_force_kill_browser(self):
        api=WindowAPI()
        with patch.object(api,'PostMessageW'),patch.object(app_windows,'_api',return_value=api),patch.object(app_windows.time,'monotonic',side_effect=[0,11]):
            with self.assertRaises(RuntimeError):app_windows.close(timeout=10)
        self.assertEqual(set(api.items),{1,2,3,4})


if __name__=='__main__':unittest.main()

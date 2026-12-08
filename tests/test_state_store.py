import copy
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import state_store


def workspace(stamp='2026-01-01T10:00:00.000Z'):
    return {'savedAt':stamp,'payload':{'name':'Demo.xlsx','sheet':'Base','rows':{'1':{'0':'Model','1':'SN'},'2':{'0':'Demo','1':'DEMO-SN-001'},'3':{'0':'ПАЛЕТ 3 ⬆'}}},'incoming':{'name':'Stores.xlsx','entries':[{'query':'DEMO-SN-001','sap':'11CT0001','note':'Store A\nDoor 2'}]},'results':[{'query':'DEMO-SN-001','origin':'incoming'}],'manualText':'DEMO-SN-001','ui':{'step':2}}


class StateStoreTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.path=Path(self.temp.name)/'workspaces.sqlite3';self.store=state_store.StateStore(self.path)
    def tearDown(self):self.temp.cleanup()

    def test_workspace_and_metadata_survive_fresh_process_connection(self):
        state=workspace();self.store.save(state,'Сверка списка');reopened=state_store.StateStore(self.path)
        self.assertEqual(reopened.current()['state'],state)
        history=reopened.history();self.assertEqual(len(history),1);self.assertEqual(history[0]['incomingRows'],1);self.assertEqual(history[0]['results'],1)
        self.assertEqual(reopened.get(history[0]['id'])['state']['incoming']['entries'][0]['note'],'Store A\nDoor 2')

    def test_google_sync_timestamps_do_not_displace_work_from_history(self):
        state=workspace();state['payload']['online']={'id':'demo','lastSync':'first'};self.store.save(state)
        state['savedAt']='2026-01-01T10:01:00.000Z';state['payload']['online']['lastSync']='second';self.store.save(state)
        self.assertEqual(len(self.store.history()),1);self.assertEqual(self.store.current()['state']['payload']['online']['lastSync'],'second')

    def test_history_retained_before_empty_reset_and_manual_save(self):
        state=workspace();self.store.save(state)
        self.store.save(state,'Ручное сохранение');self.assertEqual(len(self.store.history()),2)
        self.store.save({'savedAt':'2026-01-01T11:00:00.000Z','payload':{'name':'Empty','sheet':'Base','rows':{},'empty':True},'incoming':None,'results':[]})
        self.assertEqual(len(self.store.history()),3)
        older=self.store.get(self.store.history()[-1]['id']);self.assertEqual(older['state'],state)

    def test_delayed_requests_and_draft_never_overwrite_newer_base(self):
        old=workspace();new=workspace('2026-01-01T11:00:00.000Z');new['payload']['name']='New.xlsx'
        self.store.save(new);self.assertTrue(self.store.save(old)['ignored']);self.assertEqual(self.store.current()['state']['payload']['name'],'New.xlsx')
        self.store.save_draft({'savedAt':'2026-01-01T11:00:01.000Z','manualText':'just typed','scanText':'partial','ui':{'step':2}})
        current=self.store.current()['state'];self.assertEqual(current['payload']['name'],'New.xlsx');self.assertEqual(current['manualText'],'just typed')

    def test_bad_current_row_recovers_from_valid_history(self):
        state=workspace();self.store.save(state)
        with self.store.connect() as db:db.execute("UPDATE current_state SET payload='broken'")
        result=self.store.current();self.assertTrue(result['recovered']);self.assertEqual(result['state'],state)

    def test_invalid_state_does_not_destroy_last_good_state(self):
        state=workspace();self.store.save(state)
        for invalid in [None,{}, {'payload':{}}, {**state,'results':[None]}, {**state,'incoming':{'entries':[None]}}]:
            with self.assertRaises((ValueError,TypeError)):self.store.save(invalid)
        self.assertEqual(self.store.current()['state'],state)

    def test_drafts_coalesce_and_history_is_bounded(self):
        state=workspace();self.store.save(state)
        for number in range(10):state['manualText']=str(number);self.store.save(state,'Черновик')
        self.assertEqual(len(self.store.history()),2)
        with patch.object(state_store,'MAX_HISTORY',3):
            for number in range(5):state['manualText']='result '+str(number);self.store.save(state,'Поиск')
        self.assertEqual(len(self.store.history()),3);self.assertEqual(self.store.get(self.store.history()[0]['id'])['state']['manualText'],'result 4')

    def test_clear_history_keeps_current_workspace_and_draft(self):
        state=workspace();self.store.save(state);self.store.save(state,'Ручное сохранение')
        identifier=self.store.history()[0]['id']
        self.store.save_draft({'savedAt':'2026-01-01T10:00:01.000Z','manualText':'Draft kept','ui':{'step':2}})
        before=self.store.current()['state']
        self.assertEqual(self.store.clear_history(),{'cleared':True,'deleted':2})
        reopened=state_store.StateStore(self.path)
        self.assertEqual(reopened.history(),[]);self.assertEqual(reopened.current()['state'],before)
        with self.assertRaises(ValueError):reopened.get(identifier)
        self.assertEqual(reopened.clear_history()['deleted'],0)

    def test_history_stays_empty_until_work_changes_or_manual_checkpoint(self):
        state=workspace();state['payload']['online']={'lastSync':'first'};self.store.save(state);self.store.clear_history()
        state['savedAt']='2026-01-01T10:01:00.000Z';state['payload']['online']['lastSync']='second'
        self.store.save(state);self.assertEqual(self.store.history(),[])
        state['manualText']='New work';self.store.save(state);self.assertEqual(len(self.store.history()),1)
        self.store.clear_history();self.store.save(state,'Ручное сохранение');self.assertEqual(len(self.store.history()),1)


if __name__=='__main__':unittest.main()

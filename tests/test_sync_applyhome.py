import importlib.util
import json
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('sync', Path(__file__).resolve().parents[1] / 'scripts/sync_applyhome.py')
sync = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sync)


def row(**changes):
    value = {'HOUSE_MANAGE_NO': '2026000001', 'PBLANC_NO': '2026000002',
             'HOUSE_NM': '테스트 공고', 'SUBSCRPT_AREA_CODE_NM': '서울',
             'RCRIT_PBLANC_DE': '20261101', 'RCEPT_BGNDE': '2026-11-26',
             'RCEPT_ENDDE': '2026-11-27', 'TOT_SUPLY_HSHLDCO': '20',
             'PRZWNER_PRESNATN_DE': '20261201'}
    return dict(value, **changes)


class FakeClient:
    def pages(self, endpoint, conditions=None):
        if endpoint == sync.ENDPOINTS['apt'] + 'Detail':
            return [row()]
        if endpoint.endswith('Mdl'):
            return [dict(row(), MODEL_NO='01', HOUSE_TY='084A', LTTOT_TOP_AMOUNT='80,000')]
        return []


class CollectorTests(unittest.TestCase):
    def test_date_formats_and_invalid_dates(self):
        self.assertEqual(sync.iso('20261125'), '2026-11-25')
        self.assertEqual(sync.iso('2026-11-25'), '2026-11-25')
        with self.assertRaises(sync.SyncError):
            sync.iso('2026-02-30')

    def test_normalization_does_not_invent_eligibility(self):
        data = sync.normalize(row(PBLANC_URL='javascript:alert(1)'), 'apt', [])
        self.assertFalse(data['verified'])
        self.assertIsNone(data['requiredDeposit'])
        self.assertEqual(data['eligibleRegions'], [])
        self.assertEqual(data['applyUrl'], '')
        self.assertTrue(data['detailUrl'].startswith('https://www.applyhome.co.kr/'))
        self.assertIsNone(data['priceMin'])

    def test_model_price_is_highest_price_not_minimum_unit_price(self):
        model = dict(row(), MODEL_NO='01', HOUSE_TY='84A', LTTOT_TOP_AMOUNT='80,000')
        data = sync.normalize(row(), 'apt', [model])
        self.assertEqual(data['priceMin'], 80000)
        self.assertIn('최고금액', data['priceLabel'])

    def test_special_supply_units_are_summed_per_type(self):
        a = dict(row(), MODEL_NO='01', SPSPLY_HSHLDCO='30', NWWDS_HSHLDCO='10', MNYCH_HSHLDCO='5', YGMN_HSHLDCO='0')
        b = dict(row(), MODEL_NO='02', SPSPLY_HSHLDCO='12', NWWDS_HSHLDCO='4', MNYCH_HSHLDCO='x')
        data = sync.normalize(row(), 'apt', [a, b])
        self.assertEqual(data['specialUnits']['newlywed'], 14)
        self.assertEqual(data['specialUnits']['multiChild'], 5)  # 형식이 이상한 칸은 0으로 보고 수집은 계속한다.
        self.assertEqual(data['specialUnits']['youth'], 0)
        self.assertEqual(data['specialUnits']['total'], 42)
        self.assertNotIn('specialUnits', sync.normalize(row(), 'apt', [dict(row(), MODEL_NO='01')]))

    def test_rank_dates_are_kept_apart_when_areas_differ(self):
        dates = {'SPSPLY_RCEPT_BGNDE': '2026-12-21', 'SPSPLY_RCEPT_ENDDE': '2026-12-21',
                 'GNRL_RNK1_CRSPAREA_RCPTDE': '2026-12-22', 'GNRL_RNK1_CRSPAREA_ENDDE': '2026-12-22',
                 'GNRL_RNK1_ETC_AREA_RCPTDE': '2026-12-23', 'GNRL_RNK1_ETC_AREA_ENDDE': '2026-12-23',
                 'GNRL_RNK1_ETC_GG_RCPTDE': None, 'GNRL_RNK1_ETC_GG_ENDDE': None,
                 'GNRL_RNK2_CRSPAREA_RCPTDE': '2026-12-24', 'GNRL_RNK2_CRSPAREA_ENDDE': '2026-12-24',
                 'GNRL_RNK2_ETC_AREA_RCPTDE': '2026-12-24', 'GNRL_RNK2_ETC_AREA_ENDDE': '2026-12-24'}
        data = sync.normalize(row(**dates), 'apt', [])
        self.assertEqual(data['steps'], [
            {'key': 'special', 'start': '2026-12-21', 'end': '2026-12-21'},
            {'key': 'rank1', 'area': 'local', 'start': '2026-12-22', 'end': '2026-12-22'},
            {'key': 'rank1', 'area': 'other', 'start': '2026-12-23', 'end': '2026-12-23'},
            {'key': 'rank2', 'start': '2026-12-24', 'end': '2026-12-24'}])
        # 해당지역만 받는 순위는 지역을 남기고, 이상한 날짜 칸은 수집을 멈추지 않고 비운다.
        only_local = sync.normalize(row(GNRL_RNK1_CRSPAREA_RCPTDE='2026-12-22', GNRL_RNK1_CRSPAREA_ENDDE=None,
                                        GNRL_RNK2_CRSPAREA_RCPTDE='미정'), 'apt', [])
        self.assertEqual(only_local['steps'], [{'key': 'rank1', 'area': 'local', 'start': '2026-12-22', 'end': '2026-12-22'}])
        self.assertNotIn('steps', sync.normalize(row(), 'apt', []))
        self.assertNotIn('steps', sync.normalize(row(**dates), 'remndr', []))

    def test_notice_taken_elsewhere_has_no_rank_dates(self):
        """LH 공공분양은 특별공급 접수일이 비어 있고 1순위 칸에 사전청약 당첨자 접수일까지 섞여 있다."""
        ranks = {'GNRL_RNK1_CRSPAREA_RCPTDE': '2026-12-21', 'GNRL_RNK1_CRSPAREA_ENDDE': '2027-01-04',
                 'GNRL_RNK2_CRSPAREA_RCPTDE': '2027-01-05', 'GNRL_RNK2_CRSPAREA_ENDDE': '2027-01-05'}
        model = dict(row(), MODEL_NO='01', NWWDS_HSHLDCO=3, SPSPLY_HSHLDCO=3)
        data = sync.normalize(row(**ranks), 'apt', [model])
        self.assertNotIn('steps', data)
        self.assertEqual(data['applySite'], 'other')
        here = sync.normalize(row(**ranks, SPSPLY_RCEPT_BGNDE='2026-12-20', SPSPLY_RCEPT_ENDDE='2026-12-20'), 'apt', [model])
        self.assertNotIn('applySite', here)
        self.assertEqual([s['key'] for s in here['steps']], ['special', 'rank1', 'rank2'])
        # 특별공급이 없는 공고는 청약홈 접수로 본다.
        self.assertNotIn('applySite', sync.normalize(row(**ranks), 'apt', [dict(row(), MODEL_NO='01', SPSPLY_HSHLDCO=0)]))

    def test_public_housing_flag(self):
        self.assertIs(sync.normalize(row(PUBLIC_HOUSE_SPCLW_APPLC_AT='Y'), 'apt', [])['publicHousing'], True)
        self.assertIs(sync.normalize(row(PUBLIC_HOUSE_SPCLW_APPLC_AT='N'), 'apt', [])['publicHousing'], False)
        self.assertNotIn('publicHousing', sync.normalize(row(), 'apt', []))
        self.assertNotIn('publicHousing', sync.normalize(row(PUBLIC_HOUSE_SPCLW_APPLC_AT='Y'), 'remndr', []))

    def test_zone_and_price_cap(self):
        def zone(**fields):
            return sync.normalize(row(**fields), 'apt', []).get('zone')
        self.assertEqual(zone(SPECLT_RDN_EARTH_AT='Y', MDAT_TRGET_AREA_SECD='Y'), 'speculative')
        self.assertEqual(zone(SPECLT_RDN_EARTH_AT='N', MDAT_TRGET_AREA_SECD='Y'), 'adjusted')
        self.assertEqual(zone(SPECLT_RDN_EARTH_AT='N', MDAT_TRGET_AREA_SECD='N', PUBLIC_HOUSE_EARTH_AT='N'), 'none')
        # 공공주택지구는 가점제 비율이 지구마다 달라서, 값이 없는 공고는 몰라서 비워 둔다.
        self.assertIsNone(zone(SPECLT_RDN_EARTH_AT='N', MDAT_TRGET_AREA_SECD='N', NPLN_PRVOPR_PUBLIC_HOUSE_AT='Y'))
        self.assertIsNone(zone())
        self.assertIs(sync.normalize(row(PARCPRC_ULS_AT='Y'), 'apt', [])['priceCap'], True)
        self.assertNotIn('priceCap', sync.normalize(row(), 'apt', []))
        self.assertNotIn('zone', sync.normalize(row(SPECLT_RDN_EARTH_AT='Y'), 'remndr', []))

    def test_unit_counts_and_areas_per_type(self):
        model = dict(row(), MODEL_NO='01', HOUSE_TY='059.7790 ', LTTOT_TOP_AMOUNT='52080', SUPLY_AR='84.3755', SUPLY_HSHLDCO=7, SPSPLY_HSHLDCO=7)
        self.assertEqual(sync.normalize(row(), 'apt', [model])['types'],
                         [{'label': '059.7790', 'price': 52080, 'supplyArea': 84.3755, 'general': 7, 'special': 7}])
        rent = dict(row(), MODEL_NO='01', TP='59A-1', SUPLY_AMOUNT='19380', EXCLUSE_AR='59.8947', SUPLY_AR='82.8550', SUPLY_HSHLDCO=30)
        data = sync.normalize(row(), 'rent', [rent])
        self.assertEqual(data['types'], [{'label': '59A-1', 'price': 19380, 'area': 59.8947, 'supplyArea': 82.855, 'units': 30}])
        self.assertEqual(data['priceLabel'], '임대보증금')  # 민간임대의 공급금액은 분양가가 아니다.
        left = dict(row(), MODEL_NO='01', HOUSE_TY='084.9557B', LTTOT_TOP_AMOUNT='46000', SUPLY_AR=None, SUPLY_HSHLDCO=1)
        self.assertEqual(sync.normalize(row(), 'remndr', [left])['types'], [{'label': '084.9557B', 'price': 46000, 'units': 1}])

    def test_cross_notice_model_is_rejected(self):
        with self.assertRaises(sync.SyncError):
            sync.normalize(row(), 'apt', [row(PBLANC_NO='999')])

    def test_pages_use_match_count_and_fetch_all(self):
        client = sync.Client('not-a-real-key')
        with patch.object(client, 'request', side_effect=[
            {'data': [row()], 'matchCount': 2, 'totalCount': 100},
            {'data': [row(PBLANC_NO='3')], 'matchCount': 2, 'totalCount': 100},
        ]) as request:
            self.assertEqual(len(client.pages('test')), 2)
            self.assertEqual(request.call_args.args[1]['page'], 2)

    def test_missing_or_repeated_page_rejected(self):
        for second in ([], [row()]):
            client = sync.Client('not-a-real-key')
            with patch.object(client, 'request', side_effect=[
                {'data': [row()], 'matchCount': 2}, {'data': second, 'matchCount': 2}
            ]):
                with self.assertRaises(sync.SyncError):
                    client.pages('test')

    def test_success_and_failure_preserve_last_good_snapshot(self):
        with tempfile.TemporaryDirectory() as folder:
            output, status = Path(folder) / 'listings.json', Path(folder) / 'status.json'
            now = datetime(2026, 11, 25, 9, 37, tzinfo=sync.KST)
            self.assertEqual(sync.run(FakeClient(), output, status, now), 1)
            snapshot = output.read_bytes()
            success = json.loads(status.read_text(encoding='utf-8'))['lastSuccessAt']
            with patch.object(FakeClient, 'pages', side_effect=sync.SyncError('API HTTP 403')):
                with self.assertRaises(sync.SyncError):
                    sync.run(FakeClient(), output, status, now)
            self.assertEqual(output.read_bytes(), snapshot)
            report = json.loads(status.read_text(encoding='utf-8'))
            self.assertEqual(report['status'], 'error')
            self.assertEqual(report['lastSuccessAt'], success)

    def test_partial_failure_never_publishes_partial_list(self):
        with tempfile.TemporaryDirectory() as folder:
            output, status = Path(folder) / 'listings.json', Path(folder) / 'status.json'
            output.write_text('{"old": true}')
            client = FakeClient()
            original = client.pages
            def fail_later(endpoint, conditions=None):
                if endpoint == sync.ENDPOINTS['optional'] + 'Detail':
                    raise sync.SyncError('일부 목록 실패')
                return original(endpoint, conditions)
            client.pages = fail_later
            with self.assertRaises(sync.SyncError):
                sync.run(client, output, status)
            self.assertEqual(output.read_text(), '{"old": true}')

    def test_closed_removed_unknown_schedule_kept(self):
        client = FakeClient()
        def pages(endpoint, conditions=None):
            if endpoint.endswith('Mdl'):
                return []
            if endpoint == sync.ENDPOINTS['apt'] + 'Detail':
                return [row(RCEPT_ENDDE='2026-11-24'), row(PBLANC_NO='3', RCEPT_ENDDE=None)]
            return []
        client.pages = pages
        listings, _ = sync.collect(client, '2026-11-25')
        self.assertEqual([x['pblancNo'] for x in listings], ['3'])

    def test_list_that_stays_empty_keeps_only_that_list_and_still_succeeds(self):
        # 2026-12-12 00:38 KST: remndr·other만 0건. 나머지 목록은 새로 반영하고 빈 목록만 직전 공고를 유지한다.
        with tempfile.TemporaryDirectory() as folder:
            output, status = Path(folder) / 'listings.json', Path(folder) / 'status.json'
            rent = sync.normalize(row(PBLANC_NO='9', RCEPT_ENDDE='2026-12-20'), 'rent', [])
            expired = sync.normalize(row(PBLANC_NO='8', RCEPT_BGNDE='2026-10-30', RCEPT_ENDDE='2026-11-01'), 'rent', [])
            lh = {'id': 'lh1', 'origin': 'lh', 'category': 'rent', 'applyEnd': None}
            old_apt = sync.normalize(row(PBLANC_NO='7'), 'apt', [])
            old = {'meta': {'scannedCounts': {'apt': 2954, 'rent': 195}},
                   'listings': [rent, expired, lh, old_apt]}
            output.write_text(json.dumps(old), encoding='utf-8')
            waits = []
            now = datetime(2026, 11, 27, 0, 18, tzinfo=sync.KST)
            self.assertEqual(sync.run(FakeClient(), output, status, now, sleep=waits.append), 2)
            self.assertEqual(len(waits), sync.EMPTY_RETRIES - 1)
            saved = json.loads(output.read_text(encoding='utf-8'))
            self.assertEqual(sorted(x['pblancNo'] for x in saved['listings']), ['2026000002', '9'])
            self.assertEqual(saved['meta']['scannedCounts']['rent'], 195)
            self.assertEqual(saved['meta']['heldCategories'], {'rent': now.isoformat(timespec='seconds')})
            result = json.loads(status.read_text(encoding='utf-8'))
            self.assertEqual(result['status'], 'ok')
            self.assertIn('공공지원민간임대', result['message'])

    def test_list_empty_for_more_than_two_days_fails(self):
        with tempfile.TemporaryDirectory() as folder:
            output, status = Path(folder) / 'listings.json', Path(folder) / 'status.json'
            old = {'meta': {'scannedCounts': {'apt': 2954, 'rent': 195},
                            'heldCategories': {'rent': '2026-11-24T00:18:00+09:00'}}, 'listings': []}
            output.write_text(json.dumps(old), encoding='utf-8')
            with self.assertRaises(sync.SyncError):
                sync.run(FakeClient(), output, status, datetime(2026, 11, 27, 0, 18, tzinfo=sync.KST),
                         sleep=lambda s: None)
            self.assertEqual(json.loads(output.read_text(encoding='utf-8')), old)
            self.assertEqual(json.loads(status.read_text(encoding='utf-8'))['status'], 'error')

    def test_temporarily_empty_list_recovers_after_retry(self):
        with tempfile.TemporaryDirectory() as folder:
            output, status = Path(folder) / 'listings.json', Path(folder) / 'status.json'
            output.write_text(json.dumps({'meta': {'scannedCounts': {'apt': 2954}}, 'listings': []}), encoding='utf-8')
            client, calls = FakeClient(), []
            original = client.pages
            def flaky(endpoint, conditions=None):
                if endpoint == sync.ENDPOINTS['apt'] + 'Detail':
                    calls.append(1)
                    if len(calls) == 1:
                        return []
                return original(endpoint, conditions)
            client.pages = flaky
            waits = []
            now = datetime(2026, 11, 25, 0, 15, tzinfo=sync.KST)
            self.assertEqual(sync.run(client, output, status, now, sleep=waits.append), 1)
            self.assertEqual(waits, [sync.EMPTY_RETRY_WAIT])
            self.assertEqual(json.loads(status.read_text(encoding='utf-8'))['status'], 'ok')

    def test_all_empty_aborts(self):
        client = FakeClient()
        client.pages = lambda *args: []
        with self.assertRaises(sync.SyncError):
            sync.collect(client, '2026-11-25')

    def test_unexpected_exception_does_not_leak_credentials(self):
        with tempfile.TemporaryDirectory() as folder:
            status = Path(folder) / 'status.json'
            client = FakeClient()
            client.pages = lambda *args: (_ for _ in ()).throw(ValueError('serviceKey=SECRET'))
            with self.assertRaises(sync.SyncError):
                sync.run(client, Path(folder) / 'listings.json', status)
            self.assertNotIn('SECRET', status.read_text(encoding='utf-8'))


if __name__ == '__main__':
    unittest.main()

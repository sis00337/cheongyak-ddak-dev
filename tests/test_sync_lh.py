import importlib.util
import json
import tempfile
import unittest
from datetime import date, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('sync_lh', ROOT / 'scripts/sync_lh.py')
lh = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lh)
TODAY = date(2026, 12, 9)


def row(**changes):
    value = {'PAN_NT_ST_DT': '2026.12.04', 'PAN_ID': '0000061222', 'AIS_TP_CD_NM': '분양주택', 'CNP_CD_NM': '경기도',
             'ALL_CNT': '1', 'SPL_INF_TP_CD': '050', 'AIS_TP_CD': '05', 'PAN_DT': '20261204', 'CCR_CNNT_SYS_DS_CD': '02',
             'DTL_URL': 'https://apply.lh.or.kr/lhapply/apply/wt/wrtanc/selectWrtancInfo.do?panId=0000061222&mi=1027',
             'CLSG_DT': '2026.12.18', 'UPP_AIS_TP_CD': '05', 'PAN_NM': '의정부법조타운 S1블록 공공분양주택 입주자모집공고',
             'UPP_AIS_TP_NM': '분양주택', 'PAN_SS': '공고중'}
    return dict(value, **changes)


SALE_DETAIL = [{'dsSch': [{}]}, {
    'dsSplScdl': [{'HS_SBSC_ACP_TRG_CD_NM': '신혼부부특별', 'ACP_DTTM': '2026.12.15 10:00 ~ 2026.12.16 17:00', 'PZWR_ANC_DT': '20270106'},
                  {'HS_SBSC_ACP_TRG_CD_NM': '일반공급', 'ACP_DTTM': '2026.12.17 10:00 ~ 2026.12.18 17:00', 'PZWR_ANC_DT': '20270106'}],
    'dsSplScdlNm': [{'ACP_DTTM': '접수일시', 'PZWR_ANC_DT': '당첨자발표일'}],
    'dsSbd': [{'LCT_ARA_ADR': '경기도 의정부시 고산동', 'LCT_ARA_DTL_ADR': '698번지 일원'}],
    'dsAhflInfoNm': [{'AHFL_URL': '다운로드', 'SL_PAN_AHFL_DS_CD_NM': '파일구분명'}],
    'dsAhflInfo': [{'AHFL_URL': 'https://apply.lh.or.kr/lhapply/lhFile.do?fileid=1', 'SL_PAN_AHFL_DS_CD_NM': '공고문(hwp)', 'CMN_AHFL_NM': 'a.hwpx'},
                   {'AHFL_URL': 'https://apply.lh.or.kr/lhapply/lhFile.do?fileid=2', 'SL_PAN_AHFL_DS_CD_NM': '공고문(PDF)', 'CMN_AHFL_NM': 'a.pdf'}],
    'resHeader': [{'SS_CODE': 'Y'}]}]
RENT_DETAIL = [{'dsSch': [{}]}, {
    'dsSplScdl': [{'SBSC_ACP_ST_DT': '2026.12.14', 'SBSC_ACP_CLSG_DT': '2026.12.16', 'ACP_DTTM': '~', 'PZWR_ANC_DT': '2027.04.14'}],
    'dsEtcList': [{'PAN_ETC_INF_CD_NM': '공통신청자격', 'ETC_CTS': '무주택자인 미혼 청년\n19세 이상 39세 이하'}],
    'dsAhflInfo': [{'AHFL_URL': 'http://apply.lh.or.kr/lhapply/lhFile.do?fileid=9', 'SL_PAN_AHFL_DS_CD_NM': '공고문(PDF)', 'CMN_AHFL_NM': 'b.pdf'}]}]


class FakeClient:
    def __init__(self, lists, details, supplies=None):
        self.lists, self.details, self.supplies, self.supply_calls = lists, details, supplies or {}, []

    def notices(self, upper, start, end):
        return self.lists.get(upper, [])

    def detail(self, r):
        return lh.blocks(self.details.get(r['PAN_ID'], []))

    def supply(self, r):
        self.supply_calls.append(r['PAN_ID'])
        return lh.blocks(self.supplies.get(r['PAN_ID'], []))


def applyhome(**changes):
    value = {'id': 'ah2026000621', 'houseManageNo': '2026000621', 'pblancNo': '2026000621', 'category': 'apt',
             'name': '의정부법조타운지구 S1블록 공공분양주택', 'region': '경기', 'announceDate': '2026-12-04',
             'applyEnd': '2026-12-18', 'verified': False}
    return dict(value, **changes)


class LhTests(unittest.TestCase):
    def test_client_retries_dropped_connection(self):
        import http.client, io
        calls = []

        class Resp(io.BytesIO):
            def __enter__(self): return self
            def __exit__(self, *a): return False

        def opener(req, timeout):
            calls.append(1)
            if len(calls) < 3:
                raise http.client.RemoteDisconnected('Remote end closed connection without response')
            return Resp(b'{"ok": 1}')

        sleeps = []
        client = lh.Client('k', opener=opener, sleep=sleeps.append)
        self.assertEqual(client.request('x', {}), {'ok': 1})
        self.assertEqual((len(calls), sleeps), (3, [2, 4]))

        def always_down(req, timeout):
            raise ConnectionResetError()
        with self.assertRaises(lh.LhError):
            lh.Client('k', opener=always_down, sleep=lambda *_: None).request('x', {})

    def test_reachable_gives_up_quickly(self):
        tries = []

        def blocked(address, timeout):
            tries.append(address)
            raise TimeoutError()

        class Sock:
            def close(self): pass
        self.assertFalse(lh.reachable(connect=blocked, sleep=lambda *_: None))
        self.assertEqual(tries, [('apis.data.go.kr', 443)] * 3)
        self.assertTrue(lh.reachable(connect=lambda *a, **k: Sock()))

    def test_collected_file_is_merged_and_missing_file_keeps_previous(self):
        now = datetime(2026, 12, 9, 10, tzinfo=lh.KST)
        rent = lh.normalize(row(PAN_ID='5', UPP_AIS_TP_CD='06', AIS_TP_CD_NM='국민임대', PAN_NM='김제 국민임대'), {}, TODAY)
        with tempfile.TemporaryDirectory() as tmp:
            listings, cache, out = (Path(tmp) / n for n in ('listings.json', 'lh.json', 'out.json'))
            listings.write_text(json.dumps({'meta': {}, 'listings': []}), encoding='utf-8')
            cache.write_text(json.dumps({'meta': {'lastSuccessAt': 'x'}, 'listings': [rent]}), encoding='utf-8')
            load = lambda: json.loads(listings.read_text(encoding='utf-8'))
            self.assertEqual(lh.merge_collected(out, listings, cache, now)[0], 'error')
            self.assertEqual([x['lhPanId'] for x in load()['listings']], ['5'])
            self.assertEqual(load()['meta']['lh']['lastSuccessAt'], 'x')
            self.assertEqual(lh.fetch(FakeClient({'05': [row()]}, {'0000061222': SALE_DETAIL}), out, now, lambda *_: None)[0], 'ok')
            self.assertEqual(lh.merge_collected(out, listings, cache, now), ('ok', 'LH 공고 1건 수집'))
            self.assertEqual([x['lhPanId'] for x in load()['listings']], ['0000061222'])
            self.assertEqual(load()['meta']['lh']['lastSuccessAt'], now.isoformat(timespec='seconds'))

    def test_client_stops_at_time_budget_and_names_error_without_key(self):
        from urllib.error import URLError
        now = [0]

        def sleep(seconds):
            now[0] += seconds

        def opener(req, timeout):
            now[0] += timeout
            raise URLError(TimeoutError('serviceKey=secret'))

        client = lh.Client('secret', opener=opener, sleep=sleep, clock=lambda: now[0])
        for upper in lh.UPPER_TYPES:
            with self.assertRaises(lh.LhError) as caught:
                client.notices(upper, TODAY, TODAY)
            if upper == '05':
                self.assertIn('TimeoutError', str(caught.exception))
            self.assertNotIn('secret', str(caught.exception))
        self.assertLess(now[0], lh.TIME_BUDGET + 300)

    def test_partial_failure_keeps_previous_of_failed_type_only(self):
        rent = lambda pan, name, **c: row(PAN_ID=pan, UPP_AIS_TP_CD='06', AIS_TP_CD_NM='국민임대', PAN_NM=name, **c)
        old = [lh.normalize(rent('5', '김제 국민임대'), {}, TODAY),
               lh.normalize(row(PAN_ID='7', PAN_NM='닫힌 단지'), {}, TODAY)]

        class Partial(FakeClient):
            def notices(self, upper, start, end):
                if upper == '06':
                    raise lh.LhError('연결 실패')
                return super().notices(upper, start, end)

        client = Partial({'05': [row(), row(PAN_ID='7', PAN_NM='닫힌 단지', PAN_SS='접수마감')]}, {'0000061222': SALE_DETAIL})
        with tempfile.TemporaryDirectory() as tmp:
            listings, cache = Path(tmp) / 'listings.json', Path(tmp) / 'lh.json'
            listings.write_text(json.dumps({'meta': {}, 'listings': []}), encoding='utf-8')
            cache.write_text(json.dumps({'meta': {'lastSuccessAt': 'x'}, 'listings': old}), encoding='utf-8')
            status, _ = lh.run(client, listings, cache, now=datetime(2026, 12, 9, tzinfo=lh.KST), log=lambda *_: None)
            doc = json.loads(listings.read_text(encoding='utf-8'))
            self.assertEqual(status, 'partial')
            self.assertEqual(sorted(x['lhPanId'] for x in doc['listings']), ['0000061222', '5'])
            self.assertEqual(doc['meta']['lh']['lastSuccessAt'], 'x')

    def test_detail_failure_keeps_previous_dates_and_pdf(self):
        old = lh.normalize(row(), lh.blocks(SALE_DETAIL), TODAY)

        class NoDetail(FakeClient):
            def detail(self, r):
                raise lh.LhError('연결 실패')
        items, _ = lh.collect(NoDetail({'05': [row()]}, {}), TODAY, log=lambda *_: None, cached=[old])
        self.assertEqual((items[0]['applyStart'], items[0]['pdfUrl']), (old['applyStart'], old['pdfUrl']))

    def test_dates_and_regions(self):
        self.assertEqual(lh.lh_date('2026.12.04'), '2026-12-04')
        self.assertEqual(lh.lh_date('20261204'), '2026-12-04')
        self.assertIsNone(lh.lh_date('~'))
        self.assertIsNone(lh.lh_date('9999.12.31'))
        self.assertEqual(lh.region_of('경기도'), '경기')
        self.assertEqual(lh.region_of('전국'), '전국')
        self.assertEqual(lh.region_of('전남광주통합특별시', '전남광주통합특별시 영암군 영암읍'), '전남')
        self.assertEqual(lh.region_of('전남광주통합특별시', '전남광주통합특별시 광산구 수완동'), '광주')

    def test_notice_pdf_skips_forms_and_price_sheets_labelled_as_notice(self):
        u = lambda n: 'https://apply.lh.or.kr/lhapply/lhFile.do?fileid=' + str(n)
        row = lambda n, name, kind='공고문(PDF)': {'AHFL_URL': u(n), 'SL_PAN_AHFL_DS_CD_NM': kind, 'CMN_AHFL_NM': name}
        # 실제 LH 공고(중동 경남아너스빌·양산 매입임대 일반매각)의 첨부 구성
        busan = {'dsAhflInfo': [row(1, '(양식)개인정보제공동의서및무주택서약서등.hwpx'), row(2, '중동경남아너스빌일반매각공고(선착순_261106).hwpx'),
                                row(3, '중동경남아너스빌일반매각공고(선착순_261106).pdf', '공고문')]}
        self.assertEqual(lh.notice_pdf(busan), u(3))
        yangsan = {'dsAhflInfo': [row(4, '붙임1_공급대상및공급가격(2026.05.29.기준).pdf'), row(5, '양산시매입임대잔여주택일반매각선착순동호지정공고문(2026.05.29.).hwp'),
                                  row(6, '양산시매입임대잔여주택일반매각선착순동호지정공고문(2026.05.29.).pdf', '기타'), row(7, '붙임2_주택상태확인서,위임장.pdf')]}
        self.assertEqual(lh.notice_pdf(yangsan), u(6))
        self.assertIsNone(lh.notice_pdf({'dsAhflInfo': [row(8, '평면도.pdf')]}))

    def test_sale_notice_schedule_and_pdf(self):
        item = lh.normalize(row(), lh.blocks(SALE_DETAIL), TODAY)
        self.assertEqual((item['applyStart'], item['applyEnd'], item['winnersDate']), ('2026-12-15', '2026-12-18', '2027-01-06'))
        self.assertEqual(item['pdfUrl'], 'https://apply.lh.or.kr/lhapply/lhFile.do?fileid=2')
        self.assertEqual(item['category'], 'lh_sale')
        self.assertEqual(item['supplyType'], '공공분양')
        self.assertEqual(item['address'], '경기도 의정부시 고산동 698번지 일원')
        self.assertFalse(item['verified'])

    def test_sale_steps_come_from_the_lh_schedule(self):
        when = lambda label, start, end: {'HS_SBSC_ACP_TRG_CD_NM': label, 'ACP_DTTM': f'{start} 10:00 ~ {end} 17:00', 'PZWR_ANC_DT': '20270115'}
        rows = [when('사전청약당첨자', '2026.12.21', '2026.12.22'), when('다자녀특별(85㎡이하)', '2027.01.04', '2027.01.04'),
                when('기관추천', '2027.01.04', '2027.01.04'), when('일반공급(우선)', '2027.01.05', '2027.01.05'),
                when('일반공급(추첨)', '2027.01.05', '2027.01.05'), when('신생아 우선공급', '2027.01.05', '2027.01.05')]
        item = lh.normalize(row(CLSG_DT='2027.01.05'), {'dsSplScdl': rows}, TODAY)
        self.assertEqual(item['steps'], [{'key': 'pre', 'start': '2026-12-21', 'end': '2026-12-22'},
                                         {'key': 'special', 'start': '2027-01-04', 'end': '2027-01-04'},
                                         {'key': 'general', 'start': '2027-01-05', 'end': '2027-01-05'}])
        # 사전청약 당첨자만 받는 날은 새로 신청하는 사람의 접수 시작일이 아니다.
        self.assertEqual((item['applyStart'], item['applyEnd']), ('2027-01-04', '2027-01-05'))
        self.assertEqual((item['specialStart'], item['specialEnd']), ('2027-01-04', '2027-01-04'))
        self.assertEqual((item['openTime'], item['closeTime']), ('10:00', '17:00'))
        # 신혼희망타운은 특별·일반을 나누지 않는다.
        town = lh.normalize(row(UPP_AIS_TP_CD='39', AIS_TP_CD_NM='공공분양(신혼희망)'),
                            {'dsSplScdl': [when('사전청약당첨자', '2026.12.10', '2026.12.11'), when('신혼부부', '2026.12.17', '2026.12.18'),
                                           when('한부모가족', '2026.12.17', '2026.12.18')]}, TODAY)
        self.assertEqual([(s['key'], s.get('label')) for s in town['steps']], [('pre', None), ('general', '본청약')])
        self.assertEqual(town['applyStart'], '2026-12-17')
        self.assertEqual([lh.step_key(x) for x in ('일반공급 1순위', '일반공급 2순위', '협의양도인', '무순위', None)],
                         ['rank1', 'rank2', 'special', 'general', 'general'])

    def test_one_period_has_no_steps_but_keeps_closing_time(self):
        rent = lh.normalize(row(UPP_AIS_TP_CD='06', AIS_TP_CD_NM='행복주택'),
                            {'dsSplScdl': [{'ACP_DTTM': '2026.12.28 09:30 ~ 2026.12.30 16:05'}]}, TODAY)
        self.assertNotIn('steps', rent)
        self.assertEqual((rent['openTime'], rent['closeTime']), ('09:30', '16:05'))
        lease = lh.normalize(row(UPP_AIS_TP_CD='13', AIS_TP_CD_NM='전세임대'),
                             {'dsSplScdl': [{'UST_ACP_ST_DTTM': '2026-03-24 10:00', 'UST_ACP_CLSG_DTTM': '2026-12-31 18:00', 'ACP_DTTM': '~'}]}, TODAY)
        self.assertEqual((lease['applyEnd'], lease['closeTime']), ('2026-12-31', '18:00'))
        # 단지마다 마감 시각이 다르면 하나로 적지 않는다.
        mixed = lh.normalize(row(), {'dsSplScdl': [{'ACP_DTTM': '2026.12.28 10:00 ~ 2026.12.29 16:10'}, {'ACP_DTTM': '2026.12.28 10:00 ~ 2026.12.29 17:00'}]}, TODAY)
        self.assertNotIn('closeTime', mixed)

    def test_rent_notice_uses_subscription_dates_and_requirements(self):
        r = row(PAN_ID='2015122300021183', UPP_AIS_TP_CD='13', AIS_TP_CD_NM='매입임대', CNP_CD_NM='서울특별시',
                PAN_NM='[서울지역본부] 청년 매입임대주택 예비입주자 모집공고')
        item = lh.normalize(r, lh.blocks(RENT_DETAIL), TODAY)
        self.assertEqual((item['applyStart'], item['applyEnd']), ('2026-12-14', '2026-12-16'))
        self.assertEqual(item['category'], 'lh_rent')
        self.assertEqual(item['pdfUrl'], 'https://apply.lh.or.kr/lhapply/lhFile.do?fileid=9')
        self.assertIn('공통신청자격: 무주택자인 미혼 청년 19세 이상 39세 이하', item['extraRequirements'])
        self.assertEqual(item['lhRequirements'], ['공통신청자격: 무주택자인 미혼 청년 19세 이상 39세 이하'])
        self.assertTrue(item['name'].startswith('[서울지역본부]'))

    def test_vague_region_is_read_from_the_notice_name(self):
        """LH는 지역 칸을 '전국'이나 'OO 외'로 뭉뚱그려 주는 일이 많다(2026-12-22 실제 응답)."""
        def regions(raw, name, **extra):
            item = lh.normalize(row(PAN_ID='2015122300021183', UPP_AIS_TP_CD='13', AIS_TP_CD_NM=extra.pop('kind', '매입임대'),
                                    CNP_CD_NM=raw, PAN_NM=name), {}, TODAY)
            return lh.regions_of(dict(item, **extra))
        self.assertEqual(regions('전국', '[서울지역본부] 청년 매입임대주택 예비입주자 모집공고'), ['서울'])
        self.assertEqual(regions('전국', '[광주전남지역본부] 고령자 매입임대'), ['광주', '전남'])
        self.assertEqual(regions('대전광역시 외', '[대전충남] 2026년 12월 청년 매입임대주택 예비입주자 모집공고'), ['대전', '충남'])
        self.assertEqual(regions('인천광역시 외', '[인천지역본부]26년 2차 신혼·신생아Ⅰ 예비입주자 모집공고(인천,부천)'), ['경기', '인천'])
        self.assertEqual(regions('전국', '[청주시 상당구,서원구]일반 매입임대주택 예비입주자 모집 공고'), ['충북'])
        self.assertEqual(regions('전국', '장애인 자립특화형 주택 여기가 입주자 모집공고(경기도 김포시)'), ['경기'])
        self.assertEqual(regions('전국', '2026년 경기남부지역본부 기존주택 등 매입임대주택 모집'), ['경기'])
        # 전세임대는 '서울특별시 외'로 오지만 전국에서 받는다.
        self.assertEqual(regions('서울특별시 외', '2026 다자녀 전세임대 입주자 수시모집 공고', kind='전세임대'), ['전국'])
        # 알 수 없으면(강원·경남에 모두 있는 고성군, 낱말 '고령자'·'무주택') 전국으로 두어 숨기지 않는다.
        self.assertEqual(regions('전국', '고성군 고령자 무주택 매입임대주택 예비입주자 모집'), ['전국'])
        # 한 시도로 온 공고는 이름에 다른 지역처럼 보이는 말이 있어도 그대로 둔다.
        self.assertEqual(regions('부산광역시', '중동 경남아너스빌 잔여세대 일반매각 공고'), ['부산'])
        self.assertEqual(regions('경상북도', '구미화성파크드림 잔여세대 일반매각 공고'), ['경북'])
        three = [{'place': '광주우산 행복주택'}, {'place': '광주하남 행복주택'}, {'place': '영광단주 행복주택'}]
        self.assertEqual(regions('전남광주통합특별시', '광주하남·우산·영광단주 행복주택', supply=three, region='광주'), ['광주', '전남'])
        self.assertEqual(regions('전남광주통합특별시', '광주전남혁신 빛가람LH1단지', supply=[{'place': '광주전남혁신 1단지(빛가람)'}], region='전남'), ['전남'])

    def test_lease_support_notice_uses_its_own_date_columns(self):
        detail = {'dsSplScdl': [{'UST_ACP_ST_DTTM': '2026-03-24 10:00', 'UST_ACP_CLSG_DTTM': '2026-12-31 18:00', 'PZWR_ANC_DT': ''}]}
        self.assertEqual(lh.schedule(detail), ('2026-03-24', '2026-12-31', None))

    def test_notice_dates_are_removed_from_the_shown_name(self):
        for name, shown in (('20261207_부천시 행복주택 예비입주자 모집공고', '부천시 행복주택 예비입주자 모집공고'),
                            ("충주시지역 국민(매입)임대주택 입주자 모집 공고('26.12.18)", '충주시지역 국민(매입)임대주택 입주자 모집 공고'),
                            ('나주용산1 영구임대주택 예비입주자 모집 (입주자모집공고일 : 2026.11.30.)', '나주용산1 영구임대주택 예비입주자 모집'),
                            ('괴산증평3 영구임대주택 예비입주자 모집 공고[2026.12.14]', '괴산증평3 영구임대주택 예비입주자 모집 공고'),
                            ('[충북지역본부]청년 매입임대주택 예비입주자 모집 공고(261215)', '[충북지역본부]청년 매입임대주택 예비입주자 모집 공고'),
                            ('양산시 사송A1 및 사송A2 예비입주자 모집공고(2026.12.15.공고)', '양산시 사송A1 및 사송A2 예비입주자 모집공고'),
                            ('2026년 청년 전세임대 1순위 입주자 수시모집', '2026년 청년 전세임대 1순위 입주자 수시모집')):
            self.assertEqual(lh.display_name(name), shown)
        # 원래 이름은 따로 남겨 같은 공고를 찾을 때 쓴다.
        item = lh.normalize(row(PAN_NM='[정정공고]태백궁전 국민임대 상시모집(26.02.02 공고)'), {}, TODAY)
        self.assertEqual((item['name'], item['noticeName']), ('태백궁전 국민임대 상시모집', '태백궁전 국민임대 상시모집(26.02.02 공고)'))
        self.assertNotIn('noticeName', lh.normalize(row(), {}, TODAY))

    def test_non_housing_and_foreign_links_are_dropped(self):
        self.assertIsNone(lh.normalize(row(UPP_AIS_TP_CD='06', AIS_TP_CD_NM='가정어린이집'), {}, TODAY))
        self.assertIsNone(lh.normalize(row(UPP_AIS_TP_CD='22'), {}, TODAY))
        item = lh.normalize(row(DTL_URL='https://evil.example/lh.or.kr'), {}, TODAY)
        self.assertEqual(item['detailUrl'], lh.LH_HOME)

    def test_newlywed_town_rent_vs_sale(self):
        rent = lh.normalize(row(UPP_AIS_TP_CD='39', AIS_TP_CD_NM='행복주택(신혼희망)'), {}, TODAY)
        sale = lh.normalize(row(UPP_AIS_TP_CD='39', AIS_TP_CD_NM='공공분양(신혼희망)'), {}, TODAY)
        self.assertEqual((rent['category'], sale['category']), ('lh_rent', 'lh_sale'))

    def test_collect_skips_closed_and_keeps_latest_correction(self):
        lists = {'05': [row(), row(PAN_ID='1', PAN_SS='접수마감'), row(PAN_ID='2', CLSG_DT='2026.12.01')],
                 '06': [row(PAN_ID='3', UPP_AIS_TP_CD='06', AIS_TP_CD_NM='행복주택', PAN_NM='부천 행복주택 모집', PAN_NT_ST_DT='2026.11.01'),
                        row(PAN_ID='4', UPP_AIS_TP_CD='06', AIS_TP_CD_NM='행복주택', PAN_NM='[정정공고]부천 행복주택 모집', PAN_NT_ST_DT='2026.11.20')]}
        items, scanned = lh.collect(FakeClient(lists, {'0000061222': SALE_DETAIL}), TODAY, log=lambda *_: None)
        self.assertEqual(sorted(x['lhPanId'] for x in items), ['0000061222', '4'])
        self.assertEqual(scanned['05'], 3)

    def test_same_notice_links_instead_of_duplicating(self):
        sale = lh.normalize(row(), lh.blocks(SALE_DETAIL), TODAY)
        other_block = applyhome(id='ah2', name='의정부법조타운지구 S3블록 공공분양주택')
        merged, counts = lh.merge([applyhome(), other_block], [sale])
        self.assertEqual(counts, {'lhAdded': 0, 'lhLinked': 1})
        linked = next(x for x in merged if x['id'] == 'ah2026000621')
        self.assertEqual(linked['lhPdfUrl'], sale['pdfUrl'])
        self.assertEqual(linked['pdfUrl'], sale['pdfUrl'])
        self.assertNotIn('lhUrl', next(x for x in merged if x['id'] == 'ah2'))
        # 다시 합쳐도 LH 링크가 겹치거나 남지 않는다.
        again, counts = lh.merge(merged, [])
        self.assertEqual(counts, {'lhAdded': 0, 'lhLinked': 0})
        self.assertNotIn('pdfUrl', again[0])

    def test_notice_taken_by_lh_uses_the_lh_schedule_and_can_be_undone(self):
        """청약홈 자료의 1순위·2순위 칸에는 사전청약 당첨자 접수일까지 섞여 있어, LH에서 접수하는 공고는 LH 일정으로 바꾼다."""
        sale = lh.normalize(row(), lh.blocks(SALE_DETAIL), TODAY)
        ah = applyhome(applySite='other', applyStart='2026-12-10', applyEnd='2026-12-18', applyDates='x', specialStart=None, specialEnd=None)
        merged, _ = lh.merge([dict(ah)], [sale])
        got = merged[0]
        self.assertEqual(got['applySite'], 'lh')
        self.assertEqual([s['key'] for s in got['steps']], ['special', 'general'])
        self.assertEqual((got['applyStart'], got['specialStart'], got['closeTime']), ('2026-12-15', '2026-12-15', '17:00'))
        again, _ = lh.merge(merged, [])
        self.assertEqual(again[0], ah)
        # 청약홈이 접수하는 공공분양은 LH에 같은 공고가 있어도 청약홈 일정을 그대로 쓴다.
        own = applyhome(steps=[{'key': 'special', 'start': '2026-12-15', 'end': '2026-12-15'}])
        kept, _ = lh.merge([dict(own)], [sale])
        self.assertEqual(kept[0]['steps'], own['steps'])
        self.assertNotIn('applySite', kept[0])

    def test_byeongjeom_matches(self):
        sale = lh.normalize(row(PAN_NM='병점복합타운 주복1블록 공공분양주택 입주자모집공고', PAN_NT_ST_DT='2026.11.26'), {}, TODAY)
        ah = applyhome(name='병점복합타운 주복1블록 공공분양', announceDate='2026-11-26')
        self.assertTrue(lh.same_notice(sale, ah))
        self.assertFalse(lh.same_notice(sale, applyhome(name='병점역 아이파크 캐슬', announceDate='2026-11-26')))

    def test_run_keeps_previous_lh_on_failure_and_unregistered(self):
        with tempfile.TemporaryDirectory() as tmp:
            listings, cache = Path(tmp) / 'listings.json', Path(tmp) / 'lh.json'
            listings.write_text(json.dumps({'meta': {'count': 1}, 'listings': [applyhome(name='다른 단지')]}), encoding='utf-8')
            rent = lh.normalize(row(PAN_ID='5', UPP_AIS_TP_CD='06', AIS_TP_CD_NM='국민임대', PAN_NM='김제 국민임대'), {}, TODAY)
            cache.write_text(json.dumps({'meta': {'lastSuccessAt': 'x'}, 'listings': [rent] * 1}), encoding='utf-8')

            class Broken:
                def notices(self, *a):
                    raise lh.NotRegistered('LH API 활용신청이 필요합니다')
            now = datetime(2026, 12, 9, 10, tzinfo=lh.KST)
            status, _ = lh.run(Broken(), listings, cache, now=now, log=lambda *_: None)
            doc = json.loads(listings.read_text(encoding='utf-8'))
            self.assertEqual(status, 'not_registered')
            self.assertEqual([x['id'] for x in doc['listings']], ['ah2026000621', 'lh5'])
            self.assertEqual(doc['meta']['lh']['status'], 'not_registered')
            self.assertIn('LH', doc['meta']['scope'])

    def test_run_refuses_sudden_empty(self):
        with tempfile.TemporaryDirectory() as tmp:
            listings, cache = Path(tmp) / 'listings.json', Path(tmp) / 'lh.json'
            listings.write_text(json.dumps({'meta': {}, 'listings': []}), encoding='utf-8')
            rents = [lh.normalize(row(PAN_ID=str(i), UPP_AIS_TP_CD='06', AIS_TP_CD_NM='국민임대', PAN_NM=f'단지{i} 국민임대'), {}, TODAY) for i in range(6)]
            cache.write_text(json.dumps({'meta': {}, 'listings': rents}), encoding='utf-8')
            status, _ = lh.run(FakeClient({}, {}), listings, cache, now=datetime(2026, 12, 9, tzinfo=lh.KST), log=lambda *_: None)
            self.assertEqual(status, 'error')
            self.assertEqual(len(json.loads(listings.read_text(encoding='utf-8'))['listings']), 6)
            self.assertEqual(len(json.loads(cache.read_text(encoding='utf-8'))['listings']), 6)


class SupplyTests(unittest.TestCase):
    TITLES = {'NOW_HSH_CNT': '금회공급 세대수', 'HTY_NNA': '주택형', 'LS_GMY': '임대보증금(원)'}

    def test_rental_rows_give_units_but_no_price(self):
        data = lh.blocks([{'dsSch': [{}]}, {'dsList01Nm': [self.TITLES], 'dsList01': [
            {'NOW_HSH_CNT': '11', 'HSH_CNT': '35', 'HTY_NNA': '16형(청년)', 'LS_GMY': '공고문 참조', 'RFE': '공고문 참조', 'SBD_LGO_NM': '가 단지', 'DDO_AR': '16.77'},
            {'NOW_HSH_CNT': '1,200', 'HTY_NNA': '084.0000', 'SBD_LGO_NM': '나 단지', 'DDO_AR': '84.9'},
            {'NOW_HSH_CNT': '0', 'HTY_NNA': '29형'}]}])
        rows = lh.supply_of(data)
        self.assertEqual([(r['place'], r['label'], r['count']) for r in rows], [('가 단지', '16형(청년)', 11), ('나 단지', '84', 1200)])
        item = {'category': 'lh_rent', 'priceMin': None}
        lh.apply_supply(item, rows)
        self.assertEqual((item['units'], item['priceMin']), (1211, None))

    def test_purchase_rental_rows_give_homes_and_recruits(self):
        rows = lh.supply_of({'dsList02': [{'DNG_HS_ADR': '경남 창원시(진해)', 'LTR_SPL_RMNO': '7', 'QUP_CNT': '21'},
                                          {'DNG_HS_ADR': '경남 창원시(창원)', 'LTR_SPL_RMNO': '6', 'QUP_CNT': '18'}]})
        item = {'category': 'lh_rent'}
        lh.apply_supply(item, rows)
        self.assertEqual((item['units'], item['recruits']), (13, 39))

    def test_sale_price_in_thousand_won_and_won_are_the_same(self):
        for amount in ('502000000', '502000'):
            item = {'category': 'lh_sale'}
            lh.apply_supply(item, lh.supply_of({'dsList01': [{'SIL_HSH_CNT': '146', 'SIL_AMT': amount, 'HTY_NM': '59.0000A'}]}))
            self.assertEqual((item['priceMin'], item['units'], item['supply'][0]['label']), (50200, 146, '59A'))

    def test_known_supply_is_reused_and_failure_keeps_notice(self):
        supply = [{}, {'dsList01': [{'SIL_HSH_CNT': '5', 'HTY_NM': '59'}]}]
        client = FakeClient({'05': [row()]}, {'0000061222': SALE_DETAIL}, {'0000061222': supply})
        first, _ = lh.collect(client, TODAY, log=lambda *_: None)
        self.assertEqual((first[0]['units'], len(client.supply_calls)), (5, 1))
        again, _ = lh.collect(client, TODAY, log=lambda *_: None, cached=first)
        self.assertEqual((again[0]['units'], len(client.supply_calls)), (5, 1))

        class NoSupply(FakeClient):
            def supply(self, r):
                raise lh.LhError('연결 실패')
        items, _ = lh.collect(NoSupply({'05': [row()]}, {'0000061222': SALE_DETAIL}), TODAY, log=lambda *_: None)
        self.assertEqual((len(items), items[0]['units']), (1, None))


class ApplyWayTests(unittest.TestCase):
    """2026-12-23에 열려 있던 LH 공고 66건의 접수처 안내에서 옮긴 문구들."""
    def info(self, guide='', place=None, etc='', category='lh_rent', name='예비입주자 모집공고', timed='', start='2026-12-28', end='2026-12-30'):
        detail = {'dsCtrtPlc': [{'SIL_OFC_GUD_FCTS': guide, **(place or {})}], 'dsEtcInfo': [{'ETC_CTS': etc}], 'dsSplScdl': [{'ACP_DTTM': timed}]}
        return lh.apply_info(detail, category, name, start, end)

    def test_community_center_notices_do_not_send_people_to_the_complex(self):
        for guide in ('■ 신청장소 : 전주시 거주지 행정복지센터(구,주민센터)', '접수장소 : 주민등록거주지 관할 읍면동 행정복지센터',
                      '관할 주민등록지 행정복지센터(주민센터)로 신청 접수하여 주시기 바랍니다.', '나주시 내 거주지 관할 동 주민센터에서 신청접수 받습니다.'):
            out = self.info(guide, {'CTRT_PLC_ADR': '전북특별자치도 전주시 완산구 덕적골1길 5', 'SIL_OFC_TLNO': '063-531-5136'})
            self.assertEqual((out['applyWay'], out.get('applyPlace'), out['applyTel']), ('center', None, '063-531-5136'), guide)

    def test_onsite_and_post_only_notices(self):
        out = self.info('* 참고사항 : 금회 공고는 현장접수만 가능하면 자세한 내용은 첨부파일을 참고하여 주시기 바랍니다.',
                        {'CTRT_PLC_ADR': '전북특별자치도 김제시 하동1길 127(하동,김제하동주공아파트)', 'CTRT_PLC_DTL_ADR': '관리사무소'})
        self.assertEqual((out['applyWay'], out['applyPlace']), ('onsite', '전북특별자치도 김제시 하동1길 127(하동,김제하동주공아파트) 관리사무소'))
        self.assertEqual(self.info('접 수 방 법 : 현장접수(인터넷·모바일 청약 불가)')['applyWay'], 'onsite')
        out = self.info(etc='본 모집공고는 상시모집 공고이며, 현장접수만 가능합니다.', place={'CTRT_PLC_DTL_ADR': '모집공고문 참조'})
        self.assertEqual((out['applyWay'], out.get('applyPlace')), ('onsite', None))
        out = self.info("우편접수만 가능 - 주소 : 서울시 양천구 목동로1길 24 사회복지법인 프리웰 ※ 우편 소인분(2026.12.28.)까지 유효")
        self.assertEqual((out['applyWay'], out['applyPlace']), ('post', '서울시 양천구 목동로1길 24 사회복지법인 프리웰'))
        self.assertIn('우편 소인분(2026.12.28.)까지 유효', out['applyGuide'])

    def test_internet_notices_and_the_days_an_office_opens(self):
        office = {'CTRT_PLC_ADR': '경상남도 양산시 물금읍 청운로 358', 'CTRT_PLC_DTL_ADR': '6층'}
        timed = '2026.12.28 10:00 ~ 2026.12.30 16:10'
        self.assertEqual(self.info('청약신청은 인터넷 또는 모바일 앱(LH청약플러스)으로 가능하며, 현장신청은 불가합니다.')['applyWay'], 'net')
        self.assertEqual(self.info(place=office, timed=timed)['applyWay'], 'net')  # 접수 시각이 적힌 공고는 인터넷으로 받는다
        out = self.info(place={**office, 'TSK_ST_DTTM': '2026.12.30', 'TSK_ED_DTTM': '2026.12.30'}, timed=timed)
        self.assertEqual((out['applyWay'], out['applyPlaceDates']), ('both', ['2026-12-30', '2026-12-30']))
        # 운영 기간 칸에 전체 접수 기간이 적혀 있으면 안내문의 날짜를 쓴다.
        whole = {**office, 'TSK_ST_DTTM': '2026.12.28', 'TSK_ED_DTTM': '2026.12.30'}
        for guide in ('현장 신청접수 2026.12.29.(화) 10:00-16:00 하루만 진행됩니다.', '현장접수는 12.29(화) 10:00~16:00 당일 하루만 가능합니다.',
                      "인터넷/모바일 접수 : '26.12.28(월) 10:00 ■ 현장접수 : '26.12.29(화) 14:00~16:00", '현장 신청접수는 2026년 12월 29일(화)에 가능합니다.'):
            out = self.info(guide, whole, timed=timed)
            self.assertEqual((out['applyWay'], out.get('applyPlaceDates')), ('both', ['2026-12-29', '2026-12-29']), guide)
        # 인터넷 접수 기간은 접수일 칸에 이미 있으므로 직접 가는 사람에게 필요한 줄만 옮긴다.
        out = self.info('인터넷(PC, 모바일) 접수기간은 10.29(화)부터 12.30(수)까지입니다. 인터넷 접수가 어려우신 분에 한하여 현장접수를 도와드립니다.', whole, timed=timed)
        self.assertEqual((out['applyWay'], out.get('applyPlaceDates')), ('both', None))
        self.assertEqual(out['applyGuide'], ['인터넷 접수가 어려우신 분에 한하여 현장접수를 도와드립니다.'])
        self.assertEqual(self.info('현장접수는 11.2(월) 하루만 받습니다. 인터넷 접수도 가능합니다.', whole).get('applyPlaceDates'), None)

    def test_first_come_sales_and_silent_notices(self):
        name = '영천해피포유 미분양매입 잔여세대 선착순 일반매각 공고'
        out = self.info(place={'CTRT_PLC_ADR': '대구광역시 달서구 상화로 272(도원동)', 'SIL_OFC_TLNO': '053-603-2842'}, category='lh_sale', name=name)
        self.assertEqual(out, {'applyWay': 'contract', 'applyPlace': '대구광역시 달서구 상화로 272(도원동)', 'applyTel': '053-603-2842'})
        self.assertEqual(self.info(), {})
        self.assertEqual(self.info('자세한 사항은 공고문을 반드시 확인하시길 바랍니다.'), {})
        self.assertEqual(lh.apply_info({}, 'lh_rent', '청년 매입임대', None, None), {})

    def test_guide_keeps_only_lines_about_applying(self):
        lines = lh.guide_lines('■ 신청접수일 : 2026.12.22.(화) 10:00 ~ 15:00 ■ 전화문의는 장시간 통화대기 등의 불편이 있습니다. ■ 4 신청접수장소 : 정읍시 내 행정복지센터'
                               ' ■ 본 주택은 도배·장판 등 별도의 보수공사 없이 공급합니다. ■ 동호지정 및 계약 일정')
        self.assertEqual(lines, ['신청접수일 : 2026.12.22.(화) 10:00 ~ 15:00', '신청접수장소 : 정읍시 내 행정복지센터'])
        self.assertLessEqual(len(lh.guide_lines('현장접수 ' + '가' * 300)[0]), 151)

    def test_a_notice_carries_the_application_method(self):
        notice = row(PAN_ID='2015122300021209', PAN_NM='괴산증평3 영구임대주택 예비입주자 모집 공고', UPP_AIS_TP_CD='06', AIS_TP_CD_NM='영구임대')
        detail = [RENT_DETAIL[0], {**RENT_DETAIL[1], 'dsCtrtPlc': [{'SIL_OFC_GUD_FCTS': '접수장소 : 관할 읍면동 행정복지센터'}]}]
        self.assertEqual(lh.normalize(notice, lh.blocks(detail), TODAY)['applyWay'], 'center')
        self.assertNotIn('applyWay', lh.normalize(notice, lh.blocks(RENT_DETAIL), TODAY))


class WinnersDateTests(unittest.TestCase):
    def test_first_come_and_closing_day_are_not_winner_dates(self):
        self.assertIsNone(lh.real_winners('잔여세대 일반매각 공고(선착순)', '2027-03-30', '2027-03-31'))
        self.assertIsNone(lh.real_winners('매입임대 잔여주택 공고', '2026-12-31', '2026-12-31'))
        self.assertEqual(lh.real_winners('행복주택 모집공고', '2026-12-30', '2027-04-27'), '2027-04-27')

    def test_saved_notices_are_cleaned_when_merged(self):
        old = {'id': 'lh1', 'origin': 'lh', 'lhPanId': '1', 'category': 'lh_sale', 'name': '잔여세대 선착순 공고', 'region': '전남',
               'applyEnd': '2026-12-31', 'winnersDate': '2026-12-31', 'detailUrl': ''}
        lease = {'id': 'lh2', 'origin': 'lh', 'lhPanId': '2', 'category': 'lh_rent', 'name': '2026 다자녀 전세임대 수시모집(26.03.24 공고)', 'region': '서울',
                 'supplyType': '전세임대', 'applyEnd': '2026-12-31', 'winnersDate': None, 'detailUrl': ''}
        merged, _ = lh.merge([], [old, lease])
        self.assertIsNone(merged[0]['winnersDate'])
        self.assertEqual((merged[0]['regions'], merged[1]['regions'], merged[1]['region']), (['전남'], ['전국'], '전국'))
        self.assertEqual(merged[1]['name'], '2026 다자녀 전세임대 수시모집')
        again, _ = lh.merge([], merged)
        self.assertEqual((again[1]['name'], again[1]['noticeName']), ('2026 다자녀 전세임대 수시모집', '2026 다자녀 전세임대 수시모집(26.03.24 공고)'))


if __name__ == '__main__':
    unittest.main()

import hashlib
import json
import unittest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest import mock

from scripts import auto_eligibility as auto

NOW = datetime(2026, 11, 26, 18, tzinfo=timezone(timedelta(hours=9)))
URL = ('https://static.applyhome.co.kr/ai/aia/getAtchmnfl.do?houseManageNo=2026000560'
       '&pblancNo=2026000560&atchmnflSeqNo=2022113&atchmnflSn=4')
PAGES = [
    '해링턴 플레이스 입주자모집공고\n공급 개요',
    '■ 신청자격\n입주자모집공고일 현재 서울특별시에 거주하는\n만19세 이상 무주택세대구성원 중 세대주',
    '■ 청약통장\n청약예금 지역별·면적별 예치금액 이상 예치한 분\n재당첨 제한 기간 10년',
]
PDF = b'%PDF-1.7 fake'
DIGEST = hashlib.sha256(PDF).hexdigest()


def listing():
    return {'id': 'ah2026000560', 'houseManageNo': '2026000560', 'pblancNo': '2026000560',
            'name': '해링턴 플레이스', 'supplyType': 'APT', 'region': '서울', 'announceDate': '2026-11-14',
            'applyEnd': '2026-11-28', 'detailUrl': 'https://www.applyhome.co.kr/ai/aia/selectAPTLttotPblancDetail.do?x=1',
            'verified': False, 'eligibility': {'state': 'needs_review'}}


def raw(quote_housing='무주택세대구성원 중 세대주', page=2):
    return {
        'checks': {
            'housing': {'kind': 'none', 'page': page, 'quote': quote_housing},
            'residence': {'kind': 'regions', 'values': ['서울'], 'page': 2, 'quote': '입주자모집공고일 현재 서울특별시에 거주하는'},
            'deposit': {'kind': 'standard_table', 'amountWon': 0, 'page': 3, 'quote': '지역별·면적별 예치금액 이상 예치한 분'},
            'householder': {'kind': 'required', 'page': 2, 'quote': '무주택세대구성원 중 세대주'},
        },
        'manualChecks': [{'label': '재당첨 제한', 'note': '재당첨 제한 기간 10년을 확인하세요.', 'page': 3}],
        'summary': '서울 거주 무주택 세대주만 1순위 신청 가능합니다.',
    }


class Fetcher:
    def __init__(self):
        self.html_calls = 0

    def html(self, url):
        self.html_calls += 1
        return '<a href="' + URL.replace('&', '&amp;') + '" class="radius_btn">모집공고문 보기</a>'

    def pdf(self, url):
        assert url == URL
        return PDF


class FakeClient:
    def __init__(self, payload, stop='end_turn'):
        self.calls = 0
        self.payload, self.stop = payload, stop
        self.beta = SimpleNamespace(messages=SimpleNamespace(create=self.create))

    def create(self, **kwargs):
        self.calls += 1
        assert kwargs['model'] == auto.MODEL
        assert kwargs['output_config']['format']['type'] == 'json_schema'
        assert '[p.2]' in kwargs['messages'][0]['content']
        return SimpleNamespace(stop_reason=self.stop, content=[SimpleNamespace(type='text', text=json.dumps(self.payload))])


def run(client, cache=None, items=None):
    items = items or [listing()]
    with mock.patch.object(auto, 'extract_pages', return_value=PAGES * 1):
        new_cache, counts = auto.run(items, cache or {}, Fetcher(), client, NOW, log=lambda m: None)
    return items, new_cache, counts


class AutoEligibilityTests(unittest.TestCase):
    def setUp(self):
        # 추출 텍스트가 짧으면 스캔본으로 보고 건너뛰므로 테스트용으로 길이를 채운다.
        PAGES[0] = PAGES[0] + ' 안내' * 300

    def test_pdf_link_must_belong_to_the_same_notice(self):
        html = '<a href="' + URL.replace('2026000560', '2026000999') + '">x</a>'
        self.assertIsNone(auto.find_pdf_url(html, '2026000560', '2026000560'))
        self.assertEqual(auto.find_pdf_url(Fetcher().html(''), '2026000560', '2026000560'), URL)

    def test_verified_quotes_become_auto_review(self):
        items, cache, counts = run(FakeClient(raw()))
        item = items[0]
        self.assertEqual(counts['auto'], 1)
        self.assertEqual(item['eligibility']['state'], 'auto')
        self.assertEqual(item['eligibilityStatus'], 'auto_review')
        self.assertTrue(item['verified'])
        self.assertEqual(set(item['eligibility']['checks']), {'housing', 'residence', 'deposit', 'householder'})
        self.assertEqual(item['eligibleRegions'], ['서울'])
        self.assertTrue(item['householderOnly'])
        self.assertIn('지역·면적별', item['depositNote'])
        self.assertEqual(cache['entries']['2026000560-2026000560']['sha256'], DIGEST)

    def test_invented_quote_is_dropped_and_wrong_page_corrected(self):
        payload = raw(quote_housing='무주택자라면 누구나 신청 가능', page=2)
        payload['checks']['residence']['page'] = 1
        items, _, _ = run(FakeClient(payload))
        checks = items[0]['eligibility']['checks']
        self.assertNotIn('housing', checks)
        self.assertEqual(checks['residence']['page'], 2)

    def test_table_fragment_is_not_accepted_as_evidence(self):
        PAGES[1] += '\n세대주 요건 - - - 필요 - - - -'
        try:
            payload = raw()
            payload['checks']['householder']['quote'] = '세대주 요건 - - - 필요 - - - -'
            items, _, _ = run(FakeClient(payload))
            self.assertNotIn('householder', items[0]['eligibility']['checks'])
            self.assertFalse(auto.is_sentence('세대주 요건 - - - 필요 - - - -'))
            self.assertTrue(auto.is_sentence('무주택세대구성원 중 세대주'))
        finally:
            PAGES[1] = PAGES[1].rsplit('\n', 1)[0]

    def test_tables_keep_column_headers_and_cells_are_verified(self):
        from pathlib import Path
        body = (Path(__file__).parent / 'fixtures' / 'table.pdf').read_bytes()
        pages = auto.extract_pages(body)
        self.assertIn('세대주 요건 | 기관추천: -, 다자녀: -, 신혼부부: -, 생애최초: 필요, 일반공급: -', pages[0])

        def accepted(quote):
            checks, _, _ = auto.verify({'checks': {'householder': {'kind': 'required', 'page': 1, 'quote': quote}}}, pages)
            return 'householder' in checks

        self.assertTrue(accepted('세대주 요건 | 생애최초: 필요'))
        self.assertFalse(accepted('세대주 요건 | 일반공급: 필요'))
        self.assertFalse(accepted('소득 기준 | 생애최초: 필요'))

    def test_rental_without_residence_limit_and_age_marriage(self):
        payload = raw()
        payload['checks']['residence'] = {'kind': 'not_required', 'values': [], 'page': 2,
                                          'quote': '입주자모집공고일 현재 서울특별시에 거주하는'}
        payload['checks']['age'] = {'kind': 'range', 'minAge': 19, 'maxAge': 0, 'page': 2, 'quote': '만19세 이상 무주택세대구성원 중 세대주'}
        payload['checks']['marriage'] = {'kind': 'not_required', 'page': 2, 'quote': '만19세 이상 무주택세대구성원 중 세대주'}
        items, _, _ = run(FakeClient(payload))
        checks = items[0]['eligibility']['checks']
        self.assertEqual(checks['residence']['kind'], 'not_required')
        self.assertNotIn('values', checks['residence'])
        self.assertEqual((checks['age']['minAge'], checks['age']['maxAge']), (19, 0))
        self.assertEqual(checks['marriage']['kind'], 'not_required')
        self.assertEqual(items[0]['residenceRequirement'], '거주지 무관')

    def test_bad_age_range_is_dropped(self):
        payload = raw()
        payload['checks']['age'] = {'kind': 'range', 'minAge': 40, 'maxAge': 39, 'page': 2, 'quote': '만19세 이상 무주택세대구성원 중 세대주'}
        items, _, _ = run(FakeClient(payload))
        self.assertNotIn('age', items[0]['eligibility']['checks'])

    def test_old_prompt_version_is_shown_until_its_turn_to_reanalyse(self):
        incomplete = raw()
        del incomplete['checks']['deposit']
        _, cache, _ = run(FakeClient(incomplete))
        cache['entries']['2026000560-2026000560']['promptVersion'] = auto.PROMPT_VERSION - 1
        client = FakeClient(raw())
        with mock.patch.object(auto, 'extract_pages', return_value=PAGES):
            item = listing()
            _, counts = auto.run([item], cache, Fetcher(), client, NOW, max_new=0, log=lambda m: None)
        self.assertEqual(client.calls, 0)
        self.assertEqual(item['eligibility']['state'], 'auto')
        items, cache2, _ = run(FakeClient(raw()), cache)
        self.assertEqual(cache2['entries']['2026000560-2026000560']['promptVersion'], auto.PROMPT_VERSION)

    def test_complete_old_analysis_is_not_reanalysed(self):
        _, cache, _ = run(FakeClient(raw()))
        cache['entries']['2026000560-2026000560']['promptVersion'] = auto.PROMPT_VERSION - 1
        client = FakeClient(raw())
        items, cache2, counts = run(client, cache)
        self.assertEqual(client.calls, 0)
        self.assertEqual(counts['auto'], 1)

    def test_local_residence_keeps_areas_found_in_the_notice(self):
        pages = ['공고', '■ 신청자격\n현재 전주시에 거주하는 성년자인 무주택세대구성원으로서', '기타']
        data = {'checks': {'residence': {'kind': 'local', 'values': ['전북'], 'areas': ['전주시', '서울시'],
                                         'page': 2, 'quote': '현재 전주시에 거주하는 성년자인 무주택세대구성원으로서'}},
                'manualChecks': []}
        checks, _, _ = auto.verify(data, pages)
        self.assertEqual(checks['residence']['areas'], ['전주시'])
        self.assertEqual(checks['residence']['values'], ['전북'])
        data['checks']['residence']['areas'] = ['군산시']
        checks, _, _ = auto.verify(data, pages)
        self.assertNotIn('residence', checks)

    def test_account_and_relaxed_kinds_are_accepted(self):
        pages = ['공고', '■ 신청자격\n입주자모집공고일 현재 무주택세대구성원으로서 입주자저축에 가입한 분', '기타']
        q = '입주자모집공고일 현재 무주택세대구성원으로서 입주자저축에 가입한 분'
        data = {'checks': {'deposit': {'kind': 'account', 'page': 2, 'quote': q},
                           'housing': {'kind': 'none_relaxed', 'page': 2, 'quote': q}}, 'manualChecks': []}
        checks, _, _ = auto.verify(data, pages)
        self.assertEqual(checks['deposit']['kind'], 'account')
        self.assertEqual(checks['housing']['kind'], 'none_relaxed')

    def test_cached_analysis_is_reused_without_calling_claude(self):
        _, cache, _ = run(FakeClient(raw()))
        client = FakeClient(raw())
        items, cache2, counts = run(client, cache)
        self.assertEqual(client.calls, 0)
        self.assertEqual(counts['auto'], 1)
        self.assertEqual(cache2, cache)

    def test_changed_pdf_without_api_key_drops_auto_review(self):
        _, cache, _ = run(FakeClient(raw()))
        cache['entries']['2026000560-2026000560']['sha256'] = 'f' * 64
        items, _, counts = run(None, cache)
        self.assertEqual(counts['auto'], 0)
        self.assertFalse(items[0]['verified'])

    def test_refusal_or_truncation_leaves_listing_unreviewed(self):
        items, cache, counts = run(FakeClient(raw(), stop='refusal'))
        self.assertFalse(items[0]['verified'])
        self.assertEqual(cache['entries'], {})

    def test_human_review_wins(self):
        item = listing()
        item['eligibility'] = {'state': 'reviewed'}
        client = FakeClient(raw())
        items, _, _ = run(client, items=[item])
        self.assertEqual(client.calls, 0)
        self.assertEqual(items[0]['eligibility']['state'], 'reviewed')

    def test_new_analyses_per_run_are_capped(self):
        many = []
        for n in range(3):
            item = listing()
            many.append(item)
        client = FakeClient(raw())
        with mock.patch.object(auto, 'extract_pages', return_value=PAGES):
            auto.run(many, {}, Fetcher(), client, NOW, max_new=1, log=lambda m: None)
        self.assertEqual(client.calls, 1)

    def test_page_selection_keeps_overview_and_eligibility_pages(self):
        pages = ['개요'] * 3 + ['무관한 내용 ' * 2000] * 5 + ['신청자격 무주택 세대주 거주']
        chosen = auto.select_pages(pages, limit=5000)
        self.assertEqual(chosen[:3], [0, 1, 2])
        self.assertIn(8, chosen)

    def test_subscription_cli_runs_without_tools_and_api_key(self):
        seen = {}

        def runner(cmd, **kwargs):
            seen['cmd'], seen['env'], seen['input'] = cmd, kwargs['env'], kwargs['input']
            out = {'type': 'result', 'is_error': False, 'result': '', 'structured_output': raw()}
            return SimpleNamespace(returncode=0, stdout=json.dumps(out))

        with mock.patch.dict('os.environ', {'ANTHROPIC_API_KEY': '', 'CLAUDE_CODE_OAUTH_TOKEN': 't'}):
            items, _, counts = run(auto.CliClient('claude', runner))
        cmd = seen['cmd']
        self.assertEqual(cmd[cmd.index('--tools') + 1], '')
        self.assertIn('--json-schema', cmd)
        self.assertNotIn('ANTHROPIC_API_KEY', seen['env'])
        self.assertIn('[p.2]', seen['input'])
        self.assertEqual(counts['auto'], 1)
        self.assertEqual(items[0]['eligibility']['state'], 'auto')

    def test_subscription_cli_failure_or_missing_output_is_skipped(self):
        for out, code in [({'is_error': True}, 0), ({'result': 'no schema'}, 0), ({}, 1)]:
            runner = lambda cmd, **k: SimpleNamespace(returncode=code, stdout=json.dumps(out))
            items, _, counts = run(auto.CliClient('claude', runner))
            self.assertEqual(counts['auto'], 0)
            self.assertFalse(items[0]['verified'])

    def test_limit_absent_from_notice_is_not_required(self):
        payload = raw()
        payload['checks']['housing'] = {'kind': 'not_required', 'basis': 'absent', 'page': 0, 'quote': ''}
        payload['checks']['householder'] = {'kind': 'not_required', 'basis': 'absent', 'page': 0, 'quote': ''}
        items, cache, _ = run(FakeClient(payload))
        checks = items[0]['eligibility']['checks']
        self.assertEqual(checks['housing'], {'kind': 'not_required', 'basis': 'absent', 'page': 0, 'quote': ''})
        self.assertEqual(checks['householder']['kind'], 'not_required')
        self.assertEqual(items[0]['housingRequirement'], '무관')
        self.assertIs(items[0]['householderOnly'], False)
        # 저장된 분석을 다시 쓸 때도 '제한 없음'이 유지된다.
        again, _, _ = run(None, cache)
        self.assertEqual(again[0]['eligibility']['checks']['housing']['basis'], 'absent')

    def test_absent_is_not_trusted_when_eligibility_section_was_not_read(self):
        payload = raw()
        payload['checks']['housing'] = {'kind': 'not_required', 'basis': 'absent', 'page': 0, 'quote': ''}
        pages = ['공급 개요 ' + '안내 ' * 300, '청약통장 지역별·면적별 예치금액 이상 예치한 분']
        checks, _, _ = auto.verify(payload, pages)
        self.assertNotIn('housing', checks)

    def test_officetel_deposit_defaults_to_not_required_by_law(self):
        payload = raw()
        del payload['checks']['deposit']
        item = dict(listing(), houseSecd='02')
        items, _, _ = run(FakeClient(payload), items=[item])
        deposit = items[0]['eligibility']['checks']['deposit']
        self.assertEqual((deposit['kind'], deposit['basis']), ('not_required', 'law'))
        self.assertEqual(items[0]['requiredDeposit'], 0)
        self.assertIn('법령', items[0]['depositNote'])

    def test_quoteless_not_required_needs_a_basis(self):
        from scripts.eligibility_rules import validate_rule
        rule = auto.build_rule(listing(), URL, DIGEST, {'housing': {'kind': 'not_required', 'basis': 'absent', 'page': 0, 'quote': ''}},
                               [{'label': 'a', 'note': 'b', 'page': 1}], NOW.date())
        rule['checks']['householder'] = {'kind': 'not_required', 'page': 0, 'quote': ''}
        with self.assertRaises(ValueError):
            validate_rule(rule)


    def test_special_supply_keeps_only_quoted_types_and_requirements(self):
        pages = PAGES + ['■ 특별공급 신청자격\n신혼부부 특별공급: 혼인기간 7년 이내 무주택세대구성원\n'
                         '전년도 도시근로자 가구원수별 월평균소득 140% 이하인 분\n노부모부양 특별공급 없음']
        payload = raw()
        payload['specialSupply'] = {
            'newlywed': {'offered': 'yes', 'basis': 'quote', 'page': 4, 'quote': '신혼부부 특별공급: 혼인기간 7년 이내 무주택세대구성원',
                         'housing': 'none', 'householder': 'unknown', 'requirements': [
                             {'label': '소득', 'note': '월평균소득 140% 이하', 'page': 4, 'quote': '가구원수별 월평균소득 140% 이하인 분'},
                             {'label': '자산', 'note': '지어낸 기준', 'page': 4, 'quote': '자산 3억 3,100만원 이하인 분에 한함'}]},
            'youth': {'offered': 'no', 'basis': 'absent', 'page': 0, 'quote': '', 'housing': 'unknown', 'householder': 'unknown', 'requirements': []},
            'multiChild': {'offered': 'yes', 'basis': 'quote', 'page': 4, 'quote': '다자녀가구 특별공급 120세대를 공급합니다', 'housing': 'none',
                           'householder': 'unknown', 'requirements': []},
        }
        _, _, special = auto.verify(payload, pages)
        self.assertEqual(special['newlywed']['offered'], 'yes')
        self.assertEqual(special['newlywed']['housing'], 'none')
        self.assertNotIn('householder', special['newlywed'])
        self.assertEqual([r['label'] for r in special['newlywed']['requirements']], ['소득'])
        self.assertEqual(special['youth'], {'offered': 'no', 'basis': 'absent'})
        self.assertNotIn('multiChild', special)  # 원문에 없는 문장은 버린다.

    def test_special_supply_is_attached_to_listing_and_cache(self):
        payload = raw()
        payload['specialSupply'] = {'newlywed': {'offered': 'yes', 'basis': 'quote', 'page': 2, 'quote': '만19세 이상 무주택세대구성원 중 세대주',
                                                 'housing': 'none', 'householder': 'required', 'requirements': []}}
        items, cache, _ = run(FakeClient(payload))
        self.assertEqual(items[0]['eligibility']['specialSupply']['newlywed']['offered'], 'yes')
        again, _, _ = run(None, cache)
        self.assertIn('newlywed', again[0]['eligibility']['specialSupply'])


if __name__ == '__main__':
    unittest.main()


LH_URL = 'https://apply.lh.or.kr/lhapply/lhFile.do?fileid=69762607'


def lh_listing(pan='2015122300021160'):
    return {'id': 'lh' + pan, 'origin': 'lh', 'lhPanId': pan, 'houseManageNo': '', 'pblancNo': '',
            'category': 'lh_rent', 'name': '[서울지역본부] 청년 매입임대주택 예비입주자 모집공고', 'supplyType': '매입임대',
            'region': '서울', 'announceDate': '2026-12-03', 'applyEnd': '2026-12-16', 'pdfUrl': LH_URL,
            'detailUrl': 'https://apply.lh.or.kr/lhapply/apply/wt/wrtanc/selectWrtancInfo.do?panId=' + pan,
            'verified': False, 'eligibility': {'state': 'needs_review'}}


class LhFetcher(Fetcher):
    def html(self, url):
        raise AssertionError('LH 공고는 청약홈 상세 페이지를 읽지 않는다')

    def pdf(self, url):
        assert url == LH_URL
        return PDF


class LhRentalTests(unittest.TestCase):
    def setUp(self):
        PAGES[0] = PAGES[0] + ' 안내' * 300

    def test_lh_rental_is_analysed_from_lh_pdf(self):
        item = lh_listing()
        client = FakeClient(raw())
        with mock.patch.object(auto, 'extract_pages', return_value=PAGES):
            cache, counts = auto.run([item], {}, LhFetcher(), client, NOW, log=lambda m: None)
        self.assertEqual(counts['auto'], 1)
        self.assertEqual(item['eligibility']['state'], 'auto')
        self.assertEqual(item['pdfUrl'], LH_URL)
        self.assertIn('lh-2015122300021160', cache['entries'])
        self.assertEqual(cache['entries']['lh-2015122300021160']['sourceUrl'], LH_URL)

    def test_lh_document_says_it_is_a_rental(self):
        doc = auto.build_document(lh_listing(), PAGES)
        self.assertIn('공고 종류: LH 청약플러스 공공임대', doc)
        self.assertIn('LH 공공임대 공고', auto.SYSTEM)

    def test_lh_budget_is_separate_from_applyhome(self):
        client = FakeClient(raw())
        items = [lh_listing(str(n)) for n in range(3)] + [listing()]
        with mock.patch.object(auto, 'extract_pages', return_value=PAGES):
            fetcher = LhFetcher()
            fetcher.html = lambda url: Fetcher().html(url)
            fetcher.pdf = lambda url: PDF
            auto.run(items, {}, fetcher, client, NOW, max_new=1, max_new_lh=2, log=lambda m: None)
        self.assertEqual(client.calls, 3)
        self.assertEqual(sum(1 for x in items if x['eligibility']['state'] == 'auto'), 3)

    def test_target_groups_need_every_quote(self):
        good = {'anyOf': ['newlywed', 'singleParent', 'bogus'], 'page': 1, 'quote': '만19세 이상 무주택세대구성원'}
        bad = {'anyOf': ['disabled'], 'page': 1, 'quote': '공고문에 없는 장애인 전용 문장'}
        data = {'checks': {'target': {'kind': 'groups', 'basis': 'quote', 'page': 1, 'quote': '', 'allOf': [good]}}, 'manualChecks': []}
        target = auto.verify(data, PAGES)[0]['target']
        self.assertEqual(target['allOf'], [{'anyOf': ['newlywed', 'singleParent'], 'page': 2, 'quote': good['quote']}])
        data['checks']['target']['allOf'] = [good, bad]
        self.assertNotIn('target', auto.verify(data, PAGES)[0])

    def test_rental_without_target_is_reanalysed_and_failure_keeps_old_analysis(self):
        def go(client, cache, **kw):
            item = lh_listing()
            with mock.patch.object(auto, 'extract_pages', return_value=PAGES):
                return item, *auto.run([item], cache, LhFetcher(), client, NOW, log=lambda m: None, **kw)
        _, cache, _ = go(FakeClient(raw()), {})
        entry = cache['entries']['lh-2015122300021160']
        entry['promptVersion'] = auto.PROMPT_VERSION - 1
        failed = FakeClient(raw(), stop='refusal')
        item, kept, counts = go(failed, cache)
        self.assertEqual((failed.calls, counts['auto'], item['eligibility']['state']), (1, 1, 'auto'))
        ticks = iter([0, 10 ** 6])
        late = FakeClient(raw())
        go(late, kept, clock=lambda: next(ticks))
        self.assertEqual(late.calls, 0)  # 시간 한도가 지나면 새 분석을 시작하지 않는다.
        payload = raw()
        payload['checks']['target'] = {'kind': 'not_required', 'basis': 'absent', 'page': 0, 'quote': '', 'allOf': []}
        again = FakeClient(payload)
        item, done, _ = go(again, kept)
        self.assertEqual(again.calls, 1)
        self.assertEqual(item['eligibility']['checks']['target']['kind'], 'not_required')
        self.assertEqual(done['entries']['lh-2015122300021160']['promptVersion'], auto.PROMPT_VERSION)

    def test_lh_without_pdf_is_skipped(self):
        item = dict(lh_listing(), pdfUrl='')
        cache, counts = auto.run([item], {}, LhFetcher(), FakeClient(raw()), NOW, log=lambda m: None)
        self.assertEqual(counts['autoSkipped'], 1)
        self.assertEqual(item['eligibility']['state'], 'needs_review')

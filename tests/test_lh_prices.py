import sys
import unittest
from datetime import datetime
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import lh_prices as lp  # noqa: E402

PAGES = ['표지 입주자 모집공고', '임대조건 (단위: 천원)\n26A | 임대보증금: 2,345, 월임대료: 56.5\n36B | 임대보증금: 12,345, 월임대료: 123',
         '임대료는 시중 시세의 40~50% 수준으로 공급합니다. 총 모집호수 120호를 모집합니다.']


def amount(kind, bound, raw, quote, page=2, unit='천원'):
    return {'kind': kind, 'bound': bound, 'raw': raw, 'unit': unit, 'quote': quote, 'page': page}


A, B = '26A | 임대보증금: 2,345, 월임대료: 56.5', '36B | 임대보증금: 12,345, 월임대료: 123'
GOOD = [amount('deposit', 'min', '2,345', A), amount('deposit', 'max', '12,345', B),
        amount('rent', 'min', '56.5', A), amount('rent', 'max', '123', B)]


def answer(amounts=(), **extra):
    return dict({'amounts': list(amounts), 'note': '', 'noteQuote': '', 'notePage': 0,
                 'supply': {'raw': '', 'quote': '', 'page': 0}}, **extra)


class PriceTests(unittest.TestCase):
    def test_printed_numbers_become_won(self):
        out = lp.verify(answer(GOOD), PAGES, 'lh_rent')
        self.assertEqual((out['deposit']['min'], out['deposit']['max']), (2_345_000, 12_345_000))
        self.assertEqual((out['rent']['min'], out['rent']['max'], out['rent']['page']), (56_500, 123_000, 2))

    def test_unprinted_or_partial_numbers_are_dropped(self):
        for bad in (amount('deposit', 'min', '2,300', A), amount('deposit', 'min', '345', A),
                    amount('deposit', 'min', '2,345', '26A | 임대보증금: 2,345, 월임대료: 99'),
                    amount('deposit', 'min', '2,345', A, unit='억원')):
            out = lp.verify(answer([bad] + GOOD[1:]), PAGES, 'lh_rent')
            self.assertEqual(out, {}, bad)

    def test_reversed_range_and_wrong_kind_are_dropped(self):
        swapped = [amount('deposit', 'min', '12,345', B), amount('deposit', 'max', '2,345', A)]
        self.assertEqual(lp.verify(answer(swapped), PAGES, 'lh_rent'), {})
        self.assertEqual(lp.verify(answer(GOOD), PAGES, 'lh_sale'), {})

    def test_note_and_units_need_their_sentence(self):
        quote = '임대료는 시중 시세의 40~50% 수준으로 공급합니다'
        good = answer(note='시세의 40~50% 수준', noteQuote=quote, notePage=3,
                      supply={'raw': '120', 'quote': '총 모집호수 120호를 모집합니다', 'page': 3})
        self.assertEqual(lp.verify(good, PAGES, 'lh_rent'), {'note': {'text': '시세의 40~50% 수준', 'page': 3}, 'units': 120})
        self.assertNotIn('note', lp.verify(dict(good, note='시세의 30% 수준'), PAGES, 'lh_rent'))

    def test_run_reads_once_and_keeps_api_units(self):
        listing = lambda: {'origin': 'lh', 'lhPanId': '7', 'category': 'lh_rent', 'name': '가', 'units': 9, 'priceMin': None,
                           'pdfUrl': 'https://apply.lh.or.kr/lhapply/lhFile.do?fileid=1'}
        fetcher = mock.Mock()
        now = datetime(2026, 12, 22, 12, tzinfo=lp.KST)
        with mock.patch.object(lp, 'extract_pages', return_value=[p + ' ' * 300 for p in PAGES]), \
                mock.patch.object(lp, 'ask', return_value=answer(GOOD)) as ask:
            items = [listing()]
            cache, counts = lp.run(items, {}, fetcher, object(), now, log=lambda *_: None)
            self.assertEqual(items[0]['rent'], {'deposit': [2_345_000, 12_345_000], 'monthly': [56_500, 123_000]})
            self.assertEqual((items[0]['units'], items[0]['priceMin'], counts['priced']), (9, None, 1))
            again = [listing()]
            lp.run(again, cache, fetcher, None, now, log=lambda *_: None)
            self.assertEqual((ask.call_count, again[0]['rent']), (1, items[0]['rent']))

    def test_leftover_sales_do_not_show_the_whole_complex_as_stock(self):
        for name, expected in (('가 블록 잔여세대 추가 입주자모집', None), ('나 예비입주자 모집', 648)):
            listing = {'name': name, 'units': None}
            lp.attach(listing, {'units': 648})
            self.assertEqual(listing['units'], expected)

    def test_failed_reading_is_retried_next_time(self):
        items = [{'origin': 'lh', 'lhPanId': '7', 'category': 'lh_rent', 'name': '가', 'pdfUrl': 'https://apply.lh.or.kr/lhapply/lhFile.do?fileid=1'}]
        fetcher = mock.Mock()
        fetcher.pdf.side_effect = OSError()
        cache, counts = lp.run(items, {}, fetcher, object(), datetime.now(lp.KST), log=lambda *_: None)
        self.assertEqual((cache['entries'], counts['priced']), ({}, 0))


if __name__ == '__main__':
    unittest.main()

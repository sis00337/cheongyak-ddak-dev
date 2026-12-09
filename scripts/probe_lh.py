"""임시: sync_lh.py 실제 데이터 시험 실행 요약."""
import json, sys, hashlib
from urllib.request import urlopen
sys.path.insert(0, 'scripts')
import sync_lh
from eligibility_rules import pdf_bytes
status = sync_lh.main()
d = json.load(open('data/listings.json', encoding='utf-8'))
print('STATUS', status, json.dumps(d['meta'].get('lh'), ensure_ascii=False), d['meta'].get('scope'))
for x in d['listings']:
    if x.get('origin') == 'lh' or x.get('lhUrl'):
        if '지역본부' in x['name'] or x.get('origin') != 'lh': print('|', x['id'], x['category'], x['supplyType'], x['region'], x.get('applyStart'), x.get('applyEnd'), x.get('winnersDate'),
              'PDF' if x.get('pdfUrl') else '-', 'LINK' if x.get('lhUrl') else '', x['name'][:40], '|', (x.get('district') or '')[:25])
lh = json.load(open('data/lh-listings.json', encoding='utf-8'))
print('CACHE', lh['meta'])
for x in d['listings']:
    if x.get('lhPdfUrl'):
        body = pdf_bytes(x['lhPdfUrl'], urlopen)
        print('PDFOK', x['id'], len(body), hashlib.sha256(body).hexdigest()[:12])
        break
print('WINNERS', sorted(set(str(x.get('winnersDate'))[:4] for x in d['listings'])))

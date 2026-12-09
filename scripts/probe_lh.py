"""임시: LH 공고 API 응답 구조 확인용 (키는 출력하지 않음)."""
import json, os
from urllib.parse import urlencode, unquote
from urllib.request import Request, urlopen
key = unquote(os.environ.get('APPLYHOME_SERVICE_KEY', '').strip())
B = 'https://apis.data.go.kr/B552555/'
def get(path, params):
    q = urlencode(dict(params, serviceKey=key))
    with urlopen(Request(B + path + '?' + q, headers={'Accept': 'application/json'}), timeout=40) as r:
        return json.loads(r.read().decode('utf-8', 'replace'))
for upp in ('05', '06', '13', '39'):
    d = get('lhLeaseNoticeInfo1/lhLeaseNoticeInfo1', {'PG_SZ': 100, 'PAGE': 1, 'UPP_AIS_TP_CD': upp, 'PAN_ST_DT': '20251209', 'PAN_ED_DT': '20261209'})
    rows = [r for b in d for r in b.get('dsList', [])]
    print('==== list', upp, json.dumps(d[0], ensure_ascii=False), len(rows), rows[0].get('ALL_CNT') if rows else None)
    if rows: print('ROW', json.dumps(rows[0], ensure_ascii=False))
    import collections
    print('SS', collections.Counter(r.get('PAN_SS') for r in rows), collections.Counter(r.get('AIS_TP_CD_NM') for r in rows))
    print('OLDEST open', [(r['PAN_NT_ST_DT'], r['CLSG_DT'], r['PAN_NM'][:30]) for r in rows if r.get('PAN_SS') in ('공고중','접수중')][-3:])
    if upp == '13':
        for r in rows[:8]: print(' |', r.get('AIS_TP_CD_NM'), r.get('CNP_CD_NM'), r.get('PAN_SS'), r.get('CLSG_DT'), r.get('SPL_INF_TP_CD'), r.get('PAN_NM'))
    picks = [r for r in rows if r.get('PAN_SS') in ('공고중', '접수중')][:2]
    for r in picks:
        p = {k: r.get(k) for k in ('SPL_INF_TP_CD', 'CCR_CNNT_SYS_DS_CD', 'PAN_ID', 'UPP_AIS_TP_CD', 'AIS_TP_CD')}
        det = get('lhLeaseNoticeDtlInfo1/getLeaseNoticeDtlInfo1', p)
        print('==== detail', r.get('PAN_NM'))
        for b in det:
            for name, v in b.items():
                if name.endswith('Nm') or name in ('dsAhflInfo', 'dsSbdAhfl', 'dsSch'): continue
                print('  ', name, json.dumps(v[:3], ensure_ascii=False)[:1500])

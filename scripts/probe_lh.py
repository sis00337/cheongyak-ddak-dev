"""임시: LH 공고 API 응답 구조 확인용 (키는 출력하지 않음)."""
import json, os, sys
from urllib.parse import urlencode, unquote
from urllib.request import Request, urlopen
from urllib.error import HTTPError
key = unquote(os.environ.get('APPLYHOME_SERVICE_KEY', '').strip())
B = 'https://apis.data.go.kr/B552555/'
def get(path, params):
    q = urlencode(dict(params, serviceKey=key))
    try:
        with urlopen(Request(B + path + '?' + q, headers={'Accept': 'application/json'}), timeout=40) as r:
            body = r.read().decode('utf-8', 'replace')
    except HTTPError as e:
        body = 'HTTP %s %s' % (e.code, e.read()[:300].decode('utf-8', 'replace'))
    return body.replace(key, '***') if key else body
def shape(v, d=0):
    if isinstance(v, list):
        return [shape(v[0], d+1)] if v else []
    if isinstance(v, dict):
        return {k: (shape(x, d+1) if isinstance(x, (list, dict)) else x) for k, x in v.items()}
    return v
for upp in ('05', '06', '13', '39'):
    body = get('lhLeaseNoticeInfo1/lhLeaseNoticeInfo1', {'PG_SZ': 100, 'PAGE': 1, 'UPP_AIS_TP_CD': upp, 'PAN_NT_ST_DT': '2026.09.01', 'CLSG_DT': '2027.03.31'})
    print('==== list', upp, len(body))
    try:
        data = json.loads(body)
    except ValueError:
        print(body[:600]); continue
    print(json.dumps(shape(data), ensure_ascii=False)[:2500])
    rows = []
    for block in data if isinstance(data, list) else []:
        rows += block.get('dsList', [])
    for r in rows:
        print(' |', r.get('PAN_ID'), r.get('UPP_AIS_TP_NM'), r.get('AIS_TP_CD'), r.get('AIS_TP_CD_NM'), r.get('CNP_CD_NM'), r.get('PAN_SS'), r.get('PAN_NT_ST_DT'), r.get('CLSG_DT'), r.get('SPL_INF_TP_CD'), r.get('CCR_CNNT_SYS_DS_CD'), r.get('PAN_NM'))
    picks = [r for r in rows if r.get('PAN_SS') in ('공고중', '접수중')][:3]
    if upp == '05':
        picks = [r for r in rows if any(w in (r.get('PAN_NM') or '') for w in ('병점', '의정부'))][:2] + picks[:1]
    for r in picks:
        p = {k: r.get(k) for k in ('SPL_INF_TP_CD', 'CCR_CNNT_SYS_DS_CD', 'PAN_ID', 'UPP_AIS_TP_CD', 'AIS_TP_CD')}
        for svc, op in (('lhLeaseNoticeDtlInfo1', 'getLeaseNoticeDtlInfo1'), ('lhLeaseNoticeSplInfo1', 'getLeaseNoticeSplInfo1')):
            b = get(svc + '/' + op, p)
            print('==== detail', svc, r.get('PAN_NM'), len(b))
            try:
                print(json.dumps(json.loads(b), ensure_ascii=False)[:4000])
            except ValueError:
                print(b[:600])
# rerun 1796811220

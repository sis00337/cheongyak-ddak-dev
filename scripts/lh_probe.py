"""임시: LH 목록 API 응답 시간 재기. 키·응답 원문은 출력하지 않는다."""
import os, sys, time, datetime
from pathlib import Path
from urllib.parse import urlencode, unquote
from urllib.request import Request, urlopen
sys.path.insert(0, str(Path(__file__).parent))
import sync_lh as s
key = unquote(os.environ['APPLYHOME_SERVICE_KEY'].strip())
end = datetime.date.today()
def go(label, timeout, days, size, upper, page=1):
    p = {'PG_SZ': size, 'PAGE': page, 'UPP_AIS_TP_CD': upper, 'serviceKey': key}
    if days:
        p['PAN_ST_DT'] = (end - datetime.timedelta(days=days)).strftime('%Y%m%d'); p['PAN_ED_DT'] = end.strftime('%Y%m%d')
    t = time.time()
    try:
        with urlopen(Request(s.BASE + s.LIST_PATH + '?' + urlencode(p), headers={'Accept': 'application/json'}), timeout=timeout) as r:
            head = time.time() - t
            body = r.read()
        import json
        rows = s.blocks(json.loads(body)).get('dsList', [])
        out = f'{r.status} head={head:.1f}s bytes={len(body)} rows={len(rows)} all={rows[0].get("ALL_CNT") if rows else None}'
    except Exception as e:
        out = f'{type(e).__name__} code={getattr(e, "code", None)} reason={type(getattr(e, "reason", None)).__name__}'
    print(f'{label:32} {time.time()-t:6.1f}s {out}', flush=True)
for rnd in range(2):
    go('05 1y size100', 180, 365, 100, '05')
    go('05 1y size10', 180, 365, 10, '05')
    go('05 60d size100', 180, 60, 100, '05')
    go('05 nodate size100', 180, 0, 100, '05')
    go('06 1y size100', 180, 365, 100, '06')
    go('06 90d size100', 180, 90, 100, '06')
    go('06 1y size50 p2', 180, 365, 50, '06', 2)
    go('13 1y size100', 180, 365, 100, '13')
    go('39 1y size100', 180, 365, 100, '39')

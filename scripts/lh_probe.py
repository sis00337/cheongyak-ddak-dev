"""임시: LH 공급정보 API 응답의 열 이름과 값 모양만 확인한다. 키와 주소는 출력하지 않는다."""
import json
import os
from datetime import datetime, timedelta

import sync_lh as s

SUPPLY = 'lhLeaseNoticeSplInfo1/getLeaseNoticeSplInfo1'
if not s.reachable():
    raise SystemExit('unreachable runner')
client = s.Client(os.environ['APPLYHOME_SERVICE_KEY'])
client.deadline = client.clock() + 20 * 60
today = datetime.now(s.KST).date()
seen = {}
for upper in s.UPPER_TYPES:
    try:
        rows = client.notices(upper, today - timedelta(days=150), today)
    except s.LhError as exc:
        print('LIST', upper, exc)
        continue
    for row in rows:
        closing = s.lh_date(row.get('CLSG_DT'))
        if row.get('PAN_SS') not in s.OPEN_STATES or (closing and closing < today.isoformat()):
            continue
        params = {k: row.get(k) for k in ('SPL_INF_TP_CD', 'CCR_CNNT_SYS_DS_CD', 'PAN_ID', 'UPP_AIS_TP_CD', 'AIS_TP_CD')
                  if row.get(k) not in (None, '')}
        kind = (upper, row.get('AIS_TP_CD_NM'), row.get('SPL_INF_TP_CD'))
        try:
            payload = client.request(SUPPLY, params)
        except s.LhError as exc:
            print('FAIL', kind, exc)
            continue
        flat = {k: v for item in payload if isinstance(item, dict) for k, v in item.items() if k not in ('dsSch', 'resHeader')}
        n = seen[kind] = seen.get(kind, 0) + 1
        print('NOTICE', kind, str(row.get('PAN_NM'))[:50], {k: len(v) if isinstance(v, list) else v for k, v in flat.items()})
        if n > 3:
            continue
        for name, value in flat.items():
            if isinstance(value, list):
                for r in value[:1 if name.endswith('Nm') and n > 1 else 4]:
                    print('  ', name, json.dumps(r, ensure_ascii=False)[:900])

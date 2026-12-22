"""공식 청약홈 API -> 정적 앱 데이터. Python 3.11+, 외부 패키지 불필요."""
import argparse
import copy
import json
import os
import sys
import tempfile
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, unquote, urlparse
from urllib.request import Request, urlopen
try:
    from scripts.eligibility_rules import apply_reviews, load_rules, pdf_digest
except ImportError:
    from eligibility_rules import apply_reviews, load_rules, pdf_digest

ROOT = Path(__file__).resolve().parents[1]
KST = timezone(timedelta(hours=9))
BASE = 'https://api.odcloud.kr/api/ApplyhomeInfoDetailSvc/v1/'
SOURCE = 'https://www.data.go.kr/data/15098547/openapi.do'
ENDPOINTS = {
    'apt': 'getAPTLttotPblanc',
    'remndr': 'getRemndrLttotPblanc',
    'other': 'getUrbtyOfctlLttotPblanc',
    'rent': 'getPblPvtRentLttotPblanc',
    'optional': 'getOPTLttotPblanc',
}
REGIONS = {
    '서울특별시': '서울', '부산광역시': '부산', '대구광역시': '대구',
    '인천광역시': '인천', '광주광역시': '광주', '대전광역시': '대전',
    '울산광역시': '울산', '세종특별자치시': '세종', '경기도': '경기',
    '강원특별자치도': '강원', '강원도': '강원', '충청북도': '충북',
    '충청남도': '충남', '전북특별자치도': '전북', '전라북도': '전북',
    '전라남도': '전남', '경상북도': '경북', '경상남도': '경남',
    '제주특별자치도': '제주',
}


class SyncError(Exception):
    pass


def iso(value):
    if value is None or str(value).strip() in ('', '-', 'null'):
        return None
    digits = ''.join(c for c in str(value) if c.isdigit())
    if len(digits) != 8:
        raise SyncError('공고 날짜 형식 오류')
    try:
        return date(int(digits[:4]), int(digits[4:6]), int(digits[6:])).isoformat()
    except ValueError:
        raise SyncError('유효하지 않은 공고 날짜') from None


def number(value):
    if value is None or str(value).strip() in ('', '-'):
        return None
    try:
        result = int(str(value).replace(',', '').strip())
    except ValueError:
        raise SyncError('공급금액 또는 세대수 형식 오류') from None
    if result < 0:
        raise SyncError('음수 공급금액 또는 세대수')
    return result


def identity(row):
    values = [str(row.get(k) or '').strip() for k in ('HOUSE_MANAGE_NO', 'PBLANC_NO')]
    if not all(v.isdigit() for v in values):
        raise SyncError('공고 식별번호 누락')
    return tuple(values)


def atomic_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temp = tempfile.mkstemp(dir=path.parent, suffix='.tmp')
    try:
        with os.fdopen(fd, 'w', encoding='utf-8', newline='\n') as stream:
            json.dump(value, stream, ensure_ascii=False, indent=2)
            stream.write('\n')
        os.replace(temp, path)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def read_json(path, default):
    return json.loads(Path(path).read_text(encoding='utf-8')) if Path(path).exists() else default


class Client:
    def __init__(self, key):
        self.key = unquote(key.strip())

    def request(self, endpoint, params):
        query = urlencode(dict(params, serviceKey=self.key, returnType='JSON'))
        # 인증키가 포함된 URL, 응답 본문, 원본 예외는 로그에 출력하지 않는다.
        for attempt in range(3):
            try:
                req = Request(BASE + endpoint + '?' + query, headers={'Accept': 'application/json'})
                with urlopen(req, timeout=40) as response:
                    payload = json.load(response)
                if not isinstance(payload, dict) or not isinstance(payload.get('data'), list):
                    raise SyncError('API 응답 오류: 인증 권한과 서비스 상태를 확인하세요')
                return payload
            except HTTPError as exc:
                if exc.code not in (429, 500, 502, 503, 504):
                    raise SyncError(f'API HTTP {exc.code}: 인증키와 활용 승인을 확인하세요') from None
            except (URLError, TimeoutError):
                pass
            except (ValueError, UnicodeError):
                raise SyncError('API JSON 응답 오류') from None
            if attempt < 2:
                time.sleep(2 ** attempt)
        raise SyncError('API 연결 실패: 재시도 횟수 초과')

    def pages(self, endpoint, conditions=None):
        rows, seen, expected = [], set(), None
        for page in range(1, 1001):
            payload = self.request(endpoint, dict(conditions or {}, page=page, perPage=100))
            batch = payload['data']
            total = payload.get('matchCount', payload.get('totalCount'))
            if not isinstance(total, int) or total < 0 or isinstance(total, bool):
                raise SyncError('API 전체 건수 누락')
            if expected is None:
                expected = total
            elif total != expected:
                raise SyncError('수집 도중 공고 건수가 변경됨: 다음 실행에서 재시도')
            for row in batch:
                if not isinstance(row, dict):
                    raise SyncError('API 행 형식 오류')
                key = identity(row) + (str(row.get('MODEL_NO') or ''),)
                if key in seen:
                    raise SyncError('중복 페이지 또는 공고 식별자 감지')
                seen.add(key)
                rows.append(row)
            if len(rows) == expected:
                return rows
            if not batch or len(rows) > expected:
                raise SyncError('API 페이지 일부 누락')
        raise SyncError('API 페이지 한도 초과')

    def pdf_digest(self, url):
        return pdf_digest(url, urlopen)


# 주택형(Mdl) 응답의 특별공급 유형별 세대수 칸. 앱의 특별공급 키와 짝지어 둔다.
SPECIAL_FIELDS = {
    'multiChild': 'MNYCH_HSHLDCO', 'newlywed': 'NWWDS_HSHLDCO', 'firstLife': 'LFE_FRST_HSHLDCO',
    'oldParent': 'OLD_PARNTS_SUPORT_HSHLDCO', 'newborn': 'NWBB_HSHLDCO', 'youth': 'YGMN_HSHLDCO',
    'institution': 'INSTT_RECOMEND_HSHLDCO', 'relocated': 'TRANSR_INSTT_ENFSN_HSHLDCO',
}


def _count(value):
    """세대수 칸 하나. 형식이 이상해도 공고 수집 전체를 멈추지 않고 0으로 본다."""
    try:
        return number(value) or 0
    except SyncError:
        return 0


def special_units(models):
    """주택형별 특별공급 세대수를 공고 단위로 더한다. 응답에 칸이 없으면 None(모름)으로 둔다."""
    if not any(field in model for model in models for field in (*SPECIAL_FIELDS.values(), 'SPSPLY_HSHLDCO')):
        return None
    out = {}
    for key, field in SPECIAL_FIELDS.items():
        values = [_count(model.get(field)) for model in models if field in model]
        if values:
            out[key] = sum(values)
    totals = [_count(model.get('SPSPLY_HSHLDCO')) for model in models if 'SPSPLY_HSHLDCO' in model]
    out['total'] = sum(totals) if totals else sum(out.values())
    return out


# APT 공고의 접수 순서. 1순위·2순위는 사는 곳(해당지역·경기·기타지역)에 따라 접수일이 다를 수 있다.
RANK_AREAS = (('local', 'CRSPAREA'), ('gg', 'ETC_GG'), ('other', 'ETC_AREA'))


def optional_date(value):
    """없어도 되는 날짜 칸. 형식이 이상해도 공고 수집 전체를 멈추지 않고 비워 둔다."""
    try:
        return iso(value)
    except SyncError:
        return None


def apply_steps(row):
    """특별공급 → 1순위 → 2순위 접수일을 순서대로 뽑는다. 같은 순위의 지역별 날짜가 모두 같으면 하나로 합친다."""
    def span(start, end):
        start, end = optional_date(row.get(start)), optional_date(row.get(end))
        start, end = start or end, end or start
        return (start, end) if start and start <= end else None

    steps = []
    special = span('SPSPLY_RCEPT_BGNDE', 'SPSPLY_RCEPT_ENDDE')
    if special:
        steps.append({'key': 'special', 'start': special[0], 'end': special[1]})
    for rank in ('1', '2'):
        spans = [(area, span(f'GNRL_RNK{rank}_{code}_RCPTDE', f'GNRL_RNK{rank}_{code}_ENDDE')) for area, code in RANK_AREAS]
        spans = [(area, dates) for area, dates in spans if dates]
        if len({dates for _, dates in spans}) == 1 and any(area == 'other' for area, _ in spans):
            spans = [(None, spans[0][1])]
        for area, dates in spans:
            steps.append({'key': 'rank' + rank, **({'area': area} if area else {}), 'start': dates[0], 'end': dates[1]})
    return steps


def optional_area(value):
    """면적(㎡). 형식이 이상하면 비워 둔다."""
    try:
        area = round(float(str(value).replace(',', '').strip()), 4)
    except ValueError:
        return None
    return area if 5 < area < 1000 else None


def model_type(model, category):
    """주택형 한 줄: 이름·금액과, 응답에 있으면 전용·공급면적과 일반/특별공급 세대수."""
    label = str(model.get('HOUSE_TY') or model.get('TP') or model.get('MODEL_NO')).strip()
    item = {'label': label, 'price': number(model.get('LTTOT_TOP_AMOUNT') or model.get('SUPLY_AMOUNT'))}
    exclusive, supplied = optional_area(model.get('EXCLUSE_AR')), optional_area(model.get('SUPLY_AR'))
    if exclusive:
        item['area'] = exclusive
    if supplied:
        item['supplyArea'] = supplied
    if 'SUPLY_HSHLDCO' in model:
        # APT는 이 칸이 일반공급 세대수이고 특별공급은 SPSPLY_HSHLDCO에 따로 온다. 다른 유형은 전체 세대수다.
        item['general' if category == 'apt' else 'units'] = _count(model.get('SUPLY_HSHLDCO'))
    if category == 'apt' and 'SPSPLY_HSHLDCO' in model:
        item['special'] = _count(model.get('SPSPLY_HSHLDCO'))
    return item


def normalize(row, category, models):
    manage, notice = identity(row)
    name = str(row.get('HOUSE_NM') or '').strip()
    if not name:
        raise SyncError('주택명 누락')
    address = str(row.get('HSSPLY_ADRES') or '')
    region_raw = str(row.get('SUBSCRPT_AREA_CODE_NM') or address.split(' ')[0])
    region = REGIONS.get(region_raw, region_raw if region_raw in REGIONS.values() else '확인 필요')
    start = iso(row.get('RCEPT_BGNDE') or row.get('SUBSCRPT_RCEPT_BGNDE'))
    end = iso(row.get('RCEPT_ENDDE') or row.get('SUBSCRPT_RCEPT_ENDDE'))
    if start and end and start > end:
        raise SyncError('접수 시작일이 종료일보다 늦음')
    types = []
    for model in models:
        if identity(model) != (manage, notice):
            raise SyncError('다른 공고의 주택형 응답 감지')
        types.append(model_type(model, category))
    prices = [m['price'] for m in types if m['price'] is not None and m['price'] > 0]
    supplied = row.get('PBLANC_URL') or ''
    parsed = urlparse(supplied)
    detail = supplied if parsed.scheme == 'https' and parsed.hostname in ('www.applyhome.co.kr', 'applyhome.co.kr') else ''
    if not detail:
        detail = 'https://www.applyhome.co.kr/ai/aia/selectAPTLttotPblancListView.do'
    supply = {'apt': 'APT', 'remndr': '무순위·잔여세대', 'rent': '공공지원민간임대',
              'optional': '임의공급', 'other': row.get('HOUSE_DTL_SECD_NM') or '오피스텔·기타'}[category]
    if category == 'remndr' and str(row.get('HOUSE_SECD')) == '06':
        supply = '불법행위재공급'
    special = special_units(models)
    steps = apply_steps(row) if category == 'apt' else []
    # 특별공급 물량은 있는데 특별공급 접수일이 비어 있으면 청약홈이 아닌 곳(LH 청약플러스 등)에서 접수하는 공고다.
    # 그런 공고의 1순위·2순위 칸에는 사전청약 당첨자 접수일까지 뭉뚱그려 적혀 있어 접수일로 쓸 수 없다.
    elsewhere = category == 'apt' and bool(special and special['total']) and not any(s['key'] == 'special' for s in steps)
    return {
        'id': 'ah' + notice, 'houseManageNo': manage, 'pblancNo': notice,
        'category': category, 'houseSecd': row.get('HOUSE_SECD'), 'name': name,
        'region': region, 'regionGroup': region, 'district': address, 'address': address,
        'supplyType': supply, 'housingRequirement': '확인 필요', 'requiredDeposit': None,
        'depositNote': '예치금·납입 요건은 공급 유형과 주택형에 따라 공고문 확인 필요',
        'residenceRequirement': '확인 필요', 'eligibleRegions': [], 'priorityRegions': [],
        'householderOnly': None, 'verified': False, 'eligibilityStatus': 'needs_review',
        'evidence': {}, 'extraRequirements': ['신청 자격은 공고문에서 별도 확인해야 합니다'],
        # 공공지원민간임대의 공급금액 칸은 분양가가 아니라 임대보증금이다(월세는 응답에 없다).
        'priceLabel': '임대보증금' if category == 'rent' else '공급금액(주택형별 최고금액)',
        'priceMin': min(prices) if prices else None, 'priceMax': max(prices) if prices else None,
        'priceRange': (' ~ '.join(f'{p:,}만 원' for p in sorted(set((min(prices), max(prices)))))) if prices else '가격 미확인',
        'units': number(row.get('TOT_SUPLY_HSHLDCO')), 'types': types,
        'applyStart': start, 'applyEnd': end, 'applyDates': f'{start or "미정"} ~ {end or "미정"}',
        # APT 공고는 특별공급 접수일이 따로 있다. 청약홈 신청 화면에서 특별공급/1순위 탭을 고르는 데 쓴다.
        **({'specialStart': iso(row.get('SPSPLY_RCEPT_BGNDE')), 'specialEnd': iso(row.get('SPSPLY_RCEPT_ENDDE'))}
           if category == 'apt' else {}),
        # 특별공급·1순위·2순위 접수일. 전체 접수 기간만 보여 주면 마지막 날(2순위)에 1순위도 신청할 수 있는 것처럼 보인다.
        **({'steps': steps} if steps and not elsewhere else {}),
        **({'applySite': 'other'} if elsewhere else {}),
        # 공공주택 특별법을 따르는 공공분양인지. 신혼부부 특별공급에서 예비신혼부부·6세 이하 자녀 가구가 되는지가 여기서 갈린다.
        **({'publicHousing': row['PUBLIC_HOUSE_SPCLW_APPLC_AT'] == 'Y'}
           if category == 'apt' and row.get('PUBLIC_HOUSE_SPCLW_APPLC_AT') in ('Y', 'N') else {}),
        # 투기과열지구·조정대상지역인지와 분양가상한제를 쓰는지.
        **({'zone': zone_of(row)} if category == 'apt' and zone_of(row) else {}),
        **({'priceCap': row['PARCPRC_ULS_AT'] == 'Y'} if category == 'apt' and row.get('PARCPRC_ULS_AT') in ('Y', 'N') else {}),
        # 특별공급 유형별 세대수(청약홈 주택형 정보). 0이면 그 유형은 이 공고에 없다.
        **({'specialUnits': special} if special is not None else {}),
        'announceDate': iso(row.get('RCRIT_PBLANC_DE')),
        'winnersDate': iso(row.get('PRZWNER_PRESNATN_DE')),
        'contractStart': iso(row.get('CNTRCT_CNCLS_BGNDE')), 'contractEnd': optional_date(row.get('CNTRCT_CNCLS_ENDDE')),
        'moveIn': row.get('MVN_PREARNGE_YM'), 'builder': row.get('CNSTRCT_ENTRPS_NM') or row.get('BSNS_MBY_NM'),
        'tel': row.get('MDHS_TELNO'), 'detailUrl': detail, 'applyUrl': '',
        'source': '한국부동산원 청약홈 분양정보 조회 서비스', 'sourceUrl': SOURCE,
        'sourceEndpoint': ENDPOINTS[category] + 'Detail',
    }


def zone_of(row):
    """규제지역 구분. 1순위 조건과 가점제 비율이 여기서 갈린다(주택공급에 관한 규칙 제28조).
    수도권 공공주택지구의 민영주택은 그린벨트 해제 면적에 따라 비율이 달라져서 정하지 않고 비워 둔다."""
    flags = [row.get(k) for k in ('SPECLT_RDN_EARTH_AT', 'MDAT_TRGET_AREA_SECD')]
    if 'Y' in flags:
        return 'speculative' if flags[0] == 'Y' else 'adjusted'
    if flags != ['N', 'N'] or 'Y' in (row.get('PUBLIC_HOUSE_EARTH_AT'), row.get('NPLN_PRVOPR_PUBLIC_HOUSE_AT')):
        return None
    return 'none'


class AllEmptyError(SyncError):
    pass


def collect(client, today):
    listings, seen, scanned = [], {}, {}
    for category, prefix in ENDPOINTS.items():
        rows = client.pages(prefix + 'Detail')  # 공고일 제한 없이 과거 장기접수 공고도 확인
        scanned[category] = len(rows)
        for row in rows:
            key = identity(row)
            end = iso(row.get('RCEPT_ENDDE') or row.get('SUBSCRPT_RCEPT_ENDDE'))
            if end and end < today:
                continue
            # 서로 다른 공식 목록에 중복 노출될 수 있다. 값이 다르면 조용히 덮어쓰지 않는다.
            if key in seen:
                shared = set(row) & set(seen[key])
                if any(row[k] != seen[key][k] for k in shared):
                    raise SyncError('목록 사이 중복 공고 내용 불일치')
                continue
            seen[key] = row
            models = client.pages(prefix + 'Mdl', {
                'cond[HOUSE_MANAGE_NO::EQ]': key[0], 'cond[PBLANC_NO::EQ]': key[1]})
            listings.append(normalize(row, category, models))
    if sum(scanned.values()) == 0:
        raise AllEmptyError('모든 공식 목록이 비어 있어 기존 데이터를 유지합니다')
    if len({x['id'] for x in listings}) != len(listings):
        raise SyncError('앱 공고 ID 충돌')
    listings.sort(key=lambda x: (x['applyEnd'] or '9999', x['id']))
    return listings, scanned


# 공공데이터 API는 한밤중(한국시간 자정 전후) 등에 일부 목록을 잠깐 0건으로 돌려준다.
# 바로 실패로 끝내지 않고 잠시 기다렸다가 다시 받아 본다.
EMPTY_RETRIES = 4
EMPTY_RETRY_WAIT = 180  # 초


# 일시 공백 목록을 직전 자료로 버티는 최대 시간. 이보다 오래 비면 진짜 이상으로 보고 실패시킨다.
HOLD_LIMIT = timedelta(hours=48)
CATEGORY_NAMES = {'apt': 'APT', 'remndr': '무순위·잔여세대', 'other': '오피스텔·기타',
                  'rent': '공공지원민간임대', 'optional': '임의공급'}


def hold_previous(listings, scanned, emptied, before_doc, now):
    """재시도 뒤에도 빈 목록만 직전 자료로 채운다. 나머지 목록은 새로 받은 자료를 쓴다.

    공공데이터 API는 한국시간 자정 전후로 일부 목록을 30분 넘게 0건으로 주는 일이 있다.
    전체를 실패시키면 멀쩡한 다른 목록까지 갱신이 멈추므로, 빈 목록만 직전 공고를 유지한다.
    """
    meta = before_doc.get('meta') or {}
    since_all = meta.get('heldCategories') or {}
    held = {}
    for category in emptied:
        since = since_all.get(category) or now.isoformat(timespec='seconds')
        if now - datetime.fromisoformat(since) > HOLD_LIMIT:
            raise SyncError(f'일부 공식 목록({category})이 {HOLD_LIMIT.total_seconds() / 3600:.0f}시간 넘게 비어 있습니다')
        held[category] = since
    today = now.date().isoformat()
    fresh_ids = {x['id'] for x in listings}
    kept = [copy.deepcopy(x) for x in before_doc.get('listings') or []
            if x.get('category') in held and x.get('origin') != 'lh' and x.get('id') not in fresh_ids
            and not (x.get('applyEnd') and x['applyEnd'] < today)]
    merged = sorted(listings + kept, key=lambda x: (x['applyEnd'] or '9999', x['id']))
    counts = dict(scanned)
    for category in held:
        counts[category] = (meta.get('scannedCounts') or {}).get(category, 0)
    print(f'일부 공식 목록({", ".join(held)})이 계속 비어 그 목록만 직전 공고 {len(kept)}건을 유지합니다',
          file=sys.stderr, flush=True)
    return merged, counts, held


def run(client, output, status_path, now=None, rules_path=None, sleep=None):
    now = now or datetime.now(KST)
    stamp = now.isoformat(timespec='seconds')
    previous = read_json(status_path, {})
    sleep = sleep or time.sleep
    try:
        # 직전에 많던 목록이 통째로 비면 반영하지 않는다.
        before_doc = read_json(output, {})
        before = (before_doc.get('meta') or {}).get('scannedCounts') or {}
        held = {}
        for attempt in range(EMPTY_RETRIES):
            try:
                listings, scanned = collect(client, now.date().isoformat())
            except AllEmptyError:
                if attempt == EMPTY_RETRIES - 1:
                    raise
                emptied = ['전체']
            else:
                emptied = [c for c, n in scanned.items() if n == 0 and isinstance(before.get(c), int) and before[c] >= 10]
                if not emptied:
                    break
            if attempt < EMPTY_RETRIES - 1:
                print(f'일부 공식 목록({", ".join(emptied)})이 비어 {EMPTY_RETRY_WAIT}초 뒤 다시 받습니다 '
                      f'({attempt + 1}/{EMPTY_RETRIES - 1})', file=sys.stderr, flush=True)
                sleep(EMPTY_RETRY_WAIT)
        else:
            if '전체' in emptied:
                raise SyncError('모든 공식 목록이 비어 있어 기존 데이터를 유지합니다')
            listings, scanned, held = hold_previous(listings, scanned, emptied, before_doc, now)
        rules = load_rules(rules_path or ROOT / 'data/eligibility-rules.json')
        counts = apply_reviews(listings, rules, client.pdf_digest if hasattr(client, 'pdf_digest') else lambda url: None, now)
        document = {'meta': {
            'source': '한국부동산원 청약홈 분양정보 조회 서비스', 'sourceUrl': SOURCE,
            'collectedAt': now.date().isoformat(), 'updatedAt': stamp, 'count': len(listings),
            'scope': '전국 · APT / 무순위·잔여세대 / 오피스텔·기타 / 공공지원민간임대 / 임의공급',
            'unit': '금액 단위: 만 원', 'scannedCounts': scanned, 'eligibilityCounts': counts,
            'unverified': [x['id'] for x in listings if not x['verified']],
            **({'heldCategories': held} if held else {})}, 'listings': listings}
        atomic_json(output, document)
    except Exception as exc:
        # 알 수 없는 예외도 키나 응답 본문이 노출되지 않도록 타입만 기록한다.
        message = str(exc) if isinstance(exc, SyncError) else '수집 처리 오류 (' + type(exc).__name__ + ')'
        atomic_json(status_path, {'status': 'error', 'attemptedAt': stamp,
                                 'lastSuccessAt': previous.get('lastSuccessAt'), 'message': message})
        raise SyncError(message) from None
    message = '공식 공고 갱신 완료'
    if held:
        names = ', '.join(CATEGORY_NAMES.get(c, c) for c in held)
        message += f' ({names} 목록은 공식 API가 잠시 비어 직전 자료 유지)'
    atomic_json(status_path, {'status': 'ok', 'attemptedAt': stamp, 'lastSuccessAt': stamp,
                             'count': len(listings), 'message': message})
    return len(listings)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ROOT / 'data/listings.json')
    parser.add_argument('--status', type=Path, default=ROOT / 'data/sync-status.json')
    args = parser.parse_args()
    key = os.environ.get('APPLYHOME_SERVICE_KEY', '').strip()
    try:
        if not key:
            class MissingKeyClient:
                def pages(self, *args, **kwargs):
                    raise SyncError('APPLYHOME_SERVICE_KEY가 없습니다. GitHub Actions Secret을 등록하세요')
            client = MissingKeyClient()
        else:
            client = Client(key)
        count = run(client, args.output, args.status)
        print(f'공식 공고 {count}건 갱신 완료')
        return 0
    except SyncError as exc:
        print(str(exc), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())

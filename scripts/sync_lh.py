"""LH 청약플러스 분양·임대 공고 -> data/listings.json에 합치기. Python 3.11+, 외부 패키지 불필요.

청약홈 수집(sync_applyhome.py)이 끝난 뒤에 실행한다.
- 공공데이터포털 'LH 분양임대공고문 조회'(15058530)로 공고 목록을,
  'LH 분양임대공고별 상세정보 조회'(15057999)로 접수 일정·공고문 PDF를 받는다.
  인증키는 청약홈과 같은 APPLYHOME_SERVICE_KEY(포털 계정 키)를 쓴다. 서비스마다 활용신청이 필요하다.
- 청약홈에도 올라오는 LH 공공분양은 새 공고로 넣지 않고, 청약홈 공고에 LH 링크·공고문 PDF만 붙인다.
- 받은 LH 공고는 data/lh-listings.json에 따로 보관한다. LH 수집이 실패하거나 갑자기 0건이면
  보관해 둔 공고(마감 전인 것)를 그대로 다시 합친다. LH 쪽 문제로 청약홈 공고 갱신이 막히지 않는다.
"""
import argparse
import difflib
import json
import os
import re
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import unquote, urlencode, urlparse
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
KST = timezone(timedelta(hours=9))
BASE = 'https://apis.data.go.kr/B552555/'
LIST_PATH = 'lhLeaseNoticeInfo1/lhLeaseNoticeInfo1'
DETAIL_PATH = 'lhLeaseNoticeDtlInfo1/getLeaseNoticeDtlInfo1'
SOURCE = 'https://www.data.go.kr/data/15058530/openapi.do'
SOURCE_NAME = 'LH 청약플러스 분양·임대 공고 (한국토지주택공사)'
LH_HOME = 'https://apply.lh.or.kr/lhapply/apply/wt/wrtanc/selectWrtancList.do?mi=1026'
# 상위 매물 유형: 05 분양주택, 06 임대주택, 13 주거복지, 39 신혼희망타운. 01 토지·22 상가는 청약이 아니라 뺀다.
UPPER_TYPES = {'05': 'lh_sale', '06': 'lh_rent', '13': 'lh_rent', '39': 'lh_sale'}
OPEN_STATES = ('공고중', '접수중', '정정공고중')
REGIONS = {
    '서울특별시': '서울', '부산광역시': '부산', '대구광역시': '대구', '인천광역시': '인천',
    '광주광역시': '광주', '대전광역시': '대전', '울산광역시': '울산', '세종특별자치시': '세종',
    '경기도': '경기', '강원특별자치도': '강원', '강원도': '강원', '충청북도': '충북',
    '충청남도': '충남', '전북특별자치도': '전북', '전라북도': '전북', '전라남도': '전남',
    '경상북도': '경북', '경상남도': '경남', '제주특별자치도': '제주',
}
SHORT_REGIONS = set(REGIONS.values())
KEEP_IF_EMPTY = 5  # 직전에 이만큼 이상 있던 LH 공고가 갑자기 0건이면 이상 응답으로 본다.


class LhError(Exception):
    pass


class NotRegistered(LhError):
    """포털에서 이 서비스의 활용신청이 아직 안 된 키."""


def lh_date(value):
    """'2026.12.01', '20261201', '2026-12-01' -> '2026-12-01'. 비었거나 이상하면 None."""
    digits = ''.join(c for c in str(value or '') if c.isdigit())[:8]
    if len(digits) != 8:
        return None
    try:
        return date(int(digits[:4]), int(digits[4:6]), int(digits[6:])).isoformat()
    except ValueError:
        return None


def region_of(name):
    text = str(name or '').strip()
    if not text:
        return '확인 필요'
    if '전국' in text:
        return '전국'
    first = re.split(r'[\s,·/]', text)[0]
    if first in REGIONS:
        return REGIONS[first]
    if first in SHORT_REGIONS:
        return first
    for full, short in REGIONS.items():
        if text.startswith(full) or text.startswith(short):
            return short
    return '확인 필요'


def safe_url(value, hosts=('lh.or.kr',)):
    """LH 사이트 주소만 받는다. http는 https로 올린다."""
    text = str(value or '').strip().replace('&amp;', '&')
    if text.startswith('http://'):
        text = 'https://' + text[len('http://'):]
    parsed = urlparse(text)
    host = parsed.hostname or ''
    if parsed.scheme != 'https' or parsed.username or parsed.port or not any(
            host == h or host.endswith('.' + h) for h in hosts):
        return ''
    return text


def blocks(payload):
    """LH API는 [{dsSch:[...]}, {dsList:[...], resHeader:[...]}] 꼴로 준다. 이름별 목록을 모은다."""
    out = {}
    items = payload if isinstance(payload, list) else [payload] if isinstance(payload, dict) else []
    for item in items:
        if not isinstance(item, dict):
            continue
        for name, value in item.items():
            if isinstance(value, list):
                out.setdefault(name, []).extend(v for v in value if isinstance(v, dict))
    return out


class Client:
    def __init__(self, key, opener=urlopen, sleep=time.sleep):
        self.key = unquote(key.strip())
        self.opener = opener
        self.sleep = sleep

    def request(self, path, params):
        query = urlencode(dict(params, serviceKey=self.key))
        # 인증키가 들어 있는 주소와 응답 원문은 로그에 남기지 않는다.
        for attempt in range(3):
            try:
                req = Request(BASE + path + '?' + query, headers={'Accept': 'application/json'})
                with self.opener(req, timeout=40) as response:
                    body = response.read(8 * 1024 * 1024).decode('utf-8', 'replace')
                if 'SERVICE_KEY_IS_NOT_REGISTERED' in body:
                    raise NotRegistered('LH API 활용신청이 필요합니다')
                try:
                    return json.loads(body)
                except ValueError:
                    raise LhError('LH API가 JSON이 아닌 응답을 줬습니다') from None
            except HTTPError as exc:
                text = exc.read(2000).decode('utf-8', 'replace') if hasattr(exc, 'read') else ''
                if 'SERVICE_KEY_IS_NOT_REGISTERED' in text or 'returnReasonCode": "30"' in text:
                    raise NotRegistered('LH API 활용신청이 필요합니다') from None
                if exc.code not in (429, 500, 502, 503, 504):
                    raise LhError(f'LH API HTTP {exc.code}') from None
            except (URLError, TimeoutError):
                pass
            if attempt < 2:
                self.sleep(2 ** attempt)
        raise LhError('LH API 연결 실패: 재시도 횟수 초과')

    def notices(self, upper, start, end):
        rows, seen = [], set()
        for page in range(1, 51):
            data = blocks(self.request(LIST_PATH, {
                'PG_SZ': 100, 'PAGE': page, 'UPP_AIS_TP_CD': upper,
                'PAN_NT_ST_DT': start.strftime('%Y.%m.%d'), 'CLSG_DT': end.strftime('%Y.%m.%d')}))
            header = (data.get('resHeader') or [{}])[0]
            if header.get('SS_CODE') not in (None, 'Y'):
                raise LhError('LH API 결과 코드 오류')
            batch = data.get('dsList', [])
            for row in batch:
                pan = str(row.get('PAN_ID') or '').strip()
                if not pan or pan in seen:
                    continue
                seen.add(pan)
                rows.append(row)
            total = None
            if batch:
                try:
                    total = int(str(batch[0].get('ALL_CNT') or '').strip())
                except ValueError:
                    total = None
            if len(batch) < 100 or (total is not None and page * 100 >= total):
                return rows
        raise LhError('LH API 페이지 한도 초과')

    def detail(self, row):
        params = {k: row.get(k) for k in ('SPL_INF_TP_CD', 'CCR_CNNT_SYS_DS_CD', 'PAN_ID', 'UPP_AIS_TP_CD', 'AIS_TP_CD')
                  if row.get(k) not in (None, '')}
        return blocks(self.request(DETAIL_PATH, params))


def schedule(detail):
    """상세정보의 접수 일정(dsSplScdl 등)에서 접수 시작·마감, 당첨자 발표일을 고른다."""
    starts, ends, winners = [], [], []
    for name, rows in detail.items():
        for row in rows:
            for key, value in row.items():
                d = lh_date(value)
                if not d or not isinstance(key, str):
                    continue
                k = key.upper()
                if 'ACP' in k and ('ST_DT' in k or 'BGN' in k):
                    starts.append(d)
                elif 'ACP' in k and ('CLSG' in k or 'END' in k or 'ED_DT' in k):
                    ends.append(d)
                elif 'PZWR' in k or 'WNR' in k:
                    winners.append(d)
    return (min(starts) if starts else None, max(ends) if ends else None, min(winners) if winners else None)


def attachments(detail):
    files = []
    for rows in detail.values():
        for row in rows:
            url = next((row[k] for k in row if isinstance(k, str) and 'AHFL_URL' in k.upper()), None)
            url = safe_url(url)
            if not url:
                continue
            label = ' '.join(str(row[k]) for k in row if isinstance(k, str) and ('NM' in k.upper()) and row[k])
            files.append((label, url))
    return files


def notice_pdf(detail):
    """첨부 중 '공고문' PDF를 고른다. 없으면 이름이 .pdf인 첫 첨부."""
    files = attachments(detail)
    for label, url in files:
        if '공고' in label and 'pdf' in label.lower() and '정정' not in label:
            return url
    for label, url in files:
        if '공고' in label and 'pdf' in label.lower():
            return url
    for label, url in files:
        if label.lower().endswith('.pdf') or '.pdf' in label.lower():
            return url
    return None


def address_of(detail):
    for rows in detail.values():
        for row in rows:
            for key in ('LCT_ARA_ADR', 'LGDN_ADR', 'LGDN_DTL_ADR', 'SBD_LGO_ADR', 'ADR'):
                if str(row.get(key) or '').strip():
                    return ' '.join(str(row[key]).split())
    return ''


def units_of(detail):
    total = 0
    for rows in detail.values():
        for row in rows:
            for key in ('HSH_CNT', 'SPL_HSH_CNT', 'TOT_HSH_CNT'):
                try:
                    total += int(str(row.get(key) or '').replace(',', '').strip())
                    break
                except ValueError:
                    continue
    return total or None


def clean_name(name):
    name = re.sub(r'\[[^\]]*\]', ' ', str(name or ''))
    return ' '.join(name.split())


def normalize(row, detail, today):
    pan = str(row.get('PAN_ID') or '').strip()
    name = clean_name(row.get('PAN_NM'))
    if not pan or not name:
        return None
    upper = str(row.get('UPP_AIS_TP_CD') or '').strip()
    category = UPPER_TYPES.get(upper)
    if not category:
        return None
    start, end, winners = schedule(detail)
    end = end or lh_date(row.get('CLSG_DT'))
    if start and end and start > end:
        start = None
    kind = str(row.get('AIS_TP_CD_NM') or '').strip() or str(row.get('UPP_AIS_TP_NM') or '').strip()
    if upper == '39':
        kind = '신혼희망타운'
    elif category == 'lh_sale' and kind in ('', '분양주택'):
        kind = '공공분양'
    detail_url = safe_url(row.get('DTL_URL')) or LH_HOME
    pdf = notice_pdf(detail)
    address = address_of(detail)
    status = str(row.get('PAN_SS') or '').strip()
    return {
        'id': 'lh' + re.sub(r'\D', '', pan) if re.sub(r'\D', '', pan) else 'lh' + pan,
        'origin': 'lh', 'lhPanId': pan, 'houseManageNo': '', 'pblancNo': '',
        'category': category, 'houseSecd': None, 'name': name,
        'region': region_of(row.get('CNP_CD_NM')), 'regionGroup': region_of(row.get('CNP_CD_NM')),
        'district': address, 'address': address, 'supplyType': kind or ('공공임대' if category == 'lh_rent' else '공공분양'),
        'lhStatus': status,
        'housingRequirement': '확인 필요', 'requiredDeposit': None,
        'depositNote': '청약통장·소득·자산 기준은 공고문에서 확인 필요',
        'residenceRequirement': '확인 필요', 'eligibleRegions': [], 'priorityRegions': [],
        'householderOnly': None, 'verified': False, 'eligibilityStatus': 'needs_review',
        'eligibility': {'state': 'needs_review',
                        'reason': ('LH 임대 공고는 소득·자산·무주택 기준이 공고마다 달라요. 공고문에서 직접 확인해 주세요.'
                                   if category == 'lh_rent' else 'LH 공고문에서 신청 자격을 확인해 주세요.')},
        'evidence': {}, 'extraRequirements': ['신청 자격(소득·자산·무주택 등)은 LH 공고문에서 확인해야 합니다'],
        'priceLabel': '임대보증금·월임대료' if category == 'lh_rent' else '분양가',
        'priceMin': None, 'priceMax': None, 'priceRange': '공고문 확인', 'units': units_of(detail), 'types': [],
        'applyStart': start, 'applyEnd': end, 'applyDates': f'{start or "미정"} ~ {end or "미정"}',
        'announceDate': lh_date(row.get('PAN_NT_ST_DT')) or lh_date(row.get('PAN_DT')),
        'winnersDate': winners, 'contractStart': None, 'moveIn': None,
        'builder': '한국토지주택공사(LH)', 'tel': None, 'detailUrl': detail_url, 'applyUrl': '',
        'applyPath': 'LH 청약플러스 인터넷 청약', 'pdfUrl': pdf or '',
        'source': SOURCE_NAME, 'sourceUrl': SOURCE, 'sourceEndpoint': LIST_PATH, 'sources': ['LH'],
    }


def collect(client, today, log=print):
    start, end = today - timedelta(days=365), today + timedelta(days=365)
    listings, scanned, details_failed = [], {}, 0
    for upper in UPPER_TYPES:
        rows = client.notices(upper, start, end)
        scanned[upper] = len(rows)
        for row in rows:
            status = str(row.get('PAN_SS') or '').strip()
            closing = lh_date(row.get('CLSG_DT'))
            if status not in OPEN_STATES or (closing and closing < today.isoformat()):
                continue
            try:
                detail = client.detail(row)
            except NotRegistered:
                detail = {}
                details_failed += 1
            except LhError:
                detail = {}
                details_failed += 1
            item = normalize(row, detail, today)
            if item and not (item['applyEnd'] and item['applyEnd'] < today.isoformat()):
                listings.append(item)
    if details_failed:
        log(f'LH 상세정보 {details_failed}건을 받지 못해 목록 정보만 씁니다.')
    unique = {}
    for item in listings:
        unique.setdefault(item['id'], item)
    return sorted(unique.values(), key=lambda x: (x['applyEnd'] or '9999', x['id'])), scanned


# ───────────── 청약홈 공고와 합치기 ─────────────
NAME_NOISE = re.compile(r'(입주자\s*모집\s*공고|입주자모집|모집공고|공고문|공고|주택|공공분양|분양|지구|및|외|등|\(.*?\))')


def name_key(name):
    text = NAME_NOISE.sub(' ', clean_name(name))
    return re.sub(r'[^0-9A-Za-z가-힣]', '', text).upper()


def blocks_in(name):
    return set(m.upper().replace('-', '') for m in re.findall(r'[A-Za-z]{0,3}\d{1,2}(?:-\d)?(?=\s*(?:블록|BL|단지))', str(name or ''), re.I))


def same_notice(lh, ah):
    """LH 공고(lh)가 청약홈 공고(ah)와 같은 단지 공고인지."""
    if lh['category'] != 'lh_sale' or ah.get('origin') == 'lh':
        return False
    if lh['region'] not in (ah.get('region'), '전국', '확인 필요'):
        return False
    a, b = lh.get('announceDate'), ah.get('announceDate')
    if a and b and abs((date.fromisoformat(a) - date.fromisoformat(b)).days) > 14:
        return False
    lb, ab = blocks_in(lh['name']), blocks_in(ah.get('name'))
    lk, ak = name_key(lh['name']), name_key(ah.get('name'))
    if not lk or not ak:
        return False
    place = lambda k: re.sub(r'[A-Z]*\d.*$', '', k)[:4]
    if lb and ab:
        return bool(lb & ab) and len(place(lk)) >= 2 and place(lk) == place(ak)
    return difflib.SequenceMatcher(None, lk, ak).ratio() >= 0.8


def strip_lh(listings):
    """이전 실행에서 합쳐 둔 LH 공고·LH 링크를 걷어낸다(다시 합치기 위해)."""
    out = []
    for item in listings:
        if item.get('origin') == 'lh':
            continue
        for key in ('lhUrl', 'lhPdfUrl', 'lhPanId'):
            item.pop(key, None)
        if item.get('sources') == ['청약홈', 'LH']:
            item.pop('sources', None)
        if item.get('pdfFromLh'):
            item.pop('pdfFromLh', None)
            item.pop('pdfUrl', None)
        out.append(item)
    return out


def merge(listings, lh_listings):
    """청약홈 공고 목록에 LH 공고를 합친다. 같은 공고면 청약홈 공고에 LH 링크만 붙인다."""
    base = strip_lh(listings)
    added, linked = [], 0
    for lh in lh_listings:
        matches = [ah for ah in base if same_notice(lh, ah)]
        if not matches:
            added.append(lh)
            continue
        for ah in matches:
            linked += 1
            ah['lhUrl'] = lh['detailUrl']
            ah['lhPanId'] = lh['lhPanId']
            ah['sources'] = ['청약홈', 'LH']
            if lh.get('pdfUrl'):
                ah['lhPdfUrl'] = lh['pdfUrl']
                if not ah.get('pdfUrl'):
                    ah['pdfUrl'] = lh['pdfUrl']
                    ah['pdfFromLh'] = True
    merged = base + added
    merged.sort(key=lambda x: (x.get('applyEnd') or '9999', x['id']))
    return merged, {'lhAdded': len(added), 'lhLinked': linked}


def read_json(path, default):
    path = Path(path)
    return json.loads(path.read_text(encoding='utf-8')) if path.exists() else default


def write_json(path, value):
    path = Path(path)
    tmp = path.with_suffix(path.suffix + '.tmp')
    tmp.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    tmp.replace(path)


def run(client, listings_path, cache_path, now=None, log=print):
    """LH 공고를 받아 listings.json에 합친다. 반환: (상태, 메시지). 예외를 밖으로 던지지 않는다."""
    now = now or datetime.now(KST)
    today = now.date()
    stamp = now.isoformat(timespec='seconds')
    cache = read_json(cache_path, {})
    cached = [x for x in cache.get('listings', []) if not (x.get('applyEnd') and x['applyEnd'] < today.isoformat())]
    status, message, fresh = 'ok', '', None
    try:
        if client is None:
            raise LhError('APPLYHOME_SERVICE_KEY가 없어 LH 공고를 받지 않았습니다')
        fresh, scanned = collect(client, today, log)
        before = len(cache.get('listings', []))
        if not fresh and sum(scanned.values()) == 0 and before >= KEEP_IF_EMPTY:
            raise LhError('LH 공고 목록이 갑자기 비어 이전 LH 공고를 유지합니다')
        cache = {'meta': {'updatedAt': stamp, 'lastSuccessAt': stamp, 'status': 'ok', 'count': len(fresh),
                          'scannedCounts': scanned, 'source': SOURCE_NAME, 'sourceUrl': SOURCE},
                 'listings': fresh}
        write_json(cache_path, cache)
        message = f'LH 공고 {len(fresh)}건 수집'
    except NotRegistered as exc:
        status, message = 'not_registered', str(exc)
    except LhError as exc:
        status, message = 'error', str(exc)
    except Exception as exc:  # 알 수 없는 오류도 키·응답이 새지 않게 이름만 남긴다.
        status, message = 'error', 'LH 수집 처리 오류 (' + type(exc).__name__ + ')'
    use = fresh if fresh is not None else cached
    document = read_json(listings_path, None)
    if not document:
        return 'error', 'listings.json이 없어 LH 공고를 합치지 못했습니다'
    merged, counts = merge(document.get('listings', []), use)
    meta = document.setdefault('meta', {})
    meta['count'] = len(merged)
    meta['lh'] = dict(counts, status=status, attemptedAt=stamp, message=message,
                      lastSuccessAt=(cache.get('meta') or {}).get('lastSuccessAt'),
                      source=SOURCE_NAME, sourceUrl=SOURCE)
    if counts['lhAdded'] or counts['lhLinked']:
        scope = meta.get('scope') or ''
        if 'LH' not in scope:
            meta['scope'] = (scope + ' · ' if scope else '') + 'LH 공공분양·공공임대'
    meta['unverified'] = [x['id'] for x in merged if not x.get('verified')]
    document['listings'] = merged
    write_json(listings_path, document)
    return status, message


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--listings', type=Path, default=ROOT / 'data/listings.json')
    parser.add_argument('--cache', type=Path, default=ROOT / 'data/lh-listings.json')
    args = parser.parse_args()
    key = os.environ.get('APPLYHOME_SERVICE_KEY', '').strip()
    status, message = run(Client(key) if key else None, args.listings, args.cache)
    print(message or status)
    if status == 'not_registered':
        print('공공데이터포털에서 LH 분양임대공고문 조회(15058530)·상세정보 조회(15057999) 활용신청이 필요합니다.')
    # LH 쪽 실패는 청약홈 갱신·배포를 막지 않는다. 이전 LH 공고를 유지했으므로 실패 코드만 남긴다.
    return 0 if status in ('ok', 'not_registered') else 1


if __name__ == '__main__':
    sys.exit(main())

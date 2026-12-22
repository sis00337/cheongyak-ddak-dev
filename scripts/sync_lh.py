"""LH 청약플러스 분양·임대 공고 -> data/listings.json에 합치기. Python 3.11+, 외부 패키지 불필요.

청약홈 수집(sync_applyhome.py)이 끝난 뒤에 실행한다.
- 공공데이터포털 'LH 분양임대공고문 조회'(15058530)로 공고 목록을,
  'LH 분양임대공고별 상세정보 조회'(15057999)로 접수 일정·공고문 PDF를,
  'LH 분양임대공고별 공급정보 조회'(15056765)로 주택형별 물량을 받는다. 금액은 대부분 '공고문 참조'로 와서
  scripts/lh_prices.py가 공고문 PDF에서 따로 읽는다.
  인증키는 청약홈과 같은 APPLYHOME_SERVICE_KEY(포털 계정 키)를 쓴다. 서비스마다 활용신청이 필요하다.
- 청약홈에도 올라오는 LH 공공분양은 새 공고로 넣지 않고, 청약홈 공고에 LH 링크·공고문 PDF만 붙인다.
- 받은 LH 공고는 data/lh-listings.json에 따로 보관한다. LH 수집이 실패하거나 갑자기 0건이면
  보관해 둔 공고(마감 전인 것)를 그대로 다시 합친다. LH 쪽 문제로 청약홈 공고 갱신이 막히지 않는다.
"""
import argparse
import difflib
import http.client
import json
import os
import re
import socket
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
SUPPLY_PATH = 'lhLeaseNoticeSplInfo1/getLeaseNoticeSplInfo1'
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
REGION_ORDER = ('서울', '경기', '인천', '부산', '울산', '경남', '대구', '경북', '대전', '세종', '충북', '충남', '광주', '전북', '전남', '강원', '제주')
SKIP_KINDS = ('가정어린이집', '상가', '토지')  # 집이 아닌 모집(어린이집 운영자 등)은 뺀다.
WAITS = (2, 4, 8)  # LH API가 연결을 자주 끊어 잠깐씩 쉬며 다시 시도한다(최대 4번).
TIME_BUDGET = 25 * 60  # LH가 느려도 청약홈 갱신·배포가 이 시간(초) 넘게 늦어지지 않게 한다.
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
    if digits.startswith('9999'):
        return None  # 상시 모집 등 '미정'을 9999-12-31로 적어 둔 값
    try:
        return date(int(digits[:4]), int(digits[4:6]), int(digits[6:])).isoformat()
    except ValueError:
        return None


def region_of(name, address=''):
    text = str(name or '').strip()
    if not text:
        return '확인 필요'
    if '전국' in text:
        return '전국'
    if text.startswith('전남광주'):
        # 2026년 통합특별시. 옛 광주광역시 자치구 주소면 광주, 아니면 전남으로 본다.
        return '광주' if re.search(r'(광산구|동구|서구|남구|북구)', address or '') else '전남'
    first = re.split(r'[\s,·/]', text)[0]
    if first in REGIONS:
        return REGIONS[first]
    if first in SHORT_REGIONS:
        return first
    for full, short in REGIONS.items():
        if text.startswith(full) or text.startswith(short):
            return short
    return '확인 필요'


# 시·군 이름 -> 시도. LH는 지역 칸을 '전국'·'대전광역시 외'처럼 뭉뚱그려 주는 일이 많아 공고 이름에 적힌 시·군으로 시도를 찾는다.
CITY_NAMES = {
    '경기': '수원시 성남시 의정부시 안양시 부천시 광명시 평택시 동두천시 안산시 고양시 과천시 구리시 남양주시 오산시 시흥시 군포시 의왕시 하남시 용인시 파주시 이천시 안성시 김포시 화성시 광주시 양주시 포천시 여주시 연천군 가평군 양평군',
    '강원': '춘천시 원주시 강릉시 동해시 태백시 속초시 삼척시 홍천군 횡성군 영월군 평창군 정선군 철원군 화천군 양구군 인제군 양양군',
    '충북': '청주시 충주시 제천시 보은군 옥천군 영동군 증평군 진천군 괴산군 음성군 단양군',
    '충남': '천안시 공주시 보령시 아산시 서산시 논산시 계룡시 당진시 금산군 부여군 서천군 청양군 홍성군 예산군 태안군',
    '전북': '전주시 군산시 익산시 정읍시 남원시 김제시 완주군 진안군 무주군 장수군 임실군 순창군 고창군 부안군',
    '전남': '목포시 여수시 순천시 나주시 광양시 담양군 곡성군 구례군 고흥군 보성군 화순군 장흥군 강진군 해남군 영암군 무안군 함평군 영광군 장성군 완도군 진도군 신안군',
    '경북': '포항시 경주시 김천시 안동시 구미시 영주시 영천시 상주시 문경시 경산시 의성군 청송군 영양군 영덕군 청도군 고령군 성주군 칠곡군 예천군 봉화군 울진군 울릉군',
    '경남': '창원시 진주시 통영시 사천시 김해시 밀양시 거제시 양산시 의령군 함안군 창녕군 남해군 하동군 산청군 함양군 거창군 합천군',
    '제주': '제주시 서귀포시', '대구': '군위군 달성군', '인천': '강화군 옹진군', '부산': '기장군', '울산': '울주군',
}  # 강원·경남에 모두 있는 고성군은 이름만으로 알 수 없어 뺐다.
CITY_REGION = {city: region for region, names in CITY_NAMES.items() for city in names.split()}
# '익산평화', '(인천,부천)'처럼 '시'를 빼고 적은 이름. 다른 낱말로 읽힐 수 있는 이름(고령자, 무주택, 예산 등)은 넣지 않는다.
CITY_STEMS = {city[:-1]: region for city, region in CITY_REGION.items() if city[:-1] in (
    '수원 성남 의정부 안양 부천 광명 평택 동두천 안산 고양 과천 구리 남양주 시흥 군포 의왕 용인 파주 이천 안성 김포 포천 여주 '
    '춘천 원주 강릉 태백 속초 삼척 청주 충주 제천 증평 진천 괴산 천안 아산 서산 논산 당진 전주 군산 익산 정읍 남원 김제 완주 '
    '목포 여수 순천 나주 광양 무안 영암 영광 장성 고흥 해남 함평 담양 화순 포항 경주 김천 안동 구미 영주 영천 문경 경산 칠곡 창원 진주 통영 사천 김해 밀양 거제 양산 서귀포').split()}


JOINED_REGIONS = {'대전충남': ('대전', '충남'), '대구경북': ('대구', '경북'), '부산울산': ('부산', '울산'), '부산경남': ('부산', '경남'),
                  '광주전남': ('광주', '전남'), '전남광주': ('광주', '전남'), '서울경기': ('서울', '경기')}


def regions_in(text):
    """글에 적힌 시도. 직접 적힌 시도 이름과, 시·군 이름이 속한 시도를 함께 찾는다."""
    text = ' '.join(str(text or '').split())
    starts = lambda word: re.search(r'(?<![가-힣])' + word, text)  # 낱말 첫머리만 본다('남양주'의 '양주' 등을 거른다).
    found = {short for full, short in REGIONS.items() if full in text}
    # '광주시'는 경기도 광주시이고, '경남아너스빌'은 아파트 상표다.
    found |= {short for short in SHORT_REGIONS if starts(short + r'(?!아너스빌)' + ('(?!시)' if short == '광주' else ''))}
    for joined, pair in JOINED_REGIONS.items():
        if joined in text:
            found.update(pair)
    found |= {region for city, region in CITY_REGION.items() if starts(city)}
    found |= {region for stem, region in CITY_STEMS.items() if starts(stem)}
    return [r for r in REGION_ORDER if r in found]


def regions_of(item):
    """공고가 집을 모집하는 시도 목록. 전국에서 신청하는 공고는 ['전국'].

    LH의 지역 칸이 한 시도면 그대로 쓴다. '전국'이나 '대전광역시 외'처럼 뭉뚱그려 적혔으면 공고 이름과 물량 표의 단지 이름에서 찾는다."""
    raw = str(item.get('regionRaw') or '')
    base = item.get('region') or '확인 필요'
    name = item.get('noticeName') or item.get('name') or ''
    places = sorted({str(row.get('place') or '').split('(')[0] for row in item.get('supply') or []} - {''})
    merged_city = raw.startswith('전남광주')  # 광주와 전남이 한 지역으로 온다. 단지가 여럿일 때만 나눠 본다.
    if '전세임대' in name + str(item.get('supplyType') or '') and (not raw or '외' in raw or '전국' in raw):
        # 전세임대는 살 집을 직접 찾아 오는 방식이라 전국에서 받는다. LH는 지역 칸에 '서울특별시 외'로 적는다.
        return ['전국']
    if not ('외' in raw or base in ('전국', '확인 필요') or (merged_city and len(places) > 1)):
        return [base]
    found = set(regions_in(' '.join(places) if merged_city else name + ' ' + ' '.join(places)))
    if merged_city:
        found &= {'광주', '전남'}
    if base not in ('전국', '확인 필요'):
        found.add(base)
    return [r for r in REGION_ORDER if r in found] or [base]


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
    out = {}  # 'dsSplScdlNm'처럼 Nm으로 끝나는 블록은 열 제목 줄이라 뺀다.
    items = payload if isinstance(payload, list) else [payload] if isinstance(payload, dict) else []
    for item in items:
        if not isinstance(item, dict):
            continue
        for name, value in item.items():
            if isinstance(value, list) and not name.endswith('Nm'):
                out.setdefault(name, []).extend(v for v in value if isinstance(v, dict))
    return out


def reachable(connect=socket.create_connection, sleep=time.sleep):
    """이 컴퓨터에서 LH API 서버에 연결되는지 빨리 확인한다.
    GitHub 실행 컴퓨터(IP) 일부는 아예 연결되지 않으며, 기다려도 풀리지 않는다."""
    for wait in (2, 4, None):
        try:
            connect((urlparse(BASE).hostname, 443), timeout=10).close()
            return True
        except OSError:
            if wait is not None:
                sleep(wait)
    return False


class Client:
    def __init__(self, key, opener=urlopen, sleep=time.sleep, clock=time.monotonic):
        self.key = unquote(key.strip())
        self.opener = opener
        self.sleep = sleep
        self.clock = clock
        self.deadline = clock() + TIME_BUDGET

    def request(self, path, params):
        query = urlencode(dict(params, serviceKey=self.key))
        # 인증키가 들어 있는 주소와 응답 원문은 로그에 남기지 않는다.
        reason = '요청 전'
        for wait in WAITS + (None,):
            if self.clock() >= self.deadline:
                raise LhError(f'LH API 연결 실패: 수집 시간 한도 초과 (마지막 오류 {reason})')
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
                reason = f'HTTP {exc.code}'
            except (URLError, OSError, http.client.HTTPException) as exc:
                # 연결 끊김(RemoteDisconnected·ConnectionReset)·시간 초과도 일시 오류로 보고 다시 시도한다.
                # 주소에 키가 있으므로 오류 종류 이름만 남긴다.
                inner = getattr(exc, 'reason', None)
                reason = type(inner if isinstance(inner, Exception) else exc).__name__
            if wait is not None:
                self.sleep(wait)
        raise LhError(f'LH API 연결 실패: 재시도 횟수 초과 (마지막 오류 {reason})')

    def notices(self, upper, start, end):
        rows, seen = [], set()
        for page in range(1, 51):
            # PAN_ST_DT~PAN_ED_DT: 공고 게시일 범위(빼면 최근 2개월). 장기 접수 공고까지 1년치를 본다.
            data = blocks(self.request(LIST_PATH, {
                'PG_SZ': 100, 'PAGE': page, 'UPP_AIS_TP_CD': upper,
                'PAN_ST_DT': start.strftime('%Y%m%d'), 'PAN_ED_DT': end.strftime('%Y%m%d')}))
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
        return self.notice(DETAIL_PATH, row)

    def supply(self, row):
        return self.notice(SUPPLY_PATH, row)

    def notice(self, path, row):
        params = {k: row.get(k) for k in ('SPL_INF_TP_CD', 'CCR_CNNT_SYS_DS_CD', 'PAN_ID', 'UPP_AIS_TP_CD', 'AIS_TP_CD')
                  if row.get(k) not in (None, '')}
        return blocks(self.request(path, params))


def schedule(detail):
    """접수 일정(dsSplScdl)에서 접수 시작·마감일과 당첨자 발표일을 고른다.
    임대는 SBSC_ACP_ST_DT·SBSC_ACP_CLSG_DT, 전세임대는 UST_ACP_ST_DTTM·UST_ACP_CLSG_DTTM('2026-03-24 10:00'),
    분양은 공급 유형별 ACP_DTTM('2026.12.15 10:00 ~ 2026.12.16 17:00')."""
    starts, ends, winners = [], [], []
    for row in detail.get('dsSplScdl', []):
        s = lh_date(row.get('SBSC_ACP_ST_DT')) or lh_date(row.get('UST_ACP_ST_DTTM'))
        e = lh_date(row.get('SBSC_ACP_CLSG_DT')) or lh_date(row.get('UST_ACP_CLSG_DTTM'))
        if not (s or e):
            parts = str(row.get('ACP_DTTM') or '').split('~')
            if len(parts) == 2:
                s, e = lh_date(parts[0]), lh_date(parts[1])
        if s:
            starts.append(s)
        if e:
            ends.append(e)
        w = lh_date(row.get('PZWR_ANC_DT'))
        if w:
            winners.append(w)
    return (min(starts) if starts else None, max(ends) if ends else None, min(winners) if winners else None)


def step_key(label):
    """접수 대상 이름('신혼부부특별', '일반공급(추첨)', '사전청약당첨자')을 접수 단계로 바꾼다."""
    text = ''.join(str(label or '').split())
    if '사전청약' in text:
        return 'pre'
    for key, word in (('rank1', '1순위'), ('rank2', '2순위')):
        if word in text:
            return key
    if '일반' in text or '우선공급' in text or '추첨' in text:
        return 'general'
    return 'special' if '특별' in text or text in ('기관추천', '협의양도인') else 'general'


def apply_steps(detail):
    """접수 단계(사전청약 당첨자 → 특별공급 → 일반공급)와 첫날 시작·마지막 날 마감 시각. 단계가 하나뿐이면 빈 목록이다."""
    spans, hours, labels = {}, set(), {}
    for row in detail.get('dsSplScdl', []):
        parts = str(row.get('ACP_DTTM') or '').split('~')
        if len(parts) != 2 or not lh_date(parts[0]):
            parts = [str(row.get('UST_ACP_ST_DTTM') or ''), str(row.get('UST_ACP_CLSG_DTTM') or '')]
        start, end = lh_date(parts[0]), lh_date(parts[1])
        if not start or not end or start > end:
            continue
        label = str(row.get('HS_SBSC_ACP_TRG_CD_NM') or '')
        key = step_key(label)
        low, high = spans.get(key, (start, end))
        spans[key] = (min(low, start), max(high, end))
        labels.setdefault(key, []).append(label)
        if key != 'pre':
            clock = [re.search(r'(\d{1,2}):(\d{2})', part) for part in parts]
            hours.add(tuple(f'{int(m[1]):02d}:{m[2]}' if m else '' for m in clock))
    steps = []
    for key, (start, end) in sorted(spans.items(), key=lambda x: (x[1], x[0] != 'pre')):
        step = {'key': key, 'start': start, 'end': end}
        if key == 'general' and 'pre' in spans and not any('일반' in label for label in labels[key]):
            step['label'] = '본청약'  # 신혼희망타운은 특별·일반을 나누지 않고 사전청약 당첨자 다음에 한 번에 받는다.
        steps.append(step)
    # 시작·마감 시각은 모든 대상이 같을 때만 쓴다.
    opens, closes = hours.pop() if len(hours) == 1 else ('', '')
    return (steps if len(steps) > 1 else []), opens, closes


def real_winners(name, end, winners):
    """선착순 계약 공고는 당첨자 발표가 없는데 LH가 접수 마감일(또는 그 무렵)을 발표일로 넣는다. 그런 날짜는 쓰지 않는다."""
    if not winners or '선착순' in str(name or '') or (end and winners <= end):
        return None
    return winners


NOT_NOTICE = ('양식', '동의서', '서약서', '신청서', '위임장', '확인서', '가격', '배치도', '평면도', '안내문', '체크리스트')


def notice_pdf(detail):
    """첨부(dsAhflInfo) 중 모집 공고문 PDF를 고른다.
    LH는 양식(.hwpx)이나 '붙임 공급가격' 같은 첨부에도 '공고문(PDF)' 구분을 붙이므로 파일 이름도 본다:
    이름이 .pdf가 아니거나 양식·가격표로 보이는 첨부는 고르지 않고, 이름에 '공고'가 있으면 먼저 고른다."""
    best, best_score = None, None
    for row in detail.get('dsAhflInfo', []):
        url = safe_url(row.get('AHFL_URL'))
        if not url:
            continue
        kind = str(row.get('SL_PAN_AHFL_DS_CD_NM') or '').replace(' ', '')
        name = str(row.get('CMN_AHFL_NM') or '').strip()
        lower = name.lower()
        if name and not lower.endswith('.pdf'):
            continue  # hwp·hwpx·jpg 같은 첨부는 분석할 수 없다.
        if not name and kind != '공고문(PDF)':
            continue
        if any(word in name for word in NOT_NOTICE):
            continue
        has_notice = '공고' in name
        if not has_notice and kind != '공고문(PDF)':
            continue
        score = (has_notice, kind == '공고문(PDF)', '붙임' not in name)
        if best_score is None or score > best_score:
            best, best_score = url, score
    return best


def address_of(detail):
    for row in detail.get('dsSbd', []):
        for main, sub in (('LGDN_ADR', 'LGDN_DTL_ADR'), ('LCT_ARA_ADR', 'LCT_ARA_DTL_ADR')):
            if str(row.get(main) or '').strip():
                return ' '.join((str(row[main]) + ' ' + str(row.get(sub) or '')).split())
    return ''


def requirements_of(detail):
    """임대 공고의 '공통신청자격'·순위 설명(dsEtcList)을 짧게 옮긴다. 판정에는 쓰지 않는다."""
    out = []
    for row in detail.get('dsEtcList', []):
        label = ' '.join(str(row.get('PAN_ETC_INF_CD_NM') or '').split())
        text = ' '.join(str(row.get('ETC_CTS') or '').split())
        if label and text:
            out.append(f'{label}: {text[:180]}' + ('…' if len(text) > 180 else ''))
    return out[:4]


# ───────────── 신청 방법과 접수 장소 ─────────────
# LH가 상세 응답의 접수처 안내(dsCtrtPlc)와 기타 안내(dsEtcInfo)에 적은 말로 정한다. 적혀 있지 않으면 비워 둔다.
# 접수 일시(ACP_DTTM)에 시각까지 적힌 공고는 인터넷 접수를 받는다. 현장·주민센터·우편으로만 받는 공고에는 날짜만 있다
# (2026-12-23 열려 있던 66건 확인: 인터넷을 받지 않는 33건 가운데 시각이 적힌 공고는 없었다).
CENTER = r'(?:행정복지센터|주민센터)'
NO_NET = re.compile(r'(?:인터넷|모바일|온라인)[^.]{0,14}(?:불가|안\s?[되됩돼]|없이|받지 않)')
NET = re.compile(r'(?:접수|신청|청약)[^.]{0,30}(?:인터넷|모바일)|(?:인터넷|모바일)[^.]{0,40}(?:접수|신청|청약)')
POST_ONLY = re.compile(r'우편\s*접수\s*만\s*(?:가능|유효|받)')
ONSITE_ONLY = re.compile(r'현장\s*(?:방문)?\s*(?:접수|신청|계약)\s*만\s*(?:가능|유효|받)')
AT_CENTER = re.compile(r'(?:신청|접수)[^.■◆◎○※□*]{0,8}[:：][^.■◆◎○※□*]{0,60}' + CENTER
                       + '|' + CENTER + r'(?:\([^)]*\))?\s*(?:에서|로)\s*(?:방문\s*)?(?:신청|접수)')
ONSITE_HELP = re.compile(r'현장\s*(?:방문|신청|청약)?\s*접수(?!\S{0,2}\s*불가)|방문\s*접수|청약\s?신청을 도와')
CONTRACT_NAME = re.compile(r'일반매각|선착순|동\s?[·.]?\s?호\s?지정')
POST_ADDRESS = re.compile(r'주소\s*[:：]\s*([^※■◆◎○□*]{6,80})')
DAY = r"['’]?(?:(?:20)?\d{2}[.년]\s*)?(\d{1,2})[.월]\s*(\d{1,2})\s*[.일]?\s*(?:\([월화수목금토일]\))?"
ONSITE_DAY = re.compile(r'현장\s*(?:방문|신청|청약)?\s*접수[^0-9]{0,16}?' + DAY + r'(?:[^~]{0,8}~\s*' + DAY + ')?')


def flat(value):
    return ' '.join(str(value or '').split())


def apply_way(text, category, name, timed=False):
    """신청 방법. net(인터넷) · both(인터넷과 현장) · onsite(현장만) · center(주민센터만) · post(우편만) · contract(현장 선착순 계약), 모르면 ''."""
    if POST_ONLY.search(text):
        return 'post'
    if timed or NET.search(NO_NET.sub(' ', text)):
        return 'both' if ONSITE_HELP.search(text) else 'net'
    if AT_CENTER.search(text):
        return 'center'
    if category == 'lh_sale' and CONTRACT_NAME.search(name):
        return 'contract'
    return 'onsite' if NO_NET.search(text) or ONSITE_ONLY.search(text) else ''


def onsite_dates(text, start, end):
    """'현장접수는 12.30(수)'처럼 적힌 날. 접수 기간 안의 날짜가 아니면 쓰지 않는다."""
    found = ONSITE_DAY.search(text)
    if not found or not start or not end:
        return None
    days = []
    for month, day in ((found[1], found[2]), (found[3] or found[1], found[4] or found[2])):
        days.append(next((d for d in (f'{year}-{int(month):02d}-{int(day):02d}' for year in (start[:4], end[:4])) if start <= d <= end), None))
    return days if all(days) and days[0] <= days[1] else None


GUIDE_SPLIT = re.compile(r'[\r\n]+|[■◆◎○●※□▣▶√❍•]|(?<=\s)[*·ㅇ-](?=\s)|^[*·ㅇ-]\s|(?<=[다요오]\.)\s+'
                         r'|\s(?=\d{1,2}[.)]?\s(?:신청|접수|현장|참고|문의|당첨|예비))')
GUIDE_KEEP = re.compile(r'인터넷|모바일|우편|현장\s*(?:방문)?\s*(?:신청|접수|계약)|방문\s*접수|신청을 도와|신청접수를? 받'
                        r'|(?:접수|신청|계약|동호지정)[^.]{0,6}(?:장소|처\b|처\s?[:：]|일정|시간|기간|일\s?[:：])|' + CENTER
                        + r'|예약|도착|조기\s?마감|방문하시|장\s?소\s?[:：]')
GUIDE_DROP = re.compile(r'전화\s?문의|통화|하자|보수공사|현장\s?확인|발급|개인정보|현장방문 등을 통해|주차|무관|발표일|배점|임대조건|잔여주택|서명'
                        r'|등기우편|서류\s?제출|상이|(?:일정|장소|방법)$|공고문을? ?(?:을|를)? ?(?:필히|반드시)|공고문 ?참조')


GUIDE_VISIT = re.compile(r'현장|방문|장\s?소|접수처|도와')


def guide_lines(text, visit=False):
    """접수 안내에서 신청 방법·장소·날짜를 적은 줄만 골라 최대 4줄로 줄인다. visit이면 직접 가는 사람에게 필요한 줄만 남긴다."""
    lines = []
    for part in GUIDE_SPLIT.split(str(text or '')):
        line = re.sub(r'^[\s*·ㅇ\-–:,.)]+|^\d{1,2}[.)]?\s+(?=[가-힣])', '', flat(part)).strip()
        if len(line) < 8 or not GUIDE_KEEP.search(line) or GUIDE_DROP.search(line) or any(line in x or x in line for x in lines):
            continue
        if visit and not GUIDE_VISIT.search(line):
            continue
        lines.append(line[:150] + ('…' if len(line) > 150 else ''))
    return lines[:4]


def apply_info(detail, category, name, start, end):
    """공고에 붙일 신청 방법(applyWay)·접수 장소(applyPlace)·접수처를 여는 날(applyPlaceDates)·전화(applyTel)·LH 안내(applyGuide)."""
    place = next((row for row in detail.get('dsCtrtPlc', []) if any(flat(v) for v in row.values())), {})
    texts = [str(place.get('SIL_OFC_GUD_FCTS') or '')]
    for row in detail.get('dsEtcInfo', []):
        texts += [str(row.get(key) or '') for key in ('ETC_CTS', 'PAN_DTL_CTS', 'CAU_FCTS')]
    text = ' ■ '.join(flat(t) for t in texts)
    timed = any(':' in str(row.get('ACP_DTTM') or '') for row in detail.get('dsSplScdl', []))
    way = apply_way(text, category, name, timed)
    where, sub = flat(place.get('CTRT_PLC_ADR')), flat(place.get('CTRT_PLC_DTL_ADR')).lstrip(',. ')
    if '참조' in sub or '참고' in sub:  # '모집공고문 참조'
        sub = ''
    where = flat(where + ' ' + sub)
    if way == 'post':
        address = POST_ADDRESS.search(text)
        where = flat(address[1]).rstrip(' -') if address else ''
    elif way == 'center':
        where = ''  # 신청은 각자 사는 곳의 주민센터에서 받는다. LH가 적은 주소는 단지 관리사무소다.
    days = None
    if way in ('net', 'both') and where:
        # 접수처는 접수 기간 가운데 며칠만 여는 곳이 많다. 운영 기간 칸에 공고일이나 전체 기간을 적어 둔 공고는 안내문의 날짜를 쓴다.
        opened, closed = lh_date(place.get('TSK_ST_DTTM')), lh_date(place.get('TSK_ED_DTTM'))
        inside = opened and closed and start and end and start <= opened <= closed <= end
        days = [opened, closed] if inside and (opened, closed) != (start, end) else onsite_dates(text, start, end)
        if days == [start, end]:
            days = None
        if days:
            way = 'both'  # 접수 기간 가운데 접수처를 여는 날을 따로 정한 공고
    out = {**({'applyWay': way} if way else {}), **({'applyPlace': where} if where else {}),
           **({'applyPlaceDates': days} if days else {})}
    guide = guide_lines('\n'.join(texts), visit=way in ('net', 'both'))
    if guide:
        out['applyGuide'] = guide
    phone = re.search(r'\d{2,4}-\d{3,4}(?:-\d{4})?', flat(place.get('SIL_OFC_TLNO')))
    if phone:
        out['applyTel'] = phone[0]
    return out


def count_of(value):
    text = str(value or '').replace(',', '').strip()
    return int(text) if text.isdigit() and int(text) > 0 else None


def won_of(value):
    """분양가(원). 같은 칸에 천 원 단위(502000)로 적힌 공고가 있어 1천만 원 미만이면 천 원 단위로 본다. '공고문 참조'는 None."""
    amount = count_of(value)
    if amount is None:
        return None
    amount = amount * 1000 if amount < 10_000_000 else amount
    return amount if 10_000_000 <= amount <= 5_000_000_000 else None


def supply_of(data):
    """공급정보 응답에서 주택형별 물량을 뽑는다. 유형마다 블록(dsList01~06)과 열 이름이 달라 열 이름으로 구분한다.
    매입임대는 주택형 대신 지역별 공급호수(LTR_SPL_RMNO)와 모집인원(QUP_CNT)을 준다."""
    rows = []
    for name in sorted(data):
        if not re.fullmatch(r'dsList\d+', name):
            continue
        for row in data[name]:
            text = lambda *keys: next((' '.join(str(row[k]).split()) for k in keys if str(row.get(k) or '').strip()), '')
            count = count_of(row.get('NOW_HSH_CNT')) or count_of(row.get('SIL_HSH_CNT')) or count_of(row.get('LTR_SPL_RMNO'))
            if not count:
                continue
            label = text('HTY_NNA', 'HTY_NM')
            number = re.fullmatch(r'0*(\d+)\.(\d+)([A-Za-z]*)', label)
            if number:  # '084.0000' -> '84', '059.9800A' -> '59.98A'
                label = number[1] + ('.' + number[2].rstrip('0') if number[2].strip('0') else '') + number[3]
            item = {'place': text('SBD_LGO_NM', 'BZDT_NM', 'DNG_HS_ADR'), 'label': label,
                    'area': text('DDO_AR', 'RSDN_DDO_AR'), 'count': count, 'recruits': count_of(row.get('QUP_CNT')),
                    'price': won_of(row.get('SIL_AMT'))}
            rows.append({k: v for k, v in item.items() if v})
    return rows


def apply_supply(item, rows):
    if not rows:
        return
    item['supply'] = rows
    item['units'] = sum(r['count'] for r in rows)
    if all(r.get('recruits') for r in rows):
        item['recruits'] = sum(r['recruits'] for r in rows)
    prices = [r['price'] for r in rows if r.get('price')]
    if item['category'] == 'lh_sale' and len(prices) == len(rows):
        item['priceMin'], item['priceMax'] = (round(p / 10000) for p in (min(prices), max(prices)))
        item['priceLabel'] = '평균 분양가'
        item['priceRange'] = f"{item['priceMin']:,}만 원 ~ {item['priceMax']:,}만 원"


def clean_name(name):
    name = re.sub(r'\[[^\]]*정정[^\]]*\]', ' ', str(name or ''))  # [정정공고] 표시는 뺀다.
    return ' '.join(name.split())


NAME_DATES = (re.compile(r'^\d{6,8}[_\-\s]+'),
              re.compile(r"""[(\[]\s*(?:입주자\s*모집\s*)?(?:공고일?)?\s*[:：]?\s*['’‘]?(?:20)?\d{2}\s*[.\-]?\s*\d{1,2}\s*[.\-]?\s*\d{1,2}\s*\.?\s*(?:공고)?\s*[)\]]"""))


def display_name(name):
    """화면에 보일 공고 이름. LH가 이름에 붙이는 공고 날짜('20261207_', '(2026.12.15.공고)', "('26.12.18)")를 뺀다."""
    text = clean_name(name)
    for pattern in NAME_DATES:
        text = pattern.sub(' ', text)
    return ' '.join(text.split()) or clean_name(name)


def with_display_name(item):
    """원래 이름은 noticeName에 남기고 name을 화면용으로 바꾼다. 원래 이름은 같은 공고를 찾을 때 쓴다."""
    original = item.get('noticeName') or item['name']
    item['name'] = display_name(original)
    if item['name'] != original:
        item['noticeName'] = original
    return item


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
    steps, opens, closes = apply_steps(detail)
    special = next((s for s in steps if s['key'] == 'special'), None)
    if steps and steps[0]['key'] == 'pre':
        # 사전청약 당첨자만 받는 기간은 새로 신청하는 사람의 접수 기간이 아니다.
        start = min(s['start'] for s in steps if s['key'] != 'pre')
    end = end or lh_date(row.get('CLSG_DT'))
    if start and end and start > end:
        start = None
    kind = str(row.get('AIS_TP_CD_NM') or '').strip() or str(row.get('UPP_AIS_TP_NM') or '').strip()
    if any(word in kind for word in SKIP_KINDS):
        return None
    if upper == '39':
        # 신혼희망타운은 '공공분양(신혼희망)'과 '행복주택(신혼희망)'(임대)이 섞여 있다.
        category = 'lh_rent' if '행복' in kind else 'lh_sale'
        kind = '신혼희망타운(' + ('행복주택' if category == 'lh_rent' else '공공분양') + ')'
    elif category == 'lh_sale' and kind in ('', '분양주택'):
        kind = '공공분양'
    detail_url = safe_url(row.get('DTL_URL')) or LH_HOME
    pdf = notice_pdf(detail)
    address = address_of(detail)
    region = region_of(row.get('CNP_CD_NM'), address)
    extra = requirements_of(detail)
    status = str(row.get('PAN_SS') or '').strip()
    return with_display_name({
        'id': 'lh' + re.sub(r'\D', '', pan) if re.sub(r'\D', '', pan) else 'lh' + pan,
        'origin': 'lh', 'lhPanId': pan, 'houseManageNo': '', 'pblancNo': '',
        'category': category, 'houseSecd': None, 'name': name,
        'region': region, 'regionGroup': region, 'regionRaw': ' '.join(str(row.get('CNP_CD_NM') or '').split()),
        'district': address, 'address': address, 'supplyType': kind or ('공공임대' if category == 'lh_rent' else '공공분양'),
        'lhStatus': status,
        'housingRequirement': '확인 필요', 'requiredDeposit': None,
        'depositNote': '청약통장·소득·자산 기준은 공고문에서 확인 필요',
        'residenceRequirement': '확인 필요', 'eligibleRegions': [], 'priorityRegions': [],
        'householderOnly': None, 'verified': False, 'eligibilityStatus': 'needs_review',
        'eligibility': {'state': 'needs_review',
                        'reason': ('LH 임대 공고는 소득·자산·무주택 기준이 공고마다 달라요. 공고문에서 직접 확인해 주세요.'
                                   if category == 'lh_rent' else 'LH 공고문에서 신청 자격을 확인해 주세요.')},
        'evidence': {}, 'lhRequirements': extra, 'extraRequirements': extra + ['신청 자격(소득·자산·무주택 등)은 LH 공고문에서 확인해야 합니다'],
        'priceLabel': '임대보증금·월임대료' if category == 'lh_rent' else '분양가',
        'priceMin': None, 'priceMax': None, 'priceRange': '공고문 확인', 'units': None, 'types': [],
        'applyStart': start, 'applyEnd': end, 'applyDates': f'{start or "미정"} ~ {end or "미정"}',
        **({'steps': steps} if steps else {}),
        **({'specialStart': special['start'], 'specialEnd': special['end']} if special else {}),
        **({'openTime': opens} if opens else {}), **({'closeTime': closes} if closes else {}),
        **apply_info(detail, category, name, start, end),
        'announceDate': lh_date(row.get('PAN_NT_ST_DT')) or lh_date(row.get('PAN_DT')),
        'winnersDate': real_winners(name, end, winners), 'contractStart': None, 'moveIn': None,
        'builder': '한국토지주택공사(LH)', 'tel': None, 'detailUrl': detail_url, 'applyUrl': '',
        'applyPath': 'LH 청약플러스', 'pdfUrl': pdf or '',
        'source': SOURCE_NAME, 'sourceUrl': SOURCE, 'sourceEndpoint': LIST_PATH, 'sources': ['LH'],
    })


def collect(client, today, log=print, cached=()):
    """유형별로 공고를 받는다. 목록을 받지 못한 유형은 scanned 값이 None이고, 그 유형의 공고는 cached에서 이어 쓴다.
    모든 유형이 실패하면 LhError."""
    start, end = today - timedelta(days=365), today
    listings, scanned, details_failed = [], {}, 0
    source_rows = {}
    previous = {x.get('lhPanId'): x for x in cached}
    seen, error = set(), None
    for upper in UPPER_TYPES:
        try:
            rows = client.notices(upper, start, end)
        except NotRegistered:
            raise
        except LhError as exc:
            scanned[upper], error = None, exc
            log(f'LH 유형 {upper} 목록을 받지 못했습니다: {exc}')
            continue
        scanned[upper] = len(rows)
        for row in rows:
            pan = str(row.get('PAN_ID') or '').strip()
            seen.add(pan)
            source_rows[pan] = row
            status = str(row.get('PAN_SS') or '').strip()
            closing = lh_date(row.get('CLSG_DT'))
            if status not in OPEN_STATES or (closing and closing < today.isoformat()):
                continue
            try:
                detail = client.detail(row)
            except LhError:
                detail = {}
                details_failed += 1
            # 상세를 못 받았으면 접수일·PDF가 빈 공고로 덮어쓰지 않고, 지난번에 받아 둔 내용을 쓴다.
            item = (previous.get(pan) if not detail else None) or normalize(row, detail, today)
            if item and not (item['applyEnd'] and item['applyEnd'] < today.isoformat()):
                listings.append(item)
    if details_failed:
        log(f'LH 상세정보 {details_failed}건을 받지 못해 이전 내용이나 목록 정보만 씁니다.')
    if error:
        if all(count is None for count in scanned.values()):
            raise error
        # 받은 유형의 목록에 있던 공고는 위에서 이미 판단했다. 나머지 이전 공고만 이어 쓴다.
        listings.extend(x for x in cached if x.get('lhPanId') not in seen)
    # 정정공고가 원래 공고와 함께 열려 있으면 이름이 같은 공고 중 최근 것만 남긴다.
    unique = {}
    for item in sorted(listings, key=lambda x: (x.get('announceDate') or '', x['id']), reverse=True):
        unique.setdefault(name_key(item.get('noticeName') or item['name']) + '|' + item['region'], item)
    add_supply(client, list(unique.values()), source_rows, previous, log)
    return sorted(unique.values(), key=lambda x: (x['applyEnd'] or '9999', x['id'])), scanned


def add_supply(client, listings, source_rows, previous, log=print):
    """주택형별 물량을 붙인다. 목록·접수일을 모두 받은 뒤 마지막에 하고, 실패해도 공고는 그대로 둔다.
    정정하면 공고 번호가 바뀌므로 같은 번호의 물량은 다시 묻지 않는다."""
    failed = 0
    for item in listings:
        if item.get('supply'):
            continue
        known = (previous.get(item['lhPanId']) or {}).get('supply')
        row = source_rows.get(item['lhPanId'])
        try:
            if known or row:
                apply_supply(item, known or supply_of(client.supply(row)))
        except LhError:
            failed += 1
    if failed:
        log(f'LH 물량 정보 {failed}건을 받지 못했습니다. 다음 실행에서 다시 받습니다.')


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


LH_SCHEDULE = ('applyStart', 'applyEnd', 'applyDates', 'specialStart', 'specialEnd', 'steps', 'openTime', 'closeTime')


def use_lh_schedule(ah, lh):
    """LH 청약플러스에서 접수하는 공고는 접수 단계·날짜·시각을 LH 공고의 것으로 바꾼다. 원래 값은 다시 합칠 때 되돌리려고 남긴다."""
    ah['applySite'] = 'lh'
    if not lh.get('steps'):
        return
    ah['applyhomeDates'] = {key: ah.get(key) for key in LH_SCHEDULE if key in ah}
    for key in LH_SCHEDULE:
        if lh.get(key):
            ah[key] = lh[key]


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
        if item.get('applySite') == 'lh':
            item['applySite'] = 'other'
        if 'applyhomeDates' in item:
            for key in LH_SCHEDULE:
                item.pop(key, None)
            item.update(item.pop('applyhomeDates'))
        out.append(item)
    return out


def merge(listings, lh_listings):
    """청약홈 공고 목록에 LH 공고를 합친다. 같은 공고면 청약홈 공고에 LH 링크만 붙인다."""
    base = strip_lh(listings)
    for lh in lh_listings:  # 예전에 받아 둔 공고에도 같은 기준을 적용한다.
        with_display_name(lh)
        lh['winnersDate'] = real_winners(lh.get('name'), lh.get('applyEnd'), lh.get('winnersDate'))
        lh['regions'] = regions_of(lh)
        if len(lh['regions']) == 1:
            lh['region'] = lh['regionGroup'] = lh['regions'][0]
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
            if ah.get('applySite'):
                use_lh_schedule(ah, lh)
    merged = base + added
    merged.sort(key=lambda x: (x.get('applyEnd') or '9999', x['id']))
    return merged, {'lhAdded': len(added), 'lhLinked': linked}


def read_json(path, default):
    path = Path(path)
    return json.loads(path.read_text(encoding='utf-8')) if path.exists() else default


def write_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + '.tmp')
    tmp.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    tmp.replace(path)


def open_only(listings, today):
    return [x for x in listings if not (x.get('applyEnd') and x['applyEnd'] < today.isoformat())]


def fetch(client, cache_path, now, log=print):
    """LH 공고를 받아 cache_path에 저장한다. 반환: (상태, 메시지). 실패하면 cache_path는 그대로다."""
    today = now.date()
    stamp = now.isoformat(timespec='seconds')
    cache = read_json(cache_path, {})
    cached = open_only(cache.get('listings', []), today)
    status, message = 'ok', ''
    try:
        if client is None:
            raise LhError('APPLYHOME_SERVICE_KEY가 없어 LH 공고를 받지 않았습니다')
        got, scanned = collect(client, today, log, cached)
        before = len(cache.get('listings', []))
        if not got and not any(scanned.values()) and before >= KEEP_IF_EMPTY:
            raise LhError('LH 공고 목록이 갑자기 비어 이전 LH 공고를 유지합니다')
        failed = [upper for upper, count in scanned.items() if count is None]
        message = f'LH 공고 {len(got)}건 수집'
        last_success = stamp
        if failed:
            status = 'partial'
            message += f' (유형 {", ".join(failed)}은 받지 못해 이전 공고 유지)'
            last_success = (cache.get('meta') or {}).get('lastSuccessAt')
        cache = {'meta': {'updatedAt': stamp, 'lastSuccessAt': last_success, 'status': status, 'message': message, 'count': len(got),
                          'scannedCounts': scanned, 'source': SOURCE_NAME, 'sourceUrl': SOURCE},
                 'listings': got}
        write_json(cache_path, cache)
    except NotRegistered as exc:
        status, message = 'not_registered', str(exc)
    except LhError as exc:
        status, message = 'error', str(exc)
    except Exception as exc:  # 알 수 없는 오류도 키·응답이 새지 않게 이름만 남긴다.
        status, message = 'error', 'LH 수집 처리 오류 (' + type(exc).__name__ + ')'
    return status, message


def apply(listings_path, cache_path, status, message, now):
    """보관해 둔 LH 공고(마감 전인 것)를 listings.json에 합치고 상태를 meta.lh에 적는다."""
    stamp = now.isoformat(timespec='seconds')
    cache = read_json(cache_path, {})
    use = open_only(cache.get('listings', []), now.date())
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


def run(client, listings_path, cache_path, now=None, log=print):
    """LH 공고를 받아 listings.json에 합친다. 반환: (상태, 메시지). 예외를 밖으로 던지지 않는다."""
    now = now or datetime.now(KST)
    status, message = fetch(client, cache_path, now, log)
    return apply(listings_path, cache_path, status, message, now)


def merge_collected(collected_path, listings_path, cache_path, now=None):
    """다른 컴퓨터에서 --collect-to로 받아 둔 결과를 합친다. 결과가 없으면 이전 LH 공고를 유지한다."""
    now = now or datetime.now(KST)
    collected = read_json(collected_path, None)
    if not collected:
        return apply(listings_path, cache_path, 'error', 'LH API에 연결하지 못해 이전 LH 공고를 유지합니다', now)
    write_json(cache_path, collected)
    meta = collected['meta']
    return apply(listings_path, cache_path, meta['status'], meta['message'], now)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--listings', type=Path, default=ROOT / 'data/listings.json')
    parser.add_argument('--cache', type=Path, default=ROOT / 'data/lh-listings.json')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--collect-to', type=Path, help='공고를 받아 이 파일에만 저장한다(합치지 않음)')
    mode.add_argument('--merge-from', type=Path, help='--collect-to로 받아 둔 파일을 합친다(API 호출 없음)')
    args = parser.parse_args()
    key = os.environ.get('APPLYHOME_SERVICE_KEY', '').strip()
    client = Client(key) if key else None
    if args.collect_to:
        if not reachable():
            print('이 컴퓨터에서는 LH API 서버에 연결되지 않습니다. 새 컴퓨터에서 다시 시도해야 합니다.')
            return 1
        work = args.collect_to.with_suffix('.work')
        write_json(work, read_json(args.cache, {}))
        status, message = fetch(client, work, datetime.now(KST))
        if status in ('ok', 'partial'):
            work.replace(args.collect_to)
    elif args.merge_from:
        status, message = merge_collected(args.merge_from, args.listings, args.cache)
    else:
        status, message = run(client, args.listings, args.cache)
    print(message or status)
    if status == 'not_registered':
        print('공공데이터포털에서 LH 분양임대공고문 조회(15058530)·상세정보 조회(15057999) 활용신청이 필요합니다.')
    # LH 쪽 실패는 청약홈 갱신·배포를 막지 않는다. 이전 LH 공고를 유지했으므로 실패 코드만 남긴다.
    return 0 if status in ('ok', 'not_registered') else 1


if __name__ == '__main__':
    sys.exit(main())

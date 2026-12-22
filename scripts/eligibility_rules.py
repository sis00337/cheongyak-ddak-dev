"""검토한 공고문과 동일한 원본일 때만 항목별 자격 근거를 연결한다."""
import copy
import hashlib
import json
import re
from datetime import date, timedelta
from pathlib import Path
from urllib.parse import parse_qs, urlparse

REGIONS = {'서울', '경기', '인천', '부산', '울산', '경남', '대구', '경북', '대전', '세종', '충북', '충남', '광주', '전북', '전남', '강원', '제주'}
# housing none_relaxed: 무주택이 원칙이지만 소형·저가주택 등을 무주택으로 보는 완화 공고.
# residence local: 시·군·구 단위 거주 제한(values는 그 시·군·구가 속한 시도, areas는 시·군·구 이름).
# deposit account: 금액·납입 횟수와 관계없이 청약통장 가입만 있으면 신청할 수 있다(국민주택 2순위 등).
AREA = re.compile(r'[가-힣]{1,10}(?:시|군|구)')
KINDS = {'housing': {'none', 'none_relaxed', 'max_one', 'not_required'}, 'residence': {'regions', 'local', 'not_required'},
         'deposit': {'minimum', 'not_required', 'standard_table', 'account'}, 'householder': {'required', 'not_required'},
         # 나이·혼인은 공고문에 있을 때만 붙는 추가 조건이다.
         'age': {'range', 'not_required'}, 'marriage': {'married', 'single', 'not_required'},
         # 신청 대상: 정해진 사람만 신청할 수 있는 공고(신혼·다자녀·장애인 전용 등). allOf의 묶음을 모두 만족해야 하고, 묶음마다 anyOf 중 하나면 된다.
         'target': {'groups', 'not_required'}}
TARGETS = ['newlywed', 'engaged', 'married', 'youngChild', 'newborn', 'minorChild', 'multiChild', 'singleParent',
           'youth', 'student', 'jobSeeker', 'worker', 'founder', 'senior', 'disabled', 'veteran', 'recipient', 'housingBenefit',
           'female', 'male', 'other']


def validate_rule(rule):
    lh_only = bool(rule.get('lhPanId')) and is_lh_pdf(rule.get('source', {}).get('url'))
    if not lh_only and not all(str(rule.get(k, '')).isdigit() for k in ('houseManageNo', 'pblancNo')):
        raise ValueError('검토 공고 식별자 오류')  # LH에서만 받은 공고는 청약홈 번호 대신 LH 공고 ID를 쓴다.
    source = rule['source']
    url = urlparse(source['url'])
    query = parse_qs(url.query)
    if is_lh_pdf(source['url']):
        pass  # 청약홈에 공고문이 없는 LH 공공분양은 LH 청약플러스 첨부파일을 원문으로 쓴다.
    elif (url.scheme != 'https' or url.hostname != 'static.applyhome.co.kr' or url.port or
            url.username or url.fragment or url.path != '/ai/aia/getAtchmnfl.do' or
            query.get('houseManageNo') != [rule['houseManageNo']] or query.get('pblancNo') != [rule['pblancNo']]):
        raise ValueError('검토 공고와 원문 URL 불일치')
    if not re.fullmatch(r'[a-f0-9]{64}', source['sha256']):
        raise ValueError('원문 해시 오류')
    date.fromisoformat(rule['announceDate'])
    reviewed = date.fromisoformat(rule['reviewedAt'])
    until = date.fromisoformat(rule['validUntil'])
    if not reviewed <= until <= reviewed + timedelta(days=31):
        raise ValueError('검토 유효기간 오류')
    if not isinstance(rule['checks'], dict) or not rule['checks']:
        raise ValueError('검토 항목 누락')
    for key, check in rule['checks'].items():
        if key not in KINDS or check.get('kind') not in KINDS[key]:
            raise ValueError('지원하지 않는 검토 조건')
        if check['kind'] == 'not_required' and check.get('basis') in ('absent', 'law'):
            # 공고문에 제한이 없거나(absent) 법령상 요구되지 않는(law) 조건은 인용 문장이 없다.
            if check.get('quote') or check.get('page'):
                raise ValueError('근거 종류 오류')
        elif type(check.get('page')) is not int or check['page'] < 1 or not check.get('quote', '').strip():
            raise ValueError('페이지·근거 누락')
        if key == 'residence' and check['kind'] == 'regions' and (not check.get('values') or not set(check['values']) <= REGIONS):
            raise ValueError('거주 시도 오류')
        if key == 'residence' and check['kind'] == 'local' and (
                not check.get('values') or not set(check['values']) <= REGIONS or not check.get('areas')
                or not all(isinstance(a, str) and AREA.fullmatch(a) for a in check['areas'])):
            raise ValueError('거주 시·군·구 오류')
        if check['kind'] == 'minimum' and (type(check.get('amountWon')) is not int or check['amountWon'] <= 0):
            raise ValueError('예치금 단위·금액 오류')
        if check['kind'] == 'groups':
            clauses = check.get('allOf')
            if not isinstance(clauses, list) or not clauses or not all(
                    isinstance(c, dict) and c.get('anyOf') and set(c['anyOf']) <= set(TARGETS)
                    and type(c.get('page')) is int and c['page'] >= 1 and str(c.get('quote') or '').strip() for c in clauses):
                raise ValueError('신청 대상 오류')
        if check['kind'] == 'range':
            low, high = check.get('minAge'), check.get('maxAge')
            if (type(low) is not int or type(high) is not int or not 0 <= low <= 100 or not 0 <= high <= 120
                    or (low == 0 and high == 0) or (high and high < low)):
                raise ValueError('나이 기준 오류')
    if not isinstance(rule['manualChecks'], list) or not rule['manualChecks']:
        raise ValueError('추가 확인 사항 누락')
    for item in rule['manualChecks']:
        if not item.get('label') or not item.get('note') or type(item.get('page')) is not int or item['page'] < 1:
            raise ValueError('추가 확인 사항의 근거 누락')


LH_PDF = re.compile(r'https://apply\.lh\.or\.kr/lhapply/lhFile\.do\?fileid=\d{1,20}')


def is_lh_pdf(url):
    return bool(LH_PDF.fullmatch(str(url or '')))


def load_rules(path):
    document = json.loads(Path(path).read_text(encoding='utf-8'))
    if document.get('schemaVersion') != 1:
        raise ValueError('지원하지 않는 검토 형식')
    rules = {}
    for rule in document['reviews']:
        validate_rule(rule)
        key = (rule['houseManageNo'], rule['pblancNo'])
        if key in rules:
            raise ValueError('중복 검토 공고')
        rules[key] = rule
    return rules


def apply_reviews(listings, rules, fetch_digest, now):
    counts = {'reviewed': 0, 'needsReview': 0}
    today = now.date().isoformat()
    for listing in listings:
        reset_listing(listing)
        rule = rules.get((listing['houseManageNo'], listing['pblancNo']))
        reason = None
        if rule:
            if rule['announceDate'] != listing.get('announceDate'):
                reason = '공고일이 변경되어 자격 근거를 다시 확인해야 합니다.'
            elif not rule['reviewedAt'] <= today <= rule['validUntil']:
                reason = '자격 근거의 검토 유효기간이 지나 다시 확인해야 합니다.'
            else:
                try:
                    digest = fetch_digest(rule['source']['url'])
                    if digest != rule['source']['sha256']:
                        reason = '공고문 원본이 변경되어 자격 근거를 다시 확인해야 합니다.'
                except Exception:
                    reason = '현재 공고문 원본을 대조하지 못해 자격 판정을 보류합니다.'
            if not reason:
                attach_review(listing, rule, digest, now)
        if reason:
            listing['eligibility']['reason'] = reason
        counts['reviewed' if listing['verified'] else 'needsReview'] += 1
    return counts


def reset_listing(listing):
    """자격 관련 표시값을 '확인 필요' 상태로 되돌린다."""
    listing.update(housingRequirement='확인 필요', requiredDeposit=None,
                   depositNote='공고문에서 예치금·납입 요건 확인 필요',
                   residenceRequirement='확인 필요', eligibleRegions=[], priorityRegions=[],
                   householderOnly=None, evidence={}, extraRequirements=['신청 자격은 공고문에서 확인해야 합니다'])
    listing['verified'] = False
    listing['eligibilityStatus'] = 'needs_review'
    listing['eligibility'] = {'state': 'needs_review', 'reason': '공고문 항목별 검토 전입니다.'}


def attach_review(listing, rule, digest, now, state='reviewed', extra=None):
    """검증을 통과한 검토 결과(사람 검토 또는 자동 분석)를 공고에 붙인다."""
    listing['verified'] = True  # 원문 일치 여부. 최종 신청 가능 판정을 뜻하지 않는다.
    listing['eligibilityStatus'] = 'partial_review' if state == 'reviewed' else 'auto_review'
    listing['pdfUrl'] = rule['source']['url']
    listing['eligibility'] = dict({
        'state': state, 'checkedAt': now.isoformat(timespec='seconds'),
        'reviewedAt': rule['reviewedAt'], 'validUntil': rule['validUntil'],
        'sourceUrl': rule['source']['url'], 'sourceSha256': digest,
        'checks': copy.deepcopy(rule['checks']), 'manualChecks': copy.deepcopy(rule['manualChecks']),
    }, **(extra or {}))
    checks = rule['checks']
    housing = checks.get('housing', {}).get('kind')
    listing['housingRequirement'] = {'none': '무주택 전용', 'none_relaxed': '무주택(완화 기준)', 'max_one': '1주택 가능', 'not_required': '무관'}.get(housing, '확인 필요')
    residence = checks.get('residence', {}).get('values', [])
    listing['eligibleRegions'] = list(residence)
    listing['residenceRequirement'] = ('거주지 무관' if checks.get('residence', {}).get('kind') == 'not_required'
                                      else '·'.join(checks['residence'].get('areas', [])) + ' 거주'
                                      if checks.get('residence', {}).get('kind') == 'local' else '전국' if len(residence) == 17 else '·'.join(residence) or '확인 필요')
    deposit = checks.get('deposit', {})
    kind = deposit.get('kind')
    listing['requiredDeposit'] = 0 if kind == 'not_required' else (deposit['amountWon'] / 10000 if kind == 'minimum' else None)
    listing['depositNote'] = {
        'not_required': '청약통장 불필요' + (' (법령 기준)' if deposit.get('basis') == 'law' else ' (공고문 기준)'),
        'minimum': '공고문에서 확인한 기준. 추가 조건은 원문 확인',
        'standard_table': '지역·면적별 예치금 기준 적용 (거주지와 가장 작은 주택형으로 계산)',
        'account': '청약통장 가입 필요 (금액 무관). 순위는 가입 기간·납입 횟수로 정해져 공고문 확인',
    }.get(kind, '공고문에서 예치금·납입 요건 확인 필요')
    head = checks.get('householder', {}).get('kind')
    listing['householderOnly'] = True if head == 'required' else False if head == 'not_required' else None
    listing['extraRequirements'] = [item['label'] + ': ' + item['note'] for item in rule['manualChecks']]


def pdf_bytes(url, opener):
    with opener(url, timeout=25) as response:
        final = urlparse(response.geturl())
        if final.scheme != 'https' or final.hostname not in ('static.applyhome.co.kr', 'apply.lh.or.kr'):
            raise ValueError('허용하지 않는 공고문 리디렉션')
        body = response.read(10 * 1024 * 1024 + 1)
    if not body.startswith(b'%PDF-') or len(body) > 10 * 1024 * 1024:
        raise ValueError('공고문 PDF 형식·크기 오류')
    return body


def pdf_digest(url, opener):
    return hashlib.sha256(pdf_bytes(url, opener)).hexdigest()

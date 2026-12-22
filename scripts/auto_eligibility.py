"""공고문 PDF를 Claude로 자동 분석해 조건별 자격 근거를 붙인다.

수집(sync_applyhome.py)이 끝난 data/listings.json을 읽어 사람이 검토하지 않은 공고에만 적용한다.
- 공고문 PDF는 청약홈 상세 페이지의 '모집공고문 보기' 링크에서 찾는다.
- 같은 PDF(SHA-256)는 한 번만 분석하고 data/auto-eligibility.json에 저장해 재사용한다.
- Claude가 돌려준 근거 문장은 PDF에서 추출한 해당 쪽 텍스트에 실제로 있어야만 쓴다.
  원문에서 찾지 못한 조건은 버리고 '확인 필요'로 남긴다.
- 분석은 두 가지 방법 중 하나로 한다.
  ANTHROPIC_API_KEY가 있으면 Anthropic API(SDK)를, 없고 CLAUDE_CODE_OAUTH_TOKEN이 있으면
  Claude 구독으로 로그인한 Claude Code CLI(`claude -p`)를 쓴다.
  둘 다 없으면 새 분석은 하지 않고, 저장된 분석 중 PDF가 그대로인 것만 다시 붙인다.
- 공고 하나의 실패가 다른 공고나 공고 데이터 갱신을 막지 않는다.
"""
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlparse
from urllib.request import Request, urlopen

try:
    from scripts.eligibility_rules import AREA, KINDS, REGIONS, TARGETS, attach_review, is_lh_pdf, pdf_bytes, validate_rule
except ImportError:
    from eligibility_rules import AREA, KINDS, REGIONS, TARGETS, attach_review, is_lh_pdf, pdf_bytes, validate_rule

ROOT = Path(__file__).resolve().parents[1]
KST = timezone(timedelta(hours=9))
MODEL = 'claude-opus-5-5'
PROMPT_VERSION = 7
MAX_CHARS = 90000
CORE = {'housing', 'residence', 'deposit', 'householder'}
MAX_NEW_PER_RUN = 15
MAX_NEW_LH_PER_RUN = 60  # LH 청약플러스 공고(주로 임대)는 따로 센다.
ANALYSIS_LIMIT = timedelta(minutes=75)  # 워크플로 제한(120분) 안에 끝나도록, 이 시간이 지나면 새 분석을 시작하지 않는다.
REGION_LIST = ['서울', '경기', '인천', '부산', '울산', '경남', '대구', '경북', '대전', '세종',
               '충북', '충남', '광주', '전북', '전남', '강원', '제주']
KEYWORDS = ('신청자격', '청약자격', '신청 자격', '공급대상', '신청대상', '무주택', '세대주', '세대원',
            '거주', '예치', '청약통장', '1순위', '2순위', '해당지역', '기타지역', '주택소유', '유주택')
PDF_LINK = re.compile(r'https://static\.applyhome\.co\.kr/ai/aia/getAtchmnfl\.do\?[^"\'<>\s]+')

SYSTEM = """당신은 한국 아파트·오피스텔 청약 입주자모집공고문을 읽고 신청 자격을 구조화하는 분석가입니다.
결과는 청약 준비자가 공고문을 직접 읽지 않고도 자기 조건과 비교하는 데 쓰입니다.
틀린 '부합' 판정은 사용자에게 실제 피해를 주므로, 공고문 문장으로 확실히 뒷받침되는 조건만 채우세요. 추측하지 마세요.

공고문에 적혀 있지 않은 제한은 없는 것입니다:
- 공고문은 신청 자격을 빠짐없이 적어야 하는 문서입니다. 기준이 되는 공급의 신청자격(1순위 자격 등)을 설명한 부분을 읽었는데
  어떤 조건(주택 소유·세대주·나이·혼인·거주지역·청약통장)이 요건으로 나오지 않으면, 그 조건은 kind를 "not_required"로 두세요.
  공고문 어디에도 그 제한이 없다는 뜻이므로 basis를 "absent"로, quote는 빈 문자열, page는 0으로 둡니다.
- 제한이 없다는 문장(예: "세대주 및 무주택 여부와 관계없이", "비투기과열지구 및 비청약과열지역")이 있으면 basis "quote"로 그 문장을 옮기세요.
- 민영주택 일반공급 1순위의 세대주·주택 소유 제한은 투기과열지구·청약과열지역(규제지역)에서만 적용됩니다(주택공급에 관한 규칙).
  공고문이 규제지역이라고 밝히지 않았고 1순위 자격에 세대주·무주택(1주택) 요건이 없으면 housing과 householder는 "not_required"입니다.
  반대로 공고문이 규제지역이라고 밝히면 그에 맞는 요건(세대주 "required", 무주택 "none" 또는 1주택 "max_one")을 근거 문장과 함께 넣으세요.
- 국민주택(공공분양)은 법령상 무주택세대구성원만 신청할 수 있으므로, 공고문 문장이 있으면 그 문장으로 housing "none"을 채우세요.
- "unknown"은 정말 판단할 수 없을 때만 씁니다: 신청자격 부분이 텍스트에 없거나(추출 실패·누락), 공고문 표현이 모호해 두 가지로 읽히거나,
  공급 유형마다 달라 기준 공급을 정할 수 없을 때. 이때 summary에 왜 판단할 수 없는지 짧게 적으세요.

판정 기준:
- 순위가 있는 일반공급(APT)은 '일반공급 1순위' 신청 자격을 기준으로 합니다. 특별공급은 제외합니다.
- 무순위·잔여세대·임의공급·오피스텔·민간임대는 그 공고의 신청 자격 하나를 기준으로 합니다.
- housing: 무주택세대구성원만 가능하면 "none", 1주택까지 가능하면 "max_one", 주택 소유와 무관하면 "not_required".
  무주택이 원칙이지만 이 공고에 한해 소형·저가주택 보유나 다른 지역 주택 보유를 무주택으로 보는 등 완화하면 "none_relaxed"(완화 내용은 manualChecks).
- residence: 신청할 수 있는 거주 시도 전체를 values에 넣고 kind는 "regions". 국내 거주자 누구나 가능하면 17개 시도를 모두 넣습니다.
  신청 자체를 시·군·구 단위로 제한하면(예: '전주시에 거주하는 사람', '증평군 거주자', '강동·강서구 중 신청 자치구 거주') kind는 "local"로 두고,
  areas에 신청할 수 있는 시·군·구 이름을 공고문 표기대로 모두(예: "전주시", "증평군", "강동구"; 연접지역 포함 허용이면 그 시·군도),
  values에 그 시·군·구가 속한 시도를 넣습니다. quote는 시·군·구 이름이 들어간 거주 요건 문장이어야 합니다. "local"이 아니면 areas는 빈 배열입니다.
  우선공급 지역만이 아니라 신청이 허용되는 지역(해당지역 + 기타지역) 전체입니다.
  신청자격 문장이 자격 요건을 모두 나열하는데 거주지역 요건이 없으면(민간임대 일반공급 등) kind를 "not_required"로 두고
  그 신청자격 문장을 quote로 쓰세요. 지역 우선순위만 있고 신청 자체는 막지 않는 경우도 "not_required"이며, 우선순위는 manualChecks에 적습니다.
- deposit: 청약통장이 필요 없으면 "not_required". 금액 하나가 모두에게 적용되면 "minimum"과 amountWon(원 단위).
  민영주택처럼 '거주지역별·전용면적별 예치금액' 기준을 적용하면 "standard_table".
  국민주택(공공분양)처럼 1순위는 가입 기간·납입 횟수로 정하고 2순위는 청약통장 가입만 하면 되는 경우, 또는 금액·횟수 없이 가입만 요구하면 "account"로 두고
  가입을 요구하는 문장(예: '입주자저축에 가입한 분', '2순위: 입주자저축에 가입한 분')을 quote로, 1순위 납입 조건은 manualChecks에 적습니다.
  청약통장이 신청 요건이 아니고 같은 순위 경쟁 때 가점·순위 산정에만 쓰이면 "not_required"입니다.
  amountWon은 "minimum"일 때만 의미가 있고, 그 밖에는 0을 넣으세요.
- householder: 세대주만 신청 가능하면 "required", 세대원도 가능하면 "not_required".
- age: 신청자의 만 나이 기준. 하한·상한이 있으면 "range"와 minAge·maxAge(없는 쪽은 0). 예: 만19세 이상 → minAge 19, maxAge 0.
  청년(만19~39세)처럼 상한이 있으면 maxAge 39. 나이 기준이 없으면 "not_required". 그 밖에는 0, 0.
- marriage: 혼인한 사람만 가능하면(신혼부부 전용 등) "married", 미혼만 가능하면 "single", 혼인 여부와 무관하면 "not_required".
  공고가 공급 유형(청년·신혼부부·일반 등)별로 나뉘면 일반공급 기준이고, 일반공급이 없으면 공고의 대표 공급 유형 기준입니다.
- quote: 판단 근거가 된 공고문 문장을 한 글자도 바꾸지 말고 그대로 짧게(15~80자) 옮기세요. 요약하거나 고치면 검증에서 탈락합니다.
- 표는 각 쪽 끝 [표] 아래에 "행 제목 | 열 제목: 값" 꼴로 다시 적혀 있습니다. 표가 근거라면 그 줄에서 해당 칸("세대주 요건 | 생애최초: 필요" 등)을 그대로 옮기고, 열 제목을 보고 어느 공급 유형에 해당하는지 판단하세요. 1순위 일반공급에 해당하는 칸이 아니면 그 조건의 근거로 쓰지 마세요.
- quote는 반드시 조건을 직접 말하는 문장이어야 합니다. 열 제목 없이 뭉개진 표 조각("세대주 요건 - - 필요 -")이나 다른 조건을 설명하는 문장은 근거가 아니니, 그런 것밖에 없으면 kind를 "unknown"으로 두세요.
- page: quote가 있는 쪽 번호. 텍스트의 [p.N] 표시를 따릅니다.
- kind가 "unknown"이면 page는 0, quote는 빈 문자열로 둡니다. basis는 근거 문장이 있으면 "quote", 공고문에 제한이 없어 "not_required"로 둔 경우에만 "absent"입니다.
- manualChecks: 위 조건 외에 신청 전에 꼭 확인해야 할 제한(재당첨 제한, 소득·자산 기준, 거주기간, 나이, 해외 체류, 중복 청약 제한 등)을
  공고문에 있는 것만 1~5개, 각각 한 문장으로. page는 근거가 있는 쪽.
- summary: 이 공고의 신청 자격을 사용자에게 한두 문장으로 설명. 확정할 수 없는 부분은 그렇다고 쓰세요.

- target은 LH 공공임대 공고에서만 채웁니다. 그 밖의 공고(청약홈 분양·무순위·민간임대, LH 분양·일반매각)는 "not_required"(basis "absent")입니다.

특별공급(specialSupply):
일반공급과 별도로, 공고문에 나온 특별공급 유형마다 공급 여부와 주요 요건을 적습니다. 유형 키는 다음과 같습니다.
multiChild 다자녀가구, newlywed 신혼부부(예비신혼부부·한부모가족 포함), firstLife 생애최초, oldParent 노부모부양,
newborn 신생아(신생아 우선공급 포함), youth 청년, institution 기관추천(장애인·국가유공자·중소기업 근로자 등), relocated 이전기관 종사자.
- offered: 공고문이 그 유형의 특별공급 세대를 공급하면 "yes", 특별공급이 없거나 그 유형이 없으면 "no", 판단할 수 없으면 "unknown".
  "yes"는 공급 세대수 표나 문장을 quote로 옮기세요(표라면 "행 제목 | 열 제목: 값" 줄 그대로). basis "quote".
  공고에 특별공급 자체가 없거나(무순위·잔여세대·오피스텔 등) 특별공급 유형 목록에 그 유형이 빠져 있으면 "no", basis "absent", quote "", page 0.
- housing: 그 유형의 주택 소유 요건. 무주택세대구성원만이면 "none", 주택 소유와 무관하면 "not_required", 공고문에서 못 찾으면 "unknown".
- householder: 세대주만 신청 가능하면 "required"(노부모부양 등), 세대원도 가능하면 "not_required", 공고문에서 못 찾으면 "unknown".
- requirements: 그 유형에 공고문이 정한 주요 요건 0~4개. 소득 기준(도시근로자 월평균소득 몇 % 이하, 맞벌이 기준 포함), 자산 기준(부동산·자동차 금액),
  혼인 기간, 자녀 수, 나이, 부양 기간, 청약통장 가입·납입, 소득세 납부 기간 등. label은 정해진 값 중 하나,
  note는 사용자가 알아듣기 쉬운 한 문장(숫자는 공고문 그대로), quote는 그 요건을 말하는 공고문 문장을 한 글자도 바꾸지 않고 15~80자, page는 그 쪽.
  공고문 근거 문장이 없는 요건은 넣지 마세요.

LH 공공임대 공고(공고 종류가 '공공임대'로 적힌 문서: 행복주택·국민임대·영구임대·공공임대·통합공공임대·매입임대·전세임대 등):
- 기준은 그 공고로 신청할 수 있는 사람 전체입니다. 순위(1·2·3순위)나 계층(청년·신혼부부·고령자 등)이 나뉘면 공통 신청자격(모든 순위에 공통인 조건)을 기준으로 하고,
  공통 자격이 따로 없으면 신청 가능한 범위가 가장 넓은 일반(최하위) 순위를 기준으로 합니다. 순위별 차이는 manualChecks에 적습니다.
- housing: '무주택세대구성원'·'무주택자'이면 "none". 임대는 세대주 요건이 거의 없으니 공고문이 세대주만 신청 가능하다고 하지 않으면 householder는 "not_required"(basis "absent").
- residence: 신청 자체를 특정 시도 거주자로 제한하면 그 시도들. 시·군·구 단위로만 신청할 수 있으면(예: '○○시 거주자만 신청') "local"과 areas·values를 채우고
  manualChecks에 '거주지역' 요건을 적으세요. 해당 지역 거주자 우선 등 우선순위만 있으면 "not_required".
- housing: 입주자격완화 공고처럼 소형·저가주택이나 연접지역 밖 주택 보유를 무주택으로 보면 "none_relaxed".
- deposit: 청약통장 요건이 없으면 "not_required". 청약통장이 신청 요건이 아니고 순위·가점(납입 횟수별 점수)에만 쓰이면 역시 "not_required"입니다
  (공고문에 '청약통장은 신청 요건이 아니며' 같은 문장이 있으면 basis "quote"로 그 문장을, 없으면 "absent").
  가입만 하면 신청할 수 있으면(최하위 순위는 가입만, 입주 전까지 가입 증명 등) "account". 순위별 납입 조건은 manualChecks에 적습니다.

LH 일반매각·선착순 계약 공고(임대 기간이 끝난 주택을 파는 공고):
- 주택 소유·거주지역·청약통장·나이 같은 제한을 '불문'한다고 적혀 있으면 각각 "not_required"(basis "quote", 그 문장)입니다.
  '부산광역시 거주, 만 19세 이상 무주택세대구성원'처럼 제한이 있으면 그대로 넣습니다.
- age·marriage: 고령자(만65세 이상), 청년(만19~39세), 미혼 청년, 신혼부부·예비신혼부부 전용 같은 제한이 공통 자격이면 그대로 넣습니다.
  신혼부부 전용 공고는 예비신혼부부도 신청할 수 있으면 marriage를 "not_required"로 두고 manualChecks에 혼인 요건을 적습니다.
- target(신청 대상): 정해진 사람만 신청할 수 있는지 봅니다. 위의 housing·age·marriage와 별도로 반드시 채우세요.
  신혼부부·다자녀·장애인·수급자·고령자·대학생·여성 전용처럼 대상이 정해져 있으면 kind "groups"로 두고 allOf에 묶음을 넣습니다.
  묶음 하나의 anyOf에는 그중 하나만 해당해도 되는 대상을 모두 넣고, 동시에 갖춰야 하는 요건은 묶음을 나눕니다.
  예: 신혼희망타운 주거약자용 → [{anyOf: [newlywed, engaged, singleParent]}, {anyOf: [senior, disabled, veteran]}],
  여성전용 청년주택 → [{anyOf: [youth, student]}, {anyOf: [female]}], 행복주택 → 그 공고가 모집하는 계층 모두를 한 묶음에.
  순위가 나뉘면 모든 순위를 합친 범위(어느 순위로든 신청할 수 있는 사람)를 넣습니다. 1순위만 모집하는 공고는 1순위 대상만 넣습니다.
  소득·자산 기준만 맞으면 누구나 신청할 수 있으면(국민임대 일반공급 등) "not_required"(basis "absent", allOf 빈 배열)입니다.
  소득이 낮은 것 자체가 유일한 길인 순위(예: '월평균소득 50% 이하')가 있으면 대상 제한이 아니라 소득 기준이므로 "not_required"입니다.
  대상 값: newlywed 혼인 7년(완화 시 10년) 이내 부부, engaged 예비신혼부부, married 혼인 기간과 무관한 부부, youngChild 6세(완화 9세) 이하 자녀가 있는 가구,
  newborn 2년 이내 출산·신생아 가구, minorChild 미성년 자녀가 있는 가구, multiChild 미성년 자녀 2명 이상, singleParent 한부모가족,
  youth 만 19~39세 미혼 청년, student 대학생, jobSeeker 취업준비생, worker 사회초년생·산업단지·중소기업 등 근로자, founder (예비)창업인,
  senior 만 65세 이상, disabled 장애인, veteran 국가유공자, recipient 생계·의료급여 수급자나 차상위계층, housingBenefit 주거급여 수급자,
  female 여성, male 남성, other 그 밖의 대상. 각 묶음의 quote는 그 대상을 말하는 공고문 문장 그대로, page는 그 쪽입니다.
- 소득·자산·자동차 기준은 반드시 manualChecks에 숫자 그대로 넣으세요(예: '도시근로자 가구원수별 월평균소득 70% 이하', '총자산 3억 4,500만 원 이하').
- 임대 공고에는 분양 특별공급이 없으므로 specialSupply는 모두 offered "no", basis "absent"로 둡니다."""


def _check_schema(kinds, with_values=False, with_amount=False, with_age=False, with_areas=False):
    props = {'kind': {'type': 'string', 'enum': kinds}, 'basis': {'type': 'string', 'enum': ['quote', 'absent']},
             'page': {'type': 'integer'}, 'quote': {'type': 'string'}}
    if with_age:
        props['minAge'] = {'type': 'integer'}
        props['maxAge'] = {'type': 'integer'}
    if with_values:
        props['values'] = {'type': 'array', 'items': {'type': 'string', 'enum': REGION_LIST}}
    if with_amount:
        props['amountWon'] = {'type': 'integer'}
    if with_areas:
        props['areas'] = {'type': 'array', 'items': {'type': 'string'}}
    return {'type': 'object', 'properties': props, 'required': list(props), 'additionalProperties': False}


def _target_schema():
    schema = _check_schema(['groups', 'not_required', 'unknown'])
    clause = {'anyOf': {'type': 'array', 'items': {'type': 'string', 'enum': TARGETS}},
              'page': {'type': 'integer'}, 'quote': {'type': 'string'}}
    schema['properties']['allOf'] = {'type': 'array', 'items': {
        'type': 'object', 'properties': clause, 'required': list(clause), 'additionalProperties': False}}
    schema['required'] = list(schema['properties'])
    return schema


SPECIAL_KEYS = ['multiChild', 'newlywed', 'firstLife', 'oldParent', 'newborn', 'youth', 'institution', 'relocated']
REQUIREMENT_LABELS = ['소득', '자산', '혼인', '자녀', '나이', '세대주', '부양', '청약통장', '소득세', '거주', '기타']


def _special_schema():
    def obj(props):
        return {'type': 'object', 'properties': props, 'required': list(props), 'additionalProperties': False}
    requirement = obj({'label': {'type': 'string', 'enum': REQUIREMENT_LABELS}, 'note': {'type': 'string'},
                       'page': {'type': 'integer'}, 'quote': {'type': 'string'}})
    one = obj({
        'offered': {'type': 'string', 'enum': ['yes', 'no', 'unknown']},
        'basis': {'type': 'string', 'enum': ['quote', 'absent']},
        'page': {'type': 'integer'}, 'quote': {'type': 'string'},
        'housing': {'type': 'string', 'enum': ['none', 'not_required', 'unknown']},
        'householder': {'type': 'string', 'enum': ['required', 'not_required', 'unknown']},
        'requirements': {'type': 'array', 'items': requirement},
    })
    return obj({k: one for k in SPECIAL_KEYS})


SCHEMA = {
    'type': 'object',
    'properties': {
        'checks': {
            'type': 'object',
            'properties': {
                'housing': _check_schema(['none', 'none_relaxed', 'max_one', 'not_required', 'unknown']),
                'residence': _check_schema(['regions', 'local', 'not_required', 'unknown'], with_values=True, with_areas=True),
                'deposit': _check_schema(['minimum', 'not_required', 'standard_table', 'account', 'unknown'], with_amount=True),
                'householder': _check_schema(['required', 'not_required', 'unknown']),
                'age': _check_schema(['range', 'not_required', 'unknown'], with_age=True),
                'marriage': _check_schema(['married', 'single', 'not_required', 'unknown']),
                'target': _target_schema(),
            },
            'required': ['housing', 'residence', 'deposit', 'householder', 'age', 'marriage', 'target'],
            'additionalProperties': False,
        },
        'manualChecks': {
            'type': 'array',
            'items': {
                'type': 'object',
                'properties': {'label': {'type': 'string'}, 'note': {'type': 'string'}, 'page': {'type': 'integer'}},
                'required': ['label', 'note', 'page'], 'additionalProperties': False,
            },
        },
        'summary': {'type': 'string'},
        'specialSupply': _special_schema(),
    },
    'required': ['checks', 'manualChecks', 'summary', 'specialSupply'],
    'additionalProperties': False,
}


def normalize_text(text):
    """줄바꿈·공백·가운뎃점·괄호 차이를 무시하고 비교한다."""
    return re.sub(r'[\s·ㆍ·‧\-–—()\[\]「」『』"\'“”‘’.,:;※]', '', text or '')


def find_pdf_url(detail_html, house_no, pblanc_no):
    for match in PDF_LINK.finditer(detail_html or ''):
        url = match.group(0).replace('&amp;', '&')
        query = parse_qs(urlparse(url).query)
        if query.get('houseManageNo') == [house_no] and query.get('pblancNo') == [pblanc_no]:
            return url
    return None


def clean_cell(cell):
    return ' '.join(str(cell or '').split()) or '-'


def format_table(rows):
    """표를 '행 제목 | 열 제목: 값' 꼴로 펴서, 어느 칸이 어느 유형인지 글로도 남게 한다."""
    rows = [[clean_cell(c) for c in row] for row in rows if row and any(c for c in row)]
    if len(rows) < 2 or max(len(r) for r in rows) < 2:
        return ''
    header = rows[0]
    lines = []
    for row in rows[1:]:
        pairs = [f'{header[i] if i < len(header) else i + 1}: {cell}' for i, cell in enumerate(row[1:], start=1)]
        lines.append(f'{row[0]} | ' + ', '.join(pairs))
    return '\n'.join(lines)


def page_tables(body):
    """pdfplumber로 쪽마다 표를 뽑는다. 실패하면 빈 목록."""
    try:
        import pdfplumber
        with pdfplumber.open(io.BytesIO(body)) as pdf:
            return ['\n\n'.join(t for t in (format_table(rows) for rows in page.extract_tables()) if t)
                    for page in pdf.pages]
    except Exception:
        return []


def extract_pages(body):
    from pypdf import PdfReader
    reader = PdfReader(io.BytesIO(body))
    pages = [(page.extract_text() or '') for page in reader.pages]
    tables = page_tables(body)
    if len(tables) == len(pages):
        pages = [text + ('\n\n[표]\n' + table if table else '') for text, table in zip(pages, tables)]
    return pages


def select_pages(pages, limit=MAX_CHARS):
    """자격 관련 쪽을 우선해 원래 순서대로 고른다. 앞 3쪽(개요)은 항상 넣는다."""
    total = sum(len(p) for p in pages)
    if total <= limit:
        return list(range(len(pages)))
    scored = sorted(range(len(pages)), key=lambda i: (-sum(pages[i].count(k) for k in KEYWORDS), i))
    chosen, size = set(range(min(3, len(pages)))), sum(len(pages[i]) for i in range(min(3, len(pages))))
    for i in scored:
        if i in chosen:
            continue
        if size + len(pages[i]) > limit:
            continue
        chosen.add(i)
        size += len(pages[i])
    return sorted(chosen)


def build_document(listing, pages):
    kind = 'LH 청약플러스 ' + ('공공임대' if listing.get('category') == 'lh_rent' else '공공분양') if listing.get('origin') == 'lh' else '청약홈 분양'
    head = (f"공고명: {listing.get('name')}\n공고 종류: {kind}\n공급유형: {listing.get('supplyType')}\n지역: {listing.get('region')}\n"
            f"공고일: {listing.get('announceDate')}\n\n아래는 공고문 PDF에서 추출한 텍스트입니다 (자격 관련 쪽 위주).\n")
    body = '\n\n'.join(f'[p.{i + 1}]\n{pages[i]}' for i in select_pages(pages))
    return head + body


def ask_claude(client, listing, pages):
    """Claude에게 구조화된 분석을 요청한다. 거절·잘림이면 None."""
    if isinstance(client, CliClient):
        return client.analyze(build_document(listing, pages))
    response = client.beta.messages.create(
        model=MODEL,
        max_tokens=16000,
        system=SYSTEM,
        output_config={'effort': 'medium', 'format': {'type': 'json_schema', 'schema': SCHEMA}},
        betas=['server-side-fallback-2026-07-01'],
        fallbacks='default',
        messages=[{'role': 'user', 'content': build_document(listing, pages)}],
    )
    if response.stop_reason != 'end_turn':
        return None
    text = next((b.text for b in response.content if b.type == 'text'), '')
    return json.loads(text)


class CliClient:
    """Claude 구독 토큰으로 Claude Code CLI를 비대화형으로 실행한다. 도구는 모두 끈다."""
    model = 'opus'

    def __init__(self, binary='claude', runner=subprocess.run, system=SYSTEM, schema=SCHEMA, model=None):
        self.binary, self.runner, self.system, self.schema = binary, runner, system, schema
        self.model = model or self.model

    def analyze(self, document):
        env = dict(os.environ)
        env.pop('ANTHROPIC_API_KEY', None)  # 비어 있는 키가 구독 토큰보다 우선하지 않게 한다.
        cmd = [self.binary, '-p', '표준 입력의 공고문 텍스트를 지침대로 분석해 스키마에 맞춰 답하세요.',
               '--model', self.model, '--tools', '', '--max-turns', '3',
               '--system-prompt', self.system, '--output-format', 'json', '--json-schema', json.dumps(self.schema, ensure_ascii=False)]
        done = self.runner(cmd, input=document, capture_output=True, text=True, timeout=900, env=env)
        if done.returncode != 0:
            return None
        result = json.loads(done.stdout or '{}')
        if result.get('is_error'):
            return None
        output = result.get('structured_output')
        return output if isinstance(output, dict) else None


def is_absent(check):
    return check.get('kind') == 'not_required' and check.get('basis') in ('absent', 'law')


# 법령으로 정해진 기본 요건. 공고문 분석이 비어 있을 때만 채운다.
# 오피스텔·도시형생활주택·민간임대(houseSecd 02)는 주택공급에 관한 규칙의 청약통장 요건을 적용받지 않는다.
LAW_DEFAULTS = {'02': {'deposit': 'not_required'}}


def apply_law_defaults(listing, checks):
    for key, kind in LAW_DEFAULTS.get(listing.get('houseSecd'), {}).items():
        checks.setdefault(key, {'kind': kind, 'basis': 'law', 'page': 0, 'quote': ''})


def is_sentence(quote):
    """표 칸 조각(대시·빈칸 위주)은 근거 문장으로 인정하지 않는다."""
    text = str(quote or '')
    hangul = len(re.findall('[가-힣]', text))
    dashes = len(re.findall(r'(?:^|\s)[-–—](?=\s|$)', text))
    return hangul >= 8 and dashes < 2


def readable_eligibility(pages):
    """신청자격을 설명하는 부분이 추출된 텍스트에 있는지 본다. 없으면 '제한 없음'을 인정하지 않는다."""
    text = normalize_text('\n'.join(pages[i] for i in select_pages(pages)))
    return any(normalize_text(k) in text for k in ('신청자격', '청약자격', '신청 자격', '청약신청자격', '공급대상', '신청대상'))


def verify(raw, pages):
    """근거 문장이 원문에 있는 조건만 남긴다. 쪽 번호가 틀리면 실제로 나온 쪽으로 고친다.
    공고문에 제한이 없다는 판정(basis 'absent')은 신청자격 부분이 읽힌 경우에만 남긴다."""
    normalized = [normalize_text(p) for p in pages]
    readable = readable_eligibility(pages)

    table_lines = [[(normalize_text(l.split(' | ', 1)[0]), normalize_text(l))
                    for l in p.split('\n[표]\n', 1)[1].splitlines() if ' | ' in l] if '\n[표]\n' in p else []
                   for p in pages]

    def in_table(quote, page_index):
        # "행 제목 | 열 제목: 값"은 같은 표 줄에 행 제목과 칸이 함께 있으면 인정한다.
        row, cell = (normalize_text(x) for x in quote.split('|', 1))
        return bool(row and cell) and any(r == row and cell in line for r, line in table_lines[page_index])

    def locate(quote, page):
        q = normalize_text(quote)
        if len(q) < 6:
            return None
        if '|' in quote:
            order = ([page - 1] if 1 <= page <= len(pages) else []) + list(range(len(pages)))
            return next((i + 1 for i in order if in_table(quote, i)), None)
        if 1 <= page <= len(pages) and q in normalized[page - 1]:
            return page
        for i, text in enumerate(normalized):
            if q in text:
                return i + 1
        return None

    checks = {}
    for key, check in (raw.get('checks') or {}).items():
        if key not in KINDS or not isinstance(check, dict) or check.get('kind') not in KINDS[key]:
            continue
        if check['kind'] == 'not_required' and check.get('basis') == 'absent':
            # 공고문 신청자격에 없는 제한은 없는 것이다. 다만 원문이 제대로 읽힌 경우에만 인정한다.
            if readable:
                checks[key] = {'kind': 'not_required', 'basis': 'absent', 'page': 0, 'quote': ''}
            continue
        if check['kind'] == 'groups':
            # 근거를 못 찾은 묶음이 하나라도 있으면 통째로 '모름'으로 둔다. 일부만 남기면 제한이 풀린 것처럼 보인다.
            clauses = []
            for clause in check.get('allOf') or []:
                targets = [t for t in TARGETS if t in (clause.get('anyOf') or [])]
                at = locate(str(clause.get('quote') or ''), clause.get('page') or 0)
                clauses.append({'anyOf': targets, 'page': at, 'quote': str(clause.get('quote') or '').strip()[:200]} if targets and at else None)
            if clauses and all(clauses):
                checks[key] = {'kind': 'groups', 'page': clauses[0]['page'], 'quote': clauses[0]['quote'], 'allOf': clauses[:4]}
            continue
        if not is_sentence(check.get('quote')):
            continue
        page = locate(check.get('quote', ''), check.get('page', 0))
        if not page:
            continue
        entry = {'kind': check['kind'], 'page': page, 'quote': check['quote'].strip()}
        if key == 'residence' and check['kind'] in ('regions', 'local'):
            values = [v for v in check.get('values') or [] if v in REGIONS]
            if not values:
                continue
            entry['values'] = sorted(set(values), key=REGION_LIST.index)
        if key == 'residence' and check['kind'] == 'local':
            # 시·군·구 이름은 형식이 맞고, 적어도 하나는 근거 문장이나 원문에 실제로 나와야 한다.
            areas = []
            for a in check.get('areas') or []:
                a = re.sub(r'\s', '', str(a))
                if AREA.fullmatch(a) and a not in areas and any(a[:-1] in t for t in normalized):
                    areas.append(a)
            if not areas or not any(a[:-1] in normalize_text(check['quote']) for a in areas):
                continue
            entry['areas'] = areas[:30]
        if check['kind'] == 'minimum':
            amount = check.get('amountWon')
            if type(amount) is not int or amount <= 0:
                continue
            entry['amountWon'] = amount
        if check['kind'] == 'range':
            low, high = check.get('minAge'), check.get('maxAge')
            if (type(low) is not int or type(high) is not int or not 0 <= low <= 100 or not 0 <= high <= 120
                    or (low == 0 and high == 0) or (high and high < low)):
                continue
            entry['minAge'], entry['maxAge'] = low, high
        checks[key] = entry
    manual = []
    for item in raw.get('manualChecks') or []:
        if item.get('label') and item.get('note') and type(item.get('page')) is int and 1 <= item['page'] <= len(pages):
            manual.append({'label': item['label'].strip()[:40], 'note': item['note'].strip()[:200], 'page': item['page']})
    special = verify_special(raw.get('specialSupply'), locate, readable)
    if not manual:
        manual = [{'label': '추가 자격', 'note': '나이·소득·자산·재당첨 제한 등은 공고문에서 확인하세요.', 'page': 1}]
    return checks, manual[:5], special


def verify_special(raw, locate, readable):
    """특별공급 유형별 공급 여부와 요건. 공고문에서 근거 문장을 찾은 것만 남긴다.
    공급 여부 근거를 못 찾은 유형은 '모름'(키 없음)으로 두고, 요건 문장도 원문에 있는 것만 쓴다."""
    out = {}
    if not isinstance(raw, dict):
        return out
    for key in SPECIAL_KEYS:
        item = raw.get(key)
        if not isinstance(item, dict):
            continue
        offered = item.get('offered')
        if offered == 'no' and item.get('basis') == 'absent':
            if readable:
                out[key] = {'offered': 'no', 'basis': 'absent'}
            continue
        if offered not in ('yes', 'no') or not str(item.get('quote') or '').strip():
            continue
        page = locate(item['quote'], item.get('page', 0))
        if not page:
            continue
        entry = {'offered': offered, 'page': page, 'quote': item['quote'].strip()}
        if offered == 'yes':
            if item.get('housing') in ('none', 'not_required'):
                entry['housing'] = item['housing']
            if item.get('householder') in ('required', 'not_required'):
                entry['householder'] = item['householder']
            reqs = []
            for req in item.get('requirements') or []:
                if not isinstance(req, dict) or req.get('label') not in REQUIREMENT_LABELS or not req.get('note'):
                    continue
                if not is_sentence(req.get('quote')):
                    continue
                at = locate(req.get('quote', ''), req.get('page', 0))
                if not at:
                    continue
                reqs.append({'label': req['label'], 'note': str(req['note']).strip()[:160],
                             'page': at, 'quote': req['quote'].strip()[:160]})
            entry['requirements'] = reqs[:4]
        out[key] = entry
    return out


def build_rule(listing, url, digest, checks, manual, today):
    until = today + timedelta(days=31)
    if listing.get('applyEnd'):
        try:
            until = min(until, max(today, date.fromisoformat(listing['applyEnd'])))
        except ValueError:
            pass
    rule = {
        'houseManageNo': listing['houseManageNo'], 'pblancNo': listing['pblancNo'],
        **({'lhPanId': listing['lhPanId']} if listing.get('origin') == 'lh' else {}),
        'announceDate': listing.get('announceDate') or today.isoformat(),
        'reviewedAt': today.isoformat(), 'validUntil': until.isoformat(),
        'source': {'url': url, 'sha256': digest}, 'checks': checks, 'manualChecks': manual,
    }
    validate_rule(rule)
    return rule


class Fetcher:
    def html(self, url):
        parsed = urlparse(url)
        if parsed.scheme != 'https' or parsed.hostname not in ('www.applyhome.co.kr', 'applyhome.co.kr'):
            raise ValueError('허용하지 않는 상세 페이지 주소')
        req = Request(url, headers={'User-Agent': 'Mozilla/5.0 (compatible; cheongyak-ddak)'})
        with urlopen(req, timeout=25) as response:
            return response.read(3 * 1024 * 1024).decode('utf-8', 'replace')

    def pdf(self, url):
        return pdf_bytes(url, urlopen)


def run(listings, cache, fetcher, client, now, max_new=MAX_NEW_PER_RUN, log=print, max_new_lh=MAX_NEW_LH_PER_RUN,
        clock=time.monotonic):
    """listings를 제자리에서 갱신하고 (새 캐시, 집계)를 돌려준다."""
    today = now.date()
    stop_at = clock() + ANALYSIS_LIMIT.total_seconds()
    entries = cache.get('entries', {}) if cache.get('schemaVersion') == 1 else {}
    fresh, counts, used = {}, {'auto': 0, 'autoSkipped': 0}, {False: 0, True: 0}
    for listing in listings:
        if listing.get('eligibility', {}).get('state') == 'reviewed':
            continue  # 사람이 검토한 근거가 우선한다.
        lh_only = listing.get('origin') == 'lh'
        # LH에서만 받은 공고는 청약홈 번호가 없어 LH 공고 ID로 구분하고, LH 첨부 공고문 PDF로 분석한다.
        key = 'lh-' + str(listing.get('lhPanId')) if lh_only else listing['houseManageNo'] + '-' + listing['pblancNo']
        budget = max_new_lh if lh_only else max_new
        try:
            cached = entries.get(key)
            lh_url = listing.get('pdfUrl') if lh_only else listing.get('lhPdfUrl')
            if cached and cached['sourceUrl'] != lh_url and is_lh_pdf(cached['sourceUrl']) and is_lh_pdf(lh_url):
                cached = None  # LH 첨부를 고르는 기준이 바뀌어 다른 파일을 가리키면 새로 분석한다.
            if cached:
                url = cached['sourceUrl']
            elif lh_only:
                url = listing.get('pdfUrl') if is_lh_pdf(listing.get('pdfUrl')) else None
            else:
                url = find_pdf_url(fetcher.html(listing['detailUrl']), listing['houseManageNo'], listing['pblancNo'])
            if not url and is_lh_pdf(listing.get('lhPdfUrl')):
                url = listing['lhPdfUrl']  # 청약홈에 공고문 링크가 없는 LH 공공분양은 LH 첨부 PDF로 분석한다.
            if not url:
                counts['autoSkipped'] += 1
                continue
            body = fetcher.pdf(url)
            digest = hashlib.sha256(body).hexdigest()
            usable = (cached and cached['sha256'] == digest and cached.get('promptVersion') == PROMPT_VERSION
                      and cached.get('announceDate') == listing.get('announceDate')
                      and date.fromisoformat(cached['analyzedAt'][:10]) >= today - timedelta(days=31))
            same_notice = (cached and cached['sha256'] == digest and cached.get('announceDate') == listing.get('announceDate')
                           and date.fromisoformat(cached['analyzedAt'][:10]) >= today - timedelta(days=31))
            # LH 임대는 신청 대상(신혼·다자녀 등) 판정이 없던 예전 분석을 다시 분석한다.
            needed = CORE | {'target'} if listing.get('category') == 'lh_rent' else CORE
            full = used[lh_only] >= budget or clock() >= stop_at
            if not usable and same_notice and needed <= set(cached.get('checks') or {}):
                usable = True  # 네 가지 기본 조건이 모두 판정된 분석은 지침이 바뀌어도 다시 분석하지 않는다.
            if not usable and (client is None or full) and same_notice:
                usable = True  # 지침만 바뀐 경우 다시 분석할 차례가 올 때까지 이전 분석을 계속 보여 준다.
            if not usable:
                if client is None or full:
                    counts['autoSkipped'] += 1
                    continue
                used[lh_only] += 1
                pages = extract_pages(body)
                if sum(len(p) for p in pages) < 500:
                    log(f'{key}: 텍스트를 추출할 수 없는 공고문 (스캔본)')
                    counts['autoSkipped'] += 1
                    continue
                try:
                    raw = ask_claude(client, listing, pages)
                except Exception as exc:
                    if not same_notice:
                        raise
                    log(f'{key}: 다시 분석하지 못함 ({type(exc).__name__})')
                    raw = None
                if raw is None:
                    log(f'{key}: 분석 응답을 받지 못함')
                    if not same_notice:
                        counts['autoSkipped'] += 1
                        continue
            if not usable and raw is not None:
                checks, manual, special = verify(raw, pages)
                cached = {'sourceUrl': url, 'sha256': digest, 'announceDate': listing.get('announceDate'),
                          'analyzedAt': now.isoformat(timespec='seconds'), 'model': MODEL,
                          'promptVersion': PROMPT_VERSION, 'checks': checks, 'manualChecks': manual,
                          'summary': str(raw.get('summary') or '')[:300], 'specialSupply': special}
            # 예전 기준으로 저장된 분석에도 같은 근거 기준을 적용한다.
            cached['checks'] = {k: v for k, v in cached['checks'].items()
                                if is_sentence(v.get('quote')) or is_absent(v) or v.get('kind') == 'groups'}
            apply_law_defaults(listing, cached['checks'])
            fresh[key] = cached
            if not cached['checks']:
                counts['autoSkipped'] += 1
                continue
            rule = build_rule(listing, url, digest, cached['checks'], cached['manualChecks'],
                              date.fromisoformat(cached['analyzedAt'][:10]))
            attach_review(listing, rule, digest, now, state='auto',
                          extra={'analyzedAt': cached['analyzedAt'], 'summary': cached.get('summary', ''),
                                 **({'specialSupply': cached['specialSupply']} if cached.get('specialSupply') else {})})
            counts['auto'] += 1
        except Exception as exc:  # 한 공고의 실패가 나머지를 막지 않는다.
            log(f'{key}: 자동 분석 건너뜀 ({type(exc).__name__})')
            counts['autoSkipped'] += 1
    return {'schemaVersion': 1, 'entries': fresh}, counts


def main():
    listings_path = ROOT / 'data/listings.json'
    cache_path = ROOT / 'data/auto-eligibility.json'
    document = json.loads(listings_path.read_text(encoding='utf-8'))
    cache = json.loads(cache_path.read_text(encoding='utf-8')) if cache_path.exists() else {}
    client = None
    if os.environ.get('ANTHROPIC_API_KEY', '').strip():
        import anthropic
        client = anthropic.Anthropic()
        print('Anthropic API로 분석합니다.')
    elif os.environ.get('CLAUDE_CODE_OAUTH_TOKEN', '').strip() and shutil.which('claude'):
        client = CliClient(shutil.which('claude'))
        print('Claude 구독(Claude Code CLI)으로 분석합니다.')
    else:
        print('분석 인증 정보가 없어 새 공고는 분석하지 않고 저장된 분석만 적용합니다.')
    now = datetime.now(KST)
    new_cache, counts = run(document['listings'], cache, Fetcher(), client, now)
    meta = document['meta']
    meta.setdefault('eligibilityCounts', {}).update(counts)
    meta['eligibilityCounts']['needsReview'] = sum(1 for x in document['listings'] if not x['verified'])
    meta['unverified'] = [x['id'] for x in document['listings'] if not x['verified']]
    for path, value in ((listings_path, document), (cache_path, new_cache)):
        tmp = path.with_suffix('.tmp')
        tmp.write_text(json.dumps(value, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
        tmp.replace(path)
    print(f"자동 분석 적용 {counts['auto']}건, 보류 {counts['autoSkipped']}건")
    return 0


if __name__ == '__main__':
    sys.exit(main())

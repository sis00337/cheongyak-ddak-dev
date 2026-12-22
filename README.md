# 청약딱 — 내 조건 맞춤 청약 공고 탐색

청약홈과 LH 청약플러스 공고를 모아 내 조건으로 신청할 수 있는지, 내 접수일이 언제인지 알려 주는 정적 웹앱입니다. 신청과 전자서명은 청약홈·LH 청약플러스에서 진행합니다.

사이트: https://sis00337.github.io/cheongyak-ddak-dev/

## 현재 상태

- HTML / CSS / JavaScript, 외부 프런트엔드 라이브러리 없음.
- 청약홈(아파트·무순위·오피스텔·공공지원민간임대·임의공급)과 LH 청약플러스(공공분양·임대·매입임대·전세임대) 공고를 GitHub Actions가 하루 세 번 받아 Pages로 배포합니다.
- 신청 자격은 공고문 PDF를 AI로 읽어 항목별로 비교합니다. 근거 문장이 원문에 실제로 있을 때만 쓰고, 분명하지 않으면 ‘확인 필요’로 남깁니다. [판정 방법과 한계](docs/eligibility.md)를 확인하세요.
- 사용자가 넣은 조건과 관심 공고는 브라우저(localStorage)에만 저장하고 서버로 보내지 않습니다.

## Windows에서 실행

```powershell
python -m http.server 8000
```

http://localhost:8000 을 엽니다. index.html 직접 열기는 JSON 로딩이 제한될 수 있습니다.

## 공식 데이터 자동 갱신

[인증키 등록·실행·배포 안내](docs/data-sync.md)를 따르세요.

1. 공공데이터포털의 한국부동산원 청약홈 분양정보 조회 서비스(15098547)에 활용신청합니다.
2. GitHub 저장소 Actions Secret `APPLYHOME_SERVICE_KEY`에 인증키를 등록합니다.
3. 변경 사항을 main에 반영하고 Pages 배포 소스를 GitHub Actions로 선택합니다.
4. Actions에서 `Sync official Applyhome data`를 수동 실행해 첫 갱신을 확인합니다.

예약 시각은 한국시간 매일 04:17 / 07:47 / 12:17입니다. GitHub 예약 실행이 보통 5~9시간 밀리므로 실제 갱신은 오전·낮·저녁에 이뤄집니다. 수집 실패 시 기존 공고를 보존하고 별도 상태 파일에 실패를 기록합니다. 화면에는 마지막 데이터 갱신 시간과 미설정·실패·30시간 이상 경과 상태가 표시됩니다.

인증키를 환경변수 `APPLYHOME_SERVICE_KEY`로 설정한 터미널에서는 다음 명령으로 직접 실행할 수 있습니다.

```powershell
python scripts/sync_applyhome.py
```

## 검증

```powershell
python -m unittest discover -s tests -v
node --test tests/ui-status.test.cjs
node --check app.js
```

테스트는 실제 키를 사용하지 않습니다. 페이지 누락·중복, 날짜 오류, 일부 목록 실패 시 기존 데이터 보존, 접수 단계와 판정, 갱신 상태 표시를 검증합니다. UI 테스트는 DOM 대역을 쓰고 화면 속 시계를 오전 10시(한국 시간)로 맞춥니다. 레이아웃은 브라우저로 따로 확인해야 합니다.

## 파일 구성

- index.html / styles.css / app.js: 조건 입력, 판정, 소득 기준 비교, 청약 가점 계산, 검색·필터·정렬, 내 접수일, 공고 상세와 공유 링크(`#공고번호`), 관심 저장, 발표일 중복 안내, 캘린더(.ics) 내보내기.
- sw.js: 네트워크 우선 서비스 워커. 오프라인일 때만 마지막으로 받은 공고를 보여 줍니다.
- data/listings.json: 마지막 정상 공고 데이터.
- data/sync-status.json: 자동 갱신 상태. 인증키는 포함하지 않습니다.
- scripts/sync_applyhome.py: 청약홈 API 5종 목록과 주택형 데이터를 수집합니다.
- scripts/sync_lh.py / scripts/lh_prices.py: LH 청약플러스 공고와 물량, 공고문에 적힌 금액을 수집해 합칩니다.
- tests/test_sync_applyhome.py: 수집 및 실패 보존 테스트.
- scripts/eligibility_rules.py / data/eligibility-rules.json: 검토 원본 대조 및 항목별 자격 근거.
- scripts/auto_eligibility.py / data/auto-eligibility.json: 공고문 PDF를 Claude로 자동 분석하고 근거 문장을 원문과 대조. Secret `CLAUDE_CODE_OAUTH_TOKEN`(구독) 또는 `ANTHROPIC_API_KEY` 필요. [설명](docs/eligibility.md#공고문-자동-분석-ai)
- tests/test_eligibility_rules.py / tests/eligibility.test.cjs: 원본 변경과 만료, 미입력, 경계값, 조건별 판정 테스트.
- .github/workflows/sync-applyhome.yml / collect-lh.yml: 정기 실행, LH 수집, 데이터 커밋, Pages 배포.
- docs/data-sync.md: 출처, 제공 범위, 이용 조건 확인, 설정 절차와 제한.

## 출시 전 남은 작업

- 공공데이터포털 운영계정 승인과 트래픽 조건을 확인합니다.
- 공고문 분석을 구독 토큰에서 API 키로 바꿉니다. 구독은 개인 사용 대상입니다.
- SH·GH 같은 지방공사 공고는 아직 없습니다. 마이홈 API(15108420) 활용신청 뒤 추가할 수 있습니다.
- 새 공고 알림은 iOS 앱을 만들 때 함께 넣습니다. 개인정보 처리방침과 수익화도 후속 작업입니다.

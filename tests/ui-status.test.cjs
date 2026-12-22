// 화면 렌더링 경로를 DOM 대역에서 실행한다. 시각적 레이아웃 검증은 별도다.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const { test } = require('node:test');
require('./eligibility.test.cjs');
const { resolve } = require('node:path');
const root = resolve(__dirname, '..');
const source = readFileSync(resolve(root, 'app.js'), 'utf8');
// 매일 바뀌는 운영 공고 수와 이름에 테스트를 의존시키지 않는다.
const original = { meta: { collectedAt: '2026-11-25' }, listings: [{
  id: 'fixture-1', name: '테스트 공고', region: '경기', supplyType: 'APT',
  applyStart: '2026-11-25', applyEnd: '2026-11-30', winnersDate: '2026-12-03',
  verified: false, requiredDeposit: null, priceMin: null,
  detailUrl: 'https://www.applyhome.co.kr/', eligibilityStatus: 'needs_review'
}] };

async function render(report, meta = {}, listings = original.listings, stored = null, extra = {}) {
  const nodes = new Map();
  const handlers = {};
  function element() {
    return { textContent: '', innerHTML: '', hidden: true, style: { setProperty() {} }, children: [], value: '',
      classList: { add() {}, remove() {}, toggle() {} },
      setAttribute() {}, removeAttribute() {}, getAttribute() { return ''; },
      addEventListener() {}, querySelectorAll() { return []; },
      getBoundingClientRect() { return { bottom: 500 }; }, focus() {} };
  }
  const document = {
    querySelector(selector) { if (!nodes.has(selector)) nodes.set(selector, element()); return nodes.get(selector); },
    querySelectorAll() { return []; },
    addEventListener(type, fn) { handlers[type] = fn; }, body: element(), activeElement: null
  };
  const window = { __CHEONGYAK_DATA__: { meta: { ...original.meta, ...meta }, listings },
    CheongyakEligibility: require('../app.js'),
    innerWidth: 390, innerHeight: 844, addEventListener() {}, ...(extra.window || {}) };
  const context = { document, window, console, Date, setTimeout, clearTimeout,
    requestAnimationFrame(fn) { fn(); }, localStorage: { getItem(key) { return key === 'cheongyakddak:v4' && stored ? JSON.stringify(stored) : null; }, setItem() {} },
    fetch: async () => { if (report === null) throw Error('network'); return { ok: true, json: async () => report }; } };
  Object.assign(context, extra.context || {});
  vm.runInNewContext(source, context, { filename: 'app.js' });
  await new Promise(resolve => setImmediate(resolve));
  return { nodes, openCard(id) {
    handlers.click({ target: { closest(selector) {
      return selector === '.card' ? { getAttribute() { return id; } } : null;
    } } });
  }, click(attr, value) {
    handlers.click({ target: { closest(selector) {
      return selector === '[' + attr + ']' ? { getAttribute() { return value; } } : null;
    } } });
  }, clickFilter(value) {
    handlers.click({ target: { closest(selector) {
      return selector === '[data-filter]' ? { getAttribute() { return value; } } : null;
    } } });
  } };
}

test('existing snapshot boots and shows unconfigured refresh', async () => {
  const { nodes } = await render({ status: 'not_configured' });
  assert.match(nodes.get('#syncStatus').textContent, /자동 갱신 준비 중/);
  assert.equal(nodes.get('#eligibleCount').textContent, 1);
  assert.match(nodes.get('#cards').innerHTML, /테스트 공고/);
  assert.equal(nodes.get('#depositValue').textContent, '미입력');
  assert.doesNotMatch(nodes.get('#segHousing').innerHTML, /aria-pressed="true"/);
  assert.match(nodes.get('#segResidence').innerHTML, /data-region="충북"/);
  assert.doesNotMatch(nodes.get('#segResidence').innerHTML, /data-region="강원·제주"/);
});

test('reviewed drawer displays each condition and links to the evidence page', async () => {
  const stamp = new Date().toISOString();
  const listing = { ...original.listings[0], verified: true, eligibilityStatus: 'partial_review',
    eligibility: { state: 'reviewed', checkedAt: stamp, reviewedAt: stamp.slice(0, 10), validUntil: '2099-01-01',
      sourceUrl: 'https://static.applyhome.co.kr/ai/aia/getAtchmnfl.do?test=1',
      checks: { deposit: { kind: 'not_required', page: 5, quote: '청약통장 가입여부와 무관' } },
      manualChecks: [{ label: '신청 제한', note: '추가 확인 필요' }] } };
  const view = await render({ status: 'not_configured' }, {}, [listing]);
  view.openCard(listing.id);
  const html = view.nodes.get('#drawer').innerHTML;
  assert.match(html, /입력 조건별 확인 결과/);
  assert.match(html, /공고문 5쪽에서 확인/);
  assert.match(html, /#page=5/);
  assert.match(html, /신청 제한: 추가 확인 필요/);
  assert.doesNotMatch(html, /내 조건으로는 0가지 미달/);
});

test('unknown eligibility stays visible and is not classified as failed', async () => {
  const listing = { ...original.listings[0], verified: false, requiredDeposit: null, eligibilityStatus: 'needs_review' };
  const view = await render({ status: 'not_configured' }, {}, [listing]);
  assert.match(view.nodes.get('#cards').innerHTML, /자격 확인 필요/);
  assert.doesNotMatch(view.nodes.get('#cards').innerHTML, /✓ 지원 가능|✕ 조건 미달/);
  view.clickFilter('excluded');
  assert.equal(view.nodes.get('#eligibleCount').textContent, 0);
  view.clickFilter('unknown');
  assert.equal(view.nodes.get('#eligibleCount').textContent, 1);
});

test('matching fresh success is displayed without warning', async () => {
  const stamp = new Date().toISOString();
  const { nodes } = await render({ status: 'ok', lastSuccessAt: stamp }, { updatedAt: stamp });
  assert.doesNotMatch(nodes.get('#syncStatus').className, /warning/);
  assert.match(nodes.get('#syncStatus').textContent, /갱신 완료/);
});

test('failure preserves displayed listings and shows warning', async () => {
  const { nodes } = await render({ status: 'error' });
  assert.match(nodes.get('#syncStatus').textContent, /최근 갱신에 실패/);
  assert.match(nodes.get('#cards').innerHTML, /테스트 공고/);
});

test('stale data, mismatched snapshots, missing status are distinct', async () => {
  const old = '2020-01-01T09:37:00+09:00';
  const stale = await render({ status: 'ok', lastSuccessAt: old }, { updatedAt: old });
  assert.match(stale.nodes.get('#syncStatus').textContent, /30시간 이상/);
  const mismatch = await render({ status: 'ok', lastSuccessAt: old }, { updatedAt: new Date().toISOString() });
  assert.match(mismatch.nodes.get('#syncStatus').textContent, /공고와 갱신 상태를 확인 중/);
  const missing = await render(null);
  assert.match(missing.nodes.get('#syncStatus').textContent, /갱신 상태를 확인하지 못/);
});

test('no placeholder ad cards are rendered between listings', async () => {
  const many = [1, 2, 3, 4].map(n => ({ ...original.listings[0], id: 'fixture-' + n, name: '테스트 공고 ' + n }));
  const { nodes } = await render({ status: 'not_configured' }, {}, many);
  assert.doesNotMatch(nodes.get('#cards').innerHTML, /ad-card|광고/);
});

test('drawer offers a calendar export for the listing', async () => {
  const view = await render({ status: 'not_configured' });
  view.openCard('fixture-1');
  assert.match(view.nodes.get('#drawer').innerHTML, /id="drawerCal"/);
});

function autoListing(id, name, residence) {
  const stamp = new Date().toISOString();
  return { ...original.listings[0], id, name, verified: true, types: [{ label: '059.7100A' }],
    eligibility: { state: 'auto', checkedAt: stamp, validUntil: '2099-01-01', sourceUrl: 'https://static.applyhome.co.kr/x', checks: {
      housing: { kind: 'none', page: 2, quote: '무주택세대구성원' },
      residence: { kind: 'regions', values: [residence], page: 2, quote: residence + ' 거주' },
      deposit: { kind: 'not_required', page: 3, quote: '청약통장 불필요' },
      householder: { kind: 'required', page: 2, quote: '세대주' } } } };
}

test('cards show one prompt instead of repeated missing-input lines before any input', async () => {
  const { nodes } = await render({ status: 'not_configured' }, {}, [autoListing('a', '서울 공고', '서울')]);
  const html = nodes.get('#cards').innerHTML;
  assert.match(html, /내 조건을 입력하면/);
  assert.doesNotMatch(html, /입력해 주세요|선택해 주세요/);
  assert.match(nodes.get('#condGo').innerHTML, /0\/4 입력/);
});

test('a complete saved profile opens on matching listings with a one-line summary', async () => {
  const listings = [autoListing('a', '서울 공고', '서울'), autoListing('b', '부산 공고', '부산')];
  const profile = { housing: '무주택', residence: '서울', depositWon: 3000000, householder: '세대주', favs: [] };
  const view = await render({ status: 'not_configured' }, {}, listings, profile, { window: { innerWidth: 1440 } });
  assert.equal(view.nodes.get('#eligibleCount').textContent, 1);
  const html = view.nodes.get('#cards').innerHTML;
  assert.match(html, /4가지 조건 모두 부합/);
  assert.doesNotMatch(html, /부산 공고/);
  assert.match(view.nodes.get('#condGo').innerHTML, /맞는 공고 1건 보기/);
  view.clickFilter('excluded');
  assert.match(view.nodes.get('#cards').innerHTML, /거주 시도: 부산 거주 요건에 맞지 않습니다/);
});

test('partial input names only the conditions still to enter', async () => {
  const profile = { housing: '무주택', residence: '서울', favs: [] };
  const { nodes } = await render({ status: 'not_configured' }, {}, [autoListing('a', '서울 공고', '서울')], profile);
  const html = nodes.get('#cards').innerHTML;
  assert.match(html, /입력하면 확인돼요: 세대주/);
  assert.match(html, /부합: 주택 수 · 거주지 · 예치금/);
  assert.equal(nodes.get('#eligibleCount').textContent, 1);
});

test('interest regions narrow or reorder the list', async () => {
  const two = [
    { ...original.listings[0], id: 'g-1', name: '경기 공고', region: '경기', applyEnd: '2026-11-30' },
    { ...original.listings[0], id: 's-1', name: '서울 공고', region: '서울', applyEnd: '2026-12-20' }
  ];
  const only = await render({ status: 'not_configured' }, {}, two, { interestRegions: ['서울', '없는곳'], regionMode: 'only' });
  assert.equal(only.nodes.get('#eligibleCount').textContent, 1);
  assert.match(only.nodes.get('#cards').innerHTML, /서울 공고/);
  assert.doesNotMatch(only.nodes.get('#cards').innerHTML, /경기 공고/);
  assert.match(only.nodes.get('#regionPref').innerHTML, /rp-chip">서울</);
  assert.doesNotMatch(only.nodes.get('#regionPref').innerHTML, /없는곳/);

  const first = await render({ status: 'not_configured' }, {}, two, { interestRegions: ['서울'], regionMode: 'first' });
  const html = first.nodes.get('#cards').innerHTML;
  assert.equal(first.nodes.get('#eligibleCount').textContent, 2);
  assert.ok(html.indexOf('서울 공고') < html.indexOf('경기 공고'));
});

test('listing types narrow the list and combine with interest regions', async () => {
  const three = [
    { ...original.listings[0], id: 'a-1', name: '아파트 공고', region: '서울', category: 'apt' },
    { ...original.listings[0], id: 'o-1', name: '오피스텔 공고', region: '서울', category: 'other', supplyType: '오피스텔' },
    { ...original.listings[0], id: 'r-1', name: '경기 무순위', region: '경기', supplyType: '무순위·잔여세대' }
  ];
  const apt = await render({ status: 'not_configured' }, {}, three, { types: ['apt', '없는유형'] });
  assert.equal(apt.nodes.get('#eligibleCount').textContent, 1);
  assert.match(apt.nodes.get('#cards').innerHTML, /아파트 공고/);
  assert.match(apt.nodes.get('#typePref').innerHTML, /rp-chip">아파트</);
  assert.doesNotMatch(apt.nodes.get('#typePref').innerHTML, /없는유형/);

  // category가 없는 옛 데이터도 공급 유형 이름으로 분류한다.
  const remndr = await render({ status: 'not_configured' }, {}, three, { types: ['remndr'] });
  assert.match(remndr.nodes.get('#cards').innerHTML, /경기 무순위/);
  assert.equal(remndr.nodes.get('#eligibleCount').textContent, 1);

  const none = await render({ status: 'not_configured' }, {}, three,
    { types: ['remndr'], interestRegions: ['서울'], regionMode: 'only' });
  assert.equal(none.nodes.get('#eligibleCount').textContent, 0);
  assert.match(none.nodes.get('#cards').innerHTML, /고른 유형의 공고가 없어요/);
  assert.match(none.nodes.get('#cards').innerHTML, /data-type-clear/);

  const all = await render({ status: 'not_configured' }, {}, three);
  assert.equal(all.nodes.get('#eligibleCount').textContent, 3);
  assert.match(all.nodes.get('#typePref').innerHTML, /모든 유형을 보고 있어요/);
});

test('open listing drawer guides login then the matching applyhome apply menu', async () => {
  const listing = { ...original.listings[0], id: 'r-1', name: '무순위 공고', houseSecd: '04', category: 'remndr',
    houseManageNo: '2026910289', applyStart: '2026-01-01', applyEnd: '2099-12-31' };
  const view = await render({ status: 'ok' }, {}, [listing]);
  view.openCard('r-1');
  const html = view.nodes.get('#drawer').innerHTML;
  assert.match(html, /data-ah-login="r-1"/);
  assert.match(html, /data-ah-open="r-1"/);
  assert.match(html, /APT 무순위 탭/);
  assert.match(html, /주택관리번호 2026910289/);
});

test('closed listing drawer has no apply steps', async () => {
  const listing = { ...original.listings[0], id: 'c-1', houseSecd: '01', applyStart: '2020-01-01', applyEnd: '2020-01-02' };
  const view = await render({ status: 'ok' }, {}, [listing]);
  view.openCard('c-1');
  assert.doesNotMatch(view.nodes.get('#drawer').innerHTML, /data-ah-login/);
});

test('apply route preselects the matching applyhome tab', async () => {
  const listing = { ...original.listings[0], id: 'r-1', name: '무순위 공고', houseSecd: '04', category: 'remndr',
    applyStart: '2026-01-01', applyEnd: '2099-12-31' };
  const view = await render({ status: 'ok' }, {}, [listing]);
  view.openCard('r-1');
  assert.match(view.nodes.get('#drawer').innerHTML, /이 공고의 신청 화면으로 옮겨/);

  const special = { ...listing, id: 'a-1', houseSecd: '01', category: 'apt', specialStart: '2026-01-01', specialEnd: '2099-12-31' };
  const rank1 = { ...listing, id: 'a-2', houseSecd: '01', category: 'apt', specialStart: '2020-01-01', specialEnd: '2020-01-01' };
  const v2 = await render({ status: 'ok' }, {}, [special, rank1]);
  v2.openCard('a-1');
  assert.match(v2.nodes.get('#drawer').innerHTML, /APT 특별공급 탭/);
  v2.openCard('a-2');
  assert.match(v2.nodes.get('#drawer').innerHTML, /APT 1순위·2순위 탭/);
});

test('login window moving to the applyhome home page is sent to the apply screen', async () => {
  const listing = { ...original.listings[0], id: 'r-1', name: '무순위 공고', houseSecd: '04', category: 'remndr',
    verified: true, eligibilityStatus: 'verified', applyStart: '2026-01-01', applyEnd: '2099-12-31' };
  let now = Date.now();
  class FakeDate extends Date { static now() { return now; } }
  const popup = { closed: false, length: 0, location: { href: '' }, focus() {} };
  const opened = [];
  let tick = null;
  const view = await render({ status: 'ok' }, {}, [listing], null, {
    window: { open(url, name) { opened.push([url, name]); return popup; } },
    context: { Date: FakeDate, setInterval(fn) { tick = fn; return 1; }, clearInterval() { tick = null; } }
  });
  view.click('data-ah-login', 'r-1');
  assert.match(opened[0][0], /selectComplexLoginView/);
  const APT = 'https://www.applyhome.co.kr/ap/aph/reqst/selectSubscrtReqstAptMainView.do?se=04&ty=10';
  // 로그인 화면 = 이름이 dscert인 프레임이 있는 창. 다른 화면은 이름으로 읽으면 오류가 난다.
  const show = (login) => {
    popup.length = login ? 1 : 0;
    if (login) popup.dscert = {}; else delete popup.dscert;
  };
  const step = (login, ms) => { show(login); now += ms; tick && tick(); };
  step(false, 250);          // 창이 열리는 중(about:blank)
  step(true, 250);           // 로그인 화면
  step(true, 5000);          // 인증하는 동안
  assert.equal(popup.location.href, '');
  step(false, 250);          // 로그인 후 첫 화면이 뜸
  assert.equal(popup.location.href, '');
  step(false, 250);          // 0.25초 만에 바로 옮김
  assert.equal(popup.location.href, APT);
  assert.ok(tick, 'keeps watching briefly in case the move came too early');

  // 너무 일찍 옮겨서 다시 로그인 화면이 나오면, 로그인이 끝난 뒤 한 번 더 옮긴다.
  popup.location.href = '';
  step(true, 250);
  step(true, 3000);
  step(false, 250);
  step(false, 250);
  assert.equal(popup.location.href, APT);

  // 옮긴 뒤 한동안 로그인 화면이 다시 안 보이면 지켜보기를 멈춘다(신청 중인 화면은 건드리지 않음).
  popup.location.href = '';
  step(false, 16000);
  assert.equal(tick, null);
  assert.equal(popup.location.href, '');
});

test('login detection falls back to frame count when the named frame cannot be read', async () => {
  const listing = { ...original.listings[0], id: 'r-2', name: '무순위 공고', houseSecd: '04', category: 'remndr',
    verified: true, eligibilityStatus: 'verified', applyStart: '2026-01-01', applyEnd: '2099-12-31' };
  let now = Date.now();
  class FakeDate extends Date { static now() { return now; } }
  const popup = { closed: false, length: 0, location: { href: '' }, focus() {} };
  Object.defineProperty(popup, 'dscert', { get() { throw new Error('blocked'); } });
  let tick = null;
  const view = await render({ status: 'ok' }, {}, [listing], null, {
    window: { open() { return popup; } },
    context: { Date: FakeDate, setInterval(fn) { tick = fn; return 1; }, clearInterval() { tick = null; } }
  });
  view.click('data-ah-login', 'r-2');
  const step = (len, ms) => { popup.length = len; now += ms; tick && tick(); };
  step(1, 250);
  step(0, 250);
  step(0, 250);
  assert.match(popup.location.href, /selectSubscrtReqstAptMainView/);
});

test('officetel and private rent listings open the house-choice list directly', async () => {
  const base = { ...original.listings[0], verified: true, eligibilityStatus: 'verified',
    applyStart: '2026-01-01', applyEnd: '2099-12-31', category: 'other' };
  const uo = { ...base, id: 'u-1', name: '오피스텔 공고', houseSecd: '02' };
  const pr = { ...base, id: 'p-1', name: '민간임대 공고', houseSecd: '03' };
  const popup = { closed: false, length: 0, location: { href: '' }, focus() {} };
  const view = await render({ status: 'ok' }, {}, [uo, pr], null, {
    window: { open() { return popup; } },
    context: { setInterval() { return 1; }, clearInterval() {} }
  });
  view.openCard('u-1');
  assert.match(view.nodes.get('#drawer').innerHTML, /타입\(주택형\)/);
  view.click('data-ah-login', 'u-1');
  view.click('data-ah-open', 'u-1');
  assert.equal(popup.location.href,
    'https://www.applyhome.co.kr/ap/apb/reqst/selectPblancHouseTyChoise.do?houseSecd=02&suplyTycd=10');
  view.openCard('p-1');
  view.click('data-ah-login', 'p-1');
  view.click('data-ah-open', 'p-1');
  assert.equal(popup.location.href,
    'https://www.applyhome.co.kr/ap/apc/reqst/selectPblancHouseTyChoise.do?houseSecd=03');
});

test('a listing can be marked as applied, filtered, and hidden', async () => {
  const open = { ...original.listings[0], id: 'o-1', name: '접수 중 공고', applyStart: '2026-01-01', applyEnd: '2099-12-31', winnersDate: '2099-12-31' };
  const other = { ...open, id: 'o-2', name: '다른 공고' };
  const saved = [];
  const view = await render({ status: 'ok' }, {}, [open, other], null, {
    context: { localStorage: { getItem() { return null; }, setItem(k, v) { saved.push([k, v]); }, removeItem() {} } }
  });
  assert.match(view.nodes.get('#cards').innerHTML, /data-applied="o-1"[^>]*>신청했어요/);
  view.click('data-applied', 'o-1');
  const cards = view.nodes.get('#cards').innerHTML;
  assert.match(cards, /chip-done">✓ 신청 완료/);
  assert.match(cards, /신청 완료로 표시했어요/);
  assert.match(view.nodes.get('#segFilter').innerHTML, /data-filter="applied"/);
  const last = JSON.parse(saved.filter(([k]) => k === 'cheongyakddak:v4').pop()[1]);
  assert.ok(last.applied['o-1']);

  view.click('data-hide-applied', '');
  assert.equal(view.nodes.get('#eligibleCount').textContent, 1);
  assert.doesNotMatch(view.nodes.get('#cards').innerHTML, /접수 중 공고/);
  view.clickFilter('applied');
  assert.equal(view.nodes.get('#eligibleCount').textContent, 1);
  assert.match(view.nodes.get('#cards').innerHTML, /접수 중 공고/);

  view.click('data-applied', 'o-1');
  assert.doesNotMatch(view.nodes.get('#segFilter').innerHTML, /data-filter="applied"/);
  assert.equal(view.nodes.get('#eligibleCount').textContent, 2);
});

test('returning after opening applyhome asks whether the application is done', async () => {
  const open = { ...original.listings[0], id: 'o-1', name: '접수 중 공고', applyStart: '2026-01-01', applyEnd: '2099-12-31' };
  const visit = JSON.stringify({ id: 'o-1', at: Date.now() - 5 * 60 * 1000, asked: 0 });
  const view = await render({ status: 'ok' }, {}, [open], null, {
    context: { localStorage: { getItem(k) { return k === 'cheongyakddak:visit' ? visit : null; }, setItem() {}, removeItem() {} } }
  });
  const ask = view.nodes.get('#appliedAsk');
  assert.equal(ask.hidden, false);
  assert.match(ask.innerHTML, /접수 중 공고 신청, 마치셨나요/);
  view.click('data-ask-yes', 'o-1');
  assert.equal(ask.hidden, true);
  assert.match(view.nodes.get('#cards').innerHTML, /chip-done/);
});

test('a just-opened applyhome visit does not ask yet', async () => {
  const open = { ...original.listings[0], id: 'o-1', name: '접수 중 공고', applyStart: '2026-01-01', applyEnd: '2099-12-31' };
  const visit = JSON.stringify({ id: 'o-1', at: Date.now() - 10 * 1000, asked: 0 });
  const view = await render({ status: 'ok' }, {}, [open], null, {
    context: { localStorage: { getItem(k) { return k === 'cheongyakddak:visit' ? visit : null; }, setItem() {}, removeItem() {} } }
  });
  assert.notEqual(view.nodes.get('#appliedAsk')?.hidden, false);
});

test('special supply shows on cards, in the drawer, and the filter; terms open a popover', async () => {
  const stamp = new Date().toISOString();
  const listing = { ...original.listings[0], category: 'apt', verified: true, specialUnits: { newlywed: 12, multiChild: 0, total: 12 },
    eligibility: { state: 'auto', checkedAt: stamp, reviewedAt: stamp.slice(0, 10), validUntil: '2099-01-01',
      sourceUrl: 'https://static.applyhome.co.kr/ai/aia/getAtchmnfl.do?test=1', checks: {}, manualChecks: [],
      specialSupply: { newlywed: { offered: 'yes', page: 9, quote: '신혼부부 특별공급', housing: 'none',
        requirements: [{ label: '소득', note: '월평균소득 140% 이하', page: 10, quote: '월평균소득 140% 이하' }] } } } };
  const view = await render({ status: 'not_configured' }, {}, [listing], { housing: '무주택', marriage: '예비' });
  assert.match(view.nodes.get('#cards').innerHTML, /특별공급 지원 가능: 신혼부부/);
  assert.match(view.nodes.get('#segFilter').innerHTML, /특공 가능/);
  assert.match(view.nodes.get('#segMarriage').innerHTML, /결혼 예정/);
  assert.match(view.nodes.get('#segChildren').innerHTML, /3명 이상/);
  assert.match(view.nodes.get('#specialChecks').innerHTML, /data-sp="firstLife"/);
  assert.match(view.nodes.get('#glossary').innerHTML, /임의공급/);
  assert.match(view.nodes.get('#cards').innerHTML, /data-term="아파트 분양\(APT\)"/);
  view.openCard(listing.id);
  const html = view.nodes.get('#drawer').innerHTML;
  assert.match(html, /지원 가능해 보여요/);
  assert.match(html, /12세대/);
  assert.match(html, /월평균소득 140% 이하/);
  assert.match(html, /#page=10/);
  assert.match(html, /이 공고에 없는 유형: 다자녀가구/);
  view.click('data-term', '임의공급');
  assert.match(view.nodes.get('#termPop').innerHTML, /무순위 모집까지/);
  assert.equal(view.nodes.get('#termPop').hidden, false);
});

test('special supply conditions fold: closed by default, open when something is picked, and the choice is kept', async () => {
  let view = await render({ status: 'not_configured' });
  assert.equal(view.nodes.get('#spBody').hidden, true);
  assert.match(view.nodes.get('#spSummary').textContent, /신혼부부·다자녀/);
  view = await render({ status: 'not_configured' }, {}, original.listings, { children: '2', special: { firstLife: true } });
  assert.equal(view.nodes.get('#spBody').hidden, false);
  assert.equal(view.nodes.get('#spSummary').textContent, '자녀 2명 · 생애최초');
  view = await render({ status: 'not_configured' }, {}, original.listings, { children: '2', specialOpen: false });
  assert.equal(view.nodes.get('#spBody').hidden, true);
});

test('the before-input prompt appears once above the list, not on every card', async () => {
  const listings = [autoListing('a', '서울 공고', '서울'), autoListing('b', '부산 공고', '부산')];
  const { nodes } = await render({ status: 'not_configured' }, {}, listings);
  const html = nodes.get('#cards').innerHTML;
  assert.equal(html.match(/내 조건을 입력하면/g).length, 1);
  assert.equal(html.match(/조건 입력 전/g).length, 2);
});

test('on a phone the condition form starts folded with a clear call to action', async () => {
  const { nodes } = await render({ status: 'not_configured' }, {}, [autoListing('a', '서울 공고', '서울')]);
  assert.match(nodes.get('#condGo').innerHTML, /data-cond-open/);
  assert.match(nodes.get('#condGo').innerHTML, /내 조건 입력하고 맞는 공고 찾기/);
  assert.equal(nodes.get('#condToggle').textContent, '펼치기');
});

function storage(items) {
  const data = { ...items };
  return { getItem(k) { return k in data ? data[k] : null; }, setItem(k, v) { data[k] = String(v); }, removeItem(k) { delete data[k]; }, data };
}
function kstToday(offset = 0) { return new Date(Date.now() + 9 * 3600000 + offset * 86400000).toISOString().slice(0, 10); }

test('first visit marks nothing as new; a listing that appears later gets NEW and a tab', async () => {
  const a = { ...original.listings[0], id: 'n-a', name: '원래 공고' };
  const b = { ...original.listings[0], id: 'n-b', name: '새로 올라온 공고' };
  const first = storage({});
  const v1 = await render({ status: 'not_configured' }, {}, [a], null, { context: { localStorage: first } });
  assert.doesNotMatch(v1.nodes.get('#cards').innerHTML, /chip-new/);
  const v2 = await render({ status: 'not_configured' }, {}, [a, b], null, { context: { localStorage: storage(first.data) } });
  const html = v2.nodes.get('#cards').innerHTML;
  assert.equal((html.match(/chip-new/g) || []).length, 1);
  assert.match(v2.nodes.get('#segFilter').innerHTML, /data-filter="new"/);
  assert.match(v2.nodes.get('#alertBanner').innerHTML, /새 공고 1건/);
  v2.clickFilter('new');
  assert.equal(v2.nodes.get('#eligibleCount').textContent, 1);
});

test('a favourite closing today is called out at the top of the list', async () => {
  const due = { ...original.listings[0], id: 'due-1', name: '오늘 마감 공고', applyStart: kstToday(-2), applyEnd: kstToday(0), winnersDate: kstToday(5) };
  const v = await render({ status: 'not_configured' }, {}, [due], { favs: ['due-1'] });
  const banner = v.nodes.get('#alertBanner').innerHTML;
  assert.match(banner, /오늘 마감/);
  assert.match(banner, /오늘 마감 공고/);
});

test('a favourite with no urgent dates offers calendar reminders instead', async () => {
  const later = { ...original.listings[0], id: 'later-1', applyStart: kstToday(10), applyEnd: kstToday(12), winnersDate: kstToday(20) };
  const v = await render({ status: 'not_configured' }, {}, [later], { favs: ['later-1'] });
  assert.match(v.nodes.get('#alertBanner').innerHTML, /data-cal-favs/);
});

test('on a phone a complete profile folds into a one-line summary above the list', async () => {
  const profile = { housing: '무주택', residence: '서울', depositWon: 3000000, householder: '세대주', favs: [] };
  const { nodes } = await render({ status: 'not_configured' }, {}, [autoListing('a', '서울 공고', '서울')], profile);
  const html = nodes.get('#condGo').innerHTML;
  assert.match(html, /무주택 · 서울 · 예치금/);
  assert.doesNotMatch(html, /data-go-results/);
});

test('LH rentals show deposit, monthly rent, waiting-list units and onsite application', async () => {
  const L = { ...autoListing('lh1', '전주 영구임대 예비입주자 모집', '전북'), origin: 'lh', category: 'lh_rent', supplyType: '영구임대', region: '전북',
    priceLabel: '임대보증금·월임대료', priceMin: null, units: 250, rent: { deposit: [2345000, 12345000], monthly: [56500, 123000] }, pricePage: 2,
    pdfUrl: 'https://apply.lh.or.kr/lhapply/lhFile.do?fileid=1',
    supply: [{ place: '평화1', label: '26A', area: '26.37', count: 200 }, { place: '평화4', label: '31A', area: '31.32', count: 50 }] };
  L.eligibility.manualChecks = [{ label: '신청 방법', note: '인터넷 신청은 안 되고 행정복지센터 현장접수만 가능합니다.' }];
  const view = await render({ status: 'ok' }, {}, [L]);
  const card = view.nodes.get('#cards').innerHTML;
  assert.match(card, /보증금 235만~1,235만 · 월 5\.7만~12\.3만/);
  assert.match(card, /예비 250세대/);
  assert.match(card, /현장접수/);
  view.openCard('lh1');
  const drawer = view.nodes.get('#drawer').innerHTML;
  assert.match(drawer, /평화1 26A형/);
  assert.match(drawer, /인터넷으로 신청할 수 없어요/);
  assert.match(drawer, /fileid=1#page=2/);
});

test('a rental whose monthly rent was not found says so instead of looking rent-free', async () => {
  const L = { ...autoListing('lh2', '청년 매입임대', '경기'), origin: 'lh', category: 'lh_rent', priceMin: null, rent: { deposit: [1000000, 2000000], monthly: null } };
  const view = await render({ status: 'ok' }, {}, [L]);
  assert.match(view.nodes.get('#cards').innerHTML, /보증금 100만~200만 · 월세는 공고문 확인/);
});

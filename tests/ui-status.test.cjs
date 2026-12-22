// 화면 렌더링 경로를 DOM 대역에서 실행한다. 시각적 레이아웃 검증은 별도다.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const { test } = require('node:test');
require('./eligibility.test.cjs');
const { resolve } = require('node:path');
const root = resolve(__dirname, '..');
const source = readFileSync(resolve(root, 'app.js'), 'utf8');
// 청약홈 접수가 끝나는 17:30을 기준으로 화면이 달라진다. 언제 돌려도 결과가 같도록 화면 속 시계를 오늘 오전 10시(한국 시간)에 맞춘다.
const clockAt = (hhmm) => Date.parse(kstToday() + 'T' + hhmm + ':00+09:00');
const dateAt = (ms) => class extends Date { constructor(...a) { if (a.length) super(...a); else super(ms); } static now() { return ms; } };
const TEN = clockAt('10:00');
// 매일 바뀌는 운영 공고 수와 이름에 테스트를 의존시키지 않는다. 접수가 끝난 공고는 목록에서 숨기므로 날짜는 오늘을 기준으로 만든다.
const original = { meta: { collectedAt: kstToday() }, listings: [{
  id: 'fixture-1', name: '테스트 공고', region: '경기', supplyType: 'APT',
  applyStart: kstToday(-2), applyEnd: kstToday(5), winnersDate: kstToday(9),
  verified: false, requiredDeposit: null, priceMin: null,
  detailUrl: 'https://www.applyhome.co.kr/', eligibilityStatus: 'needs_review'
}] };

async function render(report, meta = {}, listings = original.listings, stored = null, extra = {}) {
  const nodes = new Map();
  const handlers = {};
  const windowHandlers = {};
  function element() {
    const attrs = {}, on = {};
    let html = '', value = '';
    return { textContent: '', hidden: true, style: { setProperty() {} }, children: [],
      // 선택 칸(select)은 선택지를 다시 채우면 첫 항목으로 돌아가고, 없는 값은 고를 수 없다.
      get innerHTML() { return html; },
      set innerHTML(v) { html = v; const first = /<option value="([^"]*)"/.exec(v); if (first) value = first[1]; },
      get value() { return value; },
      set value(v) { value = html.includes('<option ') && !html.includes('<option value="' + v + '"') ? '' : v; },
      classList: { add() {}, remove() {}, toggle() {} },
      setAttribute(k, v) { attrs[k] = String(v); }, removeAttribute(k) { delete attrs[k]; }, getAttribute(k) { return k in attrs ? attrs[k] : ''; },
      addEventListener(type, fn) { on[type] = fn; }, fire(type) { on[type]({ target: this }); }, querySelectorAll() { return []; },
      getBoundingClientRect() { return { bottom: 500 }; }, focus() {}, scrollIntoView() {} };
  }
  const document = {
    querySelector(selector) { if (!nodes.has(selector)) nodes.set(selector, element()); return nodes.get(selector); },
    querySelectorAll() { return []; },
    addEventListener(type, fn) { handlers[type] = fn; }, body: element(), activeElement: null
  };
  const window = { __CHEONGYAK_DATA__: { meta: { ...original.meta, ...meta }, listings },
    CheongyakEligibility: require('../app.js'),
    innerWidth: 390, innerHeight: 844, addEventListener(type, fn) { windowHandlers[type] = fn; }, ...(extra.window || {}) };
  const context = { document, window, console, Date: dateAt(TEN), setTimeout, clearTimeout,
    requestAnimationFrame(fn) { fn(); }, localStorage: { getItem(key) { return key === 'cheongyakddak:v4' && stored ? JSON.stringify(stored) : null; }, setItem() {} },
    fetch: async () => { if (report === null) throw Error('network'); return { ok: true, json: async () => report }; } };
  Object.assign(context, extra.context || {});
  vm.runInNewContext(source, context, { filename: 'app.js' });
  await new Promise(resolve => setImmediate(resolve));
  return { nodes, window: windowHandlers, clickId(id) {
    handlers.click({ target: { id, closest(selector) { return selector === '#' + id ? {} : null; } } });
  }, openCard(id) {
    handlers.click({ target: { closest(selector) {
      return selector === '.card' ? { getAttribute() { return id; } } : null;
    } } });
  }, click(attr, value) {
    handlers.click({ target: { closest(selector) {
      return selector === '[' + attr + ']' ? { getAttribute() { return value; } } : null;
    } } });
  }, clickSeg(name, value) {
    const attrs = { 'data-seg': name, 'data-value': value };
    handlers.click({ target: { closest(selector) {
      return selector === '[data-seg]' ? { getAttribute(k) { return attrs[k]; } } : null;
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
  assert.match(html, /내 조건과 비교/);
  assert.match(html, /공고문 5쪽에서 확인/);
  assert.match(html, /#page=5/);
  assert.match(html, /<b>신청 제한<\/b><span>추가 확인 필요<\/span>/);
});

test('unknown eligibility stays visible and is not classified as failed', async () => {
  const listing = { ...original.listings[0], verified: false, requiredDeposit: null, eligibilityStatus: 'needs_review' };
  const view = await render({ status: 'not_configured' }, {}, [listing]);
  assert.match(view.nodes.get('#cards').innerHTML, /공고문 확인 필요/);
  assert.doesNotMatch(view.nodes.get('#cards').innerHTML, /조건 부합|조건 미달/);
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
  return { ...original.listings[0], id, name, verified: true, eligibilityStatus: 'auto_review', types: [{ label: '059.7100A' }],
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
  assert.match(nodes.get('#condGo').innerHTML, /0\/6 입력/);
});

test('a relaxed rental tells owners on the card which homes are fine instead of only naming the condition', async () => {
  const eased = autoListing('a', '익산 국민임대 자격완화', '전북');
  eased.eligibility.checks.housing = { kind: 'none_relaxed', page: 5, quote: '해당지역(익산시) 또는 연접지역에 주택이 없을 경우 허용' };
  const { nodes } = await render({ status: 'not_configured' }, {}, [eased], { housing: '1주택', residence: '전북', depositWon: 3000000, householder: '세대주', favs: [], filter: 'all' });
  const html = nodes.get('#cards').innerHTML;
  assert.match(html, /집이 있어도 이 지역과 이웃 지역에 없으면 신청할 수 있어요\./);
  assert.doesNotMatch(html, /공고문 확인 필요: 주택 수|자세한 기준은/);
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
  assert.match(view.nodes.get('#cards').innerHTML, /거주지: 부산에 사는 사람만 신청할 수 있어요/);
});

test('partial input names only the conditions still to enter', async () => {
  const profile = { housing: '무주택', residence: '서울', favs: [] };
  const { nodes } = await render({ status: 'not_configured' }, {}, [autoListing('a', '서울 공고', '서울')], profile);
  const html = nodes.get('#cards').innerHTML;
  assert.match(html, /입력하면 확인돼요: 세대주/);
  assert.match(html, /부합: 주택 수 · 거주지 · 청약통장/);
  assert.equal(nodes.get('#eligibleCount').textContent, 1);
});

test('interest regions narrow or reorder the list', async () => {
  const two = [
    { ...original.listings[0], id: 'g-1', name: '경기 공고', region: '경기', applyEnd: kstToday(3) },
    { ...original.listings[0], id: 's-1', name: '서울 공고', region: '서울', applyEnd: kstToday(20) }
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
  const visit = JSON.stringify({ id: 'o-1', at: TEN - 5 * 60 * 1000, asked: 0 });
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
  const visit = JSON.stringify({ id: 'o-1', at: TEN - 10 * 1000, asked: 0 });
  const view = await render({ status: 'ok' }, {}, [open], null, {
    context: { localStorage: { getItem(k) { return k === 'cheongyakddak:visit' ? visit : null; }, setItem() {}, removeItem() {} } }
  });
  assert.notEqual(view.nodes.get('#appliedAsk')?.hidden, false);
});

test('special supply shows on cards, in the drawer, and the filter; terms open a popover', async () => {
  const stamp = new Date().toISOString();
  const listing = { ...original.listings[0], category: 'apt', verified: true, publicHousing: true, specialUnits: { newlywed: 12, multiChild: 0, total: 12 },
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
  const profile = { housing: '무주택', residence: '서울', depositWon: 3000000, householder: '세대주', age: 30, marriage: '미혼', favs: [] };
  const { nodes } = await render({ status: 'not_configured' }, {}, [autoListing('a', '서울 공고', '서울')], profile);
  const html = nodes.get('#condGo').innerHTML;
  assert.match(html, /6\/6/);
  assert.match(html, /무주택 · 서울 · 세대주 · 만 30세 · 미혼 · 예치금 300만/);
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

test('LH notices say where to go when they do not take internet applications, and where to get help when they do', async () => {
  const make = (id, extra) => ({ ...autoListing(id, id + ' 예비입주자 모집', '전북'), origin: 'lh', category: 'lh_rent', supplyType: '영구임대', priceMin: null, ...extra });
  const office = '전북특별자치도 익산시 선화로3길 16-10(모현동1가) 5층';
  const view = await render({ status: 'ok' }, {}, [
    make('lh1', { applyWay: 'center', applyTel: '063-531-5136', applyGuide: ['신청장소 : 거주지 <b>행정복지센터</b>'] }),
    make('lh2', { applyWay: 'onsite', applyPlace: office }),
    make('lh3', { applyWay: 'post', applyPlace: '서울시 양천구 목동로1길 24' }),
    make('lh4', { applyWay: 'contract' }),
    make('lh5', { applyWay: 'both', applyPlace: office, applyPlaceDates: ['2026-12-29', '2026-12-29'] }),
    make('lh6', { applyWay: 'net', applyPlace: office }),
    make('lh7', { applyWay: 'net', applyGuide: ['청약신청은 인터넷으로 가능합니다.'] })
  ], full);
  const chips = [...view.nodes.get('#cards').innerHTML.matchAll(/chip-method">([^<]+)</g)].map((m) => m[1]);
  assert.deepEqual(chips.sort(), ['우편접수', '주민센터 접수', '현장계약', '현장접수']);
  const drawer = (id) => { view.openCard(id); return view.nodes.get('#drawer').innerHTML; };
  const center = drawer('lh1');
  assert.match(center, /사는 곳 주민센터에서 신청/);
  assert.match(center, /주민등록이 된 동네의 주민센터/);
  assert.match(center, /tel:0635315136/);
  assert.match(center, /거주지 &lt;b&gt;행정복지센터/);
  assert.doesNotMatch(center, /LH 청약플러스에서 (신청|공고·신청)/);
  const onsite = drawer('lh2');
  assert.match(onsite, /인터넷으로 신청할 수 없어요/);
  assert.ok(onsite.includes('map.kakao.com/link/search/' + encodeURIComponent('전북특별자치도 익산시 선화로3길 16-10') + '"'));
  assert.match(drawer('lh3'), /서류 보낼 곳<\/dt><dd>서울시 양천구 목동로1길 24<\/dd>/);
  assert.match(drawer('lh4'), /직접 가서 남은 집 가운데 골라 계약해요[\s\S]*장소와 시간은 공고문에 적혀 있어요/);
  assert.match(drawer('lh5'), /LH 청약플러스에서 신청[\s\S]*인터넷 신청이 어려운 분은 12\/29\(화\)에 여기서도 신청할 수 있어요/);
  assert.match(drawer('lh6'), /신청은 인터넷으로 받아요[\s\S]*LH 접수처/);
  assert.doesNotMatch(drawer('lh7'), /apply-place/);
});

test('a rental whose monthly rent was not found says so instead of looking rent-free', async () => {
  const L = { ...autoListing('lh2', '청년 매입임대', '경기'), origin: 'lh', category: 'lh_rent', priceMin: null, rent: { deposit: [1000000, 2000000], monthly: null } };
  const view = await render({ status: 'ok' }, {}, [L]);
  assert.match(view.nodes.get('#cards').innerHTML, /보증금 100만~200만 · 월세는 공고문 확인/);
});

const full = { housing: '무주택', residence: '서울', depositWon: 15000000, account: '24', householder: '세대주', age: 30, marriage: '미혼', children: '0', traitsDone: true };
const names = (html) => [...html.matchAll(/class="card-link"[^>]*>([^<]+)</g)].map((m) => m[1]);

test('listings whose application period ended leave the list but stay with favourites', async () => {
  const over = { ...original.listings[0], id: 'ah1', name: '끝난 공고', applyStart: kstToday(-9), applyEnd: kstToday(-3), winnersDate: kstToday(4) };
  const live = { ...original.listings[0], id: 'ah2', name: '진행 중 공고' };
  const view = await render({ status: 'ok' }, {}, [over, live], { favs: ['ah1'] });
  assert.deepEqual(names(view.nodes.get('#cards').innerHTML), ['진행 중 공고']);
  assert.equal(view.nodes.get('#eligibleCount').textContent, 1);
  view.clickFilter('fav');
  assert.deepEqual(names(view.nodes.get('#cards').innerHTML), ['끝난 공고']);
  assert.match(view.nodes.get('#cards').innerHTML, /verdict-idle">접수 마감/);
  view.openCard('ah1');
  assert.match(view.nodes.get('#drawer').innerHTML, /접수가 끝난 공고예요/);
});

test('a favourite that dropped out of the data is restored from this device until 30 days after the winners date', async () => {
  const gone = { ...original.listings[0], id: 'ah1', name: '내려간 공고', applyEnd: kstToday(-3), winnersDate: kstToday(4) };
  const old = { ...gone, id: 'ah9', name: '오래된 공고', winnersDate: kstToday(-31) };
  const store = storage({ 'cheongyakddak:v4': JSON.stringify({ favs: ['ah1', 'ah9'], applied: { ah1: kstToday(-4) } }),
    'cheongyakddak:kept': JSON.stringify({ ah1: gone, ah9: old, ah7: { ...gone, id: 'ah7', name: '담지 않은 공고' } }) });
  const view = await render({ status: 'ok' }, {}, original.listings, null, { context: { localStorage: store } });
  assert.deepEqual(names(view.nodes.get('#cards').innerHTML), ['테스트 공고']);
  view.clickFilter('fav');
  assert.deepEqual(names(view.nodes.get('#cards').innerHTML), ['내려간 공고']);
  assert.deepEqual(Object.keys(JSON.parse(store.data['cheongyakddak:kept'])), ['ah1']);
  view.clickFilter('applied');
  assert.equal(view.nodes.get('#eligibleCount').textContent, 1);
});

test('search ignores spacing, accepts words in any order and common other names', async () => {
  const listings = [
    { ...original.listings[0], id: 's1', name: '더루나스535', region: '광주', district: '광주광역시 북구 용두동', builder: '한울건설' },
    { ...original.listings[0], id: 's2', name: '고촌센트럴자이', region: '경기', district: '경기도 김포시 고촌읍', supplyType: '무순위·잔여세대', category: 'remndr' },
    { ...original.listings[0], id: 's3', name: '청년 전세임대', region: '전국', supplyType: '전세임대', category: 'lh_rent', origin: 'lh' }];
  const view = await render({ status: 'ok' }, {}, listings, null, { context: { setTimeout(fn) { fn(); return 0; } } });
  const search = (q) => { const el = view.nodes.get('#searchInput'); el.value = q; el.fire('input'); return names(view.nodes.get('#cards').innerHTML); };
  assert.deepEqual(search('더 루나스'), ['더루나스535']);
  assert.deepEqual(search('자이 김포'), ['고촌센트럴자이']);
  assert.deepEqual(search('줍줍'), ['고촌센트럴자이']);
  assert.deepEqual(search('LH 전세'), ['청년 전세임대']);
  assert.deepEqual(search('한울건설'), ['더루나스535']);
  assert.deepEqual(search('없는 이름'), []);
  assert.match(view.nodes.get('#cards').innerHTML, /검색 결과가 없어요/);
  assert.equal(search('').length, 3);
});

test('sorting by price, deposit and units puts listings without that number last and is remembered', async () => {
  const store = storage({});
  const listings = [
    { ...original.listings[0], id: 'p1', name: '비싼 분양', priceMin: 90000, priceMax: 95000, units: 10 },
    { ...original.listings[0], id: 'p2', name: '싼 분양', priceMin: 30000, priceMax: 35000, units: 500 },
    { ...original.listings[0], id: 'p3', name: '공공임대', category: 'lh_rent', origin: 'lh', rent: { deposit: [5000000, 9000000], monthly: null } }];
  const view = await render({ status: 'ok' }, {}, listings, null, { context: { localStorage: store } });
  const sort = (v) => { const el = view.nodes.get('#sortSel'); el.value = v; el.fire('change'); return names(view.nodes.get('#cards').innerHTML); };
  assert.deepEqual(sort('price'), ['싼 분양', '비싼 분양', '공공임대']);
  assert.equal(sort('rent')[0], '공공임대');
  assert.deepEqual(sort('units').slice(0, 2), ['싼 분양', '비싼 분양']);
  assert.equal(JSON.parse(store.data['cheongyakddak:v4']).sort, 'units');
});

test('a notice covering several provinces shows under each of them, and nationwide ones under any', async () => {
  const listings = [
    { ...original.listings[0], id: 'm1', name: '대전충남 공고', region: '대전', regions: ['대전', '충남'] },
    { ...original.listings[0], id: 'm2', name: '전국 공고', region: '전국', regions: ['전국'] },
    { ...original.listings[0], id: 'm3', name: '경기 공고', region: '경기' }];
  const view = await render({ status: 'ok' }, {}, listings, { interestRegions: ['충남'], regionMode: 'only' });
  assert.deepEqual(names(view.nodes.get('#cards').innerHTML).sort(), ['대전충남 공고', '전국 공고']);
  assert.match(view.nodes.get('#cards').innerHTML, /chip-region">대전·충남</);
});

const aptListing = (id, name, steps, extra = {}) => ({ ...autoListing(id, name, '서울'), category: 'apt', region: '서울', address: '서울특별시 동대문구 장안동', houseSecd: '01',
  applyStart: steps[0].start, applyEnd: steps[steps.length - 1].end, winnersDate: kstToday(12), steps,
  specialStart: steps[0].start, specialEnd: steps[0].end, specialUnits: { newlywed: 5, total: 5 }, ...extra });
function withRank(L) {
  L.eligibility.checks.deposit = { kind: 'minimum', amountWon: 3000000, page: 3, quote: '가입하여 12개월이 경과하고 예치금액 이상인 분' };
  return L;
}
const day = (key, n, area) => ({ key, start: kstToday(n), end: kstToday(n), ...(area ? { area } : {}) });

test('apartment cards show each application step and my own day', async () => {
  const L = withRank(aptListing('ap1', '단계 아파트', [day('special', -1), day('rank1', 0, 'local'), day('rank1', 1, 'other'), day('rank2', 2)]));
  let view = await render({ status: 'ok' }, {}, [L], full);
  let html = view.nodes.get('#cards').innerHTML;
  assert.match(html, /오늘이 내 접수일이에요 \(1순위 해당지역\(서울\)\)/);
  assert.match(html, /is-today is-mine"><span>1순위 해당<\/span><b>오늘/);
  assert.match(html, /data-apply/);
  view.openCard('ap1');
  assert.match(view.nodes.get('#drawer').innerHTML, /오늘 17:30까지/);
  assert.match(view.nodes.get('#drawer').innerHTML, /내 접수일<\/em>/);
  assert.doesNotMatch(view.nodes.get('#drawer').innerHTML, /계속 살았을 때 날짜/);
  // 해당지역에 거주 기간 조건이 있으면, 기간이 모자랄 때 신청하는 날도 함께 알려 준다
  const long = { ...L, eligibility: { ...L.eligibility, manualChecks: [{ label: '해당지역 우선', note: '서울특별시 2년 이상 계속 거주자가 우선합니다.', page: 3 }] } };
  view = await render({ status: 'ok' }, {}, [long], full);
  view.openCard('ap1');
  assert.match(view.nodes.get('#drawer').innerHTML, /서울에 2년 이상 계속 살았을 때 날짜예요\. 아니라면 1순위 기타지역 [^<]+에 신청하세요/);
  // 내 순위의 날이 아니면 오늘 접수 중인 단계가 있어도 신청 버튼을 띄우지 않는다
  view = await render({ status: 'ok' }, {}, [L], { ...full, account: '0' });
  html = view.nodes.get('#cards').innerHTML;
  assert.match(html, /내 접수일: 2순위/);
  assert.doesNotMatch(html, /data-apply/);
});

test('second-rank listings are labelled as such on the card and in the drawer', async () => {
  const L = { ...withRank(aptListing('ap1', '민영 아파트', [day('special', 0), day('rank1', 1), day('rank2', 2)])), publicHousing: false };
  let view = await render({ status: 'ok' }, {}, [L], { ...full, depositWon: 1000000 });
  let html = view.nodes.get('#cards').innerHTML;
  assert.match(html, /✓ 2순위로 신청 가능/);
  assert.match(html, /예치금이 모자라 1순위가 아니에요/);
  assert.doesNotMatch(html, /부합: [^<]*청약통장/);
  assert.match(html, /내 접수일: 2순위/);
  view.openCard('ap1');
  html = view.nodes.get('#drawer').innerHTML;
  assert.match(html, /✓ 2순위로 신청할 수 있어요<\/p><p class="dv-line">i 1순위 신청자가 많으면 2순위는 뽑지 않을 수 있어요/);
  assert.match(html, /<b>청약통장<\/b><span>2순위<\/span>/);
  view = await render({ status: 'ok' }, {}, [L], { ...full, account: '0' });
  view.openCard('ap1');
  assert.match(view.nodes.get('#drawer').innerHTML, /✓ 2순위로 신청할 수 있어요<\/p><p class="dv-line">i 통장: /);
  view = await render({ status: 'ok' }, {}, [L], full);
  assert.match(view.nodes.get('#cards').innerHTML, /✓ 입력 조건 부합/);
});

test('an apartment whose day for me has passed says so and sinks below the ones still open to me', async () => {
  const missed = withRank(aptListing('ap1', '지나간 아파트', [day('special', -2), day('rank1', -1), day('rank2', 0)]));
  const next = withRank(aptListing('ap2', '다가오는 아파트', [day('special', 0), day('rank1', 1), day('rank2', 2)]));
  const view = await render({ status: 'ok' }, {}, [missed, next], full);
  const html = view.nodes.get('#cards').innerHTML;
  assert.deepEqual(names(html), ['다가오는 아파트', '지나간 아파트']);
  assert.match(html, /내 접수일\(1순위\)은 [^<]+에 지났어요/);
});

test('listings that only need more input offer those inputs with counts', async () => {
  const senior = autoListing('q1', '고령자 임대', '서울');
  senior.eligibility.checks.age = { kind: 'range', minAge: 65, maxAge: 0, page: 1, quote: '만 65세 이상' };
  const view = await render({ status: 'ok' }, {}, [senior, autoListing('q2', '서울 공고', '서울')], { housing: '무주택', residence: '서울', householder: '세대주', depositWon: 0 });
  view.clickFilter('unknown');
  const html = view.nodes.get('#cards').innerHTML;
  assert.match(html, /조건을 더 넣으면 <b>1건<\/b>/);
  assert.match(html, /data-ask="age">나이 <span>1건/);
  assert.match(html, /조건을 더 넣으면 확인돼요/);
  view.openCard('q1');
  assert.match(view.nodes.get('#drawer').innerHTML, /나이: 만 65세 이상만 신청할 수 있어요\./);
  assert.match(view.nodes.get('#drawer').innerHTML, /data-ask="age">나이 넣기/);
});

function router(hash = '') {
  const log = [];
  const location = { hash, origin: 'https://example.test', pathname: '/', search: '', protocol: 'http:', hostname: 'localhost' };
  return { log, location, history: {
    pushState(s, t, url) { log.push(['push', url]); location.hash = url; },
    replaceState(s, t, url) { log.push(['replace', url]); location.hash = url[0] === '#' ? url : ''; },
    back() { log.push(['back']); location.hash = ''; } } };
}
test('a shared link opens its listing, and the back button closes the detail instead of leaving', async () => {
  let r = router('#fixture-1');
  let view = await render({ status: 'ok' }, {}, original.listings, null, { context: { location: r.location, history: r.history } });
  assert.equal(view.nodes.get('#drawer').hidden, false);
  assert.match(view.nodes.get('#drawer').innerHTML, /테스트 공고/);
  assert.deepEqual(r.log, []);
  r = router();
  view = await render({ status: 'ok' }, {}, original.listings, null, { context: { location: r.location, history: r.history } });
  view.openCard('fixture-1');
  assert.deepEqual(r.log, [['push', '#fixture-1']]);
  r.location.hash = '';
  view.window.popstate();
  assert.equal(view.nodes.get('#drawer').hidden, true);
  view.openCard('fixture-1');
  view.clickId('backdrop');
  assert.equal(view.nodes.get('#drawer').hidden, true);
  assert.deepEqual(r.log.pop(), ['back']);
});
test('a shared link to a listing that is gone explains itself', async () => {
  const r = router('#ah2020000001');
  const view = await render({ status: 'ok' }, {}, original.listings, null, { context: { location: r.location, history: r.history } });
  assert.match(view.nodes.get('#toast').textContent, /목록에서 내려간 공고/);
});

test('clearing my conditions takes two taps and keeps favourites', async () => {
  const store = storage({ 'cheongyakddak:v4': JSON.stringify({ ...full, members: 3, income: 620, favs: ['fixture-1'] }) });
  const view = await render({ status: 'ok' }, {}, original.listings, null, { context: { localStorage: store } });
  view.clickId('resetBtn');
  assert.match(view.nodes.get('#resetBtn').textContent, /한 번 더/);
  assert.equal(JSON.parse(store.data['cheongyakddak:v4']).housing, '무주택');
  view.clickId('resetBtn');
  const saved = JSON.parse(store.data['cheongyakddak:v4']);
  assert.equal(saved.housing, '');
  assert.equal(saved.depositWon, null);
  assert.equal(saved.traitsDone, false);
  assert.deepEqual([saved.members, saved.income], [null, null]);
  assert.deepEqual(saved.favs, ['fixture-1']);
});

test('tapping a chosen answer again clears it, and picking any trait answers the rest', async () => {
  const store = storage({});
  const view = await render({ status: 'ok' }, {}, original.listings, null, { context: { localStorage: store } });
  const saved = () => JSON.parse(store.data['cheongyakddak:v4']);
  view.click('data-region', '서울');
  assert.equal(saved().residence, '서울');
  view.click('data-region', '서울');
  assert.equal(saved().residence, '');
  view.click('data-sp', 'student');
  assert.equal(saved().traitsDone, true);
  view.click('data-sp', 'student');
  assert.equal(saved().traitsDone, false);
  view.click('data-sp-none', '');
  assert.equal(saved().traitsDone, true);
  assert.match(view.nodes.get('#spSummary').textContent, /해당 항목 없음/);
});

test('application hours say "today until 17:30" only on the last day', async () => {
  const L = { ...autoListing('t1', '무순위 공고', '서울'), category: 'remndr', houseSecd: '04', supplyType: '무순위·잔여세대' };
  let view = await render({ status: 'ok' }, {}, [L], full);
  view.openCard('t1');
  assert.match(view.nodes.get('#drawer').innerHTML, /접수 시간 09:00~17:30/);
  view = await render({ status: 'ok' }, {}, [{ ...L, applyEnd: kstToday() }], full);
  view.openCard('t1');
  assert.match(view.nodes.get('#drawer').innerHTML, /오늘 17:30까지/);
});

test('apartment types show net area, general and special units, and price per pyeong', async () => {
  const L = { ...autoListing('ty', '주택형 공고', '서울'), category: 'apt', types: [
    { label: '059.9958A', area: 59.99, supplyArea: 82.1, general: 11, special: 10, units: 21, price: 116310 },
    { label: '104.9900', area: 104.99, supplyArea: 140, general: 14, special: 2, units: 16, price: 149330 }] };
  L.eligibility.checks.deposit = { kind: 'standard_table', page: 3, quote: '지역별 면적별 예치금액' };
  const view = await render({ status: 'ok' }, {}, [L], { ...full, depositWon: 3000000 });
  view.openCard('ty');
  const html = view.nodes.get('#drawer').innerHTML;
  assert.match(html, /59A <small>전용 59\.99㎡/);
  assert.match(html, /<th>일반<\/th><th>특별<\/th>/);
  assert.match(html, /3\.3㎡당 4,683만/);
  assert.match(html, /d-need">1순위 예치금 300만/);
  assert.match(html, /d-need is-short">1순위 예치금 1,000만/);
});

test('after 17:30 on the last day an applyhome listing counts as closed, and the next step is what I wait for', async () => {
  const last = { ...autoListing('e1', '오늘 끝난 공고', '서울'), category: 'remndr', houseSecd: '04', supplyType: '무순위·잔여세대', applyEnd: kstToday() };
  const lh = { ...last, id: 'e2', name: 'LH 공고', origin: 'lh', category: 'lh_rent', supplyType: '행복주택' };
  lh.eligibility = { ...last.eligibility, checks: { ...last.eligibility.checks, target: { kind: 'not_required', basis: 'absent', page: 0, quote: '' } } };
  const steps = withRank(aptListing('e3', '단계 아파트', [day('special', 0), day('rank1', 1), day('rank2', 2)]));
  const evening = { context: { Date: dateAt(clockAt('18:00')) } };
  let view = await render({ status: 'ok' }, {}, [last, lh, steps], full, evening);
  view.clickFilter('all');
  let html = view.nodes.get('#cards').innerHTML;
  assert.deepEqual(names(html).sort(), ['LH 공고', '단계 아파트']);          // LH는 적힌 마감 시각이 없으면 그날 안에는 받는 것으로 본다
  assert.match(html, /내일 접수/);
  assert.match(html, /is-past"><span>특별/);
  view = await render({ status: 'ok' }, {}, [{ ...lh, closeTime: '16:10' }], full, evening);
  view.clickFilter('all');
  assert.equal(view.nodes.get('#eligibleCount').textContent, 0);
  // 오전에는 셋 다 접수 중이다
  view = await render({ status: 'ok' }, {}, [last, lh, steps], full);
  view.clickFilter('all');
  assert.equal(view.nodes.get('#eligibleCount').textContent, 3);
});

test('an LH public-sale notice listed on applyhome sends people to LH and shows the LH days', async () => {
  const L = { ...autoListing('ah5', '시흥거모 공공분양주택', '서울'), category: 'apt', houseSecd: '01', publicHousing: true, applySite: 'lh',
    lhUrl: 'https://apply.lh.or.kr/lhapply/x?panId=1', detailUrl: 'https://www.applyhome.co.kr/detail', applyStart: kstToday(0), applyEnd: kstToday(1),
    openTime: '10:00', closeTime: '17:00', specialStart: kstToday(0), specialEnd: kstToday(0), specialUnits: { newlywed: 3, total: 3 },
    steps: [{ key: 'pre', start: kstToday(-9), end: kstToday(-8) }, day('special', 0), day('general', 1)] };
  const view = await render({ status: 'ok' }, {}, [L], { ...full, marriage: '예비', account: '' });
  const card = view.nodes.get('#cards').innerHTML;
  assert.doesNotMatch(card, /청약홈에서 신청/);
  assert.doesNotMatch(card, /사전청약/);
  assert.match(card, /오늘은 특별공급\(신혼부부\) 접수일이에요/);
  view.openCard('ah5');
  const html = view.nodes.get('#drawer').innerHTML;
  assert.match(html, /href="https:\/\/apply\.lh\.or\.kr\/lhapply\/x\?panId=1"[^>]*>\s*<span class="apply-cta-label">LH 청약플러스에서 공고·신청 보기/);
  assert.match(html, /오늘 17:00까지 · LH 청약플러스에서 신청/);
  assert.match(html, /사전청약 당첨자/);
  assert.match(html, /마지막 날 17:00에 끝나요/);
  assert.doesNotMatch(html, /data-ah-login/);
  // 청약홈도 LH도 아닌 곳에서 받는 공고는 어디라고 말하지 않는다
  const other = { ...L, id: 'ah6', applySite: 'other', lhUrl: undefined, steps: undefined };
  const v2 = await render({ status: 'ok' }, {}, [other], full);
  v2.openCard('ah6');
  assert.match(v2.nodes.get('#drawer').innerHTML, /신청하는 곳은 공고문 확인/);
  assert.doesNotMatch(v2.nodes.get('#drawer').innerHTML, /data-ah-login|LH 청약플러스에서/);
});

test('favourites warn about my own application day, not just the first and last day of the notice', async () => {
  const L = withRank(aptListing('f1', '관심 아파트', [day('special', 0), day('rank1', 1), day('rank2', 2)]));
  const view = await render({ status: 'ok' }, {}, [L], { ...full, favs: ['f1'] });
  assert.match(view.nodes.get('#alertBanner').innerHTML, /<b>내일 1순위 접수<\/b> 관심 아파트/);
  assert.doesNotMatch(view.nodes.get('#alertBanner').innerHTML, /특별공급/);
});

test('household size and monthly income are optional, stay on the device, and are compared with rental limits', async () => {
  const store = storage({ 'cheongyakddak:v4': JSON.stringify(full) });
  const saved = () => JSON.parse(store.data['cheongyakddak:v4']);
  const rental = { ...autoListing('r1', '행복주택 공고', '서울'), category: 'lh_rent', origin: 'lh', supplyType: '행복주택', announceDate: '2026-12-10' };
  rental.eligibility = { ...rental.eligibility, checks: { ...rental.eligibility.checks, target: { kind: 'not_required', basis: 'absent', page: 0, quote: '' } },
    manualChecks: [{ label: '소득 기준', note: '도시근로자 월평균소득 100% 이하(1인 120%, 2인 110%)여야 합니다.', page: 4 }, { label: '자산 기준', note: '총자산 25,100만원 이하여야 합니다.', page: 4 }] };
  const view = await render({ status: 'ok' }, {}, [rental], null, { context: { localStorage: store } });
  const type = (sel, value) => { const input = view.nodes.get(sel); input.value = value; input.fire('input'); return input; };
  view.clickFilter('all');
  assert.match(view.nodes.get('#cards').innerHTML, /소득·자산 기준이 있어요. 월 소득을 넣으면 소득은 바로 비교해 드려요/);
  assert.match(view.nodes.get('#incomeResult').textContent, /둘 다 넣으면/);
  view.openCard('r1');
  assert.match(view.nodes.get('#drawer').innerHTML, /data-ask="income">월 소득 넣기/);

  type('#membersInput', '1');
  type('#incomeInput', '400만');
  assert.equal(view.nodes.get('#incomeInput').value, '400');
  assert.match(view.nodes.get('#incomeResult').innerHTML, /도시근로자 1인 가구 월평균소득의 <b>105%<\/b>예요.*3명 이하 가구 기준으로 <b>54%<\/b>/);
  assert.match(view.nodes.get('#spSummary').textContent, /1인 월 400만/);
  assert.match(view.nodes.get('#cards').innerHTML, /조건 모두 부합: .*소득/);
  assert.match(view.nodes.get('#cards').innerHTML, /자산·자동차 기준은 자세히에서/);
  view.openCard('r1');
  assert.match(view.nodes.get('#drawer').innerHTML, /mc-mine--pass">우리 집은 1인 가구 월평균소득의 105%라 소득 기준\(120% 이하\) 안이에요/);
  assert.deepEqual([saved().members, saved().income], [1, 400]);

  type('#incomeInput', '500');
  assert.match(view.nodes.get('#cards').innerHTML, /소득: 1인 가구 월평균소득의 132%라 소득 기준\(120% 이하\)을 넘어요/);
  type('#incomeInput', '');
  assert.equal(saved().income, null);
  assert.match(view.nodes.get('#incomeResult').textContent, /둘 다 넣으면/);
});

test('the score calculator fills in what it knows, saves on the device, and shows the score on private apartments only', async () => {
  const store = storage({ 'cheongyakddak:v4': JSON.stringify({ ...full, age: 41, marriage: '기혼7+', children: '2', youngest: '10' }) });
  const saved = () => JSON.parse(store.data['cheongyakddak:v4']);
  const apt = { ...aptListing('p1', '민영 아파트', [day('rank1', 1), day('rank2', 2)]), category: 'apt', publicHousing: false };
  apt.eligibility = { ...apt.eligibility, checks: { ...apt.eligibility.checks, deposit: { kind: 'standard_table', page: 3, quote: '지역별 면적별 예치금액' } } };
  const view = await render({ status: 'ok' }, {}, [apt, { ...apt, id: 'p2', name: '공공분양', publicHousing: true }], null, { context: { localStorage: store } });
  const pick = (sel, value) => { const el = view.nodes.get(sel); el.value = value; el.fire('change'); };
  const drawer = (id) => { view.openCard(id); return view.nodes.get('#drawer').innerHTML; };
  assert.match(view.nodes.get('#scoreFamilyHint').textContent, /배우자와 자녀만 세면 3명이에요/);
  assert.equal(view.nodes.get('#scoreAccount').value, '');            // '2년 이상'이면 몇 년인지 골라야 한다
  assert.match(drawer('p1'), /data-ask="score">가점 계산하기/);
  assert.doesNotMatch(drawer('p2'), /내 청약 가점/);
  view.clickId('scoreToggle');
  assert.equal(view.nodes.get('#scoreBody').hidden, false);
  pick('#scoreHome', '11'); pick('#scoreFamily', '3'); pick('#scoreAccount', '9'); pick('#scoreSpouse', '24');
  assert.match(view.nodes.get('#scoreResult').innerHTML, /<b>58점<\/b>.*집 없이 지낸 기간 24점 \+ 부양가족 20점 \+ 통장 14점/);
  assert.equal(view.nodes.get('#scoreSummary').textContent, '내 가점 58점');
  assert.deepEqual(saved().points, { home: 11, family: 3, years: 9, spouse: '24' });
  assert.match(drawer('p1'), /58점 \/ 84점/);
  // 다시 열어도 골라 둔 값이 칸에 그대로 보인다
  const again = await render({ status: 'ok' }, {}, [apt], null, { context: { localStorage: storage({ 'cheongyakddak:v4': store.data['cheongyakddak:v4'] }) } });
  assert.deepEqual(['#scoreHome', '#scoreFamily', '#scoreAccount', '#scoreSpouse'].map(s => again.nodes.get(s).value), ['11', '3', '9', '24']);
  // 통장 기간은 위쪽 입력과 같은 값이라 한쪽을 바꾸면 함께 바뀐다
  pick('#scoreAccount', 'a6');
  assert.equal(saved().account, '6');
  view.clickSeg('account', '24');
  assert.equal(view.nodes.get('#scoreAccount').value, '');
  view.clickSeg('housing', '1주택');
  assert.equal(view.nodes.get('#scoreHome').disabled, true);
  assert.match(view.nodes.get('#scoreHomeHint').textContent, /집이 있는 세대는 이 점수가 0점/);
  // 규제지역이 아니면 집이 있어도 가점제로 신청할 수 있고, 규제지역이면 추첨제만 된다
  const zoned = async (zone, extra) => {
    const v = await render({ status: 'ok' }, {}, [{ ...apt, zone, priceCap: true, types: [{ label: '059.9900' }, { label: '084.9900' }], ...extra }],
      { ...full, account: '24', age: 41, marriage: '기혼7+', housing: '1주택', points: { family: 3, years: 9, spouse: '24' } });
    v.openCard('p1');
    return v.nodes.get('#drawer').innerHTML;
  };
  const free = await zoned('none');
  assert.match(free, /34점 \/ 84점/);
  assert.match(free, /1순위가 몰리면 최대 40%를 가점이 높은 순서로/);
  assert.match(free, /<dt>규제<\/dt><dd>규제지역 아님 · 분양가상한제/);
  const tight = await zoned('speculative');
  assert.match(tight, /추첨제만.*투기과열지구에서 가점제로 신청할 수 없어요/);
  assert.match(tight, /규제지역\(투기과열지구\)/);
  view.clickId('resetBtn'); view.clickId('resetBtn');
  assert.deepEqual(saved().points, {});
});

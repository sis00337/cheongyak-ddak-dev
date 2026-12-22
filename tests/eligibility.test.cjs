const { test } = require('node:test');
const assert = require('node:assert/strict');
const { evaluate } = require('../app.js');
const now = new Date('2026-11-25T22:00:00+09:00');
const profile = { housing: '무주택', residence: '경기', deposit: 2000000, householder: '세대주' };
function listing(checks, extra = {}) {
  return { eligibility: { state: 'reviewed', checkedAt: now.toISOString(), validUntil: '2026-12-25',
    sourceUrl: 'https://static.applyhome.co.kr/ai/aia/getAtchmnfl.do',
    checks, manualChecks: [{ label: '추가 확인', note: '재당첨 제한·나이·세대 범위 확인' }], ...extra } };
}
const rule = (kind, extra = {}) => ({ kind, page: 5, quote: '테스트용 명시 조건', ...extra });
const checks = { housing: rule('none'), residence: rule('regions', { values: ['서울', '경기', '인천'] }),
  deposit: rule('minimum', { amountWon: 2000000 }), householder: rule('required') };

test('four scoped matches retain unverified additional requirements', () => {
  const result = evaluate(listing(checks), profile, {}, now);
  assert.equal(result.ok, true);
  assert.match(result.warns.join(' '), /재당첨 제한/);
  assert.match(result.warns.join(' '), /최종 자격/);
});
test('each definite mismatch survives other missing requirements', () => {
  const result = evaluate(listing({ housing: rule('none') }), { ...profile, housing: '1주택' }, {}, now);
  assert.equal(result.fails.length, 1);
  assert.equal(result.unknown, false);
  assert.equal(result.ok, false);
});
test('null deposit stays unknown; zero explicitly fails a minimum; equality passes', () => {
  for (const [deposit, expected] of [[null, 'unknown'], [0, 'fail'], [1999999, 'fail'], [2000000, 'pass']]) {
    assert.equal(evaluate(listing(checks), { ...profile, deposit }, {}, now).checks[2].status, expected);
  }
});
test('waived account requirement needs no input and says only that condition is waived', () => {
  const result = evaluate(listing({ deposit: rule('not_required') }), {}, {}, now);
  assert.equal(result.checks[2].status, 'not_applicable');
  assert.equal(result.unknown, true);
  assert.equal(result.ok, false);
});
test('ambiguous regional groups are unknown rather than partial matches', () => {
  assert.equal(evaluate(listing(checks), { ...profile, residence: '강원·제주' }, {}, now).checks[1].status, 'unknown');
  assert.equal(evaluate(listing(checks), { ...profile, residence: '부산' }, {}, now).checks[1].status, 'fail');
});
test('missing evidence, unknown rule types and legacy verified flags never pass', () => {
  for (const value of [{ verified: true, housingRequirement: '무관' }, listing({ housing: { kind: 'none' } }), listing({ housing: rule('guessed') })]) {
    assert.equal(evaluate(value, profile, {}, now).ok, false);
  }
});
test('expired review and stale original comparison disable all rules', () => {
  for (const extra of [{ validUntil: '2026-11-24' }, { checkedAt: '2026-11-23T00:00:00+09:00' }, { state: 'needs_review' }]) {
    const result = evaluate(listing(checks, extra), profile, {}, now);
    assert.equal(result.reviewUsable, false);
    assert.equal(result.passes.length, 0);
  }
});
test('rejected head requirement and household count use explicit input only', () => {
  assert.equal(evaluate(listing(checks), { ...profile, householder: '세대원' }, {}, now).checks[3].status, 'fail');
  assert.equal(evaluate(listing(checks), { ...profile, housing: '' }, {}, now).checks[0].status, 'unknown');
});

const { formatManwon, formatPriceRange, buildICS } = require('../app.js');

test('man-won amounts read as 억/만', () => {
  assert.equal(formatManwon(61345), '6억 1,345만 원');
  assert.equal(formatManwon(85000), '8억 5,000만 원');
  assert.equal(formatManwon(120000), '12억 원');
  assert.equal(formatManwon(9500), '9,500만 원');
  assert.equal(formatManwon(null), '');
  assert.equal(formatPriceRange(61345, 85406), '6억 1,345만 원 ~ 8억 5,406만 원');
  assert.equal(formatPriceRange(9500, 9500), '9,500만 원');
});

test('calendar export has all-day events for apply and winners dates', () => {
  const ics = buildICS([{ id: 'x1', name: '테스트, 공고', applyStart: '2026-11-30', applyEnd: '2026-12-02',
    winnersDate: '2026-12-09', detailUrl: 'https://www.applyhome.co.kr/' }], new Date('2026-11-26T00:00:00Z'));
  assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
  assert.match(ics, /END:VCALENDAR\r\n$/);
  assert.equal((ics.match(/BEGIN:VEVENT/g) || []).length, 3);
  assert.match(ics, /DTSTART;VALUE=DATE:20261202\r\nDTEND;VALUE=DATE:20261203/);
  assert.match(ics, /DTEND;VALUE=DATE:20261210/);
  assert.match(ics, /테스트\\, 공고/);
  assert.match(ics, /UID:x1-winners@cheongyak-ddak/);
  for (const line of ics.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, line);
});

test('calendar export skips listings without valid dates', () => {
  const ics = buildICS([{ id: 'x2', name: '날짜 없음', applyStart: '', applyEnd: '공고문 확인' }]);
  assert.equal((ics.match(/BEGIN:VEVENT/g) || []).length, 0);
});

test('calendar export leaves out dates already past in Korea', () => {
  const ics = buildICS([{ id: 'x3', name: '진행 중', applyStart: '2026-11-23', applyEnd: '2026-11-27', winnersDate: '2026-12-03' }],
    new Date('2026-11-26T00:00:00Z'));
  assert.doesNotMatch(ics, /x3-start/);
  assert.match(ics, /x3-end/);
});

const { standardDeposit, smallestArea } = require('../app.js');

test('standard deposit table follows residence group and smallest unit', () => {
  assert.equal(standardDeposit('서울', 59.71), 3000000);
  assert.equal(standardDeposit('부산', 101), 6000000);
  assert.equal(standardDeposit('대구', 84.9), 2500000);
  assert.equal(standardDeposit('경기', 120), 4000000);
  assert.equal(standardDeposit('제주', 140), 5000000);
  assert.equal(smallestArea({ types: [{ label: '084.9500A' }, { label: '059.7100A' }] }), 59.71);
  assert.equal(smallestArea({ types: [{ label: '오피스텔' }] }), null);
});

test('auto-analysed listing uses its evidence and computes the standard deposit', () => {
  const now = new Date('2026-11-26T09:00:00Z');
  const listing = { types: [{ label: '059.7100A' }], eligibility: { state: 'auto', checkedAt: now.toISOString(), validUntil: '2026-12-31',
    sourceUrl: 'https://static.applyhome.co.kr/x', checks: {
      housing: { kind: 'none', page: 2, quote: '무주택세대구성원' },
      residence: { kind: 'regions', values: ['서울'], page: 2, quote: '서울특별시 거주' },
      deposit: { kind: 'standard_table', page: 3, quote: '지역별 예치금액' },
      householder: { kind: 'required', page: 2, quote: '세대주' } },
    manualChecks: [{ label: '재당첨', note: '확인', page: 3 }] } };
  const ok = evaluate(listing, { housing: '무주택', residence: '서울', deposit: 3000000, householder: '세대주' }, {}, now);
  assert.equal(ok.ok, true);
  assert.equal(ok.reviewUsable, true);
  const short = evaluate(listing, { housing: '무주택', residence: '서울', deposit: 2000000, householder: '세대주' }, {}, now);
  assert.equal(short.ok, false);
  assert.match(short.fails[0].text, /예치금 100만 원 부족/);
  const odd = evaluate(listing, { housing: '무주택', residence: '서울', deposit: 1234567, householder: '세대주' }, {}, now);
  assert.match(odd.fails[0].text, /예치금 1,765,433원 부족/);
});
test('rental notice without residence limit, with age and marriage rules', () => {
  const rental = { housing: rule('none'), residence: rule('not_required'), deposit: rule('not_required'),
    householder: rule('not_required'), age: rule('range', { minAge: 19, maxAge: 39 }), marriage: rule('single') };
  const base = { housing: '무주택' };
  let result = evaluate(listing(rental), base, {}, now);
  assert.equal(result.checks.length, 6);
  assert.equal(result.checks[1].status, 'not_applicable');
  assert.equal(result.unknown, true);
  assert.ok(result.checks.find(r => r.key === 'age').needsInput);
  result = evaluate(listing(rental), { ...base, age: 30, marriage: '미혼' }, {}, now);
  assert.equal(result.ok, true);
  result = evaluate(listing(rental), { ...base, age: 40, marriage: '신혼' }, {}, now);
  assert.equal(result.fails.length, 2);
  assert.match(result.fails[0].text, /만 19~39세/);
});
test('age and marriage rows only appear when the notice defines them', () => {
  assert.equal(evaluate(listing(checks), profile, {}, now).checks.length, 4);
  const adult = evaluate(listing({ ...checks, age: rule('range', { minAge: 19, maxAge: 0 }) }), { ...profile, age: 18 }, {}, now);
  assert.equal(adult.checks[4].status, 'fail');
  assert.match(adult.checks[4].text, /만 19세 이상/);
});
test('a limit the notice does not mention (or the law waives) counts as no limit, without a quote', () => {
  const absent = { kind: 'not_required', basis: 'absent', page: 0, quote: '' };
  const law = { kind: 'not_required', basis: 'law', page: 0, quote: '' };
  const result = evaluate(listing({ ...checks, housing: absent, householder: absent, deposit: law }),
    { ...profile, housing: '2주택+', householder: '세대원' }, {}, now);
  assert.deepEqual(result.checks.map((r) => r.status), ['not_applicable', 'pass', 'not_applicable', 'not_applicable']);
  assert.match(result.checks[0].text, /제한이 없어요/);
  assert.match(result.checks[2].text, /법에 따라/);
  assert.equal(result.ok, true);
  assert.equal(result.unknown, false);
});
test('a quoteless not_required without a basis is still unknown', () => {
  const result = evaluate(listing({ ...checks, housing: { kind: 'not_required', page: 0, quote: '' } }), profile, {}, now);
  assert.equal(result.checks[0].status, 'unknown');
});

/* ── 특별공급 ── */
const special = (units, info = {}, extra = {}) => ({ ...listing(checks, { specialSupply: info }), category: 'apt', specialUnits: units, ...extra });
const kinds = (r) => Object.fromEntries(r.special.offered.map((o) => [o.key, o.status]));
test('special supply types come from unit counts; zero means the type is absent', () => {
  const r = evaluate(special({ newlywed: 10, multiChild: 0, firstLife: 5, total: 15 }), profile, {}, now);
  assert.deepEqual(r.special.offered.map((o) => o.key), ['newlywed', 'firstLife']);
  assert.ok(r.special.absent.includes('다자녀가구'));
  assert.equal(r.special.offered[0].units, 10);
});
test('newlywed supply: private housing takes only couples married within 7 years', () => {
  const L = special({ newlywed: 10 });
  const status = (p) => kinds(evaluate(L, { ...profile, ...p }, {}, now)).newlywed;
  assert.equal(status({ marriage: '신혼' }), 'pass');
  assert.equal(status({ marriage: '예비' }), 'fail');
  assert.equal(status({ marriage: '기혼7+' }), 'fail');
  assert.equal(status({ marriage: '미혼' }), 'fail');
  assert.equal(status({}), 'unknown');
  assert.match(evaluate(L, { ...profile, marriage: '예비' }, {}, now).special.offered[0].rows[0].text, /공공분양에서 신청/);
  // 특별공급은 무주택세대구성원만: 집이 있으면 신혼부부여도 해당 없음
  assert.equal(status({ housing: '1주택', marriage: '신혼' }), 'fail');
});
test('newlywed supply: public sale also takes engaged couples and families with a child aged 6 or under', () => {
  const L = special({ newlywed: 10 }, {}, { publicHousing: true });
  const status = (p) => kinds(evaluate(L, { ...profile, ...p }, {}, now)).newlywed;
  assert.equal(status({ marriage: '예비' }), 'pass');
  assert.equal(status({ marriage: '신혼' }), 'pass');
  assert.equal(status({ marriage: '기혼7+', children: '1', youngest: '6' }), 'pass');
  assert.equal(status({ marriage: '기혼7+', children: '1', youngest: '9' }), 'fail');
  assert.equal(status({ marriage: '기혼7+', children: '1' }), 'unknown');
  assert.equal(status({ marriage: '기혼7+', children: '0' }), 'fail');
  assert.equal(status({ marriage: '미혼', children: '1', youngest: '2', special: { singleParent: true } }), 'pass');
  assert.equal(status({ marriage: '미혼', children: '0' }), 'fail');
});
test('multi-child needs two minor children; checkbox types are unknown until the user starts the section', () => {
  const L = special({ multiChild: 3, firstLife: 4, oldParent: 2, newborn: 1 });
  let r = evaluate(L, profile, {}, now);
  assert.deepEqual(kinds(r), { newborn: 'unknown', firstLife: 'unknown', multiChild: 'unknown', oldParent: 'unknown' });
  // 자녀 수만 골랐으면 막내 나이와 '해당하는 것'은 아직 모른다
  r = evaluate(L, { ...profile, children: '1' }, {}, now);
  assert.deepEqual(kinds(r), { newborn: 'unknown', firstLife: 'unknown', multiChild: 'fail', oldParent: 'unknown' });
  assert.deepEqual(r.special.offered.map((o) => o.rows[0].ask), ['youngest', 'traits', undefined, 'traits']);
  r = evaluate(L, { ...profile, children: '1', youngest: '6', traitsDone: true }, {}, now);
  assert.deepEqual(kinds(r), { newborn: 'fail', firstLife: 'fail', multiChild: 'fail', oldParent: 'fail' });
  r = evaluate(L, { ...profile, children: '2', youngest: '9', special: { firstLife: true, oldParent: true } }, {}, now);
  assert.deepEqual(kinds(r), { newborn: 'fail', firstLife: 'pass', multiChild: 'pass', oldParent: 'pass' });
  assert.equal(kinds(evaluate(L, { ...profile, children: '1', youngest: '2' }, {}, now)).newborn, 'pass');
  assert.deepEqual(r.special.eligible.map((o) => o.key), ['firstLife', 'multiChild', 'oldParent']);
  // 노부모 부양은 세대주만
  r = evaluate(L, { ...profile, householder: '세대원', children: '0', special: { oldParent: true } }, {}, now);
  assert.equal(kinds(r).oldParent, 'fail');
});
test('youth supply needs age 19-39 and unmarried', () => {
  const L = special({ youth: 20 });
  assert.equal(kinds(evaluate(L, { ...profile, age: 30, marriage: '미혼' }, {}, now)).youth, 'pass');
  assert.equal(kinds(evaluate(L, { ...profile, age: 41, marriage: '미혼' }, {}, now)).youth, 'fail');
  assert.equal(kinds(evaluate(L, { ...profile, age: 30, marriage: '신혼' }, {}, now)).youth, 'fail');
  assert.equal(kinds(evaluate(L, { ...profile, marriage: '미혼' }, {}, now)).youth, 'unknown');
});
test('notice analysis can add types, requirements and evidence when unit counts are missing', () => {
  const info = { newborn: { offered: 'yes', page: 7, quote: '신생아 특별공급 30세대', housing: 'none',
    requirements: [{ label: '소득', note: '월평균소득 140% 이하', page: 8, quote: '월평균소득 140% 이하' }] },
    youth: { offered: 'no', basis: 'absent' } };
  const r = evaluate(special(undefined, info), { ...profile, special: { newborn: true } }, {}, now);
  assert.deepEqual(kinds(r), { newborn: 'pass' });
  assert.equal(r.special.offered[0].requirements[0].label, '소득');
  assert.equal(r.special.offered[0].page, 7);
  assert.ok(r.special.absent.includes('청년'));
  assert.ok(r.special.unknown.includes('신혼부부'));
});
test('analysis from an expired review is ignored for special supply too', () => {
  const info = { newborn: { offered: 'yes', page: 7, quote: '신생아 특별공급 30세대' } };
  const r = evaluate({ ...special(undefined, info), eligibility: { ...special(undefined, info).eligibility, validUntil: '2020-01-01' } }, profile, {}, now);
  assert.equal(r.special.offered.length, 0);
});
test('glossary explains supply types the app shows', () => {
  const { glossary } = require('../app.js');
  for (const term of ['특별공급', '일반공급', '무순위·잔여세대', '임의공급', '불법행위 재공급', '신혼부부', '이전기관']) {
    assert.ok(glossary.some((g) => g.term === term && g.text.length > 20), term);
  }
});

test('calendar export adds the special-supply day and reminders before each date', () => {
  const ics = buildICS([{ id: 'x4', name: '알림 공고', specialStart: '2026-11-29', applyStart: '2026-11-30', applyEnd: '2026-12-02',
    winnersDate: '2026-12-09' }], new Date('2026-11-26T00:00:00Z'));
  assert.equal((ics.match(/BEGIN:VEVENT/g) || []).length, 4);
  assert.match(ics, /UID:x4-special@cheongyak-ddak/);
  assert.equal((ics.match(/TRIGGER:-PT15H/g) || []).length, 3);
  assert.equal((ics.match(/TRIGGER:PT9H/g) || []).length, 1);
});

test('city-level residence: other province fails, same province asks for district, district decides', () => {
  const local = { ...checks, residence: rule('local', { values: ['전북'], areas: ['전주시'] }) };
  const r = (p) => evaluate(listing(local), { ...profile, ...p }, {}, now).checks[1];
  assert.equal(r({ residence: '경기' }).status, 'fail');
  const ask = r({ residence: '전북' });
  assert.equal(ask.status, 'unknown');
  assert.equal(ask.needsInput, true);
  assert.match(ask.text, /전주시/);
  for (const d of ['전주시', '전주', '전주시 완산구', ' 전주시 ']) assert.equal(r({ residence: '전북', district: d }).status, 'pass', d);
  for (const d of ['군산시', '완주군']) assert.equal(r({ residence: '전북', district: d }).status, 'fail', d);
});
test('seoul district list matches gu names only', () => {
  const local = { ...checks, residence: rule('local', { values: ['서울'], areas: ['강동구', '강서구'] }) };
  const r = (d) => evaluate(listing(local), { ...profile, residence: '서울', district: d }, {}, now).checks[1].status;
  assert.equal(r('강서구'), 'pass');
  assert.equal(r('강서'), 'pass');
  assert.equal(r('서구'), 'fail');
  assert.equal(r('마포구'), 'fail');
});
test('account-only deposit passes with any balance and fails with zero', () => {
  const acct = { ...checks, deposit: rule('account') };
  const s = (deposit) => evaluate(listing(acct), { ...profile, deposit }, {}, now);
  assert.equal(s(20000).checks[2].status, 'pass');
  assert.equal(s(20000).ok, true);
  assert.equal(s(0).checks[2].status, 'fail');
  assert.equal(s(null).checks[2].status, 'unknown');
});
test('relaxed homelessness passes the homeless and leaves owners to the notice', () => {
  const relaxed = { ...checks, housing: rule('none_relaxed') };
  assert.equal(evaluate(listing(relaxed), profile, {}, now).checks[0].status, 'pass');
  const owner = evaluate(listing(relaxed), { ...profile, housing: '1주택' }, {}, now).checks[0];
  assert.equal(owner.status, 'unknown');
  assert.ok(!owner.needsInput);
  assert.match(owner.text, /완화 기준이 있어요\. 자세한 기준은 ‘추가로 확인할 것’/);
});
test('relaxed homelessness tells owners which homes are fine in plain words', () => {
  const text = (quote, note, housing) => {
    const l = listing({ ...checks, housing: rule('none_relaxed', { quote }) });
    l.eligibility.manualChecks = [{ label: '무주택 완화 범위', note }, { label: '중복 신청', note: '1세대 1주택 신청이 원칙이며 2호 이상 신청하면 무효입니다.' }];
    return evaluate(l, { ...profile, housing }, {}, now).checks[0].text;
  };
  const iksan = ['∘해당지역(익산시) 또는 연접지역에 주택이 없을 경우 허용', '소형·저가주택(60㎡ 이하·1억원 이하)은 무주택으로 보고, 세대원이 익산시와 연접지역(전주·군산·김제·논산시, 완주·부여·서천군)에 주택이 없으면 신청할 수 있습니다.'];
  assert.equal(text(...iksan, '1주택'), '집이 있어도 이 지역과 이웃 지역에 없으면 신청할 수 있어요. 작고 값싼 집(소형·저가주택)도 괜찮아요. 자세한 기준은 ‘추가로 확인할 것’에 있어요.');
  assert.doesNotMatch(text(...iksan, '2주택+'), /2채 이상/);
  const donghae = ['단, 2호 이상의 주택 또는 분양권을 소유하고 있는 사람은 제외 (세대원 전원 기준)', '해당지역과 연접지역에 주택이 없거나 전용 60㎡ 이하·가격 1억원 이하 소형·저가주택이면 1호에 한해 무주택으로 봅니다.'];
  assert.match(text(...donghae, '2주택+'), /이웃 지역에 없으면 신청할 수 있어요\. .*집이 2채 이상이면 안 될 수 있어요\./);
  assert.doesNotMatch(text(...donghae, '1주택'), /2채 이상/);
  assert.match(text('소형·저가주택을 소유한 경우 무주택으로 간주', '전용 60㎡ 이하이면서 1억원 이하인 집은 무주택으로 봅니다.', '1주택'), /^집이 있어도 작고 값싼 집\(소형·저가주택\)이면 신청할 수 있어요\./);
});

/* 신청 대상(LH 임대) */
const rent = (allOf) => ({ ...listing({ ...checks, target: allOf === null ? undefined : allOf.length
  ? { kind: 'groups', page: 1, quote: '공고문의 신청 대상 문장', allOf: allOf.map((anyOf) => ({ anyOf, page: 1, quote: '공고문의 신청 대상 문장' })) }
  : { kind: 'not_required', basis: 'absent', page: 0, quote: '' } }), category: 'lh_rent' });
const target = (allOf, p) => evaluate(rent(allOf), { ...profile, ...p }, {}, now).checks.find((r) => r.key === 'target');
test('a household-only rental is not a match for a single person without children', () => {
  const p = { age: 30, marriage: '미혼', children: '0' };
  assert.equal(target([['multiChild']], p).status, 'fail');
  assert.equal(target([['newlywed', 'engaged', 'singleParent']], p).status, 'fail');
  assert.equal(target([['newlywed', 'engaged', 'singleParent']], { ...p, marriage: '신혼' }).status, 'pass');
  assert.equal(target([['multiChild']], { ...p, children: '2' }).status, 'pass');
  assert.equal(target([['newlywed', 'youth']], p).status, 'pass');
});
test('targets not answered yet stay unknown and ask for that input; every clause must hold', () => {
  const p = { age: 30, marriage: '신혼', children: '0' };
  assert.equal(target([['disabled']], p).status, 'unknown');
  assert.match(target([['disabled']], p).text, /장애인/);
  assert.deepEqual(target([['disabled']], p).asks, ['traits']);
  assert.equal(target([['disabled']], { ...p, traitsDone: true }).status, 'fail');
  assert.equal(target([['disabled']], { ...p, special: { disabled: true } }).status, 'pass');
  assert.equal(target([['other']], p).status, 'unknown');
  assert.equal(target([['other']], p).needsInput, undefined);
  assert.equal(target([['newlywed'], ['senior', 'disabled']], p).status, 'unknown');
  assert.equal(target([['newlywed'], ['senior']], p).status, 'fail');
  assert.equal(target([['newlywed'], ['senior', 'disabled']], { ...p, age: 70 }).status, 'pass');
});
test('missing personal inputs ask for input instead of failing', () => {
  const r = target([['newlywed', 'senior']], { age: null, marriage: null, children: null });
  assert.equal(r.status, 'unknown'); assert.equal(r.needsInput, true);
});
test('a rental whose target was never analysed is not shown as a match; other notices get no target row', () => {
  assert.equal(evaluate(rent(null), profile, {}, now).ok, false);
  assert.equal(target([], {}).status, 'not_applicable');
  assert.equal(evaluate(listing(checks), profile, {}, now).checks.some((r) => r.key === 'target'), false);
});
test('province-wide areas accept every district, and look-alike district names do not match', () => {
  const at = (values, areas, residence, district) => evaluate(listing({ ...checks, residence: rule('local', { values, areas }) }),
    { ...profile, residence, district }, {}, now).checks[1].status;
  assert.equal(at(['서울', '경기'], ['서울특별시', '구리시'], '서울', '강동구'), 'pass');
  assert.equal(at(['서울', '경기'], ['서울특별시', '구리시'], '서울', ''), 'pass');
  assert.equal(at(['서울', '경기'], ['서울특별시', '구리시'], '경기', '수원시'), 'fail');
  assert.equal(at(['경기'], ['양주시'], '경기', '남양주시'), 'fail');
  assert.equal(at(['경기'], ['성남시'], '경기', '경기도성남시'), 'pass');
  assert.equal(at(['경기'], ['광주시'], '경기', '광주시'), 'pass');
  assert.equal(at(['부산'], ['동구'], '부산', '강동구'), 'fail');
});

test('account age decides first or second priority without failing the listing', () => {
  const quote = '주택청약종합저축에 가입하여 12개월이 경과하고, 지역별·면적별 예치금액 이상인 분';
  const L = listing({ ...checks, deposit: rule('minimum', { amountWon: 2000000, quote }) });
  for (const [account, expected] of [['', 'input'], ['0', 'second'], ['6', 'second'], ['12', 'first'], ['24', 'first']]) {
    const e = evaluate(L, { ...profile, account }, {}, now);
    assert.equal(e.rank.status, expected, account);
    assert.equal(e.rank.months, 12);
    assert.equal(e.ok, true);
  }
  assert.equal(evaluate(L, { ...profile, deposit: 0, account: '24' }, {}, now).rank.status, 'input');
});
test('public-sale notices read months and payment count from the first-priority note', () => {
  const L = listing({ ...checks, deposit: rule('account') }, { manualChecks: [
    { label: '전매제한', note: '전매제한은 6개월입니다.' },
    { label: '1순위 청약통장 조건', note: '1순위는 입주자저축 가입 1년(12개월) 경과, 월 납입금 12회 이상 납입해야 하며, 2순위는 가입만 하면 됩니다.' }] });
  const { rank } = evaluate(L, { ...profile, account: '12' }, {}, now);
  assert.equal(rank.status, 'first');
  assert.equal(rank.payments, 12);
  assert.match(rank.text, /12회 이상/);
});
test('no account-age row when the notice states none or needs no account', () => {
  assert.equal(evaluate(listing(checks), { ...profile, account: '24' }, {}, now).rank, null);
  const L = listing({ ...checks, deposit: rule('not_required') }, { manualChecks: [{ label: '1순위', note: '가입 후 12개월이 지난 분' }] });
  assert.equal(evaluate(L, { ...profile, account: '24' }, {}, now).rank, null);
});
test('onsite and post-only notices are told apart from ones that also take internet applications', () => {
  const method = (note) => require('../app.js').applyMethod({ eligibility: { manualChecks: [{ label: '신청 방법', note }] } });
  assert.equal(method('인터넷 신청은 안 되고 관할 행정복지센터 현장접수만 가능합니다.'), 'onsite');
  assert.equal(method('현장접수만 받습니다.'), 'onsite');
  assert.equal(method('오전 10시~오후 4시 선착순 현장접수로만 받고 조기 마감될 수 있습니다.'), 'onsite');
  assert.equal(method('한 세대당 1개 단지 1개 형에만 현장접수로 신청할 수 있습니다.'), 'onsite');
  assert.equal(method('선정은 면접 점수순이며 우편접수만 받습니다.'), 'post');
  assert.equal(method('인터넷 신청이 원칙이고, 고령자는 현장접수도 가능합니다.'), '');
  assert.equal(method('소득 기준을 확인하세요.'), '');
});

/* ── 입력 항목을 더 넣어 '확인 필요'를 없애기 ── */
test('rental targets use the youngest child, single-parent, gender and relaxed-marriage answers', () => {
  const p = { age: 40, marriage: '기혼7+', children: '1' };
  assert.deepEqual(target([['youngChild']], p).asks, ['youngest']);
  assert.equal(target([['youngChild']], { ...p, youngest: '6' }).status, 'pass');
  assert.equal(target([['youngChild']], { ...p, youngest: '9' }).status, 'fail');
  assert.equal(target([['newborn']], { ...p, youngest: '6' }).status, 'fail');
  assert.equal(target([['newborn']], { ...p, youngest: '2' }).status, 'pass');
  assert.equal(target([['singleParent']], p).status, 'fail');                       // 혼인 중이면 한부모가족이 아니다
  assert.deepEqual(target([['singleParent']], { ...p, marriage: '미혼' }).asks, ['traits']);
  assert.equal(target([['singleParent']], { ...p, marriage: '미혼', special: { singleParent: true } }).status, 'pass');
  assert.deepEqual(target([['female']], p).asks, ['gender']);
  assert.equal(target([['female']], { ...p, gender: '여성' }).status, 'pass');
  assert.equal(target([['female']], { ...p, gender: '남성' }).status, 'fail');
  // 입주자격완화 공고는 혼인 10년까지·9세 이하 자녀까지 넓혀 받는다
  const relaxed = rent([['newlywed']]);
  relaxed.eligibility.manualChecks = [{ label: '완화', note: '신혼부부는 혼인기간 10년 이내까지 신청할 수 있습니다.' }];
  const status = (q) => evaluate(relaxed, { ...profile, ...p, ...q }, {}, now).checks.find((r) => r.key === 'target').status;
  assert.equal(status({}), 'unknown');
  assert.equal(status({ special: { wed10: true } }), 'pass');
  assert.equal(status({ traitsDone: true }), 'fail');
});
test('old saved "child aged 2 or under" checkbox still counts as an infant', () => {
  assert.equal(target([['newborn']], { age: 30, marriage: '신혼', children: '1', special: { newborn: true } }).status, 'pass');
});
test('"adults only" does not ask for an age, and a nationwide list does not ask where you live', () => {
  const adult = { ...checks, age: rule('range', { minAge: 19, maxAge: 0 }) };
  assert.equal(evaluate(listing(adult), profile, {}, now).checks[4].status, 'pass');
  assert.equal(evaluate(listing(adult), { ...profile, age: 17 }, {}, now).checks[4].status, 'fail');
  const { regions } = require('../app.js');
  const everywhere = { ...checks, residence: rule('regions', { values: regions.slice() }) };
  const row = evaluate(listing(everywhere), { ...profile, residence: '' }, {}, now).checks[1];
  assert.equal(row.status, 'pass');
  assert.match(row.text, /전국 어디에/);
});
test('a missing answer states the requirement first and says which inputs would settle it', () => {
  const senior = { ...checks, age: rule('range', { minAge: 65, maxAge: 0 }) };
  const e = evaluate(listing(senior), { ...profile, residence: '', householder: '' }, {}, now);
  assert.deepEqual(e.asks, ['residence', 'householder', 'age']);
  assert.match(e.checks[1].text, /^서울·경기·인천에 사는 사람만/);
  assert.match(e.checks[3].text, /^세대주만/);
  assert.match(e.checks[4].text, /^만 65세 이상만/);
  // 공고문을 직접 봐야 하는 조건이 하나라도 있으면 입력만으로 끝난다고 말하지 않는다
  assert.deepEqual(evaluate(listing({ ...senior, housing: undefined }), { ...profile, householder: '' }, {}, now).asks, []);
  // 이미 맞지 않는 공고에는 더 넣어 달라고 하지 않는다
  assert.deepEqual(evaluate(listing(senior), { ...profile, housing: '1주택' }, {}, now).asks, []);
});

/* ── 아파트 접수 순서 ── */
const { applySteps, localArea } = require('../app.js');
const STEPS = [{ key: 'special', start: '2026-12-21', end: '2026-12-21' },
  { key: 'rank1', area: 'local', start: '2026-12-22', end: '2026-12-22' },
  { key: 'rank1', area: 'other', start: '2026-12-23', end: '2026-12-23' },
  { key: 'rank2', start: '2026-12-24', end: '2026-12-24' }];
const quote12 = '주택청약종합저축에 가입하여 12개월이 경과하고, 예치금액 이상인 분';
const apt = (extra = {}) => ({ ...listing({ ...checks, deposit: rule('minimum', { amountWon: 2000000, quote: quote12 }) }),
  category: 'apt', region: '경기', address: '경기도 성남시 중원구 금광동 1', steps: STEPS, ...extra });
test('my application day follows account age and where I live', () => {
  const mine = (p, L = apt()) => evaluate(L, { ...profile, ...p }, {}, now).myStep;
  assert.equal(mine({ account: '12', district: '성남시' }).start, '2026-12-22');
  assert.equal(mine({ account: '12', district: '수원시' }).start, '2026-12-23');
  assert.equal(mine({ account: '12', residence: '서울' }).start, '2026-12-23');
  assert.equal(mine({ account: '6' }).start, '2026-12-24');
  assert.equal(mine({ account: '12' }), null);           // 같은 도에 살지만 시·군을 모르면 정하지 않는다
  assert.equal(mine({ account: '', district: '성남시' }), null);
  // 지역별로 날짜가 같으면 하나로 온다: 사는 곳을 몰라도 정해진다
  const one = apt({ steps: [STEPS[0], { key: 'rank1', start: '2026-12-22', end: '2026-12-22' }, STEPS[3]] });
  assert.equal(mine({ account: '24' }, one).label, '1순위');
  // 특별시·광역시는 시 전체가 해당지역
  assert.equal(mine({ account: '12', residence: '서울' }, apt({ region: '서울', address: '서울특별시 동대문구 장안동' })).start, '2026-12-22');
});
test('gyeonggi residents use the gyeonggi day when the notice has one', () => {
  const steps = [STEPS[1], { key: 'rank1', area: 'gg', start: '2026-12-22', end: '2026-12-23' }, STEPS[2]];
  assert.equal(evaluate(apt({ steps }), { ...profile, account: '12', district: '수원시' }, {}, now).myStep.area, 'gg');
});
test('broken step data is ignored and the building city is read from the address', () => {
  assert.deepEqual(applySteps({ steps: [{ key: 'rank1', start: '미정', end: '2026-12-22' }, { key: 'etc', start: '2026-12-22', end: '2026-12-22' }, null] }), []);
  assert.deepEqual(applySteps({}), []);
  assert.equal(localArea({ region: '경기', address: '경기도 성남시 중원구 금광동' }), '성남시');
  assert.equal(localArea({ region: '전남', address: '전남광주통합특별시 무안군 삼향읍' }), '무안군');
  assert.equal(localArea({ region: '서울', address: '서울특별시 동대문구' }), '서울');
  assert.equal(localArea({ region: '강원', address: '강원특별자치도 원주시 무실동' }), '원주시');
});
test('calendar export names each application step, or only the ones that apply to me', () => {
  const L = { id: 'x5', name: '단계 공고', applyStart: '2026-12-21', applyEnd: '2026-12-24', winnersDate: '2026-12-31', steps: STEPS };
  const at = new Date('2026-12-01T00:00:00Z');
  const all = buildICS([L], at);
  assert.equal((all.match(/BEGIN:VEVENT/g) || []).length, 5);
  assert.match(all, /1순위 해당지역 접수/);
  assert.doesNotMatch(all, /접수 시작/);
  const mine = buildICS([L], at, () => [applySteps(L)[2]]);
  assert.equal((mine.match(/BEGIN:VEVENT/g) || []).length, 2);
  assert.match(mine, /UID:x5-rank1-other@cheongyak-ddak/);
  const long = buildICS([{ ...L, steps: [{ key: 'special', start: '2026-12-28', end: '2026-12-29' }] }], at);
  assert.match(long, /특별공급 접수 시작/);
  assert.match(long, /특별공급 접수 마감/);
});

test('a single person cannot use the first-home special supply of public housing, and private housing depends on the size', () => {
  const single = { ...profile, housing: '무주택', residence: '서울', householder: '세대주', marriage: '미혼', children: '0', special: { firstLife: true } };
  const first = (extra, who, note) => {
    const L = { ...special({ firstLife: 5, total: 5 }), ...extra };
    if (note) L.eligibility = { ...L.eligibility, specialSupply: { firstLife: { offered: 'yes', page: 3, quote: '생애최초', requirements: [{ label: '혼인', note }] } } };
    return evaluate(L, { ...single, ...who }, {}, now).special.offered[0];
  };
  const big = { publicHousing: false, types: [{ label: '084.9000A' }] }, small = { publicHousing: false, types: [{ label: '059.9000A' }, { label: '084.9000A' }] };
  // 공공분양: 결혼했거나 자녀가 있어야 한다
  assert.equal(first({ publicHousing: true }).status, 'fail');
  assert.equal(first({ publicHousing: true }, { marriage: '예비' }).status, 'fail');
  assert.equal(first({ publicHousing: true }, { children: '1' }).status, 'pass');
  assert.equal(first({ publicHousing: true }, { marriage: '기혼7+' }).status, 'pass');
  assert.equal(first({ publicHousing: true }, { marriage: null }).rows[0].ask, 'marriage');
  assert.equal(first({ publicHousing: true }, { children: null }).rows[0].ask, 'children');
  // 민영주택: 혼자 사는 단독세대는 60㎡ 이하만
  assert.equal(first(small).status, 'pass');
  assert.match(first(small).rows[0].text, /단독세대라면 전용 60㎡ 이하만/);
  assert.equal(first(big).status, 'unknown');
  assert.equal(first(big).rows[0].needsInput, undefined);
  assert.equal(first(big, { householder: '세대원' }).status, 'pass');
  assert.equal(first(big, { marriage: '신혼' }).status, 'pass');
  // 공고문 분석에 '1인 가구는 안 된다'고 적혀 있으면 공공분양과 같게 본다
  assert.equal(first(small, {}, '혼인 중이거나 미혼인 자녀가 있어야 하며, 1인가구는 신청할 수 없습니다.').status, 'fail');
  assert.equal(first(small, {}, '혼인 중이거나 미혼 자녀가 있어야 하며, 1인 가구도 신청할 수 있지만 이번에는 단독세대 신청이 불가합니다.').status, 'pass');
});

test('special supply needs a subscription account: six months, or the first-priority term for first-home and parents', () => {
  const term = { kind: 'account', page: 3, quote: '입주자저축에 가입하여 12개월이 경과하고 12회 이상 납입' };
  const L = { ...special({ newlywed: 1, firstLife: 1, oldParent: 1, institution: 1, total: 4 }), publicHousing: false, types: [{ label: '059.9000A' }] };
  L.eligibility = { ...L.eligibility, checks: { ...L.eligibility.checks, deposit: term } };
  const who = { ...profile, housing: '무주택', residence: '서울', deposit: 3000000, householder: '세대주', marriage: '신혼', children: '0',
    special: { firstLife: true, oldParent: true, institution: true } };
  const st = (extra) => kinds(evaluate(L, { ...who, ...extra }, {}, now));
  assert.deepEqual(st({ account: '12' }), { newlywed: 'pass', firstLife: 'pass', oldParent: 'pass', institution: 'pass' });
  assert.deepEqual(st({ account: '6' }), { newlywed: 'pass', firstLife: 'fail', oldParent: 'fail', institution: 'pass' });
  assert.deepEqual(st({ account: '0' }), { newlywed: 'fail', firstLife: 'fail', oldParent: 'fail', institution: 'pass' });
  assert.deepEqual(st({ deposit: 0 }), { newlywed: 'fail', firstLife: 'fail', oldParent: 'fail', institution: 'pass' });
  // 가입 기간을 아직 안 넣었으면 기준만 알려 주고 결과를 바꾸지 않는다
  const r = evaluate(L, { ...who, account: null }, {}, now).special.offered;
  assert.equal(r[0].status, 'pass');
  assert.deepEqual(r[0].rows.filter((x) => x.label === '청약통장').map((x) => [x.status, x.text]), [['info', '통장에 가입한 지 6개월이 지나야 신청할 수 있어요.']]);
  // 예치금이 모자라면 특별공급도 신청할 수 없다
  L.eligibility.checks.deposit = { kind: 'minimum', amountWon: 5000000, page: 3, quote: '예치금 500만원' };
  assert.equal(st({ account: '24' }).newlywed, 'fail');
});

/* ── 소득 ── */
const Income = require('../app.js');
test('income tables: rentals split one and two person households, sales use one amount for up to three people', () => {
  const won = (...a) => { const b = Income.incomeBase(...a); return b && b.won; };
  assert.deepEqual([1, 2, 3, 4, 8, 9].map((n) => won('worker', n, false, '2026-12-10')), [3813363, 5866270, 8168429, 8802202, 11064819, 11644097]);
  assert.deepEqual([1, 2, 3, 4].map((n) => won('worker', n, true, '2026-12-10')), [7533763, 7533763, 7533763, 8802202]);
  assert.equal(won('median', 1, false, '2026-12-10'), 2564238);
  assert.equal(won('median', 8, false, '2027-01-05'), 10152665 + (10152665 - 9129201));
  assert.equal(won('worker', 1, false, '2026-02-02'), 3598164);       // 3월 전 공고는 지난해 표를 쓴다
  // 확인하지 못한 표로는 비교하지 않는다: 새 표가 나올 때, 아직 고시되지 않은 해, 확인하지 못한 칸
  assert.equal(won('worker', 1, false, '2027-04-01'), null);
  assert.equal(won('median', 1, false, '2028-01-05'), null);
  assert.equal(won('worker', 5, false, '2026-02-02'), null);
  assert.equal(won('worker', 2, true, '2026-02-02'), null);
  // 기준은 '이하'라서 100%를 조금만 넘어도 101%로 올린다
  assert.equal(Income.percentOf(3813363, 3813363), 100);
  assert.equal(Income.percentOf(3820000, 3813363), 101);
});

const rentIncome = (note, who = {}, extra = {}) => Income.evaluateIncome(Array.isArray(note) ? note : [{ label: '소득 기준', note, page: 4 }],
  { category: 'lh_rent', name: '국민임대주택', announceDate: '2026-12-10', ...extra },
  { marriage: '미혼', age: 45, children: '0', special: {}, ...who });
test('rental income limits are read from the notice sentence by household size, two earners, and priority', () => {
  const status = (note, who, extra) => { const r = rentIncome(note, who, extra); return r && [r.status, r.percent]; };
  const happy = '전년도 도시근로자 가구원수별 월평균소득 100% 이하(1인 120%, 2인 110%)이고, 맞벌이 신혼부부는 120%(2인 130%) 이하이며, 출산 자녀가 있으면 기준이 가산됩니다.';
  assert.deepEqual(status(happy, { members: 1, income: 450 }), ['pass', 119]);
  assert.deepEqual(status(happy, { members: 1, income: 460 }), ['fail', 121]);
  assert.deepEqual(status(happy, { members: 2, income: 640, marriage: '신혼' }), ['pass', 110]);
  assert.deepEqual(status(happy, { members: 2, income: 700, marriage: '신혼' }), ['info', 120]);
  assert.match(rentIncome(happy, { members: 2, income: 700, marriage: '신혼' }).text, /110% 이하이고, 맞벌이면 130%까지/);
  assert.deepEqual(status(happy, { members: 2, income: 800, marriage: '신혼' }), ['fail', 137]);
  // 자녀가 있으면 가산이 있을 수 있어 바로 떨어뜨리지 않고, 막내가 2세 미만이면 1명 가산(10%p)까지는 맞는 것으로 본다
  assert.deepEqual(status(happy, { members: 3, income: 890, marriage: '기혼7+', children: '1', youngest: '2' }), ['pass', 109]);
  assert.deepEqual(status(happy, { members: 3, income: 890, marriage: '기혼7+', children: '1', youngest: '10' }), ['info', 109]);
  assert.deepEqual(status(happy, { members: 3, income: 1200, marriage: '기혼7+', children: '1', youngest: '2' }), ['fail', 147]);

  const national = '세대 월평균소득이 도시근로자 가구원수별 월평균소득의 70% 이하(1인 가구 90% 3,432,027원, 2인 가구 80% 4,693,016원, 3인 가구 70% 5,717,900원)여야 하며, 출산자녀가 있으면 10~20% 가산됩니다.';
  assert.deepEqual(status(national, { members: 1, income: 343 }), ['pass', 90]);
  assert.deepEqual(status(national, { members: 1, income: 350 }), ['fail', 92]);
  assert.deepEqual(status(national, { members: 4, income: 616 }), ['pass', 70]);

  // 순위마다 다르면 가장 낮은 기준 안일 때만 맞다고 하고, 가장 높은 기준까지 넘어야 맞지 않다고 한다
  const permanent = '일반입주자(2순위)는 50% 이하(1인 70%, 2인 60%), 국가유공자는 70% 이하(1인 90%, 2인 80%), 2순위 장애인은 100% 이하(1인 120%, 2인 110%)여야 합니다.';
  assert.deepEqual(status(permanent, { members: 1, income: 260 }), ['pass', 69]);
  assert.deepEqual(status(permanent, { members: 1, income: 350 }), ['info', 92]);
  assert.match(rentIncome(permanent, { members: 1, income: 350 }).text, /70~120%로 달라요/);
  assert.deepEqual(status(permanent, { members: 1, income: 480 }), ['fail', 126]);
  // '1인 가구 100% 이하(4,576,036원)'는 가산을 이미 넣은 금액이라 비율보다 금액을 믿는다
  const youth = '2순위는 본인과 부모 소득이 월평균소득 100% 이하(1인 4,576,036원, 2인 6,452,897원, 3인 8,168,429원), 3순위는 본인 소득이 1인가구 100% 이하(4,576,036원)여야 합니다.';
  assert.deepEqual(status(youth, { members: 1, income: 450, age: 27 }), ['pass', 119]);
  // 부모 소득까지 더해 보는 순위가 있으면 본인 소득만으로 떨어뜨리지 않는다
  assert.deepEqual(status(youth, { members: 1, income: 500, age: 27 }), ['info', 132]);
  assert.deepEqual(status(youth, { members: 4, income: 900, age: 27 }), ['info', undefined]);
  assert.deepEqual(status(happy, { members: 4, income: 1200, age: 27 }, { name: '○○ 행복주택' }), ['info', undefined]);

  const integrated = '일반공급은 세대 월평균소득이 기준 중위소득 150% 이하(1인 170%, 2인 160%)여야 하고, 우선공급은 100% 이하(1인 120%, 2인 110%)이며, 일반공급 맞벌이 (예비)신혼부부는 30%p가 가산됩니다.';
  assert.deepEqual(status(integrated, { members: 1, income: 430 }), ['pass', 168]);
  assert.deepEqual(status(integrated, { members: 1, income: 440 }), ['fail', 172]);
  assert.deepEqual(status(integrated, { members: 2, income: 700, marriage: '예비' }), ['info', 167]);
  assert.match(rentIncome(integrated, { members: 2, income: 700, marriage: '예비' }).text, /맞벌이면 190%까지/);
});

test('relaxed notices have no income limit, and notes without a limit are never judged', () => {
  for (const note of ['소득과 총자산 요건은 배제되지만, 세대구성원 전원이 보유한 개별 자동차가액은 4,542만원 이하여야 합니다.',
    '소득(본래 월평균소득 70%)과 총자산(본래 34,500만원 이하) 기준은 적용 배제되지만, 개별 자동차가액은 4,542만원 이하여야 합니다.',
    '소득·자산 기준을 적용하지 않고, 재당첨 제한도 적용되지 않습니다.']) assert.equal(rentIncome(note, { members: 1, income: 900 }).status, 'none', note);
  assert.equal(rentIncome('자산·소득 기준을 충족해야 하지만 상한 금액은 정식 공고문에서 확인해야 합니다.', { members: 1, income: 900 }), null);
  assert.equal(rentIncome([{ label: '소득구간별 임대료', note: '기준 중위소득 170%(1인 4,359,205원)까지 나와 있습니다.' }], { members: 1, income: 900 }), null);
  // 수급자의 소득 검증을 생략한다는 말은 소득 기준이 없다는 뜻이 아니다
  assert.equal(rentIncome('월평균소득 70% 이하여야 하며, 수급자는 소득·자산 검증이 배제됩니다.', { members: 4, income: 900 }).status, 'fail');
  assert.equal(rentIncome('월평균소득 70% 이하여야 합니다.', { members: 1 }).status, 'input');
  assert.equal(rentIncome('월평균소득 70% 이하여야 합니다.', { members: 1, income: 100 }, { announceDate: '2027-04-01' }).status, 'info');
});

test('income counts as a condition of a rental only when it is entered and clear', () => {
  const L = { category: 'lh_rent', name: '국민임대주택', announceDate: '2026-11-20', ...listing({ ...checks, target: { kind: 'not_required', basis: 'absent', page: 0, quote: '' } },
    { manualChecks: [{ label: '소득 기준', note: '도시근로자 월평균소득 70% 이하(1인 90%, 2인 80%)여야 합니다.', page: 7 }] }) };
  const run = (who, extra) => evaluate({ ...L, ...extra }, { ...profile, marriage: '미혼', age: 45, children: '0', ...who }, {}, now);
  const row = (r) => r.checks.filter((x) => x.key === 'income').map((x) => [x.status, x.page]);
  assert.deepEqual(row(run({})), []);
  assert.equal(run({}).income.status, 'input');
  assert.equal(run({}).ok, true);
  assert.deepEqual(row(run({ members: 1, income: 300 })), [['pass', 7]]);
  const over = run({ members: 1, income: 400 });
  assert.deepEqual(row(over), [['fail', 7]]);
  assert.equal(over.ok, false);
  assert.match(over.fails[0].text, /1인 가구 월평균소득의 105%라 소득 기준\(90% 이하\)을 넘어요/);
  // 수급자·한부모가족은 소득을 따지지 않는 순위가 있고, 분양 공고의 소득 문장은 일부 주택형에만 해당한다
  assert.deepEqual(row(run({ members: 1, income: 400, special: { recipient: true } })), []);
  assert.deepEqual(row(run({ members: 1, income: 2000 }, { category: 'apt' })), []);
});

test('special supply shows which income stage I am in and never rejects by income alone', () => {
  const need = (note, asset = '소득 기준을 넘으면 부동산가액이 3억 3,100만원 이하일 때 추첨공급으로 신청할 수 있습니다.') => ({ offered: 'yes', page: 3, quote: '소득',
    requirements: [{ label: '소득', note, page: 10 }, { label: '자산', note: asset, page: 10 }] });
  const L = { ...special({ newlywed: 1, firstLife: 1, total: 2 }), publicHousing: false, announceDate: '2026-11-20', types: [{ label: '059.9000A' }] };
  L.eligibility = { ...L.eligibility, specialSupply: { newlywed: need('우선공급은 월평균소득의 100% 이하(맞벌이는 120% 이하)이고, 일반공급은 100% 초과 140% 이하(맞벌이 160%)입니다.'),
    firstLife: need('우선공급은 월평균소득의 130% 이하, 일반공급은 160% 이하입니다.') } };
  const run = (who) => evaluate(L, { ...profile, residence: '서울', deposit: 3000000, account: '24', marriage: '신혼', children: '0', special: { firstLife: true }, ...who }, {}, now).special.offered;
  const line = (who, i = 0) => run(who)[i].rows.filter((r) => r.label === '소득').map((r) => [r.status, r.text])[0];
  assert.equal(line({}), undefined);
  assert.equal(run({})[0].askIncome, true);
  assert.deepEqual(line({ members: 2, income: 750 })[0], 'pass');
  assert.match(line({ members: 2, income: 750 })[1], /3인 이하 가구 월평균소득의 100%라 우선공급 소득 기준\(100% 이하\)/);
  assert.match(line({ members: 2, income: 1000 })[1], /133%라 소득 기준\(140% 이하\) 안이에요/);
  assert.deepEqual(line({ members: 2, income: 1150 }), ['info', '3인 이하 가구 월평균소득의 153%예요. 소득 기준은 140% 이하이고, 맞벌이면 160%까지 돼요.']);
  assert.match(line({ members: 4, income: 1600 })[1], /182%라 소득 기준\(140% 이하, 맞벌이면 160%\)을 넘어요. 가진 부동산이 3억 3,100만원 이하면 추첨공급/);
  assert.deepEqual(run({ members: 4, income: 1600 }).map((o) => o.status), ['pass', 'pass']);
  // 1인 가구의 생애최초는 앞 단계 없이 추첨으로만 뽑는다
  const alone = line({ members: 1, income: 400, marriage: '미혼' }, 1);
  assert.equal(alone[0], 'pass');
  assert.match(alone[1], /160% 이하\) 안이에요. 1인 가구는 추첨공급으로만/);
});

/* ── 청약 가점 ── */
test('subscription score adds up to 84 and follows the special cases', () => {
  const { scoreOf } = require('../app.js');
  const who = (points, extra) => scoreOf({ housing: '무주택', age: 45, marriage: '기혼7+', account: '24', points, ...extra });
  const parts = (s) => [s.home, s.family, s.account, s.total];
  assert.deepEqual(parts(who({ home: 15, family: 6, years: 15 })), [32, 35, 17, 84]);
  assert.deepEqual(parts(who({ home: 0, family: 0, years: 2 })), [2, 5, 4, 11]);
  assert.deepEqual(parts(who({ home: 14, family: 3, years: 14 })), [30, 20, 16, 66]);
  // 통장 2년 미만은 이미 고른 구간으로 계산한다
  assert.deepEqual(['0', '6', '12'].map((account) => who({ home: 1, family: 1 }, { account }).account), [1, 2, 3]);
  assert.deepEqual(who({ home: 1, family: 1 }).missing, ['account']);
  assert.deepEqual(who({}, { account: '' }).missing, ['home', 'family', 'account']);
  // 배우자 통장은 결혼한 사람만 더하고, 통장 점수는 17점을 넘지 않는다
  assert.deepEqual(['', '0', '12', '24'].map((spouse) => who({ home: 1, family: 1, years: 5, spouse }).account), [7, 8, 9, 10]);
  assert.equal(who({ home: 1, family: 1, years: 14, spouse: '24' }).account, 17);
  assert.equal(who({ home: 1, family: 1, years: 5, spouse: '24' }, { marriage: '미혼' }).account, 7);
  // 만 30세가 안 된 미혼은 무주택 기간이 0점, 결혼했으면 혼인신고일부터 센다
  assert.equal(who({ home: 5, family: 0, years: 2 }, { age: 29, marriage: '미혼' }).home, 0);
  assert.equal(who({ family: 0, years: 2 }, { age: 29, marriage: '예비' }).total, 9);
  assert.equal(who({ home: 3, family: 1, years: 2 }, { age: 29, marriage: '신혼' }).home, 8);
  assert.deepEqual(who({ family: 0, years: 2 }, { age: 29, marriage: '' }).missing, ['home']);
  // 집이 있으면 무주택 기간만 0점이고 나머지는 그대로 더한다
  const owner = who({ family: 1, years: 5 }, { housing: '1주택' });
  assert.deepEqual([owner.owner, ...parts(owner)], [true, 0, 10, 7, 17]);
});

test('the share drawn by score follows the zone and the sizes on offer', () => {
  const { scoreRule } = require('../app.js');
  const apt = (zone, labels, extra) => scoreRule({ category: 'apt', publicHousing: false, zone, types: labels.map((label) => ({ label })),
    eligibility: { checks: { deposit: rule('standard_table') } }, ...extra });
  const share = (r) => r.shares.map((s) => s.size + ' ' + s.percent);
  const all = ['059.9900', '075.9900A', '084.9900A', '104.9900'];
  assert.deepEqual(share(apt('speculative', all)), ['전용 60㎡ 이하 40', '전용 60~85㎡ 70', '전용 85㎡ 초과 80']);
  assert.deepEqual(share(apt('adjusted', all)), ['전용 60㎡ 이하 40', '전용 60~85㎡ 70', '전용 85㎡ 초과 50']);
  assert.deepEqual(share(apt('speculative', ['054.0800', '059.6300A'])), ['전용 60㎡ 이하 40']);
  assert.deepEqual([apt('speculative', all).ownerOut, apt('none', all).ownerOut], [true, false]);
  // 규제지역이 아니면 85㎡ 이하만 최대 40%, 넘으면 모두 추첨이다
  assert.deepEqual(share(apt('none', all)), ['전용 85㎡ 이하 40', '전용 85㎡ 초과 0']);
  assert.deepEqual([apt('none', all).upTo, apt('none', all).lottery, apt('none', ['101.2000']).lottery], [true, false, true]);
  // 규제지역인지 모르면 비율을 말하지 않는다. 공공분양·예치금 없는 공고는 가점제가 없다
  assert.deepEqual([apt(undefined, all).known, share(apt(undefined, all)), apt(undefined, all).lottery], [false, [], false]);
  assert.equal(apt('none', all, { publicHousing: true }), null);
  assert.equal(apt('none', all, { eligibility: { checks: { deposit: rule('account') } } }), null);
});

test('reads how long one must have lived in the local area from the notice', () => {
  const { localTerm } = require('../app.js');
  const term = (label, note) => localTerm({ eligibility: { manualChecks: [{ label: '기타', note: '1년 이상 거주' }, { label, note }] } });
  assert.equal(term('해당지역 우선', '경쟁이 생기면 성남시에 2년 이상 계속 거주한 사람(2024.12.11. 이전부터 거주)이 먼저 선정됩니다.'), '2년');
  assert.equal(term('거주기간', '서울 2년 이상 계속 거주자가 우선하며, 연간 183일 초과 해외체류 기간은 인정되지 않습니다.'), '2년');
  assert.equal(term('지역우선공급', '인천광역시 거주자가 우선하며 서울·경기 거주자는 기타지역으로 신청합니다.'), '');
  assert.equal(localTerm({}), '');
});

/* ── 규제지역 ── */
test('in regulated zones head-of-household and one-home limits only cost the first rank', () => {
  const table = rule('standard_table', { quote: '주택청약종합저축에 가입하여 24개월이 경과하고, 지역별·면적별 예치금액 이상인 분' });
  const seoul = (zone, extra) => ({ category: 'apt', publicHousing: false, region: '서울', types: [{ label: '059.6300A' }], zone,
    steps: [{ key: 'rank1', start: '2027-01-04', end: '2027-01-04' }, { key: 'rank2', start: '2027-01-06', end: '2027-01-06' }],
    ...listing({ housing: rule('max_one'), residence: rule('regions', { values: ['서울'] }), deposit: table, householder: rule('required') }), ...extra });
  const me = { housing: '무주택', residence: '서울', deposit: 3000000, householder: '세대주', account: '24' };
  const run = (l, p) => { const e = evaluate(l, { ...me, ...p }, {}, now); return [e.ok, e.rank.status, e.myStep && e.myStep.key]; };
  assert.deepEqual(run(seoul('speculative')), [true, 'first', 'rank1']);
  assert.deepEqual(run(seoul('speculative'), { householder: '세대원' }), [true, 'second', 'rank2']);
  assert.deepEqual(run(seoul('adjusted'), { housing: '2주택+' }), [true, 'second', 'rank2']);
  const both = evaluate(seoul('speculative'), { ...me, householder: '세대원', housing: '2주택+' }, {}, now);
  assert.match(both.rank.text, /1순위는 1주택 이하·세대주만 돼요. 지금은 2순위/);
  assert.match(both.checks.find((r) => r.key === 'householder').text, /1순위는 세대주만 .*2순위로 신청할 수 있어요/);
  // 통장이 없으면 2순위도 안 되고, 규제지역이 아닌 공고의 '세대주만'은 그대로 미달이다
  assert.equal(evaluate(seoul('speculative'), { ...me, householder: '세대원', deposit: 0 }, {}, now).ok, false);
  assert.deepEqual(run(seoul('none'), { householder: '세대원' }).slice(0, 1), [false]);
  assert.deepEqual(run(seoul(undefined), { housing: '2주택+' }).slice(0, 1), [false]);
});

/* ── 2순위 ── */
test('a private apartment takes any account holder in the second rank even when the deposit is short', () => {
  const table = rule('standard_table', { quote: '주택청약종합저축에 가입하여 12개월이 경과하고, 지역별·면적별 예치금액 이상인 분' });
  const apt = (extra) => ({ category: 'apt', publicHousing: false, region: '서울', zone: 'none', types: [{ label: '059.6300A' }], specialUnits: { newlywed: 3, total: 3 },
    steps: [{ key: 'special', start: '2027-01-03', end: '2027-01-03' }, { key: 'rank1', start: '2027-01-04', end: '2027-01-04' }, { key: 'rank2', start: '2027-01-06', end: '2027-01-06' }],
    ...listing({ housing: rule('not_required'), residence: rule('regions', { values: ['서울'] }), deposit: table, householder: rule('not_required') }), ...extra });
  const me = { housing: '무주택', residence: '서울', deposit: 1000000, householder: '세대원', account: '24', marriage: '신혼' };
  const short = evaluate(apt(), me, {}, now);
  const deposit = short.checks.find((r) => r.key === 'deposit');
  assert.deepEqual([short.ok, short.rank.status, short.myStep.key, deposit.status, deposit.secondOnly], [true, 'second', 'rank2', 'pass', true]);
  assert.match(deposit.text, /예치금 200만 원 부족 · .*300만 원\. 지금 조건으로는 2순위로/);
  assert.match(short.rank.text, /예치금이 모자라 1순위가 아니에요\. 지금은 2순위로/);
  // 특별공급은 예치금을 채워야 한다
  const special = short.special.offered.find((o) => o.key === 'newlywed');
  assert.equal(special.status, 'fail');
  assert.match(special.rows.find((r) => r.label === '청약통장').text, /^예치금 200만 원 부족/);
  // 가입 기간을 몰라도 예치금이 모자라면 2순위이고, 채웠으면 1순위 기준으로 본다
  assert.equal(evaluate(apt(), { ...me, account: '' }, {}, now).rank.status, 'second');
  assert.deepEqual([evaluate(apt(), { ...me, deposit: 3000000 }, {}, now).rank.status, evaluate(apt(), { ...me, deposit: 3000000 }, {}, now).myStep.key], ['first', 'rank1']);
  // 통장이 없으면 2순위도 안 되고, 민영 아파트가 아니면 예치금 부족은 그대로 미달이다
  assert.equal(evaluate(apt(), { ...me, deposit: 0 }, {}, now).fails.length, 1);
  for (const other of [{ category: 'other' }, { publicHousing: undefined }, { publicHousing: true }]) {
    assert.equal(evaluate(apt(other), me, {}, now).ok, false);
  }
});

/* 공고문에서 검토된 입력 조건만 비교한다. 최종 청약 자격을 확정하지 않는다. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CheongyakEligibility = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var regions = ['서울', '경기', '인천', '부산', '울산', '경남', '대구', '경북', '대전', '세종', '충북', '충남', '광주', '전북', '전남', '강원', '제주'];
  var labels = { housing: '주택 수', residence: '거주지', deposit: '청약통장', householder: '세대주' };
  /* 나이·혼인은 공고문에 기준이 있을 때만 비교 항목에 넣는다. */
  var extraLabels = { age: '나이', marriage: '혼인', target: '신청 대상' };

  /* 판정에 쓰는 입력 항목. 결과가 '확인 필요'일 때 무엇을 더 넣으면 되는지 화면에 알려 준다. */
  var ASKS = { housing: '주택 수', residence: '거주지', district: '시·군·구', deposit: '예치금', householder: '세대주 여부', age: '나이',
    marriage: '혼인 여부', children: '자녀 수', youngest: '막내 나이', traits: '해당하는 것', gender: '성별', income: '월 소득' };
  function askText(asks) { return '내 조건의 ' + asks.map(function (k) { return ASKS[k]; }).join('·') + ' 항목을 채우면 확인돼요.'; }

  function evaluate(listing, profile, status, now) {
    now = now || new Date();
    var today = new Date(now.getTime() + 9 * 3600000).toISOString().slice(0, 10);
    var review = listing.eligibility || {};
    var checked = Date.parse(review.checkedAt || '');
    var usable = (review.state === 'reviewed' || review.state === 'auto') && review.validUntil >= today &&
      isFinite(checked) && now.getTime() - checked <= 30 * 3600000 && checked <= now.getTime() + 60000;
    var definitions = usable ? review.checks || {} : {};
    var keys = Object.keys(labels).concat(Object.keys(extraLabels).filter(function (k) {
      /* LH 임대는 대상이 정해진 공고가 많아, 아직 판정하지 못했으면 '확인 필요'로 남긴다. */
      return k === 'target' ? usable && listing.category === 'lh_rent' : definitions[k];
    }));
    var rows = keys.map(function (key) {
      var rule = definitions[key];
      var row = { key: key, label: labels[key] || extraLabels[key], status: 'unknown', text: '공고문에서 확인해 주세요.' };
      if (rule && rule.kind === 'not_required' && (rule.basis === 'absent' || rule.basis === 'law')) {
        /* 공고문에 없는 제한은 없는 것이다. 법령상 요구되지 않는 조건도 같다. */
        row.status = 'not_applicable'; row.sourceUrl = review.sourceUrl;
        row.text = rule.basis === 'law' ? '법에 따라 이 유형의 공고에는 필요 없는 조건이에요.' : '공고문에 이 제한이 없어요.';
        return row;
      }
      if (!rule || !rule.quote || !Number.isInteger(rule.page) || rule.page < 1) return row;
      row.quote = rule.quote;
      row.page = rule.page;
      row.sourceUrl = review.sourceUrl;
      var input = profile[key];
      var pass, only = firstOnly(listing, key, rule) ? '1순위는 ' : '';
      if (key === 'target' && rule.kind === 'groups') {
        var t = evaluateTarget(rule, profile, relaxedFamily(listing));
        row.status = t.status; row.text = t.text; row.targets = t.targets;
        if (t.asks) { row.needsInput = true; row.asks = t.asks; }
        if (t.clause) { row.quote = t.clause.quote; row.page = t.clause.page; }
        return row;
      }
      if (rule.kind === 'not_required') {
        row.status = 'not_applicable'; row.text = '이 공고는 이 조건을 보지 않아요.'; return row;
      }
      /* 아직 넣지 않은 조건도 어떤 기준인지는 먼저 알려 준다. */
      if (key === 'housing' && rule.kind === 'none_relaxed') {
        if (['무주택', '1주택', '2주택+'].indexOf(input) === -1) { row.text = '무주택이 원칙이에요. 주택 수를 고르면 비교해 드려요.'; row.needsInput = true; return row; }
        if (input !== '무주택') {
          /* 집이 어디에 있는지와 크기·가격은 묻지 않으므로 판정하지 않고, 스스로 가늠할 수 있게 기준을 풀어서 알려 준다. */
          row.brief = easedHome(rule, review.manualChecks, input);
          row.text = row.brief + ' 자세한 기준은 ‘추가로 확인할 것’에 있어요.';
          return row;
        }
        pass = true; row.text = '무주택이라 신청할 수 있어요.';
      } else if (key === 'housing' && ['none', 'max_one'].indexOf(rule.kind) !== -1) {
        var limit = rule.kind === 'none' ? '온 가족이 집이 없어야(무주택) 신청할 수 있어요.' : only + '1주택까지 신청할 수 있어요.';
        if (['무주택', '1주택', '2주택+'].indexOf(input) === -1) { row.text = limit + ' 주택 수를 고르면 비교해 드려요.'; row.needsInput = true; return row; }
        pass = rule.kind === 'none' ? input === '무주택' : input !== '2주택+';
        row.text = !pass ? limit : input === '무주택' ? '무주택이라 신청할 수 있어요.' : limit;
      } else if (key === 'residence' && rule.kind === 'regions' && Array.isArray(rule.values) && rule.values.length && rule.values.every(function (v) { return regions.indexOf(v) !== -1; })) {
        if (rule.values.length >= regions.length) { row.status = 'pass'; row.text = '전국 어디에 살아도 신청할 수 있어요.'; return row; }
        var where = rule.values.join('·') + '에 사는 사람만 신청할 수 있어요.';
        if (regions.indexOf(input) === -1) { row.text = where + ' 거주지를 고르면 비교해 드려요.'; row.needsInput = true; return row; }
        pass = rule.values.indexOf(input) !== -1;
        row.text = pass ? input + '에 살고 있어 신청할 수 있어요.' : where;
      } else if (key === 'residence' && rule.kind === 'local' && Array.isArray(rule.values) && rule.values.length &&
          rule.values.every(function (v) { return regions.indexOf(v) !== -1; }) && Array.isArray(rule.areas) && rule.areas.length) {
        var areaText = rule.areas.join('·') + '에 사는 사람만 신청할 수 있어요.';
        if (regions.indexOf(input) === -1) { row.text = areaText + ' 거주지를 고르면 비교해 드려요.'; row.needsInput = true; return row; }
        if (rule.values.indexOf(input) === -1) {
          pass = false; row.text = areaText;
        } else if (coversResidence(input, rule.areas)) {
          pass = true; row.text = input + '에 살고 있어 신청할 수 있어요.';
        } else {
          var district = normDistrict(profile.district);
          if (!district) { row.text = areaText + ' 시·군·구를 넣으면 바로 확인돼요.'; row.needsInput = true; row.asks = ['district']; return row; }
          pass = matchesArea(district, rule.areas);
          row.text = pass ? district + '에 살고 있어 신청할 수 있어요.' : areaText;
        }
      } else if (key === 'deposit' && rule.kind === 'account') {
        if (!Number.isSafeInteger(input) || input < 0) { row.text = '청약통장에 가입해 있어야 해요. 예치금을 넣으면 비교해 드려요(통장이 없으면 0원).'; row.needsInput = true; return row; }
        pass = input > 0;
        row.text = pass ? '청약통장이 있으면 금액과 관계없이 신청할 수 있어요. 순위는 가입 기간·납입 횟수로 정해져요.'
          : '청약통장에 가입해 있어야 신청할 수 있어요.';
      } else if (key === 'deposit' && rule.kind === 'minimum' && Number.isSafeInteger(rule.amountWon) && rule.amountWon > 0) {
        var least = '예치금이 ' + formatManwon(rule.amountWon / 10000) + ' 이상이어야 해요.';
        if (!Number.isSafeInteger(input) || input < 0) { row.text = least + ' 예치금을 넣으면 비교해 드려요.'; row.needsInput = true; return row; }
        pass = input >= rule.amountWon;
        row.text = pass ? '예치금 기준(' + formatManwon(rule.amountWon / 10000) + ')을 채웠어요.' : '예치금 ' + lackText(rule.amountWon - input) + ' 부족 · ' + least;
      } else if (key === 'deposit' && rule.kind === 'standard_table') {
        var area = smallestArea(listing);
        var need = regions.indexOf(profile.residence) === -1 || area == null ? null : standardDeposit(profile.residence, area);
        if (need == null) { row.text = '사는 곳과 집 크기에 따라 필요한 예치금이 달라요. 거주지를 고르면 계산해 드려요.'; row.needsInput = true; row.asks = ['residence']; return row; }
        var basis = profile.residence + ' 거주, 가장 작은 주택형(전용 ' + area + '㎡) 기준 ' + (need / 10000).toLocaleString('ko-KR') + '만 원';
        if (!Number.isSafeInteger(input) || input < 0) { row.text = '예치금이 필요해요(' + basis + '). 예치금을 넣으면 비교해 드려요.'; row.needsInput = true; return row; }
        pass = input >= need;
        row.text = pass ? '예치금 기준을 채웠어요(' + basis + ').' : '예치금 ' + lackText(need - input) + ' 부족 · ' + basis;
      } else if (key === 'householder' && rule.kind === 'required') {
        if (['세대주', '세대원'].indexOf(input) === -1) { row.text = only + '세대주만 신청할 수 있어요. 세대주 여부를 고르면 비교해 드려요.'; row.needsInput = true; return row; }
        pass = input === '세대주'; row.text = pass ? '세대주라 ' + (only ? '1순위로 ' : '') + '신청할 수 있어요.' : only + '세대주만 신청할 수 있어요.';
      } else if (key === 'age' && rule.kind === 'range' && Number.isInteger(rule.minAge) && Number.isInteger(rule.maxAge) && (rule.minAge || rule.maxAge)) {
        var range = rule.maxAge ? '만 ' + rule.minAge + '~' + rule.maxAge + '세' : '만 ' + rule.minAge + '세 이상';
        if (!Number.isInteger(input) || input < 0 || input > 120) {
          /* '성년이면 된다'는 기준은 나이를 묻지 않고 넘긴다. 미성년자만 해당하지 않으므로 기준을 함께 적어 둔다. */
          if (rule.minAge <= 19 && !rule.maxAge) { row.status = 'pass'; row.text = '만 ' + rule.minAge + '세(성년)만 넘으면 신청할 수 있어요.'; return row; }
          row.text = range + '만 신청할 수 있어요. 나이를 넣으면 비교해 드려요.'; row.needsInput = true; return row;
        }
        pass = input >= rule.minAge && (!rule.maxAge || input <= rule.maxAge);
        row.text = pass ? '만 ' + input + '세라 신청할 수 있어요(기준 ' + range + ').' : range + '만 신청할 수 있어요.';
      } else if (key === 'marriage' && (rule.kind === 'married' || rule.kind === 'single')) {
        var who = rule.kind === 'married' ? '혼인신고를 한 부부만 신청할 수 있어요.' : '미혼인 분만 신청할 수 있어요.';
        if (['미혼', '예비', '신혼', '기혼7+'].indexOf(input) === -1) { row.text = who + ' 혼인 여부를 고르면 비교해 드려요.'; row.needsInput = true; return row; }
        /* 결혼 예정(예비신혼부부)은 아직 혼인신고 전이라 미혼으로 본다. */
        pass = rule.kind === 'married' ? MARRIED.indexOf(input) !== -1 : MARRIED.indexOf(input) === -1;
        row.text = !pass ? who : rule.kind === 'married' ? '혼인신고를 한 부부라 신청할 수 있어요.' : '미혼이라 신청할 수 있어요.';
      } else return row;
      if (!pass && only && (key !== 'deposit' || input > 0)) {
        row.secondOnly = true; row.lack = row.text; pass = true;
        row.text = row.text.replace(/([^.])$/, '$1.') + ' 지금 조건으로는 2순위로 신청할 수 있어요.';
      }
      row.status = pass ? 'pass' : 'fail';
      return row;
    });
    /* 소득은 넣었을 때만, 임대 공고에서 결과가 분명할 때만 조건 하나로 센다. */
    var income = usable && listing.category === 'lh_rent' ? evaluateIncome(review.manualChecks, listing, profile) : null;
    if (income && (income.status === 'pass' || income.status === 'fail')) {
      rows.push({ key: 'income', label: '소득', status: income.status, text: income.text, page: income.page, sourceUrl: review.sourceUrl });
    }
    rows.forEach(function (r) { if (r.needsInput && !r.asks) r.asks = [r.key]; });
    var fails = rows.filter(function (r) { return r.status === 'fail'; }).map(function (r) { return { text: r.label + ': ' + r.text }; });
    var passes = rows.filter(function (r) { return r.status === 'pass' || r.status === 'not_applicable'; }).map(function (r) { return r.label + ': ' + r.text; });
    var missing = rows.filter(function (r) { return r.status === 'unknown'; });
    var warnings = missing.map(function (r) { return r.label + ': ' + r.text; });
    if (!usable) warnings.unshift(review.reason || '아직 공고문과 대조하지 못한 공고예요. 신청 자격은 공고문에서 확인해 주세요.');
    if (usable) (review.manualChecks || []).forEach(function (r) { warnings.push(r.label + ': ' + r.note); });
    warnings.push('비교 결과는 입력한 조건에 한정됩니다. 최종 자격·예외·신청 제한은 공고문과 청약홈에서 확인하세요.');
    var rank = usable ? evaluateRank(listing, profile, rows) : null;
    /* 확인 필요한 조건이 모두 '입력만 하면 되는 것'이면 asks에 그 항목을, 공고문을 봐야 하는 것이 있으면 빈 목록을 준다. */
    var asks = [];
    if (missing.length && missing.every(function (r) { return r.needsInput; })) {
      missing.forEach(function (r) { r.asks.forEach(function (k) { if (asks.indexOf(k) === -1) asks.push(k); }); });
    }
    return { l: listing, status: status, checks: rows, fails: fails, passes: passes, warns: warnings,
      ok: !fails.length && !missing.length, unknown: !fails.length && !!missing.length, asks: fails.length ? [] : asks,
      reviewUsable: usable, reviewedCount: Object.keys(definitions).length,
      rank: rank, myStep: myStep(listing, profile, rank), income: income,
      special: evaluateSpecial(listing, profile, usable, rows) };
  }

  /* 1순위에만 붙는 조건인지. 2순위는 1순위가 아닌 청약통장 가입자 모두라서(주택공급에 관한 규칙 제27조·제28조 1항,
     공고문의 '2순위: 예치금액과 관계없이 …에 가입한 분') 민영 아파트의 예치금 기준과 규제지역의 '세대주만'·'1주택까지'는
     못 맞춰도 '미달'이 아니라 2순위로 본다. 특별공급은 예치금을 채워야 하므로 따로 본다(accountCheck). */
  function firstOnly(listing, key, rule) {
    if (listing.category !== 'apt') return false;
    if (key === 'deposit') return listing.publicHousing === false && (rule.kind === 'standard_table' || rule.kind === 'minimum');
    return listing.zone in ZONES && ((key === 'householder' && rule.kind === 'required') || (key === 'housing' && rule.kind === 'max_one'));
  }

  /* ── 일반공급 1순위 가입 기간 ──
     기준 개월 수는 공고문 분석에서 읽는다: 예치금 근거 문장('가입하여 12개월이 경과하고')이나 1순위 설명('가입 후 12개월·월 납입금 12회').
     기간이 모자라도 통장이 있으면 2순위로 신청할 수 있어서 '미달'로 보지 않고 따로 알려 준다. */
  function rankRule(listing) {
    var review = listing.eligibility || {};
    var deposit = (review.checks || {}).deposit || {};
    if (['account', 'minimum', 'standard_table'].indexOf(deposit.kind) === -1) return null;
    var texts = [{ text: deposit.quote || '', quote: deposit.quote, page: deposit.page }].concat((review.manualChecks || [])
      .filter(function (c) { return /1순위/.test(c.label + c.note); })
      .map(function (c) { return { text: c.note }; }));
    for (var i = 0; i < texts.length; i++) {
      var m = texts[i].text.match(/가입[^.]{0,16}?(\d{1,2})\s*개월/);
      if (!m || !(Number(m[1]) > 0)) continue;
      var pay = texts[i].text.match(/(\d{1,2})\s*회\s*이상/);
      return { months: Number(m[1]), payments: pay ? Number(pay[1]) : null, quote: texts[i].quote || '', page: texts[i].page || 0 };
    }
    return null;
  }
  /* 가입 기간은 구간으로 고른다. 값은 구간의 시작 개월 수이고, 여기서는 [시작, 끝)으로 비교한다. */
  var ACCOUNT_SPAN = { '0': [0, 6], '6': [6, 12], '12': [12, 24], '24': [24, Infinity] };
  function termText(months) { return months % 12 ? months + '개월' : months / 12 + '년'; }
  function evaluateRank(listing, profile, rows) {
    var rule = rankRule(listing), second = rows.filter(function (r) { return r.secondOnly; });
    if (second.length && (profile.deposit > 0 || (profile.deposit !== 0 && ACCOUNT_SPAN[profile.account]))) {
      var zone = second.filter(function (r) { return r.key !== 'deposit'; }).map(function (r) { return r.key === 'householder' ? '세대주' : '1주택 이하'; });
      return { months: rule ? rule.months : 0, payments: null, quote: '', page: 0, status: 'second', other: true,
        text: (zone.length ? '규제지역이라 1순위는 ' + zone.join('·') + '만 돼요. ' : '') + (second.length > zone.length ? '예치금이 모자라 1순위가 아니에요. ' : '') +
          '지금은 2순위로 신청할 수 있어요.' };
    }
    if (!rule) return null;
    var term = termText(rule.months);
    var out = { months: rule.months, payments: rule.payments, quote: rule.quote, page: rule.page, status: 'input',
      text: '통장에 가입한 지 ' + term + '이 지나야 1순위예요. 내 조건에 가입 기간을 넣으면 비교해 드려요.' };
    var span = ACCOUNT_SPAN[profile.account];
    var deposit = rows.filter(function (r) { return r.key === 'deposit'; })[0];
    if (!span || profile.deposit === 0 || (deposit && deposit.status === 'fail')) return out;
    var pay = rule.payments ? ' 월 납입금도 ' + rule.payments + '회 이상 냈는지 확인해 주세요.' : '';
    if (span[0] >= rule.months) {
      out.status = 'first'; out.text = '1순위 가입 기간(' + term + ')을 채웠어요.' + pay;
    } else if (span[1] <= rule.months) {
      out.status = 'second'; out.text = '1순위는 가입한 지 ' + term + '이 지나야 해요. 지금은 2순위로 신청할 수 있어요.';
    } else {
      out.status = 'unknown'; out.text = '가입한 지 ' + term + '이 지났으면 1순위예요. 정확한 가입일을 확인해 주세요.' + pay;
    }
    return out;
  }

  /* ── 소득 ──
     공고문은 소득 기준을 '도시근로자 월평균소득의 70% 이하'(통합공공임대는 '기준 중위소득 150% 이하')처럼 비율로 적는다.
     가구원 수별 100% 금액으로 우리 집이 몇 %인지 계산해 비교한다.
     도시근로자 표는 해마다 2월 말~3월 공고부터, 기준 중위소득은 1월부터 새 금액을 쓴다. until을 넘긴 공고는 표가 없는 것으로 보고
     비교하지 않으므로(틀린 판정 방지), 새 표가 나오면 맨 앞에 한 줄을 더한다. docs/eligibility.md의 '소득' 참고.
     임대는 1인·2인 가구 금액이 따로 있고, 분양은 3명 이하 가구에 한 금액(sale3)을 쓴다. */
  var WORKER_INCOME = [
    { from: '2026-03-15', until: '2027-02-25', year: 2025, won: [3813363, 5866270, 8168429, 8802202, 9326985, 9906263, 10485541, 11064819], sale3: 7533763 },
    { from: '2025-03-15', until: '2026-03-14', year: 2024, won: [3598164, 5477003, 7626973, 8578088], sale3: 0 }
  ];
  var MEDIAN_INCOME = {
    2026: [2564238, 4199292, 5359036, 6494738, 7556719, 8555952, 9515150],
    2027: [2736042, 4480645, 5718091, 6929885, 8063019, 9129201, 10152665]
  };
  /* 표보다 식구가 많으면 한 명마다 같은 금액을 더한다(공고문의 '1인당 추가'와 같다). 확인하지 못한 칸은 0으로 둔다. */
  function wonFor(list, members) {
    var n = list.length;
    return members <= n ? list[members - 1] : n < 7 ? 0 : list[n - 1] + (list[n - 1] - list[n - 2]) * (members - n);
  }
  function incomeBase(kind, members, sale, announced) {
    var year = String(announced || '').slice(0, 4);
    if (kind === 'median') {
      return MEDIAN_INCOME[year] ? { won: wonFor(MEDIAN_INCOME[year], members), year: Number(year), label: members + '인 가구 기준 중위소득' } : null;
    }
    var t = announced ? WORKER_INCOME.filter(function (w) { return announced >= w.from && announced <= w.until; })[0] : WORKER_INCOME[0];
    var small = sale && members <= 3, won = t ? (small ? t.sale3 : wonFor(t.won, members)) : 0;
    return won ? { won: won, year: t.year, label: (small ? '3인 이하' : members + '인') + ' 가구 월평균소득' } : null;
  }
  /* 용어 풀이에 넣는 금액표: '1인 381만 · 2인 587만 · …만 원' */
  function inMan(won) { return Math.round(won / 10000); }
  function tableText(list) { return list.slice(0, 4).map(function (won, i) { return (i + 1) + '인 ' + inMan(won) + '만'; }).join(' · ') + ' 원'; }
  /* 기준은 '이하'라서 100.2%를 100%로 줄여 보여 주지 않도록 올림한다. */
  function percentOf(won, base) { return Math.ceil(won / base * 100 - 1e-6); }

  /* 공고문 분석의 소득 문장에서 기준을 읽는다. 값마다 몇 인 가구(n)·맞벌이(dual)·우선공급(prio) 기준인지 함께 적는다.
     '맞벌이 신혼부부는 120%(2인 130%)'처럼 괄호 안은 바로 앞 값의 성격을 물려받고, '100% 초과'의 100은 아래쪽 경계라 뺀다. */
  function incomeRule(notes) {
    var list = (Array.isArray(notes) ? notes : []).filter(function (c) {
      return c && /소득/.test((c.label || '') + (c.note || '')) && !/임대료|재계약|소득세/.test(c.label || '');
    });
    if (!list.length) return null;
    var page = list[0].page || 0, all = list.map(function (c) { return c.note || ''; }).join(' ');
    if (/소득((?!검증|생략|이하여야|수급자)[^.]){0,60}(배제|적용하지 않|적용되지 않|(기준|제한|요건)[은이]? 없)/.test(all)) return { none: true, page: page };
    var marked = /[1-8]인(?!당)|맞벌이|배우자|우선공급|일반공급/;
    var mark = function (text, base) {
      var size = text.match(/[1-8]인(?!당)/g);
      return { n: size ? Number(size[size.length - 1].charAt(0)) : base.n, dual: base.dual || /맞벌이|배우자/.test(text),
        prio: /우선공급/.test(text) || (base.prio && !/일반공급/.test(text)) };
    };
    var values = [];
    list.forEach(function (c) {
      var text = c.note || '', token = /[()]|(\d{2,3})\s?%(?!p)|(\d{1,2},\d{3},\d{3})원/g, m;
      var plain = { n: 0, dual: false, prio: false }, last = plain, stack = [plain], from = 0, afterValue = false;
      while ((m = token.exec(text))) {
        var gap = text.slice(from, m.index), around = stack[stack.length - 1];
        from = token.lastIndex;
        if (m[0] === '(') { stack.push(marked.test(gap) ? mark(gap, around) : afterValue ? last : around); afterValue = false; continue; }
        if (m[0] === ')') { if (stack.length > 1) stack.pop(); afterValue = false; continue; }
        /* '90% 3,432,027원'이나 '120%·2인 130%'처럼 바로 이어진 값은 앞 값과 같은 기준이다. */
        var joined = afterValue && (/^\s*·|그 밖은/.test(gap) || !/[가-힣]/.test(gap.replace(/기준|이하/g, '')));
        last = mark(gap, joined ? last : around);
        afterValue = true;
        var v = Number(m[1] || 0), won = Number((m[2] || '0').replace(/,/g, ''));
        if ((!won && (v < 50 || v > 200)) || /^[을를]?\s?(초과|넘)/.test(text.slice(from))) continue;
        values.push({ v: v, won: won, n: last.n, dual: last.dual, prio: last.prio });
      }
    });
    if (!values.some(function (x) { return x.v; })) return null;
    var plus = /맞벌이[^.]{0,30}?(\d{2})\s?%p/.exec(all), asset = /부동산가액이?\s?([\d억,\s]+만원)\s?이하/.exec(all);
    var rest = all.replace(/한부모/g, '').replace(/대학생[^,.;]*부모/g, '');
    return { kind: /기준\s?중위소득/.test(all) ? 'median' : 'worker', page: page, values: values, plus: plus ? Number(plus[1]) : 0,
      birth: /(출산|출생)[^.]*(가산|완화|추가|상향|올라)/.test(all),
      raffle: /추첨/.test(all) && asset ? asset[1].trim() : '',
      parents: /부모/.test(rest), own: /본인/.test(rest.replace(/본인(과|·|이나|\s?또는)\s?배우자/g, '')) };
  }

  /* 우리 집에 맞는 기준만 고른다. low~top은 외벌이 기준(peak는 다른 순위까지 본 최댓값), dual은 맞벌이 기준이고,
     hard·hardDual은 1인·2인 가구 가산(LH 임대는 20%p·10%p)과 더 높은 기준을 쓰는 순위까지 더한 한계다. */
  function incomeLimits(rule, members, sale, announced) {
    var size = sale ? Math.max(members, 3) : members, extra = size === 1 ? 20 : size === 2 ? 10 : 0;
    var list = rule.values.map(function (x) {
      var b = x.won && x.n ? incomeBase(rule.kind, x.n, sale, announced) : null;
      return { v: x.won ? (b ? Math.round(x.won / b.won * 100) : 0) : x.v, exact: !!x.won, n: x.n, dual: x.dual };
    }).filter(function (x) { return x.v; });
    var side = function (dual) {
      var mine = list.filter(function (x) { return x.dual === dual && x.n === size; }), exact = mine.filter(function (x) { return x.exact; });
      var any = list.filter(function (x) { return x.dual === dual && (x.n === 0 || (size > 2 && x.n > 2)); });
      /* '1인 가구 100% 이하(4,576,036원)'처럼 비율과 금액이 다르면(가산을 이미 넣은 금액) 금액을 믿는다. */
      if (exact.length) mine = exact;
      var shown = (mine.length ? mine : any).map(function (x) { return x.v; });
      var most = any.length ? Math.max.apply(null, any.map(function (x) { return x.v; })) : 0;
      return { shown: shown, tagged: mine.length > 0, any: most, most: most ? most + extra : 0 };
    };
    var solo = side(false), dual = side(true);
    if (!solo.shown.length) solo = dual;
    if (!solo.shown.length) return null;
    var top = Math.max.apply(null, solo.shown), hard = Math.max(top, solo.most), both = dual.shown.length ? Math.max.apply(null, dual.shown) : 0;
    return { low: Math.min.apply(null, solo.shown), top: top, peak: Math.max(top, solo.any), hard: hard, higher: solo.tagged && hard > top,
      dual: Math.max(both, rule.plus ? top + rule.plus : 0), hardDual: Math.max(both, dual.most, rule.plus ? hard + rule.plus : 0) };
  }
  function coupleOf(profile) { return profile.members > 1 && profile.marriage !== '미혼'; }
  function onlyPrio(rule, prio) {
    var kept = rule.values.filter(function (x) { return x.prio === prio; });
    return kept.some(function (x) { return x.v; }) ? Object.assign({}, rule, { values: kept }) : null;
  }

  /* LH 임대의 소득 기준과 비교한다. 순위·계층에 따라 기준이 여러 개면 가장 낮은 기준 안일 때만 pass,
     맞벌이와 출산 자녀 가산까지 더한 한계를 넘을 때만 fail이고, 그 사이는 기준을 적어 주고 판정하지 않는다(info). */
  function evaluateIncome(notes, listing, profile) {
    var rule = incomeRule(notes);
    if (!rule) return null;
    var out = { page: rule.page, status: 'info' };
    var say = function (status, text) { out.status = status; out.text = text; return out; };
    if (rule.none) return say('none', '이 공고는 소득 기준이 없어요.');
    var members = profile.members, sale = listing.category !== 'lh_rent', f = specialFlags(profile);
    if (!members || !Number.isInteger(profile.income)) return say('input', '가구원 수와 월 소득을 넣으면 소득 기준을 비교해 드려요.');
    var young = MARRIED.indexOf(profile.marriage) === -1 && profile.marriage !== '예비' && !(profile.age >= 40);
    var ownIncome = rule.parents || rule.own || (!sale && /행복주택|청년|대학생|기숙사/.test((listing.name || '') + (listing.supplyType || '')));
    if (young && members > 1 && ownIncome) {
      return say('info', '청년·대학생은 본인 소득만 보거나 부모님 소득까지 함께 보기도 해요. 공고문의 소득 기준과 비교해 주세요.');
    }
    var base = incomeBase(rule.kind, members, sale, listing.announceDate);
    var lim = base && incomeLimits(onlyPrio(rule, false) || rule, members, sale, listing.announceDate);
    if (!lim) return say('info', '가구원 수별 금액은 공고문의 소득 기준표에서 확인해 주세요.');
    var couple = coupleOf(profile) && lim.dual > lim.top, kids = members > 1 && profile.children !== '0';
    var pct = percentOf(profile.income * 10000, base.won), home = base.label + '의 ' + pct + '%', many = lim.top > lim.low;
    var check = ' 공고문의 표와 비교해 주세요.';
    out.percent = pct;
    if (pct <= lim.low) return say('pass', home + '라 소득 기준(' + lim.low + '% 이하) 안이에요.');
    /* 2023년 3월 28일 이후 태어난 자녀가 있으면 1명에 10%p를 더해 준다. 막내가 2세 미만이면 확실히 여기에 든다. */
    if (rule.birth && kids && youngestOf(profile) === '2' && pct <= lim.low + 10) {
      return say('pass', home + '라 최근 태어난 자녀 가산을 더한 소득 기준(' + (lim.low + 10) + '% 이하) 안이에요.');
    }
    if (young && rule.parents) return say('info', home + '라 본인 소득 기준(' + lim.top + '% 이하)은 넘어요. 부모님 소득까지 더해서 보는 순위가 있으니' + check);
    var limit = '소득 기준(' + lim.top + '% 이하' + (couple ? ', 맞벌이면 ' + lim.dual + '%' : '') + ')';
    if (pct > Math.max(lim.hard, coupleOf(profile) ? lim.hardDual : 0) + (kids ? 20 : 0) && f.recipient !== true && f.singleParent !== true) {
      return say('fail', home + (many || lim.higher ? '라 가장 높은 소득 기준(' + Math.max(lim.hard, couple ? lim.hardDual : 0) + '%)도 넘어요.' : '라 ' + limit + '을 넘어요.'));
    }
    if (many) return say('info', home + '예요. 소득 기준이 순위나 계층에 따라 ' + lim.low + '~' + lim.peak + '%' + (couple && lim.dual > lim.peak ? '(맞벌이는 ' + lim.dual + '%까지)' : '') + '로 달라요.' + check);
    if (couple && pct <= lim.dual) return say('info', home + '예요. 소득 기준은 ' + lim.top + '% 이하이고, 맞벌이면 ' + lim.dual + '%까지 돼요.');
    return say('info', home + '라 ' + limit + '보다 높지만, ' + (lim.higher ? '순위나 계층에 따라 더 높은 기준을 쓰기도 해요.'
      : kids ? '최근 태어난 자녀가 있으면 더 높여 주기도 해요.' : '가구원 수가 적으면 더 높여 주기도 해요.') + check);
  }

  /* 특별공급 소득은 우선공급 → 일반공급 → 추첨공급 순서로 뽑는 기준이라, 넘더라도 '해당 안 됨'으로 보지 않는다.
     생애최초를 1인 가구로 신청하면(alone) 앞 단계 없이 추첨공급으로만 뽑는다. */
  function specialIncome(notes, listing, profile, alone) {
    var rule = incomeRule(notes), members = profile.members;
    if (!rule || rule.none || !members || !Number.isInteger(profile.income)) return null;
    var base = incomeBase(rule.kind, members, true, listing.announceDate);
    if (!base) return null;
    var limits = function (prio) { var r = onlyPrio(rule, prio); return r && incomeLimits(r, members, true, listing.announceDate); };
    var first = limits(true), next = limits(false), lim = next || first;
    if (!lim) return null;
    var pct = percentOf(profile.income * 10000, base.won), home = base.label + '의 ' + pct + '%', couple = coupleOf(profile) && lim.dual > lim.top;
    if (alone && pct <= lim.top) return { status: 'pass', text: home + '라 소득 기준(' + lim.top + '% 이하) 안이에요. 1인 가구는 추첨공급으로만 뽑아요.' };
    if (first && pct <= first.top) return { status: 'pass', text: home + '라 우선공급 소득 기준(' + first.top + '% 이하) 안이에요. 먼저 뽑는 물량에 들어가요.' };
    if (next && pct <= next.top) return { status: 'pass', text: home + '라 소득 기준(' + next.top + '% 이하) 안이에요.' };
    var name = (next ? '' : '우선공급 ') + '소득 기준';
    if (!next && !alone && !(couple && pct <= lim.dual)) {
      return { status: 'info', text: home + '라 우선공급 소득 기준(' + lim.top + '% 이하' + (couple ? ', 맞벌이면 ' + lim.dual + '%' : '') + ')은 넘어요. 그다음에 뽑는 물량의 기준은 공고문에서 확인해 주세요.' };
    }
    if (couple && pct <= lim.dual) return { status: 'info', text: home + '예요. ' + name + '은 ' + lim.top + '% 이하이고, 맞벌이면 ' + lim.dual + '%까지 돼요.' };
    return { status: 'info', text: home + '라 ' + name + '(' + lim.top + '% 이하' + (couple ? ', 맞벌이면 ' + lim.dual + '%' : '') + ')을 넘어요. ' +
      (rule.raffle ? '가진 부동산이 ' + rule.raffle + ' 이하면 추첨공급으로 신청할 수 있어요.' : '소득과 관계없이 뽑는 물량이 있는지 공고문에서 확인해 주세요.') };
  }

  /* ── 청약 가점 ──
     민영주택 1순위 가점제는 무주택 기간(32점)·부양가족 수(35점)·통장 가입 기간(17점)을 더한 84점 만점이다(주택공급에 관한 규칙 별표 1).
     만 30세 미만 미혼과 집이 있는 세대는 무주택 기간이 0점이다. 배우자 통장은 1~3점을 더하되 통장 점수는 17점까지만 인정한다.
     profile.points: home·years는 꽉 채운 햇수, family는 나를 뺀 사람 수, spouse는 배우자 통장 구간이다. */
  function scoreOf(profile) {
    var p = profile.points || {}, out = { missing: [], owner: !!profile.housing && profile.housing !== '무주택' };
    var married = MARRIED.indexOf(profile.marriage) !== -1;
    out.young = !married && !!profile.marriage && Number.isInteger(profile.age) && profile.age < 30;
    out.home = out.young || out.owner ? 0 : Number.isInteger(p.home) ? Math.min(32, 2 + p.home * 2) : null;
    out.family = Number.isInteger(p.family) ? Math.min(35, 5 + p.family * 5) : null;
    var mine = { '0': 1, '6': 2, '12': 3 }[profile.account] || (profile.account === '24' && p.years >= 2 ? p.years + 2 : 0);
    out.account = mine ? Math.min(17, mine + (married && { '0': 1, '12': 2, '24': 3 }[p.spouse] || 0)) : null;
    ['home', 'family', 'account'].forEach(function (k) { if (out[k] === null) out.missing.push(k); });
    out.total = out.missing.length ? null : out.home + out.family + out.account;
    return out;
  }
  /* 1순위에서 가점이 높은 순서로 뽑는 비율(%, 같은 규칙 제28조 2항·4항). [이 넓이까지, 비율]이다.
     규제지역이 아니면 시장·군수·구청장이 40% 안에서 정하므로 '최대'이고, 85㎡가 넘으면 모두 추첨이다. */
  var SCORE_SHARE = {
    speculative: [[60, 40], [85, 70], [Infinity, 80]],
    adjusted: [[60, 40], [85, 70], [Infinity, 50]],
    none: [[85, 40], [Infinity, 0]]
  };
  var ZONES = { speculative: '투기과열지구', adjusted: '조정대상지역' };
  /* 이 공고가 1순위를 가점제로도 뽑는지와 그 비율. 공공분양은 저축 총액·납입 횟수로 뽑으므로 null이다.
     shares가 비어 있으면 규제지역인지 모르는 공고다. ownerOut은 집이 있는 세대를 가점제에서 빼는지(규제지역만, 28조 6항). */
  function scoreRule(listing) {
    var deposit = listing.eligibility && listing.eligibility.checks && listing.eligibility.checks.deposit || {};
    if (listing.category !== 'apt' || listing.publicHousing !== false || (deposit.kind !== 'standard_table' && deposit.kind !== 'minimum')) return null;
    var table = SCORE_SHARE[listing.zone], areas = typeAreas(listing), from = 0, shares = [];
    (table || []).forEach(function (band) {
      var low = from, high = band[0];
      from = high;
      if (areas.length && !areas.some(function (a) { return a > low && a <= high; })) return;
      shares.push({ size: '전용 ' + (high === Infinity ? low + '㎡ 초과' : low ? low + '~' + high + '㎡' : high + '㎡ 이하'), percent: band[1] });
    });
    return { zone: ZONES[listing.zone] || '', known: !!table, upTo: listing.zone === 'none', shares: shares,
      lottery: !!table && shares.every(function (s) { return !s.percent; }), ownerOut: listing.zone in ZONES };
  }

  /* ── 아파트 접수 순서 ──
     특별공급 → 1순위 → 2순위로 접수일이 다르고, 같은 순위도 해당지역(집을 짓는 시·군)과 그 밖의 지역 날짜가 다를 수 있다.
     수집 단계에서 날짜가 모두 같은 순위는 지역 없이 하나로 합쳐 온다.
     LH 공공분양은 1순위와 2순위를 나누지 않고 일반공급(general)으로 한 번에 받고, 사전청약 당첨자(pre)만 먼저 받기도 한다. */
  var STEP_NAMES = { pre: '사전청약 당첨자', special: '특별공급', rank1: '1순위', rank2: '2순위', general: '일반공급' };
  var STEP_AREAS = { local: '해당지역', gg: '경기지역', other: '기타지역' };
  var ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
  function applySteps(listing) {
    return (Array.isArray(listing.steps) ? listing.steps : []).filter(function (s) {
      return s && STEP_NAMES[s.key] && ISO_DATE.test(s.start || '') && ISO_DATE.test(s.end || '');
    }).map(function (s) {
      var name = typeof s.label === 'string' && s.label || STEP_NAMES[s.key];
      return { key: s.key, area: STEP_AREAS[s.area] ? s.area : '', start: s.start, end: s.end,
        name: name, label: name + (STEP_AREAS[s.area] ? ' ' + STEP_AREAS[s.area] : '') };
    });
  }
  var METRO = ['서울', '부산', '대구', '인천', '광주', '대전', '울산', '세종'];
  /* 해당지역의 이름. 특별시·광역시는 시 전체, 그 밖은 집을 짓는 시·군이다. */
  function localArea(listing) {
    if (METRO.indexOf(listing.region) !== -1) return listing.region;
    return String(listing.address || listing.district || '').split(/\s+/).filter(function (w) {
      return /[가-힣]{2,}(시|군)$/.test(w) && !/(특별|광역|자치)시$/.test(w);
    })[0] || '';
  }
  /* 해당지역으로 인정받으려면 그 지역에 계속 살아야 하는 기간(예: '서울 2년 이상 계속 거주자가 우선'). 공고문 설명에 없으면 ''. */
  function localTerm(listing) {
    var notes = (listing.eligibility || {}).manualChecks || [];
    for (var i = 0; i < notes.length; i++) {
      var m = /우선|해당지역/.test(notes[i].label + notes[i].note) && String(notes[i].note).match(/(\d{1,2})\s*(년|개월)\s*이상\s*(?:계속\s*(?:해서\s*)?)?거주/);
      if (m) return m[1] + m[2];
    }
    return '';
  }
  /* 내가 사는 곳이 이 공고의 해당지역(local)·경기지역(gg)·기타지역(other) 가운데 어디인지. 모르면 ''. */
  function homeArea(listing, profile) {
    var home = profile.residence;
    if (regions.indexOf(home) === -1) return '';
    if (home !== listing.region) return home === '경기' ? 'gg' : 'other';
    if (METRO.indexOf(home) !== -1) return 'local';
    var city = localArea(listing);
    var district = normDistrict(profile.district);
    if (!city || !district) return '';
    return matchesArea(district, [city]) ? 'local' : home === '경기' ? 'gg' : 'other';
  }
  /* 통장 가입 기간과 사는 곳으로 고른 내 접수 단계. 정할 수 없으면 null. */
  function myStep(listing, profile, rank) {
    var steps = applySteps(listing);
    var general = steps.filter(function (s) { return s.key === 'general'; });
    if (general.length) return general[0];
    var key = rank && { first: 'rank1', second: 'rank2' }[rank.status];
    if (!key) return null;
    var mine = steps.filter(function (s) { return s.key === key; });
    if (mine.length < 2) return mine[0] || null;
    var area = homeArea(listing, profile);
    var at = function (a) { return mine.filter(function (s) { return s.area === a; })[0] || null; };
    return at(area) || (area === 'gg' ? at('other') : null);
  }

  /* 인터넷 신청을 받지 않는 공고. 공고문 분석 내용에 분명히 적혀 있을 때만 'onsite'(현장)·'post'(우편)로 본다. */
  function applyMethod(listing) {
    var review = listing.eligibility || {};
    var texts = (review.manualChecks || []).map(function (c) { return c.label + ': ' + c.note; }).concat(review.summary || '');
    var noNet = /(인터넷|모바일|온라인)[^.]{0,14}(안 되|안 돼|안 됩|불가|없이|받지 않)/;
    for (var i = 0; i < texts.length; i++) {
      var t = texts[i];
      if (/(인터넷|모바일|온라인)/.test(t) && !noNet.test(t)) continue;   /* 인터넷 신청을 함께 받을 수 있는 공고 */
      if (/우편\s?접수만/.test(t)) return 'post';
      if (noNet.test(t) || /현장\s?(접수|계약|신청)(으?로)?만|현장\s?접수로\s?(신청|받)/.test(t) || /현장에서만|현장에서 선착순으로|방문해야만/.test(t) ||
          /선착순\s?현장\s?(접수|계약)|현장\s?선착순/.test(t) || /(직접 방문해|직접 가서|현장에 가서)/.test(t)) return 'onsite';
    }
    return '';
  }

  /* ── 특별공급 ──
     공급 여부는 청약홈 주택형 정보의 유형별 세대수(specialUnits)와 공고문 분석(eligibility.specialSupply)으로 정한다.
     개인 조건(혼인·자녀·부양 등)은 법령의 기본 자격으로, 주택 소유·세대주 요건은 공고문 분석이 있으면 그것을, 없으면 법령 기본값을 쓴다.
     소득·자산 기준은 비교하지 않고 공고문 근거와 함께 보여만 준다. */
  var SPECIAL = [
    { key: 'newlywed', label: '신혼부부' },
    { key: 'newborn', label: '신생아' },
    { key: 'firstLife', label: '생애최초' },
    { key: 'multiChild', label: '다자녀가구' },
    { key: 'oldParent', label: '노부모 부양' },
    { key: 'youth', label: '청년' },
    { key: 'institution', label: '기관추천' },
    { key: 'relocated', label: '이전기관' }
  ];
  var SPECIAL_FLAGS = ['newborn', 'firstLife', 'oldParent', 'institution', 'relocated'];
  var MARRIED = ['신혼', '기혼7+'];

  function specialFlags(profile) { return profile.special || {}; }
  /* '해당하는 것' 체크를 하나라도 고르거나 '해당하는 게 없어요'를 누르면, 체크하지 않은 항목은 '해당 없음'으로 본다. */
  function specialTouched(profile) {
    var f = specialFlags(profile);
    return profile.traitsDone === true || SPECIAL_FLAGS.some(function (k) { return f[k] === true; });
  }
  /* 막내 나이 구간: '2'(2세 미만·임신 중) '6'(2~6세) '9'(7~9세) '10'(10세 이상). 예전에 저장한 '2세 이하 자녀' 체크는 '2'로 읽는다. */
  function youngestOf(profile) {
    if (specialFlags(profile).newborn === true) return '2';
    return profile.children && profile.children !== '0' ? profile.youngest || '' : '';
  }
  /* 공공주택 특별법을 따르는 공공분양. 예비신혼부부·6세 이하 자녀를 둔 한부모가족은 여기서만 신혼부부 특별공급을 신청할 수 있고,
     민영주택과 그 밖의 국민주택은 공고일에 혼인신고를 마친 지 7년 이내인 부부만 된다(주택공급에 관한 규칙 제41조). */
  function isPublicSale(listing) {
    if (typeof listing.publicHousing === 'boolean') return listing.publicHousing;
    return /공공분양|신혼희망타운/.test((listing.name || '') + ' ' + (listing.supplyType || ''));
  }

  /* 시·군·구 입력값 비교: 공백을 지우고, '전주'·'전주시'·'전주시 완산구'를 모두 전주시로 본다. */
  function normDistrict(v) { return String(v || '').replace(/\s+/g, ' ').trim(); }
  /* '서울특별시'·'인천광역시'처럼 시도 전체를 가리키는 이름. '광주시'는 경기도 광주시일 수 있어 넣지 않는다. */
  var WHOLE_AREA = { '서울특별시': ['서울'], '서울시': ['서울'], '부산광역시': ['부산'], '부산시': ['부산'], '대구광역시': ['대구'], '대구시': ['대구'],
    '인천광역시': ['인천'], '인천시': ['인천'], '광주광역시': ['광주'], '대전광역시': ['대전'], '대전시': ['대전'], '울산광역시': ['울산'], '울산시': ['울산'],
    '세종특별자치시': ['세종'], '세종시': ['세종'], '전남광주통합특별시': ['광주', '전남'] };
  function coversResidence(residence, areas) {
    return areas.some(function (a) { return (WHOLE_AREA[a] || []).indexOf(residence) !== -1; });
  }
  function matchesArea(district, areas) {
    /* 앞에 붙은 시도 이름을 떼고 첫머리만 비교한다. '남양주시'가 '양주시'로, '강동구'가 '동구'로 읽히면 안 된다. */
    var words = district.split(' ');
    var whole = district.replace(/ /g, '').replace(/^[가-힣]{2,4}?(특별자치시|특별자치도|통합특별시|특별시|광역시|도)(?=[가-힣]{2})/, '');
    return areas.some(function (a) {
      var stem = a.replace(/(시|군|구)$/, '');
      return whole.indexOf(a) === 0 || words.some(function (w) { return w === a || (stem.length >= 2 && w === stem); });
    });
  }

  /* 신청 대상(LH 임대). 나이·혼인·자녀로 알 수 있는 대상은 바로 비교하고, 대학생·수급자·장애인처럼 따로 물어봐야 아는 대상은
     '나에게 해당하는 것'에서 고른 값으로 비교한다. 그 항목을 아직 보지 않았으면 입력해 달라고 안내한다. */
  var TARGET_LABELS = { newlywed: '신혼부부', engaged: '예비신혼부부', married: '혼인가구', youngChild: '6세 이하 자녀가 있는 가구', newborn: '신생아 가구',
    minorChild: '미성년 자녀가 있는 가구', multiChild: '미성년 자녀 2명 이상 가구', singleParent: '한부모가족', youth: '만 19~39세 미혼 청년', student: '대학생',
    jobSeeker: '취업준비생', worker: '사회초년생·근로자', founder: '창업인', senior: '만 65세 이상', disabled: '장애인', veteran: '국가유공자',
    recipient: '수급자·차상위계층', housingBenefit: '주거급여 수급자', female: '여성', male: '남성', other: '공고문이 정한 대상' };
  var TRAITS = ['student', 'jobSeeker', 'worker', 'founder', 'disabled', 'veteran', 'recipient', 'housingBenefit'];
  /* 입주자격완화 공고는 신혼부부를 혼인 10년까지, 어린 자녀를 9세까지 넓혀 받는다. 공고문 분석에 그렇게 적혀 있을 때만 적용한다. */
  function relaxedFamily(listing) {
    var review = listing.eligibility || {};
    var text = [review.summary || ''].concat((review.manualChecks || []).map(function (c) { return c.label + ' ' + c.note; })).join(' ');
    return /혼인\s?(기간)?[^.]{0,14}10년/.test(text);
  }
  function targetStatus(key, profile, relaxed) {
    var m = profile.marriage, c = profile.children, age = profile.age, f = specialFlags(profile);
    var baby = f.newborn === true, young = youngestOf(profile), done = profile.traitsDone === true;
    function by(known, yes, ask) { return known ? { s: yes ? 'pass' : 'fail' } : { s: 'input', ask: ask }; }
    function flag(name) { return f[name] === true ? { s: 'pass' } : by(done, false, ['traits']); }
    if (key === 'newlywed') return relaxed && m === '기혼7+' ? flag('wed10') : by(m, m === '신혼', ['marriage']);
    if (key === 'engaged') return by(m, m === '예비', ['marriage']);
    if (key === 'married') return by(m, MARRIED.indexOf(m) !== -1, ['marriage']);
    if (key === 'multiChild') return by(c, c === '2' || c === '3+', ['children']);
    if (key === 'minorChild') return baby ? { s: 'pass' } : by(c, c !== '0', ['children']);
    if (key === 'youngChild' || key === 'newborn') {
      var ages = key === 'newborn' ? ['2'] : relaxed ? ['2', '6', '9'] : ['2', '6'];
      if (!young && c !== '0') return { s: 'input', ask: [c ? 'youngest' : 'children'] };
      return { s: ages.indexOf(young) !== -1 ? 'pass' : 'fail' };
    }
    if (key === 'singleParent') return MARRIED.indexOf(m) !== -1 || (c === '0' && !baby) ? { s: 'fail' } : flag('singleParent');
    if (key === 'senior') return by(Number.isInteger(age), age >= 65, ['age']);
    if (key === 'youth') {
      if ((Number.isInteger(age) && (age < 19 || age > 39)) || MARRIED.indexOf(m) !== -1) return { s: 'fail' };
      return by(Number.isInteger(age) && m, true, (Number.isInteger(age) ? [] : ['age']).concat(m ? [] : ['marriage']));
    }
    if (key === 'female' || key === 'male') return by(profile.gender, profile.gender === (key === 'female' ? '여성' : '남성'), ['gender']);
    if (TRAITS.indexOf(key) !== -1) return flag(key);
    return { s: 'unknown' };
  }
  function evaluateTarget(rule, profile, relaxed) {
    var worst = null, rank = { fail: 3, unknown: 2, input: 1, pass: 0 };
    var clauses = Array.isArray(rule.allOf) ? rule.allOf : [];
    if (!clauses.length) return { status: 'unknown', text: '공고문에서 신청 대상을 확인해 주세요.' };
    var asks = [];
    clauses.forEach(function (clause) {
      var keys = clause.anyOf || [];
      var st = keys.map(function (k) { return targetStatus(k, profile, relaxed); });
      var at = function (s) { return keys.filter(function (k, i) { return st[i].s === s; }); };
      var names = function (list) { return list.map(function (k) { return TARGET_LABELS[k] || TARGET_LABELS.other; }); };
      var only = function (list) { return list.length > 4 ? list.slice(0, 4).join('·') + ' 등 정해진 대상만 신청할 수 있어요.' : list.join('·') + '만 신청할 수 있어요.'; };
      var r;
      if (at('pass').length) r = { status: 'pass', text: '신청 대상(' + names(at('pass'))[0] + ')에 해당해요.' };
      else if (at('input').length) {
        r = { status: 'input', asks: [] };
        st.forEach(function (x) { (x.ask || []).forEach(function (k) { if (r.asks.indexOf(k) === -1) r.asks.push(k); if (asks.indexOf(k) === -1) asks.push(k); }); });
        r.text = only(names(at('input'))) + ' ' + askText(r.asks);
      } else if (at('unknown').length) r = { status: 'unknown', text: names(at('unknown')).join('·') + '에 해당해야 신청할 수 있어요. 해당하는지 확인해 주세요.' };
      else r = { status: 'fail', text: only(names(keys)) };
      r.clause = clause; r.targets = names(keys);
      if (!worst || rank[r.status] > rank[worst.status]) worst = r;
    });
    if (worst.status === 'input') { worst.status = 'unknown'; worst.asks = asks; }
    return worst;
  }

  /* 생애최초 특별공급을 1인 가구(혼인 중이 아니고 미혼 자녀도 없는 사람)가 신청할 수 없는 공고.
     공공분양은 모두 그렇고(주택공급에 관한 규칙 제43조), 그 밖에는 공고문 분석에 그렇게 적혀 있을 때만 본다. */
  function familyOnly(info) {
    var text = (info && Array.isArray(info.requirements) ? info.requirements : []).map(function (q) { return q.note || ''; }).join(' ');
    return /혼인[^.]*자녀[^.]*있어야/.test(text) && !/1인\s?가구(도|가|는)?\s?(신청할 수 있|가능)/.test(text);
  }
  /* rule: publicSale 공공분양인지, family 생애최초가 결혼했거나 자녀가 있는 사람만인지, small 전용 60㎡ 이하 집이 있는지 */
  function personalCheck(key, profile, touched, rule) {
    var publicSale = rule.publicSale, m = profile.marriage, f = specialFlags(profile), c = profile.children, young = youngestOf(profile);
    function need(text, ask) { return { status: 'unknown', needsInput: true, text: text, ask: ask || 'traits' }; }
    function flag(name, yes, no, ask) {
      if (f[name] === true) return { status: 'pass', text: yes };
      return touched ? { status: 'fail', text: no } : need(ask);
    }
    if (key === 'newlywed') {
      if (!m) return need('혼인 여부를 고르면 확인돼요.', 'marriage');
      if (m === '신혼') return { status: 'pass', text: '혼인 7년 이내 부부예요.' };
      if (!publicSale) {
        return { status: 'fail', text: m === '예비' ? '이 공고는 공고일에 혼인신고를 마친 부부만 신청할 수 있어요. 예비신혼부부는 공공분양에서 신청할 수 있어요.'
          : '공고일 기준 혼인 7년 이내인 부부만 신청할 수 있어요.' };
      }
      if (m === '예비') return { status: 'pass', text: '공공분양이라 예비신혼부부로 신청할 수 있어요. 입주 전까지 혼인신고를 해야 해요.' };
      /* 공공분양은 6세 이하 자녀가 있으면 혼인 7년이 지났거나 한부모가족이어도 된다. */
      var family = m === '기혼7+' || f.singleParent === true;
      if (family && c !== '0' && !young) return c ? need('막내 나이를 고르면 확인돼요.', 'youngest') : need('미성년 자녀 수를 고르면 확인돼요.', 'children');
      if (family && (young === '2' || young === '6')) return { status: 'pass', text: '6세 이하 자녀가 있어 신청할 수 있어요.' };
      return { status: 'fail', text: '혼인 7년 이내 부부, 예비신혼부부, 6세 이하 자녀가 있는 부부·한부모가족이 대상이에요.' };
    }
    if (key === 'multiChild') {
      if (!c) return need('미성년 자녀 수를 고르면 확인돼요.', 'children');
      return c === '2' || c === '3+' ? { status: 'pass', text: '미성년 자녀가 2명 이상이에요.' }
        : { status: 'fail', text: '미성년 자녀(태아 포함)가 2명 이상이어야 해요.' };
    }
    if (key === 'newborn') {
      if (young === '2') return { status: 'pass', text: '2세 미만 자녀(임신 중 포함)가 있어요.' };
      if (!young && c !== '0') return c ? need('막내 나이를 고르면 확인돼요.', 'youngest') : need('미성년 자녀 수를 고르면 확인돼요.', 'children');
      return { status: 'fail', text: '2세 미만 자녀(임신·입양 포함)가 있어야 해요.' };
    }
    if (key === 'firstLife') {
      var first = flag('firstLife', '세대원 모두 집을 가져 본 적이 없어요.', '세대원 모두 지금까지 집을 가져 본 적이 없어야 해요.', '‘해당하는 것’에서 생애최초인지 고르면 확인돼요.');
      if (first.status !== 'pass' || MARRIED.indexOf(m) !== -1 || (c && c !== '0')) return first;
      if (rule.family) {
        if (!m) return need('혼인 여부를 고르면 확인돼요.', 'marriage');
        if (!c) return need('미성년 자녀 수를 고르면 확인돼요.', 'children');
        return { status: 'fail', text: '결혼했거나 미혼 자녀가 있어야 해요. 이 공고는 1인 가구를 받지 않아요.' };
      }
      /* 민영주택은 1인 가구도 되지만, 혼자 사는 단독세대는 전용 60㎡ 이하만 신청할 수 있다. 부모님 등과 함께 사는 세대원은 상관없다. */
      if (!m || profile.householder === '세대원') return first;
      if (rule.small) { first.text += ' 혼자 사는 단독세대라면 전용 60㎡ 이하만 신청할 수 있어요.'; return first; }
      return { status: 'unknown', text: '혼자 사는 단독세대는 신청할 수 없어요(전용 60㎡ 이하 집이 없는 공고예요). 부모님 등과 한 세대로 살면 신청할 수 있어요.' };
    }
    if (key === 'oldParent') return flag('oldParent', '만 65세 이상 부모님을 3년 넘게 모시고 있어요.', '만 65세 이상 직계존속을 3년 이상 계속 부양해야 해요.', '‘해당하는 것’에서 부모님을 모시는지 고르면 확인돼요.');
    if (key === 'institution' && (f.disabled === true || f.veteran === true)) {
      return { status: 'pass', text: (f.disabled ? '장애인은' : '국가유공자는') + ' 기관추천 대상이에요. 신청 전에 해당 기관의 추천을 받아야 해요.' };
    }
    if (key === 'institution') return flag('institution', '기관 추천 대상이에요. 신청 전에 해당 기관의 추천을 받아야 해요.', '장애인·국가유공자·중소기업 근로자 등 기관의 추천을 받은 분이 대상이에요.', '‘해당하는 것’에서 기관 추천 대상인지 고르면 확인돼요.');
    if (key === 'relocated') return flag('relocated', '이전 공공기관 종사자예요. 소속 기관 확인을 받아야 해요.', '혁신도시 등으로 옮긴 공공기관 종사자가 대상이에요.', '‘해당하는 것’에서 이전 공공기관에 다니는지 고르면 확인돼요.');
    if (key === 'youth') {
      var age = profile.age;
      if (!Number.isInteger(age)) return need('만 나이를 입력하면 확인돼요.', 'age');
      if (age < 19 || age > 39) return { status: 'fail', text: '만 19~39세만 신청할 수 있어요.' };
      if (!m) return need('혼인 여부를 고르면 확인돼요.', 'marriage');
      if (MARRIED.indexOf(m) !== -1) return { status: 'fail', text: '미혼인 청년만 신청할 수 있어요.' };
      return { status: 'pass', text: '만 19~39세 미혼이에요.' };
    }
    return need('공고문에서 확인해 주세요.');
  }

  /* 특별공급도 청약통장이 있어야 한다. 생애최초·노부모 부양은 1순위 가입 기간을, 나머지는 6개월을 채워야 한다.
     기관추천은 추천 대상에 따라 다르고 이전기관은 통장을 보지 않아 비교하지 않는다. 가입 기간을 아직 안 넣었으면 기준만 알려 준다. */
  function accountCheck(key, listing, profile, depositRow) {
    if (key === 'institution' || key === 'relocated') return null;
    if (profile.deposit === 0) return { label: '청약통장', status: 'fail', text: '청약통장에 가입해 있어야 신청할 수 있어요.' };
    if (depositRow && (depositRow.status === 'fail' || depositRow.secondOnly)) return { label: '청약통장', status: 'fail', text: depositRow.lack || depositRow.text };
    var rule = key === 'firstLife' || key === 'oldParent' ? rankRule(listing) : { months: 6 };
    if (!rule) return null;
    var term = termText(rule.months), span = ACCOUNT_SPAN[profile.account];
    if (span && span[0] >= rule.months) return { label: '청약통장', status: 'pass', text: '통장 가입 기간(' + term + ')을 채웠어요.' };
    return { label: '청약통장', status: span && span[1] <= rule.months ? 'fail' : 'info', text: '통장에 가입한 지 ' + term + '이 지나야 신청할 수 있어요.' };
  }

  function evaluateSpecial(listing, profile, usable, checks) {
    var row = function (key) { return checks.filter(function (r) { return r.key === key; })[0]; };
    var residenceRow = row('residence'), depositRow = row('deposit');
    var units = listing.specialUnits && typeof listing.specialUnits === 'object' ? listing.specialUnits : null;
    var info = usable && listing.eligibility && listing.eligibility.specialSupply || {};
    var sourceUrl = listing.eligibility && listing.eligibility.sourceUrl;
    var touched = specialTouched(profile), smallest = smallestArea(listing);
    var offered = [], absent = [], unknown = [];
    SPECIAL.forEach(function (t) {
      var a = info[t.key] && typeof info[t.key] === 'object' ? info[t.key] : null;
      var n = units && Number.isInteger(units[t.key]) ? units[t.key] : null;
      var yes = (n != null && n > 0) || (a && a.offered === 'yes');
      var no = !yes && ((n != null && n === 0) || (a && a.offered === 'no'));
      if (no) { absent.push(t.label); return; }
      if (!yes) { unknown.push(t.label); return; }
      var rows = [];
      var publicSale = isPublicSale(listing) || !!(a && /예비\s?신혼/.test(JSON.stringify(a.requirements || []) + (a.quote || '')));
      var p = personalCheck(t.key, profile, touched, { publicSale: publicSale, family: publicSale || familyOnly(a), small: smallest == null || smallest <= 60 });
      rows.push({ label: '대상', status: p.status, text: p.text, needsInput: p.needsInput, ask: p.ask });
      var housing = a && a.housing ? a.housing : t.key === 'relocated' ? null : 'none';
      if (housing === 'none') {
        var h = profile.housing;
        rows.push(!h ? { label: '주택 수', status: 'unknown', needsInput: true, ask: 'housing', text: '무주택세대구성원만 신청할 수 있어요. 주택 수를 고르면 확인돼요.' }
          : h === '무주택' ? { label: '주택 수', status: 'pass', text: '무주택세대구성원 요건에 맞아요.' }
          : { label: '주택 수', status: 'fail', text: '세대원 모두 집이 없어야(무주택) 신청할 수 있어요.' });
      }
      var account = accountCheck(t.key, listing, profile, depositRow);
      if (account) rows.push(account);
      var head = a && a.householder ? a.householder : t.key === 'oldParent' ? 'required' : null;
      if (head === 'required') {
        var hh = profile.householder;
        rows.push(!hh ? { label: '세대주', status: 'unknown', needsInput: true, ask: 'householder', text: '세대주만 신청할 수 있어요. 세대주 여부를 고르면 확인돼요.' }
          : hh === '세대주' ? { label: '세대주', status: 'pass', text: '세대주 요건에 맞아요.' }
          : { label: '세대주', status: 'fail', text: '세대주만 신청할 수 있어요.' });
      }
      /* 청년 특별공급은 본인 소득만 따로 보므로 가구 소득과 비교하지 않는다. */
      var limited = a && t.key !== 'youth' ? incomeRule(a.requirements) : null, entered = profile.members && Number.isInteger(profile.income);
      var income = limited && entered ? specialIncome(a.requirements, listing, profile, t.key === 'firstLife' && MARRIED.indexOf(profile.marriage) === -1 && !(profile.children && profile.children !== '0')) : null;
      if (income) rows.push({ label: '소득', status: income.status, text: income.text });
      if (residenceRow && residenceRow.status === 'fail' && t.key !== 'institution' && t.key !== 'relocated') {
        rows.push({ label: '거주지', status: 'fail', text: '일반공급과 같은 거주지 요건에 맞지 않아요.' });
      }
      var status = rows.some(function (r) { return r.status === 'fail'; }) ? 'fail'
        : rows.some(function (r) { return r.status === 'unknown'; }) ? 'unknown' : 'pass';
      offered.push({ key: t.key, label: t.label, units: n, status: status, rows: rows, askIncome: !!limited && !limited.none && !entered,
        requirements: a && Array.isArray(a.requirements) ? a.requirements : [],
        quote: a && a.quote || '', page: a && a.page || 0, sourceUrl: sourceUrl });
    });
    return { offered: offered, absent: absent, unknown: unknown, touched: touched,
      eligible: offered.filter(function (o) { return o.status === 'pass'; }) };
  }
  /* 주택공급에 관한 규칙 별표 2의 민영주택 청약 예치기준금액(원). 주민등록 거주지 기준. */
  var DEPOSIT_TABLE = {
    capital: [3000000, 6000000, 10000000, 15000000],   /* 특별시·부산광역시 */
    metro: [2500000, 4000000, 7000000, 10000000],      /* 그 밖의 광역시 */
    other: [2000000, 3000000, 4000000, 5000000]        /* 특별시·광역시를 제외한 지역 */
  };
  function standardDeposit(residence, area) {
    var group = (residence === '서울' || residence === '부산') ? 'capital'
      : ['인천', '대구', '광주', '대전', '울산'].indexOf(residence) !== -1 ? 'metro' : 'other';
    var idx = area <= 85 ? 0 : area <= 102 ? 1 : area <= 135 ? 2 : 3;
    return DEPOSIT_TABLE[group][idx];
  }
  /* 주택형 라벨(예: "059.7100A")에서 전용면적을 읽어 가장 작은 값을 쓴다. */
  function typeAreas(listing) {
    return (listing.types || []).map(function (t) {
      var m = String(t.label || '').match(/^0*(\d+(?:\.\d+)?)/);
      return m ? Number(m[1]) : NaN;
    }).filter(function (n) { return isFinite(n) && n > 10 && n < 400; });
  }
  function smallestArea(listing) {
    var areas = typeAreas(listing);
    return areas.length ? Math.round(Math.min.apply(null, areas) * 100) / 100 : null;
  }

  /* 만 원 단위 금액을 "6억 1,345만 원"처럼 읽기 쉽게 바꾼다. */
  function formatManwon(n) {
    if (n == null || !isFinite(n)) return '';
    n = Math.round(Number(n));
    if (n <= 0) return '0원';
    var eok = Math.floor(n / 10000), man = n % 10000;
    var parts = [];
    if (eok) parts.push(eok.toLocaleString('ko-KR') + '억');
    if (man) parts.push(man.toLocaleString('ko-KR') + '만');
    return parts.join(' ') + ' 원';
  }
  /* 입주자격을 완화한 LH 임대가 집이 있는 세대를 받아 주는 조건 */
  function easedHome(rule, notes, housing) {
    var text = [rule.quote].concat((notes || []).filter(function (c) { return /주택/.test(c.label) && /완화|무주택으로/.test(c.label + c.note); })
      .map(function (c) { return c.note; })).join(' ');
    var near = /(연접|인접)\s*지역/.test(text) && /주택[^.]{0,20}없/.test(text), small = /소형|저가|60㎡/.test(text);
    return (near ? '집이 있어도 이 지역과 이웃 지역에 없으면 신청할 수 있어요.' + (small ? ' 작고 값싼 집(소형·저가주택)도 괜찮아요.' : '')
      : small ? '집이 있어도 작고 값싼 집(소형·저가주택)이면 신청할 수 있어요.' : '무주택이 원칙이지만, 집이 있어도 받아 주는 완화 기준이 있어요.') +
      (housing === '2주택+' && /2\s*(호|세대|채)[^.]{0,12}이상/.test(text) ? ' 집이 2채 이상이면 안 될 수 있어요.' : '');
  }
  /* 모자란 금액은 '250만 원'처럼 적고, 만 원으로 떨어지지 않을 때만 원 단위까지 적는다. */
  function lackText(won) { return won % 10000 === 0 ? formatManwon(won / 10000) : won.toLocaleString('ko-KR') + '원'; }
  function formatPriceRange(min, max) {
    if (min == null) return '';
    if (max == null || max === min) return formatManwon(min);
    return formatManwon(min) + ' ~ ' + formatManwon(max);
  }

  /* 관심 공고 일정을 iCalendar(.ics) 종일 일정으로 만든다. 아이폰·구글 캘린더에서 바로 열린다. */
  function icsText(s) {
    return String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([,;])/g, '\\$1');
  }
  function icsDate(iso) { return String(iso).replace(/-/g, ''); }
  function nextDay(iso) {
    var d = new Date(iso + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10).replace(/-/g, '');
  }
  function fold(line) {
    /* RFC 5545: 75옥텟 이내로 접는다. 한글은 UTF-8 3바이트라 글자 수 기준 24자로 자른다. */
    var out = [], cur = '', bytes = 0;
    for (var i = 0; i < line.length; i++) {
      var ch = line[i], b = ch.charCodeAt(0) < 0x80 ? 1 : 3;
      if (bytes + b > 73) { out.push(cur); cur = ' '; bytes = 1; }
      cur += ch; bytes += b;
    }
    out.push(cur);
    return out.join('\r\n');
  }
  /* mySteps(공고)를 주면 아파트 공고는 돌려준 접수 단계만 넣는다(내 순위의 접수일만). null이면 모든 단계를 넣는다. */
  function buildICS(listings, now, mySteps) {
    now = now || new Date();
    var stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    var lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//cheongyak-ddak//ko', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:청약딱 관심 공고'];
    var dateRe = /^\d{4}-\d{2}-\d{2}$/;
    var today = new Date(now.getTime() + 9 * 3600000).toISOString().slice(0, 10); /* 지난 일정은 넣지 않는다 */
    (listings || []).forEach(function (L) {
      var events = [];
      var steps = applySteps(L).filter(function (s) { return s.key !== 'pre'; });
      if (steps.length) {
        /* 아파트는 날짜마다 신청할 수 있는 사람이 달라서 '접수 시작·마감' 대신 단계 이름으로 넣는다. */
        ((mySteps && mySteps(L)) || steps).forEach(function (s) {
          var key = s.key + (s.area ? '-' + s.area : '');
          if (s.start === s.end) { events.push({ key: key, date: s.start, title: s.label + ' 접수' }); return; }
          events.push({ key: key, date: s.start, title: s.label + ' 접수 시작' });
          events.push({ key: key + '-end', date: s.end, title: s.label + ' 접수 마감' });
        });
      } else {
        if (dateRe.test(L.specialStart || '') && L.specialStart !== L.applyStart) events.push({ key: 'special', date: L.specialStart, title: '특별공급 접수' });
        if (dateRe.test(L.applyStart || '')) events.push({ key: 'start', date: L.applyStart, title: '접수 시작' });
        if (dateRe.test(L.applyEnd || '') && L.applyEnd !== L.applyStart) events.push({ key: 'end', date: L.applyEnd, title: '접수 마감' });
        else if (dateRe.test(L.applyEnd || '') && !events.length) events.push({ key: 'end', date: L.applyEnd, title: '접수 마감' });
      }
      if (dateRe.test(L.winnersDate || '')) events.push({ key: 'winners', date: L.winnersDate, title: '당첨자 발표' });
      events.filter(function (ev) { return ev.date >= today; }).forEach(function (ev) {
        lines.push('BEGIN:VEVENT');
        lines.push('UID:' + icsText(L.id) + '-' + ev.key + '@cheongyak-ddak');
        lines.push('DTSTAMP:' + stamp);
        lines.push('DTSTART;VALUE=DATE:' + icsDate(ev.date));
        lines.push('DTEND;VALUE=DATE:' + nextDay(ev.date));
        lines.push(fold('SUMMARY:[' + ev.title + '] ' + icsText(L.name)));
        lines.push(fold('DESCRIPTION:' + icsText('청약딱에서 담은 공고입니다. 일정과 자격은 공고문 원문에서 확인하세요.')));
        if (L.detailUrl) lines.push(fold('URL:' + L.detailUrl));
        if (ev.key !== 'winners') {
          /* 종일 일정 기준 -15시간 = 전날 오전 9시 */
          lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + icsText(ev.title), 'TRIGGER:-PT15H', 'END:VALARM');
        } else {
          /* 발표 당일 오전 9시 */
          lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + icsText(ev.title), 'TRIGGER:PT9H', 'END:VALARM');
        }
        lines.push('END:VEVENT');
      });
    });
    lines.push('END:VCALENDAR');
    return lines.join('\r\n') + '\r\n';
  }

  /* 청약 용어 풀이. 화면의 ? 버튼과 '청약 용어 풀이' 목록이 같은 글을 쓴다. 세부 기준은 공고마다 다를 수 있다. */
  var GLOSSARY = [
    { term: '아파트 분양(APT)', group: '공급 방식', text: '정식 아파트 청약이에요. 특별공급을 먼저 받고, 그다음 일반공급 1순위·2순위를 받아요. 그래도 남은 집은 나중에 무순위로 다시 나와요.' },
    { term: '일반공급', group: '공급 방식', text: '특별공급을 뺀 나머지 집을 청약통장이 있는 누구나 신청하게 하는 방식이에요. 1순위·2순위로 나눠 1순위부터 뽑아요.' },
    { term: '1순위·2순위', group: '공급 방식', text: '청약통장 가입 기간과 예치금(또는 납입 횟수)을 채우면 1순위예요. 보통 수도권은 가입 1년, 그 밖의 지역은 6개월이 기준이고, 규제지역은 더 길어요. 1순위가 아닌 통장 가입자는 2순위예요.' },
    { term: '가점제·추첨제', group: '공급 방식', text: '가점제는 무주택 기간·부양가족 수·통장 가입 기간을 점수(84점 만점)로 매겨 높은 순으로 뽑고, 추첨제는 자격만 되면 무작위로 뽑아요.' },
    { term: '특별공급', group: '공급 방식', text: '신혼부부·다자녀·생애최초처럼 나라가 도와주려는 사람에게 일반공급과 따로 떼어 둔 물량이에요. 일반 경쟁보다 당첨 기회가 크지만, 원칙적으로 한 세대가 평생 한 번만 당첨될 수 있어요.' },
    { term: '무순위·잔여세대', group: '공급 방식', text: '정식 청약이 끝난 뒤 계약 포기·부적격 당첨 등으로 남은 집을 다시 모집하는 거예요(흔히 줍줍). 순위 없이 추첨하고, 청약통장이 필요 없는 경우가 많아요. 무주택·거주지 조건은 공고마다 달라요.' },
    { term: '임의공급', group: '공급 방식', text: '무순위 모집까지 했는데도 남은 집을 사업주체가 자율적으로 파는 거예요. 자격 조건을 사업주체가 정해서 통장·주택 수 제한이 거의 없는 경우가 많아요. 선착순이나 추첨으로 정해요.' },
    { term: '불법행위 재공급', group: '공급 방식', text: '위장전입·청약통장 매매 같은 불법으로 당첨된 집의 계약이 취소되어 다시 공급하는 거예요. 보통 무주택 세대구성원 등 공고에서 정한 사람만 신청할 수 있어요.' },
    { term: '오피스텔·도시형생활주택', group: '주택 종류', text: '아파트 청약 규칙(주택공급에 관한 규칙)이 아닌 다른 법을 따라서 청약통장이 필요 없고, 집이 있어도 신청할 수 있는 경우가 많아요.' },
    { term: '공공지원민간임대', group: '주택 종류', text: '민간 회사가 짓고 나라의 지원을 받아 시세보다 싼 임대료로 오래(보통 8~10년) 살 수 있는 임대주택이에요. 내 집이 되는 분양과는 달라요.' },
    { term: '공공분양', group: '주택 종류', text: 'LH 같은 공공기관이 지어서 파는 아파트예요. 내 집이 되고, 분양가가 주변 시세보다 싼 편이에요. 무주택이어야 하고 소득·자산 기준이 있는 경우가 많아요.' },
    { term: '행복주택', group: 'LH 임대주택', text: '청년·신혼부부·대학생·고령자·주거급여 수급자에게 시세의 60~80%로 빌려주는 새 아파트예요. 대상에 따라 10~20년까지 살 수 있어요.' },
    { term: '국민임대', group: 'LH 임대주택', text: '소득이 낮은 무주택 가구가 시세의 60~80%로 최대 30년까지 살 수 있는 아파트예요.' },
    { term: '영구임대', group: 'LH 임대주택', text: '기초생활수급자·국가유공자·한부모가족·장애인 등에게 시세의 30% 정도로 최대 50년까지 빌려주는 아파트예요. 보통 그 시·군에 사는 사람만 받고, 주민센터에서 신청하는 곳이 많아요.' },
    { term: '통합공공임대', group: 'LH 임대주택', text: '영구임대·국민임대·행복주택을 하나로 합친 임대주택이에요. 소득이 낮을수록 임대료가 싸고(시세의 35~90%), 최대 30년까지 살 수 있어요.' },
    { term: '공공임대', group: 'LH 임대주택', text: '5년·10년·50년 동안 빌려 사는 아파트예요. 5년·10년 공공임대는 기간이 끝나면 살던 사람이 먼저 살(분양받을) 기회를 받아요.' },
    { term: '매입임대', group: 'LH 임대주택', text: 'LH가 도심의 빌라·오피스텔을 사들여 시세보다 싸게(보통 30~50%, 유형에 따라 70~80%) 다시 빌려주는 집이에요. 청년형, 신혼·신생아형, 고령자형 등이 있어요.' },
    { term: '전세임대', group: 'LH 임대주택', text: '내가 살고 싶은 전셋집을 찾아 오면 LH가 집주인과 전세 계약을 맺고 싸게 다시 빌려줘요. 그래서 전국 어디서나 신청할 수 있어요. 지원받는 전세금에 한도가 있어요.' },
    { term: '신혼희망타운', group: 'LH 임대주택', text: '신혼부부에게 맞춰 지은 단지예요. 분양(내 집)과 행복주택(임대)이 섞여 있고, 신혼부부·예비신혼부부·6세 이하 자녀가 있는 한부모가족이 대상이에요.' },
    { term: '예비입주자', group: 'LH 임대주택', text: '지금 비어 있는 집이 아니라, 앞으로 빈집이 나오면 순서대로 들어갈 사람을 미리 뽑는 거예요. 순번에 따라 몇 달에서 몇 년을 기다릴 수 있어요.' },
    { term: '신혼부부', group: '특별공급 유형', text: '공고일 기준 혼인신고한 지 7년 이내인 무주택 부부가 대상이에요. 공공분양은 예비신혼부부와 6세 이하 자녀가 있는 부부·한부모가족도 신청할 수 있어요. 소득·자산 기준이 있어요.' },
    { term: '신생아', group: '특별공급 유형', text: '공고일 기준 2년 안에 태어난 자녀(임신·입양 포함)가 있는 무주택 가구가 대상이에요. 소득·자산 기준이 있어요.' },
    { term: '생애최초', group: '특별공급 유형', text: '세대원 모두 지금까지 집을 가져 본 적이 없는 무주택 가구가 대상이에요. 5년 이상 소득세 납부, 혼인·자녀 등 조건과 소득·자산 기준이 함께 붙어요.' },
    { term: '다자녀가구', group: '특별공급 유형', text: '미성년 자녀(태아 포함)가 2명 이상인 무주택 가구가 대상이에요. 자녀 수·무주택 기간 등으로 점수를 매겨요.' },
    { term: '노부모 부양', group: '특별공급 유형', text: '만 65세 이상 부모님(조부모 포함)을 3년 넘게 같은 등본에서 모신 무주택 세대주가 대상이에요.' },
    { term: '청년', group: '특별공급 유형', text: '만 19~39세 미혼 무주택자가 대상이에요. 주로 공공분양(뉴홈)에 있고, 소득·자산 기준이 있어요.' },
    { term: '기관추천', group: '특별공급 유형', text: '장애인·국가유공자·중소기업 근로자·장기복무 군인 등 해당 기관의 추천을 받은 무주택자가 대상이에요. 추천 신청 마감이 청약일보다 빨라요.' },
    { term: '이전기관', group: '특별공급 유형', text: '혁신도시 등으로 옮겨 간 공공기관 종사자에게 주는 물량이에요. 소속 기관의 확인을 받아야 해요.' },
    { term: '무주택세대구성원', group: '자격 용어', text: '나와 같은 주민등록등본에 있는 세대원 모두가 집을 가지고 있지 않은 상태예요. 배우자는 따로 살아도 세대원으로 봐요.' },
    { term: '세대주', group: '자격 용어', text: '주민등록등본 맨 위에 이름이 있는 사람이에요. 세대주만 신청할 수 있는 공고도 있어요.' },
    { term: '예치금', group: '자격 용어', text: '청약통장에 넣어 둔 금액이에요. 민영주택은 사는 지역과 집 크기(전용면적)에 따라 1순위에 필요한 금액이 정해져 있어요.' },
    { term: '해당지역·기타지역', group: '자격 용어', text: '해당지역은 집을 짓는 시·군에 사는 사람, 기타지역은 그 밖의 신청 가능한 지역에 사는 사람이에요. 경쟁이 있으면 해당지역이 먼저 뽑혀요.' },
    { term: '규제지역', group: '자격 용어', text: '투기과열지구·청약과열지역을 말해요. 여기서는 1순위 조건(세대주·무주택 등)과 재당첨 제한이 더 엄격해요.' },
    { term: '분양가상한제', group: '자격 용어', text: '땅값과 건축비로 계산한 금액보다 비싸게 팔 수 없게 막은 제도예요. 주변 시세보다 싼 경우가 많지만, 당첨되면 10년 동안 규제지역 아파트와 공공분양에 다시 당첨될 수 없고 일정 기간 팔 수 없어요.' },
    { term: '재당첨 제한', group: '자격 용어', text: '한 번 당첨되면 정해진 기간(공고마다 다름) 동안 다른 청약에 당첨될 수 없는 규칙이에요.' },
    { term: '자산 기준', group: '자격 용어', text: '집·땅·예금·주식·자동차 등을 모두 더하고 빚을 뺀 금액의 한도예요. 공공분양·공공임대에 있고, 자동차 가격에는 따로 한도가 있어요. 금액은 해마다 바뀌어서 공고문에 적힌 값을 봐야 해요.' },
    { term: '기준 중위소득', group: '자격 용어', text: '우리나라 모든 가구를 소득 순서로 세웠을 때 한가운데 가구의 소득이에요. 통합공공임대나 수급자 기준에 써요. ' +
      '2026년에는 한 달에 ' + tableText(MEDIAN_INCOME[2026]) + '이에요.' },
    { term: '차상위계층', group: '자격 용어', text: '기초생활수급자는 아니지만 소득이 기준 중위소득의 50% 이하인 가구예요. 주민센터에서 확인서를 받을 수 있어요.' },
    { term: '도시근로자 월평균소득', group: '자격 용어', text: '특별공급 소득 기준을 정할 때 쓰는 통계 금액이에요. 공고문에 "월평균소득 140% 이하"처럼 나오면, 가구원 수별 표의 금액과 우리 집 월 소득을 비교하면 돼요. ' +
      WORKER_INCOME[0].year + '년 통계로 100%는 한 달에 ' + tableText(WORKER_INCOME[0].won) + '이고, 분양은 3명 이하 가구를 ' + inMan(WORKER_INCOME[0].sale3) + '만 원으로 봐요.' }
  ];

  return { evaluate: evaluate, regions: regions, special: SPECIAL, glossary: GLOSSARY, standardDeposit: standardDeposit, smallestArea: smallestArea, applyMethod: applyMethod, applySteps: applySteps, localArea: localArea, asks: ASKS, incomeBase: incomeBase, percentOf: percentOf, evaluateIncome: evaluateIncome, scoreOf: scoreOf, scoreRule: scoreRule, zones: ZONES, localTerm: localTerm, formatManwon: formatManwon, formatPriceRange: formatPriceRange, buildICS: buildICS };
});

/* =========================================================
   청약딱 — 내 조건 맞춤 청약 필터 (전국판)
   정적 웹앱 (index.html + styles.css + app.js + data/listings.json)
   데이터: 청약홈(applyhome.co.kr) 전국 17개 시도 활성 공고
   ========================================================= */
(function () {
  'use strict';
  if (typeof document === 'undefined') return;

  /* ───────────────────────── 상수 ───────────────────────── */
  var HOUSING = [
    { v: '무주택', l: '무주택' },
    { v: '1주택', l: '1주택' },
    { v: '2주택+', l: '2주택 이상' }
  ];
  /* 광역권을 묶으면 서로 다른 시도의 자격을 혼동할 수 있어 정확한 시도로 입력한다. */
  var E = window.CheongyakEligibility;
  var REGIONS = E.regions.map(function (r) { return { v: r, l: r, sidos: [r] }; });
  var HOUSEHOLDER = [
    { v: '세대주', l: '세대주' },
    { v: '세대원', l: '세대원' }
  ];
  /* 결혼 예정(예비신혼부부)과 혼인 7년 이내(신혼부부 특별공급 기준)를 구분한다. */
  var MARRIAGE = [
    { v: '미혼', l: '미혼' },
    { v: '예비', l: '결혼 예정' },
    { v: '신혼', l: '기혼 7년 이내' },
    { v: '기혼7+', l: '기혼 7년 넘음' }
  ];
  /* 청약통장 가입 기간. 1순위 기준이 6개월·1년·2년이라 그 경계로 나눈다. */
  var ACCOUNT = [
    { v: '0', l: '6개월 미만' },
    { v: '6', l: '6개월~1년' },
    { v: '12', l: '1년~2년' },
    { v: '24', l: '2년 이상' }
  ];
  /* 배우자 통장 가입 기간. 가점에 1년 미만 1점, 1년~2년 2점, 2년 이상 3점을 더한다. */
  var SPOUSE = [
    { v: '', l: '없음' },
    { v: '0', l: '1년 미만' },
    { v: '12', l: '1년~2년' },
    { v: '24', l: '2년 이상' }
  ];
  var CHILDREN = [
    { v: '0', l: '없음' },
    { v: '1', l: '1명' },
    { v: '2', l: '2명' },
    { v: '3+', l: '3명 이상' }
  ];
  /* 막내 나이. 신생아 특별공급은 2세 미만(2세가 되는 날까지), 어린 자녀 가구는 6세 이하가 기준이다. */
  var YOUNGEST = [
    { v: '2', l: '2세 미만' },
    { v: '6', l: '2~6세' },
    { v: '9', l: '7~9세' },
    { v: '10', l: '10세 이상' }
  ];
  var GENDER = [
    { v: '여성', l: '여성' },
    { v: '남성', l: '남성' }
  ];
  /* 특별공급·LH 임대의 신청 대상인지 보는 체크 항목. 주민번호 같은 개인정보는 받지 않는다.
     g: 묶음, s: 요약에 쓰는 짧은 이름, when: 이 조건일 때만 보여 준다. */
  var SPECIAL_CHECKS = [
    { k: 'firstLife', g: '집·부양', s: '생애최초', l: '온 가족이 집을 가져 본 적이 없어요', d: '생애최초 · 세대원 모두' },
    { k: 'oldParent', g: '집·부양', s: '노부모 부양', l: '만 65세 이상 부모님을 모셔요', d: '같은 등본에서 3년 넘게' },
    { k: 'singleParent', g: '집·부양', s: '한부모가족', l: '한부모가족이에요', d: '혼자 미성년 자녀를 키워요',
      when: function () { return state.children !== '0' && state.marriage !== '신혼' && state.marriage !== '기혼7+'; } },
    { k: 'wed10', g: '집·부양', s: '혼인 10년 이내', l: '혼인신고한 지 10년이 안 됐어요', d: '대상을 넓혀 받는 임대 공고에서 써요',
      when: function () { return state.marriage === '기혼7+'; } },
    { k: 'student', g: '하는 일', s: '대학생', l: '대학생이에요', d: '입학·복학 예정 포함' },
    { k: 'jobSeeker', g: '하는 일', s: '취업준비생', l: '취업을 준비하고 있어요', d: '졸업·중퇴한 지 2년 이내' },
    { k: 'worker', g: '하는 일', s: '직장인', l: '일하고 있어요', d: '사회초년생은 일한 기간 5년 이내' },
    { k: 'founder', g: '하는 일', s: '창업', l: '창업했거나 준비 중이에요', d: '창업인 대상 임대' },
    { k: 'relocated', g: '하는 일', s: '이전기관', l: '이전 공공기관에 다녀요', d: '혁신도시 등' },
    { k: 'recipient', g: '지원 대상', s: '수급자·차상위', l: '기초수급자·차상위계층이에요', d: '생계·의료급여 등' },
    { k: 'housingBenefit', g: '지원 대상', s: '주거급여', l: '주거급여를 받아요', d: '주거급여 수급자' },
    { k: 'disabled', g: '지원 대상', s: '장애인', l: '장애인 등록을 했어요', d: '장애인등록증이 있는 분' },
    { k: 'veteran', g: '지원 대상', s: '국가유공자', l: '국가유공자예요', d: '유족 포함' },
    { k: 'institution', g: '지원 대상', s: '기관추천', l: '그 밖의 기관 추천 대상이에요', d: '중소기업 근로자·장기복무 군인 등' }
  ];
  function visibleChecks() { return SPECIAL_CHECKS.filter(function (o) { return !o.when || o.when(); }); }
  var DEPOSIT_CHIPS = [
    { v: 0, l: '없음' },
    { v: 2000000, l: '200만' },
    { v: 2500000, l: '250만' },
    { v: 3000000, l: '300만' },
    { v: 3500000, l: '350만' },
    { v: 4000000, l: '400만' },
    { v: 4500000, l: '450만' },
    { v: 5000000, l: '500만+' }
  ];
  var DEP_MAX = 15000000;   /* 슬라이더 상한 1,500만 원 */
  var DEP_STEP = 100000;    /* 슬라이더 10만 원 단위 */
  var SORTS = [
    { v: 'deadline', l: '마감 임박순' },
    { v: 'recent', l: '최근 공고순' },
    { v: 'announce', l: '발표일 빠른순' },
    { v: 'price', l: '분양가 낮은순' },
    { v: 'rent', l: '보증금 낮은순' },
    { v: 'units', l: '물량 많은순' },
    { v: 'region', l: '지역순' }
  ];
  var STORE_KEY = 'cheongyakddak:v4';
  var LEGACY_KEY = 'cheongyakddak:v3';
  var WD = ['일', '월', '화', '수', '목', '금', '토'];

  /* ───────────────────────── 상태 ───────────────────────── */
  var state = {
    housing: '',
    residence: '',
    district: '',           /* 시·군·구(선택). 시·군 단위 거주 제한 공고에서만 쓴다 */
    deposit: null,          /* 원 단위. 미입력과 0원을 구분한다. */
    account: '',            /* 청약통장 가입 기간 구간(선택). 1순위 안내에만 쓴다 */
    householder: '',
    age: null,              /* 만 나이. 미입력은 null */
    marriage: '',
    children: '',           /* 미성년 자녀 수: '0'·'1'·'2'·'3+' */
    youngest: '',           /* 막내 나이 구간(YOUNGEST). 자녀가 있을 때만 쓴다 */
    gender: '',             /* 여성·남성만 받는 임대 공고가 있을 때만 물어본다 */
    special: {},            /* '해당하는 것' 체크 항목(SPECIAL_CHECKS의 k) → true */
    traitsDone: false,      /* '해당하는 것'을 훑어봤는지. 그래야 고르지 않은 항목을 '해당 없음'으로 본다 */
    members: null,          /* 가구원 수(명). 소득 기준을 비교할 때만 쓴다 */
    income: null,           /* 우리 집 월 소득(만 원, 세전) */
    points: {},             /* 청약 가점: home(무주택 햇수)·family(부양가족)·years(통장 햇수, 2년부터)·spouse(배우자 통장) */
    scoreOpen: false,       /* 가점 계산 펼침 */
    specialOpen: null,      /* 추가 조건 펼침. null이면 고른 항목이 있을 때만 펼친다 */
    filter: 'all',
    sort: 'deadline',
    favs: [],
    interestRegions: [],    /* 관심 지역(시도). 비어 있으면 전국 */
    regionMode: 'only',     /* only: 관심 지역만 · first: 관심 지역 먼저 */
    types: [],              /* 보고 싶은 공고 유형. 비어 있으면 전체 */
    applied: {},            /* 사용자가 신청 완료로 표시한 공고: id → 표시한 날짜(YYYY-MM-DD) */
    hideApplied: false,     /* 목록에서 신청 완료 공고를 숨길지 */
    query: ''               /* 공고 검색어. 저장하지 않는다 */
  };
  /* 휴대폰에서는 내 조건을 접어 두고 공고 목록을 먼저 보여 준다. PC는 늘 펼친다. */
  var condOpen = false;
  var regionPanelOpen = false;
  var typePanelOpen = false;
  var resetArmed = false;   /* '모두 지우기'를 한 번 눌러 확인을 기다리는 중인지 */

  /* 공고 유형. 수집 단계의 category(청약홈 API 종류)를 기준으로 묶는다. */
  var TYPES = [
    { v: 'apt', l: '아파트' },
    { v: 'remndr', l: '무순위·잔여세대' },
    { v: 'other', l: '오피스텔·도시형' },
    { v: 'rent', l: '민간임대' },
    { v: 'optional', l: '임의공급' },
    { v: 'lh_sale', l: 'LH 분양·매각' },
    { v: 'lh_rent', l: 'LH 공공임대' }
  ];
  /* 공고를 올린 곳. LH 청약플러스에서만 받은 공고는 신청도 LH에서 한다. */
  function isLh(L) { return L.origin === 'lh'; }
  /* LH 공고를 신청하는 방법. LH가 접수처 안내에 적은 것(수집 단계의 applyWay)이 먼저고, 없으면 공고문 분석에 적힌 말로 본다. */
  function applyWay(L) { return isLh(L) ? L.applyWay || E.applyMethod(L) : ''; }
  /* 인터넷으로 신청할 수 없는 방법과 화면에 쓰는 말 */
  var OFFLINE = {
    onsite: { chip: '현장접수', note: '현장에서만 신청', where: '신청하러 갈 곳',
      lead: '인터넷으로 신청할 수 없어요. 서류를 챙겨 직접 가야 해요.' },
    center: { chip: '주민센터 접수', note: '사는 곳 주민센터에서 신청', where: '신청하러 갈 곳',
      lead: '인터넷으로 신청할 수 없어요. 서류를 챙겨 주민센터에 직접 가야 해요.' },
    post: { chip: '우편접수', note: '우편으로만 신청', where: '서류 보낼 곳',
      lead: '인터넷으로 신청할 수 없어요. 서류를 우편으로 보내야 해요.' },
    contract: { chip: '현장계약', note: '현장에서 선착순 계약', where: '계약하러 갈 곳',
      lead: '인터넷으로 청약하는 공고가 아니에요. 직접 가서 남은 집 가운데 골라 계약해요.' }
  };
  function applyMethod(L) { var way = applyWay(L); return OFFLINE[way] ? way : ''; }
  function siteName(L) { return isLh(L) ? 'LH 청약플러스' : '청약홈'; }
  /* 신청을 받는 곳. LH 공공분양은 청약홈에도 공고가 올라오지만 신청은 LH 청약플러스에서 받는다(수집 단계의 applySite).
     청약홈도 LH도 아닌 곳('other')은 어디인지 공고문을 봐야 안다. */
  function atLh(L) { return isLh(L) || L.applySite === 'lh'; }
  function atApplyhome(L) { return !isLh(L) && !L.applySite; }
  function applySiteName(L) { return atLh(L) ? 'LH 청약플러스' : atApplyhome(L) ? '청약홈' : ''; }
  /* 접수가 끝나는 시각. 청약홈은 늘 17:30이고, LH는 공고마다 다르다(적혀 있지 않으면 그날 밤까지로 본다). */
  function closeTime(L) { return atApplyhome(L) ? '17:30' : L.closeTime || ''; }
  var TYPE_KEYS = TYPES.map(function (o) { return o.v; });

  var LISTINGS = [];
  var META = {};
  var evalCache = [];
  var lastFocus = null;

  /* ───────────────────────── 유틸 ───────────────────────── */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function num(n) { return Number(n).toLocaleString('ko-KR'); }
  /* 금액은 앱 안에서 원 단위로 다룬다. */
  function won(n) { return num(Math.round(n)) + '원'; }
  function moneyLabel(n) {
    n = Math.round(n);
    if (n === 0) return '0원';
    if (n >= 10000 && n % 10000 === 0) return num(n / 10000) + '만 원';
    return num(n) + '원';
  }
  function moneyChip(n) {
    if (!n) return '없음';
    if (n >= 100000000) return num(Math.round(n / 100000000 * 10) / 10) + '억';
    if (n % 10000 === 0) return num(n / 10000) + '만';
    return won(n);
  }
  function parseWon(s) {
    var digits = String(s == null ? '' : s).replace(/[^0-9]/g, '');
    if (!digits) return null;
    return Math.min(Number(digits), 999999999);
  }
  function parseDate(iso) {
    if (!iso) return null;
    var d = new Date(iso + 'T00:00:00+09:00');
    return isNaN(d.getTime()) ? null : d;
  }
  function kst(ms) { return new Date(ms + 9 * 3600000).toISOString(); }
  function startOfToday() { return new Date(kst(Date.now()).slice(0, 10) + 'T00:00:00+09:00'); }
  /* 지금부터 신청할 수 있는 가장 이른 날. 오늘 접수 시간이 이미 끝났으면 내일이다. 마감일이 이 날보다 앞이면 끝난 것이다. */
  function applyDay(L) {
    var close = closeTime(L), now = Date.now();
    return close && kst(now).slice(11, 16) >= close ? kst(now + 86400000).slice(0, 10) : kst(now).slice(0, 10);
  }
  function diffDays(a, b) { return Math.round((a.getTime() - b.getTime()) / 86400000); }
  function md(iso) {
    var d = parseDate(iso);
    if (!d) return '미정';
    return Number(iso.slice(5, 7)) + '/' + iso.slice(8, 10);
  }
  function mdw(iso) {
    var d = parseDate(iso);
    if (!d) return '미정';
    return md(iso) + '(' + WD[new Date(iso + 'T00:00:00Z').getUTCDay()] + ')';
  }
  function regionLabel(list) {
    if (!list || !list.length) return '확인 필요';
    if (list.length >= 17) return '전국';
    if (list.length === 3 && list.indexOf('서울') !== -1 && list.indexOf('경기') !== -1 && list.indexOf('인천') !== -1) {
      return '수도권(서울·경기·인천)';
    }
    return list.join('·');
  }

  /* 공고가 속한 시도. LH 공고는 여러 시도에 걸친 것이 있어 목록(regions)으로 온다. */
  function regionsOf(L) { return Array.isArray(L.regions) && L.regions.length ? L.regions : [L.region]; }
  function regionText(L) {
    var list = regionsOf(L);
    return list.indexOf('전국') !== -1 ? '전국' : list.join('·');
  }
  /* 주소 앞의 시도 이름을 떼어 '경기 경기도 시흥시'처럼 두 번 나오지 않게 하고, 괄호 속 옛 주소·건물 이름은 뺀다. */
  function placeText(L) {
    var rest = String(L.district || '').replace(/\s+/g, ' ').trim()
      .replace(/^(서울특별시|[가-힣]{2}광역시|세종특별자치시|전남광주통합특별시|[가-힣]{2,4}?(특별자치)?도)(\s+|$)/, '')
      .replace(/\s*[(,].*$/, '');
    return (regionText(L) + ' ' + rest).trim();
  }

  /* 새로 신청하는 사람이 볼 접수 단계. 사전청약 당첨자만 받는 단계는 뺀다. */
  function openSteps(L) { return E.applySteps(L).filter(function (s) { return s.key !== 'pre'; }); }
  function stepPast(L, s) { return s.end < applyDay(L); }
  function stepOn(L, s) { return s.start <= todayISO() && !stepPast(L, s); }

  /* 선착순·수시·상시 모집은 마감일을 따로 두지 않고 계속 받는다. */
  function alwaysOpen(L) { return /선착순|수시\s?모집|상시/.test((L.name || '') + ' ' + (L.noticeName || '')); }
  function statusOf(L) {
    var today = startOfToday();
    var start = parseDate(L.applyStart), end = parseDate(L.applyEnd);
    if (end && L.applyEnd < applyDay(L)) {
      return { key: 'closed', label: L.applyEnd === todayISO() ? '오늘 접수 끝' : '접수 마감', days: diffDays(end, today) };
    }
    /* 특별공급과 1순위 사이처럼 접수가 쉬는 날에는 다음 접수일을 기다리는 공고로 본다. */
    var steps = openSteps(L), next = steps.filter(function (s) { return s.start > todayISO(); })[0];
    if (next && !steps.some(function (s) { return stepOn(L, s); })) start = parseDate(next.start);
    if (start && today < start) {
      var wait = diffDays(start, today);
      return { key: 'upcoming', label: wait === 1 ? '내일 접수' : '접수 D-' + wait, days: wait };
    }
    /* 시작일이 없는 LH 공고는 LH가 '접수중'이라고 했거나 상시 모집일 때만 접수 중으로 본다. */
    if (!start && !(L.lhStatus === '접수중' || alwaysOpen(L))) {
      return { key: 'unknown', label: end ? md(L.applyEnd) + '까지' : '일정 미확인', days: end ? diffDays(end, today) : null };
    }
    if (!end) return { key: 'open', label: alwaysOpen(L) ? '상시 접수' : '접수 중', days: null };
    var left = diffDays(end, today);
    if (left === 0) return { key: 'open', label: '오늘 마감', days: 0, urgent: true };
    if (left === 1) return { key: 'open', label: '내일 마감', days: 1, urgent: true };
    return { key: 'open', label: left > 45 ? '접수 중' : '마감 D-' + left, days: left, urgent: left <= 2 };
  }

  function save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        housing: state.housing,
        residence: state.residence,
        district: state.district,
        depositWon: state.deposit,
        account: state.account,
        householder: state.householder,
        age: state.age,
        marriage: state.marriage,
        children: state.children,
        youngest: state.youngest,
        gender: state.gender,
        members: state.members,
        income: state.income,
        points: state.points,
        special: state.special,
        traitsDone: state.traitsDone,
        specialOpen: state.specialOpen,
        sort: state.sort,
        favs: state.favs,
        interestRegions: state.interestRegions,
        regionMode: state.regionMode,
        types: state.types,
        applied: state.applied,
        hideApplied: state.hideApplied
      }));
    } catch (e) { /* 저장 실패는 무시 */ }
  }
  function load() {
    var s = null;
    try {
      var raw = localStorage.getItem(STORE_KEY);
      if (raw) s = JSON.parse(raw);
      if (!s) {
        /* 이전 버전의 자동 기본값은 사용자 확인값과 구분할 수 없어 관심 목록만 이관한다. */
        raw = localStorage.getItem(LEGACY_KEY);
        if (raw) {
          s = { favs: JSON.parse(raw).favs };
        }
      }
    } catch (e) { s = null; }
    if (!s) return;
    try {
      if (HOUSING.some(function (o) { return o.v === s.housing; })) state.housing = s.housing;
      if (REGIONS.some(function (o) { return o.v === s.residence; })) state.residence = s.residence;
      if (typeof s.district === 'string') state.district = s.district.slice(0, 20);
      if (typeof s.depositWon === 'number' && isFinite(s.depositWon) && s.depositWon >= 0) {
        state.deposit = Math.min(Math.round(s.depositWon), 999999999);
      }
      if (ACCOUNT.some(function (o) { return o.v === s.account; })) state.account = s.account;
      if (HOUSEHOLDER.some(function (o) { return o.v === s.householder; })) state.householder = s.householder;
      if (Number.isInteger(s.age) && s.age >= 0 && s.age <= 120) state.age = s.age;
      if (MARRIAGE.some(function (o) { return o.v === s.marriage; })) state.marriage = s.marriage;
      if (CHILDREN.some(function (o) { return o.v === s.children; })) state.children = s.children;
      if (s.special && typeof s.special === 'object') {
        SPECIAL_CHECKS.forEach(function (o) { if (s.special[o.k] === true) state.special[o.k] = true; });
        /* 예전의 '2세 이하 자녀가 있어요' 체크는 막내 나이로 옮긴다. */
        if (s.special.newborn === true) {
          state.youngest = '2';
          if (!state.children || state.children === '0') state.children = '1';
        }
      }
      if (YOUNGEST.some(function (o) { return o.v === s.youngest; })) state.youngest = s.youngest;
      if (GENDER.some(function (o) { return o.v === s.gender; })) state.gender = s.gender;
      if (Number.isInteger(s.members) && s.members >= 1 && s.members <= 10) state.members = s.members;
      if (Number.isInteger(s.income) && s.income >= 0 && s.income <= 99999) state.income = s.income;
      if (s.points && typeof s.points === 'object') {
        [['home', 0, 15], ['family', 0, 6], ['years', 2, 15]].forEach(function (f) {
          var n = s.points[f[0]];
          if (Number.isInteger(n) && n >= f[1] && n <= f[2]) state.points[f[0]] = n;
        });
        if (SPOUSE.some(function (o) { return o.v === s.points.spouse; })) state.points.spouse = s.points.spouse;
      }
      state.traitsDone = s.traitsDone === true;
      if (SORTS.some(function (o) { return o.v === s.sort; })) state.sort = s.sort;
      if (typeof s.specialOpen === 'boolean') state.specialOpen = s.specialOpen;
      if (Array.isArray(s.favs)) state.favs = s.favs.filter(function (id) { return typeof id === 'string'; }).slice(0, 60);
      if (Array.isArray(s.interestRegions)) {
        state.interestRegions = E.regions.filter(function (r) { return s.interestRegions.indexOf(r) !== -1; });
      }
      if (s.regionMode === 'only' || s.regionMode === 'first') state.regionMode = s.regionMode;
      if (Array.isArray(s.types)) {
        state.types = TYPE_KEYS.filter(function (t) { return s.types.indexOf(t) !== -1; });
      }
      if (s.applied && typeof s.applied === 'object' && !Array.isArray(s.applied)) {
        Object.keys(s.applied).slice(0, 200).forEach(function (id) {
          var d = s.applied[id];
          if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) state.applied[id] = d;
        });
      }
      state.hideApplied = s.hideApplied === true;
    } catch (e) { /* 무시 */ }
  }

  /* ───────────────────────── 판정 ───────────────────────── */
  function evaluate(L) {
    return window.CheongyakEligibility.evaluate(L, state, statusOf(L));
  }

  function evaluateAll() { evalCache = LISTINGS.map(evaluate); return evalCache; }
  function byId(id) {
    for (var i = 0; i < LISTINGS.length; i++) if (LISTINGS[i].id === id) return LISTINGS[i];
    return null;
  }

  /* ───────────────────────── 조건 UI ───────────────────────── */
  function segHTML(list, current, name) {
    return list.map(function (o) {
      return '<button type="button" data-seg="' + name + '" data-value="' + esc(o.v) + '"' +
        ' aria-pressed="' + (o.v === current) + '">' + esc(o.l) + '</button>';
    }).join('');
  }

  function regionHTML() {
    return REGIONS.map(function (o) {
      return '<button type="button" class="region-btn" data-region="' + esc(o.v) + '"' +
        ' aria-pressed="' + (o.v === state.residence) + '">' + esc(o.l) + '</button>';
    }).join('');
  }

  function renderCondition() {
    $('#segHousing').innerHTML = segHTML(HOUSING, state.housing, 'housing');
    $('#segAccount').innerHTML = segHTML(ACCOUNT, state.account, 'account');
    $('#segHouseholder').innerHTML = segHTML(HOUSEHOLDER, state.householder, 'householder');
    $('#segMarriage').innerHTML = segHTML(MARRIAGE, state.marriage, 'marriage');
    renderExtra();
    renderScore();
    var ageInput = $('#ageInput');
    if (ageInput && document.activeElement !== ageInput) ageInput.value = state.age == null ? '' : String(state.age);
    $('#segResidence').innerHTML = regionHTML();
    var districtInput = $('#districtInput');
    if (districtInput && document.activeElement !== districtInput) districtInput.value = state.district;
    renderDeposit(true);
    renderMini();
  }

  /* 추가 조건: 자녀, 해당하는 것(특별공급·LH 임대 대상), 성별 */
  function hasChild() { return !!state.children && state.children !== '0'; }
  /* 여성·남성만 받는 공고가 목록에 있을 때만 성별을 묻는다. */
  function needsGender() {
    return !!state.gender || LISTINGS.some(function (L) {
      var target = ((L.eligibility || {}).checks || {}).target;
      return !!target && Array.isArray(target.allOf) && target.allOf.some(function (c) {
        return (c.anyOf || []).some(function (k) { return k === 'female' || k === 'male'; });
      });
    });
  }
  function renderExtra() {
    $('#segChildren').innerHTML = segHTML(CHILDREN, state.children, 'children');
    $('#youngestField').hidden = !hasChild();
    $('#segYoungest').innerHTML = segHTML(YOUNGEST, state.youngest, 'youngest');
    $('#genderField').hidden = !needsGender();
    $('#segGender').innerHTML = segHTML(GENDER, state.gender, 'gender');
    ['members', 'income'].forEach(function (k) {
      var input = $('#' + k + 'Input');
      if (input && document.activeElement !== input) input.value = state[k] == null ? '' : k === 'income' ? num(state[k]) : String(state[k]);
    });
    renderIncome();
    var groups = [], checks = visibleChecks();
    checks.forEach(function (o) { if (groups.indexOf(o.g) === -1) groups.push(o.g); });
    $('#specialChecks').innerHTML = groups.map(function (g) {
      return '<div class="sp-group">' + esc(g) + '</div>' + checks.filter(function (o) { return o.g === g; }).map(function (o) {
        var on = state.special[o.k] === true;
        return '<button type="button" class="sp-check" data-sp="' + o.k + '" aria-pressed="' + on + '">' +
          '<span class="sp-box" aria-hidden="true">' + (on ? '✓' : '') + '</span>' +
          '<span class="sp-text"><b>' + esc(o.l) + '</b><small>' + esc(o.d) + '</small></span></button>';
      }).join('');
    }).join('') +
      '<button type="button" class="sp-check sp-none-btn" data-sp-none aria-pressed="' + noneChosen() + '">' +
        '<span class="sp-box" aria-hidden="true">' + (noneChosen() ? '✓' : '') + '</span>' +
        '<span class="sp-text"><b>위에 해당하는 게 없어요</b></span></button>';
    renderSpecialToggle();
  }

  /* 넣은 소득이 평균의 몇 %인지 바로 보여 준다. 공고문의 '월평균소득 70% 이하' 같은 기준과 견줄 수 있다. */
  function renderIncome() {
    var box = $('#incomeResult');
    if (!box) return;
    if (!state.members || state.income == null) {
      box.textContent = '둘 다 넣으면 평균의 몇 %인지 계산해서 공고마다 비교해 드려요.';
      box.classList.add('is-empty');
      return;
    }
    box.classList.remove('is-empty');
    var at = function (sale) { return E.incomeBase('worker', state.members, sale); };
    var percent = function (base) { return E.percentOf(state.income * 10000, base.won) + '%'; };
    box.innerHTML = '도시근로자 ' + state.members + '인 가구 월평균소득의 <b>' + percent(at(false)) + '</b>예요.' +
      (state.members <= 3 ? ' 아파트 특별공급에서는 3명 이하 가구 기준으로 <b>' + percent(at(true)) + '</b>예요.' : '') + ' <small>' + at(false).year + '년 기준</small>';
  }

  /* 민영 아파트 1순위 가점 계산. 이미 넣은 나이·혼인·통장 기간을 그대로 쓰고 모자란 것만 묻는다. */
  function yearOptions(from, to, first) {
    var out = first || '';
    for (var y = from; y <= to; y++) out += '<option value="' + y + '">' + y + (y === to ? '년 이상' : '년') + '</option>';
    return out;
  }
  function fillScoreOptions() {
    var pick = '<option value="">골라 주세요</option>';
    $('#scoreHome').innerHTML = pick + '<option value="0">1년 미만</option>' + yearOptions(1, 15);
    $('#scoreFamily').innerHTML = pick + [0, 1, 2, 3, 4, 5, 6].map(function (n) {
      return '<option value="' + n + '">' + (n ? n + (n === 6 ? '명 이상' : '명') : '없음') + '</option>';
    }).join('');
    $('#scoreAccount').innerHTML = pick + ACCOUNT.slice(0, 3).map(function (o) { return '<option value="a' + o.v + '">' + o.l + '</option>'; }).join('') + yearOptions(2, 15);
    $('#scoreSpouse').innerHTML = SPOUSE.map(function (o) { return '<option value="' + o.v + '">' + o.l + '</option>'; }).join('');
  }
  function renderScore() {
    var s = E.scoreOf(state), p = state.points, married = state.marriage === '신혼' || state.marriage === '기혼7+';
    $('#scoreToggle').setAttribute('aria-expanded', String(state.scoreOpen));
    $('#scoreBody').hidden = !state.scoreOpen;
    $('#scoreSummary').textContent = s.total != null ? '내 가점 ' + s.total + '점' : '선택 · 민영 아파트 1순위 점수';
    $('#scoreHome').value = s.young || s.owner || p.home == null ? '' : String(p.home);
    $('#scoreHome').disabled = s.young || s.owner;
    $('#scoreFamily').value = p.family == null ? '' : String(p.family);
    $('#scoreAccount').value = state.account === '24' ? (p.years ? String(p.years) : '') : state.account ? 'a' + state.account : '';
    $('#scoreSpouse').value = p.spouse || '';
    $('#scoreSpouseRow').hidden = !married;
    var single = state.marriage === '미혼' && state.age >= 30 ? Math.min(15, state.age - 30) : null;
    $('#scoreHomeHint').textContent = s.owner ? '집이 있는 세대는 이 점수가 0점이에요.'
      : s.young ? '만 30세가 안 된 미혼은 이 점수가 0점이에요.'
      : '만 30세 생일부터 꽉 채운 햇수예요. 그 전에 결혼했으면 혼인신고한 날부터, 집을 판 적이 있으면 판 날부터 세요.' +
        (single == null ? '' : ' 집을 가진 적이 없다면 ' + (single ? single + (single === 15 ? '년 이상' : '년') : '1년 미만') + '이에요.');
    var kids = Number(state.children === '3+' ? 3 : state.children || 0), family = (married ? 1 : 0) + kids;
    $('#scoreFamilyHint').textContent = '나를 빼고 배우자, 결혼 안 한 자녀, 3년 넘게 함께 산 부모님(내가 세대주일 때)을 세요. 집이 있는 부모님은 빼요.' +
      (state.marriage && state.children && family ? ' ' + (married && kids ? '배우자와 자녀' : married ? '배우자' : '자녀') + '만 세면 ' + family + '명' + (state.children === '3+' ? ' 이상' : '') + '이에요.' : '');
    var box = $('#scoreResult');
    box.innerHTML = s.total == null ? '모두 고르면 점수를 계산해 드려요.'
      : '내 가점은 <b>' + s.total + '점</b>이에요 <small>(84점 만점)</small><br>' + scoreParts(s) +
        '<span class="score-note">' + (s.owner ? '투기과열지구·조정대상지역에서는 집이 있는 세대가 가점제로 신청할 수 없어요. ' : '') +
        '같은 세대에 최근 2년 안에 가점제로 당첨된 사람이 있으면 가점제로 신청할 수 없어요.</span>';
    box.classList.toggle('is-empty', s.total == null);
  }
  function scoreParts(s) { return '집 없이 지낸 기간 ' + s.home + '점 + 부양가족 ' + s.family + '점 + 통장 ' + s.account + '점'; }

  /* 추가 조건은 접었다 펼 수 있다. 접혀 있어도 고른 내용을 한 줄로 보여 준다. */
  function pickedChecks() { return visibleChecks().filter(function (o) { return state.special[o.k] === true; }); }
  function noneChosen() { return state.traitsDone && !pickedChecks().length; }
  function specialSummary() {
    var picked = [];
    if (state.children) picked.push('자녀 ' + (state.children === '0' ? '없음' : state.children === '3+' ? '3명 이상' : state.children + '명'));
    if (hasChild() && state.youngest) picked.push('막내 ' + labelOf(YOUNGEST, state.youngest));
    pickedChecks().forEach(function (o) { picked.push(o.s); });
    if (noneChosen()) picked.push('해당 항목 없음');
    if (state.gender) picked.push(state.gender);
    if (state.members && state.income != null) picked.push(state.members + '인 월 ' + num(state.income) + '만');
    return picked.length ? picked.join(' · ') : '선택 · 신혼부부·다자녀·LH 임대';
  }
  function labelOf(list, v) {
    for (var i = 0; i < list.length; i++) if (list[i].v === v) return list[i].l;
    return '';
  }
  function specialOpen() {
    if (state.specialOpen !== null) return state.specialOpen;
    return !!state.children || state.traitsDone || pickedChecks().length > 0 || state.members != null || state.income != null;
  }
  function renderSpecialToggle() {
    var open = specialOpen();
    var btn = $('#spToggle'), body = $('#spBody'), sum = $('#spSummary');
    if (btn) btn.setAttribute('aria-expanded', String(open));
    if (body) body.hidden = !open;
    if (sum) sum.textContent = specialSummary();
  }

  /* 민영 아파트는 사는 곳과 집 크기로 필요한 예치금이 정해져 있다. 거주지를 고르면 가장 많이 찾는 85㎡ 이하 기준을 알려 준다. */
  function depositHint() {
    if (!state.residence) return '거주지를 고르면 필요한 금액을 알려 드려요';
    return state.residence + ' 거주 · 민영 아파트 85㎡ 이하 ' + moneyLabel(E.standardDeposit(state.residence, 85));
  }

  /* 예치금 표시 — 버튼(50만)·슬라이더(10만)·직접 입력(원)을 같은 값에서 그린다. */
  function renderDeposit(syncInput) {
    var v = state.deposit;
    $('#depositValue').textContent = v == null ? '미입력' : won(v);
    $('#depositHint').textContent = depositHint();

    $('#depositChips').innerHTML = DEPOSIT_CHIPS.map(function (c) {
      var active = c.v === 5000000 ? v >= 5000000 : v === c.v;
      return '<button type="button" class="chip-btn" data-dep="' + c.v + '" aria-pressed="' + active + '">' +
        esc(c.l) + '</button>';
    }).join('');

    var range = $('#depositRange');
    var snapped = Math.round(v / DEP_STEP) * DEP_STEP;
    range.value = Math.max(0, Math.min(snapped, DEP_MAX));
    range.style.setProperty('--p', (Math.min(v, DEP_MAX) / DEP_MAX * 100) + '%');

    var inp = $('#depositInput');
    if (syncInput && document.activeElement !== inp) inp.value = v == null ? '' : num(v);
  }

  function setDeposit(v, opts) {
    state.deposit = v == null ? null : Math.max(0, Math.min(Math.round(v), 999999999));
    renderDeposit(!(opts && opts.keepInput));
    renderMini();
    evaluateAll();
    maybeFocusEligible();
    renderResults();
    save();
  }

  /* 스크롤하면 위에 붙는 한 줄 요약. 넣은 조건만 적는다. */
  function renderMini() {
    var edit = $('#miniEdit');
    var any = filledCount() > 0;
    if (edit) edit.textContent = any ? '조건 수정' : '조건 입력';
    if (!any) {
      $('#miniChips').innerHTML = '<span class="mini-empty">조건을 넣으면 맞는 공고만 골라 드려요</span>';
      return;
    }
    var chips = [state.residence, state.housing, state.householder,
      state.age == null ? '' : '만 ' + state.age + '세', labelOf(MARRIAGE, state.marriage),
      state.deposit == null ? '' : '예치금 ' + moneyChip(state.deposit),
      state.account ? '통장 ' + labelOf(ACCOUNT, state.account) : '',
      hasChild() ? '자녀 ' + (state.children === '3+' ? '3명+' : state.children + '명') : ''
    ].concat(pickedChecks().map(function (o) { return o.s; })).filter(Boolean);
    $('#miniChips').innerHTML = chips.map(function (t) { return '<span class="mini-chip"><b>' + esc(t) + '</b></span>'; }).join('');
  }

  /* ───────────────────────── 관심 지역 ───────────────────────── */
  function inInterest(L) {
    /* '전국' 공고(전세임대 등)는 어느 지역을 골라도 보여 준다. */
    return regionsOf(L).some(function (r) { return r === '전국' || state.interestRegions.indexOf(r) !== -1; });
  }
  /* 공고 유형: category가 없던 옛 데이터는 공급 유형 이름으로 추정한다. */
  function typeOf(L) {
    if (TYPE_KEYS.indexOf(L.category) !== -1) return L.category;
    var t = String(L.supplyType || '');
    if (/^APT$|아파트/i.test(t)) return 'apt';
    if (/무순위|잔여|재공급/.test(t)) return 'remndr';
    if (/임대/.test(t)) return 'rent';
    if (/임의/.test(t)) return 'optional';
    return 'other';
  }
  function typeLabel(v) {
    for (var i = 0; i < TYPES.length; i++) if (TYPES[i].v === v) return TYPES[i].l;
    return v;
  }
  function inTypes(L) {
    return !state.types.length || state.types.indexOf(typeOf(L)) !== -1;
  }
  function regionOnly() {
    return !!state.interestRegions.length && state.regionMode === 'only';
  }
  /* 목록에 보여 줄 공고. 접수가 끝난 공고와 목록에서 내려간 공고는 관심·신청 완료 탭에서만 보여 준다. */
  function live() {
    return evalCache.filter(function (e) { return e.status.key !== 'closed' && !e.l.gone; });
  }
  /* 관심 지역만 보기·공고 유형을 고르면 개수와 목록 모두 그 안에서 센다. */
  function scoped() {
    return live().filter(function (e) {
      return (!regionOnly() || inInterest(e.l)) && inTypes(e.l);
    });
  }
  function regionCounts() {
    var out = {};
    live().forEach(function (e) { regionsOf(e.l).forEach(function (r) { out[r] = (out[r] || 0) + 1; }); });
    return out;
  }
  function renderRegionPref() {
    var host = $('#regionPref');
    if (!host) return;
    if (host.classList) host.classList.toggle('is-open', regionPanelOpen);
    var sel = state.interestRegions;
    var rc = regionCounts();
    var inCount = live().filter(function (e) { return inInterest(e.l); }).length;
    var summary = sel.length
      ? sel.map(function (r) { return '<span class="rp-chip">' + esc(r) + '</span>'; }).join('') +
        '<span class="rp-count">' + inCount + '건</span>'
      : '<span class="rp-empty">전국 공고를 모두 보고 있어요</span>';
    var html =
      '<div class="rp-row">' +
        '<span class="rp-label">관심 지역</span>' +
        '<div class="rp-summary">' + summary + '</div>' +
        '<button type="button" class="rp-toggle" data-region-panel aria-expanded="' + regionPanelOpen + '" aria-controls="regionPanel">' +
          (regionPanelOpen ? '닫기' : (sel.length ? '바꾸기' : '설정')) + '</button>' +
      '</div>';
    if (regionPanelOpen) {
      html += '<div class="rp-panel" id="regionPanel">' +
        '<p class="rp-help">보고 싶은 시도를 여러 개 고를 수 있어요. 이 기기에 저장돼요.' +
          (rc['전국'] ? '<br>전국에서 신청받는 공고 ' + rc['전국'] + '건은 어느 지역을 골라도 함께 보여 드려요.' : '') + '</p>' +
        '<div class="rp-grid" role="group" aria-label="관심 지역 선택">' +
          E.regions.map(function (r) {
            var n = rc[r] || 0;
            return '<button type="button" class="rp-btn" data-interest="' + esc(r) + '" aria-pressed="' + (sel.indexOf(r) !== -1) + '">' +
              esc(r) + '<span class="rp-n">' + n + '</span></button>';
          }).join('') +
        '</div>' +
        '<div class="rp-foot">' +
          '<div class="seg seg-2 rp-mode" role="group" aria-label="관심 지역 보기 방식">' +
            '<button type="button" data-region-mode="only" aria-pressed="' + (state.regionMode === 'only') + '">관심 지역만</button>' +
            '<button type="button" data-region-mode="first" aria-pressed="' + (state.regionMode === 'first') + '">관심 지역 먼저</button>' +
          '</div>' +
          (state.residence && sel.indexOf(state.residence) === -1
            ? '<button type="button" class="rp-link" data-interest-add="' + esc(state.residence) + '">거주지(' + esc(state.residence) + ') 추가</button>' : '') +
          (sel.length ? '<button type="button" class="rp-link" data-interest-clear>전체 해제</button>' : '') +
        '</div>' +
      '</div>';
    }
    host.innerHTML = html;
  }

  function renderTypePref() {
    var host = $('#typePref');
    if (!host) return;
    if (host.classList) host.classList.toggle('is-open', typePanelOpen);
    var sel = state.types;
    var tc = {};
    /* 버튼 숫자는 지역 범위 안에서 센다. 그래야 눌렀을 때 나오는 수와 같다. */
    live().forEach(function (e) {
      if (regionOnly() && !inInterest(e.l)) return;
      var k = typeOf(e.l); tc[k] = (tc[k] || 0) + 1;
    });
    var inCount = scoped().length;
    var summary = sel.length
      ? sel.map(function (t) { return '<span class="rp-chip">' + esc(typeLabel(t)) + '</span>'; }).join('') +
        '<span class="rp-count">' + inCount + '건</span>'
      : '<span class="rp-empty">모든 유형을 보고 있어요</span>';
    var html =
      '<div class="rp-row">' +
        '<span class="rp-label">공고 유형</span>' +
        '<div class="rp-summary">' + summary + '</div>' +
        '<button type="button" class="rp-toggle" data-type-panel aria-expanded="' + typePanelOpen + '" aria-controls="typePanel">' +
          (typePanelOpen ? '닫기' : (sel.length ? '바꾸기' : '설정')) + '</button>' +
      '</div>';
    if (typePanelOpen) {
      html += '<div class="rp-panel" id="typePanel">' +
        '<p class="rp-help">보고 싶은 유형을 여러 개 고를 수 있어요. 고른 유형만 보여 드리고, 이 기기에 저장돼요.</p>' +
        '<div class="rp-grid tp-grid" role="group" aria-label="공고 유형 선택">' +
          TYPES.map(function (o) {
            var n = tc[o.v] || 0;
            return '<button type="button" class="rp-btn" data-type="' + o.v + '" aria-pressed="' + (sel.indexOf(o.v) !== -1) + '">' +
              esc(o.l) + '<span class="rp-n">' + n + '</span></button>';
          }).join('') +
        '</div>' +
        (sel.length ? '<div class="rp-foot"><button type="button" class="rp-link" data-type-clear>전체 해제</button></div>' : '') +
      '</div>';
    }
    host.innerHTML = html;
  }

  /* ───────────────────────── 결과 ───────────────────────── */
  function isApplied(id) { return Object.prototype.hasOwnProperty.call(state.applied, id); }
  function isFav(id) { return state.favs.indexOf(id) !== -1; }
  function appliedCount() { return evalCache.filter(function (e) { return isApplied(e.l.id); }).length; }
  /* '신청 완료 숨기기'를 켜면 신청 완료 필터를 뺀 모든 목록·개수에서 뺀다. */
  function visible() {
    var list = scoped();
    if (!state.hideApplied) return list;
    return list.filter(function (e) { return !isApplied(e.l.id); });
  }

  function counts() {
    var list = visible();
    var ok = list.filter(function (e) { return e.ok; }).length;
    var unknown = list.filter(function (e) { return e.unknown; }).length;
    return { ok: ok, excluded: list.length - ok - unknown, unknown: unknown, total: list.length,
      askable: list.filter(function (e) { return e.unknown && e.asks.length; }).length };
  }

  function conflictMap() {
    var groups = {}, map = {}, today = todayISO(), dated = 0;
    LISTINGS.forEach(function (L) {
      if (!isFav(L.id) && !isApplied(L.id) || !L.winnersDate || L.winnersDate < today) return;
      dated++;
      (groups[L.winnersDate] = groups[L.winnersDate] || []).push(L);
    });
    Object.keys(groups).forEach(function (k) {
      if (groups[k].length > 1) groups[k].forEach(function (L) { map[L.id] = groups[k]; });
    });
    return { groups: groups, map: map, dated: dated };
  }

  /* 검색: 낱말마다 띄어쓰기·대소문자와 상관없이 공고 이름·지역·주소·유형·신청 대상·건설사·관리번호에서 찾는다.
     흔히 쓰는 다른 말(줍줍 등)은 공고에 쓰는 말로 바꿔 찾는다. */
  var SYNONYMS = { '줍줍': ['무순위', '임의공급'], '미분양': ['미분양', '잔여', '임의공급'], '분양': ['분양', 'apt', '아파트'], '오피': ['오피스텔'],
    '빌라': ['매입임대', '다세대'], '전세': ['전세임대'], '월세': ['임대'], '노인': ['65세', '고령자'], '신혼': ['신혼'], '엘에이치': ['lh'] };
  function norm(s) { return String(s == null ? '' : s).toLowerCase().replace(/\s+/g, ''); }
  function searchText(e) {
    var L = e.l;
    var target = e.checks.filter(function (r) { return r.key === 'target'; })[0];
    return [L.name, L.noticeName, regionsOf(L).join('|'), L.district, L.supplyType, typeLabel(typeOf(L)), isLh(L) || L.lhUrl ? 'lh' : '',
      target && target.targets ? target.targets.join('|') : '', L.builder, L.houseManageNo, L.id].map(norm).join('|');
  }
  function matchesQuery(e) {
    var words = String(state.query || '').split(/\s+/).map(norm).filter(Boolean);
    if (!words.length) return true;
    var text = searchText(e);
    /* '더 루나스'처럼 이름 중간을 띄어 쓴 검색어도 찾도록 붙여 쓴 것도 함께 본다. */
    if (text.indexOf(words.join('')) !== -1) return true;
    return words.every(function (w) {
      return (SYNONYMS[w] || [w]).some(function (x) { return text.indexOf(x) !== -1; });
    });
  }
  function filterList() {
    return filterListAll().filter(function (row) { return matchesQuery(row.e); });
  }
  function filterListAll() {
    var cm = conflictMap();
    var list;
    /* 관심·신청 완료는 내가 담은 것이라 지역·유형을 좁혀 놓았거나 접수가 끝났어도 모두 보여 준다. */
    if (state.filter === 'applied') list = evalCache.filter(function (e) { return isApplied(e.l.id); });
    else if (state.filter === 'fav') list = evalCache.filter(function (e) { return isFav(e.l.id); });
    else list = visible().filter(function (e) {
      if (state.filter === 'eligible') return e.ok;
      if (state.filter === 'excluded') return !e.ok && !e.unknown;
      if (state.filter === 'unknown') return e.unknown;
      if (state.filter === 'special') return canSpecial(e);
      if (state.filter === 'new') return isNew(e.l.id);
      return true;
    });
    return list.map(function (e) { return { e: e, conflict: !!cm.map[e.l.id] }; });
  }

  /* ── 아파트 접수 순서 ──
     특별공급·1순위·2순위는 접수일이 달라서, 오늘 내가 신청할 수 있는지와 내 접수일을 따로 본다. */
  function specialOver(L) {
    var end = L.specialEnd || L.specialStart;
    return !!end && end < applyDay(L);
  }
  /* 지원할 수 있어 보이는 특별공급이 있고 그 접수일이 아직 지나지 않았는지 */
  function canSpecial(e) { return e.special.eligible.length > 0 && e.status.key !== 'closed' && !specialOver(e.l); }
  function sameStep(a, b) { return !!a && !!b && a.key === b.key && a.area === b.area; }
  function applyWindow(e) {
    var steps = openSteps(e.l);
    var out = { steps: steps, now: [], next: null, special: false, open: e.status.key === 'open' && e.ok, until: e.l.applyEnd };
    if (!steps.length || e.status.key === 'closed') return out;
    out.now = steps.filter(function (s) { return stepOn(e.l, s); });
    out.next = steps.filter(function (s) { return s.start > todayISO(); })[0] || null;
    out.special = canSpecial(e) && out.now.some(function (s) { return s.key === 'special'; });
    var general = out.now.filter(function (s) { return s.key !== 'special'; });
    var mine = !e.ok ? [] : e.myStep ? general.filter(function (s) { return sameStep(s, e.myStep); }) : general;
    out.open = out.special || mine.length > 0;
    if (out.open) out.until = (out.special ? out.now : mine)[0].end;
    return out;
  }
  /* 내 순위의 접수일이 모두 지났는지. 목록에서 뒤로 보낸다. */
  function missedStep(e) { return !!e.myStep && stepPast(e.l, e.myStep) && !canSpecial(e); }
  /* 내가 신청할 수 있는 단계: 지원 가능한 특별공급과 내 순위. 내 순위를 모르면 특별공급만 */
  function stepsForMe(e) {
    return openSteps(e.l).filter(function (s) { return s.key === 'special' ? canSpecial(e) : e.ok && sameStep(s, e.myStep); });
  }
  /* 마감 임박순에 쓰는 날짜: 내 접수일을 알면 그날, 아니면 공고 전체 마감일 */
  function dueDate(e) {
    if (e.myStep && !stepPast(e.l, e.myStep) && !canSpecial(e)) return e.myStep.end;
    return e.l.applyEnd;
  }

  function sortList(rows) {
    var s = state.sort;
    var pin = state.interestRegions.length && state.regionMode === 'first';
    /* 값이 없는 공고는 어느 정렬에서나 맨 뒤로 보낸다. */
    function by(value, desc) {
      return function (a, b) {
        var x = value(a), y = value(b);
        var ex = x == null || x === '', ey = y == null || y === '';
        if (ex || ey) return ex && ey ? 0 : ex ? 1 : -1;
        return x === y ? 0 : (x < y ? -1 : 1) * (desc ? -1 : 1);
      };
    }
    var stage = by(function (e) {
      return e.status.key === 'open' ? (missedStep(e) ? 2 : 0) : { upcoming: 1, unknown: 3, closed: 4 }[e.status.key];
    });
    function deadline(a, b) {
      return stage(a, b) || by(dueDate, a.status.key === 'closed')(a, b);
    }
    var order = {
      recent: by(function (e) { return e.l.announceDate; }, true),
      announce: by(function (e) { return e.l.winnersDate; }),
      /* 분양가순에서는 보증금이 적힌 임대 공고를, 보증금순에서는 분양 공고를 뒤로 보낸다. */
      price: by(function (e) { return isRental(e.l) ? null : e.l.priceMin; }),
      rent: by(function (e) { return depositFrom(e.l); }),
      units: by(function (e) { return e.l.units; }, true),
      region: by(function (e) { return regionText(e.l); })
    }[s];
    return rows.slice().sort(function (a, b) {
      var A = a.e, B = b.e;
      if (pin) {
        var ia = inInterest(A.l) ? 0 : 1, ib = inInterest(B.l) ? 0 : 1;
        if (ia !== ib) return ia - ib;
      }
      return (order ? order(A, B) : 0) || deadline(A, B);
    });
  }
  function isRental(L) { return L.category === 'lh_rent' || L.category === 'rent'; }
  /* 가장 낮은 임대보증금(원). 임대가 아니거나 모르면 null */
  function depositFrom(L) {
    if (L.rent && L.rent.deposit) return L.rent.deposit[0];
    return L.category === 'rent' && L.priceMin != null ? L.priceMin * 10000 : null;
  }

  /* 카드에는 요약만 보여 준다. 조건별 전체 문장과 근거는 상세(드로어)에 그대로 남긴다. */
  var SHORT = { housing: '주택 수', residence: '거주지', deposit: '청약통장', householder: '세대주', age: '나이', marriage: '혼인', target: '신청 대상', income: '소득' };
  /* 조건 카드의 진행 상황. 앞의 네 가지는 거의 모든 공고가, 나이·혼인은 임대와 특별공급이 본다. */
  var INPUTS = [
    { k: 'housing', l: '주택 수' }, { k: 'residence', l: '거주지' }, { k: 'householder', l: '세대주 여부' },
    { k: 'age', l: '나이' }, { k: 'marriage', l: '혼인 여부' }, { k: 'deposit', l: '예치금' }
  ];
  function isFilled(k) { return state[k] != null && state[k] !== ''; }
  function filledCount() { return INPUTS.filter(function (o) { return isFilled(o.k); }).length; }
  function missingInputs() { return INPUTS.filter(function (o) { return !isFilled(o.k); }).map(function (o) { return o.l; }); }
  function basicsFilled() { return ['housing', 'residence', 'deposit', 'householder'].every(isFilled); }

  /* 카드 한 줄: 이 공고의 특별공급 중 내가 지원할 수 있어 보이는 유형 */
  function specialNames(e) { return e.special.eligible.map(function (o) { return o.label; }).join('·'); }
  function specialLine(e) {
    /* 카드는 짧게: 아직 접수할 수 있는 특별공급만 적고, 나머지 안내는 상세 화면에서 보여 준다. */
    return canSpecial(e) ? { t: 'ok', text: '특별공급 지원 가능: ' + specialNames(e) } : null;
  }
  /* 확인하려면 내 조건에 무엇을 더 넣어야 하는지 */
  function askLabels(rows) {
    var keys = [];
    rows.forEach(function (r) { (r.asks || [r.key]).forEach(function (k) { if (keys.indexOf(k) === -1) keys.push(k); }); });
    return keys.map(function (k) { return E.asks[k] || SHORT[k]; });
  }
  /* '만 65세 이상만 신청할 수 있어요. 나이를 넣으면 비교해 드려요.'에서 뒤의 입력 안내를 뺀 요건 문장 */
  function needText(r) { return r.text.replace(/\s[^.]*(넣으면|고르면|채우면)[^.]*\.$/, ''); }
  /* 소득·자산 기준이 있는 공고에 덧붙이는 한 줄. 자산은 묻지 않으므로 공고문에서 보라고 적는다. */
  function moneyNote(e) {
    var checks = (e.l.eligibility || {}).manualChecks || [], has = function (re) { return checks.some(function (c) { return re.test(c.label + c.note); }); };
    if (!has(/소득|자산|자동차/)) return '';
    var rest = has(/자산|자동차/) ? '자산·자동차 기준은 자세히에서 확인해 주세요.' : '', k = e.income && e.income.status;
    if (k === 'input') return (rest ? '소득·자산' : '소득') + ' 기준이 있어요. 월 소득을 넣으면 소득은 바로 비교해 드려요.';
    if (k === 'none') return '소득 기준은 없어요. ' + rest;
    if (k === 'info') return '소득: ' + e.income.text.replace(/ 공고문의 [^.]*비교해 주세요\.$/, ' 자세히에서 확인해 주세요.');
    return k ? rest : (rest ? '소득·자산' : '소득') + ' 기준은 자세히에서 확인해 주세요.';
  }
  function reasonsFor(e) {
    var r = baseReasons(e);
    var line = specialLine(e);
    if (line) r.shown.push(line);
    return r;
  }
  function baseReasons(e) {
    if (e.checks) {
      if (!e.reviewUsable) {
        return { shown: [{ t: 'warn', text: '새로 올라온 공고라 아직 공고문과 대조하지 못했어요. 자격은 공고문에서 확인해 주세요.' }], extra: 0 };
      }
      if (filledCount() === 0) {
        /* 입력 전 안내는 카드마다 반복하지 않고 목록 위에 한 번만 보여 준다(cardsHint). */
        return { idle: true, shown: [], extra: 0 };
      }
      var shown = [];
      e.checks.forEach(function (r) { if (r.status === 'fail') shown.push({ t: 'no', text: r.label + ': ' + r.text }); });
      var need = e.checks.filter(function (r) { return r.status === 'unknown' && r.needsInput; });
      var open = e.checks.filter(function (r) { return r.status === 'unknown' && !r.needsInput; });
      var pass = e.checks.filter(function (r) { return (r.status === 'pass' || r.status === 'not_applicable') && !r.secondOnly; });
      /* 신청 대상과 집이 있어도 되는 조건은 이름만 적으면 뜻이 전해지지 않아 문장으로 보여 준다. */
      open = open.filter(function (r) {
        if (!r.brief && (r.key !== 'target' || !r.quote)) return true;
        shown.push({ t: 'warn', text: r.brief || r.text });
        return false;
      });
      if (open.length) shown.push({ t: 'warn', text: '공고문 확인 필요: ' + open.map(function (r) { return SHORT[r.key]; }).join(' · ') });
      need.forEach(function (r) { if (r.key === 'target' || r.key === 'residence') shown.push({ t: 'ask', text: needText(r) }); });
      if (need.length) shown.push({ t: 'ask', text: '입력하면 확인돼요: ' + askLabels(need).join(' · ') });
      if (pass.length) shown.push({ t: 'ok', text: (pass.length === e.checks.length ? e.checks.length + '가지 조건 모두 부합: ' : '부합: ') + pass.map(function (r) { return SHORT[r.key]; }).join(' · ') });
      if (e.rank && e.rank.status !== 'input' && !e.fails.length) {
        shown.push({ t: e.rank.status === 'first' ? 'ok' : 'info', text: e.rank.text });
      }
      var money = e.ok && e.l.category === 'lh_rent' ? moneyNote(e) : '';
      if (money) shown.push({ t: 'info', text: money });
      return { shown: shown, extra: 0 };
    }
    var items = [];
    e.fails.forEach(function (f) { items.push({ t: 'no', text: f.text }); });
    e.warns.forEach(function (w) { items.push({ t: 'warn', text: w }); });
    e.passes.forEach(function (p) { items.push({ t: 'ok', text: p }); });
    var max = e.ok ? 3 : 2;
    return { shown: items.slice(0, max), extra: Math.max(0, items.length - max) };
  }

  function ddayClass(st) {
    if (st.key === 'open') return st.urgent ? 'dday dday--soon' : 'dday dday--open';
    if (st.key === 'upcoming') return 'dday dday--upcoming';
    if (st.key === 'closed') return 'dday dday--closed';
    return 'dday dday--unknown';
  }

  /* ─────────────────── 청약홈 신청 동선 ─────────────────── */
  function dateRange(a, b) {
    if (!a && !b) return '';
    if (!a || !b || a === b) return md(a || b);
    return md(a) + '~' + md(b);
  }

  /* 단계 이름. 해당지역은 어느 시·군인지 함께 적는다: '1순위 해당지역(성남시)' */
  function stepName(L, s) {
    if (s.area !== 'local') return s.label;
    var city = E.localArea(L);
    return s.label + (city ? '(' + city + ')' : '');
  }
  /* 해당지역과 기타지역의 접수일이 다를 때, 해당지역 날짜는 그 지역에 오래 산 사람의 날짜다. 기간이 모자라면 언제 신청하는지 함께 적는다. */
  function localHint(e) {
    var mine = e.ok ? e.myStep : null, term = mine && mine.area === 'local' ? E.localTerm(e.l) : '';
    if (!term) return '';
    var rest = E.applySteps(e.l).filter(function (s) { return s.key === mine.key && s.area && s.area !== 'local' && s.end >= todayISO(); });
    return (E.localArea(e.l) || '해당지역') + '에 ' + term + ' 이상 계속 살았을 때 날짜예요.' +
      (rest.length ? ' 아니라면 ' + rest.map(function (s) { return s.label + ' ' + stepDates(s); }).join(' · ') + '에 신청하세요.' : '');
  }
  function stepDates(s) { return s.start === s.end ? mdw(s.start) : mdw(s.start) + '~' + mdw(s.end); }
  /* 조건이 맞는 아파트 공고에 붙는 한 줄: 오늘 신청할 수 있는지, 아니면 내 접수일이 언제인지 */
  function stepNote(e) {
    var w = applyWindow(e), today = todayISO(), mine = e.ok ? e.myStep : null;
    if (!w.steps.length || e.status.key === 'closed' || !(e.ok || canSpecial(e))) return null;
    var special = canSpecial(e) ? w.steps.filter(function (s) { return s.key === 'special'; })[0] : null;
    var until = function (s) { return s.end > today ? ' · ' + mdw(s.end) + '까지' : ''; };
    if (special && special.start <= today) return { t: 'go', text: '오늘은 특별공급(' + specialNames(e) + ') 접수일이에요' + until(special) };
    if (mine && stepOn(e.l, mine)) return { t: 'go', text: '오늘이 내 접수일이에요 (' + stepName(e.l, mine) + ')' + until(mine) };
    if (mine && stepPast(e.l, mine) && !special) {
      return { t: 'past', text: mine.end === today ? '내 접수일(' + mine.name + ')은 오늘 ' + closeTime(e.l) + '에 끝났어요' : '내 접수일(' + mine.name + ')은 ' + mdw(mine.end) + '에 지났어요' };
    }
    var bits = [];
    if (special) bits.push('특별공급 ' + stepDates(special));
    if (mine) bits.push(stepName(e.l, mine) + ' ' + stepDates(mine));
    if (bits.length) return { t: 'info', text: '내 접수일: ' + bits.join(' · ') };
    if (e.ok && e.rank && (e.rank.status === 'first' || e.rank.status === 'second')) {
      return { t: 'info', text: '내 조건에 시·군·구를 넣으면 내 접수일을 알려 드려요' };
    }
    return null;
  }

  function applyNote(e) {
    var L = e.l, st = e.status, bits = [];
    var w = applyWindow(e), step = stepNote(e);
    var range = dateRange(L.applyStart, L.applyEnd);
    if (step) { /* 내 접수일은 바로 위 결론 상자에 적혀 있다 */ }
    else if (w.now.length) bits.push('오늘은 ' + w.now.map(function (s) { return stepName(L, s); }).join('·') + ' 접수일이에요');
    else if (w.next) bits.push('다음 접수 ' + stepDates(w.next) + ' ' + stepName(L, w.next));
    else if (st.key === 'upcoming') bits.push('접수 시작 ' + mdw(L.applyStart) + (L.applyEnd && L.applyEnd !== L.applyStart ? ' · 마감 ' + mdw(L.applyEnd) : ''));
    else if (st.key === 'closed') bits.push(range ? '접수 ' + range + ' 마감' : '접수 마감');
    else if (st.key === 'open' && alwaysOpen(L)) bits.push(L.applyEnd ? mdw(L.applyEnd) + '까지 받아요 · 먼저 마감될 수 있어요' : '마감일 없이 계속 받아요');
    else if (L.applyStart && range) bits.push('접수 ' + range);
    else if (L.applyEnd) bits.push(mdw(L.applyEnd) + '까지 접수');
    /* 접수가 끝나는 시각은 오늘 신청할 수 있을 때만 적는다. */
    var method = applyMethod(L);
    if (w.open && !method && closeTime(L)) {
      if (w.until === todayISO()) bits.push('오늘 ' + closeTime(L) + '까지');
      else if (atApplyhome(L)) bits.push('접수 시간 09:00~17:30');
    }
    if (method && st.key !== 'closed') bits.push(OFFLINE[method].note);
    else if (atLh(L) && st.key !== 'closed') bits.push('LH 청약플러스에서 신청');
    else if (!atApplyhome(L) && st.key !== 'closed') bits.push('신청하는 곳은 공고문 확인');
    return bits.join(' · ');
  }

  /* 청약홈은 어떤 방법으로 로그인해도 서버가 첫 화면(selectMainView)으로 보낸다.
     로그인 화면의 이동 주소(nextUrl)가 코드에 고정돼 있어 외부에서 바꿀 수 없으므로,
     로그인 창을 이름 붙인 창(AH_WIN)으로 열고 로그인이 끝나면 같은 창을 신청 화면으로 보낸다.
     로그인 세션(쿠키)은 브라우저 전체에서 공유되므로 이후 신청 화면은 로그인된 상태로 열린다.
     로그인 완료는 창 안의 프레임 수(다른 사이트여도 읽을 수 있는 window.length)로 알아챈다:
     로그인 화면에는 인증서 프레임(dscert)이 있고, 로그인 뒤 첫 화면에는 프레임이 없다.
     신청 화면은 ?se=주택구분&ty=공급유형 으로 해당 탭을 미리 골라 준다(2026-12 확인). */
  var AH = 'https://www.applyhome.co.kr';
  var AH_LOGIN = AH + '/co/coz/selectComplexLoginView.do';
  var AH_WIN = 'cheongyak-applyhome';
  var PENDING_KEY = 'cheongyakddak:apply';
  var PENDING_TTL = 30 * 60 * 1000;
  var ahWindow = null;
  var pendingApply = null;
  /* 새 공고 표시: 공고를 처음 본 날을 기억해 두고, 지난 방문 뒤 새로 올라온 공고에 3일 동안 NEW를 붙인다.
     맨 처음 방문에서는 모든 공고를 '처음부터 있던 공고(0)'로 적어 두어 전부 NEW가 되지 않게 한다. */
  var SEEN_KEY = 'cheongyakddak:seen';
  var NEW_DAYS = 3;
  var seen = {};
  function loadSeen() {
    var stored = null;
    try { stored = JSON.parse(localStorage.getItem(SEEN_KEY) || 'null'); } catch (e) { stored = null; }
    var first = !stored || typeof stored !== 'object' || Array.isArray(stored);
    var today = todayISO();
    seen = {};
    LISTINGS.forEach(function (L) {
      var d = first ? null : stored[L.id];
      seen[L.id] = typeof d === 'string' && (d === '0' || /^\d{4}-\d{2}-\d{2}$/.test(d)) ? d : (first ? '0' : today);
    });
    try { localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); } catch (e) { /* 저장 실패는 무시 */ }
  }
  function isNew(id) {
    var d = seen[id];
    if (!d || d === '0') return false;
    var a = parseDate(d), b = parseDate(todayISO());
    return !!a && !!b && diffDays(b, a) < NEW_DAYS;
  }
  function newCount() { return visible().filter(function (e) { return isNew(e.l.id); }).length; }

  /* 청약홈 로그인 창을 연 기록. 돌아왔을 때 '신청 마치셨나요?'를 물어본다. */
  var VISIT_KEY = 'cheongyakddak:visit';
  var VISIT_MIN_MS = 60 * 1000;          /* 1분 안에 돌아오면 아직 신청 중으로 본다 */
  var VISIT_TTL = 12 * 3600 * 1000;
  var applyVisit = null;

  function todayISO() {
    return new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  }

  /* APT 일반 공고는 특별공급 접수일이면 특별공급 탭, 아니면 1순위·2순위 탭을 연다.
     특별공급 일정이 없는 예전 데이터는 접수 첫날을 특별공급일로 본다. */
  function aptSupplyTab(L, today) {
    if ('specialEnd' in L || 'specialStart' in L) {
      var s = L.specialStart || L.specialEnd, e = L.specialEnd || L.specialStart;
      return s && today >= s && today <= e ? '20' : '10';
    }
    return L.applyStart && today <= L.applyStart ? '20' : '10';
  }

  function applyRoute(L, today) {
    today = today || todayISO();
    if (!atApplyhome(L)) return null;
    var se = L.houseSecd || '';
    var apt = AH + '/ap/aph/reqst/selectSubscrtReqstAptMainView.do';
    function tab(seCode, ty, menu) {
      return { url: apt + '?se=' + seCode + '&ty=' + ty, menu: menu };
    }
    /* 오피스텔·도시형·민간임대와 공공지원민간임대는 안내 화면('청약신청하기' 버튼)을 건너뛰고
       공고 목록이 있는 주택선택 화면으로 바로 보낸다(GET으로 열림, 2026-12-09 확인).
       목록의 공고 선택은 청약홈 화면 안에서만 되고 주소로 미리 고를 수는 없다. */
    if (se === '02') return { url: AH + '/ap/apb/reqst/selectPblancHouseTyChoise.do?houseSecd=02&suplyTycd=10',
      menu: '오피스텔/생활숙박시설/도시형/민간임대 청약신청 › 주택선택', choose: true };
    if (se === '03') return { url: AH + '/ap/apc/reqst/selectPblancHouseTyChoise.do?houseSecd=03',
      menu: '공공지원 민간임대 청약신청 › 주택선택', choose: true };
    if (se === '04') return tab('04', '10', 'APT 청약신청 › APT 무순위 탭');
    if (se === '06') return tab('06', '20', 'APT 청약신청 › APT 불법행위 재공급 탭');
    if (se === '11') return tab('11', '10', 'APT 청약신청 › APT 임의공급 탭');
    if (se === '01' || L.category === 'apt') {
      return aptSupplyTab(L, today) === '20'
        ? tab('01', '20', 'APT 청약신청 › APT 특별공급 탭 (1순위로 신청하면 옆의 APT 1순위·2순위 탭)')
        : tab('01', '10', 'APT 청약신청 › APT 1순위·2순위 탭');
    }
    return null;
  }

  /* 카드·상세의 버튼 하나만 상태에 따라 바뀐다. 오늘 내가 신청할 수 있으면 신청, 아니면 공고 보기 */
  function applyMeta(e) {
    var L = e.l, st = e.status;
    var route = applyRoute(L);
    var applyUrl = L.applyUrl || (route ? route.url : '');
    /* LH에서 신청하는 공고는 청약홈에도 올라왔더라도 LH 쪽 공고로 보낸다. */
    var lhPage = !isLh(L) && atLh(L) && L.lhUrl;
    var view = { kind: 'detail', label: (lhPage ? 'LH 청약플러스' : siteName(L)) + ' 공고 보기', short: '공고 보기',
      url: lhPage || L.detailUrl || L.applyhomeUrl || '', tone: 'muted', note: applyNote(e) };
    if (!L.verified || L.eligibilityStatus === 'needs_review') {
      view.kind = 'review'; view.tone = 'wait';
      view.note = '신청 자격과 접수 시간을 공고문에서 확인해 주세요.';
      return view;
    }
    if (st.key === 'closed') { view.kind = 'closed'; return view; }
    if (applyUrl && applyWindow(e).open) {
      return { kind: 'apply', label: '청약홈 로그인하고 신청하기', short: '청약홈에서 신청 →',
        url: AH_LOGIN, applyUrl: applyUrl, tone: 'go', note: applyNote(e) };
    }
    if (e.ok) {
      view.kind = st.key === 'open' ? 'detail' : 'wait';
      view.tone = 'wait';
      if (atLh(L) && applyWindow(e).open && !applyMethod(L)) view.label = 'LH 청약플러스에서 공고·신청 보기';
    }
    return view;
  }

  function applyStepsHTML(L, st) {
    var route = applyRoute(L);
    if (!route || st.key === 'closed') return '';
    var pending = pendingApply && pendingApply.id === L.id;
    var code = L.houseManageNo || '';
    return '<div class="apply-steps' + (pending ? ' is-step2' : '') + '" id="applySteps">' +
      '<p class="apply-steps-title">청약홈에서 이 공고로 바로 이어가기</p>' +
      '<ol>' +
        '<li class="as-step as-login"><span class="as-num">1</span><div>' +
          '<button type="button" class="as-btn" data-ah-login="' + esc(L.id) + '">청약홈 로그인 창 열기</button>' +
          '<p class="as-hint">청약홈은 로그인하면 항상 첫 화면으로 가요. 청약딱이 로그인을 알아채고 ' +
            '곧바로 그 창을 이 공고의 신청 화면으로 옮겨 드려요. 이 탭은 닫지 말아 주세요.</p>' +
        '</div></li>' +
        '<li class="as-step as-open"><span class="as-num">2</span><div>' +
          '<button type="button" class="as-btn as-btn--go" data-ah-open="' + esc(L.id) + '">로그인했어요 · 신청 화면 열기</button>' +
          '<p class="as-hint">첫 화면에 그대로 있으면 이 버튼을 눌러 주세요. 같은 청약홈 창에 신청 화면이 열려요: <b>' + esc(route.menu) + '</b></p>' +
        '</div></li>' +
        '<li class="as-step"><span class="as-num">3</span><div>' +
          '<p class="as-text">주택 목록에서 <b>' + esc(L.name) + '</b>을(를) 고르세요.' +
            (route.choose ? ' 고르면 바로 아래에 타입(주택형)이 펼쳐져요. 타입을 고르고 <b>다음</b>을 누르면 신청이 시작돼요.' : '') + '</p>' +
          (code ? '<button type="button" class="as-copy" data-ah-copy="' + esc(L.name) + '">공고명 복사</button>' +
            '<span class="as-code">주택관리번호 ' + esc(code) + '</span>' : '') +
        '</div></li>' +
      '</ol>' +
    '</div>';
  }

  /* 접수 중이거나, 마감했어도 당첨자 발표 전이면 신청 완료로 표시할 수 있다. */
  function canMarkApplied(L, st) {
    if (st.key === 'open') return true;
    /* 특별공급이 끝나고 1순위를 기다리는 날에도 이미 신청한 사람이 표시할 수 있게 한다. */
    if (st.key === 'upcoming') return !!L.applyStart && L.applyStart <= todayISO();
    return st.key === 'closed' && !!L.winnersDate && L.winnersDate >= todayISO();
  }

  /* 청약홈 신청 결과는 밖에서 알 수 없어서, 사용자가 직접 '신청 완료'로 표시한다. */
  function appliedMarkHTML(L, st) {
    if (isApplied(L.id)) {
      return '<div class="applied-mark is-on">' +
        '<p class="am-title">✓ ' + esc(md(state.applied[L.id])) + ' 신청 완료로 표시했어요</p>' +
        '<p class="am-text">' + (L.winnersDate ? '당첨자 발표는 <b>' + esc(mdw(L.winnersDate)) + '</b>이에요. ' : '') +
          (applyMethod(L) === 'contract' ? '계약 뒤 일정은 공고문에 적혀 있어요.</p>'
            : atLh(L) && !applyMethod(L) ? '결과는 LH 청약플러스 <b>당첨·계약 조회</b>에서 확인할 수 있어요.</p>'
            : atApplyhome(L) ? '결과는 청약홈 <b>청약당첨조회</b>에서 확인할 수 있어요.</p>' : '결과 확인 방법은 공고문에 적혀 있어요.</p>') +
        '<button type="button" class="am-btn am-btn--undo" data-applied="' + esc(L.id) + '">표시 취소</button>' +
      '</div>';
    }
    if (!canMarkApplied(L, st)) return '';
    return '<div class="applied-mark">' +
      '<p class="am-title">' + (applyMethod(L) || !applySiteName(L) ? '' : applySiteName(L) + '에서 ') + '신청을 마치셨나요?</p>' +
      '<p class="am-text">표시해 두면 목록에서 한눈에 보이고, 원하면 숨길 수도 있어요. 이 기기에만 저장돼요.</p>' +
      '<button type="button" class="am-btn" data-applied="' + esc(L.id) + '">✓ 신청 완료로 표시</button>' +
    '</div>';
  }

  /* LH 공고: LH가 공고 정보로 올린 신청 자격 요약(공통 자격·순위)을 그대로 보여 준다. 판정에는 쓰지 않는다. */
  function lhSummaryHTML(L) {
    if (!isLh(L)) return '';
    var items = L.lhRequirements || [];  /* AI 분석이 붙으면 extraRequirements는 분석 결과로 바뀌므로 LH 원문 요약은 따로 둔다. */
    if (!items.length) return '';
    return '<section class="d-sec">' +
      '<h3 class="d-sec-title">LH가 안내한 신청 자격 요약</h3>' +
      '<ul class="lh-summary">' + items.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ul>' +
      '<p class="d-source">소득·자산 기준과 순위별 세부 조건은 공고문에서 꼭 확인하세요.</p>' +
    '</section>';
  }

  function applyFineHTML(L) {
    if (statusOf(L).key === 'closed') return '';
    return '<p class="apply-fine">' + (applyMethod(L) ? '필요한 서류는 공고문에서 확인해 주세요.'
      : applySiteName(L) ? '신청·전자서명은 ' + applySiteName(L) + '에서 본인 인증 후 직접 해야 해요.'
      : '신청하는 곳과 방법은 공고문에서 확인해 주세요.') + ' 이 앱은 신청을 대신하지 않아요.</p>';
  }

  /* 카카오맵은 도로명과 건물 번호까지만 넣어야 잘 찾는다. 뒤에 붙은 동·단지 이름과 층은 뺀다. */
  function mapLink(address) {
    var query = address.replace(/\s*[(,].*$/, '').replace(/((?:로|길)\s?\d+(?:-\d+)?)\s.*$/, '$1');
    return ' <a href="https://map.kakao.com/link/search/' + encodeURIComponent(query) + '" target="_blank" rel="noopener">지도 ↗</a>';
  }

  /* LH 공고를 신청하러 갈 곳. 인터넷으로 받지 않는 공고는 어디로 가는지, 인터넷으로 받는 공고는 인터넷이 어려운 사람이 갈 곳을 보여 준다. */
  function applyPlaceHTML(L) {
    var way = applyWay(L), off = OFFLINE[way], days = L.applyPlaceDates;
    if (!isLh(L) || statusOf(L).key === 'closed' || (!off && !L.applyPlace)) return '';
    var lead = off ? off.lead
      : way === 'both' ? '인터넷 신청이 어려운 분은 ' + (days ? mdw(days[0]) + (days[1] === days[0] ? '' : '~' + mdw(days[1])) + '에 ' : '') +
        '여기서도 신청할 수 있어요. ' + (!days ? '여는 날과 시간은 가기 전에 확인하세요.' : days[1] === days[0] ? '그날 하루만 열어요.' : '그 밖의 날은 열지 않아요.')
      : way === 'net' ? '신청은 인터넷으로 받아요. 인터넷이 어려우면 직접 가서 신청할 수 있는지 먼저 물어보세요.'
      : '인터넷으로도 신청할 수 있는지는 공고문에서 확인하세요.';
    var where = way === 'center' ? '주민등록이 된 동네의 주민센터(행정복지센터)'
      : L.applyPlace ? esc(L.applyPlace).replace(/\d+-\d+/g, '<span class="ap-no">$&</span>') + (way === 'post' ? '' : mapLink(L.applyPlace)) : '장소와 시간은 공고문에 적혀 있어요';
    var guide = (L.applyGuide || []).map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('');
    return '<div class="apply-place' + (off ? ' apply-place--off' : '') + '">' +
      '<p class="ap-lead">' + esc(lead) + '</p>' +
      '<dl class="ap-dl"><dt>' + (off ? off.where : way === 'both' ? '직접 갈 곳' : 'LH 접수처') + '</dt><dd>' + where + '</dd>' +
        '<dt>문의</dt><dd>' + (L.applyTel ? telHTML(L.applyTel) : 'LH 콜센터 ' + telHTML('16001004')) + '</dd></dl>' +
      (guide ? '<details class="ap-guide"' + (off ? ' open' : '') + '><summary>LH가 적어 둔 안내</summary><ul>' + guide + '</ul></details>' : '') +
    '</div>';
  }

  function applyBoxHTML(e) {
    var L = e.l, st = e.status;
    var cta = applyMeta(e);
    var alt = [];
    if (cta.kind === 'apply') {
      return '<section class="d-sec d-apply">' +
        (cta.note ? '<p class="apply-note">' + esc(cta.note) + '</p>' : '') +
        applyStepsHTML(L, st) +
        '<div class="apply-alt"><a class="d-link" href="' + esc(L.detailUrl || '') + '" target="_blank" rel="noopener">청약홈 공고 상세 ↗</a></div>' +
        appliedMarkHTML(L, st) +
        applyFineHTML(L) +
      '</section>';
    }
    if (L.applyUrl && L.applyUrl !== cta.url) {
      alt.push('<a class="d-link" href="' + esc(L.applyUrl) + '" target="_blank" rel="noopener">' +
        esc(L.applyPath || '청약신청 화면') + ' ↗</a>');
    }
    return '<section class="d-sec d-apply">' +
      '<a class="apply-cta apply-cta--' + cta.tone + '" href="' + esc(cta.url) + '" target="_blank" rel="noopener">' +
        '<span class="apply-cta-label">' + esc(cta.label) + '</span><span class="apply-cta-arrow" aria-hidden="true">↗</span>' +
      '</a>' +
      (cta.note ? '<p class="apply-note">' + esc(cta.note) + '</p>' : '') +
      applyPlaceHTML(L) +
      (alt.length ? '<div class="apply-alt">' + alt.join('') + '</div>' : '') +
      (st.key === 'open' ? applyStepsHTML(L, st) : '') +
      appliedMarkHTML(L, st) +
      applyFineHTML(L) +
    '</section>';
  }

  /* 지역·면적별 기준을 쓰는 공고는 내 거주지로 필요한 예치금을 계산해 보여 준다. */
  function depositLabel(e) {
    var rule = e.reviewUsable && e.l.eligibility && e.l.eligibility.checks && e.l.eligibility.checks.deposit;
    if (!rule || rule.kind !== 'standard_table') return '';
    var area = E.smallestArea(e.l);
    if (!state.residence || area == null) return '지역별 기준';
    return num(E.standardDeposit(state.residence, area) / 10000) + '만';
  }

  function accountOnly(e) {
    var rule = e.reviewUsable && e.l.eligibility && e.l.eligibility.checks && e.l.eligibility.checks.deposit;
    return !!rule && rule.kind === 'account';
  }

  /* ── 용어 풀이 ── */
  var TERMS = {};
  E.glossary.forEach(function (g) { TERMS[g.term] = g; });
  function typeTerm(L) {
    if (L.category === 'other') return '오피스텔·도시형생활주택';
    if (/신혼희망타운/.test(L.supplyType || '')) return '신혼희망타운';
    return { APT: '아파트 분양(APT)', '불법행위재공급': '불법행위 재공급' }[L.supplyType] || (TERMS[L.supplyType] ? L.supplyType : '');
  }
  function termBtn(term, label) {
    if (!TERMS[term]) return '';
    return '<button type="button" class="term-q" data-term="' + esc(term) + '" aria-label="' + esc((label || term) + ' 뜻 보기') + '">?</button>';
  }
  /* 규제지역과 분양가상한제. 수집할 때 값이 없던 공고는 적지 않는다. */
  function zoneHTML(L) {
    var out = [];
    if (E.zones[L.zone]) out.push('규제지역(' + E.zones[L.zone] + ')' + termBtn('규제지역'));
    else if (L.zone === 'none') out.push('규제지역 아님');
    if (L.priceCap) out.push('분양가상한제' + termBtn('분양가상한제'));
    return out.join(' · ');
  }
  function typeChipHTML(L) {
    var label = L.supplyType === 'APT' ? '아파트' : L.supplyType;
    return '<span class="chip chip-type">' + esc(label) + termBtn(typeTerm(L), label) + '</span>';
  }
  function glossaryHTML() {
    var groups = [];
    E.glossary.forEach(function (g) { if (groups.indexOf(g.group) === -1) groups.push(g.group); });
    return groups.map(function (name) {
      return '<h4 class="gl-group">' + esc(name) + '</h4><dl class="gl-list">' +
        E.glossary.filter(function (g) { return g.group === name; }).map(function (g) {
          return '<div class="gl-row"><dt>' + esc(g.term) + '</dt><dd>' + esc(g.text) + '</dd></div>';
        }).join('') + '</dl>';
    }).join('');
  }
  var termAnchor = null;
  function showTerm(btn) {
    var g = TERMS[btn.getAttribute('data-term')];
    var pop = $('#termPop');
    if (!g || !pop) return;
    if (termAnchor === btn && !pop.hidden) { hideTerm(); return; }
    termAnchor = btn;
    pop.innerHTML = '<b class="tp-term">' + esc(g.term) + '</b><p class="tp-text">' + esc(g.text) + '</p>' +
      '<button type="button" class="tp-close" data-term-close aria-label="닫기">✕</button>';
    pop.hidden = false;
    var r = btn.getBoundingClientRect ? btn.getBoundingClientRect() : null;
    var vw = window.innerWidth || 390, vh = window.innerHeight || 844;
    var w = Math.min(320, vw - 24);
    pop.style.width = w + 'px';
    if (r) {
      var left = Math.max(12, Math.min(r.left + r.width / 2 - w / 2, vw - w - 12));
      var below = r.bottom + 8;
      pop.style.left = left + 'px';
      if (below + 170 > vh && r.top > 190) { pop.style.top = 'auto'; pop.style.bottom = (vh - r.top + 8) + 'px'; }
      else { pop.style.bottom = 'auto'; pop.style.top = below + 'px'; }
    }
  }
  function hideTerm() {
    var pop = $('#termPop');
    if (pop) pop.hidden = true;
    termAnchor = null;
  }

  /* LH 임대는 보증금·월임대료, LH 분양은 분양가를 보여 준다. 금액 없이 기준만 있는 공고(시세의 몇 % 등)는 그 안내를 적는다. */
  function wonRange(range, unit) {
    var lo = unit(range[0]), hi = unit(range[1]);
    return lo === hi ? lo : lo + '~' + hi;
  }
  function monthlyLabel(w) { return num(Math.round(w / 1000) / 10) + '만'; }
  function depositWonLabel(w) { return E.formatManwon(w / 10000).replace(/ 원$/, ''); }
  function priceText(L) {
    if (L.rent && L.rent.deposit) {
      return '보증금 ' + wonRange(L.rent.deposit, depositWonLabel) + (L.rent.monthly ? ' · 월 ' + wonRange(L.rent.monthly, monthlyLabel) : ' · 월세는 공고문 확인');
    }
    if (L.priceMin != null) {
      return (L.category === 'rent' ? '보증금 ' : '') + (E.formatPriceRange(L.priceMin, L.priceMax) || L.priceRange) + (L.category === 'rent' ? ' · 월세 별도' : '');
    }
    return L.priceNote || '공고문 확인';
  }
  function priceTitle(L) { return isRental(L) ? '임대료' : '분양가'; }
  /* 예비입주자 모집은 지금 빈 집이 아니라 대기 순번을 뽑는 수라서 '예비'를 붙인다. */
  function unitsText(L) {
    if (!L.units) return '공고문 확인';
    return (isLh(L) && /예비/.test(L.name) ? '예비 ' : '') + num(L.units) + (L.recruits ? '호 · ' + num(L.recruits) + '명' : '세대');
  }

  /* 접수 단계 한 줄. 오늘 받는 단계와 내 단계를 눈에 띄게 한다. */
  var STEP_SHORT = { special: '특별', rank1: '1순위', rank2: '2순위', general: '일반' };
  var AREA_SHORT = { local: ' 해당', gg: ' 경기', other: ' 기타' };
  function stepsHTML(e) {
    var steps = openSteps(e.l);
    if (!steps.length || e.status.key === 'closed') return '';
    var today = todayISO();
    var note = stepNote(e);
    return '<ol class="steps" aria-label="접수 순서">' + steps.map(function (s) {
      var on = stepOn(e.l, s), past = stepPast(e.l, s);
      var mine = e.ok && sameStep(s, e.myStep) || s.key === 'special' && canSpecial(e);
      return '<li class="step' + (on ? ' is-today' : past ? ' is-past' : '') + (mine ? ' is-mine' : '') + '">' +
        '<span>' + STEP_SHORT[s.key] + (AREA_SHORT[s.area] || '') + '</span><b>' + (on ? '오늘' + (s.end > today ? '~' + md(s.end) : '') : dateRange(s.start, s.end)) + '</b></li>';
    }).join('') + '</ol>' +
      (note ? '<p class="step-note step-note--' + note.t + '">' + esc(note.text) + '</p>' : '');
  }

  function isSecond(e) { return !!e.rank && e.rank.status === 'second'; }
  function verdictOf(e, idle) {
    if (e.l.gone && e.status.key !== 'closed') return { t: 'idle', text: '지금 목록에 없는 공고' };
    if (e.status.key === 'closed') return { t: 'idle', text: '접수 마감' };
    if (idle) return { t: 'idle', text: '조건 입력 전' };
    if (e.unknown) return e.asks.length ? { t: 'ask', text: '조건을 더 넣으면 확인돼요' } : { t: 'review', text: '! 공고문 확인 필요' };
    return e.ok ? { t: 'ok', text: isSecond(e) ? '✓ 2순위로 신청 가능' : '✓ 입력 조건 부합' } : { t: 'no', text: '✕ 입력 조건 미달' };
  }

  function announceText(L) {
    if (!L.winnersDate) return alwaysOpen(L) ? (/선착순/.test((L.name || '') + (L.noticeName || '')) ? '선착순' : '상시 모집') + ' · 발표일 없음' : '발표일은 공고문 확인';
    var left = diffDays(parseDate(L.winnersDate), startOfToday());
    var when = left < 0 ? ' · 발표했어요' : left === 0 ? ' · 오늘' : left <= 30 ? ' · D-' + left : '';
    return '발표 <b>' + mdw(L.winnersDate) + '</b>' + when;
  }

  function cardHTML(row) {
    var e = row.e, L = e.l, st = e.status;
    var fav = isFav(L.id);
    var applied = isApplied(L.id);
    var over = st.key === 'closed' || L.gone;
    var rs = over ? { shown: [], extra: 0 } : reasonsFor(e);
    var verdict = verdictOf(e, rs.idle);
    var method = applyMethod(L);

    var chips = (applied ? '<span class="chip chip-done">✓ 신청 완료</span>' : '') +
      (isNew(L.id) && !applied ? '<span class="chip chip-new">NEW</span>' : '') +
      '<span class="chip chip-region">' + esc(regionText(L)) + '</span>' +
      typeChipHTML(L) +
      (isLh(L) || L.lhUrl ? '<span class="chip chip-src">LH</span>' : '') +
      (method ? '<span class="chip chip-method">' + OFFLINE[method].chip + '</span>' : '');
    if (row.conflict) chips += '<span class="chip chip-warn">발표일 중복</span>';
    if (!L.verified && !over) chips += '<span class="chip chip-muted">원문 미확인</span>';

    var dep = depositLabel(e) || (accountOnly(e) ? '가입만' : L.requiredDeposit == null ? '공고문 확인' : L.requiredDeposit > 0 ? num(L.requiredDeposit) + '만' : '불필요');

    var reasonsHTML = rs.shown.map(function (r) {
      var ico = { no: '✕', warn: '!', info: 'i', ask: '+' }[r.t] || '✓';
      return '<li class="r-' + r.t + '"><span class="r-ico" aria-hidden="true">' + ico + '</span><span>' + esc(r.text) + '</span></li>';
    }).join('');
    if (rs.extra > 0) reasonsHTML += '<li class="r-more">외 ' + rs.extra + '가지 조건</li>';

    var cta = applyMeta(e);
    var applyRow = applied
      ? '<p class="card-applied">✓ ' + esc(md(state.applied[L.id])) + ' 신청 완료로 표시했어요</p>'
      : cta.kind === 'apply'
      ? '<a class="card-apply" data-apply data-ah-login="' + esc(L.id) + '" href="' + esc(cta.url) + '" target="' + AH_WIN + '"' +
        ' aria-label="청약홈에서 신청하기 — ' + esc(L.name) + '">청약홈에서 신청하기 <b aria-hidden="true">→</b></a>'
      : '';

    return '' +
      '<article class="card' + (fav ? ' is-fav' : '') + (applied ? ' is-applied' : '') + (over ? ' is-over' : '') + '" data-id="' + esc(L.id) + '">' +
        '<div class="card-top">' +
          '<div class="card-chips">' + chips + '</div>' +
          '<span class="' + ddayClass(st) + '">' + esc(st.label) + '</span>' +
        '</div>' +
        '<h3 class="card-name"><a class="card-link" href="#' + esc(L.id) + '">' + esc(L.name) + '</a></h3>' +
        '<p class="card-loc">' + esc(placeText(L)) + '</p>' +
        '<div class="card-facts">' +
          '<div class="card-fact"><span>' + esc(priceTitle(L)) + '</span><b>' + esc(priceText(L)) + '</b></div>' +
          '<div class="card-fact"><span>물량</span><b>' + esc(unitsText(L)) + '</b></div>' +
          (over ? '' : '<div class="card-fact"><span>청약통장</span><b>' + esc(dep) + '</b></div>') +
        '</div>' +
        stepsHTML(e) +
        '<div class="card-verdict"><span class="verdict verdict-' + verdict.t + '">' + verdict.text + '</span></div>' +
        (reasonsHTML ? '<ul class="reasons">' + reasonsHTML + '</ul>' : '') +
        applyRow +
        '<div class="card-foot">' +
          '<span class="card-announce">' + announceText(L) + '</span>' +
          '<div class="card-actions">' +
            '<button type="button" class="fav" data-fav="' + esc(L.id) + '" aria-pressed="' + fav + '" aria-label="' + esc(L.name) + ' 관심 공고">' +
              '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5l-1.6-1.45C5.4 14.5 2.5 11.9 2.5 8.7 2.5 6.1 4.5 4 7.1 4c1.5 0 2.9.7 3.9 1.9C12 4.7 13.4 4 14.9 4 17.5 4 19.5 6.1 19.5 8.7c0 3.2-2.9 5.8-7.9 10.35L12 20.5z"/></svg>' +
              '관심' +
            '</button>' +
            (applied || canMarkApplied(L, st)
              ? '<button type="button" class="mark-applied" data-applied="' + esc(L.id) + '" aria-pressed="' + applied + '"' +
                ' aria-label="' + (applied ? '신청함' : '신청했어요') + ' — ' + esc(L.name) + '">' +
                (applied ? '✓ 신청함' : '신청했어요') + '</button>'
              : '') +
            '<span class="detail-btn" aria-hidden="true">자세히 →</span>' +
          '</div>' +
        '</div>' +
      '</article>';
  }

  /* 조건만 더 넣으면 판정되는 공고: 무엇을 넣으면 몇 건이 확인되는지 알려 주고, 누르면 그 입력칸으로 데려간다. */
  var ASK_FIELD = { housing: '#segHousing', residence: '#segResidence', district: '#districtInput', deposit: '#depositInput', householder: '#segHouseholder',
    age: '#ageInput', marriage: '#segMarriage', children: '#segChildren', youngest: '#segYoungest', traits: '#specialChecks', gender: '#segGender', income: '#membersInput', score: '#scoreBody' };
  var ASK_EXTRA = ['children', 'youngest', 'traits', 'gender', 'income'];
  function askBoxHTML(c) {
    if (!c.askable || !filledCount() || ['unknown', 'eligible'].indexOf(state.filter) === -1) return '';
    var count = {};
    visible().forEach(function (e) {
      if (e.unknown) e.asks.forEach(function (k) { count[k] = (count[k] || 0) + 1; });
    });
    var keys = Object.keys(count).sort(function (a, b) { return count[b] - count[a]; }).slice(0, 5);
    return '<div class="ask-box"><p class="ask-title">조건을 더 넣으면 <b>' + c.askable + '건</b>을 바로 확인해 드려요</p>' +
      '<div class="ask-btns">' + keys.map(function (k) {
        return '<button type="button" class="ask-btn" data-ask="' + k + '">' + esc(k === 'traits' ? '대학생·수급자 등 해당하는 것' : E.asks[k]) + ' <span>' + count[k] + '건</span></button>';
      }).join('') + '</div></div>';
  }
  function goAsk(k) {
    if (!ASK_FIELD[k]) return;
    condOpen = true;
    if (ASK_EXTRA.indexOf(k) !== -1) { state.specialOpen = true; renderSpecialToggle(); }
    if (k === 'score') { state.scoreOpen = true; renderScore(); }
    renderCondGo(counts());
    var el = $(ASK_FIELD[k]);
    if (!el) return;
    var field = el.closest && el.closest('.field, .sp-part') || el;
    if (field.scrollIntoView) field.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (field.classList) {
      field.classList.add('is-asked');
      setTimeout(function () { field.classList.remove('is-asked'); }, 2600);
    }
    var first = el.tagName === 'INPUT' ? el : el.querySelector && el.querySelector('button, select');
    if (first && first.focus) first.focus({ preventScroll: true });
  }

  function renderResults() {
    var c = counts();
    var labels = { new: '새 공고', all: '전체 공고', eligible: '입력 조건 부합', excluded: '입력 조건 미달', unknown: '확인 필요', special: '특별공급 지원 가능', fav: '관심 공고', applied: '신청 완료' };
    var nSpecial = visible().filter(canSpecial).length;
    if (state.filter === 'special' && !nSpecial) state.filter = 'all';
    var nApplied = appliedCount();
    if (state.filter === 'applied' && !nApplied) state.filter = 'all';
    var nNew = newCount();
    if (state.filter === 'new' && !nNew) state.filter = 'all';
    var mineTab = state.filter === 'fav' || state.filter === 'applied';
    var rows = sortList(filterList());
    var nHidden = scoped().filter(function (e) { return isApplied(e.l.id); }).length;
    $('#eligibleHead').textContent = labels[state.filter] || '전체 공고';
    $('#eligibleCount').textContent = rows.length;
    $('#resultsSub').innerHTML = mineTab
      ? (state.filter === 'fav' ? '접수가 끝난 관심 공고도 당첨자 발표 때까지 남겨 둬요' : '신청을 마쳤다고 표시한 공고예요. 당첨자 발표일을 챙겨 드려요')
      /* 건수는 바로 아래 탭에 있으니 여기서는 범위와 주의만 한 줄로 */
      : '공고문 대조 ' + scoped().filter(function (e) { return e.reviewUsable; }).length + '/' + c.total + '건 · 최종 자격은 공고문에서 확인' +
        (regionOnly() ? ' · 관심 지역 ' + esc(state.interestRegions.join('·')) + '만' : '') +
        (state.types.length ? ' · ' + esc(state.types.map(typeLabel).join('·')) + '만' : '') +
        (nHidden
          ? '<br><button type="button" class="hide-applied" data-hide-applied aria-pressed="' + state.hideApplied + '">' +
            (state.hideApplied ? '숨긴 신청 완료 ' + nHidden + '건 다시 보기' : '신청 완료 ' + nHidden + '건 목록에서 숨기기') + '</button>'
          : '');

    renderRegionPref();
    renderTypePref();

    $('#segFilter').innerHTML = [
      { v: 'all', l: '전체', n: c.total },
      { v: 'eligible', l: '조건 부합', n: c.ok },
      { v: 'unknown', l: '확인 필요', n: c.unknown },
      { v: 'excluded', l: '조건 미달', n: c.excluded }
    ].concat(nNew ? [{ v: 'new', l: '새 공고', n: nNew }] : []).concat(nSpecial ? [{ v: 'special', l: '특공 가능', n: nSpecial }] : []).concat([
      { v: 'fav', l: '관심', n: state.favs.length }
    ]).concat(nApplied ? [{ v: 'applied', l: '신청 완료', n: nApplied }] : []).map(function (o) {
      return '<button type="button" data-filter="' + o.v + '" aria-pressed="' + (state.filter === o.v) + '">' +
        o.l + ' <span class="seg-count">' + o.n + '</span></button>';
    }).join('');

    var host = $('#cards');
    var ask = askBoxHTML(c);
    if (!rows.length) {
      host.innerHTML = ask + (state.query ? searchEmptyHTML() : emptyHTML());
    } else {
      host.innerHTML = ask + cardsHintHTML(rows) + rows.map(cardHTML).join('');
    }
    var clr = $('#searchClear');
    if (clr) clr.hidden = !state.query;
    var sel = $('#sortSel');
    if (sel) sel.value = state.sort;

    renderAlerts(nNew);
    renderOverlap();
    renderInterestBar();
    renderCondGo(c);
  }

  /* 입력 전에는 카드마다 같은 안내를 붙이지 않고 목록 맨 위에 한 번만 */
  function cardsHintHTML(rows) {
    if (filledCount() !== 0) return '';
    if (!rows.some(function (r) { return r.e.checks && r.e.reviewUsable; })) return '';
    return '<div class="cards-hint"><span class="ch-ico" aria-hidden="true">i</span>' +
      '<p>내 조건을 입력하면 주택 수·거주지·나이·예치금 같은 신청 자격을 공고문과 하나씩 비교해 드려요.</p></div>';
  }
  function searchEmptyHTML() {
    return '<div class="empty"><div class="empty-emoji" aria-hidden="true">🔍</div>' +
      '<p class="empty-title">‘' + esc(state.query) + '’ 검색 결과가 없어요</p>' +
      '<p class="empty-copy">단지 이름의 일부나 지역(예: 세종, 강동구), 유형(예: 행복주택, 줍줍)으로 찾아보세요.' +
      (state.filter !== 'all' ? '<br>지금은 위에서 고른 탭 안에서만 찾고 있어요.' : '') + '</p>' +
      '<div class="empty-btns">' +
        (state.filter !== 'all' ? '<button type="button" class="empty-btn" data-filter="all">전체 공고에서 찾기</button>' : '') +
        '<button type="button" class="empty-btn empty-btn--ghost" data-search-clear>검색어 지우기</button></div></div>';
  }

  function condSummary() {
    return [state.housing, state.residence, state.householder, state.age == null ? '' : '만 ' + state.age + '세', labelOf(MARRIAGE, state.marriage),
      state.deposit == null ? '' : '예치금 ' + moneyChip(state.deposit)].filter(Boolean).join(' · ');
  }
  function isMobile() { return (window.innerWidth || 1200) < 980; }
  function condCollapsed() { return isMobile() && !condOpen; }
  function renderCondFold() {
    var card = $('#condCard'), btn = $('#condToggle');
    var collapsed = condCollapsed();
    if (card) card.classList.toggle('is-collapsed', collapsed);
    if (btn) { btn.setAttribute('aria-expanded', String(!collapsed)); btn.textContent = collapsed ? '펼치기' : '접기'; }
  }
  function openCond() {
    condOpen = true;
    renderCondFold();
    renderCondGo(counts());
    $('#condCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /* 조건 카드 아래: 몇 개를 입력했는지와 결과로 바로 가는 버튼 */
  function renderCondGo(c) {
    var host = $('#condGo');
    if (!host) return;
    renderCondFold();
    var miss = missingInputs(), all = INPUTS.length;
    var result = '조건 부합 <b>' + c.ok + '건</b> · 확인 필요 ' + c.unknown + '건';
    var text = miss.length
      ? '<span class="cg-step">' + (all - miss.length) + '/' + all + ' 입력</span> 남은 조건: ' + esc(miss.join(', ')) + (basicsFilled() ? '<br>' + result : '')
      : '<span class="cg-step cg-done">' + all + '/' + all + ' 입력</span> ' + result;
    var ready = basicsFilled() && c.ok > 0;
    if (condCollapsed()) {
      if (!miss.length) {
        /* 다 입력했으면 접힌 카드는 한 줄 요약만. 목록이 바로 아래에 있고, 고칠 땐 '펼치기' */
        host.innerHTML = '<p class="cg-text cg-summary"><span class="cg-step cg-done">' + all + '/' + all + '</span> ' + esc(condSummary()) + '</p>' +
          '<p class="cg-text">' + result + '</p>';
        return;
      }
      /* 접혀 있을 때: 입력 전이면 '조건 입력하기'가 주 버튼, 넣는 중이면 이어서 넣기 */
      host.innerHTML = '<p class="cg-text">' + text + '</p>' + '<div class="cg-row"><button type="button" class="' + (miss.length === all ? 'cg-btn' : 'cg-btn cg-btn--ghost') + '" data-cond-open>' +
        (miss.length === all ? '내 조건 입력하고 맞는 공고 찾기' : '남은 조건 이어서 넣기') + '</button></div>';
      return;
    }
    host.innerHTML = '<p class="cg-text">' + text + '</p>' +
      '<button type="button" class="cg-btn" data-go-results="' + (ready ? 'eligible' : 'all') + '">' + (ready ? '맞는 공고 ' + c.ok + '건 보기 ↓' : '공고 보기 ↓') + '</button>';
  }

  /* 기본 조건 4가지를 처음 다 채운 순간, 사용자가 필터를 고른 적이 없으면 부합 공고부터 보여 준다 */
  var filterTouched = false;
  var wasComplete = false;
  function maybeFocusEligible() {
    var complete = basicsFilled();
    if (complete && !wasComplete && !filterTouched && state.filter === 'all' && counts().ok) state.filter = 'eligible';
    wasComplete = complete;
  }

  function emptyBox(emoji, title, copy, btn) {
    return '<div class="empty">' + (emoji ? '<div class="empty-emoji" aria-hidden="true">' + emoji + '</div>' : '') +
      '<p class="empty-title">' + title + '</p><p class="empty-copy">' + copy + '</p>' + (btn || '') + '</div>';
  }
  function emptyHTML() {
    if (state.filter === 'fav') {
      return emptyBox('🤍', '아직 담은 공고가 없어요', '카드의 <b>관심</b>을 눌러 두면 접수일과 발표일을 챙겨 드리고,<br>발표일이 겹치는지도 확인해 드려요.');
    }
    if (!visible().length && state.types.length) {
      return emptyBox('🏠', '고른 유형의 공고가 없어요', esc(state.types.map(typeLabel).join('·')) +
        (regionOnly() ? ' 공고가 관심 지역에 생기면' : ' 공고가 생기면') + ' 여기에 보여 드려요.',
        '<button type="button" class="empty-btn" data-type-clear>모든 유형 보기</button>');
    }
    if (!visible().length && regionOnly()) {
      return emptyBox('📍', '관심 지역에 올라온 공고가 없어요', esc(state.interestRegions.join('·')) + ' 공고가 생기면 여기에 보여 드려요.',
        '<button type="button" class="empty-btn" data-region-mode="first">다른 지역도 같이 보기</button>');
    }
    if (state.filter === 'unknown') return emptyBox('👍', '확인이 더 필요한 공고가 없어요', '모든 공고를 내 조건과 비교했어요.');
    if (state.filter === 'excluded') return emptyBox('🎉', '조건에 맞지 않는 공고가 없어요', '지금 조건으로 모든 공고를 비교했어요.');
    if (state.filter === 'all') return emptyBox('', '지금 접수 중이거나 예정된 공고가 없어요', '새 공고가 올라오면 여기에 보여 드려요.');
    return emptyBox('🔍', '지금 조건에 딱 맞는 공고가 없어요',
      filledCount() ? '조건을 더 넣거나, 관심 지역·공고 유형을 넓혀 보세요.<br>‘확인 필요’ 탭에 맞을 수도 있는 공고가 있어요.' : '내 조건을 입력하면 맞는 공고를 골라 드려요.',
      '<button type="button" class="empty-btn" data-edit-cond>' + (filledCount() ? '조건 바꾸기' : '조건 입력하기') + '</button>');
  }

  /* 다시 찾아올 이유: 관심·신청 완료 공고의 오늘·내일 일정과 지난 방문 뒤 새 공고를 목록 맨 위에 알려 준다. */
  function dueAlerts() {
    var out = [], today = startOfToday();
    evalCache.forEach(function (e) {
      var L = e.l, st = e.status, applied = isApplied(L.id);
      if (!applied && !isFav(L.id)) return;
      function add(when, rank) { out.push({ L: L, when: when, rank: rank }); }
      var wd = L.winnersDate ? diffDays(parseDate(L.winnersDate), today) : null;
      if (wd === 0) add('오늘 당첨자 발표', 0);
      else if (wd === 1 && applied) add('내일 당첨자 발표', 1.5);
      if (applied || L.gone) return;
      /* 내 접수일을 아는 아파트는 그날을, 모르면 공고 전체의 시작·마감일을 알린다. */
      var mine = stepsForMe(e);
      if (mine.length) {
        mine.forEach(function (s) {
          if (stepOn(L, s)) add('오늘 ' + s.name + ' 접수' + (s.end > todayISO() ? '' : ' 마감'), 0.1);
          else if (diffDays(parseDate(s.start), today) === 1) add('내일 ' + s.name + ' 접수', 1);
        });
        return;
      }
      if (e.ok && e.myStep) return;
      if (st.key === 'open' && st.days != null && st.days <= 1) add(st.days === 0 ? '오늘 마감' : '내일 마감', st.days + 0.1);
      else if (st.key === 'upcoming' && st.days <= 1) add('내일 접수 시작', 1.2);
    });
    return out.sort(function (a, b) { return a.rank - b.rank; });
  }
  function renderAlerts(nNew) {
    var host = $('#alertBanner');
    if (!host) return;
    var html = '';
    var items = dueAlerts();
    if (items.length) {
      html += '<div class="alert-band alert-band--due" role="status">' +
        '<span class="ab-ico" aria-hidden="true">⏰</span>' +
        '<div class="ab-body"><p class="ab-title">챙길 일정이 코앞이에요</p>' +
        items.slice(0, 4).map(function (it) {
          return '<button type="button" class="ab-item ab-link" data-open="' + esc(it.L.id) + '"><b>' + esc(it.when) + '</b> ' + esc(it.L.name) + '</button>';
        }).join('') +
        (items.length > 4 ? '<p class="ab-item ab-more">외 ' + (items.length - 4) + '건</p>' : '') +
        '</div></div>';
    } else if (state.favs.length) {
      html += '<div class="alert-band alert-band--cal">' +
        '<span class="ab-ico" aria-hidden="true">🔔</span>' +
        '<div class="ab-body"><p class="ab-title">관심 공고 ' + state.favs.length + '건, 접수 전날 알림 받기</p>' +
        '<p class="ab-item">캘린더에 넣으면 접수 전날 오전 9시에 휴대폰 알림이 와요.</p></div>' +
        '<button type="button" class="ab-btn" data-cal-favs>캘린더에 넣기</button></div>';
    }
    if (nNew && state.filter !== 'new') {
      html += '<div class="alert-band alert-band--new">' +
        '<span class="ab-ico" aria-hidden="true">✨</span>' +
        '<div class="ab-body"><p class="ab-title">지난번에 들어온 뒤 새 공고 ' + nNew + '건이 올라왔어요</p></div>' +
        '<button type="button" class="ab-btn" data-filter="new">보기</button></div>';
    }
    host.innerHTML = html;
  }

  function renderOverlap() {
    var cm = conflictMap();
    var keys = Object.keys(cm.groups).filter(function (k) { return cm.groups[k].length > 1; });
    var host = $('#overlapBanner');

    if (keys.length) {
      var rows = keys.sort().map(function (k) {
        var names = cm.groups[k].map(function (L) { return L.name; });
        return '<p class="overlap-item"><b>' + mdw(k) + '</b> ' + esc(names.join(' · ')) + '</p>';
      }).join('');
      host.innerHTML = '<div class="overlap" role="status">' +
        '<span class="overlap-ico">!</span>' +
        '<div class="overlap-body">' +
          '<p class="overlap-title">당첨자 발표일이 겹치는 공고가 있어요</p>' +
          '<div class="overlap-list">' + rows + '</div>' +
          '<p class="overlap-item">발표일이 같은 아파트는 한 사람이 두 곳 이상 신청하면 모두 무효가 될 수 있어요. 공고문의 중복 신청 제한을 확인해 주세요.</p>' +
        '</div></div>';
      return;
    }
    if (cm.dated >= 2 && state.filter === 'fav') {
      host.innerHTML = '<div class="overlap overlap-ok" role="status">' +
        '<span class="overlap-ico" aria-hidden="true">✓</span>' +
        '<div class="overlap-body">' +
          '<p class="overlap-title">발표일이 겹치는 공고가 없어요</p>' +
          '<p class="overlap-item">발표일이 달라도 먼저 발표된 곳에 당첨되면 뒤의 당첨이 취소될 수 있어요. 공고문의 제한을 확인해 주세요.</p>' +
        '</div></div>';
      return;
    }
    host.innerHTML = '';
  }

  function renderInterestBar() {
    var bar = $('#interestBar');
    if (!state.favs.length) { bar.hidden = true; return; }
    bar.hidden = false;
    var cm = conflictMap();
    var conflictCount = Object.keys(cm.groups).filter(function (k) { return cm.groups[k].length > 1; }).length;
    $('#ibCount').textContent = state.favs.length;
    $('#ibSub').textContent = conflictCount ? '발표일이 겹치는 날 ' + conflictCount + '일' : '발표일이 겹치는 공고가 없어요';
  }

  /* ───────────────────────── 드로어 ───────────────────────── */
  /* 해가 다르고 두 달 넘게 남은 날짜에는 연도를 붙인다: '2027년 7/31(토)' */
  function longDate(iso) {
    var d = parseDate(iso);
    if (!d) return '공고문 확인';
    return (iso.slice(0, 4) !== todayISO().slice(0, 4) && diffDays(d, startOfToday()) > 60 ? iso.slice(0, 4) + '년 ' : '') + mdw(iso);
  }
  function longRange(a, b) {
    if (!a && !b) return '공고문 확인';
    if (!a) return longDate(b) + '까지';
    if (!b) return longDate(a) + '부터';
    return a === b ? longDate(a) : longDate(a) + ' ~ ' + longDate(b);
  }
  /* '202701' → '2027년 1월' */
  function moveInText(v) {
    var m = /^(\d{4})-?(\d{2})$/.exec(String(v || '').trim());
    return m ? m[1] + '년 ' + Number(m[2]) + '월' : v || '공고문 확인';
  }
  function dayState(L, s) {
    if (stepPast(L, s)) return '끝났어요';
    if (stepOn(L, s)) return s.end === todayISO() ? '오늘' : '접수 중';
    return 'D-' + diffDays(parseDate(s.start), startOfToday());
  }
  function timelineHTML(e) {
    var L = e.l, st = e.status, steps = E.applySteps(L);
    var rows = [{ k: '모집공고', v: L.announceDate ? longDate(L.announceDate) : '공고문 확인', side: '' }];
    if (steps.length) {
      steps.forEach(function (s) {
        var side = dayState(L, s);
        var mine = e.ok && sameStep(s, e.myStep) || s.key === 'special' && e.special.eligible.length > 0;
        rows.push({ k: s.label, v: longRange(s.start, s.end), side: side, mine: mine,
          on: side === '오늘' || side === '접수 중', past: side === '끝났어요' });
      });
    } else {
      /* LH는 첫날 시작 시각과 마지막 날 마감 시각이 공고마다 다르다. */
      var open = !atApplyhome(L) && L.openTime || '', close = !atApplyhome(L) && L.closeTime || '', when = longRange(L.applyStart, L.applyEnd);
      if (L.applyStart && L.applyEnd && open && close) {
        when = L.applyStart === L.applyEnd ? when + ' ' + open + '~' + close : longDate(L.applyStart) + ' ' + open + ' ~ ' + longDate(L.applyEnd) + ' ' + close;
      }
      rows.push({ k: '접수', v: when, side: st.label, on: st.key === 'open', past: st.key === 'closed' });
    }
    var left = L.winnersDate ? diffDays(parseDate(L.winnersDate), startOfToday()) : null;
    rows.push({ k: '당첨자 발표', v: L.winnersDate ? longDate(L.winnersDate) : alwaysOpen(L) ? '따로 없어요' : '공고문 확인',
      side: left === null ? '' : left < 0 ? '발표했어요' : left === 0 ? '오늘' : 'D-' + left });
    if (L.contractStart || !isLh(L)) rows.push({ k: '계약', v: longRange(L.contractStart, L.contractEnd), side: '' });
    if (L.moveIn || !isLh(L)) rows.push({ k: '입주 예정', v: moveInText(L.moveIn), side: '' });
    var html = '<div class="d-timeline">' + rows.map(function (r) {
      return '<div class="d-tl-row' + (r.on ? ' is-today' : r.past ? ' is-past' : '') + '"><span class="d-tl-label">' + esc(r.k) + '</span>' +
        '<span class="d-tl-value">' + esc(r.v) + (r.mine ? ' <em class="d-tl-mine">내 접수일</em>' : '') + '</span>' +
        '<span class="d-tl-side">' + esc(r.side) + '</span></div>';
    }).join('') + '</div>';
    if (steps.length && st.key !== 'closed') {
      var local = E.localArea(L);
      html += '<p class="d-tl-note">' + (atApplyhome(L) ? '청약홈 접수 시간은 오전 9시~오후 5시 30분이에요.'
        : L.openTime && L.closeTime ? '단계마다 첫날 ' + esc(L.openTime) + '에 시작해 마지막 날 ' + esc(L.closeTime) + '에 끝나요.' : '접수 시간은 공고문에서 확인해 주세요.') +
        (steps.some(function (s) { return s.area; }) && local ? ' 해당지역은 ' + esc(local) + '에 사는 분이에요(거주 기간 조건이 있을 수 있어요).' : '') +
        (steps.some(function (s) { return s.key === 'rank2'; }) ? ' 1순위에 신청자가 많으면 2순위는 뽑지 않을 수 있어요.' : '') + '</p>';
    }
    return html;
  }

  function supplyHTML(L) {
    var rows = L.supply || [];
    var link = L.pricePage && L.pdfUrl ? ' <a href="' + esc(L.pdfUrl + '#page=' + L.pricePage) + '" target="_blank" rel="noopener">공고문 ' + L.pricePage + '쪽 ↗</a>' : '';
    var known = L.rent || L.priceMin != null || L.priceNote;
    var html = '<p class="fund-note"><b>' + esc(L.priceLabel || '금액') + '</b> ' + esc(known ? priceText(L) : '공고문에서 확인해 주세요.') + link +
      (L.rent ? '<br>전환하기 전 기본 금액이에요. 주택형·계층마다 달라서 가장 낮은 값과 높은 값을 적었어요.' : '') +
      (L.pricePage ? '<br>AI가 공고문에서 읽은 금액이라 신청 전에 한 번 확인해 주세요.' : '') + '</p>';
    if (!rows.length) return html;
    var several = rows.some(function (r) { return r.place !== rows[0].place; });
    return html + '<div class="d-table-wrap"><table class="d-table"><thead><tr><th>주택형</th><th>물량</th></tr></thead><tbody>' + rows.map(function (r) {
      var name = [several || !r.label ? r.place : '', r.label ? r.label + (/^[\d.]+[A-Za-z]*$/.test(r.label) ? '형' : '') : ''].filter(Boolean).join(' ');
      return '<tr><td>' + esc(name || '주택') + (r.area ? ' <small>전용 ' + esc(r.area) + '㎡</small>' : '') + '</td><td>' +
        num(r.count) + (r.recruits ? '호 · ' + num(r.recruits) + '명 모집' : '세대') + '</td></tr>';
    }).join('') + '</tbody></table></div>';
  }

  /* 청약홈 주택형 이름 '059.9958A'는 '59A'로 줄이고 전용면적을 따로 적는다. */
  function typeInfo(t) {
    var label = String(t.label || '').trim();
    var m = /^0*(\d{2,3})\.(\d+)\s*([A-Za-z0-9-]*)$/.exec(label);
    var area = m ? Number(m[1] + '.' + m[2]) : t.area || null;
    return { name: m ? Number(m[1]) + m[3] : label, full: label, area: area };
  }
  function typesHTML(e) {
    var L = e.l;
    if (isLh(L)) return supplyHTML(L);
    if (!L.types || !L.types.length) {
      return '<p class="fund-note">금액은 공고문이나 문의처에서 확인해 주세요.</p>';
    }
    var rental = L.category === 'rent';
    var infos = L.types.map(typeInfo);
    var split = L.types.some(function (t) { return Number.isInteger(t.general); });
    var units = !split && L.types.some(function (t) { return Number.isInteger(t.units); });
    /* 예치금 기준은 집 크기마다 달라서, 크기에 따라 필요한 금액이 다르면 주택형마다 적는다. */
    var rule = e.reviewUsable && ((L.eligibility || {}).checks || {}).deposit;
    var needs = rule && rule.kind === 'standard_table' && state.residence
      ? infos.map(function (x) { return x.area ? E.standardDeposit(state.residence, x.area) : null; }) : [];
    var varied = needs.some(function (n) { return n !== needs[0]; });
    var cell = function (n) { return Number.isInteger(n) ? (n ? num(n) : '–') : ''; };
    return '<div class="d-table-wrap"><table class="d-table"><thead><tr><th>주택형</th>' +
      (split ? '<th>일반</th><th>특별</th>' : units ? '<th>세대</th>' : '') +
      '<th>' + (rental ? '임대보증금' : '분양가(최고)') + '</th></tr></thead><tbody>' +
      L.types.map(function (t, i) {
        var x = infos[i];
        var same = infos.filter(function (y) { return y.name === x.name; }).length > 1;
        var per = !rental && t.price && t.supplyArea ? Math.round(t.price / (t.supplyArea / 3.3058)) : 0;
        var need = varied && needs[i];
        return '<tr><td>' + esc(same ? x.full : x.name) + (x.area ? ' <small>전용 ' + Math.floor(x.area * 100) / 100 + '㎡</small>' : '') +
          (need ? '<small class="d-need' + (state.deposit != null && state.deposit < need ? ' is-short' : '') + '">1순위 예치금 ' + num(need / 10000) + '만</small>' : '') + '</td>' +
          (split ? '<td>' + cell(t.general) + '</td><td>' + cell(t.special) + '</td>' : units ? '<td>' + cell(t.units) + '</td>' : '') +
          '<td>' + esc(t.price ? E.formatManwon(t.price) : '공고문 확인') + (per ? '<small>3.3㎡당 ' + num(per) + '만</small>' : '') + '</td></tr>';
      }).join('') + '</tbody></table></div>' +
      (rental ? '<p class="fund-note">월세는 청약홈 자료에 없어요. 공고문에서 확인해 주세요.</p>'
        : '<p class="fund-note">주택형마다 가장 비싼 층 기준이에요. 3.3㎡당 가격은 공급면적으로 계산했어요. 발코니 확장비·옵션은 따로예요.</p>');
  }

  function evidenceHTML(L) {
    if (L.eligibility && L.eligibility.state === 'auto') {
      var a = L.eligibility;
      return (a.summary ? '<p class="review-summary">' + esc(a.summary) + '</p>' : '') +
        '<p class="review-meta">AI가 공고문을 읽고 정리한 내용이에요' + (a.analyzedAt ? '(' + esc(mdw(String(a.analyzedAt).slice(0, 10))) + ')' : '') +
        '. 근거 문장이 공고문에 실제로 있는지 대조했지만 틀릴 수 있으니, 신청 전에 공고문을 한 번 열어 확인해 주세요.</p>';
    }
    if (L.eligibility && L.eligibility.state === 'reviewed') {
      var review = L.eligibility;
      return '<p class="review-meta">공고일 ' + esc(L.announceDate) + ' 기준 · 검토일 ' + esc(review.reviewedAt) + ' · 원본 대조 ' + esc(review.checkedAt) + '</p>' +
        '<p class="review-meta">소득·자산·나이·거주기간·신청 제한 등 전체 자격 검증을 완료했다는 뜻은 아닙니다.</p>';
    }
    var ev = L.evidence || {};
    var rows = [], seen = [];
    function add(k, v) {
      if (!v) return;
      var key = String(v).replace(/\s+/g, ' ').slice(0, 60);
      if (seen.indexOf(key) !== -1) return;
      seen.push(key);
      rows.push({ k: k, v: v });
    }
    add('주택 수', ev.housing);
    add('공고문 문구', ev.housing_alt);
    add('거주지', ev.residence);
    add('재당첨·전매', L.ruleNote);
    if (!rows.length) return '';
    return '<div class="d-quote">' + rows.map(function (r) {
      return '<p class="d-quote-row"><b>' + esc(r.k) + '</b> ' + esc(r.v) + '</p>';
    }).join('') + '</div>';
  }

  /* 소득·자산·재당첨처럼 입력받지 않는 조건은 공고문에 적힌 대로 목록으로 보여 준다. */
  function manualChecksHTML(e) {
    var checks = e.reviewUsable && (e.l.eligibility || {}).manualChecks || [];
    if (!checks.length) return e.reviewUsable ? '' : '<p class="fund-note">' + esc(e.warns[0]) + '</p>';
    /* 소득 기준 아래에는 우리 집이 평균의 몇 %인지 함께 적는다. 순위별로 나눠 적힌 공고는 마지막 소득 항목에 한 번만 적는다. */
    var mine = E.evaluateIncome(checks, e.l, state), at = -1;
    if (mine && mine.status !== 'none') checks.forEach(function (c, i) { if (E.evaluateIncome([c], e.l, state)) at = i; });
    return '<ul class="manual-checks">' + checks.map(function (c, i) {
      return '<li><b>' + esc(c.label) + '</b><span>' + esc(c.note) + '</span>' +
        (i !== at ? '' : mine.status === 'input' ? '<p class="ask-row">' + askBtnHTML('income') + '</p>'
          : '<p class="mc-mine mc-mine--' + mine.status + '">' + (mine.percent ? '우리 집은 ' : '') + esc(mine.text) + '</p>') + '</li>';
    }).join('') + '</ul>';
  }

  function askBtnHTML(k) {
    return '<button type="button" class="ask-inline" data-ask="' + esc(k) + '">' + esc(k === 'traits' ? '해당하는 것 고르기' : (E.asks[k] || '조건') + ' 넣기') + '</button>';
  }
  function conditionChecksHTML(e) {
    var labels = { pass: '맞아요', fail: '맞지 않아요', unknown: '공고문 확인 필요', not_applicable: '제한 없음' };
    return '<ul class="condition-checks">' + (e.checks || []).map(function (r) {
      var source = r.quote ? '<blockquote>' + esc(r.quote) + '</blockquote>' : '';
      if (r.page && r.sourceUrl) source += '<a href="' + esc(r.sourceUrl + '#page=' + r.page) + '" target="_blank" rel="noopener">공고문 ' + r.page + '쪽에서 확인 ↗</a>';
      var ask = r.status === 'unknown' && r.needsInput;
      return '<li class="condition-check condition-check--' + (ask ? 'ask' : r.secondOnly ? 'not_applicable' : r.status) + '"><div class="check-heading"><b>' + esc(r.label) + '</b><span>' + (ask ? '입력하면 확인돼요' : r.secondOnly ? '2순위' : labels[r.status]) + '</span></div><p>' + esc(r.text) + '</p>' +
        (ask ? '<p class="ask-row">' + (r.asks || [r.key]).map(askBtnHTML).join('') + '</p>' : '') + source + '</li>';
    }).join('') + rankHTML(e) + scoreHTML(e) + '</ul>';
  }
  /* 1순위에서 가점으로 뽑는 비율. 이 공고에 있는 집 크기만 적는다. */
  function shareText(rule) {
    if (!rule.known) return '1순위가 몰리면 일부는 가점이 높은 순서로, 나머지는 추첨으로 뽑아요. 비율은 공고문에서 확인해 주세요.';
    var scored = rule.shares.filter(function (s) { return s.percent; }), rest = rule.shares.length > scored.length;
    return (rule.zone ? rule.zone + '에서는 ' : '') + '1순위가 몰리면 ' + scored.map(function (s) {
      return (rule.shares.length > 1 ? s.size + '는 ' : '') + (rule.upTo ? '최대 ' : '') + s.percent + '%';
    }).join(', ') + '를 가점이 높은 순서로 뽑고 나머지는 추첨해요.' + (rest ? ' 85㎡가 넘는 집은 모두 추첨이에요.' : '');
  }
  function scoreHTML(e) {
    var rule = E.scoreRule(e.l);
    if (!rule) return '';
    var s = E.scoreOf(state), done = s.total != null;
    var second = isSecond(e), barred = s.owner && rule.ownerOut, lottery = second || rule.lottery || barred;
    var text = second ? '가점은 1순위에서만 써요. 지금은 2순위라서 추첨으로 뽑혀요.'
      : rule.lottery ? '전용 85㎡가 넘는 집만 있어서 1순위를 모두 추첨으로 뽑아요.'
      : barred ? '집이 있는 세대는 ' + rule.zone + '에서 가점제로 신청할 수 없어요. 추첨제로만 뽑혀요.'
      : (done ? scoreParts(s) + '이에요. ' : '') + shareText(rule) + (s.owner && !rule.known ? ' 규제지역이면 집이 있는 세대는 가점제로 신청할 수 없어요.' : '');
    return '<li class="condition-check condition-check--' + (done || lottery ? 'not_applicable' : 'ask') + '"><div class="check-heading"><b>내 청약 가점' + termBtn('가점제·추첨제') + '</b>' +
      '<span>' + (second ? '2순위는 추첨' : lottery ? '추첨제만' : done ? s.total + '점 / 84점' : '입력하면 계산돼요') + '</span></div><p>' + esc(text) + '</p>' +
      (done || lottery ? '' : '<p class="ask-row"><button type="button" class="ask-inline" data-ask="score">가점 계산하기</button></p>') + '</li>';
  }

  /* 1순위 가입 기간은 자격 '미달'과 달라 조건 목록 끝에 따로 적는다. */
  function rankHTML(e) {
    var k = e.rank;
    if (!k) return '';
    var label = { first: '기간 충족', second: '2순위', unknown: '가입일 확인', input: '입력하면 확인돼요' }[k.status];
    var tone = { first: 'pass', second: 'not_applicable', unknown: 'unknown', input: 'ask' }[k.status];
    var url = (e.l.eligibility || {}).sourceUrl;
    return '<li class="condition-check condition-check--' + tone + '"><div class="check-heading"><b>' + (k.other ? '1순위 조건' : '1순위 통장 가입 기간') + termBtn('1순위·2순위') + '</b><span>' + label + '</span></div><p>' + esc(k.text) + '</p>' +
      (k.status === 'input' ? '<p class="ask-row"><button type="button" class="ask-inline" data-ask="' + (state.deposit == null ? 'deposit' : 'account') + '">통장 정보 넣기</button></p>' : '') +
      (k.quote ? '<blockquote>' + esc(k.quote) + '</blockquote>' : '') +
      (k.page && url ? '<a href="' + esc(url + '#page=' + k.page) + '" target="_blank" rel="noopener">공고문 ' + k.page + '쪽에서 확인 ↗</a>' : '') + '</li>';
  }

  function specialHTML(e) {
    var sp = e.special;
    var labels = { pass: '지원 가능해 보여요', fail: '해당 안 됨', unknown: '확인 필요' };
    var intro = '<p class="sp-intro">특별공급' + termBtn('특별공급') + '은 신혼부부·다자녀처럼 정해진 사람만 따로 신청하는 물량이에요. ' +
      '아래는 내 조건으로 본 결과예요. 자산 기준은 공고문에 적힌 대로 보여 드려요.</p>';
    if (!sp.offered.length) {
      var msg = sp.absent.length && !sp.unknown.length ? '이 공고에는 특별공급이 없어요.'
        : '이 공고의 특별공급 정보를 아직 확인하지 못했어요. 공고문에서 특별공급 유형을 확인해 주세요.';
      if (e.l.category && e.l.category !== 'apt' && !e.l.specialUnits && !sp.absent.length) msg = '이 공고 유형은 보통 특별공급 없이 한 번에 모집해요. 자세한 건 공고문을 확인해 주세요.';
      return '<section class="d-sec"><h3 class="d-sec-title">특별공급</h3><p class="sp-none">' + esc(msg) + '</p></section>';
    }
    /* 신청할 수 있는 유형, 더 넣으면 확인되는 유형, 해당하지 않는 유형 순서로 보여 준다. */
    var turn = { pass: 0, unknown: 1, fail: 2 };
    var offered = sp.offered.slice().sort(function (a, b) { return turn[a.status] - turn[b.status]; });
    var asks = [];
    var items = offered.map(function (o) {
      var rows = o.rows.map(function (r) {
        if (o.status === 'unknown' && r.status === 'unknown' && r.ask && asks.indexOf(r.ask) === -1) asks.push(r.ask);
        if (o.status !== 'fail' && o.askIncome && asks.indexOf('income') === -1) asks.push('income');
        return '<li class="sp-row sp-row--' + r.status + '"><b>' + esc(r.label) + '</b> ' + esc(r.text) + '</li>';
      }).join('');
      var reqs = o.requirements.map(function (q) {
        var link = q.page && o.sourceUrl ? ' <a href="' + esc(o.sourceUrl + '#page=' + q.page) + '" target="_blank" rel="noopener">' + q.page + '쪽 ↗</a>' : '';
        return '<li><b>' + esc(q.label) + '</b> ' + esc(q.note) + link + '</li>';
      }).join('');
      var source = o.page && o.sourceUrl ? '<a class="sp-src" href="' + esc(o.sourceUrl + '#page=' + o.page) + '" target="_blank" rel="noopener">공고문 ' + o.page + '쪽에서 확인 ↗</a>' : '';
      return '<li class="condition-check condition-check--' + o.status + '">' +
        '<div class="check-heading"><b>' + esc(o.label) + termBtn(o.label) + (o.units ? ' <small class="sp-units">' + num(o.units) + '세대</small>' : '') + '</b>' +
        '<span>' + labels[o.status] + '</span></div>' +
        '<ul class="sp-rows">' + rows + '</ul>' +
        (reqs ? '<p class="sp-req-title">공고문 요건</p><ul class="sp-reqs">' + reqs + '</ul>'
          : '<p class="sp-req-none">소득·자산 기준은 공고문에서 확인해 주세요.</p>') +
        source + '</li>';
    }).join('');
    var extra = '';
    if (sp.absent.length) extra += '<p class="sp-none">이 공고에 없는 유형: ' + esc(sp.absent.join('·')) + '</p>';
    var L = e.l, when = '';
    if (L.specialStart) {
      when = '<p class="sp-when' + (specialOver(L) ? ' is-over' : '') + '">특별공급 접수일 <b>' + esc(longRange(L.specialStart, L.specialEnd)) + '</b>' +
        (specialOver(L) ? ' · 이미 끝났어요' : '') + '</p>';
    }
    if (asks.length && !specialOver(L)) when += '<p class="ask-row">' + asks.map(askBtnHTML).join('') + '</p>';
    return '<section class="d-sec">' +
      '<h3 class="d-sec-title">특별공급</h3>' + intro + when +
      '<ul class="condition-checks">' + items + '</ul>' + extra +
      '<p class="sp-none">특별공급은 원칙적으로 한 세대가 평생 한 번만 당첨될 수 있어요. 최종 자격은 공고문과 청약홈에서 확인하세요.</p>' +
    '</section>';
  }

  /* 맨 위 결론 상자: 신청할 수 있는지와 그 이유 */
  function drawerVerdictHTML(e) {
    var L = e.l, closed = e.status.key === 'closed';
    if (closed || L.gone) {
      return '<div class="drawer-verdict idle"><p class="dv-title">' + (closed ? '접수가 끝난 공고예요' : '지금 목록에 없는 공고예요') + '</p>' +
        '<p class="dv-line">' + (closed ? (L.winnersDate ? '당첨자 발표는 ' + esc(longDate(L.winnersDate)) + '이에요.' : '당첨자 발표일은 공고문에서 확인해 주세요.')
          : '취소되거나 내용이 바뀌었을 수 있어요. 공고 원문에서 확인해 주세요.') + '</p></div>';
    }
    var tone = 'review', title, lines = [], asks = '';
    if (e.unknown && !filledCount()) {
      tone = 'idle'; title = '내 조건을 넣으면 신청할 수 있는지 비교해 드려요';
      asks = '<p class="ask-row"><button type="button" class="ask-inline" data-ask="housing">조건 입력하기</button></p>';
    } else if (e.unknown && e.asks.length) {
      tone = 'ask'; title = '조건을 더 넣으면 바로 확인돼요';
      lines = e.checks.filter(function (r) { return r.status === 'unknown'; }).map(function (r) { return r.label + ': ' + needText(r); });
      asks = '<p class="ask-row">' + e.asks.map(askBtnHTML).join('') + '</p>';
    } else if (e.unknown) {
      title = '공고문에서 더 확인해야 해요';
      lines = e.checks.filter(function (r) { return r.status === 'unknown'; }).map(function (r) { return '! ' + r.label + ': ' + r.text; });
      if (!e.reviewUsable) lines = [e.warns[0]];
    } else if (e.ok) {
      tone = 'ok'; title = isSecond(e) ? '✓ 2순위로 신청할 수 있어요' : '✓ 입력한 조건에 맞아요';
      lines = e.checks.filter(function (r) { return r.status === 'pass'; }).map(function (r) { return (r.secondOnly ? 'i ' : '✓ ') + r.label + ': ' + r.text; });
      if (isSecond(e)) {
        lines.unshift('i 1순위 신청자가 많으면 2순위는 뽑지 않을 수 있어요.');
        if (!e.rank.other) lines.unshift('i 통장: ' + e.rank.text);
      }
      if (!lines.length) lines = ['주택 수·거주지·청약통장·세대주 제한이 없는 공고예요.'];
      if (((L.eligibility || {}).manualChecks || []).some(function (c) { return /소득|자산|자동차/.test(c.label + c.note); })) {
        var k = e.income ? e.income.status : '';
        if (k === 'info') lines.push('i 소득: ' + e.income.text);
        lines.push('i ' + (k && k !== 'input' ? '자산' : '소득·자산') + ' 기준은 아래 ‘추가로 확인할 것’에서 봐 주세요.');
      }
    } else {
      tone = 'no'; title = '✕ 맞지 않는 조건이 ' + e.fails.length + '가지 있어요';
      lines = e.fails.map(function (f) { return '✕ ' + f.text; });
    }
    var note = stepNote(e), hint = note ? localHint(e) : '';
    return '<div class="drawer-verdict ' + tone + '"><p class="dv-title">' + esc(title) + '</p>' +
      lines.slice(0, 7).map(function (t) { return '<p class="dv-line">' + esc(t) + '</p>'; }).join('') + asks +
      (e.fails.length && canSpecial(e) ? '<p class="dv-line dv-special">✓ 특별공급(' + esc(specialNames(e)) + ')은 지원할 수 있어 보여요.</p>' : '') +
      '</div>' + (note ? '<p class="step-note step-note--' + note.t + '">' + esc(note.text) + (hint ? '<small>' + esc(hint) + '</small>' : '') + '</p>' : '');
  }

  function telHTML(tel) {
    var digits = String(tel || '').replace(/\D/g, '');
    if (digits.length < 8 || digits.length > 12) return esc(tel || '공고문 확인');
    var text = digits.length === 8 ? digits.slice(0, 4) + '-' + digits.slice(4)
      : digits.replace(/^(02|0\d{2})(\d{3,4})(\d{4})$/, '$1-$2-$3');
    return '<a href="tel:' + digits + '">' + esc(text) + '</a>';
  }

  function drawerHTML(e) {
    var L = e.l, st = e.status;
    var fav = isFav(L.id);
    var cta = applyMeta(e);
    var rule = e.reviewUsable && ((L.eligibility || {}).checks || {}).deposit;

    var depositCell = rule && rule.kind === 'standard_table'
      ? (state.residence && depositLabel(e) !== '지역별 기준' ? esc(depositLabel(e)) + ' 원 이상 <small>(' + esc(state.residence) + ' 거주 · 가장 작은 주택형 기준)</small>' : '사는 지역과 집 크기에 따라 달라요. 거주지를 고르면 계산해 드려요.')
      : accountOnly(e) ? '청약통장에 가입만 되어 있으면 돼요'
      : L.requiredDeposit == null ? '공고문 확인' : L.requiredDeposit > 0 ? num(L.requiredDeposit) + '만 원 이상' : '필요 없어요';
    /* 거주 요건: '서울·경기·인천'처럼 이미 지역 이름이 적혀 있으면 되풀이하지 않는다. */
    var residence = L.eligibleRegions && L.eligibleRegions.length && L.residenceRequirement === L.eligibleRegions.join('·')
      ? regionLabel(L.eligibleRegions) : L.residenceRequirement || '공고문 확인';
    if (L.priorityRegions && L.priorityRegions.length) residence += ' (우선 ' + regionLabel(L.priorityRegions) + ')';
    if (residence === '거주지 무관' || residence === '전국') residence = '전국 어디에 살아도 돼요';

    var links = [];
    function link(url, text) { if (url) links.push('<a class="d-link" href="' + esc(url) + '" target="_blank" rel="noopener">' + esc(text) + ' ↗</a>'); }
    link(L.pdfUrl, '입주자모집공고문 PDF');
    if (L.detailUrl) link(L.detailUrl, siteName(L) + ' 공고 상세');
    else link(isLh(L) ? 'https://apply.lh.or.kr/lhapply/apply/wt/wrtanc/selectWrtancList.do?mi=1026' : 'https://www.applyhome.co.kr/ai/aia/selectAPTLttotPblancListView.do', siteName(L) + '에서 공고 검색');
    /* 청약홈 공고와 같은 LH 공고가 있으면 LH 쪽 공고 페이지도 함께 건다. */
    link(L.lhUrl, 'LH 청약플러스 공고');

    function section(title, html) { return html ? '<section class="d-sec"><h3 class="d-sec-title">' + title + '</h3>' + html + '</section>' : ''; }
    function info(k, html) { return html ? '<div class="d-dl-row"><dt>' + k + '</dt><dd>' + html + '</dd></div>' : ''; }

    return '' +
      '<div class="drawer-head">' +
        '<div class="drawer-head-top">' +
          '<div class="card-chips">' +
            (isApplied(L.id) ? '<span class="chip chip-done">✓ 신청 완료</span>' : '') +
            '<span class="chip chip-region">' + esc(regionText(L)) + '</span>' +
            typeChipHTML(L) +
            '<span class="' + ddayClass(st) + '">' + esc(st.label) + '</span>' +
          '</div>' +
          '<div class="drawer-tools">' +
            (L.gone ? '' : '<button type="button" class="drawer-share" data-share="' + esc(L.id) + '">공유</button>') +
            '<button type="button" class="drawer-close" id="drawerClose" aria-label="닫기">✕</button>' +
          '</div>' +
        '</div>' +
        '<h2 class="drawer-title" id="drawerTitle">' + esc(L.name) + '</h2>' +
        '<p class="drawer-loc">' + esc(placeText(L)) + ' · ' + esc(unitsText(L)) + '</p>' +
        drawerVerdictHTML(e) +
      '</div>' +
      '<div class="drawer-body-inner">' +
        applyBoxHTML(e) +
        section('일정', timelineHTML(e)) +
        section(isLh(L) ? '금액과 물량' : L.category === 'rent' ? '보증금과 물량' : '분양가와 물량', typesHTML(e)) +
        (L.gone ? '' :
          section('내 조건과 비교', conditionChecksHTML(e)) +
          specialHTML(e) +
          section('추가로 확인할 것', manualChecksHTML(e)) +
          lhSummaryHTML(L) +
          section('공고문 요약', evidenceHTML(L))) +
        section('공고 정보', '<dl class="d-dl">' +
          (L.gone ? '' :
            info('주택 수', esc({ '무관': '주택이 있어도 돼요', '무주택 전용': '무주택만', '1주택 가능': '1주택까지' }[L.housingRequirement] || L.housingRequirement || '공고문 확인')) +
            info('사는 곳', esc(residence)) +
            info('청약통장', depositCell) +
            info('세대주', L.householderOnly === true ? '세대주만' : L.householderOnly === false ? '세대원도 돼요' : '공고문 확인')) +
          info('규제', zoneHTML(L)) +
          info('위치', esc(L.address || L.district || '') + (L.address ? mapLink(L.address) : '')) +
          info('시행·시공', esc(L.builder || '')) +
          info('문의처', L.tel ? telHTML(L.tel) : !isLh(L) ? '' : L.applyTel && !/^1600-?1004/.test(L.applyTel) ? telHTML(L.applyTel) : 'LH 콜센터 ' + telHTML('16001004')) +
        '</dl>') +
        '<section class="d-sec">' +
          '<h3 class="d-sec-title">원문 보기</h3>' +
          '<div class="d-links">' + links.join('') + '</div>' +
          '<p class="d-source">출처 · ' + (isLh(L) ? 'LH 청약플러스(apply.lh.or.kr) · ' + esc(L.source)
            : '청약홈(applyhome.co.kr) ' + esc(L.source) + (L.lhUrl ? ' · LH 청약플러스에도 올라온 공고예요' : '')) +
            '<br>입력 조건 비교는 참고용이에요. 최종 자격과 일정은 공고문 원문으로 확인하세요.</p>' +
        '</section>' +
      '</div>' +
      '<div class="drawer-actions">' +
        '<button type="button" class="btn-secondary" id="drawerFav" aria-pressed="' + fav + '">' +
          (fav ? '관심 담김 ✓' : '관심 담기') + '</button>' +
        (st.key === 'closed' && !(L.winnersDate && L.winnersDate >= todayISO()) ? '' : '<button type="button" class="btn-secondary" id="drawerCal" aria-label="캘린더 일정 추가">캘린더</button>') +
        (cta.kind === 'apply'
          ? '<button type="button" class="btn-primary" data-ah-login="' + esc(L.id) + '">청약홈 로그인 →</button>'
          : '<a class="btn-primary" href="' + esc(cta.url) + '" target="_blank" rel="noopener">' + esc(cta.short) + '</a>') +
      '</div>';
  }

  function evalOf(id) {
    for (var i = 0; i < evalCache.length; i++) if (evalCache[i].l.id === id) return evalCache[i];
    return null;
  }

  /* ── 뒤로 가기·공유 링크 ──
     상세를 열면 주소 끝에 #공고번호를 붙이고 방문 기록을 하나 넣는다. 그래서 휴대폰의 뒤로 가기는 사이트를 나가지 않고
     상세만 닫고, 그 주소를 받은 사람은 같은 공고를 바로 볼 수 있다. */
  var drawerPushed = false;
  function canRoute() { return typeof history !== 'undefined' && !!history.pushState && typeof location !== 'undefined'; }
  function hashId() {
    if (typeof location === 'undefined' || !location.hash) return '';
    try { return decodeURIComponent(location.hash.slice(1)); } catch (e) { return ''; }
  }
  /* 상세가 열려 있는 동안 뒤 화면은 눌리거나 초점이 가지 않게 한다. */
  function setBackground(off) {
    ['.topbar', '#miniBar', 'main', '#interestBar'].forEach(function (sel) { var el = $(sel); if (el) el.inert = off; });
  }

  function openDrawer(id, opts) {
    var e = evalOf(id);
    if (!e) return;
    var d = $('#drawer');
    var wasOpen = !d.hidden;
    if (!wasOpen) lastFocus = document.activeElement;
    d.innerHTML = drawerHTML(e);
    d.setAttribute('data-id', id);
    d.scrollTop = 0;
    d.hidden = false;
    $('#backdrop').hidden = false;
    document.body.style.overflow = 'hidden';
    setBackground(true);
    if (canRoute() && !(opts && opts.routed)) {
      var url = '#' + encodeURIComponent(id);
      if (wasOpen) history.replaceState({ drawer: id }, '', url);
      else { history.pushState({ drawer: id }, '', url); drawerPushed = true; }
    }
    var close = $('#drawerClose');
    if (close) close.focus();
  }

  function closeDrawer(opts) {
    var d = $('#drawer');
    if (d.hidden) return;
    d.hidden = true;
    d.innerHTML = '';
    d.removeAttribute('data-id');
    $('#backdrop').hidden = true;
    document.body.style.overflow = '';
    setBackground(false);
    if (canRoute() && !(opts && opts.routed)) {
      if (drawerPushed) history.back();
      else history.replaceState(null, '', location.pathname + location.search);
    }
    drawerPushed = false;
    if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
  }

  /* 뒤로·앞으로 가기로 주소가 바뀌었을 때 화면을 맞춘다. */
  function onRoute() {
    var id = hashId();
    if (id && evalOf(id)) openDrawer(id, { routed: true });
    else closeDrawer({ routed: true });
  }

  /* 상세를 다시 그린다(관심·신청 완료 표시를 바꿨을 때). 보던 위치는 그대로 둔다. */
  function redrawDrawer(id) {
    var d = $('#drawer'), e = evalOf(id);
    if (!e || d.getAttribute('data-id') !== id) return;
    var scroll = d.scrollTop;
    d.innerHTML = drawerHTML(e);
    d.scrollTop = scroll;
  }

  function shareListing(id) {
    var L = byId(id);
    if (!L || typeof location === 'undefined') return;
    var url = location.origin + location.pathname + '#' + encodeURIComponent(id);
    if (typeof navigator !== 'undefined' && navigator.share) {
      navigator.share({ title: L.name, text: '[' + regionText(L) + '] ' + L.name + ' · ' + statusOf(L).label, url: url }).catch(function () { /* 공유를 그만둔 경우 */ });
      return;
    }
    copyText(url, '이 공고의 링크를 복사했어요');
  }

  /* ───────────────────────── 청약홈 이어서 신청 ───────────────────────── */
  function savePending() {
    try {
      if (pendingApply) localStorage.setItem(PENDING_KEY, JSON.stringify(pendingApply));
      else localStorage.removeItem(PENDING_KEY);
    } catch (e) { /* 저장 실패는 무시 */ }
  }
  function loadPending() {
    try {
      var p = JSON.parse(localStorage.getItem(PENDING_KEY) || 'null');
      if (p && p.id && Date.now() - p.at < PENDING_TTL && byId(p.id)) return p;
    } catch (e) { /* 무시 */ }
    return null;
  }

  /* 청약홈 창을 연다. 같은 이름의 창이 있으면 재사용한다.
     opener를 끊으면 로그인 뒤 같은 창을 신청 화면으로 보낼 수 없어서(브라우저가 막음) 그대로 둔다. */
  function openApplyhome(url) {
    var w = null;
    try { w = window.open(url, AH_WIN); } catch (e) { w = null; }
    if (w) {
      ahWindow = w;
      try { w.focus(); } catch (e) { /* 무시 */ }
    }
    return w;
  }

  function markStep2() {
    var box = $('#applySteps');
    if (box && box.classList) box.classList.add('is-step2');
  }

  /* ── 로그인 완료 감지 ──
     청약홈 로그인은 화면 안에서 서버 확인(AJAX)을 마친 뒤에야 첫 화면으로 넘어가므로,
     로그인 화면이 다른 화면으로 바뀐 순간 이미 로그인된 상태다. 그래서 오래 기다리지 않고 곧바로 옮긴다.
     로그인 화면 판별: 인증서 프레임 이름(dscert)은 다른 사이트 창이어도 이름으로 있는지만 알 수 있다
     (없으면 읽다가 오류). 그 방법이 안 되는 브라우저는 프레임 수(window.length)로 본다.
     로그인 화면이 잠깐 새로 고쳐지는 순간에 잘못 옮겼다면, 옮긴 화면이 다시 로그인 화면으로 바뀌므로
     옮긴 뒤 LOGIN_RECHECK_MS 동안만 더 지켜보다가 로그인이 끝나면 한 번 더 옮긴다(최대 LOGIN_MAX_MOVES번).
     그 뒤에는 신청을 진행하는 화면을 건드리지 않도록 지켜보기를 멈춘다. */
  var LOGIN_POLL_MS = 250;
  var LOGIN_SETTLE_MS = 250;
  var LOGIN_MAX_MOVES = 3;
  var LOGIN_RECHECK_MS = 15000;
  var loginWatch = null;

  function stopLoginWatch() {
    if (loginWatch && loginWatch.timer) clearInterval(loginWatch.timer);
    loginWatch = null;
  }

  function frameCount(w) {
    try { return w.closed ? -1 : w.length; } catch (e) { return null; }
  }

  /* true: 로그인 화면, false: 다른 화면, null: 아직 알 수 없음(빈 창 등) */
  function onLoginScreen(w) {
    var n = frameCount(w);
    if (n === -1 || n === null) return n === -1 ? -1 : null;
    try { if (w.dscert) return true; } catch (e) { /* 이름 있는 프레임이 없음 */ }
    return n > 0;
  }

  function loginTick(now) {
    var lw = loginWatch;
    if (!lw) return;
    now = now || Date.now();
    var w = lw.win;
    var on = w ? onLoginScreen(w) : -1;
    if (on === -1 || now - lw.started > PENDING_TTL) { stopLoginWatch(); return; }
    if (on === null) return;
    if (lw.movedAt && !lw.sawLogin && !on && now - lw.movedAt > LOGIN_RECHECK_MS) { stopLoginWatch(); return; }
    if (on) { lw.sawLogin = true; lw.offSince = 0; return; }
    if (!lw.sawLogin) return;
    if (!lw.offSince) { lw.offSince = now; return; }
    if (now - lw.offSince >= LOGIN_SETTLE_MS) {
      lw.sawLogin = false;
      lw.offSince = 0;
      lw.moves++;
      lw.movedAt = now;
      continueApply(lw.id, { auto: true, keepWatch: lw.moves < LOGIN_MAX_MOVES });
    }
  }

  function startLoginWatch(id, w) {
    stopLoginWatch();
    if (!w) return;
    loginWatch = { id: id, win: w, started: Date.now(), sawLogin: false, offSince: 0, moves: 0, movedAt: 0, timer: null };
    loginWatch.timer = setInterval(function () { loginTick(); }, LOGIN_POLL_MS);
  }

  function startApply(id) {
    var L = byId(id);
    if (!L) return;
    pendingApply = { id: id, at: Date.now() };
    savePending();
    if (!isApplied(id)) setVisit({ id: id, at: Date.now(), asked: 0 });
    var w = openApplyhome(AH_LOGIN);
    if ($('#drawer').getAttribute('data-id') !== id) openDrawer(id);
    markStep2();
    startLoginWatch(id, w);
    toast(w ? '청약홈에서 로그인하면 바로 신청 화면으로 옮겨 드려요' : '팝업이 막혔어요. 브라우저에서 팝업을 허용해 주세요');
  }

  function continueApply(id, opts) {
    var auto = opts && opts.auto;
    var L = byId(id);
    var route = L && applyRoute(L);
    if (!route) return;
    var url = L.applyUrl || route.url;
    var w = null;
    if (ahWindow && !ahWindow.closed) {
      try {
        ahWindow.location.href = url;
        w = ahWindow;
        if (!auto) ahWindow.focus();
      } catch (e) { w = null; }
    }
    if (!w && !auto) w = openApplyhome(url);
    if (!w) return;
    if (!(opts && opts.keepWatch)) stopLoginWatch();
    pendingApply = null;
    savePending();
    var box = $('#applySteps');
    if (box && box.classList) { box.classList.remove('is-step2'); box.classList.add('is-done'); }
    toast(auto
      ? '로그인을 확인했어요. 청약홈 창에서 ' + L.name + '을(를) 골라 주세요'
      : '청약홈 신청 화면에서 ' + L.name + '을(를) 고르세요');
  }

  function setVisit(v) {
    applyVisit = v;
    try {
      if (v) localStorage.setItem(VISIT_KEY, JSON.stringify(v));
      else localStorage.removeItem(VISIT_KEY);
    } catch (e) { /* 저장 실패는 무시 */ }
  }
  function loadVisit() {
    try {
      var v = JSON.parse(localStorage.getItem(VISIT_KEY) || 'null');
      if (v && v.id && Date.now() - v.at < VISIT_TTL && byId(v.id) && !isApplied(v.id)) return v;
    } catch (e) { /* 무시 */ }
    return null;
  }

  /* 청약홈에 다녀온 뒤 묻는다. '아직이에요'를 누르면 다음에 돌아올 때 다시 묻고, 세 번까지만 묻는다. */
  function maybeAskApplied() {
    var v = applyVisit;
    if (!v) return;
    if (isApplied(v.id) || !byId(v.id) || Date.now() - v.at > VISIT_TTL || (v.asked || 0) >= 3) { setVisit(null); return; }
    if (Date.now() - v.at < VISIT_MIN_MS) return;
    var L = byId(v.id);
    var el = $('#appliedAsk');
    if (!el) {
      el = document.createElement('div');
      el.id = 'appliedAsk';
      el.className = 'applied-ask';
      el.setAttribute('role', 'dialog');
      el.setAttribute('aria-label', '신청 완료 확인');
      document.body.appendChild(el);
    }
    el.innerHTML = '<p class="aa-title">' + esc(L.name) + ' 신청, 마치셨나요?</p>' +
      '<p class="aa-text">청약홈에서 신청을 끝냈다면 신청 완료로 표시해 둘게요.</p>' +
      '<div class="aa-btns">' +
        '<button type="button" class="aa-btn aa-btn--later" data-ask-later>아직이에요</button>' +
        '<button type="button" class="aa-btn aa-btn--yes" data-ask-yes="' + esc(L.id) + '">네, 신청했어요</button>' +
      '</div>';
    el.hidden = false;
  }
  function hideAsk() {
    var el = $('#appliedAsk');
    if (el) el.hidden = true;
  }

  function setApplied(id, on) {
    if (on) state.applied[id] = todayISO();
    else delete state.applied[id];
    if (on && applyVisit && applyVisit.id === id) { setVisit(null); hideAsk(); }
    save();
    keepSnapshots();
    renderResults();
    redrawDrawer(id);
    var L = byId(id);
    toast(on ? (L ? L.name + ' 신청 완료로 표시했어요' : '신청 완료로 표시했어요') : '신청 완료 표시를 지웠어요');
  }

  /* 청약홈 탭에서 돌아왔을 때: 감지가 늦었으면 바로 한 번 더 확인하고, 아직이면 2단계를 다시 보여 준다. */
  function onReturnToApp() {
    maybeAskApplied();
    if (!pendingApply) return;
    if (loginWatch) loginTick();
    if (!pendingApply) return;
    if ($('#drawer').getAttribute('data-id') !== pendingApply.id) openDrawer(pendingApply.id);
    markStep2();
    var box = $('#applySteps');
    if (box && box.scrollIntoView) box.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  function copyText(text, message) {
    var done = function () { toast(message || '공고명을 복사했어요'); };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () { toast(text); });
        return;
      }
    } catch (e) { /* 아래로 */ }
    toast(text);
  }

  /* ── 담아 둔 공고 보관 ──
     접수가 끝난 공고는 다음 갱신 때 목록에서 빠진다. 관심·신청 완료로 표시한 공고는 발표일과 계약일을 챙길 수 있도록
     필요한 정보만 이 기기에 남겨 두고, 발표(없으면 마감)하고 30일이 지나면 지운다. */
  var KEPT_KEY = 'cheongyakddak:kept';
  var KEPT_DAYS = 30;
  var KEPT_FIELDS = ['id', 'origin', 'category', 'houseSecd', 'houseManageNo', 'name', 'region', 'regions', 'district', 'address', 'supplyType',
    'applySite', 'applyWay', 'applyStart', 'applyEnd', 'specialStart', 'specialEnd', 'steps', 'openTime', 'closeTime', 'announceDate', 'winnersDate', 'contractStart', 'contractEnd', 'moveIn',
    'units', 'recruits', 'types', 'supply', 'priceLabel', 'priceMin', 'priceMax', 'priceNote', 'rent', 'pricePage', 'builder', 'tel', 'detailUrl', 'pdfUrl', 'lhUrl', 'source'];
  function keptOver(L) {
    var last = parseDate(L.winnersDate) || parseDate(L.applyEnd);
    return !last || diffDays(startOfToday(), last) > KEPT_DAYS;
  }
  function keepSnapshots() {
    var out = {};
    LISTINGS.forEach(function (L) {
      if (!isFav(L.id) && !isApplied(L.id)) return;
      var copy = {};
      KEPT_FIELDS.forEach(function (k) { if (L[k] != null) copy[k] = L[k]; });
      out[L.id] = copy;
    });
    try { localStorage.setItem(KEPT_KEY, JSON.stringify(out)); } catch (e) { /* 저장 실패는 무시 */ }
  }
  /* 담아 두었는데 이번 목록에 없는 공고를 보관해 둔 정보로 되살린다. */
  function restoreKept() {
    var stored = null;
    try { stored = JSON.parse(localStorage.getItem(KEPT_KEY) || 'null'); } catch (e) { stored = null; }
    if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
      Object.keys(stored).slice(0, 100).forEach(function (id) {
        var L = stored[id];
        if (byId(id) || !(isFav(id) || isApplied(id)) || !L || L.id !== id || typeof L.name !== 'string' || keptOver(L)) return;
        L.gone = true;
        LISTINGS.push(L);
      });
    }
    state.favs = state.favs.filter(function (id) { return !!byId(id); });
    Object.keys(state.applied).forEach(function (id) { if (!byId(id)) delete state.applied[id]; });
    keepSnapshots();
  }

  /* ───────────────────────── 관심 ───────────────────────── */
  function toggleFav(id) {
    var i = state.favs.indexOf(id);
    if (i === -1) state.favs.push(id);
    else state.favs.splice(i, 1);
    save();
    keepSnapshots();
    renderResults();
    return state.favs.indexOf(id) !== -1;
  }

  /* ───────────────────────── 캘린더 ───────────────────────── */
  /* 아파트는 내가 신청할 수 있는 날만 넣는다. 내 접수일을 모르면 모든 단계를 넣는다. */
  function calendarSteps(L) {
    var e = evalOf(L.id);
    if (!e || !e.ok && !canSpecial(e)) return null;
    var mine = openSteps(L).filter(function (s) {
      return s.key === 'special' ? canSpecial(e) : e.ok && (!e.myStep || sameStep(s, e.myStep));
    });
    return mine.length ? mine : null;
  }
  function exportCalendar(list, filename) {
    var today = todayISO();
    var withDates = list.filter(function (L) { return [L.applyStart, L.applyEnd, L.winnersDate].some(function (d) { return d && d >= today; }); });
    if (!withDates.length) { toast('캘린더에 넣을 앞으로의 일정이 없어요'); return; }
    var ics = E.buildICS(withDates, null, calendarSteps);
    var blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 1000);
    toast('일정 파일을 열면 캘린더에 추가돼요');
  }

  /* ───────────────────────── 토스트 ───────────────────────── */
  var toastTimer = null;
  function toast(msg) {
    var el = $('#toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'toast';
      el.className = 'toast';
      el.setAttribute('role', 'status');
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('on'); }, 2400);
  }

  /* ───────────────────────── 미니 바 ───────────────────────── */
  function setupMiniBar() {
    var card = $('#condCard');
    var bar = $('#miniBar');
    var ticking = false;
    function check() {
      ticking = false;
      var rect = card.getBoundingClientRect();
      var threshold = Math.min(180, window.innerHeight * 0.25);
      var show = rect.bottom < threshold && window.innerWidth < 980;
      if (show !== !bar.hidden) bar.hidden = !show;
    }
    window.addEventListener('scroll', function () {
      if (!ticking) { ticking = true; requestAnimationFrame(check); }
    }, { passive: true });
    window.addEventListener('resize', check);
    check();
  }

  function refresh() {
    renderCondition();
    evaluateAll();
    maybeFocusEligible();
    renderResults();
  }

  /* ───────────────────────── 이벤트 ───────────────────────── */
  function bind() {
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') onReturnToApp();
    });
    if (window.addEventListener) window.addEventListener('focus', function () { if (loginWatch) loginTick(); });

    document.addEventListener('click', function (ev) {
      var term = ev.target.closest('[data-term]');
      if (term) {
        if (ev.preventDefault) ev.preventDefault();
        if (ev.stopPropagation) ev.stopPropagation();
        showTerm(term);
        return;
      }
      if (ev.target.closest('[data-term-close]')) { hideTerm(); return; }
      if (termAnchor && !ev.target.closest('#termPop')) hideTerm();
      if (ev.target.closest('#spToggle')) {
        state.specialOpen = !specialOpen();
        save(); renderSpecialToggle();
        return;
      }
      if (ev.target.closest('#scoreToggle')) { state.scoreOpen = !state.scoreOpen; renderScore(); return; }
      var sp = ev.target.closest('[data-sp]');
      if (sp) {
        var spk = sp.getAttribute('data-sp');
        if (state.special[spk]) delete state.special[spk]; else state.special[spk] = true;
        /* 하나라도 고르면 나머지는 '해당 없음'으로 본다. 다 지우면 다시 '아직 안 봄'으로 돌아간다. */
        state.traitsDone = pickedChecks().length > 0;
        save(); refresh();
        return;
      }
      if (ev.target.closest('[data-sp-none]')) {
        state.traitsDone = !noneChosen();
        state.special = {};
        save(); refresh();
        return;
      }
      var askBtn = ev.target.closest('[data-ask]');
      if (askBtn) {
        var askKey = askBtn.getAttribute('data-ask');
        /* 상세에서 눌렀으면 상세를 닫고, 뒤로 가기가 화면 위치를 되돌린 다음에 입력칸으로 옮긴다. */
        if (!$('#drawer').hidden) { closeDrawer(); setTimeout(function () { goAsk(askKey); }, 90); }
        else goAsk(askKey);
        return;
      }
      var shareBtn = ev.target.closest('[data-share]');
      if (shareBtn) { shareListing(shareBtn.getAttribute('data-share')); return; }
      var opener = ev.target.closest('[data-open]');
      if (opener) { openDrawer(opener.getAttribute('data-open')); return; }
      if (ev.target.closest('#resetBtn')) { resetProfile(); return; }
      var ahLogin = ev.target.closest('[data-ah-login]');
      if (ahLogin) {
        if (ev.preventDefault) ev.preventDefault();
        if (ev.stopPropagation) ev.stopPropagation();
        startApply(ahLogin.getAttribute('data-ah-login'));
        return;
      }
      var ahOpen = ev.target.closest('[data-ah-open]');
      if (ahOpen) { continueApply(ahOpen.getAttribute('data-ah-open')); return; }
      var ahCopy = ev.target.closest('[data-ah-copy]');
      if (ahCopy) { copyText(ahCopy.getAttribute('data-ah-copy')); return; }

      var mark = ev.target.closest('[data-applied]');
      if (mark) {
        if (ev.stopPropagation) ev.stopPropagation();
        var mid = mark.getAttribute('data-applied');
        setApplied(mid, !isApplied(mid));
        return;
      }
      var askYes = ev.target.closest('[data-ask-yes]');
      if (askYes) { hideAsk(); setApplied(askYes.getAttribute('data-ask-yes'), true); return; }
      if (ev.target.closest('[data-ask-later]')) {
        hideAsk();
        if (applyVisit) setVisit({ id: applyVisit.id, at: Date.now(), asked: (applyVisit.asked || 0) + 1 });
        toast('신청을 마치면 공고 카드의 \u2018신청했어요\u2019를 눌러 주세요');
        return;
      }
      if (ev.target.closest('[data-hide-applied]')) {
        state.hideApplied = !state.hideApplied;
        save(); renderResults();
        return;
      }

      /* 청약홈 링크는 새 창으로 열고, 카드 상세(드로어)는 열지 않는다 */
      if (ev.target.closest('[data-apply]')) return;

      var seg = ev.target.closest('[data-seg]');
      if (seg) {
        var key = seg.getAttribute('data-seg');
        var val = seg.getAttribute('data-value');
        /* 고른 것을 다시 누르면 지운다. */
        state[key] = state[key] === val ? '' : val;
        if (key === 'children' && !hasChild()) state.youngest = '';
        save(); refresh();
        return;
      }

      var reg = ev.target.closest('[data-region]');
      if (reg) {
        var rv = reg.getAttribute('data-region');
        state.residence = state.residence === rv ? '' : rv;
        save(); refresh();
        return;
      }

      var dep = ev.target.closest('[data-dep]');
      if (dep) {
        var dv = Number(dep.getAttribute('data-dep'));
        setDeposit(dep.getAttribute('aria-pressed') === 'true' ? null : dv);
        return;
      }

      var ib = ev.target.closest('[data-interest]');
      if (ib) {
        var r = ib.getAttribute('data-interest');
        var at = state.interestRegions.indexOf(r);
        var next = state.interestRegions.slice();
        if (at === -1) next.push(r); else next.splice(at, 1);
        state.interestRegions = E.regions.filter(function (x) { return next.indexOf(x) !== -1; });
        save(); renderResults();
        return;
      }
      var ia = ev.target.closest('[data-interest-add]');
      if (ia) {
        var add = ia.getAttribute('data-interest-add');
        if (state.interestRegions.indexOf(add) === -1) {
          var withAdd = state.interestRegions.concat([add]);
          state.interestRegions = E.regions.filter(function (x) { return withAdd.indexOf(x) !== -1; });
          save(); renderResults();
        }
        return;
      }
      if (ev.target.closest('[data-interest-clear]')) {
        state.interestRegions = []; save(); renderResults(); return;
      }
      var rm = ev.target.closest('[data-region-mode]');
      if (rm) { state.regionMode = rm.getAttribute('data-region-mode'); save(); renderResults(); return; }
      if (ev.target.closest('[data-region-panel]')) {
        regionPanelOpen = !regionPanelOpen; renderRegionPref(); return;
      }
      var tb = ev.target.closest('[data-type]');
      if (tb) {
        var tv = tb.getAttribute('data-type');
        var tnext = state.types.slice();
        var tat = tnext.indexOf(tv);
        if (tat === -1) tnext.push(tv); else tnext.splice(tat, 1);
        state.types = TYPE_KEYS.filter(function (x) { return tnext.indexOf(x) !== -1; });
        save(); renderResults();
        return;
      }
      if (ev.target.closest('[data-type-clear]')) {
        state.types = []; save(); renderResults(); return;
      }
      if (ev.target.closest('[data-type-panel]')) {
        typePanelOpen = !typePanelOpen; renderTypePref(); return;
      }

      var fbtn = ev.target.closest('[data-filter]');
      if (fbtn) {
        filterTouched = true; state.filter = fbtn.getAttribute('data-filter'); renderResults();
        /* 맨 위 알림 띠에서 눌렀으면 목록으로 내려간다 */
        if (fbtn.closest && fbtn.closest('#alertBanner')) $('.results-head').scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }

      if (ev.target.closest('[data-cond-open]')) { openCond(); return; }
      if (ev.target.closest('#condToggle')) {
        condOpen = condCollapsed();
        renderCondGo(counts());
        return;
      }
      if (ev.target.closest('[data-search-clear]') || ev.target.closest('#searchClear')) {
        state.query = '';
        var si0 = $('#searchInput'); if (si0) { si0.value = ''; if (si0.focus) si0.focus(); }
        renderResults();
        return;
      }

      var go = ev.target.closest('[data-go-results]');
      if (go) {
        filterTouched = true;
        state.filter = go.getAttribute('data-go-results');
        if (isMobile()) condOpen = false;   /* 휴대폰: 조건을 접어 목록이 바로 아래 오게 */
        renderResults();
        $('.results-head').scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }

      var favBtn = ev.target.closest('[data-fav]');
      if (favBtn) {
        ev.stopPropagation();
        var nowFav = toggleFav(favBtn.getAttribute('data-fav'));
        toast(nowFav ? '관심 공고에 담았어요' : '관심에서 뺐어요');
        return;
      }

      var card = ev.target.closest('.card');
      if (card) {
        /* 이름 링크를 Ctrl·⌘과 함께 누르면 브라우저가 새 탭으로 연다. */
        if (ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
        if (ev.preventDefault) ev.preventDefault();
        openDrawer(card.getAttribute('data-id'));
        return;
      }

      if (ev.target.closest('[data-edit-cond]')) { openCond(); return; }
      if (ev.target.id === 'miniEdit' || ev.target.closest('#miniEdit')) { openCond(); return; }
      if (ev.target.id === 'drawerClose' || ev.target.id === 'drawerClose2' || ev.target.id === 'backdrop') {
        closeDrawer();
        return;
      }
      if (ev.target.id === 'drawerFav') {
        var id = $('#drawer').getAttribute('data-id');
        if (id) {
          var on = toggleFav(id);
          ev.target.setAttribute('aria-pressed', on);
          ev.target.textContent = on ? '관심 담김 ✓' : '관심 담기';
          redrawDrawer(id);
          var favBtn2 = $('#drawerFav');
          if (favBtn2 && favBtn2.focus) favBtn2.focus({ preventScroll: true });
          toast(on ? '관심 공고에 담았어요' : '관심에서 뺐어요');
        }
        return;
      }
      if (ev.target.id === 'drawerCal') {
        var cid = $('#drawer').getAttribute('data-id');
        var one = byId(cid);
        if (one) exportCalendar([one], 'cheongyak-' + cid + '.ics');
        return;
      }
      if (ev.target.closest('[data-cal-favs]')) {
        exportCalendar(state.favs.map(byId).filter(Boolean), 'cheongyak-favorites.ics');
        return;
      }
      if (ev.target.id === 'ibCal') {
        exportCalendar(state.favs.map(byId).filter(Boolean), 'cheongyak-favorites.ics');
        return;
      }
      if (ev.target.id === 'ibBtn') {
        state.filter = 'fav';
        renderResults();
        var target = $('#overlapBanner').children.length ? $('#overlapBanner') : $('#cards');
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
    });

    $('#depositRange').addEventListener('input', function (ev) {
      setDeposit(Number(ev.target.value));
    });
    $('#depositRange').addEventListener('change', function () { save(); });

    /* 원 단위 직접 입력 — 타이핑하는 동안은 입력칸 글자를 그대로 두고 판정만 갱신한다 */
    var dInput = $('#depositInput');
    dInput.addEventListener('input', function (ev) {
      setDeposit(parseWon(ev.target.value), { keepInput: true });
    });
    dInput.addEventListener('blur', function () {
      dInput.value = state.deposit == null ? '' : num(state.deposit);
    });
    dInput.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); dInput.blur(); }
    });

    $('#districtInput').addEventListener('input', function (ev) {
      state.district = ev.target.value.slice(0, 20);
      save(); refresh();
    });

    var aInput = $('#ageInput');
    aInput.addEventListener('input', function (ev) {
      var digits = ev.target.value.replace(/\D/g, '').slice(0, 3);
      if (digits !== ev.target.value) ev.target.value = digits;
      var age = digits === '' ? null : Number(digits);
      state.age = age != null && age <= 120 ? age : null;
      save(); refresh();
    });

    [['Home', 'home'], ['Family', 'family'], ['Account', 'years'], ['Spouse', 'spouse']].forEach(function (f) {
      var pick = $('#score' + f[0]);
      pick.addEventListener('change', function () {
        var v = pick.value, bucket = /^a(\d+)$/.exec(v);
        if (f[1] === 'spouse') state.points.spouse = v;
        else state.points[f[1]] = v === '' || bucket ? null : Number(v);
        /* 통장 가입 기간은 위쪽 네 구간 입력과 같은 값이다. */
        if (f[1] === 'years' && v !== '') state.account = bucket ? bucket[1] : '24';
        save(); refresh();
      });
    });

    [['members', 2, 10], ['income', 5, 99999]].forEach(function (f) {
      var input = $('#' + f[0] + 'Input');
      input.addEventListener('input', function () {
        var digits = input.value.replace(/\D/g, '').slice(0, f[1]);
        if (digits !== input.value && !/^[\d,]+$/.test(input.value)) input.value = digits;
        var n = digits === '' ? null : Number(digits);
        state[f[0]] = n != null && n <= f[2] && (n > 0 || f[0] === 'income') ? n : null;
        save(); renderIncome(); renderSpecialToggle(); refresh();
      });
      input.addEventListener('blur', renderExtra);
      input.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); input.blur(); } });
    });

    var sInput = $('#searchInput');
    var searchTimer = null;
    sInput.addEventListener('input', function (ev) {
      var v = ev.target.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(function () { state.query = v.trim(); renderResults(); }, 120);
    });
    sInput.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); sInput.blur(); }
    });

    var wasMobile = isMobile();
    window.addEventListener('resize', function () {
      if (isMobile() !== wasMobile) { wasMobile = isMobile(); renderCondGo(counts()); }
    });

    $('#sortSel').addEventListener('change', function (ev) {
      state.sort = ev.target.value;
      save();
      renderResults();
    });

    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') { if (termAnchor) hideTerm(); else closeDrawer(); }
    });
    window.addEventListener('popstate', onRoute);
  }

  /* 내 조건만 지운다. 관심·신청 완료 표시와 보기 설정은 그대로 둔다. 실수로 누르지 않게 두 번 눌러야 지워진다. */
  var resetTimer = null;
  function armReset(on) {
    resetArmed = on;
    clearTimeout(resetTimer);
    var btn = $('#resetBtn');
    if (btn) btn.textContent = on ? '한 번 더 누르면 지워요' : '내 조건 모두 지우기';
    if (on) resetTimer = setTimeout(function () { armReset(false); }, 4000);
  }
  function resetProfile() {
    if (!resetArmed) { armReset(true); return; }
    armReset(false);
    ['housing', 'residence', 'district', 'account', 'householder', 'marriage', 'children', 'youngest', 'gender'].forEach(function (k) { state[k] = ''; });
    state.deposit = null; state.age = null; state.members = null; state.income = null; state.points = {}; state.scoreOpen = false; state.special = {}; state.traitsDone = false; state.specialOpen = null;
    wasComplete = false;
    if (state.filter === 'eligible' || state.filter === 'special') state.filter = 'all';
    save(); refresh();
    toast('내 조건을 모두 지웠어요');
  }

  /* ───────────────────────── 시작 ───────────────────────── */
  function boot(data) {
    LISTINGS = data.listings || [];
    META = data.meta || {};
    if (!Array.isArray(data.listings)) throw new Error('공고 데이터 형식 오류');

    $('#hdrCount').textContent = LISTINGS.filter(function (L) { return statusOf(L).key !== 'closed'; }).length;
    if (META.collectedAt) {
      $('#hdrDate').textContent = META.collectedAt.replace(/-/g, '.');
      $('#footDate').textContent = META.collectedAt;
    }

    load();
    var returning = false;
    try { returning = !!localStorage.getItem(SEEN_KEY); } catch (e) { /* 저장소를 못 쓰면 처음 온 사람으로 본다 */ }
    loadSeen();
    /* 다시 온 사람에게는 소개 문구 대신 공고를 먼저 보여 준다 */
    if (returning && document.body && document.body.classList) document.body.classList.add('is-returning');
    restoreKept();
    var sel = $('#sortSel');
    if (sel) sel.innerHTML = SORTS.map(function (o) { return '<option value="' + o.v + '">' + esc(o.l) + '</option>'; }).join('');
    /* 선택지가 있어야 저장해 둔 값을 골라 보여 줄 수 있다. 그래서 그리기 전에 채운다. */
    fillScoreOptions();
    renderCondition();
    var gl = $('#glossary');
    if (gl) gl.innerHTML = glossaryHTML();
    evaluateAll();
    maybeFocusEligible();
    renderResults();
    setupMiniBar();
    bind();
    loadSyncStatus();
    registerServiceWorker();
    var linked = hashId();
    resumePending();
    if (!pendingApply) openFromLink(linked);
    applyVisit = loadVisit();
    if (!applyVisit) setVisit(null);
    maybeAskApplied();
  }

  /* 공유 링크(#공고번호)로 들어오면 그 공고를 바로 연다. */
  function openFromLink(id) {
    if (!id) return;
    if (evalOf(id)) { openDrawer(id, { routed: true }); return; }
    if (/^(ah|lh)\w+$/.test(id)) toast('접수가 끝나 목록에서 내려간 공고예요');
  }

  /* 청약딱 탭이 새로 고쳐졌어도 고르던 공고와 2단계로 돌아온다. */
  function resumePending() {
    pendingApply = loadPending();
    if (!pendingApply) { savePending(); return; }
    openDrawer(pendingApply.id);
    markStep2();
    toast('청약홈 로그인을 마쳤다면 2단계를 눌러 주세요');
  }

  /* 오프라인에서도 마지막으로 본 공고를 열 수 있게 한다. 웹 푸시의 전제이기도 하다. */
  function registerServiceWorker() {
    if (typeof navigator === 'undefined' || !navigator.serviceWorker || typeof location === 'undefined') return;
    if (location.protocol !== 'https:' && location.hostname !== 'localhost') return;
    navigator.serviceWorker.register('sw.js').catch(function () {});
  }

  function shortTime(d) {
    var parts = d.toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    var today = new Date().toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul' });
    var same = d.toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul' }) === today;
    return same ? '오늘 ' + d.toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul', hour: 'numeric', minute: '2-digit' }) : parts;
  }

  function renderSyncStatus(sync) {
    var host = $('#syncStatus');
    var updated = META.updatedAt || META.collectedAt;
    var parsed = updated ? new Date(updated.length === 10 ? updated + 'T00:00:00+09:00' : updated) : null;
    var stale = !parsed || isNaN(parsed.getTime()) || Date.now() - parsed.getTime() > 30 * 3600000;
    var time = parsed && !isNaN(parsed.getTime()) ? parsed.toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' }) : '확인 불가';
    var message;
    var warning = true;
    if (!sync) message = '갱신 상태를 확인하지 못했습니다. 공고 원문을 확인해 주세요.';
    else if (sync.status === 'not_configured') message = '자동 갱신 준비 중입니다. 현재 저장된 공고를 표시합니다.';
    else if (sync.status === 'error') message = '최근 갱신에 실패했습니다. 이전 공고를 표시하니 일정은 원문에서 확인해 주세요.';
    else if (sync.status !== 'ok' || sync.lastSuccessAt !== META.updatedAt) message = '공고와 갱신 상태를 확인 중입니다. 잠시 후 다시 확인해 주세요.';
    else if (stale) message = '마지막 갱신 후 30시간 이상 지났습니다. 최신 일정은 공고 원문을 확인해 주세요.';
    else { message = '청약홈 공고 갱신 완료'; warning = false; }
    host.className = 'sync-status' + (warning ? ' sync-status--warning' : ' sync-status--ok');
    host.textContent = warning
      ? message + ' 마지막 데이터 갱신: ' + time + ' (한국시간)'
      : '✓ ' + message + ' · ' + shortTime(parsed);
    var source = $('#dataSourceNote');
    var lhNote = META.lh && (META.lh.lhAdded || META.lh.lhLinked) ? ' + LH 청약플러스 분양·임대 공고' : '';
    if (source) source.textContent = (META.source || '청약홈 입주자모집공고') + lhNote + ' · 데이터 기준일 ' + (META.collectedAt || '확인 불가') + ' · 최종 자격과 일정은 공고문 원문으로 확인하세요.';
  }

  function loadSyncStatus() {
    renderSyncStatus(null);
    fetch('data/sync-status.json', { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('상태 확인 실패'); return r.json(); })
      .then(renderSyncStatus).catch(function () { renderSyncStatus(null); });
  }

  function fail() {
    $('#syncStatus').hidden = true;
    $('#eligibleHead').textContent = '공고를 불러오지 못했어요';
    $('#resultsSub').textContent = '';
    $('#cards').innerHTML = '<div class="empty"><div class="empty-emoji" aria-hidden="true">📡</div>' +
      '<p class="empty-title">공고를 불러오지 못했어요</p>' +
      '<p class="empty-copy">인터넷 연결을 확인하고 다시 시도해 주세요.<br>계속 안 되면 청약홈에서 바로 볼 수 있어요.</p>' +
      '<div class="empty-btns"><button type="button" class="empty-btn" id="retryBtn">다시 불러오기</button>' +
      '<a class="empty-btn empty-btn--ghost" href="https://www.applyhome.co.kr/ai/aia/selectAPTLttotPblancListView.do" target="_blank" rel="noopener">청약홈 열기 ↗</a></div></div>';
    var btn = $('#retryBtn');
    if (btn) btn.addEventListener('click', function () { location.reload(); });
  }

  if (window.__CHEONGYAK_DATA__) {
    boot(window.__CHEONGYAK_DATA__);
  } else {
    fetch('data/listings.json', { cache: 'no-store' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(boot)
      .catch(function (e) {
        if (typeof console !== 'undefined') console.error('공고 데이터를 읽지 못함', e);
        fail();
      });
  }
})();

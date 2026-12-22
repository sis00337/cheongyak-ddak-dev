/* 공고문에서 검토된 입력 조건만 비교한다. 최종 청약 자격을 확정하지 않는다. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CheongyakEligibility = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var regions = ['서울', '경기', '인천', '부산', '울산', '경남', '대구', '경북', '대전', '세종', '충북', '충남', '광주', '전북', '전남', '강원', '제주'];
  var labels = { housing: '세대 주택 수', residence: '거주 시도', deposit: '청약통장 예치금', householder: '세대주 여부' };
  /* 나이·혼인은 공고문에 기준이 있을 때만 비교 항목에 넣는다. */
  var extraLabels = { age: '나이', marriage: '혼인 여부', target: '신청 대상' };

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
      var row = { key: key, label: labels[key] || extraLabels[key], status: 'unknown', text: '공고문에서 이 조건을 확인해야 합니다.' };
      if (rule && rule.kind === 'not_required' && (rule.basis === 'absent' || rule.basis === 'law')) {
        /* 공고문에 없는 제한은 없는 것이다. 법령상 요구되지 않는 조건도 같다. */
        row.status = 'not_applicable'; row.sourceUrl = review.sourceUrl;
        row.text = rule.basis === 'law' ? '법령상 이 유형의 공고는 해당 요건을 요구하지 않습니다.' : '공고문 신청 자격에 이 제한이 없습니다.';
        return row;
      }
      if (!rule || !rule.quote || !Number.isInteger(rule.page) || rule.page < 1) return row;
      row.quote = rule.quote;
      row.page = rule.page;
      row.sourceUrl = review.sourceUrl;
      var input = profile[key];
      var pass;
      if (key === 'target' && rule.kind === 'groups') {
        var t = evaluateTarget(rule, profile);
        row.status = t.status; row.text = t.text;
        if (t.needsInput) row.needsInput = true;
        if (t.clause) { row.quote = t.clause.quote; row.page = t.clause.page; }
        return row;
      }
      if (rule.kind === 'not_required') {
        row.status = 'not_applicable'; row.text = '이 공고는 해당 요건을 요구하지 않습니다.'; return row;
      }
      if (key === 'housing' && rule.kind === 'none_relaxed') {
        if (['무주택', '1주택', '2주택+'].indexOf(input) === -1) { row.text = '공고일 기준 세대 주택 수를 입력해 주세요.'; row.needsInput = true; return row; }
        if (input !== '무주택') {
          /* 소형·저가주택 등을 무주택으로 보는 완화 공고라 주택이 있어도 신청할 수 있는지는 공고문 기준을 봐야 한다. */
          row.text = '무주택이 원칙이지만 이 공고는 소형·저가주택 등을 무주택으로 보는 완화 기준이 있어요. 아래 추가 확인 사항을 봐 주세요.';
          return row;
        }
        pass = true; row.text = '무주택이라 주택 소유 요건에 부합합니다.';
      } else if (key === 'housing' && ['none', 'max_one'].indexOf(rule.kind) !== -1) {
        if (['무주택', '1주택', '2주택+'].indexOf(input) === -1) { row.text = '공고일 기준 세대 주택 수를 입력해 주세요.'; row.needsInput = true; return row; }
        pass = rule.kind === 'none' ? input === '무주택' : input !== '2주택+';
        row.text = pass ? '입력한 세대 주택 수가 확인된 조건에 부합합니다.' : (rule.kind === 'none' ? '무주택세대구성원 요건에 맞지 않습니다.' : '확인된 주택 수 요건에 맞지 않습니다.');
      } else if (key === 'residence' && rule.kind === 'regions' && Array.isArray(rule.values) && rule.values.length && rule.values.every(function (v) { return regions.indexOf(v) !== -1; })) {
        if (regions.indexOf(input) === -1) { row.text = '공고일 기준 거주 시도를 선택해 주세요.'; row.needsInput = true; return row; }
        pass = rule.values.indexOf(input) !== -1;
        row.text = pass ? '입력한 거주 시도가 확인된 지역 조건에 부합합니다.' : rule.values.join('·') + ' 거주 요건에 맞지 않습니다.';
      } else if (key === 'residence' && rule.kind === 'local' && Array.isArray(rule.values) && rule.values.length &&
          rule.values.every(function (v) { return regions.indexOf(v) !== -1; }) && Array.isArray(rule.areas) && rule.areas.length) {
        var areaText = rule.areas.join('·');
        if (regions.indexOf(input) === -1) { row.text = '공고일 기준 거주 시도를 선택해 주세요 (' + areaText + ' 거주자만 신청).'; row.needsInput = true; return row; }
        if (rule.values.indexOf(input) === -1) {
          pass = false; row.text = areaText + ' 거주자만 신청할 수 있어요.';
        } else if (coversResidence(input, rule.areas)) {
          pass = true; row.text = '입력한 거주 시도가 확인된 지역 조건에 부합합니다.';
        } else {
          var district = normDistrict(profile.district);
          if (!district) { row.text = areaText + ' 거주자만 신청할 수 있어요. 내 조건에 시·군·구를 입력하면 바로 확인돼요.'; row.needsInput = true; return row; }
          pass = matchesArea(district, rule.areas);
          row.text = pass ? '입력한 시·군·구가 ' + areaText + ' 거주 요건에 부합합니다.' : areaText + ' 거주자만 신청할 수 있어요.';
        }
      } else if (key === 'deposit' && rule.kind === 'account') {
        if (!Number.isSafeInteger(input) || input < 0) { row.text = '공고일 기준 예치금을 입력해 주세요.'; row.needsInput = true; return row; }
        pass = input > 0;
        row.text = pass ? '청약통장이 있으면 금액과 관계없이 신청할 수 있어요. 순위는 가입 기간·납입 횟수로 정해져요.'
          : '청약통장에 가입해 있어야 신청할 수 있어요.';
      } else if (key === 'deposit' && rule.kind === 'minimum' && Number.isSafeInteger(rule.amountWon) && rule.amountWon > 0) {
        if (!Number.isSafeInteger(input) || input < 0) { row.text = '공고일 기준 예치금을 입력해 주세요.'; row.needsInput = true; return row; }
        pass = input >= rule.amountWon;
        row.text = pass ? '입력한 예치금이 확인된 기준에 부합합니다.' : '예치금 ' + (rule.amountWon - input).toLocaleString('ko-KR') + '원 부족';
      } else if (key === 'deposit' && rule.kind === 'standard_table') {
        var area = smallestArea(listing);
        var need = regions.indexOf(profile.residence) === -1 || area == null ? null : standardDeposit(profile.residence, area);
        if (need == null) { row.text = '거주 시도를 선택하면 지역·면적별 예치금 기준으로 계산해요.'; row.needsInput = true; return row; }
        if (!Number.isSafeInteger(input) || input < 0) { row.text = '공고일 기준 예치금을 입력해 주세요.'; row.needsInput = true; return row; }
        pass = input >= need;
        row.text = (pass ? '' : '예치금 ' + (need - input).toLocaleString('ko-KR') + '원 부족 · ') +
          profile.residence + ' 거주, 가장 작은 주택형(' + area + '㎡) 기준 ' + (need / 10000).toLocaleString('ko-KR') + '만 원';
      } else if (key === 'householder' && rule.kind === 'required') {
        if (['세대주', '세대원'].indexOf(input) === -1) { row.text = '공고일 기준 세대주 여부를 선택해 주세요.'; row.needsInput = true; return row; }
        pass = input === '세대주'; row.text = pass ? '입력한 세대주 조건이 부합합니다.' : '세대주 요건에 맞지 않습니다.';
      } else if (key === 'age' && rule.kind === 'range' && Number.isInteger(rule.minAge) && Number.isInteger(rule.maxAge) && (rule.minAge || rule.maxAge)) {
        var range = rule.maxAge ? '만 ' + rule.minAge + '~' + rule.maxAge + '세' : '만 ' + rule.minAge + '세 이상';
        if (!Number.isInteger(input) || input < 0 || input > 120) { row.text = '공고일 기준 만 나이를 입력해 주세요 (기준: ' + range + ').'; row.needsInput = true; return row; }
        pass = input >= rule.minAge && (!rule.maxAge || input <= rule.maxAge);
        row.text = pass ? '입력한 나이가 ' + range + ' 기준에 부합합니다.' : range + ' 기준에 맞지 않습니다.';
      } else if (key === 'marriage' && (rule.kind === 'married' || rule.kind === 'single')) {
        if (['미혼', '예비', '신혼', '기혼7+'].indexOf(input) === -1) { row.text = '혼인 여부를 선택해 주세요.'; row.needsInput = true; return row; }
        /* 결혼 예정(예비신혼부부)은 아직 혼인신고 전이라 미혼으로 본다. */
        pass = rule.kind === 'married' ? MARRIED.indexOf(input) !== -1 : MARRIED.indexOf(input) === -1;
        row.text = pass ? '입력한 혼인 여부가 조건에 부합합니다.' : (rule.kind === 'married' ? '혼인한 분만 신청할 수 있습니다.' : '미혼인 분만 신청할 수 있습니다.');
      } else return row;
      row.status = pass ? 'pass' : 'fail';
      return row;
    });
    var fails = rows.filter(function (r) { return r.status === 'fail'; }).map(function (r) { return { text: r.label + ': ' + r.text }; });
    var passes = rows.filter(function (r) { return r.status === 'pass' || r.status === 'not_applicable'; }).map(function (r) { return r.label + ': ' + r.text; });
    var missing = rows.filter(function (r) { return r.status === 'unknown'; });
    var warnings = missing.map(function (r) { return r.label + ': ' + r.text; });
    if (!usable) warnings.unshift(review.reason || '현재 공고문과 대조된 자격 근거가 아직 없습니다.');
    if (usable) (review.manualChecks || []).forEach(function (r) { warnings.push(r.label + ': ' + r.note); });
    warnings.push('비교 결과는 입력한 조건에 한정됩니다. 최종 자격·예외·신청 제한은 공고문과 청약홈에서 확인하세요.');
    var residenceRow = rows.filter(function (r) { return r.key === 'residence'; })[0];
    return { l: listing, status: status, checks: rows, fails: fails, passes: passes, warns: warnings,
      ok: !fails.length && !missing.length, unknown: !fails.length && !!missing.length,
      reviewUsable: usable, reviewedCount: Object.keys(definitions).length,
      rank: usable ? evaluateRank(listing, profile, rows) : null,
      special: evaluateSpecial(listing, profile, usable, residenceRow) };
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
  function evaluateRank(listing, profile, rows) {
    var rule = rankRule(listing);
    if (!rule) return null;
    var term = rule.months % 12 ? rule.months + '개월' : rule.months / 12 + '년';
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

  /* 인터넷 신청을 받지 않는 공고. 공고문 분석 내용에 분명히 적혀 있을 때만 'onsite'(현장)·'post'(우편)로 본다. */
  function applyMethod(listing) {
    var review = listing.eligibility || {};
    var texts = (review.manualChecks || []).map(function (c) { return c.label + ': ' + c.note; }).concat(review.summary || '');
    var noNet = /(인터넷|모바일|온라인)[^.]{0,14}(안 되|안 돼|안 됩|불가|없이|받지 않)/;
    for (var i = 0; i < texts.length; i++) {
      var t = texts[i];
      if (/(인터넷|모바일|온라인)/.test(t) && !noNet.test(t)) continue;   /* 인터넷 신청을 함께 받을 수 있는 공고 */
      if (/우편\s?접수만/.test(t)) return 'post';
      if (noNet.test(t) || /현장\s?(접수|계약|신청)(으로)?만/.test(t) || /현장에서만|현장에서 선착순으로|방문해야만/.test(t) ||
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
  /* 특별공급 조건을 하나라도 고르면, 체크하지 않은 항목은 '해당 없음'으로 본다. */
  function specialTouched(profile) {
    var f = specialFlags(profile);
    return !!profile.children || SPECIAL_FLAGS.some(function (k) { return f[k] === true; });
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

  /* 신청 대상(LH 임대). 입력값으로 알 수 있는 대상은 비교하고, 장애인·수급자·성별처럼 입력받지 않는 대상은 '확인 필요'로 둔다. */
  var TARGET_LABELS = { newlywed: '신혼부부', engaged: '예비신혼부부', married: '혼인가구', youngChild: '6세 이하 자녀가 있는 가구', newborn: '신생아 가구',
    minorChild: '미성년 자녀가 있는 가구', multiChild: '미성년 자녀 2명 이상 가구', singleParent: '한부모가족', youth: '만 19~39세 미혼 청년', student: '대학생',
    jobSeeker: '취업준비생', worker: '사회초년생·근로자', founder: '창업인', senior: '만 65세 이상', disabled: '장애인', veteran: '국가유공자',
    recipient: '수급자·차상위계층', housingBenefit: '주거급여 수급자', female: '여성', male: '남성', other: '공고문이 정한 대상' };
  function targetStatus(key, profile) {
    var m = profile.marriage, c = profile.children, age = profile.age;
    var baby = specialFlags(profile).newborn === true;
    function by(known, yes) { return !known ? 'input' : yes ? 'pass' : 'fail'; }
    if (key === 'newlywed') return m === '기혼7+' ? 'unknown' : by(m, m === '신혼');   /* 완화 공고는 10년까지라 7년이 넘어도 단정하지 않는다 */
    if (key === 'engaged') return by(m, m === '예비');
    if (key === 'married') return by(m, MARRIED.indexOf(m) !== -1);
    if (key === 'multiChild') return by(c, c === '2' || c === '3+');
    if (key === 'minorChild') return baby ? 'pass' : by(c, c !== '0');
    if (key === 'youngChild' || key === 'newborn') return baby ? 'pass' : !c ? 'input' : c === '0' ? 'fail' : 'unknown';
    if (key === 'singleParent') return MARRIED.indexOf(m) !== -1 || (c === '0' && !baby) ? 'fail' : !m || (!c && !baby) ? 'input' : 'unknown';
    if (key === 'senior') return by(Number.isInteger(age), age >= 65);
    if (key === 'youth') {
      if ((Number.isInteger(age) && (age < 19 || age > 39)) || MARRIED.indexOf(m) !== -1) return 'fail';
      return by(Number.isInteger(age) && m, true);
    }
    return 'unknown';
  }
  function evaluateTarget(rule, profile) {
    var worst = null, rank = { fail: 3, unknown: 2, input: 1, pass: 0 };
    var clauses = Array.isArray(rule.allOf) ? rule.allOf : [];
    if (!clauses.length) return { status: 'unknown', text: '공고문에서 신청 대상을 확인해 주세요.' };
    clauses.forEach(function (clause) {
      var keys = clause.anyOf || [];
      var st = keys.map(function (k) { return targetStatus(k, profile); });
      var names = keys.map(function (k) { return TARGET_LABELS[k] || TARGET_LABELS.other; }).join('·');
      var r;
      if (st.indexOf('pass') !== -1) r = { status: 'pass', text: '신청 대상(' + TARGET_LABELS[keys[st.indexOf('pass')]] + ')에 해당해요.' };
      else if (st.indexOf('input') !== -1) r = { status: 'input', text: names + '만 신청할 수 있어요. 나이·혼인 여부·자녀 수를 입력하면 확인돼요.' };
      else if (st.indexOf('unknown') !== -1) {
        var left = keys.filter(function (k, i) { return st[i] === 'unknown'; }).map(function (k) { return TARGET_LABELS[k] || TARGET_LABELS.other; }).join('·');
        r = { status: 'unknown', text: left + '에 해당해야 신청할 수 있어요. 해당하는지 확인해 주세요.' };
      } else r = { status: 'fail', text: names + '만 신청할 수 있어요.' };
      r.clause = clause;
      if (!worst || rank[r.status] > rank[worst.status]) worst = r;
    });
    if (worst.status === 'input') { worst.status = 'unknown'; worst.needsInput = true; }
    return worst;
  }

  function personalCheck(key, profile, touched) {
    var m = profile.marriage, f = specialFlags(profile), c = profile.children;
    function need(text) { return { status: 'unknown', needsInput: true, text: text }; }
    function flag(name, yes, no, ask) {
      if (f[name] === true) return { status: 'pass', text: yes };
      return touched ? { status: 'fail', text: no } : need(ask);
    }
    if (key === 'newlywed') {
      if (!m) return need('혼인 상태를 선택하면 확인돼요.');
      if (m === '신혼') return { status: 'pass', text: '혼인 7년 이내 부부예요.' };
      if (m === '예비') return { status: 'pass', text: '결혼 예정이면 예비신혼부부로 신청할 수 있어요. 입주 전까지 혼인신고를 해야 해요.' };
      if (m === '기혼7+') return { status: 'fail', text: '혼인 7년이 지나면 대상이 아니에요. 6세 이하 자녀가 있으면 공고문을 확인해 보세요.' };
      return { status: 'fail', text: '혼인 7년 이내 부부, 결혼 예정인 예비신혼부부, 6세 이하 자녀를 둔 한부모가족이 대상이에요.' };
    }
    if (key === 'multiChild') {
      if (!c) return need('미성년 자녀 수를 고르면 확인돼요.');
      return c === '2' || c === '3+' ? { status: 'pass', text: '미성년 자녀가 2명 이상이에요.' }
        : { status: 'fail', text: '미성년 자녀(태아 포함)가 2명 이상이어야 해요.' };
    }
    if (key === 'newborn') return flag('newborn', '2세 이하 자녀(임신 중 포함)가 있어요.', '2세 이하 자녀(임신·입양 포함)가 있어야 해요.', '2세 이하 자녀가 있는지 체크하면 확인돼요.');
    if (key === 'firstLife') return flag('firstLife', '세대원 모두 집을 가져 본 적이 없어요.', '세대원 모두 지금까지 집을 가져 본 적이 없어야 해요.', '생애최초 항목을 체크하면 확인돼요.');
    if (key === 'oldParent') return flag('oldParent', '만 65세 이상 부모님을 3년 넘게 모시고 있어요.', '만 65세 이상 직계존속을 3년 이상 계속 부양해야 해요.', '노부모 부양 항목을 체크하면 확인돼요.');
    if (key === 'institution') return flag('institution', '기관 추천 대상이에요. 신청 전에 해당 기관의 추천을 받아야 해요.', '장애인·국가유공자·중소기업 근로자 등 기관의 추천을 받은 분이 대상이에요.', '기관추천 항목을 체크하면 확인돼요.');
    if (key === 'relocated') return flag('relocated', '이전 공공기관 종사자예요. 소속 기관 확인을 받아야 해요.', '혁신도시 등으로 옮긴 공공기관 종사자가 대상이에요.', '이전기관 항목을 체크하면 확인돼요.');
    if (key === 'youth') {
      var age = profile.age;
      if (!Number.isInteger(age)) return need('만 나이를 입력하면 확인돼요.');
      if (age < 19 || age > 39) return { status: 'fail', text: '만 19~39세만 신청할 수 있어요.' };
      if (!m) return need('혼인 상태를 선택하면 확인돼요.');
      if (MARRIED.indexOf(m) !== -1) return { status: 'fail', text: '미혼인 청년만 신청할 수 있어요.' };
      return { status: 'pass', text: '만 19~39세 미혼이에요.' };
    }
    return need('공고문에서 확인해 주세요.');
  }

  function evaluateSpecial(listing, profile, usable, residenceRow) {
    var units = listing.specialUnits && typeof listing.specialUnits === 'object' ? listing.specialUnits : null;
    var info = usable && listing.eligibility && listing.eligibility.specialSupply || {};
    var sourceUrl = listing.eligibility && listing.eligibility.sourceUrl;
    var touched = specialTouched(profile);
    var offered = [], absent = [], unknown = [];
    SPECIAL.forEach(function (t) {
      var a = info[t.key] && typeof info[t.key] === 'object' ? info[t.key] : null;
      var n = units && Number.isInteger(units[t.key]) ? units[t.key] : null;
      var yes = (n != null && n > 0) || (a && a.offered === 'yes');
      var no = !yes && ((n != null && n === 0) || (a && a.offered === 'no'));
      if (no) { absent.push(t.label); return; }
      if (!yes) { unknown.push(t.label); return; }
      var rows = [];
      var p = personalCheck(t.key, profile, touched);
      rows.push({ label: '대상', status: p.status, text: p.text, needsInput: p.needsInput });
      var housing = a && a.housing ? a.housing : t.key === 'relocated' ? null : 'none';
      if (housing === 'none') {
        var h = profile.housing;
        rows.push(!h ? { label: '주택 수', status: 'unknown', needsInput: true, text: '무주택세대구성원만 신청할 수 있어요. 주택 수를 입력해 주세요.' }
          : h === '무주택' ? { label: '주택 수', status: 'pass', text: '무주택세대구성원 요건에 맞아요.' }
          : { label: '주택 수', status: 'fail', text: '세대원 모두 집이 없어야(무주택) 신청할 수 있어요.' });
      }
      var head = a && a.householder ? a.householder : t.key === 'oldParent' ? 'required' : null;
      if (head === 'required') {
        var hh = profile.householder;
        rows.push(!hh ? { label: '세대주', status: 'unknown', needsInput: true, text: '세대주만 신청할 수 있어요. 세대주 여부를 선택해 주세요.' }
          : hh === '세대주' ? { label: '세대주', status: 'pass', text: '세대주 요건에 맞아요.' }
          : { label: '세대주', status: 'fail', text: '세대주만 신청할 수 있어요.' });
      }
      if (residenceRow && residenceRow.status === 'fail' && t.key !== 'institution' && t.key !== 'relocated') {
        rows.push({ label: '거주지', status: 'fail', text: '일반공급과 같은 거주지 요건에 맞지 않아요.' });
      }
      var status = rows.some(function (r) { return r.status === 'fail'; }) ? 'fail'
        : rows.some(function (r) { return r.status === 'unknown'; }) ? 'unknown' : 'pass';
      offered.push({ key: t.key, label: t.label, units: n, status: status, rows: rows,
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
  function smallestArea(listing) {
    var areas = (listing.types || []).map(function (t) {
      var m = String(t.label || '').match(/^0*(\d+(?:\.\d+)?)/);
      return m ? Number(m[1]) : NaN;
    }).filter(function (n) { return isFinite(n) && n > 10 && n < 400; });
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
  function buildICS(listings, now) {
    now = now || new Date();
    var stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    var lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//cheongyak-ddak//ko', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:청약딱 관심 공고'];
    var dateRe = /^\d{4}-\d{2}-\d{2}$/;
    var today = new Date(now.getTime() + 9 * 3600000).toISOString().slice(0, 10); /* 지난 일정은 넣지 않는다 */
    (listings || []).forEach(function (L) {
      var events = [];
      if (dateRe.test(L.specialStart || '') && L.specialStart !== L.applyStart) events.push({ key: 'special', date: L.specialStart, title: '특별공급 접수' });
      if (dateRe.test(L.applyStart || '')) events.push({ key: 'start', date: L.applyStart, title: '접수 시작' });
      if (dateRe.test(L.applyEnd || '') && L.applyEnd !== L.applyStart) events.push({ key: 'end', date: L.applyEnd, title: '접수 마감' });
      else if (dateRe.test(L.applyEnd || '') && !events.length) events.push({ key: 'end', date: L.applyEnd, title: '접수 마감' });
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
    { term: '신혼부부', group: '특별공급 유형', text: '혼인 7년 이내 부부, 결혼 예정인 예비신혼부부(입주 전까지 혼인신고), 6세 이하 자녀를 둔 한부모가족이 대상이에요. 무주택이어야 하고 소득·자산 기준이 있어요.' },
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
    { term: '재당첨 제한', group: '자격 용어', text: '한 번 당첨되면 정해진 기간(공고마다 다름) 동안 다른 청약에 당첨될 수 없는 규칙이에요.' },
    { term: '도시근로자 월평균소득', group: '자격 용어', text: '특별공급 소득 기준을 정할 때 쓰는 통계 금액이에요. 공고문에 "월평균소득 140% 이하"처럼 나오면, 가구원 수별 표의 금액과 우리 집 월 소득을 비교하면 돼요.' }
  ];

  return { evaluate: evaluate, regions: regions, special: SPECIAL, glossary: GLOSSARY, standardDeposit: standardDeposit, smallestArea: smallestArea, applyMethod: applyMethod, formatManwon: formatManwon, formatPriceRange: formatPriceRange, buildICS: buildICS };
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
  var CHILDREN = [
    { v: '0', l: '없음' },
    { v: '1', l: '1명' },
    { v: '2', l: '2명' },
    { v: '3+', l: '3명 이상' }
  ];
  /* 특별공급 대상 확인용 체크 항목. 주민번호 같은 개인정보는 받지 않는다. */
  var SPECIAL_SHORT = { newborn: '2세 이하 자녀', firstLife: '생애최초', oldParent: '노부모 부양', institution: '기관추천', relocated: '이전기관' };
  var SPECIAL_CHECKS = [
    { k: 'newborn', l: '2세 이하 자녀가 있어요', d: '임신 중·입양 포함' },
    { k: 'firstLife', l: '세대원 모두 집을 가져 본 적이 없어요', d: '생애최초' },
    { k: 'oldParent', l: '만 65세 이상 부모님을 3년 넘게 모셔요', d: '같은 주민등록등본' },
    { k: 'institution', l: '기관 추천 대상이에요', d: '장애인·국가유공자·중소기업 근로자 등' },
    { k: 'relocated', l: '이전 공공기관에 다녀요', d: '혁신도시 등' }
  ];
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
    special: {},            /* 특별공급 체크 항목: newborn·firstLife·oldParent·institution·relocated → true */
    specialOpen: null,      /* 특별공급 조건 펼침. null이면 고른 항목이 있을 때만 펼친다 */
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

  /* 공고 유형. 수집 단계의 category(청약홈 API 종류)를 기준으로 묶는다. */
  var TYPES = [
    { v: 'apt', l: '아파트' },
    { v: 'remndr', l: '무순위·잔여세대' },
    { v: 'other', l: '오피스텔·도시형' },
    { v: 'rent', l: '민간임대' },
    { v: 'optional', l: '임의공급' },
    { v: 'lh_sale', l: 'LH 공공분양' },
    { v: 'lh_rent', l: 'LH 공공임대' }
  ];
  /* 공고를 올린 곳. LH 청약플러스에서만 받은 공고는 신청도 LH에서 한다. */
  function isLh(L) { return L.origin === 'lh'; }
  function applyMethod(L) { return isLh(L) ? E.applyMethod(L) : ''; }
  function siteName(L) { return isLh(L) ? 'LH 청약플러스' : '청약홈'; }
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
  function startOfToday() {
    var iso = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
    return new Date(iso + 'T00:00:00+09:00');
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
  function mySidos() {
    for (var i = 0; i < REGIONS.length; i++) {
      if (REGIONS[i].v === state.residence) return REGIONS[i].sidos;
    }
    return [];
  }
  function cross(a, b) {
    var out = [];
    (a || []).forEach(function (x) { if ((b || []).indexOf(x) !== -1) out.push(x); });
    return out;
  }
  function regionLabel(list) {
    if (!list || !list.length) return '확인 필요';
    if (list.length >= 17) return '전국';
    if (list.length === 3 && list.indexOf('서울') !== -1 && list.indexOf('경기') !== -1 && list.indexOf('인천') !== -1) {
      return '수도권(서울·경기·인천)';
    }
    return list.join('·');
  }

  function statusOf(L) {
    var today = startOfToday();
    var end = parseDate(L.applyEnd);
    var start = parseDate(L.applyStart) || end;
    if (!end) return { key: 'unknown', label: '일정 미확인', days: null };
    if (today > end) return { key: 'closed', label: '접수 마감', days: diffDays(end, today) };
    if (today < start) return { key: 'upcoming', label: 'D-' + diffDays(start, today), days: diffDays(start, today) };
    var left = diffDays(end, today);
    if (left === 0) return { key: 'open', label: '오늘 마감', days: 0, urgent: true };
    return { key: 'open', label: 'D-' + left, days: left, urgent: left <= 2 };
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
        special: state.special,
        specialOpen: state.specialOpen,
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
      }
      if (typeof s.specialOpen === 'boolean') state.specialOpen = s.specialOpen;
      if (Array.isArray(s.favs)) state.favs = s.favs.slice(0, 20);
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

  function depositHint() {
    return '공고일 기준 예치금 · 공고 유형과 주택형에 따라 요건이 달라요';
  }

  function renderCondition() {
    $('#segHousing').innerHTML = segHTML(HOUSING, state.housing, 'housing');
    $('#segAccount').innerHTML = segHTML(ACCOUNT, state.account, 'account');
    $('#segHouseholder').innerHTML = segHTML(HOUSEHOLDER, state.householder, 'householder');
    $('#segMarriage').innerHTML = segHTML(MARRIAGE, state.marriage, 'marriage');
    $('#segChildren').innerHTML = segHTML(CHILDREN, state.children, 'children');
    renderSpecialToggle();
    $('#specialChecks').innerHTML = SPECIAL_CHECKS.map(function (o) {
      var on = state.special[o.k] === true;
      return '<button type="button" class="sp-check" data-sp="' + o.k + '" aria-pressed="' + on + '">' +
        '<span class="sp-box" aria-hidden="true">' + (on ? '✓' : '') + '</span>' +
        '<span class="sp-text"><b>' + esc(o.l) + '</b><small>' + esc(o.d) + '</small></span></button>';
    }).join('');
    var ageInput = $('#ageInput');
    if (ageInput && document.activeElement !== ageInput) ageInput.value = state.age == null ? '' : String(state.age);
    $('#segResidence').innerHTML = regionHTML();
    var districtInput = $('#districtInput');
    if (districtInput && document.activeElement !== districtInput) districtInput.value = state.district;
    renderDeposit(true);
    renderMini();
  }

  /* 특별공급 조건은 접었다 펼 수 있다. 접혀 있어도 고른 내용을 한 줄로 보여 준다. */
  function specialSummary() {
    var picked = [];
    if (state.children) picked.push('자녀 ' + (state.children === '0' ? '없음' : state.children === '3+' ? '3명 이상' : state.children + '명'));
    SPECIAL_CHECKS.forEach(function (o) { if (state.special[o.k]) picked.push(SPECIAL_SHORT[o.k]); });
    return picked.length ? picked.join(' · ') : '선택 · 신혼부부·다자녀 등';
  }
  function specialOpen() {
    if (state.specialOpen !== null) return state.specialOpen;
    return !!state.children || SPECIAL_CHECKS.some(function (o) { return state.special[o.k]; });
  }
  function renderSpecialToggle() {
    var open = specialOpen();
    var btn = $('#spToggle'), body = $('#spBody'), sum = $('#spSummary');
    if (btn) btn.setAttribute('aria-expanded', String(open));
    if (body) body.hidden = !open;
    if (sum) sum.textContent = specialSummary();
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

  function renderMini() {
    var edit = $('#miniEdit');
    if (edit) edit.textContent = filledCount() ? '조건 수정' : '조건 입력';
    if (!filledCount() && state.age == null && !state.marriage) {
      $('#miniChips').innerHTML = '<span class="mini-empty">조건을 넣으면 맞는 공고만 골라 드려요</span>';
      return;
    }
    $('#miniChips').innerHTML =
      '<span class="mini-chip"><b>' + esc(state.residence || '거주지 미입력') + '</b></span>' +
      '<span class="mini-chip"><b>' + esc(state.housing || '주택 수 미입력') + '</b></span>' +
      '<span class="mini-chip"><b>' + (state.deposit == null ? '예치금 미입력' : '예치금 ' + moneyChip(state.deposit)) + '</b></span>' +
      (state.account ? '<span class="mini-chip">통장 ' + esc(ACCOUNT.filter(function (o) { return o.v === state.account; })[0].l) + '</span>' : '') +
      '<span class="mini-chip">' + esc(state.householder || '세대주 여부 미입력') + '</span>' +
      (state.age == null ? '' : '<span class="mini-chip">만 ' + state.age + '세</span>') +
      (state.marriage ? '<span class="mini-chip">' + esc(MARRIAGE.filter(function (o) { return o.v === state.marriage; })[0].l) + '</span>' : '') +
      SPECIAL_CHECKS.filter(function (o) { return state.special[o.k]; }).map(function (o) {
        return '<span class="mini-chip">' + esc(SPECIAL_SHORT[o.k]) + '</span>';
      }).join('') +
      (state.children && state.children !== '0' ? '<span class="mini-chip">자녀 ' + esc(state.children === '3+' ? '3명+' : state.children + '명') + '</span>' : '');
  }

  /* ───────────────────────── 관심 지역 ───────────────────────── */
  function inInterest(L) {
    /* '전국' 공고(전국 단위 매입임대 등)는 어느 지역을 골라도 보여 준다. */
    return L.region === '전국' || state.interestRegions.indexOf(L.region) !== -1;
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
  /* 관심 지역만 보기·공고 유형을 고르면 개수와 목록 모두 그 안에서 센다. */
  function scoped() {
    if (!regionOnly() && !state.types.length) return evalCache;
    return evalCache.filter(function (e) {
      return (!regionOnly() || inInterest(e.l)) && inTypes(e.l);
    });
  }
  function regionCounts() {
    var out = {};
    LISTINGS.forEach(function (L) { out[L.region] = (out[L.region] || 0) + 1; });
    return out;
  }
  function renderRegionPref() {
    var host = $('#regionPref');
    if (!host) return;
    if (host.classList) host.classList.toggle('is-open', regionPanelOpen);
    var sel = state.interestRegions;
    var rc = regionCounts();
    var inCount = LISTINGS.filter(inInterest).length;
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
        '<p class="rp-help">보고 싶은 시도를 여러 개 고를 수 있어요. 이 브라우저에 저장돼요.</p>' +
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
    LISTINGS.forEach(function (L) {
      if (regionOnly() && !inInterest(L)) return;
      var k = typeOf(L); tc[k] = (tc[k] || 0) + 1;
    });
    var inCount = LISTINGS.filter(function (L) { return (!regionOnly() || inInterest(L)) && inTypes(L); }).length;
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
        '<p class="rp-help">보고 싶은 유형을 여러 개 고를 수 있어요. 고른 유형만 보여 드리고, 이 브라우저에 저장돼요.</p>' +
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
  function appliedCount() { return scoped().filter(function (e) { return isApplied(e.l.id); }).length; }
  /* '신청 완료 숨기기'를 켜면 신청 완료 필터를 뺀 모든 목록·개수에서 뺀다. */
  function visible() {
    var list = scoped();
    if (!state.hideApplied) return list;
    return list.filter(function (e) { return !isApplied(e.l.id); });
  }

  function counts() {
    var ok = 0, open = 0;
    var list = visible();
    list.forEach(function (e) {
      if (e.ok) {
        ok++;
        if (e.status.key === 'open' || e.status.key === 'upcoming') open++;
      }
    });
    var unknown = list.filter(function (e) { return e.unknown; }).length;
    return { ok: ok, excluded: list.length - ok - unknown, unknown: unknown, open: open, total: list.length };
  }

  function conflictMap() {
    var groups = {}, map = {};
    state.favs.forEach(function (id) {
      var L = byId(id);
      if (!L || !L.winnersDate) return;
      (groups[L.winnersDate] = groups[L.winnersDate] || []).push(L);
    });
    Object.keys(groups).forEach(function (k) {
      if (groups[k].length > 1) groups[k].forEach(function (L) { map[L.id] = groups[k]; });
    });
    return { groups: groups, map: map };
  }

  /* 검색: 띄어쓰기·대소문자와 상관없이 공고 이름·지역·주소·관리번호에서 찾는다. */
  function norm(s) { return String(s == null ? '' : s).toLowerCase().replace(/\s+/g, ''); }
  function matchesQuery(L) {
    var q = norm(state.query);
    if (!q) return true;
    return norm([L.name, L.region, L.district, L.houseManageNo, L.id].join(' ')).indexOf(q) !== -1;
  }
  function filterList() {
    return filterListAll().filter(function (row) { return matchesQuery(row.e.l); });
  }
  function filterListAll() {
    var cm = conflictMap();
    if (state.filter === 'applied') {
      return scoped().filter(function (e) { return isApplied(e.l.id); })
        .map(function (e) { return { e: e, conflict: !!cm.map[e.l.id] }; });
    }
    return visible().filter(function (e) {
      if (state.filter === 'eligible') return e.ok;
      if (state.filter === 'excluded') return !e.ok && !e.unknown;
      if (state.filter === 'unknown') return e.unknown;
      if (state.filter === 'special') return e.special.eligible.length > 0;
      if (state.filter === 'fav') return state.favs.indexOf(e.l.id) !== -1;
      if (state.filter === 'new') return isNew(e.l.id);
      return true;
    }).map(function (e) {
      return { e: e, conflict: !!cm.map[e.l.id] };
    });
  }

  function sortList(rows) {
    var s = state.sort;
    var rank = { open: 0, upcoming: 1, closed: 2, unknown: 3 };
    var pin = state.interestRegions.length && state.regionMode === 'first';
    return rows.slice().sort(function (a, b) {
      var A = a.e, B = b.e;
      if (pin) {
        var ia = inInterest(A.l) ? 0 : 1, ib = inInterest(B.l) ? 0 : 1;
        if (ia !== ib) return ia - ib;
      }
      if (s === 'price') {
        var pa = A.l.priceMin, pb = B.l.priceMin;
        if (pa == null && pb == null) return 0;
        if (pa == null) return 1;
        if (pb == null) return -1;
        return pa - pb;
      }
      if (s === 'units') {
        var ua = A.l.units, ub = B.l.units;
        if (ua == null && ub == null) return 0;
        if (ua == null) return 1;
        if (ub == null) return -1;
        return ub - ua;
      }
      if (s === 'announce') {
        var aa = A.l.winnersDate, ba = B.l.winnersDate;
        if (!aa && !ba) return 0;
        if (!aa) return 1;
        if (!ba) return -1;
        return aa < ba ? -1 : aa > ba ? 1 : 0;
      }
      if (s === 'region') {
        var ra0 = A.l.region || '', rb0 = B.l.region || '';
        if (ra0 !== rb0) return ra0 < rb0 ? -1 : 1;
      }
      /* deadline */
      var ra = rank[A.status.key], rb = rank[B.status.key];
      if (ra !== rb) return ra - rb;
      var ea = A.l.applyEnd, eb = B.l.applyEnd;
      if (!ea && !eb) return 0;
      if (!ea) return 1;
      if (!eb) return -1;
      return A.status.key === 'closed' ? (ea < eb ? 1 : -1) : (ea < eb ? -1 : 1);
    });
  }

  /* 카드에는 요약만 보여 준다. 조건별 전체 문장과 근거는 상세(드로어)에 그대로 남긴다. */
  var SHORT = { housing: '주택 수', residence: '거주지', deposit: '예치금', householder: '세대주', age: '나이', marriage: '혼인', target: '신청 대상' };
  function filledCount() {
    return (state.housing ? 1 : 0) + (state.residence ? 1 : 0) + (state.deposit != null ? 1 : 0) + (state.householder ? 1 : 0);
  }
  function missingInputs() {
    var out = [];
    if (!state.housing) out.push('주택 수');
    if (!state.residence) out.push('거주지');
    if (state.deposit == null) out.push('예치금');
    if (!state.householder) out.push('세대주 여부');
    return out;
  }
  /* 카드 한 줄: 이 공고의 특별공급 중 내가 지원할 수 있어 보이는 유형 */
  function specialLine(e) {
    var sp = e.special;
    if (!sp || !sp.eligible.length) return null;
    var names = function (list) { return list.map(function (o) { return o.label; }).join('·'); };
    /* 카드는 짧게: 지원 가능한 특별공급만 카드에 적고, 나머지 안내는 상세 화면에서 보여 준다. */
    return sp.eligible.length ? { t: 'ok', text: '특별공급 지원 가능: ' + names(sp.eligible) } : null;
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
        return { shown: [{ t: 'warn', text: '공고문 원문과 아직 대조하지 않았어요. 자격은 공고문에서 직접 확인해 주세요.' }], extra: 0 };
      }
      if (filledCount() === 0) {
        /* 입력 전 안내는 카드마다 반복하지 않고 목록 위에 한 번만 보여 준다(cardsHint). */
        return { idle: true, shown: [], extra: 0 };
      }
      var shown = [];
      e.checks.forEach(function (r) { if (r.status === 'fail') shown.push({ t: 'no', text: r.label + ': ' + r.text }); });
      var need = e.checks.filter(function (r) { return r.status === 'unknown' && r.needsInput; });
      var open = e.checks.filter(function (r) { return r.status === 'unknown' && !r.needsInput; });
      var pass = e.checks.filter(function (r) { return r.status === 'pass' || r.status === 'not_applicable'; });
      /* 신청 대상은 이름만 적으면 뜻이 전해지지 않아 누구만 되는지 문장으로 보여 준다. */
      open = open.filter(function (r) {
        if (r.key !== 'target' || !r.quote) return true;
        shown.push({ t: 'warn', text: r.text });
        return false;
      });
      if (open.length) shown.push({ t: 'warn', text: '공고문 확인 필요: ' + open.map(function (r) { return SHORT[r.key]; }).join(' · ') });
      if (need.length) shown.push({ t: 'warn', text: '입력하면 확인돼요: ' + need.map(function (r) { return SHORT[r.key]; }).join(' · ') });
      if (pass.length) shown.push({ t: 'ok', text: (pass.length === e.checks.length ? e.checks.length + '가지 조건 모두 부합: ' : '부합: ') + pass.map(function (r) { return SHORT[r.key]; }).join(' · ') });
      if (e.rank && e.rank.status !== 'input' && !e.fails.length) {
        shown.push({ t: e.rank.status === 'first' ? 'ok' : 'info', text: e.rank.text });
      }
      /* 소득·자산은 입력받지 않으므로, 기준이 있는 임대 공고에는 따로 봐야 한다고 적는다. */
      if (e.ok && e.l.category === 'lh_rent' && ((e.l.eligibility || {}).manualChecks || []).some(function (c) { return /소득|자산|자동차/.test(c.label + c.note); })) {
        shown.push({ t: 'info', text: '소득·자산 기준은 비교하지 않았어요. 자세히에서 확인해 주세요.' });
      }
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

  function applyNote(L, st) {
    var bits = [];
    var range = dateRange(L.applyStart, L.applyEnd);
    if (st.key === 'upcoming') {
      if (L.applyStart) {
        bits.push('접수 시작 ' + mdw(L.applyStart) +
          (L.applyEnd && L.applyEnd !== L.applyStart ? ' · 마감 ' + md(L.applyEnd) : ''));
      } else {
        bits.push('접수일 미정');
      }
    } else if (st.key === 'closed') {
      bits.push(range ? '접수 ' + range + ' 마감' : '접수 마감');
    } else if (range) {
      bits.push('접수 ' + range);
      if (st.key === 'open' && st.days === 0) bits.push(isLh(L) ? '오늘 마감' : '오늘 17:30까지');
    }
    var method = applyMethod(L);
    bits.push(method === 'onsite' ? '현장에서만 신청 · 장소와 시간은 공고문 확인' : method === 'post' ? '우편으로만 신청 · 보낼 곳은 공고문 확인'
      : isLh(L) ? 'LH 청약플러스에서 신청 · 접수 방법은 공고문 확인' : siteName(L) + ' 로그인 후 신청');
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
  /* 청약홈 로그인 창을 연 기록. 돌아왔을 때 '신청 마치셨나요?'를 물어본다. */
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

  /* 카드·드로어의 버튼 하나만 상태에 따라 바뀐다: 신청 → 공고 보기(마감·미달) */
  function applyMeta(L, st, ok) {
    var route = applyRoute(L);
    var applyUrl = L.applyUrl || (route ? route.url : '');
    var detailUrl = L.detailUrl || L.applyhomeUrl || '';
    var path = L.applyPath || siteName(L) + ' 청약신청';
    if (!L.verified || L.eligibilityStatus === 'needs_review') {
      return { kind: 'review', label: '자격 확인 필요 · 공고 보기', short: '공고 보기',
        url: detailUrl, path: path, tone: 'wait', note: '신청 자격과 접수 시간을 공고문에서 확인해 주세요.' };
    }
    if (ok && st.key === 'open' && applyUrl) {
      return { kind: 'apply', label: '청약홈 로그인하고 신청하기', short: '청약홈에서 신청 →',
        url: AH_LOGIN, applyUrl: applyUrl, path: path, tone: 'go', note: applyNote(L, st) };
    }
    if (st.key === 'closed') {
      return { kind: 'closed', label: '접수 마감 · 공고 보기', short: '공고 보기',
        url: detailUrl, path: path, tone: 'muted', note: applyNote(L, st) };
    }
    if (ok && st.key === 'upcoming' && applyUrl) {
      return { kind: 'wait', label: '접수 D-' + st.days + ' · 공고 보기',
        short: '접수 D-' + st.days + ' · 공고 보기', url: detailUrl, path: path, tone: 'wait',
        note: applyNote(L, st) };
    }
    if (!ok) {
      return { kind: 'no', label: '입력 조건 확인 · 공고 보기', short: '공고 보기',
        url: detailUrl, path: path, tone: 'muted', note: '' };
    }
    return { kind: 'detail', label: siteName(L) + ' 공고 보기', short: '공고 보기',
      url: detailUrl, path: path, tone: 'muted', note: applyNote(L, st) };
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
    return st.key === 'closed' && !!L.winnersDate && L.winnersDate >= todayISO();
  }

  /* 청약홈 신청 결과는 밖에서 알 수 없어서, 사용자가 직접 '신청 완료'로 표시한다. */
  function appliedMarkHTML(L, st) {
    if (isApplied(L.id)) {
      return '<div class="applied-mark is-on">' +
        '<p class="am-title">✓ ' + esc(md(state.applied[L.id])) + ' 신청 완료로 표시했어요</p>' +
        '<p class="am-text">' + (L.winnersDate ? '당첨자 발표는 <b>' + esc(mdw(L.winnersDate)) + '</b>이에요. ' : '') +
          (isLh(L) ? '결과는 LH 청약플러스 <b>당첨·계약 조회</b>에서 확인할 수 있어요.</p>'
            : '결과는 청약홈 <b>청약당첨조회</b>에서 확인할 수 있어요.</p>') +
        '<button type="button" class="am-btn am-btn--undo" data-applied="' + esc(L.id) + '">표시 취소</button>' +
      '</div>';
    }
    if (!canMarkApplied(L, st)) return '';
    return '<div class="applied-mark">' +
      '<p class="am-title">' + (applyMethod(L) ? '' : siteName(L) + '에서 ') + '신청을 마치셨나요?</p>' +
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
    var method = applyMethod(L);
    return '<p class="apply-fine">' + (method === 'onsite' ? '이 공고는 인터넷으로 신청할 수 없어요. 공고문에 적힌 장소로 서류를 챙겨 직접 가야 해요.'
      : method === 'post' ? '이 공고는 인터넷으로 신청할 수 없어요. 공고문에 적힌 서류를 우편으로 보내야 해요.'
      : '신청·전자서명은 ' + siteName(L) + '에서 본인 인증 후 직접 해야 해요.') + ' 이 앱은 신청을 대신하지 않아요.</p>';
  }

  function applyBoxHTML(e) {
    var L = e.l, st = e.status;
    var cta = applyMeta(L, st, e.ok);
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
        '<span class="apply-cta-label">' + esc(cta.label) + '</span>' +
        (cta.kind === 'apply' ? '<span class="apply-cta-arrow">→</span>' : '') +
      '</a>' +
      (cta.note ? '<p class="apply-note">' + esc(cta.note) + '</p>' : '') +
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
    return { APT: '아파트 분양(APT)', '무순위·잔여세대': '무순위·잔여세대', '불법행위재공급': '불법행위 재공급',
      '임의공급': '임의공급', '공공지원민간임대': '공공지원민간임대' }[L.supplyType] || '';
  }
  function termBtn(term, label) {
    if (!TERMS[term]) return '';
    return '<button type="button" class="term-q" data-term="' + esc(term) + '" aria-label="' + esc((label || term) + ' 뜻 보기') + '">?</button>';
  }
  function typeChipHTML(L) {
    return '<span class="chip chip-type">' + esc(L.supplyType) + termBtn(typeTerm(L), L.supplyType) + '</span>';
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
    if (L.priceMin != null) return E.formatPriceRange(L.priceMin, L.priceMax) || L.priceRange;
    return L.priceNote || (isLh(L) ? '공고문 확인' : '가격 미확인');
  }
  /* 예비입주자 모집은 지금 빈 집이 아니라 대기 순번을 뽑는 수라서 '예비'를 붙인다. */
  function unitsText(L) {
    if (!L.units) return '물량 미확인';
    return (isLh(L) && /예비/.test(L.name) ? '예비 ' : '') + num(L.units) + (L.recruits ? '호 · ' + num(L.recruits) + '명' : '세대');
  }

  function cardHTML(row) {
    var e = row.e, L = e.l, st = e.status;
    var isFav = state.favs.indexOf(L.id) !== -1;
    var applied = isApplied(L.id);
    var rs = reasonsFor(e);

    var chips = (applied ? '<span class="chip chip-done">✓ 신청 완료</span>' : '') +
      (isNew(L.id) && !applied ? '<span class="chip chip-new">NEW</span>' : '') +
      '<span class="chip chip-region">' + esc(L.region) + '</span>' +
      typeChipHTML(L) +
      (isLh(L) || L.lhUrl ? '<span class="chip chip-src">LH</span>' : '') +
      (applyMethod(L) ? '<span class="chip chip-method">' + (applyMethod(L) === 'post' ? '우편접수' : '현장접수') + '</span>' : '');
    if (row.conflict) chips += '<span class="chip chip-warn">발표일 중복</span>';
    if (!L.verified) chips += '<span class="chip chip-muted">원문 미확인</span>';
    else if (L.eligibility && L.eligibility.state === 'auto' && e.reviewUsable) chips += '<span class="chip chip-auto">AI 공고문 분석</span>';

    var price = priceText(L);
    var priceLabel = L.priceLabel || '분양가';
    var units = unitsText(L);
    var dep = depositLabel(e) || (accountOnly(e) ? '가입만' : L.requiredDeposit == null ? '확인 필요' : L.requiredDeposit > 0 ? num(L.requiredDeposit) + '만' : '없음');

    var reasonsHTML = rs.shown.map(function (r) {
      var ico = r.t === 'no' ? '✕' : r.t === 'warn' ? '!' : r.t === 'info' ? 'i' : '✓';
      return '<li class="r-' + r.t + '"><span class="r-ico">' + ico + '</span><span>' + esc(r.text) + '</span></li>';
    }).join('');
    if (rs.extra > 0) reasonsHTML += '<li class="r-more">외 ' + rs.extra + '가지 조건</li>';

    var announce = L.winnersDate ? '발표 <b>' + mdw(L.winnersDate) + '</b>' : /선착순/.test(L.name) ? '선착순 · 발표 없음' : '발표일 미정';
    var cta = applyMeta(L, st, e.ok);
    var applyRow = applied
      ? '<p class="card-applied">✓ ' + esc(md(state.applied[L.id])) + ' 신청 완료로 표시했어요' +
        (L.winnersDate ? ' · 발표 ' + esc(mdw(L.winnersDate)) : '') + '</p>'
      : cta.kind === 'apply'
      ? '<a class="card-apply" data-apply data-ah-login="' + esc(L.id) + '" href="' + esc(cta.url) + '" target="' + AH_WIN + '"' +
        ' aria-label="' + esc(L.name) + ' — 청약홈에서 신청">청약홈에서 신청하기 <b>→</b></a>'
      : '';

    return '' +
      '<article class="card' + (isFav ? ' is-fav' : '') + (applied ? ' is-applied' : '') + '" data-id="' + esc(L.id) + '" tabindex="0" role="button" ' +
      'aria-label="' + esc(L.name) + ' 상세 보기">' +
        '<div class="card-top">' +
          '<div class="card-chips">' + chips + '</div>' +
          '<span class="' + ddayClass(st) + '">' + esc(st.label) + '</span>' +
        '</div>' +
        '<h3 class="card-name">' + esc(L.name) + '</h3>' +
        '<p class="card-loc">' + esc(L.region) + ' ' + esc(L.district || '') + '</p>' +
        '<div class="card-facts">' +
          '<div class="card-fact"><span>' + esc(priceLabel) + '</span><b>' + esc(price) + '</b></div>' +
          '<div class="card-fact"><span>물량</span><b>' + esc(units) + '</b></div>' +
          '<div class="card-fact"><span>예치금</span><b>' + esc(dep) + '</b></div>' +
        '</div>' +
        '<div class="card-verdict">' +
          '<span class="verdict ' + (rs.idle ? 'verdict-idle' : e.unknown ? 'verdict-review' : e.ok ? 'verdict-ok' : 'verdict-no') + '">' +
            (rs.idle ? '조건 입력 전' : e.unknown ? '! 자격 확인 필요' : e.ok ? '✓ 입력 조건 부합' : '✕ 입력 조건 미달') +
          '</span>' +
        '</div>' +
        (reasonsHTML ? '<ul class="reasons">' + reasonsHTML + '</ul>' : '') +
        applyRow +
        '<div class="card-foot">' +
          '<span class="card-announce">' + announce + '</span>' +
          '<div class="card-actions">' +
            '<button type="button" class="fav" data-fav="' + esc(L.id) + '" aria-pressed="' + isFav + '">' +
              '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5l-1.6-1.45C5.4 14.5 2.5 11.9 2.5 8.7 2.5 6.1 4.5 4 7.1 4c1.5 0 2.9.7 3.9 1.9C12 4.7 13.4 4 14.9 4 17.5 4 19.5 6.1 19.5 8.7c0 3.2-2.9 5.8-7.9 10.35L12 20.5z"/></svg>' +
              '관심' +
            '</button>' +
            (applied || canMarkApplied(L, st)
              ? '<button type="button" class="mark-applied" data-applied="' + esc(L.id) + '" aria-pressed="' + applied + '"' +
                ' aria-label="' + esc(L.name) + (applied ? ' 신청 완료 표시 취소' : ' 신청 완료로 표시') + '">' +
                (applied ? '✓ 신청함' : '신청했어요') + '</button>'
              : '') +
            '<span class="detail-btn" aria-hidden="true">자세히 →</span>' +
          '</div>' +
        '</div>' +
      '</article>';
  }

  function renderResults() {
    var c = counts();
    var labels = { new: '새 공고', all: '전체 공고', eligible: '입력 조건 부합', excluded: '입력 조건 미달', unknown: '자격 확인 필요', special: '특별공급 지원 가능', fav: '관심 공고', applied: '신청 완료' };
    var nSpecial = visible().filter(function (e) { return e.special.eligible.length > 0; }).length;
    if (state.filter === 'special' && !nSpecial) state.filter = 'all';
    var nApplied = appliedCount();
    if (state.filter === 'applied' && !nApplied) state.filter = 'all';
    var nNew = newCount();
    if (state.filter === 'new' && !nNew) state.filter = 'all';
    $('#eligibleHead').textContent = labels[state.filter] || '전체 공고';
    $('#eligibleCount').textContent = filterList().length;
    $('#resultsSub').innerHTML =
      /* 건수는 바로 아래 탭에 있으니 여기서는 범위와 주의만 한 줄로 */
      '공고문 대조 ' + scoped().filter(function (e) { return e.reviewUsable; }).length + '/' + c.total + '건 · 최종 자격은 공고문에서 확인' +
      (regionOnly() ? ' · 관심 지역 ' + esc(state.interestRegions.join('·')) + '만' : '') +
      (state.types.length ? ' · ' + esc(state.types.map(typeLabel).join('·')) + '만' : '') +
      (nApplied && state.filter !== 'applied'
        ? '<br><button type="button" class="hide-applied" data-hide-applied aria-pressed="' + state.hideApplied + '">' +
          (state.hideApplied ? '숨긴 신청 완료 ' + nApplied + '건 다시 보기' : '신청 완료 ' + nApplied + '건 목록에서 숨기기') + '</button>'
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

    var rows = sortList(filterList());
    var host = $('#cards');
    if (!rows.length) {
      host.innerHTML = state.query ? searchEmptyHTML() : emptyHTML();
    } else {
      host.innerHTML = cardsHintHTML(rows) + rows.map(cardHTML).join('');
    }
    var clr = $('#searchClear');
    if (clr) clr.hidden = !state.query;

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
      '<p>내 조건을 입력하면 주택 수·거주지·예치금·세대주 요건을 공고마다 공고문과 비교해 드려요.</p></div>';
  }
  function searchEmptyHTML() {
    return '<div class="empty"><div class="empty-emoji">🔍</div>' +
      '<p class="empty-title">‘' + esc(state.query) + '’ 검색 결과가 없어요</p>' +
      '<p class="empty-copy">단지 이름의 일부나 시·도 이름(예: 세종, 경기)으로 찾아보세요.' +
      (state.filter !== 'all' ? '<br>지금은 위에서 고른 탭 안에서만 찾고 있어요.' : '') + '</p>' +
      '<button type="button" class="empty-btn" data-search-clear>검색어 지우기</button></div>';
  }

  function condSummary() {
    var out = [state.housing, state.residence, state.deposit == null ? '' : '예치금 ' + moneyChip(state.deposit), state.householder];
    if (state.age != null) out.push('만 ' + state.age + '세');
    return out.filter(Boolean).join(' · ');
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
    var miss = missingInputs();
    var text = miss.length
      ? '<span class="cg-step">' + (4 - miss.length) + '/4 입력</span> 남은 조건: ' + esc(miss.join(', '))
      : '<span class="cg-step cg-done">4/4 입력</span> 조건 부합 ' + c.ok + '건 · 확인 필요 ' + c.unknown + '건';
    var btn = miss.length || !c.ok ? '공고 보기 ↓' : '맞는 공고 ' + c.ok + '건 보기 ↓';
    var goBtn = '<button type="button" class="cg-btn" data-go-results="' + (miss.length || !c.ok ? 'all' : 'eligible') + '">' + btn + '</button>';
    if (condCollapsed()) {
      /* 접혀 있을 때: 입력 전이면 '조건 입력하기'가 주 버튼, 다 넣었으면 맞는 공고 보기가 주 버튼 */
      var openBtn = '<button type="button" class="' + (miss.length === 4 ? 'cg-btn' : 'cg-btn cg-btn--ghost') + '" data-cond-open>' +
        (miss.length === 4 ? '내 조건 입력하고 맞는 공고 찾기' : '조건 수정하기') + '</button>';
      if (!miss.length) {
        /* 다 입력했으면 접힌 카드는 한 줄 요약만. 목록이 바로 아래에 있고, 고칠 땐 '펼치기' */
        host.innerHTML = '<p class="cg-text cg-summary"><span class="cg-step cg-done">4/4</span> ' + esc(condSummary()) + '</p>' +
          '<p class="cg-text">조건 부합 <b>' + c.ok + '건</b> · 확인 필요 ' + c.unknown + '건</p>';
        return;
      }
      host.innerHTML = '<p class="cg-text">' + text + '</p>' + '<div class="cg-row">' + openBtn + '</div>';
      return;
    }
    host.innerHTML = '<p class="cg-text">' + text + '</p>' + goBtn;
  }

  /* 4가지 조건을 처음 다 채운 순간, 사용자가 필터를 고른 적이 없으면 부합 공고부터 보여 준다 */
  var filterTouched = false;
  var wasComplete = false;
  function maybeFocusEligible() {
    var complete = filledCount() === 4;
    if (complete && !wasComplete && !filterTouched && state.filter === 'all') {
      var ok = scoped().filter(function (e) { return e.ok; }).length;
      if (ok) state.filter = 'eligible';
    }
    wasComplete = complete;
  }

  function emptyHTML() {
    if (state.filter === 'all' && state.types.length) {
      return '<div class="empty"><div class="empty-emoji">🏠</div>' +
        '<p class="empty-title">고른 유형의 공고가 없어요</p>' +
        '<p class="empty-copy">' + esc(state.types.map(typeLabel).join('·')) +
        (regionOnly() ? ' 공고가 관심 지역에 생기면' : ' 공고가 생기면') + ' 여기에 보여 드려요.</p>' +
        '<button type="button" class="empty-btn" data-type-clear>모든 유형 보기</button></div>';
    }
    if (state.filter === 'all' && state.interestRegions.length && state.regionMode === 'only') {
      return '<div class="empty"><div class="empty-emoji">📍</div>' +
        '<p class="empty-title">관심 지역에 올라온 공고가 없어요</p>' +
        '<p class="empty-copy">' + esc(state.interestRegions.join('·')) + ' 공고가 생기면 여기에 보여 드려요.</p>' +
        '<button type="button" class="empty-btn" data-region-mode="first">다른 지역도 같이 보기</button></div>';
    }
    if (state.filter === 'all' || state.filter === 'unknown') {
      return '<div class="empty"><p class="empty-title">표시할 공고가 없어요</p><p class="empty-copy">갱신 상태와 청약홈 공고를 확인해 주세요.</p></div>';
    }
    if (state.filter === 'fav') {
      return '<div class="empty"><div class="empty-emoji">🤍</div>' +
        '<p class="empty-title">아직 담은 공고가 없어요</p>' +
        '<p class="empty-copy">카드의 <b>관심</b>을 눌러 두면<br>발표일이 겹치는지 한 번에 확인해 드려요.</p></div>';
    }
    if (state.filter === 'excluded') {
      return '<div class="empty"><div class="empty-emoji">🎉</div>' +
        '<p class="empty-title">조건 미달 공고가 없어요</p>' +
        '<p class="empty-copy">지금 조건으로 전국 공고를 모두 검토했어요.</p></div>';
    }
    return '<div class="empty"><div class="empty-emoji">🔍</div>' +
      '<p class="empty-title">지금 조건에 맞는 공고가 없어요</p>' +
      '<p class="empty-copy">입력값과 원문 검토 범위를 확인해 주세요.<br>확인 필요 탭에서 미확인 조건을 볼 수 있어요.</p>' +
      '<button type="button" class="empty-btn" data-edit-cond>조건 바꾸기</button></div>';
  }

  /* 다시 찾아올 이유: 관심 공고의 오늘·내일 일정과 지난 방문 뒤 새 공고를 목록 맨 위에 알려 준다. */
  function favAlerts() {
    var out = [];
    var today = startOfToday();
    state.favs.forEach(function (id) {
      var L = byId(id);
      if (!L || isApplied(id)) return;
      var st = statusOf(L);
      if (st.key === 'open' && st.days <= 1) out.push({ L: L, when: st.days === 0 ? '오늘 마감' : '내일 마감', rank: st.days });
      else if (st.key === 'upcoming' && st.days <= 1) out.push({ L: L, when: st.days === 0 ? '오늘 접수 시작' : '내일 접수 시작', rank: st.days + 0.5 });
      var wd = L.winnersDate ? parseDate(L.winnersDate) : null;
      if (wd && diffDays(wd, today) === 0) out.push({ L: L, when: '오늘 당첨자 발표', rank: 0.2 });
    });
    return out.sort(function (a, b) { return a.rank - b.rank; });
  }
  function renderAlerts(nNew) {
    var host = $('#alertBanner');
    if (!host) return;
    var html = '';
    var items = favAlerts();
    if (items.length) {
      html += '<div class="alert-band alert-band--due" role="status">' +
        '<span class="ab-ico" aria-hidden="true">⏰</span>' +
        '<div class="ab-body"><p class="ab-title">관심 공고 일정이 코앞이에요</p>' +
        items.slice(0, 3).map(function (it) {
          return '<p class="ab-item"><b>' + esc(it.when) + '</b> ' + esc(it.L.name) + '</p>';
        }).join('') +
        (items.length > 3 ? '<p class="ab-item ab-more">외 ' + (items.length - 3) + '건</p>' : '') +
        '</div>' +
        '<button type="button" class="ab-btn" data-filter="fav">보기</button></div>';
    } else if (state.favs.length) {
      html += '<div class="alert-band alert-band--cal">' +
        '<span class="ab-ico" aria-hidden="true">🔔</span>' +
        '<div class="ab-body"><p class="ab-title">관심 공고 ' + state.favs.length + '건, 마감 전날 알림 받기</p>' +
        '<p class="ab-item">캘린더에 넣으면 접수 시작·마감 전날 오전 9시에 휴대폰 알림이 와요.</p></div>' +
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
        return '<p class="overlap-item"><b>' + mdw(k) + '</b> ' + esc(names.join(' · ')) +
          ' — 중복신청 제한과 예외를 각 공고문에서 확인하세요.</p>';
      }).join('');
      host.innerHTML = '<div class="overlap" role="status">' +
        '<span class="overlap-ico">!</span>' +
        '<div class="overlap-body">' +
          '<p class="overlap-title">당첨자 발표일이 겹칩니다 — 중복신청 제한 확인</p>' +
          '<div class="overlap-list">' + rows + '</div>' +
        '</div></div>';
      return;
    }
    if (state.favs.length >= 2) {
      host.innerHTML = '<div class="overlap overlap-ok" role="status">' +
        '<span class="overlap-ico">✓</span>' +
        '<div class="overlap-body">' +
          '<p class="overlap-title">관심 ' + state.favs.length + '곳 — 발표일이 모두 달라요</p>' +
          '<p class="overlap-item">발표일이 달라도 신청·당첨 제한이 있을 수 있어요. 각 공고문의 제한과 예외를 확인하세요.</p>' +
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
    $('#ibSub').textContent = conflictCount
      ? '발표일 겹침 ' + conflictCount + '쌍 — 확인이 필요해요'
      : '발표일이 겹치는 공고가 없어요';
  }

  /* ───────────────────────── 드로어 ───────────────────────── */
  function timelineHTML(L, st) {
    var wd = L.winnersDate ? parseDate(L.winnersDate) : null;
    var wdLeft = wd ? diffDays(wd, startOfToday()) : null;
    var rows = [
      { k: '모집공고', v: L.announceDate ? md(L.announceDate) : '공고문 확인', side: '' },
      { k: '접수', v: L.applyDates || '공고문 확인', side: st.key === 'closed' ? '마감' : (L.applyStart ? md(L.applyStart) + '~' + md(L.applyEnd) : '') },
      { k: '당첨자 발표', v: L.winnersDate ? mdw(L.winnersDate) : '발표일 미정',
        side: wdLeft === null ? '' : (wdLeft < 0 ? '발표 완료' : wdLeft === 0 ? '오늘 발표' : 'D-' + wdLeft) },
      { k: '계약', v: L.contractStart ? mdw(L.contractStart) : '공고문 확인', side: L.contractStart ? '발표 후' : '' },
      { k: '입주', v: L.moveIn || '공고문 확인', side: '' }
    ];
    return rows.map(function (r) {
      return '<div class="d-tl-row"><span class="d-tl-label">' + r.k + '</span>' +
        '<span class="d-tl-value">' + esc(r.v) + '</span>' +
        '<span class="d-tl-side">' + esc(r.side) + '</span></div>';
    }).join('');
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

  function typesHTML(L) {
    if (isLh(L)) return supplyHTML(L);
    if (!L.types || !L.types.length) {
      return '<p class="fund-note">' + esc(L.priceRange || '공급 금액은 공고문·사업주체 문의로 확인해야 합니다.') + '</p>';
    }
    return '<table class="d-table"><thead><tr><th>주택형</th><th>공급 금액(최고가)</th></tr></thead><tbody>' +
      L.types.map(function (t) {
        return '<tr><td>' + esc(t.label) + '</td><td>' + esc(E.formatManwon(t.price)) + '</td></tr>';
      }).join('') + '</tbody></table>';
  }

  function evidenceHTML(L) {
    if (L.eligibility && L.eligibility.state === 'auto') {
      var a = L.eligibility;
      return (a.summary ? '<p class="review-summary">' + esc(a.summary) + '</p>' : '') +
        '<p class="review-meta">AI가 공고문을 분석한 결과예요 · 분석일 ' + esc(String(a.analyzedAt || '').slice(0, 10)) +
        ' · 근거 문장은 공고문 원문과 대조했어요</p>' +
        '<p class="review-meta">틀릴 수 있으니 신청 전에 근거 쪽을 한 번 열어 확인해 주세요. 소득·자산·나이·재당첨 제한 등은 아래 추가 확인 사항을 보세요.</p>';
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

  function conditionChecksHTML(e) {
    var labels = { pass: '입력 조건 부합', fail: '입력 조건 미달', unknown: '확인 필요', not_applicable: '해당 요건 없음' };
    return '<ul class="condition-checks">' + (e.checks || []).map(function (r) {
      var source = r.quote ? '<blockquote>' + esc(r.quote) + '</blockquote>' : '';
      if (r.page && r.sourceUrl) source += '<a href="' + esc(r.sourceUrl + '#page=' + r.page) + '" target="_blank" rel="noopener">공고문 ' + r.page + '쪽에서 확인 ↗</a>';
      return '<li class="condition-check condition-check--' + r.status + '"><div class="check-heading"><b>' + esc(r.label) + '</b><span>' + labels[r.status] + '</span></div><p>' + esc(r.text) + '</p>' + source + '</li>';
    }).join('') + rankHTML(e) + '</ul>';
  }

  /* 1순위 가입 기간은 자격 '미달'과 달라 조건 목록 끝에 따로 적는다. */
  function rankHTML(e) {
    var k = e.rank;
    if (!k) return '';
    var label = { first: '기간 충족', second: '2순위', unknown: '확인 필요', input: '입력 전' }[k.status];
    var tone = { first: 'pass', second: 'not_applicable', unknown: 'unknown', input: 'not_applicable' }[k.status];
    var url = (e.l.eligibility || {}).sourceUrl;
    return '<li class="condition-check condition-check--' + tone + '"><div class="check-heading"><b>1순위 통장 가입 기간' + termBtn('1순위·2순위') + '</b><span>' + label + '</span></div><p>' + esc(k.text) + '</p>' +
      (k.quote ? '<blockquote>' + esc(k.quote) + '</blockquote>' : '') +
      (k.page && url ? '<a href="' + esc(url + '#page=' + k.page) + '" target="_blank" rel="noopener">공고문 ' + k.page + '쪽에서 확인 ↗</a>' : '') + '</li>';
  }

  function specialHTML(e) {
    var sp = e.special;
    var labels = { pass: '지원 가능해 보여요', fail: '해당 안 됨', unknown: '확인 필요' };
    var intro = '<p class="sp-intro">특별공급' + termBtn('특별공급') + '은 신혼부부·다자녀처럼 정해진 사람만 따로 신청하는 물량이에요. ' +
      '아래는 내 조건으로 본 결과이고, 소득·자산 기준은 공고문에 적힌 대로 보여 드려요.</p>';
    if (!sp.offered.length) {
      var msg = sp.absent.length && !sp.unknown.length ? '이 공고에는 특별공급이 없어요.'
        : '이 공고의 특별공급 정보를 아직 확인하지 못했어요. 공고문에서 특별공급 유형을 확인해 주세요.';
      if (e.l.category && e.l.category !== 'apt' && !e.l.specialUnits && !sp.absent.length) msg = '이 공고 유형은 보통 특별공급 없이 한 번에 모집해요. 자세한 건 공고문을 확인해 주세요.';
      return '<section class="d-sec"><h3 class="d-sec-title">특별공급</h3><p class="sp-none">' + esc(msg) + '</p></section>';
    }
    var items = sp.offered.map(function (o) {
      var rows = o.rows.map(function (r) {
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
    return '<section class="d-sec">' +
      '<h3 class="d-sec-title">특별공급</h3>' + intro +
      '<ul class="condition-checks">' + items + '</ul>' + extra +
      '<p class="sp-none">특별공급은 원칙적으로 한 세대가 평생 한 번만 당첨될 수 있어요. 최종 자격은 공고문과 청약홈에서 확인하세요.</p>' +
    '</section>';
  }

  function drawerHTML(e) {
    var L = e.l, st = e.status;
    var isFav = state.favs.indexOf(L.id) !== -1;
    var verdictLines = (e.ok ? e.passes : e.fails).slice(0, 5).map(function (x) {
      var line = typeof x === 'string' ? x : x.text;
      return '<p class="dv-line">' + (e.ok ? '✓ ' : '✕ ') + esc(line) + '</p>';
    }).join('');
    var warnLines = e.warns.length
      ? '<div class="d-tip">' + e.warns.map(function (w) { return '· ' + esc(w); }).join('<br>') + '</div>'
      : '';

    var depositCell = depositLabel(e) ? esc(depositLabel(e) + (depositLabel(e) === '지역별 기준' ? ' (거주지를 선택하면 계산해요)' : ' 원 (내 거주지·가장 작은 주택형 기준)'))
      : accountOnly(e) ? '청약통장 가입만 하면 돼요 (금액 무관)'
      : L.requiredDeposit == null ? '공고문 확인 필요' : L.requiredDeposit > 0
      ? num(L.requiredDeposit) + '만 원' + (state.deposit < L.requiredDeposit * 10000
        ? ' <b style="color:var(--no)">(부족 ' + moneyLabel(L.requiredDeposit * 10000 - state.deposit) + ')</b>' : ' (충족)')
      : '요건 없음';

    var sourceLinks = '';
    if (L.pdfUrl) sourceLinks += '<a class="d-link" href="' + esc(L.pdfUrl) + '" target="_blank" rel="noopener">입주자모집공고문 PDF 열기 ↗</a>';
    if (L.detailUrl) {
      sourceLinks += '<a class="d-link" href="' + esc(L.detailUrl) + '" target="_blank" rel="noopener">' + siteName(L) + ' 공고 상세 ↗</a>';
    } else if (isLh(L)) {
      sourceLinks += '<a class="d-link" href="https://apply.lh.or.kr/lhapply/apply/wt/wrtanc/selectWrtancList.do?mi=1026" target="_blank" rel="noopener">LH 청약플러스에서 공고 검색 ↗</a>';
    } else {
      sourceLinks += '<a class="d-link" href="https://www.applyhome.co.kr/ai/aia/selectAPTLttotPblancListView.do" target="_blank" rel="noopener">청약홈에서 공고 검색 ↗</a>';
    }
    /* 청약홈 공고와 같은 LH 공고가 있으면 LH 쪽 공고 페이지도 함께 건다. */
    if (L.lhUrl) {
      sourceLinks += '<a class="d-link" href="' + esc(L.lhUrl) + '" target="_blank" rel="noopener">LH 청약플러스 공고 ↗</a>';
    }
    if (L.applyUrl) {
      sourceLinks += '<a class="d-link" href="' + esc(L.applyUrl) + '" target="_blank" rel="noopener">청약신청 화면 ↗</a>';
    }

    return '' +
      '<div class="drawer-head">' +
        '<div class="drawer-head-top">' +
          '<div class="card-chips">' +
            (isApplied(L.id) ? '<span class="chip chip-done">✓ 신청 완료</span>' : '') +
            '<span class="chip chip-region">' + esc(L.region) + '</span>' +
            typeChipHTML(L) +
            '<span class="' + ddayClass(st) + '">' + esc(st.label) + '</span>' +
          '</div>' +
          '<button type="button" class="drawer-close" id="drawerClose" aria-label="닫기">✕</button>' +
        '</div>' +
        '<h2 class="drawer-title" id="drawerTitle">' + esc(L.name) + '</h2>' +
        '<p class="drawer-loc">' + esc(L.region) + ' ' + esc(L.district || '') + ' · ' +
          esc(unitsText(L)) + '</p>' +
        '<div class="drawer-verdict ' + (e.unknown ? 'review' : e.ok ? 'ok' : 'no') + '">' +
          '<p class="dv-title">' + (e.unknown ? '! 신청 자격 확인 필요' : e.ok ? '✓ 입력 조건 부합 · 추가 자격 확인 필요' : '✕ 입력 조건 ' + e.fails.length + '가지 미달') + '</p>' +
          verdictLines +
        '</div>' +
      '</div>' +
      '<div class="drawer-body-inner">' +
        applyBoxHTML(e) +
        lhSummaryHTML(L) +
        '<section class="d-sec">' +
          '<h3 class="d-sec-title">입력 조건별 확인 결과</h3>' +
          conditionChecksHTML(e) +
        '</section>' +
        specialHTML(e) +
        '<section class="d-sec">' +
          '<h3 class="d-sec-title">공고문 원문 근거</h3>' +
          evidenceHTML(L) +
          warnLines +
        '</section>' +
        '<section class="d-sec">' +
          '<h3 class="d-sec-title">일정</h3>' +
          '<div class="d-timeline">' + timelineHTML(L, st) + '</div>' +
        '</section>' +
        '<section class="d-sec">' +
          '<h3 class="d-sec-title">' + (isLh(L) ? '금액과 물량' : '공급 금액') + '</h3>' +
          typesHTML(L) +
        '</section>' +
        '<section class="d-sec">' +
          '<h3 class="d-sec-title">신청 전 확인</h3>' +
          '<dl class="d-dl">' +
            '<div class="d-dl-row"><dt>주택 수 요건</dt><dd>' + esc(L.housingRequirement) + '</dd></div>' +
            '<div class="d-dl-row"><dt>청약통장 예치금</dt><dd>' + depositCell + '</dd></div>' +
            '<div class="d-dl-row"><dt>예치금 기준</dt><dd>' + esc(L.depositNote || '') + '</dd></div>' +
            '<div class="d-dl-row"><dt>거주지 요건</dt><dd>' +
              esc(L.residenceRequirement) + (L.eligibleRegions && L.eligibleRegions.length && L.residenceRequirement !== '전국'
                ? ' — ' + esc(regionLabel(L.eligibleRegions)) : '') +
              (L.priorityRegions && L.priorityRegions.length ? ' (우선 ' + esc(regionLabel(L.priorityRegions)) + ')' : '') +
            '</dd></div>' +
            '<div class="d-dl-row"><dt>세대주 조건</dt><dd>' +
              (L.householderOnly === true ? '무주택세대의 세대주만 가능'
                : L.householderOnly === false ? '세대주·세대원 모두 가능' : '공고문 확인') + '</dd></div>' +
            '<div class="d-dl-row"><dt>시행·시공</dt><dd>' + esc(L.builder || '—') + '</dd></div>' +
            '<div class="d-dl-row"><dt>문의처</dt><dd>' + esc(L.tel || '—') + '</dd></div>' +
          '</dl>' +
        '</section>' +
        '<section class="d-sec">' +
          '<h3 class="d-sec-title">원문 보기</h3>' +
          '<div class="d-links">' + sourceLinks + '</div>' +
          '<p class="d-source">출처 · ' + (isLh(L) ? 'LH 청약플러스(apply.lh.or.kr) · ' + esc(L.source)
            : '청약홈(applyhome.co.kr) ' + esc(L.source) + (L.lhUrl ? ' · LH 청약플러스 공고와 같은 단지' : '')) +
            '<br>최종 자격과 일정은 공고문 원문으로 확인하세요.</p>' +
        '</section>' +
      '</div>' +
      '<div class="drawer-actions">' +
        '<button type="button" class="btn-secondary" id="drawerFav" aria-pressed="' + isFav + '">' +
          (isFav ? '관심 담김 ✓' : '관심 담기') + '</button>' +
        '<button type="button" class="btn-secondary" id="drawerCal" aria-label="캘린더에 추가">캘린더</button>' +
        (applyMeta(L, st, e.ok).kind === 'apply'
          ? '<button type="button" class="btn-primary" data-ah-login="' + esc(L.id) + '">청약홈 로그인 →</button>'
          : '<a class="btn-primary" href="' + esc(applyMeta(L, st, e.ok).url) + '" target="_blank" rel="noopener">' +
            esc(applyMeta(L, st, e.ok).short) + '</a>') +
      '</div>';
  }

  function openDrawer(id) {
    var e = null;
    for (var i = 0; i < evalCache.length; i++) if (evalCache[i].l.id === id) { e = evalCache[i]; break; }
    if (!e) return;
    lastFocus = document.activeElement;
    var d = $('#drawer');
    d.innerHTML = drawerHTML(e);
    d.setAttribute('data-id', id);
    d.scrollTop = 0;
    d.hidden = false;
    $('#backdrop').hidden = false;
    document.body.style.overflow = 'hidden';
    var close = $('#drawerClose');
    if (close) close.focus();
  }

  function closeDrawer() {
    var d = $('#drawer');
    if (d.hidden) return;
    d.hidden = true;
    d.innerHTML = '';
    d.removeAttribute('data-id');
    $('#backdrop').hidden = true;
    document.body.style.overflow = '';
    if (lastFocus && lastFocus.focus) lastFocus.focus();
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
    renderResults();
    var d = $('#drawer');
    if (d.getAttribute('data-id') === id) {
      var e2 = null;
      for (var i = 0; i < evalCache.length; i++) if (evalCache[i].l.id === id) { e2 = evalCache[i]; break; }
      if (e2) {
        var scroll = d.scrollTop;
        d.innerHTML = drawerHTML(e2);
        d.scrollTop = scroll;
      }
    }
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

  function copyText(text) {
    var done = function () { toast('공고명을 복사했어요'); };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () { toast(text); });
        return;
      }
    } catch (e) { /* 아래로 */ }
    toast(text);
  }

  /* ───────────────────────── 관심 ───────────────────────── */
  function toggleFav(id) {
    var i = state.favs.indexOf(id);
    if (i === -1) state.favs.push(id);
    else state.favs.splice(i, 1);
    save();
    renderResults();
    return state.favs.indexOf(id) !== -1;
  }

  /* ───────────────────────── 캘린더 ───────────────────────── */
  function exportCalendar(list, filename) {
    var withDates = list.filter(function (L) { return L.applyStart || L.applyEnd || L.winnersDate; });
    if (!withDates.length) { toast('캘린더에 넣을 일정이 없어요'); return; }
    var ics = E.buildICS(withDates);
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
      var sp = ev.target.closest('[data-sp]');
      if (sp) {
        var spk = sp.getAttribute('data-sp');
        if (state.special[spk]) delete state.special[spk]; else state.special[spk] = true;
        save(); refresh();
        return;
      }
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
        if (state[key] !== val) { state[key] = val; save(); refresh(); }
        return;
      }

      var reg = ev.target.closest('[data-region]');
      if (reg) {
        var rv = reg.getAttribute('data-region');
        if (state.residence !== rv) { state.residence = rv; save(); refresh(); }
        return;
      }

      var dep = ev.target.closest('[data-dep]');
      if (dep) {
        setDeposit(Number(dep.getAttribute('data-dep')));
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
      if (card) { openDrawer(card.getAttribute('data-id')); return; }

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
          var e2 = null;
          for (var i = 0; i < evalCache.length; i++) if (evalCache[i].l.id === id) { e2 = evalCache[i]; break; }
          if (e2) {
            var scroll = $('#drawer').scrollTop;
            $('#drawer').innerHTML = drawerHTML(e2);
            $('#drawer').setAttribute('data-id', id);
            $('#drawer').scrollTop = scroll;
          }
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
      renderResults();
    });

    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') { if (termAnchor) hideTerm(); else closeDrawer(); }
      if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.classList && ev.target.classList.contains('card')) {
        ev.preventDefault();
        openDrawer(ev.target.getAttribute('data-id'));
      }
    });
  }

  /* ───────────────────────── 시작 ───────────────────────── */
  function boot(data) {
    LISTINGS = data.listings || [];
    META = data.meta || {};
    if (!Array.isArray(data.listings)) throw new Error('공고 데이터 형식 오류');

    $('#hdrCount').textContent = LISTINGS.length;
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
    state.favs = state.favs.filter(function (id) { return !!byId(id); });
    Object.keys(state.applied).forEach(function (id) { if (!byId(id)) delete state.applied[id]; });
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
    resumePending();
    applyVisit = loadVisit();
    if (!applyVisit) setVisit(null);
    maybeAskApplied();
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

  function fail(msg) {
    $('#cards').innerHTML = '<div class="empty"><div class="empty-emoji">⚠️</div>' +
      '<p class="empty-title">공고 데이터를 불러오지 못했어요</p>' +
      '<p class="empty-copy">' + esc(msg) + '<br>로컬 서버에서 열어 주세요: <b>python3 -m http.server</b></p></div>';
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
        fail('data/listings.json 을 읽을 수 없습니다 (' + e.message + ')');
      });
  }
})();

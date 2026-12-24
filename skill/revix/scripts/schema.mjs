// 제출 문서의 형식 규칙. 클라이언트(check/submit)와 서버가 같은 파일을 쓴다.
// 통과한 값만 허용 목록 방식으로 새 객체에 담아 돌려주므로, 모르는 필드는 저장되지 않는다.

export const KINDS = { new: '신규', change: '변경', fix: '수정', remove: '삭제' };
export const SPEC_STATUS = { match: '명세 일치', updated: '명세 반영', mismatch: '명세 불일치' };
// 이유를 어디서 확인했는지. '추측'은 일부러 두지 않는다. 근거가 없으면 개발자에게 물어야 한다.
export const SOURCES = { developer: '개발자 답변', commit: '커밋 메시지', spec: '기능 명세서', request: '요청 문서' };

// 화면 이미지가 없는 까닭. 그냥 비워 두면 빠뜨린 것인지 원래 없는 것인지 나중에 알 수 없다.
export const NO_SHOT = { none: '화면 없는 기능', same: '화면 동일 (동작만 변경)', absent: '해당 시점에 화면 없음', blocked: '화면 캡처 불가' };
export const NO_SCREEN = '화면 없음';
// 규칙을 묶는 이름. 읽는 사람에게는 핵심(core)만 먼저 펼쳐 보여준다.
export const RULE_KINDS = { core: '이렇게 동작한다', block: '저장이 막히거나 경고가 나올 때', use: '화면에서 할 수 있는 일', access: '권한과 변경 이력' };

const LIMIT = { changes: 100, items: 30, files: 5000, commits: 1000, features: 500, rules: 50, daily: 2000 };

// 커밋을 같은 것으로 볼지 비교할 때 쓰는 값. 스킬과 서버가 같은 방법으로 다듬어야 두 번 세지 않는다.
export const cutSubject = (text) => String(text ?? '').trim().slice(0, 300).trim();
export const plainEmail = (text) => String(text ?? '').trim().toLowerCase().slice(0, 200);
// 커밋 시각의 날짜는 적힌 시간대의 것을 쓴다. 읽을 수 없는 시각이면 빈 글자를 돌려준다.
export const commitDay = (date) => (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/.test(date) && isDay(date.slice(0, 10)) && !Number.isNaN(Date.parse(date)) ? date.slice(0, 10) : '');
export const isDay = (text) => typeof text === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(text)
  && !Number.isNaN(Date.parse(`${text}T00:00:00Z`)) && new Date(`${text}T00:00:00Z`).toISOString().slice(0, 10) === text;

// "고객 요청으로 수정했습니다"처럼 길이는 되지만 왜인지 알 수 없는 답을 걸러낸다.
// 흔한 빈말을 지우고 남는 글자가 거의 없으면 내용이 없는 것으로 본다.
const FILLER = /그냥|단순|일부|기존|관련|수정|변경|개선|추가|삭제|요청|요구|반영|적용|처리|작업|버그|오류|에러|문제|기능|화면|고객사?|사용자|담당자|사항|필요|때문|위해서?|의해|따라|받아서?|받음|하였|했|합니다|습니다|입니다|이라서?|해서|하여|으로|에서|에게|되어|됐|됨|함|임|요|이|가|을|를|은|는|의|에|로|서|해|기|[\s.,!?~·\-_/()0-9]/g;

export function isVague(text) {
  return text.length < 10 || text.replace(FILLER, '').length < 4;
}

// 비개발자가 읽기 어려운 표현. 막지는 않고 check에서 경고로 보여준다.
const JARGON = /\b\w*[a-z][A-Z]\w*|\b[a-z]+_[a-z_]+\b|\w+\(\)|[\w-]+\.(?:[jt]sx?|vue|java|py|css|html|xml|sql|php|cs)\b|\b(?:null|undefined|API|DB|SQL|DOM|CSS|JSON|props|state|hook|sticky|flex|timeout|validation)\b|컴포넌트|리팩토링|리팩터링|쿼리|렌더링|파라미터|엔드포인트|예외 ?처리|트랜잭션|스키마|인덱스|디버깅|하드코딩|모듈|콜백|비동기/g;

export function findJargon(text) {
  return [...new Set(text.match(JARGON) ?? [])];
}

class Checker {
  errors = [];

  fail(path, message) {
    this.errors.push(`${path}: ${message}`);
  }

  text(path, value, { max = 200, required = false } = {}) {
    if (value === undefined || value === null || value === '') {
      if (required) this.fail(path, '필수 입력 항목입니다');
      return '';
    }
    if (typeof value !== 'string') {
      this.fail(path, '문자열이어야 합니다');
      return '';
    }
    const trimmed = value.trim();
    if (required && !trimmed) this.fail(path, '필수 입력 항목입니다');
    if (trimmed.length > max) this.fail(path, `최대 ${max}자까지 입력할 수 있습니다 (현재 ${trimmed.length}자)`);
    return trimmed;
  }

  list(path, value, max) {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) {
      this.fail(path, '배열이어야 합니다');
      return [];
    }
    if (value.length > max) {
      this.fail(path, `최대 ${max}개까지 입력할 수 있습니다 (현재 ${value.length}개)`);
      return [];
    }
    return value;
  }

  object(path, value) {
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
    this.fail(path, '객체여야 합니다');
    return {};
  }

  oneOf(path, value, table) {
    if (typeof value === 'string' && Object.hasOwn(table, value)) return value;
    this.fail(path, `${Object.keys(table).join(' | ')} 중 하나여야 합니다`);
    return Object.keys(table)[0];
  }

  // 이미지 안에서의 위치. 모두 이미지 크기 대비 백분율(0~100).
  box(path, value) {
    if (value === undefined || value === null) return null;
    const source = this.object(path, value);
    const box = {};
    for (const key of ['x', 'y', 'w', 'h']) {
      const n = source[key];
      if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 100) {
        this.fail(`${path}.${key}`, '0~100 사이 숫자(이미지 대비 %)여야 합니다');
        return null;
      }
      box[key] = Math.round(n * 100) / 100;
    }
    return box;
  }
}

// 명세서 양식. 누가 만들어도 같은 모양이 되고, 다음 변경과 한 줄씩 맞춰 볼 수 있어야 한다.
const EMPTY_WORDS = /편리하게|편하게|효율적으로|적절히|적절한|원활하게|원활히|다양한|최적화/;
function sentence(c, path, text) {
  if (!text) return;
  if (!/다\.?$/.test(text)) c.fail(path, `"~한다"로 끝나는 문장으로 작성하세요 ("${text}")`);
  const word = EMPTY_WORDS.exec(text)?.[0];
  if (word) c.fail(path, `"${word}"처럼 모호한 표현은 사용할 수 없습니다. 화면에서 확인할 수 있는 구체적인 동작으로 작성하세요 ("${text}")`);
}

/* ---------- 명세서를 쉽게 읽게 하는 칸 ----------
   규칙은 글자나 { text, kind, example }로 쓴다. 저장할 때는 글(rules)과 덧붙인 것(ruleNotes)으로 나눠, 규칙을 글자로만 다루는 이전 스킬도 그대로 읽고 쓴다. */
const ruleText = (rule) => (typeof rule === 'string' ? rule : rule.text);

// 글자로만 온 규칙은 같은 글의 규칙에 이미 있던 묶음과 예시를 이어받는다.
export function splitRules(rules, was = []) {
  const notes = rules.map((rule) => (typeof rule === 'string' ? was.find((n) => n.rule === rule) : { rule: rule.text, kind: rule.kind, example: rule.example }))
    .filter((n) => n && (n.kind !== 'core' || n.example));
  return { rules: rules.map(ruleText), ruleNotes: notes };
}
// 판 비교, 승인 화면, AI가 함께 쓰는 한 줄짜리 글. 묶음이나 예시만 바뀌어도 다른 줄이 된다.
export const ruleLines = (f) => f.rules.map((rule) => {
  const note = f.ruleNotes?.find((n) => n.rule === rule);
  return `${note && note.kind !== 'core' ? `[${RULE_KINDS[note.kind]}] ` : ''}${rule}${note?.example ? ` (예: ${note.example})` : ''}`;
});
export const exampleText = (e) => (e ? `${e.input}에 따라 달라지는 ${e.output}${e.choices.length ? ` (전체: ${e.choices.join(', ')})` : ''} / ${e.cases.map((x) => `${x.value} → ${x.result.join(', ') || '없음'}. ${x.note}`).join(' / ')}` : '');
export const namesText = (names) => (names ?? []).map((n) => `${n.plain} = ${n.label}`).join(', ');

// 규칙, 예시, 화면 이름을 모두 글로 늘어놓은 것
export const specTexts = (f) => [...ruleLines(f), f.example && `예시: ${exampleText(f.example)}`, f.names?.length && `화면에 적힌 이름: ${namesText(f.names)}`].filter(Boolean);

function readRule(c, at, raw) {
  if (typeof raw !== 'object' || !raw) return c.text(at, raw, { max: 500, required: true });
  const rule = c.object(at, raw);
  const example = c.text(`${at}.example`, rule.example, { max: 300 });
  return { text: c.text(`${at}.text`, rule.text, { max: 500, required: true }), kind: rule.kind === undefined ? 'core' : c.oneOf(`${at}.kind`, rule.kind, RULE_KINDS), ...(example && { example }) };
}

// 앞의 값을 고르면 결과가 어떻게 달라지는지 눌러 보는 예시.
function readExample(c, at, raw) {
  if (raw === null) return null;
  const source = c.object(at, raw);
  const words = (path, value) => [...new Set(c.list(path, value, 12).map((v, i) => c.text(`${path}[${i}]`, v, { max: 60, required: true })))];
  const example = {
    input: c.text(`${at}.input`, source.input, { max: 60, required: true }),
    output: c.text(`${at}.output`, source.output, { max: 60, required: true }),
    choices: words(`${at}.choices`, source.choices),
    cases: c.list(`${at}.cases`, source.cases, 6).map((rawCase, i) => {
      const path = `${at}.cases[${i}]`;
      const one = c.object(path, rawCase);
      const note = c.text(`${path}.note`, one.note, { max: 300, required: true });
      sentence(c, `${path}.note`, note);
      return { value: c.text(`${path}.value`, one.value, { max: 60, required: true }), result: words(`${path}.result`, one.result), note };
    }),
  };
  if (example.cases.length < 2) c.fail(`${at}.cases`, '서로 견줄 수 있게 경우를 2개 이상 입력하세요');
  if (new Set(example.cases.map((x) => x.value)).size !== example.cases.length) c.fail(`${at}.cases`, '중복된 값이 있습니다');
  if (example.choices.length) example.cases.forEach((x, i) => { for (const v of x.result) if (!example.choices.includes(v)) c.fail(`${at}.cases[${i}].result`, `choices에 없는 값입니다 (${v})`); });
  return example;
}

const readFiles = (c, path, value) => [...new Set(c.list(path, value, LIMIT.files).map((f, i) => c.text(`${path}[${i}]`, f, { max: 1000, required: true })))];

function readSpecPatch(c, path, value) {
  const source = c.object(path, value);
  if (!Number.isInteger(source.baseRev) || source.baseRev < 0) {
    c.fail(`${path}.baseRev`, '현재 명세서의 판 번호(rev)가 필요합니다 (명세서가 없으면 0)');
  }
  const upsert = c.list(`${path}.upsert`, source.upsert, LIMIT.features).map((raw, i) => {
    const at = `${path}.upsert[${i}]`;
    const f = c.object(at, raw);
    const code = c.text(`${at}.code`, f.code, { max: 20 });
    const isNew = !code;
    const out = { code, tempId: c.text(`${at}.tempId`, f.tempId, { max: 40 }) };
    // 기존 기능은 보낸 필드만 바뀐다. 보내지 않은 필드는 결과에 넣지 않는다.
    if (isNew || f.group !== undefined) out.group = c.text(`${at}.group`, f.group, { max: 60, required: true });
    if (isNew || f.name !== undefined) out.name = c.text(`${at}.name`, f.name, { max: 100, required: true });
    if (isNew || f.description !== undefined) out.description = c.text(`${at}.description`, f.description, { max: 4000, required: true });
    sentence(c, `${at}.description`, out.description);
    if (isNew || f.screen !== undefined) {
      out.screen = c.text(`${at}.screen`, f.screen, { max: 300 });
      if (!out.screen) c.fail(`${at}.screen`, '메뉴 기준의 화면 위치를 입력하세요 (예: 주문 > 주문 등록). 화면이 없는 기능은 "화면 없음"으로 입력하세요');
    }
    if (isNew || f.rules !== undefined) {
      out.rules = c.list(`${at}.rules`, f.rules, LIMIT.rules)
        .map((rule, r) => readRule(c, `${at}.rules[${r}]`, rule));
      if (!out.rules.length) c.fail(`${at}.rules`, '규칙을 1개 이상 입력하세요. 필수 입력, 입력 제한, 저장 후 동작처럼 확인할 수 있는 기준을 작성하세요');
      out.rules.forEach((rule, r) => sentence(c, `${at}.rules[${r}]`, ruleText(rule)));
      if (new Set(out.rules.map(ruleText)).size !== out.rules.length) c.fail(`${at}.rules`, '중복된 규칙이 있습니다');
    }
    // 예시와 화면 이름은 선택이다. 보내지 않으면 그대로 두고, null이나 빈 목록이면 지운다.
    if (f.example !== undefined) out.example = readExample(c, `${at}.example`, f.example);
    if (f.names !== undefined && f.names !== null) {
      out.names = c.list(`${at}.names`, f.names, 20).map((rawName, n) => {
        const name = c.object(`${at}.names[${n}]`, rawName);
        return { plain: c.text(`${at}.names[${n}].plain`, name.plain, { max: 60, required: true }), label: c.text(`${at}.names[${n}].label`, name.label, { max: 60, required: true }) };
      });
      if (new Set(out.names.map((n) => n.label)).size !== out.names.length) c.fail(`${at}.names`, '중복된 화면 이름이 있습니다');
    }
    // 이 기능의 화면 사진. 쓰는 쪽에서는 파일 경로이고, 서버에 올릴 때 이미지 번호로 바뀐다.
    if (f.image !== undefined && f.image !== null) out.image = c.text(`${at}.image`, f.image, { max: 1000 });
    // 이 기능을 확인할 때 본 파일. 이전 스킬은 보내지 않으므로 없으면 그대로 둔다.
    if (f.files !== undefined && f.files !== null) out.files = readFiles(c, `${at}.files`, f.files);
    if (code && out.files && !['group', 'name', 'description', 'screen', 'rules', 'image', 'example', 'names'].some((key) => out[key] !== undefined)) {
      c.fail(at, '근거 파일만 바꿀 때는 files-push를 사용하세요');
    }
    return out;
  });
  const titles = upsert.filter((f) => f.group && f.name).map((f) => `${f.group} > ${f.name}`);
  for (const title of new Set(titles.filter((t, i) => titles.indexOf(t) !== i))) c.fail(`${path}.upsert`, `중복된 기능이 있습니다: ${title}`);
  const tempIds = upsert.map((f) => f.tempId).filter(Boolean);
  if (new Set(tempIds).size !== tempIds.length) c.fail(`${path}.upsert`, '중복된 tempId가 있습니다');
  return {
    baseRev: source.baseRev,
    note: c.text(`${path}.note`, source.note, { max: 500, required: true }),
    upsert,
    remove: c.list(`${path}.remove`, source.remove, LIMIT.features)
      .map((code, i) => c.text(`${path}.remove[${i}]`, code, { max: 20, required: true })),
  };
}

function readSide(c, path, value) {
  if (value === undefined || value === null) return { image: '', note: '', noShot: '', noShotWhy: '' };
  const source = c.object(path, value);
  const side = {
    image: c.text(`${path}.image`, source.image, { max: 1000 }),
    note: c.text(`${path}.note`, source.note, { max: 2000 }),
    noShot: '',
    noShotWhy: '',
  };
  if (side.image) return side;
  if (!side.note) { c.fail(`${path}.note`, '화면 이미지가 없을 때는 당시 동작 방식을 글로 설명해야 합니다'); return side; }
  if (!Object.hasOwn(NO_SHOT, source.noShot ?? '')) {
    c.fail(`${path}.noShot`, `화면 이미지가 없는 사유를 입력하세요: ${Object.entries(NO_SHOT).map(([k, v]) => `${k}(${v})`).join(', ')}`);
    return side;
  }
  side.noShot = source.noShot;
  side.noShotWhy = c.text(`${path}.noShotWhy`, source.noShotWhy, { max: 500 });
  if (side.noShot === 'blocked' && side.noShotWhy.length < 10) c.fail(`${path}.noShotWhy`, '화면 캡처가 불가능한 구체적인 사유를 입력하세요 (예: 표 기능의 사용 기간이 만료되어 화면이 열리지 않음)');
  return side;
}

function readChange(c, path, raw) {
  const source = c.object(path, raw);
  const change = {
    feature: c.text(`${path}.feature`, source.feature, { max: 40, required: true }),
    title: c.text(`${path}.title`, source.title, { max: 120, required: true }),
    kind: c.oneOf(`${path}.kind`, source.kind, KINDS),
    before: readSide(c, `${path}.before`, source.before),
    after: readSide(c, `${path}.after`, source.after),
    files: c.list(`${path}.files`, source.files, LIMIT.files)
      .map((f, i) => c.text(`${path}.files[${i}]`, f, { max: 1000, required: true })),
    commits: c.list(`${path}.commits`, source.commits, LIMIT.commits)
      .map((s, i) => c.text(`${path}.commits[${i}]`, s, { max: 64, required: true })),
    items: c.list(`${path}.items`, source.items, LIMIT.items).map((rawItem, i) => {
      const at = `${path}.items[${i}]`;
      const item = c.object(at, rawItem);
      return {
        title: c.text(`${at}.title`, item.title, { max: 120, required: true }),
        why: c.text(`${at}.why`, item.why, { max: 1000, required: true }),
        what: c.text(`${at}.what`, item.what, { max: 1000, required: true }),
        effect: c.text(`${at}.effect`, item.effect, { max: 1000, required: true }),
        devNote: c.text(`${at}.devNote`, item.devNote, { max: 2000 }),
        source: c.oneOf(`${at}.source`, item.source, SOURCES),
        sourceNote: c.text(`${at}.sourceNote`, item.sourceNote, { max: 500, required: true }),
        specStatus: c.oneOf(`${at}.specStatus`, item.specStatus, SPEC_STATUS),
        specNote: c.text(`${at}.specNote`, item.specNote, { max: 500 }),
        before: c.box(`${at}.before`, item.before),
        after: c.box(`${at}.after`, item.after),
      };
    }),
  };

  if (!change.items.length) c.fail(`${path}.items`, '변경 항목을 1개 이상 입력하세요');
  if (change.kind !== 'new' && !change.before.image && !change.before.note) {
    c.fail(`${path}.before`, '변경 전 화면 이미지(image) 또는 동작 설명(note)이 필요합니다. 신규 기능이면 kind를 new로 지정하세요');
  }
  if (change.kind !== 'remove' && !change.after.image && !change.after.note) {
    c.fail(`${path}.after`, '변경 후 화면 이미지(image) 또는 동작 설명(note)이 필요합니다. 삭제된 기능이면 kind를 remove로 지정하세요');
  }
  for (const [which, other] of [['before', 'after'], ['after', 'before']]) {
    if (change[which].noShot === 'same' && change[other].image) c.fail(`${path}.${which}.noShot`, '한쪽에만 화면 이미지가 있습니다. 화면 변경이 없다면(same) 양쪽 모두 글로 설명하고, 캡처할 수 없다면 blocked로 지정하세요');
  }
  change.items.forEach((item, i) => {
    const at = `${path}.items[${i}]`;
    if (item.before && !change.before.image) c.fail(`${at}.before`, '변경 전 이미지가 없는데 표시 위치가 지정되었습니다');
    if (item.after && !change.after.image) c.fail(`${at}.after`, '변경 후 이미지가 없는데 표시 위치가 지정되었습니다');
    if ((change.before.image || change.after.image) && !item.before && !item.after) {
      c.fail(at, `${i + 1}번 항목의 표시 위치가 어느 화면에도 없습니다. shot 명령의 --mark ${i + 1}=... 옵션으로 표시하거나 before/after 좌표를 입력하세요`);
    }
    if (item.why && isVague(item.why)) {
      c.fail(`${at}.why`, `변경 사유가 구체적이지 않습니다 ("${item.why}"). 누가 어떤 불편을 겪었는지 개발자에게 다시 확인하세요`);
    }
    if (item.specStatus === 'mismatch' && !item.specNote) {
      c.fail(`${at}.specNote`, '명세 불일치인 경우 어떤 부분이 다른지 입력해야 합니다');
    }
  });
  return change;
}

// 하루 요약: 한 날짜에 한 사람이 한 기능에서 한 일. 무엇을 했는지만 적는다.
const readDaily = (c, path, value) => c.list(path, value, LIMIT.daily).map((raw, i) => {
  const at = `${path}[${i}]`;
  const source = c.object(at, raw);
  if (!isDay(source.date)) c.fail(`${at}.date`, '날짜는 2026-01-31 형식으로 입력하세요');
  if (source.feature === undefined || source.feature === '') c.fail(`${at}.feature`, '기능 코드를 입력하세요. 어느 기능에도 속하지 않으면 null로 입력하세요');
  const commits = [...new Set(c.list(`${at}.commits`, source.commits, LIMIT.commits))];
  if (!commits.length) c.fail(`${at}.commits`, '요약에 해당하는 커밋을 1개 이상 입력하세요');
  if (commits.some((sha) => typeof sha !== 'string' || !/^[0-9a-f]{7,64}$/.test(sha))) c.fail(`${at}.commits`, '커밋 번호를 7자 이상 입력하세요');
  return {
    date: source.date,
    feature: source.feature === null || source.feature === undefined ? null : c.text(`${at}.feature`, source.feature, { max: 40 }),
    text: c.text(`${at}.text`, source.text, { max: 500, required: true }),
    commits,
  };
});

// 요약에 적은 커밋이 정말 그 날짜에 한 사람이 만든 것인지 본다. find는 커밋 번호로 { id, email, day }를 찾아 준다.
export function matchDaily(daily, find) {
  const errors = [];
  const unknown = [];
  const seen = new Set();
  const entries = daily.map((entry, i) => {
    const found = entry.commits.map((sha) => { const commit = find(sha); if (!commit) unknown.push(sha); return commit; }).filter(Boolean);
    const at = `daily[${i}]`;
    if (found.some((commit) => commit.day !== entry.date)) errors.push(`${at}: ${entry.date}에 만들지 않은 커밋이 있습니다. 날짜별로 나누세요`);
    const emails = new Set(found.map((commit) => commit.email));
    if (emails.size > 1) errors.push(`${at}: 여러 사람의 커밋이 섞여 있습니다. 작성자별로 나누세요`);
    const [email = ''] = emails;
    const key = JSON.stringify([entry.date, entry.feature, email]);
    if (found.length && seen.has(key)) errors.push(`${at}: 같은 날짜, 기능, 작성자의 요약이 이미 있습니다. 하나로 합치세요`);
    seen.add(key);
    return { ...entry, email, ids: [...new Set(found.map((commit) => commit.id))] };
  });
  return { errors, unknown, entries };
}

export function validateDaily(raw) {
  const c = new Checker();
  const value = readDaily(c, 'daily', raw);
  return { errors: c.errors, value };
}

export function validateLinks(raw) {
  const c = new Checker();
  const value = c.list('links', raw, LIMIT.features).map((item, i) => {
    const at = `links[${i}]`;
    const source = c.object(at, item);
    if (!Array.isArray(source.was)) c.fail(`${at}.was`, '고치기 전 근거 파일 목록이 필요합니다 (없었으면 [])');
    if (!Array.isArray(source.files)) c.fail(`${at}.files`, '근거 파일 목록이 필요합니다');
    return { code: c.text(`${at}.code`, source.code, { max: 20, required: true }), was: readFiles(c, `${at}.was`, source.was), files: readFiles(c, `${at}.files`, source.files) };
  });
  if (new Set(value.map((l) => l.code)).size !== value.length) c.fail('links', '중복된 기능이 있습니다');
  return { errors: c.errors, value };
}

export function validateSpecPatch(raw) {
  const c = new Checker();
  const value = readSpecPatch(c, 'spec', raw);
  if (!c.errors.length && !value.upsert.length && !value.remove.length) c.fail('spec', '추가/수정/삭제할 기능이 없습니다');
  return { errors: c.errors, value };
}

export function validateSubmission(raw) {
  const c = new Checker();
  const source = c.object('문서', raw);
  const repo = c.object('repo', source.repo ?? {});

  const value = {
    version: c.text('version', source.version, { max: 60 }),
    spec: source.spec ? readSpecPatch(c, 'spec', source.spec) : null,
    changes: c.list('changes', source.changes, LIMIT.changes).map((ch, i) => readChange(c, `changes[${i}]`, ch)),
    excluded: c.list('excluded', source.excluded, 500).map((rawEx, i) => {
      const ex = c.object(`excluded[${i}]`, rawEx);
      return {
        files: c.list(`excluded[${i}].files`, ex.files, LIMIT.files)
          .map((f, j) => c.text(`excluded[${i}].files[${j}]`, f, { max: 1000, required: true })),
        reason: c.text(`excluded[${i}].reason`, ex.reason, { max: 500, required: true }),
      };
    }),
    repo: {
      remote: c.text('repo.remote', repo.remote, { max: 500 }),
      branch: c.text('repo.branch', repo.branch, { max: 250 }),
      from: c.text('repo.from', repo.from, { max: 64 }),
      to: c.text('repo.to', repo.to, { max: 64 }),
      files: c.list('repo.files', repo.files, LIMIT.files)
        .map((f, i) => c.text(`repo.files[${i}]`, f, { max: 1000, required: true })),
      commits: c.list('repo.commits', repo.commits, LIMIT.commits).map((rawCommit, i) => {
        const commit = c.object(`repo.commits[${i}]`, rawCommit);
        return {
          sha: c.text(`repo.commits[${i}].sha`, commit.sha, { max: 64, required: true }),
          subject: c.text(`repo.commits[${i}].subject`, commit.subject, { max: 1000 }),
          author: c.text(`repo.commits[${i}].author`, commit.author, { max: 100 }),
          date: c.text(`repo.commits[${i}].date`, commit.date, { max: 40 }),
          ...(typeof commit.email === 'string' && { email: plainEmail(commit.email) }),
        };
      }),
      working: Object.fromEntries(Object.entries(c.object('repo.working', repo.working ?? {}))
        .slice(0, LIMIT.files)
        .map(([file, blob]) => [file.slice(0, 1000), c.text(`repo.working[${file}]`, blob, { max: 64 })])),
    },
    ...(source.daily !== undefined && source.daily !== null && { daily: readDaily(c, 'daily', source.daily) }),
  };

  const hasContent = value.changes.length || value.excluded.length;
  if (hasContent && !value.version) c.fail('version', '버전을 입력하세요');
  if (!hasContent && !value.spec && !value.repo.to) c.fail('문서', '등록할 내용이 없습니다');

  // '명세 개정'이라고 적었으면 실제로 그 기능의 명세가 이번 문서에서 바뀌어야 한다.
  const touched = new Set([
    ...(value.spec?.upsert ?? []).flatMap((f) => [f.code, f.tempId]),
    ...(value.spec?.remove ?? []),
  ].filter(Boolean));
  value.changes.forEach((change, i) => {
    if (change.items.some((item) => item.specStatus === 'updated') && !touched.has(change.feature)) {
      c.fail(`changes[${i}]`, `명세 반영(updated)으로 표시했지만 spec에 ${change.feature}의 수정 내용이 없습니다`);
    }
  });

  // 핵심 규칙: 바뀐 파일은 하나도 빠짐없이 기능에 연결되거나, 이유와 함께 제외되어야 한다.
  const covered = new Set([
    ...value.changes.flatMap((ch) => ch.files),
    ...value.excluded.flatMap((ex) => ex.files),
  ]);
  const uncovered = value.repo.files.filter((file) => !covered.has(file));
  if (uncovered.length) {
    const shown = uncovered.slice(0, 30).map((file) => `\n    - ${file}`).join('');
    const more = uncovered.length > 30 ? `\n    … 외 ${uncovered.length - 30}개` : '';
    c.fail('대조 누락', `기능에 연결되지 않았고 제외 사유도 없는 파일이 ${uncovered.length}개 있습니다${shown}${more}`);
  }
  return { errors: c.errors, value };
}

// git 원격 주소를 표기 방식(ssh/https, 계정, 포트, .git)과 무관하게 비교할 수 있는 형태로 바꾼다.
// https 주소에 섞인 토큰이 서버로 올라가지 않게 하는 역할도 겸한다.
export function normalizeRemote(url) {
  if (typeof url !== 'string' || !url.trim()) return '';
  let s = url.trim();
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)(.+)$/.exec(s);
  if (scp && !/^[a-z][a-z0-9+.-]*:\/\//i.test(s) && !/^[a-z]:[\\/]/i.test(s)) {
    s = `${scp[1]}/${scp[2]}`;
  } else {
    s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
    const slash = s.indexOf('/');
    const host = (slash < 0 ? s : s.slice(0, slash)).replace(/^.*@/, '').replace(/:\d+$/, '');
    s = host + (slash < 0 ? '' : s.slice(slash));
  }
  return s.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/$/, '').replace(/\.git$/i, '').toLowerCase();
}

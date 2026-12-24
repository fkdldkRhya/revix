# 파일 형식

## 변경 문서 (`draftFile`, submission.json)

저장소, 커밋, 전체 파일 목록은 collect 결과에서 자동으로 채워지므로 쓰지 않는다.

```json
{
  "version": "2026.12.22",
  "spec": {
    "baseRev": 3,
    "note": "단가 수정 제한",
    "upsert": [{ "code": "F-002", "rules": ["단가는 품목 관리에서 정한 값을 쓴다", "주문 화면에서는 단가를 고칠 수 없다"] }],
    "remove": []
  },
  "changes": [
    {
      "feature": "F-002",
      "title": "저장 버튼 고정과 단가 수정 제한",
      "kind": "change",
      "before": { "image": "before.png" },
      "after": { "image": "after.png" },
      "files": ["src/pages/order/**"],
      "commits": ["a1b2c3d"],
      "items": [
        {
          "title": "저장 버튼 위치",
          "why": "품목이 많으면 저장 버튼이 화면 밖으로 밀려나, 저장하지 않고 나가는 일이 있었습니다.",
          "what": "저장 버튼을 화면 위쪽에 고정했습니다.",
          "effect": "스크롤하지 않고 언제든 저장할 수 있습니다.",
          "devNote": "OrderForm 헤더에 sticky 적용",
          "source": "developer",
          "sourceNote": "김개발 답변: 영업팀 문의",
          "specStatus": "match"
        }
      ]
    }
  ],
  "excluded": [{ "files": ["README.md"], "reason": "개발 안내문만 수정" }],
  "daily": [
    { "date": "2026-12-22", "feature": "F-002", "text": "저장 버튼을 화면 위쪽에 고정하고 단가를 직접 고칠 수 없게 했습니다.", "commits": ["a1b2c3d"] }
  ]
}
```

- `kind`: `new` 신규, `change` 변경, `fix` 잘못된 동작 수정, `remove` 삭제. `new`는 before를, `remove`는 after를 생략할 수 있다.
- `before`/`after`: `image`(작업 폴더 기준 상대 경로 또는 절대 경로)가 원칙이다. 이미지가 없으면 `note`(그때의 동작)와 `noShot`(까닭)이 모두 필요하다.
  - `noShot`: `none` 화면 없는 기능 | `same` 화면 동일 (동작만 변경) | `absent` 해당 시점에 화면 없음 | `blocked` 화면 캡처 불가(`noShotWhy` 필수). 고르는 기준은 SKILL.md 4번에 있다.
  - 예: `"before": { "note": "표에 외주 전달사항이 없었습니다.", "noShot": "blocked", "noShotWhy": "표 부품의 사용 기간이 끝나 화면이 열리지 않음" }`
- `items`: 배열 순서가 곧 번호다. 위치는 shot/mark가 만든 `<이미지>.json`에서 자동으로 채운다. 이미지가 있으면 각 번호는 전/후 중 한 곳에는 표시돼 있어야 한다.
- `specStatus`: `match` | `updated` | `mismatch`. `updated`면 `spec`에 그 기능의 수정이 있어야 하고, `mismatch`면 `specNote`(무엇이 다른지)가 필요하다.
- `source`: `developer` | `commit` | `spec` | `request`. `sourceNote`는 항상 필요하다.
- `files`: `*`, `**`를 쓸 수 있다. `commits`: 짧은 해시 가능.
- `spec`은 명세서가 바뀔 때만 넣는다.

### 하루 요약 (`daily`)

- `date`: 커밋을 만든 날. 항목의 커밋은 모두 그날 **한 사람이** 만든 것이어야 한다. 날짜나 작성자(메일 기준)가 다르면 항목을 나눈다.
- `feature`: 기능 코드나 같은 문서의 `tempId`. 어느 기능에도 속하지 않으면 `null`("기타 작업"으로 보인다).
- `text`: 무엇을 했는지 1~500자. 왜 했는지는 적지 않는다.
- `commits`: 짧은 해시 가능. 커밋 하나가 여러 기능을 건드렸으면 여러 항목에 넣는다. 같은 날짜, 기능, 작성자는 한 번만 쓴다.
- collect의 커밋은 `summarized`가 붙은 것만 빼고 모두 들어가야 한다. 커밋이 없는 문서(`--working`만 등록)는 `daily`를 생략한다.

### 지난 커밋 요약 (`recap`의 `draftFile`)

`{ "daily": [...] }`만 쓴다. 양식은 위와 같고, `recap`이 알려준 커밋만 쓴다. 다 넣지 않아도 되지만 빠진 것은 "아직 정리되지 않은 커밋"으로 남는다.

## 명세서 (`spec` 항목, `specFile`)

보낸 것만 바뀐다. 전체 목록을 다시 보낼 필요가 없고, 빠뜨린 기능이 지워지지도 않는다.

```json
{
  "baseRev": 0,
  "note": "최초 작성",
  "upsert": [
    {
      "tempId": "order-create",
      "group": "주문 관리",
      "name": "주문 등록",
      "description": "거래처와 품목을 골라 새 주문을 만든다.",
      "screen": "주문 관리 > 주문 등록",
      "rules": ["거래처는 반드시 골라야 한다", "수량은 1 이상이어야 한다", "저장하면 주문 번호가 생긴다"],
      "image": "spec/order-create.png",
      "files": ["src/pages/order/OrderForm.jsx"],
      "checked": "run"
    }
  ],
  "remove": [],
  "skipped": [{ "screen": "개발용 테스트 화면", "reason": "사용자 메뉴에 없음", "files": ["src/pages/Test.jsx"] }]
}
```

- `baseRev`: `revix spec`이 알려준 `rev`. 명세서가 없으면 0.
- `note`: 이 판에서 무엇이 달라졌는지 한 줄. 판 목록에 그대로 나온다. 항상 필요하다.
- `image`: 그 기능의 대표 화면을 찍은 파일(작업 폴더 기준 상대 경로 또는 절대 경로). 명세서에 함께 보인다. 첫 명세서에서 `checked`가 `run`이면 꼭 필요하고(화면이 없는 기능 제외), 그 밖에는 선택이다. 등록할 때 서버로 올라간다. 이후 그 기능의 이력을 등록하면 '변경 후' 화면으로 자동으로 바뀐다. 같은 문서의 `spec`에 `image`를 적은 기능만 적은 사진이 그대로 남는다.
- `files`: 이 기능을 확인한 근거 파일(`*`, `**` 가능). 첫 명세서에서는 꼭 필요하고 이후에는 선택이다. 보내면 이 저장소의 목록이 통째로 바뀌고, 보내지 않으면 그대로다. 서버에 저장되어 다음 `collect`가 바뀐 파일의 관련 기능을 알려줄 때 쓴다. 다른 내용 없이 `files`만 고칠 때는 아래 '근거 파일'을 쓴다.
- `checked`: 첫 명세서(`baseRev` 0)의 `specFile`에만 쓴다. 화면을 열어 봤으면 `run`, 코드만 봤으면 `code`. 서버에 저장되지 않는다.
- `skipped`: 첫 명세서(`baseRev` 0)의 `specFile`에만 쓴다. 훑어봤지만 넣지 않은 화면과 이유. 없으면 `[]`. 확인용이며 서버에 저장되지 않는다.
- 새 기능은 `group`, `name`, `description`, `screen`, `rules`를 모두 채운다. 화면이 없는 기능은 `screen`에 "화면 없음"이라고 쓴다.
- `description`과 `rules`는 "~한다"로 끝나는 문장으로 쓴다. 같은 대분류에 같은 이름의 기능은 둘 수 없다.
- 새 기능은 `code` 없이 보낸다. 코드는 서버가 붙인다. 같은 문서의 `changes[].feature`에서는 `tempId`로 가리킨다.
- 기존 기능은 `code`와 바꿀 필드만 보낸다. `rules`는 통째로 바뀌므로 남길 규칙도 함께 적는다.
- `group`은 대분류다. 이미 있는 이름을 먼저 쓴다. 비슷한 이름이 늘면 트리가 흩어진다.
- `description`과 `rules`도 비개발자가 읽는다. 확인할 수 있는 동작으로 쓴다. ("편리하게 등록한다"가 아니라 "저장하면 주문 번호가 생긴다")

### 쉽게 읽는 칸 (선택)

쓰는 기준은 `easy-spec.md`에 있다. `spec` 항목과 `specFile`에 똑같이 쓴다.

```json
{
  "baseRev": 3,
  "note": "읽기 쉽게 정리",
  "upsert": [
    {
      "code": "F-003",
      "description": "제품 종류로 「냉장고」를 고르면 전압은 「220V」만 고를 수 있게 하는 식이다. 서로 맞지 않는 값을 함께 고르는 실수를 막는다.",
      "rules": [
        "앞의 값을 고르면, 다음 항목에서는 정해 둔 값만 고를 수 있다.",
        { "text": "규칙이 여러 개 걸리면 모든 규칙에서 고를 수 있는 값만 남는다.", "example": "한 규칙은 110V와 220V, 다른 규칙은 220V만 되면 220V만 남는다." },
        { "text": "자동으로 채울 값은 고를 수 있는 값 가운데서만 정한다.", "kind": "block" },
        { "text": "「엑셀」을 누르면 규칙 목록을 받는다.", "kind": "use" },
        { "text": "등록과 수정은 권한을 받은 사람만 할 수 있다.", "kind": "access" }
      ],
      "example": {
        "input": "제품 종류",
        "output": "전압",
        "choices": ["110V", "220V"],
        "cases": [
          { "value": "냉장고", "result": ["220V"], "note": "냉장고에는 규칙이 있어 220V만 고를 수 있다." },
          { "value": "선풍기", "result": ["110V", "220V"], "note": "선풍기에는 규칙이 없어 둘 다 고를 수 있다." }
        ]
      },
      "names": [{ "plain": "앞의 값", "label": "상위 구분" }, { "plain": "고를 수 있는 값", "label": "유효 항목" }]
    }
  ],
  "remove": []
}
```

- `rules`: 글자로 쓰면 먼저 펼쳐 보이는 규칙이다. 묶음이나 예를 붙일 때만 `{ text, kind, example }`로 쓴다. `kind`: `core`(기본) | `block` | `use` | `access`.
- `revix spec`이 주는 명세서에서는 규칙의 글이 `rules`에, 묶음과 예가 `ruleNotes`에 나뉘어 있다. 글이 그대로인 규칙을 글자로만 보내면 묶음과 예가 그대로 남는다. 글을 고치면 다시 붙여야 하고, 떼려면 `{ "text": "…" }`로 보낸다.
- `example`: `cases`는 2~6개, `note`는 "다"로 끝나는 문장. `choices`(전체 값)를 적으면 고를 수 없는 값에 줄이 그어진다. 지우려면 `null`.
- `names`: 통째로 바뀐다. 지우려면 `[]`.

## 근거 파일 (`files-check`, `basisNeeded.file`)

명세서의 판을 바꾸지 않고 기능별 파일 목록만 채우거나 고친다.

```json
{ "links": [{ "code": "F-002", "files": ["src/pages/order/**", "src/api/order.js"] }] }
```

- 이 저장소에 해당하는 기능만 쓴다. 하나도 없으면 `{ "links": [] }`로 등록한다. 그러면 다시 묻지 않는다.
- 여러 기능이 함께 쓰는 공통 파일은 관련된 기능에 모두 적는다. 저장소 전체(`**`)처럼 넓게 적지 않는다.
- 동료가 그사이 고쳤으면 등록되지 않는다. `files-check`부터 다시 한다.

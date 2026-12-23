# revix

사내 변경 이력(형상관리) 도구다. 사내망의 서버 PC 한 대(수집 서버와 웹 화면)와 개발자 PC의 Claude Code 스킬 `/revix`로 이루어진다. 직원 여럿이 많은 프로젝트를 나눠 맡는 작은 회사가 쓰고, 등록된 글은 기획자, 고객 담당자, 관리자처럼 **코드를 모르는 사람**이 읽는다.

Node.js 내장 기능만으로 돌고 화면은 빌드 없이 도는 자바스크립트다. 저장소는 공개되어 있지만 이력과 계정은 각 회사의 서버 PC에만 있다.

## 프로젝트 구조

```
revix/
├── CLAUDE.md                      ← Claude Code가 처음 읽는 문서
├── AGENTS.md                      ← CLAUDE.md와 같은 내용 (다른 도구용)
├── README.md                      ← 설치하고 쓰는 사람을 위한 안내
├── docs/
│   ├── architecture.md            ← 구성 요소와 등록이 흘러가는 길
│   ├── business-rules.md          ← 명세서, 이력, 커밋, 요약의 규칙
│   ├── security.md                ← 로그인, 권한, 개인정보
│   ├── standards.md               ← 어기면 안 되는 개발 규칙
│   ├── engineering-notes.md       ← 겪어 본 함정과 대응
│   ├── operations.md              ← 개발, 시험, 설치, 배포 순서
│   ├── contracts.md               ← 서버 API와 스킬 명령
│   └── tracking/
│       ├── status.md              ← 된 것과 남은 것
│       ├── findings.md            ← 풀지 못한 문제
│       └── decisions/             ← 선택과 그 까닭 (index.md부터)
├── server/
│   ├── AGENTS.md                  ← 서버를 고칠 때
│   └── public/
│       └── AGENTS.md              ← 웹 화면을 고칠 때
├── skill/
│   ├── AGENTS.md                  ← 스킬을 고칠 때 (이 파일은 배포되지 않는다)
│   └── revix/                     ← 개발자 PC로 배포되는 폴더 전체
├── launcher/                      ← 서버 PC의 설치 메뉴와 zip 만들기
└── test/                          ← 실제 서버와 명령을 띄우는 시험
```

## 꼭 지킬 것

1. **이유를 지어내지 않는다.** 변경 사유를 모르면 등록을 막고 개발자에게 묻는다. 자동으로 채우는 기능을 넣지 않는다.
2. **승인 전에는 커밋 정보만 서버로 간다.** 명세서, 이력, 요약, 근거 파일은 개발자가 본 내용의 확인 코드가 있어야 올라간다. 코드와 파일 이름은 자동으로 보내지 않는다.
3. **기존 자료와 이전 스킬이 계속 동작한다.** 서버만 먼저 갱신되는 것이 보통이다.
4. **공개 저장소다.** 고객사와 실제 프로젝트 이름, 사내 주소, 직원 정보를 코드, 시험, 문서, 커밋 메시지에 넣지 않는다.
5. **실제 PC를 시험에 쓰지 않는다.** `~/.claude`, `~/.revix`, 운영 중인 서버 대신 임시 폴더와 임시 서버를 쓴다.

## 작업하기 전에

- 항상: `docs/standards.md`, `docs/engineering-notes.md`, 고칠 폴더의 `AGENTS.md`
- 표나 칸을 바꿀 때: `docs/engineering-notes.md`의 '이미 있는 DB' 항목
- API나 문서 형식을 바꿀 때: `docs/contracts.md`와 '서버만 먼저 갱신됨' 항목
- 권한, 통계 응답, 로그인을 바꿀 때: `docs/security.md`의 권한 표
- 화면 글이나 안내문을 바꿀 때: `docs/business-rules.md`의 용어
- `skill/revix/` 안에 파일을 더할 때: `skill/AGENTS.md` (`.md`, `.mjs`는 모두 배포된다)

## 문제를 찾았을 때

다음은 바로 사용자에게 알린다.
- 등록된 이력, 명세서, 이미지가 사라지거나 바뀌는 문제
- 승인하지 않은 내용이 서버로 가는 문제
- 직원이 남의 사람별 통계나 작성자 메일을 볼 수 있는 문제
- 알림이 Claude Code가 열리는 것을 막거나, 개발자의 `settings.json`을 망가뜨리는 문제

나머지는 고치고, 지금 고칠 수 없으면 까닭과 함께 `docs/tracking/findings.md`에 적는다.

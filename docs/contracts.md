# 외부와의 약속

## 서버 API

**인증:** 웹은 `revix` 쿠키와 `X-Revix: 1` 헤더(GET은 헤더 없이 된다), 스킬은 `Authorization: Bearer <토큰>`. 토큰은 `POST /api/login`에 `{loginId, password, client: "cli"}`를 보내 받는다.

**형식:** 요청과 응답은 JSON이다. 본문은 4MB, 이미지는 20MB까지다. 성공은 200, 실패는 `{ "error": "사람이 읽는 글" }`이고 고칠 곳이 여럿이면 `errors` 배열이 더 있다.

| 상태 | 뜻 |
|---|---|
| 400 | 값의 모양이 틀림 (날짜, 개수 초과, JSON 아님) |
| 401 / 403 | 로그인 필요 / 권한 없음, 임시 비밀번호를 아직 바꾸지 않음 |
| 404 | 없는 자료 또는 주소 |
| 409 | 그사이 바뀜 (명세서 판, 근거 파일, 이미 정리된 커밋). 새로 받아 다시 대조한다 |
| 413 / 415 | 너무 큼 / PNG, JPEG, WebP가 아님 |
| 422 | 문서 내용이 규칙에 맞지 않음. `errors`를 보고 고친다 |
| 429 | 로그인 실패 또는 하루 이미지 600장 초과 |

날짜는 `YYYY-MM-DD`, 커밋 시각은 시간대가 있는 ISO 8601이다. `remote`는 어떤 git 주소 모양으로 보내도 서버가 `호스트/경로`로 바꿔 비교한다.

### 스킬이 쓰는 것

| 요청 | 보내는 것 | 받는 것 |
|---|---|---|
| `GET /api/tree` | | 폴더, 프로젝트(저장소, 담당자), 직원 |
| `POST /api/projects` | `{name, description?, remote?}` | `{id}` |
| `POST /api/projects/:id/repos` | `{remote}` | 저장소 연결 |
| `GET /api/projects/:id/spec` | | `{rev, features}`. 명세서가 없으면 `rev`는 0 |
| `PUT /api/projects/:id/spec` | `{baseRev, note, upsert, remove, remote?}` | 다음 판. `baseRev`가 최신이 아니면 409 |
| `GET /api/projects/:id/recorded?remote=` | | 등록 기록과 등록된 커밋 번호 `commits` |
| `PUT /api/images` | 이미지 파일 그대로 | `{id}` (내용의 sha256). 같은 이미지는 같은 번호 |
| `POST /api/projects/:id/submissions` | 이력 문서 | `{versionId, changeIds, duplicate}`. 같은 문서면 `duplicate`가 참 |
| `GET /api/projects/:id/feature-files?remote=` | | `{filled, basis: [{code, files}], history: [{code, path, count}]}` |
| `PUT /api/projects/:id/feature-files` | `{remote, links: [{code, was, files}]}` | `{ok}`. `was`가 서버와 다르면 409 |
| `POST /api/projects/:id/commits` | `{remote, email, commits: [{sha, email, author, date, subject}]}` 1,000개까지 | `{added, linked}`. 다시 보내도 늘지 않는다 |
| `GET /api/projects/:id/unsummarized?remote=&from=&to=` | | `{backlogDone, commits: [{shas, date, subject, mine}], summarized: [번호]}`. 두 곳 모두에 없는 번호는 서버가 모르는 커밋이다 |
| `POST /api/projects/:id/summaries` | `{remote, daily, backlog: "done" \| "skipped" \| null}` | `{added}` |

`submissions`의 `daily`, `spec.upsert[].files`, `repo.commits[].email`은 0.7.0에 생겼고 없어도 받는다. `spec.upsert[]`의 `example`, `names`와 객체로 쓴 규칙 `{text, kind, example}`은 0.8.0에 생겼다.

기능을 읽을 때 `rules`는 언제나 글자의 배열이다. 묶음과 예는 `ruleNotes: [{rule, kind, example?}]`에 규칙의 글로 이어져 있다. 0.8.0 전에 등록한 판에는 `ruleNotes`, `example`, `names`가 없을 수 있다. 이전 스킬이 `rules`를 글자로만 보내면 글이 같은 규칙의 묶음과 예는 남고 글이 바뀐 규칙의 것은 사라진다.

### 통계

| 요청 | 받는 것 |
|---|---|
| `GET /api/stats` | `{from, to, mine: {days, total, emails}, projects: [{id, days, total, last30}]}`. 관리자에게만 `people` |
| `GET /api/stats/projects/:id?from=&to=&user=` | `{days, total, activeDays, last30, entries, commits}`. 366일까지. `user`는 `me`이거나 관리자만 쓰는 사용자 번호 |
| `PATCH /api/summaries/:id` `{text}`, `DELETE` | `{ok}`. 올린 사람과 관리자 |
| `PUT /api/authors` `{email, userId \| null}` | `{ok}`. 관리자. `null`은 해제 |

`days`에는 커밋이 있는 날만 `{"2026-12-23": 5}`처럼 들어 있다. `days`, `total`, `last30`은 요청한 기간과 상관없이 최근 1년 기준이다. `entries`와 `commits`의 `author`는 관리자이거나 본인 것일 때만 있다.

### 로그인 없이 받는 것

`GET /install.sh`, `/install.ps1`(설치 스크립트), `/skill/manifest.json`(파일 목록과 해시), `/skill/files/<경로>`, `/skill/browser/<운영체제>.zip`(받아 두지 않았으면 404).

## 스킬 명령

`node <스킬 폴더>/scripts/revix.mjs <명령>`. 성공하면 표준 출력에 JSON이나 글, 종료 코드 0. 실패하면 표준 오류에 `오류: …`, 종료 코드 1. 전체 목록은 명령 없이 실행하면 나온다.

- 서버에 저장하는 명령은 둘로 나뉜다: `spec-check`/`spec-push`, `check`/`submit`, `files-check`/`files-push`, `recap-check`/`recap-push`. 앞의 것이 `확인 코드`를 출력하고, 뒤의 것은 `--confirm`이 같을 때만 보낸다. 내용이나 이미지가 바뀌면 코드도 바뀐다.
- `start`의 `status`: `matched`, `ambiguous`, `none`. `collect`의 `status`: `ok`(변경 있음), `first`(시작 지점을 정해야 함), `nothing`, `baseline`.
- `session-start`는 예외다. 무슨 일이 있어도 종료 코드 0이고 오류를 출력하지 않는다. 알릴 것이 있을 때만 `{systemMessage, hookSpecificOutput}`을 출력한다.
- 화면 번호의 위치는 이미지 크기 대비 %이고 `<이미지>.json`에 있다.

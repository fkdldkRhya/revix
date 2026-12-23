# 스킬

`revix/` 폴더가 그대로 개발자 PC의 `<Claude 설정 폴더>/skills/revix`가 된다. `.md`와 `.mjs`만 배포된다. 개발용 문서는 이 파일처럼 `revix/` 밖에 둔다.

## 맡은 일
git에서 변경을 모으고, 화면을 찍고, 문서를 검사하고, 승인받은 것을 서버로 보낸다. 이유와 요약의 글은 Claude가 쓰고 명령은 검사만 한다. 명령이 글을 만들거나 고치지 않는다.

## 파일
- `SKILL.md`: Claude가 처음부터 읽는 순서와 판단 기준. `references/`: 필요할 때 읽는 양식.
- `scripts/revix.mjs`: 명령. `commits.mjs`: git 읽기와 커밋 전송. `auto.mjs`: Claude Code를 열 때 하는 일. `chrome.mjs`, `browser.mjs`: 캡처. `diff.mjs`: 화면 비교. `schema.mjs`: 문서 검사(서버도 쓴다).

## 항상 지켜야 하는 것
- `revix/` 밖의 파일을 부르지 않는다. 설치할 부품도 없다.
- 서버에 저장하는 명령은 확인 코드가 맞을 때만 보낸다. 예외는 커밋 정보, 프로젝트 만들기와 연결, 기준점 등록, "지난 커밋을 정리하지 않음" 표시다.
- 개발자의 작업 폴더에서 checkout, stash, fetch를 하지 않는다.
- 비밀번호를 인자로 받거나 출력하지 않는다.
- `session-start`는 오류를 내지 않고 0으로 끝난다. Claude에게 주는 글에 프로젝트 이름이나 커밋 제목을 넣지 않는다.
- 하나의 명령이 지금 바꾸는 파일은 `~/.revix`, `.revix.json`, 스킬 폴더, `settings.json`의 revix 항목뿐이다.
- 커밋이 등록됐는지, 어떤 파일을 세는지는 알림과 `collect`가 `commits.mjs`의 같은 함수로 정한다.

## 건드리지 않는 것
`server/`. 서버가 늦게 또는 먼저 갱신될 수 있으므로 응답에 새 값이 없을 때도 동작하게 한다.

## 시험할 것
- `test/helper.mjs`의 `startCli`로 임시 HOME, 임시 서버, 예제 저장소에서 실제 명령을 띄운다.
- 저장소가 아닌 곳, 원격 주소가 없는 저장소, 커밋이 없는 저장소, 갈라진 브랜치.
- 서버가 꺼졌거나 느릴 때.
- `settings.json`이 없을 때, 다른 항목이 있을 때, 깨졌을 때, 링크일 때.
- `SKILL.md`를 고치면 `test/docs.test.mjs`.

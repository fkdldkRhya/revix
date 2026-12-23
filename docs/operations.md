# 운영

## 개발

필요한 것: Node.js 22.13 이상, git, Chrome이나 Edge(화면 캡처 시험에 쓴다. 다른 경로면 `REVIX_CHROME`).

```bash
npm ci
npm test                         # 전체 시험. 약 1분, 임시 서버와 임시 HOME만 쓴다
node --disable-warning=ExperimentalWarning --test test/stats.test.mjs   # 하나만
REVIX_DATA=/tmp/revix-dev PORT=4399 npm start   # 운영 자료와 섞이지 않게 따로 띄운다
```

`npm start`를 환경변수 없이 실행하면 `./data`와 4310번을 쓴다. 이미 서버가 설치된 PC에서는 포트가 겹친다. 처음 접속하면 같은 PC의 브라우저에서 관리자 계정을 만든다.

스킬을 직접 시험할 때는 `HOME`과 `CLAUDE_CONFIG_DIR`을 임시 폴더로 바꾼다. 바꾸지 않으면 개발자의 실제 로그인과 설정을 고친다. `test/helper.mjs`의 `startCli`가 이 환경을 만들어 준다.

## 환경변수

| 이름 | 쓰는 곳 | 뜻 |
|---|---|---|
| `PORT`, `HOST` | 서버 | 기본 4310, 모든 네트워크 |
| `REVIX_DATA` | 서버 | DB와 이미지 폴더. 기본 `./data` |
| `REVIX_BACKUP` | 서버 | 백업 폴더. 기본 `data/backups`. 다른 디스크를 권한다 |
| `REVIX_URL` | 서버 | 설치 명령에 들어갈 고정 주소. https면 쿠키에 Secure가 붙는다 |
| `REVIX_CHROME` | 스킬 | 캡처에 쓸 브라우저 경로 |
| `REVIX_DEBUG` | 스킬 | 예상하지 못한 오류의 자세한 내용 출력 |

설치된 서버는 `~/revix-server/server.env`의 값을 읽고, 바꾼 뒤 재시작해야 적용된다.

## 새 버전 내보내기

1. `package.json`과 `package-lock.json`의 버전을 함께 올린다.
2. `npm test`를 통과시키고 `main`에 올린다.
3. `npm run pack-server`로 `revix-server.zip`을 만든다. `npm ci`를 다시 하므로 인터넷이 필요하다. 계정과 자료는 들어가지 않는다.
4. 서버 PC에서 zip을 풀거나 저장소를 `git pull`한 뒤 운영체제에 맞는 설치 파일을 실행해 `1. 설치 및 버전 갱신`을 고른다. 서버가 멈추고, 프로그램만 바뀌고, 다시 켜진다. `data`는 그대로다.
5. 개발자는 할 일이 없다. 다음 `/revix`에서 스킬이 갱신된다.

버전을 되돌릴 때는 갱신 전 날짜의 백업도 함께 되돌리는 것이 안전하다. 새로 생긴 표는 이전 버전이 무시하지만, 그 뒤에 등록한 요약과 통계는 이전 버전에서 보이지 않는다.

## 백업과 복원

서버가 켜져 있으면 매일 한 번 DB 전체와 새 이미지를 백업하고 DB는 14일 치를 남긴다. 쓰이지 않는 이미지는 그날 백업이 있을 때만 지운다.

복원: 서버를 끈다 → 지금 `data`를 다른 곳으로 옮긴다 → `revix-날짜.db`를 `data/revix.db`로, `images`를 `data/images`로 복사한다 → 서버를 켠다. 서버를 켠 채로 DB 파일을 바꾸면 WAL 파일과 어긋나 자료가 깨진다.

## 자주 쓰는 명령

| 명령 | 하는 일 |
|---|---|
| `npm run reset-admin-password` | 관리자 비밀번호 초기화 (서버 PC에서) |
| `npm run set-ai-key` | AI 키 저장 |
| `npm run fetch-browser` | 인터넷이 없는 개발자 PC에 나눠 줄 캡처용 브라우저 받기 |
| `sh revix-mac.command status` | 자동 실행과 서버 상태 (Linux는 `revix-linux.sh`) |

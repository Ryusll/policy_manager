# .env.example 변경 이력

실제 파일은 저장소 루트의 `.env.example`이며, docker-compose와 npm 스크립트가 참조하므로 이 폴더로 옮기지 않습니다. 여기서는 변경 이력만 추적합니다. 루트 파일 수정 시 이 문서에 항목을 추가하세요.

## 현재 변수 (2026-07-20 기준, 루트 `.env.example` 그대로 옮김)

| 변수 | 용도 | 필수 여부 |
|------|------|-----------|
| `PUBLIC_URL` | 브라우저 접속 URL. CORS·docker-compose 치환에 사용 | 필수 |
| ~~`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`~~ | **삭제(T-136)** — 구글 로그인을 없앴다. 넣어 두어도 쓰지 않는다 | — |
| ~~`GOOGLE_CALLBACK_URL`~~ | **삭제(T-136)** | — |
| `VITE_PUBLIC_COMPANY_LEGAL_NAME` / `VITE_PUBLIC_COMPANY_REG_NO` | 웹 빌드 시 법인명·사업자등록번호 표시 | 선택 |
| `AUTH_REMEMBER_TTL` / `AUTH_SESSION_TTL` | 로그인 세션 수명(T-137) — 자동 로그인 30일(`30d`) / 아니면 12시간(`12h`). 쓸 때마다 다시 늘어난다. 형식이 틀리면 기본값 | 선택 |
| ~~`JWT_REFRESH_EXPIRES_IN`~~ | **T-137 부터 쓰지 않는다** — 갱신 토큰 수명은 위 세션 수명을 따른다(compose 에 남아 있어도 무해) | — |

> 참고: `docker-compose.yml`에는 이 외에도 `JWT_SECRET`, `POSTGRES_PASSWORD`, `MINIO_ROOT_PASSWORD` 등이 직접 정의되어 있음 (`.env.example`에는 없음). 관련 위험은 [15_보안검토서](../15_보안검토서/보안_검토서.md) 참고.

## 변경 이력

| 일자 | 변경 내용 | 작성 |
|------|-----------|------|
| 2026-07-20 | 최초 기록 (루트 `.env.example` 현황 스냅샷) | - |
| 2026-09-07 | **백업 설정 6종 추가** — `BACKUP_S3_ENDPOINT`·`BACKUP_S3_BUCKET`·`BACKUP_S3_ACCESS_KEY`·`BACKUP_S3_SECRET_KEY`(필수), `BACKUP_S3_PREFIX`·`BACKUP_KEEP_DAYS`(선택). 규정 본문(DB)과 첨부파일이 둘 다 서버 안에만 있어 서버가 사라지면 같이 사라지던 문제. `scripts/backup-offsite.sh` 가 쓴다 | - |
| 2026-10-09 | **규정 질문(AI, T-130) 4종 추가** — `ANTHROPIC_API_KEY`(비우면 이 기능만 "설정 안 됨"), `AI_QA_MODEL`(기본 `claude-opus-5-5`), `AI_QA_MONTHLY_LIMIT`(회사별 월 한도, 기본 300 — 빈 값은 기본값으로 읽는다), `AI_QA_PROVIDER`(`mock` 이면 모의 AI, 통합 테스트용). docker-compose 도 넘긴다 | - |
| 2026-10-10 | **`AI_QA_USER_MONTHLY_LIMIT` 추가**(T-130 후속, 직원 한 명의 월 질문 한도, 기본 60) — 한 사람이 회사 한도를 다 쓰지 못하게. 회사 한도는 이제 AI 를 부르기 전에 센다(실패·거절도 셈) | - |
| 2026-10-14 | **`ANTHROPIC_API_KEY` 설명 보강**(T-146, D-09 재결정) — 처리 지역을 미국으로 고정하고, 규정 질문은 회사마다 꺼진 채 시작해 관리자가 외부 전송 고지를 확인해야 켜진다. 운영 키를 넣기 전에 질문 기록 파기 cron 을 먼저 건다(런북 7-9). 질문·답 기록 보관 기간(90일)은 고지에 실리므로 **환경변수로 두지 않고** 코드 상수로 둔다(`ask-retention.ts` — 바꾸면 고지 판을 올린다). 새 변수는 없다 | 개발 |
| 2026-10-14 | **법령 동기화 2종 추가**(T-151, PAT-07) — `LAW_SYNC_MAX_VERSIONS`(법령당 한 번에 반영할 판 수, 기본 5·최대 50), `LAW_SYNC_BUDGET_MS`(한 실행의 시간 상한, 기본 20분 — 30분 "중단됨" 판정보다 짧게). 둘 다 비우면 기본값이라 배포에 따로 할 일은 없다 | - |
| 2026-11-10 | **규정 질문 무료 제공사 묶음(T-208, ADR-0028) 10종 추가** — api: `AI_QA_PROVIDER` 에 `freellmapi` 값(비우면 예전처럼 `ANTHROPIC_API_KEY` 가 있을 때 Anthropic), `AI_QA_MODELS`(허용 모델, 기본 gemini-3.8/3.7/3.6/3.5-flash → qwen3.8-27b), `AI_QA_ALLOWED_PLATFORMS`(허용 제공사, 기본 google,groq), `AI_QA_BASE_URL`(기본 compose 내부 주소), `AI_QA_API_KEY_FILE`(compose 가 정한다 — freellmapi 가 뜰 때 쓰는 통합 키 파일). freellmapi 컨테이너: `COMPOSE_PROFILES=ai`(켜야 뜬다), `FREELLMAPI_ENCRYPTION_KEY`(64자리 16진수), `FREELLMAPI_ADMIN_PASSWORD`(16자 이상, 첫 기동 때 계정 생성), `FREELLMAPI_ADMIN_EMAIL`(선택), `FREELLMAPI_GOOGLE_KEY`·`FREELLMAPI_GROQ_KEY`. 운영은 `scripts/oracle/ai-free-setup.sh` 가 채우고 `validate-config.py` 가 모자라면 배포를 막는다(런북 7-9-1). 비우면 지금과 같다(배포에 따로 할 일 없음) | 개발 |
| 2026-12-07 | **규정 질문 무료 제공사 설명 보강**(T-208 검토) — `AI_QA_API_KEY` 는 호스트에서 띄운 api 의 시험용임을 적었다(값이 있으면 `AI_QA_API_KEY_FILE` 을 보지 않아, 부팅 정책이 실패해 키 파일을 지워도 질문이 멈추지 않는다). compose 는 넘기지 않고 운영 설정 검사가 막는다(`AI_QA_PROVIDER=mock` 도 막는다). 월 한도에서 돌려주는 질문에 '무료 제공사의 통합 키가 없거나 점검으로 멈췄을 때'를 더했다. 개발 compose 의 freellmapi 호스트 포트(127.0.0.1:3901)를 없앴다 — 관리 API 는 컨테이너 안에서 부른다 | - |
| 2026-12-08 | **`TRUST_PROXY` 를 앞단 프록시 단계 수로**(T-188) — 예전에는 `1`·`true` 만 받고 다른 값은 조용히 껐다. 이제 `0`~`5`(비우거나 `false` 는 0, `true` 는 1)를 받고, 그 밖의 값이면 api 가 기동하지 않는다. 운영 compose 는 `2`(사용자 → 호스트 Caddy → web → api)로 바꿨고 `validate-config.py` 가 2 가 아니면 배포를 막는다. 개발 compose 는 `1` 그대로다. `.env.example` 에는 받는 값과 compose 가 넣는다는 설명을 주석으로 두었다(호스트에서 띄우는 api 는 비워 둔다). 반영 전후 점검은 런북 7-12 | 개발 |
| 2026-12-20 | **입법 동향 수집 3종 추가**(T-241, ADR-0030) — api 가 읽는다(`regulatory/assembly-bill.client.ts`). `ASSEMBLY_OPEN_API_KEY`(열린국회정보 OPEN API 인증키, 기본값 없음): 비우면(공백뿐이어도) 국회 법률안만 수집하지 않고 그 실행을 '설정 필요'(`not_configured`)로 남긴다 — 예약 실행은 실패로 세지 않는다. 키 없이 부르면 정상 응답으로 견본 5건만 오므로 키가 없으면 아예 부르지 않는다. 키를 넣었는데 견본만 오거나 거절되면(ERROR-290·INFO-300·ERROR-990) '실패'로 남고 예약 실행이 종료 코드 1 로 알린다. 값은 요청 주소에만 싣고 로그·실행 기록의 사유에서는 가린다. `ASSEMBLY_AGE`(받을 국회 대수, 1~999 의 숫자 — 비우면 22): 숫자가 아니면 api 는 뜨지만 국회 수집이 '실패'('국회 대수 설정이 숫자가 아닙니다.')로 남는다. 23대 국회가 열리면(2028-05-30) 23 으로 바꾼다. `ASSEMBLY_OPEN_API_BASE_URL`(비우면 `https://open.assembly.go.kr/portal/openapi`, api 가 뜰 때 읽는다). 법제처 공포 법령은 기존 `LAW_GO_KR_OC` 로 받는다 — 비우면 그 원천도 '설정 필요'. 세 이름 모두 `.env.example` 과 `docker-compose.yml`·`docker-compose.oracle.yml` 의 api 환경(`${이름:-}`)에 있고, `.env.oracle.example` 에는 `ASSEMBLY_OPEN_API_KEY=` 한 줄만 더했다(나머지 둘은 기본값으로 둔다). 운영 설정 검사(`validate-config.py`)는 셋을 보지 않는다 — 비워도 배포가 막히지 않고, 기동과 다른 기능에는 영향이 없다. 인증키는 아직 발급 전이라(T-244) 키를 넣은 국회 법률안 수집은 확인하지 못했다. 운영에 키를 넣는 순서는 런북 7-13(입법 동향 수집) | 개발 |

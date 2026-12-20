# API 명세서

작성일: 2026-07-21 (최종 갱신: 2026-12-21 — 반영 전 추천의 근거 채우기 T-249, 한꺼번에 확정의 두 조건·하나씩 확정의 연결 잠금 T-166 검토 반영. 2026-12-20 — S15 법령 인용 찾기·한꺼번에 확정, 확인 필요 알림, 개정 후보 알림 받는 사람·묶음, 입법 동향: T-156·T-159·T-165·T-166·T-240~T-243)
근거: `apps/api/src/**/*.controller.ts` 전수 확인. 전역 prefix `/api` (예: 실제 경로는 `/api/policies`). Swagger 대화형 문서: `/api/docs`.

## 인증/인가 공통 규칙

- 전역 가드(적용 순서): `JwtAuthGuard` → `PlanGuard` → `RolesGuard` → `ThrottlerGuard` (`apps/api/src/app.module.ts`)
- `@Public()` 표시된 라우트만 JWT 없이 호출 가능, 나머지는 `Authorization: Bearer <accessToken>` 필수
- `@Roles(...)`는 테넌트 내 역할(admin/editor/viewer), `@PlatformRoles('global_admin')`은 SaaS 운영자 전용, `@MinPlan('pro')`는 플랜 하한(PlanGuard)
- 레이트리밋: 100 req/min (`ThrottlerGuard`)
- 요청 바디는 전역 `ValidationPipe`(whitelist, forbidNonWhitelisted, transform) 적용 — DTO에 없는 필드는 자동 거부
- **잠금 대기(T-131)**: 규정·조문을 고치는 쓰기는 규정 → 조문(id 순) → 재파싱 검토 → 원문 순서로 잠근다. 규정을 새로 만드는 쓰기(새 규정·가져오기 확정·텍스트 가져오기·일괄 등록)는 그 앞에 회사 행을 잠그고 플랜 상한·코드 중복을 센다(T-135) — 3초 안에 못 잡으면 409 `다른 사람이 규정을 등록하는 중입니다 — 잠시 뒤 다시 시도하세요.` 다른 쓰기가 같은 규정·조문을 잡고 있어 3초(재파싱 묶음·한꺼번에 시행·시행일 보정·조 재정렬·규정 삭제는 30초) 안에 잠금을 못 잡으면 **409 `다른 작업이 같은 규정을 고치는 중입니다 — 잠시 뒤 다시 시도하세요.`** — 같은 요청을 다시 보내면 된다. 교착이 나도 같은 409, 트랜잭션을 시작하지 못하면(커넥션 부족) **503**(전역 `LockBusyFilter` — 기다림 409 는 어느 잠금인지 경고 로그, 교착은 오류 로그). 변수 값 고치기는 `다른 작업이 이 변수를 쓰는 중입니다`. 의견·즐겨찾기·개정 후보 넣기는 이 잠금에 막히지 않는다. 2026-12-20 부터 법령 연결 한꺼번에 확정은 연결 행을(`다른 사람이 같은 법령 연결을 확정하는 중입니다 — 잠시 뒤 다시 시도하세요.`), 입법 동향의 검토 항목·관심 키워드 쓰기는 회사 단위 열쇠를(`입법 동향 검토 항목을 다른 작업이 고치는 중입니다 — 잠시 뒤 다시 시도하세요.`) 3초까지 기다리고, 넘으면 409 다(T-166·T-242). 2026-12-21 부터 연결 하나의 수정(`PATCH /law-links/:id`)과 찾기의 근거 채우기(T-249)도 같은 연결 행 잠금을 같은 문구로 기다린다

## auth (`/api/auth`)

| Method | Path | 인증 | 설명 |
|---|---|---|---|
| POST | login | Public | 이메일/비밀번호 로그인. 응답 `user.mustChangePassword` 가 true 면 화면은 비밀번호 변경부터 시킨다(T-122). 비밀번호가 없는 계정(예전 구글 로그인)은 401 `code: PASSWORD_NOT_SET` (T-136). 요청 `remember?`(boolean, **자동 로그인** — 30일, 기본 false 는 12시간), 응답에 `remember` (T-137). 로그인마다 이 기기의 세션을 하나 연다 |
| POST | register | Public | 테넌트 + 최초 admin 계정 생성. **공개 회원가입이 닫힌 서버(운영 기본)에서는 403 `code: SIGNUP_CLOSED`** — 고객사는 아스트룸이 `POST /platform-admin/tenants` 로 개설한다. 개발·CI 만 `ALLOW_PUBLIC_SIGNUP=true` (T-122) |
| GET | options | Public | 로그인 화면 설정 `{ publicSignup }` — 회원가입 링크를 보일지 (T-122) |
| POST | refresh | Public | refreshToken으로 재발급. 서명·만료를 검증하고 **매번 새 토큰으로 회전**한다 — 응답 `{accessToken, refreshToken, remember}`, 화면은 둘 다 저장해야 한다. 세션이 끝났거나(로그아웃·비밀번호 변경·만료) 이미 쓴 토큰이면 401, 빈 값은 400. 세션 만료는 갱신할 때마다 다시 늘어난다. T-137 전 토큰(세션 id 없음)은 한 번만 세션으로 옮긴다 (T-137) |
| POST | logout | JWT | **이 기기의 세션만** 끝낸다(다른 기기는 그대로). 세션 id 가 없는 옛 토큰이면 그 사람의 세션을 모두 끝낸다 (T-137) |
| POST | me | JWT | 현재 로그인 사용자 정보 |

> **구글 로그인은 없앴다(T-136, 2026-10-10)** — `GET /auth/google`·`GET /auth/google/callback` 은 404 다. 비밀번호 없이 구글로만 만든 예전 계정의 로그인은 401 `code: PASSWORD_NOT_SET` 이고, 회사 관리자가 `POST /users/:id/password` 로 비밀번호를 정해 주면 들어온다(첫 로그인 때 변경).

## users (`/api/users`)

> **첫 로그인 비밀번호 변경 (T-122)** — 다른 사람이 정해 준 비밀번호(아래 `POST (root)`·`POST :id/password`, 아스트룸의 고객사 개설, 서버 재설정 스크립트)로 만든 계정은 `mustChangePassword=true` 다. 그 상태에서는 `POST me/password`·`POST /auth/me`·`POST /auth/logout` 과 공개 경로 외 **모든 요청이 403 `code: PASSWORD_CHANGE_REQUIRED`** 다(전역 가드, 인증 직후). 본인이 비밀번호를 바꾸면 풀린다.

| Method | Path | 인증 | 설명 |
|---|---|---|---|
| GET | (root) | admin, editor | 테넌트 사용자 목록. 각 사용자에 `mustChangePassword`(첫 로그인 전 여부) |
| POST | (root) | admin | 팀원 초대(사용자 생성). **플랜 무관** — 플랜별 사용자 상한(`maxUsersForPlan`: Starter 10 / Pro 50)만 강제한다(D-07 정리, 2026-10-08). 만든 계정은 첫 로그인 때 비밀번호를 바꿔야 한다(T-122) |
| PATCH | me | 로그인한 모든 역할 | **내 이름 수정**(플랜·역할 무관). 이름 외의 항목(`role`·`email` 등)을 보내면 **400** — 일반 사용자가 이 경로로 역할을 올리지 못하게 DTO 가 막는다 (T-113) |
| PATCH | :id | admin | **같은 기관 사용자의 이름·이메일·역할 수정.** 보낸 항목만 바뀌고, 값이 그대로면 감사 로그를 남기지 않는다. **플랜 게이트 없음**(이미 있는 구성원을 고치는 일이라 초대와 달리 유료 경계가 아니다). 다른 조직 사용자는 **404**, 같은 조직의 이메일 중복(대소문자 무시)은 **409**, **조직의 마지막 admin 을 내리면 409**(동시 요청에도 — 조직 단위로 직렬화). 역할은 JWT 가 아니라 요청마다 DB 에서 읽으므로 **다음 요청부터 즉시** 적용된다. 비밀번호·`platformRole` 은 이 경로로 못 바꾼다(400). 감사 액션: 이름·이메일 `user.updated`, 역할 `user.role_changed` (T-113) |
| POST | me/password | 로그인한 모든 역할 | **내 비밀번호 변경.** 현재 비밀번호를 확인한다(토큰만 훔친 사람이 계정을 가로채지 못하게). 틀리면 **400** — 401 이면 화면이 토큰 갱신·로그아웃 경로를 탄다. 새 비밀번호는 8자 이상·72바이트 이하(bcrypt 한도, 한글은 글자당 3바이트)·현재와 달라야 한다. 성공하면 `refreshToken` 을 비워 **모든 기기의 세션 갱신이 끊긴다**(화면은 로그인 화면으로 이동). Google 전용 계정(비밀번호 없음)은 400. 감사 `user.password_changed`(비밀번호는 기록하지 않음) (T-114) |
| POST | :id/password | admin | **다른 구성원의 비밀번호 재설정**(임시 비밀번호). 이메일 발송이 없어 "비밀번호 찾기" 링크는 만들 수 없다 — 관리자가 정해 전달한다. **본인에게는 400**(현재 비밀번호 확인을 건너뛰는 경로가 되므로). 다른 조직은 404. 대상의 세션을 끊는다. 재설정된 계정은 다음 로그인 때 비밀번호를 바꿔야 한다(T-122). 감사 `user.password_reset` (T-114) |

## policies (`/api/policies`)
| Method | Path | 인증 | 설명 |
|---|---|---|---|
| GET | (root) | admin, editor | 규정 목록(검색·필터) |
| GET | scheduled-changes | JWT | **시행 예정 개정**(대시보드 "제·개정 예고", T-132 ⑤) — 승인됐지만 시행일 전인 조문 버전을 규정·시행일별로 묶어 가까운 순으로: `policyId`·`code`·`title`·`isActive`·`effectiveDate`(YYYY-MM-DD)·`articleCount`·`firstArticle`("제3조(수당)" — 조 머리 표기, 항·목이면 "제3조제1항(부제)", T-211)·`repealCount`(그날 폐지 예정인 조문 수, T-132 ③ — 폐지 예정도 같은 규정·날짜 묶음에 들고, 개정 조문 수 `articleCount` 와 따로 센다). Query: `limit`(기본 10, 최대 50). 승인된 문구라 열람자도 본다 |
| GET | slots | admin, editor | **규정 자리**(T-198) — `{plan, used, max, remaining}`. `used` 는 저장 때 상한 검사와 같이 회사의 모든 규정(비활성 포함)을 센다. 등록 창·PDF 가져오기가 저장 전에 상한을 알리는 데 쓰는 안내용이고, 막는 것은 저장 때의 검사다. 상한에 걸린 저장(새 규정·텍스트 가져오기·PDF/법제처 확정)은 403 `{code: 'POLICY_LIMIT_REACHED', plan, max, used, message}` — 문구에 요금제 이름(Starter 등)과 "아스트룸에 문의"가 들어간다(예전 `현재 플랜(starter)에서 …최대 5건입니다.`) |
| GET | import-logs | admin, editor | 가져오기 이력 |
| POST | import | admin, editor | **텍스트 가져오기 — 한 번에 저장**(T-135). 규정 목록의 "기존 규정 가져오기"(TXT·DOCX·붙여넣기)가 화면에서 나눈 장·조문을 한 요청으로 보낸다. 규정·장·조문·첫 버전·가져오기 이력·감사 기록을 트랜잭션 하나로 — 중간에 실패하면 아무것도 남지 않는다(예전에는 화면이 규정·장·조문·한꺼번에 시행·시행일·이력 API 를 차례로 불러 반쪽 규정이 남을 수 있었다). **편집자**는 초안으로만(보낸 시행일은 쓰지 않는다 — 관리자가 상세 화면에서 한꺼번에 시행), **관리자**는 `effectiveDate`(YYYY-MM-DD, 필수 — 없으면 400)로 바로 시행: 승인자·승인/발행 시각·시행 사유 `기존 규정 가져오기 자동 게시`·규정 시행일, 본문에 변수 표식이 남았으면 400(한꺼번에 시행과 같다), 감사 `version.bulk_publish`. 본문이 빈 조 제목 행은 버전을 만들지 않는다. 플랜 상한 403·코드 중복 409 는 회사 행을 잠근 뒤 센다. 긴 원문은 JSON 기본 한도(100kb)를 넘으므로 `Content-Type: application/vnd.policy-import+json` 으로 보내면 20MB 까지 받는다(이 경로만 — `application/json` 은 그대로 100kb). 응답: 만든 규정 + `articleCount`(만든 조문 행)·`published`(바로 시행한 버전 수). 저장한 뒤 서버가 그 규정의 법령 인용 찾기를 이어서 돌린다(2026-12-20, T-166 — 응답을 기다리게 하지 않고 추천까지만, 아래 law-links 절의 '가져오기 뒤 자동 찾기') |
| POST | import-logs | admin, editor | 가져오기 이력 기록 |
| GET | :id | admin, editor | 규정 상세. 조문은 **조 → 가지(`branchNumber`, 제3조의2) → 조 본문 → 항 → 목** 순. 조문마다 `versions` — **오늘(한국 날짜) 시행 중인 버전 1건**(T-127: 시점 조회와 같은 규칙에 시행일 없는 예전 시행본도 현재로 본다. 미래 시행일로 개정을 승인했으면 지금 본문은 `archived` 일 수 있고 `phase: 'in_force'` 가 붙는다. 오늘 시행 중인 본문이 없으면 `[]`)·`currentState`(`in_force`·`repealed`·`scheduled`(시행일 전인 버전만 있음)·`none`)·폐지 상태면 `repealedOn`(YYYY-MM-DD)·오늘 시행 중인데 폐지 시행일이 미래면 `repealScheduledOn`(YYYY-MM-DD, T-132 ③ — 아니면 null)·`scheduledVersions`(승인됐지만 시행일 전인 버전 — 시행일마다 가장 늦은 판 1건, 이른 날부터, `phase: 'scheduled'`, `versions[0]` 과 같은 날짜 3종 모양. 승인된 문구라 열람자에게도 보낸다)와 `_count.comments`(**처리 안 된** 의견 수). 계층은 **오늘 시점 조회와 같이** 조립한다(시행 예정 버전이 있는 조문은 오늘 버전의 얼린 계층으로 오늘의 자리·장, T-110 ②) — 조문마다 지금 행의 자리 `liveChapterId`·`liveSectionId`·`liveNumber`·`liveBranchNumber`·`liveClauseNumber`·`liveItemNumber`·`liveTitle` 과 오늘 자리가 지금 행과 다른지 `displaced` 를 함께 싣는다(조문 수정·삭제는 지금 행의 장으로). 지금은 없는 장(그 뒤 지워진 장을 그때 번호·제목으로 다시 세운 것)은 `virtual: true`. 규정에 `current`: `{ date(기준일), scheduledCount(시행 예정 개정이 있는 조문 수), nextScheduledDate, structureChanges(오늘 자리가 지금 행과 다른 조문·장 수 — 미래 시행 재파싱 묶음이 옮긴 동안 0보다 크다. 화면은 그동안 번호·제목 편집 칸을 지금 행 값으로 채우고 조 순서 재정렬만 막는다, T-132 ⑦), scheduledArticles, repealScheduledCount(폐지 예정인 조문 수, T-132 ③), joOrderBasis(조문 배치 지문 — 조 순서 저장이 견주는 값, 아래 `PUT :id/jo-order`, T-225) }` — `scheduledArticles` 는 시행 예정인데 오늘 그 자리를 시행 중인 다른 조문이 쓰고 있어 본문 목록에서 뺀 조문(`id`·번호·`title`·`liveChapterId`·`effectiveDate`). **admin·editor 에게만** 조문마다 `pendingVersion`(시행본 유무와 무관한 최신 초안·검토중 버전, 없으면 null)을 더한다 — 시행본이 없는 조문은 화면이 이것을 "초안 · 시행 전"으로 보인다. 열람자에게는 보내지 않는다 (T-117). 조문마다 `versions[0]` 에 `lawChange`(아래 버전 목록과 같은 모양 — 연혁 탭의 날짜 3종, T-111) |
| POST | (root) | admin, editor | 규정 생성. 회사 행을 잠근 뒤 플랜 상한(403)·코드 중복(409 `규정 코드가 이미 있습니다: …` — 예전 영어 문구 `Code … is already in use`)을 센다(T-135 — 동시에 들어온 요청이 마지막 한 자리를 함께 가져가지 않고, 같은 코드로 동시에 만들면 뒤는 500 이 아니라 409). 감사 기록도 같은 트랜잭션 |
| PUT | :id | admin, editor | 규정 수정(개정일·시행일·알림 설정 포함). 규정 행을 잠그고 메타데이터(부서·분류·개정 알림)를 다시 읽어 고친다(T-131 — 동시에 고친 키를 지우지 않는다). 긴 작업(묶음 승인 등)이 잡고 있으면 30초까지 기다렸다 저장, 넘으면 409 |
| DELETE | :id | admin | 규정 삭제. 규정을 처음부터 지우기 잠금(FOR UPDATE)으로 잡고 지울 조문(id 순)을 잡은 뒤 지운다(T-131 — 조문 즐겨찾기 넣기와 엇갈려 멈추지 않게). 지우는 동안 기다린 쓰기는 404 |
| POST | :id/chapters | admin, editor | 장 생성 |
| PUT | :id/chapters/:chapterId | admin, editor | 장 수정(suppressHeader 등). 규정을 잠근 뒤 장을 다시 읽어 머리글을 계산한다(T-131 — 그 사이 바뀐 제목을 되쓰지 않는다) |
| DELETE | :id/chapters/:chapterId | admin | 장 삭제. 규정 → 그 장의 조문(id 순)을 잡고 지운다(T-131) |
| POST | :id/chapters/:chapterId/sections | admin, editor | **절 추가** (선택 계층) |
| PUT | :id/chapters/:chapterId/sections/:sectionId | admin, editor | 절 수정 |
| DELETE | :id/chapters/:chapterId/sections/:sectionId | admin | 절 삭제 (소속 조문은 보존, 연결만 해제) |
| POST | :id/chapters/:chapterId/articles | admin, editor | 조문 생성. **구조 변경 예정 동안**(미래 시행 재파싱 묶음이 조문을 옮겨 두어 오늘 자리와 지금 행이 다른 동안, T-132 ⑦) — 편집은 지금 행(그날부터의 자리)을 고친다. 자리가 바뀌는 중인 조(오늘 조·그날 조, 조 번호 기준)에 조문을 넣으면 400, 같은 조 안에서 항·목 번호만 바뀌는 조문의 오늘 자리에 넣어도 400 — 새 행에는 얼린 오늘 자리가 없어 그날 전까지의 시점 조회에서 한 조가 두 자리로 갈리거나 남의 조와 겹친다. 메시지에 그날과 "오늘 제N조 → 그날부터 제M조" |
| PUT | :id/chapters/:chapterId/articles/:articleId | admin, editor | 조문 구조·메타 수정 — 번호(조·가지·항·목)를 바꿀 때 다른 조문의 **얼린 자리**(지난 계층 기록, T-110 ②)와 같으면 400(그 기간의 시점 조회에서 번호가 겹친다). **구조 변경 예정 동안**(미래 시행 재파싱 묶음이 조문을 옮겨 두어 오늘 자리와 지금 행이 다른 동안, T-132 ⑦) — 편집은 지금 행(그날부터의 자리)을 고친다. 자리가 바뀌는 중인 조(오늘 조·그날 조, 조 번호 기준)에 **다른 조문**을 옮겨 넣으면 400 — 같은 조 안에서 번호·제목 고치기, 옮겨질 조문 자신을 오늘 조로 되돌리기는 된다(그날부터의 자리만 바뀌고 오늘 자리는 얼린 값 그대로). 계층을 바꾸는 쓰기는 규정 행을 잠근다(장·절 생성·수정·삭제, 조문 생성·삭제도). 규정을 잠근 뒤 조문을 다시 읽는다(T-131) — 그 사이 같은 규정의 다른 장으로 옮겨졌으면 409 |
| DELETE | :id/chapters/:chapterId/articles/:articleId | admin | 조문 삭제. 규정을 잠근 뒤 다시 읽고 그 조문을 잡고 지운다(T-131 — 다른 장으로 옮겨졌으면 409) |
| POST | :id/appendices | admin, editor | 부칙/별표/서식 생성 |
| PUT | :id/appendices/:appendixId | admin, editor | 부칙/별표/서식 수정 |
| DELETE | :id/appendices/:appendixId | admin | 부칙/별표/서식 삭제 |
| GET | :id/revision-reasons | admin, editor | **제정·개정 이유 목록** (문서 차수별 개정문) |
| POST | :id/revision-reasons | admin, editor | 제정·개정 이유 추가 |
| PUT | :id/revision-reasons/:reasonId | admin, editor | 제정·개정 이유 수정 |
| DELETE | :id/revision-reasons/:reasonId | admin, editor | 제정·개정 이유 삭제 |
| GET | :id/effective-dates | admin, editor | **시점 조회용** — 본문이 바뀐 시행일 목록(내림차순). 조문이 폐지돼 빠진 날(폐지 시행일)도 넣는다(T-126) |
| GET | :id/as-of | admin, editor | **시점 조회** — 기준일에 시행 중이던 본문. Query: `date`(YYYY-MM-DD) 고른 버전이 **얼린 계층**을 가지면 그때의 자리·조 제목·장·절로 조립한다(지운 장은 그때 번호·제목으로, 장의 조문이 모두 얼린 값이면 그때 장 번호·제목, T-110 ②). `asOf.repealedArticles` 의 번호도 그날 계층 |
| GET | :id/compare | admin, editor | **신구조문대비표** — 두 시점 본문을 조문 단위로 대비. Query: `from`, `to`(YYYY-MM-DD) 조문 표기도 그날 계층으로(T-110 ② — 삭제 행은 구조문 날짜의 번호) |
| GET | :id/compare-with | admin, editor | **규정 간 비교**(T-91) — 같은 기관의 **다른 규정**과 조문을 대조. Query: `targetId`. **오늘(한국 날짜) 시행 중인 본문** 기준(전문 보기와 같다, T-127 — 응답 `date` 가 기준일, 시행일 전인 개정은 넣지 않는다). 공유 식별자가 없어 **조·항·목 번호로 맞대며**, 번호는 같은데 제목이 다른 줄은 `titleDiffers`·`summary.suspect` 로 표시한다. **두 규정 모두 테넌트 소속인지 각각 확인**한다(대상만 남의 것이어도 404) |
| GET | :id/three-way | admin, editor | **3단비교** — 규정·세칙·지침(하위 2단계)을 나란히. 하위 조문 본문의 상위 규정 인용("규정 제5조")으로 짝짓고, 짝을 못 찾은 조문은 `unmatched`. **오늘(한국 날짜) 시행 중인 본문** 기준(T-127 — 응답 `date`, 시행일 전인 개정·폐지된 조문은 넣지 않는다) |
| POST | :id/export/pdf | admin, editor | **전문 PDF 내보내기.** Body는 전문 보기 렌더 HTML, 응답은 `application/pdf`. 동기 처리이며 감사 로그에 `policy.export.pdf` 로 남는다([ADR-0015](../10_ADR_의사결정기록/ADR.md)) |
| POST | :id/export/hwpx | JWT | **전문 한/글 내보내기.** Body는 같은 HTML, 응답은 `application/hwp+zip`. **`.hwp` 가 아니라 `.hwpx`** — `.hwp` 는 독점 바이너리라 서버에서 만들 수 없다([ADR-0016](../10_ADR_의사결정기록/ADR.md)). 한/글 2014 이상에서 열린다. 감사 로그 `policy.export.hwpx` |
| POST | :id/files | admin, editor | 첨부파일 업로드(≤50MB, PDF·Word·Excel·PNG·JPEG). 감사 `policy.file.upload` |
| GET | :id/files | JWT | 첨부파일 목록. `originalName`은 **올린 그대로의 이름**(한글 포함) |
| GET | :id/files/:filename | JWT | 첨부파일 다운로드. 한글 이름은 RFC 5987(`filename*=UTF-8''…`)로 실어 보낸다. **토큰은 `Authorization` 헤더로만 받는다** — 화면에서 `<a href>`로 바로 열면 401이다. 웹은 헤더를 실어 받아 브라우저 안에서 연다(T-120) |
| DELETE | :id/files/:filename | admin, editor | 첨부파일 삭제. 감사 `policy.file.delete`(details에 `fileName`) |

> **디스크 저장명과 표시 이름은 다르다.** 저장명은 `{시각}-{난수}-{base64url(원래이름)}{확장자}` 형태의 ASCII 안전 문자열이고([T-41](../15_보안검토서/보안_검토서.md)의 경로 탈출 방어가 저장명을 `[A-Za-z0-9._-]`로 제한한다), 표시용 `originalName`은 여기서 되돌려 만든다. `:filename` 자리에는 **저장명(목록의 `id`)** 을 넣는다. 이 형식 이전에 올라간 파일은 저장명이 그대로 표시된다(T-90).

> **첨부파일 4종 공통(T-41)**: 규정 소유를 먼저 확인하므로 남의 규정이면 404다. `:id`·`:filename` 은 형식 검사를 통과해야 하며(UUID / 저장 파일명), 조립 경로가 업로드 루트를 벗어나면 400. 예전에는 인코딩한 슬래시로 경로를 거슬러 올라가 컨테이너의 임의 파일을 읽고 지울 수 있었다.

| GET | :id/jo-order | JWT | 조 재정렬 시작점 — 현재 조 차례(`[{chapterId, jo, branch?}]`). 가지 조문(제3조의2)은 `branch` 를 단 별도 항목 (T-118). `basedOn` — 지금 조문 배치 지문(행마다 id·장·장 번호·조 번호·가지 번호를 정렬해 이은 sha256, 64자리 16진수. 장과 조문을 한 시점으로 읽는다. GET :id 의 `current.joOrderBasis` 와 같다, T-225) |
| PUT | :id/jo-order | admin·editor | 조 순서 일괄 재정렬·번호 재부여. Body: `order: [{chapterId, jo, branch?}]` — **규정의 모든 조를 문서 순서대로 한 번씩**. `jo`·`branch` 는 옮기기 전 번호. 재정렬하면 1부터 다시 매기므로 가지 번호는 풀린다(T-118). 빠지거나 겹치면 400. 조에 딸린 항·목 행도 함께 움직이고, 장이 바뀌면 절 지정은 풀린다(T-60) 바뀌는 조의 새 자리가 다른 조문의 얼린 자리와 같으면 400(T-110 ②). 미래 시행 재파싱 묶음이 조문을 옮겨 둔 동안(시행일 전)은 다시 매기지 않는다 — 400, 그날 뒤에(T-132 ⑦). 규정을 잠근 뒤 조문을 읽어 계획을 세운다(T-131) — 그 사이 재파싱 승인으로 조가 늘거나 바뀌었으면 보낸 차례가 맞지 않아 400(승인한 자리를 되돌리지 않는다). Body `basedOn`(창을 연 때의 배치 지문 — GET :id 의 `current.joOrderBasis`, 꼭 보낸다): 잠근 뒤 지금 배치와 견줘 다르면 409 `code: POLICY_JO_ORDER_STALE`(그 사이 조문 행 — 항·호·목 행 포함 — 이 더해지거나 지워지거나 번호·장이 바뀌었거나, 조가 있는 장의 번호가 바뀜. 계획·'바뀐 것 없음'보다 먼저 본다. 잠금 기다림 한도의 409 에는 code 가 없다), 빠지거나 null 이면 잠그기 전에 400 `code: POLICY_JO_ORDER_BASIS_REQUIRED`('화면이 최신이 아니어서 … 새로 고친 뒤 다시 옮기세요' — 배포 전에 연 옛 화면이 견주지 않고 적용하지 않게), 형식(소문자 16진수 64자리 — 빈 글·대문자도)이 틀리면 code 없는 400(DTO). 검사 차례: 권한 403 → 형식 400 → 소속 404 → 지문 없음 400 → (잠금) 지문 409 → 계획 400(T-225) |

## versions (`/api/articles/:articleId/versions`, `/api/versions/:id`)
| Method | Path | 인증 | 설명 |
|---|---|---|---|
| GET | articles/:articleId/versions | 로그인(열람자 포함) | 조문 버전 목록 — **열람자에게는 발행 이력(시행본·이전 버전·시행 예정 — published·archived)만**, 초안·검토 중은 편집 권한자에게만(T-138). 버전마다 `_count.variableBindings`(그 버전 본문의 변수 연결 수, T-109) `structure`(발행 이력이면 얼린 계층, 초안·검토 중이면 재파싱 제안 계층)·`reparseItemId`·`reparseItem.reviewId`(재파싱 묶음의 버전, T-110 ②). **날짜 3종**(T-111): `effectiveDate`(사내 규정 시행일 — 시점 조회의 기준)·`publishedAt`(발행일, 없으면 null)·`publishedAtFromApproval`(발행일을 승인 시각으로 보정했는지)·`lawChange`(개정 후보 승인으로 발행한 버전만 `{ eventId, lawId, lawName, label, lawEffectiveDate }` — 법령 시행일은 YYYY-MM-DD, 이벤트에 없으면 null, 조항 행이 없으면(T-124 전 동기화가 지운 조항) `label` 은 이벤트 위치로 되살린 표기. 그 밖의 버전은 `lawChange: null`) |
| POST | articles/:articleId/versions | admin, editor | 초안(draft) 버전 생성 |
| GET | versions/:id | 로그인(열람자 포함) | 버전 상세 — 열람자가 초안·검토 중 버전을 물으면 404(T-138) |
| PUT | versions/:id | admin, editor | 초안 본문·변경메모 수정 |
| POST | versions/:id/submit | admin | 검토 요청 (draft→review) — 본문의 변수 표식(`{{KEY}}`, 등록된 변수만)을 **오늘(한국 날짜) 값**으로 바꿔 저장하고 그 자리를 연결로 남긴다(T-109). 값을 정할 수 없는 표식(값 없음·기간 겹침·기간 미확정)이 있으면 아무것도 바꾸지 않고 400(어느 표식이 왜) 재파싱 묶음의 버전(`reparseItemId`)이면 409 — 묶음으로만 처리한다(T-110 ②). 조문 행을 잠그고 상태를 다시 확인한다 |
| POST | versions/:id/approve | admin | 시행 승인 (review→published, 이전 published는 archived). **`effectiveDate` 확정 — 시점 조회의 기준**. 발행일 `publishedAt` 을 남기고(T-108), 개정 후보 승인과 같은 조문 잠금을 건다 — 같은 조문의 발행이 겹쳐 앞선 개정을 덮어쓰지 않게. **폐지한 조문을 다시 시행하면 시행일은 마지막 폐지일 이후**여야 한다(같은 날 가능 — 같은 날 시행분은 나중 버전이 이긴다, 아니면 400, T-126). **폐지 예정이면**(폐지 시행일이 미래) 그보다 이른 시행일로는 400 — 폐지 예정을 먼저 취소한다(T-132 ③) **변수(T-109)**: 표식이 남은 본문은 400, 검토 요청 때 표식을 바꿔 넣은 값이 그 시행일에도 맞는 값인지 다시 보고 다르면 400(변수를 잠그고 읽는다 — 같은 값 행이어도 문구를 고쳤으면 다르다, T-139), 앞 시행본의 변수 연결을 새 버전으로 옮긴다(차이로 위치 이동, 못 옮기면 "다시 이어야 함") 재파싱 묶음의 버전(`reparseItemId`)이면 409 — 묶음으로만 처리한다(T-110 ②). 조문 행을 잠그고 상태를 다시 확인한다. **그 조문에 더 늦게 시행되는 발행 이력이 있으면 그보다 이른 날로는 409**(같은 날은 된다 — 개정 후보·묶음 승인과 같은 규칙, T-132 ①). 감사 `version.approve` 는 발행과 **같은 트랜잭션**에 쓴다(T-178 — 시행 예정 철회가 이 기록을 원 기록으로 가리킨다. 감사를 쓰지 못하면 발행도 되돌려진다) |
| POST | versions/:id/reject | admin | 검토 반려(review→draft). Body: `reason`(**필수**) — 사유는 버전의 `reviewNote` 에 남아 편집자에게 보인다. 다시 검토 요청하면 지워진다 (T-10) 재파싱 묶음의 버전(`reparseItemId`)이면 409 — 묶음으로만 처리한다(T-110 ②). 조문 행을 잠그고 상태를 다시 확인한다 |
| POST | versions/:id/archive | admin | 게시본 폐지(published→archived) — **폐지 시행일부터 조문을 시행에서 뺀다**: 폐지 시행일 `repealedOn` 을 남긴다(T-126). Body(선택): `repealedOn`(YYYY-MM-DD) — 비우면 오늘(한국 날짜), **오늘이나 그 뒤만**(소급하면 400). **미래 날짜면 폐지 예정**(T-132 ③) — 상태는 승인처럼 바로 archived 지만 그날 전까지는 지금 본문이 시행 중이다(규정 상세 `repealScheduledOn`, 그 전 시행일로 승인하려면 먼저 취소). 조문 행을 잠그고(승인과 같은 잠금) 다시 확인한다 — 그 사이 내려갔으면 409, 시행일이 없으면(보정 먼저)·아직 시행 전이면·오늘 뒤에 시행될 버전이 따로 있으면·오늘 시행 중인 본문이 이 버전이 아니면 400. 응답에 `repealedOn`·`remainingPublished` — 0이면 이 조문에 게시본이 없다(전문 보기·인쇄에 본문 없이 나온다) (T-10). 감사 `version.archive`(같은 트랜잭션, details `repealedOn`·`remainingPublished`) |
| POST | versions/:id/cancel-repeal | admin | **폐지 예정 취소**(T-132 ③) — 아직 오지 않은 폐지 시행일을 지운다. 그 조문에 published 가 남아 있지 않으면 이 버전을 다시 published 로. 폐지 예정이 없으면 400, **이미 그날이 왔으면 400**(지난 폐지는 새 버전을 올려 다시 시행, T-126). 조문 행을 잠그고 다시 읽는다. 감사 `version.repeal_cancel`(details `articleId`·`repealedOn`) |
| POST | versions/:id/withdraw | admin | **시행 예정 철회**(T-132 ②) — 승인했지만 시행일 전인 버전을 **초안으로 되돌린다**(고쳐서 다시 검토 요청할 수 있다). Body: `reason`(필수, 500자 이내). 조문 행을 잠그고 다시 확인한다 — 발행 이력이 아니면 409, 이미 시행됐으면(시행일 ≤ 오늘) 400, **재파싱 묶음 버전이면 409**(승인 때 조문 자리를 함께 옮겼다 — 새 묶음으로 바로잡는다), **더 늦게 시행될 버전이 있으면 409**(뒤 판부터 철회). 되돌린 버전은 승인자·승인 시각·발행일·시행일을 비우고 검토 메모에 `시행 예정 철회(날짜 시행이었음): 사유`. 승인 때 앞 시행본에서 옮겨 온 변수 연결(`inherited`)은 풀고, 남은 published 가 없으면 가장 늦은 발행을 다시 published 로(폐지된 판이면 그대로). 되돌린 버전의 원천 연결(`sourceCandidateId`·`changeEventId`)도 뗀다(T-178 — 같은 후보를 다시 승인할 수 있게). 개정 후보로 승인한 버전이면 그 후보를 **작성 상태로** 되돌리고(반려가 아니다) **정정 전환**(`kind=correction`, `승인 철회 — 사유`)을 남긴다(T-178). 감사 `version.withdraw` 는 **정정 기록**이다(T-178) — `correctsId` 가 원 승인 감사(`amendment.approve`·`version.approve` 가운데 그 버전의 마지막 철회 뒤에 남은 마지막 것 — 없으면 비움)를 가리키고, details 에 `reason`·`before`(지운 승인자·승인 시각·발행일·시행일·개정 사유·조기 시행 이유(원 승인 감사에서)·검토 메모·원천 후보·변경 이벤트)·`after`, 그리고 `articleId`·`effectiveDate`·`restoredVersionId`·`candidateId`·`releasedBindings`. 응답은 되돌린 버전 + `restoredVersionId`·`candidateId`·`withdrawnEffectiveDate`. 규정 개정 알림 수신자에게 `[개정 철회 · 날짜 시행 예정이었음]` 알림(철회한 사람 빼고) |
| GET | versions/diff | 로그인(열람자 포함) | 두 버전의 낱말 단위 비교(`changes`·`v1`·`v2`). Query: `v1`, `v2`(버전 ID, 둘 다 필수 — 빠지면 400), 다른 회사 버전이면 404. 처음부터 `versions/:id` 뒤에 선언돼 "diff" 가 버전 id 로 잡혀 늘 404 였다(T-134 에서 앞으로 옮김). 열람자는 발행 이력끼리만(초안·검토 중이면 404, T-138) |
| POST | policies/:policyId/publish-drafts | admin | **시행본이 없는 조문(새로 넣은 조문, 폐지 뒤 다시 쓴 조문)의 초안을 한꺼번에 시행**(T-117). Body: `changeNote`(**필수**), `effectiveDate`(**필수**, YYYY-MM-DD — 이 조문들이 실제로 시행된 날. 오늘로 채우지 않는다(PAT-02), 없으면 400). 규정의 첫 시행이고 규정 시행일이 비어 있으면 같은 날로 채운다. 대상은 시행본이 없는 조문의 최신 초안·검토중 버전뿐이고, **이미 시행 중인 조문의 개정 초안은 건드리지 않는다**(그건 조문별 검토·승인). 응답 `{published}`. 감사 `version.bulk_publish` 1건, 개정 알림은 조문 수만큼이 아니라 1번("제1조 외 N건"). 폐지한 조문이 있으면 시행일이 그 폐지일 이후여야 한다 — 하나라도 어긋나면 400(조문·폐지일 목록)이고 아무것도 시행하지 않는다(T-126) 변수 표식이 남은 초안이 있으면 400(검토 요청으로 시행), 폐지 뒤 다시 시행하는 조문은 폐지한 버전의 변수 연결을 옮긴다(T-109) 재파싱 묶음의 초안은 빠진다(T-110 ②). 대상 조문을 id 순으로 잠그고 다시 확인한다. 규정 → 조문 순서로 잠그고 첫 시행 여부·초안 상태와 본문·폐지를 잠근 뒤 다시 본다 — 그 사이 바뀌었으면 409, 규정 시행일은 잠근 뒤 비어 있을 때만 채운다(T-131) |
| POST | policies/:policyId/fill-effective-date | admin | **시행일 없이 시행된 버전에 확인한 시행일 넣기**(T-123 · PAT-02, 예전 가져오기 데이터 보정). Body: `effectiveDate`(YYYY-MM-DD, **필수** — 최초 제정일이 아니라 지금 본문이 시행된 날), `reason`(**필수**). 시행일이 비어 있는 시행본(published·archived)에만 넣고, 규정 단위 시행일이 비어 있으면 함께 채운다. **같은 조문의 앞뒤 시행본과 순서가 어긋나거나 비어 있는 시행본이 둘 이상인 조문이 하나라도 있으면 409 + `conflicts[]`(label·detail)로 아무것도 바꾸지 않는다.** 넣을 것이 없으면 400. 응답 `{updated}`. 감사 `version.effective_date_fill`. 규정 → 모든 조문을 잠그고 규정 시행일을 잠근 뒤 다시 읽는다(T-131) |

## comments (`/api/articles/:articleId/comments`, `/api/comments/:id`)
| Method | Path | 인증 | 설명 |
|---|---|---|---|
| GET | articles/:articleId/comments | admin, editor, viewer | 조문 코멘트 목록 |
| POST | articles/:articleId/comments | admin, editor, viewer | 코멘트 작성 |
| PATCH | comments/:id | admin, editor | 처리완료/미처리 토글 |

## variables (`/api/variables`) — 변수 값·유효기간과 본문 위치 연결 (T-109 ①, 특허 도 9)
| Method | Path | 인증 | 설명 |
|---|---|---|---|
| GET | variables | JWT | 변수 목록 — 값마다 유효기간(`validFrom`·`validTo`, 비면 처음부터·끝 없음)·`periodConfirmed`(false = 옛 기본값을 옮긴 기간 미확정 값)·`overlapping`(같은 변수의 다른 값과 기간 겹침), 오늘 쓸 값 `current`(없으면 `currentReason`: `none`·`ambiguous`(겹침)·`unconfirmed`), `needsReview`, `bindingCount`(오늘(한국 날짜) 시행 중인 본문의 연결 수, 다시 이어야 하는 것 포함)·`scheduledBindingCount`(시행 예정 본문의 연결 수 — 조문·시행일마다 그날 이기는 판, T-132 ⑥) |
| GET | variables/:id | JWT | 변수 하나 + 오늘(한국 날짜, `asOf`) 시행 중인 본문의 연결 `bindings[]`와 시행 예정 본문의 연결 `scheduledBindings[]`(T-132 ⑥ — 둘 다 규정·조문 표기·`versionId`·`versionNum`·`effectiveDate`·`phase`(`in_force`·`scheduled`)·구간·문구·앞뒤 문맥·출현 순번·상태). 승인 때 연결은 새 버전에 복사되고 옛 버전의 연결은 남는다 |
| POST | variables | admin, editor | 변수 등록 `{ key, label, description?, value?, validFrom? }` — 첫 값은 시작일(비우면 처음부터)부터 끝 없이. 감사 `variable.create` |
| PUT | variables/:id | admin, editor | 표시명·설명 |
| DELETE | variables/:id | admin | 삭제 — 값·연결도 함께. 감사 `variable.delete` |
| POST | variables/:id/values | admin, editor | 값 추가 `{ value, validFrom?, validTo?, note? }` — 유효기간 [시작, 종료), 시작 ≥ 종료면 400. 기간이 겹쳐도 저장하고 `changedOverlaps: true` — 겹친 기간에는 값을 고르지 않는다. 변수 행을 잠근다(승인 때 값 재확인과 줄 세움). 감사 `variable.value.create` |
| PUT | variables/:id/values/:valueId | admin, editor | 값 고치기 `{ value?, validFrom?, validTo?, note?, confirmPeriod? }` — 기간을 넣거나 `confirmPeriod: true` 면 기간 미확정 값이 확정된다. 감사 `variable.value.update`(전후) |
| DELETE | variables/:id/values/:valueId | admin, editor | 값 지우기. 감사 `variable.value.delete` |
| GET | versions/:versionId/variable-bindings | JWT | 그 버전 본문의 연결(풀지 않은 것) — 다른 회사 버전은 404. 열람자가 초안·검토 중 버전을 물으면 404(연결은 미승인 문구와 앞뒤 문맥을 담는다, T-138 후속) |
| POST | versions/:versionId/variable-bindings | admin, editor | **오늘 시행 중인 버전이나 시행 예정 버전의 문구를 변수에 잇기**(버전마다 따로, T-132 ⑥) `{ variableId, start, end, text }` — 위치는 저장된 본문의 UTF-16 [start, end). 조문을 잠근 뒤 한국 날짜로 오늘 시행본·시행 예정본인지 다시 보고 아니거나 `text` 가 본문 그 구간과 다르면(그 사이 바뀜) 409, 다른 연결과 겹치면 409, 앞뒤 공백이 있으면 400. 그 버전 시행일에 맞는 값과 같은 문구면 `valueId`(직전 적용값)를 적는다. 조문을 잠근다(발행 때 연결 옮기기와 줄 세움). 감사 `variable.binding.create` |
| DELETE | variable-bindings/:id | admin, editor | 연결 풀기 — 지우지 않고 `released` 로 남긴다. 감사 `variable.binding.release`. 조문을 잠그고 다시 본다 — **오늘 시행본이나 시행 예정본의 연결만** 푼다(T-132 ⑥: 미래 시행 개정이 있어 오늘 본문이 archived 여도 풀린다). 그 버전이 이제 시행 중도 시행 예정도 아니면 409(폐지됐으면 폐지 안내). 그 버전의 연결만 푼다 — 시행 예정본에 복사된 자식 연결은 그대로 |

> 예전 `POST variables/:id/usages`(버전-변수 사용 기록)와 `defaultValue` 는 없앴다(T-109) — 위치를 가진 연결과 기간 있는 값으로 대신한다. 마이그레이션 `20261009150000_variable_values_bindings` 가 옛 기본값을 기간 미확정 값으로, 옛 사용 기록을 표식 `{{KEY}}` 이 나오는 자리마다의 연결로 옮겼다(본문에 표식이 없던 기록은 "다시 이어야 함", 변수와 버전의 회사가 다른 기록은 옮기지 않음).

## search (`/api/search`)
| Method | Path | 인증 | 설명 |
|---|---|---|---|
| GET | (root) | JWT | 통합검색. Query: `q`(필수), `page`(기본 1), `limit`(기본 20). **찾는 대상은 조문마다 지금(오늘, 한국 날짜) 시행 중인 본문 하나**다(T-127 — 시행일 전인 개정·폐지된 조문은 빠지고, 시행일 없는 예전 시행본은 현재 본문으로 본다). 응답 `searchEngine`: `pg_bigm_ready`(LIKE) / `ilike`(LIKE 가 실패했을 때) |
| GET | suggest | JWT | 통합검색 입력의 자동완성. Query: `q`. 이름에 `q` 가 든 규정(`id`·`code`·`title`)과 제목에 `q` 가 든 조문 행(`id`·`number`·`branchNumber`·`clauseNumber`·`itemNumber`·`title`·`policyId`·`policyTitle`, 조 → 가지 → 조 본문 → 항 → 목 순), 각각 최대 8개. 항·목 행은 번호가 와서 화면이 `제2조 ② 부제`로 적는다(T-211) |
| GET | related-preview | JWT | 판·법·규 연관 미리보기. Query: `type`(precedent\|law\|rule, 필수), `q`(필수), `limit`(기본 5), `sort`(relevance\|latest), `scope`(title\|fulltext) |

## ask (`/api/ask`) — 규정 근거 AI 질의응답 (T-130, D-09) — 화면: `/ask`
| Method | Path | 인증 | 설명 |
|---|---|---|---|
| GET | status | JWT(전 역할) | `{configured, provider(anthropic\|freellmapi\|mock\|null — T-208 서버 설정 `AI_QA_PROVIDER`), enabled, needsConsent, notice, consent, used, limit, userUsed, userLimit}` — 서버에 AI 키가 있는지, 회사가 켜 두었는지, 이번 달(한국 시간) 한도에 센 질문 수와 한도(회사 전체·나). 키는 내보내지 않는다. **`enabled` 는 실제 켜짐**(T-146) — 관리자가 지금 판의 고지를 확인하고 켰을 때만 true. 켜 두었지만 고지 판이 바뀌었으면 `enabled:false, needsConsent:true`(다시 확인할 때까지 꺼진 것과 같다). `notice` 는 외부 전송 고지 `{version, recipient, country, sent[], notSent, retention[], training, control, caution, summary, consentStatement}`(**제공사별 고지**(T-208) — Anthropic 은 판 3(받는 곳 Anthropic, PBC·국가 미국), 무료 제공사 묶음은 판 2(받는 곳 Google LLC·Groq, Inc.·처리 위치 지정 불가·Google 무료 등급의 학습·사람 검토). 보내는 항목(연결된 법령 조문 포함, T-209)·보관 기간·학습·질문 화면의 한 줄 요약·관리자가 체크하는 동의 문장 — 화면이 그대로 그린다. 제공사를 바꾸면, 그 제공사의 지금 판을 확인하지 않은 회사는 관리자가 다시 확인할 때까지 꺼진다(전에 그 판에 동의해 둔 회사는 되돌리면 바로 켜진다 — 런북 7-9-1 7번). 한국어로만 낸다. 조문 상한·보관 일수·한 줄 요약·동의 문장이 모두 판에 묶여 있다), `consent` 는 마지막으로 확인한 `{noticeVersion, consentedAt}` 또는 null. 웹 메뉴는 `configured` 이고 (`enabled` 이거나 관리자)일 때만 보인다 |
| POST | (root) | JWT(전 역할) | 규정에 대해 묻기. Body `question`(2~500자), `policyIds`?(T-219 질문 범위 — 그 회사의 활성 규정 id 최대 100개, 겹치면 400. 주면 그 규정 안에서만 조문을 찾고 AI 에 준다. 그 회사의 활성 규정이 아닌 것이 섞이면 구분 없이 같은 400 `AI_QA_SCOPE_INVALID`(응답 본문도 같다) — 기록 행도 한도 차감도 없다. 확인 차례는 꺼짐·고지 403 → 범위 400 → 앞 질문 400(T-220) → 한도 429. 확인한 뒤 답을 쓰기 전에 비활성이 된 규정은 조문 찾기에서 빠진다(범위는 좁아지기만 한다). 범위 안에 시행 중 조문이 없으면 `no_regulations` 로 AI 를 부르지 않는다. 응답에 `scope` — 고른 범위의 그때 `[{ id, title, code }]`(비었으면 회사 전체)). `parentId`?(T-220 이어서 묻기 — 앞 응답의 `id`) 를 주면 그 답이 근거로 댄 조문이 지금 든 조를 후보로 더한다(4개까지 — 그 수만큼 자리를 남기고 AI 가 고른 조 8~10개 다음에, 합쳐 12개 상한. 지금 시행 중이고 이번 범위 안인 것만 — 조문 id 로 찾아 조 번호가 바뀌어도 같은 조). 앞 질문·답의 글은 보내지 않는다. 본인·보관 기간 안·답을 냈고 근거(회사 조문)를 남긴 기록이 아니면 구분 없이 같은 400 `AI_QA_PARENT_INVALID`(기록·한도 차감 없음 — 범위 확인 다음, 한도 앞). 응답에 기록 `id`·`parentId`. **근거는 지금 시행 중인 본문뿐**(시점 조회 규칙과 같다 — 초안·미래 시행·폐지 조문은 후보가 아니다). ① 조 목차(규정명·조 제목)에서 AI 가 관련 조를 고르고 질문 낱말이 든 조를 더해 최대 12개 조 ② 그 본문에 참조 번호(R)를 붙이고, 그 조에 **확정된 법령 연결**이 있으면 연결된 법령 조문의 오늘 시행 중 문구에 참조 번호(L)를 붙여 함께 주고(T-209 — 추천 연결·개정 후보는 넣지 않는다), 정해진 칸(직답·검토 행·목록 종류·권고·종합 의견·근거 요약·근거 번호)을 받는다(T-207) ③ 준 번호 밖의 근거는 버리고, 남는 근거가 없으면 답하지 않는다. 칸을 못 채운 답(판단을 여섯 값 중 하나로 읽을 수 없는 답 — '보완 불필요'처럼 결함 낱말을 다시 부정한 표기 포함)은 무료 제공사면 다음 허용 모델로 다시 받고, 끝내 못 받으면 502 '정해진 모양으로 받지 못했습니다'(한도에 센다). Anthropic 은 모델이 하나라 다시 받지 않고 바로 502 다(Anthropic 은 길이 제한에서 끊기면 502 '너무 길어 끊겼습니다', JSON 으로 읽지 못하면 502 '답을 읽지 못했습니다'를 낸다. 무료 제공사는 이 둘도 형식 미달로 보고 다음 모델에 넘긴다). 응답 `{answerable, reason?(no_regulations\|no_candidates\|no_basis\|refused), blocks[](**T-207 부터 늘 [paragraph(직답 — 굵게는 `**` 짝), review(rows[]: area·law·current·verdict(부합\|대체로 부합\|부분 부합\|보완 필요\|추가 확인 필요\|해당 없음)·advice), priorities(kind amend\|summary, items[]: title·detail), paragraph(종합 의견), paragraph(근거 요약 — 비면 빠진다)] 순서** — paragraph·list·table 은 T-207 전 모양), lawCitations[](ref L번호, lawId, lawName, lawArticleId, label, title, content=오늘 시행 중 법령 문구, scheduledOn=시행 예정 개정일), citations[](ref, articleId, policyId, policyTitle, policyCode(규정 코드), label, joTitle, number, branchNumber, clauseNumber, itemNumber, content=DB 의 시행 중 본문), consulted[](살펴본 조), usage{used, limit}}`. 꺼져 있으면 403 `AI_QA_DISABLED`, 고지가 바뀌어 관리자가 다시 확인해야 하면 403 `AI_QA_NOTICE_CHANGED`(T-146 — 둘 다 한도에 세기 전, 기록 행을 만들기 전에 거른다. 그 뒤에도 외부로 보내기 직전마다(조 고르기·답하기, 실패해 다시 보낼 때도 — SDK 자동 재시도는 끄고 직접 다시 보낸다) 다시 보고, 그사이 꺼졌으면 보내지 않고 같은 403 — 기록에 사유를 남기고, 고르기 전에 막혔으면 한도에서 돌려준다), 회사 월 한도를 넘으면 429 `AI_QA_MONTHLY_LIMIT`, 내 월 한도를 넘으면 429 `AI_QA_USER_MONTHLY_LIMIT`, 서버 미설정 503("아스트룸에 문의"), AI 호출 실패 502/503. **한도는 AI 를 부르기 전에 센다** — 회사 단위 잠금 아래에서 세고 기록 행을 먼저 만들어 동시 질문이 함께 넘지 못하고, AI 호출 실패·거절·끊긴 응답도 센다(`failure` 에 사유). AI 를 부르기 전에 끝난 질문(no_regulations, 부르기 전에 꺼졌거나 오류, 무료 제공사의 통합 키가 아직 없거나 허용 밖 제공사가 답한 뒤 10분 점검 중이라 보내지 않은 질문 — T-208)만 돌려준다. 허용 밖 제공사가 답하면 그 답은 버리고 503 'AI 연결 설정을 점검해야 합니다'이며, 기록의 `failure` 는 `offlist:<답한 곳> — …`(답한 곳 표시가 없으면 `표시 없음`)이다. 응답 `usage` 는 `{used, limit, userUsed, userLimit}` |
| PATCH | settings | admin | 회사의 규정 질문 켜기/끄기. Body `enabled`(bool), `noticeVersion`(정수 — **켤 때 필수**, 관리자가 확인한 `notice.version`). 회사마다 꺼진 채 시작한다(T-146, D-09 재결정 2026-10-14). 켤 때 판이 없거나 지금 판이 아니면 400 `AI_QA_NOTICE_REQUIRED`(아무것도 바꾸지 않는다). 켜면 확인한 사람·시각·판을 회사 행에 남긴다. 끄기는 확인 없이 된다. 조건부 갱신이라 상태가 실제로 바뀐 경우에만 감사 `ai_qa.settings_change` — 켤 때 details `{enabled:true, noticeVersion, consentedBy:{name, email}}`, 끌 때 `{enabled:false}`. 플랫폼 관리자가 회사 대신 켜는 길은 없다. 응답은 `GET status` 와 같다 |
| GET | history | JWT(전 역할) | **내 지난 질문**(T-218, SRS SEARCH-10) — 본인 것만(관리자도 남의 질문은 보지 못한다), 보관 기간(90일) 안, 최신순. Query `cursor`(앞 쪽 응답의 `nextCursor`, uuid)·`limit`(1~50, 기본 30). 응답 `{ items: [{ id, question, createdAt, outcome, parentId }], nextCursor }`(`parentId` 는 이어 물은 질문의 앞 질문 기록 id, T-220 — 앞 질문이 지워졌어도 남는다) — `outcome` 은 `answered`·`no_regulations`·`no_candidates`·`no_basis`·`refused`·`failed`(오류로 답을 받지 못함)·`unfinished`(처리 중이었거나 도중에 끊김). 기록의 오류 문구(`failure`)는 내보내지 않는다. AI 를 부르지 않아 월 한도에 세지 않는다. 꺼진 회사 403 `AI_QA_DISABLED`, 고지 재확인 대기 403 `AI_QA_NOTICE_CHANGED`, 내 기록이 아닌 cursor 400 `AI_QA_HISTORY_CURSOR`(cursor 기록이 그사이 보관 기간을 넘겼을 뿐이면 400 이 아니라 빈 쪽) |
| GET | history/:id | JWT(전 역할) | 지난 질문 다시 보기(T-218) — `{ id, question, createdAt, outcome, parentId, parent, scope, snapshot, result }` — `scope` 는 물을 때 고른 범위 `[{ id, title, code }]`(T-219 — 물은 때의 이름·코드 그대로 기록에 남긴 값, 비었으면 회사 전체. 목록에는 싣지 않는다). `parent` 는 이어 물은 질문의 앞 질문 `{ id, question }`(T-220 — 본인 것·보관 기간 안에 남아 있을 때만, 아니면 null). `result` 는 POST 응답과 같은 모양(`usage` 없음)으로, **물은 때 남긴** 답·근거 조문 원문·법령 근거·살펴본 조문이다(그 뒤 규정이 바뀌어도 그대로). 오류·처리 중이던 질문은 `result: null`. 답하지 못한 결과는 사유와 살펴본 조문만 있다(답 본문·근거는 POST 응답에서도 비어 있다). `snapshot: false` 는 근거를 남기기 전(T-218 전)의 기록이라 답 본문만 있다 — T-218 뒤에 마무리한 기록은 답하지 못했어도 true. 남의 것·다른 회사 것·보관 기간이 지난 것은 404 `AI_QA_HISTORY_NOT_FOUND`, id 가 uuid 가 아니면 400. 403 은 목록과 같다 |

## templates (`/api/templates`)

> 컨트롤러 전체에 `@MinPlan('pro')`가 적용되어 **Starter 플랜은 모든 템플릿 엔드포인트가 차단**된다(403).

| Method | Path | 인증 | 설명 |
|---|---|---|---|
| GET | (root) | JWT (Pro+) | 출력 템플릿 목록 |
| GET | :id | JWT | 템플릿 상세 |
| GET | :id/revisions | JWT | 템플릿 변경 이력(audit 기반) |
| POST | (root) | admin | 템플릿 생성 (Pro: basic 모드, Enterprise: HTML/CSS) |
| PUT | :id | admin | 템플릿 수정 |
| DELETE | :id | admin | 템플릿 삭제 |
| POST | :id/clone | admin | 템플릿 복제 |
| POST | :id/set-default | admin | 테넌트 기본 템플릿 지정 |
| POST | :id/restore | admin | 지정한 이력 시점으로 복원. Body: `revisionId`(=`:id/revisions` 의 `id`). 감사 로그에 `template.restore` 로 남아 일반 수정과 구분된다(T-58) |

## tenant-branding (`/api/tenant-branding`)

> 회사(테넌트) 브랜딩. 플랫폼(운영사) 브랜딩인 `/platform-branding` 과 다르다.

| Method | Path | 인증 | 설명 |
|---|---|---|---|
| GET | (root) | JWT | 회사 로고·배지 문자 조회. **플랜·역할 제한 없음** — 헤더는 모든 구성원이 그린다. 저장된 적 없으면 기본값 + `updatedAt: null` |
| PUT | (root) | admin (Pro+) | 저장. Body: `brandMark`(2자로 잘림), `logoDataUrl`(`data:image/…` 만, 350KB 이하), `logoWidth`·`logoHeight`(16~96) |

## notifications (`/api/notifications`)
| Method | Path | 인증 | 설명 |
|---|---|---|---|
| GET | (root) | JWT | 알림 목록. `kind`: `policy_revision`(개정 시행 — `policyId` 로 규정 화면. 사내 시행일이 오늘 뒤면 제목이 `[개정 발행 · 날짜 시행 예정]`, 본문에 시행일 줄 — 일반 승인·한꺼번에 시행·재파싱 묶음 승인 모두, T-132 ④. 본문의 `조문:` 줄은 조 머리 표기 `제1조(목적)`, 항·목이면 `제1조제2항(부제)` — 직접 승인·개정 후보 승인·철회 모두 같다, T-211. 시행 예정을 철회하면 `[개정 철회 · 날짜 시행 예정이었음]` — 철회한 시행일과 사유, T-132 ②) / `law_amendment`(법령 개정으로 개정 후보가 생김, T-106 — `link` 로 법령 화면의 그 변경. 후보를 승인·반려하면 검토를 요청한 사람에게 `[개정 후보 승인]`·`[개정 후보 반려]` 규정명 조문 — 조문은 `제1조(목적)` 꼴, T-211). `link` 는 규정이 아닌 화면으로 가는 알림의 이동 경로. 2026-12-20 부터 `law_amendment` 는 갈래마다 제목·받는 사람·묶음이 다르고(T-159·T-240), 입법 동향 `legislative_trend`(T-242)가 더해졌다 — 아래 표 |
| GET | unread-count | JWT | 미읽음 수 |
| PATCH | :id/read | JWT | 알림 읽음 처리 |
| POST | read-all | JWT | 전체 읽음 처리 |

> 알림 종류별 제목·받는 사람·이동 주소(2026-12-20, T-159·T-240·T-242). 웹의 알림 종은 `kind` 를 읽지 않고 `link` 로 이동한다 — 법령 쪽 알림은 모두 `law_amendment` 라 제목 머리로 갈린다. 목록 응답의 모양(`kind`·`title`·`body`·`link`)은 그대로다.

| kind | 제목 | 언제 | 받는 사람·건수 | link |
|---|---|---|---|---|
| `law_amendment` | `[법령 개정] 법령명 조항` — 그 사람 몫 후보가 있는 변경이 여럿이면 `… 외 N개 조항` | 법령 동기화 끝의 개정 후보 자동 생성(T-106) | 후보가 든 규정마다 정한다 — 규정의 '개정 알림 팀·개인'(`revisionNotify`)이 켜져 있으면 그 개인과 팀 구성원 가운데 그 회사의 관리자·편집자, 그런 사람이 없는 규정(꺼짐·지정 없음·지정한 사람이 모두 직원이거나 다른 회사 사람)은 관리자·편집자 전원. 한 사람에 (회사, 법령 판)마다 1건이고 본문은 그 사람 몫 후보만 센다. 판 기록이 없는 변경(같은 판 다시 등록, 판 기록 전의 옛 이벤트)은 변경마다 1건(T-159, SRS LAW-6a ②) | `/laws/:lawId?change=:eventId` — 그 사람 몫 후보가 있는 첫 변경 |
| `law_amendment` | `[법령 개정] 개정 후보 N건`(N 은 그 사람 몫) | 연결 확정(하나씩·한꺼번에) 뒤, 배포 때 일괄 처리(T-149·T-166) | 위와 같은 규칙(T-159). 확정·일괄 처리 한 번에 사람마다 1건 | `/amendments` |
| `law_amendment` | `[법령 개정] 개정 후보를 만들지 못했습니다` | 연결은 확정했는데 후보 생성이 실패(T-149) | 관리자·편집자 전원 | `/laws/:lawId`(실패한 법령이 여럿이면 `/laws`) |
| `law_amendment` | `[법령 개정 · 확인 필요] 법령명` | 법령 동기화 끝의 이벤트 처리 — 바뀐 조항(그 위 조·항 포함)에 확정 전 추천 연결이 걸린 조문이나 그 법령을 조 번호 없이 언급한 조문이 있는 회사. 확정 연결로 후보 알림을 받는 회사도 그런 조문이 따로 있으면 함께 받는다(T-240, SRS LAW-30) | 관리자·편집자 전원. 회사·법령 판마다 1건 | `/laws/:lawId?change=:eventId` — 같은 조문의 확정 연결 없이 추천만 닿는 조문이 있는 첫 변경, 언급뿐이면 판의 첫 변경 |
| `law_amendment` | `[개정 후보 승인]`·`[개정 후보 반려]` 규정명 조문 | 후보 승인·반려(T-108) | 검토를 요청한 사람·후보를 만든 사람 | `/amendments/:id` |
| `legislative_trend` | `[입법 동향] 새 검토 항목 N건` / `[입법 동향] 단계가 바뀐 검토 항목 M건` / `[입법 동향] 새 검토 항목 N건 · 단계 변경 M건` | 입법 동향 회사별 맞추기(수집 끝·다시 맞추기, T-242, SRS NOTIFY-4) | 관리자·편집자 전원. 맞추기 한 번에 회사마다 1건 | `/trends` |
| `policy_revision` | 위 `GET (root)` 설명 그대로 | 조문 승인·한꺼번에 시행·묶음 승인·개정 후보 승인·시행 예정 철회 | 규정의 '개정 알림 팀·개인'(직원 포함 — 역할로 거르지 않는다. 받는 사람 계산은 T-159 부터 개정 후보 알림과 같은 함수) | 없음(`policyId` 로 규정 화면) |

> `[법령 개정]` 후보 알림의 본문은 조문 수(한 조문이 변경 둘로 후보 둘을 받으면 후보 수도), 규정 이름(셋까지, 나머지는 `외 N개`), 직접 써야 하는 후보 수, 판 표기(공포번호·공포일·시행일 — 판이 없는 변경은 법령 시행일), 승인 안내 순이다. `[법령 개정 · 확인 필요]` 의 본문은 판 표기, `바뀐 조항에 추천 연결이 걸린 우리 조문 N곳: …`, `이 법령을 조 번호 없이 언급한 우리 조문 N곳: …`(조문 이름은 세 곳까지, 나머지는 `외 N곳`, 수가 0인 줄은 뺀다), 할 일(추천 연결이 있으면 확정, 언급뿐이면 조항에 연결하고 확정) 순이다. 같은 판에 확정 연결과 추천 연결이 함께 걸린 회사는 두 알림을 다 받을 수 있다. 다만 같은 변경에 같은 조문의 확정 연결도 닿는 추천은 그 변경으로는 추천 쪽 수에 넣지 않는다 — 그 조문은 확정 연결만 걸린 조문과 같이 다룬다(동기화가 후보를 만들면 후보 알림, 건너뛰면 그 조문으로는 이 판의 알림 없음). 다른 변경에 확정 없이 닿으면 센다. 그래서 겹친 추천만 남고 다른 조문의 언급도 없는 회사는 확인 알림을 받지 않는다(2026-12-21 T-240 최종 재검토 — PM 확인 대기, 대장 D-33). `[입법 동향]` 본문은 새 검토 항목 수(법률안·공포 법령으로 나눈 수)와 단계가 바뀐 항목 수, 묶음마다 확정 정도(`법률안`·`국회 통과(공포 전)`·`공포`·`폐기`)를 머리에 붙인 문서 제목 세 건까지(공포 → 국회 통과 → 법률안 → 폐기 순, 공포 법령에는 시행일, 단계가 바뀐 법률안에는 바뀐 단계)와 `외 N건`, 법률안이나 공포 전 문서가 하나라도 있으면 '아직 확정된 법령이 아니다'는 안내 줄 순이다. 등록 법령의 공포는 `[법령 개정]` 후보 알림과 겹칠 수 있지만 합치지 않는다.

## notification-groups (`/api/notification-groups`)
| Method | Path | 인증 | 설명 |
|---|---|---|---|
| GET | (root) | admin, editor | 알림 수신 팀 목록 |
| POST | (root) | admin | 알림 수신 팀 생성 |
| PATCH | :id | admin | 팀명·멤버 수정 |
| DELETE | :id | admin | 팀 삭제 |

## regulation-parse (`/api/regulation-parse`) — 화면: `/policies/import` (T-12, 8/12)
| Method | Path | 인증 | 설명 |
|---|---|---|---|
| POST | upload | admin, editor | PDF 업로드 → 텍스트 추출(Python pdfplumber/pymupdf) → 조항 트리. 최대 30MB. 파싱에 성공하면 **원문 PDF를 세션 이름(`<세션id>.pdf`)으로 보관**해 `extractMeta.sourceFile` 에 적는다(등록 시 첨부로 옮김, 미등록은 일주일 뒤 정리). 한글 파일명은 latin1 해석을 바로잡아 `fileName` 에 저장 (T-120) |
| GET | :id | admin, editor | 파싱 세션 조회 — 등록 전 원문(추출 본문·미리보기 트리)이라 열람자는 403(T-142, 예전엔 열람자도 읽었다) |
| PATCH | :id/tree | admin, editor | 파싱 트리 수정. DTO에 `@Type(() => Object)` 필수 — 없으면 전역 ValidationPipe가 노드를 `[]`로 만든다(C-14). 반영·새 규정 등록에 이미 쓴 원문이면 409 — 반영이 원문을 잡고 있으면 끝날 때까지 기다렸다가 판정한다(T-131) 트리 노드의 `effectiveNotes`(법령 조항 전용 칸, T-144)는 떼고 저장한다 — 법제처 가져오기 세션도 처음부터 이 칸 없이 만든다 |
| POST | :id/commit | admin, editor | 파싱 결과 → 규정(Policy) 등록. 응답 `{policyId, sessionId, articleCount}`. 트리를 장·절·조·항·목으로 옮긴다(T-88·T-89). **원문 조·항·호 번호를 그대로 쓰고**(가지 조문은 `branchNumber`), 첫 조 앞의 글(문서 제목 등)은 조문이 아니라 규정 설명으로, 부칙·별표·서식은 규정 부칙·별표로 보낸다. 항·목은 제목 칸의 번호 표기를 버리고 문장을 본문으로 쓴다(예전 모양 세션의 제목 칸 문장도 살린다). 조문은 바로 시행 상태로 등록되고, 업로드한 원문 PDF는 규정 첨부파일로 붙는다 (T-115·T-118·T-120). Body 의 **`effectiveDate`(YYYY-MM-DD)는 필수**(T-123) — 가져오는 본문이 실제로 시행된 날이며 첫 버전과 규정 단위 시행일에 들어간다. 없거나 없는 날짜면 아무것도 만들지 않고 400 본문에 등록된 변수의 표식이 있으면 400(바로 시행하는 본문이라, T-109). **한 번에 저장**(T-135) — 규정·장·절·조문·첫 버전(만든 사람 `createdBy` 포함)·부칙·감사 기록·원문 사용 표시를 트랜잭션 하나로 넣는다. 중간에 실패하면 아무것도 남지 않고 같은 원문으로 다시 확정하면 된다. 이미 반영·등록에 쓴 원문이면 409 `이 원문은 이미 다른 반영이나 새 규정 등록에 썼습니다 — 원문을 다시 가져오세요.`(예전 400 `이미 커밋된 세션입니다.`), 확정하는 사이 미리보기를 고쳤으면 409 `등록하는 사이 원문 미리보기가 바뀌었습니다 — 미리보기를 다시 확인하고 등록하세요.`, 플랜 상한 403·코드 중복 409 는 회사 행을 잠근 뒤 센다. 원문 PDF 는 저장 전에 새 규정의 첨부 자리로 복사해 두고 원본은 확정 뒤에 지운다 — 복사하지 못하면 500 `원문 PDF를 첨부하지 못해 등록하지 않았습니다 — 잠시 뒤 다시 시도하세요.`(원본은 남는다). 감사 기록(`policy.create`·`chapter.create`·`section.create`·`policy.file.upload`)의 `details.sessionId` 로 어느 원문으로 만들었는지 남는다. 확정한 뒤 서버가 새 규정의 법령 인용 찾기를 이어서 돌린다(2026-12-20, T-166 — 응답과 상관없이 추천까지만, law-links 절의 '가져오기 뒤 자동 찾기'). 기존 규정과 비교(`:id/reparse`)는 대상이 아니다 |
| POST | :id/reparse | admin, editor | **기존 규정과 비교(T-110 ①, 재파싱)** `{ policyId }` — 이 원문을 고른 규정의 조문과 계층·내용 지문 두 축으로 맞춘 **재파싱 검토**를 만든다(201, 응답은 `GET /reparse-reviews/:id` 와 같다). 규정 데이터는 바꾸지 않는다. 같은 원문·같은 규정의 열린 검토는 지나간 것(`superseded`)이 되고 사람이 정한 결정은 같은 항목(종류·재파싱 행·기존 조문·후보가 같고 결정 규칙에 맞을 때)으로 옮겨 온다. 미리보기가 준비되지 않았거나 이미 새 규정으로 등록한 원문이면 400, 다른 회사의 원문·규정이면 404. 감사 `reparse.compare`. 잠근 뒤(규정 → 열린 검토 → 원문, T-131) 다시 본다 — 그 사이 원문을 반영·등록에 썼으면 409 `원문을 다시 가져와`, 원문 트리·규정 상태가 바뀌었으면 409 `다시 비교`. 앞 검토는 그때 열려 있는 것만 지나감으로 돌린다 |

## reparse-reviews — 재파싱 검토 (T-110 ①) — 화면: `/policies/:id/reparse/:reviewId`
| Method | Path | 인증 | 설명 |
|---|---|---|---|
| GET | /reparse-reviews/:id | admin, editor | 검토 1건 — `status`(open·superseded·applied), `algorithm`(`reparse/1`)·`normalizer`(`norm/1`), `summary`(종류별 개수 `counts`·장 단위 변경 `chapters`·부칙·별표 수(이번 비교에서 뺌)·작업본이 있는 조문 수), `undecided`(결정이 남은 항목 — 옮김·본문 바뀜·판정 보류·새 조문 후보), `stale`(비교한 뒤 규정이 바뀜 — 장·절·조문 계층·제목, 비교 대상 버전, 작업본), `sourceChanged`(비교한 뒤 원문 트리를 고침), `items[]` — `kind`(same 그대로·moved 옮김·changed 같은 자리 본문 바뀜·ambiguous 판정 보류·new 새 조문 후보·missing 원문에 없음), `articleId`, `parsed`(재파싱 행: 계층·장·절·제목·본문·지문·번호 다시 매김), `stored`(비교 대상: 최근 발행본(시행 예정 포함), 발행 이력이 없으면 최신 작업본 — 버전 id·번호·상태·시행/폐지일·본문·지문, 계층·장·절·제목, 작업본), `candidates`(판정 보류 후보), `reasons`(번호·본문·띄어쓰기만·상위 조·하위 항·앞뒤 조·빈 본문·번호 다시 매김·폐지·중복), `changes`(본문·띄어쓰기만·번호·장·절·제목), `recommended`, `decision`·`targetArticleId`·`decidedBy`·`decidedAt`, 본문 바뀜이면 낱말 단위 `diff`. 다른 회사 검토면 404 **2단계(T-110 ②)**: `status` 에 `applied`(반영 — 묶음 초안)·`submitted`(묶음 검토 요청)·`approved`·`rejected`, `plan`(승인 때 만들 장·절·새 조문, 장·절 번호·제목 변경, 버전 없는 조 머리 행 옮김, 폐지), 반영·검토 요청·승인·반려 시각과 사람, `effectiveDate`·`changeNote`·`rejectReason`, 항목마다 `outcome`(개정·자리 옮김·장 변경 초안, 새 조문, 폐지 예정·함·미결, 보류, 유지)과 `version`(그 항목의 묶음 버전). 반영·검토 요청 뒤의 `stale` 은 그때의 묶음 지문과 지금이 다름(그 단계로 넘어갈 수 없다) |
| PATCH | /reparse-reviews/:id/decisions | admin, editor | `{ items: [{ id, decision, targetArticleId? }] }` — 옮김: `accept`·`new`·`hold` / 본문 바뀜: `amend`·`new`·`hold` / 판정 보류: `pick`(후보 중, `targetArticleId`)·`new`·`hold` / 새 조문 후보: `new`·`link`(원문에 없는 기존 조문에 잇기)·`hold` / 원문에 없음: `keep`·`repeal`(관리자) 또는 `null`(미결). **한 기존 조문은 한 항목만** 가리킨다(400), 이어진 원문에 없는 조문은 유지·폐지를 정하지 않는다(400), 다른 검토의 항목 id 는 400, 지나간 검토면 409. 규정 → 검토 행 순서로 잠가 결정끼리, 그리고 반영·다시 비교·조문 지우기와 줄 세운다(T-131 — 반영이 먼저 잡았으면 끝난 뒤 409) 옮김·본문 바뀜을 `new` 로 돌리면 그 기존 조문의 **원문에 없음 항목**을 곧바로 만들고(유지·폐지를 반영 전에 정한다), 되돌리면 거둔다(T-110 ②). 반영한 뒤에는 409 |
| POST | /reparse-reviews/:id/apply | admin, editor | **반영**(T-110 ②) — 결정이 모두 정해진 열린 검토만(아니면 400). 규정 → 조문(id 순) → 검토 행 → 원문 잠금 아래(T-131 — 결정·상태는 잠근 뒤 읽는다) 비교 때의 규정 상태·원문 트리를 다시 확인해 다르면 409. 기존 조문의 **묶음 초안**(본문·제안 계층, `reparseItemId`)만 만들고 지금 본문·계층은 그대로 둔다 — 새 조문·새 장·절은 계획에만(승인 때 만든다). 장·절 번호·제목이 바뀌면 그 장·절의 시행 중인 조문에 계층만 바꾸는 초안. 묶음이 아닌 초안·검토 중 버전이 남은 조문을 바꾸려 하면 409(그 항목을 보류로 두면 된다), 반영할 변경이 없으면 400. 원문은 다 쓴 것으로 둔다. 감사 `reparse.apply` |
| POST | /reparse-reviews/:id/submit | admin, editor | **묶음 검토 요청** — 반영한 묶음만. 반영 때의 묶음 지문(장·절·조문 계층, 발행 이력의 상태·시행일·폐지일·얼린 계층, 작업본, 계획)과 지금이 다르면 409. 묶음 초안을 한꺼번에 검토 중으로(변수 표식은 오늘 값으로). 감사 `reparse.submit` |
| POST | /reparse-reviews/:id/approve | **admin** | **묶음 승인** `{ effectiveDate, changeNote }` — 검토 요청한 묶음만, 같은 시행일로 전부 되거나 전부 안 된다. 묶음 지문(검토 요청 뒤엔 묶음 본문까지)이 다르면 409, 그 조문에 더 늦은 시행본이 있으면 409, 폐지 뒤 다시 시행이면 폐지일 이후, 변수 표식·값 확인, **승인 시행일부터 그 뒤의 모든 시행일에서 같은 자리에 시행 중인 조문이 둘이 되면 409**. 시행일이 미래인데 폐지로 정한 조문이 번호·제목이 바뀌는 장·절에 있으면 409. 통과하면: 계층이 바뀌는 조문의 발행 이력을 그때 계층으로 얼리고, 장·절을 만들거나 고치고, 묶음 버전을 후속 버전으로 발행(제안 계층을 조문 행에, 변수 연결 이어받기), 버전 없는 조 머리 행을 옮기고, 새 조문(첫 버전 그 시행일)을 만들고, 시행일이 오늘 이전이면 폐지로 정한 조문을 그 날로 폐지(미래면 미결). 감사 `reparse.approve`, 개정 알림 한 번. 새 조문 본문의 변수 표식도 다시 본다(T-131 — 반영 뒤 등록된 변수면 400, 묶음을 반려하고 다시 비교) |
| POST | /reparse-reviews/:id/reject | **admin** | **묶음 반려** `{ reason }` — 반영했거나 검토 요청한 묶음만. 묶음 초안을 거두고(새 조문·장은 아직 없다) 원문을 다시 비교할 수 있게 돌려 둔다 — 같은 원문으로 다시 비교하면 반려한 검토의 결정을 옮겨 온다. 감사 `reparse.reject` |
| POST | /reparse-reviews/:id/items/:itemId/resolve | admin, editor | 승인·반려 뒤 원문에 없는 조문 `{ decision: keep \| repeal }` — 유지로 닫거나 오늘 폐지(관리자, T-126 절차 그대로). 승인 전이면 409, 이미 폐지했으면 409, 원문에 없음 항목이 아니면 400. 규정 → 조문 → 검토 행을 잠그고 다시 읽으며, 폐지와 항목 결과는 한 트랜잭션이다(T-131 — 함께 누른 유지는 409, 중간에 실패하면 폐지도 되돌린다) |
| GET | /policies/:policyId/reparse-reviews | admin, editor | 이 규정의 재파싱 검토 최근 20건 — `status`·`sourceName`·`counts`·`undecided`·`deletionUndecided`(원문에 없는데 유지·폐지를 정하지 않았고 다른 항목에 이어지지도 않은 조문) |

## admin (`/api/admin`)

> 관리자(`admin`) 전용. 규정 가져오기 화면의 **JSON 일괄 등록** 탭에서 쓴다.

| Method | Path | 인증 | 설명 |
|---|---|---|---|
| POST | import/policies/validate | admin | **사전 검사**(200). 넣지 않고 문제를 전부 모아 돌려준다. 응답 `{issues[], canImport, summary}` (T-13). 규정 상한을 넘으면 `limit: {code: 'POLICY_LIMIT_REACHED', plan, max, used}` 도 싣는다(T-198 — 저장의 400 본문에도 같은 값, 다른 생성 경로의 403 과 같은 코드) |
| POST | import/policies | admin | 일괄 등록. 한 트랜잭션 — 하나라도 걸리면 전부 무산된다. 검사에 걸리면 400 + `issues`. 규정마다 `effectiveDate`(YYYY-MM-DD) — `publish: true` 조문이 하나라도 있으면 **필수**이고 그 시행본과 규정 단위 시행일에 들어간다(T-123, "오늘"로 채우지 않는다) 바로 시행(`publish: true`)하는 조문에 변수 표식이 남아 있으면 400 — 초안으로 가져와 검토를 요청한다(T-109). 저장할 때 회사 행을 잠근 뒤 상한·코드 중복을 다시 본다(T-135 — 사전 검사 뒤 다른 요청이 자리·코드를 가져갔으면 403·409). 감사 기록(`admin.import_policies`)도 같은 트랜잭션. 저장한 뒤 서버가 새 규정마다 차례로 법령 인용 찾기를 돌린다 — 한 규정이 실패해도 나머지는 훑는다(2026-12-20, T-166, law-links 절의 '가져오기 뒤 자동 찾기') |

> **사전 검사가 보는 것**: 코드 중복(기존/파일 안), 빈 코드·제목, 길이 초과, 장·조 번호 형식 → 오류. 장 없음, 빈 본문, 조 번호 겹침·건너뜀 → 경고. **플랜 규정 상한**도 여기서 본다 — 예전에는 일괄 가져오기가 상한을 통과해 Starter(5건)가 한 번에 100건을 넣을 수 있었다.

## audit (`/api/audit-logs`)

> 관리자(`admin`) 전용. 감사 로그에는 다른 구성원의 활동이 함께 담긴다.

| Method | Path | 인증 | 설명 |
|---|---|---|---|
| GET | (root) | admin | 목록. Query: `action`(정확히 일치 / 끝에 `.` 이면 접두어 묶음), `userId`, `entityType`·`entityId`(정확히 일치, 각 64자 이내 — 한 대상의 기록만, T-178), `from`·`to`(YYYY-MM-DD, **한국 날짜 기준·종료일 당일 포함** — 한국 그날 0시 이상 ~ 다음 날 0시 미만, T-129. 없는 날짜는 거르지 않는다), `page`, `limit`(기본 50, 최대 200). 응답 `{rows, total, page, limit}`. **`rows` 에는 `details` 본문이 없다** — `hasDetails`·`keys` 만 (T-11). 줄마다 `correctsId`(이 기록이 정정한 원 기록)·`correctedCount`(이 기록을 정정한 같은 회사 기록 수) (T-178) |
| GET | actions | admin | 이 회사에 쌓인 액션 종류·건수 (필터 드롭다운용) |
| GET | actors | admin | 기록을 남긴 적 있는 사용자 목록 (필터용) |
| GET | :id | admin | 기록 상세 — `details` 본문 포함. **정정 사슬**(T-178): `corrects`(이 기록이 정정한 원 기록 — id·action·대상·시각·수행자)와 `correctedBy[]`(이 기록을 정정한 기록 — 같은 항목 + 정정 사유 `reason`). 원 기록과 정정 기록은 대상이 다를 수 있다(후보 승인 ↔ 버전 철회) — 대상이 아니라 정정 대상 열로 잇는다 |

> 원천 연결 떼기 감사 `version.source_detach`(대상 = 그 버전) — details `cause` 는 떼게 한 것: `amendment.approve`(같은 후보 재승인, `newVersionId` 있음)·`amendment.reject_correct`·`amendment.edit`(반려에서 다시 열기)·`migration`(T-178 마이그레이션이 그 전 철회 초안을 정리, 수행자 없음). (T-178)

> **감사 로그는 추가만 한다**(T-178, 특허 도 12). 앱에는 감사 기록을 고치거나 지우는 API·코드가 없고(가드 시험), 승인·반려 뒤의 정정은 원 기록을 그대로 두고 원 기록을 가리키는(`correctsId`) 정정 기록으로 남는다 — `details` 에 `reason`(정정 사유)·`before`·`after`. 정정 기록과 원 기록의 짝: `amendment.reject_correct` → `amendment.reject`(또는 T-178 전 철회가 후보를 반려로 돌렸으면 그 `version.withdraw`), `version.withdraw` → `amendment.approve`·`version.approve`. 원 기록을 찾지 못하면(감사를 남기기 전의 승인, 한꺼번에 시행·가져오기처럼 버전 하나를 가리키는 기록이 없는 발행 — 그 버전의 마지막 철회 뒤에 그런 발행으로 다시 나간 경우 포함) 비워 둔다 — 짐작해 잇지 않는다.

> **목록에서 `details` 를 뺀 이유**: 템플릿 수정 기록의 `details` 에는 before/after 스냅샷(레이아웃 JSON + CSS 전문)이 들어 있어, 50건이면 응답이 수 MB 가 된다. 목록에서는 펼치기 전까지 쓰지 않는다.

## billing (`/api/billing`)
| Method | Path | 인증 | 설명 |
|---|---|---|---|
| POST | checkout | admin | 플랜 업그레이드 체크아웃. **결제 미사용 서버(`PAYMENT_PROVIDER` 미설정 — 운영 기본)는 403 `BILLING_CLOSED`** 이고 요금제·구독·결제 기록을 바꾸지 않는다(가격 확정 전 임시 운영 방침, T-125 — 요금제 변경은 `PATCH /platform-admin/tenants/:tenantId/plan`). `mock`(명시해야 켜짐)은 즉시 반영, 실 PG 는 결제창 주소만 돌려준다. 반영 시 **구독·결제 기록을 남기고** `tenant.planExpiresAt` 을 구독 종료일로 채운다 (T-17) |
| GET | history | admin | 결제·구독 이력. 응답 `{currentSubscription, subscriptions[], payments[]}` |
| POST | webhook | Public | 결제 프로바이더 웹훅 수신. **실결제 프로바이더 + `PAYMENT_WEBHOOK_SECRET` 설정 + 헤더 `x-billing-secret` 일치일 때만** 받는다 — 결제 미사용·mock 403 `PAYMENT_DISABLED`, 비밀키 미설정 403 `WEBHOOK_SECRET_NOT_CONFIGURED`, 불일치 401 `INVALID_WEBHOOK_SECRET`(본문을 보기 전에 판단, T-125). `data.amount`·`data.orderId` 를 결제 기록에 남긴다 |

> **mock 결제는 0원으로 기록된다** — 실제로 돈이 오가지 않으므로 요금표를 지어내 넣지 않는다(`metadata.mock: true`). 실 PG 를 붙이면 결제사가 알려 준 금액을 쓴다(요금 정책은 D-03).
> **구독 전이**: 같은 요금제를 다시 사면 기존 구독을 **연장**(이력이 쪼개지지 않게), 요금제가 바뀌면 이전 구독을 `canceled` 로 닫고 새로 연다(활성 구독은 항상 1개).
> **결제 미사용이 기본(T-125, [ADR-0022](../10_ADR_의사결정기록/ADR.md))**: 2026-10-08 전에는 `PAYMENT_PROVIDER` 가 비어 있으면 `mock` 이라, 이 값을 넘기지 않던 운영에서 고객사 관리자가 결제 없이 요금제를 올릴 수 있었다. 웹훅도 비밀키가 없으면 검사를 건너뛰었다(요금제가 안 바뀐 건 아래 DTO 의 `data` 가 검증에서 통째로 거부됐기 때문).

## platform-admin (`/api/platform-admin`) — `global_admin` 전용
| Method | Path | 인증 | 설명 |
|---|---|---|---|
| POST | tenants | global_admin | **고객사 개설 + 마스터 계정 발급**(T-122). 회사명·조직 코드(영문 소문자·숫자·하이픈 2~40, 하이픈 시작 불가)·플랜(기본 starter)·마스터 이메일·이름. 마스터 비밀번호는 받지 않는다 — 서버가 임시 비밀번호(헷갈리는 글자 뺀 14자)를 만들어 **응답에 한 번만** 싣는다(저장·감사 기록 없음). 마스터는 첫 로그인 때 바꿔야 한다. 조직 코드 중복 409. 감사 `platform_admin.tenant.create`. 서버에서는 `scripts/oracle/create-tenant.sh` 가 같은 코드를 부른다 |
| GET | tenants | global_admin | 테넌트 목록 |
| GET | tenants/:tenantId/users | global_admin | 테넌트 사용자 목록 |
| PATCH | tenants/:tenantId/plan | global_admin | 테넌트 플랜 변경. **가격 확정 전에는 요금제를 바꾸는 유일한 경로**(T-125). 결제가 아니므로 결제·구독 기록은 만들지 않고 감사 로그 `platform_admin.tenant_plan.update` 를 남긴다. 다음 요청부터 반영(다시 로그인 불필요) |
| PATCH | tenants/:tenantId/users/:userId/role | global_admin | 테넌트 내 역할 변경 |
| PATCH | users/:userId/platform-role | global_admin | 플랫폼 역할(global_admin) 부여/해제 |
| PATCH | branding | global_admin | 플랫폼 브랜딩(법인명·로고 등) 수정 |

> 같은 `/api/platform-admin` 아래의 `global_admin` 전용 경로가 둘 더 있다 — 법령 동기화 `law-sync/run`·`law-sync/runs`·`law-sync/status`('법령 개정 연계' 절의 law-sync), 입법 동향 `regulatory/run`·`regulatory/status`·`regulatory/runs`·`regulatory/match`('입법 동향' 절의 regulatory-admin, 2026-12-20 T-241·T-242).

## platform-branding (`/api/platform-branding`)
| Method | Path | 인증 | 설명 |
|---|---|---|---|
| GET | (root) | Public | 플랫폼 브랜딩 조회 (푸터·헤더용 공개 API) |

## integrations (`/api/integrations`)
| Method | Path | 인증 | 설명 |
|---|---|---|---|
| GET | api-access | JWT | Enterprise API 연동 안내 정보 |

## 법령 개정 연계 (2026-09-21 신설)

> `laws`·`law-links`·`law-sync` 절과 `law-changes` 의 조회·영향 분석, `amendments` 전부(생성·조회·목록·손질·검토 요청·승인·반려)는 **구현됐다**(T-100·T-101·T-104~T-108).
> 나머지(`law-changes` 수동 등록)는 아직 **설계**다 — 이 문서의 다른 절이 실제 컨트롤러를 옮긴 것인 반면 그쪽만 계획이다.
> 근거는 특허 명세서 `26PD0271KR`이고 상세는 [18_법령개정연계_설계 6절](../18_법령개정연계_설계/법령개정연계_설계안.md),
> 요구사항은 [03_SRS 12절 REQ-LAW](../03_SRS_요구사항명세/SRS_요구사항명세.md), 작업은 [17_작업관리대장 S7](../17_작업관리대장/작업관리대장.md).
> 2026-12-20(대장 S15) — law-links 에 인용 찾기 보강·시행 중인 판 읽기(T-165·T-156, SRS LAW-25)와 규정 단위 찾기·한꺼번에 확정(T-166, LAW-26)이 더해졌고, 동기화 끝 처리에 확정 전 연결의 확인 필요 알림(T-240, LAW-30)과 법령 판 단위 후보 알림(T-159, LAW-6a ②)이 들어갔다. 국회 법률안·공포 법령의 입법 동향(T-241~T-243)은 아래 '입법 동향' 절에 따로 둔다.

### lawgokr (`/api/lawgokr`) — 법제처 검색·본문 프록시 ✅ 구현됨 (T-53, 검색 순서는 T-210)
| Method | Path | 인증 | 설명 |
|---|---|---|---|
| GET | status | admin·editor | 법제처 연동 설정 여부 `{ configured }`. 인증값은 내려가지 않는다 |
| GET | search | admin·editor | 법령명 검색. 법령 등록 창과 규정 가져오기의 '법제처에서 가져오기' 탭이 쓴다 — 아래 '검색 순서' |
| GET | laws/:mst | admin·editor | 법령 본문을 조·항·호·목 트리로(가져오기 미리보기와 같은 모양) |

**검색(`GET /api/lawgokr/search`)** — 현행 법령 목록(법제처 `target=law`)에서 찾는다. 열람자는 403(법제처 호출량이 인증값 단위로 제한된다). 쿼리:
- `q`(필수) — 법령명이나 약칭. 비었거나 200자를 넘으면 400(여러 번 오면 쉼표로 이은 한 검색어가 된다). 자소가 풀린 글자(맥 파일 이름에서 복사한 것)는 합친 꼴로 법제처에 보낸다 — 풀린 꼴에는 법제처가 0건을 준다
- `page`(기본 1 — 1보다 작거나 숫자가 아니면 1), `display`(기본 20 — 0이나 숫자가 아니면 20, 그 밖은 1~100 으로 잘라 받는다. 응답의 `display` 가 실제 쓴 값이다)
- `scope` — `title`(기본, 법령명) · `fulltext`(본문 검색)
- `sort` — 보통 주지 않는다. 받는 값은 `relevance`·`lasc`·`ldes`·`dasc`·`ddes`·`nasc`·`ndes`·`efasc`·`efdes` 이고 그 밖의 값은 400 이다(법제처는 모르는 값을 조용히 무시한다)

응답은 `{ total, page, display, items, ranked? }` 이고 항목은 `{ mst, lawId, title, shortTitle, lawType, revisionType, ministry, promulgationDate, promulgationNo, effectiveDate, status }` 다. `mst` 가 등록(`POST /api/laws`)과 가져오기에 넘기는 값이다. 다음 쪽이 있는지는 `page × display < total` 로 셈한다.

**검색 순서(T-210, SRS LAW-28)** — 법제처는 약칭에 걸린 법령까지 가나다순으로, 한 번에 100건까지만 주고 일치순 정렬이 없다("상법"은 56건 중 34번째였다). 그래서 `sort` 를 주지 않은(또는 `relevance` 인) 법령명 검색은 서버가 결과를 모두 받아 **검색어와 맞는 순**으로 다시 줄 세운다: 법령명이 검색어와 같음 → 약칭이 같음 → 법령명이 검색어로 시작 → 약칭이 검색어로 시작 → 법령명에 포함 → 약칭에 포함 → 나머지. 같은 단계 안은 법제처 순서 그대로이고, 띄어쓰기, 가운뎃점과 마침표, 영문 대소문자는 가리지 않는다.
- **법제처 총건수 500건 이하**: `ranked: true`. `total` 은 줄 세운 건수(MST 가 없는 행과 겹친 행을 뺀 수)이고, `page`·`display` 는 줄 세운 목록을 자른다. 끝을 넘긴 쪽은 빈 `items`, 결과가 없으면 `total` 0 에 빈 `items` 다. 법제처는 100건씩 최대 5번 부르고 쪽마다 `LAW_GO_KR_SEARCH_TTL`(기본 600초) 동안 캐시한다. 줄 세운 결과는 따로 캐시하지 않고, 청할 때마다 캐시된 쪽으로 다시 세운다.
- **500건 초과**(501건부터 — "법" 4,535건 등): 줄 세우지 않고 청한 쪽을 가나다순 그대로 주며 `ranked: false`, `total` 은 법제처 총건수다(MST 없는 행이 빠져 `items` 를 다 더한 수와 다를 수 있다). 총건수를 알려고 1쪽(100건)을 먼저 받는다 — 청한 쪽이 그 1쪽 100건이 아니면 캐시가 비었을 때 법제처를 2번 부른다. 이름이 같은 법령이 있어도 가나다순 제자리에 나온다 — 화면은 검색어를 좁히라고 안내한다.
- `sort` 를 `relevance` 가 아닌 값으로 주거나 본문 검색(`scope=fulltext`)이면 법제처 순서 그대로 한 쪽을 주고 `ranked` 를 싣지 않는다(T-210 전과 같다). 본문 검색에 `relevance` 를 주면 `lasc` 로 준다.
- **일부만 주지 않는다** — 줄 세우려고 받던 쪽 가운데 하나라도 실패하면 실패로 답한다(다시 청하면 받아 둔 쪽은 캐시에서 읽고 실패한 쪽만 새로 받는다). 쪽마다 실린 총건수가 서로 다르면(받은 시각이 다른 쪽이 캐시에 섞였다) 캐시를 건너뛰고 모두 다시 받고, 그래도 다르면 502 다. 총건수 안의 쪽인데 한 줄도 없이 오면(법제처가 쪽을 비워 줬다) 0건으로 읽지 않고 502 로 답하며 캐시하지 않는다 — 다시 청하면 그 쪽만 새로 받는다(법령일련번호가 빈 행만 있는 쪽은 비어 온 것으로 보지 않는다). 법제처가 검색 상자 없이 답하거나 결과 코드가 성공(`00`)이 아니면 0건으로 읽지 않고 502 로 답하며 캐시하지 않는다.
- 오류: 법제처 호출 실패·시간 초과(`LAW_GO_KR_TIMEOUT_MS`, 기본 15초 — 검색은 응답 본문까지 이 안에 받아야 한다)는 502. 인증값이 없으면 503 `LAWGOKR_NOT_CONFIGURED`, 법제처가 인증을 거절하면 503 `LAWGOKR_AUTH` — 다시 청해도 풀리지 않는 실패라 화면은 이 `code` 를 보고 문의하라는 안내를 붙인다. 두 응답의 `message` 는 고객 문구다("법제처 연동이 준비되지 않았습니다. 아스트룸에 문의하세요." / "법제처가 이 서버의 연결을 거절했습니다. 계속되면 아스트룸에 문의하세요.") — 환경변수 이름·`.env`·법제처의 거절 사유·등록 IP 안내는 싣지 않는다(응답이 고객사 화면의 오류 줄에 그대로 나간다, T-212·SRS NFR-9). 거절 사유는 서버 로그에, 설정 안내는 통합 관리자 화면(`GET /lawgokr/status` 가 `configured: false` 일 때)에만 있다.
- 같은 쪽을 동시에 청한 요청들은 법제처 호출 하나를 같이 기다린다. 알려진 한계: Redis 가 응답하지 않는 동안에는 쪽 캐시가 빠져 요청마다 법제처를 최대 5번 부른다. 캐시가 끝난 사이 법제처 목록이 바뀌어 총건수가 500을 오르내리면 쪽마다 `ranked` 가 달라질 수 있다.

### laws (`/api/laws`) — 법령, **테넌트 공용** ✅ 구현됨 (T-100)
| Method | Path | 인증 | 설명 |
|---|---|---|---|
| GET | (root) | 로그인 | 등록된 법령 목록. `lastCheckedAt`(마지막으로 확인에 **성공한** 시각 — 실패는 찍지 않는다, T-153 ⑤)·`lastAttemptedAt`(마지막 확인 시도 — 동기화 차례)·`lastCheckError`·`articleCount` 포함 — **언제 확인한 것인지, 확인에 실패했는지 화면에서 보여야 한다**(`lastCheckError` 가 있으면 "개정 없음"이 아니라 "확인 못 함") 법령명 약칭 `shortTitle`(법제처 기본정보의 법령명약칭, T-152 — 없으면 null)도 실린다 |
| POST | (root) | admin·editor | 법제처 MST로 법령 등록(추적 시작). 조·항·호를 `LawArticle` 로 저장. **200** 조마다 다른 시행일 표기(T-144)도 읽어 조항에 저장한다 — 최초 등록은 이벤트를 만들지 않는다. 요청한 판이 아니라 **현행 판**으로 등록한다(T-150 ③ — 아래) |
| GET | sync-status | 로그인 | **법령 개정 확인이 멈췄는지**(T-153 ④) — 통합 관리자 `status` 와 같은 계산, 응답도 시각과 참·거짓뿐(`{ lastSuccessAt, stale, everSucceeded, staleAfterHours }`). 법령 목록·상세가 경고에 쓴다. 경로는 `:id` 보다 먼저 둔다 |
| GET | :id | 로그인 | 법령 1건 |
| GET | :id/in-force | 로그인 | 현행 본문과 시행 예정 개정(T-150 ②) — `today`, `current`(오늘 시행 중인 판 — 단계 시행 판은 첫 단계부터, 판 기록이 없으면 null), `scheduled`(시행 예정 판, 시행일 순·`changeCount`), `articles`(조항마다 `content` = 지금 시행 중인 문구 — 공포 순으로 첫 예정 변경의 '전' 문구, 시행일에 신설될 조항이면 null — 와 `scheduled` = 보일 예정 변경 `{ changeType, content, effectiveDate, versionId, laterCount, orderMismatch }`). 세 읽기를 REPEATABLE READ 한 트랜잭션에서 한다 |
| GET | :id/articles | 로그인 | 법령조항 목록 (원문 순서). 법령에서 사라진 조항(`deletedAt`, T-124)은 빠진다 — 목록·`articleCount` 모두 각 행에 조별 시행일 표기 `effectiveNotes`(T-144 — `[{date, scope, scopeText, source, raw}]`, null = 아직 읽지 않음, [] = 없음, 항·호 행은 상위 조의 것). `effectiveDate` 는 판 시행일 그대로 |
| DELETE | :id | admin·editor | 추적 해제 |

`POST /api/laws` 본문: `{ "mst": "283457", "sourceCode": "law.go.kr" }` (`sourceCode` 생략 가능).
응답에 `articleCount`·`skipped`(조 번호를 못 읽어 건너뛴 행 수)·`versionKey` 가 실린다.

**등록할 판(T-150 ③)** — 요청한 판이 현행이 아니면 같은 법령의 현행 판으로 등록하고 응답에 `requestedMst` 를 싣는다. 현행 판보다 먼저 공포된 판이 아직 시행 전이면 그 판의 바로 앞 판으로 등록하고 `beforePending`(그 판의 이름, 예 '제21534호(2026-04-07 공포)')을 함께 싣는다 — 판 본문은 공포 순으로 쌓여 현행 판 본문에 그 개정이 이미 들어 있다. 새로 등록한 법령은 확인 시각을 비워 다음 동기화의 맨 앞에 서고, 같은 판 다시 등록은 확인 시각·확인 오류를 건드리지 않는다. 시행된 판이 없는 법령은 **422** `LAW_NOT_IN_FORCE`, 판 목록이 비었거나·믿을 수 없거나·쪽 상한까지 현행이 없거나·기준으로 삼을 앞 판이 없으면 **502** `LAW_VERSION_LIST_UNAVAILABLE`.

**같은 법령ID 를 이미 다른 판으로 추적 중이면 새 행을 만들지 않고 그 법령을 그대로 돌려준다**(T-151 — 응답 `alreadyTracked: true`,
본문·조항·판 기록은 쓰지 않는다, 화면은 "이미 추적 중" 안내). 동기화가 법령을 시행 예정 판으로 옮긴 뒤 현행 판(검색 결과)을 등록하면
같은 법령의 둘째 행이 생기던 것을 막는다. 동기화가 그 법령의 판을 반영하는 중이면 끝날 때까지 기다리고(30초를 넘기면 409 — 잠시 뒤
다시), 같은 법령을 동시에 처음 등록하면 늦은 쪽이 기다렸다가 먼저 만든 행을 받는다. 법제처 응답에 법령ID 가 없으면 같은 판 다시 등록만
받고 새로 등록하지 않는다(502 — 같은 법령을 이미 다른 판으로 추적 중인지 알 수 없다). MST·법령ID 로 찾은 행이 둘 이상이면(같은 법령의
옛 중복) 어느 행인지 짐작하지 않고 409 — 정리(T-154) 전까지 그 법령은 등록하지 않는다.

**같은 MST 를 다시 POST 하면 `nodeKey` 기준으로 갱신한다** (T-101 착수 시 정정 — 원래는
통째로 갈아끼웠다). 내용이 그대로면 `versionKey` 도 그대로고, **`LawArticle.id` 도 유지된다**
— `LawLink`(T-101)가 이 id 를 참조하므로, id 가 재등록마다 바뀌면 만들어 둔 연결이 전부
끊긴다. 새 응답에 없는 `nodeKey` 는 지운다(조문이 실제로 삭제된 개정).

재등록 때 조항별 `versionKey` 를 직전 값과 비교해 **신설·변경·삭제된 조항을 `LawChangeEvent` 로 남긴다**
(T-103). 공백만 다른 조항은 지문이 같아 남지 않고, **최초 등록은 이벤트를 만들지 않는다**(비교할 이전
상태가 없다). 응답 형식은 그대로다 — 이벤트는 아래 `law-changes` 로 조회하게 될 예정이다.

> 법령 데이터에는 `tenantId` 가 없다(모든 고객사가 같은 법을 본다 — [ADR-0020](../10_ADR_의사결정기록/ADR.md)).
> 조회는 로그인만 하면 열리고, **쓰기는 admin·editor 로 제한**한다 — 등록이 법제처 외부 호출을
> 일으키고 호출량이 인증값 단위로 제한되기 때문이다. 한 테넌트가 등록한 법령을 다른 테넌트도 쓴다.
>
> `DELETE` 는 **연결(`LawLink`)이 남아 있으면 409** (T-101 에서 구현). 테넌트 무관하게 하나라도
> 있으면 막는다 — 법령은 공용이라 다른 테넌트의 연결도 함께 봐야 한다. **이 법령의 개정으로 만든
> 개정 후보가 있어도 409**(T-106, 회사·상태 무관) — 법령을 지우면 변경 이벤트가 함께 지워져 후보·승인
> 이력의 원천이 사라진다(이벤트 FK 도 `Restrict`).

### law-links (`/api/law-links`) — 법령 관계 정보, ⚠️ **테넌트별** ✅ 구현됨 (T-101, 인용 찾기 보강 T-165·T-156, 규정 단위 찾기·한꺼번에 확정 T-166)
| Method | Path | 인증 | 설명 |
|---|---|---|---|
| GET | `?articleId=` | admin·editor | 이 **사내 조문**에 걸린 법령조항. 법령에서 사라진 조항에 걸린 연결도 남아 있고 `lawArticle.deletedAt` 으로 알 수 있다(T-124). 연결마다 근거 문구의 원천 판 `evidenceVersion`(`{id, versionNum, status, effectiveDate: 'YYYY-MM-DD'\|null}` 또는 null — 본문은 싣지 않고, 연결의 조문이 아닌 판을 가리키는 행이면 null)과 조문의 오늘 시행 판 `articleCurrentVersion`(`{id, versionNum, hasEvidence}` — `hasEvidence` 는 근거 문구가 그 본문에 있는가 — 본문에서 찾은 근거(`evidenceFromBody`)가 아니면 null. 오늘 시행 판이 없거나 폐지 상태면 null)이 온다(T-177). 화면은 `hasEvidence === false` 면 알린다 — 원천 판이 그 뒤 지워졌어도 본문에서 찾은 근거면 알리고, 처음부터 본문 밖 문구(메모 인용·직접 쓴 설명)는 알리지 않으며, 오늘 시행 판이 없으면(초안뿐·폐지) 견줄 본문이 없어 알리지 않는다. 연결 행 그대로라 2026-12-20 부터 추천 출처 `suggestSource`·찾은 방식 `suggestDetail`·확정 방식 `confirmMethod` 도 온다(T-166 — 아래 '추천 출처와 확정 방식') |
| GET | `?lawArticleId=` | admin·editor | 이 **법령조항**에 걸린 *우리 회사* 조문. ⚠️ `LawArticle` 에 `tenantId` 가 없으므로 **여기서 경계를 건다** — 연결의 회사와 연결이 가리키는 조문의 실제 소속을 함께 본다(T-148). `evidenceVersion`·`articleCurrentVersion` 은 위와 같다(T-177). `suggestSource`·`suggestDetail`·`confirmMethod` 도 위와 같다(T-166) |
| POST | (root) | admin·editor | 연결 생성(수동). 관계 유형·적용 범위·근거 문구. 법령에서 사라진 조항이면 409(T-124). 근거 문구를 본문에 담은 판을 서버가 찾아 `evidenceVersionId` 로 남긴다(공백 빼고 4자 이상, 오늘 시행 판 먼저, 못 찾으면 null) — 요청에 `evidenceVersionId` 를 보내면 400. 조문 행과 그 판들을 잡은 채(FOR KEY SHARE — 조문 → 판 → 연결, 삭제와 같은 순서) 고르고 쓴다 — 판을 지우는 중이면 끝나길 기다렸다가 남은 판들로 고르고, 조문이 그 사이 지워졌으면 404. 응답의 `evidenceFromBody` 는 근거 문구를 본문에서 찾았는가(T-177) **개정 후보(T-149)** — 연결을 저장한 뒤, 이 연결의 조항과 아래 조항의 변경 가운데 법령 시행일이 오늘(한국 날짜) − 30일 이후인 것(아직 처리하지 않은 변경 포함)으로 그 조문의 개정 후보를 만들고, 만든 것이 있으면 회사의 관리자·편집자에게 알림 하나(`/amendments`)를 보낸다(2026-12-20 T-159 부터 받는 사람은 후보가 든 규정의 '개정 알림 팀·개인' 규칙을 따르고 수는 사람마다 자기 몫 — notifications 절의 표). 이미 후보가 있는 조문은 건너뛰고, 감사 기록 `amendment.generate` 의 `details` 에 `origin: link_confirm`·`confirmedBy`(확정한 사람)·`confirmedLinkIds`(확정해 후보가 생기게 한 연결 — 후보의 근거 연결 `lawLinkId` 는 영향 판정이 고른 가장 가까운 연결이라 다를 수 있다)를 남긴다. 후보를 못 만들어도 연결은 저장되고(응답 모양은 그대로), 받는 사람에게 '개정 후보를 만들지 못했습니다' 알림(그 법령 화면으로)을 보내며 서버 로그에 남긴다 — 그보다 오래된 변경은 법령 화면의 '개정 후보 만들기'로 만든다. 사람이 만든 연결이라 `suggestSource: 'person'`·`confirmMethod: 'single'` 로 남긴다(2026-12-20, T-166) |
| POST | suggest | admin·editor | 본문 인용 패턴으로 자동 추천 → `confirmState=suggested` 로 생성. 법령에서 사라진 조항은 추천하지 않는다(T-124). 인용 문구의 원천 판도 같은 규칙으로 남긴다(관련 법령 메모에만 있는 인용은 null·`evidenceFromBody` false). 인용 전부를 한 트랜잭션에서 법령조항 id 순으로 한꺼번에 만든다 — 중간에 막혀도 반쪽만 저장되지 않고, 그 사이 같은 조합이 생겼으면 그것만 건너뛴다(T-177). 2026-12-20(T-165·T-156, SRS LAW-25): 읽는 글은 조문의 오늘(한국 날짜) 시행 중인 판 본문과 관련 법령 메모다(시점 조회의 '현재' 규칙 — 본문을 먼저 읽어 같은 인용이 두 곳에 있으면 본문 문구가 근거). 시행 중인 판이 없는 조문(새 조문의 초안, 시행 예정뿐인 조문, 폐지된 조문)만 판 번호가 가장 큰 판을 읽는다 — 예전에는 늘 가장 큰 판을 읽어 승인 전 초안의 인용도 추천했다. 같은 규정에서 이 조문보다 앞 조문이 정한 줄임말(`(이하 "법"이라 한다)`)도 이어 읽어 규정 전체 찾기와 같은 인용이 나온다(T-166). 응답 201 `{ created, scanned, scannedVersion, mentions, unregistered }` — `created` 는 이번에 새로 만든 추천 연결(연결 행 그대로 — `suggestSource: 'pattern'`·`suggestDetail`·`confidence`·`relationType`. 이미 있는 조합(확정·추천·반려)은 다시 만들지 않는다), `scanned` 는 찾은 조 단위 인용 수(이미 연결된 것·등록되지 않은 법령의 것·법령에 없는 조 번호도 센다), `scannedVersion` 은 읽은 판 `{ id, versionNum, basis }`(`basis`: `current` 오늘 시행 중인 판 / `latest` 시행 중인 판이 없어 가장 최근 판. 판이 하나도 없으면 null), `mentions` 는 조 번호 없이 등록 법령 이름만 나온 곳 `[{ lawId, lawName, evidenceText }]`(법령마다 하나, 처음 나온 곳의 문구 — 이름에 붙은 조사와 다음 낱말까지), `unregistered` 는 인용했지만 등록되지 않은 법령 `[{ name, count }]`(많이 나온 것부터, 같으면 이름 순). 법령 단위 언급은 `law_mentions` 에 쓴다 — 훑을 때마다 그 조문의 언급을 지우고 새로 쓰며(그대로면 쓰지 않는다), 같은 조문에 그 법령의 연결(추천·확정·반려)이나 조 번호 인용이 함께 있어도 쓴다(2026-12-20 통합 결정 — 한 조문을 두 번 세지 않는 일은 읽는 쪽인 확인 필요 알림(T-240)이 판마다 한다). 반영 전 추천의 근거 채우기(2026-12-21, T-249): 찾은 인용이 이미 있는 추천과 같은 조문·법령 조항이고, 그 추천이 반영 전 모양(`confirmState=suggested`·`suggestSource=pattern`·`suggestDetail` 빔)이며, 저장된 근거 문구가 이번에 본문이나 관련 법령 메모에서 찾은 그 조항의 인용 가운데 하나와 같으면(공백을 빼고 한쪽이 다른 쪽을 담으면) 그 행의 `suggestDetail` 을 그 인용의 값으로 채운다. 맞는 인용이 여럿이면 새 추천을 고르는 순서(한꺼번에 확정할 수 있는 것 → 신뢰도 → 먼저 나온 것)를 따른다. 응답 모양은 그대로이고, 채운 행은 새로 만든 것이 아니어서 `created`·새 추천 표시에 들지 않는다. 채울 때는 훑는 조문의 연결만 id 순으로 잡고 고를 때의 조건(조문·회사·추천·pattern·근거 빔·근거 문구)을 다시 건다. 채울 것이 있는 쓰기는 잠그는 단계(연결)가 하나 늘어 트랜잭션 제한이 9초에서 12초다. 채운 값이 명시 인용(`explicit: true`)일 때만 한꺼번에 확정 대상이 된다 — 범위·열거·같은 법·줄임말·부정문으로 읽힌 인용이면 그 값 그대로 채우고 하나씩 확정한다. 다른 회사·없는 조문 404 `조문을 찾을 수 없습니다.`, 조문·판을 3초 안에 잡지 못하면 409(공통 잠금 규칙), 채울 연결을 3초 안에 잡지 못하면 409 `다른 사람이 같은 법령 연결을 확정하는 중입니다 — 잠시 뒤 다시 시도하세요.`(아무것도 쓰지 않았다) |
| POST | suggest-policy | admin·editor | **규정 전체 찾기**(2026-12-20, T-166, SRS LAW-26). Body `{ policyId }`. 규정의 조문 행을 화면의 조문 순서(장 번호 → 조 → 가지 → 항 → 목)로 훑어 조문마다 `POST suggest` 와 같은 찾기·저장을 하고(앞 조문이 정한 줄임말을 뒤 조문에 넘긴다), 그 규정의 확정 전 추천을 한 목록으로 준다. 확정하지 않는다. 폐지된 조문도 훑는다(읽는 판은 조문 하나 찾기와 같은 규칙). 응답 201 `{ policyId, articles, created, scanned, mentions, unregistered, suggestions, truncated }` — `articles` 훑은 조문 행 수, `created` 새로 만든 추천 연결 수, `scanned` 찾은 조 단위 인용 수, `mentions` 법령 단위 언급이 있는 (조문, 법령) 쌍의 수, `unregistered` 조문별 결과를 이름(공백·가운뎃점 무시)으로 합친 `[{ name, count }]`, `suggestions` 그 규정의 `suggested` 연결 전부(`SuggestedLinkRow[]` — 아래, 반려·확정은 없다). 다시 부르면 이미 있는 조합은 새로 만들지 않으므로 `created` 0, `isNew` 는 모두 false. 조문 행이 3,000개를 넘는 규정은 앞에서부터 3,000개만 훑고, 추천이 500줄을 넘으면 정렬 순서로 앞 500줄만 싣는다 — 둘 중 하나라도 잘랐으면 `truncated: true`. uuid 가 아니면 400 `policyId 는 규정 id 여야 합니다.`, 없는 규정·다른 회사의 규정 404 `규정을 찾을 수 없습니다.`, 다른 작업이 조문·판을 잡고 있어 3초 안에 못 잡으면 409(공통 잠금 규칙) — 그때까지 훑은 조문의 추천은 남고, 다시 누르면 남은 조문까지 훑는다. 조문마다 `POST suggest` 와 같은 규칙으로 반영 전 추천의 근거를 채운다(T-249) — 채운 추천은 새 추천이 아니어서 `created`·`isNew` 에 들지 않는다. 채운 값이 명시 인용이면 한꺼번에 확정 대상이 되고(미리 보기·확정이 아래 두 조건으로 다시 잰다), 범위·열거·같은 법·줄임말·부정문·앞 조문에서 넘어온 줄임말이면 하나씩 확정한다 |
| GET | `suggested?policyId=` | admin·editor | **확정 전 추천 목록만**(T-166) — 다시 훑지 않는다. 응답 200 `{ suggestions, truncated }` — 정렬과 500줄 상한은 `suggest-policy` 와 같고 `isNew` 는 늘 false. `truncated` 는 추천이 500줄을 넘었거나, 규정의 조문 행이 3,000개를 넘어 규정 전체 찾기가 앞부분만 훑는 규정일 때 참이다(`suggest-policy` 와 같은 뜻 — 확정 뒤 이 목록만 다시 받아도 잘림 안내가 남는다). `policyId` 가 빠졌거나 uuid 가 아니면 400, 없는 규정·다른 회사의 규정 404 |
| POST | confirm-bulk/preview | admin·editor | **한꺼번에 확정 미리 보기**(T-166) — 아무것도 쓰지 않는다(연결·후보·알림·감사 기록 모두 그대로). Body `{ linkIds }`(uuid 1~200개, 같은 id 는 한 번만 센다). 응답 200 `{ confirmable, skipped, skippedDetail: { notExplicit, notSuggested, notFound }, candidates }`. `confirmable` 은 확정될 수 — 이 회사의 것이고 `suggested` 이며, 저장된 `suggestDetail.explicit` 이 true 이고 지금 글에서도 명시 인용인 연결이다. 지금 글에서도 명시 인용이라는 것은 두 조건을 함께 맞는다는 뜻이다(2026-12-21 T-166 재검토 반영 — 전에는 ①만 봤다): ① 근거 문구가 지금 찾기가 읽는 글 — 오늘 시행 중인 판(없으면 가장 최근 판) 본문과 관련 법령 메모 — 에 공백을 무시하고 그대로 남아 있다 ② 그 글을 같은 사전·같은 규정 앞 조문의 줄임말로 다시 훑으면 같은 법령조항이 명시 인용으로 나온다. 미리 보기와 확정이 같은 함수(`law-find-read.ts` 의 `stillExplicit`)로 잰다. `skipped` 는 아래 셋의 합이다: `notFound` 없는 id(다른 회사의 연결도 여기에 센다 — 있는지조차 알리지 않는다), `notSuggested` 이미 확정·반려한 연결(명시 인용 여부보다 먼저 본다), `notExplicit` 명시 인용이 아닌 추천(같은 법·줄임말·열거·범위·부정문, 앞 조문에서 넘어온 줄임말), 근거(`suggestDetail`)가 빈 반영 전 추천(찾기가 같은 인용을 다시 찾아 채우기 전 — T-249), 찾은 뒤 조문이 바뀌어 근거 문구가 글에서 사라졌거나 글자는 남았어도 같은 조항의 명시 인용으로 읽히지 않는 추천(`제4조` 가 `제4조의2` 로 바뀐 글, 이름과 조 번호 사이에 줄이 바뀐 글, `…는 적용하지 아니한다` 로 바뀐 글) — 하나씩 보고 확정한다. `candidates` 는 확정하면 생길 개정 후보 수 — 고른 추천을 확정된 것으로 보고, 확정 뒤 후보를 만드는 길(창: 법령 시행일이 오늘 − 30일 이후, 영향 판정, 이미 후보가 있는 조문 건너뛰기)을 쓰지 않고 지나며 센다. 세다가 실패한 변경이 있으면 틀린 수를 보이지 않고 500 `확정하면 생길 개정 후보를 세지 못했습니다 — 잠시 뒤 다시 시도하세요.` |
| POST | confirm-bulk | admin·editor | **한꺼번에 확정**(T-166). Body 는 미리 보기와 같다. 응답 200 `{ confirmed, skipped, skippedDetail, candidates, failed }`. 미리 보기와 같은 함수로 다시 거른다 — 화면이 무엇을 보내든 지금 글에서도 명시 인용인 추천만 확정된다(ADR-0021). 확정은 한 트랜잭션이다: 연결 행을 id 순으로 잡고(`FOR NO KEY UPDATE`), 잡은 뒤에도 `suggested` 인 것만 `confirmState: 'confirmed'`·`confirmMethod: 'bulk'`·`confirmedBy`(누른 사람)·`confirmedAt` 으로 바꾼다. 기다리는 사이 다른 사람이 확정·반려한 연결은 `notSuggested`, 지워진 연결은 `notFound` 로 센다. 확정이 저장된 뒤 실제로 바꾼 연결로 개정 후보를 한 번에 만든다(하나씩 확정과 같은 함수 — 알림은 사람마다 1건 `[법령 개정] 개정 후보 N건`, 감사 `amendment.generate` 에 `origin: link_confirm`·`confirmedBy`·`confirmedLinkIds`). `candidates` 는 실제로 만든 후보 수이고, 일부라도 못 만들면 `failed: true` — 확정은 되돌리지 않고 실패 알림이 간다(하나씩 확정과 같다). 연결 확정 자체의 감사 기록은 따로 남기지 않는다. 다른 트랜잭션이 같은 연결을 3초 넘게 잡고 있으면 409 `다른 사람이 같은 법령 연결을 확정하는 중입니다 — 잠시 뒤 다시 시도하세요.` — 아무것도 바뀌지 않았으니 다시 누르면 된다 |
| PATCH | :id | admin·editor | 확정/반려/관계 유형 수정. 우리 회사 연결이 아니면 404 — 다른 회사 연결, 그리고 우리 회사 이름이어도 다른 회사 조문을 가리키는 잘못된 행(T-148). 근거 문구를 보내면 원천 판도 함께 쓴다 — 바뀌었으면 다시 찾고, 같으면 읽어 둔 값 그대로(동시에 고쳐도 문구와 원천이 짝으로 남는다). 근거 문구를 보내지 않는 수정은 원천 판을 그대로 둔다(T-177). 추천·반려에서 **확정으로 바뀔 때만** POST 와 같이 개정 후보를 만든다 — 이미 확정인 연결의 수정과 반려는 만들지 않는다(T-149). 확정 방식(2026-12-20, T-166): 추천·반려에서 확정으로 바뀌면 `confirmMethod: 'single'`, 반려하면 `confirmMethod` 를 비운다. 이미 확정인 연결의 관계 유형·적용 범위·근거 문구만 고치면 그대로 둔다(한꺼번에 확정한 기록이 남는다). 연결 행 잠금(2026-12-21, T-166 검토 반영): 고치기 전에 한꺼번에 확정과 같은 잠금으로 연결 행을 잡고(`FOR NO KEY UPDATE`, 근거 문구를 보내면 조문·판을 잡은 뒤), 확정으로 바뀌는지는 잡은 뒤의 상태로 가른다. 다른 확정(한꺼번에든 하나씩이든)이 먼저 끝났으면 응답은 200 이지만 확정한 사람·때·방식은 먼저 확정한 쪽 그대로이고 개정 후보 만들기도 다시 부르지 않는다(알림이 두 번 가지 않는다). 다른 트랜잭션이 그 연결을 3초 넘게 잡고 있으면 409 `다른 사람이 같은 법령 연결을 확정하는 중입니다 — 잠시 뒤 다시 시도하세요.`, 기다리는 사이 지워졌으면 404 `연결을 찾을 수 없습니다.`. 반려와 한꺼번에 확정이 겹치면 먼저 잡은 쪽부터 쓴다 — 반려가 먼저면 한꺼번에 확정은 그 연결을 `notSuggested` 로 세고 후보도 만들지 않는다. 한꺼번에 확정이 먼저면 반려는 기다렸다가 그 연결을 반려하고 확정 방식을 비우며, 그 연결의 후보는 반려가 후보 만들기보다 먼저 닿으면 생기지 않는다 |
| DELETE | :id | admin·editor | PATCH 와 같은 경계로 404 |

> 추천 출처와 확정 방식(2026-12-20, T-165·T-166, SRS LAW-25·LAW-26) — 연결 행의 세 칸이고, 이 칸이 생기기 전에 만든 연결은 모두 null 이다.
> - `suggestSource`: `pattern`(자동 찾기) · `person`(사람이 직접 만든 연결) · `ai`(자리만 있고 지금은 쓰지 않는다 — AI 추천이 없어 모델·프롬프트 판도 적을 값이 없다).
> - `suggestDetail`(자동 찾기만): `{ rule, via, explicit, negated?, carried? }` — `rule` 은 `article`(조 하나)·`list`(열거 — `제3조, 제5조 및 제7조`)·`range`(범위 — `제10조부터 제12조까지`·`내지`), `via` 는 `name`(제명)·`abbr`(약칭)·`alias`(`(이하 "법"이라 한다)` 같은 줄임말)·`same`(같은 법·동법). `explicit` 은 제명·약칭 바로 뒤의 조 하나이고 부정문이 아니며 앞 조문에서 넘어온 줄임말도 아닐 때만 true — 한꺼번에 확정할 수 있는 명시 인용이다. 열거의 첫 번호·범위의 시작 번호는 이름 바로 뒤라 `article` 이다. `negated: true` 는 `적용하지 아니한다`·`…에도 불구하고` 같은 부정·배제 문맥, `carried: true` 는 같은 규정의 앞 조문에서 정한 줄임말로 이었다는 뜻이다(그럴 때만 싣는다).
> - 자동 찾기가 정하는 값: `confidence` 는 제명·약칭 뒤의 조 하나 0.9, 같은 법·동법·줄임말 0.8, 열거·범위 0.7 에서 부정문이면 0.3, 앞 조문에서 넘어온 줄임말이면 0.1 을 뺀다. `relationType` 은 인용 뒤 서술어가 준용·준하여면 `application`, 위임이면 `delegation`, 나머지는 `citation`(의무·참고는 사람이 고른다). `evidenceText` 는 이름부터 그 조 번호까지의 원문 조각이고, 범위로 펼친 조항은 범위 표현 전체다. 범위는 그 법령에 실제 있는 조항만(사이의 가지 조 포함) 펼친다.
> - `confirmMethod`: `single`(하나씩 확정·직접 만들기) · `bulk`(한꺼번에 확정). 반려하면 비운다.
> - 개정 후보의 근거 스냅샷 `rationale.link`(`GET /amendments/:id`)와 승인 감사 `amendment.approve` 의 `details.evidence.link` 에도 세 칸이 실린다 — 후보를 만든 때의 값이라 그 뒤 연결을 고쳐도 바뀌지 않는다. `GET /law-changes/:id/impact` 의 `impacted[]` 도 조문마다 쓴 연결의 세 칸을 싣는다.
>
> `SuggestedLinkRow`(T-166) — `suggest-policy`·`suggested` 의 목록 한 줄: `{ id(연결 id), articleId, articleLabel('제12조(휴가)' — 가지 조·항·목 행도 조문 목록과 같은 표기), articleOrder(규정 안 순서, 1부터), lawId, lawName, lawArticleId, lawArticleLabel('제60조제1항'), evidenceText, relationType, scope, confidence, suggestSource, suggestDetail, explicit(suggestDetail.explicit 을 꺼낸 값 — 없으면 false), isNew(이번 호출이 만든 연결인가) }`. 정렬은 조문 순서 → 법령 이름 → 법령 안 조항 순서다. `explicit` 은 저장된 `suggestDetail` 그대로다(찾을 때의 기록). 근거 문구가 그 뒤 글에서 사라졌거나 지금 글에서 같은 조항의 명시 인용으로 읽히지 않는 추천은 목록에서 true 여도 미리 보기·한꺼번에 확정에서 `notExplicit` 으로 건너뛴다 — 목록에서 미리 가리지는 않는다(2026-12-21 재검토에서 남긴 한계, 대장 T-259).
>
> 상한(T-166) — 한 번에 확정 200건(넘으면 400), 규정 전체 찾기가 한 요청에 훑는 조문 행 3,000개(항·호·목 행도 센다), 추천 목록 500줄.
>
> 가져오기 뒤 자동 찾기(2026-12-20, T-166) — 규정을 새로 만드는 가져오기 세 곳(`POST /regulation-parse/:id/commit`·`POST /policies/import`·`POST /admin/import/policies`)이 저장을 마친 뒤 서버가 `suggest-policy` 와 같은 찾기를 이어서 돌린다. 응답을 기다리게 하지 않고 응답 모양도 그대로다. 추천까지만 만든다(확정·개정 후보·알림 없음). 기다리는 사람이 없어 조문 행 수를 자르지 않고, 일괄 가져오기는 규정을 하나씩 차례로 훑는다. 다른 작업이 조문을 잡고 있어 멈추면 10초 뒤 한 번 더 훑는다. 실패는 서버 로그(`가져온 규정의 법령 인용 찾기 실패(가져오기는 저장됐다) — policy <규정 id>, tenant <회사 id>: <오류 메시지>` — 규정 이름은 적지 않는다)에만 남고, 규정 화면의 규정 전체 찾기로 다시 돌린다. 예약 작업이 아니라 그 사이 서버가 내려가면 이어지지 않는다.

### law-changes (`/api/law-changes`) — 변경 이벤트 · 영향 분석 ✅ 조회 구현됨 (T-105)
> 저장은 T-103(재등록)·T-104(주기 동기화)가 한다. 이벤트 자체는 모든 회사가 함께 쓰는 데이터지만,
> **영향(어느 조문이 걸리나)은 우리 회사 연결로만** 센다 — 연결의 회사(`LawLink.tenantId`)와 연결이 가리키는 조문의 실제 소속을 함께 본다(소속은 T-148 부터).
> 법령조항에서 출발하는 조회의 경계다. 영향 범위는 바뀐 조항과 **같은 법령의 상위 조항(조·항)에 건 확정 연결**까지다(T-148) —
> 조 머리 행에 건 연결도 항·호 개정을 받는다. 아래로는(항에 건 연결 → 조 머리 행 변경) 넓히지 않는다.

| Method | Path | 인증 | 설명 |
|---|---|---|---|
| GET | (root) | admin·editor | 변경 이벤트 목록(최근 순, `lawId`·`affected`·`limit` 필터). 각 행에 `label`(조문이 사라진 이벤트도 nodeKey 로 되살린 표기)과 `impact: { confirmed, suggested }` — 확정·추천 연결이 걸린 **우리 회사 조문 수**(T-148 부터 연결 수가 아니라 조문 수이고 상위 조항 연결을 포함한다. 같은 조문에 확정과 추천이 함께 걸려 있으면 둘 다에 센다). `affected=true` 면 확정 영향이 있는 이벤트만(우리 확정 연결이 걸린 조항과 그 아래 조항의 변경, T-148). 각 행에 조별 시행일 표기 `effectiveNotes`(T-144, PAT-06) — `{ notes: [{date, scope: partial\|unknown, scopeText, source, raw}], inherited, previous? }` 또는 null. 법제처의 구조화된 조문시행일자는 늘 판 시행일과 같고, 조마다 다른 날은 `[시행일: 2027.1.1]` 글자 표기로만 와서(대부분 조의 일부) 날짜와 범위를 함께 남긴다. 항·호 이벤트(`inherited: true`)는 상위 조의 표기다. 이번 개정으로 표기(날짜·범위 문구)가 바뀌거나 없어졌으면 `previous` 에 변경 전 표기(없어졌으면 `notes` 는 [])가 온다 — 앞뒤를 같은 읽기 규칙으로 읽었을 때만. 사라진 조항의 이벤트는 `articleGone: true` 와 함께 사라지기 전 표기가 `notes` 에 온다. **계획용 날짜(`lawEffectiveDate`·기준일·후보 예정 시행일)는 판 시행일 그대로**이고 알려 주기 위한 기록이다. 보여 줄 것이 없으면 null. 판 표기 `version` 은 `{ lawType, promulgationNo, revisionType }`(T-152 — 제개정구분 추가, 판 기록이 없는 옛 변경은 null). 법제처 개정 이유 같은 큰 글은 목록에 싣지 않는다 |
| GET | :id/impact | admin·editor | **이 변경이 걸리는 우리 회사 조문.** 확정(`confirmed`) 연결만 — 추천은 `suggestedCount`(추천 연결이 걸린 조문 수)로만. 바뀐 조항과 그 위 조항(조·항)에 건 연결까지 보고, 같은 조문이 여러 단계에 걸려 있으면 가장 가까운 연결 하나를 쓴다 — 조문마다 쓴 연결이 걸린 조항 `linkLawArticleId`·`linkLabel` 이 오고, 위 조항 연결이면 `viaParent: true`(T-148). 조문마다 정책·관계 유형·근거 문구·근거 문구의 원천 판(`evidenceVersion` — law-links 목록과 같은 요약, T-177)과 **제1 조문**(`baseVersion` — 기준일에 시행 중인 발행 버전, 규정 시점 조회와 같은 규칙). 기준일(`asOf`, 생략 시 **법령 시행일과 오늘 중 늦은 날**)에 시행 중인 버전이 없으면 빼지 않고 `baseVersion: null` 과 이유 `skipReason` — `effective_date_missing`(시행본은 있는데 시행일이 기록되지 않음 — T-123 이전에 가져온 규정, 규정 화면에서 보정하면 풀린다) / `not_in_force`(기준일에 시행 중인 본문 없음) / `repealed`(기준일에 폐지돼 있음 — 폐지 시행일 `repealedOn` 을 함께, T-126). 조문마다 이 변경으로 만든 **개정 후보** `candidate`(T-106 — 지금 기준 본문으로 만든 것, 없으면 가장 최근 것과 `isCurrentBase: false`, 없으면 `null`). 법령에서 조문이 통째로 사라져 연결도 함께 지워진 이벤트는 `unresolvable` 에 사유 응답의 `event` 에도 조별 시행일 표기 `effectiveNotes`(T-144, PAT-06) — `{ notes: [{date, scope: partial\|unknown, scopeText, source, raw}], inherited, previous? }` 또는 null. 법제처의 구조화된 조문시행일자는 늘 판 시행일과 같고, 조마다 다른 날은 `[시행일: 2027.1.1]` 글자 표기로만 와서(대부분 조의 일부) 날짜와 범위를 함께 남긴다. 항·호 이벤트(`inherited: true`)는 상위 조의 표기다. 이번 개정으로 표기(날짜·범위 문구)가 바뀌거나 없어졌으면 `previous` 에 변경 전 표기(없어졌으면 `notes` 는 [])가 온다 — 앞뒤를 같은 읽기 규칙으로 읽었을 때만. 사라진 조항의 이벤트는 `articleGone: true` 와 함께 사라지기 전 표기가 `notes` 에 온다. **계획용 날짜(`lawEffectiveDate`·기준일·후보 예정 시행일)는 판 시행일 그대로**이고 알려 주기 위한 기록이다. 보여 줄 것이 없으면 null. 응답의 `event` 에는 그 판의 **법제처 개정 이유** `revisionReason`(제개정이유 평문, 줄은 `\n` — T-152. 판 기록이 없거나 법제처가 주지 않았으면 null)이 함께 온다 — 화면은 기본 접힘으로 보이고, 판 전체의 이유라 조문의 이유로 읽히지 않게 적는다. 2026-12-20: `impacted[]` 의 조문마다 쓴 연결의 `suggestSource`·`suggestDetail`·`confirmMethod` 가 함께 온다(T-166) |
| POST | (root) | admin·editor | 수동 등록 (`receivedVia=manual`) — **아직 설계** |

> 알림이 가리키는 변경 하나 받기(2026-12-20, T-240) — 개정 후보·확인 필요 알림의 이동 주소는 `/laws/:lawId?change=:eventId` 다. 법령 화면의 개정 내역은 목록(`GET /law-changes?lawId=…&limit=30`)으로 최근 30건만 받으므로, 변경이 30건을 넘는 판이나 그 뒤로 판이 더 쌓인 법령에서는 주소의 변경이 목록 밖일 수 있다. 그때 웹은 새 경로 없이 `GET /law-changes/:id/impact` 로 그 한 건을 받아(펼친 줄이 쓰는 조회와 같아 요청은 한 번이다) `event` 와 `impacted[]` 수(확정 연결이 걸린 조문 수)·`suggestedCount`(추천 연결이 걸린 조문 수)로 목록의 한 줄을 만들어 끝에 붙이고 펼친다. '우리 회사 조문에 걸린 변경만'으로 거른 목록, 다른 법령의 변경, 지워져 404 인 변경은 붙이지 않는다.


### law-sync (`/api/platform-admin/law-sync`) — 주기 동기화, `global_admin` 전용 ✅ 구현됨 (T-104)
| Method | Path | 인증 | 설명 |
|---|---|---|---|
| POST | run | global_admin | **지금 실행.** 확인 시도가 오래된 법령부터 `limit` 건(T-153 ⑤ — 실패한 법령도 시도 시각이 찍혀 뒤로 간다)(기본 20, 1~100). 본문에 `lawId`(uuid)를 주면 그 법령만 돈다(T-151 — 점검·시험, 없는 법령이면 실행을 시작하지 않고 404). 법령마다 시행일법령 목록에서 저장 판 **뒤에 공포된 판 전부**를 공포 순으로 하나씩 반영해(T-151, PAT-07) 판마다 달라진 조항을 `LawChangeEvent`(`receivedVia=poll`, `lawVersionId`)로 남긴다 — 판 하나가 저장 단위 하나, 중간에 실패하면 앞 판까지 확정하고 멈춘다(법령당 한 번에 5판·실행 20분 상한, 남으면 다음 실행이 잇는다). 법령ID 없이 등록된 옛 법령은 짐작으로 채우지 않고 실패로 남긴다(런북 7-5 점검, T-154). 다른 실행이 진행 중이면 **409**(30분 넘게 끝나지 않은 실행은 "중단됨"으로 닫고 진행). 응답은 실행 기록 1건 + `amendments`(T-106 — 끝에 붙은 개정 후보 자동 생성 결과 `{ events, tenants, created, failed }`, 생성이 통째로 실패하면 `null`. 2026-12-20 부터 `{ events, tenants, created, failed, headsUps }`, 2026-12-21 T-159 검토 반영으로 `{ events, tenants, created, failed, noticeFailed, headsUps }` — 칸의 뜻은 아래 '동기화 끝 처리 — 2026-12-20 바뀐 것', T-240·T-159) 같은 판(MST)이어도 법령의 표기 읽기 판(`Law.effectiveNotesVersion`)이 지금 규칙과 다르면(T-144 이전 등록은 null) 그 판을 한 번 읽어 조별 시행일 표기를 맞춘다(T-144) — 달라진 조항만 고쳐 쓰고, 이벤트는 만들지 않으며 본문·시행일·연결은 건드리지 않는다. 실패해도 결과는 `unchanged` 이고 `note` 로 알린다(판이 그대로라 다음 주기에 다시 시도) |
| GET | runs | global_admin | 실행 이력(최근 순, `limit` 기본 20). `status`: succeeded / partial / failed / running, 법령별 `results[]`(`outcome`: unchanged·updated·failed, `fromMst`·`toMst`·`events`·`error`·`note`, T-151 부터 `versions[]`(이번에 반영한 판 — `mst`·`label`('제21533호(2026-04-07 공포)')·`promulgationDate`·`revisionType`·`stageEffectiveDates`·`events`)·`remaining`(남은 판 수)). `changedCount` 는 판을 하나라도 반영한 법령 수(뒤 판에서 실패한 법령 포함) |
| GET | status | global_admin | **동기화 멈춤 경고**(T-153 ④, LAW-17) — `{ lastSuccessAt, stale, everSucceeded, staleAfterHours }`. 마지막 성공 실행(실패 없이 또는 일부만 실패하고 끝난 실행 — succeeded·partial, `finishedAt` 기준)이 `staleAfterHours`(36)시간을 넘으면 `stale: true`. 성공 실행이 없으면 `everSucceeded: false`(`stale` 은 false). 서버가 읽을 때 계산한다 |

> **동기화가 끝나면 개정 후보를 자동으로 만든다**(T-106). 아직 처리하지 않은 변경 이벤트(`amendmentsProcessedAt` 이 비어 있음)마다 확정 연결이 있는 회사별로 `POST /amendments/generate` 와 같은 생성을 하고, 새로 만든 후보가 있으면 그 회사의 관리자·편집자에게 알림(`kind=law_amendment`) 한 건(2026-12-20 T-159 부터는 법령 판마다·사람마다 — 아래). 한 회사가 실패해도 다른 회사는 진행하고, 실패가 있었던 이벤트는 표시를 남기지 않아 다음 실행에서 다시 처리한다(이미 만든 후보는 건너뛰므로 알림도 다시 가지 않는다). 수동 등록(`POST /laws`)으로 생긴 이벤트는 다음 동기화 때 처리된다.
>
> 동기화 끝 처리 — 2026-12-20 바뀐 것(T-159·T-240)
> - 법령 판 단위(T-159, SRS LAW-6a ②): 처리할 변경을 감지 시각 → `nodeKey`(법령 화면 순서)로 읽어 법령 판(`lawVersionId`)으로 묶어 돈다. 판 하나를 다 돈 뒤 새 후보의 알림을 쓰고 그다음 처리 표시를 찍는다. 한 번에 새로 집는 변경은 100건이지만 상한에 걸려 중간에서 잘린 판은 남은 변경을 마저 처리하므로 `events` 가 100을 넘을 수 있다 — 처리하지 않은 변경이 1,000건을 넘는 판(전부개정 같은 경우, `VERSION_FILL_MAX`)만 실행마다 나눠 처리하고, 그때는 실행마다 알림이 한 건씩 간다(2026-12-21 T-159 검토 반영 — 전에는 100건). 회사 찾기가 실패한 변경은 `failed` 에 세고 판의 나머지는 이어서 처리한다(전에는 처리 전체가 멈췄다).
> - 후보 알림(T-159): 사람마다 (회사, 법령 판) 한 건, 받는 사람은 후보가 든 규정마다 정한다(notifications 절의 표). 판 기록이 없는 변경은 변경마다 한 건이다. 후보와 알림은 한 트랜잭션이 아니다 — 알림 쓰기가 실패하면 그 자리에서 한 번 더 쓰고(첫 실패는 경고 로그 `개정 후보 알림 쓰기 실패 — 한 번 더 써 본다`), 그래도 실패하면 오류 로그 `개정 후보 알림 실패 — 후보는 만들었다` 와 `noticeFailed` 에 남긴다(2026-12-21 — 전에는 `failed`). 이렇게 빠진 알림은 다음 실행이 되살리지 못한다(후보가 이미 있어 새로 만든 것이 없다) — 후보는 개정 후보 목록·대시보드 배너·배지에 그대로 보인다. 판의 일부가 실패해 다음 실행에서 마저 만들면 그때 새로 만든 후보만 담은 알림이 한 번 더 간다.
> - 확인 필요 알림(T-240, SRS LAW-30): 판의 첫 변경(같은 `lawVersionId` 가운데 `nodeKey` 가 맨 앞 — 법령 화면에서 그 판의 맨 위 줄)이 성공으로 처리 표시를 찍을 때, ① 그 판에서 바뀐 조항(그 위 조·항 포함 — T-148 의 닿는 규칙)에 추천 연결이 걸린 조문이 있거나 ② 그 법령을 조 번호 없이 언급한 조문(`law_mentions`)이 있는 회사에 회사·판마다 한 건(`[법령 개정 · 확인 필요]`) 보낸다. 세는 단위는 연결 행이 아니라 조문이고(법령 화면의 '확인 필요 N'과 같은 함수), 언급 조문 수에서는 이 판의 변경에 닿는 추천·확정 연결이 걸린 조문을 뺀다(같은 법령의 바뀌지 않은 조항에만 연결이 걸린 조문, 반려한 연결만 걸린 조문은 언급으로 센다). 확정 연결이 있어 후보 알림을 받은 회사도 ①·②가 있으면 따로 받는다. 개정 후보는 만들지 않는다(ADR-0021). 처리 표시는 비어 있을 때만 찍고 알림은 그 갱신과 같은 트랜잭션에 쓴다 — 동기화가 겹쳐도 한 번만 가고, 알림 쓰기가 실패하면 표시도 되돌려져 다음 실행이 다시 처리한다. 후보 생성이 한 회사라도 실패한 이벤트는 표시하지 않으므로 그 판의 확인 알림이 모든 회사에서 다음 실행으로 미뤄진다. 판이 없는 이벤트(같은 판 다시 등록), 이미 처리된 이벤트(이 기능 전에 처리된 것 포함), 연결 확정 뒤의 따라잡기에서는 보내지 않는다.
> - 요약 칸(2026-12-21 T-159 검토 반영): `tenants` 는 새 후보가 생긴 회사 수다(회사를 한 번씩 센다 — 전에는 (회사, 변경) 쌍을 세어 조항 30개가 바뀐 판에서 한 회사가 30 으로 나왔다). `headsUps` 는 이번 실행이 보낸 확인 필요 알림 수(회사·판마다 1 — 받는 사람 수가 아니다). `failed` 는 다음 실행이 다시 처리하는 실패 수다 — 후보 생성에 실패한 (회사, 변경), 회사 찾기에 실패한 변경, 처리 표시·확인 알림 쓰기가 실패한 이벤트(T-240). `noticeFailed` 는 후보 알림을 두 번 다 쓰지 못한 수(회사·판마다 1)이고 다시 가지 않으므로 `failed` 와 따로 센다. 예 `"amendments": { "events": 3, "tenants": 2, "created": 2, "failed": 0, "noticeFailed": 0, "headsUps": 4 }`.
> - CLI 출력: `[law-sync] 개정 후보 — 이벤트 N건 처리 · 새 후보 N건(회사 N곳) · 확인 필요 알림 N건(회사·판마다 1건)` — 확인 필요 알림 수는 0이어도 찍고, 실패가 있으면 끝에 ` · 실패 N건(다음 실행에서 다시 처리)`, 후보 알림 실패가 있으면 ` · 후보 알림 실패 N건(회사·판마다 1건, 다시 가지 않는다 — 로그의 '개정 후보 알림 실패' 줄에 적힌 회사에 따로 알린다. 후보는 개정 후보 목록에 있다)` 가 붙는다.
> - 묻힌 법령 보정 `--rebaseline <법령 id> --reset`(계획)과 `--reset --apply`(적용)는 그 법령에 법령 언급(`law_mentions`)이 한 건이라도 있어도 다시 걸지 않는다 — 까닭 줄에 `법령 언급 N건`, 종료 코드 1(T-240). 다시 걸면 그 법령의 변경 이벤트가 지워지고 다음 동기화가 새 이벤트를 만들어, 언급한 회사가 같은 판의 확인 알림을 한 번 더 받고 앞서 받은 알림의 주소가 지워진 변경을 가리키게 된다. 다시 걸기 없는 되돌리기(`--rebaseline <법령 id>`·`--apply`)는 막지 않고 계획의 '주의' 줄에 법령 언급 수를 함께 적는다.
> **예약 실행은 이 API 가 아니다.** 서버 cron 이 `scripts/oracle/law-sync.sh`(→ 컨테이너 안 `node dist/laws/law-sync.cli.js [--limit N] [--law <id>] [--plan]`, 보정은 `--rebaseline <법령 id 또는 all> [--reset] [--apply]` — 런북 7-5 2-1)를 부르고, 하나라도 실패하면 **종료 코드 1**. `--plan`(T-151)은 DB 에 쓰지 않고(법제처 응답 캐시만 쓴다) 법령마다 반영할 판(공포 순)만 찍는다. `--law` 에 없는 법령을 주면 종료 코드 1(API 는 404). global_admin 토큰은 15분이면 만료돼 cron 이 쥘 수 없다. 경로가 `/admin` 이 아닌 것은 그쪽이 회사 관리자 전용이라서다.
> **실패를 "개정 없음"과 구별한다** — 법제처는 인증·IP 오류도 HTTP 200 으로 준다. 실패한 법령은 `Law.lastCheckError` 에 사유가 남고 다음 확인이 성공하면 지워진다. 이 사유는 고객 화면에 보이므로 허용 목록의 고객 문구다 — 법령ID 없는 옛 법령·같은 법령 중복 등록·법제처 미설정과 연결 거절(`code` LAWGOKR_NOT_CONFIGURED·LAWGOKR_AUTH) 안내는 그 문구, 그 밖의 법제처 연결·응답 문제(5xx — 법제처가 오류 상태로 답한 것 포함)·확인 시간 안에 하나도 반영하지 못함·폐지 판은 정해 둔 문구, 나머지 오류(법제처 조회 결과로 우리 서버가 내는 4xx — 그 판이 없음·번호 형식 — 포함)는 '확인 중 문제가 생겼습니다 — 다음 확인 때 다시 시도합니다. 계속되면 아스트룸에 문의하세요.'. 원문은 실행 결과(`results[].error`, 통합 관리자 이력)와 서버 로그에만 남고, 이미 저장된 옛 원문은 그 법령의 다음 확인이 끝나면 덮인다 — 늦게 시작해 시간이 모자랐거나 다른 실행과 겹쳐 반영한 판이 없는 확인은 건드리지 않는다(T-222).

### amendments (`/api/amendments`) — 개정 후보, ⚠️ **테넌트별** ✅ 생성·조회(T-106)·목록·손질·검토 요청(T-107)·승인·반려(T-108) 구현됨
| Method | Path | 인증 | 설명 |
|---|---|---|---|
| GET | (root) | admin·editor | 후보 목록 `{ rows, total, page, limit }` (최근 순). `state`: `open`(기본 — 처리할 것 = 작성·검토)·`draft`·`review`·`approved`·`rejected`·`all`, `policyId`, `policyActive`(`active`/`inactive`, 생략하면 모두 — 비활성 규정의 후보도 숨기지 않는다), `changeEventId`, `page`, `limit`(1~100, 기본 30). 행마다 규정·조문·법령 변경·`current`(지금 판 기준: `revision`·`hasChanges`(공백 말고 기준 본문과 다른가)·`unexplained`·`edited`)·`isCurrentBase`(지금 다시 만들면 고를 기준 본문이 이 후보의 제1 조문과 같은가 — 시점 조회와 같은 규칙)·`staleReason`(낡은 까닭 — `repealed`(기준일에 조문이 폐지됨, T-126)·`base_changed`(그 사이 개정됨)·`history_changed`(기준 본문은 같아도 발행 이력이 바뀜, T-108)·`variable_changed`(예정 사내 시행일로 다시 고르면 넣을 변수 값이 달라짐, T-109 ②))·`createdBy`(null 이면 자동 생성)·`plannedEffectiveDate`(T-109 ②) |
| GET | summary | admin·editor | **대시보드 법령 개정 배너·메뉴 처리 대기 배지**(T-158, LAW-19) — 읽기만. `{ pending, overdue, undated, upcoming[], more }`. `pending` 은 처리 대기 후보 모두(목록 기본 `state=open` 의 `total` 과 같은 조건 — AI 의견·신뢰도로 거르지 않는다. 메뉴 배지는 이 요약이 아니라 목록 `GET /amendments?state=open&limit=1` 의 `total` 을 쓴다), `overdue` 는 법령 시행일이 오늘이거나 지났는데 처리하지 않은 후보, `undated` 는 법령 시행일이 없는 처리 대기 후보. `upcoming` 은 법령 시행일이 오늘 뒤인 개정을 법령·시행일로 묶은 줄(판 기록 유무와 상관없이 — 판 표기는 기록 있는 변경에서) `{ lawId, lawName(약칭이 있으면 약칭), lawFullName, version: { lawType, promulgationNo, revisionType } \| null, effectiveDate, articles, pending }` — `articles` 는 우리 확정 연결이 닿는 조문(위 조항 연결 포함 — T-148)과 그 줄의 처리 대기 후보 조문을 합쳐 한 번씩, `pending` 은 그 줄의 처리 대기 후보. 한 스냅숏(REPEATABLE READ)으로 읽는다. 우리 조문도 처리 대기도 없는 줄은 빼고, 시행일 빠른 순 세 줄까지(`more` 는 나머지 수). 같은 날 시행되는 판이 둘 이상인 줄은 `version` 이 null 이다. 경로는 `:id` 보다 먼저 둔다 |
| GET | :id | admin·editor | 후보 1건 — 제1 조문(`baseVersion`)·후보 본문(`candidateContent`)·**변경 근거**(`rationale`: 법령 변경 부분 `lawChanges`, 연결 스냅샷 `link`, 경로 `path`, 적용 규칙 `applications`, 반영하지 못한 변경 `unmapped`, 충돌 `conflicts`)·**변경 전후 비교**(`diff`: 표시용 `parts`, 문자 구간 `changes[]` 과 각 구간의 근거 `rationaleRefs`, 근거 없는 구간 수 `unexplained`)·생성 정보(`generationMeta`: 규칙·템플릿과 버전, 신뢰도 판정, 입력 원천)·`confidence`(high·medium·low, **생성 때 값으로 고정**)·`reviewFlags`(생성 때 값)·`current`(지금 판 기준 표시)·`reviewState`·`revision`·`lockVersion`·`asOf`·`event`·`policy`·`article`·`isCurrentBase`·`staleReason`(목록과 같다)·`currentBase`(기준 본문이 그 사이 바뀌었으면 지금 기준 본문 — 조문이 폐지됐으면 null)·`reviewRequest`(검토 중이면 요청 — 대상 판·사유·요청자·시각)·`siblings`(같은 변경·조문의 다른 후보)·`plannedEffectiveDate`·`rationale.variables`(변수 근거)·`diff.changes[].variableRefs`(T-109 ②). 다른 회사 후보는 **404** `event.effectiveNotes` 와 근거 스냅샷 `rationale.law.effectiveNotes`(만들 때의 값 — 이후에 바뀌어도 그대로)로 조별 시행일 표기 `effectiveNotes`(T-144, PAT-06) — 계획용 날짜는 그대로 `event` 에 그 변경을 만든 판의 `version: { lawType, promulgationNo, revisionType }` 과 법제처 개정 이유 `revisionReason`(T-152 — 없으면 null)이 온다. 승인 화면 '사유 초안 넣기'의 사실 문장 `reasonDraft`(T-161, LAW-21 — 지금 판의 변경으로 서버가 만든다, 500자 이하 한 줄)도 실린다 |
| GET | :id/history | admin·editor | 판(`revisions[]` — 생성본 판 1 부터, 판마다 본문·해시·수정 사유·고친 사람·고치기 전 상태·**직전 판 대비** `fromPrevious`)과 상태 전환(`stateChanges[]` — 검토 요청·손질로 인한 요청 취소, 판 번호·사유·누가) (T-107) |
| POST | generate | admin·editor | 변경 이벤트로 **우리 회사** 영향 조문마다 후보를 만든다(규칙 기반, **확정된 관계만**, 영향 판정은 `law-changes/:id/impact` 와 같다). **200** `{ changeEventId, asOf, created[], existing[], skipped[{articleId, policyId, label, reason(`effective_date_missing`·`not_in_force`·`repealed`)}], noSubstantiveChange, unresolvable }` — 같은 이벤트·조문·기준 발행본·생성 방식·개정안의 후보가 이미 있으면 다시 만들지 않고 `existing` 으로 돌려준다(사람이 손댄 후보를 덮지 않는다, 감사 기록도 새로 남기지 않는다). 연혁 표기만 바뀐 개정은 `noSubstantiveChange: true`. 만들면 감사 `amendment.generate`(같은 트랜잭션). **변수 값(T-109 ②)**: `plannedEffectiveDate?`(예정 사내 시행일 — 변수 값을 고르는 날, 생략하면 기준일, 응답에도). 영향 조문이면서 기준 본문에 변수가 연결된 자리에 그 날 값을 넣는다 — 같은 값이면 그대로, 값을 정할 수 없으면(값 없음·기간 겹침·기간 미확정·문구 불일치) 넣지 않고 `variable_unresolved`, 법령 고침과 같은 자리면 원문을 두고 양쪽 제안(`variable_conflict`, 그 법령 변경은 반영하지 못한 변경). 근거는 `rationale.variables`(연결·고른 값·유효기간·범위·위치 전후·상태·까닭), 비교 정보 구간마다 `variableRefs`(법령 `rationaleRefs` 와 따로). 규칙 세트 `rule/2`. 후보 중복 판정에 예정일·변수 입력 지문이 들어간다. 감사 `amendment.generate` 에 후보별 변수 선택 |
| PATCH | :id | admin·editor | **손질 — 새 판**(T-107). `{ candidateContent, note, expectedRevision, expectedLockVersion }` — 수정 사유 필수(빈칸 400), 바뀐 것이 없으면 400, 화면이 본 판·잠금 버전이 지금과 다르면 **409**(`{ message, revision, lockVersion }` — 그 사이 누가 고쳤거나 검토를 요청했다). 비교 정보를 다시 만들어 규칙이 낸 문구가 그 자리에 그대로 남은 곳만 규칙 근거로 잇고, 사람이 고친 곳은 근거 없는 변경(검토 대상)으로 남긴다. 검토 중(반려된) 후보를 고치면 **작성으로 되돌린다** — 새 판으로 다시 검토를 요청해야 한다(요청 기록은 이력에 남는다). 승인된 후보는 400. 감사 `amendment.edit`(판 번호·전후 본문 해시·사유, 본문 자체는 판 테이블에만). 응답은 `GET :id` 와 같다 **반려된 후보를 고치면**(반려 → 작성) 반려 정정과 같은 판정·떼기를 거친다(T-178): 조문 행을 잠그고, 이 후보로 발행한 버전이 있으면 409 `reason: issued_source`(고쳐도 다시 승인할 수 없다), 옛 철회 초안이 이 후보를 쥐고 있으면 그 원천 연결을 떼고 `version.source_detach`(cause `amendment.edit`)·손질 감사 `detachedVersionIds` 를 남긴다 |
| POST | :id/review | admin·editor | **검토 요청**(작성 → 검토, T-107). `{ expectedRevision, expectedLockVersion, reason? }` — 검토 대상 판을 기록한다. 본문이 기준 본문과 (공백 말고) 다르지 않으면 "개정 불필요" 판단이라 `reason` 필수(400). 작성 상태가 아니면 400, 판·잠금이 다르면 409. 기준 본문이 그 사이 바뀌었어도 막지 않는다(화면이 경고, 승인 때 T-108 이 다시 확인). 감사 `amendment.request_review`(요청 id·판·해시·사유) |
| POST | :id/regenerate | admin·editor | **다시 만들기**(T-107) — 같은 변경·**그 조문만** 지금 기준 본문으로 후보를 만든다. `{ asOf? }`(T-108) — 승인하려던 시행일을 주면 그 날 시행 중인 본문이 기준 본문이 된다(409 `base_mismatch`·`history_changed` 뒤에 쓴다). 같은 기준 본문·발행 이력이면 있던 후보를 돌려준다. 옛 후보는 그대로(사람이 고친 것을 옮기지 않는다). `{ candidateId, created, unchanged(기준 본문이 그대로라 같은 후보), skipped, noSubstantiveChange, unresolvable }`. **예정 사내 시행일**(T-109 ②): `{ plannedEffectiveDate? }` — 생략하면 asOf 와 같은 날(승인하려던 시행일의 변수 값). 기준 본문이 같아도 고른 값이 다르면 새 후보 |
| POST | :id/approve | **admin** | **승인 → 후속 버전 발행**(T-108). `{ effectiveDate, changeNote, earlyReason?, expectedRevision, expectedLockVersion }`. 검토 중인 후보·검토를 요청한 **그 판**만(아니면 400/409). 사내 규정 시행일 필수·**소급 불가**(오늘 이후, 아니면 400), 법령 시행일보다 이르면 `earlyReason` 필수(400). 본문이 기준 본문과 (공백 말고) 같으면 400(개정 불필요는 반려). **조문 행을 잠그고** 다시 확인해 어긋나면 **409 `{ message, reason }`** — `undated_history`(시행일 미기록 시행본) · `repealed`(그 시행일에 조문이 폐지돼 있음 — 반려로 닫는다, T-126 · 그 시행일 뒤로 폐지 예정이 잡혀 있음 — 규정 화면에서 폐지 예정을 먼저 취소, T-132 ③) · `base_mismatch`(그 시행일의 시행본이 기준 본문이 아님) · `later_version`(그보다 늦은 시행본) · `history_changed`(후보를 만든 뒤 다른 발행·폐지·시행일 보정 — 발행 이력 지문). 통과하면 한 트랜잭션: 같은 조문(**조문 식별자 유지**)의 후속 버전(번호 = 가장 큰 번호 + 1, `published`, 시행일, 개정 사유, 발행일 `publishedAt`, `changeEventId`, `sourceCandidateId`) 생성 · 옛 시행본은 내려감(archived, 폐지 시행일 없음) · 후보 `approved` · 상태 전환 기록 · 감사 `amendment.approve`(5요소 + 개정 당시 근거, 개정 이유 초안 기록 `changeNoteDraft: { matches, rule, draft? }` — T-161: 승인 순간 같은 함수가 승인한 판으로 다시 만든 초안과 사유(앞뒤 공백 뗀 것)가 같은지와 규칙 판 `reason-draft-v1`, 다르면 견준 초안 글 `draft`. 화면을 연 뒤 판 기록·법령 제명·조문 제목이 바뀌었으면 고치지 않았어도 `matches: false` 다 — `draft` 로 무엇과 견줬는지 본다) · 알림(검토 요청자·후보 생성자에게 결과, 규정에 지정한 개정 알림 수신자에게 개정 시행 — 시행일이 미래면 "발행 · 시행 예정", 승인한 사람은 빼고 한 사람에 한 건). **같은 요청을 다시 보내면**(같은 판·시행일·사유) 새로 발행하지 않고 `alreadyApproved: true` 로 결과를 돌려준다 — 다른 시행일·사유면 409. 응답은 `GET :id` 와 같다(`decision`·`resultVersion` 포함). 후보 본문에 변수 표식이 남아 있으면 400, 기준 본문의 변수 연결을 새 버전으로 옮긴다(T-109). **변수 값(T-109 ②)**: 승인하는 시행일에 다시 골라 후보가 넣은 값과 다르면(값·유효기간·연결이 바뀜, 다른 날로 승인, 변수 반영 전 `rule/1` 후보에 넣을 값이 생김) 409 `variable_changed` — 그 시행일로 다시 만들면 그 날 값의 새 후보. 값 행은 제자리에서 고쳐지므로 같은 값 행이어도 넣은 문구와 지금 문구가 다르면 다르다(T-139 — 후보 목록·상세의 `variable_changed` 표시도 같다). 법령 고침과 겹쳐 원문을 둔 자리는 비교하지 않는다. 변수를 공유 잠금으로 읽어 값 고치기와 줄 세운다. 발행 때 값을 넣은 자리의 연결은 새 값으로 잇는다(앞뒤가 그대로인 자리). 감사 `amendment.approve` 에 `plannedEffectiveDate`·`variables` |
| POST | :id/reject | **admin** | **반려**(T-108). `{ reason, expectedRevision, expectedLockVersion }` — 검토 중인 후보만, 사유 필수(빈칸 400), 판·잠금이 다르면 409. 발행본은 그대로. 상태 전환 기록(반려자·시각·대상 판·사유)·감사 `amendment.reject`·알림(요청자·생성자). 반려된 후보를 고치면 작성으로 돌아간다 |
| POST | :id/correct-rejection | **admin** | **반려 정정**(T-178, 특허 도 12). `{ reason, expectedRevision, expectedLockVersion }` — 반려된 후보만(아니면 400), 정정 사유 필수(빈칸 400, 1000자 이내), 판·잠금이 다르면 409(겹친 두 번째 정정도 409). **본문을 바꾸지 않고** 작성 상태로 되돌린다(판은 그대로, 잠금 버전만 오른다 — 다시 검토를 요청해 승인한다). 조문 행을 잠그고(그 조문의 일반 승인·후보 승인·철회와 줄 선다) 판정한다 — 이 후보를 원천으로 쥔 **발행 버전**(T-178 전 철회 초안을 일반 승인으로 다시 발행한 경우)이 있으면 409(`reason: issued_source` — 되돌려도 다시 승인할 수 없다, 승인과 같은 판정). 발행되지 않은 옛 철회 초안이 이 후보를 쥐고 있으면 그 원천 연결을 함께 떼고(그 초안을 나중에 일반 승인으로 발행해도 후보를 쥐지 않게) 그 버전 대상 감사 `version.source_detach`(cause `amendment.reject_correct`)와 정정 감사 `detachedVersionIds` 를 남긴다. 원 반려 전환·사유·감사는 그대로 두고, 같은 트랜잭션에 정정 전환(`rejected → draft`, `kind=correction`)과 정정 감사 `amendment.reject_correct`(`correctsId` = 원 반려 감사, details `reason`·`before`(원 반려 결정·사유·반려자·시각)·`after`)를 남긴다. 알림은 없다. 응답은 후보 상세 |
| POST | document/pdf | admin·editor | **개정안 문서 PDF**(T-162, LAW-22). `{ candidateIds: uuid[] }`(1~50개) — 같은 규정의 후보를 신구조문대비표(현행·개정안·비고)·개정 이유(사실만 — 법령명·공포번호·공포일·시행일과 바꾸는 조문, LAW-21)·법령 근거(변경 전·후 문구) 한 부로. 서버가 DB 에서 조립하고 조문 차례로 놓는다. 바뀐 곳은 밑줄(현행 칸은 없어지는 글자, 개정안 칸은 새 글자 — 화면 비교와 같은 기준). 승인된 후보는 승인 사유와 승인 때 정한 사내 시행일을 적는다 — 승인 사유가 문서를 낼 때 다시 만든 개정 이유 초안과 같으면 그 문장 하나만 싣는다(T-161 — 승인 뒤 판 기록이 채워져 초안이 달라졌으면 예전처럼 두 줄). 개정 이유 줄은 초안과 같은 판정을 쓴다 — 법 개정 때문인 곳(규칙이 낸 문구)이 없는 후보는 '…개정(…)을 계기로 제N조를 바꿈', 섞인 후보는 뒤에 '. 그 밖에 N곳을 고침'(T-161). 다른 회사 후보가 하나라도 섞이거나 없는 id 면 전체 404, 다른 규정이 섞이면 400 `AMENDMENT_DOC_MIXED_POLICY`, 반려 400 `AMENDMENT_DOC_REJECTED`, 같은 조문 둘 400 `AMENDMENT_DOC_DUPLICATE_ARTICLE`, 작성·검토 후보의 기준 본문이 지금과 다르면 400 `AMENDMENT_DOC_STALE`(본문에 `article`·`staleReason`). 응답 `application/pdf`(`filename*` 은 `<규정코드>_<제목>_개정안.pdf`). 감사 `amendment.export.pdf`(entity Policy, details 후보마다 id·판·상태) — 규정 내보내기 `policy.export.pdf` 와 따로, 렌더가 끝난 뒤에만 남는다. 한/글(.hwpx)은 T-200 |

> 후보 상세(`GET :id`)의 `correction` — 마지막 결정(승인·반려) 뒤의 정정(`kind`: `reject` 반려 정정 / `withdraw` 승인 철회, 사유·누가·언제). 그 뒤 새 결정이 있으면 `null`. `resultVersion` 은 발행된(published·archived) 버전만 — T-178 전 철회가 원천 후보를 남긴 초안은 결과가 아니다. 이력(`GET :id/history`)의 상태 전환에는 `kind`(`transition`/`correction`). 승인은 이 후보를 원천으로 쥔 채 발행되지 않은 버전(T-178 전 철회 초안, 그 초안을 다시 올린 검토본)의 원천 연결을 떼고 새 버전을 만든다 — 뗀 버전 id 는 승인 감사 `detachedVersionIds`, 그 버전을 대상으로 한 감사 `version.source_detach`(cause `amendment.approve`, 전·후 연결, 새 버전 id)도 같은 트랜잭션에. 발행된 버전이 이 후보를 쥐고 있으면 409 `reason: issued_source` (T-178)
> **viewer 에게는 열지 않는다.** 개정 초안은 확정 전 내부 문서다.
> 후보는 **발행 버전을 바꾸지 않는다** — 시점 조회·전문·인쇄에 나오지 않고 승인(T-108) 때에만 후속 버전이 된다.
> 규칙으로 고칠 근거가 확실하지 않으면 본문은 제1 조문 그대로이고 `reviewFlags` 에 `manual_draft_required`(그 밖에 `ambiguous_match`·`context_unclear`·`rule_conflict`·`relation_review_only`·`scope_review`·`law_provision_repealed`·`unexplained_change`·`unmapped_law_change`).
> `approve` 는 **사람의 승인을 요구하는 것이 제품 요구사항이자 특허 청구항의 구성요소**다 — 자동 발행 경로를 만들지 않는다([ADR-0021](../10_ADR_의사결정기록/ADR.md)).
> 2026-12-20(T-166): 후보 근거 `rationale.link` 에 연결의 `suggestSource`·`suggestDetail`·`confirmMethod` 를 더했다 — 후보를 만든 때의 값이고, 이 기능 전에 만든 후보에는 없다. 승인 감사 `amendment.approve` 의 `details.evidence.link` 도 같은 스냅샷이다.
> 2026-12-20(T-159, SRS LAW-6a ②): 후보 생성 알림(동기화 끝 자동 생성, 연결 확정 뒤, 배포 때 일괄)의 받는 사람은 후보가 든 규정마다 정한다 — 규정의 '개정 알림 팀·개인'(`PUT /policies/:id` 의 `revisionNotify`) 가운데 그 회사의 관리자·편집자, 그런 사람이 없는 규정은 관리자·편집자 전원. 한 사람에게는 자기 몫 규정의 후보만 세어 보낸다. 동기화 끝 자동 생성의 알림은 법령 판마다 한 건이다(law-sync 절). 경로·요청·응답 모양은 바뀌지 않았다. `revisionNotify` 도 그대로이고 저장할 때 사용자·팀 id 를 검사하지 않는 것도 그대로다 — 알림을 보낼 때 그 회사의 사람·팀만 남긴다. 직원을 지정하면 후보 알림에서는 조용히 빠진다(승인·철회 알림 `policy_revision` 은 지금처럼 직원도 받는다). 후보를 만들지 못했다는 실패 알림과 확인 필요 알림(T-240)은 관리자·편집자 전원이 받는다. 시행일이 다가올 때의 재알림(30일·7일 전)과 발송 기록은 아직 없다.

## 입법 동향 (2026-12-20 신설, T-241~T-243)

> 국회 법률안(열린국회정보 의안정보 통합 API)과 법제처 공포 법령(시행일법령 목록)을 날마다 받아 모든 회사가 함께 쓰는 문서로 두고(수집, T-241), 회사마다 연결·언급한 법령과 관심 키워드로 맞춰 검토 항목과 알림을 만든다(T-242). 화면은 업무 메뉴 '입법 동향'(`/trends`)과 대시보드 들머리, 통합 관리자 콘솔의 수집 패널이다(T-243).
> 법률안은 확정된 법령이 아니다 — 문서마다 확정 정도(`certainty`)를 싣고, 검토 항목은 알림과 목록일 뿐 규정을 바꾸거나 개정 후보를 만들지 않는다([ADR-0030](../10_ADR_의사결정기록/ADR.md), ADR-0021). 요구사항은 [03_SRS 12절 LAW-31~34·NOTIFY-4](../03_SRS_요구사항명세/SRS_요구사항명세.md), 작업은 [17_작업관리대장 S15](../17_작업관리대장/작업관리대장.md).
> 지금 상태(2026-12-20): 국회 법률안은 열린국회정보 인증키(`ASSEMBLY_OPEN_API_KEY`)를 아직 받지 못해(D-30, T-244) 실제 수집을 해 보지 못했다 — 키 없이 부른 견본 응답과 가짜 서버 시험까지다. 법제처 공포 법령은 개발 환경에서 실제 호출로 받아 보았다. 운영에는 아직 반영하지 않았다.

### regulatory (`/api/regulatory`) — 입법 동향 검토, ⚠️ **테넌트별** ✅ 구현됨 (T-242) — 화면: `/trends` (T-243)

모든 경로가 관리자·편집자 전용이다(열람자 403 — 검토 항목은 개정 검토와 같은 사람이 본다). 회사는 요청에서 받지 않고 로그인한 사람의 회사로만 읽는다. 문서(법률안·공포 법령)와 수집 상태는 회사 공용이고, 검토 항목과 관심 키워드는 그 회사 것만 읽고 쓴다 — 다른 회사의 항목·키워드 id 는 없는 id 와 같은 404 다. 감사 기록은 남기지 않는다(항목에는 마지막으로 고친 사람과 때만 남고 상태 이력은 없다).

| Method | Path | 인증 | 설명 |
|---|---|---|---|
| GET | summary | admin·editor | 최근 7일 요약과 우리 회사 숫자 `{ briefing: { days: 7, newBills, plenaryPassed, promulgated, upcoming }, sources[], items: { open, reviewing }, keywords }`. `briefing` 의 네 수는 회사와 무관한 공용 문서 수(아래 '요약 숫자'), `sources[]` 는 원천별 수집 상태로 `GET /platform-admin/regulatory/status` 와 같은 값이다. `items` 는 우리 회사의 확인 전·검토 중 항목 수, `keywords` 는 관심 키워드 수. 대시보드의 입법 동향 들머리(T-243)도 이것을 읽는다 |
| GET | items | admin·editor | 우리 회사 검토 항목. Query `state`(`open`·`reviewing`·`done`·`dismissed`·`active`, 기본 `active` = 확인 전 + 검토 중), `page`(1~100000, 기본 1), `limit`(1~100, 기본 20). 응답 `{ items: RegulatoryReviewItemDto[], total, page, limit, counts: { open, reviewing, done, dismissed } }`. 단계가 바뀐 항목(`stageChangedAt` 있음 — 늦게 바뀐 것부터)이 먼저, 나머지는 만든 때 내림차순이다. `counts` 는 `state` 로 거르지 않은 상태별 전체 수다 |
| PATCH | items/:id | admin·editor | 상태·메모 고치기. Body `{ state?, memo? }` — `state` 는 `open`·`reviewing`·`done`·`dismissed`, `memo` 는 2,000자까지(앞뒤 공백을 떼고, 빈 문자열이나 null 이면 지운다. 줄 바꿈·탭·그림 글자는 그대로 저장한다). 둘 다 없으면 400 `상태나 메모 가운데 하나는 보내야 합니다.` 고친 사람을 `updatedBy` 에 적고 '단계 바뀜' 표시(`stageChangedAt`)를 지운다(메모만 고쳐도). 해당 없음(`dismissed`)에서 되살리면 그동안의 단계 변경은 본 것으로 두고 되살린 뒤의 변경만 표시하고 알린다. 응답 200 검토 항목 한 건. 없는 id·다른 회사 항목 404 `검토 항목을 찾을 수 없습니다.` |
| POST | items | admin·editor | 전체 동향의 문서를 검토 목록에 직접 담기. Body `{ documentId }`(uuid). 새로 담으면 201, 이미 담긴 문서면 그 항목을 바꾸지 않고 200 으로 돌려준다 — 해당 없음으로 둔 항목만은 확인 전(`open`)으로 되돌리고 직접 담음 까닭을 더해 200(메모는 남는다). 새 항목은 `matchReasons: [{ type: 'manual' }]`, `state: 'open'`, `suggestedAction` 은 제정 문서면 `enact` 아니면 `check`, `updatedBy` 는 담은 사람이다. 폐기된 법률안도 담을 수 있다. 알림은 만들지 않는다. 없는 문서 404 `입법 동향 문서를 찾을 수 없습니다.` |
| GET | documents | admin·editor | 전체 동향(회사 공용 문서) 목록. Query `type`(`bill`·`law`, 없으면 둘 다), `q`(제목 검색, 100자까지), `days`(`7`·`30`·`90`, 기본 30), `preset`(`newBills`·`plenaryPassed`·`promulgated`·`upcoming`), `page`(1~100000, 기본 1), `limit`(1~100, 기본 20). 응답 `{ documents: RegulatoryDocumentListRow[], total, page, limit }` — 줄마다 문서 칸에 `itemId`(우리 회사가 이미 담았으면 그 검토 항목 id — 해당 없음으로 둔 항목에도 온다. 아니면 null)가 붙는다. 아래 '문서 목록 거르기' |
| GET | keywords | admin·editor | 관심 키워드 `{ keywords: [{ id, keyword, createdAt }], max: 30 }` — 등록한 순서 |
| POST | keywords | admin·editor | 관심 키워드 추가. Body `{ keyword }`. 201 `{ keyword: { id, keyword, createdAt }, matched }`. 더하는 즉시 기준 날짜가 최근 90일인 문서에 맞춰 검토 항목을 만들고 새로 만든 수를 `matched` 로 준다 — 알림은 보내지 않는다. 폐기된 법률안으로는 새 항목을 만들지 않고, 해당 없음 항목은 건드리지 않으며, 이미 있는 항목에는 키워드 까닭만 더하고 `matched` 에 세지 않는다. 키워드 등록과 소급은 함께 저장된다(소급이 실패하면 키워드도 남지 않는다). 응답의 `keyword` 는 보이지 않는 글자를 떼고 겹친 공백을 줄인 값이다. 검증과 오류는 아래 '관심 키워드' |
| DELETE | keywords/:id | admin·editor | 관심 키워드 삭제 `{ ok: true }`. 이 키워드로 이미 만든 검토 항목과 그 까닭은 남는다. 없는 id·다른 회사 키워드 404 `관심 키워드를 찾을 수 없습니다.` |

요약 숫자(`summary.briefing`) — 날짜는 모두 한국 날짜이고 '최근 7일'은 오늘을 포함한 7일(오늘 − 6일 ~ 오늘)이다. 같은 조건식을 `GET documents` 의 `preset` 이 쓰므로 숫자와 그 `preset` 목록의 `total` 이 같다.

| 칸 | 세는 것 |
|---|---|
| `newBills` | 제안일이 최근 7일인 법률안. 폐기·철회·부결된 것(`discarded`)은 뺀다 |
| `plenaryPassed` | 본회의 의결일이 최근 7일이고 단계가 본회의 의결·정부 이송·공포인 법률안. 부결은 단계가 폐기라 빠진다 |
| `promulgated` | 공포일이 최근 7일인 법령(법제처 문서) |
| `upcoming` | 시행일이 내일부터 30일 안(내일 ~ 오늘 + 30일)인 법령. 오늘 시행되는 것은 이미 시행 중이라 세지 않는다 |

문서 목록 거르기(`GET documents`)
- 기준 날짜는 지금 단계에 든 날(`stageDate`)이고, 없으면 제안일, 그것도 없으면 공포일이다. `days` 는 기준 날짜가 오늘을 포함한 최근 N일 안인 문서를 고르고, 정렬도 기준 날짜 내림차순이다.
- `preset` 을 주면 `type`·`days` 를 무시하고 요약 숫자와 같은 조건식으로 거른다. `q` 는 `preset` 위에 더 건다.
- `q` 는 제목에서 공백(줄 바꿈 없는 공백·전각 공백 포함)·가운뎃점·따옴표·괄호를 무시하고 대소문자도 가리지 않는다('개인정보 보호법'으로 찾아도 '개인정보보호법'이 나온다). 맞추기·키워드와 같은 비교 키다.
- 쿼리의 빈 값(`?state=`·`?type=` 등)은 주지 않은 것으로 본다. 숫자 쿼리는 원문을 읽어 숫자가 아니면 400 이다.

관심 키워드(`POST keywords`)
- 보이지 않는 글자(폭 없는 공백·방향 표시·부드러운 하이픈·한글 채움 문자·제어 문자·점자 빈칸)를 떼고, 앞뒤 공백을 떼고 사이 공백은 하나로 줄인 뒤 센다. 2자 이상 30자 이하여야 하고, 공백과 기호를 뺀 글자도 2자 이상이어야 한다(기호뿐인 키워드는 모든 제목에 맞게 되므로 받지 않는다).
- 회사마다 30개까지다. 공백·기호·대소문자를 무시하고 같은 키워드는 하나로 본다. 상한·중복은 회사 단위 열쇠를 잡은 뒤에 세므로 동시에 눌러도 30개를 넘지 않는다.
- 본문의 글자 칸은 받은 그대로 검증한다(배열·객체가 글자로 바뀌어 저장되지 않는다).

오류

| 상태 | 경우 | 본문 |
|---|---|---|
| 400 | 쿼리·본문 검증 — 틀린 `state`·`type`·`days`·`preset`, 범위 밖 `page`·`limit`, 2,000자 넘는 메모, 글자가 아닌 메모, 널 문자나 짝 없는 서러게이트가 든 `q`·메모, uuid 가 아닌 `documentId`, 모르는 칸 | NestJS 기본 모양(`message` 는 배열). 문구 예: `page 는 1~100000 의 정수여야 합니다.`, `검색어에 쓸 수 없는 글자가 들어 있습니다.`, `메모에 쓸 수 없는 글자가 들어 있습니다.` |
| 400 | 키워드 길이·기호·글자 | `관심 키워드는 2자 이상 30자 이하로 입력해 주세요.` · `관심 키워드는 공백과 기호를 빼고 2자 이상이어야 합니다.` · `관심 키워드에 쓸 수 없는 글자가 들어 있습니다.` · 글자가 아니면 `관심 키워드를 입력해 주세요.`, 200자를 넘으면 `관심 키워드는 30자 이하로 입력해 주세요.`(뒤의 둘은 검증 단계라 `message` 가 배열) |
| 400 | 31번째 키워드 | `{ statusCode: 400, error: 'Bad Request', code: 'KEYWORD_LIMIT', message: '관심 키워드는 30개까지 등록할 수 있습니다. 쓰지 않는 키워드를 지운 뒤 다시 등록해 주세요.' }` |
| 409 | 같은 키워드가 이미 있음(상한보다 먼저 본다) | `{ statusCode: 409, error: 'Conflict', code: 'KEYWORD_DUPLICATE', message: '이미 등록한 관심 키워드입니다(<있는 키워드>). 공백과 기호는 무시하고 견줍니다.' }` |
| 409 | 같은 회사의 다른 쓰기(맞추기·키워드 추가와 소급·키워드 삭제·직접 담기·상태와 메모 고치기)가 3초 넘게 끝나지 않음 | `입법 동향 검토 항목을 다른 작업이 고치는 중입니다 — 잠시 뒤 다시 시도하세요.` — 아무것도 바뀌지 않았으니 다시 보내면 된다 |
| 404 | 없는 항목·키워드·문서, 다른 회사의 항목·키워드(주소의 id 자리에 널 문자가 와도 404) | `검토 항목을 찾을 수 없습니다.` · `관심 키워드를 찾을 수 없습니다.` · `입법 동향 문서를 찾을 수 없습니다.` |
| 403 | 열람자 | 역할 가드의 기본 응답 |

응답 모양(`apps/api/src/regulatory/regulatory.types.ts`)
- 검토 항목 `RegulatoryReviewItemDto` — `{ id, state, suggestedAction, matchReasons[], memo, stageChangedAt, createdAt, updatedAt, updatedBy: { id, name } | null, document }`. `state` 는 `open` 확인 전·`reviewing` 검토 중·`done` 검토 완료·`dismissed` 해당 없음, `suggestedAction` 은 `amend` 개정 검토·`enact` 제정 검토·`check` 내용 확인. `matchReasons[]` 는 닿은 까닭 `{ type: 'law', lawId, lawName, links, mentions }`(우리 회사가 연결·언급한 등록 법령 — `links` 는 그 법령에 걸린 확정·추천 연결 수, `mentions` 는 조 번호 없이 언급한 조문 수, 맞춘 때의 값) · `{ type: 'keyword', keyword }` · `{ type: 'manual' }`(직접 담음). `stageChangedAt` 은 항목을 만든 뒤 문서의 단계가 바뀐 때(그 변경을 감지한 시각) — 사람이 항목을 고치면 지워진다. `updatedAt` 은 사람이 마지막으로 고친 때(맞추기와 키워드 소급은 올리지 않는다 — 아무도 고치지 않았으면 `createdAt` 과 같다), `updatedBy` 는 마지막으로 고쳤거나 직접 담은 사람(맞추기가 만들고 아무도 고치지 않은 항목·지워진 계정은 null, 이름은 그 회사 사용자에서만 찾는다).
- 문서 `RegulatoryDocumentDto` — `{ id, source, sourceName, docType, title, lawName, revisionType, stage, stageDate, certainty, result, billNo, proposerKind, proposer, committee, ministry, lawType, promulgationNo, proposedDate, plenaryDate, promulgatedDate, effectiveDate, officialUrl, firstSeenAt, lastChangedAt }`. 날짜는 `YYYY-MM-DD`, 시각은 ISO 문자열이다. `source` 는 `assembly_bill`(열린국회정보)·`moleg_law`(국가법령정보센터), `docType` 은 `bill`·`law`. `stage` 는 법률안이면 `proposed` 접수·`committee` 소관위 심사·`committee_passed` 소관위 의결·`judiciary` 법사위 심사·`plenary_passed` 본회의 의결·`transferred` 정부 이송·`promulgated` 공포·`discarded` 폐기(부결·철회·대안반영폐기 포함 — 결과 칸이 날짜 칸보다 먼저다), 법령이면 읽을 때 시행일로 계산한 `promulgated`(시행 전)·`in_force`(시행 중)다. `certainty` 는 `proposal` 법률안(확정 아님)·`passed` 국회 통과(공포 전)·`enacted` 공포(확정)·`dropped` 폐기(SRS LAW-32). `plenaryDate` 는 본회의 의결일(법률안만, 결과와 상관없이 남는다 — 국회 통과인지는 `stage`·`certainty` 로 가른다). `officialUrl` 은 서버가 문서 식별자로 조립한 공개 주소다 — 원천이 준 링크(법제처 상세 링크에는 인증값이 들어 있다)와 원문 값(`payload`)은 싣지 않는다.
- 전체 동향 한 줄 `RegulatoryDocumentListRow` = 문서 + `itemId`.

회사별 맞추기(T-242, SRS LAW-33·NOTIFY-4) — 수집 끝과 `POST /platform-admin/regulatory/match` 가 같은 함수를 부른다.
- 맞추지 않은 변경 기록(`matchedAt` 이 빈 것)을 감지 시각이 이른 것부터 1,000건씩 20묶음(2만 건)을 한 차례로 읽고, 더 있으면 앞 차례의 끝에서 이어 읽는다. 호출 하나가 10차례(20만 건)까지 돌고, 그래도 남으면 경고 로그를 남기고 다음 실행에 맡긴다.
- 닿는 회사: 법령 까닭은 법률안이면 제목에서 뽑은 법률명의 비교 키가, 법제처 문서면 법령ID(어느 한쪽에 없으면 제명 비교 키)가 그 회사가 연결(확정·추천 — 반려는 뺀다)했거나 조 번호 없이 언급한 등록 법령과 같을 때다. 연결·언급은 그 회사 조문의 것만 센다. 키워드 까닭은 문서 제목의 비교 키에 키워드의 비교 키가 들어 있을 때다. 단계가 바뀐 문서는 규칙에 닿지 않아도 그 문서를 이미 담아 둔 회사에 닿는다.
- 검토 항목은 (회사, 문서)마다 하나다. 없으면 만들고 있으면 까닭을 합친다(있던 까닭은 빼지 않는다). 법령 까닭이 있으면 `amend`, 없고 제정이면 `enact`, 나머지 `check`. 폐기된 법률안으로는 새 항목을 만들지 않는다. 해당 없음 항목은 까닭도 단계 표시도 건드리지 않는다. 단계 변경 표시는 맞추기가 그 항목에서 아직 다루지 않은 변경(만든 때 뒤에 감지된 것)일 때만 찍는다 — 사람이 표시를 지운 뒤 같은 변경을 다시 봐도 또 찍지 않는다.
- 알림(`legislative_trend`)은 한 번의 맞추기에서 새 항목이나 단계 변경이 생긴 회사마다 한 건이다(여러 차례로 나눠 읽어도 한 건). 알림에 세는 단계 변경은 확인 전·검토 중 항목의 것만이다 — 검토 완료 항목은 표시만 찍는다.
- 회사마다 트랜잭션 하나에서 회사 단위 열쇠를 잡고 항목 쓰기와 알림을 함께 저장한다. 맞추기는 열쇠를 10초까지 기다리고 넘으면 그 회사를 실패로 둔다(고객 요청은 3초 — 위 409). 한 회사가 실패해도 다른 회사는 진행하고, 실패한 회사에 닿는 변경 기록은 `matchedAt` 을 찍지 않아 다음 실행이 다시 본다(이미 반영한 회사는 다시 세지 않아 알림이 두 번 가지 않는다).

### regulatory-admin (`/api/platform-admin/regulatory`) — 입법 동향 수집·맞추기, `global_admin` 전용 ✅ 구현됨 (T-241·T-242) — 화면: 통합 관리자 콘솔의 입법 동향 수집 패널 (T-243)

| Method | Path | 인증 | 설명 |
|---|---|---|---|
| POST | run | global_admin | **지금 수집**(T-241). Body `{ source? }` — `assembly_bill`(국회 법률안)·`moleg_law`(법제처 공포 법령). 주지 않으면(본문 없음·`{}`·`{ "source": null }`) 두 원천을 차례로 받는다(국회 → 법제처). 원천마다 실행 기록 한 행을 만들고, 목록을 끝까지 받은 뒤 저장된 문서와 견줘 새 문서와 바뀐 문서만 쓴다. 끝에 회사별 맞추기를 부른다(이번에 만든 변경 기록이 없어도 — 지난번에 맞추지 못한 기록이 남아 있을 수 있다). 응답 200 `{ runs: RegulatoryRunDto[], match: { events, tenants, items, notified, failed } \| null }` — 맞추기가 실패하면 `match: null`(수집 기록은 그대로이고 변경 기록은 다음 실행이 다시 맞춘다). 원천 하나가 실패하거나 인증값이 없어도 응답은 200 이고 그 원천의 `status` 만 `failed`·`not_configured` 다. 모르는 `source`·모르는 칸은 400(수집을 시작하지 않는다). 본문이 JSON 객체가 아니면(배열 `[]`, `text/plain` 같은 다른 형식) 400 `요청 본문은 JSON 객체여야 합니다.` — 한 원천만 청하려던 요청을 '원천을 주지 않았다'로 읽어 모두 수집하지 않게. 청한 원천 가운데 하나라도 진행 중이면 409 `입법 동향 수집이 이미 진행 중입니다. 끝난 뒤 다시 실행하세요.`(30분 넘게 끝나지 않은 실행은 `failed`·'중단됨'으로 닫고 진행). 실행 기록을 고치다 DB 오류로 끊기면 500 — 차례가 오지 않은 원천의 실행까지 `failed` 로 닫는다 |
| GET | status | global_admin | 원천별 상태 `{ sources: RegulatorySourceStatusDto[] }` — 줄마다 `{ code, name, attribution, configured, lastSuccessAt, stale, documents }`. `configured` 는 그 원천의 인증값이 서버에 있는가(국회 `ASSEMBLY_OPEN_API_KEY`, 법제처 `LAW_GO_KR_OC` — 값은 내보내지 않는다), `lastSuccessAt` 은 마지막 성공 실행이 끝난 때(없으면 null), `stale` 은 그때가 36시간을 넘었는가(성공한 적이 없으면 false — 새 설치·인증키 발급 전에는 경고하지 않는다), `documents` 는 저장된 문서 수. `attribution` 은 화면에 그대로 적는 출처 문구다. 고객 요약(`GET /regulatory/summary` 의 `sources`)도 같은 값이다 |
| GET | runs | global_admin | 실행 이력(최근 순) `{ runs: RegulatoryRunDto[] }`. Query `limit`(1~100 정수, 기본 20) — 범위 밖·정수가 아닌 값·빈 값(`limit=`)·모르는 쿼리 칸은 400 |
| POST | match | global_admin | **회사별 맞추기 다시 돌리기**(T-242) — 수집은 다시 하지 않고 아직 맞추지 않은 변경 기록(`matchedAt` 이 빈 것)만 맞춘다. 수집이 끝났는데 맞추기가 실패했을 때 쓴다. 응답 200 `{ events, tenants, items, notified, failed }` — `events` 이번 호출이 읽은 변경 기록 수(여러 차례로 나눠 읽은 합, 실패한 회사 때문에 남긴 기록도 센다), `tenants` 새 항목이나 알림에 센 단계 변경이 생긴 회사 수, `items` 새로 만든 검토 항목 수, `notified` 만든 알림 행 수(받는 사람 수의 합), `failed` 실패한 회사 수. 수집 끝의 맞추기와 겹쳐도 회사마다 줄을 서므로 항목과 알림이 두 번 생기지 않는다. 고객사 관리자가 부르면 403 |

> `RegulatoryRunDto` — `{ id, source, trigger, status, startedAt, finishedAt, fetchedCount, newCount, changedCount, eventCount, error }`. `trigger` 는 `schedule`(서버 cron → CLI)·`manual`(통합 관리자 화면). `startedAt` 은 그 원천을 받기 시작한 때다(앞 원천을 기다린 시간은 빼고, 30분 중단 판정도 여기서부터 센다). `fetchedCount` 원천에서 받은 행(국회는 재의요구 행 포함 — 문서 수보다 그만큼 많을 수 있다), `newCount` 처음 본 문서, `changedCount` 값이 바뀐 문서, `eventCount` 만든 변경 기록. 실행 기록의 `detail`(점검용 수치)은 응답에 싣지 않는다.
> 실행 상태 — `running` → `succeeded`(0건 포함) · `failed`(받지 못함 — 아무것도 쓰지 않았다) · `not_configured`(인증값이 서버에 아예 없어 부르지 않았다). 열린국회정보는 키 없이 부르면 정상 코드로 견본 5건만 주므로 키가 없으면 부르지 않는다. 키가 있는데 거절되거나(ERROR-290 등) 견본 5건만 오면 `failed` 다 — 키가 먹지 않은 것이라 예약 실행이 종료 코드 1 로 알린다.
> 다 받은 뒤에만 쓴다 — 쪽마다 전체 건수가 같고, 받은 행 수가 전체 건수와 맞고, 같은 의안ID 가 두 번 오지 않았을 때만 견주고 저장한다. 받다 말면 문서·변경 기록을 하나도 쓰지 않고 `failed` 로 남긴다('소식 없음'과 '못 받음'을 가른다, ADR-0030). 문서·변경 기록 쓰기와 실행 기록의 `succeeded` 는 한 트랜잭션이다. 원천의 형식이 바뀐 것으로 보이는 목록(값이 있는데 날짜로 읽지 못한 칸, 기준 날짜가 빈 문서, 저장된 단계보다 앞 단계로 읽힌 문서 가운데 하나라도 5건 이상이면서 5% 초과)도 아무것도 쓰지 않고 `failed` 로 닫는다 — 그대로 쓰면 거짓 단계 변경 기록이 쏟아진다. 국회 법률안은 목록 전체를 10분 안에 받지 못하면 `failed` 다.
> 변경 기록 — `new` 는 처음 본 문서 가운데 제안일(법률안)·공포일(법령)이 오늘에서 30일 안인 것만 만든다(처음 수집의 지난 문서는 저장만 하고 알리지 않는다). `stage` 는 저장된 단계가 바뀐 법률안에 만든다. 수집 범위는 국회 법률안이 현재 대수(`ASSEMBLY_AGE`, 기본 22)의 법률안 전부, 법제처가 최근 30일에 공포된 판과 오늘부터 60일 안에 시행되는 시행예정 판이다.
> 사유 문구(`error`)는 통합 관리 화면에 그대로 보이므로 정해 둔 문구와 상태·결과 코드만 싣는다 — 인증값, 요청 주소, 상대 서버가 준 원문은 서버 로그에만 남는다.
> 예약 실행은 이 API 가 아니다. 서버 cron 이 `scripts/oracle/regulatory-sync.sh`(→ 컨테이너 안 `node dist/regulatory/regulatory.cli.js [--source assembly_bill|moleg_law]`, `trigger: 'schedule'`)를 부른다. 원천마다 `[regulatory-sync] 국가법령정보센터(moleg_law): 성공 — 받은 행 N · 새 문서 N · 바뀐 문서 N · 변경 기록 N (run <id>)` 한 줄, 끝에 `[regulatory-sync] 회사별 맞추기 — 변경 기록 N건 · 회사 N곳 · 검토 항목 N건 · 알림 N건` 한 줄을 찍는다. 받지 못한 원천이 있거나, 회사별 맞추기가 실패했거나(일부 회사 포함), 다른 수집이 진행 중이면 종료 코드 1 이다. 인증키가 없는 원천은 '설정 필요'로 찍고 실패로 세지 않는다. 까닭은 법령 동기화와 같다 — global_admin 토큰은 15분이면 만료돼 cron 이 쥘 수 없다. 운영 절차는 [16_Runbook](../16_Runbook_배포롤백/Runbook_배포롤백.md).
> `run`·`match` 는 일이 끝나야 답한다. 국회 법률안은 한 대수에 2만 건 넘게 쌓이므로(21대 25,858건) 처음 받을 때 오래 걸릴 수 있어, 웹 nginx 가 이 두 경로만 660초까지 기다린다(`apps/web/nginx.conf` — 다른 `/api/` 경로는 120초). 화면도 10분까지 기다린다. 요청이 시간 초과로 끊겨도 서버는 끝까지 돌고 결과는 `runs` 에 남는다(그 사이 다시 누르면 409).

## dashboard (`/api/dashboard`) — 대시보드 지표, ⚠️ **테넌트별** ✅ 구현됨 (T-213, SRS LAW-29·LAW-19 수정)

| Method | Path | 인증 | 설명 |
|---|---|---|---|
| GET | overview | admin·editor | **지표 카드 넷과 법령 개정 구역의 숫자**를 한 스냅숏(`readSnapshot` — 규정 본문과 같은 읽기 전용 REPEATABLE READ·문장 제한, 시작 대기나 제한을 넘기면 503 '현황 숫자를 읽는 데 너무 오래 걸려 멈췄습니다 — 잠시 뒤 다시 시도하세요.' — 읽기만 하니 다시 시도하면 된다)으로 돌려준다. `policies {active, inactive, articlesInForce}` — 활성·비활성 규정 수, 활성 규정의 오늘 시행 중인 조 수(같은 장에서 조 번호·가지 번호가 같은 행 — 머리·항·호 — 을 한 조로 묶고, 그 가운데 하나라도 오늘 시행 중인 판이 있으면 1. 현재 판 고르기는 `currentVersionsSql`, 폐지일이 오늘 이하면 빼고, 초안만·시행 예정만 있는 조는 세지 않는다). `links {confirmedLinks, suggestedLinks, linkedLaws, oldestCheckedAt, failedLaws, uncheckedLaws}` — 회사 경계(`ourLinks`)의 확정·추천 연결 수, 확정 연결이 닿는 법령 수, 그 법령들의 마지막 확인(성공 — 법령별 `lastCheckedAt`) 가운데 가장 오래된 시각(ISO, 성공한 확인이 없으면 null), 마지막 확인이 실패한 법령 수와 실패 없이 확인 기록도 없는 법령 수(한 법령을 둘에 세지 않는다). `candidates {draft, review}` — 개정 검토 기본 목록과 같은 조건(`candidateListWhere`)의 작성·검토 수(합 = 메뉴 배지). `scheduled {amend, repeal}` — 제·개정 예고(`GET /policies/scheduled-changes`)와 같은 조건·같은 단위(조문 행, 규정·날짜 묶음마다)를 상한 없이 더한 수. `recentLawChanges[]` — 우리 확정 연결이 닿는 변경과 우리 후보(상태 무관)의 변경을 법령·법령 시행일로 묶은 줄 다섯(법령 시행일이 없는 변경은 공포일로, 공포일도 없으면 감지한 날로 가른다): `{key, lawId, lawName(약칭 우선), lawFullName, promulgatedDate, effectiveDate, detectedDate, articles, pending, approved, rejected}` — 공포일이 늦은 순(없으면 감지한 날 `detectedDate` — 한국 날짜, 같으면 늦게 감지한 것), 우리 조문 = 확정 연결로 닿는 조문 ∪ 그 줄의 후보 조문. 줄은 DB 가 (법령, 법령 시행일, 공포일)로 묶은 값으로 고르고(확정 연결로 닿는 변경과 우리 후보의 변경을 따로 묶어 합친다 — 인덱스를 타게) 고른 줄의 변경·후보만 읽는다(변경 이력 전체를 받지 않는다) |

> **viewer 에게는 열지 않는다(403).** 개정 후보·법령 연결 숫자는 확정 전 내부 정보다(개정 후보·법령 연결 API 와 같은 역할 범위). 숫자에 AI 의견·위험 등급을 섞지 않는다(LAW-23). 화면은 조회 키를 `['amendments','dashboard']` 로 둬 연결·후보 동작 뒤 배너·배지와 함께 다시 읽는다.

## health (`/api/health`)
| Method | Path | 인증 | 설명 |
|---|---|---|---|
| GET | (root) | Public | 헬스체크 (docker-compose healthcheck가 호출) |

---

# 부록 A. 요청 DTO 스키마

각 모듈 `*.dto.ts`의 `class-validator` 제약을 그대로 옮긴 것이다. `?`는 optional(`@IsOptional`), 별도 표기 없으면 필수. 전역 `ValidationPipe`(whitelist·forbidNonWhitelisted)로 **DTO에 없는 필드는 400으로 거부**된다.

## auth
**LoginDto** — `email`(이메일, 자동 trim+소문자), `password`(문자열, 최소 6자), `tenantSlug?`(문자열, trim+소문자)
**RegisterDto** — `tenantName`, `tenantSlug`, `email`(이메일), `password`(최소 6자), `name`
**RefreshTokenDto** — `refreshToken`(문자열, 빈 값 불가)

## users
**CreateUserDto** — `email`(이메일), `password`(최소 6자), `name`, `role`(admin|editor|viewer)
**UpdateMyProfileDto** — `name`(문자열, trim, 1~100자)
**ChangePasswordDto** — `currentPassword`(비어 있지 않은 문자열), `newPassword`(문자열 — 길이·바이트·"현재와 같음" 검사는 서비스의 `passwordProblem` 이 한국어 문구로 400)
**ResetPasswordDto** — `newPassword`

## law-changes
**LawChangeListQueryDto** — `lawId?`, `affected?`(`true`/`1` 만 참 — 쿼리 문자열 `"false"` 를 참으로 바꾸는 암묵 변환을 피한다), `limit?`(1~100, 기본 50)
**LawImpactQueryDto** — `asOf?`(YYYY-MM-DD, 실제로 있는 날짜)
**GenerateAmendmentsDto**(amendments.generate) — `changeEventId`(uuid), `asOf?`(YYYY-MM-DD, 실제로 있는 날짜 — 이날 시행 중인 본문이 제1 조문, 생략하면 법령 시행일과 오늘 중 늦은 날)
**AmendmentListQueryDto**(amendments 목록) — `state?`(open·draft·review·approved·rejected·all, 기본 open), `policyId?`(uuid), `policyActive?`(active·inactive), `changeEventId?`(uuid), `page?`(≥1), `limit?`(1~100, 기본 30)
**EditAmendmentDto**(amendments 손질) — `candidateContent`(1~20000자), `note`(수정 사유, ≤500, 공백만이면 400), `expectedRevision`(≥1), `expectedLockVersion`(≥0)
**ApproveAmendmentDto**(amendments 승인) — `effectiveDate`(YYYY-MM-DD, 필수·기본값 없음), `changeNote`(≤500, 필수), `earlyReason?`(≤500 — 법령 시행일보다 이른 시행이면 필수), `expectedRevision`, `expectedLockVersion`
**RejectAmendmentDto**(amendments 반려) — `reason`(≤1000, 필수), `expectedRevision`, `expectedLockVersion`
**RegenerateAmendmentDto**(amendments 다시 만들기) — `asOf?`(YYYY-MM-DD)
**RequestReviewDto**(amendments 검토 요청) — `expectedRevision`, `expectedLockVersion`, `reason?`(≤500 — 본문이 기준 본문과 같으면 필수)
**UpdateUserDto** — `name?`(trim, 1~100자), `email?`(이메일, 자동 trim+소문자), `role?`(admin|editor|viewer). 하나도 보내지 않으면 400. `null` 도 400 — `@IsOptional` 은 `null` 을 "없음"으로 통과시켜 필수 컬럼에 `null` 이 흘러가므로 `@ValidateIf(!== undefined)` 를 썼다

## law-links
**CreateLawLinkDto**(그대로) — `lawArticleId`(uuid), `articleId`(uuid), `relationType`(delegation|application|citation|obligation|reference), `scope?`(≤500), `evidenceText?`(≤2000). `evidenceVersionId` 를 보내면 400(서버가 고른다, T-177)
**UpdateLawLinkDto**(그대로) — `relationType?`, `scope?`(≤500), `evidenceText?`(≤2000), `confirmState?`(confirmed|rejected — `suggested` 로는 되돌릴 수 없다)
**SuggestLawLinksDto**(그대로, 조문 하나 찾기) — `articleId`(uuid)
**SuggestPolicyDto**(T-166, `POST suggest-policy`) — `policyId`(uuid — 아니면 400 `policyId 는 규정 id 여야 합니다.`)
**SuggestedLinksQueryDto**(T-166, `GET suggested` 쿼리) — `policyId`(uuid, 필수 — 메시지는 위와 같다)
**BulkConfirmDto**(T-166, `POST confirm-bulk/preview`·`POST confirm-bulk`) — `linkIds`(uuid 배열 1~200개). 배열이 아니면 `linkIds 는 연결 id 목록이어야 합니다.`, 비면 `확정할 연결을 하나 이상 고르세요.`, 200개를 넘으면 `한 번에 200건까지 확정할 수 있습니다.`, uuid 가 아닌 값이 있으면 `linkIds 에 연결 id 가 아닌 값이 있습니다.` — 모두 400. 같은 id 는 서버가 한 번만 센다

## policies
**CreatePolicyDto** — `code`, `title`, `description?`, `department?`(≤100), `category?`(≤100), `templateId?`
**UpdatePolicyDto** — `title?`, `description?`, `department?`(≤100), `category?`(≤100), `isActive?`(bool), `templateId?`(null로 해제 가능), `revisionDate?`(YYYY-MM-DD, null 가능), `effectiveDate?`(YYYY-MM-DD, null 가능), `revisionNotify?`(아래 PolicyRevisionNotifyDto)
**CreateChapterDto** — `number`(정수≥1), `title?`, `suppressHeader?`(bool)
> **보이는 장은 제목이 있어야 한다.** `suppressHeader`가 아닌데 제목이 비면 400. 숨김 장은 제목 없이 만들 수 있고 기본 이름(`본문`)이 채워진다. 생성·수정 모두 같은 규칙이다(T-84).
**CreateSectionDto** — `number`(정수≥1), `title`(≤300)
**UpdateSectionDto** — `number?`(≥1), `title?`(≤300)
**UpdateChapterDto** — `number?`(≥1), `title?`, `suppressHeader?` — 생성과 같은 규칙. 보이는 장의 제목을 빈 값으로 바꾸면 400
**CreateArticleDto** — `number`(정수≥1), `sectionId?`(소속 절, 미지정 시 장 직속), `title?`(항·목만 추가 시 생략), `clauseNumber?`(≥1), `itemNumber?`(≥1), `hasPrecedent?`/`hasRelatedLaw?`/`hasRelatedRule?`(bool), `relatedPrecedentNote?`/`relatedLawNote?`/`relatedRuleNote?`(≤8000), `content?`
**UpdateArticleDto** — `number?`(≥1), `sectionId?`(절 이동. `null`이면 절에서 분리), `title?`, `clauseNumber?`(null로 비우기), `itemNumber?`(null로 비우기), has* 플래그, related*Note(≤8000)
**CreatePolicyAppendixDto** — `kind`(supplementary=부칙|annex=별표|form=서식), `title`(≤500), `body`(≤500000), `sortOrder?`(≥0)
**UpdatePolicyAppendixDto** — 위 필드 전부 optional
**ImportPolicyDocumentDto**(T-135) — `code`(1~80), `title`(1~500), `description?`(≤4000), `department?`·`category?`(≤100), `effectiveDate?`(관리자 필수), `chapters`(1~1000)[`number`(≥1), `title?`(≤300), `suppressHeader?`, `articles`(≤20000)[`number`(≥1), `branchNumber?`·`clauseNumber?`·`itemNumber?`(≥1), `title?`(≤500), `content?`(≤200000)]], `log?`{`sourceName?`(≤100), `parseProfile?`(mixed|korean|english), `articleCount?`(원문에서 나눈 조 수 — 항·목으로 펼치기 전), `cleanupOptions?`(JSON)}
**CreatePolicyImportLogDto** — `policyId?`, `sourceName?`, `parseProfile?`(mixed|korean|english), `chapterCount?`(≥0), `articleCount?`(≥0), `cleanupOptions?`(JSON), `status?`, `message?`
**CreateRevisionReasonDto** — `kind?`(enactment=제정|amendment=일부개정|full_amendment=전부개정|repeal=폐지, 기본 amendment), `label`(≤200, 예 "제3차 일부개정"), `reason`(≤100000), `summary?`(≤100000), `promulgatedDate?`(YYYY-MM-DD), `effectiveDate?`(YYYY-MM-DD)
**UpdateRevisionReasonDto** — 위 필드 전부 optional
**ExportPolicyPdfDto** — `html`(전문 보기 렌더 결과, ≤4MB — 서버에서 sanitize 후 변환), `title?`(≤300), `metaLine?`(≤500), `footerText?`(≤500), `pageNumbers?`(기본 true)

### 신구조문대비표(compare) 응답 규칙
- 두 시점의 as-of 스냅샷을 **`articleId` 기준**으로 짝짓는다. 조 번호는 개정으로 바뀔 수 있어 번호로 맞추면 엉뚱한 조문끼리 비교된다.
- `kind`: `added`(신설) / `removed`(삭제) / `changed`(개정) / `same`(변동없음). 본문이 같아도 **제목이 바뀌면 `changed`** — 조 머리 행은 겉 괄호 한 겹을 벗긴 제목끼리 견준다(`(목적)`·`목적`은 같다, POLICY-10 표시 규칙 · T-229).
- 비교 전 공백·줄바꿈을 정규화하므로 서식 차이만으로는 개정이 되지 않는다(표시는 원문 그대로).
- `diff`는 `changed`일 때만 채우며 낱말 단위(`diffWords`) `{value, added?, removed?}` 배열이다.
- 표기 위치(`number`/`clauseNumber`/`itemNumber`)는 신조문 기준, 삭제된 조문만 구조문 기준.
- `movedFrom`(`number`·`branchNumber`·`clauseNumber`·`itemNumber`): 구조문 날짜의 위치가 표기 위치와 다른 행(재파싱 묶음 등으로 조 번호가 바뀐 조문)에만 준다 — 화면이 구조문 칸에 그때의 위치를 적는다. 신설·삭제 행과 자리가 그대로인 행에는 없다. 번호만 바뀌고 본문·제목이 같으면 여전히 `same` 이다(T-229).
- 그 시점에 폐지돼 있던 조문은 그 시점 스냅샷에서 빠지므로 `removed` 로 나온다(T-126).
- `from > to`면 400.

### 시점 조회(as-of) 응답 규칙
- 조문별로 **시행일 ≤ 기준일인 `published`/`archived` 버전 중 가장 나중** 것을 고른다.
- 기준일에 아직 시행되지 않은 조문은 응답에서 **제외**한다(그날 존재하지 않던 조문).
- 고른 버전의 폐지 시행일(`repealedOn`)이 기준일 이하면 그 조문도 **제외**한다 — 옛 버전으로 되살리지 않는다. 대신 `asOf.repealedArticles[]`(`id`·번호·`title`·`repealedOn`)로 따로 알린다(T-126). 폐지 뒤 다시 시행한 버전은 시행일이 폐지일 이후라 그 날부터 나온다.
- 응답은 `GET :id`와 같은 형태 + `asOf: { date, omittedArticles, repealedArticles, hasEffectiveDates }`. 전문 보기·인쇄·PDF가 그대로 재사용한다.
- **한 발행 이력 상태로 읽는다**(T-180, PAT-22): `GET :id`·`:id/as-of`·`:id/compare`·`:id/compare-with`·`:id/three-way` 는 요청마다 읽기 전용 REPEATABLE READ 트랜잭션 하나로 읽는다 — 장·절·조문 행과 판, 판 고르기와 다시 읽기, 대비표의 두 기준일, 규정 간 비교·3단비교의 여러 규정이 모두 첫 조회의 스냅숏. 그래서 조회 중 커밋된 발행·폐지·시행일 보정·재파싱 반영이 한 응답에 반쯤 섞이지 않는다. 연결을 10초 안에 못 얻으면 503("요청이 몰려 처리를 시작하지 못했습니다"), 읽기가 10초를 넘으면 503("규정 본문을 읽는 데 너무 오래 걸려 멈췄습니다") — 둘 다 읽기만 했으니 잠시 뒤 다시 시도하면 된다. 날짜 형식 오류(400)는 트랜잭션을 열기 전에 낸다. 응답의 조회 기준은 날짜(`asOf.date`·`from`·`to`·`current.date`·`date`)뿐이고, 같은 날짜로 나중에 같은 결과가 재현된다는 보장은 아니다. 시점 조회 날짜 목록(`:id/effective-dates`)은 탐색 보조라 이 보장 밖이다(잠깐 어긋날 수 있다)

## versions
**CreateVersionDto** — `content`(문자열), `changeNote?`
**UpdateVersionDto** — `content?`, `changeNote?`
**ApproveVersionDto** — `changeNote`(필수, 최소 1자 — "개정 사유를 입력하세요"), `effectiveDate?`(YYYY-MM-DD, 생략 시 승인일(한국 날짜, T-126) — **시점 조회의 기준**. 폐지한 조문이면 폐지일 이후만)

## comments
**CreateArticleCommentDto** — `content`(1~2000자)
**UpdateArticleCommentDto** — `isResolved?`(bool)

## variables
**CreateVariableDto** — `key`(1~120, 예 `DEPT_IN_CHARGE`), `label`(1~200), `description?`(≤2000), `value?`(첫 값, ≤2000), `validFrom?`(YYYY-MM-DD, 비우면 처음부터)
**UpdateVariableDto** — `label?`(1~200), `description?`(≤2000)
**UpsertValueDto** — `value?`, `validFrom?`·`validTo?`(YYYY-MM-DD, 빈 값·null 은 처음부터·끝 없음), `note?`(≤500), `confirmPeriod?`(bool)
**CreateBindingDto** — `variableId`, `start`(≥0), `end`(≥1), `text`(1~500, 화면이 본 그 구간의 문구)

## templates
**CreateTemplateDto** — `name`(≤120), `description?`(≤500), `isDefault?`(기본 false), `isActive?`(기본 true), `layoutJson`(객체, `rawHtml` 문자열 포함 가능), `cssText?`(기본 "")
**UpdateTemplateDto** — 위 필드 전부 optional
**CloneTemplateDto** — `name?`(≤120, 미입력 시 "(복제)" 접미사)

## notifications
**PolicyRevisionNotifyDto**(policies.update에서 사용) — `enabled?`(bool), `userIds?`(문자열 배열, 유니크), `groupIds?`(문자열 배열, 유니크)
**CreateNotificationGroupDto** — `name`(≤80, 예 "정보보안팀"), `userIds?`(문자열 배열)
**UpdateNotificationGroupDto** — `name?`(≤80), `userIds?`

## ask
**AskDto**(T-130) — `question`(앞뒤 공백 제거 후 2~500자), `policyIds`?(uuid v4 배열, 최대 100개·겹치지 않게 — T-219), `parentId`?(uuid v4 — T-220)
**AskSettingsDto**(T-130) — `enabled`(bool), `noticeVersion`?(정수 ≥1 — 켤 때 필수, T-146)
**AskHistoryQueryDto**(T-218) — `cursor`?(uuid v4 — 앞 쪽의 `nextCursor`), `limit`?(1~50, 기본 30)

## regulation-parse
**UpdateRegulationParseTreeDto** — `roots`(배열)
**CommitRegulationParseDto** — `code`(1~80), `title`(1~500), `description?`(≤4000)
**CompareReparseDto**(T-110) — `policyId`(uuid)
**ApproveReparseDto**(T-110 ②) — `effectiveDate`(YYYY-MM-DD), `changeNote`(1~500)
**RejectReparseDto**(T-110 ②) — `reason`(1~1000) · **ResolveMissingDto** — `decision`(keep|repeal)
**ReparseDecisionsDto**(T-110) — `items`(≤5000)[`id`(uuid), `decision?`(accept|amend|new|hold|pick|link|keep|repeal, 비우면 미결), `targetArticleId?`(uuid)]
(upload는 multipart 파일 업로드)

## billing
**CheckoutDto** — `targetPlan`(pro|enterprise)
**BillingWebhookDto** — `type`(예 `payment.succeeded`), `data?`{ `tenantSlug`(필수), `targetPlan`(starter|pro|enterprise — 반영은 pro·enterprise 만), `paymentId?`, `orderId?`, `amount?`(숫자) }. T-125 전에는 `data` 에 검증 데코레이터가 없어 전역 검증이 `data` 를 거부했다

## platform-admin
**CreateTenantDto** — `name`(1~100, trim), `slug`(trim+소문자, `^[a-z0-9][a-z0-9-]{1,39}$`), `plan?`(starter|pro|enterprise, 기본 starter), `masterEmail`(이메일, trim+소문자), `masterName`(1~100). 비밀번호 필드는 없다(보내면 400)
**UpdateTenantPlanDto** — `plan`(starter|pro|enterprise), `billingStatus`(active|trial|past_due|canceled), `planExpiresAt?`(ISO-8601, 미입력 시 해제)
**UpdateTenantUserRoleDto** — `role`(admin|editor|viewer)
**UpdatePlatformRoleDto** — `platformRole`(none|global_admin)
**TenantListQueryDto** — `q?`(회사명/slug 검색)
**UpdatePlatformBrandingDto** — `legalName?`(≤200), `registrationNo?`(null 가능), `productLabel?`(≤160), `logoDataUrl?`(data URL 또는 null), `lockupImageSrc?`(≤512)
**RunRegulatoryIngestDto**(T-241, `POST regulatory/run`) — `source?`(assembly_bill|moleg_law — 없거나 null 이면 모든 원천). 본문이 JSON 객체가 아니면(배열·다른 형식) 컨트롤러가 400
**RegulatoryRunsQueryDto**(T-241, `GET regulatory/runs`) — `limit?`(정수 1~100, 기본 20 — 빈 값·소수·범위 밖은 400)
`POST regulatory/match`(T-242)는 본문을 받지 않는다

## regulatory
본문의 글자 칸(`state`·`memo`·`keyword`)은 받은 값 그대로 검증한다 — 전역 검증의 암묵 변환(`enableImplicitConversion`)은 배열·객체를 글자로 바꿔 `['연차']`·`{}` 가 '연차'·'[object Object]' 로 저장되게 한다. 쿼리의 빈 값(`?state=`)은 주지 않은 것으로 보고, 숫자 쿼리(`page`·`limit`·`days`)는 원문을 읽어 숫자가 아니면 400 이다.
**ItemListQueryDto**(T-242, `GET items`) — `state?`(open|reviewing|done|dismissed|active, 기본 active — 틀리면 `상태 거르기가 올바르지 않습니다.`), `page?`(1~100000, 기본 1 — 틀리면 `page 는 1~100000 의 정수여야 합니다.`), `limit?`(1~100, 기본 20 — 틀리면 `limit 는 1~100 의 정수여야 합니다.`)
**UpdateItemDto**(T-242, `PATCH items/:id`) — `state?`(open|reviewing|done|dismissed — 틀리면 `상태가 올바르지 않습니다.`), `memo?`(글자 또는 null, ≤2000 — 글자가 아니면 `메모는 글자여야 합니다.`, 넘으면 `메모는 2,000자까지 쓸 수 있습니다.`, 널 문자·짝 없는 서러게이트가 있으면 `메모에 쓸 수 없는 글자가 들어 있습니다.`). 둘 다 없으면 서비스가 400
**AddItemDto**(T-242, `POST items`) — `documentId`(uuid — 아니면 `documentId 는 입법 동향 문서 id 여야 합니다.`)
**DocumentListQueryDto**(T-242, `GET documents`) — `type?`(bill|law), `q?`(≤100, 널 문자·짝 없는 서러게이트가 있으면 `검색어에 쓸 수 없는 글자가 들어 있습니다.`), `days?`(7|30|90, 기본 30), `preset?`(newBills|plenaryPassed|promulgated|upcoming — 주면 `type`·`days` 를 무시), `page?`·`limit?`(위와 같다)
**AddKeywordDto**(T-242, `POST keywords`) — `keyword`(글자, ≤200 — 글자가 아니면 `관심 키워드를 입력해 주세요.`). 길이 2~30·기호·보이지 않는 글자·쓸 수 없는 글자는 서비스가 맞추기와 같은 규칙으로 판정한다(본문 'regulatory' 절의 '관심 키워드')

## admin
**ImportPoliciesDto** — `policies[]`{ `code`, `title`, `description?`, `chapters[]?`{ `number`(≥1), `title?`, `suppressHeader?`(bool), `articles[]?`{ `number`(≥1), `title`, `content?`, `publish?`(true면 v1 즉시 published) } }, `articles[]?` }

- 장 제목은 **`suppressHeader: true`일 때만 생략**할 수 있다. 그냥 비워 두면 400이다(실수와 의도를 구분한다).
- **장 없는 규정**은 `policy.articles[]`(최상위)로 넣는다. 서버가 숨김 장 한 건으로 눕혀 담는다 — 없는 장 제목을 지어낼 필요가 없다(T-84, [ADR-0019](../10_ADR_의사결정기록/ADR.md)). `chapters`와 함께 쓰면 마지막 장 뒤에 붙는다.

---

# 부록 B. 공통 규약

## 응답 형식
- 성공 응답은 각 서비스가 반환하는 리소스 객체(JSON)를 그대로 직렬화한다. 표준 envelope(`{ data, meta }`) 래핑은 사용하지 않는다. 검색만 페이지네이션 메타를 포함한다.
- 인증은 `Authorization: Bearer <accessToken>` 헤더로 전달한다(쿠키 아님).

## 에러 형식 (NestJS 기본)
```json
{ "statusCode": 400, "message": ["..."], "error": "Bad Request" }
```
| 코드 | 발생 상황 |
|---|---|
| 400 Bad Request | DTO 검증 실패, whitelist 위반(정의 안 된 필드), 잘못된 값 |
| 401 Unauthorized | 토큰 없음/만료, 웹훅 시크릿 불일치 |
| 403 Forbidden | 역할(`@Roles`)·플랫폼역할(`@PlatformRoles`)·플랜(PlanGuard) 미충족 |
| 404 Not Found | 리소스 없음 또는 타 테넌트 리소스 접근(테넌트 필터로 조회 불가) |
| 429 Too Many Requests | 레이트리밋(100 req/min) 초과 |

## 참고
- 실행 중 `/api/docs`(Swagger)에서 위 스키마를 대화형으로 확인·시험할 수 있다.
- 플랜별 기능 제한(Starter/Pro/Enterprise)은 [03_SRS_요구사항명세](../03_SRS_요구사항명세/SRS_요구사항명세.md) 참고.
- UI가 연결되지 않은 API 전용 엔드포인트는 [13_기술부채대장](../13_기술부채대장/기술부채_대장.md)에서 추적.
- 본 부록은 소스의 DTO를 옮긴 것이다. 2026-07-21 스모크 테스트로 auth/policies/search/me/health/platform-branding 엔드포인트의 상태코드·응답 형태를 실측 확인했다([16_Runbook 9절](../16_Runbook_배포롤백/Runbook_배포롤백.md)). 나머지 엔드포인트의 응답 필드는 여전히 소스(`*.service.ts` 반환값) 기준이며 개별 실측은 미완료.
- 실측 참고: 공개 브랜딩 응답은 입력 DTO의 `logoDataUrl`이 아니라 `logoUrl` 필드로 반환된다(공개 컨트롤러가 형태를 변환). 요청 DTO와 응답 형태가 다를 수 있으니 응답은 실제 호출로 확인 권장.

---

# 부록 C. 출력 템플릿 토큰 계약

작성 근거: `apps/web/src/components/policy-template/templateTokens.ts` (단일 소스).
Pro 기본 빌더(`basicConfig`)와 Enterprise 자유 HTML(`rawHtml`)이 **같은 토큰 집합**을 참조한다. 템플릿에는 `{{경로}}` 형태로 쓴다.

| 토큰 | 종류 | 설명 |
|---|---|---|
| `{{tenant.name}}` | 텍스트 | 테넌트(고객사) 이름 |
| `{{policy.title}}` | 텍스트 | 규정 제목 |
| `{{policy.code}}` | 텍스트 | 규정 코드 |
| `{{today}}` | 텍스트 | 출력일 (ko-KR) |
| `{{revisionDate}}` | 텍스트 | 개정일. 미설정 시 빈 문자열 |
| `{{effectiveDate}}` | 텍스트 | 시행일. 미설정 시 빈 문자열 |
| `{{content}}` | HTML | 조·항·목 구조를 유지한 규정 전문. 본문 텍스트는 이스케이프됨 (렌더 시점 주입) |
| `{{logo}}` | HTML | 테넌트 브랜딩 로고 `<img>`. 로고 없으면 빈 문자열 (렌더 시점 주입) |

**규칙**
- 목록에 없는 토큰은 렌더 시 **빈 문자열로 제거**된다. 에디터가 미지원 토큰을 경고로 표시한다.
- `{{content}}`가 만드는 마크업의 시맨틱 클래스(`.tmpl-chapter`, `.tmpl-chapter-title`, `.tmpl-article-body` 등)를 CSS로 스타일링한다.
- 토큰을 추가할 때는 `templateTokens.ts`의 `TEMPLATE_TOKENS`와 `buildTemplateTokenData`를 함께 수정한다(한쪽만 고치면 목록과 실제 값이 어긋난다).
- 조문 단위 토큰(`{{article.number}}` 등)은 **지원하지 않는다**. 조문은 `{{content}}` 안에서 렌더된다.

**sanitize**: 템플릿 HTML/CSS는 저장 시 서버(`sanitize-html`)에서, 렌더 시 클라이언트(`DOMPurify`)에서 정화된다. 허용 태그·속성 목록은 서버 `templates.service.ts`와 클라이언트 `templateSanitize.ts`에 있고 **함께 유지보수해야 한다**. 스크립트·프레임·폼 계열 태그와 `on*` 이벤트 핸들러는 전부 제거된다.

---

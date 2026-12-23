# ERD + 테이블 명세서

작성일: 2026-07-21 (최종 갱신: 2026-12-21)
근거: `apps/api/prisma/schema.prisma` (실제 스키마 전문 반영)

> **2026-09-21**: **3절(법령 개정 연계)을 신설**했다(기존 "참고"는 4절로 밀렸다). 3절만 성격이 다르다 — 1·2절이 실제 스키마를 옮긴 것인 반면 **3절은 아직 스키마에 없는 설계안**이다. 근거는 특허 명세서이고 상세는 [18_법령개정연계_설계](../18_법령개정연계_설계/법령개정연계_설계안.md)에 있다. 마이그레이션을 내기 전까지 3절과 실제 DB는 다르다.

> 2026-12-20 (S15, 대표 요청 12/18~19): 3절에 법령 단위 언급 `law_mentions`(T-165)와 연결의 추천 출처·확정 방식 칸(T-166)을 더하고, 입법 동향 표 다섯(T-241·T-242)을 3.5 에, 이번 마이그레이션의 반영 순서와 반영 전 행 채우기를 3.6 에 적었다(12/21 검토 항목의 문서 id 색인을 더해 여섯). 2절 `UserNotification` 의 알림 종류도 고쳤다. 운영 DB 에는 아직 반영하지 않았다.
>
> 2026-12-21 (T-249, T-166 재검토): 찾기가 반영 전 추천의 `suggestDetail` 을 채우는 규칙과 배포 뒤 기존 조문을 한 번 훑는 명령을 3.3(`LawLink`·`LawMention`)과 3.6 에, 한꺼번에 확정이 지금 글로 다시 재는 두 조건을 `suggestDetail` 칸에 적었다. 스키마는 그대로다.

## 1. ERD (관계 개요)

```
Tenant 1───N User
Tenant 1───N Policy 1───N Chapter 1───N Section(선택) ┐
                          └────────────────────────── ├─N Article 1───N ArticleVersion 1───N VariableBinding N───1 Variable 1───N VariableValue
                                (Article.sectionId 는 nullable)
                                          Article 1───N ArticleComment N───1 User
                        Policy 1───N PolicyAppendix
                        Policy N───1 PolicyTemplate (nullable, SetNull)
Tenant 1───N PolicyTemplate
Tenant 1───N Variable
Tenant 1───N NotificationGroup 1───N NotificationGroupMember N───1 User
Tenant 1───N UserNotification N───1 User
Tenant 1───N AuditLog, PolicyImportLog
Tenant 1───N RegulationParseSession N───1 Policy (committedPolicy, nullable)
Tenant 1───1 BillingCustomer 1───N BillingSubscription 1───N BillingPayment
(PlatformBranding: 테넌트와 무관한 단일 행, SaaS 운영사 표기)
```

## 2. 테이블 명세

### Tenant (`tenants`)
| 필드 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| name | string | 회사명 |
| slug | string, unique | 로그인 시 조직 식별자 |
| plan | enum PlanTier | starter/pro/enterprise, 기본 starter |
| planExpiresAt | datetime? | |
| billingStatus | enum BillingStatus | active/trial/past_due/canceled |
| aiQaEnabled | bool, **기본 false**(T-146 — 마이그레이션 `20261014090000_ai_qa_consent` 가 기존 회사도 껐다) | 규정 질문(AI) 사용 여부(T-130). 질문할 때 관련 조문이 외부 AI(미국)로 간다 — 회사 관리자가 외부 전송 고지를 확인해야 켜진다. 실제 켜짐은 아래 판까지 맞을 때만 |
| aiQaNoticeVersion | int? | 관리자가 마지막으로 확인한 고지 판(T-146). 지금 판(`AI_QA_NOTICE_VERSION`)과 다르면 다시 확인할 때까지 꺼진 것으로 본다 |
| aiQaConsentedAt | timestamp? | 마지막으로 확인하고 켠 시각(T-146) |
| aiQaConsentedBy | text? | 확인한 관리자의 user id(T-146). FK 는 두지 않는다 — 증빙은 감사 로그(`ai_qa.settings_change`, 이름·이메일 스냅샷)가 맡는다 |
| createdAt/updatedAt | datetime | |

### User (`users`)
| 필드 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| tenantId | uuid FK → Tenant (cascade) | |
| email | string | `@@unique([tenantId, email])` |
| passwordHash | string? | 예전 구글 로그인 계정은 null — 로그인은 401 `PASSWORD_NOT_SET`, 관리자 재설정으로 들어온다(T-136) |
| name | string | |
| role | enum Role | admin/editor/viewer, 기본 viewer |
| platformRole | enum PlatformRole | none/global_admin |
| oauthProvider / oauthSub | string? | `@@unique([oauthProvider, oauthSub])`. 예전 구글 로그인 연결 기록 — T-136 이후 쓰지 않는다(열은 남김) |
| refreshToken | string? | T-137 전 방식(사용자당 하나). 배포 전에 받은 토큰을 세션으로 한 번 옮기는 데만 쓰고 옮기면 비운다 |

### Policy (`policies`)
| 필드 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| tenantId | uuid FK | |
| code | string | `@@unique([tenantId, code])` |
| title / description | string | |
| isActive | boolean | 기본 true |
| metadata | json? | 부서·분류 등 |
| revisionDate / effectiveDate | date? | 개정일/시행일 |
| templateId | uuid FK? → PolicyTemplate (SetNull) | |

### Chapter (`chapters`)
| 필드 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| policyId | uuid FK → Policy (cascade) | 색인 `[policyId]`(T-141) — 규정 하나의 장·조문을 읽는 조회가 이 열로 찾는다 |
| number | int | 장 번호 |
| title | string | |
| suppressHeader | boolean | 장 제목 미표시 (목차·인쇄) |

### Section (`sections`) — 절(節), 선택 계층
법령은 `편 > 장 > 절 > 조 > 항 > 목` 구조를 갖지만, 사내 규정은 이를 반드시 따르지 않는다. 따라서 절은 **선택 계층**이며 조가 절에 속하지 않아도 된다.

| 필드 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| chapterId | uuid FK → Chapter (cascade) | 절은 항상 장에 속한다 |
| number | int | 절 번호 (제N절) |
| title | string | 절 제목 |
| createdAt/updatedAt | datetime | |

인덱스: `[chapterId, number]`.

### Article (`articles`) — 조·항·목 통합 테이블
| 필드 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| chapterId | uuid FK → Chapter (cascade) | 색인 `[chapterId]`(T-141) — 장의 조문 찾기·장 지우기 |
| sectionId | uuid FK? → Section (SetNull) | **nullable**. 절에 속하지 않는 조는 null |
| number | int | 조 번호 |
| branchNumber | int? | 조의 **가지 번호**. "제3조의2"면 `number=3, branchNumber=2`. 가지 조문이 아니면 null. 조 하나 = (`number`, `branchNumber`) — 정렬은 조 → 가지 → 항 → 목 (T-118, 마이그레이션 `20261007200000_article_branch_number`) |
| clauseNumber | int? | 항 번호 (null이면 조 루트/조 본문) |
| itemNumber | int? | 목 번호 (null이면 조 또는 항) |
| title | string | 조/항/목 제목 |
| hasPrecedent / hasRelatedLaw / hasRelatedRule | boolean | 판례·법령·규칙 참조 플래그 |
| relatedPrecedentNote / relatedLawNote / relatedRuleNote | text? | 근거 메모 |

행 유형 판별 규칙: `clauseNumber == null && itemNumber == null` → 조 루트, `clauseNumber` 있고 `itemNumber` null → 항, `itemNumber` 있음 → 목.

계층 필수 여부: **조(Article)만 필수**이고 장·절은 선택이다. 장이 없는 규정은 `suppressHeader: true`인 장 1건을 만들어 조를 담되 화면·인쇄에서 장 제목을 표시하지 않는다(`Article.chapterId`는 DB상 필수로 유지 — 자세한 이유는 [ADR-0011](../10_ADR_의사결정기록/ADR.md) 참고).

### ArticleVersion (`article_versions`)
| 필드 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| articleId | uuid FK → Article (cascade) | |
| versionNum | int | |
| content | string | 조문 본문 |
| status | enum VersionStatus | draft/review/published/archived — archived 는 "새 버전에 밀려 내려감(대체)"과 "폐지" 둘 다다. 가르는 것은 `repealedOn`(T-126) |
| changeNote | string? | 조문 단위 개정 사유. 시행 승인 시 필수 |
| reviewNote | string? | **반려 사유**(T-10). 되돌린 초안 카드에 그대로 보인다. 다시 검토 요청하면 지운다 — 남겨 두면 재제출 뒤에도 반려 상태처럼 보인다 |
| effectiveDate | date? | **이 버전이 시행된 날. 시점 조회(as-of)의 기준.** 승인 시 확정(미지정이면 승인일) |
| approvedBy / approvedAt | string?/datetime? | |
| createdBy | string? | |
| publishedAt | datetime? | **발행일** — 시스템에서 시행본으로 발행한 시각(T-108). 시행일·법령 시행일과 다르고 시점 조회의 기준이 아니다. 개정 후보 승인·일반 승인·한꺼번에 시행·가져오기 확정·JSON 일괄 등록·재파싱 묶음 승인이 남긴다. 그 전 발행 이력은 T-111 이 승인 시각으로 채웠다(아래 표시). 승인 시각도 없는 발행 이력은 비어 있다 — 화면은 "발행 기록 없음" |
| publishedAtFromApproval | boolean (기본 false) | 발행일을 그때 기록하지 않고 T-111 이 승인 시각(`approvedAt`)에서 옮겨 적었다 — 화면에 "승인 기록으로 보정". 두 시각이 같다는 것만으로는 그때 기록한 것과 가를 수 없어 따로 둔다(마이그레이션 `20261010010000_published_at_backfill`) |
| changeEventId | uuid FK? → LawChangeEvent (SetNull) | 이 버전을 낳은 법령 변경 — 개정 후보 승인으로 발행됐을 때만(T-108) |
| sourceCandidateId | uuid FK? unique → AmendmentCandidate (SetNull) | 이 버전을 낳은 개정 후보(T-108). 후보 쪽에는 따로 두지 않고 이 관계로 찾는다. 시행 예정 철회는 이 연결과 `changeEventId` 를 뗀다(T-178 — 지운 값은 철회 감사 `before` 에). 그래서 발행되지 않은 버전(초안·검토 중)은 후보를 쥐지 않는다 — T-178 마이그레이션이 그 전 철회가 남긴 초안의 연결을 떼고 버전마다 감사(`version.source_detach`, cause `migration`)를 남겼다 |
| repealedOn | date? | **폐지 시행일**(T-126) — "게시본 폐지"로 내린 버전만 있다(폐지한 날, 한국 날짜). 이 날부터 조문은 시행 중이 아니다: 시점 조회가 이 버전을 고르면 옛 버전으로 되돌아가지 않고 "폐지"로 본다(규정 시점 조회·신구 대비·법령 영향 분석·개정 후보 공통). 새 버전에 밀려 내려간 버전은 비어 있다. 마이그레이션 `20261009120000_article_repeal` 이 기존 폐지를 감사 기록(`version.archive`, 같은 회사) 시각의 한국 날짜로 채웠다 — 감사가 없는 archived 는 비워 둠 |
| structure | json? | **버전별 계층**(T-110 ②, 특허 도 5·13) — 발행 이력이면 그 버전이 시행된 동안의 **얼린 계층**(장 id·번호·제목, 절, 조·가지·항·목, 조 제목 — 계층이 실제로 바뀌는 승인 때 그 조문의 얼리지 않은 발행 이력 모두에 넣는다), 초안·검토 중이면 재파싱의 **제안 계층**(승인 때 조문 행으로 옮기고 비운다). 시행본은 늘 비어 있다(지금 계층 = 조문 행). 옛 기록은 비어 있어 지금 계층을 따른다 |
| reparseItemId | uuid? (unique) | 이 버전을 만든 재파싱 검토 항목(T-110 ②) — 묶음으로만 검토 요청·승인·반려한다(단건 처리·한꺼번에 시행에서 빠진다) |

인덱스: `[articleId, effectiveDate]` — 시점 조회에서 조문별 "기준일 이전 시행분 중 가장 최근"을 찾는 경로. 유니크: `[articleId, versionNum]`(T-128, 마이그레이션 `20261010020000_article_version_unique` — 이미 번호가 겹친 조문은 지금 순서대로 1부터 다시 매긴 뒤 건다).

### ArticleComment (`article_comments`)
tenantId, articleId FK, userId FK, content, isResolved. 인덱스: `[tenantId, articleId]`.

### PolicyAppendix (`policy_appendices`)
policyId FK, kind(enum PolicyAppendixKind: supplementary/annex/form), title, body(text), sortOrder. 인덱스: `[policyId, kind]`, `[policyId, sortOrder]`.

### PolicyRevisionReason (`policy_revision_reasons`) — 제정·개정 이유(개정문)
| 필드 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| policyId | uuid FK → Policy (cascade) | |
| kind | enum PolicyRevisionKind | enactment=제정 / amendment=일부개정 / full_amendment=전부개정 / repeal=폐지 |
| label | string | 차수 라벨 (예: "제3차 일부개정") |
| reason | text | 개정 이유 본문 |
| summary | text? | 주요 변경사항 |
| promulgatedDate / effectiveDate | date? | 공포일 / 시행일 |
| createdBy | string? | |

인덱스: `[policyId, effectiveDate]`.
**조문 단위 사유는 `ArticleVersion.changeNote`가 담당**하고, 이 테이블은 문서 차수 단위를 담당한다. 규정 상세의 "제정·개정이유" 화면이 둘을 함께 보여준다.

### PolicyTemplate (`policy_templates`)
tenantId FK, name, description, isDefault, isActive, layoutJson(json), cssText. `@@unique([tenantId, name])`, 인덱스 `[tenantId, isDefault]`.

### Variable / VariableValue / VariableBinding (`variables` / `variable_values` / `variable_bindings`) — T-109
Variable: tenantId FK, key, label, description — `@@unique([tenantId, key])`. 값은 `VariableValue` 에 기간과 함께 여럿(옛 `defaultValue` 는 기간 미확정 값으로 옮기고 지웠다).

VariableValue: tenantId FK(필수 — 범위는 그 회사), variableId FK(cascade), value, **validFrom**(date?, 포함, null = 처음부터), **validTo**(date?, 미포함, null = 끝 없음), **periodConfirmed**(옛 기본값을 옮긴 값은 false — 기간을 정하기 전에는 고르지 않는다), note, createdBy. 인덱스 `[variableId, validFrom]`. 같은 변수에서 기간이 겹쳐도 저장은 받는다(DB 로 막을 수 없다) — 화면이 "검토 필요"로 보이고, 그 날짜에 맞는 값이 **정확히 하나**일 때만 쓴다(나중에 시작한 값이 이기지 않는다).

VariableBinding(옛 `VariableUsage` 대체): tenantId, variableId(cascade), articleId(cascade), **versionId**(기준 조문 버전, cascade), **start·end**(그 버전 본문의 UTF-16 구간 [start, end)), **text**(당시 문구 — 옛 표식이면 `{{KEY}}`), contextBefore·contextAfter(앞뒤 20자), **occurrence**(같은 문구 중 몇 번째), **origin**(manual 화면에서 골라 이음 / marker 검토 요청 때 표식을 값으로 / legacy 옛 사용 기록 / inherited 발행 때 앞 버전에서 옮김), **state**(active / needs_review 다시 이어야 함 / released 풀었음 — 이력으로 남김), reviewReason(span_changed·legacy_unmatched·position_unverified), **valueId**(그 구간에 든 값 — 직전 적용값, SetNull), **parentId**(앞 버전의 연결 — 계보, SetNull). 인덱스 `[versionId, state]`·`[variableId, state]`·`[articleId]`. 새 버전을 발행하면 옛 행은 그대로 두고 위치를 옮긴 새 행을 새 버전에 만든다.

### NotificationGroup / NotificationGroupMember (`notification_groups` / `notification_group_members`)
NotificationGroup: tenantId FK, name — `@@unique([tenantId, name])`.
NotificationGroupMember: 복합 PK `[groupId, userId]`, N:M 매핑 테이블.

### UserNotification (`user_notifications`)
tenantId FK, userId FK, kind(기본 "policy_revision", 법령 개정 후보 알림은 "law_amendment" — T-106), title, body(text), policyId/articleId/versionId(참조용, FK 아님), link?(규정이 아닌 화면으로 가는 이동 경로, 예 `/laws/:id?change=` — T-106), readAt. 인덱스: `[userId, readAt, createdAt]`, `[tenantId, createdAt]`.
(2026-12-20) kind 에 입법 동향 알림 `legislative_trend`(T-242, 이동 `/trends`)가 더해졌다. 확정 전 연결·법령 언급이 걸린 법령 개정의 '확인 필요' 알림(T-240)은 따로 kind 를 두지 않고 `law_amendment` 를 쓴다 — 제목 머리 `[법령 개정 · 확인 필요]`, 이동 `/laws/:lawId?change=:eventId`. 칸은 그대로다.

### AuditLog (`audit_logs`)
tenantId FK, userId FK?(SetNull), action, entityType, entityId, details(json), **correctsId?**(자기 참조 FK → 정정 대상 원 감사 기록, NO ACTION — T-178). 저장과 같은 트랜잭션에 쓰는 경로가 있다 — 가져오기 확정·새 규정·일괄 등록은 본문과 함께 확정·롤백된다(T-135). 가져오기 확정이 남긴 기록은 `details.sessionId`(원문 세션)로 묶인다.
**추가만 한다**(T-178, 특허 도 12): 앱에는 감사 기록 수정·삭제 경로가 없다(가드 시험 `tests/auditAppendOnly.test.ts`). 승인·반려 뒤의 정정은 원 기록을 두고, 원 기록을 가리키는 정정 기록(`details.reason`·`before`·`after`)을 상태 변경과 같은 트랜잭션에 쓴다 — 쓰는 곳은 `audit/audit-correction.ts` 하나이고 정정 짝(어떤 action 이 어떤 action 을 정정하는가)도 거기 표 하나다. 회사 행을 지우면 연쇄로 함께 지워지는 것, DB 수준 강제(트리거·권한)와 보관·파기는 D-19. 인덱스(T-178): `[tenantId, createdAt]`, `[tenantId, entityType, entityId, createdAt]`, `[tenantId, correctsId]`. 마이그레이션 `20261024090000_audit_corrections`.

### AuthSession (`auth_sessions`) — T-137 로그인 세션(기기마다 하나)
userId FK(cascade), tokenHash(지금 유효한 갱신 토큰의 sha256 — 원문은 저장하지 않는다, 갱신마다 바뀜), remember(자동 로그인), expiresAt(갱신마다 다시 늘어남 — 30일/12시간), lastUsedAt, userAgent(≤300), revokedAt(로그아웃·비밀번호 변경), createdAt. `@@index([userId])`. 끝난 세션은 그 사람이 다시 로그인할 때 지운다

### AiQaLog (`ai_qa_logs`) — T-130 규정 질문 기록
**보관 90일**(코드 상수 `AI_QA_LOG_RETENTION_DAYS` — 관리자가 동의한 고지에 실리므로 환경변수로 두지 않는다, T-146): 지난 행은 서버 cron 이 부르는 `ask-purge.cli` 가 모든 회사에서 지운다(질문 원문에 직원 개인정보가 섞일 수 있다). 90일보다 앞선 비용 이력도 함께 사라진다.
tenantId FK(cascade), userId FK?(SetNull), question(text), answerable(근거가 남아 답을 내보냈는가), answer(json? — 화면에 낸 답 블록, 답하지 않았으면 null), citedArticleIds(text[] — 근거로 보여 준 조문 행), contextRowCount(AI 에 본문을 준 행 수), aiCalled(한도에 세는가 — AI 를 부르기 전에 true 로 만들고, AI 를 부르지 않고 끝난 질문만 false 로 돌려준다), model?, inputTokens·outputTokens·cacheReadTokens(사용량·비용 집계), failure?(끝까지 가지 못한 사유 — AI 호출 실패·거절·끊긴 응답, 그래도 셈. 화면·API 로는 내보내지 않는다), reason?(답하지 못한 까닭 — `no_regulations`·`no_candidates`·`no_basis`·`refused`, T-218), citations?·lawCitations?·consulted?(json — 물은 때의 근거 조문 원문·법령 근거·살펴본 조문, 지난 질문 다시 보기가 그대로 보인다, T-218. 이 칸 전의 기록은 null 이라 답 본문만 보인다), scope(json, 기본 `[]` — 물을 때 고른 질문 범위 `[{ id, title, code }]`, 그때의 이름·코드 그대로. 비었으면 회사 전체. 지난 질문에 그대로 보인다, T-219), parentId?(text — 이어 물은 앞 질문의 기록 id, T-220. 기록은 행마다 파기되어 앞 질문이 먼저 지워질 수 있어 FK 를 두지 않는다). 인덱스: `[tenantId, createdAt]`, `[tenantId, userId, createdAt]`(직원별 월 한도, 내 지난 질문 목록). 마이그레이션 `20261009230000_ai_qa`, `20261010040000_ai_qa_failure`, `20261119100000_ai_qa_history`(T-218), `20261119110000_ai_qa_scope`(T-219), `20261119120000_ai_qa_parent`(T-220).

### PolicyImportLog (`policy_import_logs`)
tenantId FK, userId FK?, policyId FK?, sourceName, parseProfile, chapterCount, articleCount, cleanupOptions(json), status, message. 인덱스: `[tenantId, createdAt]`. 텍스트 가져오기(`POST /policies/import`)는 규정과 같은 트랜잭션에 남긴다(T-135) — 실패한 가져오기는 이력도 없다. `articleCount` 는 원문에서 나눈 조 수(항·목으로 펼치기 전).

### RegulationParseSession (`regulation_parse_sessions`)
tenantId FK, userId FK?, fileName, mimeType, status(기본 "pending"), extractedText(text), extractMeta(json), parseTree(json), errorMessage, committedPolicyId FK? → Policy(관계명 CommittedParsePolicy). 인덱스: `[tenantId, createdAt]`. 원문은 한 번만 쓴다 — 새 규정 확정(T-135)과 재파싱 반영(T-110)이 행을 잠근 뒤 `status=ready`·`committedPolicyId=null` 일 때만 `committed` 로 바꾼다.

### TenantBranding (`tenant_branding`)
테넌트당 1행(PK = `tenantId`). brandMark, logoDataUrl(data URL, 350KB 상한), logoWidth·logoHeight, updatedBy. Tenant 삭제 시 Cascade.
플랫폼(운영사) 브랜딩인 `PlatformBranding` 과 다르다 — 이쪽은 **고객사** 로고·배지다([ADR-0014](../10_ADR_의사결정기록/ADR.md), T-57).

### Favorite (`favorites`)
tenantId·userId·policyId FK, articleId FK(nullable — null 이면 규정 즐겨찾기, 값이 있으면 조문 즐겨찾기).
**Postgres 는 NULL 을 서로 다른 값으로 보므로 `@@unique` 만으로는 규정 즐겨찾기 중복을 막지 못한다** — 서비스에서 먼저 조회한다(T-80).

### PlatformBranding (`platform_branding`)
테넌트 무관 단일 행(SaaS 운영사 표기). id, legalName, registrationNo, productLabel(기본 "Policy Manager"), logoDataUrl, lockupImageSrc.

> **주의**: 아래 Billing 3개 테이블(`BillingCustomer`/`BillingSubscription`/`BillingPayment`)은 스키마에만 존재하며 현재 애플리케이션 코드에서 읽거나 쓰지 않는다. 결제 처리는 `tenant.plan` 갱신 + 감사 로그만 수행한다 ([03_SRS 14.1](../03_SRS_요구사항명세/SRS_요구사항명세.md) 참고).

### BillingCustomer (`billing_customers`)
tenantId FK, unique — 테넌트당 1행. provider(기본 "mock"), providerCustomerId.

### BillingSubscription (`billing_subscriptions`)
tenantId FK, billingCustomerId FK?(SetNull), provider, providerSubscriptionId, plan(PlanTier), status(SubscriptionStatus: active/trial/canceled/expired), startedAt, currentPeriodStart/End, canceledAt. 인덱스: `[tenantId, status]`, `[provider, providerSubscriptionId]`, `[currentPeriodEnd]`.

### BillingPayment (`billing_payments`)
tenantId FK, billingCustomerId FK?, subscriptionId FK?, provider, providerPaymentId, providerOrderId, amount(int), currency(기본 "KRW"), status(PaymentStatus: succeeded/failed/refunded), paidAt, refundAt, metadata(json). 인덱스: `[tenantId, createdAt]`, `[status, paidAt]`, `[provider, providerPaymentId]`.

## 3. 법령 개정 연계

특허 명세서를 근거로 한 설계다. 전체 맥락·처리 흐름·API 는
[18_법령개정연계_설계](../18_법령개정연계_설계/법령개정연계_설계안.md)를 본다.

| 테이블 | 상태 |
|---|---|
| `LawSource` / `Law` / `LawArticle` | ✅ **스키마에 있다** (T-100, 마이그레이션 `20260925090000_law_entities`) |
| `LawLink` | ✅ **스키마에 있다** (T-101, 마이그레이션 `20260925142102_law_links`) |
| `LawChangeEvent` | ✅ **스키마에 있다** (T-103, 마이그레이션 `20260930124231_law_change_events`) |
| `LawSyncRun` · `Law.lastCheckError` | ✅ **스키마에 있다** (T-104, 마이그레이션 `20261007100000_law_sync_runs`) |
| `AmendmentCandidate` · `LawChangeEvent.amendmentsProcessedAt` · `UserNotification.link` | ✅ **스키마에 있다** (T-106, 마이그레이션 `20261008120000_amendment_candidates`) |
| `AmendmentRevision` · `AmendmentStateChange` · `AmendmentCandidate.revision`·`lockVersion` | ✅ **스키마에 있다** (T-107, 마이그레이션 `20261008180000_amendment_review`) |
| `ArticleVersion.publishedAt`·`changeEventId`·`sourceCandidateId` · `AmendmentCandidate.baseFingerprint` | ✅ **스키마에 있다** (T-108, 마이그레이션 `20261009090000_amendment_approval`) |
| `VariableValue` · `VariableBinding`(옛 `VariableUsage` 대체) | ✅ **스키마에 있다** (T-109 ①, 마이그레이션 `20261009150000_variable_values_bindings`) |
| `AmendmentCandidate.plannedEffectiveDate`·`variableFingerprint` | ✅ **스키마에 있다** (T-109 ②, 마이그레이션 `20261009180000_amendment_variables`) |
| `ReparseReview` · `ReparseReviewItem` | ✅ **스키마에 있다** (T-110 ①, 마이그레이션 `20261009210000_reparse_reviews`) |
| `ArticleVersion.structure`·`reparseItemId` · `ReparseReview` 반영·승인 필드 · `ReparseReviewItem.outcome` | ✅ **스키마에 있다** (T-110 ②, 마이그레이션 `20261010000000_reparse_apply`) |
| `ArticleVersion.publishedAtFromApproval` · 옛 발행일 보정 | ✅ **스키마에 있다** (T-111, 마이그레이션 `20261010010000_published_at_backfill`) |
| `LawMention` | ✅ **스키마에 있다** (T-165, 마이그레이션 `20261219230000_law_mentions`) |
| `LawLink.suggestSource`·`suggestDetail`·`confirmMethod` | ✅ **스키마에 있다** (T-166, 마이그레이션 `20261219231000_law_link_suggest_source`) |
| `RegulatoryDocument` · `RegulatoryChangeEvent` · `RegulatoryIngestionRun` · `RegulatoryWatchKeyword` · `RegulatoryReviewItem` | ✅ **스키마에 있다** (T-241·T-242, 마이그레이션 `20261219232000_regulatory_trends`) — 3.5 |
| `RegulatoryDocument.plenaryDate` | ✅ **스키마에 있다** (T-241·T-242, 마이그레이션 `20261219233000_regulatory_plenary_date`) |
| `RegulatoryReviewItem.stageSeenAt` | ✅ **스키마에 있다** (T-242, 마이그레이션 `20261219234300_regulatory_item_stage_seen`) |
| `RegulatoryReviewItem` 의 `[documentId]` 색인 | ✅ **스키마에 있다** (T-242, 마이그레이션 `20261221020000_regulatory_item_document_index`) |

S15 의 마이그레이션 여섯(위 표의 마지막 여섯 줄)은 2026-12-21 기준 운영 DB 에 반영 전이다. 반영 순서와 반영 전 행을 채우는 규칙은 3.6.

### 3.1 관계 개요

```
LawSource 1───N Law 1───N LawArticle ───┬─N LawChangeEvent   (lawId 도 직접 가진다 — 조문 삭제 시 lawArticleId 는 SetNull)
                                        │
                                        └─N LawLink N───1 Article   (사내 조문)
                                             ▲ tenantId 필수

Law 1───N LawMention N───1 Article   (조 번호 없이 법령만 언급 — 연결이 아니라 개정 후보를 만들지 않는다, T-165)
          ▲ tenantId 필수

LawChangeEvent 1───N AmendmentCandidate N───1 Article
                                        └──1 ArticleVersion (baseVersionId = 제1 조문)
                                        ▲ tenantId 필수

Variable 1───N VariableValue      (값별 유효기간, 범위 = 그 회사)
Variable 1───N VariableBinding N───1 ArticleVersion   (본문 구간 연결, 발행 때 새 버전으로 옮김 — parentId 계보)

입법 동향 (3.5 — 법령 쪽 표와 FK 가 없다, ADR-0030)
RegulatoryIngestionRun 1───N RegulatoryChangeEvent N───1 RegulatoryDocument 1───N RegulatoryReviewItem N───1 Tenant
                       (runId SetNull)                  (공용 — tenantId 없음)        ▲ tenantId 필수, (회사, 문서)마다 하나
Tenant 1───N RegulatoryWatchKeyword
```

### 3.2 테넌트 경계 — **이 설계에서 가장 틀리기 쉬운 곳**

| 테이블 | `tenantId` | 이유 |
|---|:--:|---|
| `LawSource` / `Law` / `LawArticle` | ❌ | 법령은 모든 고객사에 같은 내용이다. 테넌트마다 복사하면 같은 법을 고객사 수만큼 폴링하게 된다 |
| `LawChangeEvent` | ❌ | 법이 바뀐 사실 자체는 공용. **누가 영향받는지는 `LawLink` 가 정한다** |
| `LawLink` | ✅ | 우리 회사의 어느 조문이 이 법에 걸리는지 — 회사 기밀 |
| `AmendmentCandidate` | ✅ | 우리 회사 규정의 개정 초안 |
| `LawMention` | ✅ | 우리 회사의 어느 조문이 조 번호 없이 이 법을 언급하는지 — 연결과 같이 회사 기밀 (T-165) |
| `RegulatoryDocument` / `RegulatoryChangeEvent` / `RegulatoryIngestionRun` | ❌ | 국회 법률안·공포 법령과 그 단계 변경, 수집 실행은 모든 고객사에 같다. 회사마다 두면 같은 목록을 고객사 수만큼 받는다(법령과 같은 원칙 — ADR-0020, ADR-0030) (T-241) |
| `RegulatoryWatchKeyword` / `RegulatoryReviewItem` | ✅ | 우리 회사의 관심 키워드, 우리 회사에 닿은 문서와 그 검토 상태·메모 (T-242) |

> ⚠️ `LawArticle` 에 `tenantId` 가 없으므로 **법령조항 id 로 시작하는 조회는 경계가 없다.**
> 반드시 `LawLink.tenantId` 에서 걸어야 한다. T-41 감사에서 찾은 2건이 전부 **"부모를 안 보고 자식만 확인한"** 경우였고, 여기서 같은 실수가 가능하다.

> (2026-12-20) `law_mentions` 와 입법 동향에도 법령·문서 쪽에서 출발해 회사를 찾는 시스템 조회가 있다. 확인 필요 알림(T-240)은 법령 id 로 언급한 회사의 id 만 뽑고, 언급 조문은 회사마다 그 회사 조건 — `tenantId` 와 조문의 실제 소속(chapter→policy→tenant)까지 — 으로 다시 읽는다(`ourMentions`). 입법 동향 맞추기(T-242)도 회사 경계를 넘어 규칙(연결·언급·관심 키워드)을 읽지만, 결과는 회사 id 로 나눠 그 회사의 검토 항목에만 쓰고 사용자 응답으로 돌려주지 않는다. 고객 화면이 공용 문서 목록을 읽을 때 붙는 `itemId` 는 `tenant_id` 조건으로 이 회사 항목만 잇는다.

### 3.3 신규 테이블

#### LawSource (`law_sources`) — 법령원 ✅ 구현됨
id, code(unique, 예 `law.go.kr`), name, baseUrl, isActive.
등록 시 `law.go.kr` 행을 upsert 로 보장한다(별도 시드 불필요).

#### Law (`laws`) — 법령, 테넌트 공용 ✅ 구현됨
| 필드 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| sourceId | uuid FK → LawSource | |
| externalId | string | 법제처 MST(법령일련번호) |
| lawName / lawNo | string / string? | 법령명 / 법령번호 |
| promulgatedDate | date? | 공포일 |
| effectiveDate | date? | **법령 시행일** (≠ 사내 규정 시행일) |
| versionKey | string? | 현재 수신본의 지문. 바뀌면 개정. 조항 지문을 **문서 순서대로** 이어 해시한다 |
| effectiveNotesVersion | int? | 조항의 조별 시행일 표기를 쓴 **읽기 규칙의 판**(T-144, 마이그레이션 `20261012010000_law_effective_notes`). null = 아직 읽지 않음(T-144 이전 등록). 등록·새 판 저장이 지금 판을 남기고, 주기 동기화는 이 값이 지금 규칙과 다를 때만 같은 판을 다시 읽어 표기를 맞춘다 |
| lastCheckedAt | datetime? | 마지막 확인 **시도** 시각. 실패해도 갱신한다 — 고장 난 법령 하나가 매번 맨 앞에 서지 않게 |
| lastCheckError | text? | 마지막 확인이 실패했으면 사유, 성공이면 null — **"개정 없음"과 "확인 못 함"을 가른다** (T-104). 고객 화면에 보이므로 고객용 문구만 둔다 — 원문은 동기화 실행 결과(`LawSyncRun.results`)와 서버 로그에(T-222) |

`@@unique([sourceId, externalId])`, 인덱스 `[lastCheckedAt]`(폴링 대상 선정).

#### LawArticle (`law_articles`) — 법령조항, 테넌트 공용 ✅ 구현됨
lawId FK, **nodeKey**, articleNo(조), clauseNo(항, null 허용), itemNo(호, null 허용),
label(사람이 읽는 표기), title?, content(text), versionKey, effectiveDate?, sortOrder,
deletedAt?(법령에서 사라진 시각 — T-124, 마이그레이션 `20261010030000_law_article_deleted_at`),
**effectiveNotes?**(Json — 조마다 다른 시행일 표기 `[{date, scope, scopeText, source, raw}]`, T-144 PAT-06, 마이그레이션 `20261012010000_law_effective_notes`. null = 아직 수집 안 함(T-144 이전 등록), `[]` = 읽었지만 표기 없음. 항·호 행도 상위 조의 것을 들고 있다. `effectiveDate` 는 계속 판 시행일이다).
`@@unique([lawId, nodeKey])`, 인덱스 `[lawId, sortOrder]`.

**사라진 조항은 지우지 않는다(T-124).** 동기화에서 응답에 없는 조항은 `deletedAt` 만 채운다 — 지우면 회사들이 걸어 둔
`LawLink` 가 cascade 로 함께 지워져 그 "삭제됨" 이벤트의 영향 분석·개정 후보에서 사내 조문을 찾을 수 없었다.
조항 목록·건수·새 연결·자동 추천에서는 빠지고, 같은 nodeKey 가 다시 나타나면 `null` 로 되살린다(같은 행이라 연결이 이어진다).

**청구항의 "법령조항 식별자"가 이 레코드의 `id`** 다.

##### 설계안과 달라진 점 — 식별자를 `nodeKey` 로 (T-100)

설계안은 `@@unique([lawId, articleNo, clauseNo, itemNo])` 였는데 두 가지가 깨진다.

1. **Postgres 는 UNIQUE 에서 NULL 을 서로 다른 값으로 본다.** 조 본문 행은
   `clauseNo`·`itemNo` 가 둘 다 NULL 이라 **중복이 전혀 막히지 않는다**(같은 조를 두 번
   넣어 확인). `Favorite` 에서 이미 같은 함정을 만났다 — 위 `favorites` 항목 참고.
2. **`articleNo Int` 로는 제3조와 제3조의2 를 구분할 수 없다.** 근로기준법 실제 데이터
   478개 조항 중 **92개가 가지번호**다. 설계 원안대로면 이 92건이 전부 충돌한다.

그래서 식별은 `nodeKey` 문자열 하나로 한다(`3의2/1/2` = 제3조의2 제1항 제2호,
`5//` = 제5조). 숫자 컬럼 3개는 조회·정렬용으로 남긴다.

`itemNo` 가 설계의 "목"이 아니라 **호**인 것도 같은 맥락이다. 법령은 조>항>호>목 4단인데
우리 모델은 3단이라, 남는 목(가./나.)은 행을 더 만들지 않고 부모 호 본문에 합친다
(`commit-rows.ts` 와 같은 판단). 목 본문이 부모 지문에 포함되므로 변경 감지는 걸린다.

#### LawLink (`law_links`) — 법령 관계 정보 ⚠️ 테넌트별
| 필드 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| tenantId | uuid FK → Tenant (cascade) | **누락 금지** |
| lawArticleId | uuid FK → LawArticle | |
| articleId | uuid FK → Article (cascade) | 사내 조문 |
| relationType | enum LawRelationType | delegation(위임)/application(준용)/citation(인용)/obligation(의무)/reference(참고) |
| scope | string? | 적용 범위 (예: "정규직에 한함") |
| evidenceText | text? | 관계의 근거 문구 |
| evidenceVersionId | uuid FK? → ArticleVersion (**SetNull**) | 근거 문구의 원천 판(T-177, 특허 도 3 S320) — **연결할 때(근거 문구를 고칠 때)** 근거 문구(공백 빼고 4자 이상, 코드 포인트로 셈)를 본문에 담고 있던 같은 조문의 판. 여러 판이 담으면 오늘 시행 판(오늘 폐지 상태면 없음), 없으면 판 번호가 가장 큰 판. 못 찾으면 null(본문 밖 문구). 서버가 만들기·근거 문구 고치기·자동 추천 때 정하고 요청으로 받지 않는다. 그 뒤 초안 본문이 고쳐져도 다시 고르지 않는다 — 지금 본문에 있는지는 조회 때 따로 잰다. 쓸 때 조문과 그 판들을 잡은 채(조문 → 판 → 연결 — 삭제와 같은 잠금 순서) 고르고, 판이 지워지면(재파싱 반려) 비운다. 이미 있던 연결은 마이그레이션 `20261018120000_law_link_evidence_version` 이 같은 규칙으로 채웠다 |
| evidenceFromBody | boolean (기본 false) | 근거 문구를 조문 본문에서 찾았는가(T-177) — 원천 판을 찾으면 true 이고, 원천 판이 그 뒤 지워져도(SetNull) 남는다. 화면은 이것이 true 인 연결만 "근거 문구가 지금 본문에 없음"을 알린다 — 처음부터 본문 밖 문구(메모 인용·직접 쓴 설명)는 늘 "없음"이라 헛 알림이 된다. 마이그레이션이 채운 원천이 있으면 true |
| confidence | float? | 신뢰도 0.0~1.0 (자동 추천일 때) |
| confirmState | enum LawLinkState | suggested(자동 추천)/confirmed(사용자 확정)/rejected |
| confirmedBy / confirmedAt | string? / datetime? | |
| suggestSource | string? | 추천 출처(T-166, 2026-12-20, SRS LAW-26) — `pattern`(글자 패턴 자동 찾기) / `person`(사람이 직접 만든 연결) / `ai`(LAW-24 — 아직 쓰는 곳이 없다). 반영 전 행은 마이그레이션이 신뢰도 유무로 채웠다(3.6) |
| suggestDetail | json? | 자동 찾기의 세부(T-166) `{ rule, via, explicit, negated?, carried? }`. `rule` 은 조 하나(`article`)·범위(`range`)·열거(`list`), `via` 는 제명(`name`)·약칭(`abbr`)·'(이하 "법"이라 한다)' 같은 줄임(`alias`)·같은 법·동법(`same`), `negated` 는 '적용하지 아니한다'·'…에도 불구하고' 같은 부정·배제 문맥, `carried` 는 같은 규정의 앞 조문에서 정한 줄임말로 이었을 때만 싣는다. `explicit` 은 `rule` 이 `article` 이고 `via` 가 `name`·`abbr` 이며 부정 문맥도 이어 받은 줄임말도 아닐 때만 true — 명시 인용이다. 한꺼번에 확정은 이것이 true 인 추천만 받는다(true 여도 지금 찾기가 읽는 글 — 시행 중인 판(없으면 가장 최근 판) 본문과 관련 법령 메모 — 에서 근거 문구가 사라졌거나, 그 글을 다시 훑었을 때 같은 법령조항이 명시 인용으로 나오지 않으면 뺀다 — 2026-12-21 재검토 반영). 사람이 만든 연결은 비어 있다. 반영 전 추천은 비어 있다가, 찾기(규정 화면의 찾기·배포 뒤 일괄 찾기)가 같은 인용을 다시 찾으면 그 인용의 값으로 채워진다(T-249 — 아래) |
| confirmMethod | string? | 확정 방식(T-166) — `single`(하나씩 확정·직접 만들기) / `bulk`(한꺼번에 확정). 확정 전·반려는 비어 있다(반려하면 비운다). 반영 전에 확정된 연결은 마이그레이션이 `single` 로 채웠다 |

`@@unique([tenantId, lawArticleId, articleId])`, 인덱스 `[tenantId, articleId]`(조문 상세에서 "걸린 법" 보기), `[lawArticleId, confirmState]`(영향 분석 진입 경로), `[evidenceVersionId]`(판을 지울 때 원천 비우기, T-177).

**이 테이블이 청구항 3의 "관계 그래프"의 간선이다.** 법령조항 노드에서 출발해 여러 규정의 사내 조문 노드로 퍼진다.
`Article.relatedLawNote`(자유 텍스트 메모)를 대체하는 것이 아니라 **기계가 따라갈 수 있는 형태를 새로 만드는 것**이다.

자동 찾기(T-165·T-156)는 조문의 오늘 시행 중인 판(없으면 가장 최근 판) 본문과 관련 법령 메모를 읽어 `suggested` 연결을 만든다. 그 조문에 이미 있는 연결(상태와 상관없이)과 같은 법령조항이면 새로 만들지 않는다. 다만 반영 전 모양의 추천(`suggested`·`suggestSource = pattern`·`suggestDetail` 빔)은 저장된 근거 문구가 이번에 찾은 그 조항의 인용과 맞으면(공백을 빼고 한쪽이 다른 쪽을 담으면. 공백을 빼고 4자 미만이면 채우지 않는다) `suggestDetail` 만 그 인용의 값으로 채운다(2026-12-21, T-249 — `law-links/suggest-detail-fill.ts`). 근거 문구·관계 유형·적용 범위·신뢰도는 그대로 두고, 확정·반려한 연결, 사람이 만든 연결, 출처가 빈 연결, 근거가 이미 있는 연결은 건드리지 않는다. 채운 값이 명시 인용이 아니면(범위·열거 등) 그 값 그대로 남아 하나씩 확정한다. T-249 전에는 고치지 않아 반영 전 추천의 `suggestDetail` 이 다시 훑어도 채워지지 않았다.

#### LawMention (`law_mentions`) — 법령 단위 언급 ⚠️ 테넌트별 ✅ 구현됨 (T-165, 2026-12-20)
조 번호 없이 법령만 언급한 사내 조문('근로기준법에 준하여')을 (회사, 조문, 법령)마다 한 행으로 둔다(SRS LAW-25). 연결(`LawLink`)이 아니다 — 개정 후보를 만들지 않고, 그 법령이 개정되면 '확인 필요' 알림(T-240, LAW-30)의 대상이 되고 입법 동향 맞추기(T-242)의 법령 까닭에도 센다.

| 필드 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| tenantId | uuid FK → Tenant (cascade) | **누락 금지** |
| articleId | uuid FK → Article (cascade) | 언급한 사내 조문 |
| lawId | uuid FK → Law (cascade) | 언급된 등록 법령. 법령 추적을 해제하면 함께 지워진다 |
| evidenceText | text? | 언급한 문장 조각 |
| createdAt / updatedAt | datetime | |

유일 `[tenantId, articleId, lawId]`, 인덱스 `[lawId, tenantId]`(법령이 개정됐을 때 언급한 회사 찾기 — T-240).

- 쓰는 곳은 인용 자동 찾기(`law-links/law-find.service.ts`) 하나다. 조문 하나 찾기, 규정 전체 찾기, 규정을 가져온 뒤의 자동 찾기(T-166), 배포 뒤 기존 조문 일괄 찾기(2026-12-21, T-249 — `law-links/law-find-backfill.ts`, 런북 7-5 2-1a)가 같은 길을 쓴다. 조문을 다시 훑으면 그 조문의 언급을 모두 지우고 새로 쓴다 — 새 추천 연결과 한 트랜잭션이고, 찾은 언급이 저장된 것과 같으면 건드리지 않는다. 등록된 법령만 행이 된다(등록되지 않은 법령 이름은 찾기 응답의 `unregistered` 로만 돌려준다).
- (2026-12-20 통합 결정) 같은 조문이 그 법령을 조 번호로도 인용했거나 그 법령에 연결(추천·확정·반려)이 있어도 언급 행을 쓴다. 연결은 그 조항이 바뀔 때만 닿고, 언급은 그 법령의 다른 조항이 바뀔 때 알릴 길이다. 한 조문을 두 번 세지 않는 일은 읽는 쪽이 법령 판마다 한다(T-240 의 `headsUpTarget` — 그 판의 변경에 닿는 추천·확정 연결이 걸린 조문만 언급에서 뺀다). '근로기준법 제70조'처럼 법령 이름 바로 뒤에 조 번호가 오는 인용 자체는 언급이 아니다.
- 읽는 곳: 확인 필요 알림(T-240), 입법 동향 맞추기(T-242 — 법령 까닭의 `mentions` 수), 법령 다시 걸기 점검(언급이 있으면 연결처럼 막는다 — `laws/law-rebaseline.ts`).
- 반영 전 조문에는 행이 없다. 마이그레이션은 표만 만들고, 찾기를 다시 돌린 조문부터 언급이 생긴다(3.6). 배포 때 한 번 돌리는 일괄 찾기(런북 7-5 2-1a, T-249)가 모든 회사의 기존 조문을 훑어 채운다.

#### LawChangeEvent (`law_change_events`) — 변경 이벤트, 테넌트 공용 ✅ 구현됨 (T-103)
lawId FK(cascade), lawArticleId FK?(**SetNull**), nodeKey, changeType(enum LawChangeType: created/modified/deleted), beforeContent(text?), afterContent(text?), beforeVersionKey?, afterVersionKey?, promulgatedDate(공포일), lawEffectiveDate(법령 시행일), receivedVia(enum LawEventChannel: poll/manual/webhook — **수신경로**), detectedAt, **effectiveInfo?**(Json — 그때의 조별 시행일 표기 스냅샷 `{mst, inherited, before, after, rules, beforeRules}`, T-144. rules·beforeRules = 뒤·앞 표기를 읽은 규칙의 판(다르면 앞뒤를 견주지 않는다). before null = 그때 수집 안 함, after null = 사라진 조항. 본문이 바뀐 이벤트에만, 앞뒤 표기가 모두 없으면 null).
amendmentsProcessedAt?(개정 후보 자동 생성을 마친 시각 — T-106. null 이면 동기화가 끝날 때 처리하고, 한 회사라도 실패하면 비워 둬 다음 실행에서 다시 처리한다. 기능 도입 전 이벤트는 마이그레이션이 감지 시각으로 채웠다).
lawVersionId?(이 변경을 만든 법령 판 — T-151, `law_versions` FK **NO ACTION**. 판을 차례로 반영하며 생긴 이벤트만 채우고, 옛 이벤트·같은 판 재등록 이벤트는 null).
인덱스 `[lawArticleId, detectedAt]`, `[lawId, detectedAt]`, `[lawEffectiveDate]`, `[amendmentsProcessedAt]`, **유일 `[lawVersionId, nodeKey]`**(한 판에서 같은 조항 이벤트는 하나 — 특허의 "변경 전후 버전 조합으로 같은 변경 판단").

`POST /api/laws` 재등록이 만든다 — 조항별 `versionKey` 를 직전 값과 비교해 신설·변경·삭제만 남긴다(공백만 다르면 지문이 같아 제외).
**최초 등록은 만들지 않는다** — 비교할 이전 상태가 없는데 그대로 돌리면 조문 수만큼 "신설"이 쌓인다.

설계안 대비 달라진 점:
- 조문이 삭제되는 개정도 기록하려고 `lawArticleId`·`afterContent`·`afterVersionKey` 를 null 허용으로, FK 를 `SetNull` 로 뒀다. 설계안대로 필수 FK + Cascade 면 "삭제됨" 이벤트가 조문과 함께 지워진다. 그래서 `lawId`·`nodeKey` 를 이벤트에 직접 둔다 — 조문이 지워진 뒤에도 어느 법·어느 조문인지 남는다.
- `changeType` 추가 — 신설·삭제를 before/after 가 null 인지로 매번 되짚지 않게.

주기 동기화(T-104)도 같은 경로로 만든다(`receivedVia=poll`). 새 판은 **같은 `Law` 행의 MST 를 바꿔** 반영한다 — 새 MST 로 행을 새로 만들면 `LawLink` 가 옛 판에 남는다.

#### LawVersion (`law_versions`) — 법령 판 기록, 테넌트 공용 ✅ 구현됨 (T-151, 마이그레이션 `20261014150000_law_versions`)
동기화가 반영한 판(MST)마다 한 행 — 사내 조문의 ArticleVersion 과 짝이다. 두 확인 사이에 판이 여럿 공포되면 공포 순으로 한 판씩 반영하고(설계안 5.2-1), 그 판에서 생긴 변경 이벤트가 이 행을 가리킨다.

| 필드 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| lawId | uuid FK → Law (cascade) | |
| mst | string | 법령일련번호 |
| previousMst | string? | 변경 전 판(특허의 "변경 전 버전"). 기준판이면 null |
| kind | enum LawVersionKind | `baseline`(등록·도입 때 기준으로 적은 판, 이벤트 없음) / `change`(직전 판과 견줘 반영한 판) |
| orderKey | string? | 공포 순서 키(공포일 YYYYMMDD + 공포번호 10자리 + MST 12자리) — `law-version-plan.ts` 한 곳에서만 계산. 마이그레이션이 옮겨 적은 기준판은 첫 동기화가 채운다 |
| lawType · promulgatedDate · promulgationNo · revisionType | string? · date? · string? · string? | 법령구분·공포일·공포번호·제개정구분명 |
| effectiveDate | date? | 본문 기본정보.시행일자 — 이 판 이벤트의 `lawEffectiveDate` 와 같은 값 |
| stageEffectiveDates | date[] (기본 `{}`) | 시행일법령 목록에 나온 이 판의 단계 시행일 전부(오름차순) |
| versionKey | string? | 본문 지문 — 앞 판과 같으면 본문이 바뀌지 않은 판(T-145 의 출발점) |
| receivedVia | enum LawEventChannel? | poll(동기화)·manual(등록). 마이그레이션이 옮겨 적은 판은 null |
| eventCount | int (기본 0) | 이 판을 반영하며 만든 변경 이벤트 수 |
| recordedAt | datetime | |

유일 `[lawId, mst]`(한 법령에서 같은 판은 한 번만), 인덱스 `[lawId, orderKey]`. 마이그레이션이 이미 등록된 법령마다 지금 판을 기준판 한 행으로 옮겨 적는다. 불변식: 법령 행의 `externalId`(이제 "공포 순으로 마지막에 반영한 판" — 시행 예정일 수 있다)에 해당하는 판 행이 늘 있다(등록이 만들고, 동기화가 없으면 기준판으로 만든다).

#### LawSyncRun (`law_sync_runs`) — 법령 동기화 실행 기록, 테넌트 공용 ✅ 구현됨 (T-104)
| 필드 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| trigger | enum LawSyncTrigger | `schedule`(서버 cron → CLI) / `manual`(플랫폼 관리자 화면) |
| status | enum LawSyncStatus | `running` / `succeeded`(0건 포함) / `partial`(일부 실패) / `failed`(전부 실패 또는 실행 오류) |
| triggeredBy | string? | 수동 실행한 사용자 id |
| startedAt / finishedAt | datetime / datetime? | |
| checkedCount / changedCount / eventCount / failedCount | int | 확인한 법령 / 새 판이 있던 법령 / 만들어진 변경 이벤트 / 실패한 법령 |
| results | json? | 법령별 결과 `[{ lawId, lawName, outcome(unchanged·updated·failed), fromMst, toMst?, events?, error?, note? }]` |
| error | text? | 실행 전체가 실패한 사유 |

인덱스 `[startedAt]`. 동시 실행은 advisory lock + "진행 중" 확인으로 막고, 30분 넘게 `running` 인 행은 다음 실행이 "중단됨"(`failed`)으로 닫는다.

#### AmendmentCandidate (`amendment_candidates`) — 후보 레코드 ⚠️ 테넌트별 ✅ 구현됨 (T-106)
| 필드 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| tenantId | uuid FK → Tenant (cascade) | **누락 금지.** 조문의 실제 소속(chapter→policy→tenant)도 함께 본다 |
| articleId | uuid FK → Article (cascade) | 영향 조문 |
| baseVersionId | uuid FK → ArticleVersion (cascade) | **제1 조문** — 만들 때의 기준 발행본. 그 뒤 새 버전이 시행돼도 바꾸지 않는다 |
| baseFingerprint | string? | 만들 때 그 조문의 **발행 이력 지문** — 시행본·폐지본의 id·상태·시행일·번호의 SHA-256(`fp1:` 접두어, T-108). 승인 때 다시 계산해 다르면 그 사이 다른 발행·폐지·시행일 보정이 있었다는 뜻이라 막는다. 마이그레이션이 기존 후보를 같은 계산으로 채웠다 |
| changeEventId | uuid FK → LawChangeEvent (**restrict**) | 개정의 원인. 지워지면 원천이 사라지므로 법령 추적 해제를 막는다 |
| lawLinkId | uuid FK? → LawLink (SetNull) | 영향을 찾은 연결. 지워져도 후보는 남는다(근거는 rationale 스냅샷) |
| candidateContent | text | **제2 조문** — 개정 후보 본문. 반영한 것이 없으면 제1 조문 그대로 |
| rationale | json | 변경 근거 정보 — 법령 변경 부분·연결 스냅샷(유형·근거 문구·근거 문구의 원천 판 `evidenceVersion`{id·versionNum·status·effectiveDate(날짜)}과 근거 문구가 기준 본문에 있는가 `evidenceInBase`(T-177, 그 전 후보에는 없다)·확정 상태)·경로·적용 규칙·반영하지 못한 변경·충돌·기준 발행본·**변수 근거** `variables[]`(T-109 ②, `rationale/2` — 연결·고른 값(id·문구)·유효기간·범위·기준/후보 위치·상태(넣음·그대로·보류·충돌)·까닭). (2026-12-20, T-166) 연결 스냅샷 `link` 에 추천 출처·세부·확정 방식(`suggestSource`·`suggestDetail`·`confirmMethod`)도 싣는다 — 그 전에 만든 후보에는 없다 |
| diff | json | 변경 전후 비교 정보 — 제1 조문 대 후보의 실제 차이(문자 구간, 구간별 근거 연결 — 법령 `rationaleRefs` 와 변수 `variableRefs` 를 따로(T-109 ②), 근거 없는 구간 수) |
| generationMethod | enum AmendmentMethod | rule(규칙+템플릿) / llm(언어모델, T-112) |
| variant | string | 같은 방식 안의 개정안 구분 — 규칙 기반은 규칙 세트 버전(`rule/1`, 변수 값 넣기를 더한 `rule/2` — T-109 ②) |
| generationMeta | json? | 규칙·템플릿 id·버전, 신뢰도 판정(단계·이유·반영률), 입력 원천(이벤트·전후 판 키·조문·발행본·연결·기준일), 생성 주체(user/system) |
| confidence | enum AmendmentConfidence | high / medium / low — 후보 신뢰도. 관계 신뢰도(`LawLink.confidence`)와 별개 |
| reviewFlags | string[] | 사람이 봐야 하는 이유(`manual_draft_required`·`ambiguous_match`·`rule_conflict` 등) |
| reviewState | enum AmendmentState | draft / review / approved / rejected (기본 draft) |
| revision | int | 지금 본문의 판 번호 — 생성본 1, 사람이 고칠 때마다 1씩(T-107). 판마다의 본문은 `AmendmentRevision` |
| lockVersion | int | 낙관적 잠금 — 손질·검토 요청 등 후보가 바뀔 때마다 1씩. 화면이 본 값과 다르면 409(T-107) |
| asOfDate | date | 영향 분석 기준일 — 제1 조문을 고른 날 |
| plannedEffectiveDate | date | **예정 사내 시행일**(T-109 ②) — 변수 값을 고른 날. 법령 시행일·영향 분석 기준일과 다르다. 승인 때 확정하는 시행일은 따로 받고, 그 날 다시 고른 변수 값이 이 후보와 다르면 승인하지 않는다. 기존 후보는 만들 때의 기준일로 채웠다 |
| variableFingerprint | string | 변수 입력 지문(`vf2:` 접두어, 연결이 없으면 빈 값) — 연결·고른 값(값 행과 **문구**)·결과. 같은 기준 본문이라도 값만 달라진 후보를 가른다. T-139 전에는 `vf1:`(문구 없음)이라 값 문구만 고치면 "다시 만들기"가 옛 후보를 돌려줬다 — 그때 만든 후보는 다시 만들면 한 번 새 후보가 생긴다 |
| createdBy | string? | 만든 사람. 동기화가 자동으로 만들었으면 null |
| createdAt / updatedAt | datetime | |

유니크 `[tenantId, changeEventId, articleId, baseVersionId, baseFingerprint, generationMethod, variant, plannedEffectiveDate, variableFingerprint]`(뒤의 둘은 T-109 ②) — 자동 생성과 버튼이 겹치거나 다시 눌러도 같은 후보는 하나다(`INSERT … ON CONFLICT DO NOTHING`). 발행 이력 지문이 들어 있어, 기준 본문은 같아도 그 사이 다른 발행이 있었으면 "다시 만들기"가 새 후보를 만든다(T-108).
인덱스 `[tenantId, reviewState, createdAt]`, `[tenantId, articleId]`, `[changeEventId]`.
승인·반려(T-108)는 컬럼을 더하지 않았다 — 결정(누가·언제·어느 판·사유)은 `AmendmentStateChange` 에, 승인으로 발행된 버전은 `ArticleVersion.sourceCandidateId` 역관계로 찾는다.

#### AmendmentRevision (`amendment_revisions`) — 개정 후보의 판 ⚠️ 테넌트별 ✅ 구현됨 (T-107)
생성본(판 1)부터 사람이 고칠 때마다 하나씩 쌓고 **바꾸지 않는다**(특허 도 11 — 수정 전후 보존). 수정 전 내용은 직전 판이다.
tenantId FK(cascade), candidateId FK → AmendmentCandidate(cascade), revision(int), content(text — 그 판의 본문), contentHash(SHA-256 hex — 감사 기록·승인 대상 식별), diff(json — 제1 조문 대 그 판, 손질한 판은 규칙 근거를 다시 이은 것), note(text? — 수정 사유, 사람이 고친 판은 필수·생성본은 없음), editedBy?(생성본이면 null), stateBefore(enum? — 고치기 전 상태), createdAt.
유니크 `[candidateId, revision]`, 인덱스 `[tenantId, candidateId]`. 마이그레이션이 기존 후보의 생성본을 판 1 로 채웠다.

#### AmendmentStateChange (`amendment_state_changes`) — 개정 후보의 상태 전환 기록 ⚠️ 테넌트별 ✅ 구현됨 (T-107)
본문이 바뀌지 않는 전환(검토 요청 등)도 남아야 해서 판과 따로 둔다. tenantId FK(cascade), candidateId FK(cascade), fromState·toState(enum AmendmentState), revision(int — 전환이 가리키는 판, 검토 요청이면 검토 대상 판), reason(text? — 요청 사유·요청 취소 사유·반려 사유·정정 사유), actorId?, **kind**(enum AmendmentChangeKind — `transition` 기본 / `correction`: 앞선 결정을 바로잡는 전환 — 반려 정정 `rejected → draft`, 시행 예정 철회 `approved → draft`, T-178), createdAt. 인덱스 `[candidateId, createdAt]`. 상태값은 늘리지 않고 전환 행의 종류로 정정을 가린다. 마이그레이션이 T-178 전 철회가 남긴 `approved → rejected` 전환(그 경로 하나뿐)을 `correction` 으로 채웠다.
진행 중인 검토 요청 = 후보가 검토 상태일 때 가장 최근의 `→ review` 전환.

> 판과 상태 전환은 후보와 함께 지워진다(조문·기준 버전 삭제 → 후보 cascade). 초안의 작업 기록이라 그렇게 두고, 감사 로그(`amendment.edit`·`amendment.request_review`)에는 판 번호·해시·사유가 남는다. 승인된 후보의 보존은 T-108 에서 정한다.

**발행 버전은 승인 전까지 건드리지 않는다.** 후보를 별도 테이블에 두는 것만으로 청구항 5의 *"승인 정보를 수신하기 전까지 발행 버전의 본문을 유지"* 가 충족된다.

#### VariableValue (`variable_values`) — 변수 값 (T-109 ①, 위 2절)
설계 때의 `tenantId?`(null = 전역 기본값)는 쓰지 않았다 — 변수가 이미 회사 소유라 값의 범위도 그 회사다(전역·회사 안 조직 범위는 미룸).
기간 겹침은 DB 로 막을 수 없어 **저장은 받되 "검토 필요"로 보이고, 그 날짜에 맞는 값이 정확히 하나일 때만 쓴다** — 설계 때의 "나중에
시작한 값이 이긴다"는 버렸다(어느 값이 들어갔는지 조용히 정하면 개정 초안을 믿을 수 없다). 사용자 지시로 코덱스 자문(T-109 결정 4).

#### ReparseReview / ReparseReviewItem (`reparse_reviews` / `reparse_review_items`) — 재파싱 검토 ⚠️ 테넌트별 ✅ 구현됨 (T-110 ①)
다시 가져온 원문을 고른 규정의 조문과 계층·내용 지문 두 축으로 맞춘 결과와 사람의 결정(청구항 2, 도 6). 규정 데이터는 바꾸지 않는다.

| 필드 | 타입 | 설명 |
|---|---|---|
| ReparseReview.tenantId · policyId · sessionId? | uuid | 회사·대상 규정(사람이 고른 규정 식별 정보, 규정을 지우면 함께)·원문 세션(세션을 지우면 비움) |
| ReparseReview.sourceName | string | 원문 출처 이름(업로드 파일명·법제처 법령명) — 규정 식별 정보와 따로 둔다 |
| ReparseReview.status | string | `open`(결정 중) · `superseded`(같은 원문을 다시 비교함) · `applied`(반영함 — 묶음 초안) · `submitted`(묶음 검토 요청) · `approved`(묶음 승인) · `rejected`(묶음 반려) |
| ReparseReview.plan | json | 반영 계획(T-110 ②) — 승인 때 만들 장·절(계획 키), 기존 장·절의 번호·제목 변경, 새 조문(자리·본문), 버전 없는 조 머리 행 옮김, 폐지 |
| ReparseReview.bundleFingerprint | string | 묶음 지문(`bf1:`) — 반영·검토 요청 때의 장·절·조문 계층, 조문마다 발행 이력(상태·시행일·폐지일·얼린 계층)과 작업본(상태·제안 계층·묶음 여부), 계획. 검토 요청 뒤에는 묶음 버전 본문까지. 다음 단계에서 다시 계산해 다르면 409 |
| ReparseReview.appliedAt·By · submittedAt·By · effectiveDate · changeNote · approvedAt·By · rejectedAt·By · rejectReason | timestamp·uuid·date·string | 반영·묶음 검토 요청·묶음 승인(사내 규정 시행일·개정 사유)·묶음 반려(사유) |
| ReparseReview.algorithm · normalizer | string | 판정 규칙 `reparse/1` · 정규화 규칙 `norm/1` — 바뀌면 지문끼리 비교할 수 없어 함께 남긴다 |
| ReparseReview.stateFingerprint | string | 비교할 때의 규정 상태 지문(`st1:` — 장·절·조문 계층·제목, 비교 대상 버전 id·상태·본문 지문, 작업본). 다시 계산해 다르면 "다시 비교" |
| ReparseReview.summary | json | 종류별 개수·장 단위 변경·부칙·별표 수·작업본이 있는 조문 수·원문 트리 지문(`tr1:`) |
| ReparseReviewItem.seq · kind | int · string | 순번(검토 안에서 유니크) · `same`·`moved`·`changed`·`ambiguous`·`new`·`missing` |
| ReparseReviewItem.articleId? | uuid | 대응한 기존 조문(같음·옮김·본문 바뀜·원문에 없음). 조문을 지우면 비움 |
| ReparseReviewItem.parsed · stored · candidates | json | 재파싱 행(계층·장·절·제목·본문·지문·번호 다시 매김) · 비교 대상(버전 id·번호·상태·시행/폐지일·본문·지문, 계층·장·절·제목, 작업본) — 반영·승인 때 다시 확인할 기준 · 판정 보류 후보 |
| ReparseReviewItem.reasons · changes · recommended | json · json · bool | 판정 근거 · 바뀐 것(본문·띄어쓰기만·번호·장·절·제목) · 결정을 미리 골라 둘 만큼 근거가 있다 |
| ReparseReviewItem.decision? · targetArticleId? · decidedBy? · decidedAt? | string · uuid · uuid · timestamp | 결정(accept·amend·new·hold·pick·link·keep·repeal, 비우면 미결)과 고르기·잇기 대상, 정한 사람·시각 |
| ReparseReviewItem.outcome | json | 반영·승인의 결과(T-110 ②) — 개정·자리 옮김·장 변경 초안(버전 id), 새 조문(승인 때 조문·버전 id), 조 머리 행 옮김, 폐지(예정·함·미결), 보류, 유지 |

인덱스 `[tenantId, policyId, createdAt]`·`[sessionId]`·항목 `[articleId]`, 유니크 `[reviewId, seq]`. **내용 지문은 저장하지 않는다**(아래 3.4) —
비교할 때 비교 대상 버전 본문으로 계산해 항목에 남긴다.

### 3.4 기존 테이블 변경

| 테이블 | 추가 필드 | 근거 |
|---|---|---|
| `Article` | ~~`fingerprint String?`~~ **두지 않았다**(T-110, 사용자 지시로 코덱스 자문) | 청구항 2 — 지문은 조문의 정체가 아니라 특정 버전 본문에서 나온 값이다. 비교할 때 비교 대상 버전 본문으로 계산하고(특허도 "저장된 지문이 없으면 같은 방식으로 생성") 재파싱 검토 항목에 남긴다 — 쓰기 경로마다 저장값을 맞출 필요가 없다 |
| `ArticleVersion` | `publishedAt DateTime?` | 청구항 7 — **발행일**. 현재는 `approvedAt`(승인 시각)·`effectiveDate`(시행일) 둘뿐 |
| `ArticleVersion` | `changeEventId String?` | 청구항 7 — 후속 버전을 변경 이벤트와 연결 |
| `ArticleVersion` | `sourceCandidateId String?` | 청구항 6 — 이 버전이 어느 후보에서 왔는지 (감사 추적) |
| `VariableUsage` → `VariableBinding` | (T-109 ① 에서 새 표로 바꿈 — 위 2절) | 청구항 5 — **본문 내 사용 위치**. 예전 `VariableUsage` 는 `(versionId, variableId)` 뿐이라 "이 버전이 이 변수를 쓴다"는 사실만 알았다 — 한 버전에 여러 자리를 두려고 구간을 가진 행으로 바꿨다 |
| `LawLink` | `suggestSource String?` · `suggestDetail Json?` · `confirmMethod String?` (T-166, 2026-12-20 — 위 3.3) | SRS LAW-26 — 연결이 어떻게 추천되고 확정됐는지 남긴다. 명시 인용(`suggestDetail.explicit`)만 한꺼번에 확정하고, 개정 후보 근거 스냅샷(`rationale.link`)에도 싣는다 |

**날짜 3종 정리** (청구항 7):

| 날짜 | 어디에 | 의미 |
|---|---|---|
| 법령 시행일 | `LawChangeEvent.lawEffectiveDate` | 바뀐 법이 효력을 갖는 날 |
| 발행일 | `ArticleVersion.publishedAt` | 사내에서 개정을 확정·공표한 날 |
| 사내 규정 시행일 | `ArticleVersion.effectiveDate` | 개정된 사내 규정이 효력을 갖는 날 |

**시점 조회(as-of)의 기준은 `effectiveDate` 하나로 유지한다.** `publishedAt` 을 기준으로 바꾸면 "발행은 했지만 아직 시행 전인 개정"이 조회 결과에 섞인다.

> **T-111** — T-108 이전 발행 이력(시행본·이전 버전)의 `publishedAt` 은 `approvedAt` 으로 채우고 `publishedAtFromApproval` 로 표시했다(승인 시각은 처음부터 모든 발행 경로가 발행하는 그 순간에 적어 왔다). 초안·검토 중, 이미 기록된 발행일, 승인 시각이 없는 행은 건드리지 않는다. 법령 시행일은 버전에 옮겨 적지 않고 `changeEventId` → `LawChangeEvent.lawEffectiveDate` 로 읽는다 — 개정 후보가 변경 이벤트를 Restrict 로 붙잡고 법령 추적 해제도 후보가 있으면 막혀서, 버전이 남아 있는 동안 이벤트가 지워지지 않는다.

### 3.5 입법 동향 (T-241·T-242, 2026-12-20)

국회 법률안과 법제처 공포 법령을 날마다 모아(T-241, SRS LAW-31·32) 회사마다 검토 항목과 알림으로 잇는다(T-242, LAW-33·NOTIFY-4). 화면(T-243 — 고객 `/trends`, 대시보드 들머리, 통합 관리 수집 패널)은 표를 더하지 않았다.
법령 개정 연계(3.1~3.4)와 따로 돈다. 법률안은 확정된 법령이 아니라서 개정 후보의 재료로 쓰지 않으므로(ADR-0030, ADR-0021) `laws`·`law_change_events` 와 FK 를 두지 않고, 회사의 등록 법령과는 값으로만 맞춘다 — 법령명 비교 키(`law_name_key`), 법제처 법령ID(`external_law_id` ↔ `laws.external_law_id`).
상태·종류 칸은 `LawSyncRun` 과 달리 enum 이 아니라 글자다. 값은 코드의 표(`regulatory/regulatory.types.ts`)가 정한다. 비교 키는 모두 `compareKey`(공백·가운뎃점·따옴표·괄호를 빼고 소문자로, `regulatory/regulatory-view.ts`) 하나로 만든다.

#### RegulatoryDocument (`regulatory_documents`) — 입법 동향 문서, 테넌트 공용 ✅ 구현됨 (T-241)
국회 법률안 한 건, 또는 공포된 법령의 판 하나.

| 필드 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| source | string | 원천 — `assembly_bill`(열린국회정보 법률안) / `moleg_law`(법제처 공포 법령). 원천 이름·출처 문구·원문 주소는 코드의 표가 정한다 |
| externalId | string | 원천의 식별자 — 법률안은 의안ID(BILL_ID), 법령은 법령일련번호(MST). 대통령이 재의를 요구한 법률안은 원천에 같은 의안번호로 한 행이 더 오는데(의안ID 가 `GOV_` 로 시작), 그 행은 문서로 만들지 않고 원안 문서에 합친다 |
| docType | string | `bill`(법률안) / `law`(법령) |
| title | string | 의안명 또는 법령명 |
| lawName / lawNameKey | string? / string? | 대상 법령명과 그 비교 키. 법률안은 제목에서 뽑고('근로기준법 일부개정법률안(홍길동의원 등 10인)' → '근로기준법'), 뽑지 못하면 null |
| externalLawId | string? | 법제처 법령ID — 법령만. 등록 법령(`laws.external_law_id`)과 맞춘다 |
| revisionType | string? | 법률안은 제목 끝에서(제정·일부개정·전부개정·폐지), 법령은 법제처 제개정구분 |
| stage / stageDate | string / date? | 법률안: `proposed`·`committee`·`committee_passed`·`judiciary`·`plenary_passed`·`transferred`·`promulgated`·`discarded` 와 그 단계에 든 날. 결과 칸이 먼저다 — 부결·폐기·철회·대안반영폐기면 날짜 칸이 차 있어도 `discarded`(LAW-32), 재의에서 부결·폐기돼도 `discarded`. 법령: `promulgated` 하나와 공포일 — 시행 중인지는 저장하지 않고 읽을 때 시행일로 계산한다(날마다 단계 변경 기록이 생기지 않게) |
| result | string? | 처리 결과 문구(원안가결·수정가결·대안반영폐기 등) — 법률안만 |
| billNo / proposerKind / proposer / committee | string? | 의안번호, 제안자 구분·표기, 소관위 — 법률안만 |
| ministry / lawType | string? | 소관부처, 법종 — 법령만 |
| promulgationNo | string? | 공포번호 — 법령과 공포된 법률안 |
| proposedDate / promulgatedDate / effectiveDate | date? | 제안일, 공포일, 시행일(법령만 — 여러 날에 나눠 시행되면 가장 이른 날) |
| plenaryDate | date? | 본회의 의결일 — 법률안만. 단계가 정부 이송·공포로 넘어가도 남아서 '최근 7일 국회 통과' 요약(LAW-34)이 줄지 않는다(`stageDate` 는 지금 단계의 날짜뿐이다). 뒤에 더한 칸이다(마이그레이션 `20261219233000_regulatory_plenary_date`) |
| fingerprint | string | 지문 — 규칙 판, 위 칸 전부(`docType`~`effectiveDate` 와 `plenaryDate` — `regulatory-diff.ts` 의 `DRAFT_COLUMNS`), `payload` 를 이은 JSON 의 SHA-256 앞 40자. 다음 수집에서 다르면 바뀐 문서다. 칸을 더하거나 읽는 규칙을 고치면 규칙 판을 올린다(모든 문서를 한 번 다시 쓰고, 변경 기록은 단계가 바뀐 것만 만든다) |
| payload | json? | 원천 행에서 점검용으로 남긴 칸 — 법률안은 소관위(`JRCMIT_*`)·법사위(`LAW_*`)·본회의(`RGS_*`)·정부 이송(`GVRN_TRSF_DT`)·공포(`PROM_*`)의 날짜·결과 칸 가운데 값이 있는 것과, 재의요구가 있으면 `RECONSIDER_DT`(요구일)·`RECONSIDER_RSLN_DT`(다시 표결한 날)·`RECONSIDER_RSLT`(그 결과). 법령은 `{ shortTitle?, effectiveDates[] }`. 인증값이 든 링크는 넣지 않는다(법제처 상세 링크에는 OC 가 붙는다). API 응답에는 싣지 않는다 |
| firstSeenAt / lastSeenAt / lastChangedAt | datetime / datetime / datetime? | 처음 본 때, 마지막으로 원천에서 본 때(값이 같아도 수집마다 묶어 찍는다), 마지막으로 값이 바뀐 때(처음 넣은 뒤 바뀐 적이 없으면 null) |

유일 `[source, externalId]`, 인덱스 `[docType, proposedDate]`·`[docType, promulgatedDate]`·`[lawNameKey]`·`[externalLawId]`·`[effectiveDate]`. FK 는 없다.
수집은 그 원천의 저장된 `(externalId, fingerprint, stage)` 만 읽어 메모리에서 견주고, 새 문서는 500건씩 묶어 넣고 바뀐 문서만 고친다(국회 법률안은 2만 건이 넘는다). 문서를 지우는 경로는 없다 — 원천 목록에서 빠진 문서는 `lastSeenAt` 만 멈춘다. 법제처의 '시행 예정' 목록에서만 다시 본 판은 고치지 않는다(그 목록은 조회 기간 안의 시행일만 줘서, 공포 때 받은 가장 이른 시행일을 뒤 날짜로 덮게 된다).

#### RegulatoryChangeEvent (`regulatory_change_events`) — 입법 동향 변경 기록, 테넌트 공용 ✅ 구현됨 (T-241)
회사별 맞추기(T-242)의 입력이다.

| 필드 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| documentId | uuid FK → RegulatoryDocument (cascade) | |
| kind | string | `new`(처음 본 문서 — 제안일(법률안)·공포일(법령)이 오늘에서 30일 안일 때만) / `stage`(저장된 단계가 바뀜) |
| fromStage / toStage | string? / string | `new` 는 `fromStage` 가 비어 있다 |
| changes | json? | `stage` 에만 — 바뀐 칸의 앞뒤 값 `{ 칸: [앞, 뒤] }`(날짜는 `YYYY-MM-DD`) |
| detectedAt | datetime | |
| runId | uuid FK? → RegulatoryIngestionRun (SetNull) | 만든 수집 실행 |
| matchedAt | datetime? | 회사별 맞추기를 마친 때 — `law_change_events.amendments_processed_at` 과 같은 꼴. 비어 있으면 다음 맞추기가 다시 본다. 이 기록이 닿은 회사 가운데 실패한 곳이 있으면 찍지 않는다 |

인덱스 `[documentId, detectedAt]`·`[matchedAt]`·`[detectedAt]`. 단계는 그대로이고 다른 칸(소관위·제목 등)만 바뀐 문서는 문서만 고치고 기록을 만들지 않는다. 처음 수집 때 들어오는 30일 밖의 지난 문서도 저장만 하고 기록을 만들지 않는다 — 알림이 쏟아지지 않게.

#### RegulatoryIngestionRun (`regulatory_ingestion_runs`) — 입법 동향 수집 실행 기록, 테넌트 공용 ✅ 구현됨 (T-241)
| 필드 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| source | string | 원천마다 한 행 |
| trigger | string | `schedule`(서버 cron → CLI `dist/regulatory/regulatory.cli.js`) / `manual`(통합 관리자 화면) |
| status | string (기본 `running`) | `running` / `succeeded`(0건 포함) / `failed`(받지 못함 — 문서·변경 기록을 하나도 쓰지 않았다. 인증키가 있는데 거절되거나 견본 응답 5건만 온 것도 여기다) / `not_configured`(인증값이 서버에 없어 부르지 않음 — 화면의 '설정 필요') |
| triggeredBy | string? | 수동 실행한 사용자 id. FK 는 없다 |
| startedAt / finishedAt | datetime / datetime? | `startedAt` 은 그 원천을 받기 시작한 때다 — 앞 원천을 기다린 시간은 빼고, 30분 중단 판정도 여기서 센다 |
| fetchedCount / newCount / changedCount / eventCount | int (기본 0) | 원천에서 받은 행(국회는 재의요구 행 포함) / 처음 본 문서 / 값이 바뀐 문서 / 만든 변경 기록 |
| error | text? | 화면에 보여도 되는 사유 — 정해 둔 문구와 상태·결과 코드만 싣는다. 원문·인증값·요청 주소는 서버 로그에만 |
| detail | json? | 점검 수치. 국회는 대수·전체 건수·쪽 수·캐시에서 읽은 쪽·다시 부른 횟수·처음부터 다시 받은 횟수, 원안에 합친 재의요구 행(`returned`)·읽지 못한 행(`skipped`), 형식이 바뀐 목록을 가르는 수치(`unreadableDates`·`undated`·`regressed`). 같은 의안ID 가 겹쳐 실패했으면 `repeated`(다섯 건까지)가 더 있다. 법제처는 공포·시행 예정 두 목록의 기간·건수·쪽 수와 캐시·다시 부른 횟수, `skipped`·`undated`·`regressed`. API 응답에는 싣지 않는다 |

인덱스 `[source, startedAt]`. 겹친 실행은 원천마다 advisory lock(`regulatory-ingest:<source>`)과 '진행 중' 확인으로 막고(청한 원천 가운데 하나라도 진행 중이면 409), 30분 넘게 `running` 인 행은 다음 실행이 '중단됨'(`failed`)으로 닫는다. 문서·변경 기록 쓰기와 이 행의 `succeeded` 는 한 트랜잭션이다 — 중단으로 닫힌 실행이 뒤늦게 끝나면 쓴 것까지 되돌린다. 법령 동기화 기록(`LawSyncRun`)과 같은 관례다.

#### RegulatoryWatchKeyword (`regulatory_watch_keywords`) — 관심 키워드 ⚠️ 테넌트별 ✅ 구현됨 (T-242)
tenantId FK(cascade), keyword(보이지 않는 글자를 떼고 사이 공백을 하나로 줄인 뒤 앞뒤를 뗀 값, 2~30자), keywordKey(`compareKey(keyword)` — 2자 이상이어야 한다. 같은 회사에서 키가 같으면 같은 키워드다), createdBy?(등록한 사용자 id, FK 없음), createdAt.
유일 `[tenantId, keywordKey]`. 회사마다 30개까지는 서비스가 센다(DB 제약이 아니다). 고치는 경로는 없고 지우면 행만 지워진다 — 이 키워드로 이미 만든 검토 항목과 그 까닭은 남는다. 키워드를 더하면 같은 트랜잭션에서 최근 90일 문서에 맞춰 검토 항목을 만든다(알림 없음).

#### RegulatoryReviewItem (`regulatory_review_items`) — 입법 동향 검토 항목 ⚠️ 테넌트별 ✅ 구현됨 (T-242)
| 필드 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| tenantId | uuid FK → Tenant (cascade) | **누락 금지** |
| documentId | uuid FK → RegulatoryDocument (cascade) | 공용 문서. (회사, 문서)마다 한 행 |
| matchReasons | json | 닿은 까닭 `[{ type: 'law', lawId, lawName, links, mentions } \| { type: 'keyword', keyword } \| { type: 'manual' }]`. 법령 까닭의 `links`·`mentions` 는 맞춘 때의 연결 수(확정·추천)·언급 조문 수다. 새 까닭은 뒤에 붙이고 있던 것은 빼지 않는다 |
| suggestedAction | string | `amend`(개정 검토 — 법령 까닭이 있을 때) / `enact`(제정 검토 — 법령 까닭이 없고 제정일 때) / `check`(내용 확인). 까닭이 더해지면 맞추기가 다시 정한다 |
| state | string (기본 `open`) | `open` 확인 전 / `reviewing` 검토 중 / `done` 검토 완료 / `dismissed` 해당 없음. 맞추기는 `dismissed` 항목을 건드리지 않는다 |
| memo | text? | 담당자 메모(2,000자까지) |
| updatedBy | string? | 마지막으로 상태·메모를 고쳤거나 직접 담은 사용자 id. FK 는 없다 — 응답의 이름은 이 회사 사용자 가운데서만 찾는다 |
| stageChangedAt | datetime? | 항목을 만든 뒤 문서의 단계가 바뀐 때 — 화면의 '단계 바뀜' 표시. 사람이 항목을 고치면 지운다 |
| stageSeenAt | datetime? | 맞추기가 이 항목에서 이미 다룬 단계 변경 기록의 감지 시각 — 같은 변경을 다시 표시·알림하지 않는 기준이다(비어 있으면 만든 때가 기준). 사람이 고쳐도 지우지 않고, '해당 없음'에서 되살리면 그때로 올린다(그동안의 변경은 본 것으로 둔다). 응답에는 싣지 않는다. 뒤에 더한 칸이다(마이그레이션 `20261219234300_regulatory_item_stage_seen`) — 표시 칸(`stageChangedAt`) 하나에 기준까지 맡기면, 사람이 항목을 고친 사이 아직 알리지 않은 단계 변경이 사라진다 |
| createdAt / updatedAt | datetime | `updatedAt` 은 사람이 마지막으로 고친 때다 — 맞추기와 키워드 소급은 올리지 않는다 |

유일 `[tenantId, documentId]`, 인덱스 `[tenantId, state, createdAt]`·`[documentId]`(맞추기가 단계가 바뀐 문서를 담아 둔 회사를 문서 id 로만 찾는다 — 유일 색인은 회사 id 가 앞이라 쓰지 못한다. 2026-12-21 `20261221020000_regulatory_item_document_index`). 지우는 경로는 없다('해당 없음'으로 둔다).
검토 항목은 알림과 목록일 뿐 규정을 바꾸지 않고 개정 후보도 만들지 않는다(ADR-0030). 맞추기와 키워드 소급은 폐기된 법률안으로 새 항목을 만들지 않는다(담당자가 직접 담는 것은 된다). 같은 회사의 쓰기(맞추기, 키워드 추가·삭제와 소급, 직접 담기, 상태·메모 고치기)는 회사 단위 advisory lock(`regulatory:<tenantId>`)으로 한 줄로 서고, 항목 쓰기와 그 회사의 알림(`legislative_trend`)은 한 트랜잭션이다.

### 3.6 S15 마이그레이션 — 반영 순서와 반영 전 행 (2026-12-20)

Prisma 는 이름(시각) 순으로 반영한다. 여섯 모두 표·칸·색인을 더하기만 하고 기존 칸을 바꾸거나 지우지 않는다. 2026-12-21 기준 운영 DB 에는 반영 전이다.

| 순서 | 마이그레이션 | 하는 일 | 반영 전 행 |
|---|---|---|---|
| 1 | `20261219230000_law_mentions` | `law_mentions` 표(T-165) | 채우지 않는다. 기존 조문의 언급은 찾기(조문 하나·규정 전체)를 다시 돌려야 생기고, 그 전까지 확인 필요 알림(T-240)과 입법 동향 맞추기(T-242)는 언급으로는 그 회사에 닿지 않는다. 그래서 배포 때 마이그레이션 뒤 모든 회사의 기존 조문을 한 번 훑는다(2026-12-21, T-249 — 런북 7-5 2-1a, `scripts/oracle/law-find-backfill.sh` 가 api 컨테이너에서 `node dist/law-links/law-find-backfill.cli.js` 를 돌린다. 알림·개정 후보는 만들지 않는다) |
| 2 | `20261219231000_law_link_suggest_source` | `law_links` 에 `suggest_source`·`suggest_detail`·`confirm_method`(T-166) | `suggest_source` 는 신뢰도가 있으면 `pattern`, 없으면 `person`(신뢰도는 자동 추천만 쓴다). `confirm_method` 는 확정된 연결만 `single`(한꺼번에 확정은 이 판부터 생겼다), 추천·반려는 비워 둔다. `suggest_detail` 은 비워 둔다 — 그래서 마이그레이션 직후에는 반영 전 추천을 명시 인용으로 보지 않아 한꺼번에 확정되지 않는다. 2-1a 의 일괄 찾기나 규정 화면의 찾기가 같은 인용을 다시 찾으면 그 인용의 값으로 채운다(2026-12-21, T-249 — 3.3 `LawLink`). 채운 값이 명시 인용이면 한꺼번에 확정 대상이 되고(확정 때 지금 글로 다시 잰다), 범위·열거 등이면 하나씩 확정한다. 근거 문구를 고쳤거나, 그 인용이 지금 찾기가 읽는 판·메모에 없거나(승인 전 초안에만 있던 인용 포함 — T-156), 이름과 조 번호 사이에서 줄이 바뀐 글이거나, 법령에서 사라진 조항(T-124)에 걸린 추천은 채워지지 않고 하나씩 확정한다 |
| 3 | `20261219232000_regulatory_trends` | 입법 동향 표 다섯(T-241·T-242) — 공용 셋(`regulatory_documents`·`regulatory_change_events`·`regulatory_ingestion_runs`)과 회사별 둘(`regulatory_watch_keywords`·`regulatory_review_items`) | 새 표다. 첫 수집이 문서를 채운다(30일 밖의 지난 문서는 변경 기록 없이 저장만) |
| 4 | `20261219233000_regulatory_plenary_date` | `regulatory_documents.plenary_date` | 칸만 더한다(채우는 문장 없음) |
| 5 | `20261219234300_regulatory_item_stage_seen` | `regulatory_review_items.stage_seen_at` | 표시했거나 사람이 고친 적이 있는 항목(`stage_changed_at` 이 있거나 `updated_at > created_at`)만 `GREATEST(stage_changed_at, updated_at)` 로 채운다 — 이 칸 전에 알린 변경을 다시 알리지 않게. 만든 뒤 손대지 않은 항목은 비워 둔다(만든 때가 기준) |
| 6 | `20261221020000_regulatory_item_document_index` | `regulatory_review_items(document_id)` 색인 | 색인만 만든다(자료는 바뀌지 않는다). 표가 비어 있거나 작을 때라 잠깐이면 끝난다 |

운영처럼 3~5 를 한 번에 반영하면 검토 항목 표가 방금 만들어져 비어 있으므로 5 가 채울 행은 없다. 5 의 채우기는 앞 마이그레이션까지 반영된 개발·시험 DB 에서만 행을 바꾼다. 반영 전 행을 채우는 마이그레이션은 2 와 5 둘뿐이다.

## 4. 참고
- 모든 타임스탬프는 `createdAt`(default now) / `updatedAt`(@updatedAt) 패턴 일관 적용
- 테넌트 격리는 각 모델의 `tenantId` FK(대부분 `onDelete: Cascade`)로 이루어지며, DB 레벨 Row-Level Security는 적용되어 있지 않음 — 애플리케이션 코드가 매 쿼리에 `tenantId` 필터를 직접 걸어야 함 (누락 시 테넌트 간 데이터 노출 위험, [15_보안검토서](../15_보안검토서/보안_검토서.md) 참고)
- 스키마 변경 이력은 2026-08-02 baseline으로 스쿼시되어 마이그레이션 파일 2건(`00000000000000_init`, `00000000000001_enable_pgbigm`)만 남아 있음 — [04_시스템아키텍처](../04_시스템아키텍처/시스템아키텍처.html) 7절 참고

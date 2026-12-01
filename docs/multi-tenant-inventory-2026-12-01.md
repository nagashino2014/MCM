# 멀티 테넌트 MT-0 인벤토리 결과 (2026-12-01, 정적 분석 1차)

> 계획서: [multi-tenant-ecocnm-blueprint.md](multi-tenant-ecocnm-blueprint.md) §4 MT-0.
> 범위: **정적 분석만** — 마이그레이션 SQL 384개(`infra/aws/NNN_*.sql`)와 앱 코드 2,257개 파일. DB에 접속하지 않았다.
> 스테이징에서만 확인할 수 있는 항목(§6)은 읽기 전용 조회문을 준비했고 **아직 실행하지 않았다**.

## 0. 산출물 (다시 만들 수 있음)
| 파일 | 내용 | 다시 만들기 |
|---|---|---|
| `infra/aws/ops/tenant/scan-migrations.mjs` → `schema-inventory.json` | 표·열·PK·UNIQUE(부분 고유 포함)·FK·함수·뷰·트리거 | `node infra/aws/ops/tenant/scan-migrations.mjs` |
| `infra/aws/ops/tenant/build-registry.mjs` → `infra/aws/ops/tenant-table-registry.json` | **표 분류 등록부 초안**(T/P/G/S, 키 처리, 시드·재무·기능 꺼짐 표시, 사람 참조 열) | `node infra/aws/ops/tenant/build-registry.mjs` |
| `infra/aws/ops/tenant/scan-code.mjs` → `code-inventory.json` | `ON CONFLICT` 대상 대조, 모듈 캐시, 풀 직접 사용, 하드코딩, 계약 분류 이름 분기, 내부 틱 | `node infra/aws/ops/tenant/scan-code.mjs` |
| `infra/aws/ops/tenant/staging-catalog-readonly.sql` | 스테이징 읽기 전용 점검(§6) | 미실행 |

정적 파서 한계: `DO $$ … EXECUTE format(…)`로 동적으로 만든 객체는 놓칠 수 있다 → §6의 4번(실제 표 목록)과 차집합으로 보완한다.

## 1. 표 분류 초안
| 등급 | 수 | 내용 |
|---|---|---|
| T 회사 소유 | 403 | 기본값. 그중 398개는 규칙상 기본 T(`review-default`) — 접두어 단위로 훑어 확정 |
| P 그룹 공유 | 43 | `facility_*` 29·`sales_*` 7·`facilities`·`permits`·연락처 가져오기 4·intel 사업장 후보·사업 연결 |
| G 공용 참조 | 27 | 통합허가 업종·허가 규모, 나라장터 원본 3, 법정 기준(소득세·법인세·연말정산·상각률·간주임대료 이자율), AI 단가, 권한 키 카탈로그, 확장자 카탈로그, 경로 캐시, 노임단가, intel 원천 문서·수집 상태·임베딩·지표, 스크래퍼 설정·로그 |
| S 플랫폼 | 6 | 메일 도메인·주소 원장·별칭(§6-3), AWS 이관 작업, 연동 감시 2 |
| 전체 | **479** | (정적 파싱 기준. 앞서 계획서의 "482"는 grep 중복·삭제 표 포함 수치) |

검토 표시(`review`) 11개 — 사용자·담당자 판단이 필요한 경계:
- **intel 사업·신호 4개**(`intel_projects`·`_events`·`_project_signals`·`intel_signals`): 공공 추출물이지만 KESI 부서·사용자·사업장 FK를 물고 있어 **T로 둠**. 상용화 때 원천(G)/평가(T) 분리.
- `facility_service_categories`: 사업장별 거래 유형이면 회사마다 다르므로(에코씨앤엠=기술진단) **T로 둠**.
- `contact_import_batches`(연락처 가져오기 묶음): 결과는 공유 연락처로 들어가므로 P로 둠. 작업 이력만이면 T.
- `quote_labor_rates`(노임단가): 공표 단가라 G로 둠. 회사가 고쳐 쓰면 T.
- `intel_embeddings`, `scraper_sources`, `integration_health/heartbeats`: 회사별 데이터가 섞이는지 확인 후 확정.

**P(그룹 공유) 확인 권장**: `sales_projects`(영업건) 등 `sales_*` 7개는 결정 1("사업장·연락처·영업 정보 그룹 공유")에 따라 P로 분류했다. KESI 영업 파이프라인(통합허가 영업건 등)이 에코씨앤엠 화면에도 보이게 된다는 뜻이므로, 이 범위가 의도와 맞는지 확인이 필요하다.

## 2. 키 정리 (MT-3 대상)
### 2-1. 복합 PK로 바꿀 표 — 56개
- **코드가 ID 문자열을 직접 쓰는 시드 표 8개**: `approval_forms`·`approval_form_versions`·`approval_form_actions`·`approval_form_folders`·`approval_line_templates`(결재 양식 `frm-*` **28종이 34개 파일**에 상수로 등장), `permission_templates`(`tpl-*` **13종·10개 파일**), `contract_service_types`·`subtypes`.
  → 두 회사에 같은 ID(`frm-quotation` 등)가 있어야 코드를 그대로 쓸 수 있으므로 **`(tenant_id, id)` 복합 PK**. 이 표들을 가리키는 FK(approval_forms 4·permission_templates 3 등)도 복합 FK로 바꾼다.
- **자연 키 PK 48개**: 설정 키(`ai_settings`·`intel_settings`·`mail_settings`·`regulatory_filing_settings`·`approval_notify_settings` …), 연도·기간(`yearend_rule_policies`·`bonus_period_settings`·`fiscal_closings`…), 코드(`journal_accounts.account_code`·`expense_categories`·`leave_types`·`todo_work_types`·`semantic_concepts`·`metric_definitions`·`quote_situation_codes`…), 채번(`doc_no_sequences`·`doc_no_pool`), 근태 원본(`adt_attendance_raw (e_idno, d_date)`·`attendance_daily/weekly`), 휴무일(`company_holidays`·`company_annual_holidays`) 등.
- 부서·직급·직원처럼 **새 회사가 무작위 ID로 새로 만드는 표는 바꾸지 않는다**(KESI 시드 ID `sales-management` 등은 KESI 행으로 남음). 단, 코드에 KESI 부서 ID가 **14곳** 박혀 있다(`lib/bonus/shared.ts` 성과급 본부 매핑 등) → §6-1과 같은 방식(부서 행 속성)으로 옮길 대상.

### 2-2. 회사/그룹 범위로 바꿀 고유 키 — 49개
대표: `users.email`·`users.login_id`(사번 — 회사 단위 유일), `employee_profiles.employee_no`·`adt_emp_no`, `positions.position_name`, `contract_service_types.label`, `quotations.quote_no`·`official_letters.letter_no`(문서번호), `bank_accounts.account_no`·`card_registry.card_num`·`bank/card_transactions.dedup_key`, `tax_invoices.mgt_key`·`hometax_tax_invoices.nts_send_key`, `vat_returns (기간)`·`payroll_ledgers (연월·종류)`, `mobile_push_tokens.expo_token`, `chat_rooms.dm_key`, P 표의 `permits.decision_no`·`contact_import_rows.dedupe_key`·`facility_merge_exclusions`.

### 2-3. 일부러 전역 유일로 두는 키
`mailboxes.address`·`local_part`, **`users.email_local`**(메일 주소 앞자리 — 두 회사가 `@koensain.com` 공용이므로 전체에서 하나). → 이재영 전무이사의 에코씨앤엠 **관리 전용 계정은 `email_local`을 비운다**(같은 앞자리를 두 계정이 가질 수 없음, 메일함도 없음). 무작위 토큰(`password_reset_tokens.token_hash`·`mail_large_attachments.token`)도 전역 유지.

### 2-4. 앱 코드의 `ON CONFLICT` — 298곳
| 판정 | 곳 | 처리 |
|---|---|---|
| **바꿔야 함** | **91** | 대상 열에 `tenant_id`/`group_id`를 붙인다. 목록: `code-inventory.json` `onConflict.needChange` (예: `lib/approval/docs.ts` 채번 5곳, `lib/barobill/sync.ts` 은행·카드 4곳, `lib/intel/collect-*` 신호 9곳, `lib/adt/*` 근태 5곳) |
| PK 대리 키·대리 키 포함 고유 | 155 | 그대로 |
| 대상 없는 `DO NOTHING` | 20 | 그대로 — 단, 가려진 행(RLS)과 충돌하면 조용히 무시되므로 고유 키를 범위화하면 해결 |
| G/S 표·전역 유지 | 24 | 그대로 |
| 동적 SQL 등 판별 불가 | 8 | 사람이 확인 |

⚠ RLS와 `ON CONFLICT … DO UPDATE`: 충돌한 행이 다른 회사 행이라 **보이지 않으면 오류**가 난다. 그래서 고유 키 범위화(MT-3)는 RLS 엄격 전환(MT-4) **전에** 끝나야 한다.

## 3. ⚠ 재무 설치 계약 — 계획 수정이 필요한 발견
재무 기능은 7개 정의 계약(`frontend/lib/finance/*-definition-contract.json`)과, 같은 내용을 박아 둔 DB 검사 함수(`finance_assert_*_definitions`, 229~264)로 **설치 상태를 지문처럼 고정**한다. 앱은 쓰기 전에 이 검사 함수를 불러 증명이 맞지 않으면 재무 쓰기를 막는다(331 외래키 사고와 같은 장치).

| 고정 내용 | 범위 |
|---|---|
| 표 구조: **열 목록·순서(position)·기본값·NOT NULL·인덱스·트리거·제약·규칙** | 49개 표(`audit_log` 포함) |
| 관계 속성: **`rowSecurity:false`·`forceRowSecurity:false`·`policies:[]`** | 74개 표(`audit_log` 포함) |
| 함수 정의(본문 포함) | 177개 함수(앱 함수 188개 중) |

따라서 계획서의 "재무 표는 열 추가만 하면 안전"은 **틀렸다.** 재무 표에 `tenant_id` 열을 더하거나, 고유 인덱스를 바꾸거나, RLS를 켜면 **그 즉시 재무 쓰기가 전면 중단**된다. 특히 `audit_log`가 계약에 들어 있어, 모든 기능이 쓰는 감사 로그도 같이 묶인다.

대응(계획서 MT-F 신설):
- 재무 표 74개(+`audit_log`)는 MT-1·MT-3·MT-4의 일반 일괄 작업에서 **빼고**, 별도 회차 **MT-F "재무 설치 계약 개정"** 에서 한꺼번에 처리한다.
  1. 리허설 DB(스테이징 스키마 사본)에서 열 추가·키 범위화·RLS를 적용한 뒤, 그 상태로 **새 계약(JSON + 검사 함수)을 다시 뽑는다**. 함수 본문은 바꾸지 않는다(RLS가 회사 범위를 처리하므로 본문 수정 불필요 — 리허설로 확인).
  2. 구조 변경 + 새 검사 함수 = SQL 1회차, 새 계약 JSON = Next 배포 1회 — **같은 점검 시간대에 연달아** 적용한다(그 사이 재무 쓰기 잠시 중단, 조회는 가능).
  3. 재무 쓰기 경로 회귀 시험(전표·부가세·카드·계산서 발행) 후 재개.
- 순서상 MT-F는 MT-4(일반 표 RLS) 뒤, 에코씨앤엠이 재무를 쓰기 전이다. **에코씨앤엠 개설(MT-5)을 MT-F보다 먼저 하려면 에코씨앤엠의 재무 기능을 MT-F 완료까지 끈 채로 연다**(기능 스위치) — 일정 결정 필요(§7).
- `audit_log`는 MT-F에 묶이므로, MT-F 전까지 감사 로그는 회사 구분 없이 쌓인다 → 화면의 감사 로그 조회에 임시로 행위자 소속 회사 필터를 둔다(MT-2).

## 4. 앱 코드 점검
| 항목 | 결과 | 처리 단계 |
|---|---|---|
| 회사 데이터 모듈 캐시 | **5곳**: `lib/ai/budget.ts`(`gateCache`·`orgPctCache`), `lib/ai/settings.ts`, `lib/contracts/service-categories-server.ts`(+전역 스냅샷), `lib/intel/briefing-scheduler.ts`. 나머지(AI 단가·통합허가 업종·SVG·큐 주소)는 공용 | MT-2 테넌트별 키 |
| 풀 직접 사용 | 1곳: `scraper/lib/facility-quality/postgres.ts`(시설 품질 워커, `mcm_worker`) — P 표만 쓰므로 `app.group_id` 설정 추가 | MT-2 |
| 회사명 하드코딩 | "한국환경안전연구원" **34곳·27개 파일** | MT-2 테넌트 프로필 |
| 고정 ID 문자열 | `frm-*`·`tpl-*` 32종 | §2-1 복합 PK로 코드 수정 없이 유지 |
| KESI 부서 ID 하드코딩 | 14곳(성과급 본부 매핑 등) | MT-3 부서 속성으로 이동(에코씨앤엠은 성과급 꺼짐이라 출시 차단 요인 아님) |
| 계약 대분류 이름 등장 | 37개 파일·97곳(상한 — 화면 표시 문자열 포함). 계획서 §6-1의 9곳이 실제 분기, 나머지는 표시·제안서 문구 | MT-3 §6-1 |
| 세션 없는 내부 라우트 | 16개(`/api/internal/*`: 틱 12 + ADT 이벤트 적재·고시 적재·조직도 스냅샷·입찰 알림 시험) | MT-2 테넌트 순회 |

## 5. 그룹 공유(P) ↔ 회사(T) 교차 참조
- **P → T FK 20개**: 사업장·영업 행의 작성자·담당자(`users`·`employee_profiles`)·부서·계약(`sales_projects.contract_id` 등). FK 검사는 RLS와 무관하게 동작하므로 저장은 되지만, 화면에서는 상대 회사 사람 이름이 안 보인다 → 계획서 §3-3 그룹 직원 목록으로 표시.
- **T → P FK 18개**: 계약·견적 단가표·회사소개서 고객사·할 일 보드·업무계획이 공유 사업장을 가리킴 — 의도한 구조. 사업장 삭제 검사는 그룹 전체 참조 함수로(§3-3).
- G/S → T/P FK 11개: 대부분 `created_by`·`updated_by`(사용자). `permit_scales.permit_id → permits(P)`는 G가 P를 가리키는 역방향 — `permit_scales`를 P로 옮길지 MT-0 2차에서 확인.
- 사람 참조 열이 있는 표 **281개** — 소속 이동 도구(§6-2)의 "이력/살아 있는 역할" 분류 근거(등록부 `personColumns`).

## 6. 스테이징에서 확인할 것 (읽기 전용, 미실행)
`infra/aws/ops/tenant/staging-catalog-readonly.sql` — 모두 SELECT, 접속 시 읽기 전용 트랜잭션 강제, 개인 이름은 파일에 없고 실행 때 변수로 넘김.
1. Aurora PostgreSQL 버전(뷰 `security_invoker`는 15+ — 재무 계약은 `postgresMajor: 17`로 고정돼 있어 17로 추정)
2. `mcm_app`·`mcm_worker`·`adt_writer` 역할의 `BYPASSRLS`·`SUPERUSER` 여부, 실제 접속 역할
3. 표 소유자 분포 — 앱 역할이 소유자가 아니어야 RLS가 걸린다(265: `ownershipTransfer: deferred`)
4. 실제 표 목록·행 수·크기 — 정적 인벤토리 차집합, `tenant_id` 인덱스 대상 선별
5. 실제 고유 인덱스 정의 — §2 대조
6. 뷰 옵션 — `ai_usage_daily`(T 표 위의 뷰)는 `security_invoker` 필요
7. SECURITY DEFINER 함수(정적 분석상 0개)
8. 재무 검사 함수 목록 — MT-F 기준선
9. 고정 시드 ID 실재 수
10. 인사 기록 없는 계정 수 — 관리 전용 계정이 깨뜨릴 화면 추정
11~13. 소속 이동 대상 4명의 계정·메일함·**회사소개서 게재 상태**·KESI "살아 있는 역할"·남길 급여/근태/휴가 기록 유무

## 7. 계획서에 반영한 수정 · 결정이 필요한 것
반영(계획서 갱신): MT-F 신설, MT-1/3/4 범위에서 재무 74표·`audit_log` 제외, 고정 ID 복합 PK 전략, `email_local` 전역 유지·관리 전용 계정 메일 없음, `ON CONFLICT` 91곳, 캐시 5곳, 내부 라우트 16개, 일정 +1주.

결정 필요:
1. **에코씨앤엠 재무 개시 시점** — (권장) 에코씨앤엠은 MT-5에서 재무를 끈 채 먼저 열고 MT-F 완료 후 켠다 / MT-F까지 끝낸 뒤 한 번에 연다(약 1~1.5주 늦어짐).
2. **영업건(`sales_*`) 공유 범위** — 결정 1대로 그룹 공유(P) / 영업건·영업 활동은 회사별(T)로 두고 사업장·연락처만 공유.

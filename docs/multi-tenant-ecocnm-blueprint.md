# 멀티 테넌트 전환 + (주)에코씨앤엠 사업장 계정 구축 계획 (2026-12-01)

> 상태: **계획 확정(2026-12-01, §9 결정 전부 완료)** — 코드·DB 변경 없음. 다음은 MT-0부터 착수한다. (12-01 MT-0 1차 결과 반영: 재무 계약 → MT-F 신설·[인벤토리](multi-tenant-inventory-2026-12-01.md) / 12-01 반영: 결정 1 사업장 정보 그룹 공유, 에코씨앤엠 계약 대분류 '기술진단' 단일 §6-1, 권오종 부사장 에코씨앤엠 소속 변경·KESI 회사소개서 게재 유지 §6-2, 회사별 ADT 근태 수집기 §6-4, 결정 3 기능 범위 권장안·기능 스위치 1단계 도입 §6)
> 목표 두 가지를 한 번에 설계한다.
> 1. 자회사 **(주)에코씨앤엠**을 한국환경안전연구원(KESI)과 데이터가 완전히 분리된 별도 사업장 계정으로 운영하고, **로그인 화면의 목록 상자**에서 회사를 골라 들어간다.
> 2. 향후 **상용화(SaaS)** 를 위해 "회사 2개 하드코딩"이 아니라 **테넌트 N개를 받는 구조**를 이번에 깔아 둔다. 에코씨앤엠은 그 구조의 첫 번째 추가 테넌트(파일럿)다.

---

## 1. 현재 구조 조사 결과 (2026-12-01, main `41d0fe7f`)

| 항목 | 현황 | 멀티 테넌트 관점 |
|---|---|---|
| 회사 구분 | DB·코드 어디에도 테넌트/회사 열이 없다. `legal_entities`(003)는 021·022에서 거래처 사업장(`facilities`)으로 흡수·삭제됨 | 완전 단일 회사 구조 |
| 표 수 | `infra/aws/*.sql` 385개 마이그레이션, 표 **479개**(MT-0 정적 파싱, 삭제 표 제외 — intel 32·vat 30·finance 29·facility 29·contract 23·approval 23·catalog 21·mail 19 …) | 표마다 소속(테넌트/공용) 분류 필요 |
| DB 접근 | 앱 코드는 `frontend/lib/db.ts` 의 `getDb()`·`withDbWrite()`·`withDbRead()` **한 곳**을 거친다(469개 파일이 import). 별도 풀은 `lib/db-postgres.ts`(사용처 1곳)·`scripts/*.mjs` 점검 스크립트 | **단일 관문** → 여기서 테넌트를 주입하면 대부분의 SQL을 고치지 않아도 된다 |
| DB 역할 | 265에서 런타임 역할 `mcm_app`(앱)·`mcm_worker`(시설 품질 워커)·`adt_writer` 분리, 마이그레이션은 소유자 역할로 실행 | `mcm_app`이 표 소유자가 아니므로 **RLS(행 수준 보안)가 그대로 적용**된다 |
| 고유 제약 | `UNIQUE` 약 242곳, 코드의 `ON CONFLICT` 294곳. 로그인 키 `users.email`(실제로는 사번)이 전역 UNIQUE | 자연 키는 `(tenant_id, …)`로 바꿔야 하고, 그 키를 쓰는 `ON CONFLICT` 대상도 같이 바뀐다 |
| 고정 ID 행 | 회사 프로필 `profile_id='default'`(단일 행), 권한 템플릿 `tpl-*`, 설정 `setting_key='bid_notify'` 등 시드 행 | 테넌트마다 같은 ID가 필요 → 복합 PK 또는 ID 재발급 |
| 로그인 | next-auth v5 Credentials(`lib/auth/config.ts`), JWT에 `userId·role·perms`. 화면 `app/(auth)/login/page.tsx`. 모바일은 `/api/mobile/auth/login`·`refresh`(`lib/auth/mobile-token.ts`) | JWT에 `tenantId` 추가, 로그인·아이디 찾기·비번 재설정·모바일 로그인에 회사 선택 추가 |
| 백그라운드 | `instrumentation.ts`의 12개 틱(`/api/internal/*-tick`: 입찰 알림·수집, 결재 리마인드, 메일 수신·가져오기, 파일 보존, 카드 전표, AI 예산, 할 일, 회사소개서, 연동 감시, intel 브리핑) + EventBridge 고정 revision 배치(ADT·intel, 현재 754) + 시설 품질 워커 | 세션이 없으므로 **테넌트를 명시적으로 순회**해야 한다 |
| 파일 | S3 `MCM_STORAGE_BUCKET` 참조 34곳, 메일 수신 `MAIL_INBOUND_BUCKET` | 키 접두어로 테넌트 구분 |
| 회사별 외부 연동 | 환경변수로 단일 회사 고정: `BAROBILL_CORPNUM/CERTKEY/ID/INVOICER_EMAIL`, `MAIL_DOMAIN`, `BID_NOTIFY_EMAIL_FROM`, `SOLAPI_SENDER/KAKAO_*`, CODEF·ADT 자격 | 테넌트별 연동 설정 표로 이동 |
| 회사명 하드코딩 | "한국환경안전연구원" 문자열 **31곳**(급여명세서·견적 PDF/XLSX·공문·메일 서명·인증서·성과급 발송·설문 기본값·회사소개서·제안서 프롬프트 등) | 테넌트 프로필에서 읽도록 교체 |
| 메모리 캐시 | 모듈 전역 캐시·스냅샷 변수가 있는 파일 33개. 다수는 HWPX·PDF 템플릿·공휴일·날씨 등 회사 무관 자료지만, **계약 분류(`service-categories-server.ts`의 `cache`·`setContractServiceSnapshot`)·AI 설정/예산·바로빌 클라이언트·메일 수신·intel 브리핑 스케줄러**는 회사 데이터를 프로세스 전역에 캐시한다 | 회사 데이터 캐시는 테넌트별 키로 바꿔야 한다(MT-2) — 안 그러면 한 회사의 분류 목록이 다른 회사 화면에 뜬다 |
| 계약 대분류 | DB 표 `contract_service_types`·`contract_service_subtypes`(348)가 원천, 관리 화면 `/admin/contract-service-categories`. KESI 5종(통합허가·장외&화관법·HAPs·ESG탄소중립·기타)은 `lock_reason`으로 이름 고정. 표가 비면 코드 기본 목록(KESI 5종)으로 대체 | 표 자체는 회사별 분리가 쉽다. 단 **대분류 이름에 묶인 코드 매핑 9곳**과 "비면 KESI 목록" 대체 동작이 걸림(§6-1) |
| 에코씨앤엠 흔적 | 181 임대 시드에 '주식회사 에코씨앤엠'(사업자 1678602886, 1202호), 메일 서명 접두어 예시, 회사소개서 연구소 문구. 직원 중 권오종·조상현·오동희·장주한이 에코씨앤엠 소속(11-05 일괄 등록에서 제외) | 두 회사 겸직·소속 이동 인원 존재 |

---

## 2. 방식 선택 — 공유 DB + `tenant_id` + PostgreSQL RLS (권장)

| 안 | 내용 | 장점 | 단점 | 판정 |
|---|---|---|---|---|
| A. 배포 분리 | 에코씨앤엠용 ECS 서비스·DB를 하나 더 띄우고 로그인 목록 상자는 다른 주소로 보냄 | 코드 변경 최소, 격리 확실 | 배포·마이그레이션·배치·비용이 회사 수만큼 늘어남. 상용화 시 고객마다 인프라 1벌 → 운영 불가 | ✗ (상용화 목표와 충돌) |
| B. 스키마 분리 | 같은 DB에 회사별 스키마, 요청마다 `search_path` 전환 | 기존 SQL 그대로, 격리 양호 | 385개 마이그레이션·재무 설치 계약 검사를 스키마 수만큼 반복 적용. 공용 자료(KSIC·IEPS 등) 교차 조회가 번거로움. 테넌트 수백 개에서 카탈로그 비대 | △ |
| **C. 공유 표 + `tenant_id` + RLS** | 모든 업무 표에 `tenant_id` 열, `mcm_app`에 RLS 정책, 요청마다 `app.tenant_id` 세션 변수 설정 | **마이그레이션 1벌**, SaaS 표준 구조, 열 기본값을 `current_setting('app.tenant_id')`로 두면 **INSERT·SELECT 문 대부분을 고치지 않는다**. WHERE 누락이 있어도 DB가 막아 주는 안전망 | 고유 키·`ON CONFLICT`·시드 ID 정리가 필요, 연결 풀 변수 관리 주의 | **✓ 권장** |

C안의 핵심 원리:

```sql
-- 업무 표마다
ALTER TABLE contracts ADD COLUMN tenant_id text NOT NULL DEFAULT 'kesi';      -- MT-1: 상수 기본값(메타데이터만 바뀌어 즉시 끝남)
ALTER TABLE contracts ALTER COLUMN tenant_id
  SET DEFAULT current_setting('app.tenant_id');                              -- MT-4: 세션 테넌트가 자동 기입(미설정이면 INSERT 실패 = 안전)
ALTER TABLE contracts ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON contracts
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
```

- `mcm_app`은 표 소유자가 아니고 `BYPASSRLS`도 없어야 한다(MT-0에서 확인). 마이그레이션·운영 점검용 소유자 역할은 RLS를 우회하므로 운영 SQL 실행 시 주의 문구를 런북에 남긴다.
- 세션 변수가 없으면 `current_setting(..., true)` = NULL → **아무 행도 안 보이고, 쓰기는 실패**한다(fail-closed). 테넌트 누락 버그가 "남의 회사 데이터 노출"이 아니라 "빈 화면/오류"로 나타난다.

---

## 3. 표 분류 체계

모든 표를 아래 넷 중 하나로 등록한다. 등록부: `infra/aws/ops/tenant-table-registry.json`(신규). **미등록 표가 있으면 실패하는 검사**(`npm run test:tenant-registry`)를 둬서 이후 새 표도 반드시 분류되게 한다.

| 등급 | 의미 | 예시 | 처리 |
|---|---|---|---|
| **T (테넌트 소유)** | 회사의 업무 데이터 | 직원·조직·권한, 결재, 계약·견적·제안서, 재무·부가세·급여·근태, 메일·대화·할 일·일정, 파일함, 회사 프로필, AI 사용량, 연동 설정 | `tenant_id` + RLS |
| **P (그룹 공유)** | 같은 그룹 회사들이 함께 쓰는 영업 자산 | 사업장 마스터(`facilities` 및 하위 표)·사업장 담당자 연락처·영업 정보(범위는 MT-0에서 확정) | `group_id` + RLS(그룹 단위), 행마다 `created_tenant_id`·`updated_tenant_id` 기록 |
| **G (공용 참조)** | 공공·외부에서 수집한 회사 무관 자료 | KSIC, `permit_industries`·`permit_scales`, 공휴일, `dart_corp_codes`, IEPS 원본 수집물, intel 원천 문서(`intel_source_documents*`)·공공 입찰공고 원본 | `tenant_id` 없음, `mcm_app`은 읽기 위주 |
| **S (플랫폼)** | 테넌트 자체를 관리하는 표 | `tenants`, `tenant_groups`, `tenant_features`, `tenant_integrations`, 메일 주소 원장(§6-3), 플랫폼 운영자, 마이그레이션 기록 | RLS 없음(주소 원장은 조회 함수로만), 플랫폼 관리 화면만 접근 |

### 3-1. 테넌트 그룹 (2026-12-01 결정: 사업장 정보는 그룹 공유)
- 테넌트 위에 **그룹** 층을 둔다: `tenant_groups(group_id, name)`, `tenants.group_id`. KESI·에코씨앤엠은 같은 그룹 `'kesi-group'`.
- 상용화 시 고객사 1곳 = 그룹 1개(자회사가 있으면 그룹 안에 테넌트 여러 개). 그룹이 곧 **계약·과금 단위**가 되므로 SaaS 모델과도 맞는다.
- DB 세션 변수는 `app.tenant_id`와 `app.group_id` 두 개를 설정한다. 그룹은 로그인 시 서버가 `tenants`에서 읽어 JWT에 넣으며, 사용자가 바꿀 수 없다.

```sql
-- P 표(그룹 공유) 정책
ALTER TABLE facilities ADD COLUMN group_id text NOT NULL DEFAULT 'kesi-group';
CREATE POLICY group_shared ON facilities
  USING (group_id = current_setting('app.group_id', true))
  WITH CHECK (group_id = current_setting('app.group_id', true));
```

### 3-2. 분류 원칙
- **사업장 마스터(`facilities` 및 하위 표 29개)**: IEPS 공공 허가 정보 + 영업 정보가 한 표에 섞여 있지만, 그룹 공유로 결정됐으므로 **표를 쪼개지 않고 통째로 P 등급**으로 둔다. 에코씨앤엠은 개설 즉시 KESI가 쌓아 온 사업장·연락처·영업 정보를 그대로 본다(복사 없음).
- **사업장에 매달린 회사별 업무는 T**: 계약·견적·착수계/준공계·세금계산서·입금 등은 회사 소유(T)이고, 공유 사업장을 `facility_id`로 참조한다. 즉 "누구와 거래하는지"는 그룹이 함께 보고, "얼마에 무슨 계약을 했는지"는 각 회사만 본다.
- **영업건·영업 활동·영업 담당자(`sales_*` 7표)는 P 확정(12-01 결정 8).** 그 밖에 P/T 경계가 애매한 표(MT-0에서 판정): 사업장 메모·영업 현황 KPI·사업장 계약 유형(`facility-contract-types`)·주소록(`contact_*`)·연락처 가져오기 이력. 판정 기준은 "다른 그룹사 직원이 이 사업장을 영업할 때 알아야 하는 정보인가".
- 공공 허가 정보 층(G)과 그룹 영업 층(P)의 분리는 그룹 밖 고객사가 생길 때(MT-6) 한다. 그때 IEPS 유래 필드를 G로 빼고 P에는 그룹 고유 정보만 남긴다.

### 3-3. 그룹 공유가 만드는 추가 과제
| 과제 | 원인 | 대응 |
|---|---|---|
| 사업장 삭제·병합 시 다른 회사 참조 누락 | 삭제 막기(PR #199)는 계약 참조를 세는데, RLS 때문에 KESI 사용자는 에코씨앤엠 계약을 못 본다 → 에코씨앤엠 계약이 걸린 사업장을 지울 수 있게 됨 | 참조 검사는 그룹 전체를 세는 소유자 권한 함수 `facility_group_references(facility_id)`(건수·회사명만 반환, 내용 비공개)로 교체. `department-references.ts`처럼 참조 목록을 한 곳에 둔다 |
| 공유 표에 찍힌 직원 이름이 안 보임 | 영업 담당자·최종 수정자 `user_id`는 T 표(`users`)를 가리키는데 다른 회사 직원 행은 RLS로 숨겨짐 | 그룹 내 직원 표시용 최소 디렉터리(`user_id`·이름·회사명·재직 여부만)를 소유자 권한 함수/뷰로 제공. 연락처·사번 등은 노출 안 함 |
| 누가 고쳤는지 혼동 | 두 회사가 같은 행을 수정 | P 표에 `created_tenant_id`·`updated_tenant_id` 열, 감사 로그(`audit_log`, T)에는 각 회사 기록이 남음. 화면에 "에코씨앤엠 ○○○ 수정" 표시 |
| 수정 권한 범위 | 공유 자산을 상대 회사가 망칠 수 있음 | 권한 키는 기존(`facility.*`) 그대로 쓰되, 삭제·병합은 "행을 만든 회사의 권한자" 또는 그룹 관리자만(정책은 MT-0에서 확정) |
| 고유 키 | 사업자번호·IEPS 사업장 코드 중복 방지 | P 표의 자연 키는 `(group_id, …)` 복합 고유 |
| 영업 발굴(intel)이 만드는 사업장 후보 | intel 결과가 사업장 마스터로 승격됨 | 승격 결과는 P(그룹 공유), intel 신호·평가는 T |
- **intel(영업 발굴)**: 원천 수집물(G)과 회사별 신호·평가·브리핑(T)으로 나눈다. 1단계에서 에코씨앤엠은 intel을 끈 상태(§6 기능 스위치)로 시작해도 된다.
- **`adt_*`(근태 원본)**: 회사별 ADT 계정 → T. 에코씨앤엠이 ADT를 안 쓰면 비어 있을 뿐.

---

### 3-4. 그룹사 직원의 영업 참여 (2026-12-01 사용자 설명: 권오종 부사장이 KESI 영업에도 일부 관여)
영업건을 그룹 공유(결정 8)로 한 이유가 이것이다. 에코씨앤엠으로 옮긴 권오종 부사장이 **KESI 영업건의 담당자·참여자로 지정되고, 영업 활동을 기록**할 수 있어야 한다. 소속 이동 도구가 `user_id`·`employee_id`를 그대로 유지하므로 이미 지정된 영업 담당·참여 기록은 끊기지 않는다. 다만 아래를 손봐야 한다.

| 지점 | 현재 | 문제 | 대응(단계) |
|---|---|---|---|
| 담당자·참여자 선택 조직도(`lib/sales/org-tree.ts`, 차장 이상 + `sales_assignees` 수동 등록) | 현재 회사 조직도(`OrganizationSnapshot`)에서 고름 | KESI 화면에서 에코씨앤엠 직원이 안 보여 지정 불가 | 조직도 아래에 **"그룹사" 묶음**을 붙여 그룹 직원 목록(§3-3 `group_member_directory`, 이름·회사·부서명·직급 서열)에서 고르게 한다(MT-3) |
| 영업 담당자 ↔ 영업 메뉴 권한 동기화(`lib/sales/staff-access.ts`, `tpl-sales-staff`) | `sales_assignees` → 직원 → 계정을 조인해 권한 부여 | KESI 문맥에서 돌면 에코씨앤엠 직원을 못 찾아 **에코씨앤엠 쪽 영업 메뉴 권한이 안 생김** | 동기화를 **그룹 안 모든 회사 문맥에서 각각** 실행 — 각 회사는 자기 직원에게만 자기 회사 권한을 준다(MT-2) |
| 참여 영업건만 보기 범위(`lib/auth/rbac.ts` participant, `sales_project_members`) | `employee_id`로 판정 | 유지된 `employee_id`로 그대로 동작 | 격리 시험에 포함(MT-4) |
| 영업 화면의 담당자·작성자 이름·부서 | `employee_profiles`·`departments` 조인 | 다른 회사 직원은 RLS로 가려져 이름이 빔 | 그룹 직원 목록으로 표시("에코씨앤엠 권오종 부사장")(MT-3) |
| 영업 알림(담당 지정·활동 등록 → 할 일·알림·푸시) | 알림 표(T)에 현재 회사 문맥으로 기록 | 받는 사람이 다른 회사면 알림이 KESI 쪽에 쌓여 본인이 못 봄 | 알림 기록은 **받는 사람의 회사 문맥으로** 쓴다(메일 회사 간 배달과 같은 방식)(MT-2) |
| 담당자 제외 이름 하드코딩(`ASSIGNEE_EXCLUDE_NAMES = ["한상순"]`) | 코드 상수 | 회사별 규칙이 아님 | 영업 담당 설정 데이터로 이동(MT-3) |
| 영업건이 계약으로 이어짐 | `sales_projects.contract_id` → 계약(T) | 계약 내용은 만든 회사만 봄(결정 5) | 그대로 — 상대 회사에는 "다른 그룹사 계약"으로만 표시 |

- 영업 실적의 성과급 반영은 KESI 성과급(에코씨앤엠은 꺼짐) 규칙을 그대로 따르며, 이번 범위에서 바꾸지 않는다.

## 4. 단계별 구현 계획

배포 원칙: **확장(expand) → 이주 → 수축(contract)**. 어느 단계에서 멈춰도 KESI 단독 운영이 그대로 돌아가야 한다. 각 단계는 별도 PR·별도 배포이며, SQL은 CLAUDE.md 규칙(멱등, 새 번호, `staging-apply-migrations.ps1 -Files a,b` 쉼표 구분, 적용 전 실제 스키마 전체 리허설)을 따른다.

### MT-0 인벤토리·리허설 (배포 없음, 약 3~4일)
1. **표 분류 등록부** 작성: 479개 표를 T/P/G/S로 분류하는 스크립트(마이그레이션 SQL 파싱 + 스테이징 `pg_class` 대조) → 사람이 검토해 확정.
2. **키 인벤토리**: T 표의 PK·UNIQUE 중 "자연 키"(사번, 문서번호, 연도+순번, `'default'` 단일 행, `tpl-*` 같은 고정 시드 ID)를 목록화. 무작위 ID(`crypto.randomUUID` 등) PK는 그대로 둔다.
3. **`ON CONFLICT` 294곳** 중 2번의 자연 키를 대상으로 하는 곳 목록화.
4. **채번(문서번호·견적번호·공문번호 등) 카운터 표** 목록화 → 테넌트별 카운터로 바꿀 대상.
5. **함수 175개·뷰 2개·트리거** 점검: 다른 표를 조회하는 함수가 RLS 아래에서도 맞게 동작하는지, 뷰는 `security_invoker`가 필요한지(Aurora PG 15 이상인지 확인), 재무 설치 계약이 영향받는지. → **MT-0 결과(12-01): 재무 계약은 49개 표의 열 목록·순서·인덱스·트리거·제약과 74개 표의 `rowSecurity:false`·정책 없음, 함수 177개를 고정한다 — 열 하나만 더해도 재무 쓰기가 멈춘다. 재무 표는 MT-F에서 계약 개정과 함께 처리**([인벤토리 §3](multi-tenant-inventory-2026-12-01.md)).
6. **`mcm_app`·`mcm_worker`·`adt_writer` 역할 속성** 확인(`rolbypassrls=false`, 표 비소유).
7. **스테이징 스키마 전체 복제본에서 MT-1·MT-3·MT-4 SQL 리허설**(메모리 "실제 앱 스테이징 스키마 리허설" 절차) + 대표 화면 쿼리 실행 계획 비교(`tenant_id` 선두 인덱스 효과).
8. **그룹 공유(P) 경계 판정**: §3-2의 애매한 표를 하나씩 판정하고, P 표를 참조하는 T 표(계약·견적·계산서 등)와 반대로 T 표를 참조하는 P 표(담당자 `user_id` 등) 목록을 만든다 → §3-3 대응 대상.
9. 산출물: 등록부 JSON, 키·충돌·채번·함수 점검표, P/T 참조 목록, 리허설 결과 — `docs/multi-tenant-inventory-<날짜>.md`.

### MT-1 기반 열 추가 (무해 단계, SQL만, 약 2일)
- `tenants` 표 신설: `tenant_id text PK`('kesi', 'ecocnm'), `display_name`, `legal_name`, `biz_reg_no`, `status`(active/suspended), `login_visible`, `sort_order`, `created_at`.
  - 'ecocnm'은 `status='provisioning'`, `login_visible=false`로 넣어 둔다(아직 안 보임).
- `tenant_groups` 표 신설(`'kesi-group'`), `tenants.group_id`.
- 모든 P 표에 `group_id text NOT NULL DEFAULT 'kesi-group'`, `created_tenant_id`·`updated_tenant_id text`(기존 행은 'kesi').
- 모든 T 표에 `tenant_id text NOT NULL DEFAULT 'kesi'`. P·T 모두 **FK는 달지 않는다**(대량 표 잠금 회피, 무결성은 RLS·기본값으로 보장).
- ⚠ **재무 계약 표 74개와 `audit_log`는 MT-1에서 제외**한다(열 추가만으로도 재무 설치 계약이 깨짐) → MT-F.
- `tenant_id` 선두 인덱스: 행 수가 많은 표만 선별(등록부에 표시). 대형 표는 `CREATE INDEX CONCURRENTLY`가 트랜잭션 밖에서만 되므로 별도 파일로 분리.
- **동작 변화 없음** — 기존 코드·고정 revision 754 배치 모두 열을 모르고 INSERT 해도 기본값 'kesi'가 들어간다. ADT·intel 표도 열 추가만이므로 스케줄 동반 전환이 필요 없다(리허설로 확인).

- **구현(12-04)**: `infra/aws/383_tenant_foundation.sql` — 등록부(`tenant-table-registry.json`의 `mt1`)에서 생성기 `infra/aws/ops/tenant/build-mt1-sql.mjs`가 만든다(손으로 고치지 않음).
  - `tenant_groups`·`tenants` 신설: `kesi-group` / `kesi`(활성·로그인 목록 표시) / `ecocnm`(개설 전, 목록 숨김, 사업자번호는 181 임대 기록 기준).
  - 회사 소유 318표 `tenant_id`, 그룹 공유 43표 `group_id`·`created_tenant_id`·`updated_tenant_id`, 메일 주소 원장 2표 `tenant_id`.
  - **제외 85표 → MT-F**: 재무 설치 계약 고정 74표(감사 로그 포함) + **적용 스크립트의 회계 보호 접두어 표 11개**(급여 10표·재무 로고·재무 동기화 기록). 적용 스크립트(`staging-apply-migrations.ps1`)는 재무 계약 함수 이름의 접두어로 시작하는 표를 고치는 SQL을 회계 유지보수 절차(앱 중지·연결 배출)로만 받으므로, 일반 회차인 383에서 뺐다.
  - 동적 SQL·보호 이름 언급 0(생성기 자기 검사), 문장별 자동 커밋 + `lock_timeout 5s`, 재실행 멱등.
  - 열 추가로 깨지는 코드 점검: 열 목록 없는 INSERT는 개발용 스크립트뿐이며(새 열이 맨 뒤라 그대로 동작), 열 존재 검사 4곳은 "있는지"만 보고, 재무 전표 원천 해시·사업장 품질 트리거는 열을 골라 계산 → 영향 없음.
  - **스테이징 적용 완료(12-04)**: PR #233 main 머지(`9519675a`) 후 `staging-apply-migrations.ps1 -Files 383_tenant_foundation.sql`. 읽기 전용 확인 — `tenant_id` 321표·`group_id` 43표, 회사 kesi(활성)·ecocnm(개설 전), RLS 0, 직원 36명 전부 kesi·사업장 2,091곳 전부 kesi-group, 재무 검사 함수 7개 통과. 앱 배포 없음.

### MT-2 앱 테넌트 문맥 (Next 배포, 여전히 KESI 단독, 약 1~1.5주)
1. **`lib/tenant/context.ts`(신규)**: `AsyncLocalStorage<{ tenantId, groupId }>` + `runWithTenant(tenantId, fn)`(그룹은 `tenants`에서 조회) + `currentTenantId()`·`currentGroupId()`.
   - 해석 순서: ① ALS 문맥 → ② 요청 범위면 `auth()` 세션의 `tenantId`(요청당 1회 캐시) → ③ 없으면 **오류**(MT-4 전까지는 경고 로그 + 'kesi' 대체, 로그로 누락 경로를 찾아 고친다).
2. **`lib/db.ts` 수정(핵심)**:
   - `getDb()`가 테넌트를 해석해 `PgDatabase`에 묶는다. `exec/run/prepare`는 풀에서 연결을 빌려 `SELECT set_config('app.tenant_id', $1, false), set_config('app.group_id', $2, false)`(한 번의 왕복) 후 실행, 반납 전 `RESET` 두 개.
   - `withDbWrite`·`withDbRead`는 `BEGIN` 직후 같은 두 값을 트랜잭션 한정(`true`)으로 설정.
   - P 표 쓰기 시 `updated_tenant_id`는 열 기본값/트리거로 `current_setting('app.tenant_id')`를 채워 호출부 수정을 줄인다.
   - 풀 직접 사용(`getPgPool`, `pool.query`) 금지 — 검사 스크립트로 막는다. `lib/db-postgres.ts` 사용처 1곳은 `getDb()`로 이전.
   - 비용: 단건 조회당 왕복 1회 추가(VPC 내 1ms 미만). 부담되는 화면은 `withDbRead`로 묶는다.
3. **인증**: `authorize()`가 `tenantId`를 받아 `runWithTenant` 안에서 사용자 조회·권한 요약 → JWT·세션에 `tenantId` 저장. `tenantId` 없는 기존 토큰은 'kesi'로 1회 보강(전 직원 일제 로그아웃 방지, 기존 `loginAt` 보강 방식과 동일). 모바일 토큰(`MobileAccessClaims`)도 같은 방식.
4. **내부 틱 12종·배치**: `/api/internal/*-tick`은 `tenants`(active)를 순회하며 `runWithTenant`로 실행. 테넌트별 실패가 다른 테넌트를 막지 않게 개별 try/catch. 메일 수신은 **수신 주소 → 전역 주소 원장 → 테넌트**로 판정(두 회사가 같은 도메인을 쓰므로 도메인으로는 판정 불가, §6-3).
5. **S3 키**: `lib/storage`에 `tenantKey(tenantId, key)` 도입. **신규 테넌트는 `tenants/<tenantId>/…` 접두어**, KESI 기존 키는 옮기지 않고 그대로 둔다(키는 RLS로 보호되는 행에 저장돼 있으므로 다른 회사가 키를 알 방법이 없음). 내려받기 라우트에 "키 접두어가 현재 테넌트와 맞는지" 방어 검사 추가.
6. **회사 정보 하드코딩 31곳** → `getTenantProfile()`(기존 `company_profile` 단일 행을 테넌트별 행으로) 사용. 회사소개서·제안서의 KESI 고유 콘텐츠(`master-content.ts` 등)는 "KESI 테넌트의 콘텐츠"로 남기고 다른 테넌트에서는 해당 기능을 끈다(§6).
7. **회사별 연동 설정 표 `tenant_integrations`**: 바로빌(사업자번호·인증키·담당 메일)·문자/알림톡 발신·메일 도메인·입찰 알림 발신 주소·CODEF·ADT. 비밀값은 AWS Secrets Manager(`mcm/staging/tenant/<id>/<연동>`)에 두고 표에는 참조 이름만. KESI 값은 현재 환경변수에서 옮기고, 환경변수는 이행 기간 대체값으로만 유지.
8. **기능 스위치 `tenant_features`**(§6): JWT·메뉴·API 가드·틱 순회·홈 위젯·매뉴얼에 연결, KESI 전 기능 켬 시드.
8-1. ~~근태 수집기 회사별 키·단말 표~~(§6-4, **12-04 보류**): 이번에는 KESI 반입구를 'kesi' 문맥으로 고정만 한다.
9. 이 단계의 배포는 KESI 사용자에게 아무 변화가 없어야 한다 → 배포 후 경고 로그("테넌트 문맥 없음")가 0이 될 때까지 누락 경로 수정.
- **1차 구현(12-04, 위 1~4)**: 마이그레이션 없음, Next·배치 이미지 배포 필요(KESI 사용자 변화 없음).
  - `lib/tenant/context.ts` — `runWithTenant`·`explicitTenantId`(AsyncLocalStorage, 전역 1개), `DEFAULT_TENANT_ID='kesi'`·`DEFAULT_GROUP_ID='kesi-group'`.
  - `lib/tenant/request-tenant.ts` — 회사 판정: ① `runWithTenant` ② 요청 토큰(모바일 Bearer `tid` → 웹 세션 쿠키 `tenantId`, `next-auth/jwt` `getToken`으로 해독·토큰 문자열 단위 기억, 옛 토큰은 kesi) ③ 경고 `[tenant] 회사 문맥 없음(no-request|no-session)` + kesi(호출 위치별 1회). `auth()`를 부르지 않는다 — jwt 콜백이 DB를 읽어 순환이 생기므로.
  - `lib/db.ts` — `getDb()`는 회사를 정해 연결을 빌릴 때마다 `app.tenant_id`·`app.group_id`를 세션 값으로 맞춘다. 연결별로 마지막 값을 기억해(WeakMap) 같은 회사면 왕복을 생략 → 회사가 하나인 지금은 연결당 첫 1회만 추가 왕복. `withDbWrite`·`withDbRead`는 `BEGIN` 전에 같은 처리(트랜잭션 안에서 바꾸면 ROLLBACK 때 어긋나므로). 그룹은 `tenants`에서 5분 캐시, 등록되지 않은 회사는 연결을 내주지 않는다. `currentTenant()` 공개.
  - 인증: 웹 `authorize`·jwt 콜백과 모바일 로그인·갱신이 회사 문맥에서 사용자를 조회하고 토큰에 회사를 싣는다(웹 `tenantId`, 모바일 access·refresh `tid`). 로그인 회사는 MT-5 전까지 kesi 고정. 옛 토큰은 다시 로그인하지 않아도 kesi로 동작. `AuthContext.tenantId` 추가.
  - 세션 없는 코드: 내부 틱 11종은 `perTenantTick`(활성 회사마다 실행, 회사 하나면 응답 모양 그대로, 비밀 헤더가 틀리면 DB 조회 전에 403). KESI 전용 반입구(ADT·고시)·시험 발송·조직도 연동·메일 수신 큐·로그인 전 공개 라우트(아이디 찾기·재설정·수신 확인 픽셀·대용량 첨부·상태 점검)와 배치 4종(intel·intel 브리핑·ADT·메일 게이트웨이)은 kesi 고정 — 메일 수신·게이트웨이는 MT-5에서 전역 주소 원장으로, 수신 확인·대용량 첨부는 MT-4 엄격 RLS 전에 토큰→회사 판정으로 바꾼다.
  - 시험 `npm run test:tenant-context`(일회용 PG는 `TENANT_TEST_DATABASE_URL`): 회사 식별자·문맥 중첩, 모바일·웹 토큰(옛 토큰·보안 쿠키 이름·변조·다른 비밀값), 틱 403, 연결 2개에 두 회사 40건 동시·롤백 뒤 대여·미등록 회사·SQL 오류 연결 폐기.
  - ⚠ ADT·intel 고정 revision(754) 배치는 회사 값을 넣지 않는다 — RLS 전에는 영향 없음. MT-4 엄격 전환 전에 이번 이후 이미지로 재고정(계획대로).
  - 남은 MT-2: 5(S3 키)·6(회사 프로필)·7(연동 설정)·8(기능 스위치 `tenant_features`) → 2차.
  - **배포(12-04)**: PR #234 머지(`b2e5894c`), next:869. 배포 뒤 로그에 `[tenant]` 경고·틱 오류 없음. ADT·intel 배치는 754 고정 유지.
- **2차-1 기능 스위치(12-04, 위 8)**: 마이그레이션 `384_tenant_features.sql`(S 표, 행 없으면 켬, KESI 7개 켬·에코씨앤엠 7개 끔 시드, `ON CONFLICT DO NOTHING`이라 바꾼 값 보존).
  - 기능 목록 단일 원천 `config/tenant-features.ts`(edge 안전): intel·bid·catalog·proposal·bonus·payroll·finance — 기능마다 화면·API 경로(끝 `$`=그 경로만, `/staffing$`은 성과급 화면만이고 `/staffing/records`는 아님), 권한키 접두어, 내부 틱.
  - 값은 `lib/tenant/features.ts`(회사별 1분 캐시, 384 전 DB는 전부 켬). 로그인·세션 갱신 때 JWT `foff`에 싣고, 세션 `perms`에 `!feature:<키>` 표식으로 합쳐 메뉴·매뉴얼·미들웨어가 같은 목록을 본다. 값을 바꾸면 다시 로그인해야 메뉴에 반영(서버 권한 판정은 1분 안).
  - 막는 곳: 미들웨어(화면 → `/forbidden?feature=` 안내, API → 403 "이 회사에서 사용하지 않는 기능입니다.", 관리자도 막힘) · `rbac.ts`(끈 기능의 권한키 grant를 처음부터 빼고 `checkPermission`·`hasGlobalScope`·`resolveDeptScope`도 거부 — `RBAC_ADMIN_BYPASS`도 넘지 않음) · 메뉴·매뉴얼 기사·홈 위젯 숨김 · `perTenantTick`이 그 기능을 끈 회사를 건너뜀(남은 회사가 없으면 `{skipped}`).
  - 급여·재무는 에코씨앤엠도 **끈 채로 시작** — 그 표들은 재무 설치 계약 때문에 MT-F 전까지 회사 구분 열이 없어 켜면 KESI 자료가 보인다. MT-F 완료 후 켠다(결정 ⑦).
  - 검증: `npm run test:tenant-context` 8개 통과(경로·권한키·틱 대응, 끈 기능 권한 거부, 일회용 PG에서 384 시드·두 회사 활성 시 입찰 틱은 KESI만·메일 틱은 둘 다). 384 리허설: 스테이징 스키마 사본+383 위 적용·재적용 멱등·바꾼 값 보존·잘못된 키/없는 회사 거부·재무 검사 함수 7개 OK. 앱 권한은 383 `tenants`와 같은 265 기본 권한 경로(사본은 권한 없이 떠서 로컬 확인 불가).
  - KESI 사용자 변화 없음. 남은 2차: 5(S3 키)·6(회사 프로필)·7(연동 설정).
- **2차-2 S3 회사 구분(12-04, 위 5)**: 마이그레이션 없음. 호출부(문서 저장 66곳 등)를 고치지 않고 `getS3Client()`에 미들웨어(`lib/storage/tenant-key.ts`)를 건다 — DB에는 지금처럼 **논리 키**, S3에는 **물리 키**.
  - 회사 소유 파일: KESI는 키 그대로, 다른 회사는 `tenants/<회사>/<논리 키>`. 그룹 공유 표(P)의 파일(`uploads/logos/`·`facilities/`·`business-cards/` — 사업장·그룹 로고, 사업자등록증·사업장 문서, 명함)은 그룹 기준: KESI 그룹은 그대로, 다른 그룹은 `groups/<그룹>/…`(에코씨앤엠은 KESI와 같은 객체를 본다).
  - Put·Get·Head·Delete·미리서명 URL이 모두 같은 변환을 거쳐 저장·읽기가 어긋나지 않는다. 논리 키가 `tenants/`·`groups/`로 시작하면 거부 → 다른 회사 객체를 키로 가리킬 수 없어 내려받기 라우트별 접두어 검사가 필요 없다.
  - 대상은 데이터 버킷(`MCM_STORAGE_BUCKET`)만 — 메일 수신 버킷(SES가 키를 정함)은 그대로. 별도 클라이언트를 쓰는 ADT 수집·intel 브리핑 스케줄러(KESI 고정)도 그대로.
  - 스테이징 데이터 버킷 최상위 폴더 34개 확인(읽기) — `tenants/`·`groups/` 없음, KESI 기존 키 영향 없음.
  - ⚠ MT-5 과제: 회사 간 메일 배달(§6-3)은 첨부 객체가 보낸 회사 접두어에 있으므로 받는 회사 쪽으로 복사하거나 배달 시 보낸 회사 문맥으로 읽어야 한다. 메일 게이트웨이·대용량 첨부 공개 라우트(현재 kesi 고정)도 같은 이유로 MT-5에서 회사 판정을 붙인다. 새 그룹 공유 파일 종류를 만들면 `GROUP_SHARED_KEY_PREFIXES`에 더한다.
  - 시험: 물리 키 규칙·예약 접두어 거부·명령 객체 불변·데이터 버킷 아닌 버킷 제외·미리서명 URL 경로(네트워크 없이).
- **2차-3 회사 표기·문서 양식(12-04, 위 6)**: 마이그레이션 없음. KESI 문서 출력은 한 글자도 바뀌지 않게 기존 상수를 그대로 쓴다.
  - `lib/company/brand.ts`(서버)·`brand-shared.ts`(공용) — `getCompanyBrand()`: 상호 세 표기(주식회사 ○○ / ㈜○○ / (주)○○)·영문·대표자·주소(공문·계약서·견적서 변형)·사업자번호·전화·팩스·메일·홈페이지. KESI는 `KESI_BRAND`(기존 상수), 다른 회사는 그 회사 프로필 행 → `tenants` 법인명·사업자번호 순이고 **없는 값은 빈 칸(KESI 값으로 대신하지 않음)**. 화면은 `useCompanyBrand()`(KESI는 조회 없이 상수, 다른 회사는 `GET /api/company/brand`).
  - `lib/company/brand-assets.ts` — 회사 고유 파일 11종(공문 로고·직인, 견적 로고, 상호·주소·직인이 박힌 HWPX 양식 8종)을 `readBrandAsset()` 한 곳에서 읽는다. KESI는 `public/` 그대로, 다른 회사는 데이터 버킷 `brand-assets/<경로>`(물리 `tenants/<회사>/brand-assets/…`). **없으면 KESI 파일로 대신하지 않는다** — 양식·직인은 "문서 양식 파일이 아직 등록되지 않았습니다" 오류, 로고는 생략. 모듈 전역 직인·양식 캐시 9곳을 회사별 캐시로 바꿨다.
  - 바꾼 곳(켜지는 기능): 공문(조립·미리보기·발송/검수 메일), 내부 공지 PDF·HWPX, 계약서(갑지·조문 말미·HWPX·PDF·발송 메일), 재직·경력증명서, 착수계·준공계 값, 견적서 PDF·엑셀·발송 메일, 비상연락망 제목, 차량 법인 소유자(화면), 공문 작성 화면(연락처·내용증명 발신), 설문 안내문 주최 기본값.
  - `getCompanyProfile()`·대외 신고 회사 조회는 연결의 회사 값(`app.tenant_id`)으로 **그 회사 행만** 읽는다 — MT-3 전 'default' 행은 KESI 것이라 다른 회사는 빈 프로필. 다른 회사의 프로필·신용등급 이미지 저장은 MT-3(키에 회사 포함)까지 막는다.
  - ⚠ 남은 KESI 상수: 끈 기능(급여·재무·성과급·회사소개서·제안서·입찰 패키지)의 문서 생성기 — 직인·양식은 이미 회사별이지만 상호·대표자 문구는 KESI 상수다. **그 기능을 켜기 전에** 같은 방식으로 바꾼다(MT-F와 함께).
  - ⚠ MT-5 개설 자료: 에코씨앤엠 로고·직인 PNG와 HWPX 양식 8종(상호·주소·직인 교체본)을 `brand-assets/`에 올려야 문서 발급이 된다(지금은 올리는 화면 없음 — 개설 스크립트 또는 관리 화면으로). 회사 프로필 값은 MT-3 뒤 입력.
  - 시험: KESI 표기 = 기존 상수·견적/계약 주소 변형 문자열 동일, 법인명 변형, KESI 직인은 public 파일·다른 회사는 오류/로고 생략, 일회용 PG에서 에코씨앤엠 표기(383 법인명·사업자번호, 대표자 빈 칸)·빈 프로필·저장 거부. `npm run test:tenant-context` 12개 통과, `next build` 통과.
  - 남은 2차: 7(연동 설정 `tenant_integrations`).
- **2차-4 회사 명의 연동 관문·회사별 캐시(12-04, 위 7)**: 마이그레이션 없음.
  - `lib/tenant/integrations.ts` — 회사 명의로 나가는 연동(바로빌 세금계산서·계좌·카드, 카카오 알림톡)은 **KESI만** 쓴다. 다른 회사 문맥이면 호출 관문 한 곳에서 막는다: 바로빌 `soapCall` 시작에서 "연동이 아직 설정되지 않았습니다" 오류(KESI 명의 계산서 발행 방지), 알림톡 `sendAlimtalk`은 `{ok:false, skipped}`(메일 등 다른 알림 경로는 그대로). 연동 감시 틱의 재무 동기화도 바로빌을 쓸 수 있는 회사만. 회사 공통 서비스(OCR·AI·지도·공공데이터·시스템 메일)는 대상 아님.
  - **`tenant_integrations` 표는 지금 만들지 않는다(결정)** — 다른 회사에 넣을 실제 값이 아직 없다. 에코씨앤엠 알림톡(MT-5)·바로빌(MT-F, 회사별 계약 필요) 때 Secrets Manager 비밀(`mcm/staging/tenant/<id>/<연동>`)·ECS 실행 역할 IAM과 함께 만들고, 그때 `integrationAvailable()` 한 곳이 표를 읽게 바꾼다. KESI는 계속 환경변수.
  - 내부 틱의 "이번 주기 처리함" 표시(AI 예산 경보·회사소개서 갱신·연동 감시)를 회사별(`tenantTickMark`)로 — 전역 표시였으면 회사가 둘이 될 때 두 번째 회사가 건너뛰어진다. 입찰 알림 미리 받기 키에도 회사를 붙였다.
  - 회사 데이터 모듈 캐시를 회사별 Map으로: 계약 대분류(다른 회사는 비어 있어도 KESI 기본 분류로 대신하지 않음, 서버는 화면용 모듈 스냅샷을 갱신하지 않음), AI 설정, AI 예산 차단 판정·조직 예산 비율·호출 후 평가 주기. 전역 참조 자료(통합허가 업종·모델 단가)는 그대로.
  - 시험: `npm run test:tenant-context` 15개 통과(연동 관문·틱 표시·일회용 PG에서 회사별 캐시), 384 리허설 재실행(재무 검사 함수 7개 OK), `next build`·`test:manual` 통과.
  - **MT-2 2차 완료.** KESI 사용자 변화 없음. 다음은 MT-3(키 재정의).
  - **적용·배포(12-04)**: PR #235 머지(`e3cafbab`), 384 스테이징 적용(KESI 7개 켬·에코씨앤엠 7개 끔·앱 권한 확인·재무 검사 함수 7개 OK), next:870(메일 게이트웨이 :150 동반). 배포 뒤 로그에 `[tenant]` 경고·오류 없음, 연동 감시 정상. ADT·intel 배치는 754 고정 유지.

### MT-3 키 재정의 (SQL + Next, 확장/수축 2회 배포, 약 1주)
- 자연 키 UNIQUE → `(tenant_id, …)` 복합 고유 인덱스. **순서**: ① 새 복합 인덱스 추가(옛 것과 공존) → ② `ON CONFLICT (tenant_id, …)`로 바꾼 코드 배포 → ③ 옛 단일 UNIQUE 삭제. (옛 인덱스를 먼저 지우면 배포 사이에 `ON CONFLICT`가 깨진다.)
- 로그인 키 `users.email`(사번) → `(tenant_id, email)` 고유. 아이디 찾기·비번 재설정도 테넌트 조건 포함.
- 단일 행·고정 시드 ID 표(`company_profile`의 `'default'`, 권한 템플릿 `tpl-*`, 설정 키 표 등) → PK `(tenant_id, id)`. 이 표를 참조하는 FK가 있으면 같이 복합 FK로(MT-0 목록 기준, 소수 예상).
  - **MT-0 결과(12-01)**: 복합 PK 56개 — 코드가 ID 문자열을 직접 쓰는 시드 표 8개(결재 양식 `frm-*` 28종·34파일, 권한 템플릿 `tpl-*` 13종·10파일, 계약 분류) + 자연 키 PK 48개. 부서·직급·직원처럼 새 회사가 무작위 ID로 새로 만드는 표는 그대로 둔다. 범위화할 고유 키 49개, 앱 `ON CONFLICT` 91곳 수정. `users.email_local`·`mailboxes.address`는 전역 유지(공용 도메인). 목록: `infra/aws/ops/tenant-table-registry.json`·`code-inventory.json`.
  - 재무 계약 표는 제외(MT-F).
- 채번 카운터 → 테넌트별 키. 문서번호 접두어도 테넌트 설정에서.
- ⚠ 결재 문서 번호 반납(346)·전결 등 기존 채번 로직 회귀 시험 필수.
- P 표의 자연 키(사업자번호·IEPS 사업장 코드 등) → `(group_id, …)` 복합 고유. 같은 확장→코드→수축 순서.
- **그룹 공유 보조 함수**(소유자 권한, 반환 열 최소화): `facility_group_references(facility_id)`(사업장 삭제·병합 막기용, 그룹 전 회사의 계약·견적·계산서 참조 건수와 회사명), `group_member_directory()`(그룹 내 직원 이름·회사·재직 여부). 사업장 삭제 막기(PR #199)와 사업장 화면의 담당자·수정자 표시를 이 함수로 바꾼다.
- **1차 "확장"(12-04)**: `385_tenant_scoped_keys.sql`(생성기 `infra/aws/ops/tenant/build-mt3-sql.mjs`) — 새 복합 고유 인덱스 85개(회사 78·그룹 7)를 옛 키와 **공존**시켜 추가. 복합 PK로 바꿀 표 50개는 `(회사 열, PK 열)`, 범위화할 고유 키 35개는 등록부 `to` 열(부분 인덱스는 같은 WHERE). 재무 계약·회계 보호 접두어 표는 제외(MT-F).
  - 앱 `ON CONFLICT` 81곳(65파일, scraper 2곳 포함)을 `(tenant_id, …)`·`(group_id, …)`로 바꿨다. 남은 `change` 10곳은 모두 MT-F 표. 스캐너(`scan-code.mjs`)는 바꾼 곳을 `scoped`로 분류한다.
  - **적용 순서: 385 적용 → next 배포.** 385 없이 새 코드가 돌면 `ON CONFLICT` 대상 인덱스가 없어 오류. 옛 키가 남아 있어 고정 revision(754) ADT·intel 배치와 옛 worker의 `ON CONFLICT`는 그대로 맞는다 → 스케줄 재고정 불필요(인덱스 추가만, 열·키 삭제 없음).
  - 지금은 회사 열 기본값이 상수('kesi')라 동작 변화 없음. 옛 키가 남아 있는 동안 다른 회사가 같은 키를 쓰면 옛 키에서 충돌하므로 **2차 수축이 에코씨앤엠 실데이터(MT-5)보다 먼저**다.
  - 리허설(스테이징 스키마 사본+383·384): 적용·재적용 멱등, 인덱스 85개, 앱 `ON CONFLICT` 대상 56종 모두 같은 열의 조건 없는 고유 인덱스 존재(누락 0), 대표 upsert 동작, 재무 검사 함수 7개 OK, `test:tenant-context` 15개 통과. 과거 마이그레이션의 `DO` 블록 16곳이 옛 키로 `ON CONFLICT` — 일회성이라 그대로(수축 뒤 그 파일을 다시 돌리면 실패하므로 재실행 금지).
  - ⚠ **스테이징 첫 적용 실패(12-04) → 385 수정**: `quote_rate_sets`의 옛 고유 키 (유형, 세부, 차수)는 270에서 이름 없는 제약을 지워 이미 없었는데(사업장 전용 세트 허용), MT-0 스캐너가 이름 없는 제약의 삭제를 놓쳐 범위화 대상으로 남았다 → 실데이터 중복으로 인덱스 생성 실패(앞 문장 72개는 적용됨, 무효 인덱스 0). 스캐너가 PostgreSQL 기본 이름(`<표>_<열들>_key`)으로 삭제를 반영하게 고치고 등록부를 다시 만들어, 385에서 **적용된 적 없는 그 한 문장만 빠졌다**(나머지 문장은 그대로 — 재실행하면 이어서 적용). 스키마 사본 리허설은 데이터가 없어 이 종류를 못 잡는다 → 스테이징 읽기 전용 대조(범위화 대상 86개마다 옛 고유 키 존재)로 이 한 건만 없음을 확인했다. 2차 수축 전에도 같은 대조를 한다.
- **1차 적용·배포(12-04)**: PR #236 머지(`008a873f`) → 385 첫 적용이 `quote_rate_sets`에서 멈춤(아래) → 수정 PR #237(`e52a69a3`) → 385 재적용(인덱스 85·무효 0·앱 `ON CONFLICT` 대상 56종 누락 0·재무 검사 7 OK) → next:871(메일 게이트웨이 :151). 배포 뒤 로그 오류 없음, 연동 감시 정상. ADT·intel 754 유지.
- **2차 "수축"(12-04)**: 생성기 `infra/aws/ops/tenant/build-mt3b-sql.mjs` — 이름은 스테이징 읽기 전용 카탈로그 스냅숏(`mt3-staging-catalog.json`: 대상 82표의 실제 PK·고유 키·들어오는 FK)에서만 가져온다.
  - `386_tenant_keys_contract.sql`(지금 적용 가능): PK 교체 40 · 옛 단일 고유 키 삭제 32 · 복합 FK 12. 385 인덱스를 **같은 이름 그대로** PK로 승격(`PRIMARY KEY USING INDEX`)해 385 재실행 때 중복 인덱스가 안 생긴다. 그 PK를 가리키던 FK 12개(결재 양식·폴더·동작, 권한 템플릿 3, 회사소개서 본문, 계약 분류, 할 일 유형)는 한 트랜잭션에서 지우고 `(tenant_id, 열)` 복합 FK로 다시 단다(NOT VALID → VALIDATE). `ON DELETE SET NULL`은 `SET NULL (열)`로 회사 열을 비우지 않는다(PG15+).
  - `387_tenant_keys_contract_batch.sql`(**선행 필수**): PK 교체 10 · 옛 키 삭제 3 — 고정 revision 754(소스 `123fd75e`의 intel-batch·adt-ingest 번들을 esbuild 메타파일로 추적)가 옛 키로 `ON CONFLICT` 하는 표 11개(ai_settings·intel_settings·intel_signals·intel_signal_feedback·mobile_push_log, ADT 원본·일별·주별·제외 사번·휴무일 2)와 시설 품질 worker 표 2개. **ADT·intel 두 스케줄을 MT-3 1차 이후 revision으로 재고정(보호 태그)하고 worker를 재배포한 뒤에만** 적용한다.
  - 적용 순서: MT-3 1차 next 배포가 서비스에 올라간 뒤 386 → (재고정·worker 재배포) → 387.
  - **386 적용(12-04)**: PR #238 머지(`048a029c`) 후 적용. 읽기 전용 확인 — 회사 포함 PK 44(386의 40 + 기존 4), 복합 FK 12개 모두 검증됨, 옛 FK·옛 단일 키 0, 387 대상 표의 옛 PK 유지, 무효 인덱스 0, 재무 검사 함수 7개 OK. 앱 배포 없음(next:871 그대로). 387은 보류.
  - **재고정·worker 재배포·387 적용(12-05)**: worker 이미지 `mt3-tenant-keys-20261205-113905`(main `048a029c`, 시설 품질 `ON CONFLICT (group_id, …)` 포함 확인)로 worker:8 등록(런타임 DB 경계 사전검사 통과). next 환경값 `MCM_FACILITY_QUALITY_TASK_DEFINITION`이 숫자 revision(worker:7)이라 871과 같은 이미지에 `-SkipBuild -FacilityQualityEnvironmentFile`로 worker:8만 연결한 next:872 배포(메일 게이트웨이 :152 동반). ADT·intel 두 target을 754→872로 재고정(FailedEntryCount 0, `schedule-pin-872`, 가드 통과, 원본 target 백업). 872 첫 ADT 실행(12:25) exit 0 확인 뒤 387 적용 — 읽기 전용 확인: 회사 포함 PK 54, 복합 FK 12/12, 배치 표 옛 고유 키 0, 무효 인덱스 0, 재무 검사 함수 7개 OK. 이후 754로 되돌리면 옛 키 `ON CONFLICT`가 깨지므로 배치 장애는 872 기준으로 고친다.
  - 리허설(오늘 덤프한 스테이징 스키마+383~387): 적용·재적용 멱등, 회사 포함 PK 54(대상 50+기존 4), 복합 FK 12개 모두 검증됨, 두 회사가 같은 키를 따로 가짐, 회사를 넘는 FK 거부, 옛 단일 키 0, 재무 검사 함수 7개 OK, `test:tenant-context` 15개 통과.
  - ⚠ 수축 뒤 `users.email`은 회사 안에서만 유일 — 로그인·아이디 찾기·비번 재설정이 회사 조건 없이 이메일로 찾으면 다른 회사 계정과 겹칠 수 있다 → **MT-5 로그인 목록 상자와 함께 회사 조건을 넣기 전에는 다른 회사 계정을 만들지 않는다**. 다른 단일 행 조회(양식 ID 등)는 MT-4 RLS가 회사로 거른다.
- **3차 "나머지"(12-05, 브랜치 `claude/multi-tenant-mt3d`)**:
  - **채번**: 카운터(`doc_no_sequences`·`doc_no_pool`)는 386에서 `(tenant_id, …)` 키가 됐고, 문서번호 접두어는 회사별 양식 데이터(`approval_forms.doc_no_rule`, T)에서 온다 → 추가 작업 없음. 남은 이름 매핑은 견적번호 종류뿐이라 §6-1로 처리.
  - **`388_contract_service_type_attributes.sql`**: `contract_service_types`에 `quote_no_label`·`todo_work_type`·`is_fallback`(회사마다 많아야 1개, 부분 고유 인덱스). KESI 5종에 예전 코드 상수와 같은 값 시드(비어 있을 때만) → 동작 변화 없음.
    - 코드: 견적번호 종류(결재 채번 2곳·직접 지정·다음 번호 API·견적 화면)와 할 일 자동 유형이 `quoteNoLabelFor`·`todoWorkTypeFor`(대분류 행 → 기본 귀속 분류 → '기타')를 읽는다. 견적번호 파싱·반납 키는 종류 목록에 묶지 않는다(`{연도}-{숫자로 시작하지 않는 이름}-{일련}`).
    - 분류 로더는 RLS 전에도 `tenant_id = current_setting('app.tenant_id')`로 회사 행만 읽는다(이름으로 속성을 찾으므로 섞이면 안 됨). 388 적용 전(열 없음)에는 기본 대분류 ID로 속성을 채운다.
    - 화면 공용 훅·스냅샷은 빈 목록을 그대로 쓴다 — 다른 회사에 KESI 5종을 대신 보이지 않는다(서버는 KESI만 빈 표일 때 기본 목록).
    - 옮기지 않은 것: 결재 약칭(`short_label`)·계약 트리 색(`tree_style_key`) — 출장 신청서 분류는 이미 회사별 양식 필드(122)이고, 계약 트리 색·순서는 이름 부분 일치로 '기술진단'까지 이미 처리. 성과급 귀속·영업 발굴 매핑·법인카드 부서 규칙(KESI 부서 ID 14곳 = 성과급 `lib/bonus/*`·법인카드 `lib/finance/card-dept.ts`)은 에코씨앤엠에서 기능 스위치(384 bonus·intel·finance)로 꺼져 있어 **켤 때** 같은 방식으로 속성·데이터로 옮긴다.
  - **`389_group_shared_helpers.sql`**: 소유자 권한 함수 `facility_group_references(사업장)`(같은 그룹 회사별 매출·매입 계약 건수·회사 이름) · `group_member_directory()`(그룹 직원 이름·회사·부서명·직급·재직 여부, 연락처 없음). 그룹은 연결의 `app.group_id`, 값이 없거나 다르면 0행. 실행 권한은 `mcm_app`만.
    - 사업장 삭제 막기(`lib/facilities/contract-refs.ts`)가 이 회사 계약(이름 포함) + 다른 그룹사 계약(회사 이름·건수만)을 함께 센다. 함수가 없으면(389 전) 건너뛴다(트랜잭션 안이라 오류 대신 `to_regprocedure`로 확인).
  - 리허설(12-04 덤프한 스테이징 스키마 + 383~389): 적용·재적용 멱등, 388 시드가 KESI 5종에 예전 상수값을 넣고 이미 있는 값은 유지, 함수 SECURITY DEFINER·`search_path` 고정·`mcm_app` 실행, 재무 검사 함수 7개 OK, `test:tenant-context` 17개 통과(회사별 견적번호 종류·기본 귀속, 두 회사 계약이 걸린 공유 사업장 건수, 다른 그룹 값이면 0행, `mcm_app`으로 함수 실행). 회귀: `test:todo` 38·`test:approval-admin-controls` 5·`test:facility-delete-guard` 6·`test:manual` 9·`test:sales-board` 5 통과.
  - ⚠ 등록부 생성기(`scan-migrations.mjs`)는 386·387의 `PRIMARY KEY USING INDEX`를 해석하지 못해, 지금 다시 생성하면 복합 PK 표가 `keep`으로 바뀐다 → 386 이후 `tenant-table-registry.json`·`schema-inventory.json`은 다시 생성하지 않는다(코드 인벤토리만 갱신). 등록부를 다시 써야 하면 스캐너부터 고친다.
  - **적용·배포(12-05)**: PR #242 머지(86b2475b) → 388·389 스테이징 적용(KESI 5종 속성=옛 상수값·기본 귀속 '기타' 1개·함수 SECURITY DEFINER·`mcm_app` 실행 권한·그룹 직원 38명·그룹 값 없으면 0행·재무 검사 7 OK) → next:874 배포(태그 deploy-20261205-184109, 정비 worker:8 연결 유지, 메일 게이트웨이 :154). ADT·intel은 872 고정 그대로, 배포 후 로그 오류 0.
  - 남은 MT-3 → 다음 단계로 넘김: 영업 담당자·참여자 선택의 "그룹사" 묶음과 이름 표시를 `group_member_directory`로(§3-4, 담당 제외 이름 `ASSIGNEE_EXCLUDE_NAMES`의 데이터화 포함) — 다른 회사 직원이 생기는 MT-5 전·RLS(MT-4)와 함께. 사업장 병합이 다른 그룹사 계약 참조를 옮기는 것(RLS 뒤에는 자기 회사 계약만 보임) — MT-4. §6-1 5번 서버 저장 검증 — MT-4 격리 시험과 함께. 로그인·아이디 찾기·비번 재설정의 회사 조건 — MT-5.

### MT-4 RLS 적용 (SQL + 배치 재고정, 약 3~4일)
1. T 표 전부(재무 계약 74표·`audit_log` 제외 → MT-F) `ENABLE ROW LEVEL SECURITY` + `tenant_isolation` 정책. 뷰 `ai_usage_daily`는 `ALTER VIEW … SET (security_invoker = true)`(PG 17.9 확인), 기본값을 `current_setting('app.tenant_id')`로 전환. P 표는 `group_shared` 정책, 기본값 `current_setting('app.group_id')`.
   - 과도기 정책: `USING (tenant_id = COALESCE(current_setting('app.tenant_id', true), 'kesi'))` 로 먼저 켜서 누락 경로가 있어도 KESI 운영이 멈추지 않게 하고, 앱 경고 로그 0 확인 후 **엄격 정책(COALESCE 제거)으로 교체**. 에코씨앤엠 실데이터는 엄격 정책 이후에만 넣는다.
2. ~~**고정 revision 배치(ADT·intel)**: 872(12-05 재고정) 이미지도 테넌트 변수를 설정하지 않으므로~~(12-05 정정: 872 배치는 이미 회사 값을 넣는다 — 아래 1차 기록) RLS 엄격 전환 **전에** MT-2 이후 이미지로 스케줄을 재고정해야 한다 → CLAUDE.md "ADT·intel이 쓰는 표의 스키마 변경 = 스케줄 동반 전환" 대상. `staging-protect-pinned-image.ps1`로 새 revision 보호 태그 필수. 시설 품질 워커(`mcm_worker`)·`adt_writer`도 같은 방식으로 테넌트 설정 또는 G 표 한정 권한으로 정리.
3. **격리 시험 스위트**(`npm run test:tenant-isolation`, 일회용 로컬 PG): 테넌트 A·B에 같은 사번·같은 문서번호를 만들고 모든 T 표에서 B 문맥으로 A 행이 0건인지, 문맥 없이 INSERT가 실패하는지, 주요 API를 B 세션으로 호출해 A 데이터가 안 섞이는지 확인. 그룹 공유 시험: 같은 그룹 A·B는 사업장을 함께 보고 계약은 따로 보는지, **다른 그룹 C는 사업장도 0건**인지, B의 계약이 걸린 사업장을 A가 삭제하지 못하는지. ⚠ 로컬 시험은 AWS 자격증명을 끊고 실행(메모리 "로컬 시험 AWS 자격증명" 사고 참고).
- **1차 "과도기 RLS"(12-05, 브랜치 `claude/multi-tenant-mt4`)**:
  - 대상은 스테이징 읽기 전용 카탈로그(`infra/aws/ops/tenant/staging-catalog-mt4-readonly.sql` → 스냅숏 `mt4-staging-catalog.json`)에서만: 회사 열이 있는 T 318 · 그룹 열이 있는 P 39(+ 회사 그룹 열이 없는 P 4, 아래 ⚠) · 메일 주소 원장 S 2 · 회사 표를 읽는 뷰 1(`ai_usage_daily`). 표 소유자는 모두 `mcm`(마이그레이션 역할, RLS 안 받음), 로그인 역할은 `mcm`·`mcm_app`·`mcm_worker`(셋 다 BYPASSRLS 없음), RLS 켜진 표 0. 재무 계약·회계 보호 접두어 표는 회사 열이 없어 대상 밖(MT-F). 플랫폼 표(`tenants`·`tenant_features`·`tenant_groups`)는 RLS 없음.
  - **`390_tenant_rls.sql`**(생성기 `infra/aws/ops/tenant/build-mt4-sql.mjs`):
    - 판정 함수 두 개 `app_tenant_id()`·`app_group_id()` — 과도기는 세션 값이 없으면 `'kesi'`·`'kesi-group'`. 정책·열 기본값이 모두 이 함수를 부른다 → **엄격 전환은 두 함수 본문에서 대체값만 빼는 SQL 한 장**(정책·기본값 재작성 없음). 390은 함수를 없을 때만 만들어, 엄격 전환 뒤 다시 돌려도 과도기로 되돌아가지 않는다(리허설로 확인).
    - ⚠ 383 결함 발견: 사업장 그룹 표 4개(`facility_groups`·`facility_group_companies`·`facility_group_divisions`·`facility_group_memberships`)는 이미 `group_id`(사업장 그룹 ID) 열이 있어 383의 `ADD COLUMN IF NOT EXISTS group_id`가 건너뛰었다 → 회사 그룹 열이 없다. 같은 그룹 두 회사는 지금처럼 함께 보면 되므로 RLS 없이 고친 회사 기록(기본값·트리거)만 맞췄다. **다른 그룹 회사가 생기기 전(MT-6)** 다른 이름의 회사 그룹 열(예: `tenant_group_id`)과 정책을 단다. MT-3 키 범위화에는 걸리지 않았다(385~387에 이 표 없음).
    - T: 정책 `tenant_isolation`(USING·WITH CHECK `tenant_id = (SELECT app_tenant_id())`, 질의마다 한 번 계산), 기본값 `app_tenant_id()`. P: 정책 `group_shared`, 기본값 `group_id`·`created_tenant_id`·`updated_tenant_id`, 트리거 `tenant_stamp_updated`(고칠 때마다 고친 회사 기록). S 주소 원장: 기본값만. 뷰: `security_invoker = true`.
    - 표마다 한 트랜잭션(정책 다시 만들기 → RLS 켜기 → 기본값)이라 RLS가 켜진 채 정책이 없는 순간이 없다. 잠금 대기 5초, 재실행 멱등. 리허설 적용 1초 내외.
    - KESI 동작 변화 없음: 지금 모든 행이 KESI·KESI 그룹이고, 문맥을 넣지 않는 경로도 KESI로 판정된다.
  - **`391_facility_merge_group_refs.sql`**: 소유자 권한 함수 `facility_group_merge_refs(사업장 ID 목록)` — 병합이 옮기는 회사 소유 참조(계약·통합허가 대상사업장·외주·계약서·양식·업무계획·영업 신호·견적 현장·수금 대조·사업장 분류·매입 계약) 행 수를 그룹 회사별로. 병합(`app/api/facilities/merge`)이 아무것도 바꾸기 전에 다른 그룹사 참조를 세어 있으면 409로 막는다(RLS 아래에서는 그 회사 행을 옮길 수 없어, 원본 삭제 때 RESTRICT 참조는 실패·CASCADE 참조는 조용히 삭제·논리 참조는 끊긴다). 참조 목록은 `lib/facilities/merge-refs.ts`로 옮겨 시험이 함수와 대조한다. 함께 고침: 병합 목록에 매입 계약 계약상대가 빠져 있어(외래키 NO ACTION) 매입 계약이 걸린 사업장은 병합이 실패하던 결함.
  - 조사로 정정한 것: ADT·intel·intel 브리핑·메일 게이트웨이 배치는 MT-2부터 `runWithTenant(kesi)` 안에서 `getDb()`를 써 회사 값을 넣는다(872 이미지 포함) → **엄격 전환에 배치 재고정은 필요 없다**(위 2번 정정). 회사 값을 넣지 않는 접속은 시설 품질 워커(`scraper/lib/facility-quality/postgres.ts`, 자체 풀) 하나.
  - 성능: RLS 아래에서는 leakproof가 아닌 연산(jsonb·배열 `@>`·`&&`, `LIKE`, `lower()` 등)이 색인 조건으로 쓰이지 못한다. 해당 GIN 색인 5개(`approval_docs.field_values`, 사업장 배열 2, 사업장 담당자 배열 2)는 표가 작고, 행 2만 이상 회사 표 4개에는 식 색인이 없다. 앱 코드에 `COPY FROM`·`TRUNCATE` 없음(RLS 아래 `COPY FROM` 불가, `TRUNCATE`는 정책 무시).
  - 시험 `npm run test:tenant-isolation`(일회용 PG, 앱 역할의 로그인 역할 `rh_app`로 접속): 회사 열이 있는 표 전부 정책·기본값(새 표가 생겨도 검사), 정책 없는 RLS 표 0, 같은 키를 회사마다 따로, 문맥 없으면 KESI(과도기), 다른 회사 값 쓰기·회사 넘기기 거부, 다른 회사 행 수정·삭제 0건, 같은 그룹 사업장 공유·고친 회사 기록, 다른 그룹은 사업장 0건·쓰기 거부·소유자 함수도 0행, 엄격 전환 모의(문맥 없으면 0행·쓰기 NOT NULL 실패), `lib/db.ts` 문맥으로 RLS가 거름, 병합 막기 안내, 병합 목록 = 391 함수 대조.
  - **적용·배포(12-05)**: PR #243 머지(`43f62cdf`) → 390·391 스테이징 적용. 앱 역할(`mcm_app`)로 읽기 확인: RLS 357표·정책 357·정책 없는 RLS 표 0·기록 트리거 43, 기본값 `app_tenant_id()` 320·`app_group_id()` 39, 뷰 `security_invoker`, 문맥 없음=KESI와 같은 건수(직원 36·사업장 2,091·계약 1,276·결재 192), 에코씨앤엠 문맥=직원·계약·결재 0·사업장 2,091(공유), 다른 그룹=사업장·영업건 0, 재무 검사 함수 7개 OK. 적용 뒤 앱 로그 오류 0, RLS 이후 첫 ADT(20:25, 872) exit 0(수집 0건 — 행 쓰기 경로는 다음 수집 때 확인) → next:875 배포(태그 deploy-20261205-201616, 정비 worker:8 유지, 메일 게이트웨이 동반). ADT·intel은 872 고정 그대로, 배포 후 로그 오류 0.
  - **엄격 전환(MT-4 2차) 선행 조건**: ① 시설 품질 워커 접속에 회사·그룹 값(접속 옵션 `-c app.tenant_id=kesi -c app.group_id=kesi-group` 등) → worker 재배포 + next 재배포(`-FacilityQualityEnvironmentFile`) ② 배포 후 `[tenant] 회사 문맥 없음` 경고 0 확인 ③ 두 함수 본문에서 대체값을 뺀 SQL 적용. 수신 확인 픽셀·대용량 첨부 공개 라우트는 KESI 고정이라 엄격 전환에도 동작하며, 회사 판정은 에코씨앤엠 실데이터 전(MT-5)에 붙인다. 에코씨앤엠 실데이터는 엄격 전환 뒤에만 넣는다(계획 그대로).
  - 넘긴 것: 병합에서 다른 그룹사 참조까지 옮기기(회사 간 이전 설계 — 지금은 막기), 영업 담당자 선택의 그룹사 묶음(MT-5 전), 계약 분류 서버 저장 검증(§6-1 5번, 에코씨앤엠 사용자가 생기는 MT-5와 함께).
- **2차 "엄격 전환"(12-06, 브랜치 `claude/multi-tenant-mt4b`)**:
  - 조사: DB에 직접 붙는 서비스는 next·메일 게이트웨이(next 이미지, `lib/db.ts`)·worker 셋(backend·converter는 DB 접속 없음). `lib/db.ts`는 요청·트랜잭션·읽기 전용 경로 모두 연결을 내주기 전에 회사 값을 넣는다(`tenants` 조회만 회사 값 없이 — 플랫폼 표). next 로그 36시간 `[tenant] 회사 문맥 없음` 경고 0건. 회사 값을 넣지 않는 곳은 ① 시설 품질 워커 ② 표 소유자 세션(마이그레이션·손 psql) 두 가지.
  - **워커**: next가 작업 메시지(SQS)에 요청 회사·그룹(`currentTenant()`)을 싣고(`lib/ieps/aws-job-queue.ts`), 워커가 메시지 회사마다 연결 풀을 만들어 연결을 빌릴 때 한 번 `set_config('app.tenant_id'·'app.group_id')`(`scraper/lib/facility-quality/postgres.ts` `connectQualityDb(qualityTenant(…))`, `scripts/aws-worker.ts`). 워커 역할은 `tenants`를 못 읽어 그룹도 메시지에서 받는다. 회사 필드가 없는 옛 메시지 = KESI(배포 사이 큐에 남은 작업), 회사만 있고 그룹이 없으면 거부. 로컬 CLI는 `MCM_TENANT_ID`·`MCM_GROUP_ID`(없으면 KESI). 워커 표는 전부 그룹 공유(P) 표.
  - **마이그레이션 세션**: `staging-apply-migrations.ps1`이 `PGOPTIONS`로 `-c app.tenant_id=<-TenantId, 기본 kesi> -c app.group_id=<-GroupId>`를 넣고 끝나면 원래 값으로 되돌린다. 표 소유자는 RLS를 받지 않지만 열 기본값·고친 회사 트리거가 이 값을 쓴다(값 없으면 회사 열 생략 INSERT가 NOT NULL로 실패, 그룹 표 수정 기록이 NULL).
  - **`392_tenant_rls_strict.sql`**: 두 판정 함수 본문에서 대체값만 뺀다(`CREATE OR REPLACE`, 서명·속성 동일 → 정책·기본값이 가리키는 함수 그대로). 390 미적용이면 중단. 되돌리기 = `infra/aws/ops/tenant/mt4-strict-rollback.sql`(과도기 본문, 손 psql — 390 재실행으로는 안 돌아감).
  - **적용 순서**: worker 이미지 빌드·worker:9 등록 → next 배포(`-FacilityQualityEnvironmentFile`로 worker:9 연결, 메시지에 회사 값) → 배포 뒤 경고 0·워커 정상 확인 → 392 적용. 392 전에 옛 워커(worker:8)가 회사 값 없이 돌면 엄격 전환 뒤 작업 행을 못 찾는다 — 순서를 바꾸지 않는다. ADT·intel 872 배치는 `runWithTenant(kesi)`라 재고정 불필요.
  - **리허설(12-06, 스테이징 스키마 사본)**: 383~391 적용(적용 스크립트와 같은 회사 값) → 과도기 시험(회사 문맥 17·격리 2 통과) → 392 적용·재적용·390 재적용 뒤에도 엄격 본문 유지 → RLS 357표·정책 357·기록 트리거 43 불변 → 소유자 세션 회사 값 없으면 회사 열 생략 INSERT가 `tenant_id` NOT NULL로 실패, 회사 값 있으면 KESI → 재무 검사 함수 7개 OK → 엄격 시험(회사 문맥 17·격리 2 통과, 건너뜀 0) → 되돌리기 SQL로 과도기 복귀·다시 392.
  - **적용·배포(12-06)**: PR #244 머지(`885e63a6`) → worker 이미지 `mt4-strict-20261206-131617`로 worker:9 등록(런타임 DB 경계 사전검사 통과) → next:876 배포(태그 deploy-20261206-131734, `-FacilityQualityEnvironmentFile`로 worker:9 연결 확인, 메일 게이트웨이 :156 동반, ADT·intel 872 고정 그대로) → 배포 뒤 회사 문맥 경고·오류 0, 실행 중 worker 없음·작업 큐 0 확인 → 392 스테이징 적용. 앱 역할(`mcm_app`)로 읽기 확인: 판정 함수 엄격 본문, RLS 357표·정책 357·기록 트리거 43, 문맥 없음=함수 NULL·직원·사업장·계약·결재·AI 사용량 모두 0행, KESI 문맥=직원 36·사업장 2,091·계약 1,276·결재 192(적용 전과 같음), 에코씨앤엠 문맥=사업장 2,091(공유)·나머지 0, 재무 검사 함수 7개 OK. 적용 뒤 health 200·앱 로그 오류 0. 적용 스크립트의 `PGOPTIONS`는 끝나고 비워짐 확인. 엄격 전환 뒤 첫 ADT(14:25, 872) exit 0(일요일 수집 0건 — 행 쓰기 경로·03시 intel·worker:9 실제 실행은 다음 실행 때 확인).
  - 격리 시험은 판정 함수 본문으로 392 여부를 읽어 두 상태를 모두 시험한다: 엄격이면 문맥 없는 앱 연결이 회사·그룹 표 0행·쓰기 실패, 관리자 연결은 적용 스크립트처럼 KESI 값을 넣는다. 워커 연결 검사 추가 — 메시지 회사별 세션 값(풀·트랜잭션 모두), 다른 그룹은 자기 그룹 사업장만, 잘못된 회사·그룹 없는 회사 거부, 옛 메시지는 KESI.

### MT-F 재무 설치 계약 개정 (SQL + Next 같은 점검 시간대, 약 5~7일) — MT-0에서 신설(12-01)
재무 기능은 정의 계약(`frontend/lib/finance/*-definition-contract.json` 7개 + DB 검사 함수 `finance_assert_*_definitions`)으로 설치 상태를 고정한다 — 49개 표의 열 목록·순서·인덱스·트리거·제약, 74개 표의 RLS 꺼짐·정책 없음, 함수 177개. 그래서 재무 표는 일반 단계에서 빼고 여기서 한꺼번에 바꾼다.
1. 리허설 DB(스테이징 스키마 사본)에 재무 74표·`audit_log`의 `tenant_id` 열·고유 키 범위화·RLS 정책을 적용한다. 함수 본문은 바꾸지 않는다(RLS가 범위를 처리 — 리허설에서 재무 쓰기 경로 전체로 확인).
2. 그 상태에서 **새 계약을 다시 뽑는다**(JSON + 검사 함수 SQL). 계약 버전 문자열을 올린다.
3. 스테이징 적용: 구조 변경 + 새 검사 함수 SQL → 바로 이어서 새 계약 JSON을 담은 Next 배포. 그 사이 재무 쓰기는 잠시 막히고 조회는 된다(점검 시간대 공지).
4. 회귀 시험: 전표·부가세 신고·카드 지출결의·세금계산서 발행·인식 검토·마감 완결성 검사.
5. 이후 에코씨앤엠 재무 기능을 켠다(기능 스위치).
- `audit_log`가 여기에 묶이므로 MT-F 전까지 감사 로그는 회사 구분이 없다 → MT-2에서 감사 로그 화면에 행위자 소속 회사 필터를 임시로 둔다.

### MT-5 로그인 목록 상자 + 에코씨앤엠 개설 (Next·모바일, 약 1주 + 자료 입력)
1. **로그인 화면**(`app/(auth)/login/page.tsx`): 사번 위에 `CdSelect` "회사" 목록 상자.
   - 목록은 공개 API `GET /api/auth/tenants` → `login_visible=true`인 테넌트의 `tenant_id·display_name`만 반환(사업자번호 등은 노출 안 함).
   - 마지막 선택을 쿠키/로컬 저장소에 기억해 기본 선택. 테넌트가 1개뿐이면 목록 상자를 숨긴다(상용화 후 고객 화면 대비).
   - 로그인 실패 문구는 지금처럼 "사번 또는 비밀번호가 올바르지 않거나…"로 통일(어느 회사에 그 사번이 있는지 알려주지 않음).
   - 아이디·비밀번호 찾기(`/login/find`, `/login/reset`)에도 같은 목록 상자. 재설정 메일 링크에 테넌트 포함.
   - **회사 전환 = 로그아웃 후 다시 로그인**(요청 사양). 상단바에 현재 회사명 표시(셸 크롬, UI 기준 준수).
2. **모바일 앱·데스크톱 위젯**: 로그인 화면에 같은 선택 상자, `/api/mobile/auth/login`에 `tenantId` 전달. 앱은 OTA로 반영(아이콘·네이티브 변경 없음). 푸시 토큰도 테넌트별로 저장됨(T 표).
3. **메일**: 에코씨앤엠도 `@koensain.com` 사용(결정 4) — SES·MX·DNS 작업 없음. 에코씨앤엠 직원 주소는 전역 주소 원장에 에코씨앤엠 소속으로 등록, 게이트웨이 로그인도 원장으로 판정(§6-3).
4. **테넌트 개설 스크립트** `infra/aws/ops/tenant/provision-tenant.mjs`(2차에서 구현, 아래):
   - 회사 프로필(법인명·대표·사업자번호·주소·직인) 입력, 초기 관리자 계정 1개 생성(비밀번호는 사용자가 직접 설정). 에코씨앤엠은 **이재영 전무이사의 관리 전용 계정**(결정 2-1).
   - KESI의 **설정성 시드**(권한 템플릿·역할, 결재 양식·고정 결재선 틀, 휴가 정책, 계약 유형, 메일 서명 틀 등)를 새 테넌트로 복사 — 대상 목록은 MT-0 등록부의 "시드" 표시 표.
   - 사업장 마스터는 복사하지 않는다 — 새 테넌트를 기존 그룹(`'kesi-group'`)에 넣으면 공유 사업장이 바로 보인다. 그룹 밖 고객사는 새 그룹을 만들어 빈 상태로 시작.
   - 멱등·재실행 가능, 실행 전 미리보기(복사 건수) 출력.
5. **에코씨앤엠 자료 입력**: 부서·직원, 급여·4대보험 사업장 정보, 바로빌·카드·계좌 연동(회사별 계약 필요), 결재선. 권오종 부사장 등 KESI 계정이 있는 에코씨앤엠 소속 직원은 새로 만들지 않고 **§6-2 소속 이동 도구로 옮긴다**. 실제 겸직자가 있으면 회사별로 계정이 따로 있다(결정 2).
6. `status='active'`, `login_visible=true`로 전환 → 로그인 목록에 노출.
- **1차 "로그인 회사 선택"(12-06, 브랜치 `claude/multi-tenant-mt5`, 마이그레이션 없음)**:
  - 회사 판정 한 곳 `lib/tenant/login-tenants.ts`: 로그인 목록 = `tenants`의 `status='active' AND login_visible`(1분 캐시). `resolveLoginTenant(값)` — 값이 없으면 기존 회사(목록에 있을 때, 옛 앱·옛 화면·옛 재설정 링크), 목록에 없는 회사·형식 오류는 null → 자격 불일치와 같은 응답(어느 회사에 계정이 있는지 알려주지 않음). 개설 중(provisioning) 회사로는 로그인되지 않는다.
  - 공개 API `GET /api/auth/tenants`(회사 ID·표시 이름만). 웹 `authorize`(자격 `tenant`)·모바일 `/api/mobile/auth/login`(`tenantId`)·아이디 찾기·재설정 요청·재설정 확정이 고른 회사 문맥(`runWithTenant`)에서 계정을 찾는다 — 392 엄격 RLS라 다른 회사 계정은 보이지 않는다(`users.email` 회사 안 유일과 맞물림, MT-3 ⚠ 해소). 재설정 링크는 기존 회사면 옛 모양 그대로, 다른 회사면 `&tenant=`를 싣는다. `fixedTenantRoute(kesi)`였던 세 공개 라우트는 이제 요청 회사.
  - 화면: 웹 로그인·찾기 화면에 `CdSelect` "회사"(`components/auth/LoginTenantField.tsx`), 모바일 앱 로그인에 회사 세그먼트 탭(`apps/mobile/src/lib/login-tenants.ts`, 로그인 전 비밀번호 변경 시트도 같은 회사). **목록 회사가 둘 이상일 때만 보인다** — 지금은 KESI 하나라 화면 변화 없음. 마지막 선택을 브라우저 localStorage·앱 저장소에 기억. 상단바 계정 영역(이름 아래 줄·계정 메뉴)에 현재 회사 이름 — 역시 목록 회사가 둘 이상일 때만(`shellTenantName`).
  - 매뉴얼 `start.login`·변경 기록. 시험: 판정 단위 시험(tenant-context), 목록·개설 전 거부·상단바 이름(tenant-isolation, 엄격 리허설 DB 통과).
  - 반영: next 배포만으로 웹·API 동작. 모바일 화면은 OTA(회사가 둘 이상이 되기 전까지는 옛 앱도 그대로 로그인 — 값 없으면 기존 회사). ⚠ 에코씨앤엠을 `login_visible`로 열기 **전에** 모바일 OTA·위젯 재export를 끝낸다(옛 앱에는 회사 선택이 없어 에코씨앤엠 직원이 로그인할 수 없다).
  - **배포(12-06)**: PR #245(ab875690) → next:877(`deploy-20261206-144248`, 메일 게이트웨이 :157 같은 이미지). 확인: `/api/auth/tenants` = KESI 하나, 로그인 화면·상태 점검 200, 모바일 로그인 틀린 자격 401(같은 문구).
- **2차 "개설 스크립트"(12-06, 브랜치 `claude/multi-tenant-mt5b`, 393·394)**:
  - **MT-3 판정 누락 보완**: 키 열 이름이 `*_id`라 대리 키로 판정됐지만 코드는 상수 한 행('default'·'budget-org')으로 쓰는 표 5개 — `company_profile`·`leave_settings`·`attendance_settings`·`meal_out_alert_settings`·`ai_budgets`. 키에 회사가 없으면 새 회사는 자기 행을 못 만들고, 엄격 RLS 아래 옛 `ON CONFLICT (id)`는 보이지 않는 KESI 행과 충돌해 저장이 실패한다. 같은 이유로 회사가 빠진 고유 인덱스 4개(AI 예산 알림 중복 방지·권한 템플릿 부여(`tpl-*` 코드 고정)·계약 세분류 이름·전결 규칙(부서장 규칙 `user_id` NULL)). 생성기 `build-registry.mjs`에 `CODE_FIXED_ID_TABLES` 5개·`FORCE_SCOPE_KEYS` 4개를 더해 등록부·코드 목록을 다시 만들었다.
  - **393(확장)**: 9개 표에 `(tenant_id, …)` 고유 인덱스 추가 — 옛 키와 공존, 동작 변화 없음(고정 revision 배치도 그대로). **394(수축)**: 5개 표 PK를 회사 포함 키로 교체, 옛 고유 인덱스 4개 삭제. 393 인덱스가 없으면 중단.
  - 앱: 위 5개 표의 `ON CONFLICT`를 `(tenant_id, …)`로. 회사 프로필의 "다른 회사는 아직 저장할 수 없음" 막기를 제거(회사마다 자기 'default' 행).
  - ⚠ **적용 순서: 393 → next 배포 → 394**. 옛 next(`ON CONFLICT (id)`)는 394 뒤 설정 저장(휴가 기준·근태 기준·식사 외출 알림·AI 예산·회사 프로필)이 실패하고, 새 next는 393 없이 같은 저장이 실패한다.
  - **개설 스크립트** `infra/aws/ops/tenant/provision-tenant.mjs`(스테이징 래퍼 `infra/aws/ops/staging-provision-tenant.ps1` — 마스터 시크릿·터널). 한 트랜잭션, 기본은 미리보기(끝까지 실행 후 ROLLBACK·표별 건수), `--apply`일 때만 COMMIT. 표마다 "새 회사 행이 0개일 때만" 복사 → 재실행 멱등, 관리자가 고친 값을 되살리지 않는다. 고유 키 충돌이 하나라도 있으면 `--apply` 중단. 394 전이면 단일 행 표는 "보류"로 표시하고 `--apply`를 거부.
    - 복사: 권한 템플릿·부여(부서 지정 해제), 결재 양식 폴더·양식·현재 판·연계 동작·결재선 틀(대리 결재자 제거)·알림·조직 폴더 정책, 휴가 유형·안내 틀, 휴가·근태·식사 외출 기준, 파일 보존 정책·지출 분류·숙박 수당·견적 상황 코드, AI 예산(수신자 비움), 할 일 업무 유형·마일스톤. 사람 열은 NULL, 시각 열은 지금.
    - 회사별 값(`TENANT_PROFILES.ecocnm`): 계약 대분류 '기술진단'(세분류 하수처리시설·하수관로·시설및관로), 할 일 업무 유형에 '기술진단', 양식 용역 분류 선택지 ['기술진단','기타'], 회사 프로필 기본 행(법인명·사업자번호). 꺼진 기능(재무·급여·성과급)의 양식은 사용 안 함·연계 동작 끔.
    - 복사 안 함(미리보기에 이유 출력): 부서·직급(새 회사 관리자가 입력), 기존 직원을 지정한 규칙(역할 담당자·결재 열람자·계약 분류 열람·회의 규칙), 기존 회사 계약 분류·업종, 문서번호 순번(1부터), 급여·사규, 기존 회사 업무·자산·콘텐츠(회사소개서·영업 발굴). 사업장은 그룹 공유라 복사 대상이 아니다.
    - 초기 관리자: `--admin-login`·`--admin-name` → `role='admin'`·`tpl-system-admin` 부여·첫 로그인 비밀번호 변경 강제. 임시 비밀번호는 COMMIT 뒤에만 출력.
  - **숨김 회사 로그인**: `status='active'`이면서 `login_visible=false`인 회사는 목록에 없고 `/login?tenant=<id>` 지정 링크로만 고른다(고른 값은 브라우저가 기억 — 비밀번호 변경 뒤 돌아온 로그인 화면에서도 유지). 상단바에는 숨김 회사 이름이 보인다. 개설 중(provisioning) 회사는 여전히 로그인 불가. → 에코씨앤엠을 숨김으로 열어 관리자가 자료를 입력한 뒤 `login_visible`로 공개.
  - 검증: 리허설 PG(엄격 RLS)에서 소유자·앱 역할 두 경우 개설·재실행(전부 건너뜀)·KESI 행 불변, tenant-context 18/18·tenant-isolation 3/3, 브라우저로 지정 링크 로그인 → 비밀번호 변경 → 상단바 "에코씨앤엠"·계약 분류 화면 '기술진단' 확인.
  - **적용(12-06)**: PR #246 머지(233b7761) → 393 적용(인덱스 9·무효 0) → next:878(`deploy-20261206-155317`, worker:9 연결, 메일 게이트웨이 :158, ADT·intel 872 유지 — 상태 점검·로그인 200, 로그 오류 0) → 394 적용(회사 포함 PK 5·옛 인덱스 0·KESI 설정 행 불변) → 개설 미리보기(키 충돌 0, 권한 부여 323·양식 24 중 8종 사용 안 함·결재선 틀 22·휴가 유형 27, 변경 없음). 개설 적용(`-Apply`)·회사 상태 전환은 사용자 결정 뒤.
  - **에코씨앤엠 개설(12-06)**: 스크립트에 `--admin-position`(새 회사에 그 이름 직급 1행 — 직급 표는 복사 대상 아님)·`--open-hidden`(같은 트랜잭션에서 provisioning → active·숨김) 추가. 관리자 = 이재영 전무이사(에코씨앤엠 사번, KESI 계정과 별개 — 사번 중복은 회사 안에서만 검사), 직급 '전무이사'(순위 95 = KESI '전무'). 결과: 에코씨앤엠 권한 부여 323·양식 24(사용 16)·관리자 1·기술진단 1, KESI 건수 불변, 로그인 목록은 KESI만·`/login?tenant=ecocnm`은 에코씨앤엠 선택. ⚠ 관리 전용 계정 구분(결정 2-1: 인사 목록·급여·결재선 자동 배정 제외)은 아직 없다 — 일반 관리자 계정.
  - 남은 MT-5: 소속 이동 도구(§6-2)·메일 게이트웨이 로그인·대용량 첨부·수신 확인 회사 판정(§6-3)·영업 담당자 그룹사 묶음(`group_member_directory`)·계약 분류 서버 검증·에코씨앤엠 자료 입력·로고/직인/양식 업로드·공개 전 모바일 OTA·위젯 재export. 관찰: 홈 날씨 위젯 위치가 회사 주소를 따르지 않는다.
- **3차 "남은 MT-5"(12-06, 브랜치 `claude/multi-tenant-mt5d`, 395)**:
  - **계약 분류 서버 검증(§6-1 5번)**: `assertServiceSelection`(`lib/contracts/service-categories-server.ts`) — 대분류가 바뀌면 이 회사의 사용 중 대분류여야 하고, 세분류는 그 대분류의 사용 중 세분류(이름·별칭)여야 한다(400). 이미 저장된 값 그대로·분류 비움·목록에 없는 옛 대분류의 세분류·견적 복수 세분류는 통과. 계약 등록·수정·변경 이력 저장과 견적 양식 작성·수정 저장(최종 승인 시점이 아니라 — 승인이 실패하지 않게)에 붙였다.
  - **영업 그룹사 직원(§3-4)**: `lib/tenant/group-directory.ts` — 389 `group_member_directory()`로 같은 그룹 다른 회사 직원(이름·회사·부서명·직급)을 읽는다. 영업 담당인력 조직도(`/api/sales/org`) 아래 "그룹사 › 회사" 묶음, 영업건 담당자·대표 참여자·참여자·활동 작성자·활동 담당자 이름을 "회사명 이름"으로 채우고, 영업 담당자 목록에 다른 회사 담당자를 남긴다(부서 칸에 회사명). 담당자 지정 뒤 같은 그룹 다른 회사마다 영업 열람 권한 동기화(`syncSalesStaffGrantsInGroup`).
  - **메일 회사 판정(§6-3, 395)**: 소유자 권한 함수 5개(실행 권한 `mcm_app`만, 회사 ID·존재 여부·최소 열만 돌려줌) — `mail_address_tenants(주소[], 회사 도메인[])`(원장 → 메일함 주소 → 회사 도메인의 메일함 앞자리 → 별칭 → 직원 주소 앞자리 순), `mail_message_tenant`·`mail_large_attachment_tenant`(공개 라우트), `mail_local_part_taken`(주소 앞자리 전 회사 충돌), `group_member_mail_directory(도메인)`(그룹사 직원 이름·회사·부서·직급·주소). 앱 `lib/mail/tenant-resolve.ts` — 395 미적용(함수 없음)이면 기존 회사로 판정(회사가 하나뿐이던 동작).
    - 수신 틱: 바깥은 기존 회사, 메일마다 수신 주소를 회사별로 묶어 그 회사 문맥에서 수신자 판정·저장·푸시(원문은 한 번만 읽음). 판정 못 한 주소는 기존 회사 판정에서 걸러져 지금처럼 버려진다. 회사 간 메일(KESI↔에코씨앤엠)도 이 경로로 상대 회사 메일함에 들어간다.
    - 공개 라우트: 수신 확인 픽셀(`/api/mail/track`)·대용량 첨부(`/api/mail/large/[token]`)는 그 메일·첨부의 회사 문맥.
    - 외부 메일 프로그램 게이트웨이: 로그인 주소로 회사를 정해 그 문맥에서 기능 켜짐(회사별 설정)·잠금·메일함·앱 비밀번호를 확인하고, 세션의 저장소 호출(`tenantScopedStore`)·SMTP 발송을 그 회사 문맥으로 다시 감싼다(소켓 콜백은 서버를 연 기존 회사 문맥을 물려받기 때문).
    - 계정 발급 주소 앞자리 충돌을 전 회사 기준으로(`mail_local_part_taken`, 지금까지는 RLS 아래 자기 회사만 보여 다른 회사와 겹치면 고유 인덱스 위반 500). 별칭(전역 표): 목록·수정·삭제·수신 라우팅·자동완성은 자기 회사 행만, 이름 중복은 전 회사 기준.
    - 받는 사람 자동완성에 그룹사 직원 항목(설명 칸 맨 앞 회사명).
  - 시험: tenant-isolation 6/6(엄격 리허설 DB, 395 적용) — 메일 판정·공개 라우트·충돌·별칭·자동완성·게이트웨이 문맥, 게이트웨이 프로토콜 시험 통과.
  - **소속 이동 도구(§6-2, 396)**: `infra/aws/ops/tenant/transfer-user-tenant.mjs`(스테이징 실행기 `infra/aws/ops/staging-transfer-user-tenant.ps1`). 표 소유자 연결 한 트랜잭션, 기본 미리보기(ROLLBACK), `--apply`만 COMMIT. 차단(살아 있는 역할 14종 — 고정 결재선 역할·틀·직원별 규칙·열람자·대결·전결 위임·전결 규칙·보직·결재 대기·진행 중 기안·반복 회의·진행 중 용역 참여·함께 쓰는 할 일 보드·남의 보드 미완료 할 일)과 도착 회사 고유 키 충돌(로그인 ID·이메일·사번·ADT 사번)이 있으면 적용 거부. 이동: 계정·인사 마스터·학력/경력/자격/인사 문서·메일함 일체·혼자 쓰는 할 일 보드 일체·개인 설정·개인 문서함(출발 회사 부서·직급 지정은 비움). 정리: 권한 배정·분류 열람·결재선 즐겨찾기·비상 연락망 줄·첨부 개인 규칙·용량 한도·재설정 토큰·남의 보드 멤버십·브리핑 수신. 남김: 결재·계약·급여·근태·휴가 원장·용역 이력·대화·게시글·접속 기록(건수 보고). 영업(그룹 공유)은 경고만.
    - **파일**: 옮긴 행이 가리키는 앱 데이터 버킷 객체(메일 첨부·원문·대용량 첨부·가져오기 업로드·인사 사진·인사 문서·개인 문서)를 도착 회사 물리 키로 복사(원본 유지, 실패하면 DB 도 ROLLBACK). 수신 버킷 원문(`inbound/`)은 회사 구분이 없어 그대로.
    - **옛 회사 세션 끊기**: `users` 열 추가 대신 이동 기록 표 `tenant_transfer_log`(전역, 앱은 읽기만)를 1분 캐시로 읽어 "토큰 회사 ≠ 마지막 이동 도착 회사"면 웹 JWT 콜백이 세션을 끝내고 모바일 토큰은 401(`lib/tenant/transfer-guard.ts`). 되돌리면(같은 도구로 복귀) 마지막 기록 기준이라 다시 유효.
    - **KESI 회사소개서 유지 — 설계 변경**: 계획(아래 §6-2)의 "직접 입력 인물 칸 확장" 대신 회사 소유 표 `catalog_retained_people`에 이동 시점 인사 스냅숏(이름·소속·직급 서열·등급·입사일·사진 키·학력/자격/경력)을 남기고(`--keep-catalog`), 회사소개서 인물 목록·학력/자격/경력·인사 사진 읽기가 재직자와 함께 읽는다. 노출·구획·순서 설정(`catalog_people_meta`)은 출발 회사에 그대로 남아 그대로 쓰이므로 렌더러를 고치지 않고 "지금과 똑같이"가 된다. 인물 노출 관리 목록에도 나오며, 빼려면 그 화면에서 '싣지 않음'. 복귀하면 스냅숏은 'ended'. 한계: 조직도 기본안(다시 불러오기)의 부서 인원에서는 빠진다(확정본은 그대로).
    - **대화 이름**: 대화방·메시지는 출발 회사 기록으로 남고 옮긴 사람의 계정이 RLS로 안 보여 INNER JOIN 에서 그가 보낸 메시지가 사라지던 쿼리(방 멤버·메시지·답장·검색·DM 상대)를 LEFT JOIN + 그룹 직원 목록 이름("회사명 이름")으로. 멘션 대상에서는 빠진다(알림이 가지 않게).
    - 시험: tenant-isolation 7/7(엄격 리허설 DB 두 곳) — 미리보기 무변경·차단 시 거부·적용 결과(이동·정리·남김)·회사소개서 스냅숏(앱 역할로 목록에 남음)·세션 판정·메일 주소 새 회사·대화 메시지 이름·복귀. tenant-context 18/18(개설 전 DB). 파일 복사는 S3 없는 로컬이라 미검증(`--skip-files`) — 스테이징 미리보기의 파일 수로 확인.
  - **관리 전용 계정 구분(결정 2-1) — 추가 구현 없음**: 개설 스크립트가 만든 관리자는 `users` 행만 있고 직원 프로필(`employee_profiles`)이 없다. 인사 목록·조직도·급여·결재선 자동 배정(부서장 보직)·그룹 직원 목록은 모두 직원 프로필 기준이라 이미 빠진다. 관리자가 실제 직원이면 직원 프로필을 따로 등록한다(그때부터 인사·결재 대상). 구분 열은 상용화(MT-6) 때 필요하면 둔다.
  - ⚠ 적용 순서: **395 → 396 → next 배포**(함수·표가 없어도 코드는 기존 동작으로 대체되므로 순서가 바뀌어도 KESI 동작은 같다 — 회사소개서 인물 노출 저장만 396 전후로 확인 쿼리 1회). 메일 게이트웨이는 next 이미지를 쓰므로 같은 배포로 반영. 소속 이동 실행(권오종 부사장)은 배포 뒤 미리보기 → 차단 항목 정리 → 적용, 사용자 결정 뒤.
  - **적용(12-06)**: PR #248 머지(ea167902) → 395·396 적용(함수 5개 소유자 권한·`mcm_app`만 실행, `tenant_transfer_log` 앱 읽기만·RLS 없음, `catalog_retained_people` RLS·정책, 실제 메일함 주소 판정 kesi) → next:879(`deploy-20261206-183841`, 메일 게이트웨이 :159, ADT·intel 872 유지 — 상태 점검·로그인·`/api/auth/tenants` 200, next·게이트웨이 로그 오류 0).
  - **권오종 부사장 이동 미리보기(12-06, 변경 없음)**: 이동 도구가 PG* 접속에 TLS 옵션을 주지 않아 pg 기본 인증서 검증으로 실패(`unable to get local issuer certificate`) → 개설 스크립트와 같은 `ssl: { rejectUnauthorized: false }`로 수정. 결과: 차단 1(KESI 고정 결재선 "임원 취급" `exec_member` — `/approval/fixed-lines`에서 해제), 키 충돌 0, 경고 3(영업건 참여·영업 담당자 목록 — 그룹 공유라 유지, 대화방 1 — 남김), 이동(계정·직원·경력 7·인사 문서 1·학력 1·메일함 1·주소 3·폴더 6·메일 8), 정리(권한 배정 2·비상 연락망 줄 1), 남김(근태 84·연차 원장 1·근로계약 1), 회사소개서 스냅숏(영업관리본부 부사장·사진), 파일 2개 복사 예정. 적용은 임원 취급 해제 → 다시 미리보기 → `-KeepCatalog -Apply`, 사용자 결정 뒤.
  - **권오종 부사장 이동 적용(12-06)**: KESI 임원 취급 해제(사용자가 화면에서 — 앱 브라우저 창은 확인 대화상자를 취소로 답해 직접 처리) → 재미리보기 차단 0 → `-KeepCatalog -Operator 이재영 -Apply` COMMIT(기록 `tt-898bb497eef34b95`), 파일 2개 복사(`tenants/ecocnm/`). 점검: KESI 문맥에서 계정·직원·메일함 안 보임, 권한 배정 0, 근태 84 남음, 회사소개서 스냅숏 active(영업관리본부 부사장·사진); 에코 문맥에서 계정 active(member)·직원(부서·직급 비어 있음)·메일함 1·메일 8·경력 7, 주소 3개 판정 ecocnm; next·게이트웨이 로그 오류 0. 남은 일: 에코씨앤엠 관리자가 부서·직급·입사일·권한 입력, 본인에게 다음 로그인 때 "에코씨앤엠" 선택 안내.
- **4차 "공개 준비"(12-06, PR #250 머지 ca82164c)**:
  - **날씨 위젯 회사 위치**(위 관찰 해소): `GET /api/home/location`(`lib/home/company-location.ts`) — KESI는 null(화면 상수 그대로), 다른 회사는 회사 프로필 주소를 카카오 로컬로 지오코딩한 좌표·"시도 시군구" 라벨(회사·주소별 하루 캐시, 실패 1시간). 웹 위젯·앱 훅(휴대폰·PC 위젯)은 실제 위치를 얻기 전·못 얻었을 때만 쓴다. 에코씨앤엠은 회사 프로필 주소를 입력하면 반영(지금 비어 있음).
  - **m-app 재export**(번들 `entry-e1944a29`, 로그인 회사 선택 포함) → next:880(`deploy-20261206-203206`, 메일 게이트웨이 :160, ADT·intel 872 유지, 상태 점검·로그인·새 번들 200, 로그 오류 0, KESI `/api/home/location` = null). 첫 시도는 Docker Desktop 엔진이 꺼져 빌드 전 실패 → 켜고 재실행.
  - **모바일 OTA** `a0aa618d-77c3-40ca-850d-1fa7dcb783ef`(production, 런타임 1.2.0, android·ios — hbc 에 koensain.app·회사 선택·회사 위치 있음, LAN 주소 없음).
  - ⇒ 공개 전 기술 선행 조건(OTA·위젯 재export) 완료. 남은 MT-5 = 사람 작업: 에코씨앤엠 자료 입력(부서·직원·회사 주소·로고/직인/HWPX 양식·권오종 부서/직급/권한) → `login_visible=true` 공개(사용자 결정). PC 위젯 설치본(셸)은 변경 없음 — 화면은 원격 m-app 이라 재설치 불필요.
- **5차 "로그인 목록 공개·직급 관리"(12-07, 마이그레이션 없음)**:
  - **공개**: 사용자 요청으로 스테이징 `tenants` 에코씨앤엠 `login_visible=true`(01:49 UTC). `/api/auth/tenants` = KESI·에코씨앤엠. 되돌리기는 같은 값 false.
  - **직급 기본값**: KESI 직급을 기본 권한 템플릿까지 에코씨앤엠에 복사(14행 추가, 2개는 화면에서 이미 추가돼 있어 건너뜀, '전무'는 '전무이사'(95)와 같은 자리라 제외 → 17개).
  - **직급 관리 화면** `/admin/users/positions`(`org.edit`): 이름·순위·기본 권한 추가·수정·삭제. 직원·계정·인사 이력이 쓰는 직급은 삭제 거부(409, 부서 편집의 칩 삭제도 같음 — 외래키가 SET NULL이라 직원 직급이 조용히 비던 문제). 새 직급 ID는 항상 임의 값(`positions` 기본키가 회사 구분 없는 `position_id`라 영문 이름에서 만든 ID가 회사끼리 겹칠 수 있었다).

### MT-6 상용화 준비 (후속, 이번 범위 밖 — 방향만 고정)
- **플랫폼 관리 화면**(`/platform/tenants`): 테넌트 개설·정지·기능 스위치·사용량. 테넌트 관리자와 분리된 "플랫폼 운영자" 권한.
- **요금제**: 1단계에서 도입한 `tenant_features`(§6)를 요금제·플랜과 연결.
- **사용량 계량**: AI API 사용량(이미 표 존재)·저장 용량·사용자 수를 테넌트별 집계.
- **테넌트 식별 방식 전환**: 공개 목록 상자는 고객사가 늘면 정보 노출이므로, 상용화 시 **하위 도메인**(`kesi.<서비스도메인>`) 또는 **회사 코드 입력**으로 바꾼다. 그룹사(KESI·에코씨앤엠)만 목록에 남기는 것도 가능(`login_visible`).
- **통합 계정(선택)**: 한 사람이 여러 회사에 속하면 한 번 로그인 후 회사 전환 — 전역 `identities` 표 + 테넌트 멤버십. 1단계의 "회사별 계정"에서 무손실로 이행 가능하게 사번·메일을 정규화해 둔다.
- **데이터 반출·파기**: 테넌트 단위 내보내기(해지 시 고객 데이터 반환)·영구 삭제·백업 복구 런북. 개인정보 컴플라이언스(접속기록)도 테넌트별.
- **공용 사업장 층 분리**: 그룹 밖 고객사가 생기면 `facilities`의 IEPS 공공 필드를 공용 층(G)으로 빼고, 그룹 공유 층(P)에는 그룹 고유 영업 정보만 남긴다. 그 전까지는 다른 그룹 고객사가 KESI 그룹의 사업장 자료를 볼 길이 없다(P 정책이 그룹 단위로 막음).
- **환경 분리**: 현재 스테이징만 운영 중이므로 상용 운영 환경(prod) 구축과 함께 검토.

---

## 5. 개발 규칙 추가 (CLAUDE.md 반영 예정)
- 새 표는 마이그레이션과 같은 커밋에서 `tenant-table-registry.json`에 등급(T/P/G/S)을 등록한다. T 표는 `tenant_id`, P 표는 `group_id` 열과 RLS 정책을 같은 파일에서 만든다.
- P 표(그룹 공유)의 행을 지우거나 합치는 코드는 그룹 전체 참조 함수로 검사한다(RLS 아래의 `COUNT`는 자기 회사 참조만 센다).
- 앱 코드에서 풀 직접 사용 금지, 항상 `getDb()`/`withDbWrite()`/`withDbRead()`.
- 세션 없는 코드(틱·배치·스크립트)는 `runWithTenant()` 안에서만 DB를 쓴다.
- 회사명·사업자번호·발신 주소를 문자열로 쓰지 않고 테넌트 프로필·연동 설정에서 읽는다.
- 계약 대분류 등 회사가 편집하는 분류의 **이름으로 분기하는 코드를 새로 만들지 않는다** — 분류 행의 속성 열을 읽는다(§6-1).
- 회사 데이터를 모듈 전역 변수에 캐시할 때는 반드시 테넌트별 키를 쓴다.
- 운영 SQL(소유자 역할)은 RLS를 우회하므로 조회·수정 시 `WHERE tenant_id = …`를 반드시 쓴다.

## 6. 기능 범위 — 에코씨앤엠 1단계 (2026-12-01 결정: 권장안대로)
- **켬**: 그룹웨어(전자결재·메일·대화·일정·할 일·파일함·공지), 인사·근태·휴가, 급여, 계약·견적, 재무(전표·부가세·지출).
  - 단, 급여·재무는 MT-F(회사 구분 열) 완료 전까지 끈 채로 시드한다(384, 결정 ⑦과 함께 켠다).
- **끔(초기)**: intel 영업 발굴·회사소개서 스튜디오·제안서 AI·입찰 패키지 — KESI 고유 콘텐츠·수집 비용이 걸려 있어 에코씨앤엠 요구가 확인되면 켠다. 성과급 산정도 목록에 없으므로 끈 상태로 시작(→ §6-1 `bonus_category`는 NULL).
- **기능 스위치를 1단계에 앞당겨 도입**(원래 MT-6): `tenant_features(tenant_id, feature_key, enabled)`(S 등급). 
  - 판정은 권한 요약(`perms`)과 같은 경로에서 한다 — 로그인 시 JWT에 켜진 기능 목록을 싣고, 사이드바 메뉴·화면 게이트·API 가드(`requirePermission` 계열)가 "기능 꺼짐"이면 메뉴를 숨기고 403을 준다. 권한이 있어도 기능이 꺼져 있으면 못 쓴다.
  - 꺼진 기능의 내부 틱(intel 브리핑·회사소개서 갱신·입찰 알림 등)은 테넌트 순회에서 건너뛴다.
  - 홈 대시보드 위젯·통합 검색·사용 매뉴얼(`content/manual`)도 꺼진 기능은 숨긴다.
  - KESI는 전 기능 켬으로 시드 → 동작 변화 없음.
  - MT-2에 구현, MT-5에서 에코씨앤엠 값 시드. 상용화 때 요금제와 연결한다(MT-6).

## 6-1. 회사별 계약 대분류 — 에코씨앤엠은 '기술진단' 하나 (2026-12-01 사용자 요청)

에코씨앤엠은 현재 **하수처리시설·하수관로 기술진단**만 사업 분야로 하므로, 계약 대분류는 KESI의 5종이 아니라 **'기술진단' 하나만** 있어야 한다.

### 현재 구조에서 걸리는 점
| 항목 | 현황 | 그대로 두면 |
|---|---|---|
| 분류 표 키 | `contract_service_types.type_id` PK 고정 문자열, `label` 전역 UNIQUE. 세분류는 `type_id` FK(ON DELETE CASCADE) | 두 회사가 같은 이름·ID를 못 가짐 |
| 빈 표 대체 | `loadContractServiceTypes()`가 표가 비면 `DEFAULT_CONTRACT_SERVICE_TYPES`(KESI 5종)를 씀 | 에코씨앤엠 분류가 비는 순간 KESI 5종이 나타남 |
| 프로세스 캐시 | 같은 함수의 모듈 전역 `cache`와 `setContractServiceSnapshot()` 전역 스냅샷 | 한 회사의 분류 목록이 다른 회사 화면에 뜸 |
| 이름에 묶인 코드 매핑 | `lib/quote/types.ts`·`lib/approval/docs.ts`(견적번호 종류: 매핑 없으면 '기타' 순번), `lib/bonus/shared.ts`(성과급 귀속: 매핑 없으면 '통합허가'), `lib/todo/work-types.ts`(할 일 업무 유형), `lib/approval/trip.ts`(출장 계약 구분 **고정 5종 목록**), `lib/intel/project-intelligence-rules.ts`(영업 발굴 매핑), `lib/work-plan/constants.ts`(업무계획 목록), `lib/ieps/contract-tree-style.ts`·`lib/ieps/contracts.ts`(계약 트리 색·순서 — **'기술진단'은 이미 있음**), `lib/recruit/meta.ts`(채용 부문, '기술진단' 있음) | '기술진단' 견적이 '기타' 순번으로 번호가 매겨지고, 출장 신청서에 KESI 5종이 뜨는 등 회사에 안 맞는 동작 |
| 분류별 열람 권한 | `contract-type-view-grants`(377) | 회사별 분류 기준으로 다시 묶여야 함 |

### 설계
1. **분류 표는 T 등급(회사 소유)** — 회사마다 자기 대분류·세분류를 가진다. MT-3에서 키를 `(tenant_id, type_id)`·`(tenant_id, label)`로, 세분류 FK도 `(tenant_id, type_id)` 복합으로 바꾼다.
2. **이름에 묶인 매핑을 데이터로 옮긴다**(MT-3, 상용화 필수 작업): `contract_service_types`에 속성 열 추가 —
   `quote_no_label`(견적번호 종류), `short_label`(결재 약칭), `bonus_category`(성과급 귀속), `todo_work_type`(할 일 업무 유형), `tree_style_key`(계약 트리 색·순서), `intel_code`(영업 발굴 매핑, 없으면 NULL), `is_fallback`(매핑 없는 값이 귀속될 기본 분류).
   - KESI 5종 행에는 지금 코드 매핑과 같은 값을 시드 → **KESI 동작은 그대로**.
   - 코드의 9곳은 "이름 → 상수표" 대신 "현재 회사 분류 행의 속성"을 읽는다. '기타'·'통합허가'로 떨어지던 대체 규칙은 `is_fallback` 행으로 바뀐다.
   - 출장 신청서·업무계획처럼 고정 목록을 쓰던 화면은 회사 분류 목록을 읽는다.
   - **진행(12-05, 388)**: `quote_no_label`·`todo_work_type`·`is_fallback`만 만들었다. 출장 신청서 분류는 이미 회사별 양식 필드(MT-5 개설 때 '기술진단'), 계약 트리 색·순서는 이름 부분 일치로 '기술진단' 포함, 성과급·영업 발굴은 에코씨앤엠에서 꺼짐 → `short_label`·`tree_style_key`·`bonus_category`·`intel_code`는 필요할 때 더한다(§4 MT-3 3차).
3. **빈 표 대체 규칙 변경**(MT-2): 코드 기본 목록은 "표 자체가 없을 때(348 적용 전)"에만 쓰고, 표는 있는데 그 회사 행이 0개면 빈 목록 + 관리자 안내를 띄운다.
4. **캐시를 회사별로**(MT-2): `cache`를 `Map<tenantId, …>`로, 전역 스냅샷은 요청 단위 조회로 바꾼다. 같은 유형의 캐시 33개 파일을 MT-0에서 전수 점검한다.
5. **서버 저장 검증**: 계약·견적·계약서 저장 시 `service_type`이 **그 회사의 사용 중 분류**인지 서버에서 확인 → 에코씨앤엠에서 KESI 분류로 저장할 수 없다.
6. **그룹 공유 사업장과의 관계**: 사업장은 그룹 공유지만 계약은 회사별이므로, KESI 화면의 사업장 계약 트리에는 KESI 계약(5종)만, 에코씨앤엠 화면에는 기술진단 계약만 보인다. 사업장 화면에 "그룹사 거래 있음"을 보여 줄 필요가 있으면 그룹 참조 함수(§3-3)로 회사명·대분류·건수만 표시한다.

### 에코씨앤엠 시드(MT-5 개설 스크립트)
- 대분류: **'기술진단'** 1개 (`type_id='tech-diagnosis'`, `quote_no_label='기술진단'`, `is_fallback=true`, `tree_style_key`=기존 기술진단 색, `intel_code=NULL`). KESI 분류는 복사하지 않는다(개설 스크립트의 시드 복사 대상에서 `contract_service_*` 제외).
- 세분류(12-01 확정, 이 순서): **'하수처리시설'**, **'하수관로'**, **'시설및관로'**(하수처리시설과 하수관로를 함께 진단하는 계약). 이름 고정(`lock_reason`) 없음. 이후 추가·이름 변경은 에코씨앤엠 관리자가 `/admin/contract-service-categories`에서 직접 한다(대분류 추가도 가능 — 사업 분야가 늘면 코드 수정 없이 추가).
- 견적번호 규칙 `견적:기술진단` 독립 순번(채번 규칙 표는 MT-3에서 회사별).
- 성과급 귀속(`bonus_category`)은 에코씨앤엠의 성과급 기능 사용 여부(결정 3)에 따라 정하고, 쓰지 않으면 NULL.

## 6-2. 회사 간 소속 이동 — 권오종 부사장 → 에코씨앤엠 (2026-12-01 사용자 지시)

권오종 부사장은 KESI 계정을 **에코씨앤엠으로 소속 변경**한다(두 회사 계정 병행 아님). 실제 소속은 이미 에코씨앤엠이므로(11-05 직원 일괄 등록 때 확인), "KESI 시스템에 등록돼 있던 계정을 실제 소속 회사로 바로잡는" 작업이다. 같은 일이 앞으로도 생기므로(전출·전적, 상용화 시 그룹사 간 이동) 일회성 SQL이 아니라 **소속 이동 도구**로 만든다.

### 원칙
- **계정은 옮기고 회사 기록은 남긴다.** `users` 행의 `tenant_id`를 바꿔 `user_id`·사번·비밀번호를 유지한다 → 로그인 시 회사 목록에서 '에코씨앤엠'을 고르면 같은 사번으로 들어간다.
- KESI에서 그가 기안·결재한 문서, 담당한 계약·견적, 감사·접속 기록은 **KESI 소유로 남는다**(회사 기록). 이 기록의 이름 표시는 그룹 직원 목록(§3-3 `group_member_directory`)으로 계속 보인다.
- 이동 후 KESI 자료는 볼 수 없고 KESI 결재선에도 들어가지 않는다(12-01 확정, §9 결정 5).

### 데이터별 처리
| 구분 | 대상(예) | 처리 |
|---|---|---|
| 계정·인사 마스터 | `users`, 직원 프로필·학력·경력·자격·증빙(`employee_*`), 비상 연락망 표시 설정 | **이동**(`tenant_id` 변경). 에코씨앤엠 조직·직위·입사일은 이동 후 에코씨앤엠 관리자가 입력 |
| 회사 업무 기록 | 결재 문서·결재선 이력, 계약·견적·계약서, 재무 전표·지출결의, 감사 로그(`audit_log`), 접속기록 | **KESI에 남김** |
| KESI 급여·근태·휴가 원장 | 급여대장·4대보험·연말정산·근태(ADT)·휴가 사용/잔여 | KESI에 행이 있으면 **남김**(KESI가 지급·관리한 기록), 에코씨앤엠에서 새로 시작. 행이 있는지는 이동 전 점검에서 확인 |
| 권한 | KESI 역할·권한 템플릿·분류별 열람 권한(377) | KESI 쪽 **삭제**, 에코씨앤엠 역할 새로 부여(초기 관리자 후보인지 결정 2-1) |
| 개인 업무공간 | 메일함, 할 일, 개인 일정, 대화방, 개인 파일, 주소록 개인 연락처, 알림 설정·푸시 토큰 | 표별로 **이동/남김 선택**. 기본 제안: 할 일·개인 일정·개인 연락처·알림 설정 이동, 대화방은 KESI 직원과의 방이라 남김(읽기 불가). 메일은 두 회사가 `@koensain.com`을 함께 쓰므로(결정 4) **주소·메일함을 사람과 함께 이동**(§6-3) |

### KESI 쪽 "살아 있는 역할" 정리 (이동 전 필수)
이동하면 KESI에서 그의 행이 안 보이므로, 지금 진행 중인 역할에 그가 걸려 있으면 KESI 업무가 멈춘다. 도구는 이동 전 **영향 보고서**를 만들고, 하나라도 남아 있으면 이동을 막는다.
- 고정 결재선(335)·직원별 추가 결재자·참조·열람(353)·결재 관리자 고정 참조(346)의 결재자/참조자
- 대결·전결 위임(301)의 위임자·수임자
- 부서장·겸직 보직(300)
- **진행 중인 결재 대기**(그가 다음 결재자인 문서)
- 진행 중 계약·견적의 담당자, 사업장 영업 담당자(그룹 공유이므로 이름은 계속 보이지만 KESI 담당 지정은 교체 필요)
- 미완료 할 일 담당, 반복 일정 주최
- 기타: MT-0에서 `*user_id`·`*_user_id` 열(`user_id` 41곳·`actor_user_id` 27곳·`owner_user_id`·`assignee_user_id`·`delegate_user_id`·`drafter_user_id` 등)을 전수 조사해 "이력"과 "살아 있는 역할"로 나눈 목록이 보고서의 근거가 된다.

### 도구·순서
1. `infra/aws/ops/tenant/transfer-user-tenant.mjs --user <사번> --to ecocnm`(스테이징: `staging-transfer-user-tenant.ps1`, 기본 미리보기): 영향 보고서(살아 있는 역할·이동/남김 건수) 출력, 변경 없음. 구현 기록은 §4 MT-5 3차.
2. KESI 관리자가 보고서의 살아 있는 역할을 다른 사람으로 교체(기존 화면에서).
3. `--apply`: 하나의 트랜잭션으로 이동·권한 정리, `tenant_transfer_log`(S 등급)에 전후 기록. 세션 강제 만료(다음 로그인부터 에코씨앤엠).
4. 에코씨앤엠 관리자가 조직·직위·입사일 입력.
- 실행 시점: MT-5에서 에코씨앤엠 개설·엄격 RLS 이후. 그 전까지는 KESI 계정을 그대로 쓴다.

### KESI 회사소개서 게재 유지 (2026-12-01 사용자 지시)
권오종 부사장은 소속을 옮긴 뒤에도 **KESI 회사소개서에 지금과 똑같이** 실려야 한다.

- 문제: 회사소개서 인물(`lib/catalog/people.ts`)은 KESI 인사 기록의 재직자(`employee_profiles`, `status='active'`) + 노출 설정(`catalog_people_meta`)에서 자동으로 만든다. 이동하면 그의 인사 기록이 에코씨앤엠 소유가 되어 KESI에서 안 보이므로, 다음 회사소개서 갱신(`catalog-refresh-tick`)에서 퇴사자처럼 빠진다.
- 이미 있는 장치: 사용자관리에 없는 인물(심무경 고문 등)을 싣는 **직접 입력 인물**(`catalog_extra_people`, 310·354). 다만 지금은 임원진 카드용 칸(직함·계약 구분·약력·경력·학력·자격·사진·순서·인원 포함)만 있고, 기술인력 구획·환경/엔지니어링 등급·부서·직급 표시는 담지 못한다.
- 대응:
  1. **직접 입력 인물 칸 확장**(KESI 표, 새 마이그레이션): `section`(임원진/직원), `tech_shown`(기술인력 명단·인원 포함), `env_grade`·`eng_grade`, `dept_label`·`position_label`, 출처 표시 `source_user_id`·`source_tenant_id`(어디서 옮겨 온 인물인지).
  2. **소속 이동 도구가 자동으로 옮겨 적기**: 이동 대상이 KESI 회사소개서에 실려 있으면(영향 보고서에 "회사소개서 게재 중 — 구획·순서·사진" 표시), `--apply` 트랜잭션 **안에서** 그 시점의 표시 내용(이름·직함·구획·순서·학력·자격·등급·약력·사진 동의·인원 포함 여부)을 직접 입력 인물로 옮겨 적고, 인사 사진은 KESI 회사소개서 자산(`catalog_assets`)으로 복사한다. 같은 트랜잭션이라 갱신 틱이 그 사이에 그를 빼는 틈이 없다.
  3. 이동 전후 회사소개서 미리보기를 비교해 **차이가 0인지** 확인하는 단계를 이동 절차에 넣는다(소개서 P7 변경 감지와 같은 비교 사용).
- 한계(안내 문구로 화면에 표시): 옮겨 적은 뒤에는 에코씨앤엠 쪽 인사 기록(사진·자격·등급)이 바뀌어도 KESI 회사소개서에 자동 반영되지 않는다. 필요하면 KESI 회사소개서 > 인물 노출 관리에서 직접 고친다. 회사 간 자동 동기화는 교차 열람에 해당해 1단계에 넣지 않는다(결정 5).
- 지금 그가 소개서의 어느 구획에 어떻게 실려 있는지(354에서 임원진 '빼기' 처리된 뒤의 상태 포함)는 MT-0에서 스테이징 초안·발행본으로 확인하고, 그 상태를 그대로 보존 대상으로 삼는다.

### 함께 확인할 사람
11-05 메모 기준 **조상현·오동희·장주한**도 에코씨앤엠 소속이다. KESI 계정이 있으면 권오종 부사장과 같은 회차에 같은 도구로 이동하기로 했다(12-01 확정, §9 결정 2-2). **스테이징 확인(12-01): 세 사람은 KESI 인사 기록·계정이 없다** → 이동할 것이 없고 에코씨앤엠 관리자가 새로 등록한다.

### 스테이징 확인으로 더해진 일 (12-01, [인벤토리 §6](multi-tenant-inventory-2026-12-01.md))
- 권오종 부사장의 KESI 살아 있는 역할은 **결재선 `exec_member`(임원 결재자) 1건** — 이동 전에 KESI 결재선에서 교체.
- KESI 급여대장(2025년 1~6월)·연차 원장·근태 기록은 KESI에 남긴다.
- ~~ADT 사번별 회사 배정표~~ → 폐기(12-01): 에코씨앤엠은 1202호에 **별도 ADT 출입 시스템**이 있어 단말(수집기)이 곧 회사다(§6-4). 이동 때 그의 KESI 쪽 ADT 사번을 KESI 근태 제외 목록에 넣는다.
- 회사소개서 옮겨 적기는 노출 설정(`auto`·순서 20·사진 동의)뿐 아니라 **인사 기록의 학력·자격 문구와 인사 사진**까지 복사한다(직접 입력값이 없어 인사 기록에서 자동으로 채워지고 있음).

## 6-3. 메일 — 두 회사가 `@koensain.com` 함께 사용 (2026-12-01 결정)

에코씨앤엠도 별도 도메인 없이 `@koensain.com`을 계속 쓴다. SES 발신 도메인·MX·DMARC는 손대지 않는다(⚠ 전체 `terraform apply` 금지 규칙과 충돌 없음).

### 바뀌는 점
같은 도메인을 두 회사가 쓰므로 **"도메인 → 회사" 판정은 불가능**하고, **"주소 하나 → 회사 하나"** 로 판정해야 한다.

| 항목 | 현재 | 변경 |
|---|---|---|
| 주소 원장 | 메일 도메인(`mail_domains`)·메일함 주소(`mailbox_addresses`·`mailboxes.address`), `resolveMailboxAddresses()`가 수신 라우팅·사내 수신자 단락에 사용 | 주소 원장은 **S 등급(전역)** 으로 두고 `tenant_id` 열을 단다. 주소는 **두 회사를 통틀어 유일**(같은 `local_part`를 두 회사가 가질 수 없음). 메일함 내용(`mail_messages` 등)은 T |
| 주소 앞자리(`users.email_local`) | `account-provisioning.ts`가 "같은 `email_local`이 이미 있으면 사번 전용(NULL)"으로 충돌 회피 — 현재는 회사 하나 안에서만 검사 | 충돌 검사를 **전역 주소 원장 기준**으로 바꾼다(RLS 아래 `users` 조회로는 상대 회사 주소를 못 봐서 중복 발급됨) |
| 외부→우리 수신(`mail-inbound-tick`) | 수신 주소 → 메일함 → 저장 | 수신 주소 → 주소 원장 → **그 주소의 회사 문맥(`runWithTenant`)으로 저장**. 원장에 없는 주소는 지금 정책대로 무시(미배달 주소 무시 결정 유지) |
| KESI↔에코씨앤엠 사이 메일 | 사내 수신자 단락(280): 우리 주소면 봉투만 SES 수신 주소로 바꿔 보내고 수신 틱이 배달 | 그대로 수신 틱을 거치므로 위 변경으로 **상대 회사 메일함에 정상 배달**된다. 격리 시험에 "KESI→에코 메일이 에코 메일함에만 들어가는지" 추가 |
| 외부 메일 프로그램 게이트웨이(IMAP/SMTP) | 주소로 로그인 | 주소 → 원장 → 회사 문맥으로 인증·조회 |
| 받는 사람 자동완성 | 사내 주소록·조직도 | 회사별(T)이라 상대 회사 직원은 안 뜬다 → **그룹 직원 목록(§3-3)에 회사 메일 주소를 포함**해 같은 그룹 직원은 자동완성에 "에코씨앤엠 ○○○" 로 표시(이름·회사·메일만, 교차 열람 아님) |
| 서명·제목 접두어 | 104 제목 접두어(`[한국환경안전연구원]`·`[에코씨앤엠]` 예시 이미 있음) | 회사 프로필의 사명으로 기본값, 서명 틀은 회사별 시드 |
| `MAIL_DOMAIN` 환경변수(14개 파일) | 단일 값 | 그대로 `koensain.com` 하나 — 회사별로 바꿀 필요 없음. 상용화 때 고객사 도메인이 생기면 주소 원장의 도메인 칸으로 확장 |

### 소속 이동과 메일함 (§6-2 보완)
도메인이 같으므로 권오종 부사장 등 이동 대상의 **주소는 바뀌지 않는다.** 기본안: **주소와 메일함(받은·보낸 메일, 폴더, 서명)을 사람과 함께 에코씨앤엠으로 이동**한다 — 실제 소속이 처음부터 에코씨앤엠이었으므로 그 메일은 에코씨앤엠 업무 메일로 본다. 이동 도구의 영향 보고서에 메일 건수와 첨부 파일 수를 표시하고, 행의 `tenant_id`를 바꾸면서 앱 데이터 버킷 객체를 도착 회사 물리 키(`tenants/<회사>/…`, MT-2 2차 저장소 규칙)로 **복사**한다 — 회사가 바뀌면 같은 논리 키가 다른 물리 키를 가리키기 때문(12-06 구현 때 정정, 원본은 남긴다).

## 6-4. 근태 수집 — 회사별 ADT캡스 출입 시스템 (2026-12-01 사용자 설명)

> **보류(2026-12-04 사용자 지시)**: 일정상 에코씨앤엠 근태 자동 수집은 **추후 진행**한다. 그 전까지 에코씨앤엠 근태는 관리자 엑셀 업로드(`/approval/attendance`)로 받을 수 있다(회사 문맥으로 저장). MT-2의 수집기 키·단말 표와 MT-5의 수집기 배포판·1202호 PC 설치는 이 보류가 풀릴 때 함께 한다. 단, MT-3의 ADT 사번 회사 범위화와 KESI 수집기의 'kesi' 문맥 고정은 그대로 한다(KESI 근태가 멈추지 않게).

KESI는 1206~1210호, 에코씨앤엠은 **1202호**를 쓰고 **ADT캡스 출입 시스템도 따로**다. 에코씨앤엠 근태를 자동으로 받으려면 1202호의 **ADT Remote Access Manager가 깔린 PC**에서 MCM으로 근태 기록을 따로 올려야 한다.

### 현재 구조 (KESI)
- 사내 PC의 캡스 근태 매니저가 매시 28분에 `C:\Caps\ACServer\UniWorkProService\export`에 인원별 태그 txt를 저장 → 같은 PC의 **수집기**(`frontend/scripts/collect-caps-local.mjs`, 작업 스케줄러 `collect-caps-task.ps1`로 매시 35분)가 바뀐 파일만 `/api/internal/adt-events-ingest`로 전송 → 서버가 `adt_event_raw` → `adt_attendance_raw` → 일별·주별 산정까지 처리. 파일이 없어도 매시 심장박동을 보내 연동 감시(`adt.collector`)가 PC 생존을 본다.
- 보조 경로: 관리자 엑셀 업로드(`/approval/attendance`), 1시간마다 미처리 스테이징 재정규화 배치(`adt-ingest`, 고정 revision).
- 문제 3가지
  1. 수집기가 **앱 마스터 비밀값 `AUTH_SECRET`**(로그인 토큰 서명·내부 라우트 공용)을 `x-cron-key`로 보낸다 → 다른 회사 PC에 나눠 줄 수 없고, 어느 회사 자료인지도 구분이 안 된다.
  2. 수집기가 저장소 체크아웃·`node_modules`(`@next/env`)·`.env.local`에 기대어 돈다 → 에코씨앤엠 PC에 그대로 설치할 수 없다.
  3. 단말기 이름이 코드 상수(`lib/adt/events.ts` `TERMINAL_NAMES`, KESI 단말 7대 0003~0009)다 → 에코씨앤엠 단말 ID와 겹치면 엉뚱한 이름이 붙는다.

### 설계
1. **회사별 수집기 키**(S 등급 `tenant_ingest_keys`: `key_id`, `tenant_id`, `source`='adt.collector', `key_hash`(SHA-256), `label`(예: "1202호 근태 PC"), `created_by`, `last_used_at`, `revoked_at`)
   - 근태 설정 화면에 **[수집기 연결]**: 키를 만들 때 **한 번만** 보여 주고 해시만 저장. 폐기·재발급 가능.
   - 반입구는 `x-collector-key` 헤더 → 해시 조회 → 그 회사 문맥(`runWithTenant`)으로 적재. 키는 이 반입구에만 쓸 수 있다(다른 내부 라우트·로그인 불가).
   - 이행: KESI PC가 새 키로 바뀔 때까지 `AUTH_SECRET` 경로는 'kesi'로 간주해 유지하고, 바꾼 뒤 제거한다.
2. **수집기 배포판**(저장소 없이 설치): `collect-caps-local.mjs`에서 `@next/env` 의존을 빼고 같은 폴더의 `collector.config.json`(`baseUrl`·`key`·`exportDir`·`days`·`minute`)을 읽게 한다. 상태 파일도 같은 폴더. 묶음 = 스크립트 + 작업 스케줄러 등록 스크립트 + 설정 예시 + 설치 안내(Node.js LTS 필요). 근태 설정 화면에서 내려받는다. 상용화 때 고객사 PC 설치도 같은 방식.
3. **심장박동·연동 감시를 회사별로**: `adt.collector` → `adt.collector:<tenant>`. PC가 꺼지거나 수집이 멈추면 **그 회사 관리자**에게 알린다.
4. **단말기 이름을 회사별 데이터로**: `attendance_terminals(tenant_id, terminal_id, name)`(T), KESI 7대 시드. 처음 보는 단말 ID는 "이름 없는 단말 ○○○○"으로 표시하고 관리자가 이름을 입력(1202호 출입문 등).
5. **ADT 사번은 회사 범위**: 에코씨앤엠 ADT 사원번호는 KESI와 별개 체계 → `adt_attendance_raw (tenant_id, e_idno, d_date)`, `attendance_daily/weekly`, `attendance_emp_aliases`, `employee_profiles.adt_emp_no` 고유를 회사 범위로(MT-3, 이미 목록에 있음).
6. **보조 배치 `adt-ingest`**: 재정규화를 회사 순회로 — MT-4 배치 재고정 때 함께(고정 revision 규칙, 현재 872).
7. **엑셀 업로드**: 업로드한 사람의 회사 문맥으로 저장되므로 그대로 동작.

### 앞서 적은 "ADT 사번 → 회사 배정표"는 폐기
스테이징에서 권오종 부사장의 근태가 KESI 단말로 들어오는 것을 보고 배정표를 제안했지만, **단말(수집기)이 곧 회사**이므로 필요 없다.
- 권오종 부사장은 1202호 단말에 등록되면 에코씨앤엠 수집기로 들어온다.
- KESI 단말(1206~1210호)에서도 계속 찍히면 그 기록은 KESI로 들어온다. 그래서 소속 이동 때 그의 **KESI 쪽 ADT 사번을 KESI 근태 제외 목록(`attendance_ignored_emp`, 기존 기능)에 넣는다**(이동 도구 단계에 포함). 11월까지의 KESI 근태 83일은 그대로 KESI 기록.

### 착수 전 확인 (에코씨앤엠 PC 1회)
- Remote Access Manager의 export 폴더 경로, 자동 저장 시각, 파일 형식(필드 순서: 시간 6·사원번호·이름·근태내역 1·카드번호 13·단말기 ID 4·일자+시간 14)과 인코딩이 KESI와 같은지 **샘플 txt 1~2개**로 확인. 다르면 파서에 회사별 형식 설정을 추가한다.
- 그 PC의 상시 가동 여부(꺼져 있던 시간은 다음 실행이 최근 3일 파일을 다시 훑어 따라잡음), Node.js 설치 가능 여부, `koensain.app`으로의 외부 접속(HTTPS) 허용 여부.

### 단계
- MT-2: 회사별 수집기 키·반입구 회사 문맥·심장박동 회사별·단말 표.
- MT-5: 수집기 배포판, 에코씨앤엠 PC 설치·키 발급·시험 전송, KESI PC 새 키로 교체 후 `AUTH_SECRET` 경로 제거.

## 7. 위험과 대응
| 위험 | 대응 |
|---|---|
| 테넌트 문맥 누락 → 남의 회사 데이터 노출 | RLS 기본 거부(fail-closed), 과도기 COALESCE 정책은 KESI 단독 기간에만, 격리 시험 스위트 |
| 풀 연결에 이전 요청의 테넌트 값이 남음 | 매 대여마다 설정 + 반납 전 RESET, 풀 직접 사용 금지 검사 |
| 고정 revision 배치(현재 872)가 RLS 엄격 전환 후 쓰기 실패 | MT-4 전에 스케줄 재고정 + 보호 태그, 전환 순서를 런북에 고정 |
| 재무 설치 계약·감시 표 검사가 열 추가/키 변경/RLS에 깨짐(331 전례, MT-0에서 확인: 49표 구조·74표 RLS 속성·177함수 고정) | 재무 74표·`audit_log`는 MT-1/3/4에서 제외하고 MT-F에서 리허설 DB로 새 계약을 다시 뽑아 SQL·Next를 같은 점검 시간대에 적용, 재무 쓰기 경로 회귀 시험 |
| `ON CONFLICT` 대상 불일치로 저장 실패 | 확장(새 인덱스) → 코드 → 수축(옛 인덱스) 순서 |
| 소유자 역할 운영 SQL이 RLS 우회 | 런북 경고, 운영 점검 스크립트에 tenant 조건 강제 |
| 성능 저하 | `tenant_id` 선두 인덱스는 대형 표만, MT-0에서 실행 계획 비교 |
| 그룹 공유 사업장의 다른 회사 참조를 못 보고 삭제·병합 | 그룹 전체를 세는 참조 함수(§3-3), 그룹 공유 격리 시험 |
| 같은 도메인에서 주소 중복 발급·메일 오배달 | 전역 주소 원장(주소 유일), 수신 틱이 주소의 회사 문맥으로 저장, 회사 간 메일 격리 시험 |
| 소속 이동 후 KESI 회사소개서에서 인물이 빠짐 | 이동 트랜잭션 안에서 직접 입력 인물로 옮겨 적기 + 전후 미리보기 차이 0 확인 |
| 소속 이동 후 KESI 결재선·위임·진행 중 결재가 멈춤 | 이동 도구의 영향 보고서가 살아 있는 역할을 찾아 이동을 막음, 교체 후 실행 |
| 그룹 공유 표에서 상대 회사 직원 정보 과다 노출 | 직원 표시용 디렉터리는 이름·회사·재직 여부만 반환 |
| 공개 회사 목록 노출(상용화 시) | `login_visible`로 그룹사만, 상용화 때 하위 도메인/회사 코드로 전환 |

## 8. 일정 추정 (개발 기준, 자료 입력·외부 연동 계약 제외)
| 단계 | 기간 | 배포 |
|---|---|---|
| MT-0 인벤토리·리허설 | 3~4일 | 없음 |
| MT-1 기반 열 | 2일 | SQL |
| MT-2 앱 테넌트 문맥 + 기능 스위치 | 9~12일 | Next(+모바일 토큰) |
| MT-3 키 재정의 + 그룹 공유 보조 함수 + 계약 분류 속성 데이터화(§6-1) | 8~9일 | SQL·Next 2회 |
| MT-4 RLS·배치 재고정·격리 시험 | 3~4일 | SQL·배치 |
| MT-F 재무 설치 계약 개정(재무 74표·`audit_log`) | 5~7일 | SQL+Next 같은 점검 시간대 |
| MT-5 로그인·개설·소속 이동 도구(회사소개서 게재 유지 포함)·에코씨앤엠 입력 (근태 수집기는 12-04 보류) | 8~9일 + 자료 입력 | Next·OTA |
| **합계** | **약 8~9주** | |

## 9. 결정 필요 사항
1. ~~사업장 마스터 공유 범위~~ → **결정(2026-12-01): 그룹 공유.** 테넌트 그룹 층 도입, 사업장·연락처·영업 정보는 P 등급(§3-1~3-3). 계약·견적·계산서 등 거래 내용은 회사별(T).
2. **두 회사 겸직자 계정**: (권장) 회사별 별도 계정(로그인 시 회사 선택) / 통합 계정 + 회사 전환(MT-6 통합 계정을 앞당김)
   - **결정(12-01): 권오종 부사장은 겸직이 아니라 에코씨앤엠으로 소속 변경**(§6-2 소속 이동 도구).
   - 2-1. ~~권오종 부사장을 에코씨앤엠 초기 관리자로 할지~~ → **결정(12-01): 다른 사람으로.** 권오종 부사장은 일반 사용자(부사장 직급)로 이동. **초기 관리자 = 이재영 전무이사(12-01 확정).**
     - 이재영 전무이사는 KESI 소속·KESI 관리자로 **그대로 남는다** → 소속 이동이 아니라, 에코씨앤엠에 **별도 계정을 하나 더** 만드는 경우(두 회사 계정 병행, 결정 2 권장안 적용 첫 사례).
     - 에코씨앤엠 계정: 같은 사번 사용 가능(사번 고유는 회사 단위), 비밀번호는 KESI와 따로(최초 로그인 때 본인 설정). 로그인 화면에서 회사를 골라 각각 들어간다.
     - **관리 전용 계정**으로 만든다: 에코씨앤엠 직원이 아니므로 조직도·직원 일람표·비상 연락망·급여·근태·휴가 대상·결재선 자동 배정에서 빠지게 `users`에 계정 구분(예: `account_kind='admin_only'`)을 두고 인사 목록 쿼리가 이를 제외한다. MT-0에서 `users`↔`employee_profiles` 1:1을 전제하는 화면을 찾아 관리 전용 계정에서 깨지지 않는지 확인한다.
     - 권한: 에코씨앤엠 시스템 관리자 템플릿(KESI `tpl-system-admin`과 같은 구성) 부여. 이후 에코씨앤엠 내부 담당자가 정해지면 그 사람에게 관리자를 넘긴다.
     - 상용화 단계(MT-6)의 **플랫폼 운영자**(테넌트 개설·정지)도 이재영 전무이사가 맡는 것을 기본으로 하되, 이는 회사 관리자와 별개 권한으로 둔다.
   - 2-2. ~~조상현·오동희·장주한~~ → **결정(12-01): KESI 계정이 있으면 권오종 부사장과 같이 에코씨앤엠으로 이동**(§6-2 도구, 같은 회차에 일괄). KESI 회사소개서 게재 유지는 권오종 부사장만 지시받았으므로, 이 세 사람이 소개서에 실려 있는지 영향 보고서로 확인한 뒤 실려 있으면 유지 여부를 사용자에게 물어 정한다.
   - 2-3. 실제로 두 회사 일을 같이 하는 겸직자가 따로 있는지(있으면 위 권장안 적용)
3. ~~에코씨앤엠 1단계 기능 범위~~ → **결정(12-01): 권장안대로**(§6). 기능 스위치를 1단계에 앞당겨 도입.
   - 함께 결정(12-01): 권오종 부사장은 이동 후에도 **KESI 회사소개서에 지금처럼 게재**(§6-2 게재 유지).
4. ~~에코씨앤엠 메일 도메인~~ → **결정(12-01): `@koensain.com` 계속 사용**(§6-3). 주소 단위로 회사 판정, 이동 대상은 주소·메일함 함께 이동.
5. **회사 간 결재·자료 공유**: 그룹 차원의 교차 결재(예: KESI 대표이사가 에코씨앤엠 문서 결재)가 필요한가? 필요하면 테넌트 간 공유는 별도 설계가 필요(1단계에서는 없음 권장)
   - **결정(12-01): 권오종 부사장은 이동 후 KESI 결재선 참여·KESI 자료 열람 불필요.** 1단계에는 회사 간 교차 결재·열람 기능을 넣지 않는다(사업장 정보 그룹 공유만 예외). 다른 사람에게 필요해지면 MT-6에서 설계한다.
6. ~~에코씨앤엠 '기술진단' 세분류~~ → **결정(12-01): '하수처리시설'·'하수관로'·'시설및관로'** 3개(§6-1). 대분류 '기술진단' 1개.

**→ 12-01 기준 §9 결정 사항 전부 확정. 다음은 MT-0(인벤토리·리허설).**

### MT-0 1차 결과로 생긴 결정 (12-01, [인벤토리 §7](multi-tenant-inventory-2026-12-01.md))
7. **에코씨앤엠 재무 개시 시점**: (권장) MT-5에서 재무를 끈 채 먼저 열고 MT-F 완료 후 켠다 / MT-F까지 끝낸 뒤 한 번에 연다(약 1~1.5주 늦어짐). ⚠ 12-04: 급여 표도 MT-F 대상이 되어(회계 보호 접두어) **급여도 같은 시점**에 켜진다.
8. ~~영업건(`sales_*` 7표) 공유 범위~~ → **결정(12-01): 영업건도 그룹 공유**(P). 이유: 권오종 부사장이 에코씨앤엠으로 옮긴 뒤에도 KESI 영업에 일부 관여한다(§3-4). KESI 영업건·영업 활동·담당자 지정이 에코씨앤엠 화면에도 보이고, 에코씨앤엠이 만든 영업건도 KESI에 보인다. 영업건이 계약으로 이어지면(`sales_projects.contract_id`) 계약 자체는 만든 회사 소유(T)라 상대 회사에서는 "다른 그룹사 계약"으로만 표시(그룹 참조 함수, §3-3).

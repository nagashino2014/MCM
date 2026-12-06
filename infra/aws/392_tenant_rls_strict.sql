-- 392: 멀티 테넌트 MT-4 2차 — 회사 문맥 엄격 전환(fail-closed).
--   계획: docs/multi-tenant-ecocnm-blueprint.md §4 MT-4 · 선행: 390(정책·판정 함수)·391
--
-- 390 의 판정 함수 app_tenant_id()·app_group_id() 에서 과도기 대체값('kesi'·'kesi-group')을 뺀다.
--   이후 세션 값(app.tenant_id·app.group_id)이 없는 연결은
--     · 회사 소유·그룹 공유 표에서 행을 0건 본다(정책이 NULL 과 비교)
--     · 회사 열을 생략한 INSERT 는 기본값이 NULL 이라 NOT NULL·정책 검사에서 실패한다
--     · 그룹 공유 표를 고치면 고친 회사 기록(updated_tenant_id)이 NULL 이 된다
--   앱(lib/db.ts)·배치(runWithTenant)·메일 게이트웨이는 연결마다 값을 넣으므로 동작 변화 없음.
--   시설 품질 워커는 작업 메시지의 회사로 값을 넣는다(scraper/lib/facility-quality/postgres.ts) —
--     이 파일 적용 전에 회사 값을 넣는 워커·next 가 배포되어 있어야 한다(계획서 MT-4 2차 순서).
--   표 소유자(마이그레이션 역할)는 RLS 를 받지 않지만 기본값·트리거는 이 함수를 쓴다 —
--     staging-apply-migrations.ps1 은 PGOPTIONS 로 회사 값(-TenantId, 기본 kesi)을 넣는다.
--     손으로 psql 을 열 때도 먼저 SET app.tenant_id·app.group_id 를 넣는다.
--
-- 되돌리기: infra/aws/ops/tenant/mt4-strict-rollback.sql(과도기 본문으로 다시 바꿈). 390 재실행은 함수를 되돌리지 않는다.
-- 멱등: CREATE OR REPLACE(서명·반환형·속성 동일 — 정책·기본값이 가리키는 함수 OID 유지).

SET lock_timeout = '5s';

DO $pre$
BEGIN
  IF to_regprocedure('app_tenant_id()') IS NULL OR to_regprocedure('app_group_id()') IS NULL THEN
    RAISE EXCEPTION '392: 390(app_tenant_id·app_group_id) 먼저 적용';
  END IF;
END
$pre$;

CREATE OR REPLACE FUNCTION app_tenant_id() RETURNS text
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $fn$ SELECT NULLIF(current_setting('app.tenant_id', true), '') $fn$;

CREATE OR REPLACE FUNCTION app_group_id() RETURNS text
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $fn$ SELECT NULLIF(current_setting('app.group_id', true), '') $fn$;

GRANT EXECUTE ON FUNCTION app_tenant_id() TO PUBLIC;
GRANT EXECUTE ON FUNCTION app_group_id() TO PUBLIC;

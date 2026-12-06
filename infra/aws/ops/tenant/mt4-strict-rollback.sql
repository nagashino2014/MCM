-- 392(회사 문맥 엄격 전환) 되돌리기 — 판정 함수를 390 과도기 본문(값 없으면 KESI)으로 다시 바꾼다.
--   언제: 392 적용 뒤 회사 값을 넣지 않는 경로가 발견되어 행이 안 보이거나 쓰기가 실패할 때(원인 수정 전 임시).
--   실행: 마이그레이션 역할로 bastion 터널 접속 후 psql -X -v ON_ERROR_STOP=1 -f infra/aws/ops/tenant/mt4-strict-rollback.sql
--   정책·RLS·기본값은 그대로(390). 원인을 고친 뒤 392 를 다시 적용한다.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION app_tenant_id() RETURNS text
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $fn$ SELECT COALESCE(NULLIF(current_setting('app.tenant_id', true), ''), 'kesi') $fn$;

CREATE OR REPLACE FUNCTION app_group_id() RETURNS text
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $fn$ SELECT COALESCE(NULLIF(current_setting('app.group_id', true), ''), 'kesi-group') $fn$;

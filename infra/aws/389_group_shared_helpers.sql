-- 389: 멀티 테넌트 MT-3 — 그룹 공유 보조 함수 두 개(계획서 §3-3·§3-4, §4 MT-3).
--   계획: docs/multi-tenant-ecocnm-blueprint.md · 분류: infra/aws/ops/tenant-table-registry.json
--
-- 사업장(facilities)·영업건은 그룹 공유(P)인데 계약·직원은 회사 소유(T)다. MT-4 에서 RLS 를 켜면 회사 소유 표는
--   자기 회사 행만 보이므로, 그룹 공유 자산을 다룰 때 다른 그룹사 쪽 사정을 알 길이 없어진다.
--   이 두 함수는 소유자 권한(SECURITY DEFINER)으로 그룹 전체를 보되 **최소한의 열만** 돌려준다.
--
--   facility_group_references(사업장 ID)
--     같은 그룹 회사마다 그 사업장을 쓰는 살아 있는 매출·매입 계약 건수와 회사 이름. 계약 내용(이름·금액)은 내주지 않는다.
--     사업장 삭제 막기(lib/facilities/contract-refs.ts)가 쓴다 — 다른 그룹사 계약이 걸린 사업장을 지우지 못하게.
--     기준(PR #199 와 같다): 매출 = 계약상대·대상사업장·통합허가 대상사업장(contract_facilities), 매입 = 계약상대.
--   group_member_directory()
--     같은 그룹 회사의 직원 이름·회사·부서명·직급명·직급 서열·재직 여부. 연락처·사번·개인정보는 내주지 않는다.
--     영업건 담당자·참여자 표시와 선택(§3-4)이 MT-4 전에 이 함수로 옮겨 간다.
--
-- 그룹은 연결의 세션 값(app.group_id, lib/db.ts 가 연결마다 맞춘다)이다. 값이 없으면 아무것도 돌려주지 않는다.
-- 지금은 RLS 전이라 앱이 직접 조회해도 결과가 같다 — 동작 변화 없음(이 파일은 함수만 만든다).
-- 실행 권한: PUBLIC 회수, 앱 역할(mcm_app)에만. 멱등: CREATE OR REPLACE · REVOKE/GRANT 반복 가능.
-- 선행: 383(회사·그룹 열, tenants), 386(복합 키).

CREATE OR REPLACE FUNCTION facility_group_references(p_facility_id text)
RETURNS TABLE (tenant_id text, tenant_name text, sales_count integer, purchase_count integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  WITH g AS (
    SELECT NULLIF(current_setting('app.group_id', true), '') AS group_id
  ), fac AS (
    SELECT f.facility_id
      FROM facilities f, g
     WHERE f.facility_id = p_facility_id AND f.group_id = g.group_id
  ), members AS (
    SELECT t.tenant_id, t.display_name, t.sort_order
      FROM tenants t, g
     WHERE t.group_id = g.group_id
  ), sales AS (
    SELECT c.tenant_id, count(*)::integer AS n
      FROM contracts c
     WHERE c.deleted_at IS NULL
       AND EXISTS (SELECT 1 FROM fac)
       AND (c.counterparty_facility_id = p_facility_id OR c.facility_id = p_facility_id
            OR EXISTS (SELECT 1 FROM contract_facilities cf
                        WHERE cf.contract_id = c.contract_id AND cf.tenant_id = c.tenant_id AND cf.facility_id = p_facility_id))
     GROUP BY c.tenant_id
  ), purchase AS (
    SELECT p.tenant_id, count(*)::integer AS n
      FROM purchase_contracts p
     WHERE p.deleted_at IS NULL
       AND EXISTS (SELECT 1 FROM fac)
       AND p.counterparty_facility_id = p_facility_id
     GROUP BY p.tenant_id
  )
  SELECT m.tenant_id, m.display_name, COALESCE(s.n, 0), COALESCE(p.n, 0)
    FROM members m
    LEFT JOIN sales s ON s.tenant_id = m.tenant_id
    LEFT JOIN purchase p ON p.tenant_id = m.tenant_id
   WHERE COALESCE(s.n, 0) + COALESCE(p.n, 0) > 0
   ORDER BY m.sort_order, m.tenant_id
$fn$;

CREATE OR REPLACE FUNCTION group_member_directory()
RETURNS TABLE (
  user_id text, employee_id text, name text, tenant_id text, tenant_name text,
  dept_name text, position_name text, rank_order integer, is_active boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  WITH g AS (
    SELECT NULLIF(current_setting('app.group_id', true), '') AS group_id
  )
  SELECT e.user_id, e.employee_id, e.name, e.tenant_id, t.display_name,
         d.dept_name, po.position_name, po.rank_order, (e.status = 'active')
    FROM employee_profiles e
    JOIN tenants t ON t.tenant_id = e.tenant_id
    JOIN g ON t.group_id = g.group_id
    LEFT JOIN departments d ON d.tenant_id = e.tenant_id AND d.dept_id = e.dept_id
    LEFT JOIN positions po ON po.tenant_id = e.tenant_id AND po.position_id = e.position_id
   ORDER BY t.sort_order, po.rank_order DESC NULLS LAST, e.name
$fn$;

REVOKE ALL ON FUNCTION facility_group_references(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION group_member_directory() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION facility_group_references(text) TO mcm_app;
GRANT EXECUTE ON FUNCTION group_member_directory() TO mcm_app;

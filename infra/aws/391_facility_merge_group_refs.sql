-- 391: 멀티 테넌트 MT-4 — 사업장 병합 전 다른 그룹사 참조 세기(계획서 §3-3, §4 MT-4).
--   계획: docs/multi-tenant-ecocnm-blueprint.md · 코드 목록: frontend/lib/facilities/merge-refs.ts
--
-- 사업장(facilities)은 그룹 공유(P)이고, 사업장을 가리키는 계약·견적·업무계획 등은 회사 소유(T)다.
--   390(RLS) 뒤 사업장 병합(app/api/facilities/merge)은 자기 회사 참조만 옮길 수 있다 — 다른 그룹사 행은 보이지 않는다.
--   그대로 두면 원본 사업장을 지울 때 다른 회사의 RESTRICT 참조(계약상대)는 삭제 실패, CASCADE 참조(통합허가 대상사업장 등)는
--   조용히 지워지고, 외래키 없는 논리 참조는 지워진 사업장을 가리키게 된다.
--   → 병합 전에 이 함수로 다른 그룹사 참조를 세어, 있으면 병합을 막는다(회사 간 이전은 별도 설계 — 계획서 MT-4 기록).
--
-- facility_group_merge_refs(사업장 ID 목록)
--   같은 그룹 회사마다 그 사업장들을 가리키는 회사 소유 행 수와 회사 이름. 행 내용은 내주지 않는다.
--   대상 열은 병합이 옮기는 회사 소유 참조 전부(merge-refs.ts 의 회사 소유 표와 같아야 한다 — 시험이 대조한다).
--   삭제된 계약도 센다(병합은 삭제 여부와 관계없이 모든 참조를 옮긴다).
-- 그룹은 연결의 세션 값(app.group_id)이다. 값이 없으면 아무것도 돌려주지 않는다.
-- 실행 권한: PUBLIC 회수, 앱 역할(mcm_app)에만. 멱등: CREATE OR REPLACE · REVOKE/GRANT 반복 가능.
-- 선행: 383(회사·그룹 열, tenants). 390 과 순서 무관.

CREATE OR REPLACE FUNCTION facility_group_merge_refs(p_facility_ids text[])
RETURNS TABLE (tenant_id text, tenant_name text, ref_count integer)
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
     WHERE f.facility_id = ANY (p_facility_ids) AND f.group_id = g.group_id
  ), refs AS (
              SELECT r.tenant_id FROM contracts r              WHERE r.counterparty_facility_id IN (SELECT facility_id FROM fac)
    UNION ALL SELECT r.tenant_id FROM contracts r              WHERE r.facility_id IN (SELECT facility_id FROM fac)
    UNION ALL SELECT r.tenant_id FROM contract_facilities r    WHERE r.facility_id IN (SELECT facility_id FROM fac)
    UNION ALL SELECT r.tenant_id FROM contract_outsourcing r   WHERE r.counterparty_facility_id IN (SELECT facility_id FROM fac)
    UNION ALL SELECT r.tenant_id FROM contract_agreements r    WHERE r.counterparty_facility_id IN (SELECT facility_id FROM fac)
    UNION ALL SELECT r.tenant_id FROM agreement_templates r    WHERE r.origin_facility_id IN (SELECT facility_id FROM fac)
    UNION ALL SELECT r.tenant_id FROM deliverable_templates r  WHERE r.owner_facility_id IN (SELECT facility_id FROM fac)
    UNION ALL SELECT r.tenant_id FROM work_plan_items r        WHERE r.facility_id IN (SELECT facility_id FROM fac)
    UNION ALL SELECT r.tenant_id FROM intel_signals r          WHERE r.facility_id IN (SELECT facility_id FROM fac)
    UNION ALL SELECT r.tenant_id FROM quotation_sites r        WHERE r.facility_id IN (SELECT facility_id FROM fac)
    UNION ALL SELECT r.tenant_id FROM bank_remitter_links r    WHERE r.facility_id IN (SELECT facility_id FROM fac)
    UNION ALL SELECT r.tenant_id FROM recon_matches r          WHERE r.matched_facility_id IN (SELECT facility_id FROM fac)
    UNION ALL SELECT r.tenant_id FROM facility_service_categories r WHERE r.facility_id IN (SELECT facility_id FROM fac)
    UNION ALL SELECT r.tenant_id FROM purchase_contracts r     WHERE r.counterparty_facility_id IN (SELECT facility_id FROM fac)
  )
  SELECT t.tenant_id, t.display_name, count(*)::integer
    FROM refs r
    JOIN tenants t ON t.tenant_id = r.tenant_id
    JOIN g ON t.group_id = g.group_id
   GROUP BY t.tenant_id, t.display_name, t.sort_order
   ORDER BY t.sort_order, t.tenant_id
$fn$;

REVOKE ALL ON FUNCTION facility_group_merge_refs(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION facility_group_merge_refs(text[]) TO mcm_app;

-- 395: 멀티 테넌트 MT-5 — 메일 주소 → 회사 판정 함수(계획서 §6-3).
--   계획: docs/multi-tenant-ecocnm-blueprint.md §6-3 · 분류: infra/aws/ops/tenant-table-registry.json
--
-- 두 회사가 같은 도메인(@koensain.com)을 쓰므로 "도메인 → 회사"로는 판정할 수 없고 "주소 하나 → 회사 하나"로 판정한다.
-- 메일함·사용자 표는 회사 소유(RLS)라 앱 문맥에서는 다른 회사 주소가 보이지 않는다. 아래 함수는 소유자 권한
-- (SECURITY DEFINER)으로 전체를 보되 **회사 ID·존재 여부만** 돌려준다(메일 내용·사람 정보는 내주지 않는다).
--
--   mail_address_tenants(주소 배열, 회사 도메인 배열) → (address, tenant_id)
--     수신 틱·외부 메일 프로그램 게이트웨이가 쓴다. 판정 순서: 주소 원장(mailbox_addresses) → 메일함 주소
--     → 회사 도메인의 메일함 앞자리 → 별칭 → 활성 사용자의 주소 앞자리(users.email_local, 메일함 미생성 직원).
--     앞자리·별칭·주소는 모두 전역 유일이라 한 주소는 한 회사로 정해진다. 판정 못 한 주소는 결과에 없다.
--   mail_message_tenant(메일 ID) · mail_large_attachment_tenant(토큰)
--     로그인 전 공개 라우트(수신 확인 픽셀·대용량 첨부 내려받기)가 그 메일·첨부의 회사 문맥으로 동작하게 한다.
--     둘 다 추측 불가능한 무작위 값이며 전역 유일이다.
--   mail_local_part_taken(앞자리, 제외할 사용자 ID) → boolean
--     계정 발급이 주소 앞자리 충돌을 다른 회사까지 포함해 검사한다(RLS 아래 users 조회로는 자기 회사만 보인다).
--   group_member_mail_directory(회사 도메인) → 같은 그룹 다른 회사 직원의 이름·회사·메일 주소
--     받는 사람 자동완성의 "그룹사" 항목(§6-3). 연락처·사번 등은 내주지 않는다.
--
-- 동작 변화 없음(함수만 만든다). 실행 권한: PUBLIC 회수, 앱 역할(mcm_app)에만. 멱등: CREATE OR REPLACE · REVOKE/GRANT 반복.
-- 선행: 383(회사 열), 389(tenants 그룹).

CREATE OR REPLACE FUNCTION mail_address_tenants(p_addresses text[], p_domains text[])
RETURNS TABLE (address text, tenant_id text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  WITH a AS (
    SELECT DISTINCT lower(trim(x)) AS address
      FROM unnest(p_addresses) AS x
     WHERE x IS NOT NULL AND position('@' IN x) > 1
  ), p AS (
    SELECT a.address, split_part(a.address, '@', 1) AS local_part, split_part(a.address, '@', 2) AS domain,
           split_part(a.address, '@', 2) IN (SELECT lower(d) FROM unnest(p_domains) AS d) AS company_domain
      FROM a
  ), hits AS (
    SELECT p.address, mb.tenant_id, 1 AS prio
      FROM p JOIN mailbox_addresses ma ON lower(ma.address) = p.address
             JOIN mailboxes mb ON mb.mailbox_id = ma.mailbox_id AND mb.status = 'active'
    UNION ALL
    SELECT p.address, mb.tenant_id, 2
      FROM p JOIN mailboxes mb ON lower(mb.address) = p.address AND mb.status = 'active'
    UNION ALL
    SELECT p.address, mb.tenant_id, 3
      FROM p JOIN mailboxes mb ON p.company_domain AND lower(mb.local_part) = p.local_part AND mb.status = 'active'
    UNION ALL
    SELECT p.address, al.tenant_id, 4
      FROM p JOIN mail_aliases al ON p.company_domain AND lower(al.alias_local) = p.local_part AND al.active = 1
    UNION ALL
    SELECT p.address, u.tenant_id, 5
      FROM p JOIN users u ON p.company_domain AND lower(u.email_local) = p.local_part AND u.status = 'active'
  )
  SELECT DISTINCT ON (h.address) h.address, h.tenant_id
    FROM hits h
   WHERE h.tenant_id IS NOT NULL
   ORDER BY h.address, h.prio
$fn$;

CREATE OR REPLACE FUNCTION mail_message_tenant(p_message_id text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT m.tenant_id FROM mail_messages m WHERE m.message_id = p_message_id LIMIT 1
$fn$;

CREATE OR REPLACE FUNCTION mail_large_attachment_tenant(p_token text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT l.tenant_id FROM mail_large_attachments l WHERE l.token = p_token LIMIT 1
$fn$;

CREATE OR REPLACE FUNCTION mail_local_part_taken(p_local text, p_except_user_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT EXISTS (SELECT 1 FROM users u WHERE lower(u.email_local) = lower(p_local) AND u.user_id IS DISTINCT FROM p_except_user_id)
      OR EXISTS (SELECT 1 FROM mailboxes mb WHERE lower(mb.local_part) = lower(p_local) AND mb.user_id IS DISTINCT FROM p_except_user_id)
      OR EXISTS (SELECT 1 FROM mail_aliases al WHERE lower(al.alias_local) = lower(p_local))
$fn$;

CREATE OR REPLACE FUNCTION group_member_mail_directory(p_domain text)
RETURNS TABLE (employee_id text, name text, tenant_id text, tenant_name text, dept_name text, position_name text, address text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  WITH g AS (
    SELECT NULLIF(current_setting('app.group_id', true), '') AS group_id,
           NULLIF(current_setting('app.tenant_id', true), '') AS tenant_id
  )
  SELECT e.employee_id, e.name, e.tenant_id, t.display_name, d.dept_name, po.position_name,
         COALESCE(mb.address, u.email_local || '@' || p_domain)
    FROM employee_profiles e
    JOIN tenants t ON t.tenant_id = e.tenant_id
    JOIN g ON t.group_id = g.group_id AND e.tenant_id IS DISTINCT FROM g.tenant_id
    JOIN users u ON u.tenant_id = e.tenant_id AND (u.employee_id = e.employee_id OR u.user_id = e.user_id) AND u.status = 'active'
    LEFT JOIN mailboxes mb ON mb.user_id = u.user_id AND mb.status = 'active'
    LEFT JOIN departments d ON d.tenant_id = e.tenant_id AND d.dept_id = e.dept_id
    LEFT JOIN positions po ON po.tenant_id = e.tenant_id AND po.position_id = e.position_id
   WHERE e.status = 'active' AND t.status = 'active' AND (mb.address IS NOT NULL OR u.email_local IS NOT NULL)
   ORDER BY t.sort_order, po.rank_order DESC NULLS LAST, e.name
$fn$;

REVOKE ALL ON FUNCTION mail_address_tenants(text[], text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION mail_message_tenant(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION mail_large_attachment_tenant(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION mail_local_part_taken(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION group_member_mail_directory(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mail_address_tenants(text[], text[]) TO mcm_app;
GRANT EXECUTE ON FUNCTION mail_message_tenant(text) TO mcm_app;
GRANT EXECUTE ON FUNCTION mail_large_attachment_tenant(text) TO mcm_app;
GRANT EXECUTE ON FUNCTION mail_local_part_taken(text, text) TO mcm_app;
GRANT EXECUTE ON FUNCTION group_member_mail_directory(text) TO mcm_app;

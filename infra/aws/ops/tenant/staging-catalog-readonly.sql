-- MT-0 멀티 테넌트 인벤토리 — 스테이징 읽기 전용 점검(docs/multi-tenant-inventory-2026-12-01.md §6).
-- 변경 없음: 모든 문장은 SELECT 이며, 접속 시 PGOPTIONS='-c default_transaction_read_only=on' 으로 강제한다.
-- 개인 이름은 이 파일에 두지 않는다 — 소속 이동 대상 확인은 psql 변수 :people 로 넘긴다.
--   Windows 에서는 명령줄 -v 가 CP949 로 깨지므로(12-01 실측) UTF-8 파일을 하나 만들어 넘긴다:
--     run.sql:  \set people '\'이름1\',\'이름2\''
--               \i infra/aws/ops/tenant/staging-catalog-readonly.sql
--     psql -X -q -f run.sql   (PGOPTIONS='-c default_transaction_read_only=on', PGSSLMODE=require)
-- 결과는 정적 인벤토리(schema-inventory.json·tenant-table-registry.json)와 대조한다.

\pset footer off
\echo '== 1. 서버 버전(뷰 security_invoker 는 PG15+)'
SELECT current_setting('server_version') AS server_version, current_user, session_user;

\echo '== 2. 런타임 역할 속성(BYPASSRLS·SUPERUSER 가 있으면 RLS 무효)'
SELECT rolname, rolsuper, rolbypassrls, rolinherit, rolcanlogin
  FROM pg_roles WHERE rolname IN ('mcm_app', 'mcm_worker', 'adt_writer', 'mcm_owner') OR rolname = current_user
 ORDER BY rolname;

\echo '== 3. public 표 소유자 분포(앱 역할이 소유자면 FORCE ROW LEVEL SECURITY 필요)'
SELECT pg_get_userbyid(c.relowner) AS owner, count(*) AS tables,
       count(*) FILTER (WHERE c.relrowsecurity) AS rls_on, count(*) FILTER (WHERE c.relforcerowsecurity) AS rls_forced
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
 GROUP BY 1 ORDER BY 2 DESC;

\echo '== 4. 실제 표 목록(정적 인벤토리와 차집합 비교용) — 이름·행 수 추정·크기'
SELECT c.relname AS table_name, c.reltuples::bigint AS est_rows, pg_size_pretty(pg_total_relation_size(c.oid)) AS total_size
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
 ORDER BY c.reltuples DESC;

\echo '== 5. 고유 인덱스 정의(MT-3 복합화 대상 확인)'
SELECT t.relname AS table_name, i.relname AS index_name, pg_get_indexdef(x.indexrelid) AS definition, x.indisprimary AS is_pk
  FROM pg_index x
  JOIN pg_class i ON i.oid = x.indexrelid
  JOIN pg_class t ON t.oid = x.indrelid
  JOIN pg_namespace n ON n.oid = t.relnamespace
 WHERE n.nspname = 'public' AND x.indisunique
 ORDER BY t.relname, i.relname;

\echo '== 6. 뷰 옵션(security_invoker 미설정 뷰는 RLS 를 우회한다)'
SELECT c.relname AS view_name, c.reloptions
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm');

\echo '== 7. SECURITY DEFINER 함수(RLS 우회 경로)'
SELECT p.proname, pg_get_userbyid(p.proowner) AS owner
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public' AND p.prosecdef;

\echo '== 8. 재무 설치 계약 증명(현재 버전 — MT-F 개정 기준선)'
SELECT p.proname
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public' AND p.proname LIKE 'finance_assert_%definitions'
 ORDER BY 1;

\echo '== 9. 고정 시드 ID 실재 확인(복합 PK 대상)'
SELECT 'approval_forms' AS t, count(*) AS n, count(*) FILTER (WHERE form_id LIKE 'frm-%') AS fixed FROM approval_forms
UNION ALL SELECT 'permission_templates', count(*), count(*) FILTER (WHERE template_id LIKE 'tpl-%') FROM permission_templates
UNION ALL SELECT 'contract_service_types', count(*), count(*) FILTER (WHERE lock_reason IS NOT NULL) FROM contract_service_types
UNION ALL SELECT 'departments', count(*), NULL FROM departments
UNION ALL SELECT 'users', count(*), count(*) FILTER (WHERE email_local IS NOT NULL) FROM users
UNION ALL SELECT 'employee_profiles', count(*), count(*) FILTER (WHERE COALESCE(status, 'active') = 'active') FROM employee_profiles
UNION ALL SELECT 'mailboxes', count(*), NULL FROM mailboxes;

\echo '== 10. users ↔ employee_profiles 연결(관리 전용 계정 영향 — 프로필 없는 계정 수)'
SELECT count(*) FILTER (WHERE u.employee_id IS NULL) AS users_without_employee,
       count(*) FILTER (WHERE u.employee_id IS NOT NULL AND e.employee_id IS NULL) AS dangling_employee_ref,
       count(*) AS users_total
  FROM users u LEFT JOIN employee_profiles e ON e.employee_id = u.employee_id;

\echo '== 11. 소속 이동 대상(:people) — 계정·재직·메일함·회사소개서 게재 상태'
SELECT e.employee_id, e.name, COALESCE(e.status, 'active') AS status, d.dept_name, p.position_name,
       u.user_id, u.status AS account_status, (u.email_local IS NOT NULL) AS has_mail_local,
       mb.address AS mailbox,
       m.display_override AS catalog_display, m.section_override AS catalog_section, m.order_no AS catalog_order, m.tech_override AS catalog_tech
  FROM employee_profiles e
  LEFT JOIN departments d ON d.dept_id = e.dept_id
  LEFT JOIN positions p ON p.position_id = e.position_id
  LEFT JOIN users u ON u.employee_id = e.employee_id
  LEFT JOIN mailboxes mb ON mb.user_id = u.user_id
  LEFT JOIN catalog_people_meta m ON m.employee_id = e.employee_id
 WHERE e.name IN (:people)
 ORDER BY e.name;

\echo '== 12. 소속 이동 대상의 KESI "살아 있는 역할"(이동 전에 교체해야 할 곳)'
WITH who AS (
  SELECT u.user_id, e.employee_id, e.name
    FROM employee_profiles e LEFT JOIN users u ON u.employee_id = e.employee_id
   WHERE e.name IN (:people)
)
SELECT 'approval_line_role_users' AS place, w.name, count(*) AS n FROM approval_line_role_users r JOIN who w ON w.user_id = r.user_id GROUP BY w.name
UNION ALL SELECT 'approval_line_user_rules', w.name, count(*) FROM approval_line_user_rules r JOIN who w ON w.user_id IN (r.drafter_user_id, r.target_user_id) GROUP BY w.name
UNION ALL SELECT 'approval_line_watchers', w.name, count(*) FROM approval_line_watchers r JOIN who w ON w.user_id = r.user_id GROUP BY w.name
UNION ALL SELECT 'approval_delegates', w.name, count(*) FROM approval_delegates r JOIN who w ON w.user_id IN (r.user_id, r.delegate_user_id) GROUP BY w.name
UNION ALL SELECT 'employee_dept_posts(유효)', w.name, count(*) FROM employee_dept_posts r JOIN who w ON w.employee_id = r.employee_id WHERE r.revoked_at IS NULL GROUP BY w.name
UNION ALL SELECT 'approval_steps(대기)', w.name, count(*) FROM approval_steps s JOIN who w ON w.user_id = s.assignee_user_id WHERE s.status IN ('pending', 'waiting') GROUP BY w.name
UNION ALL SELECT 'todo_items(미완료 담당)', w.name, count(*) FROM todo_items t JOIN who w ON w.user_id = t.assignee_user_id WHERE COALESCE(t.status, '') <> 'done' GROUP BY w.name
UNION ALL SELECT 'sales_projects(담당)', w.name, count(*) FROM sales_projects s JOIN who w ON w.employee_id = s.owner_employee_id GROUP BY w.name
ORDER BY 2, 1;

\echo '== 13. 소속 이동 대상의 KESI 급여·근태·휴가 기록 유무(남길 기록)'
WITH who AS (SELECT employee_id, name FROM employee_profiles WHERE name IN (:people))
SELECT 'payroll_entries' AS place, w.name, count(*) AS n FROM payroll_entries x JOIN who w ON w.employee_id = x.employee_id GROUP BY w.name
UNION ALL SELECT 'annual_leave_ledger', w.name, count(*) FROM annual_leave_ledger x JOIN who w ON w.employee_id = x.employee_id GROUP BY w.name
UNION ALL SELECT 'attendance_daily', w.name, count(*) FROM attendance_daily x JOIN employee_profiles e ON e.adt_emp_no = x.adt_emp_no JOIN who w ON w.employee_id = e.employee_id GROUP BY w.name
ORDER BY 2, 1;

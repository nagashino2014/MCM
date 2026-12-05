-- MT-4 RLS 대상 — 스테이징 읽기 전용 카탈로그(docs/multi-tenant-ecocnm-blueprint.md §4 MT-4).
-- 변경 없음: SELECT 한 문장, 접속 시 PGOPTIONS='-c default_transaction_read_only=on' 으로 강제한다.
-- 결과(JSON 한 줄)에서 회사 열·그룹 열이 있는 표 목록을 mt4-staging-catalog.json 으로 옮기고 build-mt4-sql.mjs 가 그 목록만 쓴다.
--   psql -X -At -f infra/aws/ops/tenant/staging-catalog-mt4-readonly.sql -o catalog-mt4.json
SELECT json_build_object(
 'roles', (SELECT json_agg(json_build_object('r',rolname,'super',rolsuper,'bypass',rolbypassrls,'login',rolcanlogin) ORDER BY rolname) FROM pg_roles WHERE rolname !~ '^(pg_|rds)'),
 'tables', (SELECT json_agg(json_build_object(
     't', c.relname, 'owner', pg_get_userbyid(c.relowner), 'rls', c.relrowsecurity, 'force', c.relforcerowsecurity,
     'tdef', (SELECT pg_get_expr(d.adbin, d.adrelid) FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE a.attrelid=c.oid AND a.attname='tenant_id'),
     'tnull', (SELECT NOT a.attnotnull FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='tenant_id' AND NOT a.attisdropped),
     'gdef', (SELECT pg_get_expr(d.adbin, d.adrelid) FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE a.attrelid=c.oid AND a.attname='group_id'),
     'ctdef', (SELECT pg_get_expr(d.adbin, d.adrelid) FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE a.attrelid=c.oid AND a.attname='created_tenant_id'),
     'utdef', (SELECT pg_get_expr(d.adbin, d.adrelid) FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE a.attrelid=c.oid AND a.attname='updated_tenant_id'),
     'pol', (SELECT json_agg(polname) FROM pg_policy p WHERE p.polrelid=c.oid),
     'grantees', (SELECT json_agg(DISTINCT g.grantee) FROM information_schema.role_table_grants g WHERE g.table_schema='public' AND g.table_name=c.relname AND g.grantee <> pg_get_userbyid(c.relowner)),
     'rows', c.reltuples::bigint
   ) ORDER BY c.relname) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p')),
 'views', (SELECT json_agg(json_build_object('v', v.relname, 'kind', v.relkind, 'owner', pg_get_userbyid(v.relowner), 'opts', v.reloptions,
     'deps', (SELECT json_agg(DISTINCT t.relname) FROM pg_rewrite rw JOIN pg_depend dp ON dp.objid=rw.oid AND dp.classid='pg_rewrite'::regclass AND dp.refclassid='pg_class'::regclass
               JOIN pg_class t ON t.oid=dp.refobjid AND t.relkind IN ('r','p','v','m') AND t.oid<>v.oid WHERE rw.ev_class=v.oid)) ORDER BY v.relname)
   FROM pg_class v JOIN pg_namespace n ON n.oid=v.relnamespace WHERE n.nspname='public' AND v.relkind IN ('v','m')),
 'definers', (SELECT json_agg(json_build_object('f', p.proname, 'owner', pg_get_userbyid(p.proowner)) ORDER BY p.proname) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.prosecdef),
 'triggers_on_tenant_tables', (SELECT count(*) FROM pg_trigger tg JOIN pg_class c ON c.oid=tg.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT tg.tgisinternal AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname IN ('tenant_id','group_id')))
)::text;

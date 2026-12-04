-- 386: 멀티 테넌트 MT-3 2차 — 고유 키 "수축"(옛 단일 키 삭제·PK 를 회사 포함으로·복합 FK).
--   계획: docs/multi-tenant-ecocnm-blueprint.md §4 MT-3 · 분류: infra/aws/ops/tenant-table-registry.json
--   생성: node infra/aws/ops/tenant/build-mt3b-sql.mjs (이름은 스테이징 카탈로그 스냅숏 mt3-staging-catalog.json 에서)
--
--   PK 교체 40개 · 옛 고유 키 삭제 32개 · 복합 FK 12개.
--
-- 선행: 385 + ON CONFLICT 를 (회사 열, …) 로 바꾼 앱 배포(MT-3 1차). 고정 revision 배치·worker 가 옛 키로 쓰는 표는 387.
--   이 표들의 옛 키로 ON CONFLICT 하는 코드는 배포된 앱·배치·worker 어디에도 없다(754 소스 번들로 확인).
-- 동작 변화: 같은 키를 회사마다 따로 가질 수 있게 된다. 지금은 모든 행이 한 회사라 데이터는 그대로다.
-- 멱등: PK·FK 는 DO 블록 조건으로, 삭제는 IF EXISTS. 잠금 대기 5초를 넘기면 멈춘다 — 그대로 다시 실행하면 이어서 적용된다.
-- 되돌리기: 옛 단일 키를 다시 만들면 된다(데이터가 한 회사인 동안). 다른 회사 행이 생긴 뒤에는 되돌릴 수 없다.

SET lock_timeout = '5s';

-- ── 1) FK 가 걸린 PK — 한 트랜잭션에서 옛 FK 삭제 → PK 교체 → 복합 FK(NOT VALID) ──
BEGIN;
ALTER TABLE approval_action_runs DROP CONSTRAINT IF EXISTS approval_action_runs_action_id_fkey;
ALTER TABLE approval_forms DROP CONSTRAINT IF EXISTS approval_forms_folder_id_fkey;
ALTER TABLE approval_docs DROP CONSTRAINT IF EXISTS approval_docs_form_id_fkey;
ALTER TABLE approval_form_actions DROP CONSTRAINT IF EXISTS approval_form_actions_form_id_fkey;
ALTER TABLE approval_form_policies DROP CONSTRAINT IF EXISTS approval_form_policies_form_id_fkey;
ALTER TABLE approval_form_versions DROP CONSTRAINT IF EXISTS approval_form_versions_form_id_fkey;
ALTER TABLE catalog_content_versions DROP CONSTRAINT IF EXISTS catalog_content_versions_content_key_fkey;
ALTER TABLE contract_service_subtypes DROP CONSTRAINT IF EXISTS contract_service_subtypes_type_id_fkey;
ALTER TABLE permission_template_grants DROP CONSTRAINT IF EXISTS permission_template_grants_template_id_fkey;
ALTER TABLE position_default_templates DROP CONSTRAINT IF EXISTS position_default_templates_template_id_fkey;
ALTER TABLE user_permission_assignments DROP CONSTRAINT IF EXISTS user_permission_assignments_template_id_fkey;
ALTER TABLE todo_milestone_kinds DROP CONSTRAINT IF EXISTS todo_milestone_kinds_type_key_fkey;
-- approval_form_actions: PK approval_form_actions_pkey → (tenant_id, …) — 385 인덱스 approval_form_actions_tk_action_id 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'approval_form_actions'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE approval_form_actions DROP CONSTRAINT approval_form_actions_pkey, ADD CONSTRAINT approval_form_actions_tk_action_id PRIMARY KEY USING INDEX approval_form_actions_tk_action_id;
  END IF;
END $$;
-- approval_form_folders: PK approval_form_folders_pkey → (tenant_id, …) — 385 인덱스 approval_form_folders_tk_folder_id 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'approval_form_folders'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE approval_form_folders DROP CONSTRAINT approval_form_folders_pkey, ADD CONSTRAINT approval_form_folders_tk_folder_id PRIMARY KEY USING INDEX approval_form_folders_tk_folder_id;
  END IF;
END $$;
-- approval_forms: PK approval_forms_pkey → (tenant_id, …) — 385 인덱스 approval_forms_tk_form_id 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'approval_forms'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE approval_forms DROP CONSTRAINT approval_forms_pkey, ADD CONSTRAINT approval_forms_tk_form_id PRIMARY KEY USING INDEX approval_forms_tk_form_id;
  END IF;
END $$;
-- catalog_contents: PK catalog_contents_pkey → (tenant_id, …) — 385 인덱스 catalog_contents_tk_content_key 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'catalog_contents'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE catalog_contents DROP CONSTRAINT catalog_contents_pkey, ADD CONSTRAINT catalog_contents_tk_content_key PRIMARY KEY USING INDEX catalog_contents_tk_content_key;
  END IF;
END $$;
-- contract_service_types: PK contract_service_types_pkey → (tenant_id, …) — 385 인덱스 contract_service_types_tk_type_id 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'contract_service_types'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE contract_service_types DROP CONSTRAINT contract_service_types_pkey, ADD CONSTRAINT contract_service_types_tk_type_id PRIMARY KEY USING INDEX contract_service_types_tk_type_id;
  END IF;
END $$;
-- permission_templates: PK permission_templates_pkey → (tenant_id, …) — 385 인덱스 permission_templates_tk_template_id 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'permission_templates'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE permission_templates DROP CONSTRAINT permission_templates_pkey, ADD CONSTRAINT permission_templates_tk_template_id PRIMARY KEY USING INDEX permission_templates_tk_template_id;
  END IF;
END $$;
-- todo_work_types: PK todo_work_types_pkey → (tenant_id, …) — 385 인덱스 todo_work_types_tk_type_key 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'todo_work_types'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE todo_work_types DROP CONSTRAINT todo_work_types_pkey, ADD CONSTRAINT todo_work_types_tk_type_key PRIMARY KEY USING INDEX todo_work_types_tk_type_key;
  END IF;
END $$;
-- approval_action_runs(action_id) → approval_form_actions: approval_action_runs_action_id_fkey 를 복합 FK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'approval_action_runs_action_id_tk_fkey' AND conrelid = 'approval_action_runs'::regclass) THEN
    ALTER TABLE approval_action_runs ADD CONSTRAINT approval_action_runs_action_id_tk_fkey FOREIGN KEY (tenant_id, action_id) REFERENCES approval_form_actions (tenant_id, action_id) ON DELETE CASCADE NOT VALID;
  END IF;
END $$;
-- approval_forms(folder_id) → approval_form_folders: approval_forms_folder_id_fkey 를 복합 FK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'approval_forms_folder_id_tk_fkey' AND conrelid = 'approval_forms'::regclass) THEN
    ALTER TABLE approval_forms ADD CONSTRAINT approval_forms_folder_id_tk_fkey FOREIGN KEY (tenant_id, folder_id) REFERENCES approval_form_folders (tenant_id, folder_id) ON DELETE SET NULL (folder_id) NOT VALID;
  END IF;
END $$;
-- approval_docs(form_id) → approval_forms: approval_docs_form_id_fkey 를 복합 FK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'approval_docs_form_id_tk_fkey' AND conrelid = 'approval_docs'::regclass) THEN
    ALTER TABLE approval_docs ADD CONSTRAINT approval_docs_form_id_tk_fkey FOREIGN KEY (tenant_id, form_id) REFERENCES approval_forms (tenant_id, form_id) NOT VALID;
  END IF;
END $$;
-- approval_form_actions(form_id) → approval_forms: approval_form_actions_form_id_fkey 를 복합 FK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'approval_form_actions_form_id_tk_fkey' AND conrelid = 'approval_form_actions'::regclass) THEN
    ALTER TABLE approval_form_actions ADD CONSTRAINT approval_form_actions_form_id_tk_fkey FOREIGN KEY (tenant_id, form_id) REFERENCES approval_forms (tenant_id, form_id) ON DELETE CASCADE NOT VALID;
  END IF;
END $$;
-- approval_form_policies(form_id) → approval_forms: approval_form_policies_form_id_fkey 를 복합 FK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'approval_form_policies_form_id_tk_fkey' AND conrelid = 'approval_form_policies'::regclass) THEN
    ALTER TABLE approval_form_policies ADD CONSTRAINT approval_form_policies_form_id_tk_fkey FOREIGN KEY (tenant_id, form_id) REFERENCES approval_forms (tenant_id, form_id) ON DELETE CASCADE NOT VALID;
  END IF;
END $$;
-- approval_form_versions(form_id) → approval_forms: approval_form_versions_form_id_fkey 를 복합 FK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'approval_form_versions_form_id_tk_fkey' AND conrelid = 'approval_form_versions'::regclass) THEN
    ALTER TABLE approval_form_versions ADD CONSTRAINT approval_form_versions_form_id_tk_fkey FOREIGN KEY (tenant_id, form_id) REFERENCES approval_forms (tenant_id, form_id) ON DELETE CASCADE NOT VALID;
  END IF;
END $$;
-- catalog_content_versions(content_key) → catalog_contents: catalog_content_versions_content_key_fkey 를 복합 FK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'catalog_content_versions_content_key_tk_fkey' AND conrelid = 'catalog_content_versions'::regclass) THEN
    ALTER TABLE catalog_content_versions ADD CONSTRAINT catalog_content_versions_content_key_tk_fkey FOREIGN KEY (tenant_id, content_key) REFERENCES catalog_contents (tenant_id, content_key) ON DELETE CASCADE NOT VALID;
  END IF;
END $$;
-- contract_service_subtypes(type_id) → contract_service_types: contract_service_subtypes_type_id_fkey 를 복합 FK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contract_service_subtypes_type_id_tk_fkey' AND conrelid = 'contract_service_subtypes'::regclass) THEN
    ALTER TABLE contract_service_subtypes ADD CONSTRAINT contract_service_subtypes_type_id_tk_fkey FOREIGN KEY (tenant_id, type_id) REFERENCES contract_service_types (tenant_id, type_id) ON DELETE CASCADE NOT VALID;
  END IF;
END $$;
-- permission_template_grants(template_id) → permission_templates: permission_template_grants_template_id_fkey 를 복합 FK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'permission_template_grants_template_id_tk_fkey' AND conrelid = 'permission_template_grants'::regclass) THEN
    ALTER TABLE permission_template_grants ADD CONSTRAINT permission_template_grants_template_id_tk_fkey FOREIGN KEY (tenant_id, template_id) REFERENCES permission_templates (tenant_id, template_id) ON DELETE CASCADE NOT VALID;
  END IF;
END $$;
-- position_default_templates(template_id) → permission_templates: position_default_templates_template_id_fkey 를 복합 FK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'position_default_templates_template_id_tk_fkey' AND conrelid = 'position_default_templates'::regclass) THEN
    ALTER TABLE position_default_templates ADD CONSTRAINT position_default_templates_template_id_tk_fkey FOREIGN KEY (tenant_id, template_id) REFERENCES permission_templates (tenant_id, template_id) ON DELETE CASCADE NOT VALID;
  END IF;
END $$;
-- user_permission_assignments(template_id) → permission_templates: user_permission_assignments_template_id_fkey 를 복합 FK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_permission_assignments_template_id_tk_fkey' AND conrelid = 'user_permission_assignments'::regclass) THEN
    ALTER TABLE user_permission_assignments ADD CONSTRAINT user_permission_assignments_template_id_tk_fkey FOREIGN KEY (tenant_id, template_id) REFERENCES permission_templates (tenant_id, template_id) ON DELETE CASCADE NOT VALID;
  END IF;
END $$;
-- todo_milestone_kinds(type_key) → todo_work_types: todo_milestone_kinds_type_key_fkey 를 복합 FK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'todo_milestone_kinds_type_key_tk_fkey' AND conrelid = 'todo_milestone_kinds'::regclass) THEN
    ALTER TABLE todo_milestone_kinds ADD CONSTRAINT todo_milestone_kinds_type_key_tk_fkey FOREIGN KEY (tenant_id, type_key) REFERENCES todo_work_types (tenant_id, type_key) ON DELETE CASCADE NOT VALID;
  END IF;
END $$;
COMMIT;

-- 복합 FK 검증(기존 행 검사, 쓰기를 막지 않는 잠금)
ALTER TABLE approval_action_runs VALIDATE CONSTRAINT approval_action_runs_action_id_tk_fkey;
ALTER TABLE approval_forms VALIDATE CONSTRAINT approval_forms_folder_id_tk_fkey;
ALTER TABLE approval_docs VALIDATE CONSTRAINT approval_docs_form_id_tk_fkey;
ALTER TABLE approval_form_actions VALIDATE CONSTRAINT approval_form_actions_form_id_tk_fkey;
ALTER TABLE approval_form_policies VALIDATE CONSTRAINT approval_form_policies_form_id_tk_fkey;
ALTER TABLE approval_form_versions VALIDATE CONSTRAINT approval_form_versions_form_id_tk_fkey;
ALTER TABLE catalog_content_versions VALIDATE CONSTRAINT catalog_content_versions_content_key_tk_fkey;
ALTER TABLE contract_service_subtypes VALIDATE CONSTRAINT contract_service_subtypes_type_id_tk_fkey;
ALTER TABLE permission_template_grants VALIDATE CONSTRAINT permission_template_grants_template_id_tk_fkey;
ALTER TABLE position_default_templates VALIDATE CONSTRAINT position_default_templates_template_id_tk_fkey;
ALTER TABLE user_permission_assignments VALIDATE CONSTRAINT user_permission_assignments_template_id_tk_fkey;
ALTER TABLE todo_milestone_kinds VALIDATE CONSTRAINT todo_milestone_kinds_type_key_tk_fkey;

-- ── 2) 나머지 PK 교체 33개 ──
-- approval_form_versions: PK approval_form_versions_pkey → (tenant_id, …) — 385 인덱스 approval_form_versions_tk_form_id_version 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'approval_form_versions'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE approval_form_versions DROP CONSTRAINT approval_form_versions_pkey, ADD CONSTRAINT approval_form_versions_tk_form_id_version PRIMARY KEY USING INDEX approval_form_versions_tk_form_id_version;
  END IF;
END $$;
-- approval_line_templates: PK approval_line_templates_pkey → (tenant_id, …) — 385 인덱스 approval_line_templates_tk_form_id 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'approval_line_templates'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE approval_line_templates DROP CONSTRAINT approval_line_templates_pkey, ADD CONSTRAINT approval_line_templates_tk_form_id PRIMARY KEY USING INDEX approval_line_templates_tk_form_id;
  END IF;
END $$;
-- approval_notify_settings: PK approval_notify_settings_pkey → (tenant_id, …) — 385 인덱스 approval_notify_settings_tk_event 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'approval_notify_settings'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE approval_notify_settings DROP CONSTRAINT approval_notify_settings_pkey, ADD CONSTRAINT approval_notify_settings_tk_event PRIMARY KEY USING INDEX approval_notify_settings_tk_event;
  END IF;
END $$;
-- approval_org_folder_policies: PK approval_org_folder_policies_pkey → (tenant_id, …) — 385 인덱스 approval_org_folder_policies_tk_org_folder 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'approval_org_folder_policies'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE approval_org_folder_policies DROP CONSTRAINT approval_org_folder_policies_pkey, ADD CONSTRAINT approval_org_folder_policies_tk_org_folder PRIMARY KEY USING INDEX approval_org_folder_policies_tk_org_folder;
  END IF;
END $$;
-- attendance_emp_aliases: PK attendance_emp_aliases_pkey → (tenant_id, …) — 385 인덱스 attendance_emp_aliases_tk_adt_emp_no 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'attendance_emp_aliases'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE attendance_emp_aliases DROP CONSTRAINT attendance_emp_aliases_pkey, ADD CONSTRAINT attendance_emp_aliases_tk_adt_emp_no PRIMARY KEY USING INDEX attendance_emp_aliases_tk_adt_emp_no;
  END IF;
END $$;
-- bank_remitter_links: PK bank_remitter_links_pkey → (tenant_id, …) — 385 인덱스 bank_remitter_links_tk_remitter_name_norm 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'bank_remitter_links'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE bank_remitter_links DROP CONSTRAINT bank_remitter_links_pkey, ADD CONSTRAINT bank_remitter_links_tk_remitter_name_norm PRIMARY KEY USING INDEX bank_remitter_links_tk_remitter_name_norm;
  END IF;
END $$;
-- bid_view_configs: PK bid_view_configs_pkey → (tenant_id, …) — 385 인덱스 bid_view_configs_tk_bid_type 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'bid_view_configs'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE bid_view_configs DROP CONSTRAINT bid_view_configs_pkey, ADD CONSTRAINT bid_view_configs_tk_bid_type PRIMARY KEY USING INDEX bid_view_configs_tk_bid_type;
  END IF;
END $$;
-- bonus_period_settings: PK bonus_period_settings_pkey → (tenant_id, …) — 385 인덱스 bonus_period_settings_tk_period_year_period_half 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'bonus_period_settings'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE bonus_period_settings DROP CONSTRAINT bonus_period_settings_pkey, ADD CONSTRAINT bonus_period_settings_tk_period_year_period_half PRIMARY KEY USING INDEX bonus_period_settings_tk_period_year_period_half;
  END IF;
END $$;
-- card_merchant_links: PK card_merchant_links_pkey → (tenant_id, …) — 385 인덱스 card_merchant_links_tk_store_corp_num 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'card_merchant_links'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE card_merchant_links DROP CONSTRAINT card_merchant_links_pkey, ADD CONSTRAINT card_merchant_links_tk_store_corp_num PRIMARY KEY USING INDEX card_merchant_links_tk_store_corp_num;
  END IF;
END $$;
-- catalog_content_versions: PK catalog_content_versions_pkey → (tenant_id, …) — 385 인덱스 catalog_content_versions_tk_content_key_version 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'catalog_content_versions'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE catalog_content_versions DROP CONSTRAINT catalog_content_versions_pkey, ADD CONSTRAINT catalog_content_versions_tk_content_key_version PRIMARY KEY USING INDEX catalog_content_versions_tk_content_key_version;
  END IF;
END $$;
-- catalog_external_figures: PK catalog_external_figures_pkey → (tenant_id, …) — 385 인덱스 catalog_external_figures_tk_figure_key 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'catalog_external_figures'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE catalog_external_figures DROP CONSTRAINT catalog_external_figures_pkey, ADD CONSTRAINT catalog_external_figures_tk_figure_key PRIMARY KEY USING INDEX catalog_external_figures_tk_figure_key;
  END IF;
END $$;
-- catalog_infographic_prefs: PK catalog_infographic_prefs_pkey → (tenant_id, …) — 385 인덱스 catalog_infographic_prefs_tk_slot_key 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'catalog_infographic_prefs'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE catalog_infographic_prefs DROP CONSTRAINT catalog_infographic_prefs_pkey, ADD CONSTRAINT catalog_infographic_prefs_tk_slot_key PRIMARY KEY USING INDEX catalog_infographic_prefs_tk_slot_key;
  END IF;
END $$;
-- contract_industry_options: PK contract_industry_options_pkey → (tenant_id, …) — 385 인덱스 contract_industry_options_tk_option_name 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'contract_industry_options'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE contract_industry_options DROP CONSTRAINT contract_industry_options_pkey, ADD CONSTRAINT contract_industry_options_tk_option_name PRIMARY KEY USING INDEX contract_industry_options_tk_option_name;
  END IF;
END $$;
-- contract_service_subtypes: PK contract_service_subtypes_pkey → (tenant_id, …) — 385 인덱스 contract_service_subtypes_tk_subtype_id 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'contract_service_subtypes'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE contract_service_subtypes DROP CONSTRAINT contract_service_subtypes_pkey, ADD CONSTRAINT contract_service_subtypes_tk_subtype_id PRIMARY KEY USING INDEX contract_service_subtypes_tk_subtype_id;
  END IF;
END $$;
-- doc_no_pool: PK doc_no_pool_pkey → (tenant_id, …) — 385 인덱스 doc_no_pool_tk_rule_key_year_seq 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'doc_no_pool'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE doc_no_pool DROP CONSTRAINT doc_no_pool_pkey, ADD CONSTRAINT doc_no_pool_tk_rule_key_year_seq PRIMARY KEY USING INDEX doc_no_pool_tk_rule_key_year_seq;
  END IF;
END $$;
-- doc_no_sequences: PK doc_no_sequences_pkey → (tenant_id, …) — 385 인덱스 doc_no_sequences_tk_rule_key_year 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'doc_no_sequences'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE doc_no_sequences DROP CONSTRAINT doc_no_sequences_pkey, ADD CONSTRAINT doc_no_sequences_tk_rule_key_year PRIMARY KEY USING INDEX doc_no_sequences_tk_rule_key_year;
  END IF;
END $$;
-- expense_categories: PK expense_categories_pkey → (tenant_id, …) — 385 인덱스 expense_categories_tk_category_key 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'expense_categories'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE expense_categories DROP CONSTRAINT expense_categories_pkey, ADD CONSTRAINT expense_categories_tk_category_key PRIMARY KEY USING INDEX expense_categories_tk_category_key;
  END IF;
END $$;
-- file_retention_policies: PK file_retention_policies_pkey → (tenant_id, …) — 385 인덱스 file_retention_policies_tk_size_tier 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'file_retention_policies'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE file_retention_policies DROP CONSTRAINT file_retention_policies_pkey, ADD CONSTRAINT file_retention_policies_tk_size_tier PRIMARY KEY USING INDEX file_retention_policies_tk_size_tier;
  END IF;
END $$;
-- intel_briefing_runtime: PK intel_briefing_runtime_pkey → (tenant_id, …) — 385 인덱스 intel_briefing_runtime_tk_key 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'intel_briefing_runtime'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE intel_briefing_runtime DROP CONSTRAINT intel_briefing_runtime_pkey, ADD CONSTRAINT intel_briefing_runtime_tk_key PRIMARY KEY USING INDEX intel_briefing_runtime_tk_key;
  END IF;
END $$;
-- intel_operation_keys: PK intel_operation_keys_pkey → (tenant_id, …) — 385 인덱스 intel_operation_keys_tk_operation_scope_request_key 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'intel_operation_keys'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE intel_operation_keys DROP CONSTRAINT intel_operation_keys_pkey, ADD CONSTRAINT intel_operation_keys_tk_operation_scope_request_key PRIMARY KEY USING INDEX intel_operation_keys_tk_operation_scope_request_key;
  END IF;
END $$;
-- journal_party_accounts: PK journal_party_accounts_pkey → (tenant_id, …) — 385 인덱스 journal_party_accounts_tk_match_norm 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'journal_party_accounts'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE journal_party_accounts DROP CONSTRAINT journal_party_accounts_pkey, ADD CONSTRAINT journal_party_accounts_tk_match_norm PRIMARY KEY USING INDEX journal_party_accounts_tk_match_norm;
  END IF;
END $$;
-- leave_notice_templates: PK leave_notice_templates_pkey → (tenant_id, …) — 385 인덱스 leave_notice_templates_tk_round 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'leave_notice_templates'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE leave_notice_templates DROP CONSTRAINT leave_notice_templates_pkey, ADD CONSTRAINT leave_notice_templates_tk_round PRIMARY KEY USING INDEX leave_notice_templates_tk_round;
  END IF;
END $$;
-- leave_types: PK leave_types_pkey → (tenant_id, …) — 385 인덱스 leave_types_tk_key 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'leave_types'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE leave_types DROP CONSTRAINT leave_types_pkey, ADD CONSTRAINT leave_types_tk_key PRIMARY KEY USING INDEX leave_types_tk_key;
  END IF;
END $$;
-- longevity_reward_rules: PK longevity_reward_rules_pkey → (tenant_id, …) — 385 인덱스 longevity_reward_rules_tk_years 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'longevity_reward_rules'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE longevity_reward_rules DROP CONSTRAINT longevity_reward_rules_pkey, ADD CONSTRAINT longevity_reward_rules_tk_years PRIMARY KEY USING INDEX longevity_reward_rules_tk_years;
  END IF;
END $$;
-- mail_settings: PK mail_settings_pkey → (tenant_id, …) — 385 인덱스 mail_settings_tk_key 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'mail_settings'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE mail_settings DROP CONSTRAINT mail_settings_pkey, ADD CONSTRAINT mail_settings_tk_key PRIMARY KEY USING INDEX mail_settings_tk_key;
  END IF;
END $$;
-- metric_definitions: PK metric_definitions_pkey → (tenant_id, …) — 385 인덱스 metric_definitions_tk_metric_key 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'metric_definitions'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE metric_definitions DROP CONSTRAINT metric_definitions_pkey, ADD CONSTRAINT metric_definitions_tk_metric_key PRIMARY KEY USING INDEX metric_definitions_tk_metric_key;
  END IF;
END $$;
-- quote_situation_codes: PK quote_situation_codes_pkey → (tenant_id, …) — 385 인덱스 quote_situation_codes_tk_code 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'quote_situation_codes'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE quote_situation_codes DROP CONSTRAINT quote_situation_codes_pkey, ADD CONSTRAINT quote_situation_codes_tk_code PRIMARY KEY USING INDEX quote_situation_codes_tk_code;
  END IF;
END $$;
-- regulatory_filing_settings: PK regulatory_filing_settings_pkey → (tenant_id, …) — 385 인덱스 regulatory_filing_settings_tk_setting_key 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'regulatory_filing_settings'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE regulatory_filing_settings DROP CONSTRAINT regulatory_filing_settings_pkey, ADD CONSTRAINT regulatory_filing_settings_tk_setting_key PRIMARY KEY USING INDEX regulatory_filing_settings_tk_setting_key;
  END IF;
END $$;
-- semantic_concepts: PK semantic_concepts_pkey → (tenant_id, …) — 385 인덱스 semantic_concepts_tk_key 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'semantic_concepts'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE semantic_concepts DROP CONSTRAINT semantic_concepts_pkey, ADD CONSTRAINT semantic_concepts_tk_key PRIMARY KEY USING INDEX semantic_concepts_tk_key;
  END IF;
END $$;
-- tax_invoice_issuer_emails: PK tax_invoice_issuer_emails_pkey → (tenant_id, …) — 385 인덱스 tax_invoice_issuer_emails_tk_email 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'tax_invoice_issuer_emails'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE tax_invoice_issuer_emails DROP CONSTRAINT tax_invoice_issuer_emails_pkey, ADD CONSTRAINT tax_invoice_issuer_emails_tk_email PRIMARY KEY USING INDEX tax_invoice_issuer_emails_tk_email;
  END IF;
END $$;
-- todo_milestone_kinds: PK todo_milestone_kinds_pkey → (tenant_id, …) — 385 인덱스 todo_milestone_kinds_tk_type_key_kind_key 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'todo_milestone_kinds'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE todo_milestone_kinds DROP CONSTRAINT todo_milestone_kinds_pkey, ADD CONSTRAINT todo_milestone_kinds_tk_type_key_kind_key PRIMARY KEY USING INDEX todo_milestone_kinds_tk_type_key_kind_key;
  END IF;
END $$;
-- trip_lodging_allowance_rules: PK trip_lodging_allowance_rules_pkey → (tenant_id, …) — 385 인덱스 trip_lodging_allowance_rules_tk_rank_from 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'trip_lodging_allowance_rules'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE trip_lodging_allowance_rules DROP CONSTRAINT trip_lodging_allowance_rules_pkey, ADD CONSTRAINT trip_lodging_allowance_rules_tk_rank_from PRIMARY KEY USING INDEX trip_lodging_allowance_rules_tk_rank_from;
  END IF;
END $$;
-- yearend_rule_policies: PK yearend_rule_policies_pkey → (tenant_id, …) — 385 인덱스 yearend_rule_policies_tk_target_year 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'yearend_rule_policies'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE yearend_rule_policies DROP CONSTRAINT yearend_rule_policies_pkey, ADD CONSTRAINT yearend_rule_policies_tk_target_year PRIMARY KEY USING INDEX yearend_rule_policies_tk_target_year;
  END IF;
END $$;

-- ── 3) 범위화한 고유 키의 옛 단일 키 삭제 32개 ──
-- agreement_templates: (service_type, service_subtype, version)
ALTER TABLE agreement_templates DROP CONSTRAINT IF EXISTS agreement_templates_service_type_service_subtype_version_key;
-- approval_notify_log: (dedup_key)
DROP INDEX IF EXISTS idx_approval_notify_dedup;
-- bank_accounts: (account_no)
ALTER TABLE bank_accounts DROP CONSTRAINT IF EXISTS bank_accounts_account_no_key;
-- bank_transactions: (dedup_key)
ALTER TABLE bank_transactions DROP CONSTRAINT IF EXISTS bank_transactions_dedup_key_key;
-- bid_package_forms: (org_name)
DROP INDEX IF EXISTS idx_bid_package_forms_org;
-- card_store_rules: (match_type, match_value)
DROP INDEX IF EXISTS ux_card_store_rules_match;
-- chat_rooms: (dm_key)
ALTER TABLE chat_rooms DROP CONSTRAINT IF EXISTS chat_rooms_dm_key_key;
-- contact_import_companies: (normalized_name)
ALTER TABLE contact_import_companies DROP CONSTRAINT IF EXISTS contact_import_companies_normalized_name_key;
-- contact_import_rows: (dedupe_key)
ALTER TABLE contact_import_rows DROP CONSTRAINT IF EXISTS contact_import_rows_dedupe_key_key;
-- contract_service_types: (label)
DROP INDEX IF EXISTS contract_service_types_label_uq;
-- employee_profiles: (employee_no)
DROP INDEX IF EXISTS idx_emp_employee_no;
-- employee_profiles: (adt_emp_no)
DROP INDEX IF EXISTS idx_emp_adt_emp_no;
-- expense_settlement_items: (row_ref)
ALTER TABLE expense_settlement_items DROP CONSTRAINT IF EXISTS expense_settlement_items_row_ref_key;
-- facility_merge_exclusions: (match_type, facility_ids_key)
ALTER TABLE facility_merge_exclusions DROP CONSTRAINT IF EXISTS facility_merge_exclusions_match_type_facility_ids_key_key;
-- intel_facility_candidates: (candidate_key)
ALTER TABLE intel_facility_candidates DROP CONSTRAINT IF EXISTS intel_facility_candidates_candidate_key_key;
-- intel_notification_outbox: (dedup_key)
ALTER TABLE intel_notification_outbox DROP CONSTRAINT IF EXISTS intel_notification_outbox_dedup_key_key;
-- intel_projects: (ingestion_key)
ALTER TABLE intel_projects DROP CONSTRAINT IF EXISTS intel_projects_ingestion_key_key;
-- labor_contract_templates: (kind, version)
ALTER TABLE labor_contract_templates DROP CONSTRAINT IF EXISTS labor_contract_templates_kind_version_key;
-- mail_send_log: (dedup_key)
ALTER TABLE mail_send_log DROP CONSTRAINT IF EXISTS mail_send_log_dedup_key_key;
-- mobile_push_tokens: (expo_token)
ALTER TABLE mobile_push_tokens DROP CONSTRAINT IF EXISTS mobile_push_tokens_expo_token_key;
-- official_letters: (letter_no)
ALTER TABLE official_letters DROP CONSTRAINT IF EXISTS official_letters_letter_no_key;
-- opening_balances: (fiscal_year, account_code)
ALTER TABLE opening_balances DROP CONSTRAINT IF EXISTS opening_balances_fiscal_year_account_code_key;
-- permits: (decision_no)
DROP INDEX IF EXISTS idx_permits_decision;
-- positions: (position_name)
ALTER TABLE positions DROP CONSTRAINT IF EXISTS positions_position_name_key;
-- process_stage_templates: (service_type, stage_order)
ALTER TABLE process_stage_templates DROP CONSTRAINT IF EXISTS process_stage_templates_service_type_stage_order_key;
-- purchase_contract_documents: (storage_key)
DROP INDEX IF EXISTS idx_purchase_contract_documents_key;
-- quotations: (quote_no)
ALTER TABLE quotations DROP CONSTRAINT IF EXISTS quotations_quote_no_key;
-- quote_rate_sets: (service_type, service_subtype, version, coalesce(facility_id, ''))
DROP INDEX IF EXISTS uq_quote_rate_sets_scope;
-- regulatory_filings: (dedup_key)
ALTER TABLE regulatory_filings DROP CONSTRAINT IF EXISTS regulatory_filings_dedup_key_key;
-- rule_documents: (reg_no)
DROP INDEX IF EXISTS idx_rule_documents_internal_regno;
-- users: (email)
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_email_key;
-- users: (login_id)
DROP INDEX IF EXISTS idx_users_login_id;

RESET lock_timeout;

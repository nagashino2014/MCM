-- 385: 멀티 테넌트 MT-3 1차 — 고유 키 회사 범위화 "확장" 단계(새 복합 고유 인덱스 추가, 옛 키와 공존).
--   계획: docs/multi-tenant-ecocnm-blueprint.md §4 MT-3 · 분류: infra/aws/ops/tenant-table-registry.json
--   생성: node infra/aws/ops/tenant/build-mt3-sql.mjs (손으로 고치지 말고 등록부·생성기를 고친 뒤 다시 생성)
--
--   회사 범위(tenant_id, …) 79개 · 그룹 범위(group_id, …) 7개. 재무 설치 계약 표 등은 MT-F.
--
-- 동작 변화 없음: 지금은 모든 행이 한 회사라 옛 키가 유일하면 새 인덱스도 유일하다. 옛 키는 그대로 두므로 옛 코드
--   (고정 revision 배치·worker)의 ON CONFLICT 도 계속 맞는다. 이 파일을 적용한 뒤에 ON CONFLICT 를 바꾼 앱을 배포한다.
--   옛 키 삭제·PK 교체·복합 FK 는 MT-3 2차(수축, 고정 revision 배치를 새 이미지로 재고정한 뒤).
-- 멱등: IF NOT EXISTS. 문장마다 자동 커밋되며 잠금 대기 5초를 넘기면 멈춘다 — 그대로 다시 실행하면 이어서 적용된다.
-- 선행: 383(회사·그룹 열).

SET lock_timeout = '5s';

-- adt_attendance_raw: PK (e_idno, d_date)
CREATE UNIQUE INDEX IF NOT EXISTS adt_attendance_raw_tk_e_idno_d_date ON adt_attendance_raw (tenant_id, e_idno, d_date);
-- agreement_templates: 고유 (service_type, service_subtype, version)
CREATE UNIQUE INDEX IF NOT EXISTS agreement_templates_tk_service_type_service_subtype_version ON agreement_templates (tenant_id, service_type, service_subtype, version);
-- ai_settings: PK (setting_key)
CREATE UNIQUE INDEX IF NOT EXISTS ai_settings_tk_setting_key ON ai_settings (tenant_id, setting_key);
-- approval_form_actions: PK (action_id)
CREATE UNIQUE INDEX IF NOT EXISTS approval_form_actions_tk_action_id ON approval_form_actions (tenant_id, action_id);
-- approval_form_folders: PK (folder_id)
CREATE UNIQUE INDEX IF NOT EXISTS approval_form_folders_tk_folder_id ON approval_form_folders (tenant_id, folder_id);
-- approval_form_versions: PK (form_id, version)
CREATE UNIQUE INDEX IF NOT EXISTS approval_form_versions_tk_form_id_version ON approval_form_versions (tenant_id, form_id, version);
-- approval_forms: PK (form_id)
CREATE UNIQUE INDEX IF NOT EXISTS approval_forms_tk_form_id ON approval_forms (tenant_id, form_id);
-- approval_line_templates: PK (form_id)
CREATE UNIQUE INDEX IF NOT EXISTS approval_line_templates_tk_form_id ON approval_line_templates (tenant_id, form_id);
-- approval_notify_log: 고유 idx_approval_notify_dedup
CREATE UNIQUE INDEX IF NOT EXISTS approval_notify_log_tk_dedup_key ON approval_notify_log (tenant_id, dedup_key);
-- approval_notify_settings: PK (event)
CREATE UNIQUE INDEX IF NOT EXISTS approval_notify_settings_tk_event ON approval_notify_settings (tenant_id, event);
-- approval_org_folder_policies: PK (org_folder)
CREATE UNIQUE INDEX IF NOT EXISTS approval_org_folder_policies_tk_org_folder ON approval_org_folder_policies (tenant_id, org_folder);
-- attendance_daily: PK (adt_emp_no, work_date)
CREATE UNIQUE INDEX IF NOT EXISTS attendance_daily_tk_adt_emp_no_work_date ON attendance_daily (tenant_id, adt_emp_no, work_date);
-- attendance_emp_aliases: PK (adt_emp_no)
CREATE UNIQUE INDEX IF NOT EXISTS attendance_emp_aliases_tk_adt_emp_no ON attendance_emp_aliases (tenant_id, adt_emp_no);
-- attendance_ignored_emp: PK (adt_emp_no)
CREATE UNIQUE INDEX IF NOT EXISTS attendance_ignored_emp_tk_adt_emp_no ON attendance_ignored_emp (tenant_id, adt_emp_no);
-- attendance_weekly: PK (adt_emp_no, week_start)
CREATE UNIQUE INDEX IF NOT EXISTS attendance_weekly_tk_adt_emp_no_week_start ON attendance_weekly (tenant_id, adt_emp_no, week_start);
-- bank_accounts: 고유 (account_no)
CREATE UNIQUE INDEX IF NOT EXISTS bank_accounts_tk_account_no ON bank_accounts (tenant_id, account_no);
-- bank_remitter_links: PK (remitter_name_norm)
CREATE UNIQUE INDEX IF NOT EXISTS bank_remitter_links_tk_remitter_name_norm ON bank_remitter_links (tenant_id, remitter_name_norm);
-- bank_transactions: 고유 (dedup_key)
CREATE UNIQUE INDEX IF NOT EXISTS bank_transactions_tk_dedup_key ON bank_transactions (tenant_id, dedup_key);
-- bid_package_forms: 고유 idx_bid_package_forms_org
CREATE UNIQUE INDEX IF NOT EXISTS bid_package_forms_tk_org_name ON bid_package_forms (tenant_id, org_name);
-- bid_view_configs: PK (bid_type)
CREATE UNIQUE INDEX IF NOT EXISTS bid_view_configs_tk_bid_type ON bid_view_configs (tenant_id, bid_type);
-- bonus_period_settings: PK (period_year, period_half)
CREATE UNIQUE INDEX IF NOT EXISTS bonus_period_settings_tk_period_year_period_half ON bonus_period_settings (tenant_id, period_year, period_half);
-- card_merchant_links: PK (store_corp_num)
CREATE UNIQUE INDEX IF NOT EXISTS card_merchant_links_tk_store_corp_num ON card_merchant_links (tenant_id, store_corp_num);
-- card_store_rules: 고유 ux_card_store_rules_match
CREATE UNIQUE INDEX IF NOT EXISTS card_store_rules_tk_match_type_match_value ON card_store_rules (tenant_id, match_type, match_value);
-- catalog_content_versions: PK (content_key, version)
CREATE UNIQUE INDEX IF NOT EXISTS catalog_content_versions_tk_content_key_version ON catalog_content_versions (tenant_id, content_key, version);
-- catalog_contents: PK (content_key)
CREATE UNIQUE INDEX IF NOT EXISTS catalog_contents_tk_content_key ON catalog_contents (tenant_id, content_key);
-- catalog_external_figures: PK (figure_key)
CREATE UNIQUE INDEX IF NOT EXISTS catalog_external_figures_tk_figure_key ON catalog_external_figures (tenant_id, figure_key);
-- catalog_infographic_prefs: PK (slot_key)
CREATE UNIQUE INDEX IF NOT EXISTS catalog_infographic_prefs_tk_slot_key ON catalog_infographic_prefs (tenant_id, slot_key);
-- chat_rooms: 고유 (dm_key)
CREATE UNIQUE INDEX IF NOT EXISTS chat_rooms_tk_dm_key ON chat_rooms (tenant_id, dm_key);
-- company_annual_holidays: PK (month, day)
CREATE UNIQUE INDEX IF NOT EXISTS company_annual_holidays_tk_month_day ON company_annual_holidays (tenant_id, month, day);
-- company_holidays: PK (holiday_date)
CREATE UNIQUE INDEX IF NOT EXISTS company_holidays_tk_holiday_date ON company_holidays (tenant_id, holiday_date);
-- contact_import_companies: 고유 (normalized_name)
CREATE UNIQUE INDEX IF NOT EXISTS contact_import_companies_tk_normalized_name ON contact_import_companies (group_id, normalized_name);
-- contact_import_rows: 고유 (dedupe_key)
CREATE UNIQUE INDEX IF NOT EXISTS contact_import_rows_tk_dedupe_key ON contact_import_rows (group_id, dedupe_key);
-- contract_industry_options: PK (option_name)
CREATE UNIQUE INDEX IF NOT EXISTS contract_industry_options_tk_option_name ON contract_industry_options (tenant_id, option_name);
-- contract_service_subtypes: PK (subtype_id)
CREATE UNIQUE INDEX IF NOT EXISTS contract_service_subtypes_tk_subtype_id ON contract_service_subtypes (tenant_id, subtype_id);
-- contract_service_types: PK (type_id)
CREATE UNIQUE INDEX IF NOT EXISTS contract_service_types_tk_type_id ON contract_service_types (tenant_id, type_id);
-- contract_service_types: 고유 contract_service_types_label_uq
CREATE UNIQUE INDEX IF NOT EXISTS contract_service_types_tk_label ON contract_service_types (tenant_id, label);
-- doc_no_pool: PK (rule_key, year, seq)
CREATE UNIQUE INDEX IF NOT EXISTS doc_no_pool_tk_rule_key_year_seq ON doc_no_pool (tenant_id, rule_key, year, seq);
-- doc_no_sequences: PK (rule_key, year)
CREATE UNIQUE INDEX IF NOT EXISTS doc_no_sequences_tk_rule_key_year ON doc_no_sequences (tenant_id, rule_key, year);
-- employee_profiles: 고유 idx_emp_employee_no
CREATE UNIQUE INDEX IF NOT EXISTS employee_profiles_tk_employee_no ON employee_profiles (tenant_id, employee_no) WHERE employee_no IS NOT NULL;
-- employee_profiles: 고유 idx_emp_adt_emp_no
CREATE UNIQUE INDEX IF NOT EXISTS employee_profiles_tk_adt_emp_no ON employee_profiles (tenant_id, adt_emp_no) WHERE adt_emp_no IS NOT NULL;
-- expense_categories: PK (category_key)
CREATE UNIQUE INDEX IF NOT EXISTS expense_categories_tk_category_key ON expense_categories (tenant_id, category_key);
-- expense_settlement_items: 고유 (row_ref)
CREATE UNIQUE INDEX IF NOT EXISTS expense_settlement_items_tk_row_ref ON expense_settlement_items (tenant_id, row_ref);
-- facility_merge_exclusions: 고유 (match_type, facility_ids_key)
CREATE UNIQUE INDEX IF NOT EXISTS facility_merge_exclusions_tk_match_type_facility_ids_key ON facility_merge_exclusions (group_id, match_type, facility_ids_key);
-- facility_quality_profile_cache: PK (source, identifier)
CREATE UNIQUE INDEX IF NOT EXISTS facility_quality_profile_cache_tk_source_identifier ON facility_quality_profile_cache (group_id, source, identifier);
-- facility_quality_source_requests: PK (source, day)
CREATE UNIQUE INDEX IF NOT EXISTS facility_quality_source_requests_tk_source_day ON facility_quality_source_requests (group_id, source, day);
-- file_retention_policies: PK (size_tier)
CREATE UNIQUE INDEX IF NOT EXISTS file_retention_policies_tk_size_tier ON file_retention_policies (tenant_id, size_tier);
-- intel_briefing_runtime: PK (key)
CREATE UNIQUE INDEX IF NOT EXISTS intel_briefing_runtime_tk_key ON intel_briefing_runtime (tenant_id, key);
-- intel_facility_candidates: 고유 (candidate_key)
CREATE UNIQUE INDEX IF NOT EXISTS intel_facility_candidates_tk_candidate_key ON intel_facility_candidates (group_id, candidate_key);
-- intel_notification_outbox: 고유 (dedup_key)
CREATE UNIQUE INDEX IF NOT EXISTS intel_notification_outbox_tk_dedup_key ON intel_notification_outbox (tenant_id, dedup_key);
-- intel_operation_keys: PK (operation_scope, request_key)
CREATE UNIQUE INDEX IF NOT EXISTS intel_operation_keys_tk_operation_scope_request_key ON intel_operation_keys (tenant_id, operation_scope, request_key);
-- intel_projects: 고유 (ingestion_key)
CREATE UNIQUE INDEX IF NOT EXISTS intel_projects_tk_ingestion_key ON intel_projects (tenant_id, ingestion_key);
-- intel_settings: PK (setting_key)
CREATE UNIQUE INDEX IF NOT EXISTS intel_settings_tk_setting_key ON intel_settings (tenant_id, setting_key);
-- intel_signal_feedback: 고유 ux_intel_feedback_source_external
CREATE UNIQUE INDEX IF NOT EXISTS intel_signal_feedback_tk_source_external_id ON intel_signal_feedback (tenant_id, source, external_id);
-- intel_signals: 고유 ux_intel_signals_source_external
CREATE UNIQUE INDEX IF NOT EXISTS intel_signals_tk_source_external_id ON intel_signals (tenant_id, source, external_id);
-- journal_party_accounts: PK (match_norm)
CREATE UNIQUE INDEX IF NOT EXISTS journal_party_accounts_tk_match_norm ON journal_party_accounts (tenant_id, match_norm);
-- labor_contract_templates: 고유 (kind, version)
CREATE UNIQUE INDEX IF NOT EXISTS labor_contract_templates_tk_kind_version ON labor_contract_templates (tenant_id, kind, version);
-- leave_notice_templates: PK (round)
CREATE UNIQUE INDEX IF NOT EXISTS leave_notice_templates_tk_round ON leave_notice_templates (tenant_id, round);
-- leave_types: PK (key)
CREATE UNIQUE INDEX IF NOT EXISTS leave_types_tk_key ON leave_types (tenant_id, key);
-- longevity_reward_rules: PK (years)
CREATE UNIQUE INDEX IF NOT EXISTS longevity_reward_rules_tk_years ON longevity_reward_rules (tenant_id, years);
-- mail_send_log: 고유 (dedup_key)
CREATE UNIQUE INDEX IF NOT EXISTS mail_send_log_tk_dedup_key ON mail_send_log (tenant_id, dedup_key);
-- mail_settings: PK (key)
CREATE UNIQUE INDEX IF NOT EXISTS mail_settings_tk_key ON mail_settings (tenant_id, key);
-- metric_definitions: PK (metric_key)
CREATE UNIQUE INDEX IF NOT EXISTS metric_definitions_tk_metric_key ON metric_definitions (tenant_id, metric_key);
-- mobile_push_log: 고유 (dedup_key)
CREATE UNIQUE INDEX IF NOT EXISTS mobile_push_log_tk_dedup_key ON mobile_push_log (tenant_id, dedup_key);
-- mobile_push_tokens: 고유 (expo_token)
CREATE UNIQUE INDEX IF NOT EXISTS mobile_push_tokens_tk_expo_token ON mobile_push_tokens (tenant_id, expo_token);
-- official_letters: 고유 (letter_no)
CREATE UNIQUE INDEX IF NOT EXISTS official_letters_tk_letter_no ON official_letters (tenant_id, letter_no);
-- opening_balances: 고유 (fiscal_year, account_code)
CREATE UNIQUE INDEX IF NOT EXISTS opening_balances_tk_fiscal_year_account_code ON opening_balances (tenant_id, fiscal_year, account_code);
-- permission_templates: PK (template_id)
CREATE UNIQUE INDEX IF NOT EXISTS permission_templates_tk_template_id ON permission_templates (tenant_id, template_id);
-- permits: 고유 idx_permits_decision
CREATE UNIQUE INDEX IF NOT EXISTS permits_tk_decision_no ON permits (group_id, decision_no);
-- positions: 고유 (position_name)
CREATE UNIQUE INDEX IF NOT EXISTS positions_tk_position_name ON positions (tenant_id, position_name);
-- process_stage_templates: 고유 (service_type, stage_order)
CREATE UNIQUE INDEX IF NOT EXISTS process_stage_templates_tk_service_type_stage_order ON process_stage_templates (tenant_id, service_type, stage_order);
-- purchase_contract_documents: 고유 idx_purchase_contract_documents_key
CREATE UNIQUE INDEX IF NOT EXISTS purchase_contract_documents_tk_storage_key ON purchase_contract_documents (tenant_id, storage_key);
-- quotations: 고유 (quote_no)
CREATE UNIQUE INDEX IF NOT EXISTS quotations_tk_quote_no ON quotations (tenant_id, quote_no);
-- quote_rate_sets: 고유 (service_type, service_subtype, version)
CREATE UNIQUE INDEX IF NOT EXISTS quote_rate_sets_tk_service_type_service_subtype_version ON quote_rate_sets (tenant_id, service_type, service_subtype, version);
-- quote_rate_sets: 고유 uq_quote_rate_sets_scope
CREATE UNIQUE INDEX IF NOT EXISTS quote_rate_sets_tk_75a3f883 ON quote_rate_sets (tenant_id, service_type, service_subtype, version, (coalesce(facility_id, '')));
-- quote_situation_codes: PK (code)
CREATE UNIQUE INDEX IF NOT EXISTS quote_situation_codes_tk_code ON quote_situation_codes (tenant_id, code);
-- regulatory_filing_settings: PK (setting_key)
CREATE UNIQUE INDEX IF NOT EXISTS regulatory_filing_settings_tk_setting_key ON regulatory_filing_settings (tenant_id, setting_key);
-- regulatory_filings: 고유 (dedup_key)
CREATE UNIQUE INDEX IF NOT EXISTS regulatory_filings_tk_dedup_key ON regulatory_filings (tenant_id, dedup_key);
-- rule_documents: 고유 idx_rule_documents_internal_regno
CREATE UNIQUE INDEX IF NOT EXISTS rule_documents_tk_reg_no ON rule_documents (tenant_id, reg_no) WHERE kind = 'internal' AND reg_no IS NOT NULL;
-- semantic_concepts: PK (key)
CREATE UNIQUE INDEX IF NOT EXISTS semantic_concepts_tk_key ON semantic_concepts (tenant_id, key);
-- tax_invoice_issuer_emails: PK (email)
CREATE UNIQUE INDEX IF NOT EXISTS tax_invoice_issuer_emails_tk_email ON tax_invoice_issuer_emails (tenant_id, email);
-- todo_milestone_kinds: PK (type_key, kind_key)
CREATE UNIQUE INDEX IF NOT EXISTS todo_milestone_kinds_tk_type_key_kind_key ON todo_milestone_kinds (tenant_id, type_key, kind_key);
-- todo_work_types: PK (type_key)
CREATE UNIQUE INDEX IF NOT EXISTS todo_work_types_tk_type_key ON todo_work_types (tenant_id, type_key);
-- trip_lodging_allowance_rules: PK (rank_from)
CREATE UNIQUE INDEX IF NOT EXISTS trip_lodging_allowance_rules_tk_rank_from ON trip_lodging_allowance_rules (tenant_id, rank_from);
-- users: 고유 (email)
CREATE UNIQUE INDEX IF NOT EXISTS users_tk_email ON users (tenant_id, email);
-- users: 고유 idx_users_login_id
CREATE UNIQUE INDEX IF NOT EXISTS users_tk_login_id ON users (tenant_id, login_id) WHERE login_id IS NOT NULL;
-- yearend_rule_policies: PK (target_year)
CREATE UNIQUE INDEX IF NOT EXISTS yearend_rule_policies_tk_target_year ON yearend_rule_policies (tenant_id, target_year);

RESET lock_timeout;

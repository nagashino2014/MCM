-- 383: 멀티 테넌트 기반(MT-1) — 회사(테넌트)·그룹 표 신설, 업무 표에 회사 구분 열 추가.
--   계획: docs/multi-tenant-ecocnm-blueprint.md §4 MT-1 · 분류: infra/aws/ops/tenant-table-registry.json
--   생성: node infra/aws/ops/tenant/build-mt1-sql.mjs (손으로 고치지 말고 등록부·생성기를 고친 뒤 다시 생성)
--
--   회사 소유(T) 318개 → tenant_id text NOT NULL DEFAULT 'kesi'
--   그룹 공유(P) 43개 → group_id DEFAULT 'kesi-group' · created_tenant_id · updated_tenant_id DEFAULT 'kesi'
--   주소 원장(S) 2개 → tenant_id DEFAULT 'kesi'(RLS 없음, 주소로 회사를 판정)
--   제외 85개: 재무 설치 계약이 구조를 고정한 표와 적용 스크립트의 회계 보호 접두어 표 → MT-F(계약 개정과 함께).
--   공용 참조(G)·나머지 플랫폼 표(S)는 열 없음.
--
-- 동작 변화 없음: 상수 기본값이라 기존 행은 KESI 로 채워지고(표 재작성 없음), 열을 모르는 기존 코드·고정 revision 배치의
--   INSERT 에도 기본값이 들어간다. RLS·고유 키 범위화·인덱스·FK 는 MT-3·MT-4 에서 한다. FK 는 일부러 달지 않는다.
-- 멱등: IF NOT EXISTS · ON CONFLICT DO NOTHING. 문장마다 자동 커밋되며 잠금 대기 5초를 넘기면 멈춘다 — 그대로 다시 실행하면 이어서 적용된다.
-- 선행 없음. GRANT 없음(265 기본 권한이 새 표에 앱 권한을 준다).

SET lock_timeout = '5s';

-- ── 1) 회사 그룹·회사 ──
CREATE TABLE IF NOT EXISTS tenant_groups (
  group_id   text PRIMARY KEY,
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tenants (
  tenant_id     text PRIMARY KEY CHECK (tenant_id ~ '^[a-z][a-z0-9-]{1,31}$'),
  group_id      text NOT NULL REFERENCES tenant_groups (group_id),
  display_name  text NOT NULL,
  legal_name    text NOT NULL,
  biz_reg_no    text,
  status        text NOT NULL DEFAULT 'provisioning' CHECK (status IN ('provisioning', 'active', 'suspended')),
  login_visible boolean NOT NULL DEFAULT false,
  sort_order    integer NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

INSERT INTO tenant_groups (group_id, name) VALUES ('kesi-group', 'KESI 그룹') ON CONFLICT (group_id) DO NOTHING;

-- KESI 는 지금 그대로(활성·로그인 목록 표시). 에코씨앤엠은 개설 전(MT-5 에서 active·목록 표시로 바꾼다).
INSERT INTO tenants (tenant_id, group_id, display_name, legal_name, biz_reg_no, status, login_visible, sort_order)
VALUES
  ('kesi',   'kesi-group', '한국환경안전연구원', '(주)한국환경안전연구원', NULL,         'active',       true,  10),
  ('ecocnm', 'kesi-group', '에코씨앤엠',         '(주)에코씨앤엠',         '1678602886', 'provisioning', false, 20)
ON CONFLICT (tenant_id) DO NOTHING;

-- ── 2) 회사 소유(T) 318개 ──
ALTER TABLE IF EXISTS absence_statement_requests ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS access_log ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS adt_attendance_raw ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS adt_event_raw ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS agreement_clause_library ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS agreement_templates ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS ai_budget_alerts ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS ai_budgets ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS ai_settings ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS ai_usage_log ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS alerts ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS annual_leave_ledger ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS approval_absences ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS approval_action_runs ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS approval_cancel_requests ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS approval_contact_requests ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS approval_delegates ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS approval_doc_edits ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS approval_docs ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS approval_final_rules ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS approval_form_actions ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS approval_form_folders ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS approval_form_policies ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS approval_form_versions ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS approval_forms ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS approval_line_presets ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS approval_line_role_users ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS approval_line_templates ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS approval_line_user_rules ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS approval_line_watchers ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS approval_notify_log ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS approval_notify_settings ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS approval_org_folder_policies ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS approval_steps ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS approval_watchers ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS asset_reservations ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS attachment_ext_user_policy ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS attachment_ext_user_rules ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS attachments ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS attendance_daily ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS attendance_emp_aliases ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS attendance_ignored_emp ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS attendance_settings ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS attendance_weekly ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS attendance_work_schedules ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS bank_accounts ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS bank_remitter_links ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS bank_transactions ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS bank_transactions_dup_backup_189 ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS bid_categories ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS bid_match_notices ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS bid_notify_dispatch_log ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS bid_package_forms ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS bid_packages ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS bid_view_configs ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS board_attachments ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS board_post_reads ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS board_posts ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS bonus_contract_costs ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS bonus_manual_allocations ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS bonus_period_settings ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS bonus_statement_lines ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS bonus_statement_sends ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS bonus_statements ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS budget_lines ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS calendar_entries ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS calendar_meeting_rules ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS calendar_prefs ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS card_audit_requests ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS card_merchant_links ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS card_slip_runs ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS card_store_rules ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS card_transactions_dup_backup_189 ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS catalog_advisors ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS catalog_assets ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS catalog_business_areas ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS catalog_clients ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS catalog_content_versions ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS catalog_contents ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS catalog_documents ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS catalog_edition_distributions ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS catalog_editions ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS catalog_external_figures ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS catalog_extra_people ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS catalog_font_sets ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS catalog_fonts ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS catalog_illustrations ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS catalog_infographic_prefs ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS catalog_manual_projects ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS catalog_pages ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS catalog_pending_changes ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS catalog_people_meta ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS catalog_refresh_state ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS catalog_versions ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS certificate_issues ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS chat_attachments ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS chat_messages ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS chat_room_members ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS chat_rooms ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS company_annual_holidays ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS company_credentials ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS company_history ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS company_holidays ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS company_profile ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS contract_agency_reports ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS contract_agreements ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS contract_amendments ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS contract_catalog_meta ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS contract_change_events ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS contract_date_repairs ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS contract_delete_logs ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS contract_deliverables ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS contract_documents ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS contract_duplicate_candidates ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS contract_facilities ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS contract_import_batches ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS contract_import_staging ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS contract_industry_options ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS contract_invoices ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS contract_outsourcing ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS contract_payment_milestones ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS contract_process_stages ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS contract_progress_log ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS contract_rate_cards ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS contract_service_subtypes ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS contract_service_types ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS contract_type_view_grants ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS contracts ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS deliverable_templates ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS department_positions ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS departments ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS doc_no_pool ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS doc_no_sequences ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS documents ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS download_events ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS emergency_contact_entries ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS employee_careers ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS employee_certifications ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS employee_dept_posts ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS employee_documents ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS employee_educations ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS employee_housing_supports ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS employee_hr_events ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS employee_profiles ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS expense_card_tags ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS expense_categories ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS expense_settlement_items ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS expense_settlements ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_service_categories ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS file_retention_policies ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS file_retention_runs ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS fixed_assets ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS home_layouts ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS income_payment_ledger ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS intel_action_suggestions ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS intel_briefing_audit ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS intel_briefing_profiles ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS intel_briefing_recipients ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS intel_briefing_runs ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS intel_briefing_runtime ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS intel_briefing_share_deliveries ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS intel_briefing_share_requests ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS intel_briefing_signal_checks ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS intel_briefing_snapshots ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS intel_manual_priorities ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS intel_notification_attempts ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS intel_notification_outbox ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS intel_operation_keys ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS intel_priority_assessments ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS intel_profile_seen_revisions ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS intel_project_events ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS intel_project_signals ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS intel_projects ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS intel_rag_briefing_shares ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS intel_rag_briefings ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS intel_service_assessments ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS intel_settings ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS intel_signal_feedback ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS intel_signals ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS journal_party_accounts ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS labor_contract_rounds ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS labor_contract_templates ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS labor_contracts ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS leave_notice_templates ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS leave_notices ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS leave_settings ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS leave_types ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS ledger_import_batches ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS ledger_import_lines ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS letter_reviews ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS login_attempts ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS longevity_reward_rules ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS mail_app_passwords ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS mail_attachments ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS mail_bounces ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS mail_contacts ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS mail_drafts ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS mail_folders ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS mail_import_jobs ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS mail_large_attachments ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS mail_message_state ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS mail_messages ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS mail_read_receipts ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS mail_send_log ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS mail_sender_rule_marks ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS mail_sender_rules ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS mail_settings ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS mail_signatures ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS mail_spam_senders ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS mailboxes ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS meal_out_alert_settings ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS metric_definitions ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS mobile_notify_prefs ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS mobile_notify_quiet_hours ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS mobile_push_log ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS mobile_push_tokens ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS official_letters ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS opening_balances ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS overtime_match_overrides ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS overtime_meal_warnings ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS parsed_fields ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS password_reset_tokens ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS permission_template_grants ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS permission_templates ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS personal_documents ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS personal_receipts ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS position_default_templates ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS positions ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS process_stage_preset_items ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS process_stage_presets ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS process_stage_templates ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS product_outputs ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS proposal_documents ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS proposal_editions ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS purchase_contract_documents ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS purchase_contract_milestones ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS purchase_contract_monthly_amounts ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS purchase_contract_rate_cards ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS purchase_contracts ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS quotation_sites ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS quotations ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS quote_rate_bands ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS quote_rate_factors ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS quote_rate_industry_coefs ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS quote_rate_item_factors ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS quote_rate_items ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS quote_rate_sets ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS quote_situation_codes ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS receivable_action_documents ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS receivable_actions ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS recon_match_lines ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS recon_matches ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS recruit_applicant_counts ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS recruit_interviews ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS recruit_posting_versions ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS recruit_postings ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS recruit_templates ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS regulatory_filing_settings ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS regulatory_filings ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS rental_deposits ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS reservable_assets ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS rule_amendment_changes ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS rule_amendments ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS rule_consents ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS rule_documents ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS rule_reads ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS rule_versions ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS semantic_concepts ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS service_evaluations ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS service_participants ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS service_participation_changes ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS service_participation_spans ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS severance_settlements ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS shop_receipts ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS special_leave_ledger ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS survey_answers ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS survey_notices ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS survey_questions ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS survey_responses ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS surveys ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS tax_invoice_invoicee_extras ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS tax_invoice_issuer_emails ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS todo_activity ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS todo_board_members ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS todo_board_progress_snapshots ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS todo_board_rules ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS todo_boards ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS todo_columns ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS todo_comments ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS todo_item_deps ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS todo_item_shares ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS todo_items ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS todo_milestone_kinds ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS todo_notifications ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS todo_rule_runs ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS todo_templates ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS todo_user_prefs ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS todo_work_types ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS trash_items ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS trip_lodging_allowance_rules ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS user_permission_assignments ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS user_storage_quotas ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS users ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS vehicle_trip_logs ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS work_plan_directives ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS work_plan_issue_attachments ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS work_plan_issues ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS work_plan_items ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS work_plan_report_stages ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS work_plan_reports ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS work_plan_templates ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS work_task_categories ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS work_task_participants ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS work_task_process_stages ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS work_tasks ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS yearend_employee_uploads ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS yearend_rule_policies ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS yearend_settlements ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';

-- ── 3) 그룹 공유(P) 43개 ──
ALTER TABLE IF EXISTS contact_import_batches ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS contact_import_companies ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS contact_import_rows ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS contact_quick_registrations ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facilities ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_aliases ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_annual_reports ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_business_certificates ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_contact_departments ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_contact_logs ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_contact_main_numbers ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_contact_people ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_enrichment_candidates ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_facility_documents ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_facility_info ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_group_companies ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_group_divisions ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_group_memberships ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_groups ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_history_events ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_industry_fixes ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_ksic11_conversions ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_manual_products ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_master_field_state ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_merge_aliases ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_merge_exclusions ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_operating_entities ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_order_info ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_permit_successions ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_quality_items ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_quality_profile_cache ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_quality_runs ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS facility_quality_source_requests ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS intel_business_links ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS intel_facility_candidates ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS permits ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS sales_activities ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS sales_activity_assignees ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS sales_activity_attachments ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS sales_activity_contacts ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS sales_assignees ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS sales_project_members ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS sales_projects ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',
  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',
  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';

-- ── 4) 메일 주소 원장(S) 2개 — 두 회사가 같은 도메인을 쓰므로 주소마다 회사를 적는다 ──
ALTER TABLE IF EXISTS mail_aliases ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';
ALTER TABLE IF EXISTS mailbox_addresses ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';

RESET lock_timeout;

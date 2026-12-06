-- 394: 멀티 테넌트 MT-5 2차 — 단일 행 설정 표 회사 범위화 "수축" 단계(옛 PK·옛 알림 인덱스 교체).
--   계획: docs/multi-tenant-ecocnm-blueprint.md §4 MT-5 · 선행: 393(새 복합 고유 인덱스)
--
-- 393 이 만든 (tenant_id, …) 고유 인덱스를 PK 로 올리고 옛 단일 열 PK 를 지운다. 회사가 빠진 옛 고유 인덱스 4개도 지운다
--   (393 의 회사 범위 인덱스가 대신한다 — 지우지 않으면 새 회사에 권한 템플릿 부여를 복사할 때 기존 회사 행과 충돌한다). 이후 회사마다 자기 'default' 행을 가진다
--   (에코씨앤엠 개설 스크립트 infra/aws/ops/tenant/provision-tenant.mjs 가 이 파일을 확인한 뒤 회사 프로필·설정 행을 넣는다).
-- ⚠ 순서: 393 적용 → ON CONFLICT (tenant_id, …) 로 바꾼 next 배포 → 이 파일. 옛 next 는 ON CONFLICT (id) 가 맞는 고유 키를
--   잃어 설정 저장(회사 프로필·휴가 기준·근태 기준·외출 알림·AI 예산)이 실패한다. 고정 revision 배치(ADT·intel)는
--   이 표들에 ON CONFLICT 대상을 쓰지 않는다(근태 기준은 읽기만, AI 알림은 대상 없는 DO NOTHING).
-- 멱등: 이미 회사 열이 PK 에 있으면 건너뛴다. 잠금 대기 5초를 넘기면 멈춘다 — 다시 실행하면 이어서 적용된다.

SET lock_timeout = '5s';

DO $pre$
BEGIN
  IF to_regclass('company_profile_tk_profile_id') IS NULL OR to_regclass('leave_settings_tk_id') IS NULL
     OR to_regclass('attendance_settings_tk_id') IS NULL OR to_regclass('meal_out_alert_settings_tk_id') IS NULL
     OR to_regclass('ai_budgets_tk_budget_id') IS NULL OR to_regclass('ai_budget_alerts_tk_dedup') IS NULL
     OR to_regclass('permission_template_grants_tk_unique') IS NULL OR to_regclass('contract_service_subtypes_tk_type_label') IS NULL
     OR to_regclass('approval_final_rules_tk_unique') IS NULL THEN
    RAISE EXCEPTION '394: 393(회사 범위 고유 인덱스) 먼저 적용';
  END IF;
END
$pre$;

-- company_profile: PK company_profile_pkey → (tenant_id, profile_id) — 393 인덱스 company_profile_tk_profile_id 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'company_profile'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE company_profile DROP CONSTRAINT company_profile_pkey, ADD CONSTRAINT company_profile_tk_profile_id PRIMARY KEY USING INDEX company_profile_tk_profile_id;
  END IF;
END $$;
-- leave_settings: PK leave_settings_pkey → (tenant_id, id)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'leave_settings'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE leave_settings DROP CONSTRAINT leave_settings_pkey, ADD CONSTRAINT leave_settings_tk_id PRIMARY KEY USING INDEX leave_settings_tk_id;
  END IF;
END $$;
-- attendance_settings: PK attendance_settings_pkey → (tenant_id, id)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'attendance_settings'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE attendance_settings DROP CONSTRAINT attendance_settings_pkey, ADD CONSTRAINT attendance_settings_tk_id PRIMARY KEY USING INDEX attendance_settings_tk_id;
  END IF;
END $$;
-- meal_out_alert_settings: PK meal_out_alert_settings_pkey → (tenant_id, id)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'meal_out_alert_settings'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE meal_out_alert_settings DROP CONSTRAINT meal_out_alert_settings_pkey, ADD CONSTRAINT meal_out_alert_settings_tk_id PRIMARY KEY USING INDEX meal_out_alert_settings_tk_id;
  END IF;
END $$;
-- ai_budgets: PK ai_budgets_pkey → (tenant_id, budget_id)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'ai_budgets'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE ai_budgets DROP CONSTRAINT ai_budgets_pkey, ADD CONSTRAINT ai_budgets_tk_budget_id PRIMARY KEY USING INDEX ai_budgets_tk_budget_id;
  END IF;
END $$;
-- 회사가 빠진 옛 고유 인덱스 — 393 의 회사 범위 인덱스가 대신한다. 앱 코드는 이 인덱스를 ON CONFLICT 대상으로 쓰지 않는다
--   (AI 알림·전결 규칙은 대상 없는 DO NOTHING, 권한 부여·세분류는 일반 INSERT — 세분류 이름 중복은 코드가 먼저 확인).
DROP INDEX IF EXISTS ux_ai_budget_alerts_dedup;
DROP INDEX IF EXISTS idx_permission_template_grants_unique;
DROP INDEX IF EXISTS contract_service_subtypes_type_label_uq;
DROP INDEX IF EXISTS uq_approval_final_rules;

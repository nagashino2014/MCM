-- 387: 멀티 테넌트 MT-3 2차 — 고유 키 "수축"(배치·worker 가 쓰는 표).
--   계획: docs/multi-tenant-ecocnm-blueprint.md §4 MT-3 · 분류: infra/aws/ops/tenant-table-registry.json
--   생성: node infra/aws/ops/tenant/build-mt3b-sql.mjs (이름은 스테이징 카탈로그 스냅숏 mt3-staging-catalog.json 에서)
--
--   PK 교체 10개 · 옛 고유 키 삭제 3개 · 복합 FK 0개.
--
-- ⚠ 선행(필수): ADT·intel 두 스케줄을 MT-3 1차 이후 revision 으로 재고정(보호 태그 포함)하고 시설 품질 worker 를 재배포한 뒤.
--   고정 revision 754 의 배치와 옛 worker 는 이 표들에 옛 키로 ON CONFLICT 한다 — 먼저 적용하면 배치가 실패한다.
-- 동작 변화: 같은 키를 회사마다 따로 가질 수 있게 된다. 지금은 모든 행이 한 회사라 데이터는 그대로다.
-- 멱등: PK·FK 는 DO 블록 조건으로, 삭제는 IF EXISTS. 잠금 대기 5초를 넘기면 멈춘다 — 그대로 다시 실행하면 이어서 적용된다.
-- 되돌리기: 옛 단일 키를 다시 만들면 된다(데이터가 한 회사인 동안). 다른 회사 행이 생긴 뒤에는 되돌릴 수 없다.

SET lock_timeout = '5s';

-- ── 2) 나머지 PK 교체 10개 ──
-- adt_attendance_raw: PK adt_attendance_raw_pkey → (tenant_id, …) — 385 인덱스 adt_attendance_raw_tk_e_idno_d_date 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'adt_attendance_raw'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE adt_attendance_raw DROP CONSTRAINT adt_attendance_raw_pkey, ADD CONSTRAINT adt_attendance_raw_tk_e_idno_d_date PRIMARY KEY USING INDEX adt_attendance_raw_tk_e_idno_d_date;
  END IF;
END $$;
-- ai_settings: PK ai_settings_pkey → (tenant_id, …) — 385 인덱스 ai_settings_tk_setting_key 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'ai_settings'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE ai_settings DROP CONSTRAINT ai_settings_pkey, ADD CONSTRAINT ai_settings_tk_setting_key PRIMARY KEY USING INDEX ai_settings_tk_setting_key;
  END IF;
END $$;
-- attendance_daily: PK attendance_daily_pkey → (tenant_id, …) — 385 인덱스 attendance_daily_tk_adt_emp_no_work_date 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'attendance_daily'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE attendance_daily DROP CONSTRAINT attendance_daily_pkey, ADD CONSTRAINT attendance_daily_tk_adt_emp_no_work_date PRIMARY KEY USING INDEX attendance_daily_tk_adt_emp_no_work_date;
  END IF;
END $$;
-- attendance_ignored_emp: PK attendance_ignored_emp_pkey → (tenant_id, …) — 385 인덱스 attendance_ignored_emp_tk_adt_emp_no 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'attendance_ignored_emp'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE attendance_ignored_emp DROP CONSTRAINT attendance_ignored_emp_pkey, ADD CONSTRAINT attendance_ignored_emp_tk_adt_emp_no PRIMARY KEY USING INDEX attendance_ignored_emp_tk_adt_emp_no;
  END IF;
END $$;
-- attendance_weekly: PK attendance_weekly_pkey → (tenant_id, …) — 385 인덱스 attendance_weekly_tk_adt_emp_no_week_start 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'attendance_weekly'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE attendance_weekly DROP CONSTRAINT attendance_weekly_pkey, ADD CONSTRAINT attendance_weekly_tk_adt_emp_no_week_start PRIMARY KEY USING INDEX attendance_weekly_tk_adt_emp_no_week_start;
  END IF;
END $$;
-- company_annual_holidays: PK company_annual_holidays_pkey → (tenant_id, …) — 385 인덱스 company_annual_holidays_tk_month_day 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'company_annual_holidays'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE company_annual_holidays DROP CONSTRAINT company_annual_holidays_pkey, ADD CONSTRAINT company_annual_holidays_tk_month_day PRIMARY KEY USING INDEX company_annual_holidays_tk_month_day;
  END IF;
END $$;
-- company_holidays: PK company_holidays_pkey → (tenant_id, …) — 385 인덱스 company_holidays_tk_holiday_date 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'company_holidays'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE company_holidays DROP CONSTRAINT company_holidays_pkey, ADD CONSTRAINT company_holidays_tk_holiday_date PRIMARY KEY USING INDEX company_holidays_tk_holiday_date;
  END IF;
END $$;
-- facility_quality_profile_cache: PK facility_quality_profile_cache_pkey → (group_id, …) — 385 인덱스 facility_quality_profile_cache_tk_source_identifier 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'facility_quality_profile_cache'::regclass AND i.indisprimary AND a.attname = 'group_id') THEN
    ALTER TABLE facility_quality_profile_cache DROP CONSTRAINT facility_quality_profile_cache_pkey, ADD CONSTRAINT facility_quality_profile_cache_tk_source_identifier PRIMARY KEY USING INDEX facility_quality_profile_cache_tk_source_identifier;
  END IF;
END $$;
-- facility_quality_source_requests: PK facility_quality_source_requests_pkey → (group_id, …) — 385 인덱스 facility_quality_source_requests_tk_source_day 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'facility_quality_source_requests'::regclass AND i.indisprimary AND a.attname = 'group_id') THEN
    ALTER TABLE facility_quality_source_requests DROP CONSTRAINT facility_quality_source_requests_pkey, ADD CONSTRAINT facility_quality_source_requests_tk_source_day PRIMARY KEY USING INDEX facility_quality_source_requests_tk_source_day;
  END IF;
END $$;
-- intel_settings: PK intel_settings_pkey → (tenant_id, …) — 385 인덱스 intel_settings_tk_setting_key 를 PK 로
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'intel_settings'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    ALTER TABLE intel_settings DROP CONSTRAINT intel_settings_pkey, ADD CONSTRAINT intel_settings_tk_setting_key PRIMARY KEY USING INDEX intel_settings_tk_setting_key;
  END IF;
END $$;

-- ── 3) 범위화한 고유 키의 옛 단일 키 삭제 3개 ──
-- intel_signal_feedback: (source, external_id)
DROP INDEX IF EXISTS ux_intel_feedback_source_external;
-- intel_signals: (source, external_id)
DROP INDEX IF EXISTS ux_intel_signals_source_external;
-- mobile_push_log: (dedup_key)
ALTER TABLE mobile_push_log DROP CONSTRAINT IF EXISTS mobile_push_log_dedup_key_key;

RESET lock_timeout;

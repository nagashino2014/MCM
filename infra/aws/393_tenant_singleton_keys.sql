-- 393: 멀티 테넌트 MT-5 2차 — 단일 행 설정 표 회사 범위화 "확장" 단계(새 복합 고유 인덱스 추가, 옛 키와 공존).
--   계획: docs/multi-tenant-ecocnm-blueprint.md §4 MT-5 · 분류: infra/aws/ops/tenant-table-registry.json(CODE_FIXED_ID_TABLES)
--
-- MT-3(385·386) 누락 보완: 아래 5개 표는 키 열 이름이 *_id 라 대리 키로 판정됐지만, 코드는 상수 한 행
--   ('default'·'budget-org')으로 쓴다. 키에 회사가 없으면 새 회사(에코씨앤엠)는 자기 행을 만들 수 없고,
--   엄격 RLS(392) 아래에서 옛 ON CONFLICT (id) 는 보이지 않는 다른 회사 행과 충돌해 저장이 실패한다.
--     company_profile(profile_id) · leave_settings(id) · attendance_settings(id) · meal_out_alert_settings(id) · ai_budgets(budget_id)
--   같은 이유로 회사가 빠진 고유 인덱스 4개에도 회사를 앞에 붙인 인덱스를 더한다(옛 인덱스는 394에서 삭제):
--     AI 예산 알림 중복 방지(218, budget_id='budget-org') · 권한 템플릿 부여(template_id = 코드 고정 tpl-* — 새 회사에 템플릿을
--     복사하면 기존 회사 행과 충돌) · 계약 세분류 이름(type_id 는 회사별 분류 ID) · 전결 규칙(부서장 규칙은 user_id 가 NULL).
--   이 4개는 앱 코드에 ON CONFLICT 대상으로 쓰이지 않는다(대상 없는 DO NOTHING 또는 일반 INSERT).
--
-- 동작 변화 없음: 지금은 모든 행이 한 회사라 옛 키가 유일하면 새 인덱스도 유일하다. 옛 키는 그대로 두므로 옛 코드
--   (고정 revision 배치 포함)의 ON CONFLICT 도 계속 맞는다. 이 파일을 적용한 뒤 ON CONFLICT 를 바꾼 앱을 배포하고,
--   그다음 394(수축: 옛 PK·옛 고유 인덱스 교체)를 적용한다.
-- 멱등: IF NOT EXISTS. 문장마다 자동 커밋되며 잠금 대기 5초를 넘기면 멈춘다 — 그대로 다시 실행하면 이어서 적용된다.
-- 선행: 383(회사 열)·385·386.

SET lock_timeout = '5s';

-- company_profile: PK (profile_id)
CREATE UNIQUE INDEX IF NOT EXISTS company_profile_tk_profile_id ON company_profile (tenant_id, profile_id);
-- leave_settings: PK (id)
CREATE UNIQUE INDEX IF NOT EXISTS leave_settings_tk_id ON leave_settings (tenant_id, id);
-- attendance_settings: PK (id)
CREATE UNIQUE INDEX IF NOT EXISTS attendance_settings_tk_id ON attendance_settings (tenant_id, id);
-- meal_out_alert_settings: PK (id)
CREATE UNIQUE INDEX IF NOT EXISTS meal_out_alert_settings_tk_id ON meal_out_alert_settings (tenant_id, id);
-- ai_budgets: PK (budget_id)
CREATE UNIQUE INDEX IF NOT EXISTS ai_budgets_tk_budget_id ON ai_budgets (tenant_id, budget_id);
-- ai_budget_alerts: 고유 ux_ai_budget_alerts_dedup (budget_id, ym, kind, pct, COALESCE(day, ''))
CREATE UNIQUE INDEX IF NOT EXISTS ai_budget_alerts_tk_dedup ON ai_budget_alerts (tenant_id, budget_id, ym, kind, pct, COALESCE(day, ''));
-- permission_template_grants: 고유 idx_permission_template_grants_unique (template_id, permission_key, scope_kind, COALESCE(scope_dept_id, '__null__'))
CREATE UNIQUE INDEX IF NOT EXISTS permission_template_grants_tk_unique ON permission_template_grants (tenant_id, template_id, permission_key, scope_kind, COALESCE(scope_dept_id, '__null__'));
-- contract_service_subtypes: 고유 contract_service_subtypes_type_label_uq (type_id, label)
CREATE UNIQUE INDEX IF NOT EXISTS contract_service_subtypes_tk_type_label ON contract_service_subtypes (tenant_id, type_id, label);
-- approval_final_rules: 고유 uq_approval_final_rules (form_id, COALESCE(user_id, ''), dept_head)
CREATE UNIQUE INDEX IF NOT EXISTS approval_final_rules_tk_unique ON approval_final_rules (tenant_id, form_id, COALESCE(user_id, ''), dept_head);

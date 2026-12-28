-- 401: 고정 결재선 — 휴가 종류별 예외 결재선.
--
-- 배경(2026-12-28 사용자 요청):
--   휴가신청서는 종류와 관계없이 부서장 결재로 끝난다(335). 출산휴가는 총괄본부장(임원)·대표이사까지 올라가야 하고,
--   다른 종류도 필요하면 관리자가 [고정 결재선] 화면에서 따로 정할 수 있어야 한다.
--   → 템플릿에 leave_type_lines(휴가 종류별 결재 단계)를 둔다. 여기에 없는 종류는 지금 결재선(steps)을 그대로 쓴다.
--
-- leave_type_lines: [{ "leaveTypes": ["childbirth_self"], "steps": [{ "role": "dept_head" }, ...] }]
--   leaveTypes = leave_types.key, steps = approval_line_templates.steps 와 같은 모양(사람이 아니라 역할).
--   NULL = 아직 정한 적 없음, '[]' = 관리자가 예외를 모두 지움(재실행해도 다시 넣지 않는다).
--
-- 시드: 출산(여성 본인) = 부서장 → 임원 → 대표이사. 출산(배우자)은 넣지 않는다(관리 화면에서 추가할 수 있다).
-- 회사 단위로만 넣는다 — 마이그레이션은 표 소유자로 접속해 RLS 를 우회하므로 tenant_id 조건을 직접 건다.
--   staging-apply-migrations.ps1 기본 -TenantId kesi. 다른 회사는 이 파일을 다시 실행하지 않는 한 바뀌지 않는다.
-- 이미 상신된 문서(approval_steps)는 건드리지 않는다. 휴가신청서 양식 fields 도 건드리지 않는다.
-- 앱과의 순서: 이 열이 없어도 새 앱은 종전대로 동작하고, 옛 앱은 이 열을 읽지 않는다(어느 쪽을 먼저 반영해도 안전).
-- ADT·intel 배치가 쓰는 표는 건드리지 않는다. 멱등.

ALTER TABLE approval_line_templates ADD COLUMN IF NOT EXISTS leave_type_lines jsonb;

UPDATE approval_line_templates t
   SET leave_type_lines = '[{"leaveTypes":["childbirth_self"],"steps":[{"role":"dept_head"},{"role":"exec"},{"role":"ceo"}]}]'::jsonb,
       updated_by = 'migration-401',
       updated_at = now()::text
 WHERE t.form_id = 'frm-leave-request'
   AND t.tenant_id = (SELECT app_tenant_id())
   AND t.leave_type_lines IS NULL
   AND EXISTS (
     SELECT 1 FROM leave_types lt
      WHERE lt.key = 'childbirth_self'
        AND lt.tenant_id = (SELECT app_tenant_id())
   );

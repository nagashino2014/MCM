-- 399: 전자결재 '단축근무신청' 양식(frm-reduced-hours) 신설 (2026-12-15 사용자 요청)
-- 배경: 다우오피스(2026-08-31 해지)에만 있던 양식. 옛 양식은 사유 칸 하나에 법 조항·임신 확인일·기존/단축 후
--   근무시간을 모두 자유 서술로 받았다. 새 양식은 법정 사유를 고르면 그 사유에 필요한 칸만 보이고(showWhen),
--   상세 내용은 본문 편집란에 적는다. 사유별 법정 요건 검사는 lib/approval/reduced-hours.ts(기안 화면 칩·상신 사전검토).
-- 근거 조문(2026-12-15 국가법령정보센터 현행 조문 확인):
--   임신기     근로기준법 제74조 제7항·제8항(시행 2026-12-10 법률 제21784호), 시행령 제43조의2(신청 3일 전),
--              시행규칙 제12조의3·별표 3(유산·조산 위험 질환 → 임신 전 기간)
--   육아기     남녀고용평등과 일·가정 양립 지원에 관한 법률 제19조의2~제19조의4(시행 2026-11-27 법률 제21700호),
--              시행령 제15조(신청 30일 전)
--   가족돌봄 등 같은 법 제22조의3·제22조의4, 시행령 제16조의7(신청 30일 전)
-- ⚠ rh_reason·family_kind 선택지 글자는 reduced-hours.ts 의 RH_REASON·RH_FAMILY_KIND 와 같아야 한다(showWhen 기준값).
-- 회사 단위: 회사 열은 DEFAULT app_tenant_id() 로 채워진다. staging-apply-migrations.ps1 기본 -TenantId kesi,
--   에코씨앤엠 등 다른 회사는 같은 파일을 -TenantId <회사>로 다시 실행한다(양식은 회사별 행이다).
-- 멱등: 이미 있으면(관리자가 빌더에서 고친 경우 포함) 덮어쓰지 않는다. 폴더 fld-hr 가 없는 회사는 폴더 없이 넣는다.
-- ⚠ 마이그레이션은 표 소유자로 접속해 RLS 를 우회한다 — 다른 회사 행까지 보이므로 조회는 반드시
--   tenant_id = (SELECT app_tenant_id()) 로 거른다(2026-12-15 첫 적용이 fld-hr 두 회사 행으로
--   "more than one row returned by a subquery" 오류 — 첫 문장에서 멈춰 아무것도 적용되지 않았고, 그 뒤 이 조건을 넣었다).
-- 고정 결재선(335)은 넣지 않는다 — 결재선은 관리자가 [고정 결재선] 화면에서 정한다.
-- ADT·intel 배치가 쓰는 표(adt_*, attendance_*, intel_*)는 건드리지 않는다.

INSERT INTO approval_forms
  (form_id, folder_id, name, description, fields, doc_no_rule, retention_years, org_folder, dept_folder, sort_order, created_at, updated_at)
SELECT
  'frm-reduced-hours',
  (SELECT folder_id FROM approval_form_folders WHERE folder_id = 'fld-hr' AND tenant_id = (SELECT app_tenant_id())),
  '단축근무신청',
  '임신기·육아기·가족돌봄 등 근로시간 단축 신청 — 사유를 고르면 필요한 칸만 보입니다',
  '[
    {"key":"rh_reason","label":"단축 사유","type":"select","required":true,
     "options":["임신기 근로시간 단축","육아기 근로시간 단축","가족돌봄 등 근로시간 단축","기타(회사 승인 단축)"],"row":1,"span":3},
    {"key":"basis_pregnancy","label":"근거","type":"static","row":2,"span":3,
     "showWhen":{"key":"rh_reason","values":["임신기 근로시간 단축"]},
     "content":"근거: 근로기준법 제74조 제7항·제8항 — 임신 12주 이내 또는 32주 이후(유산·조산 위험 질환을 진단받으면 임신 전 기간), 1일 2시간 단축(1일 근로시간이 8시간 미만이면 1일 6시간까지), 임금 삭감 없음. 시작일 3일 전까지 신청.\n첨부: 의사 진단서(고위험이면 그 질환 진단서, 같은 임신으로 다시 신청하면 생략)."},
    {"key":"basis_childcare","label":"근거","type":"static","row":2,"span":3,
     "showWhen":{"key":"rh_reason","values":["육아기 근로시간 단축"]},
     "content":"근거: 남녀고용평등과 일·가정 양립 지원에 관한 법률 제19조의2 — 만 12세 이하 또는 초등학교 6학년 이하 자녀, 단축 후 주 15~35시간, 기간 1년(육아휴직을 쓰지 않은 기간의 2배 가산), 한 번에 1개월 이상. 시작일 30일 전까지 신청. 임금은 줄어든 시간에 비례합니다.\n첨부: 자녀를 확인할 수 있는 서류(가족관계증명서 등)."},
    {"key":"basis_family","label":"근거","type":"static","row":2,"span":3,
     "showWhen":{"key":"rh_reason","values":["가족돌봄 등 근로시간 단축"]},
     "content":"근거: 남녀고용평등과 일·가정 양립 지원에 관한 법률 제22조의3 — 가족 돌봄·본인 건강·55세 이상 은퇴 준비·학업, 단축 후 주 15~30시간, 1년 이내(학업 외 사유는 합리적 이유가 있으면 2년 범위에서 한 번 연장). 시작일 30일 전까지 신청. 임금은 줄어든 시간에 비례합니다.\n첨부: 가족 돌봄은 가족관계증명서와 가족의 진단서, 본인 건강은 진단서, 학업은 재학·등록 증명."},
    {"key":"basis_other","label":"근거","type":"static","row":2,"span":3,
     "showWhen":{"key":"rh_reason","values":["기타(회사 승인 단축)"]},
     "content":"법정 사유가 아닌 단축은 회사 승인 사항입니다. 상세 내용에 사유와 필요한 기간을 적어 주세요."},
    {"key":"pregnancy_confirmed_on","label":"임신 확인일","type":"date","required":true,"row":3,"span":1,
     "showWhen":{"key":"rh_reason","values":["임신기 근로시간 단축"]}},
    {"key":"due_date","label":"출산 예정일","type":"date","required":true,"row":3,"span":1,
     "showWhen":{"key":"rh_reason","values":["임신기 근로시간 단축"]}},
    {"key":"high_risk","label":"고위험 임신","type":"checkbox","options":["고위험 임신(의사 진단)"],"row":3,"span":1,
     "showWhen":{"key":"rh_reason","values":["임신기 근로시간 단축"]}},
    {"key":"child_birth","label":"자녀 생년월일","type":"date","required":true,"row":4,"span":1,
     "showWhen":{"key":"rh_reason","values":["육아기 근로시간 단축"]}},
    {"key":"family_kind","label":"세부 사유","type":"select","required":true,
     "options":["가족 돌봄","본인 건강","은퇴 준비(55세 이상)","학업"],"row":5,"span":1,
     "showWhen":{"key":"rh_reason","values":["가족돌봄 등 근로시간 단축"]}},
    {"key":"care_relation","label":"돌봄 대상과의 관계","type":"text","required":true,"placeholder":"예: 모, 배우자, 자녀, 조부모","row":5,"span":2,
     "showWhen":{"key":"family_kind","values":["가족 돌봄"]}},
    {"key":"rh_period","label":"단축 기간","type":"period","required":true,"row":6,"span":2},
    {"key":"hours_before","label":"기존 근무시간","type":"time_range","required":true,"row":7,"span":1},
    {"key":"hours_after","label":"단축 후 근무시간","type":"time_range","required":true,"row":7,"span":1},
    {"key":"weekly_hours_after","label":"단축 후 주 근로시간","type":"number","required":true,"placeholder":"시간","row":6,"span":1,
     "showWhen":{"key":"rh_reason","values":["육아기 근로시간 단축","가족돌봄 등 근로시간 단축"]}},
    {"key":"detail","label":"상세 내용","type":"multitext","row":8,"span":3},
    {"key":"notice","label":"안내","type":"static","row":9,"span":3,
     "content":"※ 근무시간은 출근~퇴근 시각(점심시간 포함)으로 적습니다. 주 근로시간은 점심시간을 뺀 실제 일하는 시간의 한 주 합계입니다.\n※ 증빙 서류는 아래 첨부서류에 올려 주세요. 모바일 앱에서는 첨부할 수 없으니 웹에서 올립니다.\n※ 기간을 바꾸거나 일찍 끝내려면 새로 신청합니다."}
  ]'::jsonb,
  '단축근무', 3, '근태 문서', '근태 문서', 3, now()::text, now()::text
ON CONFLICT (tenant_id, form_id) DO NOTHING;

-- v1 스냅샷 — 상신 문서는 제출 당시 버전으로 렌더된다.
INSERT INTO approval_form_versions (form_id, version, fields, saved_by, saved_at)
SELECT form_id, 1, fields, NULL, now()::text
  FROM approval_forms
 WHERE form_id = 'frm-reduced-hours' AND version = 1
   AND tenant_id = (SELECT app_tenant_id())
ON CONFLICT (tenant_id, form_id, version) DO NOTHING;

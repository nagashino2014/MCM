-- 398: 휴가 종류 '검진(임신기)'(exam_fetus, 태아검진) 부여일수 1 → 0.5 교정(2026-12-14 사용자 확인: 회사 방침 1회 0.5일).
-- exam_fetus 는 086 시드가 아니라 관리자 화면에서 추가된 항목(그룹명 '태아검진(반차)')인데, 146 이 days=NULL 을
-- 1로 채워 기안 화면이 1일로 자동 부여했다. 0.5일은 하루 안에서 쓰므로 종료일=시작일, 사용일수 0.5
-- (기안 화면 fixedLeaveSpanDays). 연차 차감 없음(deduct NULL)은 그대로 둔다.
-- 멱등: 아직 1인 행만 고친다(관리자가 다른 값으로 바꿨으면 존중). 회사(app.tenant_id) 단위로 적용한다 —
-- staging-apply-migrations.ps1 기본 -TenantId kesi. 다른 회사는 같은 파일을 -TenantId <회사>로 다시 실행한다.

UPDATE leave_types
   SET days = 0.5,
       updated_at = now()::text
 WHERE key = 'exam_fetus'
   AND days = 1
   AND tenant_id = (SELECT app_tenant_id());

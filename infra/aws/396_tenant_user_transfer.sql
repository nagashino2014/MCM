-- 396: 멀티 테넌트 MT-5 — 회사 간 소속 이동 기록·회사소개서 인물 유지(계획서 §6-2).
--   계획: docs/multi-tenant-ecocnm-blueprint.md §6-2 · 도구: infra/aws/ops/tenant/transfer-user-tenant.mjs
--
-- tenant_transfer_log (전역 — RLS 없음, 회사 열 대신 출발·도착 회사 열)
--   소속 이동 도구가 적용(--apply) 때 한 행씩 남긴다(영향 보고서 전체·옮긴/지운 건수). 앱은 읽기만 한다 —
--   로그인 세션의 회사가 그 사용자의 마지막 이동 도착 회사와 다르면 세션을 끝낸다(옛 회사 세션 강제 만료).
--   쓰기는 표 소유자(이동 도구)만: 앱 역할의 쓰기 권한을 회수한다.
-- catalog_retained_people (회사 소유 — RLS)
--   다른 회사로 옮긴 사람을 이 회사 회사소개서에 계속 싣기 위한 이동 시점 인사 스냅숏(이름·소속·직급 서열·등급·입사일·
--   인사 사진 키·학력/자격/경력). 회사소개서 인물 목록이 재직자와 함께 읽고, 노출·구획·순서 설정은 기존
--   인물 노출 설정 표(employee_id 기준, 이 회사에 남음)를 그대로 쓴다. 이동 도구가 --keep-catalog 일 때 만든다.
--   인물 노출 관리 목록에도 재직자처럼 나오므로 게재를 멈추려면 그 화면에서 '싣지 않음'으로 둔다. status 는 이동 도구가
--   되돌림(같은 사람이 이 회사로 돌아옴) 때 'ended' 로 바꾼다.
--
-- 동작 변화 없음(표만 만든다 — 이동 도구를 실행하기 전에는 행이 없다). 멱등: IF NOT EXISTS · 정책 DROP/CREATE.
-- 선행: 383(회사 표), 390(app_tenant_id()). 앱 권한: 아래에서 명시(265 기본 권한과 같은 값 — 기본 권한이 없는 접속으로 적용해도 같게).

CREATE TABLE IF NOT EXISTS tenant_transfer_log (
  transfer_id     text PRIMARY KEY,
  user_id         text NOT NULL,
  employee_id     text,
  from_tenant_id  text NOT NULL,
  to_tenant_id    text NOT NULL,
  report          jsonb NOT NULL DEFAULT '{}'::jsonb,
  operator        text,
  applied_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_tenant_transfer_log_user ON tenant_transfer_log (user_id, applied_at DESC);
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON tenant_transfer_log FROM mcm_app;
GRANT SELECT ON tenant_transfer_log TO mcm_app;

CREATE TABLE IF NOT EXISTS catalog_retained_people (
  tenant_id          text NOT NULL DEFAULT app_tenant_id(),
  employee_id        text NOT NULL,
  name               text NOT NULL,
  dept_name          text,
  position_name      text,
  rank_order         integer,
  env_grade          text,
  eng_grade          text,
  hired_at           text,
  photo_storage_key  text,
  photo_public_path  text,
  hr_detail          jsonb NOT NULL DEFAULT '{}'::jsonb,
  moved_to_tenant_id text,
  source_user_id     text,
  status             text NOT NULL DEFAULT 'active',
  retained_at        text NOT NULL,
  updated_at         text,
  PRIMARY KEY (tenant_id, employee_id)
);
DROP POLICY IF EXISTS tenant_isolation ON catalog_retained_people;
CREATE POLICY tenant_isolation ON catalog_retained_people USING (tenant_id = (SELECT app_tenant_id())) WITH CHECK (tenant_id = (SELECT app_tenant_id()));
ALTER TABLE catalog_retained_people ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON catalog_retained_people TO mcm_app;

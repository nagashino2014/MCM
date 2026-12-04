-- 384: 회사별 기능 스위치(멀티 테넌트 MT-2 2차) — 회사가 쓰지 않는 기능을 메뉴·경로·권한·내부 틱에서 끈다.
--   계획: docs/multi-tenant-ecocnm-blueprint.md §6 · 기능 목록(단일 원천): frontend/config/tenant-features.ts
--   행이 없으면 켜짐. 값은 로그인·세션 갱신 때 토큰에 실린다(권한 요약과 같은 시점) — 바꾼 뒤에는 다시 로그인해야 반영된다.
--
--   KESI: 전 기능 켬(동작 변화 없음).
--   에코씨앤엠: 2026-12-01 결정 ③ 권장안 — 영업 발굴·공공입찰·회사소개서·용역 제안서·성과급은 끔.
--     급여·재무도 끈 채로 둔다 — 그 표들은 재무 설치 계약 때문에 회사 구분 열이 아직 없어(MT-F) 켜면 KESI 자료가 보인다.
--     MT-F 완료 후 켠다(결정 ⑦).
-- 플랫폼 표(S) — 회사 구분 RLS 를 걸지 않는다(앱이 회사 문맥으로 조회).
-- 멱등: IF NOT EXISTS · ON CONFLICT DO NOTHING(이미 바꾼 값은 덮어쓰지 않는다).
-- 선행: 383(tenants). GRANT 없음(265 기본 권한이 새 표에 앱 권한을 준다).

SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS tenant_features (
  tenant_id   text NOT NULL REFERENCES tenants (tenant_id),
  feature_key text NOT NULL CHECK (feature_key ~ '^[a-z][a-z0-9-]{1,31}$'),
  enabled     boolean NOT NULL,
  note        text,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, feature_key)
);

INSERT INTO tenant_features (tenant_id, feature_key, enabled, note)
VALUES
  ('kesi',   'intel',    true,  NULL),
  ('kesi',   'bid',      true,  NULL),
  ('kesi',   'catalog',  true,  NULL),
  ('kesi',   'proposal', true,  NULL),
  ('kesi',   'bonus',    true,  NULL),
  ('kesi',   'payroll',  true,  NULL),
  ('kesi',   'finance',  true,  NULL),
  ('ecocnm', 'intel',    false, '1단계 끔(결정 3)'),
  ('ecocnm', 'bid',      false, '1단계 끔(결정 3)'),
  ('ecocnm', 'catalog',  false, '1단계 끔(결정 3)'),
  ('ecocnm', 'proposal', false, '1단계 끔(결정 3)'),
  ('ecocnm', 'bonus',    false, '1단계 끔(결정 3)'),
  ('ecocnm', 'payroll',  false, 'MT-F 전까지 끔 — 급여 표에 회사 구분 열 없음'),
  ('ecocnm', 'finance',  false, 'MT-F 전까지 끔 — 재무 표에 회사 구분 열 없음')
ON CONFLICT (tenant_id, feature_key) DO NOTHING;

RESET lock_timeout;

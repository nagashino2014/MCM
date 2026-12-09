-- 397: 계약서 스캔 수신함 (2026-12-09 사용자 요청)
-- 복합기에서 스캔한 계약서를 직원 메일로 받아 내려받은 뒤 신규 계약 모달에 다시 올리던 절차를 줄인다.
-- 복합기 주소록에 직원별 스캔 주소 scan+<메일 앞자리>@<회사 도메인> 을 등록해 두면, 그 주소로 온 메일의
-- PDF 첨부는 일반 메일함이 아니라 이 표에 쌓인다(lib/contracts/scan-inbox.ts, 수신 분기는 lib/mail/inbound.ts).
-- 신규 계약 모달의 [스캔·PDF에서 불러오기]가 본인 것만 보여 주고, 고르면 계약서 내용을 읽어 양식에 미리 채운다.
-- 계약 등록에 쓰이면 status='used', 버리면 'discarded', 쓰지 않은 채 30일이 지나면 앱이 지운다.
-- 선행: 383(회사 표), 390(app_tenant_id()). ADT·intel 배치가 쓰는 표와 무관한 새 표다 — 배치 스키마 영향 없음.

CREATE TABLE IF NOT EXISTS contract_scan_inbox (
  scan_id            text PRIMARY KEY,
  tenant_id          text NOT NULL DEFAULT app_tenant_id(),
  owner_user_id      text NOT NULL,            -- 스캔한 직원(스캔 주소의 + 뒤 앞자리로 판정)
  filename           text NOT NULL,
  byte_size          bigint NOT NULL,
  page_count         integer,                  -- 판독 못 하면 NULL
  storage_key        text NOT NULL,
  source_message_id  text NOT NULL,            -- 메일 Message-ID(재수신 멱등)
  sender             text,                     -- 복합기 발신 주소
  received_at        text NOT NULL,
  status             text NOT NULL DEFAULT 'pending',
  used_contract_id   text,
  used_at            text,
  created_at         text NOT NULL,
  CONSTRAINT contract_scan_inbox_status CHECK (status IN ('pending', 'used', 'discarded')),
  CONSTRAINT contract_scan_inbox_source UNIQUE (tenant_id, owner_user_id, source_message_id, filename)
);
CREATE INDEX IF NOT EXISTS idx_contract_scan_inbox_owner
  ON contract_scan_inbox (tenant_id, owner_user_id, status, received_at DESC);

DROP POLICY IF EXISTS tenant_isolation ON contract_scan_inbox;
CREATE POLICY tenant_isolation ON contract_scan_inbox
  USING (tenant_id = (SELECT app_tenant_id())) WITH CHECK (tenant_id = (SELECT app_tenant_id()));
ALTER TABLE contract_scan_inbox ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON contract_scan_inbox TO mcm_app;

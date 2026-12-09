import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "pg";
import { PDFDocument } from "pdf-lib";
import type { ParsedMail } from "mailparser";
import { invalidateDb } from "../lib/db";
import { runWithTenant } from "../lib/tenant/context";
import { closeScan, listPendingScans, parseScanAddress, readScanFile, storeScanMail } from "../lib/contracts/scan-inbox";

// 계약서 스캔 수신함(397) 수신·저장 통합 시험(2026-12-09).
// CONTRACT_SCAN_TEST_DATABASE_URL(로컬 일회용 PG — 스테이징 스키마 사본 + 397)이 있을 때만 돈다.
// 저장소는 임시 폴더(CONTRACT_DOCUMENT_STORAGE_ROOT)라 S3 에 닿지 않는다.

const URL_ENV = process.env.CONTRACT_SCAN_TEST_DATABASE_URL;

async function samplePdf(pages: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([200, 200]);
  return Buffer.from(await doc.save());
}

function mail(messageId: string, attachments: Array<{ filename: string; contentType: string; content: Buffer }>): ParsedMail {
  return { messageId, date: new Date("2026-12-09T01:15:00Z"), attachments } as unknown as ParsedMail;
}

test("독립 PostgreSQL: 스캔 메일 수신 → 본인 수신함 → 읽기 → 닫기", { skip: !URL_ENV }, async () => {
  const url = new URL(URL_ENV!);
  assert(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname), "로컬 일회용 DB 에서만 실행");
  const storageRoot = mkdtempSync(path.join(os.tmpdir(), "contract-scan-test-"));
  process.env.DATABASE_URL = url.toString();
  process.env.PGSSL = "disable";
  process.env.CONTRACT_DOCUMENT_STORAGE_ROOT = storageRoot;
  delete process.env.MCM_STORAGE_BUCKET;
  delete process.env.CONTRACT_SCAN_SENDERS;
  invalidateDb();
  const db = new Client({ connectionString: url.toString(), ssl: false });
  await db.connect();
  const now = new Date().toISOString();
  const cleanup = async () => {
    await db.query(`DELETE FROM contract_scan_inbox WHERE owner_user_id IN ('t-scanA','t-scanB','t-scanE')`);
    await db.query(`DELETE FROM users WHERE user_id IN ('t-scanA','t-scanB','t-scanE')`);
  };
  try {
    await cleanup();
    await db.query(
      `INSERT INTO tenant_groups(group_id, name) VALUES ('kesi-group','KESI') ON CONFLICT DO NOTHING`
    );
    await db.query(
      `INSERT INTO tenants(tenant_id, group_id, display_name, legal_name) VALUES
        ('kesi','kesi-group','한국환경안전연구원','(주)한국환경안전연구원'),
        ('ecocnm','kesi-group','에코씨앤엠','(주)에코씨앤엠') ON CONFLICT DO NOTHING`
    );
    await db.query(
      `INSERT INTO users(user_id,email,email_local,password_hash,name,role,status,tenant_id,created_at,updated_at) VALUES
        ('t-scanA','tscana@example.invalid','tscana','x','A','member','active','kesi',$1,$1),
        ('t-scanB','tscanb@example.invalid','tscanb','x','B','member','active','kesi',$1,$1),
        ('t-scanE','tscane@example.invalid','tscane','x','E','member','active','ecocnm',$1,$1)`,
      [now]
    );

    const pdf = await samplePdf(3);
    const sender = "scan@sindoscan.co.kr";
    const toA = [parseScanAddress("scan.tscana@koensain.app")!];
    const first = mail("<m1@sindoscan>", [
      { filename: "S25C-1i26120910120.pdf", contentType: "application/pdf", content: pdf },
      { filename: "logo.png", contentType: "image/png", content: Buffer.from("not a pdf") },
      { filename: "가짜.pdf", contentType: "application/pdf", content: Buffer.from("PDF 가 아님") },
    ]);

    // 복합기가 아닌 발신 주소는 버린다.
    assert.equal(await storeScanMail(toA, first, { sender: "attacker@example.com", fallbackMessageId: "<x>" }), 0);
    // PDF 첨부만 들어간다. 같은 메일을 다시 받아도 한 번만.
    assert.equal(await storeScanMail(toA, first, { sender, fallbackMessageId: "<x>" }), 1);
    assert.equal(await storeScanMail(toA, first, { sender, fallbackMessageId: "<x>" }), 0);
    // 없는 직원의 스캔 주소는 버린다.
    assert.equal(await storeScanMail([parseScanAddress("scan+nobody@koensain.app")!], first, { sender, fallbackMessageId: "<x>" }), 0);
    // 다른 회사 직원의 스캔은 그 회사에 저장된다.
    assert.equal(
      await storeScanMail([parseScanAddress("scan+tscane@koensain.app")!], mail("<m2@sindoscan>", [{ filename: "e.pdf", contentType: "application/pdf", content: pdf }]), {
        sender,
        fallbackMessageId: "<x>",
      }),
      1
    );
    const tenants = await db.query(`SELECT owner_user_id, tenant_id FROM contract_scan_inbox WHERE owner_user_id IN ('t-scanA','t-scanE') ORDER BY 1`);
    assert.deepEqual(tenants.rows, [
      { owner_user_id: "t-scanA", tenant_id: "kesi" },
      { owner_user_id: "t-scanE", tenant_id: "ecocnm" },
    ]);

    await runWithTenant("kesi", async () => {
      const mine = await listPendingScans("t-scanA");
      assert.equal(mine.length, 1);
      assert.equal(mine[0].filename, "S25C-1i26120910120.pdf");
      assert.equal(mine[0].pageCount, 3);
      assert.equal(mine[0].byteSize, pdf.length);
      assert.deepEqual(await listPendingScans("t-scanB"), [], "남의 스캔은 안 보인다");

      const scanId = mine[0].scanId;
      assert.equal(await readScanFile("t-scanB", scanId), null, "남의 스캔 파일은 못 읽는다");
      const read = await readScanFile("t-scanA", scanId);
      assert.ok(read && read.data.equals(pdf));

      assert.equal(await closeScan("t-scanB", scanId, { status: "discarded" }), false, "남의 스캔은 못 닫는다");
      assert.equal(await closeScan("t-scanA", scanId, { status: "used", contractId: "ctr_test" }), true);
      assert.equal(await closeScan("t-scanA", scanId, { status: "used", contractId: "ctr_test" }), false, "이미 닫힌 스캔");
      assert.deepEqual(await listPendingScans("t-scanA"), []);
      assert.equal(await readScanFile("t-scanA", scanId), null);
    });
    const used = await db.query(`SELECT status, used_contract_id FROM contract_scan_inbox WHERE owner_user_id = 't-scanA'`);
    assert.deepEqual(used.rows, [{ status: "used", used_contract_id: "ctr_test" }]);

    // 보관 기한이 지난 스캔은 목록을 열 때 지워진다.
    await db.query(`UPDATE contract_scan_inbox SET received_at = '2026-01-01T00:00:00.000Z' WHERE owner_user_id = 't-scanE'`);
    await runWithTenant("ecocnm", async () => {
      assert.deepEqual(await listPendingScans("t-scanE"), []);
    });
    assert.equal((await db.query(`SELECT 1 FROM contract_scan_inbox WHERE owner_user_id = 't-scanE'`)).rowCount, 0);
  } finally {
    await cleanup().catch(() => undefined);
    await db.end();
    rmSync(storageRoot, { recursive: true, force: true });
  }
});

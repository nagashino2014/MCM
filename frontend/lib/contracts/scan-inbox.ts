/**
 * 계약서 스캔 수신함(397) — 복합기가 직원별 스캔 주소로 보낸 PDF 를 받아 두는 곳.
 *
 * 스캔 주소: scan.<메일 앞자리>@<회사 도메인>. 마침표 뒤 앞자리로 스캔한 직원을 정한다.
 * 복합기 자판에 + 가 없어 마침표를 쓴다(2026-12-09). 처음 형식 scan+<앞자리> 도 계속 받는다.
 * 메일 앞자리가 'scan.' 으로 시작하는 직원 주소는 스캔 주소로 읽히므로 만들지 않는다.
 * 수신 분기(lib/mail/inbound.ts)가 이 주소로 온 메일을 일반 메일함에 넣지 않고 storeScanMail 로 넘긴다.
 * 받는 발신 주소는 복합기 것뿐이다(CONTRACT_SCAN_SENDERS, 기본 scan@sindoscan.co.kr) — 스캔 주소가 밖에 알려져도
 * 아무나 문서를 밀어 넣지 못하게 한다.
 *
 * 수신함은 회사 공용이다(2026-12-09) — 누구의 스캔 주소로 왔든 계약 편집 권한이 있는 사람은 모두 보고 쓴다.
 * 복합기에는 한 사람의 주소만 등록해 두고 계약 등록 담당자들이 함께 쓴다. owner_user_id 는 받은 주소의 주인(기록용).
 * 회사 간 분리는 RLS 가 맡고, 조회·변경 SQL 에도 tenant_id = app_tenant_id() 를 직접 적는다(소유자 조건이 없어졌으므로 이중으로).
 *
 * 스캔 파일은 계약 등록 때 신규 계약 모달이 계약 문서로 다시 올리므로, 쓰였거나 버려지면 원본을 바로 지운다.
 * 쓰지 않은 채 SCAN_RETENTION_DAYS 일이 지난 것은 목록을 열 때 지운다.
 */
import crypto from "node:crypto";
import { PDFDocument } from "pdf-lib";
import type { ParsedMail } from "mailparser";
import { getDb, rowsToObjects, withDbWrite } from "@/lib/db";
import { runWithTenant } from "@/lib/tenant/context";
import { mailAddressTenants } from "@/lib/mail/tenant-resolve";
import {
  deleteContractDocument,
  putContractDocument,
  readContractDocument,
  sanitizeFilename,
} from "@/lib/storage/contract-document-storage";

export const SCAN_LOCAL_PREFIX = "scan.";
/** 받을 때 인정하는 접두어 — 안내는 SCAN_LOCAL_PREFIX 만 한다. */
const SCAN_ACCEPTED_PREFIXES = [SCAN_LOCAL_PREFIX, "scan+"];
export const SCAN_RETENTION_DAYS = 30;
const DEFAULT_SCAN_SENDERS = "scan@sindoscan.co.kr";

export interface ScanDestination {
  /** 받은 주소 원문(소문자). */
  address: string;
  /** 접두어 뒤 앞자리 = 스캔한 직원의 메일 앞자리. */
  ownerLocal: string;
  /** 회사 판정에 쓰는 그 직원의 일반 주소(<앞자리>@<도메인>). */
  baseAddress: string;
}

export interface ContractScanItem {
  scanId: string;
  filename: string;
  byteSize: number;
  pageCount: number | null;
  receivedAt: string;
  status: "pending" | "used" | "discarded";
}

/** scan.<앞자리>@<도메인>(또는 scan+<앞자리>) 이면 풀어서 돌려준다. 아니면 null. */
export function parseScanAddress(address: string): ScanDestination | null {
  const m = String(address ?? "").trim().toLowerCase().match(/^([^@\s]+)@([^@\s]+)$/);
  const prefix = m ? SCAN_ACCEPTED_PREFIXES.find((p) => m[1].startsWith(p)) : undefined;
  if (!m || !prefix) return null;
  const ownerLocal = m[1].slice(prefix.length);
  if (!ownerLocal || ownerLocal.includes("+")) return null;
  return { address: `${m[1]}@${m[2]}`, ownerLocal, baseAddress: `${ownerLocal}@${m[2]}` };
}

/** 받는 주소들을 스캔 주소와 나머지(일반 메일)로 나눈다. */
export function splitScanDestinations(destinations: string[]): { scan: ScanDestination[]; rest: string[] } {
  const scan: ScanDestination[] = [];
  const rest: string[] = [];
  for (const d of destinations) {
    const parsed = parseScanAddress(d);
    if (parsed) {
      if (!scan.some((s) => s.address === parsed.address)) scan.push(parsed);
    } else {
      rest.push(d);
    }
  }
  return { scan, rest };
}

/** 일반 메일 주소 → 그 사람의 스캔 주소. */
export function scanAddressFor(mailAddress: string): string {
  const m = String(mailAddress ?? "").trim().toLowerCase().match(/^([^@\s]+)@([^@\s]+)$/);
  return m ? `${SCAN_LOCAL_PREFIX}${m[1]}@${m[2]}` : "";
}

export function allowedScanSenders(): string[] {
  return (process.env.CONTRACT_SCAN_SENDERS?.trim() || DEFAULT_SCAN_SENDERS)
    .split(/[,\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function isAllowedScanSender(from: string | null | undefined): boolean {
  const addr = String(from ?? "").trim().toLowerCase();
  return !!addr && allowedScanSenders().includes(addr);
}

function newScanId(): string {
  return "cscan-" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
}

function isPdf(filename: string, contentType: string, buf: Buffer): boolean {
  const looksPdf = /\.pdf$/i.test(filename) || /pdf/i.test(contentType);
  return looksPdf && buf.subarray(0, 1024).includes("%PDF");
}

async function countPages(buf: Buffer): Promise<number | null> {
  try {
    return (await PDFDocument.load(buf, { ignoreEncryption: true })).getPageCount();
  } catch {
    return null;
  }
}

/** 현재 회사 문맥에서 한 직원의 수신함에 메일의 PDF 첨부를 넣는다(멱등). 새로 넣은 건수. */
async function storeForOwner(ownerLocal: string, parsed: ParsedMail, sender: string | null, fallbackMessageId: string): Promise<number> {
  const db = await getDb();
  const owner = rowsToObjects(
    await db.exec(`SELECT user_id, tenant_id FROM users WHERE LOWER(COALESCE(email_local, '')) = $1 AND status = 'active' LIMIT 1`, [ownerLocal])
  )[0];
  if (!owner) {
    console.warn("[contract-scan] 스캔 주소의 직원을 찾지 못함", ownerLocal);
    return 0;
  }
  const userId = String(owner.user_id);
  const tenantId = String(owner.tenant_id ?? "");
  const messageId = (parsed.messageId && String(parsed.messageId)) || fallbackMessageId;
  const receivedAt = parsed.date ? new Date(parsed.date).toISOString() : new Date().toISOString();
  let stored = 0;
  for (const a of parsed.attachments ?? []) {
    const buf = a.content as Buffer;
    if (!buf?.length) continue;
    const filename = sanitizeFilename(a.filename || "scan.pdf");
    if (!isPdf(filename, a.contentType || "", buf)) continue;
    const scanId = newScanId();
    const now = new Date().toISOString();
    // 멱등 선점 — 같은 메일의 같은 파일이 이미 있으면 저장소에 쓰지 않는다.
    const storageKey = ["contract-scans", tenantId || "default", userId, scanId, filename].join("/");
    const inserted = rowsToObjects(
      await db.exec(
        `INSERT INTO contract_scan_inbox
           (scan_id, owner_user_id, filename, byte_size, page_count, storage_key, source_message_id, sender, received_at, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (tenant_id, owner_user_id, source_message_id, filename) DO NOTHING
         RETURNING scan_id`,
        [scanId, userId, filename, buf.length, await countPages(buf), storageKey, messageId, sender, receivedAt, now]
      )
    );
    if (!inserted.length) continue;
    try {
      await putContractDocument(storageKey, buf, "application/pdf");
      stored++;
    } catch (err) {
      // 파일을 못 썼으면 행을 되돌려 재시도 때 다시 넣게 한다.
      await withDbWrite((wdb) => wdb.run(`DELETE FROM contract_scan_inbox WHERE scan_id = $1`, [scanId]));
      throw err;
    }
  }
  return stored;
}

/**
 * 스캔 주소로 온 메일 처리. 발신 주소가 복합기 것이 아니면 버린다(0 반환).
 * 수신 큐는 회사 공용이라 스캔 주소마다 그 직원의 회사를 먼저 정한다(395).
 */
export async function storeScanMail(
  destinations: ScanDestination[],
  parsed: ParsedMail,
  info: { sender: string | null; fallbackMessageId: string }
): Promise<number> {
  if (!destinations.length) return 0;
  if (!isAllowedScanSender(info.sender)) {
    console.warn("[contract-scan] 허용되지 않은 발신 주소 — 버림", info.sender, destinations.map((d) => d.address));
    return 0;
  }
  const tenants = await mailAddressTenants(destinations.map((d) => d.baseAddress));
  let stored = 0;
  for (const d of destinations) {
    const tenantId = tenants.get(d.baseAddress);
    if (!tenantId) {
      console.warn("[contract-scan] 스캔 주소의 회사를 정하지 못함", d.address);
      continue;
    }
    stored += await runWithTenant(tenantId, () => storeForOwner(d.ownerLocal, parsed, info.sender, info.fallbackMessageId));
  }
  return stored;
}

function toItem(r: Record<string, unknown>): ContractScanItem {
  return {
    scanId: String(r.scan_id),
    filename: String(r.filename),
    byteSize: Number(r.byte_size) || 0,
    pageCount: r.page_count == null ? null : Number(r.page_count),
    receivedAt: String(r.received_at),
    status: String(r.status) as ContractScanItem["status"],
  };
}

/** 보관 기한이 지난 스캔을 지운다(파일 포함). 목록을 열 때 부른다. */
async function purgeExpired(): Promise<void> {
  const cutoff = new Date(Date.now() - SCAN_RETENTION_DAYS * 86400000).toISOString();
  const db = await getDb();
  const old = rowsToObjects(
    await db.exec(`SELECT scan_id, storage_key, status FROM contract_scan_inbox WHERE tenant_id = app_tenant_id() AND received_at < $1`, [cutoff])
  );
  if (!old.length) return;
  for (const r of old) {
    if (String(r.status) === "pending") await deleteContractDocument(String(r.storage_key)).catch(() => undefined);
  }
  await withDbWrite((wdb) =>
    wdb.run(`DELETE FROM contract_scan_inbox WHERE tenant_id = app_tenant_id() AND scan_id = ANY($1::text[])`, [old.map((r) => String(r.scan_id))])
  );
}

/** 아직 쓰지 않은 스캔(최근 순) — 이 회사로 온 것 전부. */
export async function listPendingScans(): Promise<ContractScanItem[]> {
  await purgeExpired();
  const db = await getDb();
  return rowsToObjects(
    await db.exec(
      `SELECT scan_id, filename, byte_size, page_count, received_at, status
         FROM contract_scan_inbox WHERE tenant_id = app_tenant_id() AND status = 'pending'
        ORDER BY received_at DESC LIMIT 50`
    )
  ).map(toItem);
}

/** 스캔 파일 읽기. 없는 것·이미 쓰였거나 버려진 것은 null. */
export async function readScanFile(scanId: string): Promise<{ item: ContractScanItem; data: Buffer } | null> {
  const db = await getDb();
  const row = rowsToObjects(
    await db.exec(
      `SELECT scan_id, filename, byte_size, page_count, received_at, status, storage_key
         FROM contract_scan_inbox WHERE scan_id = $1 AND tenant_id = app_tenant_id() AND status = 'pending'`,
      [scanId]
    )
  )[0];
  if (!row) return null;
  const data = await readContractDocument(String(row.storage_key));
  return data ? { item: toItem(row), data } : null;
}

/** 계약 등록에 썼거나(used) 버린(discarded) 스캔으로 바꾸고 원본 파일을 지운다. 바뀌었으면 true. */
export async function closeScan(
  scanId: string,
  outcome: { status: "used"; contractId: string } | { status: "discarded" }
): Promise<boolean> {
  const db = await getDb();
  const row = rowsToObjects(
    await db.exec(
      `UPDATE contract_scan_inbox
          SET status = $2, used_contract_id = $3, used_at = $4
        WHERE scan_id = $1 AND tenant_id = app_tenant_id() AND status = 'pending'
        RETURNING storage_key`,
      [scanId, outcome.status, outcome.status === "used" ? outcome.contractId : null, new Date().toISOString()]
    )
  )[0];
  if (!row) return false;
  await deleteContractDocument(String(row.storage_key)).catch(() => undefined);
  return true;
}

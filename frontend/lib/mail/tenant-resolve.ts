/**
 * 메일 주소·메일·첨부 → 회사 판정 — 멀티 테넌트 §6-3(395).
 *
 * 두 회사가 같은 도메인을 쓰므로 주소 하나마다 회사를 정한다. 메일함·사용자 표는 회사 소유(RLS)라 앱 문맥으로는
 * 다른 회사 주소가 안 보이므로 395 의 소유자 권한 함수로 **회사 ID 만** 받아 온다.
 * 395 미적용(함수 없음)이면 기존 회사로 판정한다 — 회사가 하나뿐이던 때와 같은 동작.
 */

import { getDb, rowsToObjects, type PgDatabase } from "@/lib/db";
import { DEFAULT_TENANT_ID } from "@/lib/tenant/context";
import { listMailDomains, MAIL_DOMAIN } from "@/lib/mail/mailbox";

function missingFunction(err: unknown): boolean {
  return (err as { code?: string })?.code === "42883";
}

/** 회사 도메인(환경변수 도메인 + 등록 도메인) — 앞자리·별칭으로 판정할 대상. */
export async function companyMailDomains(): Promise<string[]> {
  return [...new Set([MAIL_DOMAIN, ...(await listMailDomains()).map((d) => d.domain.toLowerCase())])];
}

/**
 * 주소 → 회사. 판정 못 한 주소는 결과에 없다(호출부가 버리거나 기존 회사로 처리).
 * 키는 소문자 주소.
 */
export async function mailAddressTenants(addresses: string[], db?: PgDatabase): Promise<Map<string, string>> {
  const list = [...new Set(addresses.map((a) => String(a ?? "").trim().toLowerCase()).filter((a) => a.includes("@")))];
  const out = new Map<string, string>();
  if (!list.length) return out;
  try {
    const handle = db ?? (await getDb());
    const rows = rowsToObjects(
      await handle.exec(`SELECT address, tenant_id FROM mail_address_tenants($1::text[], $2::text[])`, [list, await companyMailDomains()])
    );
    for (const r of rows) out.set(String(r.address), String(r.tenant_id));
  } catch (err) {
    if (!missingFunction(err)) throw err;
    for (const a of list) out.set(a, DEFAULT_TENANT_ID);
  }
  return out;
}

/** 주소들을 회사별로 묶는다. 판정 못 한 주소는 기존 회사 묶음에 넣는다(기존 동작 — 그 회사 판정에서 걸러진다). */
export async function groupAddressesByTenant(addresses: string[], db?: PgDatabase): Promise<Map<string, string[]>> {
  const byAddress = await mailAddressTenants(addresses, db);
  const groups = new Map<string, string[]>();
  for (const raw of addresses) {
    const a = String(raw ?? "").trim();
    if (!a) continue;
    const tenantId = byAddress.get(a.toLowerCase()) ?? DEFAULT_TENANT_ID;
    const list = groups.get(tenantId) ?? [];
    if (!list.includes(a)) list.push(a);
    groups.set(tenantId, list);
  }
  return groups;
}

async function scalarTenant(sql: string, value: string): Promise<string | null> {
  if (!value) return null;
  try {
    const db = await getDb();
    const row = rowsToObjects(await db.exec(sql, [value]))[0];
    return row?.tenant_id ? String(row.tenant_id) : null;
  } catch (err) {
    if (!missingFunction(err)) throw err;
    return DEFAULT_TENANT_ID;
  }
}

/** 수신 확인 픽셀의 메일 ID → 그 메일의 회사(없으면 null). */
export function mailMessageTenant(messageId: string): Promise<string | null> {
  return scalarTenant(`SELECT mail_message_tenant($1) AS tenant_id`, messageId);
}

/** 대용량 첨부 토큰 → 그 첨부의 회사(없으면 null). */
export function mailLargeAttachmentTenant(token: string): Promise<string | null> {
  return scalarTenant(`SELECT mail_large_attachment_tenant($1) AS tenant_id`, token);
}

/**
 * 주소 앞자리가 다른 사용자·메일함·별칭에서 이미 쓰이는지 — 다른 회사까지 포함(395).
 * 395 미적용이면 null(호출부가 기존 회사 안 검사로 대신한다).
 */
export async function mailLocalPartTaken(local: string, exceptUserId: string | null, db?: PgDatabase): Promise<boolean | null> {
  try {
    const handle = db ?? (await getDb());
    const row = rowsToObjects(await handle.exec(`SELECT mail_local_part_taken($1, $2) AS taken`, [local, exceptUserId]))[0];
    return row?.taken === true || row?.taken === "t";
  } catch (err) {
    if (!missingFunction(err)) throw err;
    return null;
  }
}

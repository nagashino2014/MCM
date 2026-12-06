/**
 * 로그인 회사 — 멀티 테넌트 MT-5(docs/multi-tenant-ecocnm-blueprint.md §4 MT-5).
 *
 * 로그인·아이디 찾기·비밀번호 재설정·모바일 로그인은 세션이 없으므로, 화면에서 고른 회사를 받아 그 회사 문맥(runWithTenant)에서
 * 계정을 찾는다(392 엄격 RLS 뒤 회사 문맥 없이는 계정이 보이지 않는다). 고를 수 있는 회사 = tenants 의 active·login_visible.
 * - 회사 값이 없는 요청(옛 앱·옛 화면·옛 재설정 링크)은 기존 회사(KESI)로 본다 — 목록에 KESI 가 있을 때만.
 * - 목록에 없는 회사·형식이 틀린 값은 null → 호출부는 자격 불일치와 같은 응답을 준다(어느 회사에 계정이 있는지 알려주지 않음).
 */
import { getDb, rowsToObjects } from "@/lib/db";
import { DEFAULT_TENANT_ID, isValidTenantId, runWithTenant } from "@/lib/tenant/context";

export interface LoginTenant {
  tenantId: string;
  name: string;
}

const CACHE_MS = 60 * 1000;
const globalForLogin = globalThis as unknown as { __mcmLoginTenants?: { at: number; list: LoginTenant[] } };

/** 로그인 목록의 회사(정렬 순). tenants 는 플랫폼 표(RLS 없음). 1분 캐시. */
export async function listLoginTenants(): Promise<LoginTenant[]> {
  const hit = globalForLogin.__mcmLoginTenants;
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.list;
  let list: LoginTenant[];
  try {
    list = await runWithTenant(DEFAULT_TENANT_ID, async () =>
      rowsToObjects(
        await (await getDb()).exec(
          `SELECT tenant_id, display_name FROM tenants WHERE status = 'active' AND login_visible ORDER BY sort_order, tenant_id`
        )
      ).map((r) => ({ tenantId: String(r.tenant_id), name: String(r.display_name ?? "") }))
    );
  } catch (err) {
    // 383 이전 로컬 DB(회사 표 없음)는 기존 회사 하나.
    if ((err as { code?: string })?.code !== "42P01") throw err;
    list = [{ tenantId: DEFAULT_TENANT_ID, name: "" }];
  }
  globalForLogin.__mcmLoginTenants = { at: Date.now(), list };
  return list;
}

/**
 * 상단바에 보일 회사 이름 — 로그인 목록에 회사가 둘 이상일 때만(회사 하나면 null: 지금 화면 그대로).
 * 목록 밖 회사(개설 중 관리 계정)는 tenants 표의 표시 이름.
 */
export async function shellTenantName(tenantId: string | null | undefined): Promise<string | null> {
  const list = await listLoginTenants();
  if (list.length < 2 || !tenantId) return null;
  const hit = list.find((t) => t.tenantId === tenantId);
  if (hit) return hit.name || null;
  const rows = await runWithTenant(DEFAULT_TENANT_ID, async () =>
    rowsToObjects(await (await getDb()).exec(`SELECT display_name FROM tenants WHERE tenant_id = $1`, [tenantId]))
  );
  return rows.length ? String(rows[0].display_name ?? "") || null : null;
}

/** 시험·개설 직후 목록을 바로 다시 읽게 한다. */
export function clearLoginTenantCache(): void {
  delete globalForLogin.__mcmLoginTenants;
}

/**
 * 요청이 고른 회사 → 로그인할 회사. 값이 없으면 기존 회사(목록에 있을 때), 목록에 없거나 형식이 틀리면 null.
 * 목록은 인자로 받을 수 있다(시험용) — 없으면 DB 에서 읽는다.
 */
export async function resolveLoginTenant(raw: unknown, list?: LoginTenant[]): Promise<string | null> {
  const tenants = list ?? (await listLoginTenants());
  const ids = new Set(tenants.map((t) => t.tenantId));
  const value = typeof raw === "string" ? raw.trim() : raw;
  if (value === undefined || value === null || value === "") return ids.has(DEFAULT_TENANT_ID) ? DEFAULT_TENANT_ID : null;
  if (!isValidTenantId(value)) return null;
  return ids.has(value) ? value : null;
}

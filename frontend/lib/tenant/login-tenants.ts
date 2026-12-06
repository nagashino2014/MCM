/**
 * 로그인 회사 — 멀티 테넌트 MT-5(docs/multi-tenant-ecocnm-blueprint.md §4 MT-5).
 *
 * 로그인·아이디 찾기·비밀번호 재설정·모바일 로그인은 세션이 없으므로, 화면에서 고른 회사를 받아 그 회사 문맥(runWithTenant)에서
 * 계정을 찾는다(392 엄격 RLS 뒤 회사 문맥 없이는 계정이 보이지 않는다).
 * - 로그인 목록(누구에게나 보이는 선택지) = tenants 의 active·login_visible.
 * - 숨김 회사 = active 이지만 login_visible 이 아닌 회사(개설 직후 관리자 입력 기간). 목록에는 없고, 회사를 지정한
 *   링크(`/login?tenant=<회사>`)로만 고를 수 있다(MT-5 2차).
 * - 회사 값이 없는 요청(옛 앱·옛 화면·옛 재설정 링크)은 기존 회사(KESI)로 본다 — 목록에 KESI 가 있을 때만.
 * - 모르는 회사·개설 중(provisioning) 회사·형식이 틀린 값은 null → 호출부는 자격 불일치와 같은 응답을 준다
 *   (어느 회사에 계정이 있는지 알려주지 않음).
 */
import { getDb, rowsToObjects } from "@/lib/db";
import { DEFAULT_TENANT_ID, isValidTenantId, runWithTenant } from "@/lib/tenant/context";

export interface LoginTenant {
  tenantId: string;
  name: string;
  /** 숨김 회사(active·login_visible 아님) — 지정 링크로만 고른다. 목록 회사는 생략. */
  hidden?: boolean;
}

const CACHE_MS = 60 * 1000;
const globalForLogin = globalThis as unknown as { __mcmLoginTenants?: { at: number; list: LoginTenant[] } };

/** 로그인할 수 있는 회사 전부(목록 + 숨김, 정렬 순). tenants 는 플랫폼 표(RLS 없음). 1분 캐시. */
async function loadActiveTenants(): Promise<LoginTenant[]> {
  const hit = globalForLogin.__mcmLoginTenants;
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.list;
  let list: LoginTenant[];
  try {
    list = await runWithTenant(DEFAULT_TENANT_ID, async () =>
      rowsToObjects(
        await (await getDb()).exec(
          `SELECT tenant_id, display_name, login_visible FROM tenants WHERE status = 'active' ORDER BY sort_order, tenant_id`
        )
      ).map((r) => {
        const t: LoginTenant = { tenantId: String(r.tenant_id), name: String(r.display_name ?? "") };
        if (!r.login_visible) t.hidden = true;
        return t;
      })
    );
  } catch (err) {
    // 383 이전 로컬 DB(회사 표 없음)는 기존 회사 하나.
    if ((err as { code?: string })?.code !== "42P01") throw err;
    list = [{ tenantId: DEFAULT_TENANT_ID, name: "" }];
  }
  globalForLogin.__mcmLoginTenants = { at: Date.now(), list };
  return list;
}

/** 로그인 목록의 회사(정렬 순) — 숨김 회사는 빠진다. */
export async function listLoginTenants(): Promise<LoginTenant[]> {
  return (await loadActiveTenants()).filter((t) => !t.hidden);
}

/** 지정 링크(`?tenant=`)의 숨김 회사 — 로그인 화면 선택지에 그 회사만 더한다. 숨김 회사가 아니면 null. */
export async function findHiddenLoginTenant(raw: unknown): Promise<LoginTenant | null> {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value || !isValidTenantId(value)) return null;
  const hit = (await loadActiveTenants()).find((t) => t.tenantId === value && t.hidden);
  return hit ? { tenantId: hit.tenantId, name: hit.name } : null;
}

/**
 * 상단바에 보일 회사 이름 — 로그인 목록에 회사가 둘 이상일 때(회사 하나면 null: 지금 화면 그대로).
 * 숨김 회사·목록 밖 회사(개설 중 관리 계정)는 목록 개수와 상관없이 tenants 표의 표시 이름 — 어느 회사에 들어와 있는지 보이게.
 */
export async function shellTenantName(tenantId: string | null | undefined): Promise<string | null> {
  if (!tenantId) return null;
  const all = await loadActiveTenants();
  const hit = all.find((t) => t.tenantId === tenantId && !t.hidden);
  if (hit) return all.filter((t) => !t.hidden).length >= 2 ? hit.name || null : null;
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
 * 요청이 고른 회사 → 로그인할 회사. 값이 없으면 기존 회사(목록에 있을 때), 목록·숨김 회사면 그 회사,
 * 모르는 회사·형식 오류는 null.
 * 회사 목록은 인자로 받을 수 있다(시험용 — `hidden` 표시가 없으면 목록 회사) — 없으면 DB 에서 읽는다.
 */
export async function resolveLoginTenant(raw: unknown, list?: LoginTenant[]): Promise<string | null> {
  const tenants = list ?? (await loadActiveTenants());
  const value = typeof raw === "string" ? raw.trim() : raw;
  if (value === undefined || value === null || value === "") {
    return tenants.some((t) => t.tenantId === DEFAULT_TENANT_ID && !t.hidden) ? DEFAULT_TENANT_ID : null;
  }
  if (!isValidTenantId(value)) return null;
  return tenants.some((t) => t.tenantId === value) ? value : null;
}

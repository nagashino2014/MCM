/**
 * 회사 표기(상호·대표자·주소·전화 등) — 멀티 테넌트 MT-2 2차(docs/multi-tenant-ecocnm-blueprint.md §4 MT-2 6).
 *
 * 공문·계약서·증명서·견적서·안내 메일이 쓰던 KESI 상수(lib/letter/types.ts 등)를 회사별 값으로 바꾸는 공급원.
 *  - KESI: 지금 쓰는 상수 그대로(문서 출력이 한 글자도 바뀌지 않게) — 회사 프로필 화면 값과 다를 수 있다.
 *  - 다른 회사: 회사 프로필(company_profile, 그 회사 행) → 회사 목록(tenants)의 법인명·사업자번호 순.
 *    없는 값은 빈 칸 — KESI 값으로 대신하지 않는다.
 * 화면(클라이언트)은 GET /api/company/brand 로 받는다.
 */

import { getDb, rowsToObjects } from "@/lib/db";
import { DEFAULT_TENANT_ID } from "@/lib/tenant/context";
import { resolveTenantId } from "@/lib/tenant/request-tenant";
import { corpNameForms, KESI_BRAND, type CompanyBrand } from "./brand-shared";

export { corpNameForms, KESI_BRAND, type CompanyBrand };

function s(v: unknown): string {
  return v == null ? "" : String(v).trim();
}

/** 사업자등록번호 10자리 → 000-00-00000(이미 다른 모양이면 그대로). */
function bizNoText(v: string): string {
  const d = v.replace(/\D/g, "");
  return d.length === 10 && /^\d{10}$/.test(v.replace(/-/g, "")) ? `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}` : v;
}

const TTL_MS = 5 * 60 * 1000;
type BrandCache = Map<string, { brand: CompanyBrand; at: number }>;
const g = globalThis as unknown as { __mcmCompanyBrand?: BrandCache };
const cache: BrandCache = g.__mcmCompanyBrand ?? (g.__mcmCompanyBrand = new Map());

async function loadBrand(tenantId: string): Promise<CompanyBrand> {
  const db = await getDb();
  const [profile] = rowsToObjects(
    await db.exec(
      // 그 회사 행만 — 회사별 키 전환(MT-3)·RLS(MT-4) 전에는 'default' 행이 KESI 것이므로 회사 열로 거른다.
      "SELECT company_name, ceo_name, biz_reg_no, address, phone, fax, email, website FROM company_profile WHERE profile_id = 'default' AND tenant_id = $1",
      [tenantId],
    ),
  );
  const [tenant] = rowsToObjects(await db.exec("SELECT legal_name, display_name, biz_reg_no FROM tenants WHERE tenant_id = $1", [tenantId]));
  const legal = s(profile?.company_name) || s(tenant?.legal_name) || s(tenant?.display_name);
  const address = s(profile?.address);
  return {
    tenantId,
    ...corpNameForms(legal),
    nameEn: "",
    ceo: s(profile?.ceo_name),
    address,
    addressAgreement: address,
    addressQuote: address,
    addressQuoteHead: address,
    bizNo: bizNoText(s(profile?.biz_reg_no) || s(tenant?.biz_reg_no)),
    phone: s(profile?.phone),
    fax: s(profile?.fax),
    contactEmail: s(profile?.email),
    homepage: s(profile?.website),
  };
}

export async function getCompanyBrandFor(tenantId: string): Promise<CompanyBrand> {
  if (tenantId === DEFAULT_TENANT_ID) return KESI_BRAND;
  const hit = cache.get(tenantId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.brand;
  const brand = await loadBrand(tenantId);
  cache.set(tenantId, { brand, at: Date.now() });
  return brand;
}

/** 지금 회사 문맥(요청 토큰 또는 runWithTenant)의 표기. */
export async function getCompanyBrand(): Promise<CompanyBrand> {
  return getCompanyBrandFor(await resolveTenantId());
}

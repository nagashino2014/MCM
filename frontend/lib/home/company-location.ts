/**
 * 날씨 위젯 기본 위치 — 위치 권한이 없을 때 쓰는 "우리 회사" 좌표(멀티 테넌트 MT-5).
 *
 * - KESI: null — 화면이 지금 쓰는 본사 좌표(서울 금천구) 상수를 그대로 쓴다(동작 변화 없음).
 * - 다른 회사: 회사 프로필 주소를 카카오 로컬로 지오코딩한 좌표와 "시도 시군구" 라벨.
 *   주소가 없거나 키가 없거나 지오코딩이 실패하면 null(화면은 기존 기본 위치).
 * 같은 회사·같은 주소는 하루 동안 다시 조회하지 않는다(실패도 1시간 기억 — 카카오 호출 폭주 방지).
 */

import { geocode } from "@/lib/assets/distance";
import { getCompanyBrandFor } from "@/lib/company/brand";
import { DEFAULT_TENANT_ID } from "@/lib/tenant/context";
import { resolveTenantId } from "@/lib/tenant/request-tenant";

export interface CompanyLocation {
  lat: number;
  lon: number;
  label: string;
}

const OK_TTL_MS = 24 * 3600 * 1000;
const FAIL_TTL_MS = 3600 * 1000;
type LocCache = Map<string, { address: string; loc: CompanyLocation | null; at: number }>;
const g = globalThis as unknown as { __mcmCompanyLocation?: LocCache };
const cache: LocCache = g.__mcmCompanyLocation ?? (g.__mcmCompanyLocation = new Map());

/** "서울특별시 금천구 가산디지털1로 100 …" → "서울특별시 금천구"(앞 두 마디, 괄호 앞까지). */
export function addressRegionLabel(address: string): string {
  const words = address.replace(/\(.*$/, "").trim().split(/\s+/).filter(Boolean);
  return words.slice(0, 2).join(" ");
}

export async function companyLocationFor(tenantId: string): Promise<CompanyLocation | null> {
  if (tenantId === DEFAULT_TENANT_ID || !process.env.KAKAO_REST_API_KEY) return null;
  const address = (await getCompanyBrandFor(tenantId)).address.trim();
  if (!address) return null;
  const hit = cache.get(tenantId);
  if (hit && hit.address === address && Date.now() - hit.at < (hit.loc ? OK_TTL_MS : FAIL_TTL_MS)) return hit.loc;
  let loc: CompanyLocation | null = null;
  try {
    const geo = await geocode(address.replace(/\(.*$/, "").trim());
    const lat = Number(geo?.coord.y);
    const lon = Number(geo?.coord.x);
    if (geo && Number.isFinite(lat) && Number.isFinite(lon)) loc = { lat, lon, label: addressRegionLabel(address) };
  } catch {
    loc = null;
  }
  cache.set(tenantId, { address, loc, at: Date.now() });
  return loc;
}

/** 지금 회사 문맥(요청 토큰)의 기본 위치. */
export async function companyLocation(): Promise<CompanyLocation | null> {
  return companyLocationFor(await resolveTenantId());
}

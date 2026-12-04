/**
 * 회사별 기능 스위치 조회 — tenant_features(384). 목록·경로·권한키 대응은 config/tenant-features.ts.
 * 행이 없으면 켜짐. 1분 캐시(회사별) — 값을 바꾸면 최대 1분 뒤 서버 판정에, 다시 로그인하면 메뉴에 반영된다.
 */

import { getDb, rowsToObjects } from "@/lib/db";
import { TENANT_FEATURE_KEYS } from "@/config/tenant-features";
import { runWithTenant } from "./context";
import { resolveTenantId } from "./request-tenant";

const TTL_MS = 60 * 1000;
type FeatureCache = Map<string, { off: string[]; at: number }>;
const globalForFeatures = globalThis as unknown as { __mcmTenantFeatures?: FeatureCache };
const cache: FeatureCache = globalForFeatures.__mcmTenantFeatures ?? (globalForFeatures.__mcmTenantFeatures = new Map());

/** 회사가 끈 기능 키(목록 순서). 표가 없는 DB(384 이전)는 전부 켜짐. */
export async function disabledFeaturesFor(tenantId: string): Promise<string[]> {
  const hit = cache.get(tenantId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.off;
  let rows: Array<Record<string, unknown>> = [];
  try {
    rows = await runWithTenant(tenantId, async () =>
      rowsToObjects(
        await (await getDb()).exec("SELECT feature_key, enabled FROM tenant_features WHERE tenant_id = $1", [tenantId]),
      ),
    );
  } catch (err) {
    if ((err as { code?: string })?.code !== "42P01") throw err;
  }
  const offSet = new Set(rows.filter((r) => r.enabled === false).map((r) => String(r.feature_key)));
  const off = TENANT_FEATURE_KEYS.filter((k) => offSet.has(k));
  cache.set(tenantId, { off, at: Date.now() });
  return off;
}

/** 지금 회사 문맥(요청 토큰 또는 runWithTenant)의 끈 기능. */
export async function currentDisabledFeatures(): Promise<string[]> {
  return disabledFeaturesFor(await resolveTenantId());
}

export async function isFeatureEnabledFor(tenantId: string, featureKey: string): Promise<boolean> {
  return !(await disabledFeaturesFor(tenantId)).includes(featureKey);
}

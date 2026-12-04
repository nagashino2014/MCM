/**
 * 회사(테넌트) 문맥 — 멀티 테넌트 MT-2(docs/multi-tenant-ecocnm-blueprint.md §4).
 *
 * - 요청 처리 중의 회사는 로그인 토큰(웹 JWT 쿠키·모바일 Bearer)의 tenantId 로 정해지고,
 *   세션이 없는 코드(내부 틱·배치·로그인 처리)는 runWithTenant() 안에서 DB 를 쓴다.
 * - lib/db.ts 가 이 값을 DB 세션 변수(app.tenant_id·app.group_id)로 옮긴다. RLS 는 MT-4 에서 켠다.
 * - Node 런타임 전용(AsyncLocalStorage). edge(middleware)에서 import 하지 않는다.
 */

import { AsyncLocalStorage } from "node:async_hooks";

/** 기존 단일 회사 시절의 모든 데이터가 속한 회사(383 열 기본값과 같음). */
export const DEFAULT_TENANT_ID = "kesi";
/** DEFAULT_TENANT_ID 가 속한 그룹(383 그룹 공유 열 기본값과 같음). */
export const DEFAULT_GROUP_ID = "kesi-group";

/** tenants.tenant_id CHECK 제약(383)과 같은 규칙. */
const TENANT_ID_RE = /^[a-z][a-z0-9-]{1,31}$/;

export function isValidTenantId(value: unknown): value is string {
  return typeof value === "string" && TENANT_ID_RE.test(value);
}

type TenantStore = { tenantId: string };

// Next 는 라우트·instrumentation 을 서로 다른 번들로 만들 수 있어 모듈이 두 벌 생길 수 있다.
// 문맥 저장소는 프로세스에 하나만 있어야 하므로 전역에 둔다.
const globalForTenant = globalThis as unknown as { __mcmTenantAls?: AsyncLocalStorage<TenantStore> };
const als: AsyncLocalStorage<TenantStore> =
  globalForTenant.__mcmTenantAls ?? (globalForTenant.__mcmTenantAls = new AsyncLocalStorage<TenantStore>());

/** fn 안의 DB 사용을 tenantId 회사로 고정한다. 바깥 문맥(요청 세션 포함)보다 우선한다. */
export function runWithTenant<T>(tenantId: string, fn: () => T): T {
  if (!isValidTenantId(tenantId)) throw new Error(`잘못된 회사 식별자: ${String(tenantId)}`);
  return als.run({ tenantId }, fn);
}

/** runWithTenant 로 지정된 회사. 지정이 없으면 null(요청 세션 판정은 request-tenant.ts). */
export function explicitTenantId(): string | null {
  return als.getStore()?.tenantId ?? null;
}

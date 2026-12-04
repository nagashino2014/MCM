/**
 * 지금 실행 중인 코드의 회사(테넌트) 판정 — lib/db.ts 가 DB 연결을 내줄 때마다 부른다.
 *
 * 순서(docs/multi-tenant-ecocnm-blueprint.md MT-2):
 *  ① runWithTenant() 로 지정된 회사
 *  ② 요청 중이면 로그인 토큰의 tenantId — 모바일 Bearer 우선, 아니면 웹 세션 쿠키.
 *     tenantId 가 없는 옛 토큰(MT-2 배포 전 발급)은 DEFAULT_TENANT_ID(1회 보강과 같은 취급).
 *  ③ 둘 다 없으면 경고 로그 + DEFAULT_TENANT_ID. MT-4(엄격 RLS) 전에 경고가 0 이 되도록 누락 경로를 고친다.
 *
 * 토큰 해독 결과는 토큰 문자열 단위로 기억해 같은 요청·같은 사용자의 반복 조회 비용을 없앤다.
 * DB 를 조회하지 않는다(DB 계층이 부르므로 순환 금지).
 */

import { DEFAULT_TENANT_ID, explicitTenantId, isValidTenantId } from "./context";
import { verifyAccessToken } from "@/lib/auth/mobile-token";

const MAX_CACHE = 500;
const WEB_COOKIE = "authjs.session-token";
const SECURE_WEB_COOKIE = "__Secure-authjs.session-token";

type ResolveCache = { tokens: Map<string, string | null>; warned: Set<string> };
const globalForResolve = globalThis as unknown as { __mcmTenantResolve?: ResolveCache };
const cache: ResolveCache =
  globalForResolve.__mcmTenantResolve ?? (globalForResolve.__mcmTenantResolve = { tokens: new Map(), warned: new Set() });

function remember(key: string, value: string | null): string | null {
  if (cache.tokens.size >= MAX_CACHE) {
    const oldest = cache.tokens.keys().next().value;
    if (oldest !== undefined) cache.tokens.delete(oldest);
  }
  cache.tokens.set(key, value);
  return value;
}

/** 토큰에 실린 회사. 토큰은 유효한데 회사가 없으면(옛 토큰) DEFAULT, 토큰이 무효면 null. */
function tenantFromClaim(raw: unknown): string {
  return isValidTenantId(raw) ? raw : DEFAULT_TENANT_ID;
}

async function tenantFromBearer(token: string): Promise<string | null> {
  const key = "b:" + token;
  if (cache.tokens.has(key)) return cache.tokens.get(key) ?? null;
  const claims = await verifyAccessToken(token);
  return remember(key, claims ? tenantFromClaim(claims.tenantId) : null);
}

async function tenantFromCookie(h: Headers): Promise<string | null> {
  const cookieHeader = h.get("cookie") ?? "";
  if (!cookieHeader.includes(WEB_COOKIE)) return null;
  const key = "c:" + cookieHeader;
  if (cache.tokens.has(key)) return cache.tokens.get(key) ?? null;
  const secret = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET;
  if (!secret) return null;
  const secureCookie = cookieHeader.includes(SECURE_WEB_COOKIE);
  const { getToken } = await import("next-auth/jwt");
  // Authorization 헤더는 넘기지 않는다(getToken 은 쿠키가 없으면 Bearer 를 웹 토큰으로 해독하려 한다).
  const token = await getToken({
    req: { headers: new Headers({ cookie: cookieHeader }) },
    secret,
    secureCookie,
    salt: secureCookie ? SECURE_WEB_COOKIE : WEB_COOKIE,
  });
  return remember(key, token ? tenantFromClaim((token as Record<string, unknown>).tenantId) : null);
}

/** 요청 범위 밖이면 null. next/headers 는 요청 밖·배치 번들에서 던지므로 잡아서 null 로 둔다. */
async function requestHeaders(): Promise<Headers | null> {
  try {
    const { headers } = await import("next/headers");
    return (await headers()) as unknown as Headers;
  } catch {
    return null;
  }
}

/** 경고는 호출 위치별로 프로세스당 1회만 남긴다(로그 폭주 방지). */
function warnMissing(kind: "no-request" | "no-session"): void {
  const frames = (new Error().stack ?? "").split("\n").slice(1).map((s) => s.trim());
  const site =
    frames.find((f) => !/lib[\\/](tenant|db)|node:|node_modules[\\/](?!.*\.next)/.test(f) && /app[\\/]|lib[\\/]|scripts[\\/]|\.next[\\/]/.test(f)) ??
    frames[3] ??
    "(unknown)";
  const key = kind + "|" + site;
  if (cache.warned.has(key) || cache.warned.size > 300) return;
  cache.warned.add(key);
  console.warn(`[tenant] 회사 문맥 없음(${kind}) → '${DEFAULT_TENANT_ID}' 대체: ${site}`);
}

export async function resolveTenantId(): Promise<string> {
  const explicit = explicitTenantId();
  if (explicit) return explicit;

  const h = await requestHeaders();
  if (!h) {
    warnMissing("no-request");
    return DEFAULT_TENANT_ID;
  }
  const fromToken = await tenantFromRequestHeaders(h);
  if (fromToken) return fromToken;
  warnMissing("no-session");
  return DEFAULT_TENANT_ID;
}

/** 요청 헤더의 로그인 토큰(모바일 Bearer 우선, 웹 세션 쿠키)에 실린 회사. 유효한 토큰이 없으면 null. */
export async function tenantFromRequestHeaders(h: Headers): Promise<string | null> {
  try {
    const authz = h.get("authorization");
    if (authz && authz.toLowerCase().startsWith("bearer ")) {
      const fromBearer = await tenantFromBearer(authz.slice(7).trim());
      if (fromBearer) return fromBearer;
    }
    return await tenantFromCookie(h);
  } catch (err) {
    console.warn("[tenant] 토큰 해독 실패: " + (err as Error).message);
    return null;
  }
}

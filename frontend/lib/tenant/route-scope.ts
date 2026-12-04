/**
 * 세션 없는 라우트(내부 틱·수집 반입구·로그인 전 공개 라우트)의 회사 문맥 — 멀티 테넌트 MT-2.
 *
 * - perTenantTick: 활성 회사마다 한 번씩 핸들러를 실행한다. 한 회사의 실패가 다른 회사를 막지 않는다.
 *   회사가 하나뿐이면 응답은 그 회사의 응답 그대로(기존 호출부·로그와 같은 모양).
 * - fixedTenantRoute: 특정 회사로 고정해 실행(KESI 전용 수집 반입구, MT-5 전의 로그인 전 공개 라우트).
 */

import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { DEFAULT_TENANT_ID, explicitTenantId, runWithTenant } from "./context";
import { featureOfTick } from "@/config/tenant-features";
import { isFeatureEnabledFor } from "./features";

type Handler<R extends Request, A extends unknown[]> = (req: R, ...rest: A) => Promise<Response> | Response;

/** 상태가 active 인 회사(정렬 순서). tenants 는 플랫폼 표라 어느 회사 문맥에서 읽어도 같다. */
export async function listActiveTenantIds(): Promise<string[]> {
  return runWithTenant(DEFAULT_TENANT_ID, async () => {
    const db = await getDb();
    const r = await db.exec("SELECT tenant_id FROM tenants WHERE status = 'active' ORDER BY sort_order, tenant_id");
    const ids = (r[0]?.values ?? []).map((row) => String(row[0]));
    return ids.length ? ids : [DEFAULT_TENANT_ID];
  });
}

type TickMarks = Map<string, string>;
const gMarks = globalThis as unknown as { __mcmTickMarks?: TickMarks };
const tickMarks: TickMarks = gMarks.__mcmTickMarks ?? (gMarks.__mcmTickMarks = new Map());

/**
 * 틱의 "이번 주기에 처리함" 표시 — 회사별. perTenantTick 안에서 부른다.
 * 프로세스 전역 값 하나로 두면 회사가 둘일 때 두 번째 회사가 "이미 처리함"으로 건너뛰어진다.
 */
export function tenantTickMark(name: string): { get(): string | undefined; set(value: string | undefined): void } {
  const key = () => `${name}|${explicitTenantId() ?? DEFAULT_TENANT_ID}`;
  return {
    get: () => tickMarks.get(key()),
    set: (value) => {
      if (value === undefined) tickMarks.delete(key());
      else tickMarks.set(key(), value);
    },
  };
}

export function fixedTenantRoute<R extends Request, A extends unknown[]>(tenantId: string, handler: Handler<R, A>): Handler<R, A> {
  return (req: R, ...rest: A) => runWithTenant(tenantId, () => handler(req, ...rest));
}

/** 내부 틱 공통 비밀 헤더. 맞지 않으면 회사 목록 조회(DB 깨우기) 전에 돌려보낸다 — 각 핸들러도 같은 검사를 한다. */
function cronKeyMatches(req: Request): boolean {
  const secret = process.env.AUTH_SECRET ?? "";
  return !!secret && (req.headers.get("x-cron-key") ?? "") === secret;
}

export function perTenantTick<R extends Request, A extends unknown[]>(tag: string, handler: Handler<R, A>): Handler<R, A> {
  return async (req: R, ...rest: A) => {
    if (!cronKeyMatches(req)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
    let tenantIds: string[];
    try {
      tenantIds = await listActiveTenantIds();
      // 이 틱이 속한 기능을 끈 회사는 건너뛴다(384).
      const feature = featureOfTick(tag);
      if (feature) {
        const on = await Promise.all(tenantIds.map((t) => isFeatureEnabledFor(t, feature)));
        tenantIds = tenantIds.filter((_, i) => on[i]);
        if (tenantIds.length === 0) return NextResponse.json({ skipped: `feature ${feature} off` });
      }
    } catch (err) {
      console.error(`[${tag}] 회사 목록 조회 실패`, err);
      return NextResponse.json({ error: "tenant list unavailable" }, { status: 500 });
    }
    if (tenantIds.length === 1) {
      return runWithTenant(tenantIds[0], () => handler(req, ...rest));
    }
    const results: Record<string, unknown> = {};
    let status = 200;
    for (const tenantId of tenantIds) {
      try {
        // 본문은 한 번만 읽히므로 회사마다 복제본을 넘긴다.
        const copy = (req instanceof NextRequest ? new NextRequest(req.clone()) : req.clone()) as R;
        const res = await runWithTenant(tenantId, () => handler(copy, ...rest));
        status = Math.max(status, res.status);
        results[tenantId] = await res.json().catch(() => ({ status: res.status }));
      } catch (err) {
        console.error(`[${tag}] ${tenantId} 실패`, err);
        status = 500;
        results[tenantId] = { error: err instanceof Error ? err.message : String(err) };
      }
    }
    return NextResponse.json({ tenants: results }, { status });
  };
}

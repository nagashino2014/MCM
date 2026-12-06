import { NextRequest, NextResponse } from "next/server";
import { findLoginId } from "@/lib/auth/self-service";
import { clientIpFrom } from "@/lib/auth/login-throttle";
import { runWithTenant } from "@/lib/tenant/context";
import { resolveLoginTenant } from "@/lib/tenant/login-tenants";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST: 아이디(사번) 찾기 — body: { name, email, tenantId? }. 일치 시 등록 이메일로 사번 발송(항상 동일 응답 — 열거 방지).
// 회사 문맥(멀티 테넌트 MT-5): 화면에서 고른 회사에서 찾는다. 값이 없으면 기존 회사, 목록에 없는 회사면 찾지 않고 같은 응답.
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as { name?: string; email?: string; tenantId?: string };
    const tenantId = await resolveLoginTenant(body.tenantId);
    if (tenantId) await runWithTenant(tenantId, () => findLoginId(String(body.name ?? ""), String(body.email ?? ""), clientIpFrom(req)));
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[find-id] 실패", err);
    return NextResponse.json({ ok: true }); // 실패도 동일 응답
  }
}


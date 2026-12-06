import { NextRequest, NextResponse } from "next/server";
import { requestPasswordReset } from "@/lib/auth/self-service";
import { clientIpFrom } from "@/lib/auth/login-throttle";
import { runWithTenant } from "@/lib/tenant/context";
import { resolveLoginTenant } from "@/lib/tenant/login-tenants";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST: 비밀번호 재설정 요청 — body: { loginId, email, tenantId? }. 일치 시 재설정 링크 발송(항상 동일 응답).
// 회사 문맥(멀티 테넌트 MT-5): 화면에서 고른 회사에서 찾고, 재설정 링크에 그 회사를 싣는다. 목록에 없는 회사면 찾지 않고 같은 응답.
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as { loginId?: string; email?: string; tenantId?: string };
    const tenantId = await resolveLoginTenant(body.tenantId);
    if (tenantId) await runWithTenant(tenantId, () => requestPasswordReset(String(body.loginId ?? ""), String(body.email ?? ""), clientIpFrom(req), tenantId));
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[reset-request] 실패", err);
    return NextResponse.json({ ok: true });
  }
}


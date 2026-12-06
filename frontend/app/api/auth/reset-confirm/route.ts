import { NextRequest, NextResponse } from "next/server";
import { confirmPasswordReset } from "@/lib/auth/self-service";
import { runWithTenant } from "@/lib/tenant/context";
import { resolveLoginTenant } from "@/lib/tenant/login-tenants";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST: 비밀번호 재설정 확정 — body: { token, password, tenantId? }.
// 회사 문맥(멀티 테넌트 MT-5): 재설정 링크에 실린 회사(?tenant=)에서 토큰을 찾는다. 값이 없는 옛 링크는 기존 회사.
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as { token?: string; password?: string; tenantId?: string };
    const tenantId = await resolveLoginTenant(body.tenantId);
    if (!tenantId) return NextResponse.json({ error: "유효하지 않은 링크입니다. 다시 요청해 주세요." }, { status: 400 });
    const res = await runWithTenant(tenantId, () => confirmPasswordReset(String(body.token ?? ""), String(body.password ?? "")));
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: 400 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[reset-confirm] 실패", err);
    return NextResponse.json({ error: "처리 중 오류가 발생했습니다." }, { status: 500 });
  }
}

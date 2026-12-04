import { NextRequest, NextResponse } from "next/server";
import { confirmPasswordReset } from "@/lib/auth/self-service";
import { DEFAULT_TENANT_ID } from "@/lib/tenant/context";
import { fixedTenantRoute } from "@/lib/tenant/route-scope";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST: 비밀번호 재설정 확정 — body: { token, password }.
async function handlePOST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as { token?: string; password?: string };
    const res = await confirmPasswordReset(String(body.token ?? ""), String(body.password ?? ""));
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: 400 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[reset-confirm] 실패", err);
    return NextResponse.json({ error: "처리 중 오류가 발생했습니다." }, { status: 500 });
  }
}

// 회사 문맥(멀티 테넌트 MT-2): 비밀번호 재설정 확정 — MT-5 에서 재설정 링크의 회사를 쓴다. 그 전까지 기존 회사로 고정.
export const POST = fixedTenantRoute(DEFAULT_TENANT_ID, handlePOST);

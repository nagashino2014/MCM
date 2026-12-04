import { NextRequest, NextResponse } from "next/server";
import { requestPasswordReset } from "@/lib/auth/self-service";
import { clientIpFrom } from "@/lib/auth/login-throttle";
import { DEFAULT_TENANT_ID } from "@/lib/tenant/context";
import { fixedTenantRoute } from "@/lib/tenant/route-scope";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST: 비밀번호 재설정 요청 — body: { loginId, email }. 일치 시 재설정 링크 발송(항상 동일 응답).
async function handlePOST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as { loginId?: string; email?: string };
    await requestPasswordReset(String(body.loginId ?? ""), String(body.email ?? ""), clientIpFrom(req));
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[reset-request] 실패", err);
    return NextResponse.json({ ok: true });
  }
}

// 회사 문맥(멀티 테넌트 MT-2): 비밀번호 재설정 요청 — MT-5 에서 로그인 화면의 회사 선택값을 받는다. 그 전까지 기존 회사로 고정.
export const POST = fixedTenantRoute(DEFAULT_TENANT_ID, handlePOST);

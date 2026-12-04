import { NextRequest, NextResponse } from "next/server";
import { findLoginId } from "@/lib/auth/self-service";
import { clientIpFrom } from "@/lib/auth/login-throttle";
import { DEFAULT_TENANT_ID } from "@/lib/tenant/context";
import { fixedTenantRoute } from "@/lib/tenant/route-scope";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST: 아이디(사번) 찾기 — body: { name, email }. 일치 시 등록 이메일로 사번 발송(항상 동일 응답 — 열거 방지).
async function handlePOST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as { name?: string; email?: string };
    await findLoginId(String(body.name ?? ""), String(body.email ?? ""), clientIpFrom(req));
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[find-id] 실패", err);
    return NextResponse.json({ ok: true }); // 실패도 동일 응답
  }
}

// 회사 문맥(멀티 테넌트 MT-2): 아이디 찾기 — MT-5 에서 로그인 화면의 회사 선택값을 받는다. 그 전까지 기존 회사로 고정.
export const POST = fixedTenantRoute(DEFAULT_TENANT_ID, handlePOST);

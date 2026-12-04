import { NextRequest, NextResponse } from "next/server";
import { verifyRefreshToken, signAccessToken, signRefreshToken } from "@/lib/auth/mobile-token";
import { authErrorToResponse } from "@/lib/auth/guards";
import { findUserByIdStrict } from "@/lib/auth/users";
import { runWithTenant } from "@/lib/tenant/context";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 모바일 토큰 갱신 — refresh 토큰으로 새 access(+회전된 refresh) 발급.
 * body: { refreshToken: string }
 * 200: { accessToken, refreshToken }
 * 401: refresh 무효/만료 또는 계정 비활성. 503: DB 일시 장애(앱은 토큰을 유지하고 재시도).
 *
 * ⚠ 발급 전 findUserByIdStrict 로 status/role 을 DB 재확인한다 — 정지·삭제된 계정이
 *    토큰 만료까지 유효해지는 문제를 차단(access TTL 60분 + refresh 시 재확인).
 *    strict 인 이유: DB 일시 장애(Aurora resume 창)를 401 로 응답하면 앱이 세션 만료로
 *    오인해 멀쩡한 refresh 토큰을 폐기한다(2026-08-17 실측).
 */
export async function POST(req: NextRequest) {
  let body: { refreshToken?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }

  const token = String(body.refreshToken ?? "");
  if (!token) {
    return NextResponse.json({ error: "refreshToken이 필요합니다." }, { status: 400 });
  }

  const decoded = await verifyRefreshToken(token);
  if (!decoded) {
    return NextResponse.json({ error: "유효하지 않은 refresh 토큰입니다." }, { status: 401 });
  }

  let fresh;
  try {
    // refresh 토큰의 회사로 재확인(tid 없는 옛 토큰은 기존 회사) — 요청에 access 토큰이 없어 문맥을 직접 준다.
    fresh = await runWithTenant(decoded.tenantId, () => findUserByIdStrict(decoded.userId));
  } catch (err) {
    return authErrorToResponse(err); // 503 — DB 일시 장애
  }
  if (!fresh || fresh.status !== "active") {
    return NextResponse.json({ error: "접근할 수 없는 계정입니다." }, { status: 401 });
  }

  const [accessToken, refreshToken] = await Promise.all([
    signAccessToken({
      userId: fresh.userId,
      email: fresh.email,
      name: fresh.name,
      role: fresh.role,
      status: fresh.status,
      mustChangePassword: fresh.mustChangePassword,
      tenantId: decoded.tenantId,
    }),
    signRefreshToken(fresh.userId, decoded.tenantId), // 회전(rotation): 매 갱신마다 새 refresh
  ]);

  return NextResponse.json({ accessToken, refreshToken });
}

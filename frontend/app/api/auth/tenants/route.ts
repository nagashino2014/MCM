import { NextResponse } from "next/server";
import { findHiddenLoginTenant, listLoginTenants } from "@/lib/tenant/login-tenants";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET: 로그인 화면의 회사 목록(공개 — 로그인 전). 회사 ID·표시 이름만 내준다(사업자번호 등은 내주지 않음). 멀티 테넌트 MT-5.
// ?tenant=<회사>: 회사를 지정한 링크(개설 직후 숨김 회사의 관리자 로그인)면 그 회사를 목록 끝에 더하고 selected 로 알려 준다.
export async function GET(req: Request) {
  try {
    const tenants = await listLoginTenants();
    const requested = new URL(req.url).searchParams.get("tenant");
    const hidden = requested ? await findHiddenLoginTenant(requested) : null;
    const selected = hidden?.tenantId ?? (requested && tenants.some((t) => t.tenantId === requested) ? requested : null);
    return NextResponse.json(
      { tenants: hidden ? [...tenants, hidden] : tenants, selected },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("[auth/tenants] 실패", err);
    // 목록을 못 읽어도 로그인 화면은 열린다(회사 값 없이 보내면 서버가 기존 회사로 본다).
    return NextResponse.json({ tenants: [], selected: null }, { headers: { "Cache-Control": "no-store" } });
  }
}

import { NextResponse } from "next/server";
import { listLoginTenants } from "@/lib/tenant/login-tenants";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET: 로그인 화면의 회사 목록(공개 — 로그인 전). 회사 ID·표시 이름만 내준다(사업자번호 등은 내주지 않음). 멀티 테넌트 MT-5.
export async function GET() {
  try {
    const tenants = await listLoginTenants();
    return NextResponse.json({ tenants }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[auth/tenants] 실패", err);
    // 목록을 못 읽어도 로그인 화면은 열린다(회사 값 없이 보내면 서버가 기존 회사로 본다).
    return NextResponse.json({ tenants: [] }, { headers: { "Cache-Control": "no-store" } });
  }
}

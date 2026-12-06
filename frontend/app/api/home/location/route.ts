import { NextResponse } from "next/server";
import { authErrorToResponse, requireSession } from "@/lib/auth/guards";
import { companyLocation } from "@/lib/home/company-location";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 홈 날씨 위젯 기본 위치 — 위치 권한이 없을 때 쓰는 회사 좌표(멀티 테넌트 MT-5).
 * 응답: { location: { lat, lon, label } | null } — null 이면 화면의 기존 기본 위치(KESI 본사)를 쓴다.
 */
export async function GET() {
  try {
    await requireSession();
    return NextResponse.json({ location: await companyLocation() });
  } catch (err) {
    return authErrorToResponse(err);
  }
}

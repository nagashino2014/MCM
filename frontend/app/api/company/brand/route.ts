// 로그인한 회사의 표기(상호·대표자·주소·전화 등) — 화면이 문서 기본값으로 쓴다(멀티 테넌트 MT-2).
// 회사 프로필 화면(/admin/company-profile)과 달리 세션만 요구한다 — 공문·차량 등 작성 화면 공용.

import { NextResponse } from "next/server";
import { authErrorToResponse, requireAuthenticated } from "@/lib/auth/guards";
import { getCompanyBrand } from "@/lib/company/brand";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await requireAuthenticated();
    return NextResponse.json(await getCompanyBrand());
  } catch (err) {
    return authErrorToResponse(err);
  }
}

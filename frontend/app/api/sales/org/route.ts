import { NextResponse } from "next/server";
import { authErrorToResponse, requirePermission } from "@/lib/auth/guards";
import { listOrganizationSnapshot } from "@/lib/admin/organization";
import { appendGroupCompanies, listOtherGroupMembers } from "@/lib/tenant/group-directory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 영업 스케쥴 담당인력 지정용 조직도 스냅샷. 영업 담당자(sales.view)도 접근 가능.
// 영업건은 그룹 공유라 다른 그룹사 직원도 담당·참여자로 고를 수 있게 "그룹사" 묶음을 붙인다(멀티 테넌트 §3-4).
export async function GET() {
  try {
    await requirePermission("sales.view");
    const [snapshot, members] = await Promise.all([listOrganizationSnapshot(), listOtherGroupMembers()]);
    return NextResponse.json(appendGroupCompanies(snapshot, members));
  } catch (err) {
    return authErrorToResponse(err);
  }
}

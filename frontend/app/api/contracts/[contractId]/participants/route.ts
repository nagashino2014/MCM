import { NextRequest, NextResponse } from "next/server";
import { authErrorToResponse, requirePermission } from "@/lib/auth/guards";
import { recordAuditLog } from "@/lib/auth/audit";
import { primaryDeptIdsOf, requireContractEditOrClaim } from "@/lib/auth/contract-claim";
import {
  listContractParticipants,
  saveContractParticipants,
  type ServiceParticipantInput,
} from "@/lib/staffing/participants";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ contractId: string }>;
}

export async function GET(_: NextRequest, ctx: RouteContext) {
  try {
    const { contractId } = await ctx.params;
    await requirePermission("contract.view", { target: { contractId } });
    return NextResponse.json({ participants: await listContractParticipants(contractId) });
  } catch (err) {
    return authErrorToResponse(err);
  }
}

export async function PUT(req: NextRequest, ctx: RouteContext) {
  try {
    const { contractId } = await ctx.params;
    const body = (await req.json()) as { participants?: ServiceParticipantInput[] };
    const items = Array.isArray(body.participants) ? body.participants : [];
    // 미배정 계약은 부서장이 자기 부서원을 넣는 저장에 한해 허용(contract-claim.ts).
    const actor = await requireContractEditOrClaim(contractId, () =>
      primaryDeptIdsOf(items.map((p) => String(p?.employeeId ?? "")))
    );
    await saveContractParticipants(contractId, items);
    await recordAuditLog({
      actorUserId: actor.userId,
      action: "contract_update",
      targetTable: "service_participants",
      targetId: contractId,
      after: { count: items.length },
    });
    return NextResponse.json({ participants: await listContractParticipants(contractId) });
  } catch (err) {
    return authErrorToResponse(err);
  }
}

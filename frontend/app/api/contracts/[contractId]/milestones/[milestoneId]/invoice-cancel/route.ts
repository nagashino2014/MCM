import { NextRequest, NextResponse } from "next/server";
import { authErrorToResponse, requirePermission } from "@/lib/auth/guards";
import { hasPermission } from "@/lib/auth/rbac";
import { buildCancelPlan, cancelStageInvoice, type CancelRequest } from "@/lib/barobill/invoice-cancel";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ contractId: string; milestoneId: string }>;
}

/**
 * 계산서 발행 취소(2026-12-31 — 이전에는 앱 표시만 바꿨다).
 * GET  : 이 단계 계산서의 바로빌 상태를 읽어 무엇을 할 수 있는지 알려 준다(변경 없음).
 * POST : cancel — 국세청 전송 전이면 바로빌에 발행 취소를 보내고, 성공이 확인된 뒤에만 앱 기록을 되돌린다.
 *        handled_outside — 전송분을 홈택스·바로빌에서 직접 처리한 경우 앱 기록만 맞춘다.
 *        app_only — 바로빌로 발행하지 않은(직접 등록한) 계산서. 바로빌에는 아무것도 보내지 않는다.
 */
export async function GET(_req: NextRequest, ctx: RouteContext) {
  try {
    const { contractId, milestoneId } = await ctx.params;
    const actor = await requirePermission("contract.edit", { target: { contractId } });
    const [plan, canSend] = await Promise.all([
      buildCancelPlan(contractId, milestoneId),
      hasPermission(actor.userId, "taxinvoice.issue"),
    ]);
    return NextResponse.json({ plan, canSend });
  } catch (err) {
    return authErrorToResponse(err);
  }
}

export async function POST(req: NextRequest, ctx: RouteContext) {
  try {
    const { contractId, milestoneId } = await ctx.params;
    const actor = await requirePermission("contract.edit", { target: { contractId } });
    const request = parseRequest(await req.json().catch(() => null));
    if (!request) return NextResponse.json({ error: "요청이 올바르지 않습니다. 화면을 새로고침한 뒤 다시 시도해 주세요." }, { status: 400 });
    const canSend = await hasPermission(actor.userId, "taxinvoice.issue");
    return NextResponse.json({ ok: true, ...(await cancelStageInvoice(contractId, milestoneId, request, { userId: actor.userId, canSend })) });
  } catch (err) {
    return authErrorToResponse(err);
  }
}

function parseRequest(raw: unknown): CancelRequest | null {
  const body = (raw ?? {}) as { action?: unknown; invoiceId?: unknown };
  if (body.action === "app_only") return { action: "app_only" };
  if ((body.action === "cancel" || body.action === "handled_outside") && typeof body.invoiceId === "string" && body.invoiceId) {
    return { action: body.action, invoiceId: body.invoiceId };
  }
  return null;
}

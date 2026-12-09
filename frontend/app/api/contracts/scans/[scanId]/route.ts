import { NextRequest, NextResponse } from "next/server";
import { authErrorToResponse, requirePermission } from "@/lib/auth/guards";
import { closeScan, readScanFile } from "@/lib/contracts/scan-inbox";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ scanId: string }>;
}

/** 내 스캔 PDF 원본 — 신규 계약 모달이 받아 계약서 PDF 칸에 넣는다. */
export async function GET(_req: NextRequest, ctx: RouteContext) {
  try {
    const actor = await requirePermission("contract.edit", { fallbackRoles: ["editor"] });
    const { scanId } = await ctx.params;
    const found = await readScanFile(actor.userId, scanId);
    if (!found) return NextResponse.json({ error: "스캔 파일을 찾을 수 없습니다." }, { status: 404 });
    return new NextResponse(new Uint8Array(found.data), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Length": String(found.data.length),
        "Content-Disposition": `inline; filename="scan.pdf"; filename*=UTF-8''${encodeURIComponent(found.item.filename)}`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    return authErrorToResponse(err);
  }
}

/** 계약 등록에 쓴 스캔으로 표시(원본 파일은 계약 문서로 이미 올라갔으므로 지운다). */
export async function PATCH(req: NextRequest, ctx: RouteContext) {
  try {
    const actor = await requirePermission("contract.edit", { fallbackRoles: ["editor"] });
    const { scanId } = await ctx.params;
    const body = (await req.json().catch(() => ({}))) as { contractId?: string };
    const contractId = String(body.contractId ?? "").trim();
    if (!contractId) return NextResponse.json({ error: "계약 ID 가 필요합니다." }, { status: 400 });
    const changed = await closeScan(actor.userId, scanId, { status: "used", contractId });
    return NextResponse.json({ ok: changed });
  } catch (err) {
    return authErrorToResponse(err);
  }
}

/** 스캔 버리기 — 잘못 스캔했거나 계약서가 아닌 문서. */
export async function DELETE(_req: NextRequest, ctx: RouteContext) {
  try {
    const actor = await requirePermission("contract.edit", { fallbackRoles: ["editor"] });
    const { scanId } = await ctx.params;
    const changed = await closeScan(actor.userId, scanId, { status: "discarded" });
    if (!changed) return NextResponse.json({ error: "스캔을 찾을 수 없습니다." }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return authErrorToResponse(err);
  }
}

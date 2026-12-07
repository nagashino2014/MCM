import { NextRequest, NextResponse } from "next/server";
import { authErrorToResponse, requirePermission } from "@/lib/auth/guards";
import { deletePosition, listPositionsForAdmin, savePosition, updatePositionAdmin } from "@/lib/admin/organization";
import { recordAuditLog } from "@/lib/auth/audit";
import { getDb, rowsToObjects } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 직급 관리 화면 — 직급(부서 수·재직 인원·삭제 가능 여부)과 기본 권한으로 고를 권한 템플릿 목록. */
export async function GET() {
  try {
    await requirePermission("org.edit", { fallbackRoles: ["admin"] });
    const db = await getDb();
    const templates = rowsToObjects(
      await db.exec("SELECT template_id, template_name FROM permission_templates ORDER BY template_name ASC")
    ).map((row) => ({ templateId: String(row.template_id ?? ""), templateName: String(row.template_name ?? "") }));
    return NextResponse.json({ positions: await listPositionsForAdmin(), templates });
  } catch (err) {
    return authErrorToResponse(err);
  }
}

/** 직급 수정 — 이름·순위·기본 권한 템플릿. */
export async function PATCH(req: NextRequest) {
  try {
    const actor = await requirePermission("org.edit", { fallbackRoles: ["admin"] });
    const body = await req.json();
    const before = (await listPositionsForAdmin()).find((p) => p.positionId === body?.positionId) ?? null;
    await updatePositionAdmin(body);
    await recordAuditLog({
      actorUserId: actor.userId,
      action: "employee_update",
      targetTable: "positions",
      targetId: String(body?.positionId ?? ""),
      before,
      after: { positionName: body?.positionName, rankOrder: body?.rankOrder, defaultTemplateId: body?.defaultTemplateId ?? null },
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return authErrorToResponse(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    const actor = await requirePermission("org.edit", { fallbackRoles: ["admin"] });
    const body = await req.json();
    const position = await savePosition(body);
    await recordAuditLog({
      actorUserId: actor.userId,
      action: "employee_update",
      targetTable: "positions",
      targetId: position.positionId,
      after: position,
    });
    return NextResponse.json({ position });
  } catch (err) {
    return authErrorToResponse(err);
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const actor = await requirePermission("org.edit", { fallbackRoles: ["admin"] });
    const { searchParams } = new URL(req.url);
    const positionId = searchParams.get("positionId");
    if (!positionId) {
      return NextResponse.json({ error: "positionId가 필요합니다." }, { status: 400 });
    }
    await deletePosition(positionId);
    await recordAuditLog({
      actorUserId: actor.userId,
      action: "employee_update",
      targetTable: "positions",
      targetId: positionId,
      after: { deleted: true },
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return authErrorToResponse(err);
  }
}

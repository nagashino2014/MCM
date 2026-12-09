import { NextResponse } from "next/server";
import { authErrorToResponse, requirePermission } from "@/lib/auth/guards";
import { ensureMailbox } from "@/lib/mail/mailbox";
import { listPendingScans, scanAddressFor, SCAN_RETENTION_DAYS } from "@/lib/contracts/scan-inbox";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 내 계약서 스캔 수신함(397) — 아직 쓰지 않은 스캔과, 복합기 주소록에 등록할 내 스캔 주소. */
export async function GET() {
  try {
    const ctx = await requirePermission("contract.edit", { fallbackRoles: ["editor"] });
    let scanAddress = "";
    try {
      scanAddress = scanAddressFor((await ensureMailbox(ctx.userId)).address);
    } catch {
      // 메일 주소가 없는 계정 — 스캔 주소 없이 PC 파일 올리기만 쓴다.
    }
    return NextResponse.json({ items: await listPendingScans(ctx.userId), scanAddress, retentionDays: SCAN_RETENTION_DAYS });
  } catch (err) {
    return authErrorToResponse(err);
  }
}

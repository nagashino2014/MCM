import { NextRequest, NextResponse } from "next/server";
import { authErrorToResponse, requirePermission } from "@/lib/auth/guards";
import { addDocViewers } from "@/lib/approval/doc-search";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

// POST { docIds, userIds }: 선택 문서에 열람자 일괄 추가 — 결재 운영 권한만(전 문서 열람 권한으로는 안 된다)
export async function POST(req: NextRequest) {
  try {
    const ctx = await requirePermission("approval.manage");
    const body = (await req.json().catch(() => ({}))) as { docIds?: unknown; userIds?: unknown };
    return NextResponse.json(await addDocViewers(ctx.userId, ids(body.docIds), ids(body.userIds)));
  } catch (err) {
    return authErrorToResponse(err);
  }
}

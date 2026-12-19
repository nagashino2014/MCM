import { NextRequest, NextResponse } from "next/server";
import { authErrorToResponse } from "@/lib/auth/guards";
import { recordAccessLog } from "@/lib/auth/access-log";
import { lineTexts, searchDocs } from "@/lib/approval/doc-search";
import { createDocSearchWorkbook, docSearchFileName } from "@/lib/approval/doc-search-export";
import { requireDocSearch } from "@/lib/approval/doc-search-guard";
import { docSearchParams, parseDocSearch } from "@/lib/approval/doc-search-query";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET: 목록 다운로드 — 지금 조건의 전체 결과(쪽 나눔 없음)를 화면과 같은 정렬로 엑셀로 준다. 받을 때마다 접속기록(export)을 남긴다.
export async function GET(req: NextRequest) {
  try {
    const ctx = await requireDocSearch();
    const query = parseDocSearch(req.nextUrl.searchParams);
    const { total, rows } = await searchDocs(query, null);
    const file = await createDocSearchWorkbook(rows, await lineTexts(rows.map((r) => r.docId)));
    await recordAccessLog({
      actorUserId: ctx.userId,
      action: "export",
      targetKind: "approval_doc_search",
      detail: { count: total, conditions: docSearchParams(query).toString() },
    });
    return new NextResponse(new Uint8Array(file), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(docSearchFileName())}`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return authErrorToResponse(err);
  }
}

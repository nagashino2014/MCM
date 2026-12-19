import { NextRequest, NextResponse } from "next/server";
import { authErrorToResponse } from "@/lib/auth/guards";
import { findMatches, searchDocs, searchLabels } from "@/lib/approval/doc-search";
import { requireDocSearch } from "@/lib/approval/doc-search-guard";
import { parseDocSearch, type DocSearchResponse } from "@/lib/approval/doc-search-query";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_SIZE = 50;

// GET: 문서 상세 조회 — 조건은 화면 주소와 같은 query(lib/approval/doc-search-query.ts), size = 화면당 건수(최대 50)
export async function GET(req: NextRequest) {
  try {
    const ctx = await requireDocSearch();
    const sp = req.nextUrl.searchParams;
    const query = parseDocSearch(sp);
    const size = Math.min(MAX_SIZE, Math.max(1, Math.trunc(Number(sp.get("size"))) || MAX_SIZE));
    const [{ total, rows }, labels] = await Promise.all([
      searchDocs(query, { limit: size, offset: (query.page - 1) * size }),
      searchLabels(query),
    ]);
    const matches = await findMatches(query.q, rows.map((r) => r.docId));
    const body: DocSearchResponse = {
      total,
      rows: rows.map((r) => ({ ...r, matches: matches.get(r.docId) ?? [] })),
      labels,
      canManage: ctx.canManage,
    };
    return NextResponse.json(body);
  } catch (err) {
    return authErrorToResponse(err);
  }
}

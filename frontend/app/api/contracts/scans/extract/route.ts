import { NextRequest, NextResponse } from "next/server";
import { authErrorToResponse, requirePermission } from "@/lib/auth/guards";
import { getDb, rowsToObjects } from "@/lib/db";
import { ContractScanError, extractContractFromPdf } from "@/lib/contracts/contract-scan-llm";
import { buildServiceClassifier, type ServiceSuggestion } from "@/lib/contracts/service-classifier";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300; // LLM 판독(최대 3분) 포함

const MAX_BYTES = 30 * 1024 * 1024;

/** 계약서에서 우리 회사를 가리키는 표기들 — 상대 회사와 헷갈리지 않게 모델에 알려 준다. */
async function ourCompanyNames(tenantId: string): Promise<string[]> {
  const db = await getDb();
  const row = rowsToObjects(await db.exec("SELECT legal_name, display_name FROM tenants WHERE tenant_id = $1", [tenantId]))[0];
  const names = new Set<string>();
  for (const v of [row?.legal_name, row?.display_name]) {
    const name = String(v ?? "").trim();
    if (!name) continue;
    names.add(name);
    const bare = name.replace(/㈜|\(주\)|주식회사/g, "").trim();
    if (bare) {
      names.add(bare);
      names.add("(주)" + bare);
      names.add("주식회사 " + bare);
    }
  }
  return [...names];
}

/**
 * 계약명으로 용역분류·세분류를 고른다 — 지금 등록된 계약의 계약명과 분류가 표본이다.
 * 분류 판정이 실패해도 추출 결과는 그대로 돌려준다(분류만 비운다).
 */
async function suggestService(title: string): Promise<ServiceSuggestion | null> {
  if (!title.trim()) return null;
  try {
    const db = await getDb();
    const rows = rowsToObjects(
      await db.exec(
        "SELECT contract_title, service_type, service_subtype FROM contracts WHERE deleted_at IS NULL AND COALESCE(service_type, '') <> ''"
      )
    );
    return buildServiceClassifier(
      rows.map((r) => ({ title: String(r.contract_title ?? ""), serviceType: String(r.service_type ?? ""), serviceSubtype: String(r.service_subtype ?? "") }))
    ).classify(title);
  } catch (err) {
    console.error("[contract-scan] 용역분류 판정 실패:", (err as Error).message);
    return null;
  }
}

/**
 * 계약서 PDF → 신규 계약 입력값(2026-12-09). 저장하지 않는다 — 화면이 양식에 미리 채우고 사용자가 검수한다.
 * 스캔 수신함에서 고른 파일도 화면이 내려받아 같은 file 로 보낸다.
 */
export async function POST(req: NextRequest) {
  try {
    const ctx = await requirePermission("contract.edit", { fallbackRoles: ["editor"] });
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return NextResponse.json({ error: "계약서 PDF 파일이 필요합니다." }, { status: 400 });
    if (file.size > MAX_BYTES) return NextResponse.json({ error: "파일이 30MB 를 초과합니다." }, { status: 400 });
    const buf = Buffer.from(await file.arrayBuffer());
    if (!buf.subarray(0, 1024).includes("%PDF")) return NextResponse.json({ error: "PDF 파일만 읽을 수 있습니다." }, { status: 400 });
    try {
      const fields = await extractContractFromPdf(buf, { ourCompanyNames: await ourCompanyNames(ctx.tenantId), userId: ctx.userId });
      if (!fields) return NextResponse.json({ error: "계약서 내용을 읽지 못했습니다. 직접 입력해 주세요." }, { status: 502 });
      const service = await suggestService(fields.suggestedTitle || fields.contractTitle);
      return NextResponse.json({ fields: { ...fields, service } });
    } catch (err) {
      if (err instanceof ContractScanError) return NextResponse.json({ error: err.message }, { status: 400 });
      throw err;
    }
  } catch (err) {
    return authErrorToResponse(err);
  }
}

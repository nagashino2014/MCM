import { NextRequest, NextResponse } from "next/server";
import { processInboundBatch } from "@/lib/mail/inbound";
import { DEFAULT_TENANT_ID } from "@/lib/tenant/context";
import { fixedTenantRoute } from "@/lib/tenant/route-scope";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 코넨사인 메일 수신 틱(P2) — instrumentation.ts 주기 타이머가 자기호출(localhost).
 * 수신 SQS 를 1배치 폴링해 파싱·적재한다. AUTH_SECRET 헤더 가드.
 * 큐 미생성(인프라 미적용) 시 no-op(skipped). 처리 자체가 멱등(UNIQUE mailbox_id×rfc_message_id).
 */
async function handlePOST(req: NextRequest) {
  const key = req.headers.get("x-cron-key") ?? "";
  const secret = process.env.AUTH_SECRET ?? "";
  if (!secret || key !== secret) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  try {
    const result = await processInboundBatch();
    return NextResponse.json(result);
  } catch (err) {
    console.error("[mail-inbound] tick error", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}

// 회사 문맥(멀티 테넌트 MT-2): 수신 큐는 회사 공용 — 수신 주소→회사 판정(§6-3 전역 주소 원장)은 MT-5. 그 전까지 기존 회사로 고정.
export const POST = fixedTenantRoute(DEFAULT_TENANT_ID, handlePOST);

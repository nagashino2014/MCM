import { NextRequest, NextResponse } from "next/server";
import { evaluateBudgets } from "@/lib/ai/budget";
import { kstToday } from "@/lib/ai/usage-stats";
import { perTenantTick, tenantTickMark } from "@/lib/tenant/route-scope";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

// AI API 예산 일 1회 평가(P2) — instrumentation.ts 가 1시간마다 자기호출.
// ⚠ Aurora auto-pause 보호(infra/aws/ops/README.md "틱을 새로 추가할 때"): "오늘 이미 실행" 판정은
//    프로세스 메모리로만 하고 DB 를 열지 않는다. 실행 시각은 KST 09시 이후 하루 1회. 재기동 후 중복 실행은
//    ai_budget_alerts 유니크 dedup 이 흡수한다(재발송 없음).
// callTick 은 모든 틱을 POST 로 부른다 — GET 만 두었을 때 405 로 한 번도 돌지 않았다(2026-10-30).
// 오늘 처리함 표시 — 회사별(멀티 테넌트 MT-2).
const doneToday = tenantTickMark("ai-budget-tick");

async function handlePOST(req: NextRequest) {
  const key = req.headers.get("x-cron-key") ?? "";
  const secret = process.env.AUTH_SECRET ?? "";
  if (!secret || key !== secret) return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const today = kstToday();
  const hourKst = new Date(Date.now() + 9 * 3600 * 1000).getUTCHours();
  if (hourKst < 9) return NextResponse.json({ ok: true, skipped: "before-09" });
  if (doneToday.get() === today) return NextResponse.json({ ok: true, skipped: "done-today" });
  doneToday.set(today);

  try {
    const sent = await evaluateBudgets({ trigger: "daily", asOf: today });
    return NextResponse.json({ ok: true, day: today, sent });
  } catch (e) {
    doneToday.set(undefined); // 다음 틱에 재시도
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

// 회사 문맥(멀티 테넌트 MT-2): 활성 회사마다 한 번씩 실행한다.
export const POST = perTenantTick("ai-budget-tick", handlePOST);

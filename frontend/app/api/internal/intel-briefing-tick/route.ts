import { NextRequest, NextResponse } from "next/server";
import { authErrorToResponse } from "@/lib/auth/guards";
import { triggerDueBriefingWorker } from "@/lib/intel/briefing-scheduler";
import { perTenantTick } from "@/lib/tenant/route-scope";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function handlePOST(req: NextRequest) {
  const key = req.headers.get("x-cron-key");
  if (!process.env.AUTH_SECRET || key !== process.env.AUTH_SECRET) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  try { return NextResponse.json(await triggerDueBriefingWorker()); } catch (error) { return authErrorToResponse(error); }
}

// 회사 문맥(멀티 테넌트 MT-2): 활성 회사마다 한 번씩 실행한다.
export const POST = perTenantTick("intel-briefing-tick", handlePOST);

import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import {
  DEFAULT_BATCH_HOUR,
  listEnabledCustomCollectors,
  markSourceBatchRun,
} from "@/lib/scraper/sources-store";
import { logScraperRun } from "@/lib/scraper/run-log";
import { collectBidSource } from "@/lib/bid/bid-sink";
import { matchAndQueueBidNotices } from "@/lib/bid/match-notify";
import { TICK_CACHE_BID_COLLECTORS, loadTickCached } from "@/lib/tick-cache";
import { perTenantTick } from "@/lib/tenant/route-scope";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** KST 기준 현재 시(0~23)와 날짜(YYYY-MM-DD). */
function kstNow(): { hour: number; date: string } {
  const kst = new Date(Date.now() + 9 * 3600 * 1000);
  return { hour: kst.getUTCHours(), date: kst.toISOString().slice(0, 10) };
}

// 동시 실행 방지(5분 틱이 겹치거나 수집이 길어질 때) — 프로세스 내 락.
const inFlight = new Set<string>();

/**
 * 공공입찰 수집 틱 — instrumentation.ts 의 5분 타이머가 자기호출한다.
 * ⚠ 야간 배치(KST 03:00)에서 분리한 이유: 나라장터(공공데이터포털)가 새벽 시간대에
 *    응답 없이 60초 타임아웃되는 사례 실측(2026-08-05). 소스별 batch_hour(기본 07시)에
 *    도달하면 수집하고, last_batch_date(KST)로 하루 1회 멱등을 보장한다.
 */
async function handlePOST(req: NextRequest) {
  const key = req.headers.get("x-cron-key") ?? "";
  const secret = process.env.AUTH_SECRET ?? "";
  if (!secret || key !== secret) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  try {
    const { hour, date } = kstNow();

    // 사전 판정 — 캐시된 소스 목록으로 "이번 시각에 수집할 소스가 있는지" 부터 본다.
    // 없으면 DB 를 열지 않고 끝내 Aurora auto-pause 를 유지한다(lib/tick-cache.ts 참고).
    // 캐시가 낡아도 last_batch_date 가 과거로만 틀리므로 "수집 대상 있음" 쪽으로 새어
    // 아래 최신 로드로 넘어갈 뿐, 수집을 건너뛰지는 않는다.
    const cached = await loadTickCached(TICK_CACHE_BID_COLLECTORS, async () =>
      listEnabledCustomCollectors(await getDb(), "bid")
    );
    const due = cached.some(
      ({ source }) => hour === (source.batchHour ?? DEFAULT_BATCH_HOUR) && source.lastBatchDate !== date
    );
    if (!due) {
      return NextResponse.json({ hour, date, candidates: cached.length, ran: [], skipped: "not-due" });
    }

    // 수집 대상이 있다 — 최신 상태로 다시 읽어 하루 1회 멱등(last_batch_date)을 정확히 판정한다.
    const db = await getDb();
    const collectors = await listEnabledCustomCollectors(db, "bid");
    const ran: Array<Record<string, unknown>> = [];

    for (const { source, endpoint } of collectors) {
      const targetHour = source.batchHour ?? DEFAULT_BATCH_HOUR;
      if (hour !== targetHour) continue;
      if (source.lastBatchDate === date) continue; // 오늘 이미 수집됨
      if (inFlight.has(endpoint.endpointId)) continue;

      inFlight.add(endpoint.endpointId);
      const startedAt = new Date().toISOString();
      try {
        const r = await collectBidSource(source, endpoint, {});
        await logScraperRun({
          source, endpoint, trigger: "batch",
          scanned: r.scanned, inserted: r.inserted,
          updated: (r as { updated?: number }).updated ?? 0,
          error: r.error ?? null, startedAt,
        });
        // 신규 건만 사업분야 매칭 알림 큐 적재(발송은 설정 시각에 디스패처가).
        if (r.insertedItems?.length) {
          try {
            await matchAndQueueBidNotices(r.bidType, r.insertedItems);
          } catch (err) {
            console.error(`[bid-collect] ${source.slug} match error`, err);
          }
        }
        // 완전 실패(0건+오류)면 날짜를 찍지 않는다 — 다음 틱에서 재시도.
        if (!r.error || r.scanned > 0) await markSourceBatchRun(source.sourceId, date);
        ran.push({ slug: source.slug, scanned: r.scanned, inserted: r.inserted, error: r.error ?? null });
        console.log(`[bid-collect] ${source.slug}`, JSON.stringify({ scanned: r.scanned, inserted: r.inserted, error: r.error }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await logScraperRun({ source, endpoint, trigger: "batch", error: msg, startedAt });
        ran.push({ slug: source.slug, error: msg });
        console.error(`[bid-collect] ${source.slug} error`, err);
      } finally {
        inFlight.delete(endpoint.endpointId);
      }
    }
    return NextResponse.json({ hour, date, candidates: collectors.length, ran });
  } catch (err) {
    console.error("[bid-collect] tick error", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}

// 회사 문맥(멀티 테넌트 MT-2): 활성 회사마다 한 번씩 실행한다.
export const POST = perTenantTick("bid-collect-tick", handlePOST);

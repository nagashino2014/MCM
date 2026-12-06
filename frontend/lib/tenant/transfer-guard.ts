/**
 * 회사 간 소속 이동 뒤 옛 회사 세션 끊기 — 멀티 테넌트 §6-2(396 tenant_transfer_log).
 *
 * 소속 이동 도구는 계정 행을 다른 회사로 옮긴다. 로그인 세션(웹 JWT·모바일 토큰)은 로그인한 회사를 싣고 있어
 * 그대로 두면 옛 회사 문맥으로 계속 요청한다(자기 데이터를 옛 회사에 새로 쓰게 된다). 이동 기록 표(전역, 앱은 읽기만)를
 * 1분 캐시로 읽어 "토큰의 회사 ≠ 그 사용자의 마지막 이동 도착 회사"면 세션을 끝낸다 → 다음 로그인부터 새 회사.
 * 396 미적용·권한 없음이면 아무도 막지 않는다.
 */

import { getDb, rowsToObjects } from "@/lib/db";

const TTL_MS = 60_000;
let cache: { at: number; latest: Map<string, string> } | null = null;
let loading: Promise<Map<string, string>> | null = null;

async function load(): Promise<Map<string, string>> {
  const latest = new Map<string, string>();
  try {
    const db = await getDb();
    const rows = rowsToObjects(
      await db.exec(
        `SELECT DISTINCT ON (user_id) user_id, to_tenant_id FROM tenant_transfer_log ORDER BY user_id, applied_at DESC`
      )
    );
    for (const r of rows) latest.set(String(r.user_id), String(r.to_tenant_id));
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code !== "42P01" && code !== "42501") console.error("[transfer-guard] 이동 기록 조회 실패", err);
  }
  return latest;
}

/** 이 사용자가 다른 회사로 옮겨 갔는지 — 토큰의 회사(tenantId)가 마지막 이동 도착 회사와 다르면 true. */
export async function movedToOtherTenant(userId: string, tenantId: string): Promise<boolean> {
  if (!userId) return false;
  if (!cache || Date.now() - cache.at > TTL_MS) {
    loading ??= load().finally(() => {
      loading = null;
    });
    cache = { at: Date.now(), latest: await loading };
  }
  const to = cache.latest.get(userId);
  return to != null && to !== tenantId;
}

/** 시험용 — 캐시 비우기. */
export function resetTransferGuardCache(): void {
  cache = null;
}

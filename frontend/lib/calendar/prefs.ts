// 일정 메뉴(G6-C) 사용자 설정 로드/저장 — lib/home/layout.ts 의 upsert 패턴 동형.
// 저장 테이블: calendar_prefs (infra/aws/125_calendar_prefs.sql)
// '선택' 대상(refs)은 홈 캘린더 위젯·일정 메뉴·모바일 앱이 함께 쓰는 단일 원천이다(2026-12-03, 382 에서 홈 값 병합).

import { getDb, rowsToObjects, withDbWrite } from "@/lib/db";
import {
  CALENDAR_TAG_KEYS,
  DEFAULT_CALENDAR_PREFS,
  MAX_CALENDAR_REF_PEOPLE,
  REFS_BULK_KEY,
  type CalendarPrefs,
  type CalendarRefs,
  type CalendarTagKey,
} from "@/lib/calendar/types";

function parseJson<T>(value: unknown, fallback: T): T {
  if (value == null) return fallback;
  if (typeof value === "object") return value as T;
  try {
    return JSON.parse(String(value)) as T;
  } catch {
    return fallback;
  }
}

function normalizeTags(value: unknown): CalendarTagKey[] {
  const arr = Array.isArray(value) ? value : [];
  const out = arr.filter((t): t is CalendarTagKey =>
    (CALENDAR_TAG_KEYS as readonly string[]).includes(String(t))
  );
  return out.length ? [...new Set(out)] : [...DEFAULT_CALENDAR_PREFS.tags];
}

function normalizeRefs(value: unknown): CalendarRefs {
  const v = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const strArr = (x: unknown) =>
    Array.isArray(x) ? [...new Set(x.filter((s) => typeof s === "string" && s.trim()).map(String))] : [];
  const employeeIds = strArr(v.employeeIds);
  const deptIds = strArr(v.deptIds);
  const all = v.all === true;
  // 숨김은 지금 선택에 남아 있는 대상만 — 목록에서 뺀 사람의 숨김 표시는 버린다.
  const hasBulk = all || deptIds.length > 0;
  const hiddenIds = strArr(v.hiddenIds).filter((id) => (id === REFS_BULK_KEY ? hasBulk : employeeIds.includes(id)));
  return { employeeIds, deptIds, all, hiddenIds };
}

export async function loadCalendarPrefs(userId: string): Promise<CalendarPrefs> {
  const db = await getDb();
  const rows = rowsToObjects(
    await db.exec(`SELECT tags, refs FROM calendar_prefs WHERE user_id = $1`, [userId])
  );
  if (rows.length === 0) return { tags: [...DEFAULT_CALENDAR_PREFS.tags], refs: { ...DEFAULT_CALENDAR_PREFS.refs } };
  return {
    tags: normalizeTags(parseJson(rows[0].tags, [])),
    refs: normalizeRefs(parseJson(rows[0].refs, {})),
  };
}

/**
 * 새로 저장하는 개별 인원은 상한(12명)까지만 받는다. 읽을 때는 자르지 않는다 —
 * 상한 이전(무제한)에 저장된 값이 조용히 사라지지 않게, 화면이 초과를 알리고 줄이게 한다.
 */
function clampRefs(refs: CalendarRefs): CalendarRefs {
  if (refs.employeeIds.length <= MAX_CALENDAR_REF_PEOPLE) return refs;
  const employeeIds = refs.employeeIds.slice(0, MAX_CALENDAR_REF_PEOPLE);
  return { ...refs, employeeIds, hiddenIds: (refs.hiddenIds ?? []).filter((id) => id === REFS_BULK_KEY || employeeIds.includes(id)) };
}

export async function saveCalendarPrefs(userId: string, input: Partial<CalendarPrefs>): Promise<void> {
  const current = await loadCalendarPrefs(userId);
  const next: CalendarPrefs = {
    tags: input.tags ? normalizeTags(input.tags) : current.tags,
    refs: input.refs ? clampRefs(normalizeRefs(input.refs)) : current.refs,
  };
  await withDbWrite(async (db) => {
    await db.run(
      `INSERT INTO calendar_prefs (user_id, tags, refs, updated_at)
       VALUES ($1, $2::jsonb, $3::jsonb, $4)
       ON CONFLICT (user_id) DO UPDATE
         SET tags = EXCLUDED.tags, refs = EXCLUDED.refs, updated_at = EXCLUDED.updated_at`,
      [userId, JSON.stringify(next.tags), JSON.stringify(next.refs), new Date().toISOString()]
    );
  });
}

/**
 * refs 조건을 실제 인원(employee_id 목록)으로 확장한다.
 * all → 재직자 전원 / deptIds → 해당 부서 재직자 / employeeIds → 개별. 세 집합 합집합.
 */
export async function expandRefs(refs: CalendarRefs): Promise<string[]> {
  const db = await getDb();
  if (refs.all) {
    const rows = rowsToObjects(
      await db.exec(`SELECT employee_id FROM employee_profiles WHERE status = 'active'`)
    );
    return rows.map((r) => String(r.employee_id));
  }
  const out = new Set<string>(refs.employeeIds);
  if (refs.deptIds.length) {
    const rows = rowsToObjects(
      await db.exec(
        `SELECT employee_id FROM employee_profiles WHERE dept_id = ANY($1::text[]) AND status = 'active'`,
        [refs.deptIds]
      )
    );
    for (const r of rows) out.add(String(r.employee_id));
  }
  return [...out];
}

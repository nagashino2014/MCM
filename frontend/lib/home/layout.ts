// 홈 화면 사용자 설정(HC-B) 서버 로직 — 레이아웃 로드/저장 + 권한 기반 가용 위젯 판정.
// 권한이 없는 위젯은 편집 목록에도 노출되지 않아야 하므로(요구사항), 서버에서 걸러 내려준다.
// 저장 테이블: home_layouts (infra/aws/112_home_layout.sql)

import { getDb, rowsToObjects, withDbWrite } from "@/lib/db";
import { hasPermission } from "@/lib/auth/rbac";
import {
  CALENDAR_TAGS,
  HOME_WIDGETS,
  normalizeLayout,
  type CalendarTagKey,
  type HomeLayout,
} from "@/lib/home/widgets";
import { currentDisabledFeatures } from "@/lib/tenant/features";

const TAG_KEYS = CALENDAR_TAGS.map((t) => t.key) as readonly string[];
const MAX_REFS = 10;

/** 배치 프리셋 슬롯(1~3). 빈 슬롯은 키 없음. */
export type HomePresets = Partial<Record<"1" | "2" | "3", HomeLayout>>;

export interface HomeSettings {
  layout: HomeLayout;
  /** 배치 프리셋 3슬롯(126) — 표시 카드+위치·크기를 통째로 저장해 두고 바로 전환. */
  presets: HomePresets;
  /** 캘린더 '선택' 태그로 표시할 인원(참조 지정). */
  calendarRefs: string[];
  /** 켜둔 캘린더 태그. */
  calendarTags: CalendarTagKey[];
  /**
   * 모바일 앱·데스크탑 위젯 홈의 "빠른 실행" 타일 구성(2026-11-06) — 사용자가 고른 기능 키를 순서대로. null = 기본 구성.
   * 키 목록(어떤 기능이 있는지)은 앱이 가진다(apps/mobile/src/lib/quick-actions.ts) — 서버는 모양만 검사해 보관한다.
   * 저장 위치: home_layouts.layout(jsonb) 안의 mobileQuick 키. 웹 홈의 배치 저장(layout)과 따로 움직인다.
   */
  quickActions: string[] | null;
}

export interface HomeSettingsWithCatalog extends HomeSettings {
  /** 이 사용자가 열람 가능한 위젯만(권한 필터링 후). */
  available: Array<{ key: string; label: string }>;
}

const DEFAULTS: HomeSettings = {
  layout: { hidden: [], items: {} },
  presets: {},
  calendarRefs: [],
  calendarTags: ["self", "sales"],
  quickActions: null,
};

const MAX_QUICK_ACTIONS = 12;
const QUICK_KEY_RE = /^[a-z][a-zA-Z0-9-]{0,31}$/;

/** 빠른 실행 키 목록 정규화 — 문자열 키만, 중복 제거, 최대 12개. 배열이 아니면 null(기본 구성). */
function normalizeQuickActions(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const out: string[] = [];
  for (const k of raw) {
    if (typeof k !== "string" || !QUICK_KEY_RE.test(k) || out.includes(k)) continue;
    out.push(k);
    if (out.length >= MAX_QUICK_ACTIONS) break;
  }
  return out;
}

const PRESET_SLOTS = ["1", "2", "3"] as const;

/** 프리셋 정규화 — 슬롯 1~3만, 각 슬롯은 normalizeLayout 을 통과시킨다. */
function normalizePresets(raw: unknown): HomePresets {
  const src = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out: HomePresets = {};
  for (const slot of PRESET_SLOTS) {
    if (src[slot] && typeof src[slot] === "object") out[slot] = normalizeLayout(src[slot]);
  }
  return out;
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (value == null) return fallback;
  if (typeof value === "object") return value as T;
  try {
    return JSON.parse(String(value)) as T;
  } catch {
    return fallback;
  }
}

/** 권한 템플릿으로 이 사용자가 볼 수 있는 위젯만 추린다. */
export async function availableWidgets(userId: string): Promise<Array<{ key: string; label: string }>> {
  // 회사가 끈 기능(384)의 위젯은 권한과 무관하게 뺀다.
  const featuresOff = await currentDisabledFeatures();
  const checks = await Promise.all(
    HOME_WIDGETS.map(async (w) =>
      w.feature && featuresOff.includes(w.feature) ? false : w.permission ? hasPermission(userId, w.permission) : true
    )
  );
  return HOME_WIDGETS.filter((_, i) => checks[i]).map((w) => ({ key: w.key, label: w.label }));
}

export async function loadHomeSettings(userId: string): Promise<HomeSettingsWithCatalog> {
  const db = await getDb();
  const rows = rowsToObjects(
    await db.exec(
      `SELECT layout, presets, calendar_refs, calendar_tags FROM home_layouts WHERE user_id = $1`,
      [userId]
    )
  );
  const available = await availableWidgets(userId);
  if (rows.length === 0) return { ...DEFAULTS, available };

  const row = rows[0];
  const tags = parseJson<string[]>(row.calendar_tags, DEFAULTS.calendarTags);
  const refs = parseJson<string[]>(row.calendar_refs, []);
  const rawLayout = parseJson<Record<string, unknown>>(row.layout, {});
  return {
    layout: normalizeLayout(rawLayout),
    quickActions: normalizeQuickActions(rawLayout?.mobileQuick),
    presets: normalizePresets(parseJson(row.presets, {})),
    calendarRefs: refs.filter((r) => typeof r === "string").slice(0, MAX_REFS),
    calendarTags: tags.filter((t): t is CalendarTagKey => TAG_KEYS.includes(t)),
    available,
  };
}

export async function saveHomeSettings(userId: string, input: Partial<HomeSettings>): Promise<void> {
  const current = await loadHomeSettings(userId);
  const next: HomeSettings = {
    layout: input.layout ? normalizeLayout(input.layout) : current.layout,
    presets: input.presets ? normalizePresets(input.presets) : current.presets,
    calendarRefs: input.calendarRefs
      ? input.calendarRefs.filter((r) => typeof r === "string").slice(0, MAX_REFS)
      : current.calendarRefs,
    calendarTags: input.calendarTags
      ? input.calendarTags.filter((t): t is CalendarTagKey => TAG_KEYS.includes(t))
      : current.calendarTags,
    // undefined = 이번 저장에서 건드리지 않음(웹의 배치 저장이 빠른 실행 구성을 지우지 않게), null = 기본 구성으로 되돌림.
    quickActions: input.quickActions === undefined ? current.quickActions : normalizeQuickActions(input.quickActions),
  };
  // 빠른 실행 구성은 layout(jsonb) 안에 함께 보관한다 — normalizeLayout 은 이 키를 모르므로 여기서 다시 얹는다.
  const layoutToStore = next.quickActions ? { ...next.layout, mobileQuick: next.quickActions } : next.layout;

  await withDbWrite(async (db) => {
    await db.run(
      `INSERT INTO home_layouts (user_id, layout, presets, calendar_refs, calendar_tags, updated_at)
       VALUES ($1, $2::jsonb, $3::jsonb, $4::jsonb, $5::jsonb, $6)
       ON CONFLICT (user_id) DO UPDATE
         SET layout = EXCLUDED.layout,
             presets = EXCLUDED.presets,
             calendar_refs = EXCLUDED.calendar_refs,
             calendar_tags = EXCLUDED.calendar_tags,
             updated_at = EXCLUDED.updated_at`,
      [
        userId,
        JSON.stringify(layoutToStore),
        JSON.stringify(next.presets),
        JSON.stringify(next.calendarRefs),
        JSON.stringify(next.calendarTags),
        new Date().toISOString(),
      ]
    );
  });
}

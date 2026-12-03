"use client";

// 일정 메뉴(/calendar, G6-C) — 통합 월 캘린더 + 카테고리별 상세 목록.
// 상단 태그 칩(복수 토글, 서버 저장) → 캘린더(카테고리 색 바) → 하단 카테고리별 카드.
// 캘린더 바 클릭 = 하단 해당 카드로 스크롤·강조. 본인 카드의 문서 버튼 = 결재 문서 모달.
// 날짜 셀 클릭 = 일정 추가 메뉴(출장/휴가/교육 기안 + 회의/면접/미팅 직접 등록, 219) — 모바일과 동일 구성.
// 데이터: GET /api/calendar?month&tags (스케줄명은 서버 조립, access 동봉) / 설정: /api/calendar/prefs.
// 할 일(todo 태그) 바는 끌어서 다른 날짜에 놓으면 할 날(do_date, 마감일만 있으면 due_date)이 바뀐다 — PATCH /api/todo/items/:id.
// 2026-12-03: 캘린더 좌상단 '주간 / 월간' 전환(주간 = 종일일정 줄 + 시간 축, ScheduleWeekView) — 보기는 이 기기에 기억한다.
//   좌측 '선택 인원' 목록(CalendarPeoplePanel) — 체크를 풀면 그 사람의 '선택' 일정만 숨긴다(refs.hiddenIds, 서버 저장).
//   '선택' 대상은 홈 캘린더 위젯과 같은 값(calendar_prefs.refs)이다.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, CalendarCog, Users } from "lucide-react";
import { useCdashTheme } from "@/components/cdash/useCdashTheme";
import { CdPageHeader } from "@/components/cdash/CdPageHeader";
import { CdToastProvider, useCdToast } from "@/components/cdash/CdToast";
import { CdTabs } from "@/components/cdash/CdTabs";
import { ApprovalDocModal } from "@/components/approval/ApprovalDocModal";
import { ScheduleCalendar } from "@/components/calendar/ScheduleCalendar";
import { ScheduleWeekView, addDaysIso, weekStartOf } from "@/components/calendar/ScheduleWeekView";
import { CalendarPeoplePanel } from "@/components/calendar/CalendarPeoplePanel";
import { CategoryScheduleList } from "@/components/calendar/CategoryScheduleList";
import { CalendarRefsModal } from "@/components/calendar/CalendarRefsModal";
import { DayActionModal } from "@/components/calendar/DayActionModal";
import { CalendarEntryModal } from "@/components/calendar/CalendarEntryModal";
import { MeetingRulesModal } from "@/components/calendar/MeetingRulesModal";
import {
  CALENDAR_TAG_KEYS,
  CALENDAR_TAG_LABELS,
  DEFAULT_CALENDAR_PREFS,
  REFS_BULK_KEY,
  TAG_COLOR_STRONG,
  type CalendarAccess,
  type CalendarEntry,
  type CalendarEntryKind,
  type CalendarEvent,
  type CalendarPerson,
  type CalendarRefs,
  type CalendarTagKey,
} from "@/lib/calendar/types";
import "@/components/cdash/cdash.css";

type CalendarView = "week" | "month";
const VIEW_STORAGE_KEY = "mcm.calendar.view";
const VIEW_TABS: Array<{ key: CalendarView; label: string }> = [
  { key: "week", label: "주간" },
  { key: "month", label: "월간" },
];

/**
 * '선택' 일정이 좌측 목록의 어느 줄에 속하는지 — 개별 지정 인원(여럿이면 모두) 또는 부서·전사 일괄 묶음.
 * 다른 태그(본인·부서 등)의 일정은 빈 배열(숨김 대상 아님).
 */
function refsKeysOf(ev: CalendarEvent, employeeIds: string[]): string[] {
  if (ev.tag !== "refs") return [];
  const own = (ev.subjectIds ?? []).filter((id) => employeeIds.includes(id));
  return own.length ? own : [REFS_BULK_KEY];
}

interface EntryModalState {
  kind: CalendarEntryKind;
  date: string;
  entry: CalendarEntry | null;
}

export function CalendarBoard() {
  return (
    <CdToastProvider>
      <CalendarBoardInner />
    </CdToastProvider>
  );
}

function CalendarBoardInner() {
  const { theme } = useCdashTheme();
  const { toast } = useCdToast();
  const router = useRouter();
  const now = new Date();
  const [cur, setCur] = useState({ y: now.getFullYear(), m: now.getMonth() });
  const [tags, setTags] = useState<CalendarTagKey[]>([...DEFAULT_CALENDAR_PREFS.tags]);
  const [refs, setRefs] = useState<CalendarRefs>({ ...DEFAULT_CALENDAR_PREFS.refs });
  const [refPeople, setRefPeople] = useState<CalendarPerson[]>([]);
  // 주간/월간 — SSR 불일치가 없도록 저장값은 effect 에서 읽는다(기본 월간 = 기존 화면).
  const [view, setView] = useState<CalendarView>("month");
  const [weekStart, setWeekStart] = useState(() => weekStartOf(now));
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [salesDenied, setSalesDenied] = useState(false);
  const [access, setAccess] = useState<CalendarAccess>({ meeting: false, interview: false });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refsModal, setRefsModal] = useState(false);
  const [docId, setDocId] = useState<string | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [dayPick, setDayPick] = useState<string | null>(null);
  const [entryModal, setEntryModal] = useState<EntryModalState | null>(null);
  const [rulesModal, setRulesModal] = useState(false);
  // /todo 캘린더 보기에서 넘어왔으면(?from=todo) 헤더에 "할 일로 돌아가기"를 둔다 — SSR 불일치가 없도록 effect 에서 읽는다.
  const [fromTodo, setFromTodo] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  // 설정 로드(1회) — 이후 태그 토글·선택 대상 변경 시 서버에 저장한다.
  useEffect(() => {
    let cancelled = false;
    setFromTodo(typeof window !== "undefined" && new URLSearchParams(window.location.search).get("from") === "todo");
    try {
      if (window.localStorage.getItem(VIEW_STORAGE_KEY) === "week") setView("week");
    } catch {
      /* 저장소 차단 — 월간 유지 */
    }
    fetch("/api/calendar/prefs", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && !cancelled) {
          // ?tags=todo 처럼 링크로 넘어온 태그는 이번 화면에만 합친다(설정에는 저장하지 않음 — /todo 캘린더 탭 진입).
          const linked = (typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("tags") ?? "" : "")
            .split(",")
            .map((t) => t.trim())
            .filter((t): t is CalendarTagKey => (CALENDAR_TAG_KEYS as readonly string[]).includes(t));
          const base: CalendarTagKey[] = Array.isArray(d.tags) && d.tags.length ? d.tags : [...DEFAULT_CALENDAR_PREFS.tags];
          if (linked.length || (Array.isArray(d.tags) && d.tags.length)) setTags(Array.from(new Set([...base, ...linked])));
          if (d.refs) setRefs(d.refs);
          if (Array.isArray(d.refPeople)) setRefPeople(d.refPeople);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setPrefsLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const month = `${cur.y}-${String(cur.m + 1).padStart(2, "0")}`;
  const weekEnd = addDaysIso(weekStart, 6);
  // 조회는 월 단위 API — 주간은 그 주가 걸친 달(1~2개)을 받아 합친다.
  const monthsKey = view === "month" ? month : [...new Set([weekStart.slice(0, 7), weekEnd.slice(0, 7)])].join(",");

  const load = useCallback(async () => {
    if (!prefsLoaded) return;
    setLoading(true);
    setError(null);
    try {
      const results = await Promise.all(
        monthsKey.split(",").map(async (m) => {
          const params = new URLSearchParams({ month: m, tags: tags.join(",") });
          const res = await fetch(`/api/calendar?${params.toString()}`, { cache: "no-store" });
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error ?? "일정을 불러오지 못했습니다.");
          return data;
        })
      );
      // 두 달에 걸친 일정(월말~월초 출장 등)은 양쪽 응답에 다 오므로 id 로 한 번만 남긴다.
      const seen = new Set<string>();
      const merged: CalendarEvent[] = [];
      for (const data of results) {
        for (const ev of (data.events ?? []) as CalendarEvent[]) {
          if (seen.has(ev.id)) continue;
          seen.add(ev.id);
          merged.push(ev);
        }
      }
      const last = results[results.length - 1];
      setEvents(merged);
      setSalesDenied(results.some((d) => d.salesDenied === true));
      if (last?.access) setAccess({ meeting: last.access.meeting === true, interview: last.access.interview === true });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [prefsLoaded, monthsKey, tags]);
  useEffect(() => {
    load();
  }, [load]);

  const savePrefs = (patch: { tags?: CalendarTagKey[]; refs?: CalendarRefs }) =>
    fetch("/api/calendar/prefs", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);

  const toggleTag = (key: CalendarTagKey) => {
    setTags((prev) => {
      const next = prev.includes(key) ? prev.filter((t) => t !== key) : [...prev, key];
      savePrefs({ tags: next });
      return next;
    });
  };

  const saveRefs = (next: CalendarRefs) => {
    // 모달은 숨김을 모른다 — 남아 있는 대상의 숨김 표시는 그대로 이어 간다.
    const hasBulk = next.all || next.deptIds.length > 0;
    const hiddenIds = (refs.hiddenIds ?? []).filter((id) => (id === REFS_BULK_KEY ? hasBulk : next.employeeIds.includes(id)));
    const merged = { ...next, hiddenIds };
    setRefs(merged);
    setRefsModal(false);
    // 서버가 선택 대상으로 조회하므로 저장이 끝난 뒤 다시 불러온다(이름 목록도 응답으로 갱신).
    void savePrefs({ refs: merged }).then((d) => {
      if (d?.refs) setRefs(d.refs);
      if (Array.isArray(d?.refPeople)) setRefPeople(d.refPeople);
      void load();
    });
  };

  // 좌측 목록 체크 — 숨김만 바꾸므로 다시 조회하지 않는다(화면에서 거른다).
  const setHidden = (hiddenIds: string[]) => {
    const next = { ...refs, hiddenIds };
    setRefs(next);
    void savePrefs({ refs: next });
  };
  const toggleHidden = (id: string) => {
    const cur = refs.hiddenIds ?? [];
    setHidden(cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]);
  };
  const toggleAllHidden = (show: boolean) => {
    const hasBulk = refs.all || refs.deptIds.length > 0;
    setHidden(show ? [] : [...refs.employeeIds, ...(hasBulk ? [REFS_BULK_KEY] : [])]);
  };

  /** 숨긴 인원의 '선택' 일정을 뺀 화면용 목록 — 캘린더·하단 목록 모두 이것을 쓴다. */
  const visibleEvents = useMemo(() => {
    const hidden = new Set(refs.hiddenIds ?? []);
    if (!hidden.size) return events;
    return events.filter((ev) => {
      const keys = refsKeysOf(ev, refs.employeeIds);
      return keys.length === 0 || keys.some((k) => !hidden.has(k));
    });
  }, [events, refs]);

  // 하단 목록·건수는 보이는 범위만 — 주간은 두 달 치를 받아 오므로 그 주에 걸친 일정으로 줄인다.
  const rangeEvents = useMemo(
    () => (view === "month" ? visibleEvents : visibleEvents.filter((ev) => ev.startDate <= weekEnd && (ev.endDate || ev.startDate) >= weekStart)),
    [visibleEvents, view, weekStart, weekEnd]
  );

  // 좌측 목록 옆 건수 — 지금 보이는 범위(달·주)에 걸친 '선택' 일정 수.
  const refsCounts = useMemo(() => {
    const [from, to] = view === "month" ? [`${month}-01`, `${month}-31`] : [weekStart, weekEnd];
    const out = new Map<string, number>();
    for (const ev of events) {
      if (ev.canceled || ev.startDate > to || (ev.endDate || ev.startDate) < from) continue;
      for (const k of refsKeysOf(ev, refs.employeeIds)) out.set(k, (out.get(k) ?? 0) + 1);
    }
    return out;
  }, [events, refs.employeeIds, view, month, weekStart, weekEnd]);

  // 보기를 바꾸면 달력 컴포넌트가 바뀌며 전환 탭도 새로 그려진다 — 키보드로 바꿨으면 초점을 새 탭에 돌려준다.
  const refocusToggle = useRef(false);
  useEffect(() => {
    if (!refocusToggle.current) return;
    refocusToggle.current = false;
    document.querySelector<HTMLElement>('[data-cal-view-toggle] [role="tab"][aria-selected="true"]')?.focus();
  }, [view]);

  const changeView = (next: CalendarView) => {
    if (next === view) return;
    refocusToggle.current = !!(document.activeElement as HTMLElement | null)?.closest?.("[data-cal-view-toggle]");
    if (next === "week") {
      // 보던 달이 이번 달이면 오늘이 든 주, 아니면 그 달 1일이 든 주.
      const today = new Date();
      const inThisMonth = today.getFullYear() === cur.y && today.getMonth() === cur.m;
      setWeekStart(weekStartOf(inThisMonth ? today : new Date(cur.y, cur.m, 1)));
    } else {
      // 주의 가운데(수요일)가 속한 달로 돌아간다.
      const mid = addDaysIso(weekStart, 3);
      setCur({ y: Number(mid.slice(0, 4)), m: Number(mid.slice(5, 7)) - 1 });
    }
    setView(next);
    try {
      window.localStorage.setItem(VIEW_STORAGE_KEY, next);
    } catch {
      /* 저장소 차단 — 이번 화면에만 적용 */
    }
  };
  const viewToggle = (
    <div data-cal-view-toggle>
      <CdTabs items={VIEW_TABS} active={view} onChange={changeView} />
    </div>
  );

  // 캘린더 바 클릭 → 하단 해당 카드로 스크롤 + 잠깐 강조.
  const focusEvent = (ev: CalendarEvent) => {
    setHighlightId(ev.id);
    requestAnimationFrame(() => {
      listRef.current?.querySelector(`[data-event-id="${CSS.escape(ev.id)}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    window.setTimeout(() => setHighlightId((prev) => (prev === ev.id ? null : prev)), 2400);
  };

  // 직접 등록 일정(회의·면접·미팅) 상세/편집 모달 — 서버에서 최신 본문(이력서 메타 포함)을 받아 연다.
  const openEntry = useCallback(
    async (entryId: string) => {
      try {
        const res = await fetch(`/api/calendar/entries/${encodeURIComponent(entryId)}`, { cache: "no-store" });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error ?? "일정을 불러오지 못했습니다.");
        const entry = data.entry as CalendarEntry;
        setEntryModal({ kind: entry.kind, date: entry.date, entry });
      } catch (err) {
        toast((err as Error).message, "error");
      }
    },
    [toast]
  );

  const onEventClick = (ev: CalendarEvent) => {
    // 할 일(274)은 entryId 가 itemId — 직접 등록 일정 모달이 아니라 /todo 상세로 간다.
    if (ev.kind === "todo") {
      if (ev.entryId) router.push(`/todo?item=${encodeURIComponent(ev.entryId)}`);
      return;
    }
    if (ev.entryId) void openEntry(ev.entryId);
    else focusEvent(ev);
  };

  // 할 일 바 드래그 재일정 — 낙관적으로 옮겨 그리고, 실패하면 되돌린다.
  const onEventDrop = async (ev: CalendarEvent, iso: string) => {
    if (ev.kind !== "todo" || !ev.entryId || iso === ev.startDate) return;
    const before = events;
    setEvents((list) => list.map((e) => (e.id === ev.id ? { ...e, startDate: iso, endDate: iso } : e)));
    const field = ev.dateField === "due" ? "dueDate" : "doDate";
    try {
      const res = await fetch(`/api/todo/items/${encodeURIComponent(ev.entryId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [field]: iso }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? "날짜를 옮기지 못했습니다.");
      toast(`${field === "dueDate" ? "마감일" : "할 날"}을 ${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}로 옮겼습니다.`, "success");
    } catch (err) {
      setEvents(before);
      toast((err as Error).message, "error");
    }
  };

  /** 표시 순서는 카탈로그 순서(본인→부서→영업→선택→차량→회의→면접→할 일)로 고정한다. */
  const orderedTags = useMemo(() => CALENDAR_TAG_KEYS.filter((k) => tags.includes(k)), [tags]);

  const refsSummary = refs.all
    ? "전사 전체"
    : [refs.deptIds.length ? `부서 ${refs.deptIds.length}` : null, refs.employeeIds.length ? `개인 ${refs.employeeIds.length}` : null]
        .filter(Boolean)
        .join(" · ") || "미지정";

  return (
    <div className="cdash cd-fields-white flex h-full min-h-0 flex-col gap-4 p-4 md:p-5 rounded-3xl" data-theme={theme}>
      <CdPageHeader
        title="일정"
        meta={`${view === "month" ? month : `${weekStart.slice(5).replace("-", ".")}~${weekEnd.slice(5).replace("-", ".")}`} · ${rangeEvents.length}건`}
        actions={
          <div className="flex items-center gap-2">
            {fromTodo && (
              <button
                type="button"
                className="cd-btn rounded-lg border cd-border-c px-3 py-2 text-xs flex items-center gap-1.5"
                onClick={() => router.push("/todo?view=list")}
                title="할 일 목록으로 돌아가기"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> 할 일로 돌아가기
              </button>
            )}
            {access.meeting && (
              <button
                type="button"
                className="cd-btn rounded-lg border cd-border-c px-3 py-2 text-xs flex items-center gap-1.5"
                onClick={() => setRulesModal(true)}
                title="주간회의·간부간담회 등 정기 회의 규칙 설정"
              >
                <CalendarCog className="w-3.5 h-3.5" /> 정기 회의 설정
              </button>
            )}
            <button
              type="button"
              className="cd-btn rounded-lg border cd-border-c px-3 py-2 text-xs flex items-center gap-1.5"
              onClick={() => setRefsModal(true)}
            >
              <Users className="w-3.5 h-3.5" /> 선택 대상 지정
              <span className="cd-text-faint">({refsSummary})</span>
            </button>
          </div>
        }
      />

      {/* 카테고리 태그 토글(복수) */}
      <div className="flex items-center gap-1 flex-wrap" role="group" aria-label="캘린더 표시 종류">
        {CALENDAR_TAG_KEYS.map((key) => {
          const on = tags.includes(key);
          const denied = key === "sales" && salesDenied;
          return (
            <button
              key={key}
              type="button"
              onClick={() => toggleTag(key)}
              aria-pressed={on}
              disabled={denied}
              data-active={on || undefined}
              title={
                denied
                  ? "영업 일정 열람 권한이 없습니다."
                  : key === "interview"
                    ? "면접 일정은 참석자·면접 관리자에게만 표시됩니다."
                    : undefined
              }
              className="cd-chip cd-chip-sm cd-chip-tag disabled:opacity-40 disabled:cursor-not-allowed"
              style={{ "--tag-c": TAG_COLOR_STRONG[key] } as React.CSSProperties}
            >
              <span className="cd-chip-dot" aria-hidden="true" />
              {CALENDAR_TAG_LABELS[key]}
            </button>
          );
        })}
        {loading && <span className="text-[11px] cd-text-faint ml-1">불러오는 중…</span>}
        <span className="text-[11px] cd-text-faint ml-auto hidden sm:inline">
          {tags.includes("todo") && view === "month" ? "날짜 칸을 누르면 일정 추가, 할 일 바는 끌어서 날짜를 옮길 수 있습니다." : "날짜 칸을 누르면 일정을 추가할 수 있습니다."}
        </span>
      </div>
      {error && <p className="text-sm cd-error-text">{error}</p>}

      {/* 좌: 선택 인원 체크 목록 / 우: 캘린더(주간·월간). 좁은 화면에서는 목록이 위로 온다. */}
      <div className="flex flex-col lg:flex-row gap-4 min-w-0">
        <div className="lg:w-[220px] shrink-0">
          <CalendarPeoplePanel
            refs={refs}
            people={refPeople}
            refsOn={tags.includes("refs")}
            counts={refsCounts}
            onToggle={toggleHidden}
            onToggleAll={toggleAllHidden}
            onEdit={() => setRefsModal(true)}
            onTurnOnRefs={() => toggleTag("refs")}
          />
        </div>
        <div className="flex-1 min-w-0">
          {view === "month" ? (
            <ScheduleCalendar
              events={visibleEvents}
              year={cur.y}
              month0={cur.m}
              onMonthChange={(y, m) => setCur({ y, m })}
              onEventClick={onEventClick}
              onDayClick={(iso) => setDayPick(iso)}
              dayClickHint="클릭해 일정 추가"
              canDrag={(ev) => ev.kind === "todo" && ev.canEdit !== false}
              onEventDrop={onEventDrop}
              headerStart={viewToggle}
            />
          ) : (
            <ScheduleWeekView
              events={visibleEvents}
              weekStart={weekStart}
              onWeekChange={setWeekStart}
              onEventClick={onEventClick}
              onDayClick={(iso) => setDayPick(iso)}
              headerStart={viewToggle}
            />
          )}
        </div>
      </div>

      <CategoryScheduleList
        ref={listRef}
        tags={orderedTags}
        events={rangeEvents}
        highlightId={highlightId}
        onOpenDoc={(id) => setDocId(id)}
        onOpenEntry={(id) => void openEntry(id)}
      />

      <CalendarRefsModal open={refsModal} initial={refs} onClose={() => setRefsModal(false)} onSave={saveRefs} />
      {docId && <ApprovalDocModal docId={docId} theme={theme} onClose={() => setDocId(null)} onChanged={load} />}

      <DayActionModal
        date={dayPick}
        access={access}
        onClose={() => setDayPick(null)}
        onPickEntry={(kind, date) => {
          setDayPick(null);
          setEntryModal({ kind, date, entry: null });
        }}
      />
      {entryModal && (
        <CalendarEntryModal
          open
          kind={entryModal.kind}
          date={entryModal.date}
          entry={entryModal.entry}
          access={access}
          onClose={() => setEntryModal(null)}
          onSaved={load}
        />
      )}
      <MeetingRulesModal open={rulesModal} onClose={() => setRulesModal(false)} onSaved={load} />
    </div>
  );
}

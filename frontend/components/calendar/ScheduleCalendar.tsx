"use client";

// 일정 메뉴(G6-C) 월 캘린더 — SalesCalendar 의 6주 격자·레인 배정을 복제 확장한 통합판.
// 바 색은 카테고리(TAG_COLOR)로 구분하며, 바 클릭은 하단 카테고리 목록의 해당 카드로 연결된다(onEventClick).
// 날짜 셀 클릭(onDayClick)은 일정 메뉴에서는 일정 추가 메뉴, 휴무일 지정 화면에서는 휴무일 지정으로 쓴다.
// 복수 태그 동시 표시로 밀도가 높아 레인을 3→4로 늘렸다. 초과분은 셀 하단 "+N" — 누르면 그날 일정 전체 목록(2026-11-27 직원 요청 38).
// 드래그 재일정(onEventDrop): canDrag 가 true 인 바(할 일)는 다른 날짜 셀로 끌어 놓을 수 있다 — HTML5 DnD, 셀은 drop 대상.
// headerStart: 연·월 제목 앞에 놓는 슬롯(일정 메뉴의 '주간 / 월간' 전환, 2026-12-03).

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { CALENDAR_TAG_LABELS, TAG_COLOR, TAG_INK, type CalendarEvent } from "@/lib/calendar/types";
import { CdModal } from "@/components/cdash/CdModal";
import type { OffDay } from "@/lib/hr/holidays";

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];
const LANE_H = 20; // 바 1개 높이(px)
const MAX_LANES = 4;

function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function dayNum(iso: string): number {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
}

interface EventSpan {
  ev: CalendarEvent;
  s: number;
  e: number;
}

export function ScheduleCalendar({
  events,
  year,
  month0,
  onMonthChange,
  onEventClick,
  onDayClick,
  dayClickHint = "클릭해 휴무일 지정",
  holidayRev = 0,
  canDrag,
  onEventDrop,
  headerStart,
}: {
  events: CalendarEvent[];
  /** 표시 연도 — 데이터 로드가 월 단위라 부모가 소유한다. */
  year: number;
  /** 0-based 월 */
  month0: number;
  onMonthChange: (year: number, month0: number) => void;
  onEventClick: (ev: CalendarEvent) => void;
  /** 날짜 셀 클릭(휴무일 지정 화면에서 사용). 없으면 조회 전용. */
  onDayClick?: (iso: string, holiday: OffDay | null) => void;
  /** 날짜 셀 title 안내 문구(클릭 가능할 때). */
  dayClickHint?: string;
  /** 값이 바뀌면 휴무일을 다시 불러온다(지정·해제 후 갱신용). */
  holidayRev?: number;
  /** 바를 끌 수 있는지(할 일 재일정). 없으면 드래그 없음. */
  canDrag?: (ev: CalendarEvent) => boolean;
  /** 바를 다른 날짜 셀에 놓았을 때(같은 날짜면 호출하지 않는다). */
  onEventDrop?: (ev: CalendarEvent, iso: string) => void;
  /** 헤더 좌측(연·월 앞) 슬롯. */
  headerStart?: ReactNode;
}) {
  const now = new Date();
  const [openMenu, setOpenMenu] = useState<null | "year" | "month">(null);
  // 드래그 중인 바 id 와 현재 올라가 있는 셀 — 셀 강조·drop 판정에 쓴다.
  const [dragId, setDragId] = useState<string | null>(null);
  const [overIso, setOverIso] = useState<string | null>(null);
  // 휴무일(법정공휴일·근로자의 날·사내 지정) — 붉은 날짜 + 휴무일명. 소스는 /api/home/holidays 단일 창구.
  const [offDays, setOffDays] = useState<Map<string, OffDay>>(new Map());
  // "+N" 을 누른 날짜 — 그날 걸친 일정 전체를 목록 창으로 보인다.
  const [dayListIso, setDayListIso] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    fetch(`/api/home/holidays?year=${year}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d || !alive || !Array.isArray(d.holidays)) return;
        setOffDays(new Map((d.holidays as OffDay[]).map((h) => [h.date, h])));
      })
      .catch(() => {
        /* 침묵 — 휴무일 표시 없이 동작 */
      });
    return () => {
      alive = false;
    };
  }, [year, holidayRev]);

  useEffect(() => {
    if (!openMenu) return;
    const h = () => setOpenMenu(null);
    document.addEventListener("click", h);
    return () => document.removeEventListener("click", h);
  }, [openMenu]);

  const yearOptions = useMemo(() => {
    const base = now.getFullYear();
    return Array.from({ length: 7 }, (_, i) => base - 3 + i);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const goToday = () => {
    onMonthChange(now.getFullYear(), now.getMonth());
    setOpenMenu(null);
  };

  const spans = useMemo<EventSpan[]>(
    () =>
      events
        // 미시행 회의(canceled)는 바를 그리지 않는다 — 하단 목록에만 흐리게 남긴다.
        .filter((ev) => ev.startDate && !ev.canceled)
        .map((ev) => ({ ev, s: dayNum(ev.startDate), e: Math.max(dayNum(ev.endDate || ev.startDate), dayNum(ev.startDate)) }))
        .sort((x, y) => x.s - y.s || x.ev.id.localeCompare(y.ev.id)),
    [events]
  );

  // lane 배정(월 전역, 최대 4). 초과는 -1(overflow) — 셀 하단 "+N".
  const laneOf = useMemo(() => {
    const lanes: Array<Array<{ s: number; e: number }>> = Array.from({ length: MAX_LANES }, () => []);
    const map = new Map<string, number>();
    for (const it of spans) {
      let placed = -1;
      for (let l = 0; l < MAX_LANES; l++) {
        if (lanes[l].every((iv) => it.e < iv.s || it.s > iv.e)) {
          lanes[l].push({ s: it.s, e: it.e });
          placed = l;
          break;
        }
      }
      map.set(it.ev.id, placed);
    }
    return map;
  }, [spans]);

  const weeks = useMemo(() => {
    const first = new Date(year, month0, 1);
    const start = new Date(year, month0, 1 - first.getDay());
    const out: Date[][] = [];
    const cursor = new Date(start);
    for (let w = 0; w < 6; w++) {
      const row: Date[] = [];
      for (let d = 0; d < 7; d++) {
        row.push(new Date(cursor));
        cursor.setDate(cursor.getDate() + 1);
      }
      out.push(row);
    }
    return out;
  }, [year, month0]);

  const moveMonth = (delta: number) => {
    const m = month0 + delta;
    onMonthChange(year + Math.floor(m / 12), ((m % 12) + 12) % 12);
  };

  const todayIso = ymd(now);
  const cellH = 28 + MAX_LANES * LANE_H + 8;

  // 목록 창 — 그날 걸친 일정(바로 그려진 것 + 넘친 것) 전부, 시작 시각·제목 순.
  const dayListItems = useMemo(() => {
    if (!dayListIso) return [];
    const dn = dayNum(dayListIso);
    return spans
      .filter((it) => dn >= it.s && dn <= it.e)
      .map((it) => it.ev)
      .sort((a, b) => (a.startTime ?? "").localeCompare(b.startTime ?? "") || a.title.localeCompare(b.title));
  }, [dayListIso, spans]);
  const dayListLabel = dayListIso ? `${Number(dayListIso.slice(5, 7))}월 ${Number(dayListIso.slice(8, 10))}일` : "";

  return (
    <div className="cd-card-bg rounded-2xl border cd-border-c p-3 min-w-0">
      <div className="relative flex items-center justify-between mb-3">
        {/* 좌측 연·월 타이틀 그룹 + 오늘 */}
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
        {headerStart && <div className="shrink-0">{headerStart}</div>}
        <div className="relative flex items-center gap-1">
          <button type="button" onClick={(e) => { e.stopPropagation(); setOpenMenu(openMenu === "year" ? null : "year"); }}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl hover:bg-[color:var(--cd-surface)] transition">
            <span className="cd-text font-extrabold text-[18px] tracking-tight tabular-nums leading-none">{year}년</span>
            <ChevronDown className={`w-3.5 h-3.5 cd-text-faint transition-transform ${openMenu === "year" ? "rotate-180" : ""}`} />
          </button>
          <button type="button" onClick={(e) => { e.stopPropagation(); setOpenMenu(openMenu === "month" ? null : "month"); }}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl hover:bg-[color:var(--cd-surface)] transition">
            <span className="font-extrabold text-[18px] tracking-tight leading-none" style={{ color: "var(--cd-primary)" }}>{month0 + 1}월</span>
            <ChevronDown className={`w-3.5 h-3.5 cd-text-faint transition-transform ${openMenu === "month" ? "rotate-180" : ""}`} />
          </button>
          <button type="button" onClick={(e) => { e.stopPropagation(); goToday(); }}
            className="ml-1 px-3 py-1 rounded-full text-xs font-bold border cd-border-c cd-text-muted hover:text-[color:var(--cd-primary)] hover:border-[color:var(--cd-primary)] transition">오늘</button>

          {openMenu === "year" && (
            <div className="absolute left-0 z-30 cd-card-bg border cd-border-c rounded-2xl overflow-y-auto scrollbar-hide" style={{ top: 48, width: 160, maxHeight: 244, boxShadow: "0 16px 40px rgba(30,42,55,.16)" }} onClick={(e) => e.stopPropagation()}>
              {yearOptions.map((y) => {
                const sel = y === year;
                return (
                  <button key={y} type="button" onClick={() => { onMonthChange(y, month0); setOpenMenu(null); }}
                    className="block w-full text-left px-4 py-2.5 text-sm cd-row-hover"
                    style={sel ? { background: "var(--cd-primary-soft)", color: "var(--cd-primary)", fontWeight: 800 } : { color: "var(--cd-text)" }}>{y}년</button>
                );
              })}
            </div>
          )}
          {openMenu === "month" && (
            <div className="absolute z-30 cd-card-bg border cd-border-c rounded-2xl p-2.5" style={{ top: 48, left: 96, width: 232, boxShadow: "0 16px 40px rgba(30,42,55,.16)" }} onClick={(e) => e.stopPropagation()}>
              <div className="grid grid-cols-3 gap-1.5">
                {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => {
                  const sel = m === month0 + 1;
                  return (
                    <button key={m} type="button" onClick={() => { onMonthChange(year, m - 1); setOpenMenu(null); }}
                      data-active={sel}
                      aria-pressed={sel}
                      className="cd-choice py-2.5 rounded-lg text-sm font-semibold transition"
                      style={sel ? { background: "var(--cd-primary)", color: "#fff", fontWeight: 800 } : { background: "var(--cd-surface)", color: "var(--cd-muted)" }}>{m}월</button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button type="button" onClick={() => moveMonth(-1)} title="이전 달"
            className="w-10 h-10 rounded-xl border cd-border-c cd-card-bg flex items-center justify-center cd-text-muted hover:text-[color:var(--cd-primary)] hover:border-[color:var(--cd-primary)] hover:bg-[color:var(--cd-surface)] transition active:scale-95"><ChevronLeft className="w-[18px] h-[18px]" /></button>
          <button type="button" onClick={() => moveMonth(1)} title="다음 달"
            className="w-10 h-10 rounded-xl border cd-border-c cd-card-bg flex items-center justify-center cd-text-muted hover:text-[color:var(--cd-primary)] hover:border-[color:var(--cd-primary)] hover:bg-[color:var(--cd-surface)] transition active:scale-95"><ChevronRight className="w-[18px] h-[18px]" /></button>
        </div>
      </div>
      <div className="grid grid-cols-7">
        {WEEKDAYS.map((w, i) => (
          <div key={w} className="text-[11px] text-center py-1" style={{ color: i === 0 ? "#EF4444" : i === 6 ? "#3B82F6" : "var(--cd-faint)" }}>{w}</div>
        ))}
      </div>
      {weeks.map((week, wi) => {
        const weekStart = dayNum(ymd(week[0]));
        const weekEnd = weekStart + 6;
        const segs = spans
          .filter((it) => (laneOf.get(it.ev.id) ?? -1) >= 0 && !(it.e < weekStart || it.s > weekEnd))
          .map((it) => ({
            it,
            colStart: Math.max(it.s, weekStart) - weekStart,
            colEnd: Math.min(it.e, weekEnd) - weekStart,
            lane: laneOf.get(it.ev.id) ?? 0,
          }));
        const overflow = new Array(7).fill(0);
        for (const it of spans) {
          if ((laneOf.get(it.ev.id) ?? -1) !== -1) continue;
          for (let c = 0; c < 7; c++) {
            const dn = weekStart + c;
            if (dn >= it.s && dn <= it.e) overflow[c]++;
          }
        }
        return (
          <div key={wi} className="relative grid grid-cols-7" style={{ minHeight: cellH }}>
            {week.map((day, di) => {
              const iso = ymd(day);
              const inMonth = day.getMonth() === month0;
              const dow = day.getDay();
              const off = offDays.get(iso) ?? null;
              const clickable = !!onDayClick;
              const dropping = dragId !== null && overIso === iso;
              return (
                <div
                  key={di}
                  className={`border text-left p-1 flex flex-col ${clickable ? "cursor-pointer hover:bg-[color:var(--cd-surface)] transition-colors" : ""}`}
                  onClick={clickable ? () => onDayClick(iso, off) : undefined}
                  title={clickable ? `${iso} — ${dayClickHint}` : off?.name}
                  onDragOver={
                    onEventDrop && dragId
                      ? (e) => {
                          e.preventDefault();
                          e.dataTransfer.dropEffect = "move";
                          if (overIso !== iso) setOverIso(iso);
                        }
                      : undefined
                  }
                  onDragLeave={onEventDrop && dragId ? () => setOverIso((cur) => (cur === iso ? null : cur)) : undefined}
                  onDrop={
                    onEventDrop && dragId
                      ? (e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          const id = e.dataTransfer.getData("text/plain") || dragId;
                          const target = spans.find((it) => it.ev.id === id)?.ev;
                          setDragId(null);
                          setOverIso(null);
                          if (target && iso !== target.startDate) onEventDrop(target, iso);
                        }
                      : undefined
                  }
                  style={{
                    borderColor: iso === todayIso || dropping ? "var(--cd-primary)" : "var(--cd-border)",
                    background: dropping ? "var(--cd-primary-soft)" : "var(--cd-card)",
                    boxShadow: iso === todayIso || dropping ? "inset 0 0 0 2px var(--cd-primary)" : undefined,
                    opacity: inMonth ? 1 : 0.4,
                  }}
                >
                  {/* 휴무일(법정공휴일·사내 지정)은 일요일과 같은 붉은색 + 휴무일명 표기 */}
                  <span className="flex items-baseline gap-1 min-w-0">
                    <span className="text-[11px] shrink-0" style={{ color: off || dow === 0 ? "#EF4444" : dow === 6 ? "#3B82F6" : "var(--cd-muted)" }}>
                      {day.getDate()}
                    </span>
                    {off && (
                      <span className="text-[9.5px] font-bold truncate" style={{ color: "#EF4444" }}>{off.name}</span>
                    )}
                  </span>
                  {overflow[di] > 0 && (
                    // 셀 클릭(일정 추가·휴무일 지정)과 겹치지 않게 전파를 막는다.
                    <button
                      type="button"
                      className="self-start mt-auto px-1 rounded text-[10px] font-semibold cd-text-muted hover:text-[color:var(--cd-primary)] hover:bg-[color:var(--cd-primary-soft)]"
                      title={`${iso} 일정 전체 보기`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setDayListIso(iso);
                      }}
                    >
                      +{overflow[di]}
                    </button>
                  )}
                </div>
              );
            })}
            {segs.map(({ it, colStart, colEnd, lane }) => {
              const draggable = !!onEventDrop && !!canDrag?.(it.ev);
              return (
                <button
                  key={it.ev.id}
                  type="button"
                  onClick={() => onEventClick(it.ev)}
                  draggable={draggable || undefined}
                  onDragStart={
                    draggable
                      ? (e) => {
                          e.dataTransfer.setData("text/plain", it.ev.id);
                          e.dataTransfer.effectAllowed = "move";
                          setDragId(it.ev.id);
                        }
                      : undefined
                  }
                  onDragEnd={
                    draggable
                      ? () => {
                          setDragId(null);
                          setOverIso(null);
                        }
                      : undefined
                  }
                  className={`absolute rounded-md text-[11px] px-1.5 truncate text-left font-semibold ${draggable ? "cursor-grab active:cursor-grabbing" : ""}`}
                  style={{
                    left: `calc(${colStart} / 7 * 100% + 2px)`,
                    width: `calc(${colEnd - colStart + 1} / 7 * 100% - 4px)`,
                    top: 26 + lane * LANE_H,
                    height: LANE_H - 3,
                    // 파스텔 원색 배경 + 진한 잉크 — SalesCalendar 바와 동일 방식(color-mix 는 흐려진다).
                    background: TAG_COLOR[it.ev.tag],
                    color: TAG_INK,
                    opacity: dragId === it.ev.id ? 0.45 : undefined,
                    // 드래그 중에는 다른 바가 셀의 drop 이벤트를 가로채지 않게 한다.
                    pointerEvents: dragId && dragId !== it.ev.id ? "none" : undefined,
                  }}
                  title={draggable ? `${it.ev.title} — 끌어서 날짜 이동` : it.ev.title}
                >
                  {it.ev.title}
                </button>
              );
            })}
          </div>
        );
      })}

      <CdModal open={dayListIso != null} onClose={() => setDayListIso(null)} title={`${dayListLabel} 일정 ${dayListItems.length}건`} size="sm">
        <ul className="flex flex-col gap-1.5">
          {dayListItems.map((ev) => (
            <li key={ev.id}>
              <button
                type="button"
                className="w-full flex items-center gap-2 rounded-lg border cd-border-c px-2.5 py-2 text-left hover:bg-[color:var(--cd-surface)]"
                onClick={() => {
                  setDayListIso(null);
                  onEventClick(ev);
                }}
              >
                <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ background: TAG_COLOR[ev.tag] }} />
                <span className="flex-1 min-w-0">
                  <span className="block text-[13px] font-semibold cd-text truncate">{ev.title}</span>
                  <span className="block text-[11px] cd-text-faint">
                    {CALENDAR_TAG_LABELS[ev.tag]}
                    {ev.startDate !== ev.endDate ? ` · ${ev.startDate.slice(5)} ~ ${ev.endDate.slice(5)}` : ""}
                    {ev.startTime ? ` · ${ev.startTime}${ev.endTime ? `~${ev.endTime}` : ""}` : ""}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </CdModal>
    </div>
  );
}

"use client";

// 일정 메뉴(G6-C) 주간 화면(2026-12-03 사용자 요청) — 일~토 7열, 맨 위 '종일일정' 줄 + 그 아래 시간 축.
// 종일일정 줄: 시각이 없는 일정(휴가·출장·교육·차량·할 일)과 여러 날에 걸친 일정 — 월 화면처럼 레인을 나눠 바로 그린다.
// 시간 축: 시각이 있는 당일 일정(회의·면접·미팅·영업) — 시작~종료 시각만큼 세로 길이, 겹치면 가로로 나눈다.
// 종료 시각이 없는 일정은 1시간으로 그린다. 오늘 열에는 현재 시각 선을 긋는다(1분마다 갱신).
// 데이터는 부모(CalendarBoard)가 이 주에 걸친 달(1~2개)을 받아 넘긴다. 빈 칸 클릭 = 그날 일정 추가(onDayClick).

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { TAG_COLOR, TAG_INK, type CalendarEvent } from "@/lib/calendar/types";
import type { OffDay } from "@/lib/hr/holidays";

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];
const HOUR_H = 44; // 1시간 높이(px)
const ALLDAY_LANE_H = 20;
const GUTTER = 52; // 시간 눈금 열 폭(px)
const FIRST_VISIBLE_HOUR = 8; // 처음 펼칠 때 보이는 첫 시각(이보다 이른 일정이 있으면 그 시각)

function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function parseYmd(iso: string): Date {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d);
}
function dayNum(iso: string): number {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
}
/** "HH:mm" → 분. 형식이 아니면 null. */
function toMin(t: string | null | undefined): number | null {
  if (!t || !/^\d{1,2}:\d{2}/.test(t)) return null;
  const [h, m] = t.split(":").map(Number);
  return Math.min(24 * 60, h * 60 + m);
}
/** 일요일 시작 주의 첫날(YYYY-MM-DD). */
export function weekStartOf(d: Date): string {
  return ymd(new Date(d.getFullYear(), d.getMonth(), d.getDate() - d.getDay()));
}
/** 주 시작일 + n일. */
export function addDaysIso(iso: string, n: number): string {
  const d = parseYmd(iso);
  d.setDate(d.getDate() + n);
  return ymd(d);
}

interface TimedBlock {
  ev: CalendarEvent;
  day: number; // 0~6
  start: number; // 분
  end: number; // 분
  col: number;
  cols: number;
}

/** 한 날의 시간 일정 — 겹치는 묶음마다 가로 칸을 나눈다(그리디 칸 배정). */
function layoutDay(items: Array<{ ev: CalendarEvent; start: number; end: number }>, day: number): TimedBlock[] {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end || a.ev.id.localeCompare(b.ev.id));
  const out: TimedBlock[] = [];
  let cluster: TimedBlock[] = [];
  let clusterEnd = -1;
  let colEnds: number[] = [];
  const flush = () => {
    const n = colEnds.length;
    for (const b of cluster) b.cols = n;
    out.push(...cluster);
    cluster = [];
    colEnds = [];
  };
  for (const it of sorted) {
    if (cluster.length && it.start >= clusterEnd) {
      flush();
      clusterEnd = -1;
    }
    let col = colEnds.findIndex((end) => end <= it.start);
    if (col === -1) {
      col = colEnds.length;
      colEnds.push(it.end);
    } else {
      colEnds[col] = it.end;
    }
    cluster.push({ ev: it.ev, day, start: it.start, end: it.end, col, cols: 1 });
    clusterEnd = Math.max(clusterEnd, it.end);
  }
  if (cluster.length) flush();
  return out;
}

export function ScheduleWeekView({
  events,
  weekStart,
  onWeekChange,
  onEventClick,
  onDayClick,
  dayClickHint = "클릭해 일정 추가",
  headerStart,
}: {
  events: CalendarEvent[];
  /** 주 시작(일요일) YYYY-MM-DD — 데이터 로드가 부모 소유라 부모가 들고 있다. */
  weekStart: string;
  onWeekChange: (weekStart: string) => void;
  onEventClick: (ev: CalendarEvent) => void;
  onDayClick?: (iso: string) => void;
  dayClickHint?: string;
  /** 헤더 좌측 슬롯('주간 / 월간' 전환). */
  headerStart?: ReactNode;
}) {
  const bgOf = (ev: CalendarEvent) => TAG_COLOR[ev.tag];
  const [now, setNow] = useState(() => new Date());
  const [offDays, setOffDays] = useState<Map<string, OffDay>>(new Map());
  const scrollRef = useRef<HTMLDivElement>(null);

  // 현재 시각 선 — 1분마다 갱신.
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(t);
  }, []);

  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDaysIso(weekStart, i)), [weekStart]);
  const weekStartN = dayNum(days[0]);
  const weekEndN = weekStartN + 6;
  const yearsKey = `${days[0].slice(0, 4)},${days[6].slice(0, 4)}`;

  // 휴무일 — 주가 해를 넘기면 두 해를 받는다. 소스는 월 화면과 같은 /api/home/holidays.
  useEffect(() => {
    let alive = true;
    const years = [...new Set(yearsKey.split(","))];
    Promise.all(
      years.map((y) =>
        fetch(`/api/home/holidays?year=${y}`, { cache: "no-store" })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null)
      )
    ).then((list) => {
      if (!alive) return;
      const map = new Map<string, OffDay>();
      for (const d of list) if (d && Array.isArray(d.holidays)) for (const h of d.holidays as OffDay[]) map.set(h.date, h);
      setOffDays(map);
    });
    return () => {
      alive = false;
    };
  }, [yearsKey]);

  // 종일일정(시각 없음·여러 날) / 시간 일정(시각 있는 당일) 분리.
  const { allDay, timed } = useMemo(() => {
    const allDay: Array<{ ev: CalendarEvent; s: number; e: number }> = [];
    const perDay: Array<Array<{ ev: CalendarEvent; start: number; end: number }>> = Array.from({ length: 7 }, () => []);
    for (const ev of events) {
      if (!ev.startDate || ev.canceled) continue;
      const s = dayNum(ev.startDate);
      const e = Math.max(dayNum(ev.endDate || ev.startDate), s);
      if (e < weekStartN || s > weekEndN) continue;
      const start = toMin(ev.startTime);
      if (start == null || s !== e) {
        allDay.push({ ev, s, e });
        continue;
      }
      let end = toMin(ev.endTime) ?? start + 60;
      if (end <= start) end = start + 30;
      perDay[s - weekStartN].push({ ev, start: Math.min(start, 24 * 60 - 15), end: Math.min(end, 24 * 60) });
    }
    allDay.sort((a, b) => a.s - b.s || b.e - b.s - (a.e - a.s) || a.ev.id.localeCompare(b.ev.id));
    return { allDay, timed: perDay.flatMap((list, i) => layoutDay(list, i)) };
  }, [events, weekStartN, weekEndN]);

  // 종일 레인 배정(주 안에서) — 한 주는 칸이 넉넉해 레인 상한 없이 모두 그린다.
  const { allDaySegs, laneCount } = useMemo(() => {
    const lanes: Array<Array<{ s: number; e: number }>> = [];
    const segs = allDay.map((it) => {
      const s = Math.max(it.s, weekStartN);
      const e = Math.min(it.e, weekEndN);
      let lane = lanes.findIndex((l) => l.every((iv) => e < iv.s || s > iv.e));
      if (lane === -1) {
        lane = lanes.length;
        lanes.push([]);
      }
      lanes[lane].push({ s, e });
      return { ev: it.ev, colStart: s - weekStartN, colEnd: e - weekStartN, lane };
    });
    return { allDaySegs: segs, laneCount: lanes.length };
  }, [allDay, weekStartN, weekEndN]);

  // 주가 바뀌면 첫 일정(없으면 08시) 근처로 스크롤.
  const firstMin = useMemo(() => timed.reduce((m, b) => Math.min(m, b.start), FIRST_VISIBLE_HOUR * 60), [timed]);
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = Math.max(0, (Math.floor(firstMin / 60) * 60 * HOUR_H) / 60 - 8);
    // 일정이 늦게 도착해도 주를 옮기기 전에는 사용자가 스크롤한 위치를 존중한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [weekStart]);

  const todayIso = ymd(now);
  const todayCol = days.indexOf(todayIso);
  const nowTop = ((now.getHours() * 60 + now.getMinutes()) * HOUR_H) / 60;
  const allDayH = Math.max(1, laneCount) * ALLDAY_LANE_H + 8;
  const fmtLabel = (iso: string) => `${iso.slice(0, 4)}.${iso.slice(5, 7)}.${iso.slice(8, 10)}`;
  const cols = `${GUTTER}px repeat(7, minmax(0, 1fr))`;

  return (
    <div className="cd-card-bg rounded-2xl border cd-border-c p-3 min-w-0">
      <div className="relative flex items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          {headerStart && <div className="shrink-0">{headerStart}</div>}
          <span className="cd-text font-extrabold text-[18px] tracking-tight tabular-nums leading-none px-1">
            {fmtLabel(days[0])} ~ {fmtLabel(days[6]).slice(5)}
          </span>
          <button
            type="button"
            onClick={() => onWeekChange(weekStartOf(new Date()))}
            className="ml-1 px-3 py-1 rounded-full text-xs font-bold border cd-border-c cd-text-muted hover:text-[color:var(--cd-primary)] hover:border-[color:var(--cd-primary)] transition"
          >
            오늘
          </button>
        </div>
        <div className="flex items-center gap-2.5 shrink-0">
          <button type="button" onClick={() => onWeekChange(addDaysIso(weekStart, -7))} title="이전 주" aria-label="이전 주"
            className="w-10 h-10 rounded-xl border cd-border-c cd-card-bg flex items-center justify-center cd-text-muted hover:text-[color:var(--cd-primary)] hover:border-[color:var(--cd-primary)] hover:bg-[color:var(--cd-surface)] transition active:scale-95"><ChevronLeft className="w-[18px] h-[18px]" /></button>
          <button type="button" onClick={() => onWeekChange(addDaysIso(weekStart, 7))} title="다음 주" aria-label="다음 주"
            className="w-10 h-10 rounded-xl border cd-border-c cd-card-bg flex items-center justify-center cd-text-muted hover:text-[color:var(--cd-primary)] hover:border-[color:var(--cd-primary)] hover:bg-[color:var(--cd-surface)] transition active:scale-95"><ChevronRight className="w-[18px] h-[18px]" /></button>
        </div>
      </div>

      {/* 한 스크롤 상자 안에 머리·종일 줄(위에 고정)과 시간 축을 함께 둔다 — 세로 스크롤바가 생겨도 열이 어긋나지 않는다.
          좁은 화면에서는 7열이 읽히는 폭(560px)을 지키고 가로로 스크롤한다. */}
      <div ref={scrollRef} className="overflow-auto" style={{ maxHeight: "min(760px, 72vh)", overflowAnchor: "none" }}>
        <div style={{ minWidth: 560 }}>
          <div className="sticky top-0 z-10" style={{ background: "var(--cd-card-solid)" }}>
          {/* 요일·날짜 머리 */}
          <div className="grid border-b cd-border-c" style={{ gridTemplateColumns: cols }}>
            <div />
            {days.map((iso, i) => {
              const off = offDays.get(iso) ?? null;
              const isToday = iso === todayIso;
              const color = off || i === 0 ? "#EF4444" : i === 6 ? "#3B82F6" : "var(--cd-muted)";
              return (
                <div key={iso} className="flex flex-col items-center justify-center py-1.5 min-w-0">
                  <span
                    className="text-[12px] font-semibold tabular-nums px-2 py-0.5 rounded-md"
                    style={isToday ? { background: "var(--cd-primary-fill)", color: "var(--cd-primary-foreground)" } : { color }}
                  >
                    {Number(iso.slice(5, 7))}.{iso.slice(8, 10)}({WEEKDAYS[i]})
                  </span>
                  {off && <span className="text-[9.5px] font-bold truncate max-w-full" style={{ color: "#EF4444" }}>{off.name}</span>}
                </div>
              );
            })}
          </div>

          {/* 종일일정 줄 */}
          <div className="relative grid border-b cd-border-c" style={{ gridTemplateColumns: cols, minHeight: allDayH }}>
            <div className="text-[11px] cd-text-faint flex items-start justify-end pr-2 pt-1.5">종일</div>
            {days.map((iso, i) => (
              <div
                key={iso}
                className={`border-l cd-border-c ${onDayClick ? "cursor-pointer hover:bg-[color:var(--cd-surface)] transition-colors" : ""}`}
                onClick={onDayClick ? () => onDayClick(iso) : undefined}
                title={onDayClick ? `${iso} — ${dayClickHint}` : undefined}
                style={i === todayCol ? { background: "var(--cd-primary-soft)" } : undefined}
              />
            ))}
            {allDaySegs.map(({ ev, colStart, colEnd, lane }) => (
              <button
                key={ev.id}
                type="button"
                onClick={() => onEventClick(ev)}
                className="absolute rounded-md text-[11px] px-1.5 truncate text-left font-semibold"
                style={{
                  left: `calc(${GUTTER}px + (100% - ${GUTTER}px) * ${colStart} / 7 + 2px)`,
                  width: `calc((100% - ${GUTTER}px) * ${colEnd - colStart + 1} / 7 - 4px)`,
                  top: 4 + lane * ALLDAY_LANE_H,
                  height: ALLDAY_LANE_H - 3,
                  background: bgOf(ev),
                  color: TAG_INK,
                }}
                title={ev.title}
              >
                {ev.startTime ? `${ev.startTime} ` : ""}
                {ev.title}
              </button>
            ))}
          </div>

          </div>

          {/* 시간 축 */}
          <div className="relative">
            <div className="relative grid" style={{ gridTemplateColumns: cols, height: 24 * HOUR_H }}>
              <div className="relative">
                {Array.from({ length: 24 }, (_, h) => (
                  <span
                    key={h}
                    className="absolute right-2 text-[11px] tabular-nums cd-text-faint leading-none"
                    style={{ top: h * HOUR_H - (h === 0 ? 0 : 5) }}
                  >
                    {h === 0 ? "" : `${String(h).padStart(2, "0")}:00`}
                  </span>
                ))}
              </div>
              {days.map((iso, i) => (
                <div
                  key={iso}
                  className="relative border-l cd-border-c"
                  style={i === todayCol ? { background: "var(--cd-primary-soft)" } : undefined}
                >
                  {Array.from({ length: 24 }, (_, h) => (
                    <div
                      key={h}
                      className={`border-t ${onDayClick ? "cursor-pointer hover:bg-[color:var(--cd-surface)] transition-colors" : ""}`}
                      style={{ height: HOUR_H, borderColor: "var(--cd-hairline)" }}
                      onClick={onDayClick ? () => onDayClick(iso) : undefined}
                      title={onDayClick ? `${iso} ${String(h).padStart(2, "0")}시 — ${dayClickHint}` : undefined}
                    />
                  ))}
                </div>
              ))}

              {/* 시간 일정 — 겹치면 가로로 나눈다 */}
              {timed.map((b) => {
                const top = (b.start * HOUR_H) / 60;
                const height = Math.max(18, ((b.end - b.start) * HOUR_H) / 60 - 2);
                const dayW = `(100% - ${GUTTER}px) / 7`;
                return (
                  <button
                    key={b.ev.id}
                    type="button"
                    onClick={() => onEventClick(b.ev)}
                    className="absolute rounded-md px-1.5 py-0.5 text-left overflow-hidden flex flex-col"
                    style={{
                      left: `calc(${GUTTER}px + ${dayW} * ${b.day} + ${dayW} * ${b.col} / ${b.cols} + 2px)`,
                      width: `calc(${dayW} / ${b.cols} - 4px)`,
                      top: top + 1,
                      height,
                      background: bgOf(b.ev),
                      color: TAG_INK,
                      boxShadow: "0 0 0 1px var(--cd-card)",
                    }}
                    title={`${b.ev.startTime ?? ""}${b.ev.endTime ? `~${b.ev.endTime}` : ""} ${b.ev.title}`}
                  >
                    <span className="text-[10.5px] tabular-nums leading-tight opacity-80">
                      {b.ev.startTime}
                      {b.ev.endTime ? `~${b.ev.endTime}` : ""}
                    </span>
                    <span className="text-[11px] font-semibold leading-tight break-all">{b.ev.title}</span>
                  </button>
                );
              })}

              {/* 현재 시각 선 — 이번 주를 볼 때만 */}
              {todayCol >= 0 && (
                <div className="absolute pointer-events-none" style={{ left: GUTTER, right: 0, top: nowTop }} aria-hidden="true">
                  <div className="h-px w-full" style={{ background: "var(--cd-error)", opacity: 0.55 }} />
                  <div
                    className="absolute h-[2px]"
                    style={{ left: `calc(100% * ${todayCol} / 7)`, width: "calc(100% / 7)", top: -0.5, background: "var(--cd-error)" }}
                  />
                  <span
                    className="absolute w-2 h-2 rounded-full"
                    style={{ left: `calc(100% * ${todayCol} / 7 - 4px)`, top: -3.5, background: "var(--cd-error)" }}
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

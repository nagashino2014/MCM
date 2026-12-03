import { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { ymdOf } from '@/components/calendar/MonthCalendar';
import { CAL_MUTED, TAG_INK } from '@/lib/calendar/types';
import { useHolidays } from '@/lib/calendar/use-holidays';
import { SHADOW_CARD } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

/**
 * 주간 캘린더 — 웹 일정 메뉴 ScheduleWeekView 의 모바일 이식(2026-12-03).
 *
 * 일~토 7열. 맨 위 '종일' 줄(시각 없는 일정·여러 날 일정, 레인 상한 없음) 아래로 0~24시 시간 축.
 * 시각 있는 일정은 시작~종료 시각만큼의 세로 길이로 그리고(종료 시각이 없으면 1시간), 겹치면 열을 나눠 나란히 둔다.
 * 오늘 열에는 현재 시각 선. 시간 축은 카드 안에서 세로로 넘기며 처음엔 08시부터 보인다 —
 * 요일 머리·종일 줄은 스크롤 밖에 두어 늘 보인다(스크롤 표시줄은 숨겨 열 폭이 머리와 어긋나지 않게).
 */

export interface WeekItem {
  id: string;
  /** YYYY-MM-DD */
  startDate: string;
  endDate?: string | null;
  /** HH:mm — 없으면 종일 일정 */
  startTime?: string | null;
  endTime?: string | null;
  title: string;
  color: string;
  ink?: string;
}

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
/** 한 시간의 높이. */
const HOUR_H = 40;
/** 시각 눈금 열 폭. */
const GUTTER = 30;
/** 카드 안에서 보이는 시간 축 높이(11시간). */
const GRID_VISIBLE_H = HOUR_H * 11;
const FIRST_VISIBLE_HOUR = 8;
const ALLDAY_BAR_H = 18;
const ALLDAY_LANE_H = ALLDAY_BAR_H + 2;
const MIN_ITEM_H = 18;
const DEFAULT_MINUTES = 60;

function dayNum(iso: string): number {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
}

/** 그 날이 속한 주의 일요일(YYYY-MM-DD). */
export function weekStartOf(d: Date): string {
  return ymdOf(new Date(d.getFullYear(), d.getMonth(), d.getDate() - d.getDay()));
}

export function addDaysIso(iso: string, n: number): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return ymdOf(new Date(y, m - 1, d + n));
}

function toMin(t?: string | null): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(t ?? '');
  if (!m) return null;
  return Math.min(24 * 60, Number(m[1]) * 60 + Number(m[2]));
}

/** 종일 줄에 놓을 일정 — 시각이 없거나 여러 날에 걸친 일정. */
function isAllDay(it: WeekItem): boolean {
  return toMin(it.startTime) == null || (!!it.endDate && it.endDate > it.startDate);
}

/** 툴바 기간 표기 — "12월 6일 – 12일", 달을 넘기면 "11월 29일 – 12월 5일". 연도는 화면 머리에 있다. */
function rangeLabel(start: string, end: string): string {
  const [, m1, d1] = start.split('-').map(Number);
  const [, m2, d2] = end.split('-').map(Number);
  return m1 === m2 ? `${m1}월 ${d1}일 – ${d2}일` : `${m1}월 ${d1}일 – ${m2}월 ${d2}일`;
}

interface AllDaySeg {
  item: WeekItem;
  colStart: number;
  colEnd: number;
  lane: number;
}

interface TimedBox {
  item: WeekItem;
  top: number;
  height: number;
  col: number;
  cols: number;
  startMin: number;
  endMin: number;
}

export function WeekCalendar({
  items,
  weekStart,
  onWeekChange,
  onItemPress,
  onDayPress,
}: {
  items: WeekItem[];
  /** 주의 일요일(YYYY-MM-DD) */
  weekStart: string;
  onWeekChange: (weekStart: string) => void;
  onItemPress?: (item: WeekItem) => void;
  /** 요일 머리·빈 시간 칸을 누르면 그 날짜로(새 일정 추가). */
  onDayPress?: (iso: string) => void;
}) {
  const { c, dark } = useTheme();
  const dayInk = dark ? c.text : CAL_MUTED.day;
  const isos = useMemo(() => Array.from({ length: 7 }, (_, i) => addDaysIso(weekStart, i)), [weekStart]);
  const weekEnd = isos[6];
  const base = dayNum(weekStart);
  // 휴무일 — 주가 해를 넘기면 두 해를 함께 본다.
  const h1 = useHolidays(Number(weekStart.slice(0, 4)));
  const h2 = useHolidays(Number(weekEnd.slice(0, 4)));
  const holidayOf = (iso: string) => h1.get(iso) ?? h2.get(iso) ?? null;

  // 현재 시각 선 — 1분마다 갱신.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(t);
  }, []);
  const todayIso = ymdOf(now);
  const todayCol = isos.indexOf(todayIso);
  const nowTop = ((now.getHours() * 60 + now.getMinutes()) / 60) * HOUR_H;

  // 종일 줄 — 주 범위로 자른 조각에 레인을 배정한다(시작 열 순·긴 것 먼저, 상한 없음).
  const { allDay, laneCount } = useMemo(() => {
    const segs: AllDaySeg[] = [];
    for (const it of items) {
      if (!it.startDate || !isAllDay(it)) continue;
      const s = dayNum(it.startDate) - base;
      const e = Math.max(dayNum(it.endDate || it.startDate), dayNum(it.startDate)) - base;
      if (e < 0 || s > 6) continue;
      segs.push({ item: it, colStart: Math.max(s, 0), colEnd: Math.min(e, 6), lane: 0 });
    }
    segs.sort((x, y) => x.colStart - y.colStart || y.colEnd - x.colEnd || x.item.id.localeCompare(y.item.id));
    const lanes: { s: number; e: number }[][] = [];
    for (const sg of segs) {
      let l = lanes.findIndex((lane) => lane.every((iv) => sg.colEnd < iv.s || sg.colStart > iv.e));
      if (l < 0) {
        l = lanes.length;
        lanes.push([]);
      }
      lanes[l].push({ s: sg.colStart, e: sg.colEnd });
      sg.lane = l;
    }
    return { allDay: segs, laneCount: lanes.length };
  }, [items, base]);

  // 시간 일정 — 날짜별로 겹치는 묶음을 만들고 묶음 안에서 열을 나눈다.
  const timed = useMemo(() => {
    const byCol: TimedBox[][] = Array.from({ length: 7 }, () => []);
    for (const it of items) {
      if (!it.startDate || isAllDay(it)) continue;
      const col = dayNum(it.startDate) - base;
      if (col < 0 || col > 6) continue;
      const startMin = toMin(it.startTime) ?? 0;
      const endRaw = toMin(it.endTime);
      const endMin = Math.min(24 * 60, endRaw != null && endRaw > startMin ? endRaw : startMin + DEFAULT_MINUTES);
      byCol[col].push({
        item: it,
        startMin,
        endMin,
        top: (startMin / 60) * HOUR_H,
        height: Math.max(((endMin - startMin) / 60) * HOUR_H, MIN_ITEM_H),
        col: 0,
        cols: 1,
      });
    }
    for (const list of byCol) {
      list.sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin || a.item.id.localeCompare(b.item.id));
      let cluster: TimedBox[] = [];
      let colEnds: number[] = [];
      let clusterEnd = -1;
      const flush = () => {
        for (const b of cluster) b.cols = colEnds.length;
        cluster = [];
        colEnds = [];
      };
      for (const b of list) {
        if (cluster.length && b.startMin >= clusterEnd) flush();
        let k = colEnds.findIndex((end) => end <= b.startMin);
        if (k < 0) {
          k = colEnds.length;
          colEnds.push(b.endMin);
        } else colEnds[k] = b.endMin;
        b.col = k;
        cluster.push(b);
        clusterEnd = Math.max(cluster.length === 1 ? b.endMin : clusterEnd, b.endMin);
      }
      flush();
    }
    return byCol;
  }, [items, base]);

  // 처음엔 08시부터 보이게 — 마운트 후 한 번만 내린다(주를 넘겨도 보던 위치 유지).
  const scrollRef = useRef<ScrollView>(null);
  const didScroll = useRef(false);
  const scrollToMorning = () => {
    if (didScroll.current) return;
    didScroll.current = true;
    // 눈금 글자(선 위로 7 올라가 있다)가 잘리지 않게 조금 덜 내린다.
    scrollRef.current?.scrollTo({ y: FIRST_VISIBLE_HOUR * HOUR_H - 8, animated: false });
  };

  const hasHolidayName = isos.some((iso) => !!holidayOf(iso));
  const allDayH = Math.max(1, laneCount) * ALLDAY_LANE_H + 4;

  return (
    <View
      className="rounded-lg border bg-cd-card px-3 pb-3 pt-4"
      style={[{ borderColor: c.cardBorder }, dark ? SHADOW_CARD.dark : SHADOW_CARD.light]}>
      {/* 툴바 — 기간 + 오늘 / 이전·다음 주 */}
      <View className="flex-row items-center justify-between px-1">
        <View className="flex-row items-center gap-2">
          <Text className="text-[15px] font-semibold text-cd-text">{rangeLabel(weekStart, weekEnd)}</Text>
          <Pressable
            onPress={() => onWeekChange(weekStartOf(new Date()))}
            className="h-8 justify-center rounded-lg border border-cd-border px-3 active:opacity-60">
            <Text className="text-[12px] font-medium" style={{ color: c.text }}>
              오늘
            </Text>
          </Pressable>
        </View>
        <View className="flex-row gap-1.5">
          <NavButton icon="chevron-back" label="이전 주" onPress={() => onWeekChange(addDaysIso(weekStart, -7))} />
          <NavButton icon="chevron-forward" label="다음 주" onPress={() => onWeekChange(addDaysIso(weekStart, 7))} />
        </View>
      </View>

      {/* 요일·날짜 머리 */}
      <View className="mt-3 flex-row" style={{ paddingLeft: GUTTER }}>
        {isos.map((iso, i) => {
          const holiday = holidayOf(iso);
          const red = i === 0 || !!holiday;
          const isToday = iso === todayIso;
          return (
            <Pressable
              key={iso}
              onPress={onDayPress ? () => onDayPress(iso) : undefined}
              disabled={!onDayPress}
              accessibilityRole="button"
              accessibilityLabel={`${iso} ${WEEKDAYS[i]}요일${holiday ? ` ${holiday}` : ''}`}
              className="flex-1 items-center px-[1px] pb-1">
              <Text className="text-[11px] font-medium" style={{ color: red ? CAL_MUTED.sun : i === 6 ? CAL_MUTED.sat : CAL_MUTED.weekdayLabel }}>
                {WEEKDAYS[i]}
              </Text>
              <View className="mt-0.5 h-[26px] w-[26px] items-center justify-center rounded-full" style={{ backgroundColor: isToday ? c.primaryFill : 'transparent' }}>
                <Text
                  className="text-[13px] font-semibold"
                  style={{ color: isToday ? '#ffffff' : red ? CAL_MUTED.sun : i === 6 ? CAL_MUTED.sat : dayInk }}>
                  {Number(iso.slice(8, 10))}
                </Text>
              </View>
              {hasHolidayName ? (
                <Text numberOfLines={1} className="w-full text-center text-[10px] font-medium" style={{ color: CAL_MUTED.sun, height: 12, lineHeight: 12 }}>
                  {holiday ?? ''}
                </Text>
              ) : null}
            </Pressable>
          );
        })}
      </View>

      {/* 종일 줄 */}
      <View className="flex-row border-b border-t border-cd-border">
        <View style={{ width: GUTTER }} className="justify-center">
          <Text className="text-[10px] font-medium text-cd-muted">종일</Text>
        </View>
        <View className="flex-1" style={{ height: allDayH }}>
          {allDay.map((sg) => (
            <View
              key={`${sg.item.id}:${sg.colStart}`}
              pointerEvents="box-none"
              style={{
                position: 'absolute',
                left: `${(sg.colStart / 7) * 100}%`,
                width: `${((sg.colEnd - sg.colStart + 1) / 7) * 100}%`,
                top: 2 + sg.lane * ALLDAY_LANE_H,
                height: ALLDAY_BAR_H,
                paddingHorizontal: 1,
              }}>
              <Pressable
                onPress={onItemPress ? () => onItemPress(sg.item) : undefined}
                disabled={!onItemPress}
                accessibilityRole="button"
                accessibilityLabel={`${sg.item.title} 종일`}
                className="flex-1 justify-center rounded-sm px-1 active:opacity-70"
                style={{ backgroundColor: sg.item.color }}>
                <Text numberOfLines={1} className="text-[10px] font-medium" style={{ color: sg.item.ink ?? TAG_INK }}>
                  {sg.item.title}
                </Text>
              </Pressable>
            </View>
          ))}
        </View>
      </View>

      {/* 시간 축 — 카드 안에서 세로로 넘긴다 */}
      <ScrollView
        ref={scrollRef}
        style={{ height: GRID_VISIBLE_H }}
        nestedScrollEnabled
        showsVerticalScrollIndicator={false}
        onLayout={scrollToMorning}>
        <View className="flex-row" style={{ height: 24 * HOUR_H }}>
          {/* 시각 눈금 */}
          <View style={{ width: GUTTER }}>
            {Array.from({ length: 24 }, (_, h) =>
              h === 0 ? null : (
                <Text
                  key={h}
                  className="text-[10px] text-cd-muted"
                  style={{ position: 'absolute', top: h * HOUR_H - 7, left: 0, fontVariant: ['tabular-nums'] }}>
                  {String(h).padStart(2, '0')}
                </Text>
              )
            )}
          </View>

          <View className="flex-1 flex-row">
            {/* 시 구분선 */}
            {Array.from({ length: 24 }, (_, h) =>
              h === 0 ? null : (
                <View
                  key={h}
                  pointerEvents="none"
                  style={{ position: 'absolute', left: 0, right: 0, top: h * HOUR_H, height: 1, backgroundColor: c.border, opacity: 0.6 }}
                />
              )
            )}
            {isos.map((iso, col) => (
              <Pressable
                key={iso}
                onPress={onDayPress ? () => onDayPress(iso) : undefined}
                disabled={!onDayPress}
                accessible={false}
                className="flex-1"
                style={{ borderLeftWidth: 1, borderLeftColor: c.border }}>
                {timed[col].map((b) => {
                  const label = `${b.item.startTime ?? ''}${b.item.endTime ? `~${b.item.endTime}` : ''}`;
                  return (
                    <Pressable
                      key={b.item.id}
                      onPress={onItemPress ? () => onItemPress(b.item) : undefined}
                      disabled={!onItemPress}
                      accessibilityRole="button"
                      accessibilityLabel={`${b.item.title} ${label}`}
                      className="overflow-hidden rounded-sm px-[3px] py-[1px] active:opacity-70"
                      style={{
                        position: 'absolute',
                        top: b.top + 1,
                        height: b.height - 2,
                        left: `${(b.col / b.cols) * 100}%`,
                        width: `${100 / b.cols}%`,
                        backgroundColor: b.item.color,
                        borderWidth: 1,
                        borderColor: c.card,
                      }}>
                      {/* 시각 줄은 혼자 한 열을 쓸 때만 — 나란히 나뉜 좁은 칸에서는 "10:/00"처럼 글자 단위로 끊긴다(시각은 눈금으로 읽힌다). */}
                      {b.cols === 1 && b.height >= 34 ? (
                        <Text numberOfLines={1} className="text-[10px]" style={{ color: b.item.ink ?? TAG_INK, lineHeight: 12, opacity: 0.8 }}>
                          {b.item.startTime}
                        </Text>
                      ) : null}
                      <Text
                        numberOfLines={Math.max(1, Math.floor((b.height - 4 - (b.cols === 1 && b.height >= 34 ? 12 : 0)) / 12))}
                        className="text-[10px] font-medium"
                        style={{ color: b.item.ink ?? TAG_INK, lineHeight: 12 }}>
                        {b.item.title}
                      </Text>
                    </Pressable>
                  );
                })}
                {col === todayCol ? (
                  <View pointerEvents="none" style={{ position: 'absolute', left: -3, right: 0, top: nowTop - 1, height: 2, backgroundColor: c.error }}>
                    <View style={{ position: 'absolute', left: 0, top: -2, width: 6, height: 6, borderRadius: 3, backgroundColor: c.error }} />
                  </View>
                ) : null}
              </Pressable>
            ))}
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

/** 이전·다음 주 — MonthCalendar 의 NavButton 과 같은 모양(32×32, 반경 10). */
function NavButton({ icon, label, onPress }: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void }) {
  const { c } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={label}
      className="h-8 w-8 items-center justify-center rounded-lg active:opacity-60"
      style={{ backgroundColor: c.surface }}>
      <Ionicons name={icon} size={16} color={c.muted} />
    </Pressable>
  );
}

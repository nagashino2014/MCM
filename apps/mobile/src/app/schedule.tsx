import { ShellBackground } from '@/theme/ShellBackground';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Dimensions, Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';

import {
  Badge,
  Button,
  Card,
  CardRow,
  EmptyState,
  FilterPill,
  PullRefresh,
  ScreenHeader,
  SegmentedTabs,
  Sheet,
  SkeletonList,
  useToast,
  type SegmentItem,
} from '@/components/ui';
import { CalendarPeopleStrip } from '@/components/calendar/CalendarPeopleStrip';
import { MonthCalendar, ymdOf, type CalendarBar } from '@/components/calendar/MonthCalendar';
import { WeekCalendar, addDaysIso, weekStartOf, type WeekItem } from '@/components/calendar/WeekCalendar';
import { OrgPickerSheet } from '@/components/pickers/OrgPickerSheet';
import { apiJson } from '@/lib/api';
import { kvGet, kvSet } from '@/lib/kv';
import { openAttachment } from '@/lib/open-attachment';
import { useApi } from '@/lib/use-api';
import { addDays } from '@/lib/todo-utils';
import { useTheme } from '@/theme/useTheme';
import {
  CALENDAR_TAG_LABELS,
  CALENDAR_KIND_LABELS,
  DEFAULT_CALENDAR_PREFS,
  ENTRY_ACTIONS,
  MAX_CALENDAR_REF_PEOPLE,
  REFS_BULK_KEY,
  SCHEDULE_FORMS,
  TAG_ORDER,
  TAG_TINT,
  refsKeysOf,
  type CalendarAccess,
  type CalendarEntry,
  type CalendarEvent,
  type CalendarPerson,
  type CalendarPrefs,
  type CalendarPrefsResponse,
  type CalendarRefs,
  type CalendarTagKey,
  tagTint,
  TAG_LIST_ORDER,
} from '@/lib/calendar/types';

/**
 * 일정 — 데스크탑 `/calendar`(G6-C)의 모바일 이식. KESI Frosted 규격(2026-11-03).
 *
 * 태그 칩(가로 스크롤 FilterPill 8개, 복수 토글·서버 저장) → 월 캘린더(카테고리 색의 **연속 일정 바**, 할 일만 휴일에서 끊김)
 * → 카테고리별 목록 카드. 웹은 캘린더 바를 누르면 하단 카드로 스크롤·강조하지만, 모바일에서는 **상세 시트**를 연다
 * (좁은 화면에서 스크롤 점프는 맥락을 잃는다 — 축소 대신 재배치 원칙).
 *
 * 새 일정 등록은 **기안으로 보낸다** — 출장·교육·휴가는 전부 결재 문서가 원천이고,
 * 일정은 그 문서의 투영이다(웹과 같은 원칙). 영업 스케줄만 예외로 직접 등록한다(P5).
 * 회의·면접·미팅(219)은 결재 없이 직접 등록한다(/calendar-entry) — 웹 날짜 셀 메뉴와 같은 구성.
 *
 * 2026-12-03 웹과 맞춤: [주간 | 월간] 보기 전환(주간 = WeekCalendar), '선택 인원' 체크 칩 줄(체크를 풀면 그 사람 일정만 숨김,
 * refs.hiddenIds 로 웹과 공유), 개인 선택 상한 12명.
 */

const monthKey = (y: number, m0: number) => `${y}-${String(m0 + 1).padStart(2, '0')}`;

type CalView = 'week' | 'month';
const VIEW_TABS: SegmentItem<CalView>[] = [
  { key: 'week', label: '주간' },
  { key: 'month', label: '월간' },
];
/** 마지막으로 본 보기(기기별) — 웹의 localStorage mcm.calendar.view 와 같은 뜻. 기본은 월간. */
const VIEW_KV_KEY = 'calendar.view';

/**
 * 연속 일정 병합(2026-11-04 사용자 요청) — 서버는 연차·출장을 **날짜별 이벤트**로 내려주므로(3일 연차 = 3건),
 * 같은 태그·같은 제목이 하루 간격 없이 이어지면 하나로 합친다. 합친 항목의 id 는 첫 날 이벤트라 탭하면 그 상세가 열린다.
 */
function mergeRuns<T extends { startDate: string; endDate?: string | null }>(list: CalendarEvent[], make: (e: CalendarEvent) => T): T[] {
  const sorted = list.slice().sort((a, b) => a.startDate.localeCompare(b.startDate));
  const out: T[] = [];
  const lastByKey = new Map<string, T>();
  for (const e of sorted) {
    const key = `${e.tag}|${e.title}`;
    const last = lastByKey.get(key);
    if (last && e.startDate <= addDays(last.endDate ?? last.startDate, 1)) {
      if (e.endDate > (last.endDate ?? last.startDate)) last.endDate = e.endDate;
      continue;
    }
    const item = make(e);
    out.push(item);
    lastByKey.set(key, item);
  }
  return out;
}

export default function ScheduleScreen() {
  const { c } = useTheme();
  const router = useRouter();
  const now = useMemo(() => new Date(), []);
  const [cur, setCur] = useState({ y: now.getFullYear(), m: now.getMonth() });
  const [tags, setTags] = useState<CalendarTagKey[]>([...DEFAULT_CALENDAR_PREFS.tags]);
  const [refs, setRefs] = useState<CalendarRefs>({ ...DEFAULT_CALENDAR_PREFS.refs });
  /** 선택 인원의 이름·직급 — prefs 응답(refPeople)과 인원 선택 시트에서 고른 사람으로 채운다. */
  const [refPeople, setRefPeople] = useState<CalendarPerson[]>([]);
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  const [view, setView] = useState<CalView>('month');
  const [weekStart, setWeekStart] = useState(() => weekStartOf(new Date()));
  const toast = useToast();
  useEffect(() => {
    let alive = true;
    kvGet<CalView>(VIEW_KV_KEY).then((v) => {
      if (alive && v?.value === 'week') setView('week');
    });
    return () => {
      alive = false;
    };
  }, []);
  const [detail, setDetail] = useState<CalendarEvent | null>(null);
  /** 직접 등록 일정(회의·면접·미팅)의 본문 — 상세 시트에서 장소·참석자·공고·이력서를 보여주기 위해 따로 받는다. */
  const [entry, setEntry] = useState<CalendarEntry | null>(null);
  useEffect(() => {
    const id = detail?.entryId;
    if (!id) return;
    let alive = true;
    apiJson<{ entry: CalendarEntry }>(`/api/calendar/entries/${encodeURIComponent(id)}`)
      .then((d) => alive && setEntry(d.entry))
      .catch(() => {
        /* 본문 실패 시 이벤트 정보만 표시 */
      });
    return () => {
      alive = false;
    };
  }, [detail?.entryId]);
  const closeDetail = () => {
    setDetail(null);
    setEntry(null);
  };
  const [newFor, setNewFor] = useState<string | null>(null);
  const [refsOpen, setRefsOpen] = useState(false);

  // 설정 로드(1회) — 이후 태그·선택 대상 변경 시 서버에 저장한다.
  useEffect(() => {
    let alive = true;
    apiJson<CalendarPrefsResponse>('/api/calendar/prefs')
      .then((p) => {
        if (!alive) return;
        if (Array.isArray(p.tags) && p.tags.length) setTags(p.tags);
        if (p.refs) setRefs(p.refs);
        if (Array.isArray(p.refPeople)) setRefPeople(p.refPeople);
      })
      .catch(() => {
        /* 설정 실패는 기본값으로 */
      })
      .finally(() => alive && setPrefsLoaded(true));
    return () => {
      alive = false;
    };
  }, []);

  const savePrefs = useCallback(
    (next: Partial<CalendarPrefs>): Promise<CalendarPrefsResponse | null> => {
      if (!prefsLoaded) return Promise.resolve(null);
      return apiJson<CalendarPrefsResponse>('/api/calendar/prefs', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(next),
      }).catch(() => {
        /* 저장 실패는 조용히 — 화면 상태는 유지된다 */
        return null;
      });
    },
    [prefsLoaded]
  );

  // 조회 범위 — 월간은 그 달, 주간은 그 주가 걸친 달(달을 넘기는 주는 두 달을 받아 합친다).
  const weekEnd = addDaysIso(weekStart, 6);
  const month = view === 'week' ? weekStart.slice(0, 7) : monthKey(cur.y, cur.m);
  const month2 = view === 'week' && weekEnd.slice(0, 7) !== month ? weekEnd.slice(0, 7) : null;
  const tagQs = tags.join(',');
  const { data, loading, refreshing, reload } = useApi<{ events: CalendarEvent[]; salesDenied?: boolean; access?: CalendarAccess }>(
    `/api/calendar?month=${month}&tags=${tagQs}`,
    { cache: true }
  );
  const second = useApi<{ events: CalendarEvent[] }>(`/api/calendar?month=${month2 ?? month}&tags=${tagQs}`, {
    cache: true,
    skip: !month2,
  });
  const events = useMemo(() => {
    const a = data?.events ?? [];
    if (!month2) return a;
    const seen = new Set(a.map((e) => e.id));
    return [...a, ...(second.data?.events ?? []).filter((e) => !seen.has(e.id))];
  }, [data, second.data, month2]);
  const access: CalendarAccess = data?.access ?? { meeting: false, interview: false };
  const reloadAll = async () => {
    await Promise.all([reload(), month2 ? second.reload() : null]);
  };

  // 등록/편집 화면에서 돌아오면 다시 읽는다(첫 포커스는 useApi 가 이미 로드하므로 건너뜀).
  // ⚠ useApi 의 reload 는 렌더마다 새 함수다 — 의존성에 넣으면 useFocusEffect 가 매 렌더 재실행돼
  //   reload→리렌더→reload 무한 루프(상단 새로고침 표시 반복·시트 미표시·아바타 점멸, 09-04 실기기 실측).
  //   ref 로 최신 reload 를 들고 콜백은 고정한다.
  const reloadRef = useRef(reloadAll);
  useEffect(() => {
    reloadRef.current = reloadAll;
  });
  const firstFocus = useRef(true);
  useFocusEffect(
    useCallback(() => {
      if (firstFocus.current) {
        firstFocus.current = false;
        return;
      }
      void reloadRef.current();
    }, [])
  );

  /** 숨긴 인원의 '선택' 일정을 뺀 화면용 목록 — 캘린더·하단 목록 모두 이것을 쓴다. */
  const visibleEvents = useMemo(() => {
    const hidden = new Set(refs.hiddenIds ?? []);
    if (!hidden.size) return events;
    return events.filter((ev) => {
      const keys = refsKeysOf(ev, refs.employeeIds);
      return keys.length === 0 || keys.some((k) => !hidden.has(k));
    });
  }, [events, refs]);

  // 하단 목록은 보이는 범위만 — 주간은 두 달 치를 받아 오므로 그 주에 걸친 일정으로 줄인다.
  const rangeEvents = useMemo(
    () => (view === 'month' ? visibleEvents : visibleEvents.filter((e) => e.startDate <= weekEnd && (e.endDate || e.startDate) >= weekStart)),
    [visibleEvents, view, weekStart, weekEnd]
  );

  // '선택 인원' 칩 옆 건수 — 지금 보이는 범위(달·주)에 걸친 '선택' 일정 수(숨긴 사람도 센다).
  const refsCounts = useMemo(() => {
    const [from, to] = view === 'month' ? [`${month}-01`, `${month}-31`] : [weekStart, weekEnd];
    const out = new Map<string, number>();
    for (const e of events) {
      if (e.canceled || e.startDate > to || (e.endDate || e.startDate) < from) continue;
      for (const k of refsKeysOf(e, refs.employeeIds)) out.set(k, (out.get(k) ?? 0) + 1);
    }
    return out;
  }, [events, refs.employeeIds, view, month, weekStart, weekEnd]);

  const bars: CalendarBar[] = useMemo(
    () =>
      mergeRuns(
        visibleEvents.filter((e) => !e.canceled),
        (e): CalendarBar => ({
          id: e.id,
          startDate: e.startDate,
          endDate: e.endDate,
          title: e.title,
          color: tagTint(e.tag).pillBg,
          ink: tagTint(e.tag).text,
          // 할 일은 근무일 단위라 토·일·공휴일에서 바를 끊는다. 출장·휴가 등은 휴일을 포함해 잇는다.
          breakOnHoliday: e.tag === 'todo',
        })
      ),
    [visibleEvents]
  );

  // 주간 — 시각 있는 하루 일정은 그대로 시간 축에, 나머지(종일·여러 날)는 날짜별 이벤트를 이어 붙여 종일 줄에.
  const weekItems: WeekItem[] = useMemo(() => {
    const live = visibleEvents.filter((e) => !e.canceled);
    const toItem = (e: CalendarEvent): WeekItem => ({
      id: e.id,
      startDate: e.startDate,
      endDate: e.endDate,
      startTime: e.startTime,
      endTime: e.endTime ?? null,
      title: e.title,
      color: tagTint(e.tag).pillBg,
      ink: tagTint(e.tag).text,
    });
    const isTimed = (e: CalendarEvent) => !!e.startTime && (!e.endDate || e.endDate === e.startDate);
    return [
      ...live.filter(isTimed).map(toItem),
      ...mergeRuns(
        live.filter((e) => !isTimed(e)),
        (e): WeekItem => ({ ...toItem(e), startTime: null, endTime: null })
      ),
    ];
  }, [visibleEvents]);

  /** 카테고리별 묶음 — 켜둔 태그 순서대로. */
  const grouped = useMemo(() => {
    const map = new Map<CalendarTagKey, CalendarEvent[]>();
    for (const e of rangeEvents) {
      const arr = map.get(e.tag) ?? [];
      arr.push(e);
      map.set(e.tag, arr);
    }
    for (const arr of map.values()) {
      arr.sort((a, b) => a.startDate.localeCompare(b.startDate) || (a.startTime ?? '').localeCompare(b.startTime ?? ''));
    }
    return TAG_LIST_ORDER.filter((t) => tags.includes(t) && map.has(t)).map((t) => ({ tag: t, list: map.get(t)! }));
  }, [rangeEvents, tags]);

  const toggleTag = (t: CalendarTagKey) => {
    const next = tags.includes(t) ? tags.filter((x) => x !== t) : [...tags, t];
    if (!next.length) return; // 전부 끄면 볼 게 없다
    setTags(next);
    void savePrefs({ tags: next });
  };

  // '선택 인원' 칩 체크 — 숨김만 바꾸므로 다시 조회하지 않는다(화면에서 거른다).
  const hasBulk = refs.all || refs.deptIds.length > 0;
  const setHidden = (hiddenIds: string[]) => {
    const next = { ...refs, hiddenIds };
    setRefs(next);
    void savePrefs({ refs: next });
  };
  const toggleHidden = (id: string) => {
    const cur0 = refs.hiddenIds ?? [];
    setHidden(cur0.includes(id) ? cur0.filter((x) => x !== id) : [...cur0, id]);
  };
  const toggleAllHidden = (show: boolean) => setHidden(show ? [] : [...refs.employeeIds, ...(hasBulk ? [REFS_BULK_KEY] : [])]);

  // 보기 전환 — 주간으로 가면 보던 달의 오늘(없으면 1일)이 든 주, 월간으로 가면 보던 주의 수요일이 든 달.
  const changeView = (v: CalView) => {
    if (v === view) return;
    if (v === 'week') {
      const t = new Date();
      setWeekStart(t.getFullYear() === cur.y && t.getMonth() === cur.m ? weekStartOf(t) : weekStartOf(new Date(cur.y, cur.m, 1)));
    } else {
      const mid = addDaysIso(weekStart, 3);
      setCur({ y: Number(mid.slice(0, 4)), m: Number(mid.slice(5, 7)) - 1 });
    }
    setView(v);
    void kvSet(VIEW_KV_KEY, v);
  };
  const shownYm = view === 'week' ? addDaysIso(weekStart, 3) : ymdOf(new Date(cur.y, cur.m, 1));

  const period = (e: CalendarEvent) =>
    `${e.startDate}${e.endDate && e.endDate !== e.startDate ? ` ~ ${e.endDate}` : ''}${
      e.startTime ? ` ${e.startTime}${e.endTime ? `~${e.endTime}` : ''}` : ''
    }`;

  return (
    <SafeAreaView edges={['top']} className="flex-1 bg-transparent">
      <ShellBackground />
      <ScreenHeader
        title="일정"
        subtitle={`${shownYm.slice(0, 4)}년 ${Number(shownYm.slice(5, 7))}월${view === 'week' ? ' · 주간' : ''}`}
        back
        variant="sub"
        right={<Button label="참조 지정" variant="ghost" size="sm" icon="people-outline" onPress={() => setRefsOpen(true)} />}
      />
      <ScrollView
        contentContainerStyle={{ padding: 18, gap: 14, paddingBottom: 40 }}
        refreshControl={<PullRefresh refreshing={refreshing || second.refreshing} onRefresh={reloadAll} tintColor={c.faint} />}>
        {/* 필터 칩 — 공용 FilterPill(선택 = 카테고리 틴트 바탕 + 컬러 글자 + 색 점). 8개('할 일' 추가)를 **한 줄, 캘린더 폭에 균등**하게
            (sm 28px·글자 11, 2026-11-04 사용자 결정 — 스크롤·줄바꿈 없이 원래대로 1행). 영업 권한 없음(salesDenied)은 disabled. */}
        <View className="flex-row gap-1">
          {TAG_ORDER.map((t) => {
            const tint = TAG_TINT[t];
            return (
              <FilterPill
                key={t}
                size="sm"
                grow
                label={CALENDAR_TAG_LABELS[t]}
                active={tags.includes(t)}
                onPress={() => toggleTag(t)}
                dot={tint.dot}
                tint={{ bg: tint.bg, text: tint.text }}
                tintBorder="always"
                disabled={t === 'sales' && !!data?.salesDenied}
              />
            );
          })}
        </View>

        {/* '선택' 인원별 체크 — 지정한 사람이 있을 때만(지정은 머리의 [참조 지정]·칩 줄의 [편집]). */}
        {refs.employeeIds.length || hasBulk ? (
          <CalendarPeopleStrip
            refs={refs}
            people={refPeople}
            refsOn={tags.includes('refs')}
            counts={refsCounts}
            onToggle={toggleHidden}
            onToggleAll={toggleAllHidden}
            onEdit={() => setRefsOpen(true)}
            onTurnOnRefs={() => toggleTag('refs')}
          />
        ) : null}

        {/* 보기 전환 — 웹 일정 달력 왼쪽 위 [주간 | 월간]과 같은 순서 */}
        <View className="flex-row">
          <SegmentedTabs items={VIEW_TABS} value={view} onChange={changeView} bare />
        </View>

        {view === 'week' ? (
          <WeekCalendar
            items={weekItems}
            weekStart={weekStart}
            onWeekChange={setWeekStart}
            onItemPress={(it) => setDetail(events.find((e) => e.id === it.id) ?? null)}
            onDayPress={(iso) => setNewFor(iso)}
          />
        ) : (
          <MonthCalendar
            events={bars}
            year={cur.y}
            month0={cur.m}
            onMonthChange={(y, m) => setCur({ y, m })}
            onEventPress={(bar) => setDetail(events.find((e) => e.id === bar.id) ?? null)}
            onDayPress={(iso) => setNewFor(iso)}
          />
        )}

        {loading && !events.length ? (
          <SkeletonList count={3} />
        ) : !grouped.length ? (
          <EmptyState icon="calendar-outline" title={view === 'week' ? '이 주에 표시할 일정이 없습니다' : '이 달에 표시할 일정이 없습니다'} />
        ) : (
          grouped.map(({ tag, list }) => (
            <Card
              key={tag}
              title={CALENDAR_TAG_LABELS[tag]}
              badge={
                <View className="rounded-full px-2 py-[2px]" style={{ backgroundColor: c.surface }}>
                  <Text className="text-[12px] font-medium" style={{ color: c.muted }}>
                    {list.length}
                  </Text>
                </View>
              }
              icon={<View style={{ backgroundColor: tagTint(tag).dot }} className="h-2 w-2 rounded-full" />}>
              <View className="mt-1">
                {list.map((e, i) => (
                  <CardRow
                    key={e.id}
                    first={i === 0}
                    title={e.title}
                    meta={`${CALENDAR_KIND_LABELS[e.kind] ?? '일정'} · ${period(e)}`}
                    onPress={() => setDetail(e)}
                  />
                ))}
              </View>
            </Card>
          ))
        )}
      </ScrollView>

      {/* 일정 상세 — 종류별 항목(회의/면접/미팅=장소·참석자·부가정보, 휴가=휴가자·사유, 출장·교육=대상·내용 …).
          본문 높이는 화면의 55% 로 **고정**(내용이 적어도 같은 높이, 넘치면 내부 스크롤)해 버튼이 잘리지 않게 한다(사용자 피드백 09-04). 버튼은 footer 슬롯. */}
      <Sheet
        visible={!!detail}
        onClose={closeDetail}
        title={detail?.title ?? '일정'}
        footer={
          detail?.entryId ? (
            <View className="flex-1">
              <Button
                label={detail.canEdit ? '일정 편집' : '일정 상세'}
                variant={detail.canEdit ? 'primary' : 'soft'}
                onPress={() => {
                  const id = detail.entryId as string;
                  closeDetail();
                  router.push({ pathname: '/calendar-entry', params: { entryId: id } });
                }}
              />
            </View>
          ) : detail?.docId ? (
            <View className="flex-1">
              <Button
                label="결재 문서 보기"
                onPress={() => {
                  const id = detail.docId as string;
                  closeDetail();
                  router.push({ pathname: '/approval/[docId]', params: { docId: id } });
                }}
              />
            </View>
          ) : undefined
        }>
        {detail ? <DetailBody ev={detail} entry={detail.entryId && entry?.entryId === detail.entryId ? entry : null} /> : null}
      </Sheet>

      {/* 날짜 탭 → 새 일정(기안으로) */}
      <Sheet visible={!!newFor} onClose={() => setNewFor(null)} title={`${newFor ?? ''} 일정 추가`}>
        <View className="gap-1 pb-2">
          <Text className="pb-1 text-[13px] text-cd-muted">
            출장·교육·휴가 일정은 결재 문서에서 만들어집니다. 양식을 고르면 날짜가 채워집니다.
          </Text>
          {SCHEDULE_FORMS.map((f) => (
            <Pressable
              key={f.formId}
              onPress={() => {
                const date = newFor;
                setNewFor(null);
                router.push({ pathname: '/approval/draft', params: { formId: f.formId, date: date ?? '' } });
              }}
              className="flex-row items-center gap-2 rounded-lg px-4 py-3 active:opacity-70">
              <Ionicons name="create-outline" size={17} color={c.primary} />
              <Text className="flex-1 text-[15px] text-cd-text">{f.label}</Text>
              <Ionicons name="chevron-forward" size={15} color={c.faint} />
            </Pressable>
          ))}
          {/* 직접 등록(219) — 회의는 관리자·임원, 면접은 면접 관리자, 미팅은 누구나 */}
          <View className="my-1 h-px bg-cd-border" />
          <Text className="pb-1 text-[13px] text-cd-muted">회의·면접·미팅은 캘린더에 바로 등록됩니다. 참석자에게 알림이 갑니다.</Text>
          {ENTRY_ACTIONS.map((a) => {
            const allowed = a.needs ? access[a.needs] : true;
            return (
              <Pressable
                key={a.kind}
                disabled={!allowed}
                onPress={() => {
                  const date = newFor;
                  setNewFor(null);
                  router.push({ pathname: '/calendar-entry', params: { kind: a.kind, date: date ?? '' } });
                }}
                className="flex-row items-center gap-2 rounded-lg px-4 py-3 active:opacity-70"
                style={{ opacity: allowed ? 1 : 0.4 }}>
                <Ionicons name="calendar-outline" size={17} color={c.primary} />
                <View className="flex-1">
                  <Text className="text-[15px] text-cd-text">{a.label}</Text>
                  <Text className="text-[12px] text-cd-muted">{a.hint}</Text>
                </View>
                <Ionicons name="chevron-forward" size={15} color={c.faint} />
              </Pressable>
            );
          })}
        </View>
      </Sheet>

      {/* '선택' 태그 대상 지정 */}
      <OrgPickerSheet
        visible={refsOpen}
        title="참조 대상 지정"
        hint={
          refs.employeeIds.length >= MAX_CALENDAR_REF_PEOPLE
            ? `개인은 최대 ${MAX_CALENDAR_REF_PEOPLE}명까지입니다(지금 ${refs.employeeIds.length}명). 더 넣으려면 먼저 한 명을 빼 주세요.`
            : `여기서 고른 인원의 일정이 '선택' 태그로 함께 표시됩니다. 개인 ${refs.employeeIds.length}/${MAX_CALENDAR_REF_PEOPLE}명 — 홈 캘린더·웹과 같은 설정입니다.`
        }
        multi
        selectedIds={refs.employeeIds}
        onSelect={(emp) => {
          const has = refs.employeeIds.includes(emp.employeeId);
          if (!has && refs.employeeIds.length >= MAX_CALENDAR_REF_PEOPLE) {
            toast.show(`선택 인원은 최대 ${MAX_CALENDAR_REF_PEOPLE}명까지입니다.`, 'info');
            return;
          }
          // 뺀 사람의 숨김 표시는 함께 버린다(서버도 같은 규칙으로 거른다).
          const next: CalendarRefs = has
            ? {
                ...refs,
                employeeIds: refs.employeeIds.filter((id) => id !== emp.employeeId),
                hiddenIds: (refs.hiddenIds ?? []).filter((id) => id !== emp.employeeId),
              }
            : { ...refs, employeeIds: [...refs.employeeIds, emp.employeeId] };
          setRefs(next);
          if (!has && !refPeople.some((p) => p.employeeId === emp.employeeId)) {
            setRefPeople((prev) => [...prev, { employeeId: emp.employeeId, name: emp.name, positionName: emp.positionName, deptName: null }]);
          }
          // 응답의 이름 목록은 합치기만 한다 — 연달아 누르면 늦게 온 옛 응답이 새 이름을 지우지 않게.
          void savePrefs({ refs: next }).then((d) => {
            if (!Array.isArray(d?.refPeople)) return;
            setRefPeople((prev) => [...prev, ...d.refPeople!.filter((p) => !prev.some((x) => x.employeeId === p.employeeId))]);
          });
          if (!tags.includes('refs')) toggleTag('refs');
        }}
        onClose={() => {
          setRefsOpen(false);
          void reloadAll();
        }}
      />
    </SafeAreaView>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View className="gap-1">
      <Text className="text-[12px] font-medium text-cd-muted">{label}</Text>
      {children}
    </View>
  );
}
function Txt({ v }: { v: string | null | undefined }) {
  return <Text className="text-[14px] leading-6 text-cd-text">{v && v.trim() ? v : '-'}</Text>;
}

/** 상세 시트 본문 — 일정 종류에 맞는 항목만 배치한다. */
function DetailBody({ ev, entry }: { ev: CalendarEvent; entry: CalendarEntry | null }) {
  const { c } = useTheme();
  // 고정 높이 — 종류마다 항목 수가 달라도 시트 크기가 흔들리지 않게 한다(사용자 요청: 비고정 → 고정).
  const fixedH = Math.round(Dimensions.get('window').height * 0.55);
  const period = `${ev.startDate}${ev.endDate && ev.endDate !== ev.startDate ? ` ~ ${ev.endDate}` : ''}${
    ev.startTime ? ` ${ev.startTime}${ev.endTime ? `~${ev.endTime}` : ''}` : ''
  }`;
  const people = entry?.attendees ?? ev.people;
  const isEntry = ev.kind === 'meeting' || ev.kind === 'interview' || ev.kind === 'visit';
  // 휴가는 제목이 "[종류] : [휴가자]" — 대상 인원 배열이 비어 있어 제목에서 이름을 꺼낸다.
  const leaveName = ev.kind === 'leave' ? ev.title.split(' : ').slice(1).join(' : ') : '';
  const peopleLabel =
    ev.kind === 'leave' ? '휴가자' : ev.kind === 'trip' ? '출장자' : ev.kind === 'vehicle' ? '이용자' : ev.kind === 'sales' ? '담당' : isEntry ? '참석자' : '대상';
  const summaryLabel =
    ev.kind === 'leave' ? '사유' : ev.kind === 'trip' ? '목적' : ev.kind === 'vehicle' ? '이용시간' : ev.kind === 'meeting' ? '비고' : ev.kind === 'interview' ? '채용 공고' : ev.kind === 'visit' ? '방문자·관련 업무' : '내용';
  const location = entry?.location ?? ev.location ?? null;

  return (
    <ScrollView style={{ height: fixedH }} contentContainerStyle={{ gap: 14, paddingBottom: 8 }} showsVerticalScrollIndicator={false}>
      <View className="flex-row items-center gap-2">
        <Badge label={CALENDAR_KIND_LABELS[ev.kind] ?? '일정'} tone="neutral" />
        <Text className="text-[14px] font-semibold text-cd-text">{period}</Text>
        {ev.canceled ? <Badge label="미시행" tone="neutral" /> : null}
      </View>

      {isEntry ? (
        <Row label="장소">
          <Txt v={location} />
        </Row>
      ) : null}

      {ev.kind === 'interview' ? (
        <Row label="채용 공고">
          <Txt v={entry?.extra.postingTitle ?? ev.summary} />
        </Row>
      ) : null}
      {ev.kind === 'visit' ? (
        <>
          <Row label="방문자">
            <Txt v={entry?.extra.visitors ?? ev.summary} />
          </Row>
          <Row label="관련 업무">
            <Txt v={entry ? entry.extra.contractTitle || entry.extra.topic : null} />
          </Row>
        </>
      ) : null}

      <Row label={peopleLabel}>
        {people.length ? (
          <View className="flex-row flex-wrap gap-1.5">
            {people.map((p) => (
              <View key={p.employeeId} className="rounded-full px-2.5 py-1" style={{ backgroundColor: c.primarySoft }}>
                <Text className="text-[13px] font-medium" style={{ color: c.primaryStrong }}>
                  {p.name}
                  {p.positionName ? <Text className="font-normal"> {p.positionName}</Text> : null}
                </Text>
              </View>
            ))}
          </View>
        ) : (
          <Txt v={leaveName || (isEntry ? '참석자 없음' : null)} />
        )}
      </Row>

      {ev.kind === 'interview' ? (
        <Row label="이력서">
          {entry?.extra.resume ? (
            <Pressable
              onPress={() => {
                const r = entry.extra.resume!;
                void openAttachment(`/api/calendar/entries/${encodeURIComponent(entry.entryId)}/resume?disposition=attachment`, r.fileName).catch(() => {});
              }}
              className="flex-row items-center gap-2 rounded-lg border border-cd-border bg-cd-card px-3.5 py-2.5 active:opacity-70">
              <Ionicons name="document-attach-outline" size={16} color={c.primary} />
              <Text className="flex-1 text-[13px] font-medium text-cd-text" numberOfLines={1}>{entry.extra.resume.fileName}</Text>
              <Text className="text-[12px] text-cd-muted">열기</Text>
            </Pressable>
          ) : (
            <Txt v={entry ? null : '불러오는 중…'} />
          )}
        </Row>
      ) : null}

      {ev.kind === 'meeting' || ev.kind === 'visit' ? (
        <Row label="비고">
          <Txt v={entry ? entry.note : ev.kind === 'meeting' ? ev.summary : null} />
        </Row>
      ) : ev.kind !== 'interview' ? (
        <Row label={summaryLabel}>
          <Txt v={ev.summary} />
        </Row>
      ) : null}
    </ScrollView>
  );
}

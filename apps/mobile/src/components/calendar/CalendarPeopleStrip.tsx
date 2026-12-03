import { Pressable, ScrollView, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { Button } from '@/components/ui';
import { MAX_CALENDAR_REF_PEOPLE, REFS_BULK_KEY, TAG_TINT, type CalendarPerson, type CalendarRefs } from '@/lib/calendar/types';
import { SHADOW_CARD } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

/**
 * 일정 화면의 '선택 인원' 줄 — 웹 일정 메뉴 좌측 CalendarPeoplePanel 의 모바일 이식(2026-12-03).
 *
 * 좁은 화면이라 세로 목록 대신 **가로로 넘기는 체크 칩 줄**로 재배치했다(축소 대신 재배치 원칙).
 * 칩 = 체크 상자 + 이름 + 이 달(주) 건수. 체크를 풀면 그 사람의 '선택' 일정만 화면에서 숨긴다 —
 * 선택 목록에서 빼는 것과는 별개이며, 숨김은 refs.hiddenIds 로 서버에 저장돼 웹·앱이 같이 쓴다.
 * 부서·전사 일괄로 들어온 일정은 '부서·전사 일괄' 칩 하나로 묶는다.
 */
export function CalendarPeopleStrip({
  refs,
  people,
  refsOn,
  counts,
  onToggle,
  onToggleAll,
  onEdit,
  onTurnOnRefs,
}: {
  refs: CalendarRefs;
  /** 선택 인원의 이름·직급(prefs 응답 refPeople). 없는 id 는 '(확인 불가)'로 보인다. */
  people: CalendarPerson[];
  /** '선택' 태그가 켜져 있는지 — 꺼져 있으면 체크해도 일정이 오지 않는다. */
  refsOn: boolean;
  /** 키(employeeId 또는 REFS_BULK_KEY)별 지금 보이는 범위의 '선택' 일정 수. */
  counts: Map<string, number>;
  onToggle: (key: string) => void;
  onToggleAll: (show: boolean) => void;
  onEdit: () => void;
  onTurnOnRefs: () => void;
}) {
  const { c, dark } = useTheme();
  const hidden = new Set(refs.hiddenIds ?? []);
  const hasBulk = refs.all || refs.deptIds.length > 0;
  const keys = [...refs.employeeIds, ...(hasBulk ? [REFS_BULK_KEY] : [])];
  const shownCount = keys.filter((k) => !hidden.has(k)).length;
  const allShown = shownCount === keys.length;
  const over = refs.employeeIds.length > MAX_CALENDAR_REF_PEOPLE;
  const byId = new Map(people.map((p) => [p.employeeId, p]));
  const dot = TAG_TINT.refs.dot;

  return (
    <View
      className="gap-2 rounded-lg border bg-cd-card px-3 py-3"
      style={[{ borderColor: c.cardBorder }, dark ? SHADOW_CARD.dark : SHADOW_CARD.light]}>
      <View className="flex-row items-center gap-2">
        <View style={{ backgroundColor: dot }} className="h-2 w-2 rounded-full" />
        <Text className="text-[13px] font-semibold text-cd-text">선택 인원</Text>
        <Text className="flex-1 text-[12px] text-cd-muted" style={{ fontVariant: ['tabular-nums'] }}>
          표시 {shownCount}/{keys.length} · 개인 {refs.employeeIds.length}/{MAX_CALENDAR_REF_PEOPLE}
        </Text>
        <Button label="편집" variant="ghost" size="sm" icon="create-outline" onPress={onEdit} />
      </View>

      {!refsOn ? (
        <View className="flex-row items-center gap-2 rounded-lg px-3 py-2" style={{ backgroundColor: c.warningSoft }}>
          <Text className="flex-1 text-[12px]" style={{ color: c.warning }}>
            ‘선택’ 태그가 꺼져 있어 이 사람들의 일정이 보이지 않습니다.
          </Text>
          <Button label="켜기" variant="soft" size="sm" onPress={onTurnOnRefs} />
        </View>
      ) : null}
      {over ? (
        <Text className="text-[12px]" style={{ color: c.error }}>
          개인 선택이 {MAX_CALENDAR_REF_PEOPLE}명을 넘습니다. [편집]에서 줄여 주세요 — 다음에 저장할 때 앞의 {MAX_CALENDAR_REF_PEOPLE}명만 남습니다.
        </Text>
      ) : null}

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
        <CheckChip label="전체" checked={allShown} onPress={() => onToggleAll(!allShown)} />
        {refs.employeeIds.map((id) => {
          const p = byId.get(id);
          return (
            <CheckChip
              key={id}
              label={p?.name ?? '(확인 불가)'}
              sub={p?.positionName ?? null}
              count={counts.get(id) ?? 0}
              checked={!hidden.has(id)}
              onPress={() => onToggle(id)}
            />
          );
        })}
        {hasBulk ? (
          <CheckChip
            label={refs.all ? '전사 일괄' : '부서 일괄'}
            count={counts.get(REFS_BULK_KEY) ?? 0}
            checked={!hidden.has(REFS_BULK_KEY)}
            onPress={() => onToggle(REFS_BULK_KEY)}
          />
        ) : null}
      </ScrollView>
    </View>
  );
}

/** 체크 칩 — 높이 32, 반경 10, hairline. 체크 = '선택' 남색 체크 상자 + 본문색 이름, 해제 = 빈 상자 + 흐린 이름. */
function CheckChip({
  label,
  sub,
  count,
  checked,
  onPress,
}: {
  label: string;
  sub?: string | null;
  count?: number;
  checked: boolean;
  onPress: () => void;
}) {
  const { c } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      accessibilityLabel={`${label}${sub ? ` ${sub}` : ''} 일정 ${checked ? '표시 중' : '숨김'}`}
      style={{ height: 32, borderColor: c.border, borderWidth: 1, backgroundColor: c.card }}
      className="flex-row items-center gap-1.5 rounded-lg px-2.5 active:opacity-70">
      <Ionicons name={checked ? 'checkbox' : 'square-outline'} size={16} color={checked ? TAG_TINT.refs.dot : c.faint} />
      <Text className="text-[13px] font-medium" style={{ color: checked ? c.text : c.faint }}>
        {label}
        {sub ? <Text className="text-[12px] font-normal" style={{ color: c.muted }}> {sub}</Text> : null}
      </Text>
      {count ? (
        <Text className="text-[11px]" style={{ color: c.muted, fontVariant: ['tabular-nums'] }}>
          {count}
        </Text>
      ) : null}
    </Pressable>
  );
}

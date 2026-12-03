"use client";

// 일정 메뉴(G6-C) 좌측 '선택 인원' 목록(2026-12-03 사용자 요청) — 이름 + 색 점 + 체크박스.
// 체크를 풀면 그 사람의 '선택' 일정만 화면에서 숨긴다(선택 목록에서 빼는 것과 별개 — refs.hiddenIds 로 서버에 남는다).
// 부서·전사 일괄 대상이 있으면 묶음 한 줄로 함께 숨긴다. 목록 편집(추가·제외)은 연필 = '선택 대상 지정' 창.
// 색 점은 '선택' 태그 색 — 캘린더 바 색과 같다(사람마다 색을 나누지 않는다).

import { Building2, Pencil, Plus } from "lucide-react";
import {
  MAX_CALENDAR_REF_PEOPLE,
  REFS_BULK_KEY,
  TAG_COLOR_STRONG,
  type CalendarPerson,
  type CalendarRefs,
} from "@/lib/calendar/types";

export function CalendarPeoplePanel({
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
  /** 개별 지정 인원(지정 순서) — /api/calendar/prefs 의 refPeople. */
  people: CalendarPerson[];
  /** '선택' 태그가 켜져 있는지 — 꺼져 있으면 목록을 흐리게 하고 켜기 버튼을 둔다. */
  refsOn: boolean;
  /** 이번 화면(달·주)에 걸린 사람별 '선택' 일정 수 — employee_id 또는 REFS_BULK_KEY. */
  counts: Map<string, number>;
  onToggle: (id: string) => void;
  onToggleAll: (show: boolean) => void;
  onEdit: () => void;
  onTurnOnRefs: () => void;
}) {
  const hidden = new Set(refs.hiddenIds ?? []);
  const hasBulk = refs.all || refs.deptIds.length > 0;
  const keys = [...people.map((p) => p.employeeId), ...(hasBulk ? [REFS_BULK_KEY] : [])];
  const shownCount = keys.filter((k) => !hidden.has(k)).length;
  const allShown = keys.length > 0 && shownCount === keys.length;
  const dot = TAG_COLOR_STRONG.refs;
  const bulkLabel = refs.all ? "전사 전체" : `부서 일괄 ${refs.deptIds.length}곳`;

  return (
    <aside className="cd-card-bg rounded-2xl border cd-border-c p-3 flex flex-col gap-2 min-w-0" aria-label="선택 인원">
      <div className="flex items-center gap-1.5">
        <span className="text-[13px] font-semibold cd-text">선택 인원</span>
        <span className="text-[11px] tabular-nums cd-text-faint">
          {people.length}/{MAX_CALENDAR_REF_PEOPLE}
        </span>
        <button
          type="button"
          onClick={onEdit}
          className="cd-btn ml-auto !p-0 !min-h-0 w-8 h-8 flex items-center justify-center cd-text-muted hover:text-[color:var(--cd-primary)]"
          title="선택 대상 지정"
          aria-label="선택 대상 지정"
        >
          <Pencil className="w-3.5 h-3.5 shrink-0" />
        </button>
      </div>

      {!refsOn && keys.length > 0 && (
        <div className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-[12px]" style={{ background: "var(--cd-surface)" }}>
          <span className="cd-text-muted flex-1">&lsquo;선택&rsquo; 표시가 꺼져 있습니다.</span>
          <button type="button" onClick={onTurnOnRefs} className="font-semibold" style={{ color: "var(--cd-primary)" }}>
            켜기
          </button>
        </div>
      )}

      {keys.length === 0 ? (
        <button
          type="button"
          onClick={onEdit}
          className="cd-btn flex items-center justify-center gap-1.5 rounded-lg border cd-border-c px-2 py-2 text-[12px] cd-text-muted"
        >
          <Plus className="w-3.5 h-3.5" /> 인원 추가
        </button>
      ) : (
        <ul className={`flex flex-col ${refsOn ? "" : "opacity-50"}`}>
          {keys.length > 1 && (
            <li>
              <label className="flex items-center gap-2 rounded-lg px-1.5 py-1.5 cursor-pointer hover:bg-[color:var(--cd-surface)]">
                <input type="checkbox" checked={allShown} onChange={(e) => onToggleAll(e.target.checked)} />
                <span className="text-[12px] cd-text-muted flex-1">전체</span>
              </label>
            </li>
          )}
          {people.map((p) => {
            const n = counts.get(p.employeeId) ?? 0;
            return (
              <li key={p.employeeId}>
                <label
                  className="flex items-center gap-2 rounded-lg px-1.5 py-1.5 cursor-pointer hover:bg-[color:var(--cd-surface)]"
                  title={[p.deptName, p.positionName].filter(Boolean).join(" · ") || undefined}
                >
                  <input type="checkbox" checked={!hidden.has(p.employeeId)} onChange={() => onToggle(p.employeeId)} />
                  <span className="min-w-0 flex-1 truncate text-[13px] cd-text">
                    {p.name}
                    {p.positionName && <span className="ml-1 text-[11px] cd-text-faint">{p.positionName}</span>}
                  </span>
                  {n > 0 && <span className="text-[11px] tabular-nums cd-text-faint">{n}</span>}
                  <span className="w-2 h-2 rounded-full shrink-0" style={{ background: dot }} aria-hidden="true" />
                </label>
              </li>
            );
          })}
          {hasBulk && (
            <li>
              <label className="flex items-center gap-2 rounded-lg px-1.5 py-1.5 cursor-pointer hover:bg-[color:var(--cd-surface)]" title="부서·전사 일괄로 지정한 대상(개별 인원 제외)">
                <input type="checkbox" checked={!hidden.has(REFS_BULK_KEY)} onChange={() => onToggle(REFS_BULK_KEY)} />
                <Building2 className="w-3.5 h-3.5 cd-text-faint shrink-0" />
                <span className="min-w-0 flex-1 truncate text-[13px] cd-text">{bulkLabel}</span>
                {(counts.get(REFS_BULK_KEY) ?? 0) > 0 && (
                  <span className="text-[11px] tabular-nums cd-text-faint">{counts.get(REFS_BULK_KEY)}</span>
                )}
                <span className="w-2 h-2 rounded-full shrink-0" style={{ background: dot }} aria-hidden="true" />
              </label>
            </li>
          )}
        </ul>
      )}
      {keys.length > 0 && <p className="cd-hint">체크를 풀면 그 사람 일정만 화면에서 숨깁니다.</p>}
    </aside>
  );
}

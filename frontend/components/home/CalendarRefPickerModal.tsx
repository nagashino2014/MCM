"use client";

// 홈 캘린더 '참조 지정' 모달(HC-A) — 좌: 조직도 트리, 우: 선택된 인원 카드 + 태그.
// 트리에서 인원(자식 노드)을 누를 때마다 우측에 태그가 생기고, 태그의 × 로 제거한다.
// 최대 12명(2026-12-03 10→12). 저장은 일정 메뉴·모바일과 같은 calendar_prefs.refs(/api/calendar/prefs)로 서버에 남는다.

import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { CdModal } from "@/components/cdash/CdModal";
import { CdButton } from "@/components/cdash/CdButton";
import { CdAvatar } from "@/components/cdash/CdAvatar";
import OrganizationTree from "@/components/admin/users/OrganizationTree";
import type { OrganizationEmployeeRow, OrganizationSnapshot } from "@/components/admin/users/types";
import { MAX_CALENDAR_REF_PEOPLE } from "@/lib/calendar/types";

export const MAX_CALENDAR_REFS = MAX_CALENDAR_REF_PEOPLE;

/** 조직도 스냅샷은 세션 중 1회만 받는다(OrgPickerModal 과 같은 관례). */
let snapshotCache: OrganizationSnapshot | null = null;

export interface CalendarRef {
  employeeId: string;
  name: string;
  positionName: string | null;
  deptName: string | null;
}

export function CalendarRefPickerModal({
  open,
  initial,
  hasBulk = false,
  onClose,
  onSave,
}: {
  open: boolean;
  initial: string[];
  /** 일정 메뉴에서 부서·전사 일괄 대상도 지정해 두었는지 — 안내 문구용(여기서는 개별 인원만 고친다). */
  hasBulk?: boolean;
  onClose: () => void;
  onSave: (employeeIds: string[]) => void;
}) {
  const [snapshot, setSnapshot] = useState<OrganizationSnapshot | null>(snapshotCache);
  const [picked, setPicked] = useState<CalendarRef[]>([]);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    if (snapshotCache) {
      // 다른 인스턴스가 먼저 받아 둔 스냅샷 — 이 인스턴스 state 에도 반영한다(건너뛰기만 하면 로딩에서 멈춘다).
      setSnapshot(snapshotCache);
      return;
    }
    let cancelled = false;
    fetch("/api/org/snapshot", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && !cancelled) {
          snapshotCache = d as OrganizationSnapshot;
          setSnapshot(snapshotCache);
        }
      })
      .catch(() => {
        /* 무시 — 로딩 안내 유지 */
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // 열 때마다 저장된 참조 인원을 스냅샷으로 복원한다.
  useEffect(() => {
    if (!open || !snapshot) return;
    const deptName = (deptId: string | null) =>
      snapshot.departments.find((d) => d.deptId === deptId)?.deptName ?? null;
    setPicked(
      initial
        .map((id) => snapshot.employees.find((e) => e.employeeId === id))
        .filter((e): e is OrganizationEmployeeRow => !!e)
        .map((e) => ({
          employeeId: e.employeeId,
          name: e.name,
          positionName: e.positionName,
          deptName: deptName(e.deptId),
        }))
    );
    // 상한 이전(일정 메뉴 무제한 시절)에 더 많이 지정해 둔 경우 — 줄여야 저장할 수 있다.
    setNotice(initial.length > MAX_CALENDAR_REFS ? `최대 ${MAX_CALENDAR_REFS}명까지 저장됩니다. ${initial.length - MAX_CALENDAR_REFS}명을 빼 주세요.` : null);
  }, [open, snapshot, initial]);

  const add = (emp: OrganizationEmployeeRow) => {
    setNotice(null);
    setPicked((prev) => {
      if (prev.some((p) => p.employeeId === emp.employeeId)) return prev;
      if (prev.length >= MAX_CALENDAR_REFS) {
        setNotice(`최대 ${MAX_CALENDAR_REFS}명까지 선택할 수 있습니다.`);
        return prev;
      }
      const deptName = snapshot?.departments.find((d) => d.deptId === emp.deptId)?.deptName ?? null;
      return [...prev, { employeeId: emp.employeeId, name: emp.name, positionName: emp.positionName, deptName }];
    });
  };

  const remove = (employeeId: string) => {
    setNotice(null);
    setPicked((prev) => prev.filter((p) => p.employeeId !== employeeId));
  };

  return (
    <CdModal open={open} onClose={onClose} title="참조 지정" size="lg">
      <div className="flex flex-col gap-3">
        <div className="flex flex-col lg:flex-row gap-3 min-h-0">
          {/* 좌 — 조직도 트리 */}
          <div className="flex-1 min-w-0 max-h-[52vh] overflow-y-auto rounded-xl border cd-line-c p-1">
            {snapshot ? (
              <OrganizationTree snapshot={snapshot} embedded hideHeader onSelectEmployee={add} />
            ) : (
              <p className="text-[12px] cd-text-faint py-6 text-center">조직도를 불러오는 중입니다.</p>
            )}
          </div>

          {/* 우 — 선택 인원 */}
          <div className="lg:w-[280px] shrink-0 flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-extrabold cd-text">선택한 인원</span>
              <span
                className="text-[11px] font-extrabold rounded-md px-[7px] py-0.5"
                style={{
                  background: "var(--cd-primary-soft)",
                  color: picked.length >= MAX_CALENDAR_REFS ? "var(--cd-warning)" : "var(--cd-primary)",
                }}
              >
                {picked.length} / {MAX_CALENDAR_REFS}
              </span>
            </div>

            <div className="flex-1 min-h-[120px] max-h-[52vh] overflow-y-auto flex flex-col gap-1.5">
              {picked.length === 0 ? (
                <p className="text-[12px] cd-text-faint py-6 text-center leading-relaxed">
                  왼쪽 조직도에서 인원을 클릭하면
                  <br />
                  여기에 추가됩니다.
                </p>
              ) : (
                picked.map((p) => (
                  <div key={p.employeeId} className="flex items-center gap-2.5 rounded-xl border cd-line-c px-2.5 py-2">
                    <CdAvatar name={p.name} size="sm" />
                    <span className="min-w-0 flex-1 leading-[1.35]">
                      <span className="block text-[13px] font-bold cd-text truncate">
                        {p.name}
                        {p.positionName && (
                          <span className="ml-1 text-[11px] font-medium cd-text-faint">{p.positionName}</span>
                        )}
                      </span>
                      <span className="block text-[11px] cd-text-faint truncate">{p.deptName ?? "-"}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => remove(p.employeeId)}
                      className="shrink-0 p-1 rounded-md cd-text-faint hover:cd-error-text"
                      aria-label={`${p.name} 제외`}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {notice && <p className="text-[12px] cd-error-text font-semibold">{notice}</p>}

        <div className="flex items-center gap-2 pt-1 border-t cd-hairline-c">
          <p className="text-[11px] cd-text-faint flex-1">
            선택한 인원의 휴가 일정이 캘린더의 &lsquo;선택&rsquo; 태그로 표시됩니다. 일정 메뉴와 같은 선택을 씁니다.
            {hasBulk && " 일정 메뉴에서 지정한 부서·전사 일괄 대상도 함께 표시됩니다."}
          </p>
          <CdButton size="sm" onClick={onClose}>
            취소
          </CdButton>
          <CdButton
            size="sm"
            variant="primary"
            disabled={picked.length > MAX_CALENDAR_REFS}
            onClick={() => onSave(picked.map((p) => p.employeeId))}
          >
            저장
          </CdButton>
        </div>
      </div>
    </CdModal>
  );
}

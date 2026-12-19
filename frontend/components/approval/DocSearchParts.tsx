"use client";

// 문서 상세 조회(ApprovalDocSearchBoard) 부품 — 양식 복수 선택·조직도 여러 명 고르기·일괄 삭제 확인.

import { useEffect, useRef, useState } from "react";
import { CdButton } from "@/components/cdash/CdButton";
import { CdModal } from "@/components/cdash/CdModal";
import { useOutsideDismiss } from "@/components/ui/useOutsideDismiss";
import { DOC_STATUS_LABEL } from "@/components/approval/ApprovalDocModal";
import { OrgPickerModal } from "@/components/approval/OrgPickerModal";
import type { DocSearchRow } from "@/lib/approval/doc-search-query";

/** 목록에 보이는 문서번호 — 결재 취소로 번호가 반납된 문서는 원래 번호를 보인다. */
export const shownDocNo = (r: DocSearchRow) => r.docNo ?? (r.canceledDocNo ? `${r.canceledDocNo}(취소)` : "미채번");

const compact = (s: string) => s.replace(/\s+/g, "").toLowerCase();

/** 양식 복수 선택 — 목록을 닫을 때 한 번에 적용한다(체크할 때마다 다시 조회하지 않게). */
export function FormMultiSelect({
  forms,
  value,
  onCommit,
}: {
  forms: { formId: string; name: string }[];
  value: string[];
  onCommit: (ids: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [picked, setPicked] = useState<string[]>(value);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  const close = () => {
    setOpen(false);
    if (rootRef.current?.contains(document.activeElement)) buttonRef.current?.focus();
    if ([...picked].sort().join() !== [...value].sort().join()) onCommit(picked);
  };
  useOutsideDismiss(rootRef, open, close);

  const label = !value.length ? "전체 양식" : value.length === 1 ? (forms.find((f) => f.formId === value[0])?.name ?? "1개 양식") : `${value.length}개 양식`;
  const shown = forms.filter((f) => compact(f.name).includes(compact(filter)));

  return (
    <div ref={rootRef} className="relative w-full sm:w-[280px]">
      <button
        ref={buttonRef}
        type="button"
        className="cd-select text-left truncate"
        aria-expanded={open}
        aria-label={`결재양식: ${label}`}
        onClick={() => {
          if (open) {
            close();
            return;
          }
          setPicked(value);
          setFilter("");
          setOpen(true);
        }}
      >
        {label}
      </button>
      {open && (
        <div
          className="absolute z-30 left-0 top-[calc(100%+4px)] w-full rounded-lg border cd-border-c p-2 flex flex-col gap-2"
          style={{ background: "var(--cd-card-solid)", boxShadow: "var(--cd-shadow-dialog)" }}
        >
          <input className="cd-input" autoFocus aria-label="양식 이름 찾기" placeholder="양식 이름 찾기" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <div className="max-h-[260px] overflow-y-auto flex flex-col">
            {shown.map((f) => (
              <label key={f.formId} className="flex items-center gap-2 px-2 py-1.5 rounded-lg text-[13px] cd-text cursor-pointer hover:bg-[color:var(--cd-hover)]">
                <input
                  type="checkbox"
                  className="w-4 h-4 shrink-0 accent-[var(--cd-primary)]"
                  checked={picked.includes(f.formId)}
                  onChange={(e) => setPicked(e.target.checked ? [...picked, f.formId] : picked.filter((x) => x !== f.formId))}
                />
                {f.name}
              </label>
            ))}
            {!shown.length && <p className="px-2 py-3 text-xs cd-text-muted">맞는 양식이 없습니다.</p>}
          </div>
          <div className="flex items-center justify-between gap-2">
            <CdButton size="sm" disabled={!picked.length} onClick={() => setPicked([])}>
              모두 해제
            </CdButton>
            <CdButton size="sm" variant="soft" onClick={close}>
              {picked.length ? `${picked.length}개 적용` : "전체 양식 적용"}
            </CdButton>
          </div>
        </div>
      )}
    </div>
  );
}

/** 조직도에서 여러 명 고르기 — 검색 조건과 열람자 추가가 함께 쓴다. onConfirm 이 던진 오류는 모달 안에 보인다. */
export function PeoplePicker({
  open,
  title,
  hint,
  confirmLabel,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  hint?: string;
  confirmLabel: string;
  onClose: () => void;
  onConfirm: (userIds: string[]) => void | Promise<void>;
}) {
  const [picked, setPicked] = useState<{ employeeId: string; userId: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setPicked([]);
    setError(null);
  }, [open]);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm(picked.map((p) => p.userId));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <OrgPickerModal
      open={open}
      title={title}
      hint={hint}
      onClose={() => !busy && onClose()}
      checkedEmployeeIds={picked.map((p) => p.employeeId)}
      onSelect={(emp) => {
        setError(null);
        const { employeeId, userId, name } = emp;
        if (!userId) {
          setError(`${name}님은 로그인 계정이 없어 선택할 수 없습니다.`);
          return;
        }
        setPicked((prev) => (prev.some((p) => p.employeeId === employeeId) ? prev.filter((p) => p.employeeId !== employeeId) : [...prev, { employeeId, userId, name }]));
      }}
      footer={
        <>
          <p className={`mr-auto min-w-0 flex-1 text-[12px] ${error ? "cd-error-text" : "cd-text-muted"}`} role={error ? "alert" : undefined}>
            {error ?? (picked.length ? picked.map((p) => p.name).join(", ") : "이름을 눌러 고릅니다.")}
          </p>
          <CdButton disabled={busy} onClick={onClose}>
            취소
          </CdButton>
          <CdButton variant="primary" disabled={!picked.length} loading={busy} onClick={confirm}>
            {confirmLabel}
          </CdButton>
        </>
      }
    />
  );
}

/** 일괄 삭제 확인·진행·실패 사유 — 문서마다 기존 삭제 API 를 차례로 부른다(권한·정리·감사 로그가 같다). */
export function DeleteDocsModal({
  targets,
  onClose,
  onDeleted,
}: {
  targets: DocSearchRow[];
  /** changed = 지워진 문서가 있을 수 있어 목록을 다시 읽어야 한다 */
  onClose: (changed: boolean) => void;
  onDeleted: (count: number) => void;
}) {
  const [progress, setProgress] = useState<number | null>(null);
  const [failed, setFailed] = useState<{ row: DocSearchRow; reason: string }[] | null>(null);
  const running = progress !== null && !failed;
  const countOf = (status: string) => targets.filter((t) => t.status === status).length;
  const included = [countOf("approved") > 0 && `승인 완료 ${countOf("approved")}건`, countOf("in_progress") > 0 && `결재 중 ${countOf("in_progress")}건`].filter(Boolean);

  const run = async () => {
    const errors: { row: DocSearchRow; reason: string }[] = [];
    for (let i = 0; i < targets.length; i++) {
      setProgress(i + 1);
      try {
        const res = await fetch(`/api/approval/docs/${encodeURIComponent(targets[i].docId)}`, { method: "DELETE" });
        if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error ?? `삭제하지 못했습니다(${res.status}).`);
      } catch (err) {
        errors.push({ row: targets[i], reason: (err as Error).message });
      }
    }
    if (errors.length < targets.length) onDeleted(targets.length - errors.length);
    if (errors.length) setFailed(errors);
    else onClose(true);
  };

  const list: { row: DocSearchRow; reason?: string }[] = failed ?? targets.map((row) => ({ row }));
  return (
    <CdModal
      open
      size="lg"
      closeOnBackdrop={false}
      onClose={() => !running && onClose(failed !== null)}
      title={failed ? `${failed.length}건을 삭제하지 못했습니다` : `문서 ${targets.length}건 삭제`}
      footer={
        failed ? (
          // 삭제 버튼이 사라지며 포커스가 창 밖으로 빠지면 Esc 가 듣지 않는다
          <CdButton variant="primary" autoFocus onClick={() => onClose(true)}>
            확인
          </CdButton>
        ) : (
          <>
            <CdButton disabled={running} onClick={() => onClose(false)}>
              취소
            </CdButton>
            <CdButton variant="danger" loading={running} onClick={run}>
              {running ? `${progress}/${targets.length} 삭제 중` : `${targets.length}건 삭제`}
            </CdButton>
          </>
        )
      }
    >
      <div className="flex flex-col gap-3 text-[13px] cd-text">
        {failed ? (
          <p>
            {targets.length}건 중 {targets.length - failed.length}건을 삭제했고, 아래 문서는 삭제하지 못했습니다.
          </p>
        ) : (
          <div className="flex flex-col gap-1">
            <p className="font-semibold cd-error-text">삭제한 문서는 되돌릴 수 없습니다.</p>
            <p>결재선·참조 기록이 함께 삭제되고, 휴가 문서는 차감한 휴가가 복원됩니다. 공문·견적은 발송 대장에서도 지워집니다.</p>
            {included.length > 0 && <p className="font-medium">{included.join(", ")} 포함</p>}
          </div>
        )}
        <ul className="max-h-[46vh] overflow-y-auto rounded-lg border cd-border-c divide-y divide-[color:var(--cd-border)]">
          {list.map(({ row, reason }) => (
            <li key={row.docId} className="px-3 py-2">
              <div className="flex items-baseline gap-2 flex-wrap">
                <span className="tabular-nums cd-text-muted">{shownDocNo(row)}</span>
                <span className="break-words min-w-0">{row.title}</span>
                <span className="text-[12px] cd-text-muted">
                  {row.drafterName ?? "-"} · {DOC_STATUS_LABEL[row.status] ?? row.status}
                </span>
              </div>
              {reason && <p className="text-[12px] cd-error-text">{reason}</p>}
            </li>
          ))}
        </ul>
      </div>
    </CdModal>
  );
}

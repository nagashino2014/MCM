"use client";

/**
 * 직급 관리 — 회사의 직급을 한 표에서 추가·수정·삭제한다(/admin/users/positions).
 * - 이름·순위·기본 권한 템플릿을 줄마다 고치고 [저장]. 순위 숫자가 클수록 높은 직급(정렬·임원 판정에 쓰인다).
 * - 직원·계정·인사 이력이 쓰는 직급은 삭제할 수 없다(서버도 막는다). 부서의 '사용 가능 직급' 연결은 함께 지워진다.
 * - 부서마다 쓸 직급을 켜고 끄는 일은 사용자 등록의 부서 편집에서 한다.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { CdHelp } from "@/components/cdash/CdHelp";
import type { PositionAdminRow } from "@/lib/admin/organization";
import { cn } from "@/lib/utils";

type Toast = (message: string, type?: "success" | "error") => void;

interface TemplateOption {
  templateId: string;
  templateName: string;
}

interface Draft {
  positionName: string;
  rankOrder: string;
  templateId: string;
}

const td = "p-2.5 cd-text whitespace-nowrap align-middle";

function draftOf(row: PositionAdminRow): Draft {
  return { positionName: row.positionName, rankOrder: String(row.rankOrder), templateId: row.defaultTemplateIds[0] ?? "" };
}

export default function PositionAdminTable({ toast }: { toast: Toast }) {
  const [rows, setRows] = useState<PositionAdminRow[] | null>(null);
  const [templates, setTemplates] = useState<TemplateOption[]>([]);
  const [failed, setFailed] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [adding, setAdding] = useState<Draft | null>(null);

  const load = useCallback(async () => {
    setFailed(null);
    try {
      const res = await fetch("/api/admin/organization/positions", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "조회 실패");
      setRows(data.positions as PositionAdminRow[]);
      setTemplates((data.templates ?? []) as TemplateOption[]);
      setDrafts({});
      setConfirmDeleteId(null);
    } catch (err) {
      setFailed((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const templateName = useMemo(() => new Map(templates.map((t) => [t.templateId, t.templateName])), [templates]);
  // 이름이 같은 템플릿(예: 시스템 관리자 두 개)은 ID 를 덧붙여 구분한다.
  const templateLabel = useMemo(() => {
    const count = new Map<string, number>();
    for (const t of templates) count.set(t.templateName, (count.get(t.templateName) ?? 0) + 1);
    return (t: TemplateOption) => ((count.get(t.templateName) ?? 0) > 1 ? `${t.templateName} (${t.templateId})` : t.templateName);
  }, [templates]);

  const draftFor = (row: PositionAdminRow) => drafts[row.positionId] ?? draftOf(row);
  const isDirty = (row: PositionAdminRow) => {
    const d = drafts[row.positionId];
    if (!d) return false;
    const o = draftOf(row);
    return d.positionName !== o.positionName || d.rankOrder !== o.rankOrder || d.templateId !== o.templateId;
  };
  const setDraft = (row: PositionAdminRow, patch: Partial<Draft>) =>
    setDrafts((prev) => ({ ...prev, [row.positionId]: { ...draftOf(row), ...prev[row.positionId], ...patch } }));

  const rankError = (value: string) => {
    const n = Number(value);
    return value.trim() === "" || !Number.isInteger(n) || n < 1 || n > 999 ? "순위는 1~999 정수" : null;
  };

  const save = async (row: PositionAdminRow) => {
    const d = draftFor(row);
    if (!d.positionName.trim()) return toast("직급명을 입력하세요.", "error");
    const rErr = rankError(d.rankOrder);
    if (rErr) return toast(rErr + "로 입력하세요.", "error");
    setBusyId(row.positionId);
    try {
      const res = await fetch("/api/admin/organization/positions", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          positionId: row.positionId,
          positionName: d.positionName.trim(),
          rankOrder: Number(d.rankOrder),
          defaultTemplateId: d.templateId || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "저장 실패");
      toast(`${d.positionName.trim()} 직급을 저장했습니다.`, "success");
      await load();
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (row: PositionAdminRow) => {
    setBusyId(row.positionId);
    try {
      const res = await fetch("/api/admin/organization/positions?positionId=" + encodeURIComponent(row.positionId), {
        method: "DELETE",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "삭제 실패");
      toast(`${row.positionName} 직급을 삭제했습니다.`, "success");
      await load();
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusyId(null);
    }
  };

  const add = async () => {
    if (!adding) return;
    if (!adding.positionName.trim()) return toast("직급명을 입력하세요.", "error");
    const rErr = rankError(adding.rankOrder);
    if (rErr) return toast(rErr + "로 입력하세요.", "error");
    if (rows?.some((r) => r.positionName === adding.positionName.trim())) {
      return toast(`'${adding.positionName.trim()}' 직급이 이미 있습니다.`, "error");
    }
    setBusyId("__new__");
    try {
      const res = await fetch("/api/admin/organization/positions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          positionName: adding.positionName.trim(),
          rankOrder: Number(adding.rankOrder),
          defaultTemplateId: adding.templateId || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "추가 실패");
      toast(`${adding.positionName.trim()} 직급을 추가했습니다.`, "success");
      setAdding(null);
      await load();
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusyId(null);
    }
  };

  if (failed) {
    return (
      <section className="cd-card rounded-3xl p-6 text-sm" style={{ color: "var(--cd-error)" }}>
        직급을 불러오지 못했습니다: {failed}
      </section>
    );
  }
  if (!rows) {
    return <section className="cd-card rounded-3xl p-6 text-sm cd-text-faint">불러오는 중…</section>;
  }

  const templateSelect = (value: string, onChange: (v: string) => void, label: string) => (
    <select className="cd-select" style={{ width: 230 }} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">없음</option>
      {templates.map((t) => (
        <option key={t.templateId} value={t.templateId}>
          {templateLabel(t)}
        </option>
      ))}
      {value && !templateName.has(value) && <option value={value}>{value}</option>}
    </select>
  );

  return (
    <section className="cd-card rounded-3xl flex-1 min-h-0 flex flex-col cd-reveal">
      <div className="flex items-center gap-2 flex-wrap px-5 pt-4 pb-3">
        <h2 className="text-[15px] font-extrabold tracking-tight cd-text flex items-center gap-1">
          직급
          <CdHelp topic="admin.positions-admin" />
        </h2>
        <span className="text-[11px] cd-text-faint">{rows.length}개 · 순위 숫자가 클수록 높은 직급</span>
        <div className="ml-auto">
          <button
            type="button"
            className="cd-btn cd-btn-primary cd-btn-sm"
            disabled={adding != null}
            onClick={() => setAdding({ positionName: "", rankOrder: "", templateId: "" })}
          >
            <Plus className="w-3.5 h-3.5" /> 직급 추가
          </button>
        </div>
      </div>
      <div className="flex-1 min-h-0 overflow-auto px-3 pb-3">
        <table className="w-full text-sm" style={{ minWidth: 760 }}>
          <thead className="cd-table-head">
            <tr className="cd-text-faint text-[11px] border-b cd-border-c">
              <th className="font-semibold p-2.5 text-left">직급명</th>
              <th className="font-semibold p-2.5 text-left">순위</th>
              <th className="font-semibold p-2.5 text-left">기본 권한 템플릿</th>
              <th className="font-semibold p-2.5 text-right">사용 부서</th>
              <th className="font-semibold p-2.5 text-right">재직 인원</th>
              <th className="font-semibold p-2.5 text-right" aria-label="동작" />
            </tr>
          </thead>
          <tbody>
            {adding && (
              <tr className="border-b cd-border-c">
                <td className={td}>
                  <input
                    className="cd-input"
                    style={{ width: 160 }}
                    aria-label="새 직급명"
                    placeholder="예: 팀장"
                    autoFocus
                    value={adding.positionName}
                    onChange={(e) => setAdding({ ...adding, positionName: e.target.value })}
                  />
                </td>
                <td className={td}>
                  <input
                    className="cd-input tabular-nums"
                    style={{ width: 80 }}
                    aria-label="새 직급 순위"
                    inputMode="numeric"
                    placeholder="예: 55"
                    value={adding.rankOrder}
                    onChange={(e) => setAdding({ ...adding, rankOrder: e.target.value.replace(/[^\d]/g, "") })}
                  />
                </td>
                <td className={td}>{templateSelect(adding.templateId, (v) => setAdding({ ...adding, templateId: v }), "새 직급 기본 권한 템플릿")}</td>
                <td className={cn(td, "text-right cd-text-faint")}>-</td>
                <td className={cn(td, "text-right cd-text-faint")}>-</td>
                <td className={cn(td, "text-right")}>
                  <div className="inline-flex gap-1.5">
                    <button type="button" className="cd-btn cd-btn-primary cd-btn-sm" disabled={busyId != null} onClick={() => void add()}>
                      추가
                    </button>
                    <button type="button" className="cd-btn cd-btn-ghost cd-btn-sm" onClick={() => setAdding(null)}>
                      취소
                    </button>
                  </div>
                </td>
              </tr>
            )}
            {rows.map((row) => {
              const d = draftFor(row);
              const dirty = isDirty(row);
              const inUse = row.peopleRefs > 0;
              const busy = busyId === row.positionId;
              return (
                <tr key={row.positionId} className="border-b cd-border-c last:border-0">
                  <td className={td}>
                    <input
                      className="cd-input"
                      style={{ width: 160 }}
                      aria-label={`${row.positionName} 직급명`}
                      value={d.positionName}
                      onChange={(e) => setDraft(row, { positionName: e.target.value })}
                    />
                  </td>
                  <td className={td}>
                    <input
                      className="cd-input tabular-nums"
                      style={{ width: 80 }}
                      aria-label={`${row.positionName} 순위`}
                      inputMode="numeric"
                      value={d.rankOrder}
                      onChange={(e) => setDraft(row, { rankOrder: e.target.value.replace(/[^\d]/g, "") })}
                    />
                  </td>
                  <td className={td}>{templateSelect(d.templateId, (v) => setDraft(row, { templateId: v }), `${row.positionName} 기본 권한 템플릿`)}</td>
                  <td className={cn(td, "text-right tabular-nums")}>{row.deptCount}</td>
                  <td className={cn(td, "text-right tabular-nums")}>{row.activeEmployees}명</td>
                  <td className={cn(td, "text-right")}>
                    {confirmDeleteId === row.positionId ? (
                      <div className="inline-flex gap-1.5">
                        <button type="button" className="cd-btn cd-btn-danger cd-btn-sm" disabled={busy} onClick={() => void remove(row)}>
                          삭제 확인
                        </button>
                        <button type="button" className="cd-btn cd-btn-ghost cd-btn-sm" onClick={() => setConfirmDeleteId(null)}>
                          취소
                        </button>
                      </div>
                    ) : (
                      <div className="inline-flex gap-1.5">
                        <button type="button" className="cd-btn cd-btn-primary cd-btn-sm" disabled={!dirty || busy} onClick={() => void save(row)}>
                          저장
                        </button>
                        <button
                          type="button"
                          className="cd-btn cd-btn-ghost cd-btn-sm"
                          disabled={inUse || busy}
                          title={inUse ? "이 직급을 쓰는 직원·계정·인사 이력이 있어 삭제할 수 없습니다." : "직급 삭제"}
                          onClick={() => setConfirmDeleteId(row.positionId)}
                        >
                          <Trash2 className="w-3.5 h-3.5" /> 삭제
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
            {!rows.length && !adding && (
              <tr>
                <td colSpan={6} className="p-6 text-center text-sm cd-text-faint">
                  직급이 없습니다. [직급 추가]로 만드세요.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

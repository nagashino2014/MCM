"use client";

// 문서 상세 조회(/approval/search) — 모든 양식의 상신 문서를 조건으로 찾는다(결재 운영·전 문서 열람 권한).
// 다우오피스 '양식별 문서 조회'를 옮기고 검색을 강화했다(2026-12-18 사용자 요청).
// '양식별 문서 조회'(/approval/records)는 한 양식의 입력 칸을 열로 펼치는 다른 화면이다.
// 조건의 원본은 화면 주소(query)다 — 버튼·목록은 누르면 바로, 글자 입력은 Enter 나 [검색] 때 주소에 반영한다.

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ChevronDown, Download, Paperclip, RotateCcw, Search, SlidersHorizontal, Trash2, UserPlus, Users, X } from "lucide-react";
import { useCdashTheme } from "@/components/cdash/useCdashTheme";
import { CdBadge, type CdBadgeTone } from "@/components/cdash/CdBadge";
import { CdButton, CdIconButton } from "@/components/cdash/CdButton";
import { CdEmptyState } from "@/components/cdash/CdEmptyState";
import { CdCheckbox, CdDateInput } from "@/components/cdash/CdField";
import { CdPageHeader } from "@/components/cdash/CdPageHeader";
import { CdTable, type CdColumn } from "@/components/cdash/CdTable";
import { useCdToast } from "@/components/cdash/CdToast";
import { PAGE_SIZE_OPTIONS, PaginationControls, usePageSize } from "@/components/ui/PaginationControls";
import { ApprovalDocModal, DOC_STATUS_LABEL } from "@/components/approval/ApprovalDocModal";
import { DeleteDocsModal, FormMultiSelect, PeoplePicker, shownDocNo } from "@/components/approval/DocSearchParts";
import { OrgRefSelect } from "@/components/approval/OrgRefSelect";
import {
  DOC_SEARCH_PERIODS,
  DOC_SEARCH_STATUSES,
  EMPTY_DOC_SEARCH,
  docSearchParams,
  isSearchDate,
  parseDocSearch,
  resolveDocSearchPeriod,
  type DocSearchQuery,
  type DocSearchResponse,
  type DocSearchRow,
  type DocSearchSort,
  type DocViewerAddResult,
} from "@/lib/approval/doc-search-query";
import { kstDate } from "@/lib/kst-time";
import "@/components/cdash/cdash.css";

type PeopleField = "drafterIds" | "approverIds" | "watcherIds";
type TextField = "drafterName" | "deptName" | "approverName" | "watcherName" | "docNo" | "title";

const PEOPLE_LABEL: Record<PeopleField, string> = { drafterIds: "기안자", approverIds: "결재자", watcherIds: "참조·열람자" };
const TEXT_LABEL: Record<TextField, string> = {
  drafterName: "기안자",
  deptName: "부서",
  approverName: "결재자",
  watcherName: "참조·열람자",
  docNo: "문서번호",
  title: "제목",
};
const STATUS_TONE: Record<string, CdBadgeTone> = { in_progress: "info", approved: "success", rejected: "error", canceled: "idle" };
const day = (s: string | null) => (s ? kstDate(s) : "-");
const without = <T,>(items: T[], item: T) => items.filter((x) => x !== item);

export function ApprovalDocSearchBoard() {
  const { theme } = useCdashTheme();
  const { toast } = useCdToast();
  const urlKey = useSearchParams().toString();
  const query = useMemo(() => parseDocSearch(new URLSearchParams(urlKey)), [urlKey]);
  const [pageSize, setPageSize] = usePageSize("approval-search-page-size");

  // 아직 검색하지 않은 입력값(글자·날짜). 주소가 바뀌면(뒤로 가기·태그 해제) 주소 값으로 맞춘다.
  const [draft, setDraft] = useState<DocSearchQuery>(query);
  const [dateError, setDateError] = useState<string | null>(null);
  useEffect(() => {
    setDraft(query);
    setDateError(null);
  }, [query]);

  const [reloadKey, setReloadKey] = useState(0);
  const reload = useCallback(() => setReloadKey((n) => n + 1), []);
  const [data, setData] = useState<DocSearchResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [forms, setForms] = useState<{ formId: string; name: string }[]>([]);
  const [detailOpen, setDetailOpen] = useState(false);
  const [openDocId, setOpenDocId] = useState<string | null>(null);
  const [peopleField, setPeopleField] = useState<PeopleField | null>(null);
  const [viewersOpen, setViewersOpen] = useState(false);
  const [deleteTargets, setDeleteTargets] = useState<DocSearchRow[] | null>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    fetch("/api/approval/forms?all=1", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d?.forms && setForms(d.forms))
      .catch(() => {});
  }, []);

  /** 조건을 주소에 반영한다. 같은 조건으로 다시 누르면 새로 조회만 한다. */
  const goto = (next: DocSearchQuery, replace = false) => {
    const qs = docSearchParams(next).toString();
    if (qs === docSearchParams(query).toString()) {
      setDraft(query);
      setDateError(null);
      reload();
      return;
    }
    const url = `${window.location.pathname}${qs ? `?${qs}` : ""}`;
    if (replace) window.history.replaceState(null, "", url);
    else window.history.pushState(null, "", url);
  };

  /** 입력 중인 글자까지 함께 반영해 검색한다(첫 쪽부터). */
  const apply = (patch: Partial<DocSearchQuery> = {}) => {
    const next = { ...draft, ...patch, page: 1 };
    if (next.period === "custom") {
      if ((next.from && !isSearchDate(next.from)) || (next.to && !isSearchDate(next.to))) {
        setDateError("날짜를 8자리 숫자로 입력하세요. 예: 20261218");
        return;
      }
      if (next.from && next.to && next.from > next.to) {
        setDateError("시작일이 종료일보다 늦습니다.");
        return;
      }
      if (!next.from && !next.to) next.period = "all";
    }
    setDateError(null);
    goto(next);
  };

  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    setError(null);
    setSelected(new Set());
    const params = docSearchParams(query);
    params.set("size", String(pageSize));
    fetch(`/api/approval/search?${params.toString()}`, { cache: "no-store", signal: ctrl.signal })
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body?.error ?? "문서를 조회하지 못했습니다.");
        return body as DocSearchResponse;
      })
      .then((d) => {
        // 삭제 등으로 이 쪽이 비었으면 마지막 쪽으로
        if (!d.rows.length && d.total > 0) {
          goto({ ...query, page: Math.ceil(d.total / pageSize) }, true);
          return;
        }
        setData(d);
        setLoading(false);
      })
      .catch((err: Error) => {
        if (ctrl.signal.aborted) return;
        setError(err.message);
        setData(null);
        setLoading(false);
      });
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, pageSize, reloadKey]);

  const canManage = data?.canManage ?? false;
  const rows = data?.rows ?? [];
  const total = data?.total ?? 0;

  const range = draft.period === "custom" ? { from: draft.from, to: draft.to } : resolveDocSearchPeriod(draft);
  const setDate = (patch: { from?: string; to?: string }) => {
    setDateError(null);
    setDraft((d) => ({ ...d, period: "custom", from: range.from, to: range.to, ...patch }));
  };

  // ── 적용 중 조건 태그 ──
  const formName = (id: string) => forms.find((f) => f.formId === id)?.name ?? data?.labels.forms[id] ?? id;
  const tags: { key: string; label: string; detail?: boolean; next: Partial<DocSearchQuery> }[] = [];
  if (query.q) tags.push({ key: "q", label: `검색어: ${query.q}`, next: { q: "" } });
  const basisLabel = query.basis === "completed" ? "완료일" : "기안일";
  if (query.period === "custom") {
    tags.push({ key: "period", label: `${basisLabel}: ${query.from || "처음"} ~ ${query.to || "오늘"}`, next: { period: "all", from: "", to: "" } });
  } else if (query.period !== "all") {
    const label = DOC_SEARCH_PERIODS.find((p) => p.key === query.period)?.label ?? "";
    tags.push({ key: "period", label: `${basisLabel}: ${/^\d/.test(label) ? `최근 ${label}` : label}`, next: { period: "all" } });
  } else if (query.basis === "completed") {
    tags.push({ key: "basis", label: "완료된 문서만", next: { basis: "submitted" } });
  }
  for (const id of query.formIds) tags.push({ key: `form:${id}`, label: `양식: ${formName(id)}`, next: { formIds: without(query.formIds, id) } });
  for (const s of query.statuses) tags.push({ key: `status:${s}`, label: `상태: ${DOC_STATUS_LABEL[s]}`, next: { statuses: without(query.statuses, s) } });
  for (const field of Object.keys(PEOPLE_LABEL) as PeopleField[]) {
    for (const id of query[field]) {
      tags.push({ key: `${field}:${id}`, label: `${PEOPLE_LABEL[field]}: ${data?.labels.users[id] ?? "선택한 직원"}`, detail: true, next: { [field]: without(query[field], id) } });
    }
  }
  for (const id of query.deptIds) {
    tags.push({ key: `dept:${id}`, label: `부서: ${data?.labels.depts[id] ?? "선택한 부서"}`, detail: true, next: { deptIds: without(query.deptIds, id) } });
  }
  for (const field of Object.keys(TEXT_LABEL) as TextField[]) {
    if (query[field]) tags.push({ key: field, label: `${TEXT_LABEL[field]}: “${query[field]}”`, detail: true, next: { [field]: "" } });
  }
  if (query.urgent) tags.push({ key: "urgent", label: "긴급", detail: true, next: { urgent: false } });
  if (query.attached) tags.push({ key: "attached", label: "첨부 있음", detail: true, next: { attached: false } });
  const detailCount = tags.filter((t) => t.detail).length;

  const download = async () => {
    setExporting(true);
    try {
      const res = await fetch(`/api/approval/search/export?${docSearchParams(query).toString()}`, { cache: "no-store" });
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error ?? "목록을 내려받지 못했습니다.");
      const name = /filename\*=UTF-8''([^;]+)/.exec(res.headers.get("Content-Disposition") ?? "")?.[1];
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = name ? decodeURIComponent(name) : "문서 상세 조회.xlsx";
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setExporting(false);
    }
  };

  const addViewers = async (userIds: string[]) => {
    const res = await fetch("/api/approval/search/viewers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ docIds: [...selected], userIds }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body?.error ?? "열람자를 추가하지 못했습니다.");
    const r = body as DocViewerAddResult;
    if (r.added) toast(`문서 ${r.docs}건에 열람자를 추가했습니다.${r.skipped ? ` 이미 볼 수 있는 ${r.skipped}건은 건너뛰었습니다.` : ""}`, "success");
    else toast("모두 이미 볼 수 있는 사람이라 추가하지 않았습니다.", "info");
    setViewersOpen(false);
    reload();
  };

  const columns: CdColumn<DocSearchRow>[] = [
    { key: "docNo", header: "문서번호", sortable: true, render: (r) => <span className="whitespace-nowrap tabular-nums cd-text-muted">{shownDocNo(r)}</span> },
    { key: "submitted", header: "기안일", sortable: true, render: (r) => <span className="whitespace-nowrap tabular-nums cd-text-muted">{day(r.submittedAt)}</span> },
    { key: "form", header: "결재양식", sortable: true, render: (r) => <span className="whitespace-nowrap cd-text-muted">{r.formName}</span> },
    {
      key: "title",
      header: "제목",
      sortable: true,
      widthClass: "w-full",
      render: (r) => (
        <div className="min-w-[260px]">
          <div className="flex items-center gap-1.5">
            {r.urgent && <CdBadge tone="error" className="shrink-0">긴급</CdBadge>}
            <span className="font-medium cd-text break-words min-w-0">{r.title || "(제목 없음)"}</span>
            {r.attachmentCount > 0 && (
              <span className="inline-flex items-center gap-0.5 shrink-0 text-[11px] cd-text-muted" title={`첨부 ${r.attachmentCount}개`}>
                <Paperclip className="w-3 h-3" aria-hidden="true" />
                <span className="sr-only">첨부</span>
                {r.attachmentCount}
              </span>
            )}
          </div>
          {r.matches.length > 0 && (
            <p className="mt-0.5 text-[12px] cd-text-muted break-words">
              일치:{" "}
              {r.matches.map((m, i) => (
                <span key={i}>
                  {i > 0 && " · "}
                  <span className="font-medium text-[color:var(--cd-primary)]">{m.place}</span> {m.text}
                </span>
              ))}
            </p>
          )}
        </div>
      ),
    },
    { key: "drafter", header: "기안자", sortable: true, render: (r) => <span className="whitespace-nowrap">{r.drafterName ?? "-"}</span> },
    { key: "dept", header: "기안부서", sortable: true, render: (r) => <span className="whitespace-nowrap cd-text-muted">{r.deptName ?? "-"}</span> },
    {
      key: "status",
      header: "상태",
      sortable: true,
      render: (r) => (
        <CdBadge tone={STATUS_TONE[r.status] ?? "idle"} className="whitespace-nowrap">
          {DOC_STATUS_LABEL[r.status] ?? r.status}
        </CdBadge>
      ),
    },
    { key: "completed", header: "완료일", sortable: true, render: (r) => <span className="whitespace-nowrap tabular-nums cd-text-muted">{day(r.completedAt)}</span> },
  ];

  const onEnter = (e: React.KeyboardEvent) => {
    // 한글 조합 중 Enter 는 글자 확정이라 검색하지 않는다
    if (e.key === "Enter" && !e.nativeEvent.isComposing) apply();
  };
  const textInput = (field: TextField, label: string, placeholder: string) => (
    <input
      className="cd-input min-w-0"
      aria-label={label}
      placeholder={placeholder}
      maxLength={200}
      value={draft[field]}
      onChange={(e) => setDraft((d) => ({ ...d, [field]: e.target.value }))}
      onKeyDown={onEnter}
    />
  );
  const peopleRow = (field: PeopleField, textField: TextField) => (
    <div className="flex flex-col gap-1">
      <span className="cd-label-text">{PEOPLE_LABEL[field]}</span>
      <div className="flex items-center gap-1.5">
        {textInput(textField, `${PEOPLE_LABEL[field]} 이름`, "이름 입력")}
        <CdIconButton label={`${PEOPLE_LABEL[field]} 조직도에서 선택`} className="shrink-0 border cd-border-c" onClick={() => setPeopleField(field)}>
          <Users className="w-4 h-4" />
        </CdIconButton>
      </div>
    </div>
  );

  return (
    <div className="cdash cd-fields-white flex h-full min-h-0 flex-col gap-5 p-4 md:p-5 rounded-lg" data-theme={theme}>
      <CdPageHeader title="문서 상세 조회" helpTopic="approval.search" />

      <section className="cd-card rounded-lg p-4 md:p-5 flex flex-col gap-4" aria-label="검색 조건">
        <div className="flex items-center gap-2 flex-wrap">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-4 h-4 cd-text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
            <input
              className="cd-input"
              style={{ paddingLeft: 36 }}
              aria-label="통합 검색어"
              placeholder="제목·본문·문서번호·기안자·의견·첨부 이름"
              maxLength={200}
              value={draft.q}
              onChange={(e) => setDraft((d) => ({ ...d, q: e.target.value }))}
              onKeyDown={onEnter}
            />
          </div>
          <CdButton variant="primary" icon={<Search className="w-4 h-4" />} onClick={() => apply()}>
            검색
          </CdButton>
          <CdButton icon={<RotateCcw className="w-4 h-4" />} onClick={() => goto(EMPTY_DOC_SEARCH)}>
            초기화
          </CdButton>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-[72px_minmax(0,1fr)] gap-x-3 gap-y-1.5 md:gap-y-3 md:items-start">
          <span className="cd-label-text md:leading-9">검색 기간</span>
          <div className="flex items-center gap-x-3 gap-y-1.5 flex-wrap">
            <div className="flex items-center gap-1.5 flex-wrap">
              <select
                className="cd-select"
                style={{ width: 96 }}
                aria-label="기간 기준"
                value={draft.basis}
                onChange={(e) => apply({ basis: e.target.value as DocSearchQuery["basis"] })}
              >
                <option value="submitted">기안일</option>
                <option value="completed">완료일</option>
              </select>
              <div className="flex items-center gap-1.5">
                <CdDateInput aria-label="시작일" style={{ width: 128 }} value={range.from} onChange={(v) => setDate({ from: v })} onKeyDown={onEnter} />
                <span className="cd-text-muted text-xs">~</span>
                <CdDateInput aria-label="종료일" style={{ width: 128 }} value={range.to} onChange={(v) => setDate({ to: v })} onKeyDown={onEnter} />
              </div>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap" role="group" aria-label="빠른 기간">
              {DOC_SEARCH_PERIODS.map((p) => (
                <button
                  key={p.key}
                  type="button"
                  className="cd-chip cd-chip-sm"
                  data-active={draft.period === p.key}
                  aria-pressed={draft.period === p.key}
                  onClick={() => apply({ period: p.key, from: "", to: "" })}
                >
                  {p.label}
                </button>
              ))}
            </div>
            {dateError && (
              <p role="alert" className="basis-full text-xs cd-error-text">
                {dateError}
              </p>
            )}
          </div>

          <span className="cd-label-text md:leading-9">결재양식</span>
          <FormMultiSelect forms={forms} value={query.formIds} onCommit={(formIds) => apply({ formIds })} />

          <span className="cd-label-text md:leading-9">결재 상태</span>
          <div className="flex items-center gap-1.5 flex-wrap" role="group" aria-label="결재 상태">
            <button type="button" className="cd-chip cd-chip-sm" data-active={!query.statuses.length} aria-pressed={!query.statuses.length} onClick={() => apply({ statuses: [] })}>
              전체
            </button>
            {DOC_SEARCH_STATUSES.map((s) => {
              const on = query.statuses.includes(s);
              return (
                <button
                  key={s}
                  type="button"
                  className="cd-chip cd-chip-sm"
                  data-active={on}
                  aria-pressed={on}
                  onClick={() => apply({ statuses: on ? without(query.statuses, s) : [...query.statuses, s] })}
                >
                  {DOC_STATUS_LABEL[s]}
                </button>
              );
            })}
            <button
              type="button"
              className="cd-chip cd-chip-sm ml-auto"
              aria-expanded={detailOpen}
              aria-controls="approval-search-detail"
              onClick={() => setDetailOpen((v) => !v)}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
              상세 조건
              {detailCount > 0 && <span className="tabular-nums">{detailCount}</span>}
              <ChevronDown className={`w-3.5 h-3.5 transition-transform ${detailOpen ? "rotate-180" : ""}`} aria-hidden="true" />
            </button>
          </div>
        </div>

        {detailOpen && (
          <div id="approval-search-detail" className="border-t cd-border-c pt-4 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-x-5 gap-y-3">
            {peopleRow("drafterIds", "drafterName")}
            <div className="flex flex-col gap-1">
              <span className="cd-label-text">기안부서</span>
              <div className="flex items-center gap-1.5">
                {textInput("deptName", "기안부서 이름", "부서 이름 입력")}
                <OrgRefSelect
                  kind="dept"
                  className="cd-select shrink-0"
                  style={{ width: 130 }}
                  value=""
                  onChange={(v) => {
                    if (v && "deptId" in v && !query.deptIds.includes(v.deptId)) apply({ deptIds: [...query.deptIds, v.deptId] });
                  }}
                />
              </div>
            </div>
            {peopleRow("approverIds", "approverName")}
            {peopleRow("watcherIds", "watcherName")}
            <div className="flex flex-col gap-1">
              <span className="cd-label-text">문서번호</span>
              {textInput("docNo", "문서번호", "예: 휴가신청-2026-0042")}
            </div>
            <div className="flex flex-col gap-1">
              <span className="cd-label-text">제목</span>
              {textInput("title", "제목", "제목에서만 찾기")}
            </div>
            <div className="flex items-center gap-x-5 gap-y-2 flex-wrap sm:col-span-2 xl:col-span-3">
              <CdCheckbox label="긴급 문서만" checked={query.urgent} onChange={(e) => apply({ urgent: e.target.checked })} />
              <CdCheckbox label="첨부 파일이 있는 문서만" checked={query.attached} onChange={(e) => apply({ attached: e.target.checked })} />
            </div>
          </div>
        )}

        {tags.length > 0 && (
          <div className="flex items-center gap-1.5 flex-wrap border-t cd-border-c pt-3" role="group" aria-label="적용 중인 조건">
            <span className="cd-hint mr-1">적용 중</span>
            {tags.map((t) => (
              <button
                key={t.key}
                type="button"
                className="cd-chip cd-chip-sm max-w-full"
                aria-label={`${t.label} 조건 해제`}
                title="누르면 이 조건을 뺍니다"
                onClick={() => goto({ ...query, ...t.next, page: 1 })}
              >
                <span className="truncate leading-normal">{t.label}</span>
                <X className="w-3 h-3 shrink-0" aria-hidden="true" />
              </button>
            ))}
          </div>
        )}
      </section>

      <section className="cd-card rounded-lg p-4 md:p-5 flex flex-col gap-3" aria-label="검색 결과">
        <div className="flex items-center gap-2 flex-wrap">
          <p className="text-[13px] cd-text tabular-nums" role="status">
            {!error && (data ? <>총 <b className="font-semibold">{total.toLocaleString("ko-KR")}</b>건</> : "조회 중입니다.")}
            {selected.size > 0 && <span className="cd-text-muted"> · {selected.size}건 선택</span>}
          </p>
          <div className="flex items-center gap-1.5 flex-wrap ml-auto">
            <CdButton size="sm" icon={<Download className="w-3.5 h-3.5" />} loading={exporting} disabled={!total || loading} onClick={download}>
              목록 다운로드
            </CdButton>
            {canManage && (
              <>
                <CdButton size="sm" icon={<UserPlus className="w-3.5 h-3.5" />} disabled={!selected.size || loading} onClick={() => setViewersOpen(true)}>
                  열람자 추가
                </CdButton>
                <CdButton
                  size="sm"
                  variant="danger"
                  icon={<Trash2 className="w-3.5 h-3.5" />}
                  disabled={!selected.size || loading}
                  onClick={() => setDeleteTargets(rows.filter((r) => selected.has(r.docId)))}
                >
                  일괄 삭제
                </CdButton>
              </>
            )}
          </div>
        </div>

        {error ? (
          <CdEmptyState title="문서를 조회하지 못했습니다." description={error} action={<CdButton onClick={reload}>다시 시도</CdButton>} />
        ) : (
          <div className={loading && data ? "opacity-60 transition-opacity" : "transition-opacity"}>
            <CdTable<DocSearchRow>
              bare
              columns={columns}
              rows={rows}
              rowKey={(r) => r.docId}
              loading={loading && !data}
              sort={{ key: query.sort, dir: query.dir }}
              onSortChange={({ key }) => {
                const sort = key as DocSearchSort;
                // 처음 누르면 날짜·번호는 최근부터, 글자 열은 가나다순부터
                const first = ["submitted", "completed", "docNo"].includes(sort) ? "desc" : "asc";
                const dir = query.sort === sort ? (query.dir === "asc" ? "desc" : "asc") : first;
                goto({ ...query, sort, dir, page: 1 });
              }}
              onRowClick={(r) => setOpenDocId(r.docId)}
              selectedKeys={canManage ? selected : undefined}
              onSelectChange={canManage ? setSelected : undefined}
              empty={
                <CdEmptyState
                  title="조건에 맞는 문서가 없습니다."
                  description={query.period !== "all" ? "지금은 정한 기간 안에서만 찾았습니다." : "검색어를 줄이거나 조건을 하나씩 해제해 보세요."}
                  action={
                    query.period !== "all" ? (
                      <CdButton onClick={() => goto({ ...query, period: "all", from: "", to: "", page: 1 })}>전체 기간에서 찾기</CdButton>
                    ) : undefined
                  }
                />
              }
            />
          </div>
        )}
        {!error && total > 0 && (
          <PaginationControls
            total={total}
            limit={pageSize}
            offset={(query.page - 1) * pageSize}
            loading={loading}
            onPageChange={(offset) => goto({ ...query, page: Math.floor(offset / pageSize) + 1 })}
            pageSizeOptions={PAGE_SIZE_OPTIONS}
            onPageSizeChange={(n) => {
              setPageSize(n);
              if (query.page > 1) goto({ ...query, page: 1 }, true);
            }}
          />
        )}
      </section>

      {openDocId && <ApprovalDocModal docId={openDocId} theme={theme} onClose={() => setOpenDocId(null)} onChanged={reload} />}

      <PeoplePicker
        open={peopleField !== null}
        title={`${peopleField ? PEOPLE_LABEL[peopleField] : ""} 선택`}
        confirmLabel="조건에 추가"
        onClose={() => setPeopleField(null)}
        onConfirm={(userIds) => {
          if (peopleField) apply({ [peopleField]: [...new Set([...query[peopleField], ...userIds])] });
          setPeopleField(null);
        }}
      />
      <PeoplePicker
        open={viewersOpen}
        title={`문서 ${selected.size}건에 열람자 추가`}
        hint="이미 참조·열람자이거나 기안자·결재선에 있는 사람은 건너뜁니다. 결재 중인 문서는 새 열람자에게 앱 알림이 갑니다."
        confirmLabel="열람자로 추가"
        onClose={() => setViewersOpen(false)}
        onConfirm={addViewers}
      />
      {deleteTargets && (
        <DeleteDocsModal
          targets={deleteTargets}
          onClose={(changed) => {
            setDeleteTargets(null);
            if (changed) reload();
          }}
          onDeleted={(n) => toast(`${n}건을 삭제했습니다.`, "success")}
        />
      )}
    </div>
  );
}

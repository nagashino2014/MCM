/**
 * 문서 상세 조회(/approval/search) 검색 조건 — 화면과 API 가 함께 쓰는 순수 규칙(DB 접근 없음).
 * 조건은 전부 URL query 로 오간다(새로고침·뒤로 가기·링크 공유에도 유지). 기본값은 query 에서 생략한다.
 * 기간은 '최근 1주'처럼 이름으로 저장해, 나중에 같은 주소를 열어도 그날 기준으로 다시 계산한다.
 */
import { kstDate } from "@/lib/kst-time";

export const DOC_SEARCH_STATUSES = ["in_progress", "approved", "rejected", "canceled"] as const;
export type DocSearchStatus = (typeof DOC_SEARCH_STATUSES)[number];

export const DOC_SEARCH_PERIODS = [
  { key: "today", label: "오늘" },
  { key: "1w", label: "1주" },
  { key: "1m", label: "1개월" },
  { key: "3m", label: "3개월" },
  { key: "year", label: "올해" },
  { key: "all", label: "전체" },
] as const;
export type DocSearchPeriod = (typeof DOC_SEARCH_PERIODS)[number]["key"] | "custom";
export const DEFAULT_PERIOD: DocSearchPeriod = "1w";

export const DOC_SEARCH_SORTS = ["docNo", "submitted", "form", "title", "drafter", "dept", "status", "completed"] as const;
export type DocSearchSort = (typeof DOC_SEARCH_SORTS)[number];

export type DocSearchDateBasis = "submitted" | "completed";

export interface DocSearchQuery {
  /** 통합 검색어 — 띄어 쓴 단어는 모두 포함(AND) */
  q: string;
  period: DocSearchPeriod;
  /** period = custom 일 때만 쓰는 시작·종료일(YYYY-MM-DD, 빈 값 = 제한 없음) */
  from: string;
  to: string;
  basis: DocSearchDateBasis;
  formIds: string[];
  statuses: DocSearchStatus[];
  /** 사람·부서는 선택(id)과 이름 입력을 함께 쓸 수 있고, 같은 항목 안에서는 하나라도 맞으면 된다(OR) */
  drafterIds: string[];
  drafterName: string;
  deptIds: string[];
  deptName: string;
  approverIds: string[];
  approverName: string;
  watcherIds: string[];
  watcherName: string;
  docNo: string;
  title: string;
  urgent: boolean;
  attached: boolean;
  sort: DocSearchSort;
  dir: "asc" | "desc";
  /** 1부터 */
  page: number;
}

export const EMPTY_DOC_SEARCH: DocSearchQuery = {
  q: "",
  period: DEFAULT_PERIOD,
  from: "",
  to: "",
  basis: "submitted",
  formIds: [],
  statuses: [],
  drafterIds: [],
  drafterName: "",
  deptIds: [],
  deptName: "",
  approverIds: [],
  approverName: "",
  watcherIds: [],
  watcherName: "",
  docNo: "",
  title: "",
  urgent: false,
  attached: false,
  sort: "submitted",
  dir: "desc",
  page: 1,
};

const TEXT_MAX = 200;
const LIST_MAX = 100;

/** query 이름 ↔ 조건 이름. 화면·API 공용이라 여기 한 곳에서만 바꾼다. */
const TEXT_PARAMS = [
  ["q", "q"],
  ["drafter", "drafterName"],
  ["dept", "deptName"],
  ["approver", "approverName"],
  ["watcher", "watcherName"],
  ["docNo", "docNo"],
  ["title", "title"],
] as const;
const LIST_PARAMS = [
  ["form", "formIds"],
  ["drafterId", "drafterIds"],
  ["deptId", "deptIds"],
  ["approverId", "approverIds"],
  ["watcherId", "watcherIds"],
] as const;

export function isSearchDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

const uniq = (items: string[]) => [...new Set(items.map((x) => x.trim()).filter(Boolean))].slice(0, LIST_MAX);

/** URL query → 조건. 모르는 값은 기본값으로 되돌린다(주소를 손으로 고쳐도 화면이 깨지지 않게). */
export function parseDocSearch(sp: URLSearchParams): DocSearchQuery {
  const out: DocSearchQuery = { ...EMPTY_DOC_SEARCH };
  for (const [param, key] of TEXT_PARAMS) out[key] = (sp.get(param) ?? "").trim().slice(0, TEXT_MAX);
  for (const [param, key] of LIST_PARAMS) out[key] = uniq(sp.getAll(param));
  out.statuses = uniq(sp.getAll("status")).filter((s): s is DocSearchStatus => (DOC_SEARCH_STATUSES as readonly string[]).includes(s));

  const from = sp.get("from") ?? "";
  const to = sp.get("to") ?? "";
  const period = sp.get("period") ?? "";
  if (period === "custom") {
    out.from = isSearchDate(from) ? from : "";
    out.to = isSearchDate(to) ? to : "";
    out.period = out.from || out.to ? "custom" : "all";
  } else if (DOC_SEARCH_PERIODS.some((p) => p.key === period)) {
    out.period = period as DocSearchPeriod;
  }
  out.basis = sp.get("basis") === "completed" ? "completed" : "submitted";
  out.urgent = sp.get("urgent") === "1";
  out.attached = sp.get("attached") === "1";
  const sort = sp.get("sort") ?? "";
  if ((DOC_SEARCH_SORTS as readonly string[]).includes(sort)) out.sort = sort as DocSearchSort;
  out.dir = sp.get("dir") === "asc" ? "asc" : "desc";
  const page = Number(sp.get("page") ?? 1);
  out.page = Number.isInteger(page) && page >= 1 ? Math.min(page, 1_000_000) : 1;
  return out;
}

/** 조건 → URL query(기본값은 생략). */
export function docSearchParams(query: DocSearchQuery): URLSearchParams {
  const sp = new URLSearchParams();
  for (const [param, key] of TEXT_PARAMS) if (query[key].trim()) sp.set(param, query[key].trim());
  if (query.period !== DEFAULT_PERIOD) sp.set("period", query.period);
  if (query.period === "custom") {
    if (query.from) sp.set("from", query.from);
    if (query.to) sp.set("to", query.to);
  }
  if (query.basis !== "submitted") sp.set("basis", query.basis);
  for (const [param, key] of LIST_PARAMS) for (const v of query[key]) sp.append(param, v);
  for (const s of query.statuses) sp.append("status", s);
  if (query.urgent) sp.set("urgent", "1");
  if (query.attached) sp.set("attached", "1");
  if (query.sort !== "submitted") sp.set("sort", query.sort);
  if (query.dir !== "desc") sp.set("dir", query.dir);
  if (query.page > 1) sp.set("page", String(query.page));
  return sp;
}

/** n달 전 같은 날(없는 날이면 그 달 말일). */
function monthsBefore(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 - n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return first.toISOString().slice(0, 10);
}

/** 기간 조건 → 실제 시작·종료일(한국 날짜, 빈 값 = 제한 없음). */
export function resolveDocSearchPeriod(
  query: Pick<DocSearchQuery, "period" | "from" | "to">,
  today: string = kstDate(new Date().toISOString())
): { from: string; to: string } {
  switch (query.period) {
    case "today":
      return { from: today, to: today };
    case "1w": {
      const d = new Date(`${today}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() - 7);
      return { from: d.toISOString().slice(0, 10), to: today };
    }
    case "1m":
      return { from: monthsBefore(today, 1), to: today };
    case "3m":
      return { from: monthsBefore(today, 3), to: today };
    case "year":
      return { from: `${today.slice(0, 4)}-01-01`, to: today };
    case "custom":
      return { from: query.from, to: query.to };
    default:
      return { from: "", to: "" };
  }
}

/** 검색 비교용 정규화 — 띄어쓰기·대소문자·숫자 쉼표를 무시한다. 서버 SQL(doc-search.ts NORM_SQL)과 같은 규칙. */
export function normalizeSearchText(s: string): string {
  return s
    .normalize("NFC")
    .replace(/[\s\u00a0\u200b]+/g, "")
    .replace(/(\d),(?=\d{3})/g, "$1")
    .toLowerCase();
}

/** 통합 검색어 → 단어 목록(정규화, 중복 제거). */
export function searchTerms(q: string): string[] {
  return [...new Set(q.split(/[\s\u00a0\u200b]+/).map(normalizeSearchText).filter(Boolean))];
}

/** LIKE 패턴 — 사용자가 친 % _ \ 는 글자 그대로 찾는다. */
export function likeContains(s: string): string {
  return `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** 검색어에 문서 링크(…?docId=…)나 문서 ID 를 붙여 넣으면 그 문서를 찾는다. */
export function docIdInQuery(q: string): string | null {
  const t = q.trim();
  const m = /[?&]docId=([A-Za-z0-9_-]+)/.exec(t);
  if (m) return m[1];
  return /^[A-Za-z]+-[A-Za-z0-9]{8,}$/.test(t) ? t : null;
}

/**
 * 원문에서 단어가 나온 자리 앞뒤를 잘라 보여 준다(띄어쓰기가 달라도 원문 그대로 표시).
 * 짧은 원문은 전부, 못 찾으면 null.
 */
export function matchSnippet(text: string, term: string, around = 18): string | null {
  const plain = text.normalize("NFC").replace(/[\s\u00a0\u200b]+/g, " ").trim();
  const loose = [...term].map((c) => c.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&")).join("[\\s,]*");
  const m = new RegExp(loose, "i").exec(plain);
  if (!m) return null;
  const start = Math.max(0, m.index - around);
  const end = Math.min(plain.length, m.index + m[0].length + around);
  return `${start > 0 ? "…" : ""}${plain.slice(start, end).trim()}${end < plain.length ? "…" : ""}`;
}

/** 일치 위치 1건 — place = 제목·문서번호·본문 항목 이름 등, text = 앞뒤를 자른 원문(목록 행에 이미 보이는 칸이면 빈 글) */
export interface DocSearchMatch {
  place: string;
  text: string;
}

export interface DocSearchRow {
  docId: string;
  docNo: string | null;
  /** 결재 취소로 번호가 반납된 문서의 원래 번호 */
  canceledDocNo: string | null;
  formName: string;
  title: string;
  urgent: boolean;
  attachmentCount: number;
  status: string;
  drafterName: string | null;
  deptName: string | null;
  submittedAt: string | null;
  completedAt: string | null;
  matches: DocSearchMatch[];
}

export interface DocSearchResponse {
  total: number;
  rows: DocSearchRow[];
  /** 조건 태그에 쓸 이름(URL 에는 id 만 있다) */
  labels: { forms: Record<string, string>; users: Record<string, string>; depts: Record<string, string> };
  canManage: boolean;
}

/** 열람자 일괄 추가 결과 */
export interface DocViewerAddResult {
  /** 새로 넣은 건수(문서 × 사람) */
  added: number;
  /** 한 명이라도 새로 들어간 문서 수 */
  docs: number;
  /** 이미 참조·열람자이거나 기안자·결재선에 있어 건너뛴 건수 */
  skipped: number;
}

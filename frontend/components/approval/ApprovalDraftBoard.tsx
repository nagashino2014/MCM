"use client";

// 전자결재 기안 작성 — 양식 렌더러(제어) + 제목/긴급 + 결재선 편집(조직도 선택) + 임시저장/상신.
// 값은 field_key 기반 구조화 저장(field_values). 결재선은 순차 단계 리스트(합의/승인)로 구성한다.
// 설계: docs/e-approval-blueprint.md §5-2.

import { kstDate } from "@/lib/kst-time";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, ClipboardCheck, GripVertical, Paperclip, Send, Save, Trash2, Users, Eye, BookmarkPlus, ShieldCheck, AlertTriangle, Info, Ban, Link2, CreditCard, ShoppingBag, BedDouble, FileText } from "lucide-react";
import { useCdashTheme } from "@/components/cdash/useCdashTheme";
import { CdHelp } from "@/components/cdash/CdHelp";
import { CdPageHeader } from "@/components/cdash/CdPageHeader";
import { CdModal } from "@/components/cdash/CdModal";
import { ApprovalFormRenderer } from "@/components/approval/ApprovalFormRenderer";
import { OrgPickerModal } from "@/components/approval/OrgPickerModal";
import { FixedLineList, fixedLineBlockMessage, fixedLineToSteps, useFixedLine } from "@/components/approval/FixedLineList";
import { FixedWatcherNote } from "@/components/approval/FixedWatcherNote";
import { useDragOrder } from "@/components/approval/useDragOrder";
import { AutosaveStatus, useAutosave } from "@/components/approval/useAutosave";
import { isFieldVisible, parseTimeRange, timeRangeInvalid, timeRangeMinutes, type ApprovalFieldDef } from "@/lib/approval/fields";
import { autofillFromRefDoc, compareWithRefDoc } from "@/lib/approval/ref-link";
import { isUnusedVehicleField } from "@/lib/approval/trip";
import { REDUCED_HOURS_FORM_ID, reducedHoursIssues, reducedHoursSummary } from "@/lib/approval/reduced-hours";
import { countWorkdays } from "@/lib/approval/leave-dates";
import { findInCatalog, fixedLeaveSpanDays, specialKindOf, specialRemainingDays, type LeaveTypeItem, type SpecialLeaveBalance } from "@/lib/approval/leave-types";
import { OvertimeConsentModal } from "@/components/approval/OvertimeConsentModal";
import { DeleteDraftButton, RejectedBanner, toEditDocMeta, type EditDocMeta } from "@/components/approval/DraftEditNotice";
import AttachmentPreviewModal from "@/components/approval/AttachmentPreviewModal";
import {
  ATTACHMENT_ACCEPT, ATTACHMENT_ALLOWED_TEXT, formatBytes, isAllowedAttachment, type DocAttachment,
} from "@/lib/approval/attachments";
import type { OvertimeConsent } from "@/lib/approval/overtime-consent";
import { CardPickerModal, type CardPickerItem } from "@/components/finance/CardPickerModal";
import { ReceiptPickerModal, type ReceiptPickerItem } from "@/components/finance/ReceiptPickerModal";
import { EXPENSE_SOURCE_FORMS, expenseRowSourceIssue, lockedExpenseColumns } from "@/lib/approval/expense-sources";
import { ShopReceiptPickerModal, type ShopReceiptPickerItem } from "@/components/finance/ShopReceiptPickerModal";
import {
  RELATED_CONTRACT_KEY,
  RELATED_FACILITY_KEY,
  purposeNeedsRelated,
  purposesForTable,
  relatedMismatch,
  type RelatedRef,
} from "@/lib/approval/expense-purpose";
import "@/components/cdash/cdash.css";

// 카드 내역 자동 기입 대상 양식(P1) — 지출 내역 표(마이그 116)의 key/사용일시 열 key.
// corporate=법인카드(card_transactions)·personal=개인카드 영수증 스톡(personal_receipts) 버튼 노출.
// shop=쇼핑몰 전표(shop_receipts, 2026-09-15) — 구매품의 물품의 품목 표기 전표는 법인카드 결의서에서만.
// 지출결의서는 법인/개인 양식이 분리(202)되어 각자 해당 소스만 불러온다(FRM-P1 확정).
// evidence=기타 개인 지출증빙(G-8, 2026-10-20 — 계좌이체 확인증·수기 영수증 등, 웹 등록) — 개인카드 영수증 버튼 오른쪽.
// 지출 행은 이 불러오기로만 만든다(직접 입력 불허, 규칙·서버 검사는 lib/approval/expense-sources*.ts).
// 설계: docs/barobill-finance-blueprint.md §4 F1/F2.
const CARD_EXPENSE_FORMS: Record<string, { tableKey: string; dateKey: string; corporate: boolean; personal: boolean; evidence?: boolean; shop?: boolean }> = {
  "frm-expense-report": { tableKey: "expenses", dateKey: "used_on", corporate: true, personal: false, shop: true },
  "frm-expense-personal": { tableKey: "expenses", dateKey: "used_on", corporate: false, personal: true, evidence: true },
  "frm-biz-trip-report": { tableKey: "trip_expenses", dateKey: "spent_on", corporate: true, personal: true, evidence: true },
};

/** 숙박출장수당 미리보기(224) — 출장보고서 기안 배너. */
interface LodgingPreview {
  from: string;
  to: string;
  days: number;
  dailyAmount: number;
  rankLabel: string;
  amount: number;
  months: Array<{ payYear: number; payMonth: number; days: number; amount: number }>;
}

interface FormInfo {
  formId: string;
  name: string;
  fields: ApprovalFieldDef[];
  /** 선행 양식(127) — 지정 시 선행 문서 연결 UI 를 표시한다(예: 출장보고서 → 출장신청). */
  refFormId: string | null;
}

/** 선행 문서 후보/연결 값 — /api/approval/docs?box=ref-candidates 응답 형태. */
interface RefDocInfo {
  docId: string;
  docNo: string | null;
  title: string;
  formId: string;
  formName: string;
  status: string;
  submittedAt: string | null;
  fieldValues: Record<string, unknown>;
}

/** ISO 날짜에 n일 더한 ISO(달력일, 로컬 계산·타임존 무관). */
function addDays(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(y, m - 1, d + n);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
}


interface LineStep {
  stepType: "agree" | "approve";
  assigneeUserId: string;
  assigneeName: string;
  assigneePosition: string | null;
}

interface Watcher {
  userId: string;
  name: string;
  kind: "ref" | "view";
}

interface LinePreset {
  presetId: string;
  name: string;
  steps: { stepType: "agree" | "approve"; assigneeUserId: string; assigneeName: string | null; assigneePosition: string | null }[];
  watchers: { userId: string; name: string | null; kind: "ref" | "view" }[];
}

/** 조직도 모달이 대상하는 슬롯 — 결재선(합의/승인) 또는 참조/열람. */
type OrgTarget = "agree" | "approve" | "ref" | "view";

interface PrecheckFinding {
  level: "block" | "warn" | "info";
  message: string;
  source: string;
}
interface PrecheckResult {
  findings: PrecheckFinding[];
  similar: { title: string; status: string; reason: string | null; note: string }[];
  llmAvailable: boolean | null;
  llmError?: string | null;
}

export function ApprovalDraftBoard() {
  const { theme } = useCdashTheme();
  const router = useRouter();
  const sp = useSearchParams();
  const formId = sp.get("formId") ?? "";
  const editDocId = sp.get("docId");
  const prefillDate = sp.get("date");
  // 필드 초기값 주입(prefill=URL 인코딩 JSON, 예: 내 연말정산 → 증명신청서 원천징수영수증 체크·귀속연도).
  // 양식에 존재하는 키만 받아들이고 값은 그대로 넣는다(checkbox 는 라벨 배열).
  const prefillRaw = sp.get("prefill");

  const [form, setForm] = useState<FormInfo | null>(null);
  const [docId, setDocId] = useState<string | null>(editDocId);
  const [title, setTitle] = useState("");
  const [urgent, setUrgent] = useState(false);
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [freeLine, setLine] = useState<LineStep[]>([]);
  // 고정 결재선(335) — 강제 양식이면 결재선은 규칙 해석 결과로 고정된다(편집 불가, 서버도 같은 규칙으로 강제).
  const fixedLine = useFixedLine(form?.formId, values);
  const fixedSteps = useMemo(() => fixedLineToSteps(fixedLine.result), [fixedLine.result]);
  const line = fixedLine.locked ? fixedSteps : freeLine;
  // 결재자 부재(진행 중·30일 내 예정) — 결재선 행 배지(DA-2). 키 = userId.
  const [lineAbsences, setLineAbsences] = useState<Record<string, LineAbsence>>({});
  const lineUserKey = line.map((s) => s.assigneeUserId).join(",");
  useEffect(() => {
    if (!lineUserKey) {
      setLineAbsences({});
      return;
    }
    let cancelled = false;
    fetch(`/api/approval/absences/lookup?userIds=${encodeURIComponent(lineUserKey)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d?.absences) setLineAbsences(d.absences);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [lineUserKey]);
  const [watchers, setWatchers] = useState<Watcher[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "submit" | null>(null);
  const [orgModal, setOrgModal] = useState<OrgTarget | null>(null);
  const [presets, setPresets] = useState<LinePreset[]>([]);
  const [precheck, setPrecheck] = useState<PrecheckResult | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  // 재편집 문서의 상태·반려 사유·삭제 권한(서버 판정) — 반려 배너와 기안 삭제 버튼 노출용.
  const [editMeta, setEditMeta] = useState<EditDocMeta | null>(null);
  // 첨부 미리보기(2026-08-25) — 항목을 누르면 상신 전에도 내용을 확인한다(영수증 증빙 등).
  const [previewItem, setPreviewItem] = useState<DocAttachment | null>(null);
  // 첨부서류(문서 공통 — 공문과 같은 field_values.file_attachments 규약).
  // 지출결의·출장보고·교육훈련·휴가처럼 증빙이 필요한 양식에서 쓴다.
  const [fileAttachments, setFileAttachments] = useState<DocAttachment[]>([]);
  // 첨부 순서 = 메일 동봉 순서 — 끌어서 바꾼다(2026-09-11 사용자 요청).
  const attachDrag = useDragOrder(fileAttachments, setFileAttachments);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  // 선행 문서 연관(127) — 양식에 선행 양식이 지정된 경우(신청서→보고서)
  const [refDoc, setRefDoc] = useState<RefDocInfo | null>(null);
  const [refCandidates, setRefCandidates] = useState<RefDocInfo[]>([]);
  const [refModal, setRefModal] = useState(false);
  // 선행 양식 필드 스키마 — 자동 완성의 라벨 매칭용(예: service_class↔contract_class '용역분류')
  const [refFormFields, setRefFormFields] = useState<ApprovalFieldDef[]>([]);
  // 휴가신청 양식이면 본인 잔여 연차 배지 + 휴가 종류 카탈로그(기간 자동화)
  const [leaveRemaining, setLeaveRemaining] = useState<{ granted: number; used: number; remaining: number } | null>(null);
  const [leaveCatalog, setLeaveCatalog] = useState<LeaveTypeItem[]>([]);
  // 본인 특별휴가 잔여(363) — 장기근속·초과근무 대체휴가 선택 시 잔여 초과 안내용.
  const [specialBalances, setSpecialBalances] = useState<SpecialLeaveBalance[]>([]);
  const [leaveHint, setLeaveHint] = useState<string | null>(null);
  const isLeaveForm = form?.formId === "frm-leave-request";
  // 결근사유서(FRM-P1) — 내 열린 제출 요청 배너 + 결근 기간 자동 채움.
  const isAbsenceForm = form?.formId === "frm-absence-statement";
  const [absenceRequests, setAbsenceRequests] = useState<
    { requestId: string; dateFrom: string; dateTo: string; note: string | null }[]
  >([]);
  // 초과근무 신청 양식이면 신청 주의 사용량(기존 신청+근태 실적)을 조회해 주 12h 초과를 경고한다.
  const [otUsage, setOtUsage] = useState<{
    weekStart: string;
    weekEnd: string;
    requestedMinutes: number;
    attendanceOvertimeMinutes: number;
    limitMinutes: number;
    /** 같은 근무일의 기존 신청 — 추가 신청 안내(원 신청 자동 연동·시간대 겹침 불가) */
    sameDay?: Array<{ docId: string; docNo: string | null; start: string | null; end: string | null; applyMinutes: number }>;
    /** 기안자 출퇴근 유형 — 평일 초과근무는 endHhmm 부터 인정(급여 대조와 같은 기준). */
    schedule?: { label: string; startHhmm: string; endHhmm: string; isDefault: boolean };
  } | null>(null);
  const [otHint, setOtHint] = useState<string | null>(null);
  const isOvertimeForm = form?.formId === "frm-overtime-request";
  // 단축근무신청(399) — 고른 사유의 법정 요건 요약·경고를 제목 줄에 칩으로 보인다(상신 때 서버도 같은 규칙으로 검사).
  const isReducedHoursForm = form?.formId === REDUCED_HOURS_FORM_ID;
  const rhSummary = useMemo(() => (isReducedHoursForm ? reducedHoursSummary(values) : []), [isReducedHoursForm, values]);
  const rhIssues = useMemo(
    () => (isReducedHoursForm ? reducedHoursIssues(values, { today: new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10) }) : []),
    [isReducedHoursForm, values],
  );
  const otFrom = isOvertimeForm ? ((values.work_period ?? {}) as { from?: string }).from : undefined;
  // 반복 식사 외출 경고(마이그 380) — 최근 식대 결제 후 복귀가 기준 이상 걸린 날이 설정 횟수 이상이면 양식 위에 띄운다.
  const [mealOutAlert, setMealOutAlert] = useState<{
    warn: boolean;
    settings: { longOutMinutes: number; lookbackDays: number; repeatCount: number };
    days: Array<{ usedOn: string; minOutMinutes: number }>;
  } | null>(null);
  // 12h 초과 상신 동의(전자서명) — 모달에서 받은 동의는 ref 로 들고 있다가 persist 시 field_values 에 병합한다.
  const [consentModal, setConsentModal] = useState(false);
  const otConsentRef = useRef<OvertimeConsent | null>(null);
  // 법인카드 내역 불러오기(P1) — 지출결의서·출장보고서 한정.
  const [cardPicker, setCardPicker] = useState(false);
  const cardExpenseTarget = form ? CARD_EXPENSE_FORMS[form.formId] : undefined;

  // 지출 목적 목록(2026-10-16) — 양식 표의 지출 목적 열 선택지, 없으면 표 key 기준 기본 목록.
  const purposeOptions = useMemo<readonly string[]>(() => {
    if (!form || !cardExpenseTarget) return [];
    const table = form.fields.find((f) => f.type === "table" && f.key === cardExpenseTarget.tableKey);
    const opts = table?.tableColumns?.find((c) => c.key === "detail")?.options;
    return opts && opts.length ? opts : purposesForTable(cardExpenseTarget.tableKey);
  }, [form, cardExpenseTarget]);

  // 출장보고서의 용역/사업장(양식의 용역 선택·업체 선택 필드) — 지출 행의 기본값이자 불러오기 경고 기준.
  const tripRelated = useMemo<RelatedRef | null>(() => {
    if (!form || form.formId !== "frm-biz-trip-report") return null;
    const contractField = form.fields.find((f) => f.type === "contract_select");
    const companyField = form.fields.find((f) => f.type === "company_select");
    const contract = (contractField ? values[contractField.key] : null) as { title?: string; contractId?: string } | null;
    const company = (companyField ? values[companyField.key] : null) as { name?: string; facilityId?: string } | null;
    const facilityId = company?.facilityId ?? null;
    if (contract && String(contract.title ?? "").trim()) {
      return { label: String(contract.title).trim(), contractId: contract.contractId ?? null, facilityId };
    }
    if (company && String(company.name ?? "").trim()) {
      return { label: String(company.name).trim(), contractId: null, facilityId };
    }
    return null;
  }, [form, values]);

  /** 표 행의 연관 용역/사업장 키 묶음 */
  const relatedCells = (ref: RelatedRef | null | undefined): Record<string, unknown> => ({
    related: ref?.label ?? "",
    [RELATED_CONTRACT_KEY]: ref?.contractId ?? null,
    [RELATED_FACILITY_KEY]: ref?.facilityId ?? null,
  });

  /**
   * 출장보고서 — 불러온 건의 연관 용역/사업장이 출장의 용역/사업장과 다르면 경고하고 계속할지 묻는다(2026-10-16 사용자 요청).
   * false 를 돌려주면 추가하지 않는다.
   */
  const confirmTripRelated = (list: { label: string; related: RelatedRef | null | undefined }[]): boolean => {
    if (!tripRelated) return true;
    const diff = list.filter((x) => relatedMismatch(x.related, tripRelated));
    if (!diff.length) return true;
    return window.confirm(
      `출장보고서의 용역/사업장(${tripRelated.label})과 다른 용역/사업장으로 등록된 건이 ${diff.length}건 있습니다.\n\n` +
        diff
          .slice(0, 8)
          .map((x) => `· ${x.label} → ${x.related?.label ?? ""}`)
          .join("\n") +
        (diff.length > 8 ? `\n… 외 ${diff.length - 8}건` : "") +
        "\n\n이 출장의 경비가 맞는지 확인하세요. [확인]을 누르면 등록된 용역/사업장 그대로 추가합니다."
    );
  };
  const cardExistingIds = useMemo(() => {
    if (!cardExpenseTarget) return [] as string[];
    const rows = values[cardExpenseTarget.tableKey];
    if (!Array.isArray(rows)) return [] as string[];
    return rows
      .map((row) => (row && typeof row === "object" ? (row as Record<string, unknown>)._cardTxnId : null))
      .filter((v): v is string => typeof v === "string" && v.length > 0);
  }, [cardExpenseTarget, values]);

  // 출장보고서의 출장기간 — 불러오기 모달의 조회 기간을 이 범위로 고정한다(2026-10-17 사용자 요청).
  const tripFrom = String(((values.trip_period ?? {}) as { from?: string }).from ?? "").trim().slice(0, 10);
  const tripTo = String(((values.trip_period ?? {}) as { to?: string }).to ?? "").trim().slice(0, 10);
  const tripPeriod = useMemo(() => {
    if (form?.formId !== "frm-biz-trip-report") return null;
    const ok = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d);
    return ok(tripFrom) && ok(tripTo) && tripFrom <= tripTo ? { from: tripFrom, to: tripTo } : null;
  }, [form, tripFrom, tripTo]);
  /** 불러오기 모달 열기 — 출장보고서는 출장기간(기간 내 지출만 보여 줌)과 업체·용역(연관 용역 자동 반영)을 먼저 입력해야 한다. */
  const openExpensePicker = (open: () => void) => {
    if (form?.formId === "frm-biz-trip-report" && !tripPeriod) {
      alert("출장기간을 먼저 입력하세요.\n출장기간 안에 사용한 내역만 불러올 수 있습니다.");
      return;
    }
    if (form?.formId === "frm-biz-trip-report" && !tripRelated) {
      alert("업체명·용역명을 먼저 입력하세요.\n지출내역의 연관 용역/사업장에 자동으로 반영됩니다.");
      return;
    }
    open();
  };

  // 출장보고서 — 지출내역의 연관 용역/사업장은 문서의 업체·용역으로 자동 채운다(2026-10-17 사용자 요청).
  // 내용이 있는 행만 맞춘다(빈 행에 넣으면 빈 행 정리·필수 검사가 그 행을 내용 있는 행으로 본다).
  const tripExpenseRows = form?.formId === "frm-biz-trip-report" ? values.trip_expenses : undefined;
  useEffect(() => {
    if (form?.formId !== "frm-biz-trip-report" || !Array.isArray(tripExpenseRows)) return;
    const want = {
      related: tripRelated?.label ?? "",
      [RELATED_CONTRACT_KEY]: tripRelated?.contractId ?? null,
      [RELATED_FACILITY_KEY]: tripRelated?.facilityId ?? null,
    };
    const hasContent = (r: Record<string, unknown>) =>
      Object.entries(r).some(([k, v]) => !k.startsWith("_") && k !== "related" && String(v ?? "").trim() !== "");
    const same = (r: Record<string, unknown>) =>
      String(r.related ?? "") === want.related &&
      (r[RELATED_CONTRACT_KEY] ?? null) === want[RELATED_CONTRACT_KEY] &&
      (r[RELATED_FACILITY_KEY] ?? null) === want[RELATED_FACILITY_KEY];
    const rows = tripExpenseRows as Record<string, unknown>[];
    if (!rows.some((r) => r && typeof r === "object" && hasContent(r) && !same(r))) return;
    setValues((prev) => {
      const cur = Array.isArray(prev.trip_expenses) ? (prev.trip_expenses as Record<string, unknown>[]) : [];
      return {
        ...prev,
        trip_expenses: cur.map((r) => (r && typeof r === "object" && hasContent(r) && !same(r) ? { ...r, ...want } : r)),
      };
    });
  }, [form?.formId, tripExpenseRows, tripRelated?.label, tripRelated?.contractId, tripRelated?.facilityId]);

  // 출장보고서 — 사용일이 출장기간 밖인 카드/영수증은 오인 등록이므로 걸러낸다(2026-08-26 사용자 확정).
  // 기간 미입력이면 대조 자체가 불가라 등록 전에 기간 입력을 요구하고, 사용일 미상 건도 차단한다.
  const filterByTripPeriod = useCallback(
    <T,>(items: T[], dateOf: (item: T) => string | null, labelOf: (item: T) => string): T[] | null => {
      if (form?.formId !== "frm-biz-trip-report") return items;
      const p = (values.trip_period ?? {}) as { from?: string; to?: string };
      const from = String(p.from ?? "").trim();
      const to = String(p.to ?? "").trim();
      if (!from || !to) {
        alert("출장기간을 먼저 입력하세요.\n사용일시가 출장기간 내인 내역만 등록할 수 있습니다.");
        return null;
      }
      const outside = items.filter((i) => {
        const d = String(dateOf(i) ?? "").slice(0, 10);
        return !d || d < from || d > to;
      });
      if (outside.length) {
        alert(
          `출장기간(${from} ~ ${to}) 밖의 내역 ${outside.length}건은 이 출장과 관련없는 사용 건이라 등록할 수 없습니다:\n` +
            outside.map((i) => `· ${labelOf(i)}`).join("\n")
        );
      }
      return items.filter((i) => {
        const d = String(dateOf(i) ?? "").slice(0, 10);
        return d && d >= from && d <= to;
      });
    },
    [form, values]
  );

  /** 선택된 매입건을 지출 내역 표 행으로 변환해 append(빈 행은 정리). */
  const appendCardRows = useCallback(
    (picked: CardPickerItem[]) => {
      if (!cardExpenseTarget) return;
      const filtered = filterByTripPeriod(
        picked,
        (i) => i.useDate,
        (i) => `${i.useDate ?? "사용일 미상"} ${i.storeName ?? ""} ${i.amountTotal.toLocaleString("ko-KR")}원`
      );
      if (!filtered || !filtered.length) return;
      const items = filtered;
      if (
        !confirmTripRelated(
          items.map((i) => ({ label: `${i.useDate} ${i.storeName ?? ""} ${i.amountTotal.toLocaleString("ko-KR")}원`, related: i.related }))
        )
      ) {
        return;
      }
      const { tableKey, dateKey } = cardExpenseTarget;
      setValues((prev) => {
        const current = Array.isArray(prev[tableKey]) ? ([...(prev[tableKey] as unknown[])] as Record<string, unknown>[]) : [];
        const nonEmpty = current.filter((row) =>
          row && typeof row === "object" ? Object.values(row).some((v) => String(v ?? "").trim() !== "") : false,
        );
        const added = items.map((item) => ({
          [dateKey]: item.useDate,
          category: item.formOption ?? "", // 자동 분류 실패 건은 빈 값 → 사용자가 표에서 선택
          vendor: item.storeName ?? "",
          amount: String(item.amountTotal),
          // 지출 목적·연관 용역/사업장 — 불러오기 모달에서 기입한 값(2026-10-16). 출장보고서는 출장 용역이 기본값.
          detail: item.purpose && purposeOptions.includes(item.purpose) ? item.purpose : "",
          ...relatedCells(tripRelated ?? item.related),
          _cardTxnId: item.cardTxnId, // 상신 시 서버가 doc_id 귀속·분류 학습에 사용
        }));
        return { ...prev, [tableKey]: [...nonEmpty, ...added] };
      });
      // 법인카드 매출전표 자동 첨부(2026-08-26 사용자 확정 — 건당 1장) — 실물 영수증이 없는
      // 법인카드 건은 승인내역 기반 전표 PDF 를 서버가 만들어 첨부서류에 싣는다(개인카드 영수증과 대칭).
      void (async () => {
        try {
          const res = await fetch("/api/finance/card-slips", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ cardTxnIds: items.map((i) => i.cardTxnId) }),
          });
          const data = (await res.json().catch(() => ({}))) as { items?: { name: string; key: string; size: number }[]; error?: string };
          if (!res.ok) throw new Error(data?.error ?? "전표 생성 실패");
          const slips = data.items ?? [];
          if (!slips.length) return;
          setFileAttachments((prev) => {
            const known = new Set(prev.map((a) => a.key));
            const adds = slips.filter((s) => !known.has(s.key)).map((s) => ({ name: s.name, key: s.key, size: s.size }));
            return adds.length ? [...prev, ...adds] : prev;
          });
        } catch (err) {
          console.warn("[draft] 법인카드 전표 첨부 실패:", err);
        }
      })();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cardExpenseTarget, filterByTripPeriod, purposeOptions, tripRelated],
  );

  // 개인카드 영수증 불러오기(accounting-expansion P1) — 법인카드와 같은 표 대상, _receiptId 메타.
  const [receiptPicker, setReceiptPicker] = useState(false);
  // 기타 개인 지출증빙(G-8) — 같은 영수증 스톡(personal_receipts source='manual')을 별도 창으로 연다.
  const [evidencePicker, setEvidencePicker] = useState(false);
  const receiptExistingIds = useMemo(() => {
    if (!cardExpenseTarget) return [] as string[];
    const rows = values[cardExpenseTarget.tableKey];
    if (!Array.isArray(rows)) return [] as string[];
    return rows
      .map((row) => (row && typeof row === "object" ? (row as Record<string, unknown>)._receiptId : null))
      .filter((v): v is string => typeof v === "string" && v.length > 0);
  }, [cardExpenseTarget, values]);

  /** 선택된 영수증을 표 행으로 추가 + 증빙 PDF 를 첨부서류에 자동 추가(결재자 원본 확인용). */
  const appendReceiptRows = useCallback(
    (picked: ReceiptPickerItem[]) => {
      if (!cardExpenseTarget) return;
      const filtered = filterByTripPeriod(
        picked,
        (i) => i.paidDate ?? null,
        (i) => `${i.paidDate ?? "사용일 미상"} ${i.storeName ?? ""} ${i.totalAmount.toLocaleString("ko-KR")}원`
      );
      if (!filtered || !filtered.length) return;
      const items = filtered;
      const labelOf = (i: ReceiptPickerItem) => `${i.paidDate ?? "사용일 미상"} ${i.storeName ?? ""} ${i.totalAmount.toLocaleString("ko-KR")}원`;
      if (!confirmTripRelated(items.map((i) => ({ label: labelOf(i), related: i.related })))) return;
      // 촬영 때 고른 지출 목적이 이 양식의 목록에 없으면(지출결의서에 출장 경비 등) 비워 두고 알린다.
      const offList = items.filter((i) => i.purpose && !purposeOptions.includes(i.purpose));
      const { tableKey, dateKey } = cardExpenseTarget;
      setValues((prev) => {
        const current = Array.isArray(prev[tableKey]) ? ([...(prev[tableKey] as unknown[])] as Record<string, unknown>[]) : [];
        const nonEmpty = current.filter((row) =>
          row && typeof row === "object" ? Object.values(row).some((v) => String(v ?? "").trim() !== "") : false,
        );
        const added = items.map((item) => ({
          [dateKey]: item.paidDate ?? "",
          category: item.formOption ?? "",
          vendor: item.storeName ?? "",
          amount: String(item.totalAmount),
          // 지출 목적·연관 용역/사업장 — 촬영·직접 첨부 때 고른 값(2026-10-16). 출장보고서는 출장 용역이 기본값.
          detail: item.purpose && purposeOptions.includes(item.purpose) ? item.purpose : "",
          ...relatedCells(tripRelated ?? item.related),
          _receiptId: item.receiptId, // 상신 시 서버가 doc_id 귀속·분류 학습에 사용
        }));
        return { ...prev, [tableKey]: [...nonEmpty, ...added] };
      });
      if (offList.length) {
        alert(
          `이 양식의 지출 목적 목록에 없는 목적으로 등록된 영수증 ${offList.length}건은 지출 목적을 비워 두었습니다:\n` +
            offList.map((i) => `· ${labelOf(i)} — ${i.purpose}`).join("\n") +
            (cardExpenseTarget.tableKey === "trip_expenses"
              ? "\n\n출장보고서에는 출장 경비만 담습니다. 출장 경비가 아니면 지출결의서로 올려 주세요."
              : "\n\n출장 경비는 출장보고서의 지출내역으로 올려 주세요.")
        );
      }
      // 영수증 PDF 는 이미 스토리지에 있으므로 재업로드 없이 첨부 목록에 key 로 참조(중복 추가 방지).
      setFileAttachments((prev) => {
        const known = new Set(prev.map((a) => a.key));
        const adds = items.filter((i) => !known.has(i.pdfKey)).map((i) => ({ name: i.pdfName, key: i.pdfKey, size: 0 }));
        return adds.length ? [...prev, ...adds] : prev;
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cardExpenseTarget, filterByTripPeriod, purposeOptions, tripRelated],
  );

  // 쇼핑몰 전표 불러오기(2026-09-15) — 지출결의서(법인카드) 한정. 표에 이미 담긴 카드 승인건과 매칭된 전표는
  // 행을 만들지 않고 PDF 첨부만 추가한다(같은 결제의 이중 기입 방지). 나머지는 행 + 첨부.
  // G-8(2026-10-20): 법인카드 승인건과 매칭된 전표만 담는다 — 새 행은 매칭된 카드 승인건의 사용일·금액으로 만든다.
  const [shopPicker, setShopPicker] = useState(false);
  const shopExistingIds = useMemo(() => {
    if (!cardExpenseTarget) return [] as string[];
    const rows = values[cardExpenseTarget.tableKey];
    if (!Array.isArray(rows)) return [] as string[];
    return rows
      .map((row) => (row && typeof row === "object" ? (row as Record<string, unknown>)._shopReceiptId : null))
      .filter((v): v is string => typeof v === "string" && v.length > 0);
  }, [cardExpenseTarget, values]);

  const appendShopRows = useCallback(
    (picked: ShopReceiptPickerItem[]) => {
      if (!cardExpenseTarget || !picked.length) return;
      const { tableKey, dateKey } = cardExpenseTarget;
      const cardIds = new Set(cardExistingIds);
      const unmatched = picked.filter((i) => !i.matchedTxnId || !i.matchedTxn);
      if (unmatched.length) {
        alert(`법인카드 승인건과 매칭되지 않은 전표 ${unmatched.length}건은 담지 않았습니다. 재무 > 쇼핑몰 전표에서 카드 매칭을 먼저 확인하세요.`);
      }
      const matched = picked.filter((i) => i.matchedTxnId && i.matchedTxn);
      const attachOnly = matched.filter((i) => cardIds.has(i.matchedTxnId as string));
      const asRows = matched.filter((i) => !cardIds.has(i.matchedTxnId as string));
      if (asRows.length) {
        setValues((prev) => {
          const current = Array.isArray(prev[tableKey]) ? ([...(prev[tableKey] as unknown[])] as Record<string, unknown>[]) : [];
          const nonEmpty = current.filter((row) =>
            row && typeof row === "object" ? Object.values(row).some((v) => String(v ?? "").trim() !== "") : false,
          );
          const added = asRows.map((item) => ({
            // 사용일·금액은 매칭된 법인카드 승인건 값(서버가 승인내역과 대조한다)
            [dateKey]: (item.matchedTxn?.approvedAt ?? "").slice(0, 10),
            category: "", // 자동 분류 없음 — 재무 원장에서 분류
            vendor: item.siteName,
            amount: String(item.matchedTxn?.amountTotal ?? item.amount),
            detail: "", // 지출 목적은 목록에서 고른다(2026-10-16) — 품목은 첨부 전표 PDF 로 확인
            _shopReceiptId: item.receiptId,
            _cardTxnId: item.matchedTxnId,
          }));
          return { ...prev, [tableKey]: [...nonEmpty, ...added] };
        });
      }
      setFileAttachments((prev) => {
        const known = new Set(prev.map((a) => a.key));
        const adds = [...asRows, ...attachOnly]
          .filter((i) => i.storageKey && !known.has(i.storageKey))
          .map((i) => ({ name: i.fileName ?? `쇼핑몰전표_${i.siteName}_${i.orderNo}.pdf`, key: i.storageKey as string, size: 0 }));
        return adds.length ? [...prev, ...adds] : prev;
      });
      if (attachOnly.length) {
        alert(`표에 이미 담긴 카드 승인건과 매칭된 전표 ${attachOnly.length}건은 행을 추가하지 않고 전표 PDF 만 첨부했습니다.`);
      }
    },
    [cardExpenseTarget, cardExistingIds],
  );

  // 시간 범위(time_range) → 신청시간 자동 계산. 범위가 실제로 바뀔 때만 채우므로
  // 휴게시간 제외 등으로 사용자가 신청시간을 수기 조정하면 그 값이 유지된다.
  // (문서 수정 진입 시의 최초 로드도 덮어쓰지 않는다 — 첫 실행은 기준값만 기록한다.)
  const otRangeKey = isOvertimeForm ? form?.fields.find((f) => f.type === "time_range")?.key : undefined;
  const otRangeValue = otRangeKey ? values[otRangeKey] : undefined;
  const otRangeSigRef = useRef<string | undefined>(undefined);
  /** 직전 휴가 종류 key — 종류가 바뀌었을 때만 기간·일수를 새 규정으로 재설정한다. */
  const prevLeaveTypeRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isOvertimeForm || !otRangeKey) return;
    // strict — [익일 야간] 체크 없이 종료가 시작보다 이르면 계산하지 않는다(2026-10-31: 18:00~12:00 → 18h 오계산).
    const minutes = timeRangeMinutes(otRangeValue, { strict: true });
    const sig = minutes == null ? "" : String(minutes);
    const first = otRangeSigRef.current === undefined;
    if (otRangeSigRef.current === sig) return;
    otRangeSigRef.current = sig;
    if (first) return;
    if (minutes == null) {
      // 잘못된 범위로 바뀌면 직전 자동값(예: 18h)이 남지 않게 신청시간을 비운다.
      if (timeRangeInvalid(otRangeValue)) setValues((prev) => (String(prev.apply_hours ?? "") === "" ? prev : { ...prev, apply_hours: "" }));
      return;
    }
    const hours = String(Math.round((minutes / 60) * 100) / 100);
    setValues((prev) => (String(prev.apply_hours ?? "") === hours ? prev : { ...prev, apply_hours: hours }));
  }, [isOvertimeForm, otRangeKey, otRangeValue]);

  // 반복 식사 외출 경고 — 초과근무 양식을 열 때 한 번 조회(본인 기록만, 상신은 막지 않는다).
  useEffect(() => {
    if (!isOvertimeForm) {
      setMealOutAlert(null);
      return;
    }
    let cancelled = false;
    fetch("/api/approval/overtime/meal-out-alert", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled) setMealOutAlert(d?.alert ?? null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOvertimeForm]);

  // 신청 시작일이 속한 주의 사용량 조회(시작일이 바뀔 때만).
  useEffect(() => {
    if (!isOvertimeForm || !otFrom || !/^\d{4}-\d{2}-\d{2}$/.test(otFrom)) {
      setOtUsage(null);
      return;
    }
    let cancelled = false;
    const q = docId ? `&excludeDocId=${encodeURIComponent(docId)}` : "";
    fetch(`/api/approval/overtime/week-usage?date=${otFrom}${q}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled) setOtUsage(d?.usage ?? null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOvertimeForm, otFrom, docId]);

  // 사용량 + 신청 시간 → 힌트 갱신 + 기사용/잔여시간 자동 채움(자동 산정 값으로 유지된다).
  useEffect(() => {
    if (!isOvertimeForm || !otUsage) {
      setOtHint(null);
      return;
    }
    const fmtH = (min: number) => {
      const h = Math.round((min / 60) * 10) / 10;
      return Number.isInteger(h) ? String(h) : h.toFixed(1);
    };
    // 기사용 = 같은 주의 기존 신청 합과 근태 실적 중 큰 값(신청이 아직 근태에 안 잡힌 미래 주 대응).
    const usedMin = Math.max(otUsage.requestedMinutes, otUsage.attendanceOvertimeMinutes);
    const applyMin = Number(values.apply_hours) > 0 ? Math.round(Number(values.apply_hours) * 60) : 0;
    const remainMin = Math.max(0, otUsage.limitMinutes - usedMin - applyMin);
    const autoUsed = fmtH(usedMin);
    const autoRemain = fmtH(remainMin);
    if (String(values.used_hours ?? "") !== autoUsed || String(values.remain_hours ?? "") !== autoRemain) {
      setValues((prev) => ({ ...prev, used_hours: autoUsed, remain_hours: autoRemain }));
    }
    // '이번 주'가 아니라 근무일이 속한 주(설정의 주 시작 요일 기준)라 기간을 그대로 보여 준다.
    const weekLabel = `${otUsage.weekStart.slice(5).replace("-", ".")}~${otUsage.weekEnd.slice(5).replace("-", ".")}`;
    if (applyMin === 0) {
      setOtHint(`해당 주(${weekLabel}) 기사용 ${fmtH(usedMin)}h · 한도 ${fmtH(otUsage.limitMinutes)}h`);
    } else if (usedMin + applyMin > otUsage.limitMinutes) {
      setOtHint(
        `⚠ 주 12시간 초과 — 기사용 ${fmtH(usedMin)}h + 신청 ${fmtH(applyMin)}h = ${fmtH(usedMin + applyMin)}h (한도 ${fmtH(otUsage.limitMinutes)}h). ` +
          `승인 후 실제 근태와 대조해 주 12시간을 넘는 인정분은 수당 대신 특별휴가(대체휴가)로 산정됩니다.`
      );
    } else {
      setOtHint(`해당 주(${weekLabel}) 기사용 ${fmtH(usedMin)}h + 신청 ${fmtH(applyMin)}h · 잔여 ${fmtH(remainMin)}h`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOvertimeForm, otUsage, values.apply_hours, values.used_hours, values.remain_hours]);

  useEffect(() => {
    if (!isLeaveForm) {
      setLeaveRemaining(null);
      setLeaveCatalog([]);
      return;
    }
    let cancelled = false;
    fetch(`/api/approval/leave?me=1&year=${new Date().getFullYear()}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d?.summary) setLeaveRemaining(d.summary);
        if (!cancelled && Array.isArray(d?.special)) setSpecialBalances(d.special);
      })
      .catch(() => {});
    fetch("/api/approval/leave-types", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d?.types) setLeaveCatalog(d.types);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isLeaveForm]);

  // 연차수당(FRM-P5) — 잔여 연차일수 × 1일 통상임금 = 지급 대상액 자동 계산.
  // 직전 자동값과 같을 때만 덮어써 수기 조정을 보존한다(초과근무 신청시간 패턴).
  const leavePayAutoRef = useRef<string | null>(null);
  useEffect(() => {
    if (form?.formId !== "frm-annual-leave-pay") return;
    const days = Number(String(values.remaining_days ?? "").replace(/[^\d.]/g, ""));
    const wage = Number(String(values.daily_wage ?? "").replace(/[^\d]/g, ""));
    if (!days || !wage) return;
    const auto = String(Math.round(days * wage));
    const cur = String(values.total_amount ?? "").replace(/[^\d]/g, "");
    if (cur && cur !== leavePayAutoRef.current && leavePayAutoRef.current != null) return; // 수기 조정 보존
    if (cur === auto) {
      leavePayAutoRef.current = auto;
      return;
    }
    leavePayAutoRef.current = auto;
    setValues((prev) => ({ ...prev, total_amount: auto }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form?.formId, values.remaining_days, values.daily_wage]);

  // 연차수당 — 대상자·퇴사일을 고르면 연차 대장의 잔여일수와 근로계약의 1일 통상임금을 채운다(2026-10-21, 결재 연계 L1).
  // 급여 조회 권한이 없으면 응답이 403 이라 아무것도 채우지 않는다(수기 입력 유지). 직전 자동값과 같을 때만 덮어쓴다.
  const leavePayPrefillRef = useRef<{ remaining_days?: string; daily_wage?: string; calc_note?: string }>({});
  const leavePayTargetId = (() => {
    const v = values.target_person as { employeeId?: string } | { employeeId?: string }[] | undefined;
    const o = Array.isArray(v) ? v[0] : v;
    return o && typeof o === "object" ? String(o.employeeId ?? "") : "";
  })();
  const leavePayDate = String(values.resign_date ?? "").slice(0, 10);
  useEffect(() => {
    if (form?.formId !== "frm-annual-leave-pay" || !leavePayTargetId) return;
    let cancelled = false;
    fetch(`/api/approval/annual-leave-pay?employeeId=${encodeURIComponent(leavePayTargetId)}&date=${encodeURIComponent(leavePayDate)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled || !d) return;
        const next: { remaining_days?: string; daily_wage?: string; calc_note?: string } = {};
        if (d.remainingDays != null) next.remaining_days = String(d.remainingDays);
        if (d.dailyWage != null) next.daily_wage = String(d.dailyWage);
        const basis = [d.basis?.leave, d.basis?.wage].filter(Boolean).join(" / ");
        if (basis) next.calc_note = `자동 산정 근거: ${basis}`;
        setValues((prev) => {
          const out = { ...prev };
          for (const [k, v] of Object.entries(next) as [keyof typeof next, string][]) {
            const cur = String(prev[k] ?? "").trim();
            // 비어 있거나 직전 자동값 그대로일 때만 채운다(수기 조정 보존)
            if (!cur || cur === leavePayPrefillRef.current[k]) out[k] = v;
          }
          return out;
        });
        leavePayPrefillRef.current = next;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [form?.formId, leavePayTargetId, leavePayDate]);

  // 결근사유서 — 내 열린 제출 요청 조회(202). 새 문서이고 기간이 비어 있으면 첫 요청 기간을 채운다.
  useEffect(() => {
    if (!isAbsenceForm) {
      setAbsenceRequests([]);
      return;
    }
    let cancelled = false;
    fetch("/api/approval/absence-requests?mine=1", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled || !Array.isArray(d?.requests)) return;
        setAbsenceRequests(d.requests);
        const first = d.requests[0];
        if (first && !editDocId) {
          setValues((prev) => {
            const cur = (prev.absence_period ?? {}) as { from?: string; to?: string };
            if (String(cur.from ?? "").trim()) return prev;
            return { ...prev, absence_period: { from: first.dateFrom, to: first.dateTo } };
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAbsenceForm, editDocId]);

  // 휴무일(법정공휴일·사내 지정 휴무일) — 가변 휴가의 사용일수에서 주말과 함께 뺀다(2026-10-30 피드백).
  // 기간의 연도별로 /api/home/holidays 를 읽는다. 실패하면 주말만 뺀다.
  const leavePeriodYears = (() => {
    const p = (values.leave_period ?? {}) as { from?: string; to?: string };
    return [...new Set([p.from, p.to].filter((d): d is string => !!d && /^\d{4}-/.test(d)).map((d) => d.slice(0, 4)))].sort().join(",");
  })();
  const [leaveOffDays, setLeaveOffDays] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!isLeaveForm || !leavePeriodYears) return;
    let cancelled = false;
    Promise.all(
      leavePeriodYears.split(",").map((y) =>
        fetch(`/api/home/holidays?year=${y}`, { cache: "no-store" })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
      ),
    ).then((rs) => {
      if (cancelled) return;
      const set = new Set<string>();
      for (const r of rs) for (const h of (r?.holidays ?? []) as { date: string }[]) set.add(h.date);
      setLeaveOffDays(set);
    });
    return () => {
      cancelled = true;
    };
  }, [isLeaveForm, leavePeriodYears]);

  // 휴가 기간 ↔ 사용일수 ↔ 부여일수 연동(§LM-P2).
  // 가변 휴가의 사용일수는 근무일 기준 — 주말·휴무일을 뺀다(2026-10-30). 고정 부여일수는 규정대로 달력일.
  // 부여일수 고정(경조·조의 등): 시작일 입력 → 종료일 자동(days-1 가산)·사용일수=days.
  // 반차: 하루 안에서 쓰므로 종료일=시작일, 사용일수 0.5(서버 차감과 일치).
  // 가변(연차·공가(예비군)·병가): 시작+종료 입력 → 사용일수 자동 카운팅(연차 잔여만 안내).
  // ⚠ 휴가 종류를 바꾸면 이전 종류 기준으로 남아 있던 기간·일수를 새 규정으로 다시 맞춘다
  //   (2026-08-10 사용자 리포트 — 5일 경조에서 연차로 바꿔도 5일 범위가 그대로 남았다).
  useEffect(() => {
    if (!isLeaveForm || leaveCatalog.length === 0) {
      setLeaveHint(null);
      return;
    }
    const item = findInCatalog(leaveCatalog, values.leave_type);
    if (!item) {
      prevLeaveTypeRef.current = null;
      setLeaveHint(null);
      return;
    }
    // 첫 평가(문서 로드·임시저장 이어쓰기)는 변경으로 보지 않는다 — 저장된 값을 지우면 안 된다.
    const typeChanged = prevLeaveTypeRef.current !== null && prevLeaveTypeRef.current !== item.key;
    prevLeaveTypeRef.current = item.key;

    const period = (values.leave_period ?? {}) as { from?: string; to?: string };
    const from = period.from;
    if (!from || !/^\d{4}-\d{2}-\d{2}$/.test(from)) {
      const sk = specialKindOf(item.key);
      setLeaveHint(
        item.days != null
          ? `${item.label} — 부여 ${item.days}일 (시작일을 입력하면 종료일이 자동 설정됩니다)`
          : sk
            ? `${item.label} — 잔여 ${specialRemainingDays(specialBalances, sk)}일 (시작·종료일을 입력하면 사용일수가 계산됩니다)`
            : null
      );
      return;
    }
    if (item.deduct === "half") {
      // 반차: 종료일=시작일 고정, 사용일수 0.5
      if (period.to !== from || String(values.use_days ?? "") !== "0.5") {
        setValues((prev) => ({ ...prev, leave_period: { from, to: from }, use_days: "0.5" }));
      }
      setLeaveHint(`${item.label} — 0.5일 차감(하루 안에서 사용)`);
    } else if (item.days != null) {
      // 고정 부여일수: 종료일·사용일수 자동(상한 강제). 1일 미만(검진(임신기) 0.5일)은 하루 안에서 사용.
      const to = addDays(from, fixedLeaveSpanDays(item.days) - 1);
      const changed = to !== period.to || String(values.use_days ?? "") !== String(item.days);
      if (changed) setValues((prev) => ({ ...prev, leave_period: { from, to }, use_days: String(item.days) }));
      setLeaveHint(
        item.days < 1
          ? `${item.label} — 부여 ${item.days}일(하루 안에서 사용 · 오전/오후는 사유에 적어 주세요)`
          : `${item.label} — 부여 ${item.days}일 · 종료일 자동 설정(${to})`
      );
    } else if (typeChanged) {
      // 고정·반차 → 가변 전환: 이전 종료일이 남지 않게 하루로 초기화하고 사용자가 다시 지정한다.
      setValues((prev) => ({ ...prev, leave_period: { from, to: from }, use_days: "1" }));
      setLeaveHint(`${item.label} — 종료일을 지정하면 사용일수가 계산됩니다`);
    } else {
      // 가변: 종료일이 있으면 사용일수 카운팅(근무일 — 주말·휴무일 제외)
      if (period.to && /^\d{4}-\d{2}-\d{2}$/.test(period.to)) {
        if (period.to < from) {
          setLeaveHint("종료일이 시작일보다 빠릅니다.");
          return;
        }
        const span = Math.round((Date.parse(period.to) - Date.parse(from)) / 86400000) + 1; // 달력일
        const cnt = countWorkdays(from, period.to, leaveOffDays);
        if (cnt <= 0) {
          setLeaveHint("기간이 모두 주말·휴일입니다. 날짜를 확인하세요.");
          return;
        }
        if (String(values.use_days ?? "") !== String(cnt)) setValues((prev) => ({ ...prev, use_days: String(cnt) }));
        const specialKind = specialKindOf(item.key);
        const specialLeft = specialKind ? specialRemainingDays(specialBalances, specialKind) : 0;
        const over = specialKind
          ? cnt > specialLeft
            ? ` · ⚠ 잔여 ${item.label}(${specialLeft}일) 초과`
            : ` · ${item.label} 잔여 ${specialLeft}일에서 차감`
          : item.deduct && leaveRemaining && cnt > leaveRemaining.remaining
            ? ` · ⚠ 잔여 연차(${leaveRemaining.remaining}일) 초과`
            : "";
        const skipped = span - cnt;
        setLeaveHint(`사용 ${cnt}일${skipped > 0 ? ` (주말·휴일 ${skipped}일 제외)` : ""}${over}`);
      } else {
        setLeaveHint(`${item.label} — 시작·종료일을 입력하면 사용일수가 계산됩니다`);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLeaveForm, leaveCatalog, values.leave_type, values.leave_period, leaveRemaining, leaveOffDays, specialBalances]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (editDocId) {
          const res = await fetch(`/api/approval/docs/${encodeURIComponent(editDocId)}`, { cache: "no-store" });
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error ?? "문서를 불러오지 못했습니다.");
          if (cancelled) return;
          const d = data.doc;
          setEditMeta(toEditDocMeta(d));
          setForm({ formId: d.formId, name: d.formName, fields: d.fields, refFormId: d.formRefFormId ?? null });
          setTitle(d.title ?? "");
          setUrgent(!!d.urgent);
          setValues(d.fieldValues ?? {});
          setFileAttachments(Array.isArray(d.fieldValues?.file_attachments) ? d.fieldValues.file_attachments : []);
          if (d.refDoc) setRefDoc(d.refDoc as RefDocInfo);
          setLine(
            // 대결로 처리자가 바뀐 단계는 원결재자로 복원(재기안 결재선은 원래 지정한 사람 기준).
            (d.steps ?? []).map(
              (s: {
                stepType: string;
                assigneeUserId: string;
                assigneeName: string | null;
                assigneePosition: string | null;
                delegatedFrom?: string | null;
                delegatedFromName?: string | null;
                delegatedFromPosition?: string | null;
              }) => ({
                stepType: s.stepType === "agree" ? "agree" : "approve",
                assigneeUserId: s.delegatedFrom || s.assigneeUserId,
                assigneeName: (s.delegatedFrom ? s.delegatedFromName : s.assigneeName) ?? "",
                assigneePosition: s.delegatedFrom ? s.delegatedFromPosition ?? null : s.assigneePosition,
              })
            )
          );
          setWatchers(
            (d.watchers ?? []).map((w: { userId: string; name: string | null; kind: string }) => ({
              userId: w.userId,
              name: w.name ?? "",
              kind: w.kind === "view" ? "view" : "ref",
            }))
          );
        } else {
          if (!formId) throw new Error("양식이 지정되지 않았습니다. 전자결재 홈에서 '새 기안'으로 진입하세요.");
          const res = await fetch(`/api/approval/forms/${encodeURIComponent(formId)}`, { cache: "no-store" });
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error ?? "양식을 불러오지 못했습니다.");
          if (cancelled) return;
          setForm({ formId: data.form.formId, name: data.form.name, fields: data.form.fields, refFormId: data.form.refFormId ?? null });
          setTitle(data.form.name);
          // 날짜 프리필(?date=YYYY-MM-DD) — 일정 캘린더 날짜 셀에서 진입할 때. 모바일 draft 와 같은 규칙:
          // 첫 date/period 필드에 넣는다(period 는 from=to).
          if (prefillDate && /^\d{4}-\d{2}-\d{2}$/.test(prefillDate)) {
            const fields = (data.form.fields ?? []) as { key: string; type: string }[];
            const d = fields.find((f) => f.type === "date" || f.type === "period");
            if (d) setValues((prev) => ({ ...prev, [d.key]: d.type === "period" ? { from: prefillDate, to: prefillDate } : prefillDate }));
          }
          if (prefillRaw) {
            try {
              const parsed = JSON.parse(prefillRaw) as Record<string, unknown>;
              const keys = new Set(((data.form.fields ?? []) as { key: string }[]).map((f) => f.key));
              const picked = Object.fromEntries(Object.entries(parsed).filter(([k]) => keys.has(k)));
              if (Object.keys(picked).length) setValues((prev) => ({ ...prev, ...picked }));
            } catch {
              // 잘못된 prefill 은 무시 — 빈 양식으로 진행
            }
          }
        }
      } catch (err) {
        if (!cancelled) setError((err as Error).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [formId, editDocId, prefillDate, prefillRaw]);

  // 선행 문서 후보 + 선행 양식 스키마(자동 완성 라벨 매칭용) 로드
  useEffect(() => {
    const refFormId = form?.refFormId;
    if (!refFormId) {
      setRefCandidates([]);
      setRefFormFields([]);
      return;
    }
    let cancelled = false;
    fetch(`/api/approval/docs?box=ref-candidates&formId=${encodeURIComponent(refFormId)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && Array.isArray(d?.docs)) setRefCandidates(d.docs);
      })
      .catch(() => {});
    fetch(`/api/approval/forms/${encodeURIComponent(refFormId)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && Array.isArray(d?.form?.fields)) setRefFormFields(d.form.fields);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [form?.refFormId]);

  // 선행 문서 불일치 검사 — 선택 시점 + 이후 입력 시점 모두 재계산되는 상시 배너
  // (업체명·방문일시·계약명 + 양식별 규칙: 출장 용역분류 / 교육명·기관 느슨 매칭 / 구매품의 합계 초과, 2026-09-15)
  const refMismatches = useMemo(() => {
    if (!form || !refDoc) return [];
    return compareWithRefDoc(form.fields, values, refDoc.fieldValues, form.formId);
  }, [form, refDoc, values]);

  // 숙박출장수당 미리보기(224) — 출장보고서에 연결한 출장신청서가 '숙박 출장'이면 본인 직급 단가로 산정 내역을 보여 준다.
  const [lodgingPreview, setLodgingPreview] = useState<LodgingPreview | null>(null);
  const lodgingRef = form?.formId === "frm-biz-trip-report" && refDoc && String(refDoc.fieldValues.trip_class ?? "") === "숙박 출장"
    ? ((refDoc.fieldValues.trip_period ?? null) as { from?: string; to?: string } | null)
    : null;
  const lodgingFrom = lodgingRef?.from ?? "";
  const lodgingTo = lodgingRef?.to ?? lodgingFrom;
  useEffect(() => {
    if (!lodgingFrom) {
      setLodgingPreview(null);
      return;
    }
    let cancelled = false;
    fetch(`/api/payroll/trip-allowance/preview?from=${encodeURIComponent(lodgingFrom)}&to=${encodeURIComponent(lodgingTo)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled) setLodgingPreview((d?.preview as LodgingPreview | null) ?? null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [lodgingFrom, lodgingTo]);

  const pickRefDoc = (c: RefDocInfo) => {
    setRefDoc(c);
    setRefModal(false);
    if (!form) return;
    // 자동 완성 — 선행 문서와 겹치는 요소(같은 key·같은 라벨·업체/계약)를 선행 값으로 채운다.
    // 이미 입력된 필드는 덮지 않는다(다르면 아래 불일치 경고가 알림).
    const { next, filledLabels } = autofillFromRefDoc(form.fields, values, c.fieldValues, refFormFields);
    if (filledLabels.length) setValues(next);
    // 선택 시점 즉시 경고 — 자동 완성 후에도 남는 불일치(기존 입력 값)를 바로 알린다.
    const miss = compareWithRefDoc(form.fields, next, c.fieldValues, form.formId);
    const parts: string[] = [];
    if (filledLabels.length) parts.push(`선행 문서에서 자동 입력된 항목: ${filledLabels.join(", ")}`);
    if (miss.length) {
      parts.push(
        `입력 값이 선행 문서와 일치하지 않습니다:\n${miss
          .map((m) => `· ${m.label} — 선행: ${m.refText} / 현재: ${m.curText}`)
          .join("\n")}\n연결은 유지됩니다. 값을 확인하세요.`
      );
    }
    if (parts.length) alert(parts.join("\n\n"));
  };

  // 결재선 프리셋 목록 로드
  useEffect(() => {
    let cancelled = false;
    fetch("/api/approval/line-presets", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && Array.isArray(d?.presets)) setPresets(d.presets);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const openOrgModal = (target: OrgTarget) => setOrgModal(target);

  const applyPreset = (p: LinePreset) => {
    setLine(
      p.steps.map((s) => ({
        stepType: s.stepType === "agree" ? "agree" : "approve",
        assigneeUserId: s.assigneeUserId,
        assigneeName: s.assigneeName ?? "",
        assigneePosition: s.assigneePosition,
      }))
    );
    setWatchers(p.watchers.map((w) => ({ userId: w.userId, name: w.name ?? "", kind: w.kind === "view" ? "view" : "ref" })));
  };

  // 참조/열람 프리셋(결재선 없이 참조·열람자만) — 불러오면 현재 참조·열람에 더한다(결재선은 그대로).
  const applyWatcherPreset = (p: LinePreset) => {
    setWatchers((prev) => [
      ...prev,
      ...p.watchers
        .filter((w) => !prev.some((x) => x.userId === w.userId))
        .map((w) => ({ userId: w.userId, name: w.name ?? "", kind: w.kind === "view" ? ("view" as const) : ("ref" as const) })),
    ]);
  };

  /** mode=line: 결재선+참조/열람 묶음, mode=watchers: 참조/열람자만(2026-10-30 피드백). */
  const saveAsPreset = async (mode: "line" | "watchers" = "line") => {
    if (mode === "line" && line.length === 0) {
      alert("저장할 결재선이 없습니다.");
      return;
    }
    if (mode === "watchers" && watchers.length === 0) {
      alert("저장할 참조/열람자가 없습니다.");
      return;
    }
    const name = window.prompt(mode === "line" ? "결재선 프리셋 이름을 입력하세요." : "참조/열람 프리셋 이름을 입력하세요.", "");
    if (name == null) return;
    try {
      const res = await fetch("/api/approval/line-presets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          steps:
            mode === "line"
              ? line.map((s) => ({ stepType: s.stepType, assigneeUserId: s.assigneeUserId, assigneeName: s.assigneeName, assigneePosition: s.assigneePosition }))
              : [],
          watchers: watchers.map((w) => ({ userId: w.userId, name: w.name, kind: w.kind })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "프리셋 저장 실패");
      const listRes = await fetch("/api/approval/line-presets", { cache: "no-store" });
      if (listRes.ok) setPresets((await listRes.json()).presets ?? []);
    } catch (err) {
      alert((err as Error).message);
    }
  };

  const deletePreset = async (presetId: string) => {
    try {
      await fetch(`/api/approval/line-presets?presetId=${encodeURIComponent(presetId)}`, { method: "DELETE" });
      setPresets((prev) => prev.filter((p) => p.presetId !== presetId));
    } catch {
      // 무시
    }
  };

  // 저장/상신 공용 POST — action 별 body 구성. 저장은 docId 반환.
  // docIdOverride: save 직후 같은 턴에서 submit 할 때 — setDocId 는 비동기라 클로저의
  // docId 가 stale 이어서 새 문서가 하나 더 생기는 버그 방지(공문 보드 실사고와 동일 패턴).
  const persist = useCallback(
    async (action: "save" | "submit", docIdOverride?: string): Promise<{ docId: string; docNo?: string | null }> => {
      if (!form) throw new Error("양식이 없습니다.");
      const res = await fetch("/api/approval/docs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          docId: docIdOverride ?? docId,
          formId: form.formId,
          title,
          urgent,
          // 12h 초과 동의(전자서명)는 모달에서 ref 로 받으므로 여기서 병합한다(상신 시 서버가 유효성 강제).
          // 첨부는 양식 필드가 아니라 문서 공통 항목이라 field_values 에 같은 키로 싣는다(공문과 동일 규약).
          fieldValues: {
            ...values,
            ...(otConsentRef.current ? { _overtime_consent: otConsentRef.current } : {}),
            ...(fileAttachments.length ? { file_attachments: fileAttachments } : {}),
          },
          line,
          watchers: watchers.map((w) => ({ userId: w.userId, kind: w.kind })),
          refDocId: refDoc?.docId ?? null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "저장 실패");
      setDocId(data.docId);
      return { docId: data.docId, docNo: data.docNo };
    },
    [form, docId, title, urgent, values, fileAttachments, line, watchers, refDoc]
  );

  // 자동 저장(5분, 변화 있을 때만 — 2026-11-23 사용자 요청, 공문·견적서와 같은 방식).
  // 저장 대상 = 제목·긴급·양식 값·첨부·결재선·참조자·선행 문서. 아무것도 적지 않은 새 문서는 저장하지 않는다.
  const getSnapshot = useCallback(
    () => JSON.stringify({ title, urgent, values, fileAttachments, line, watchers, ref: refDoc?.docId ?? null }),
    [title, urgent, values, fileAttachments, line, watchers, refDoc]
  );
  // 새 문서는 제목(양식 이름)·기본값이 자동으로 채워지므로 "값이 있다"로는 판단할 수 없다 —
  // 사용자가 화면을 한 번이라도 만진 뒤에만 저장해, 양식을 열어만 둔 문서가 작성중 함에 쌓이지 않게 한다.
  const touchedRef = useRef(false);
  const markTouched = useCallback(() => {
    touchedRef.current = true;
  }, []);
  const hasContent = useCallback(() => docId != null || touchedRef.current, [docId]);
  const autosaveSave = useCallback(() => persist("save"), [persist]);
  const { lastSavedAt, lastError, markSaved } = useAutosave({
    ready: !loading && !error && form != null && busy == null && !aiBusy,
    hasContent,
    getSnapshot,
    save: autosaveSave,
  });

  /** 첨부 업로드 — DnD/파일 선택 공용. 결재자가 뷰어에서 열 수 있는 형식만 받는다. */
  const uploadFiles = useCallback(async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (!list.length) return;
    const rejected = list.filter((f) => !isAllowedAttachment(f.name));
    if (rejected.length) {
      alert(`첨부할 수 없는 형식입니다 — ${rejected.map((f) => f.name).join(", ")}\n허용 형식: ${ATTACHMENT_ALLOWED_TEXT}`);
      return;
    }
    setUploading(true);
    try {
      const fd = new FormData();
      for (const f of list) fd.append("files", f);
      const res = await fetch("/api/approval/attachments", { method: "POST", body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error((data as { error?: string })?.error ?? "첨부 업로드 실패");
      setFileAttachments((prev) => [...prev, ...((data as { items?: DocAttachment[] }).items ?? [])]);
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setUploading(false);
    }
  }, []);

  // 지출 표의 분류 열은 자동 분류 전용(2026-08-26 사용자 확정) — 기안자가 계정과 다른 분류를
  // 고르는 것을 막는다. 자동 분류 실패(빈 값) 건은 재무의 카드 원장에서 수동 분류한다.
  // G-8(2026-10-20): 지출 행은 불러오기로만 만든다 — 행 추가·빈 행 없음, 사용일·상호·금액은 증빙 값 그대로(잠금).
  const renderFields = useMemo(() => {
    if (!form) return [] as ApprovalFieldDef[];
    if (!cardExpenseTarget) return form.fields;
    const sourceForm = EXPENSE_SOURCE_FORMS[form.formId];
    const locked = new Set(sourceForm ? lockedExpenseColumns(sourceForm) : []);
    return form.fields.map((f) =>
      f.type === "table" && f.key === cardExpenseTarget.tableKey && f.tableColumns
        ? {
            ...f,
            importOnly: sourceForm
              ? {
                  emptyText: "위의 불러오기 버튼으로 지출 내역을 담으세요. 직접 입력할 수 없습니다.",
                  rowIssue: (row: Record<string, unknown>) => expenseRowSourceIssue(form.formId, row),
                }
              : undefined,
            tableColumns: f.tableColumns.map((c) =>
              c.key === "category" || (c.type === "related" && form.formId === "frm-biz-trip-report")
                ? { ...c, readonly: true }
                : locked.has(c.key)
                  ? { ...c, locked: true }
                  : c
            ),
          }
        : f
    );
  }, [form, cardExpenseTarget]);

  const validateForSubmit = useCallback((): boolean => {
    if (!form) return false;
    // 지출 목적 필수(2026-08-26 사용자 확정) — 내용이 있는 지출 행마다 지출 목적을 요구한다.
    if (cardExpenseTarget) {
      const rows = Array.isArray(values[cardExpenseTarget.tableKey])
        ? (values[cardExpenseTarget.tableKey] as Record<string, unknown>[])
        : [];
      const active = rows.filter(
        (r) =>
          r &&
          typeof r === "object" &&
          Object.entries(r).some(([k, v]) => !k.startsWith("_") && String(v ?? "").trim() !== "")
      );
      // 불러오기로 만들지 않은 행(직접 입력·매칭 안 된 전표 등, G-8) — 서버도 거부한다.
      const badSource = active.filter((r) => expenseRowSourceIssue(form.formId, r));
      if (badSource.length) {
        alert(`불러오기로 담지 않은 지출 행이 ${badSource.length}건 있습니다.\n표에 빨간 글씨로 표시된 행을 삭제하고 불러오기 버튼으로 다시 담으세요.`);
        return false;
      }
      const noDetail = active.filter((r) => !String(r.detail ?? "").trim());
      if (noDetail.length) {
        alert(`지출 내역의 '지출 목적'이 비어 있는 행이 ${noDetail.length}건 있습니다.\n모든 지출 건에 지출 목적을 선택해야 상신할 수 있습니다.`);
        return false;
      }
      // 목록 밖 지출 목적(자유 기입 시절 임시저장 값) — 목록에서 다시 고르게 한다(2026-10-16).
      const offList = purposeOptions.length ? active.filter((r) => !purposeOptions.includes(String(r.detail ?? "").trim())) : [];
      if (offList.length) {
        alert(`지출 목적이 목록에 없는 값인 행이 ${offList.length}건 있습니다.\n지출 목적을 목록에서 다시 선택해 주세요.`);
        return false;
      }
      // 연관 용역/사업장 — 출장 경비·초과근무 식대·인쇄/제본비는 필수.
      const noRelated = active.filter((r) => purposeNeedsRelated(r.detail) && !String(r.related ?? "").trim());
      if (noRelated.length) {
        alert(
          `연관 용역/사업장이 비어 있는 행이 ${noRelated.length}건 있습니다.\n` +
            "출장 경비·초과근무 식대·인쇄/제본비는 어느 용역(사업장)에 쓴 비용인지 선택해야 상신할 수 있습니다."
        );
        return false;
      }
    }
    // 초과근무 — 자정을 넘기는 시간은 [익일 야간] 체크가 있어야 한다(서버도 상신을 거부한다).
    const rangeInvalid = form.fields.find((f) => f.type === "time_range" && timeRangeInvalid(values[f.key]));
    if (rangeInvalid) {
      alert(
        `${rangeInvalid.label}: 종료 시각이 시작 시각보다 빠르거나 같습니다.
` +
          "자정을 넘겨 다음 날까지 이어지는 근무라면 근무일 옆 [익일 야간]을 체크하세요."
      );
      return false;
    }
    const missing = form.fields
      .filter((f) => f.required && f.type !== "static")
      // 법인차량을 고르지 않은 출장은 이용차량·이용시간을 묻지 않는다.
      .filter((f) => !isUnusedVehicleField(f, form.fields, values))
      // 조건부 표시(showWhen)로 숨은 칸은 묻지 않는다(단축근무신청의 사유별 칸 등).
      .filter((f) => isFieldVisible(f, form.fields, values))
      .filter((f) => {
        const v = values[f.key];
        if (v == null) return true;
        // 시간 범위는 한쪽만 있으면 소요 시간을 알 수 없어 미입력으로 본다.
        if (f.type === "time_range") {
          const r = parseTimeRange(v);
          return !r.start || !r.end;
        }
        if (typeof v === "string") return !v.trim();
        if (Array.isArray(v)) return v.length === 0;
        if (typeof v === "object") return Object.values(v as Record<string, unknown>).every((x) => !String(x ?? "").trim());
        return false;
      });
    if (missing.length) {
      alert(`필수 항목을 입력하세요: ${missing.map((f) => f.label).join(", ")}`);
      return false;
    }
    if (fixedLine.pending) {
      alert("결재선을 다시 확인하는 중입니다. 잠시 뒤 다시 상신하세요.");
      return false;
    }
    const fixedBlock = fixedLineBlockMessage(fixedLine.result);
    if (fixedBlock) {
      alert(fixedBlock);
      return false;
    }
    if (line.length === 0) {
      alert("결재선에 결재자를 1명 이상 추가하세요.");
      return false;
    }
    return true;
  }, [form, values, line, fixedLine.result, fixedLine.pending]);

  const send = useCallback(
    async (action: "save" | "submit") => {
      if (!form) return;
      if (action === "submit" && !validateForSubmit()) return;
      // 초과근무 신청 — 주 12h 초과면 특별휴가 전환 동의(전자서명) 없이는 상신을 열지 않는다(서버도 강제).
      if (action === "submit" && isOvertimeForm && otUsage) {
        const usedMin = Math.max(otUsage.requestedMinutes, otUsage.attendanceOvertimeMinutes);
        const applyMin = Number(values.apply_hours) > 0 ? Math.round(Number(values.apply_hours) * 60) : 0;
        const over = usedMin + applyMin > otUsage.limitMinutes;
        // 이 주에 대한 유효한 동의가 이미 있는가(모달에서 받은 것 or 편집 재진입 시 문서에 남은 것).
        const saved = (values._overtime_consent ?? null) as OvertimeConsent | null;
        const hasConsent =
          otConsentRef.current?.weekStart === otUsage.weekStart ||
          (saved && typeof saved === "object" && saved.weekStart === otUsage.weekStart);
        if (over && !hasConsent) {
          setConsentModal(true);
          return;
        }
      }
      // 선행 문서 미연결 안내(비차단) — 연관 가능한 선행 문서가 있는데 연결하지 않은 채 상신하는 경우
      if (action === "submit" && form.refFormId && !refDoc && refCandidates.length > 0) {
        const label = refCandidates[0].formName;
        if (
          !window.confirm(
            `연관 가능한 선행 문서(${label}) ${refCandidates.length}건이 있습니다.\n연결하지 않고 상신하시겠습니까?\n(취소를 누르면 상단 '선행 문서 선택'으로 연결할 수 있습니다)`
          )
        ) {
          return;
        }
      }
      // 불일치 경고(비차단) — 연결된 선행 문서와 입력 값이 다르면 상신 전 마지막으로 확인
      if (action === "submit" && refDoc && refMismatches.length > 0) {
        if (
          !window.confirm(
            `연결된 선행 문서와 입력 값이 일치하지 않습니다:\n${refMismatches
              .map((m) => `· ${m.label} — 선행: ${m.refText} / 현재: ${m.curText}`)
              .join("\n")}\n그래도 상신하시겠습니까?`
          )
        ) {
          return;
        }
      }
      setBusy(action);
      try {
        const saved = await persist("save");
        markSaved();
        if (action === "save") {
          alert("임시저장되었습니다.");
          return;
        }
        // 상신 전 규칙 사전검토(항상 자동)
        const preRes = await fetch(`/api/approval/docs/${encodeURIComponent(saved.docId)}/precheck`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ llm: false }),
        });
        const pre = (await preRes.json().catch(() => ({}))) as PrecheckResult;
        const findings = Array.isArray(pre.findings) ? pre.findings : [];
        setPrecheck({ findings, similar: [], llmAvailable: null });
        const blocks = findings.filter((f) => f.level === "block");
        if (blocks.length) {
          alert(`상신할 수 없습니다:\n${blocks.map((b) => `· ${b.message}`).join("\n")}`);
          return;
        }
        const warns = findings.filter((f) => f.level === "warn");
        if (warns.length && !window.confirm(`아래 경고가 있습니다. 그래도 상신하시겠습니까?\n${warns.map((w) => `· ${w.message}`).join("\n")}`)) {
          return;
        }
        const done = await persist("submit", saved.docId);
        alert(`상신되었습니다. 문서번호: ${done.docNo}`);
        router.push("/approval");
      } catch (err) {
        alert((err as Error).message);
      } finally {
        setBusy(null);
      }
    },
    [form, validateForSubmit, persist, markSaved, router, refDoc, refCandidates, refMismatches, isOvertimeForm, otUsage, values]
  );

  // AI 검토(수동, 비용 통제) — 저장 후 LLM 사전검토+유사 문서.
  const aiReview = useCallback(async () => {
    if (!form) return;
    setAiBusy(true);
    try {
      const saved = await persist("save");
      const res = await fetch(`/api/approval/docs/${encodeURIComponent(saved.docId)}/precheck`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ llm: true }),
      });
      const data = (await res.json().catch(() => ({}))) as PrecheckResult;
      if (!res.ok) throw new Error((data as { error?: string })?.error ?? "AI 검토 실패");
      setPrecheck({
        findings: Array.isArray(data.findings) ? data.findings : [],
        similar: Array.isArray(data.similar) ? data.similar : [],
        llmAvailable: data.llmAvailable ?? null,
        llmError: data.llmError ?? null,
      });
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setAiBusy(false);
    }
  }, [form, persist]);

  return (
    <div
      className="cdash cd-fields-white flex h-full min-h-0 flex-col gap-5 p-4 md:p-5 rounded-lg"
      data-theme={theme}
      onInputCapture={markTouched}
      onClickCapture={markTouched}
      onDropCapture={markTouched}
    >
      <CdPageHeader
        icon={<ClipboardCheck className="w-5 h-5" />}
        eyebrow="Approval · Draft"
        title={form ? `기안 작성 — ${form.name}` : "기안 작성"}
        help="양식 항목을 입력하고 결재선에 합의·승인 결재자를 추가하세요. 상신하면 결재선 위에서 아래 순서로 한 명씩 결재가 진행됩니다. 참조·열람자는 결재하지 않고, 상신한 뒤부터 진행 중에도 문서를 볼 수 있습니다. 작성 내용은 바뀐 것이 있으면 5분마다 자동 저장되고, 위쪽 [저장]이나 결재선 아래 [임시저장]으로 바로 저장할 수 있습니다."
        actions={
          <div className="flex items-center gap-2">
            {/* 중간 저장(2026-11-23) — 공문 작성과 같은 자리. 결재선 카드 하단의 임시저장과 같은 동작 */}
            {form && !loading && !error && (
              <>
                <AutosaveStatus lastSavedAt={lastSavedAt} lastError={lastError} />
                <button
                  type="button"
                  className="cd-btn rounded-lg border cd-border-c px-3 py-2 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                  disabled={busy != null}
                  onClick={() => send("save")}
                  title="작성 중인 문서와 첨부파일을 임시저장합니다(상신 전, 나중에 이어서 작성). 5분마다 자동 저장됩니다"
                >
                  <Save className="w-3.5 h-3.5" /> {busy === "save" ? "저장 중..." : "저장"}
                </button>
              </>
            )}
            <DeleteDraftButton docId={docId} meta={editMeta} />
            <Link href="/approval" className="cd-btn rounded-lg border cd-border-c px-3 py-2 text-xs flex items-center gap-1.5">
              <ArrowLeft className="w-3.5 h-3.5" /> 전자결재 홈
            </Link>
          </div>
        }
      />

      {loading ? (
        <p className="text-sm cd-text-faint">불러오는 중입니다.</p>
      ) : error ? (
        <p className="text-sm text-[color:var(--cd-error)]">{error}</p>
      ) : form ? (
        <>
        <div className="max-w-[1152px]">
          <RejectedBanner meta={editMeta} />
        </div>
        <div className="flex flex-col xl:flex-row gap-4 items-start">
          {/* 본문 카드 폭 상한 — 제한이 없으면 넓은 화면에서 양식 좌우로 빈 여백만 커진다.
              공문 작성 카드(1032px)보다 120px 넓다: 기안 양식은 본문 편집기가 128px 레이블 칸 옆에 놓여
              편집 도구 막대가 두 줄로 접혔다(2026-10-31 사용자 지적) — 편집기 폭을 공문 본문과 같은 수준으로 맞춘다. */}
          <div className="cd-card rounded-lg p-5 flex-1 min-w-0 max-w-[1152px] flex flex-col gap-4">
            <div className="flex items-center gap-3 flex-wrap">
              <label className="text-[11px] cd-text-faint flex flex-col gap-1 flex-1 min-w-[260px]">
                <span className="cd-label-text">제목</span>
                <input className="cd-input" value={title} onChange={(e) => setTitle(e.target.value)} />
              </label>
              <label className="flex items-center gap-1.5 text-[12px] cd-text cursor-pointer mt-4">
                <input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} /> 긴급
              </label>
              {leaveRemaining && (
                <span className="mt-4 text-[12px] rounded-full px-2.5 py-1 cd-tint-primary" title={`부여 ${leaveRemaining.granted} · 사용 ${leaveRemaining.used}`}>
                  올해 잔여 연차 {leaveRemaining.remaining}일
                </span>
              )}
              {leaveHint && (
                <span
                  className={`mt-4 text-[12px] rounded-full px-2.5 py-1 ${
                    leaveHint.includes("⚠") || leaveHint.includes("빠릅니다")
                      ? "border border-[color:var(--cd-error)] text-[color:var(--cd-error)]"
                      : "border border-[color:var(--cd-success)] text-[color:var(--cd-success)]"
                  }`}
                >
                  {leaveHint}
                </span>
              )}
              {otHint && (
                <span
                  className={`mt-4 text-[12px] rounded-full px-2.5 py-1 ${
                    otHint.includes("⚠")
                      ? "border border-[color:var(--cd-error)] text-[color:var(--cd-error)]"
                      : "border border-[color:var(--cd-success)] text-[color:var(--cd-success)]"
                  }`}
                >
                  {otHint}
                </span>
              )}
              {/* 익일 야간 경고(2026-10-31 사용자 지시) — [익일 야간]을 체크한 신청서에만 */}
              {isOvertimeForm && otRangeKey && parseTimeRange(values[otRangeKey]).overnight && (
                <span className="mt-4 text-[12px] rounded-full px-2.5 py-1 border border-[color:var(--cd-error)] text-[color:var(--cd-error)]">
                  ⚠ 익일까지 이어지는 야간 근무는 반드시 부서장의 사전 동의 및 승인 결재를 받아야 합니다. 승인 결재 전 임의로 수행한 야간 근무는 인정되지 않으니 유의하시기 바랍니다.
                </span>
              )}
              {/* 출퇴근 유형별 인정 시작 시각(2026-10-30 사내 테스트 피드백) — 급여 대조와 같은 기준 */}
              {isOvertimeForm && otUsage?.schedule && (
                <span
                  className="mt-4 text-[12px] rounded-full px-2.5 py-1 border cd-border-c cd-text-muted"
                  title={`출퇴근 유형: ${otUsage.schedule.label}${otUsage.schedule.isDefault ? " (미설정 — 기본값)" : ""} · 휴일 근무는 출근 시각부터 인정`}
                >
                  평일 초과근무 인정 {otUsage.schedule.endHhmm}부터 (근무 {otUsage.schedule.startHhmm}~{otUsage.schedule.endHhmm})
                </span>
              )}
              {isOvertimeForm && (
                <span className="mt-4">
                  <CdHelp topic="approval.draft-overtime" />
                </span>
              )}
              {isReducedHoursForm && rhSummary.length > 0 && (
                <span className="mt-4 text-[12px] rounded-full px-2.5 py-1 border cd-border-c cd-text-muted">
                  {rhSummary.join(" · ")}
                </span>
              )}
              {isReducedHoursForm &&
                rhIssues.map((i) => (
                  <span
                    key={i.message}
                    className={`mt-4 text-[12px] rounded-full px-2.5 py-1 border ${
                      i.level === "block"
                        ? "border-[color:var(--cd-error)] text-[color:var(--cd-error)]"
                        : "border-[color:var(--cd-warning)] text-[color:var(--cd-warning)]"
                    }`}
                  >
                    ⚠ {i.message}
                  </span>
                ))}
              {isReducedHoursForm && (
                <span className="mt-4">
                  <CdHelp topic="approval.draft-reduced-hours" />
                </span>
              )}
              {/* 같은 날 추가 신청(2026-08-28) — 원 신청에 자동 연동, 시간대 겹침은 상신 불가 */}
              {isOvertimeForm && (otUsage?.sameDay?.length ?? 0) > 0 && (
                <span className="mt-1.5 text-[12px] rounded-full px-2.5 py-1 border border-[color:var(--cd-warning)] text-[color:var(--cd-warning)]">
                  이 날 기존 신청 {otUsage!.sameDay!.length}건(
                  {otUsage!.sameDay!.map((r) => (r.start && r.end ? `${r.start}~${r.end}` : "시간 미기재")).join(", ")}
                  ) — 추가 신청은 원 신청에 자동 연동되며, 시간대가 겹치면 상신할 수 없습니다.
                </span>
              )}
            </div>
            {/* 반복 식사 외출 경고(380) — 관리자 설정(근태·초과근무 관리 > 식사 외출 대조) 기준 */}
            {isOvertimeForm && mealOutAlert?.warn && (
              <div
                role="alert"
                className="rounded-lg border px-3.5 py-2.5 flex flex-col gap-1"
                style={{ borderColor: "var(--cd-warning)", background: "var(--cd-warning-soft, rgba(255,174,31,0.1))" }}
              >
                <p className="text-[13px] font-semibold flex items-center gap-1.5 cd-warn-text">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  최근 {mealOutAlert.settings.lookbackDays}일 동안 식대 결제 후 사무실 복귀까지 {mealOutAlert.settings.longOutMinutes}분 이상 걸린 날이{" "}
                  {mealOutAlert.days.length}회 있습니다.
                </p>
                <p className="text-[12px] cd-text">
                  초과근무 중 식사 시간이 길어지지 않도록 유의해 주세요. 식대 결제 시각과 출입 기록을 기준으로 집계했습니다.
                </p>
                <p className="text-[12px] cd-text-faint">
                  {mealOutAlert.days
                    .slice(0, 5)
                    .map((d) => {
                      const h = Math.floor(d.minOutMinutes / 60);
                      const m = d.minOutMinutes % 60;
                      return `${d.usedOn.slice(5).replace("-", "/")} ${h > 0 ? `${h}시간 ` : ""}${m}분`;
                    })
                    .join(" · ")}
                  {mealOutAlert.days.length > 5 ? ` 외 ${mealOutAlert.days.length - 5}회` : ""}
                </p>
              </div>
            )}
            {/* 선행 문서 연결(127) — 신청서→보고서 연관. 배너는 렌더러 위에 상시 표시된다. */}
            {form.refFormId && (
              <div
                className={`rounded-lg border px-3.5 py-2.5 flex flex-col gap-1.5 ${refDoc ? "cd-border-c" : "border-dashed cd-border-c"}`}
                style={refDoc && refMismatches.length > 0 ? { borderColor: "var(--cd-warning)" } : undefined}
              >
                <div className="flex items-center gap-2 flex-wrap">
                  <Link2 className="w-4 h-4 cd-text-primary shrink-0" />
                  {refDoc ? (
                    <>
                      <span className="text-[13px] cd-text">
                        선행 문서: <b>{refDoc.docNo ? `${refDoc.docNo} · ` : ""}{refDoc.title}</b>
                      </span>
                      <span className="text-[11px] cd-text-faint">
                        {refDoc.formName} · {refDoc.status === "approved" ? "승인 완료" : "결재 진행 중"}
                      </span>
                      <span className="ml-auto flex items-center gap-1.5">
                        <button type="button" className="cd-btn rounded-lg border cd-border-c px-2.5 py-1 text-[11px]" onClick={() => setRefModal(true)}>
                          변경
                        </button>
                        <button
                          type="button"
                          className="cd-btn rounded-lg border cd-border-c px-2.5 py-1 text-[11px] cd-text-faint"
                          onClick={() => setRefDoc(null)}
                        >
                          연결 해제
                        </button>
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="text-[13px] cd-text">선행 문서 미연결</span>
                      {refCandidates.length > 0 && (
                        <span className="text-[12px] cd-warn-text">
                          최근 기안한 {refCandidates[0].formName} {refCandidates.length}건이 있습니다 — 해당 건이면 연결하세요.
                        </span>
                      )}
                      <button
                        type="button"
                        className="ml-auto cd-btn rounded-lg border cd-border-c px-3 py-1.5 text-[12px] flex items-center gap-1.5"
                        onClick={() => setRefModal(true)}
                      >
                        <Link2 className="w-3.5 h-3.5" /> 선행 문서 선택
                      </button>
                    </>
                  )}
                </div>
                {refDoc && refMismatches.length > 0 && (
                  <div className="flex flex-col gap-1">
                    {refMismatches.map((m, i) => (
                      <p key={i} className="text-[12px] flex items-center gap-1.5 cd-warn-text">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        {m.label} 불일치 — 선행 문서: {m.refText} / 현재 입력: {m.curText}
                      </p>
                    ))}
                  </div>
                )}
                {refDoc && refMismatches.length === 0 && (
                  <p className="text-[11px] cd-text-faint">선행 문서와 입력 값이 일치합니다.</p>
                )}
                {/* 숙박출장수당 안내(224) — 숙박 출장신청서를 연결한 출장보고서 */}
                {lodgingRef && (
                  <p className="text-[12px] flex items-center gap-1.5 cd-text">
                    <BedDouble className="w-3.5 h-3.5 shrink-0 cd-text-primary" />
                    {lodgingPreview ? (
                      <>
                        숙박출장수당 {lodgingPreview.days}일 × {lodgingPreview.dailyAmount.toLocaleString()}원({lodgingPreview.rankLabel}) ={" "}
                        <b>{lodgingPreview.amount.toLocaleString()}원</b>
                        <span className="cd-text-faint">
                          — 이 보고서가 승인되면{" "}
                          {lodgingPreview.months.map((m) => `${m.payYear}년 ${m.payMonth}월 급여 ${m.days}일`).join(" · ")} 대장에 자동 반영
                        </span>
                      </>
                    ) : (
                      <span className="cd-text-faint">숙박 출장 — 승인 후 급여대장에 숙박출장수당이 자동 산정됩니다(기준표 확인 중)</span>
                    )}
                  </p>
                )}
              </div>
            )}
            {/* 결근사유서 제출 요청 배너(FRM-P1) — 요청 기간·메모 안내, 클릭으로 기간 채움 */}
            {isAbsenceForm && absenceRequests.length > 0 && (
              <div className="rounded-lg border cd-border-c cd-tint-primary px-3 py-2 flex flex-col gap-1">
                {absenceRequests.map((r) => (
                  <button
                    key={r.requestId}
                    type="button"
                    className="text-left text-[12px] cd-text flex items-center gap-2 flex-wrap"
                    title="클릭하면 결근 기간이 입력됩니다"
                    onClick={() => setValues((prev) => ({ ...prev, absence_period: { from: r.dateFrom, to: r.dateTo } }))}
                  >
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 cd-warn-text" />
                    결근사유서 제출 요청 — {r.dateFrom}
                    {r.dateTo !== r.dateFrom ? ` ~ ${r.dateTo}` : ""}
                    {r.note ? <span className="cd-text-faint">({r.note})</span> : null}
                  </button>
                ))}
              </div>
            )}
            {/* 법인카드 내역·개인카드 영수증 불러오기(P1) — 지출 내역 표 자동 기입, 사용자는 지출 목적만 입력 */}
            {cardExpenseTarget && (
              <div className="flex items-center gap-2 flex-wrap">
                {cardExpenseTarget.corporate && (
                  <button
                    type="button"
                    className="cd-btn cd-btn-soft cd-btn-sm"
                    onClick={() => openExpensePicker(() => setCardPicker(true))}
                  >
                    <CreditCard className="w-3.5 h-3.5" /> 법인카드 내역 불러오기
                  </button>
                )}
                {cardExpenseTarget.personal && (
                  <button
                    type="button"
                    className="cd-btn cd-btn-soft cd-btn-sm"
                    onClick={() => openExpensePicker(() => setReceiptPicker(true))}
                  >
                    <CreditCard className="w-3.5 h-3.5" /> 개인카드 영수증 불러오기
                  </button>
                )}
                {cardExpenseTarget.evidence && (
                  <button
                    type="button"
                    className="cd-btn cd-btn-soft cd-btn-sm"
                    title="계좌이체 확인증·수기 영수증 등 카드 영수증이 아닌 증빙(이미지·PDF)을 올리고 내역을 입력해 담습니다"
                    onClick={() => openExpensePicker(() => setEvidencePicker(true))}
                  >
                    <FileText className="w-3.5 h-3.5" /> 기타 개인 지출증빙
                  </button>
                )}
                {cardExpenseTarget.shop && (
                  <button
                    type="button"
                    className="cd-btn cd-btn-soft cd-btn-sm"
                    title="구매품의로 산 물품 등 — 품목이 나오는 쇼핑몰 전표(재무 > 쇼핑몰 전표 수집)를 표·첨부에 담습니다"
                    onClick={() => setShopPicker(true)}
                  >
                    <ShoppingBag className="w-3.5 h-3.5" /> 쇼핑몰 전표 불러오기
                  </button>
                )}
                <span className="text-[11px] cd-text-faint">
                  지출 내역은 불러오기로만 담습니다 — 사용일시·상호·금액·분류가 자동 기입되고, 지출 목적만 고르면 됩니다
                </span>
                <CdHelp topic="approval.draft-expense" />
              </div>
            )}
            <ApprovalFormRenderer
              fields={renderFields}
              values={values}
              maxWidth="none"
              onChange={(key, value) => setValues((prev) => ({ ...prev, [key]: value }))}
              // 기안 단계에서도 완성 문서와 같은 양식 제목을 보여준다(신청/승인란은 상신 후).
              header={{ formName: form.name }}
            />

            {/* 첨부서류 — 영수증·증빙 등. 결재자는 문서 뷰어의 [첨부서류] 탭에서 내용을 확인한다. */}
            <div className="flex flex-col gap-1.5">
              <span>
                <span className="cd-label-text">첨부서류</span>
                <span className="ml-1.5 cd-hint">
                  결재자가 뷰어에서 열 수 있는 형식만 첨부할 수 있습니다 ({ATTACHMENT_ALLOWED_TEXT} · 1건 200MB 까지)
                </span>
              </span>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                <label
                  className={`rounded-lg border-2 border-dashed px-4 py-6 flex flex-col items-center justify-center gap-1.5 cursor-pointer text-center ${
                    dragOver ? "cd-tint-primary border-[color:var(--cd-primary)]" : "cd-border-c"
                  }`}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOver(true);
                  }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragOver(false);
                    void uploadFiles(e.dataTransfer.files);
                  }}
                >
                  <Paperclip className="w-5 h-5 cd-text-faint" />
                  <span className="text-[12px] cd-text">{uploading ? "업로드 중..." : "파일을 끌어다 놓거나 클릭해 선택"}</span>
                  <span className="text-[11px] cd-text-faint">영수증·증빙·참고자료</span>
                  <input
                    type="file"
                    multiple
                    accept={ATTACHMENT_ACCEPT}
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files) void uploadFiles(e.target.files);
                      e.target.value = "";
                    }}
                  />
                </label>
                <div className="rounded-lg border cd-border-c p-2.5 min-h-[104px] flex flex-col gap-1 overflow-auto">
                  {fileAttachments.length === 0 ? (
                    <p className="text-[12px] cd-text-faint m-auto">첨부된 파일이 없습니다.</p>
                  ) : (
                    fileAttachments.map((f, i) => (
                      <div
                        key={f.key}
                        {...attachDrag.rowProps(i)}
                        className={`flex items-center gap-2 rounded-lg border cd-border-c px-2.5 py-1.5 transition-colors ${attachDrag.rowClass(i)}`}
                        title="끌어서 첨부 순서를 바꿉니다"
                      >
                        <GripVertical className="w-3.5 h-3.5 cd-text-faint shrink-0 cursor-grab" aria-hidden />
                        <span className="text-[11px] font-mono cd-text-faint w-4">{i + 1}</span>
                        <button
                          type="button"
                          className="text-[12px] cd-text truncate flex-1 text-left hover:underline"
                          title={`${f.name} — 클릭해 미리보기`}
                          onClick={() => setPreviewItem(f)}
                        >
                          {f.name}
                        </button>
                        <span className="text-[11px] cd-text-faint shrink-0">{formatBytes(f.size)}</span>
                        <button
                          type="button"
                          className="cd-text-faint hover:text-[color:var(--cd-error)]"
                          title="첨부 제거"
                          onClick={() => setFileAttachments((prev) => prev.filter((_, xi) => xi !== i))}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* 결재선 */}
          {/* 결재선 카드 340px(2026-10-31) — 320px 에서 '참조 · 열람' 제목이 접혔다. */}
          <div className="cd-card rounded-lg p-5 w-full xl:w-[340px] shrink-0 flex flex-col gap-3">
            <h3 className="font-semibold cd-text text-sm flex items-center gap-2">
              <Users className="w-4 h-4 cd-text-primary" /> 결재선
              <CdHelp topic="approval.draft-line" />
              <span className="ml-auto text-[11px] font-normal cd-text-faint">기안 → 위에서 아래 순서</span>
            </h3>

            {fixedLine.result?.enforced ? (
              <FixedLineList
                result={fixedLine.result}
                renderBadge={(s, _i, isFinal) =>
                  lineAbsences[s.userId] && !s.proxies.length ? <LineAbsenceBadge absence={lineAbsences[s.userId]} isFinal={isFinal} /> : null
                }
              />
            ) : (
            <>
            {/* 나의 결재선 프리셋 */}
            {presets.some((p) => p.steps.length > 0) && (
              <div className="flex flex-wrap items-center gap-1">
                <span className="text-[11px] cd-text-faint mr-0.5">불러오기</span>
                {presets.filter((p) => p.steps.length > 0).map((p) => (
                  <span key={p.presetId} className="cd-action inline-flex items-center rounded-full border cd-border-c overflow-hidden">
                    <button type="button" className="text-[11px] px-2 py-0.5 hover:cd-tint-primary" onClick={() => applyPreset(p)} title="이 결재선 불러오기">
                      {p.name}
                    </button>
                    <button type="button" className="text-[11px] px-1 cd-text-faint hover:text-[color:var(--cd-error)]" onClick={() => deletePreset(p.presetId)} title="프리셋 삭제">
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}

            {line.length === 0 && <p className="text-[12px] cd-text-faint">아래 버튼으로 합의/승인 결재자를 추가하세요.</p>}
            <div className="flex flex-col gap-1.5">
              {line.map((s, i) => (
                <div key={`${s.assigneeUserId}-${i}`} className="rounded-lg border cd-border-c px-3 py-2 flex items-center gap-2">
                  <span className="text-[11px] font-mono cd-text-faint w-4">{i + 1}</span>
                  <select
                    className="cd-select"
                    style={{ width: 70 }}
                    value={s.stepType}
                    onChange={(e) =>
                      setLine((prev) => prev.map((x, xi) => (xi === i ? { ...x, stepType: e.target.value as "agree" | "approve" } : x)))
                    }
                  >
                    <option value="agree">합의</option>
                    <option value="approve">승인</option>
                  </select>
                  <span className="text-[13px] cd-text truncate flex-1">
                    {s.assigneeName}
                    {s.assigneePosition ? <span className="cd-text-faint text-[11px]"> {s.assigneePosition}</span> : null}
                    {lineAbsences[s.assigneeUserId] && (
                      <LineAbsenceBadge absence={lineAbsences[s.assigneeUserId]} isFinal={i === line.length - 1} />
                    )}
                  </span>
                  <button
                    type="button"
                    className="cd-text-faint hover:text-[color:var(--cd-error)]"
                    title="제거"
                    onClick={() => setLine((prev) => prev.filter((_, xi) => xi !== i))}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
            <div className="flex items-center gap-1.5">
              <button type="button" className="cd-btn rounded-lg border border-dashed cd-border-c px-3 py-2 text-xs cd-text-faint flex-1" onClick={() => openOrgModal("approve")}>
                ＋ 결재자 추가
              </button>
              <button
                type="button"
                className="cd-btn rounded-lg border cd-border-c px-2.5 py-2 text-[11px] cd-text-faint flex-1 flex items-center justify-center gap-1"
                onClick={() => saveAsPreset("line")}
                title="현재 결재선·참조자를 프리셋으로 저장"
              >
                <BookmarkPlus className="w-3.5 h-3.5" /> 프리셋 저장
              </button>
            </div>
            </>
            )}
            <p className="text-[11px] cd-text-faint">
              결재자가 부재 중이면 본인이 정해 둔 대결자에게 넘어가거나 다음 결재자로 건너뜁니다(대결·부재 표기). 최종 결재자는 복귀 후 직접 결재해야 결재가 끝납니다.
            </p>

            {/* 참조/열람자 */}
            <div className="border-t cd-border-c pt-3 flex flex-col gap-1.5">
              <h4 className="font-semibold cd-text text-[13px] flex items-center gap-1.5">
                <Eye className="w-3.5 h-3.5 cd-text-primary shrink-0" /> <span className="whitespace-nowrap">참조 · 열람</span>
                <CdHelp topic="approval.draft-watchers" />
                <span className="ml-auto text-[11px] font-normal cd-text-faint">상신 후 진행 중에도 열람 · 참조/열람은 표시만 다름</span>
              </h4>
              <FixedWatcherNote formId={form?.formId} />
              {/* 참조/열람 프리셋 — 결재선 없이 참조·열람자만 저장한 묶음 */}
              {presets.some((p) => p.steps.length === 0 && p.watchers.length > 0) && (
                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-[11px] cd-text-faint mr-0.5">불러오기</span>
                  {presets
                    .filter((p) => p.steps.length === 0 && p.watchers.length > 0)
                    .map((p) => (
                      <span key={p.presetId} className="cd-action inline-flex items-center rounded-full border cd-border-c overflow-hidden">
                        <button
                          type="button"
                          className="text-[11px] px-2 py-0.5 hover:cd-tint-primary"
                          onClick={() => applyWatcherPreset(p)}
                          title={`참조/열람자 추가: ${p.watchers.map((w) => w.name ?? "").join(", ")}`}
                        >
                          {p.name}
                        </button>
                        <button type="button" className="text-[11px] px-1 cd-text-faint hover:text-[color:var(--cd-error)]" onClick={() => deletePreset(p.presetId)} title="프리셋 삭제">
                          ×
                        </button>
                      </span>
                    ))}
                </div>
              )}
              {watchers.length === 0 ? (
                <p className="text-[11px] cd-text-faint">필요 시 참조/열람자를 지정하세요(선택).</p>
              ) : (
                watchers.map((w, i) => (
                  <div key={`${w.userId}-${i}`} className="rounded-lg border cd-border-c px-3 py-1.5 flex items-center gap-2">
                    <select
                      className="cd-select"
                      style={{ width: 66 }}
                      value={w.kind}
                      onChange={(e) => setWatchers((prev) => prev.map((x, xi) => (xi === i ? { ...x, kind: e.target.value as "ref" | "view" } : x)))}
                    >
                      <option value="ref">참조</option>
                      <option value="view">열람</option>
                    </select>
                    <span className="text-[12px] cd-text truncate flex-1">{w.name}</span>
                    <button
                      type="button"
                      className="cd-text-faint hover:text-[color:var(--cd-error)]"
                      title="제거"
                      onClick={() => setWatchers((prev) => prev.filter((_, xi) => xi !== i))}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
              )}
              <div className="flex gap-1.5">
                <button type="button" className="cd-btn rounded-lg border border-dashed cd-border-c px-3 py-1.5 text-[11px] cd-text-faint flex-1" onClick={() => openOrgModal("ref")}>
                  ＋ 참조/열람자 추가
                </button>
                {watchers.length > 0 && (
                  <button
                    type="button"
                    className="cd-btn rounded-lg border cd-border-c px-2.5 py-1.5 text-[11px] cd-text-faint flex items-center justify-center gap-1"
                    onClick={() => saveAsPreset("watchers")}
                    title="현재 참조/열람자만 프리셋으로 저장"
                  >
                    <BookmarkPlus className="w-3.5 h-3.5" /> 참조/열람 저장
                  </button>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2 mt-1 flex-wrap">
              <CdHelp topic="approval.draft-save" />
              <button
                type="button"
                className="cd-btn rounded-lg border cd-border-c px-3.5 py-2 text-xs font-semibold flex-1 flex items-center justify-center gap-1.5 disabled:opacity-50"
                disabled={busy != null}
                onClick={() => send("save")}
              >
                <Save className="w-3.5 h-3.5" /> {busy === "save" ? "저장 중..." : "임시저장"}
              </button>
              <button
                type="button"
                className="cd-btn rounded-lg border cd-border-c px-3 py-2 text-xs font-semibold flex-1 flex items-center justify-center gap-1.5 disabled:opacity-50"
                disabled={busy != null || aiBusy}
                onClick={aiReview}
                title="AI 사전검토 + 유사 과거 문서(수동)"
              >
                <ShieldCheck className="w-3.5 h-3.5" /> {aiBusy ? "검토 중..." : "AI 검토"}
              </button>
              <button
                type="button"
                className="cd-btn cd-btn-primary rounded-lg px-3.5 py-2 text-xs font-semibold flex-1 flex items-center justify-center gap-1.5 disabled:opacity-50"
                disabled={busy != null}
                onClick={() => send("submit")}
              >
                <Send className="w-3.5 h-3.5" /> {busy === "submit" ? "상신 중..." : "상신"}
              </button>
            </div>
          </div>
        </div>

        {/* 사전검토 결과 패널 */}
        {precheck && (
          <div className="cd-card rounded-lg p-5 flex flex-col gap-3">
            <div className="flex items-center gap-2">
              <h3 className="font-semibold cd-text text-sm flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 cd-text-primary" /> 사전검토 결과
              </h3>
              {precheck.llmAvailable === false && (
                <span className="text-[11px] cd-text-faint">AI 검토 미설정 — 규칙 검사만 표시</span>
              )}
              <button type="button" className="ml-auto cd-btn cd-btn-soft text-[11px]" onClick={() => setPrecheck(null)}>
                닫기
              </button>
            </div>
            {precheck.findings.length === 0 && precheck.similar.length === 0 ? (
              <p className="text-[13px] cd-text-faint">지적 사항이 없습니다.</p>
            ) : (
              <>
                {precheck.findings.map((f, i) => {
                  const isBlock = f.level === "block";
                  const isWarn = f.level === "warn";
                  const color = isBlock
                    ? "var(--cd-error)"
                    : isWarn
                      ? "var(--cd-warning)"
                      : "var(--cd-primary)";
                  const Icon = isBlock ? Ban : isWarn ? AlertTriangle : Info;
                  return (
                    <div key={i} className="flex items-start gap-2 rounded-lg border cd-border-c px-3 py-2" style={{ borderColor: color }}>
                      <Icon className="w-4 h-4 mt-0.5 shrink-0" style={{ color }} />
                      <div className="flex flex-col">
                        <span className="text-[13px] cd-text">{f.message}</span>
                        <span className="text-[11px] cd-text-faint">
                          {isBlock ? "차단" : isWarn ? "경고" : "참고"} · {f.source}
                        </span>
                      </div>
                    </div>
                  );
                })}
                {precheck.similar.length > 0 && (
                  <div className="flex flex-col gap-1.5 mt-1">
                    <span className="text-[11px] font-semibold cd-text-faint">유사 과거 문서</span>
                    {precheck.similar.map((s, i) => (
                      <div key={i} className="rounded-lg border cd-border-c px-3 py-2">
                        <p className="text-[12px] cd-text">
                          <span
                            className="text-[11px] font-semibold mr-1.5"
                            style={{ color: s.status === "rejected" ? "var(--cd-error)" : "var(--cd-success)" }}
                          >
                            {s.status === "rejected" ? "반려" : "승인"}
                          </span>
                          {s.title}
                        </p>
                        {s.reason && <p className="text-[11px] cd-text-faint">반려사유: {s.reason}</p>}
                        {s.note && <p className="text-[11px] cd-text-faint">※ {s.note}</p>}
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
            {precheck.llmError && <p className="text-[11px] cd-text-faint">{precheck.llmError}</p>}
            <p className="text-[11px] cd-text-faint">
              AI·규칙 검토는 참고용입니다. 차단 항목 외에는 상신을 강제하지 않습니다(최종 판단은 기안자).
            </p>
          </div>
        )}
        </>
      ) : null}

      {/* 선행 문서 선택 모달(127) — 내가 기안한 선행 양식 문서 목록에서 선택 */}
      <CdModal open={refModal} onClose={() => setRefModal(false)} title="선행 문서 선택 — 최근 기안한 문서" size="md">
        <div className="flex flex-col gap-1.5">
          {refCandidates.length === 0 ? (
            <p className="text-[13px] cd-text-faint py-6 text-center">
              연결할 수 있는 선행 문서가 없습니다.
              <br />
              선행 문서(신청서)를 먼저 기안·상신한 뒤 보고서를 작성하세요.
            </p>
          ) : (
            refCandidates.map((c) => (
              <button
                key={c.docId}
                type="button"
                className={`text-left rounded-lg border px-3.5 py-2.5 flex items-center gap-2.5 ${
                  refDoc?.docId === c.docId ? "cd-tint-primary border-transparent" : "cd-border-c hover:bg-[color:var(--cd-surface)]"
                }`}
                onClick={() => pickRefDoc(c)}
              >
                <div className="flex flex-col min-w-0 flex-1">
                  <span className="text-[13px] cd-text truncate">
                    {c.docNo ? <span className="font-mono text-[11px] cd-text-faint mr-1.5">{c.docNo}</span> : null}
                    {c.title}
                  </span>
                  <span className="text-[11px] cd-text-faint">
                    {c.formName}
                    {c.submittedAt ? ` · 상신 ${kstDate(c.submittedAt)}` : ""}
                  </span>
                </div>
                <span
                  className={`text-[11px] rounded-full px-2 py-0.5 shrink-0 ${
                    c.status === "approved"
                      ? "border border-[color:var(--cd-success)] text-[color:var(--cd-success)]"
                      : "border cd-border-c cd-text-faint"
                  }`}
                >
                  {c.status === "approved" ? "승인" : "진행 중"}
                </span>
              </button>
            ))
          )}
          <p className="text-[11px] cd-text-faint mt-1">
            선택하면 이 문서와 연관 관계가 설정됩니다. 업체명·방문일시·계약명이 입력 값과 다르면 경고가 표시됩니다.
          </p>
        </div>
      </CdModal>

      {/* 주 12h 초과 — 특별휴가 전환 동의(전자서명) 모달. 동의 즉시 상신을 이어간다. */}
      {otUsage && (
        <OvertimeConsentModal
          open={consentModal}
          weekStart={otUsage.weekStart}
          weekEnd={otUsage.weekEnd}
          totalMinutes={
            Math.max(otUsage.requestedMinutes, otUsage.attendanceOvertimeMinutes) +
            (Number(values.apply_hours) > 0 ? Math.round(Number(values.apply_hours) * 60) : 0)
          }
          excessMinutes={Math.max(
            0,
            Math.max(otUsage.requestedMinutes, otUsage.attendanceOvertimeMinutes) +
              (Number(values.apply_hours) > 0 ? Math.round(Number(values.apply_hours) * 60) : 0) -
              otUsage.limitMinutes
          )}
          limitMinutes={otUsage.limitMinutes}
          onClose={() => setConsentModal(false)}
          onAgree={(consent) => {
            otConsentRef.current = consent;
            setConsentModal(false);
            void send("submit");
          }}
        />
      )}

      {/* 법인카드 내역 불러오기 모달(P1) — 지출결의서(법인)·출장보고서 한정 */}
      {cardExpenseTarget?.corporate && form && (
        <CardPickerModal
          open={cardPicker}
          onClose={() => setCardPicker(false)}
          formId={form.formId}
          existingIds={cardExistingIds}
          onPick={appendCardRows}
          purposeOptions={purposeOptions}
          defaultRelated={tripRelated}
          lockedPeriod={tripPeriod}
          relatedLocked={form.formId === "frm-biz-trip-report"}
        />
      )}

      {/* 개인카드 영수증 불러오기 모달(accounting-expansion P1) — 지출결의서(개인)·출장보고서 한정 */}
      {cardExpenseTarget?.personal && form && (
        <ReceiptPickerModal
          mode="mobile"
          open={receiptPicker}
          onClose={() => setReceiptPicker(false)}
          formId={form.formId}
          existingIds={receiptExistingIds}
          onPick={appendReceiptRows}
          purposeOptions={purposeOptions}
          defaultRelated={tripRelated}
          lockedPeriod={tripPeriod}
          relatedLocked={form.formId === "frm-biz-trip-report"}
        />
      )}

      {/* 기타 개인 지출증빙 모달(G-8) — 지출결의서(개인)·출장보고서 한정, 웹 등록 증빙(source='manual') */}
      {cardExpenseTarget?.evidence && form && (
        <ReceiptPickerModal
          mode="manual"
          open={evidencePicker}
          onClose={() => setEvidencePicker(false)}
          formId={form.formId}
          existingIds={receiptExistingIds}
          onPick={appendReceiptRows}
          purposeOptions={purposeOptions}
          defaultRelated={tripRelated}
          lockedPeriod={tripPeriod}
          relatedLocked={form.formId === "frm-biz-trip-report"}
        />
      )}

      {/* 쇼핑몰 전표 불러오기 모달(2026-09-15) — 지출결의서(법인카드) 한정 */}
      {cardExpenseTarget?.shop && form && (
        <ShopReceiptPickerModal
          open={shopPicker}
          onClose={() => setShopPicker(false)}
          existingIds={shopExistingIds}
          existingCardTxnIds={cardExistingIds}
          onPick={appendShopRows}
        />
      )}

      {/* 첨부 미리보기 모달(2026-08-25) — 상신 전 첨부 내용 확인 */}
      {previewItem && <AttachmentPreviewModal item={previewItem} onClose={() => setPreviewItem(null)} />}

      {/* 조직도 선택 모달(공용, G3) */}
      <OrgPickerModal
        open={orgModal != null}
        title={orgModal === "ref" || orgModal === "view" ? "참조/열람자 추가 — 조직도에서 선택" : "결재자 추가 — 조직도에서 선택"}
        hint={
          orgModal === "ref" || orgModal === "view"
            ? "인원을 클릭하면 참조/열람자로 추가됩니다. 참조·열람 모두 상신 후 진행 중에도 문서를 볼 수 있고 표시만 다릅니다."
            : "인원을 클릭하면 결재선 맨 뒤에 추가됩니다. 타입(합의/승인)은 목록에서 변경하세요."
        }
        onClose={() => setOrgModal(null)}
        onSelect={(emp) => {
          if (!orgModal) return;
          if (!emp.userId) {
            alert(`${emp.name} 님은 아직 계정이 연결되지 않아 지정할 수 없습니다.`);
            return;
          }
          const userId = emp.userId;
          if (orgModal === "ref" || orgModal === "view") {
            const kind = orgModal;
            setWatchers((prev) =>
              prev.some((w) => w.userId === userId) ? prev : [...prev, { userId, name: emp.name, kind }]
            );
          } else {
            const stepType = orgModal;
            setLine((prev) =>
              prev.some((s) => s.assigneeUserId === userId)
                ? prev
                : [...prev, { stepType, assigneeUserId: userId, assigneeName: emp.name, assigneePosition: emp.positionName }]
            );
          }
        }}
      />
    </div>
  );
}

interface LineAbsence {
  startDate: string;
  endDate: string;
  mode: "delegate" | "skip" | "leave";
  delegateName: string | null;
  active: boolean;
}

/** 결재선 행 부재 배지(DA-2) — 중간 결재자는 처리 방식, 최종 결재자는 복귀 후 결재 경고(D-2). */
function LineAbsenceBadge({ absence, isFinal }: { absence: LineAbsence; isFinal: boolean }) {
  const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  const period = `${absence.active ? "부재 중" : "부재 예정"} ${md(absence.startDate)}~${md(absence.endDate)}`;
  if (isFinal) {
    return (
      <span className="block text-[11px] font-semibold whitespace-normal cd-warn-text">
        {period} · 최종 결재자라 넘어가지 않습니다 —{" "}
        {absence.active ? `${md(absence.endDate)} 복귀 후 결재가 끝납니다` : "이 기간에 차례가 오면 복귀 후 결재합니다"}
      </span>
    );
  }
  const how =
    absence.mode === "skip"
      ? "다음 결재자로 건너뜀"
      : absence.delegateName
        ? `대결 ${absence.delegateName}`
        : absence.mode === "leave"
          ? "휴가(대결자 미지정 — 넘어가지 않음)"
          : "대결";
  return <span className="block text-[11px] cd-text-faint whitespace-normal">{period} · {how}</span>;
}

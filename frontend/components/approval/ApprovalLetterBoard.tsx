"use client";

// 공문 작성(/approval/letter) — 대외 발송 공문 전용 기안 화면.
// 수신처(주소록 담당자 검색·메일 포함)·유형(일반/내용증명)·본문(MailEditor)·붙임 목록·
// 인감 날인/HWPX 동봉 옵션 + 결재선/참조자(전자결재 코어 위임). 승인 완료 시 자동 채번·
// PDF/HWPX 생성·기안자 계정 메일 발송(lib/letter/send.ts). 설계: docs/official-letter-blueprint.md.
// 사전 검수(221): 상신 전에 공문(안)·첨부서류를 사내 검수자 메일로 보내 확인받는다(lib/letter/review.ts).
// 결재선 패널은 ApprovalDraftBoard(:704-810)의 마크업·프리셋 로직을 이식했다(회귀 방지 위해
// 원본은 수정하지 않음 — work-plan 탭 복제와 같은 관행).

import { kstDate } from "@/lib/kst-time";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft, BookmarkPlus, Eye, FileText, FolderOpen, GripVertical, Plus, Save, Search, Send, ShieldCheck, Stamp, Trash2, Users, X,
} from "lucide-react";
import { SameNameFacilityNotice } from "@/components/facilities/SameNameFacilityNotice";
import type { SameNameFacility } from "@/lib/facilities/listing-label";
import { useCdashTheme } from "@/components/cdash/useCdashTheme";
import { CdHelp } from "@/components/cdash/CdHelp";
import { CdPageHeader } from "@/components/cdash/CdPageHeader";
import { AutosaveStatus, useAutosave } from "@/components/approval/useAutosave";
import { CdDateInput } from "@/components/cdash/CdField";
import { OrgPickerModal } from "@/components/approval/OrgPickerModal";
import { FixedLineList, fixedLineBlockMessage, fixedLineToSteps, useFixedLine } from "@/components/approval/FixedLineList";
import { FixedWatcherNote } from "@/components/approval/FixedWatcherNote";
import { useDragOrder } from "@/components/approval/useDragOrder";
import { useOutsideDismiss } from "@/components/ui/useOutsideDismiss";
import { DeleteDraftButton, RejectedBanner, toEditDocMeta, type EditDocMeta } from "@/components/approval/DraftEditNotice";
import PaymentRequestModal, { type PaymentRequestCreated } from "@/components/approval/PaymentRequestModal";
import { LetterReviewModal } from "@/components/approval/LetterReviewModal";
import { LetterCopyModal } from "@/components/approval/LetterCopyModal";
import AttachmentPreviewModal from "@/components/approval/AttachmentPreviewModal";
import { LETTER_ATTACHMENT_ACCEPT, LETTER_ATTACHMENT_ALLOWED_TEXT, isAllowedAttachment, type DocAttachment } from "@/lib/approval/attachments";
import { MailEditor } from "@/components/mail/MailEditor";
import { recipientsDisplay } from "@/lib/letter/compose";
import {
  COMPANY_ADDRESS, COMPANY_BIZ_NO, COMPANY_CEO, COMPANY_CONTACT_EMAIL, COMPANY_KO, COMPANY_PHONE,
  ISO_DATE_RE, LETTER_FORM_ID, LETTER_RULE_KEY, formatLetterNo, parseLetterNo,
  type LetterCopySource, type LetterFieldValues, type LetterLayoutOverrides, type LetterRecipient, type ProofParty,
} from "@/lib/letter/types";
import { useCompanyBrand } from "@/lib/company/use-company-brand";
import type { CompanyBrand } from "@/lib/company/brand-shared";
import "@/components/cdash/cdash.css";

const FIXED_LINE_VALUES: Record<string, unknown> = {};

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

type OrgTarget = "approve" | "ref";

interface ContactItem {
  id: number;
  personName: string;
  title: string | null;
  email: string | null;
  phone?: string | null; // 휴대폰 → 회사 전화 순
  facilityName: string | null;
  departmentName: string | null;
}

const EMPTY_PROOF: ProofParty = { company: "", address: "", bizNo: "", representative: "" };
const SENDER_PROOF: ProofParty = { company: COMPANY_KO, address: COMPANY_ADDRESS, bizNo: COMPANY_BIZ_NO, representative: COMPANY_CEO };
/** 내용증명 발신(당사) — 회사별 표기(멀티 테넌트 MT-2). KESI 는 위 상수와 같다. */
const senderProofOf = (b: CompanyBrand): ProofParty => ({ company: b.nameKo, address: b.address, bizNo: b.bizNo, representative: b.ceo });
const sameParty = (a: ProofParty, b: ProofParty) =>
  a.company === b.company && a.address === b.address && a.bizNo === b.bizNo && a.representative === b.representative;

interface FacilityOption {
  facilityId: string;
  companyName: string;
  businessRegistrationNo?: string | null;
  siteAddress?: string | null;
  regionSido?: string | null;
  regionSigungu?: string | null;
}

/** 수신처(업체/기관) 선택 — 사업장 검색 + 간편 신규 등록(사용자 확정: 직접 입력 대신).
 *  export: 견적서 작성(QuoteBoard, 136)이 동일 픽커를 재사용한다. */
export function FacilityRecipientPicker({
  list,
  onChange,
  onNewFacility,
}: {
  list: LetterRecipient[];
  onChange: (next: LetterRecipient[]) => void;
  onNewFacility: () => void;
}) {
  const [q, setQ] = useState("");
  const [items, setItems] = useState<FacilityOption[]>([]);
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  useOutsideDismiss(boxRef, open, () => setOpen(false));

  useEffect(() => {
    if (q.trim().length < 2) {
      setItems([]);
      return;
    }
    const controller = new AbortController();
    const t = setTimeout(() => {
      // 결재 전용 검색 — /api/facilities 는 facility.view 가 없는 직원 계정에서 403(2026-10-30)
      const params = new URLSearchParams({ q: q.trim(), limit: "15" });
      fetch(`/api/approval/facility-search?${params.toString()}`, { cache: "no-store", signal: controller.signal })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => setItems(Array.isArray(d?.items) ? d.items : []))
        .catch(() => {});
    }, 160);
    return () => {
      controller.abort();
      clearTimeout(t);
    };
  }, [q]);

  const add = (o: FacilityOption) => {
    onChange([
      ...list,
      {
        facilityId: o.facilityId,
        name: o.companyName,
        address: o.siteAddress ?? [o.regionSido, o.regionSigungu].filter(Boolean).join(" ") ?? "",
        bizNo: o.businessRegistrationNo ?? "",
      },
    ]);
    setQ("");
    setItems([]);
    setOpen(false);
  };

  return (
    <div className="flex flex-col gap-1.5">
      <span className="flex items-center gap-1">
        <span>
          <span className="cd-label-text">수신처</span>
          <span className="cd-hint ml-1.5">업체/기관명 표기(공문 수신란). 실제 메일 발송은 참조 담당자에게 갑니다</span>
        </span>
        {/* ? 버튼(32px)이 라벨 줄을 키우지 않게 — 옆 참조 담당자 칸과 입력 줄을 맞춘다 */}
        <span className="-my-2 inline-flex">
          <CdHelp topic="letter.recipients" />
        </span>
      </span>
      {list.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {list.map((r, i) => (
            <span key={i} className="cd-action inline-flex items-center gap-1.5 rounded-full border cd-border-c pl-2.5 pr-1.5 py-1 text-[12px] cd-text">
              <span className="font-semibold">{r.name || r.facilityName}</span>
              {r.bizNo && <span className="cd-text-faint">{r.bizNo}</span>}
              <button type="button" className="cd-text-faint hover:text-[color:var(--cd-error)]" onClick={() => onChange(list.filter((_, xi) => xi !== i))}>
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      <div ref={boxRef} className="relative">
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 cd-text-faint pointer-events-none" />
            <input
              className="cd-input w-full"
              style={{ paddingLeft: 36 }}
              placeholder="사업장 검색(업체명 2자 이상)"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setOpen(true);
              }}
              onFocus={() => setOpen(true)}
            />
          </div>
          <button
            type="button"
            className="cd-btn rounded-lg border border-dashed cd-border-c px-2.5 py-2 text-[11px] cd-text-faint shrink-0"
            title="미등록 업체 — 사업장명·소재지·사업자번호만으로 간편 등록 후 수신처로 지정"
            onClick={onNewFacility}
          >
            <Plus className="w-3 h-3 inline -mt-0.5" /> 신규 등록
          </button>
        </div>
        {open && items.length > 0 && (
          <div className="absolute z-20 mt-1 w-full rounded-lg border cd-border-c bg-[color:var(--cd-card)] shadow-[var(--cd-shadow-popover)] max-h-60 overflow-auto">
            {items.map((o) => (
              <button key={o.facilityId} type="button" className="w-full text-left px-3 py-2 text-[12px] cd-text cd-row-hover flex items-center gap-2" onClick={() => add(o)}>
                <span className="font-semibold truncate">{o.companyName}</span>
                <span className="ml-auto shrink-0 cd-text-faint">{o.businessRegistrationNo ?? ""}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** 간편 사업장 등록 모달 — 영업 사업장 정보(일반현황) 신규 등록 이식(필수 3필드). */
export function QuickFacilityModal({ theme, onClose, onCreated }: { theme: string; onClose: () => void; onCreated: (r: LetterRecipient) => void }) {
  const [companyName, setCompanyName] = useState("");
  const [siteAddress, setSiteAddress] = useState("");
  const [brn, setBrn] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sameName, setSameName] = useState<SameNameFacility[] | null>(null);

  const submit = async (options?: { allowSameName?: boolean; continueFacility?: SameNameFacility }) => {
    if (!companyName.trim() || !siteAddress.trim() || !brn.trim()) {
      setErr("사업장명 · 소재지 · 사업자번호는 필수입니다.");
      return;
    }
    setSaving(true);
    setErr(null);
    setSameName(null);
    try {
      const res = await fetch("/api/facilities/manual", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companyName: companyName.trim(),
          siteAddress: siteAddress.trim(),
          businessRegistrationNo: brn.trim(),
          representativeName: null,
          phoneNumber: null,
          industryName: null,
          checkSameName: !options?.allowSameName,
          continueFacilityId: options?.continueFacility?.facilityId ?? null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409 && Array.isArray(data?.sameNameFacilities)) {
        setSameName(data.sameNameFacilities as SameNameFacility[]);
        setSaving(false);
        return;
      }
      if (!res.ok) throw new Error(data?.error ?? `HTTP ${res.status}`);
      // 이어서 등록하면 이미 적혀 있던 상호·소재지가 남으므로 수신처도 그 값을 쓴다.
      const existing = options?.continueFacility;
      onCreated({
        facilityId: String(data.facilityId ?? ""),
        name: existing?.companyName || companyName.trim(),
        address: existing?.siteAddress?.trim() || siteAddress.trim(),
        bizNo: brn.trim(),
      });
      onClose();
    } catch (e) {
      setErr((e as Error).message);
      setSaving(false);
    }
  };

  return (
    <div className="cdash-vars cd-fields-white fixed inset-0 z-[80] flex items-center justify-center p-4" data-theme={theme} style={{ background: "rgba(15,20,34,0.45)" }} onClick={onClose}>
      <div className="rounded-lg bg-[color:var(--cd-card)] shadow-[var(--cd-shadow-dialog)] w-full max-w-[440px] p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3">
          <h3 className="cd-text text-base font-semibold">사업장 간편 등록</h3>
          <button type="button" className="cd-btn rounded-lg border cd-border-c p-1.5" onClick={onClose}>
            <X className="w-4 h-4" />
          </button>
        </div>
        {err && <div className="rounded-lg px-3 py-2 text-xs mb-3 border border-[color:var(--cd-error)] text-[color:var(--cd-error)]">{err}</div>}
        <p className="cd-text-faint text-[11px] mb-3">등록 즉시 수신처로 지정됩니다. 상세 정보는 사업장 메뉴에서 보강할 수 있습니다.</p>
        <label className="text-[11px] cd-text-faint flex flex-col gap-1 mb-2.5">
          <span className="cd-label-text">사업장명 *</span>
          <input className="cd-input" value={companyName} onChange={(e) => setCompanyName(e.target.value)} />
        </label>
        <label className="text-[11px] cd-text-faint flex flex-col gap-1 mb-2.5">
          <span className="cd-label-text">소재지 *</span>
          <input className="cd-input" value={siteAddress} onChange={(e) => setSiteAddress(e.target.value)} />
        </label>
        <label className="text-[11px] cd-text-faint flex flex-col gap-1 mb-4">
          <span className="cd-label-text">사업자번호 *</span>
          <input className="cd-input" value={brn} onChange={(e) => setBrn(e.target.value)} placeholder="000-00-00000" />
        </label>
        {sameName && (
          <div className="mb-3">
            <SameNameFacilityNotice items={sameName} pending={saving} onContinue={(f) => submit({ continueFacility: f })} onRegisterNew={() => submit({ allowSameName: true })} />
          </div>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className="cd-btn rounded-lg border cd-border-c px-3 py-2 text-xs" onClick={onClose}>취소</button>
          <button type="button" className="cd-btn cd-btn-primary rounded-lg px-3.5 py-2 text-xs font-semibold disabled:opacity-50" disabled={saving} onClick={() => submit()}>
            {saving ? "등록 중..." : "등록 후 수신처 지정"}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 수신처/참조 입력 — 주소록 담당자 검색(메일 포함) + 수동 추가. */
export function RecipientPicker({
  label,
  hint,
  list,
  onChange,
}: {
  label: string;
  hint: string;
  list: LetterRecipient[];
  onChange: (next: LetterRecipient[]) => void;
}) {
  const [q, setQ] = useState("");
  const [items, setItems] = useState<ContactItem[]>([]);
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  useOutsideDismiss(boxRef, open, () => setOpen(false));
  const [manual, setManual] = useState(false);
  const [draft, setDraft] = useState<LetterRecipient>({ name: "", deptName: "", title: "", email: "", facilityName: "", phone: "" });
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (q.trim().length < 2) {
      setItems([]);
      return;
    }
    const t = setTimeout(() => {
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      fetch(`/api/approval/contacts?q=${encodeURIComponent(q.trim())}&limit=15`, { signal: ac.signal, cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => setItems(Array.isArray(d?.items) ? d.items : []))
        .catch(() => {});
    }, 160);
    return () => clearTimeout(t);
  }, [q]);

  const add = (r: LetterRecipient) => {
    if (!r.name.trim()) return;
    onChange([...list, r]);
    setQ("");
    setItems([]);
    setOpen(false);
  };

  return (
    <div className="flex flex-col gap-1.5">
      <span>
        <span className="cd-label-text">{label}</span>
        <span className="cd-hint ml-1.5">{hint}</span>
      </span>
      {list.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {list.map((r, i) => (
            <span key={i} className="cd-action inline-flex items-center gap-1.5 rounded-full border cd-border-c pl-2.5 pr-1.5 py-1 text-[12px] cd-text">
              <span className="font-semibold">{r.facilityName ? `${r.facilityName} · ` : ""}{r.name}{r.title ? ` ${r.title}` : ""}</span>
              <span className={r.email ? "cd-text-faint" : "text-[color:var(--cd-error)]"}>{r.email || "메일 없음"}</span>
              <button type="button" className="cd-text-faint hover:text-[color:var(--cd-error)]" onClick={() => onChange(list.filter((_, xi) => xi !== i))}>
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      <div ref={boxRef} className="relative">
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 cd-text-faint pointer-events-none" />
            <input
              className="cd-input w-full"
              style={{ paddingLeft: 36 }}
              placeholder="주소록 담당자 검색(성명·업체명 2자 이상)"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setOpen(true);
              }}
              onFocus={() => setOpen(true)}
            />
          </div>
          <button type="button" className="cd-btn rounded-lg border border-dashed cd-border-c px-2.5 py-2 text-[11px] cd-text-faint shrink-0" onClick={() => setManual((v) => !v)}>
            <Plus className="w-3 h-3 inline -mt-0.5" /> 직접 입력
          </button>
        </div>
        {open && items.length > 0 && (
          <div className="absolute z-20 mt-1 w-full rounded-lg border cd-border-c bg-[color:var(--cd-card)] shadow-[var(--cd-shadow-popover)] max-h-60 overflow-auto">
            {items.map((it) => (
              <button
                key={it.id}
                type="button"
                className="w-full text-left px-3 py-2 text-[12px] cd-text cd-row-hover flex items-center gap-2"
                onClick={() =>
                  add({
                    contactId: String(it.id),
                    name: it.personName,
                    deptName: it.departmentName ?? "",
                    title: it.title ?? "",
                    email: it.email ?? "",
                    phone: it.phone ?? "",
                    facilityName: it.facilityName ?? "",
                  })
                }
              >
                <span className="font-semibold truncate">{it.facilityName ?? "-"}</span>
                <span className="truncate">{it.departmentName ? `${it.departmentName} ` : ""}{it.personName}{it.title ? ` ${it.title}` : ""}</span>
                <span className={`ml-auto shrink-0 ${it.email ? "cd-text-faint" : "text-[color:var(--cd-error)]"}`}>{it.email ?? "메일 없음"}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {/* 직접 입력 — 2줄 배치. 한 줄에 5칸이면 각 칸이 좁아 입력값이 잘린다(2026-08-11 사용자 지적).
          1줄: 업체·부서·성명·직함 / 2줄: 메일주소·연락처 + 추가 버튼 */}
      {manual && (
        <div className="rounded-lg border border-dashed cd-border-c p-2.5 flex flex-col gap-1.5">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-1.5">
            <input className="cd-input" placeholder="업체/기관명" value={draft.facilityName ?? ""} onChange={(e) => setDraft({ ...draft, facilityName: e.target.value })} />
            <input className="cd-input" placeholder="부서" value={draft.deptName ?? ""} onChange={(e) => setDraft({ ...draft, deptName: e.target.value })} />
            <input className="cd-input" placeholder="성명 *" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            <input className="cd-input" placeholder="직함" value={draft.title ?? ""} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
          </div>
          <div className="flex items-center gap-1.5">
            <input className="cd-input flex-1" placeholder="메일주소" value={draft.email ?? ""} onChange={(e) => setDraft({ ...draft, email: e.target.value })} />
            <input className="cd-input flex-1" placeholder="연락처" value={draft.phone ?? ""} onChange={(e) => setDraft({ ...draft, phone: e.target.value })} />
            <button
              type="button"
              className="cd-btn cd-btn-primary rounded-lg px-3.5 py-2 text-[11px] shrink-0"
              onClick={() => {
                add(draft);
                setDraft({ name: "", deptName: "", title: "", email: "", facilityName: "", phone: "" });
                setManual(false);
              }}
            >
              추가
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function ProofPartyInputs({ label, value, onChange }: { label: string; value: ProofParty; onChange: (v: ProofParty) => void }) {
  return (
    <div className="rounded-lg border cd-border-c p-3 flex flex-col gap-1.5">
      <span className="cd-label-text">{label}</span>
      <input className="cd-input" placeholder="주소" value={value.address} onChange={(e) => onChange({ ...value, address: e.target.value })} />
      <div className="grid grid-cols-1 md:grid-cols-3 gap-1.5">
        <input className="cd-input" placeholder="회사/기관명" value={value.company} onChange={(e) => onChange({ ...value, company: e.target.value })} />
        <input className="cd-input" placeholder="사업자번호" value={value.bizNo} onChange={(e) => onChange({ ...value, bizNo: e.target.value })} />
        <input className="cd-input" placeholder="대표자 성명" value={value.representative} onChange={(e) => onChange({ ...value, representative: e.target.value })} />
      </div>
    </div>
  );
}

export function ApprovalLetterBoard() {
  const { theme } = useCdashTheme();
  const router = useRouter();
  const sp = useSearchParams();
  const editDocId = sp.get("docId");
  /** 계약 메뉴에서 "공문으로 발송"으로 넘어온 착수계·준공계 문서 id(D3 연계) */
  const deliverableId = sp.get("deliverable");

  const [docId, setDocId] = useState<string | null>(editDocId);
  const [subject, setSubject] = useState("");
  const [letterKind, setLetterKind] = useState<"general" | "proof">("general");
  const [recipients, setRecipients] = useState<LetterRecipient[]>([]);
  const [ccRefs, setCcRefs] = useState<LetterRecipient[]>([]);
  // 외부 참조(2026-09-14) — 수신 주체가 아닌 외부 업체·기관 담당자(메일 Cc 전용, 공문 표기 없음).
  const [extCcRefs, setExtCcRefs] = useState<LetterRecipient[]>([]);
  const [proofSender, setProofSender] = useState<ProofParty>(SENDER_PROOF);
  // 회사 표기(멀티 테넌트 MT-2) — KESI 는 상수 그대로. 다른 회사는 받으면 아직 KESI 기본값인 칸만 바꾼다.
  const brand = useCompanyBrand();
  const brandRef = useRef<CompanyBrand | null>(brand);
  brandRef.current = brand;
  const [proofReceiver, setProofReceiver] = useState<ProofParty>(EMPTY_PROOF);
  const [attachItems, setAttachItems] = useState<string[]>([]);
  const [stampOn, setStampOn] = useState(true);
  const [includeHwpx, setIncludeHwpx] = useState(false);
  // 하단 고정부 회사 주소 표기(2026-08-20 내부 의견) — 신규 작성은 표기가 기본,
  // 재편집 문서는 저장값을 따른다(값이 없던 과거 공문은 종전대로 미표기).
  const [includeAddress, setIncludeAddress] = useState(true);
  // 시행일 직접 지정(2026-09-11) — 발주처가 특정 일자를 요구하는 사례가 있다.
  // 빈 값이면 종전대로 결재 완료일(미승인 상태의 미리보기는 오늘).
  const [issueDate, setIssueDate] = useState("");
  const [contactPhone, setContactPhone] = useState(COMPANY_PHONE);
  const [contactEmail, setContactEmail] = useState(COMPANY_CONTACT_EMAIL);
  useEffect(() => {
    if (!brand || brand.tenantId === "kesi") return;
    setContactPhone((cur) => (cur === COMPANY_PHONE ? brand.phone : cur));
    setContactEmail((cur) => (cur === COMPANY_CONTACT_EMAIL ? brand.contactEmail : cur));
    setProofSender((cur) => (sameParty(cur, SENDER_PROOF) ? senderProofOf(brand) : cur));
  }, [brand]);
  const [freeLine, setLine] = useState<LineStep[]>([]);
  // 고정 결재선(335) — 강제 양식이면 결재선은 규칙 해석 결과로 고정된다(편집 불가, 서버도 같은 규칙으로 강제).
  const fixedLine = useFixedLine(LETTER_FORM_ID, FIXED_LINE_VALUES);
  const fixedSteps = useMemo(() => fixedLineToSteps(fixedLine.result), [fixedLine.result]);
  const line = fixedLine.locked ? fixedSteps : freeLine;
  const [watchers, setWatchers] = useState<Watcher[]>([]);
  const [presets, setPresets] = useState<LinePreset[]>([]);
  const [orgModal, setOrgModal] = useState<OrgTarget | null>(null);
  // 사전 검수(221) — 상신 전 공문(안)·첨부서류를 사내 검수자에게 보내 확인받는다.
  const [reviewOpen, setReviewOpen] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false); // 공문 불러오기 창(2026-11-26)
  const [busy, setBusy] = useState<"save" | "submit" | "preview" | null>(null);
  const [loading, setLoading] = useState(!!editDocId);
  // 레이아웃 미세조정(사용자 확정) — 미리보기 모달에서 조정, field_values 로 저장돼 발송본에 반영
  const [overrides, setOverrides] = useState<LetterLayoutOverrides>({});
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  // 수신처 간편 등록 모달 + 문서번호 표시 + 동봉 첨부
  const [facilityModal, setFacilityModal] = useState(false);
  const [docNo, setDocNo] = useState<string | null>(null); // 재편집 문서의 확정 번호
  const [nextNo, setNextNo] = useState<string | null>(null); // 신규 작성 시 채번 예정 번호
  // 공문번호 직접 지정(관리자) — 전사 런칭 전이라 사외에서 별도 발번된 공문이 섞인다.
  // 그 번호를 건너뛰고 다음 번호를 골라 쓰기 위한 예외 수단(건너뛴 번호는 결번으로 남고
  // 발송공문 탭의 '공문 이관 등록'으로 나중에 메운다).
  const [canAssign, setCanAssign] = useState(false);
  const [manualOn, setManualOn] = useState(false);
  const [manualSeq, setManualSeq] = useState("");
  const [manualCheck, setManualCheck] = useState<{ available: boolean; usedBy: string | null } | null>(null);
  const [gaps, setGaps] = useState<string[]>([]);
  const [fileAttachments, setFileAttachments] = useState<{ name: string; key: string; size: number }[]>([]);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  // 첨부 미리보기(2026-08-25) — 항목을 누르면 상신 전에도 내용을 확인한다(대금청구서 등).
  const [previewItem, setPreviewItem] = useState<DocAttachment | null>(null);
  // 첨부 순서 = 메일 동봉 순서 — 끌어서 바꾼다(2026-09-11 사용자 요청).
  const attachDrag = useDragOrder(fileAttachments, setFileAttachments);
  // 재편집 문서의 상태·반려 사유·삭제 권한(서버 판정) — 반려 배너와 기안 삭제 버튼 노출용.
  const [editMeta, setEditMeta] = useState<EditDocMeta | null>(null);
  // 대금청구서 작성 모달(2026-08-24) — 첨부서류 섹션에서 바로 생성해 첨부한다.
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  // 모달로 생성한 대금청구서 문서 id — 발송 완료 시 상태 역기록(deliverable_ids)에 합류.
  const [extraDeliverableIds, setExtraDeliverableIds] = useState<string[]>([]);
  // 임시저장 공문 목록(2026-08-24 사용자 요청) — 전자결재 홈까지 가지 않고 여기서 이어서 작성.
  const [letterDrafts, setLetterDrafts] = useState<
    Array<{ docId: string; title: string; status: string; docNo: string | null; updatedAt: string }>
  >([]);
  const [draftsOpen, setDraftsOpen] = useState(false);
  // 내부 참조자(Cc) 가 참조 메일을 받을 주소 기준 — 앱 전사 배포 전 기본은 개인 메일.
  const [internalCcTarget, setInternalCcTarget] = useState<"personal" | "company">("personal");
  const editorRef = useRef<HTMLDivElement>(null);
  const pendingHtmlRef = useRef<string | null>(null);

  // 하단 메일 표기 — 기본값은 접속 사용자의 메일함 주소, '직접 입력' 체크 시 자유 입력(사용자 확정)
  const [myEmail, setMyEmail] = useState<string | null>(null);
  const [emailManual, setEmailManual] = useState(false);

  // 채번 예정 번호(신규 작성) — 확정은 상신 시(allocateDocNo). 재편집 문서는 확정 번호 우선.
  useEffect(() => {
    fetch("/api/letters/next-no", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.nextNo) setNextNo(d.nextNo);
        setCanAssign(d?.canAssign === true);
        setGaps(Array.isArray(d?.gaps) ? d.gaps : []);
      })
      .catch(() => {});
    fetch("/api/mail/mailbox", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.address) setMyEmail(String(d.address));
      })
      .catch(() => {});
    // 내 임시저장(반려 포함) 공문 — box=draft 를 공문 양식으로 좁혀 목록화.
    fetch("/api/approval/docs?box=draft", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        const docs = Array.isArray(d?.docs) ? d.docs : [];
        setLetterDrafts(
          docs
            .filter((doc: { formId?: string }) => doc.formId === LETTER_FORM_ID)
            .map((doc: { docId: string; title?: string; status?: string; docNo?: string | null; updatedAt?: string }) => ({
              docId: String(doc.docId),
              title: String(doc.title ?? ""),
              status: String(doc.status ?? "draft"),
              docNo: doc.docNo ?? null,
              updatedAt: String(doc.updatedAt ?? ""),
            }))
        );
      })
      .catch(() => {});
  }, []);

  /** 임시저장 문서 열기 — 작성 중 내용이 있으면 유실 경고 후 이동. */
  const openDraftDoc = useCallback(
    (targetDocId: string) => {
      if (targetDocId === docId) return;
      const hasContent =
        subject.trim().length > 0 || (editorRef.current?.textContent ?? "").trim().length > 0;
      if (hasContent && !window.confirm("현재 화면에 작성 중인 내용은 저장되지 않습니다. 선택한 임시저장 공문을 열까요?")) return;
      window.location.href = `/approval/letter?docId=${encodeURIComponent(targetDocId)}`;
    },
    [docId, subject]
  );

  // 사용자 메일 도착 시 — 직접 입력 모드가 아니면 하단 메일 표기를 내 주소로.
  // 재편집 문서도 저장값이 내 주소와 같으면 자동 모드로 되돌린다.
  useEffect(() => {
    if (!myEmail) return;
    if (!emailManual && !editDocId) setContactEmail(myEmail);
    setContactEmail((cur) => {
      if (cur === myEmail) setEmailManual(false);
      return cur;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myEmail]);

  // 착수계·준공계 연계(D3) — 산출물 PDF 를 첨부로 등록하고 제목·본문·붙임·수신처를 채운다.
  // 본문이 정형화돼 있어 템플릿을 미리 넣어 두고, 사용자가 그대로 수정할 수 있다.
  useEffect(() => {
    if (!deliverableId || editDocId) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/contracts/deliverables/${encodeURIComponent(deliverableId)}/attach`, { method: "POST" });
        const d = await res.json();
        if (!res.ok) throw new Error(d?.error ?? "착수계·준공계를 불러오지 못했습니다.");
        if (cancelled) return;
        setSubject(d.subject ?? "");
        setAttachItems(Array.isArray(d.attachItems) ? d.attachItems : []);
        if (d.attachment?.key) {
          setFileAttachments((prev) => (prev.some((f) => f.key === d.attachment.key) ? prev : [...prev, d.attachment]));
        } else if (d.storageError) {
          alert(`착수계·준공계 PDF 보관에 실패해 자동 첨부되지 않았습니다. 파일을 직접 첨부해 주세요.\n(${d.storageError})`);
        }
        if (d.recipient?.name) {
          setRecipients((prev) => (prev.length ? prev : [{ name: String(d.recipient.name), address: d.recipient.address || undefined }]));
        }
        pendingHtmlRef.current = d.bodyHtml ?? "";
        if (editorRef.current) editorRef.current.innerHTML = d.bodyHtml ?? "";
      } catch (err) {
        alert((err as Error).message);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deliverableId]);

  // 재편집(임시저장/반려 문서) — field_values 복원
  useEffect(() => {
    if (!editDocId) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/approval/docs/${encodeURIComponent(editDocId)}`, { cache: "no-store" });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error ?? "문서를 불러오지 못했습니다.");
        if (cancelled) return;
        const d = data.doc;
        const v = (d.fieldValues ?? {}) as Partial<LetterFieldValues>;
        setEditMeta(toEditDocMeta(d));
        setDocNo(d.docNo ?? null);
        // 상신 전 임시저장인데 번호가 있으면 = 직접 지정해 둔 문서(자동 채번은 상신 시 부여)
        if (d.docNo && d.status === "draft") {
          const parsed = parseLetterNo(String(d.docNo));
          if (parsed) {
            setManualOn(true);
            setManualSeq(String(parsed.seq).padStart(5, "0"));
          }
        }
        setFileAttachments(Array.isArray(v.file_attachments) ? v.file_attachments : []);
        setSubject(d.title ?? "");
        setLetterKind(v.letter_kind === "proof" ? "proof" : "general");
        setRecipients(Array.isArray(v.recipients) ? v.recipients : []);
        setCcRefs(Array.isArray(v.cc_refs) ? v.cc_refs : []);
        setExtCcRefs(Array.isArray(v.ext_cc_refs) ? v.ext_cc_refs : []);
        if (v.proof_sender) setProofSender(v.proof_sender);
        if (v.proof_receiver) setProofReceiver(v.proof_receiver);
        setAttachItems(Array.isArray(v.attachments_list) ? v.attachments_list.map((a) => a.text) : []);
        setStampOn(v.stamp !== 0);
        setInternalCcTarget(v.internal_cc_target === "company" ? "company" : "personal");
        setIncludeHwpx(v.include_hwpx === 1);
        setIncludeAddress(v.include_address === 1);
        setIssueDate(ISO_DATE_RE.test(v.issue_date ?? "") ? (v.issue_date as string) : "");
        setOverrides(v.layout_overrides ?? {});
        setContactPhone(v.contact_phone || (brandRef.current?.phone ?? COMPANY_PHONE));
        setContactEmail(v.contact_email || (brandRef.current?.contactEmail ?? COMPANY_CONTACT_EMAIL));
        if (v.contact_email) setEmailManual(true); // 재편집 — 저장값 유지(내 메일 도착 후 판별은 아래 effect)
        pendingHtmlRef.current = v.body_html ?? "";
        if (editorRef.current) editorRef.current.innerHTML = v.body_html ?? "";
        setLine(
          (d.steps ?? []).map((s: { stepType: string; assigneeUserId: string; assigneeName: string | null; assigneePosition: string | null }) => ({
            stepType: s.stepType === "agree" ? "agree" : "approve",
            assigneeUserId: s.assigneeUserId,
            assigneeName: s.assigneeName ?? "",
            assigneePosition: s.assigneePosition,
          }))
        );
        setWatchers(
          (d.watchers ?? []).map((w: { userId: string; name: string | null; kind: string }) => ({
            userId: w.userId,
            name: w.name ?? "",
            kind: w.kind === "view" ? "view" : "ref",
          }))
        );
        // 회수 재작성 복귀(2026-08-19) — ?docId=&deliverable= 동시 진입: 준공계 작성 화면에서
        // 서류를 고쳐 돌아온 것이므로 첨부를 재생성본으로 교체한다. 제목·본문·수신처는
        // 사용자가 수정한 문서 값을 그대로 둔다(붙임 목록만 서류 구성에 맞춰 갱신).
        if (deliverableId) {
          const ar = await fetch(`/api/contracts/deliverables/${encodeURIComponent(deliverableId)}/attach`, { method: "POST" });
          const ad = await ar.json();
          if (!ar.ok) throw new Error(ad?.error ?? "착수계·준공계 첨부를 갱신하지 못했습니다.");
          if (cancelled) return;
          if (ad.attachment?.key) {
            setFileAttachments((prev) => [
              // 이전 산출물 제거 — 파일명 규약 "(착수계|준공계)….pdf"(generate.ts fileBase)
              ...prev.filter((f) => !/^\((착수계|준공계)\).*\.pdf$/i.test(f.name)),
              ad.attachment,
            ]);
          } else if (ad.storageError) {
            alert(`착수계·준공계 PDF 재생성에 실패했습니다. 파일을 직접 교체해 주세요.
(${ad.storageError})`);
          }
          if (Array.isArray(ad.attachItems) && ad.attachItems.length) setAttachItems(ad.attachItems);
        }
      } catch (err) {
        alert((err as Error).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editDocId]);

  // 에디터 마운트 후 본문 주입(재편집 로드가 먼저 끝난 경우)
  useEffect(() => {
    if (!loading && pendingHtmlRef.current != null && editorRef.current && !editorRef.current.innerHTML.trim()) {
      editorRef.current.innerHTML = pendingHtmlRef.current;
      pendingHtmlRef.current = null;
    }
  }, [loading]);

  // 결재선 프리셋 (ApprovalDraftBoard 이식)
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

  const saveAsPreset = async () => {
    if (line.length === 0) {
      alert("저장할 결재선이 없습니다.");
      return;
    }
    const name = window.prompt("결재선 프리셋 이름을 입력하세요.", "");
    if (name == null) return;
    try {
      const res = await fetch("/api/approval/line-presets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          steps: line.map((s) => ({ stepType: s.stepType, assigneeUserId: s.assigneeUserId, assigneeName: s.assigneeName, assigneePosition: s.assigneePosition })),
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

  /** 본문 에디터 커서 위치에 HTML 삽입(공문 관용구 버튼) — MailEditor 의 insertHTML 관행. */
  const insertBodyHtml = (html: string) => {
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    // 커서가 에디터 밖이면 끝으로 이동
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !el.contains(sel.anchorNode)) {
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
    document.execCommand("insertHTML", false, html);
  };

  const buildFieldValues = useCallback((): LetterFieldValues => {
    const values: LetterFieldValues = {
      letter_kind: letterKind,
      recipients,
      cc_refs: ccRefs,
      ...(extCcRefs.length ? { ext_cc_refs: extCcRefs } : {}),
      subject,
      body_html: editorRef.current?.innerHTML ?? "",
      attachments_list: attachItems.map((t, i) => ({ no: i + 1, text: t })).filter((a) => a.text.trim()),
      stamp: stampOn ? 1 : 0,
      include_hwpx: includeHwpx ? 1 : 0,
      include_address: includeAddress ? 1 : 0,
      ...(ISO_DATE_RE.test(issueDate) ? { issue_date: issueDate } : {}),
      contact_phone: contactPhone,
      contact_email: contactEmail,
      internal_cc_target: internalCcTarget,
    };
    if (letterKind === "proof") {
      values.proof_sender = proofSender;
      values.proof_receiver = proofReceiver;
    }
    if (fileAttachments.length) values.file_attachments = fileAttachments;
    // 첨부된 착수계·준공계·대금청구서 — 발송 완료 시 lib/letter/send.ts 가 이 목록으로 상태를 역기록한다
    const dlvIds = [...(deliverableId ? [deliverableId] : []), ...extraDeliverableIds];
    if (dlvIds.length) values.deliverable_ids = dlvIds;
    if (Object.values(overrides).some((v) => v !== undefined && v !== null)) {
      values.layout_overrides = overrides;
    }
    values.recipients_display = recipientsDisplay(values);
    values.letter_kind_display = letterKind === "proof" ? "내용증명" : "일반";
    return values;
  }, [letterKind, recipients, ccRefs, extCcRefs, subject, attachItems, stampOn, includeHwpx, includeAddress, issueDate, contactPhone, contactEmail, proofSender, proofReceiver, overrides, fileAttachments, deliverableId, extraDeliverableIds, internalCcTarget]);

  // 직접 지정 번호 — 연도는 채번 예정 번호(없으면 확정 번호/올해) 기준.
  const letterYear = (nextNo ?? docNo ?? "").slice(0, 4) || String(new Date().getFullYear());
  const manualNo = manualSeq.trim() ? formatLetterNo(letterYear, Number(manualSeq)) : "";
  // 상신 이력이 있는 문서(반려 후 재편집)는 번호가 이미 확정돼 바꿀 수 없다.
  const noLocked = !!docNo && editMeta?.status !== "draft";

  // 중복 확인 — 입력이 멎으면 서버에 조회(대장 + 결재 문서 doc_no 합집합).
  useEffect(() => {
    if (!manualOn || !manualNo) {
      setManualCheck(null);
      return;
    }
    const timer = setTimeout(() => {
      const qs = new URLSearchParams({ check: manualNo, year: letterYear });
      if (docId) qs.set("docId", docId);
      fetch(`/api/letters/next-no?${qs.toString()}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          setManualCheck(d?.check ?? null);
          if (Array.isArray(d?.gaps)) setGaps(d.gaps);
        })
        .catch(() => {});
    }, 350);
    return () => clearTimeout(timer);
  }, [manualOn, manualNo, letterYear, docId]);

  const persist = useCallback(
    // docIdOverride: 같은 턴에서 save 직후 submit 할 때 — setDocId 는 비동기라 클로저의
    // docId 가 아직 null 이어서 새 문서가 하나 더 생긴다(⚠이중 상신·채번 이중 소모 실사고).
    async (action: "save" | "submit", docIdOverride?: string): Promise<{ docId: string; docNo?: string | null }> => {
      const res = await fetch("/api/approval/docs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          docId: docIdOverride ?? docId,
          formId: LETTER_FORM_ID,
          title: subject,
          urgent: false,
          fieldValues: buildFieldValues(),
          line,
          watchers: watchers.map((w) => ({ userId: w.userId, kind: w.kind })),
          refDocId: null,
          // 관리자만 전달 — 지정 해제(빈 문자열)는 자동 채번으로 되돌린다는 뜻이다.
          manualDocNo: canAssign && !noLocked ? (manualOn ? manualNo : "") : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "저장 실패");
      setDocId(data.docId);
      // 착수계·준공계·대금청구서 연계(D3) — 계약 메뉴 이력에서 이 공문을 역참조할 수 있게 연결해 둔다
      for (const dlvId of [...(deliverableId ? [deliverableId] : []), ...extraDeliverableIds]) {
        void fetch(`/api/contracts/deliverables/${encodeURIComponent(dlvId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ letterDocId: data.docId }),
        }).catch(() => {});
      }
      return { docId: data.docId, docNo: data.docNo };
    },
    [docId, subject, buildFieldValues, line, watchers, deliverableId, extraDeliverableIds, canAssign, noLocked, manualOn, manualNo]
  );

  // 자동 저장(5분, 변화 있을 때만) — 본문은 contentEditable 이라 호출 시점에 buildFieldValues 로 읽는다
  const getSnapshot = useCallback(() => JSON.stringify({ v: buildFieldValues(), line, watchers }), [buildFieldValues, line, watchers]);
  const hasContent = useCallback(
    () => subject.trim().length > 0 || (editorRef.current?.textContent ?? "").trim().length > 0 || recipients.length > 0,
    [subject, recipients]
  );
  const autosaveSave = useCallback(() => persist("save"), [persist]);

  // 공문 불러오기(2026-11-26 사용자 요청) — 예전 공문의 제목·유형·수신처·참조·본문·붙임 목록·
  // 날인/동봉/주소 표기를 옮긴다. 문서번호·시행일·동봉 첨부파일·결재선·하단 연락처는 지금 화면 값을 둔다.
  // 레이아웃 미세조정은 예전 본문 길이에 맞춘 값이라 비운다(새 내용으로 A4 자동 맞춤).
  const applyCopySource = useCallback(
    (s: LetterCopySource) => {
      // 본문을 옮겨 두지 못한 과거 이관 공문(2026-12-22) — 제목·유형·수신처·참조만 바꾸고 쓰던 본문은 둔다
      if (s.titleOnly) {
        if (hasContent() && !window.confirm("작성 중인 제목·수신처·참조가 불러온 공문 내용으로 바뀝니다. 본문은 그대로 둡니다. 계속할까요?")) return;
        setSubject(s.subject);
        setLetterKind(s.letterKind);
        setRecipients(s.recipients);
        setCcRefs(s.ccRefs);
        setCopyOpen(false);
        return;
      }
      if (hasContent() && !window.confirm("작성 중인 제목·본문·수신처가 불러온 공문 내용으로 바뀝니다. 계속할까요?")) return;
      setSubject(s.subject);
      setLetterKind(s.letterKind);
      setRecipients(s.recipients);
      setCcRefs(s.ccRefs);
      setExtCcRefs(s.extCcRefs);
      setProofReceiver(s.letterKind === "proof" && s.proofReceiver ? s.proofReceiver : EMPTY_PROOF);
      setAttachItems(s.attachItems);
      setStampOn(s.stamp);
      setIncludeHwpx(s.includeHwpx);
      setIncludeAddress(s.includeAddress);
      setInternalCcTarget(s.internalCcTarget);
      setOverrides({});
      if (editorRef.current) editorRef.current.innerHTML = s.bodyHtml;
      else pendingHtmlRef.current = s.bodyHtml;
      setCopyOpen(false);
    },
    [hasContent]
  );
  const { lastSavedAt, lastError, markSaved } = useAutosave({ ready: !loading && busy == null, hasContent, getSnapshot, save: autosaveSave });

  const validate = useCallback((): string | null => {
    if (!subject.trim()) return "제목을 입력하세요.";
    if (recipients.length === 0) return "수신처(업체/기관)를 1건 이상 지정하세요.";
    if (!ccRefs.some((r) => (r.email ?? "").includes("@"))) return "참조 담당자에 메일주소가 1건 이상 필요합니다(승인 시 참조자 메일로 자동 발송).";
    // 외부 참조는 메일 Cc 로만 받으므로 주소가 없으면 의미가 없다 — 조용히 누락되지 않게 막는다.
    const noMailExt = extCcRefs.find((r) => !(r.email ?? "").includes("@"));
    if (noMailExt) return `외부 참조 ${noMailExt.name} 님의 메일주소가 없습니다. 주소를 입력하거나 목록에서 빼세요.`;
    const html = editorRef.current?.innerHTML ?? "";
    if (!html.replace(/<[^>]+>|&nbsp;/g, "").trim()) return "본문을 작성하세요.";
    if (letterKind === "proof" && (!proofReceiver.company.trim() || !proofReceiver.address.trim())) return "내용증명형은 수신 주소·회사명을 입력하세요.";
    const fixedBlock = fixedLineBlockMessage(fixedLine.result);
    if (fixedBlock) return fixedBlock;
    if (line.length === 0) return "결재선에 결재자를 1명 이상 추가하세요.";
    if (manualOn && !noLocked) {
      if (!parseLetterNo(manualNo)) return "공문번호 일련번호를 4~5자리 숫자로 입력하세요(예: 01036).";
      if (manualCheck && !manualCheck.available) return `이미 사용 중인 공문번호입니다 — ${manualCheck.usedBy}`;
    }
    return null;
  }, [subject, recipients, ccRefs, extCcRefs, letterKind, proofReceiver, line, manualOn, noLocked, manualNo, manualCheck, fixedLine.result]);

  /** 대금청구서 생성 완료 — 첨부에 추가하고, 비어 있는 제목·본문·붙임·수신처를 채운다. */
  const onPaymentCreated = useCallback(
    (r: PaymentRequestCreated) => {
      setPaymentModalOpen(false);
      setExtraDeliverableIds((prev) => (prev.includes(r.deliverableId) ? prev : [...prev, r.deliverableId]));
      if (r.attachment) {
        const att = r.attachment;
        setFileAttachments((prev) => (prev.some((f) => f.key === att.key) ? prev : [...prev, att]));
      } else if (r.storageError) {
        alert(`대금청구서 PDF 보관에 실패해 자동 첨부되지 않았습니다. 파일을 직접 첨부해 주세요.\n(${r.storageError})`);
      }
      if (!subject.trim() && r.subject) setSubject(r.subject);
      setAttachItems((prev) => (prev.length ? prev : r.attachItems));
      const editor = editorRef.current;
      if (editor && !editor.innerHTML.replace(/<[^>]+>|&nbsp;/g, "").trim() && r.bodyHtml) {
        editor.innerHTML = r.bodyHtml;
      }
      if (r.recipient?.name) {
        setRecipients((prev) => (prev.length ? prev : [{ name: r.recipient!.name, facilityName: r.recipient!.facilityName }]));
      }
    },
    [subject]
  );

  /** 동봉 첨부 업로드 — DnD/파일 선택 공용. 업로드 순서 = 발송 첨부 순서. */
  const uploadFiles = useCallback(async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (!list.length) return;
    // 결재자가 뷰어에서 열 수 없는 형식은 올리기 전에 막는다(서버도 같은 화이트리스트로 재검사).
    // 공문은 zip 도 받는다(2026-11-26) — 미리보기 없이 내려받아 확인한다.
    const rejected = list.filter((f) => !isAllowedAttachment(f.name, "letter"));
    if (rejected.length) {
      alert(`첨부할 수 없는 형식입니다 — ${rejected.map((f) => f.name).join(", ")}\n허용 형식: ${LETTER_ATTACHMENT_ALLOWED_TEXT}`);
      return;
    }
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append("scope", "letter");
      for (const f of list) fd.append("files", f);
      const res = await fetch("/api/approval/attachments", { method: "POST", body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? "첨부 업로드 실패");
      setFileAttachments((prev) => [...prev, ...(data.items ?? [])]);
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setUploading(false);
    }
  }, []);

  /** 미리보기 렌더 — 모달 iframe 에 표시. 조정값 변경 시 디바운스 자동 갱신. */
  const refreshPreview = useCallback(async () => {
    setBusy("preview");
    try {
      const res = await fetch("/api/letters/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fieldValues: buildFieldValues() }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error((data as { error?: string })?.error ?? "미리보기 생성 실패");
      }
      const fitted = res.headers.get("X-Letter-Fitted") !== "0";
      const blob = await res.blob();
      setPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return URL.createObjectURL(blob);
      });
      if (!fitted) alert("⚠ 본문이 A4 1장을 초과합니다(최소 폰트·간격 기준). 본문을 줄여야 상신할 수 있습니다.");
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setBusy(null);
    }
  }, [buildFieldValues]);

  const openPreview = useCallback(() => {
    setPreviewOpen(true);
    void refreshPreview();
  }, [refreshPreview]);

  // 미세조정 변경 → 미리보기 자동 갱신(600ms 디바운스, 모달 열려 있을 때만)
  useEffect(() => {
    if (!previewOpen) return;
    const t = setTimeout(() => void refreshPreview(), 600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overrides]);

  const send = useCallback(
    async (action: "save" | "submit") => {
      if (action === "submit") {
        const msg = validate();
        if (msg) {
          alert(msg);
          return;
        }
      }
      setBusy(action);
      try {
        if (action === "submit") {
          // 상신 전 A4 1장 fit 검증(서버 렌더) — 실패 시 차단
          const res = await fetch("/api/letters/preview", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ fieldValues: buildFieldValues() }),
          });
          if (res.ok && res.headers.get("X-Letter-Fitted") === "0") {
            alert("본문이 A4 1장을 초과합니다. 본문 분량을 줄인 뒤 다시 상신하세요.");
            return;
          }
        }
        // 항상 save 먼저 — 반환된 docId 를 이어지는 submit 에 명시 전달(이중 문서 생성 방지)
        const saved = await persist("save");
        markSaved();
        if (action === "save") {
          alert("임시저장되었습니다.");
          return;
        }
        const done = await persist("submit", saved.docId);
        alert(`상신되었습니다. 공문번호: ${done.docNo}\n결재 승인이 완료되면 참조자 메일로 자동 발송됩니다.`);
        router.push("/approval");
      } catch (err) {
        alert((err as Error).message);
      } finally {
        setBusy(null);
      }
    },
    [validate, persist, buildFieldValues, router]
  );

  return (
    <div className="cdash cd-fields-white flex h-full min-h-0 flex-col gap-5 p-4 md:p-5 rounded-lg" data-theme={theme}>
      <CdPageHeader
        icon={<FileText className="w-5 h-5" />}
        eyebrow="Approval · Official Letter"
        title="공문 작성"
        subtitle="결재 승인이 완료되면 자동 채번되어 참조 담당자 메일(받는 사람)로 PDF 공문이 발송되고, 외부 참조·사내 참조자는 참조(Cc)로 받습니다."
        actions={
          <div className="flex items-center gap-2">
            <AutosaveStatus lastSavedAt={lastSavedAt} lastError={lastError} />
            <button
              type="button"
              className="cd-btn rounded-lg border cd-border-c px-3 py-2 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
              disabled={busy != null || loading}
              onClick={() => setCopyOpen(true)}
              title="예전에 보낸 공문을 골라 제목·수신처·본문을 그대로 가져온 뒤 고쳐 씁니다"
            >
              <FolderOpen className="w-3.5 h-3.5" /> 공문 불러오기
            </button>
            <button
              type="button"
              className="cd-btn rounded-lg border cd-border-c px-3 py-2 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
              disabled={busy != null}
              onClick={() => send("save")}
              title="작성 중인 공문과 첨부파일을 임시저장합니다(상신 전, 나중에 이어서 작성). 5분마다 자동 저장됩니다"
            >
              <Save className="w-3.5 h-3.5" /> {busy === "save" ? "저장 중..." : "저장"}
            </button>
            <button
              type="button"
              className="cd-btn rounded-lg border cd-border-c px-3 py-2 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
              disabled={busy != null}
              onClick={() => setReviewOpen(true)}
              title="상신 전에 공문(안)과 첨부서류를 사내 검수자에게 보내 확인받습니다"
            >
              <ShieldCheck className="w-3.5 h-3.5" /> 사전 검수
            </button>
            <DeleteDraftButton docId={docId} meta={editMeta} label="공문 삭제" />
            <Link href="/approval" className="cd-btn rounded-lg border cd-border-c px-3 py-2 text-xs flex items-center gap-1.5">
              <ArrowLeft className="w-3.5 h-3.5" /> 전자결재 홈
            </Link>
          </div>
        }
      />

      {loading ? (
        <p className="text-sm cd-text-faint">불러오는 중입니다.</p>
      ) : (
        <>
        <div className="max-w-[1032px]">
          <RejectedBanner meta={editMeta} />
          {/* 임시저장 공문 목록(2026-08-24) — 전자결재 홈의 작성중/반려까지 가지 않고 바로 이어서 작성 */}
          {letterDrafts.length > 0 && (
            <div className="rounded-lg border cd-border-c cd-solid-bg px-3.5 py-2.5 mb-3 text-[12px]">
              <button
                type="button"
                className="flex items-center gap-1.5 font-semibold cd-text w-full text-left"
                onClick={() => setDraftsOpen((v) => !v)}
              >
                <Save className="w-4 h-4 cd-text-primary shrink-0" />
                임시저장 공문 {letterDrafts.length}건
                <span className="cd-text-faint font-normal">{draftsOpen ? "접기 ▲" : "펼쳐서 이어서 작성 ▼"}</span>
              </button>
              {draftsOpen && (
                <div className="mt-2 grid gap-1 max-h-56 overflow-y-auto">
                  {letterDrafts.map((d) => {
                    const current = d.docId === docId;
                    return (
                      <button
                        key={d.docId}
                        type="button"
                        disabled={current}
                        onClick={() => openDraftDoc(d.docId)}
                        className={
                          "flex items-center gap-2 rounded-lg border px-2.5 py-[9.5px] text-left hover:brightness-[0.98] " +
                          (current ? "border-[color:var(--cd-primary)]" : "cd-border-c")
                        }
                        // 상신 버튼 그라데이션을 아주 연하게 깐 태그 면(2026-09-14 사용자 요청)
                        style={{ background: "var(--cd-action-background-soft)" }}
                      >
                        <FileText className="w-3.5 h-3.5 cd-text-faint shrink-0" />
                        <span className="cd-text truncate flex-1">{d.title || "(제목 없음)"}</span>
                        {d.status === "rejected" && (
                          <span className="rounded-full px-1.5 py-0.5 text-[11px] cd-error-text border border-current shrink-0">반려</span>
                        )}
                        {d.docNo && <span className="font-mono text-[11px] cd-text-faint shrink-0">{d.docNo}</span>}
                        <span className="text-[11px] cd-text-faint shrink-0">{kstDate(d.updatedAt)}</span>
                        {current && <span className="text-[11px] cd-text-primary shrink-0">편집 중</span>}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
          {/* 회수 문서(수정 후 재발송, 2026-08-19) — 승인 공문을 회수하면 draft 인데 확정 번호가 있다 */}
          {editMeta?.status === "draft" && docNo && (
            <div className="rounded-lg border cd-border-c px-3.5 py-2.5 mb-3 text-[12px] cd-text flex items-center gap-2">
              <FileText className="w-4 h-4 cd-text-primary shrink-0" />
              회수된 공문입니다 — 내용을 수정해 재상신하면 <b className="font-mono mx-1">{docNo}</b> 번호 그대로, 재결재 승인 시 자동으로 재발송됩니다(발송 이력에 N차로 누적).
            </div>
          )}
        </div>
        <div className="flex flex-col xl:flex-row gap-4 items-start">
          {/* 좌: 공문 내용 — 폭은 전자결재 작성 양식(273mm)과 동일 수준(사용자 확정) */}
          <div className="cd-card rounded-lg p-5 flex-1 min-w-0 max-w-[1032px] flex flex-col gap-4">
            {/* 작성 중 공문번호 — 신규는 채번 예정 번호(상신 시 확정), 재편집은 확정 번호.
                관리자는 '번호 직접 지정'으로 사외 발번분을 건너뛴 번호를 고를 수 있다. */}
            <div className="flex items-center gap-2 rounded-lg border cd-border-c px-3.5 py-2 flex-wrap">
              <FileText className="w-4 h-4 cd-text-primary shrink-0" />
              {manualOn ? (
                <span className="text-[13px] cd-text flex items-center gap-1.5">
                  문서번호
                  <span className="font-mono cd-text-faint">
                    {letterYear}-{LETTER_RULE_KEY}-
                  </span>
                  <input
                    className="cd-input !w-[84px] font-mono text-center"
                    inputMode="numeric"
                    maxLength={5}
                    placeholder="01036"
                    value={manualSeq}
                    onChange={(e) => setManualSeq(e.target.value.replace(/\D/g, "").slice(0, 5))}
                  />
                </span>
              ) : (
                <span className="text-[13px] cd-text">
                  문서번호 <b className="font-mono">{docNo ?? nextNo ?? "조회 중..."}</b>
                </span>
              )}
              <CdHelp topic="letter.number" />
              {!docNo && !manualOn && (
                <span className="cd-hint">채번 예정 — 상신 시 확정됩니다(먼저 상신되는 문서가 이 번호를 가져갈 수 있음)</span>
              )}
              {manualOn &&
                (!manualNo ? (
                  <span className="cd-hint">사용할 번호를 입력하세요(자동 채번 예정: {nextNo ?? "-"})</span>
                ) : manualCheck == null ? (
                  <span className="text-[11px] cd-text-faint">중복 확인 중...</span>
                ) : manualCheck.available ? (
                  <span className="text-[11px] cd-success-text">사용 가능한 번호입니다</span>
                ) : (
                  <span className="text-[11px] cd-error-text">
                    이미 사용 중 — {manualCheck.usedBy}
                  </span>
                ))}
              {manualOn && gaps.length > 0 && (
                <span className="text-[11px] cd-text-faint" title="사외 발번 등으로 비어 있는 번호 — 발송공문 탭의 '공문 이관 등록'으로 메웁니다.">
                  결번 {gaps.slice(-6).join(", ")}
                  {gaps.length > 6 ? ` 외 ${gaps.length - 6}` : ""}
                </span>
              )}
              {canAssign && !noLocked && (
                <label
                  className="ml-auto flex items-center gap-1.5 text-[12px] cd-text cursor-pointer whitespace-nowrap"
                  title="사외에서 이미 사용된 공문번호를 건너뛰고 번호를 직접 지정합니다(관리자). 건너뛴 번호는 결번으로 남고 '공문 이관 등록'으로 나중에 메웁니다."
                >
                  <input
                    type="checkbox"
                    checked={manualOn}
                    onChange={(e) => {
                      setManualOn(e.target.checked);
                      if (e.target.checked && !manualSeq) setManualSeq((nextNo ?? "").slice(-5));
                    }}
                  />
                  번호 직접 지정
                </label>
              )}
            </div>
            <div className="flex items-center gap-4 flex-wrap">
              <div className="flex items-center gap-3">
                <span className="cd-label-text">공문 유형</span>
                {(
                  [
                    ["general", "일반"],
                    ["proof", "내용증명"],
                  ] as const
                ).map(([k, label]) => (
                  <label key={k} className="flex items-center gap-1.5 text-[13px] cd-text cursor-pointer">
                    <input type="radio" name="letterKind" checked={letterKind === k} onChange={() => setLetterKind(k)} /> {label}
                  </label>
                ))}
              </div>
              <label className="flex items-center gap-1.5 text-[12px] cd-text cursor-pointer" title="법인 인감 이미지를 대표이사 성명에 날인합니다. 실물 날인 발송 시 해제.">
                <input type="checkbox" checked={stampOn} onChange={(e) => setStampOn(e.target.checked)} />
                <Stamp className="w-3.5 h-3.5 cd-text-primary" /> 인감 날인
              </label>
              <label className="flex items-center gap-1.5 text-[12px] cd-text cursor-pointer" title="발송 메일에 PDF 외 HWPX 원본도 첨부합니다.">
                <input type="checkbox" checked={includeHwpx} onChange={(e) => setIncludeHwpx(e.target.checked)} /> HWPX 동봉
              </label>
              <label className="flex items-center gap-1.5 text-[12px] cd-text cursor-pointer" title="공문 하단 고정부(담당·시행·전화)에 회사 주소 한 줄을 넣습니다.">
                <input type="checkbox" checked={includeAddress} onChange={(e) => setIncludeAddress(e.target.checked)} /> 주소 표기
              </label>
              {/* 시행일 직접 지정(2026-09-11) — 비우면 결재 완료일이 들어간다. */}
              <label
                className="flex items-center gap-1.5 text-[12px] cd-text"
                title="공문 하단 '시행' 줄의 날짜입니다. 비워 두면 결재 완료일이 들어갑니다. 발주처가 특정 일자를 요구할 때만 지정하세요."
              >
                <span className="cd-label-text">시행일</span>
                <CdDateInput value={issueDate} onChange={setIssueDate} placeholder="자동(결재일)" style={{ width: 128 }} />
                {issueDate && (
                  <button type="button" className="cd-btn cd-text-faint text-[11px] underline" onClick={() => setIssueDate("")}>
                    자동으로
                  </button>
                )}
              </label>
            </div>

            <FacilityRecipientPicker
              list={recipients}
              onChange={(next) => {
                setRecipients(next);
                // 내용증명형 수신 정보 자동 채움 — 첫 수신처의 소재지·사업자번호
                const first = next[0];
                if (first && letterKind === "proof" && !proofReceiver.company.trim()) {
                  setProofReceiver({ company: first.name, address: first.address ?? "", bizNo: first.bizNo ?? "", representative: "" });
                }
              }}
              onNewFacility={() => setFacilityModal(true)}
            />
            <RecipientPicker label="참조" hint="담당자 표기 + 승인 완료 시 이 메일주소로 공문 발송(To)" list={ccRefs} onChange={setCcRefs} />
            {/* 외부 참조(2026-09-14) — EPC 공동 수행사 등 수신 주체가 아닌 외부 담당자. 공문 본문에는 찍히지 않는다. */}
            <RecipientPicker
              label="외부 참조"
              hint="수신처가 아닌 외부 업체·기관 담당자 — 공문에는 표기하지 않고 발송 메일만 참조(Cc)로 받습니다(선택)"
              list={extCcRefs}
              onChange={setExtCcRefs}
            />

            {letterKind === "proof" && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
                <ProofPartyInputs label="발신(당사)" value={proofSender} onChange={setProofSender} />
                <ProofPartyInputs label="수신(상대방)" value={proofReceiver} onChange={setProofReceiver} />
              </div>
            )}

            <label className="text-[11px] cd-text-faint flex flex-col gap-1">
              <span className="cd-label-text">제목</span>
              <input className="cd-input" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="예: ○○ 용역 기성금 청구 관련" />
            </label>

            <div className="flex flex-col gap-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span>
                  <span className="cd-label-text">본문</span>
                  <span className="cd-hint ml-1.5">A4 1장 기준으로 자동 조판됩니다(초과 시 폰트·간격 자동 축소, 그래도 넘치면 상신 불가)</span>
                </span>
                {/* 공문 관용구 빠른 삽입 — 정렬(아래=가운데·단위=오른쪽)이 규격대로 적용된 요소를 커서 위치에 넣는다 */}
                <span className="ml-auto flex items-center gap-1.5">
                  <button
                    type="button"
                    className="cd-btn rounded-lg border cd-border-c px-2.5 py-1 text-[11px] cd-text-faint"
                    title="'- 아 래 -' 관용구를 커서 위치에 삽입(가운데 정렬)"
                    onClick={() => insertBodyHtml('<div><br></div><div style="text-align:center">-&nbsp;&nbsp;아&nbsp;&nbsp;&nbsp;래&nbsp;&nbsp;-</div>')}
                  >
                    ＋ 아래 표기
                  </button>
                  <button
                    type="button"
                    className="cd-btn rounded-lg border cd-border-c px-2.5 py-1 text-[11px] cd-text-faint"
                    title="'단위 : 원 (VAT 별도)' 표기를 커서 위치에 삽입(오른쪽 정렬 — 표 바로 위에 두세요)"
                    onClick={() => insertBodyHtml('<div style="text-align:right">단위 : 원 (VAT 별도)</div>')}
                  >
                    ＋ 단위 표기
                  </button>
                </span>
              </div>
              <div className="rounded-lg border cd-border-c overflow-hidden">
                <MailEditor ref={editorRef} onInput={() => {}} minHeightPx={340} />
              </div>
            </div>

            {/* 붙임 목록 */}
            <div className="flex flex-col gap-1.5">
              <span>
                <span className="cd-label-text">붙임</span>
                <span className="cd-hint ml-1.5">번호는 자동 부여·일렬종대 정렬</span>
              </span>
              {attachItems.map((t, i) => (
                <div key={i} className="flex items-center gap-1.5">
                  <span className="text-[11px] font-mono cd-text-faint w-5 text-right">{i + 1}.</span>
                  <input
                    className="cd-input flex-1"
                    value={t}
                    placeholder="예: 대금청구서  1부"
                    onChange={(e) => setAttachItems((prev) => prev.map((x, xi) => (xi === i ? e.target.value : x)))}
                  />
                  <button type="button" className="cd-text-faint hover:text-[color:var(--cd-error)]" onClick={() => setAttachItems((prev) => prev.filter((_, xi) => xi !== i))}>
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
              <button type="button" className="cd-btn rounded-lg border border-dashed cd-border-c px-3 py-1.5 text-[11px] cd-text-faint self-start" onClick={() => setAttachItems((prev) => [...prev, ""])}>
                ＋ 붙임 추가
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              <label className="text-[11px] cd-text-faint flex flex-col gap-1">
                <span className="cd-label-text">하단 전화 표기</span>
                <input className="cd-input" value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} />
              </label>
              <label className="text-[11px] cd-text-faint flex flex-col gap-1">
                <span className="flex items-center gap-2">
                  <span className="cd-label-text">하단 메일 표기</span>
                  <span className="flex items-center gap-1 cd-text cursor-pointer" title="기본은 접속 계정의 메일 주소입니다">
                    <input
                      type="checkbox"
                      checked={emailManual}
                      onChange={(e) => {
                        setEmailManual(e.target.checked);
                        if (!e.target.checked && myEmail) setContactEmail(myEmail);
                      }}
                    />
                    직접 입력
                  </span>
                </span>
                <input
                  className="cd-input disabled:opacity-60"
                  value={contactEmail}
                  disabled={!emailManual}
                  onChange={(e) => setContactEmail(e.target.value)}
                />
              </label>
            </div>

            {/* 첨부서류 — 공문과 함께 참조자 메일로 순서대로 발송. 대금청구서는 여기서 바로 작성(2026-08-24). */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <span>
                  <span className="cd-label-text">첨부서류</span>
                  <span className="cd-hint ml-1.5">공문 PDF 뒤에 첨부 순서대로 메일에 동봉됩니다. 총 25MB 까지 파일로 직접 첨부되고, 초과분은 다운로드 링크(7일 유효)로 전환됩니다 (총 200MB 까지)</span>
                </span>
                <button
                  type="button"
                  className="rounded-lg border cd-border-c px-2.5 py-1.5 text-[11px] cd-text-muted hover:cd-soft-primary inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                  title="계약을 골라 대금청구서 PDF 를 만들어 이 공문에 첨부합니다"
                  onClick={() => setPaymentModalOpen(true)}
                >
                  <FileText className="w-3.5 h-3.5" /> 대금청구서 작성
                </button>
              </div>
              <span className="cd-hint">
                첨부할 수 있는 형식 — {LETTER_ATTACHMENT_ALLOWED_TEXT}. 압축 파일은 미리보기 없이 내려받아 확인합니다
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
                  <Plus className="w-5 h-5 cd-text-faint" />
                  <span className="text-[12px] cd-text">{uploading ? "업로드 중..." : "파일을 끌어다 놓거나 클릭해 선택"}</span>
                  <span className="text-[11px] cd-text-faint">대금청구서·준공계 등 동봉 서류</span>
                  <input
                    type="file"
                    multiple
                    accept={LETTER_ATTACHMENT_ACCEPT}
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
                        <span className="text-[11px] cd-text-faint shrink-0">{(f.size / 1024 / 1024).toFixed(2)}MB</span>
                        <button
                          type="button"
                          className="cd-text-faint hover:text-[color:var(--cd-error)]"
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

          {/* 우: 결재선(ApprovalDraftBoard 이식) */}
          <div className="cd-card rounded-lg p-5 w-full xl:w-[320px] shrink-0 flex flex-col gap-3">
            <h3 className="font-semibold cd-text text-sm flex items-center gap-2">
              <Users className="w-4 h-4 cd-text-primary" /> 결재선
              <span className="ml-auto text-[11px] font-normal cd-text-faint">기안 → 위에서 아래 순서</span>
            </h3>

            {fixedLine.result?.enforced ? (
              <FixedLineList result={fixedLine.result} />
            ) : (
            <>
            {presets.length > 0 && (
              <div className="flex flex-wrap items-center gap-1">
                <span className="text-[11px] cd-text-faint mr-0.5">불러오기</span>
                {presets.map((p) => (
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
                    onChange={(e) => setLine((prev) => prev.map((x, xi) => (xi === i ? { ...x, stepType: e.target.value as "agree" | "approve" } : x)))}
                  >
                    <option value="agree">합의</option>
                    <option value="approve">승인</option>
                  </select>
                  <span className="text-[13px] cd-text truncate flex-1">
                    {s.assigneeName}
                    {s.assigneePosition ? <span className="cd-text-faint text-[11px]"> {s.assigneePosition}</span> : null}
                  </span>
                  <button type="button" className="cd-text-faint hover:text-[color:var(--cd-error)]" title="제거" onClick={() => setLine((prev) => prev.filter((_, xi) => xi !== i))}>
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
            <div className="flex items-center gap-1.5">
              <button type="button" className="cd-btn rounded-lg border border-dashed cd-border-c px-3 py-2 text-xs cd-text-faint flex-1" onClick={() => setOrgModal("approve")}>
                ＋ 결재자 추가
              </button>
              <button type="button" className="cd-btn rounded-lg border cd-border-c px-2.5 py-2 text-[11px] cd-text-faint flex-1 flex items-center justify-center gap-1" onClick={saveAsPreset} title="현재 결재선·참조자를 프리셋으로 저장">
                <BookmarkPlus className="w-3.5 h-3.5" /> 프리셋 저장
              </button>
            </div>
            </>
            )}

            {/* 참조/열람자 */}
            <div className="border-t cd-border-c pt-3 flex flex-col gap-1.5">
              <h4 className="font-semibold cd-text text-[13px] flex items-center gap-1.5">
                <Eye className="w-3.5 h-3.5 cd-text-primary" /> 참조 · 열람
                <span className="ml-auto text-[11px] font-normal cd-text-faint">사내 참조(결재 시스템)</span>
              </h4>
              <p className="text-[11px] cd-text-faint leading-relaxed">
                여기에 지정한 사내 인원은 <b className="cd-text">발송 공문 메일을 참조(Cc)로 함께 받습니다.</b> 사내 공유가 필요한 인원을 추가하세요(선택).
              </p>
              <FixedWatcherNote formId={LETTER_FORM_ID} mailCc />
              {watchers.length === 0 ? null : (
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
                    <button type="button" className="cd-text-faint hover:text-[color:var(--cd-error)]" title="제거" onClick={() => setWatchers((prev) => prev.filter((_, xi) => xi !== i))}>
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
              )}
              <button type="button" className="cd-btn rounded-lg border border-dashed cd-border-c px-3 py-1.5 text-[11px] cd-text-faint" onClick={() => setOrgModal("ref")}>
                ＋ 참조/열람자 추가
              </button>
              {/* 참조 메일을 어느 주소로 받을지 — 앱 전사 배포 전에는 개인 메일이 기본(사용자 확정). */}
              {watchers.length > 0 && (
                <label className="text-[11px] cd-text-faint flex flex-col gap-1 mt-0.5">
                  <span className="cd-label-text">참조 메일 받을 주소</span>
                  <select
                    className="cd-select"
                    value={internalCcTarget}
                    onChange={(e) => setInternalCcTarget(e.target.value as "personal" | "company")}
                  >
                    <option value="personal">개인 메일 주소</option>
                    <option value="company">회사 메일</option>
                  </select>
                </label>
              )}
            </div>

            <div className="flex items-center gap-2 mt-1 flex-wrap">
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
                disabled={busy != null}
                onClick={openPreview}
                title="현재 내용을 A4 공문 PDF 로 미리보기 — 인감 위치·폰트·줄 간격 미세조정 가능"
              >
                <FileText className="w-3.5 h-3.5" /> {busy === "preview" ? "생성 중..." : "미리보기·조정"}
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
            <p className="text-[11px] cd-text-faint">승인 완료 시 공문번호 채번 → PDF/HWPX 생성 → 기안자 명의 메일 자동 발송 순으로 처리됩니다.</p>
          </div>
        </div>
        </>
      )}

      {/* 미리보기 + 레이아웃 미세조정 모달 — 조정값은 저장/상신 시 문서에 실려 발송본에 반영 */}
      {previewOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-4" style={{ background: "rgba(15,20,34,0.5)" }} onClick={() => setPreviewOpen(false)}>
          <div className="rounded-lg bg-[color:var(--cd-card)] shadow-[var(--cd-shadow-dialog)] w-full max-w-[1500px] h-[94vh] flex overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <div className="flex-1 min-w-0 bg-[color:var(--cd-surface)]">
              {previewUrl ? (
                <iframe title="공문 미리보기" src={previewUrl} className="w-full h-full" />
              ) : (
                <div className="flex items-center justify-center h-full cd-text-faint text-sm">미리보기 생성 중...</div>
              )}
            </div>
            <div className="w-[264px] shrink-0 border-l cd-border-c p-4 flex flex-col gap-3 overflow-auto">
              <div className="flex items-center">
                <h4 className="font-semibold cd-text text-[13px]">레이아웃 미세조정</h4>
                <button type="button" className="ml-auto cd-btn rounded-lg border cd-border-c p-1.5" onClick={() => setPreviewOpen(false)}>
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <p className="text-[11px] cd-text-faint">조정하면 미리보기가 자동 갱신됩니다. 조정값은 문서에 저장되어 승인 후 발송본(PDF·HWPX)에 동일 적용됩니다.</p>

              <div className="flex flex-col gap-1">
                <span>
                  <span className="cd-label-text">인감 위치</span>
                  <span className="cd-hint ml-1.5">기준: 성명 오른쪽 끝</span>
                </span>
                <div className="grid grid-cols-3 gap-1 w-[132px] self-center">
                  <span />
                  <button type="button" className="cd-btn rounded-lg border cd-border-c py-1 text-[11px]" onClick={() => setOverrides((o) => ({ ...o, stampDy: (o.stampDy ?? 0) + 2 }))}>▲</button>
                  <span />
                  <button type="button" className="cd-btn rounded-lg border cd-border-c py-1 text-[11px]" onClick={() => setOverrides((o) => ({ ...o, stampDx: (o.stampDx ?? 0) - 2 }))}>◀</button>
                  <span className="text-[11px] cd-text-faint self-center text-center">2pt</span>
                  <button type="button" className="cd-btn rounded-lg border cd-border-c py-1 text-[11px]" onClick={() => setOverrides((o) => ({ ...o, stampDx: (o.stampDx ?? 0) + 2 }))}>▶</button>
                  <span />
                  <button type="button" className="cd-btn rounded-lg border cd-border-c py-1 text-[11px]" onClick={() => setOverrides((o) => ({ ...o, stampDy: (o.stampDy ?? 0) - 2 }))}>▼</button>
                  <span />
                </div>
                <span className="text-[11px] cd-text-faint text-center">
                  가로 {overrides.stampDx ?? 0}pt · 세로 {overrides.stampDy ?? 0}pt
                  <button type="button" className="ml-1.5 underline" onClick={() => setOverrides((o) => ({ ...o, stampDx: undefined, stampDy: undefined }))}>초기화</button>
                </span>
              </div>

              <label className="text-[11px] font-semibold cd-text flex flex-col gap-1">
                <span className="cd-label-text">본문 글자 크기</span>
                <select
                  className="cd-select"
                  value={overrides.bodyFontPt ?? ""}
                  onChange={(e) => setOverrides((o) => ({ ...o, bodyFontPt: e.target.value ? Number(e.target.value) : undefined }))}
                >
                  <option value="">자동 (A4 1장 맞춤)</option>
                  {[9, 9.5, 10, 10.5, 11, 11.5, 12].map((v) => (
                    <option key={v} value={v}>{v}pt</option>
                  ))}
                </select>
              </label>

              <label className="text-[11px] font-semibold cd-text flex flex-col gap-1">
                <span className="cd-label-text">본문 줄 간격</span>
                <select
                  className="cd-select"
                  value={overrides.lineSpacingPct ?? ""}
                  onChange={(e) => setOverrides((o) => ({ ...o, lineSpacingPct: e.target.value ? Number(e.target.value) : undefined }))}
                >
                  <option value="">자동 (기본)</option>
                  {[140, 150, 160, 170, 180, 190, 200].map((v) => (
                    <option key={v} value={v}>{v}%</option>
                  ))}
                </select>
              </label>

              <label className="text-[11px] font-semibold cd-text flex flex-col gap-1">
                <span className="cd-label-text">서명줄 높이</span>
                <select
                  className="cd-select"
                  value={overrides.gapLevel ?? ""}
                  onChange={(e) => setOverrides((o) => ({ ...o, gapLevel: e.target.value === "" ? undefined : (Number(e.target.value) as 0 | 1 | 2) }))}
                >
                  <option value="">자동</option>
                  <option value="0">기본 위치</option>
                  <option value="1">아래로(간격 축소)</option>
                  <option value="2">최하단</option>
                </select>
              </label>

              <label className="text-[11px] font-semibold cd-text flex flex-col gap-1">
                <span className="cd-label-text">제목 글자 크기</span>
                <select
                  className="cd-select"
                  value={overrides.subjectPt ?? ""}
                  onChange={(e) => setOverrides((o) => ({ ...o, subjectPt: e.target.value ? Number(e.target.value) : undefined }))}
                >
                  <option value="">자동 (자간→크기 축소)</option>
                  {[8, 8.5, 9, 9.5, 10, 10.5, 11].map((v) => (
                    <option key={v} value={v}>{v}pt</option>
                  ))}
                </select>
              </label>

              <div className="flex items-center gap-1.5 mt-auto pt-2">
                <button type="button" className="cd-btn rounded-lg border cd-border-c px-3 py-2 text-xs flex-1" onClick={() => setOverrides({})}>
                  전체 초기화
                </button>
                <button type="button" className="cd-btn cd-btn-primary rounded-lg px-3 py-2 text-xs flex-1 disabled:opacity-50" disabled={busy === "preview"} onClick={() => void refreshPreview()}>
                  {busy === "preview" ? "갱신 중..." : "새로고침"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 사업장 간편 등록(수신처) — 영업 사업장 정보 신규 등록 이식 */}
      {paymentModalOpen && <PaymentRequestModal onClose={() => setPaymentModalOpen(false)} onCreated={onPaymentCreated} />}
      {previewItem && <AttachmentPreviewModal item={previewItem} onClose={() => setPreviewItem(null)} />}

      {facilityModal && (
        <QuickFacilityModal
          theme={theme}
          onClose={() => setFacilityModal(false)}
          onCreated={(r) => {
            setRecipients((prev) => [...prev, r]);
            if (letterKind === "proof" && !proofReceiver.company.trim()) {
              setProofReceiver({ company: r.name, address: r.address ?? "", bizNo: r.bizNo ?? "", representative: "" });
            }
          }}
        />
      )}

      {/* 사전 검수 요청(221) — 검수자 선택은 같은 조직도 트리 모달을 쓴다 */}
      {copyOpen && (
        <LetterCopyModal
          theme={theme}
          recipientNames={recipients.map((r) => r.name)}
          onClose={() => setCopyOpen(false)}
          onPick={applyCopySource}
        />
      )}
      <LetterReviewModal
        open={reviewOpen}
        onClose={() => setReviewOpen(false)}
        defaultTarget={internalCcTarget}
        onSaveDoc={async () => {
          if (!subject.trim()) throw new Error("제목을 입력한 뒤 검수 요청하세요.");
          const saved = await persist("save");
          return saved.docId;
        }}
      />

      {/* 조직도 선택 모달(공용) */}
      <OrgPickerModal
        open={orgModal != null}
        title={orgModal === "ref" ? "참조/열람자 추가 — 조직도에서 선택" : "결재자 추가 — 조직도에서 선택"}
        hint={orgModal === "ref" ? "인원을 클릭하면 참조/열람자로 추가됩니다." : "인원을 클릭하면 결재선 맨 뒤에 추가됩니다. 타입(합의/승인)은 목록에서 변경하세요."}
        onClose={() => setOrgModal(null)}
        onSelect={(emp) => {
          if (!orgModal) return;
          if (!emp.userId) {
            alert(`${emp.name} 님은 아직 계정이 연결되지 않아 지정할 수 없습니다.`);
            return;
          }
          const userId = emp.userId;
          if (orgModal === "ref") {
            setWatchers((prev) => (prev.some((w) => w.userId === userId) ? prev : [...prev, { userId, name: emp.name, kind: "ref" }]));
          } else {
            setLine((prev) =>
              prev.some((s) => s.assigneeUserId === userId)
                ? prev
                : [...prev, { stepType: "approve", assigneeUserId: userId, assigneeName: emp.name, assigneePosition: emp.positionName }]
            );
          }
        }}
      />
    </div>
  );
}

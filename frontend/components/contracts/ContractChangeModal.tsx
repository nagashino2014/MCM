"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Download, Loader2, X } from "lucide-react";
import { FacilityListingTag } from "@/components/facilities/FacilityListingTag";
import { CdHelp } from "@/components/cdash/CdHelp";
import { useToast } from "@/components/ui/Toast";
import { AutoDateInput } from "@/components/ui/AutoDateInput";
import { FileDropZone } from "@/components/ui/FileDropZone";
import { IndustryOptionsEditorButton, useContractIndustryOptions } from "@/components/contracts/IndustryOptionsEditor";
import { subtypesOf } from "@/lib/contracts/service-categories";
import { useContractServiceOptions } from "@/lib/contracts/use-contract-service-options";
import { RateCardEditor, type RateCardData, type RateCardRound } from "@/components/contracts/RateCardEditor";
import {
  createRateCard,
  roundStageOptions,
  upgradeRateCard,
  validPayments,
  type RateCardStageOption,
} from "@/lib/contracts/rate-card";
import {
  ORDERING_SUBJECT_OPTIONS,
  ORDERING_SUBJECT_SITE_DIRECT,
  ORDERING_SUBJECT_PARENT_CORP,
  ORDERING_SUBJECT_CONSIGNED_OPERATOR,
  resolveSiteDirectTarget,
  siteDirectMissMessage,
  TARGET_FACILITY_REQUIRED_MESSAGE,
  validateOrderingTargetFacility,
} from "@/lib/ieps/ordering-subject";

export interface ContractChangePayload {
  // milestoneId: 기존 단계의 식별자 — 단계명을 바꿔도 서버가 어느 단계인지 알 수 있게 함께 보낸다(없으면 신규 행).
  amounts: Array<{ milestoneId?: string; stageLabel: string; previousAmount: string; nextAmount: string }>;
  servicePeriod: { previous: string; next: string };
  paymentTerms: Array<{ stageLabel: string; previous: string; next: string }>;
  serviceCategory: {
    previousType: string;
    previousSubtype: string;
    previousIndustry: string;
    nextType: string;
    nextSubtype: string;
    nextIndustry: string;
    changed: boolean;
    previousPaymentMethod: string;
    nextPaymentMethod: string;
    targetFacilities: FacilitySearchItem[];
    orderingSubjectType: string;
  };
  closing: { completionDate: string; permitAcquiredAt: string; etc: string };
  termination: { terminatedAt: string; terminationReason: string; suspendedAt: string; suspensionReason: string };
  outsourcing: { outsourcingTitle: string; counterpartyName: string; serviceType: string; contractDate: string; endedAt: string; amount: string; memo: string };
  meta: { changedAt: string; enteredAt: string; memo: string };
}

interface ContractChangeModalProps {
  contractId: string;
  contractTitle: string;
  counterpartyName: string;
  counterpartyBusinessRegistrationNo?: string | null;
  /** 계약상대 사업장 ID — '대상사업장 본인'이면 이 사업장을 그대로 대상사업장으로 쓴다(2026-11-18) */
  counterpartyFacilityId?: string | null;
  contractDate: string | null;
  initialMilestones: Array<{ milestoneId?: string; stageLabel: string; amount: number; paymentTerms: string }>;
  initialServiceType: string;
  initialServiceSubtype: string;
  initialIndustryCategory: string;
  initialPaymentMethod: string;
  initialTargetFacilities: FacilitySearchItem[];
  initialOrderingSubjectType?: string | null;
  initialEndedAt: string | null;
  initialCurrentAmount: number | null;
  /** 변경계약 차수(278) — 차수 = 변경계약서 단위. '기존 차수 보완' 선택지로 쓴다. */
  amendments?: Array<{ amendmentId: string; roundNo: number; amendedAt: string | null }>;
  /** 계약 종류 — 'unit_price'(단가 계약)면 단가 계약 탭이 추가된다(2026-08-24). */
  contractKind?: string;
  onClose: () => void;
  onSaved: () => void;
}

type TabKey = "amount" | "period" | "terms" | "service" | "ratecard" | "outsourcing" | "lifecycle" | "closing";

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: "amount", label: "금액" },
  { key: "period", label: "용역기간" },
  { key: "terms", label: "지급조건" },
  { key: "service", label: "용역분류" },
  { key: "ratecard", label: "단가 계약" },
  { key: "outsourcing", label: "외주 용역" },
  { key: "lifecycle", label: "계약중지/해지" },
  { key: "closing", label: "준공일 및 기타" },
];

// '번역'은 2026-11-02 사용자 요청으로 제외(매입 계약 관리의 외주 분류와 맞춤).
const DEFAULT_OUTSOURCING_TYPES = ["도면 작성", "산업안전 관련", "측정/분석", "디자인"];
const DEFAULT_TERMINATION_REASONS = ["사업장 폐쇄", "허가대상 제외", "대금 미지급"];
const DEFAULT_SUSPENSION_REASONS = ["사업추진 유보", "가동 지연", "관련허가 지연", "대금 미지급"];
const PAYMENT_METHOD_OPTIONS = ["현금", "어음 : 1개월 이하", "어음 : 2개월 이하", "어음 : 2개월 이상"];

interface FacilitySearchItem {
  facilityId: string;
  companyName: string;
  businessRegistrationNo: string | null;
  siteAddress: string | null;
  integratedPermitTarget?: string | null;
  source?: string | null;
  isOther?: boolean;
}

export default function ContractChangeModal(props: ContractChangeModalProps) {
  const toast = useToast();
  const [activeTab, setActiveTab] = useState<TabKey>("amount");
  const [saving, setSaving] = useState(false);
  const [meta, setMeta] = useState({ changedAt: new Date().toISOString().slice(0, 10), enteredAt: new Date().toISOString().slice(0, 10), memo: "" });
  // 계약일은 원칙적으로 변경계약 대상이 아니지만, 신규 입력 시 오기재한 경우
  // 바로잡을 수 있도록 편집을 허용한다. 초기값과 달라진 경우에만 서버로 전송한다.
  const [contractDate, setContractDate] = useState(props.contractDate ?? "");
  // 계약명도 같은 원칙(2026-08-24 사용자 요청) — 오기재 정정용, 달라진 경우에만 전송.
  const [contractTitle, setContractTitle] = useState(props.contractTitle);
  const outsourcingFileRef = useRef<File | null>(null);
  const [outsourcingFileName, setOutsourcingFileName] = useState("");
  const [outsourcingTypes, setOutsourcingTypes] = useState(DEFAULT_OUTSOURCING_TYPES);
  const [terminationReasons, setTerminationReasons] = useState(DEFAULT_TERMINATION_REASONS);
  const [suspensionReasons, setSuspensionReasons] = useState(DEFAULT_SUSPENSION_REASONS);
  const [facilityQuery, setFacilityQuery] = useState("");
  const [facilityOptions, setFacilityOptions] = useState<FacilitySearchItem[]>([]);
  // 대상사업장을 고르지 못한 사유 — 알림은 금방 사라져 이유를 놓치므로 칸 아래에 남긴다(2026-12-29 제이오·제이씨케미칼)
  const [targetFacilityError, setTargetFacilityError] = useState("");
  const { industryOptions, setIndustryOptions } = useContractIndustryOptions();

  const [amounts, setAmounts] = useState(
    props.initialMilestones.map((m) => ({
      milestoneId: m.milestoneId,
      stageLabel: m.stageLabel,
      previousAmount: String(m.amount ?? ""),
      nextAmount: "",
    }))
  );
  const [servicePeriod, setServicePeriod] = useState({
    previous: props.initialEndedAt ?? "",
    next: "",
  });
  const [paymentTerms, setPaymentTerms] = useState(
    props.initialMilestones.map((m) => ({
      stageLabel: m.stageLabel,
      previous: m.paymentTerms ?? "",
      next: "",
    }))
  );
  const [serviceCategory, setServiceCategory] = useState({
    previousType: props.initialServiceType ?? "",
    previousSubtype: props.initialServiceSubtype ?? "",
    previousIndustry: props.initialIndustryCategory ?? "",
    nextType: "",
    nextSubtype: "",
    nextIndustry: "",
    changed: false,
    previousPaymentMethod: props.initialPaymentMethod ?? "",
    nextPaymentMethod: "",
    targetFacilities: props.initialTargetFacilities ?? [],
    orderingSubjectType: props.initialOrderingSubjectType ?? ORDERING_SUBJECT_OPTIONS[0].value,
  });
  const [closing, setClosing] = useState({ completionDate: "", permitAcquiredAt: "", etc: "" });
  const [amendmentFile, setAmendmentFile] = useState<File | null>(null);
  // 첨부 계약서 종류(2026-08-26 사용자 요청) — 계약 정보만 먼저 입력하고 원 계약서를 나중에
  // 올리는 경우가 있어 '누락'(원 계약서=contract)과 '변경'(변경계약서=amendment)을 고른다.
  // 기본값은 종전 동작인 변경계약서. 둘은 배타 선택이라 라디오로 둔다.
  const [amendmentDocType, setAmendmentDocType] = useState<"amendment" | "contract">("amendment");
  // 변경 구분(278) — 새 차수는 변경계약서를 올릴 때만 생긴다. 마지막 차수가 오늘 변경일이면
  // 같은 변경계약을 나눠 입력하는 중으로 보고 '기존 차수 보완'을 기본으로 둔다.
  const rounds = props.amendments ?? [];
  const lastRound = rounds.length ? rounds[rounds.length - 1] : null;
  const [changeMode, setChangeMode] = useState<"new" | "existing" | "correction">(() =>
    lastRound && lastRound.amendedAt === new Date().toISOString().slice(0, 10) ? "existing" : "correction"
  );
  const [targetAmendmentId, setTargetAmendmentId] = useState(lastRound?.amendmentId ?? "");
  const nextRoundNo = (lastRound?.roundNo ?? 0) + 1;
  const targetRoundNo = rounds.find((r) => r.amendmentId === targetAmendmentId)?.roundNo ?? null;
  const hasAmendmentUpload = !!amendmentFile && amendmentDocType === "amendment";
  // 변경계약서를 고르면 정정일 수 없다 — 새 차수로 옮긴다(기존 차수 보완은 그대로).
  useEffect(() => {
    if (hasAmendmentUpload && changeMode === "correction") setChangeMode("new");
  }, [hasAmendmentUpload, changeMode]);
  const [outsourcing, setOutsourcing] = useState({
    outsourcingTitle: "",
    counterpartyName: "",
    serviceType: DEFAULT_OUTSOURCING_TYPES[0],
    contractDate: "",
    endedAt: "",
    amount: "",
    memo: "",
  });
  const [lifecycle, setLifecycle] = useState({
    terminatedAt: "",
    terminationReason: DEFAULT_TERMINATION_REASONS[0],
    suspendedAt: "",
    suspensionReason: DEFAULT_SUSPENSION_REASONS[0],
  });

  // 발주처(계약상대 업체) 변경(2026-08-24) — 엑셀 임포트 오기재 정정용. 선택 시에만 전송.
  // 계약상대 변경 — 사업자번호도 함께 둬서 발주 주체 검증(소속 법인·모회사·위탁운영사)이 새 계약상대 기준으로 돈다(2026-11-18 포스코ESM→포스코)
  const [counterpartyChange, setCounterpartyChange] = useState<{ facilityId: string; name: string; businessRegistrationNo: string | null } | null>(null);
  const effectiveCounterpartyBrn = counterpartyChange ? counterpartyChange.businessRegistrationNo : props.counterpartyBusinessRegistrationNo ?? null;
  const [counterpartyQuery, setCounterpartyQuery] = useState("");
  const [counterpartyOptions, setCounterpartyOptions] = useState<FacilitySearchItem[]>([]);
  useEffect(() => {
    const q = counterpartyQuery.trim();
    if (q.length < 2) {
      setCounterpartyOptions([]);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q, limit: "10", sort: "name" });
        const res = await fetch(`/api/facilities?${params.toString()}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) return;
        const json = (await res.json()) as { items?: FacilitySearchItem[] };
        setCounterpartyOptions(json.items ?? []);
      } catch {
        if (!controller.signal.aborted) setCounterpartyOptions([]);
      }
    }, 160);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [counterpartyQuery]);

  // 계약 종류 변경(2026-08-26 사용자 요청) — 일반 계약으로 등록했으나 실제로는 단가 계약(용역
  // 진행에 따라 기성 추가 발생)인 건이 있어 변경계약에서 바로잡는다. 단가로 바꾸면 '단가 계약'
  // 탭이 즉시 나타나고, 저장 시 contract_kind 가 갱신된다.
  const [contractKind, setContractKind] = useState<"standard" | "unit_price">(
    props.contractKind === "unit_price" ? "unit_price" : "standard"
  );
  // 단가 계약(2026-08-24) — 단가 기준표를 여기서도 수정한다. 저장 시 변경분만 PUT.
  const isUnitPrice = contractKind === "unit_price";
  const [rateCard, setRateCard] = useState<RateCardData>(() => createRateCard());
  const rateLoadedJson = useRef<string>("");
  useEffect(() => {
    if (!isUnitPrice) return;
    let alive = true;
    fetch(`/api/contracts/${encodeURIComponent(props.contractId)}/rate-card`, { cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) return;
        const d = (await r.json()) as { card?: unknown; items?: unknown };
        const card = upgradeRateCard(d.card ?? d.items);
        if (alive) {
          setRateCard(card);
          rateLoadedJson.current = JSON.stringify(card);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.contractId, isUnitPrice]);

  // 단가 계약 내역서 PDF(2026-10-16 사용자 요청) — 화면에 보이는 단가표 그대로(저장 전 변경 포함) 내려받는다.
  const [rateCardPdfBusy, setRateCardPdfBusy] = useState(false);
  const downloadRateCardPdf = async () => {
    setRateCardPdfBusy(true);
    try {
      const res = await fetch(`/api/contracts/${encodeURIComponent(props.contractId)}/rate-card/pdf`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ card: rateCard, unsaved: JSON.stringify(rateCard) !== rateLoadedJson.current }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error((body as { error?: string })?.error ?? "HTTP " + res.status);
      }
      const blob = await res.blob();
      const m = /filename\*=UTF-8''([^;]+)/i.exec(res.headers.get("content-disposition") ?? "");
      let fileName = "단가표.pdf";
      try {
        if (m) fileName = decodeURIComponent(m[1]);
      } catch {
        // 헤더 파일명이 깨졌으면 기본 이름으로 받는다
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      toast.show("단가표 PDF 생성 실패: " + (err as Error).message, "error");
    } finally {
      setRateCardPdfBusy(false);
    }
  };

  /** 단가 기준표를 서버에 저장(변경된 경우만). 차수 단계 추가·모달 저장 양쪽에서 쓴다. */
  const saveRateCardIfDirty = async () => {
    const json = JSON.stringify(rateCard);
    if (json === rateLoadedJson.current) return;
    const res = await fetch(`/api/contracts/${encodeURIComponent(props.contractId)}/rate-card`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ card: rateCard }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error((body as { error?: string })?.error ?? "단가 기준표 저장 실패");
    }
    rateLoadedJson.current = json;
  };

  /**
   * 차수 파생 단계(선급금/준공금)를 청구·수금 단계로 즉시 추가(2026-08-25).
   * 삼성전기식 "N차 변경" 추가 발주 대응 — 단가표를 먼저 저장한 뒤 마일스톤을 생성하고,
   * 금액 탭에 증액분을 채워 저장 시 계약금액(변경 합계)에 반영되게 한다.
   */
  const addRoundStages = async (round: RateCardRound, stages: RateCardStageOption[]) => {
    if (!stages.length) {
      toast.show("이 차수에서 파생할 단계가 없습니다(소계 0원).", "error");
      return;
    }
    const existing = new Set([
      ...props.initialMilestones.map((m) => m.stageLabel.trim()),
      ...amounts.map((a) => a.stageLabel.trim()),
    ]);
    const fresh = stages.filter((s) => !existing.has(s.label.trim()));
    if (!fresh.length) {
      toast.show("이미 같은 이름의 단계가 있습니다. 차수명을 확인하세요.", "error");
      return;
    }
    try {
      await saveRateCardIfDirty();
      // 단계 생성은 아래 변경 이벤트 한 번으로 한다(2026-10-15) — 단계 추가 API 를 먼저 부르면 그 API 가 계약금액을
      // 단계 합으로 올려 버려 이벤트의 증감이 0 이 되고, 변경계약 차수의 수주(변경계약일 귀속)가 비었다.
      // changes route 가 milestoneId 없는 새 행을 단계로 INSERT 하고 계약금액·증감을 함께 기록한다.
      // 금액 탭 반영 — 변경 합계(newCurrentAmount)는 변경 금액 입력분의 합이므로,
      // 기존 행의 변경 금액이 비어 있으면 기존 금액을 채워 합계가 축소되지 않게 한다.
      const nextAmounts = [
        ...amounts.map((a) => (a.nextAmount === "" ? { ...a, nextAmount: a.previousAmount } : a)),
        ...fresh.map((s) => ({ milestoneId: undefined, stageLabel: s.label, previousAmount: "", nextAmount: String(s.amount) })),
      ];
      const nextTerms = [...paymentTerms, ...fresh.map((s) => ({ stageLabel: s.label, previous: "", next: "" }))];
      setAmounts(nextAmounts);
      setPaymentTerms(nextTerms);
      // 새 변경계약(N+1차)은 변경계약서를 올려야 차수가 생긴다 — 저장 때 차수와 함께 단계를 만든다.
      if (changeMode === "new") {
        toast.show(
          `${round.label || "차수"}의 단계 ${fresh.length}건을 금액 탭에 넣었습니다. 저장하면 ${nextRoundNo}차 변경계약으로 함께 반영됩니다.`,
          "success"
        );
        return;
      }
      // 계약금액 즉시 갱신(2026-08-25) — 단계는 위에서 이미 생성됐으므로, 모달 저장을 누르지
      // 않고 닫아도 밀레스톤 합과 계약금액이 어긋나지 않게 변경 이벤트를 여기서 바로 커밋한다
      // (삼성전기 1차 재추가 +30만원 미반영 실사례). 이후 모달 저장은 delta 0 이벤트라 무해.
      const prevTotal = amounts.reduce((acc, a) => acc + (Number(a.previousAmount) || 0), 0);
      const nextTotal = nextAmounts.reduce((acc, a) => acc + (Number(a.nextAmount) || 0), 0);
      {
        const commitRes = await fetch(`/api/contracts/${encodeURIComponent(props.contractId)}/changes`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            changedAt: meta.changedAt || new Date().toISOString().slice(0, 10),
            previousAmount: prevTotal || null,
            deltaAmount: prevTotal ? nextTotal - prevTotal : null,
            newCurrentAmount: nextTotal,
            detail: `${round.label || "차수"} 청구·수금 단계 추가(단가 차수표 자동 반영)`,
            // 기존 변경 차수를 보완하는 중이면 그 차수에 묶는다(새 차수는 변경계약서 업로드로만 생긴다).
            ...(changeMode === "existing" && targetAmendmentId ? { amendmentId: targetAmendmentId } : {}),
            payload: {
              amounts: nextAmounts,
              servicePeriod,
              paymentTerms: nextTerms,
              serviceCategory,
              closing,
              termination: lifecycle,
              outsourcing,
              meta,
            },
            changedFields: ["amounts"],
          }),
        });
        if (!commitRes.ok) {
          const body = await commitRes.json().catch(() => ({}));
          throw new Error(
            ((body as { error?: string })?.error ?? "단계 추가 실패") +
              " — 금액 탭에 들어간 단계는 저장할 때 다시 반영됩니다."
          );
        }
      }
      toast.show(
        `${round.label || "차수"}의 단계 ${fresh.length}건이 추가되고 계약금액이 ${nextTotal.toLocaleString()}원으로 갱신되었습니다.`,
        "success"
      );
    } catch (err) {
      toast.show("단계 추가 실패: " + (err as Error).message, "error");
    }
  };

  // 변경 대분류에 따라 세분류 옵션이 갈린다(신규 계약 모달과 동일 체계). 원천은 관리자 설정 '용역 분류'(348, 사용 중 항목만).
  const { options: serviceOptions } = useContractServiceOptions();
  const nextSubtypeOptions = useMemo(
    () => subtypesOf(serviceOptions, serviceCategory.nextType),
    [serviceOptions, serviceCategory.nextType]
  );

  const newCurrentAmount = useMemo(() => {
    // 계약금액 = 단계 합 원칙(신규 계약 모달과 동일, 2026-08-25) — 변경 금액이 빈 행은
    // 기존 금액 유지로 간주해 합산한다. 종전에는 입력된 행만 합산해, 일부만 입력하면
    // 합계가 축소되고 전부 비우면 계약금액이 갱신되지 않아 밀레스톤 합과 어긋났다
    // (삼성전기 잔액 -30만원 실사례 — 단계 금액은 맞는데 계약금액만 낡은 값).
    const total = amounts.reduce((acc, item) => acc + (Number(item.nextAmount || item.previousAmount) || 0), 0);
    if (total > 0) return total;
    return null;
  }, [amounts]);

  const previousAmountTotal = useMemo(
    () => amounts.reduce((acc, item) => acc + (Number(item.previousAmount) || 0), 0),
    [amounts]
  );

  useEffect(() => {
    const q = facilityQuery.trim();
    if (q.length < 2) {
      setFacilityOptions([]);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({
          q,
          limit: "10",
          sort: "name",
        });
        const res = await fetch(`/api/facilities?${params.toString()}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) return;
        const json = (await res.json()) as { items?: FacilitySearchItem[] };
        setFacilityOptions(json.items ?? []);
      } catch {
        if (!controller.signal.aborted) setFacilityOptions([]);
      }
    }, 160);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [facilityQuery]);

  // 발주 주체 = 대상사업장 본인: 대상사업장 = 계약상대 사업장 자신. 계약상대를 이 창에서 바꿨으면 새 계약상대를 쓴다.
  // 계약상대 사업장이 없거나 지워졌으면 사업자번호로 찾는다(resolveSiteDirectTarget, 2026-11-18 — 지워진 중복 사업장 때문에
  // 번호 검색이 빗나간 씨제이제일제당 진천공장 사례).
  const siteDirectFacilityId = counterpartyChange?.facilityId ?? props.counterpartyFacilityId ?? null;
  const siteDirectBrn = effectiveCounterpartyBrn;
  const siteDirectName = counterpartyChange?.name ?? props.counterpartyName;
  useEffect(() => {
    if (serviceCategory.orderingSubjectType !== ORDERING_SUBJECT_SITE_DIRECT) return;
    const brn = (siteDirectBrn ?? "").replace(/[^0-9]/g, "");
    if (!siteDirectFacilityId && !brn) return;
    const current = serviceCategory.targetFacilities.length === 1 ? serviceCategory.targetFacilities[0] : null;
    const alreadyMatched = current
      ? siteDirectFacilityId
        ? current.facilityId === siteDirectFacilityId
        : (current.businessRegistrationNo ?? "").replace(/[^0-9]/g, "") === brn
      : false;
    if (alreadyMatched) return;
    const controller = new AbortController();
    (async () => {
      try {
        const { match, counterpartyDeleted } = await resolveSiteDirectTarget(siteDirectFacilityId, siteDirectBrn, siteDirectName, controller.signal);
        if (match) {
          setServiceCategory((prev) => ({ ...prev, targetFacilities: [match] }));
        } else {
          setServiceCategory((prev) => ({ ...prev, targetFacilities: [] }));
          toast.show(siteDirectMissMessage(counterpartyDeleted), "error");
        }
      } catch {
        if (!controller.signal.aborted) {
          /* 네트워크 오류는 무시 */
        }
      }
    })();
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serviceCategory.orderingSubjectType, siteDirectFacilityId, siteDirectBrn]);

  // 발주 주체 구분별 대상사업장 추가(소속 법인·모회사 / 위탁운영사는 검증 후 추가).
  const addTargetFacility = async (facility: FacilitySearchItem) => {
    if (
      serviceCategory.orderingSubjectType === ORDERING_SUBJECT_PARENT_CORP ||
      serviceCategory.orderingSubjectType === ORDERING_SUBJECT_CONSIGNED_OPERATOR
    ) {
      try {
        const res = await fetch(`/api/facilities/${encodeURIComponent(facility.facilityId)}`, { cache: "no-store" });
        if (!res.ok) throw new Error("HTTP " + res.status);
        const facilityDetail = await res.json();
        const result = validateOrderingTargetFacility(
          serviceCategory.orderingSubjectType,
          facilityDetail,
          effectiveCounterpartyBrn
        );
        if (!result.ok) {
          setTargetFacilityError(`${facility.companyName}: ${result.message ?? "대상사업장 검증에 실패했습니다."}`);
          return;
        }
      } catch (err) {
        setTargetFacilityError("대상사업장 검증 실패: " + (err as Error).message);
        return;
      }
    }
    setTargetFacilityError("");
    setServiceCategory((prev) => ({ ...prev, targetFacilities: [...prev.targetFacilities, facility] }));
    setFacilityQuery("");
  };

  const submit = async () => {
    if (changeMode === "new" && !hasAmendmentUpload) {
      toast.show(`새 차수(${nextRoundNo}차)는 변경계약서 PDF가 있어야 합니다. '준공일 및 기타' 탭에서 첨부해 주세요.`, "error");
      setActiveTab("closing");
      return;
    }
    if (changeMode === "existing" && !targetAmendmentId) {
      toast.show("보완할 변경 차수를 골라 주세요.", "error");
      return;
    }
    // 검색어만 넣고 고르지 않았거나 발주 주체를 바꿔 비워진 채로 저장하면 기존 대상사업장이 지워진다.
    if (
      serviceCategory.orderingSubjectType !== ORDERING_SUBJECT_SITE_DIRECT &&
      serviceCategory.targetFacilities.length === 0 &&
      (facilityQuery.trim() || (props.initialTargetFacilities ?? []).length > 0)
    ) {
      setTargetFacilityError((prev) => prev || TARGET_FACILITY_REQUIRED_MESSAGE);
      toast.show("대상사업장이 선택되지 않아 저장하지 않았습니다.", "error");
      setActiveTab("service");
      return;
    }
    setSaving(true);
    try {
      let nextServiceCategory = serviceCategory;
      if (
        serviceCategory.orderingSubjectType === ORDERING_SUBJECT_SITE_DIRECT &&
        serviceCategory.targetFacilities.length === 0
      ) {
        const { match, counterpartyDeleted } = await resolveSiteDirectTarget(siteDirectFacilityId, siteDirectBrn, siteDirectName);
        if (!match) {
          toast.show(siteDirectMissMessage(counterpartyDeleted), "error");
          setSaving(false);
          return;
        }
        nextServiceCategory = { ...serviceCategory, targetFacilities: [match] };
        setServiceCategory(nextServiceCategory);
      }

      // 단가 차수표에는 있지만 아직 청구·수금 단계로 옮겨지지 않은 차수(2026-10-14 사용자 리포트 —
      // 에이에스이코리아 '변경허가1호(재검토)' 차수를 넣고 저장만 눌러 단계·계약금액이 그대로였다).
      // 차수 단계는 '청구·수금 단계로 추가' 버튼으로만 만들어졌으므로, 저장 시 남은 차수를 확인받아
      // 금액 행으로 함께 보낸다 — changes route 가 milestoneId 없는 새 행을 단계로 INSERT 한다.
      let effAmounts = amounts;
      let effPaymentTerms = paymentTerms;
      let addedStageCount = 0;
      if (isUnitPrice) {
        const pending = pendingRoundStages(rateCard, amounts.map((a) => a.stageLabel));
        if (pending.length) {
          const list = pending
            .map(({ round, stages }) =>
              `· ${round.label.trim() || "차수"}: ` + stages.map((st) => `${st.label} ${st.amount.toLocaleString()}원`).join(", ")
            )
            .join("\n");
          const ok = window.confirm(
            `단가 차수표에 아직 청구·수금 단계로 추가되지 않은 차수가 있습니다.\n${list}\n\n` +
              "[확인] 이 단계를 함께 추가하고 계약금액에 반영합니다.\n[취소] 단계 없이 나머지 변경 내용만 저장합니다."
          );
          if (ok) {
            const fresh = pending.flatMap((p) => p.stages);
            addedStageCount = fresh.length;
            effAmounts = [
              ...amounts,
              ...fresh.map((st) => ({ milestoneId: "", stageLabel: st.label, previousAmount: "", nextAmount: String(st.amount) })),
            ];
            effPaymentTerms = [...paymentTerms, ...fresh.map((st) => ({ stageLabel: st.label, previous: "", next: "" }))];
          }
        }
      }
      // 계약금액 = 단계 합(newCurrentAmount 와 같은 규칙) — 위에서 추가한 차수 단계까지 포함해 다시 계산한다.
      const prevTotal = effAmounts.reduce((acc, item) => acc + (Number(item.previousAmount) || 0), 0);
      const nextTotalRaw = effAmounts.reduce((acc, item) => acc + (Number(item.nextAmount || item.previousAmount) || 0), 0);
      const nextTotal = nextTotalRaw > 0 ? nextTotalRaw : null;

      const payload: ContractChangePayload = {
        amounts: effAmounts,
        servicePeriod,
        paymentTerms: effPaymentTerms,
        serviceCategory: nextServiceCategory,
        closing,
        termination: lifecycle,
        outsourcing,
        meta,
      };
      const changedFields: string[] = [];
      const initialFacilityKey = props.initialTargetFacilities.map((item) => item.facilityId).sort().join("|");
      const nextFacilityKey = nextServiceCategory.targetFacilities.map((item) => item.facilityId).sort().join("|");
      if (effAmounts.some((a) => a.nextAmount !== "")) changedFields.push("amounts");
      if (servicePeriod.next) changedFields.push("servicePeriod");
      if (effPaymentTerms.some((t) => t.next !== "")) changedFields.push("paymentTerms");
      if (nextServiceCategory.changed || nextServiceCategory.nextType || nextServiceCategory.nextSubtype || nextServiceCategory.nextIndustry) changedFields.push("serviceCategory");
      if (nextServiceCategory.nextPaymentMethod) changedFields.push("paymentMethod");
      if (initialFacilityKey !== nextFacilityKey) changedFields.push("targetFacilities");
      const initialOrderingSubjectType = props.initialOrderingSubjectType ?? "";
      const orderingSubjectChanged = nextServiceCategory.orderingSubjectType !== initialOrderingSubjectType;
      if (orderingSubjectChanged) changedFields.push("orderingSubjectType");
      if (closing.completionDate || closing.permitAcquiredAt || closing.etc) changedFields.push("closing");
      if (lifecycle.terminatedAt || lifecycle.suspendedAt) changedFields.push("termination");
      if (outsourcing.outsourcingTitle) changedFields.push("outsourcing");
      const contractDateChanged = contractDate !== (props.contractDate ?? "");
      if (contractDateChanged) changedFields.push("contractDate");
      const contractTitleChanged =
        contractTitle.trim().length > 0 && contractTitle.trim() !== props.contractTitle.trim();
      if (contractTitleChanged) changedFields.push("contractTitle");

      // 변경계약 저장 요청 본문. 계약 테이블을 갱신하는 필드는 "실제로 새 값이
      // 입력된 항목만" 포함한다. 빈 값/ null 을 보내면 서버(changes route)가
      // 기존 값을 null 로 덮어써 데이터가 유실되므로, 미입력 항목은 키 자체를 생략한다.
      const requestBody: Record<string, unknown> = {
        changedAt: meta.changedAt,
        previousAmount: prevTotal || null,
        deltaAmount: nextTotal != null && prevTotal ? nextTotal - prevTotal : null,
        changedServicePeriod: servicePeriod.next || null,
        changedPaymentTerms: effPaymentTerms
          .filter((t) => t.next)
          .map((t) => `${t.stageLabel}: ${t.next}`)
          .join("\n") || null,
        detail: closing.etc || meta.memo || null,
        payload,
        changedFields,
      };
      if (nextTotal != null) requestBody.newCurrentAmount = nextTotal;
      if (contractDateChanged) requestBody.newContractDate = contractDate || null;
      if (contractTitleChanged) requestBody.newContractTitle = contractTitle.trim();
      // 계약 종류는 달라진 경우에만 전송(선례: 계약일·계약명 정정과 동일 원칙).
      if (contractKind !== (props.contractKind === "unit_price" ? "unit_price" : "standard")) {
        requestBody.newContractKind = contractKind;
      }
      const nextEndedAt = lifecycle.terminatedAt || closing.completionDate || servicePeriod.next;
      if (nextEndedAt) requestBody.newEndedAt = nextEndedAt;
      if (nextServiceCategory.nextType.trim()) requestBody.newServiceType = nextServiceCategory.nextType.trim();
      if (nextServiceCategory.nextSubtype.trim()) requestBody.newServiceSubtype = nextServiceCategory.nextSubtype.trim();
      if (nextServiceCategory.nextIndustry.trim()) requestBody.newIndustryCategory = nextServiceCategory.nextIndustry.trim();
      if (nextServiceCategory.nextPaymentMethod.trim()) requestBody.newPaymentMethod = nextServiceCategory.nextPaymentMethod.trim();
      if (initialFacilityKey !== nextFacilityKey) {
        requestBody.newFacilityIds = nextServiceCategory.targetFacilities.map((item) => item.facilityId);
      }
      if (orderingSubjectChanged) {
        requestBody.newOrderingSubjectType = nextServiceCategory.orderingSubjectType;
      }
      if (counterpartyChange) {
        requestBody.newCounterpartyFacilityId = counterpartyChange.facilityId;
        changedFields.push("counterparty");
      }
      if (lifecycle.terminatedAt) {
        requestBody.contractTerminatedAt = lifecycle.terminatedAt;
        requestBody.contractTerminationReason = lifecycle.terminationReason;
      }
      if (lifecycle.suspendedAt) {
        requestBody.contractSuspendedAt = lifecycle.suspendedAt;
        requestBody.contractSuspensionReason = lifecycle.suspensionReason;
      }

      // 단가 기준표 변경분 저장 — 변경 이벤트와 별개로 계약당 1건을 통째 교체한다.
      if (isUnitPrice) await saveRateCardIfDirty();

      // 변경계약서는 변경 이벤트보다 먼저 올린다(278) — 업로드가 차수를 만들거나(새 차수) 기존 차수에
      // 붙고, 실패하면 이벤트를 남기지 않아 '서류 없는 차수'나 차수 없는 변경계약서가 생기지 않는다.
      let roundId: string | null = changeMode === "existing" ? targetAmendmentId : null;
      if (hasAmendmentUpload && amendmentFile) {
        const docForm = new FormData();
        docForm.set("documentType", "amendment");
        docForm.set("documentDate", meta.changedAt);
        docForm.set("amendmentId", changeMode === "existing" ? targetAmendmentId : "new");
        docForm.set("file", amendmentFile);
        const docRes = await fetch(`/api/contracts/${encodeURIComponent(props.contractId)}/documents`, {
          method: "POST",
          body: docForm,
        });
        const docBody = (await docRes.json().catch(() => ({}))) as {
          error?: string;
          documentId?: string;
          amendmentId?: string | null;
          deduplicated?: boolean;
        };
        if (!docRes.ok) throw new Error("변경계약서 업로드 실패: " + (docBody.error ?? "HTTP " + docRes.status));
        if (!docBody.amendmentId) {
          throw new Error("이미 올린 파일과 같은 PDF입니다. 변경계약서 파일을 확인해 주세요.");
        }
        roundId = docBody.amendmentId;
        if (docBody.documentId) requestBody.documentId = docBody.documentId;
      }
      if (roundId) requestBody.amendmentId = roundId;

      const res = await fetch(`/api/contracts/${encodeURIComponent(props.contractId)}/changes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestBody),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error ?? "HTTP " + res.status);
      }

      // After the change event is recorded, optionally attach an amendment
      // PDF. Failure here is a soft error — the change event itself is
      // already saved, so we only surface a warning and let the user retry
      // the upload from the detail panel.
      // 변경계약서는 위에서 먼저 올렸다 — 여기서는 누락된 원 계약서만 올린다.
      if (amendmentFile && !hasAmendmentUpload) {
        try {
          const docForm = new FormData();
          docForm.set("documentType", amendmentDocType);
          docForm.set("documentDate", meta.changedAt);
          docForm.set("file", amendmentFile);
          const docRes = await fetch(
            `/api/contracts/${encodeURIComponent(props.contractId)}/documents`,
            { method: "POST", body: docForm }
          );
          if (!docRes.ok) {
            const body = await docRes.json().catch(() => ({}));
            throw new Error(body?.error ?? "HTTP " + docRes.status);
          }
        } catch (uploadErr) {
          toast.show("계약서 PDF 업로드 실패: " + (uploadErr as Error).message, "error");
        }
      }

      if (outsourcing.outsourcingTitle.trim()) {
        const outsourcingForm = new FormData();
        outsourcingForm.set("outsourcingTitle", outsourcing.outsourcingTitle);
        outsourcingForm.set("counterpartyName", outsourcing.counterpartyName);
        outsourcingForm.set("serviceType", outsourcing.serviceType);
        outsourcingForm.set("contractDate", outsourcing.contractDate);
        outsourcingForm.set("endedAt", outsourcing.endedAt);
        outsourcingForm.set("amount", outsourcing.amount);
        outsourcingForm.set("memo", outsourcing.memo);
        const file = outsourcingFileRef.current;
        if (file) outsourcingForm.set("file", file);
        const outsourcingRes = await fetch(`/api/contracts/${encodeURIComponent(props.contractId)}/outsourcing`, {
          method: "POST",
          body: outsourcingForm,
        });
        if (!outsourcingRes.ok) {
          const body = await outsourcingRes.json().catch(() => ({}));
          throw new Error(body?.error ?? "외주 용역 저장 실패");
        }
      }

      toast.show(
        addedStageCount
          ? `변경계약이 저장되었습니다. 차수 단계 ${addedStageCount}건이 추가되고 계약금액이 ${(nextTotal ?? 0).toLocaleString()}원으로 갱신되었습니다.`
          : changeMode === "new"
            ? `${nextRoundNo}차 변경계약으로 저장되었습니다.`
            : changeMode === "existing" && targetRoundNo
              ? `${targetRoundNo}차 변경계약에 반영되었습니다.`
              : "정보 정정으로 저장되었습니다.",
        "success"
      );
      props.onSaved();
    } catch (err) {
      toast.show("저장 실패: " + (err as Error).message, "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-[color:var(--cd-overlay)] flex items-center justify-center p-4">
      <div className="cd-card rounded-lg w-[min(880px,calc(100vw-32px))] max-h-[min(840px,calc(100vh-32px))] shadow-[var(--cd-shadow-dialog)] flex flex-col overflow-hidden">
        <div className="p-5 border-b cd-border-c flex items-start justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold cd-text">{props.contractTitle}</h3>
            <p className="text-xs cd-text-faint mt-1">{props.counterpartyName} · 계약일 {props.contractDate ?? "-"}</p>
          </div>
          <button type="button" onClick={props.onClose} className="cd-text-faint hover:opacity-70">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="px-5 pt-3 grid gap-1 text-xs">
          <label className="grid gap-1">
            <span className="cd-label-text">계약명</span>
            <input type="text" className="cd-input" value={contractTitle} onChange={(e) => setContractTitle(e.target.value)} />
          </label>
        </div>

        <div className="px-5 pt-3 grid grid-cols-3 gap-2 text-xs">
          <label className="grid gap-1">
            <span className="cd-label-text">계약일</span>
            <AutoDateInput value={contractDate} onChange={setContractDate} className="cd-input tabular-nums" />
          </label>
          <label className="grid gap-1">
            <span className="cd-label-text">입력일</span>
            <AutoDateInput value={meta.enteredAt} onChange={(v) => setMeta({ ...meta, enteredAt: v })} className="cd-input tabular-nums" />
          </label>
          <label className="grid gap-1">
            <span className="cd-label-text">변경일</span>
            <AutoDateInput value={meta.changedAt} onChange={(v) => setMeta({ ...meta, changedAt: v })} className="cd-input tabular-nums" />
          </label>
        </div>

        {/* 변경 구분(278) — 차수 = 변경계약서 단위. 정보 정정은 차수·대행 실적 변경 보고에 들어가지 않는다 */}
        <div className="px-5 pt-3 grid gap-1 text-xs">
          <span className="flex items-center gap-1 cd-label-text">
            변경 구분
            <CdHelp topic="contracts.change-mode" />
          </span>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <label className="inline-flex items-center gap-1.5 cd-text cursor-pointer">
              <input type="radio" name="change-mode" checked={changeMode === "new"} onChange={() => setChangeMode("new")} />
              <span className="font-semibold">새 변경계약({nextRoundNo}차)</span>
              <span className="cd-text-faint">변경계약서 PDF 필요</span>
            </label>
            <label
              className={"inline-flex items-center gap-1.5 cd-text " + (rounds.length ? "cursor-pointer" : "opacity-50")}
            >
              <input
                type="radio"
                name="change-mode"
                disabled={!rounds.length}
                checked={changeMode === "existing"}
                onChange={() => setChangeMode("existing")}
              />
              <span className="font-semibold">기존 차수 보완</span>
              {rounds.length > 0 && (
                <select
                  className="cd-input py-1 text-xs"
                  style={{ width: 132 }}
                  value={targetAmendmentId}
                  onChange={(e) => {
                    setTargetAmendmentId(e.target.value);
                    setChangeMode("existing");
                  }}
                >
                  {rounds.map((r) => (
                    <option key={r.amendmentId} value={r.amendmentId}>
                      {r.roundNo}차{r.amendedAt ? ` (${r.amendedAt})` : ""}
                    </option>
                  ))}
                </select>
              )}
            </label>
            <label
              className={"inline-flex items-center gap-1.5 cd-text " + (hasAmendmentUpload ? "opacity-50" : "cursor-pointer")}
            >
              <input
                type="radio"
                name="change-mode"
                disabled={hasAmendmentUpload}
                checked={changeMode === "correction"}
                onChange={() => setChangeMode("correction")}
              />
              <span className="font-semibold">정보 정정</span>
              <span className="cd-text-faint">변경계약서 없음 · 차수 없음</span>
            </label>
          </div>
          {changeMode === "new" && !hasAmendmentUpload && (
            <span className="text-[11px] cd-error-text">
              &lsquo;준공일 및 기타&rsquo; 탭에서 변경계약서 PDF를 첨부해야 {nextRoundNo}차로 저장할 수 있습니다.
            </span>
          )}
        </div>

        <div className="px-5 mt-4 flex gap-1 border-b cd-border-c">
          {TABS.filter((tab) => tab.key !== "ratecard" || isUnitPrice).map((tab) => (
            <button
              key={tab.key}
              type="button"
              className={
                "px-3 py-2 text-xs font-semibold rounded-t-lg " +
                (activeTab === tab.key
                  ? "cd-fill-primary text-white"
                  : "cd-surface-bg cd-text-muted hover:bg-[color:var(--cd-surface)]")
              }
              onClick={() => setActiveTab(tab.key)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="p-5 h-[440px] overflow-y-auto scrollbar-hide">
          {activeTab === "amount" && (
            <div className="grid gap-2">
              <div className="cd-table-head grid grid-cols-[1fr_140px_140px] gap-2 py-2 text-[11px] font-semibold cd-text-faint">
                <span>단계</span>
                <span className="text-right">기존 금액</span>
                <span className="text-right">변경 금액</span>
              </div>
              {amounts.map((row, idx) => (
                <div key={idx} className="grid grid-cols-[1fr_140px_140px] gap-2 items-center">
                  <input type="text" className="cd-input" value={row.stageLabel}
                    onChange={(e) => updateAt(amounts, setAmounts, idx, { stageLabel: e.target.value })} />
                  {/* 기존 금액은 참고용 표시 전용 — 편집을 열어 두면 변경 금액과 헷갈려 오인 입력이 생긴다(2026-09-03 사용자 리포트). */}
                  <input disabled className="cd-input tabular-nums text-right disabled:opacity-60" inputMode="numeric"
                    value={formatThousands(row.previousAmount)} />
                  <input className="cd-input tabular-nums text-right" inputMode="numeric" value={formatThousands(row.nextAmount)}
                    onChange={(e) => updateAt(amounts, setAmounts, idx, { nextAmount: stripDigits(e.target.value) })} />
                </div>
              ))}
              <div className="flex justify-end gap-2 mt-2">
                <button type="button" onClick={() => setAmounts([...amounts, { milestoneId: undefined, stageLabel: `${amounts.length + 1}차`, previousAmount: "", nextAmount: "" }])}
                  className="cd-btn cd-btn-ghost rounded-lg px-3 py-1.5 text-[11px] font-semibold cd-text-muted">+ 단계 추가</button>
                <button type="button" onClick={() => setAmounts(amounts.slice(0, -1))} disabled={amounts.length === 0}
                  className="cd-btn cd-btn-ghost rounded-lg px-3 py-1.5 text-[11px] font-semibold cd-text-muted disabled:opacity-50">- 단계 삭제</button>
              </div>
              <p className="text-[11px] cd-text-faint mt-2">
                기존 합계 {previousAmountTotal.toLocaleString()} → 변경 합계 {(newCurrentAmount ?? 0).toLocaleString()}
              </p>
            </div>
          )}

          {activeTab === "period" && (
            <div className="grid grid-cols-2 gap-3">
              <label className="grid gap-1 text-sm">
                <span className="cd-label-text">기존 준공기한</span>
                <AutoDateInput className="cd-input tabular-nums" value={servicePeriod.previous}
                  onChange={(v) => setServicePeriod({ ...servicePeriod, previous: v })} />
              </label>
              <label className="grid gap-1 text-sm">
                <span className="cd-label-text">변경 준공기한</span>
                <AutoDateInput className="cd-input tabular-nums" value={servicePeriod.next}
                  onChange={(v) => setServicePeriod({ ...servicePeriod, next: v })} />
              </label>
            </div>
          )}

          {activeTab === "terms" && (
            <div className="grid gap-2">
              <div className="cd-table-head grid grid-cols-[1fr_1fr_1fr] gap-2 py-2 text-[11px] font-semibold cd-text-faint">
                <span>단계</span>
                <span>기존 지급조건</span>
                <span>변경 지급조건</span>
              </div>
              {paymentTerms.map((row, idx) => (
                <div key={idx} className="grid grid-cols-[1fr_1fr_1fr] gap-2 items-center">
                  <input type="text" className="cd-input" value={row.stageLabel}
                    onChange={(e) => updateAt(paymentTerms, setPaymentTerms, idx, { stageLabel: e.target.value })} />
                  <input type="text" className="cd-input" value={row.previous}
                    onChange={(e) => updateAt(paymentTerms, setPaymentTerms, idx, { previous: e.target.value })} />
                  <input type="text" className="cd-input" value={row.next}
                    onChange={(e) => updateAt(paymentTerms, setPaymentTerms, idx, { next: e.target.value })} />
                </div>
              ))}
            </div>
          )}

          {activeTab === "ratecard" && isUnitPrice && (
            <div className="grid gap-3">
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => void downloadRateCardPdf()}
                  disabled={rateCardPdfBusy}
                  className="cd-btn cd-btn-ghost rounded-lg px-3 py-1.5 text-xs font-semibold cd-text-muted inline-flex items-center gap-1 disabled:opacity-60"
                  title="단가 기준표·차수표·차수별 소계를 PDF로 내려받습니다(저장 전 변경 포함)"
                >
                  {rateCardPdfBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                  단가표 PDF
                </button>
              </div>
              <p className="text-[11px] cd-text-faint">
                단가 기준표(단가)와 차수표(산정 수량)를 수정하면 저장 시 함께 반영됩니다. 추가 발주(N차 변경)는{" "}
                <b>차수 추가</b> 후 수량을 입력하고, 차수별 요약의 <b>청구·수금 단계로 추가</b>를 누르면
                선급금/준공금 단계가 만들어지며 금액 탭에 증액분이 채워집니다(이미 만들어진 단계의 금액은 금액
                탭에서 변경).
              </p>
              <RateCardEditor data={rateCard} onChange={setRateCard} onAddStages={addRoundStages} />
            </div>
          )}

          {activeTab === "service" && (
            <div className="grid gap-3">
              <p className="text-[11px] cd-text-faint">변경할 항목만 입력하세요. 입력한 항목만 계약 정보에 반영되며, 비워 둔 항목은 기존 값이 유지됩니다.</p>
              <div className="grid grid-cols-2 gap-3">
                {/* 발주처 변경(2026-08-24) — 임포트 오기재 정정. 검색해 선택한 경우에만 반영. */}
                <div className="grid gap-1 text-sm col-span-2 relative">
                  <span className="cd-label-text">발주처(계약상대 업체) 변경</span>
                  <input
                    type="text"
                    className="cd-input"
                    placeholder={`현재: ${props.counterpartyName} — 변경할 업체명 또는 사업자번호 검색`}
                    value={counterpartyQuery}
                    onChange={(e) => setCounterpartyQuery(e.target.value)}
                  />
                  {counterpartyChange && (
                    <p className="text-xs cd-text-primary flex items-center gap-2">
                      변경 선택됨: {counterpartyChange.name}
                      <button
                        type="button"
                        className="underline cd-text-faint"
                        onClick={() => setCounterpartyChange(null)}
                      >
                        선택 취소
                      </button>
                    </p>
                  )}
                  {counterpartyOptions.length > 0 && (
                    <div className="absolute z-10 top-[70px] left-0 right-0 rounded-lg border cd-border-c cd-card-bg shadow-[var(--cd-shadow-popover)] max-h-56 overflow-y-auto">
                      {counterpartyOptions.map((entity) => (
                        <button
                          key={entity.facilityId}
                          type="button"
                          className="w-full px-3 py-2 text-left text-sm hover:bg-[color:var(--cd-surface)]"
                          onClick={() => {
                            setCounterpartyChange({ facilityId: entity.facilityId, name: entity.companyName, businessRegistrationNo: entity.businessRegistrationNo ?? null });
                            setCounterpartyQuery("");
                            setCounterpartyOptions([]);
                          }}
                        >
                          <span className="cd-text">{entity.companyName}</span>
                          <span className="ml-2 text-xs cd-text-faint">{entity.businessRegistrationNo ?? ""}</span>
                          <FacilityListingTag facility={entity} />
                          {entity.siteAddress && <p className="text-xs cd-text-faint mt-0.5 truncate">{entity.siteAddress}</p>}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <label className="grid gap-1 text-sm">
                  <span className="cd-label-text">기존 대분류</span>
                  <input type="text" disabled className="cd-input disabled:opacity-60"
                    value={serviceCategory.previousType} />
                </label>
                <label className="grid gap-1 text-sm">
                  <span className="cd-label-text">기존 세분류</span>
                  <input type="text" disabled className="cd-input disabled:opacity-60"
                    value={serviceCategory.previousSubtype} />
                </label>
                <label className="grid gap-1 text-sm col-span-2">
                  <span className="cd-label-text">기존 업종</span>
                  <input type="text" disabled className="cd-input disabled:opacity-60"
                    value={serviceCategory.previousIndustry} />
                </label>
                <label className="grid gap-1 text-sm">
                  <span className="cd-label-text">변경 대분류</span>
                  {/* 자유 입력 → 목록 선택(2026-08-24) — 오타 값이 contracts.service_type 에 저장되던 문제 */}
                  <select
                    className="cd-select"
                    value={serviceCategory.nextType}
                    onChange={(e) => {
                      const nextType = e.target.value;
                      const subtypes = subtypesOf(serviceOptions, nextType);
                      setServiceCategory({
                        ...serviceCategory,
                        nextType,
                        nextSubtype: subtypes.some((s) => s === serviceCategory.nextSubtype)
                          ? serviceCategory.nextSubtype
                          : "",
                      });
                    }}
                  >
                    <option value="">변경 없음</option>
                    {serviceOptions.map((option) => (
                      <option key={option.type} value={option.type}>{option.type}</option>
                    ))}
                  </select>
                </label>
                <label className="grid gap-1 text-sm">
                  <span className="cd-label-text">변경 세분류</span>
                  <select
                    className="cd-select"
                    value={serviceCategory.nextSubtype}
                    disabled={!serviceCategory.nextType}
                    onChange={(e) => setServiceCategory({ ...serviceCategory, nextSubtype: e.target.value })}
                  >
                    <option value="">{serviceCategory.nextType ? "변경 없음" : "대분류를 먼저 선택"}</option>
                    {nextSubtypeOptions.map((subtype) => (
                      <option key={subtype} value={subtype}>{subtype}</option>
                    ))}
                  </select>
                </label>
                <div className="grid gap-1 text-sm col-span-2">
                  <span className="cd-label-text">변경 업종</span>
                  <div className="flex items-center gap-2">
                    <select className="cd-select min-w-0 flex-1"
                      value={serviceCategory.nextIndustry}
                      onChange={(e) => setServiceCategory({ ...serviceCategory, nextIndustry: e.target.value })}>
                      <option value="">업종 선택</option>
                      {industryOptions.map((option) => (
                        <option key={option} value={option}>{option}</option>
                      ))}
                    </select>
                    <IndustryOptionsEditorButton options={industryOptions} onOptionsChange={setIndustryOptions} />
                  </div>
                </div>
                <label className="grid gap-1 text-sm">
                  <span className="cd-label-text">기존 대금 지급 방식</span>
                  <input type="text" disabled className="cd-input disabled:opacity-60" value={serviceCategory.previousPaymentMethod} />
                </label>
                <label className="grid gap-1 text-sm">
                  <span className="cd-label-text">변경 대금 지급 방식</span>
                  <select
                    className="cd-select"
                    value={serviceCategory.nextPaymentMethod}
                    onChange={(e) => setServiceCategory({ ...serviceCategory, nextPaymentMethod: e.target.value })}
                  >
                    <option value="">변경 없음</option>
                    {PAYMENT_METHOD_OPTIONS.map((option) => (
                      <option key={option} value={option}>{option}</option>
                    ))}
                  </select>
                </label>
                <label className="grid gap-1 text-sm">
                  <span className="cd-label-text">계약 종류</span>
                  <select
                    className="cd-select"
                    value={contractKind}
                    onChange={(e) => setContractKind(e.target.value === "unit_price" ? "unit_price" : "standard")}
                  >
                    <option value="standard">일반 계약</option>
                    <option value="unit_price">단가 계약</option>
                  </select>
                  <span className="cd-hint">
                    단가 계약으로 바꾸면 상단에 &lsquo;단가 계약&rsquo; 탭이 나타나 단가표·차수를 입력할 수 있습니다.
                  </span>
                </label>
                <label className="grid gap-1 text-sm">
                  <span className="cd-label-text">발주 주체 구분</span>
                  <select
                    className="cd-select"
                    value={serviceCategory.orderingSubjectType}
                    onChange={(e) => {
                      setServiceCategory({ ...serviceCategory, orderingSubjectType: e.target.value, targetFacilities: [] });
                      setTargetFacilityError("");
                    }}
                  >
                    {ORDERING_SUBJECT_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                  <span className="cd-hint">대상사업장 기준, 실제 계약 체결 주체와의 관계</span>
                </label>
                <div className="grid gap-1 text-sm col-span-2 relative">
                  <span className="cd-label-text">{`대상사업장(${props.initialServiceType || "용역"})`}</span>
                  <input
                    className="cd-input disabled:opacity-60"
                    placeholder={
                      serviceCategory.orderingSubjectType === ORDERING_SUBJECT_SITE_DIRECT
                        ? "계약상대 업체 기준 자동 입력"
                        : "사업장명, 주소, 사업자번호 검색"
                    }
                    disabled={serviceCategory.orderingSubjectType === ORDERING_SUBJECT_SITE_DIRECT}
                    value={facilityQuery}
                    onChange={(e) => {
                      setFacilityQuery(e.target.value);
                      setTargetFacilityError("");
                    }}
                  />
                  {serviceCategory.targetFacilities.length > 0 && (
                    <div className="flex flex-wrap gap-2 mt-1">
                      {serviceCategory.targetFacilities.map((facility) => (
                        <span key={facility.facilityId} className="cd-action inline-flex items-center gap-1 rounded-full cd-tint-primary px-2.5 py-1 text-xs cd-text-primary">
                          {facility.companyName}
                          <button
                            type="button"
                            className="cd-text-primary hover:text-[color:var(--cd-primary)]"
                            onClick={() =>
                              setServiceCategory({
                                ...serviceCategory,
                                targetFacilities: serviceCategory.targetFacilities.filter((item) => item.facilityId !== facility.facilityId),
                              })
                            }
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                  {/* 검색 목록이 이 자리를 덮으므로, 목록이 열려 있으면 사유를 목록 맨 위에 보인다 */}
                  {targetFacilityError && facilityOptions.length === 0 && (
                    <p role="alert" className="text-xs text-[color:var(--cd-error)]">{targetFacilityError}</p>
                  )}
                  {serviceCategory.orderingSubjectType !== ORDERING_SUBJECT_SITE_DIRECT && facilityOptions.length > 0 && (
                    <div className="absolute z-10 top-[70px] left-0 right-0 rounded-lg border cd-border-c cd-card-bg shadow-[var(--cd-shadow-popover)] max-h-56 overflow-y-auto">
                      {targetFacilityError && (
                        <p role="alert" className="sticky top-0 border-b cd-border-c cd-card-bg px-3 py-2 text-xs text-[color:var(--cd-error)]">{targetFacilityError}</p>
                      )}
                      {facilityOptions
                        .filter((facility) => !serviceCategory.targetFacilities.some((selected) => selected.facilityId === facility.facilityId))
                        .map((facility) => (
                          <button
                            key={facility.facilityId}
                            type="button"
                            className="w-full px-3 py-2 text-left text-sm hover:bg-[color:var(--cd-surface)]"
                            onClick={() => addTargetFacility(facility)}
                          >
                            <span className="cd-text">{facility.companyName}</span>
                            <span className="ml-2 text-xs cd-text-faint">{facility.businessRegistrationNo ?? ""}</span>
                            <FacilityListingTag facility={facility} />
                            {facility.siteAddress && <p className="text-xs cd-text-faint mt-0.5 truncate">{facility.siteAddress}</p>}
                          </button>
                        ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {activeTab === "outsourcing" && (
            <div className="grid grid-cols-2 gap-3">
              <label className="grid gap-1 text-sm col-span-2">
                <span className="cd-label-text">외주 계약명</span>
                <input className="cd-input" value={outsourcing.outsourcingTitle}
                  onChange={(e) => setOutsourcing({ ...outsourcing, outsourcingTitle: e.target.value })} />
              </label>
              <label className="grid gap-1 text-sm col-span-2">
                <span className="cd-label-text">계약상대 업체</span>
                <input className="cd-input" value={outsourcing.counterpartyName}
                  onChange={(e) => setOutsourcing({ ...outsourcing, counterpartyName: e.target.value })} />
              </label>
              <label className="grid gap-1 text-sm">
                <span className="cd-label-text">용역분류</span>
                <select className="cd-select max-w-[220px]" value={outsourcing.serviceType}
                  onChange={(e) => setOutsourcing({ ...outsourcing, serviceType: e.target.value })}>
                  {outsourcingTypes.map((type) => <option key={type} value={type}>{type}</option>)}
                </select>
              </label>
              <div className="flex items-end justify-start gap-2">
                <button type="button" className="cd-btn cd-btn-ghost rounded-lg px-3 py-2 text-xs cd-text-muted"
                  onClick={() => {
                    const next = prompt("추가할 외주 용역 분류명을 입력하세요.");
                    if (!next?.trim()) return;
                    setOutsourcingTypes((prev) => prev.includes(next.trim()) ? prev : [...prev, next.trim()]);
                    setOutsourcing({ ...outsourcing, serviceType: next.trim() });
                  }}>
                  분류 추가
                </button>
                <button type="button" className="cd-btn cd-btn-ghost rounded-lg px-3 py-2 text-xs cd-error-text"
                  onClick={() => {
                    if (outsourcingTypes.length <= 1) return;
                    const next = outsourcingTypes.filter((type) => type !== outsourcing.serviceType);
                    setOutsourcingTypes(next);
                    setOutsourcing({ ...outsourcing, serviceType: next[0] ?? "" });
                  }}>
                  삭제
                </button>
              </div>
              <label className="grid gap-1 text-sm">
                <span className="cd-label-text">계약금액</span>
                <input className="cd-input tabular-nums" inputMode="numeric" value={formatThousands(outsourcing.amount)}
                  onChange={(e) => setOutsourcing({ ...outsourcing, amount: stripDigits(e.target.value) })} />
              </label>
              <label className="grid gap-1 text-sm">
                <span className="cd-label-text">계약일</span>
                <AutoDateInput className="cd-input tabular-nums" value={outsourcing.contractDate}
                  onChange={(v) => setOutsourcing({ ...outsourcing, contractDate: v })} />
              </label>
              <label className="grid gap-1 text-sm">
                <span className="cd-label-text">준공일</span>
                <AutoDateInput className="cd-input tabular-nums" value={outsourcing.endedAt}
                  onChange={(v) => setOutsourcing({ ...outsourcing, endedAt: v })} />
              </label>
              <label className="grid gap-1 text-sm col-span-2">
                <span className="cd-label-text">메모</span>
                <textarea className="cd-input min-h-[80px]" value={outsourcing.memo}
                  onChange={(e) => setOutsourcing({ ...outsourcing, memo: e.target.value })} />
              </label>
              <div className="grid gap-1 text-sm col-span-2">
                <span className="cd-label-text">외주 계약서 PDF</span>
                {/* 끌어다 놓기·클릭 첨부(2026-11-02) — 파일은 ref 에 두고 이름 state 로 다시 그린다 */}
                <FileDropZone
                  value={outsourcingFileName ? outsourcingFileRef.current : null}
                  onChange={(file) => {
                    outsourcingFileRef.current = file;
                    setOutsourcingFileName(file?.name ?? "");
                  }}
                  hint="외주 계약서 PDF 1개 · 30MB 이하"
                />
              </div>
            </div>
          )}

          {activeTab === "lifecycle" && (
            <div className="grid grid-cols-2 gap-3">
              <label className="grid gap-1 text-sm">
                <span className="cd-label-text">계약해지일</span>
                <AutoDateInput className="cd-input tabular-nums" value={lifecycle.terminatedAt}
                  onChange={(v) => setLifecycle({ ...lifecycle, terminatedAt: v })} />
              </label>
              <label className="grid gap-1 text-sm">
                <span className="cd-label-text">해지 사유</span>
                <select className="cd-select" value={lifecycle.terminationReason}
                  onChange={(e) => setLifecycle({ ...lifecycle, terminationReason: e.target.value })}>
                  {terminationReasons.map((reason) => <option key={reason} value={reason}>{reason}</option>)}
                </select>
              </label>
              <ListEditorButtons
                label="해지 사유"
                options={terminationReasons}
                value={lifecycle.terminationReason}
                onOptions={setTerminationReasons}
                onValue={(terminationReason) => setLifecycle({ ...lifecycle, terminationReason })}
              />
              <label className="grid gap-1 text-sm">
                <span className="cd-label-text">계약중지일</span>
                <AutoDateInput className="cd-input tabular-nums" value={lifecycle.suspendedAt}
                  onChange={(v) => setLifecycle({ ...lifecycle, suspendedAt: v })} />
              </label>
              <label className="grid gap-1 text-sm">
                <span className="cd-label-text">계약 중지 사유</span>
                <select className="cd-select" value={lifecycle.suspensionReason}
                  onChange={(e) => setLifecycle({ ...lifecycle, suspensionReason: e.target.value })}>
                  {suspensionReasons.map((reason) => <option key={reason} value={reason}>{reason}</option>)}
                </select>
              </label>
              <ListEditorButtons
                label="중지 사유"
                options={suspensionReasons}
                value={lifecycle.suspensionReason}
                onOptions={setSuspensionReasons}
                onValue={(suspensionReason) => setLifecycle({ ...lifecycle, suspensionReason })}
              />
            </div>
          )}

          {activeTab === "closing" && (
            <div className="grid gap-3">
              <div className="grid grid-cols-2 gap-3">
                <label className="grid gap-1 text-sm">
                  <span className="cd-label-text">준공일</span>
                  <AutoDateInput className="cd-input tabular-nums" value={closing.completionDate}
                    onChange={(v) => setClosing({ ...closing, completionDate: v })} />
                </label>
                <label className="grid gap-1 text-sm">
                  <span className="cd-label-text">허가 취득일</span>
                  <AutoDateInput className="cd-input tabular-nums" value={closing.permitAcquiredAt}
                    onChange={(v) => setClosing({ ...closing, permitAcquiredAt: v })} />
                </label>
              </div>
              <label className="grid gap-1 text-sm">
                <span className="cd-label-text">기타 변경사항</span>
                <textarea className="cd-input min-h-[80px]"
                  value={closing.etc} onChange={(e) => setClosing({ ...closing, etc: e.target.value })} />
              </label>
              <label className="grid gap-1 text-sm">
                <span className="cd-label-text">계약서 PDF (선택)</span>
                <div className="flex items-center gap-4">
                  {[
                    { value: "amendment" as const, label: "변경", hint: "변경 계약서" },
                    { value: "contract" as const, label: "누락", hint: "계약서(원 계약)" },
                  ].map((opt) => (
                    <label key={opt.value} className="inline-flex items-center gap-1.5 text-[12px] cd-text cursor-pointer">
                      <input
                        type="radio"
                        name="amendment-doc-type"
                        checked={amendmentDocType === opt.value}
                        onChange={() => setAmendmentDocType(opt.value)}
                      />
                      <span className="font-semibold">{opt.label}</span>
                      <span className="cd-text-faint">{opt.hint}</span>
                    </label>
                  ))}
                </div>
                <FileDropZone
                  value={amendmentFile}
                  onChange={setAmendmentFile}
                  hint={amendmentDocType === "amendment" ? "변경계약서 PDF 1개 · 30MB 이하" : "원 계약서 PDF 1개 · 30MB 이하"}
                />
                <span className="cd-hint">
                  업로드 시 원 계약 폴더에 동일 형식(
                  <code>
                    {amendmentDocType === "amendment"
                      ? `(YYYY-MM-DD)계약명 ${changeMode === "existing" && targetRoundNo ? targetRoundNo : nextRoundNo}차 변경계약서.pdf`
                      : "(YYYY-MM-DD)계약명 계약서.pdf"}
                  </code>
                  )으로 저장됩니다. 변경계약서는 상단 &lsquo;변경 구분&rsquo;의 차수로 묶입니다. 계약 입력 때 못 받은 원
                  계약서를 뒤늦게 올리는 경우 <b>누락</b>을 고르세요.
                </span>
              </label>
            </div>
          )}
        </div>

        <div className="p-5 border-t cd-border-c flex justify-between items-center gap-2">
          <p className="text-[11px] cd-text-faint">계약서·변경계약서 PDF는 &quot;준공일 및 기타&quot; 탭에서 첨부할 수 있습니다.</p>
          <div className="flex gap-2">
            <button type="button" onClick={props.onClose} className="cd-btn cd-btn-ghost rounded-lg px-4 py-2 text-sm font-semibold cd-text-muted">
              닫기
            </button>
            <button type="button" onClick={submit} disabled={saving} className="rounded-lg px-4 py-2 text-sm font-semibold text-white cd-fill-primary disabled:opacity-60">
              {saving ? "저장 중..." : "저장"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * 아직 청구·수금 단계가 하나도 없는 차수와 그 파생 단계. 일부 단계만 있는 차수는 단계명을 손본
 * 경우일 수 있어 건드리지 않는다(차수 탭의 '청구·수금 단계로 추가'가 빠진 단계만 채운다).
 * 차수 1개·지급 단위 없음은 구분명으로 청구하는 v1 방식이라 차수명 단계와 비교하지 않는다.
 */
function pendingRoundStages(
  card: RateCardData,
  existingLabels: string[]
): Array<{ round: RateCardRound; stages: RateCardStageOption[] }> {
  if (card.rounds.length === 1 && validPayments(card.rounds[0]).length === 0) return [];
  const existing = new Set(existingLabels.map((label) => label.trim()));
  return card.rounds
    .map((round) => ({ round, stages: roundStageOptions(card, round) }))
    .filter(({ stages }) => stages.length > 0 && stages.every((st) => !existing.has(st.label.trim())));
}

function updateAt<T>(list: T[], setter: (next: T[]) => void, idx: number, patch: Partial<T>) {
  const next = list.slice();
  next[idx] = { ...next[idx], ...patch };
  setter(next);
}

function formatThousands(value: string): string {
  const digits = stripDigits(value);
  if (!digits) return "";
  return Number(digits).toLocaleString("en-US");
}

function stripDigits(value: string): string {
  return value.replace(/[^0-9]/g, "");
}

function ListEditorButtons({
  label,
  options,
  value,
  onOptions,
  onValue,
}: {
  label: string;
  options: string[];
  value: string;
  onOptions: (next: string[]) => void;
  onValue: (next: string) => void;
}) {
  return (
    <div className="col-span-2 flex justify-end gap-2">
      <button
        type="button"
        className="cd-btn cd-btn-ghost rounded-lg px-3 py-2 text-xs cd-text-muted"
        onClick={() => {
          const next = prompt(`추가할 ${label}를 입력하세요.`);
          if (!next?.trim()) return;
          const trimmed = next.trim();
          onOptions(options.includes(trimmed) ? options : [...options, trimmed]);
          onValue(trimmed);
        }}
      >
        목록 추가
      </button>
      <button
        type="button"
        className="cd-btn cd-btn-ghost rounded-lg px-3 py-2 text-xs cd-error-text"
        onClick={() => {
          if (options.length <= 1) return;
          const next = options.filter((item) => item !== value);
          onOptions(next);
          onValue(next[0] ?? "");
        }}
      >
        선택 삭제
      </button>
    </div>
  );
}

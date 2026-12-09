"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { ArrowLeft, FileText, Save, Upload, Plus, Trash2 } from "lucide-react";
import { hasPerm, permsOf } from "@/lib/auth/perms";
import { AccessDenied } from "@/components/auth/AccessDenied";
import { ToastProvider, useToast } from "@/components/ui/Toast";
import { useCdashTheme } from "@/components/cdash/useCdashTheme";
import { CdPageHeader } from "@/components/cdash/CdPageHeader";
import "@/components/cdash/cdash.css";
import {
  FACILITY_COMPANY_SIZE_LABELS,
  FACILITY_COMPANY_SIZE_ORDER,
  type FacilityCompanySize,
  type FacilityServiceCategory,
} from "@/lib/ieps/facility-service";
import type { PurchaseContractType } from "@/lib/contracts/purchase/options";
import { loadKsicMap, lookupKsicName } from "@/lib/ieps/ksic-lookup";
import { FacilityContractTypeFields } from "@/components/facilities/FacilityContractTypeFields";
import { SameNameFacilityNotice } from "@/components/facilities/SameNameFacilityNotice";
import type { SameNameFacility } from "@/lib/facilities/listing-label";

interface IndustryInputRow {
  code: string;
  name: string;
  autoName?: boolean;
}

interface BusinessCertificateKindInput {
  businessType: string;
  businessItem: string;
}

interface DuplicateFacilityInfo {
  facilityId: string;
  companyName: string | null;
  businessRegistrationNo: string | null;
  siteAddress: string | null;
  matchType: "businessRegistrationNo" | "companyAddress";
}

export default function NewFacilityPage() {
  return (
    <ToastProvider>
      <Inner />
    </ToastProvider>
  );
}

function Inner() {
  const { data: session, status: sessionStatus } = useSession();
  const canEdit = hasPerm(permsOf(session?.user), "facility.edit");
  const { theme, toggleTheme } = useCdashTheme();

  const router = useRouter();
  const toast = useToast();

  const [companyName, setCompanyName] = useState("");
  // RAG & 영업 발굴의 '마스터 미등록' 관심 기업에서 넘어오면 회사명을 채워 둔다(?companyName=).
  useEffect(() => {
    const preset = new URLSearchParams(window.location.search).get("companyName")?.trim();
    if (preset) setCompanyName(preset);
  }, []);
  const [brn, setBrn] = useState("");
  const [representativeName, setRepresentativeName] = useState("");
  const [siteAddress, setSiteAddress] = useState("");
  const [hasMultipleSites, setHasMultipleSites] = useState(false);
  const [additionalSiteAddresses, setAdditionalSiteAddresses] = useState<string[]>([""]);
  const [phoneNumber, setPhoneNumber] = useState("");
  const [industryRows, setIndustryRows] = useState<IndustryInputRow[]>([{ code: "", name: "" }]);
  // 표준산업분류(KSIC) 코드→업종명 자동완성용 맵 (진입 시 1회 로드)
  const [ksicMap, setKsicMap] = useState<Map<string, string> | null>(null);
  useEffect(() => {
    let cancelled = false;
    loadKsicMap()
      .then((m) => { if (!cancelled) setKsicMap(m); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);
  const [certificateBusinessKinds, setCertificateBusinessKinds] = useState<BusinessCertificateKindInput[]>([
    { businessType: "", businessItem: "" },
  ]);
  const [certificateCorporateNo, setCertificateCorporateNo] = useState("");
  const [corporateRegistrationNo, setCorporateRegistrationNo] = useState("");
  const [certificateOcrText, setCertificateOcrText] = useState("");
  const [certificateFileName, setCertificateFileName] = useState("");
  const [certificateFile, setCertificateFile] = useState<File | null>(null);
  const [certificateParsing, setCertificateParsing] = useState(false);
  const [certificateWarning, setCertificateWarning] = useState<string | null>(null);
  const [alias, setAlias] = useState("");
  const [serviceCategories, setServiceCategories] = useState<FacilityServiceCategory[]>(["integrated"]);
  const [purchaseContractTypes, setPurchaseContractTypes] = useState<PurchaseContractType[]>([]);
  const [companySize, setCompanySize] = useState<FacilityCompanySize | "">("");
  const [memo, setMemo] = useState("");
  const [pending, setPending] = useState(false);
  // 기타 업체·기관 직접 등록(?kind=other) — 항목은 같고 용역 분류만 뺀다.
  const [otherList, setOtherList] = useState(false);
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("kind") === "other") {
      setOtherList(true);
      setServiceCategories([]);
    }
  }, []);
  const [error, setError] = useState<string | null>(null);
  const [duplicateFacility, setDuplicateFacility] = useState<DuplicateFacilityInfo | null>(null);
  // 같은 이름 업체 안내 — 사업자번호 중복을 확인한 뒤에 나온 안내면 그 확인을 이어서 보낸다.
  const [sameName, setSameName] = useState<{ items: SameNameFacility[]; allowDuplicateBrn: boolean } | null>(null);

  if (sessionStatus === "loading") {
    return <div className="cdash p-8 cd-text-faint text-sm" data-theme={theme}>세션 확인 중…</div>;
  }
  if (!canEdit) {
    return <AccessDenied requiredKeys={["facility.edit"]} message="사업장 등록에는 사업장 편집 권한(facility.edit)이 필요합니다." />;
  }

  const handleSubmit = async (options?: { allowDuplicateBrn?: boolean; allowSameName?: boolean; continueFacilityId?: string }) => {
    setPending(true);
    setError(null);
    setDuplicateFacility(null);
    setSameName(null);
    try {
      const normalizedIndustryRows = industryRows
        .map((row) => ({ code: row.code.trim(), name: row.name.trim() }))
        .filter((row) => row.code || row.name);
      const normalizedCertificateKinds = certificateBusinessKinds
        .map((row) => ({ businessType: row.businessType.trim(), businessItem: row.businessItem.trim() }))
        .filter((row) => row.businessType || row.businessItem);
      const res = await fetch("/api/facilities/manual", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          companyName,
          businessRegistrationNo: brn || null,
          representativeName: representativeName || null,
          siteAddress: siteAddress || null,
          additionalSiteAddresses: hasMultipleSites
            ? additionalSiteAddresses.map((addr) => addr.trim()).filter(Boolean)
            : [],
          phoneNumber: phoneNumber || null,
          industryCode: normalizedIndustryRows.map((row) => row.code).join("\n") || null,
          industryName: normalizedIndustryRows.map((row) => row.name).join("\n") || null,
          businessCertificateBusinessType: normalizedCertificateKinds.map((row) => row.businessType).join("\n") || null,
          businessCertificateBusinessItem: normalizedCertificateKinds.map((row) => row.businessItem).join("\n") || null,
          businessCertificateCorporateRegistrationNo: certificateCorporateNo || null,
          corporateRegistrationNo: corporateRegistrationNo || null,
          businessCertificateOcrText: certificateOcrText || null,
          aliases: alias.trim() ? [{ alias: alias.trim(), aliasType: "site", isPrimary: true }] : [],
          serviceCategories,
          purchaseContractTypes,
          companySize: companySize || null,
          listing: otherList ? "other" : null,
          memo: memo || null,
          allowDuplicateBusinessRegistrationNo: options?.allowDuplicateBrn ?? false,
          checkSameName: !options?.allowSameName,
          continueFacilityId: options?.continueFacilityId ?? null,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        if (res.status === 409 && Array.isArray(body?.sameNameFacilities)) {
          setSameName({ items: body.sameNameFacilities as SameNameFacility[], allowDuplicateBrn: options?.allowDuplicateBrn ?? false });
          return;
        }
        if (res.status === 409 && body?.duplicateFacility) {
          setDuplicateFacility(body.duplicateFacility as DuplicateFacilityInfo);
          setError(body?.error ?? "이미 등록된 사업장입니다.");
          return;
        }
        throw new Error(body?.error ?? "HTTP " + res.status);
      }
      const body = (await res.json()) as { facilityId?: string; updatedExisting?: boolean };
      if (body.facilityId && certificateFile) {
        const certForm = new FormData();
        certForm.set("file", certificateFile);
        certForm.set("useParsedResult", "1");
        certForm.set("businessType", normalizedCertificateKinds.map((row) => row.businessType).join("\n"));
        certForm.set("businessItem", normalizedCertificateKinds.map((row) => row.businessItem).join("\n"));
        certForm.set("corporateRegistrationNo", certificateCorporateNo);
        certForm.set("ocrText", certificateOcrText);
        certForm.set("representativeName", representativeName);
        const certRes = await fetch(`/api/facilities/${encodeURIComponent(body.facilityId)}/business-certificates`, {
          method: "POST",
          body: certForm,
        });
        if (!certRes.ok) {
          const certBody = await certRes.json().catch(() => ({}));
          toast.show("사업장은 등록됐지만 사업자등록증 저장 실패: " + (certBody?.error ?? certRes.status), "error");
        }
      }
      toast.show(body.updatedExisting ? "기존 사업장 정보를 갱신했습니다." : "사업장이 등록되었습니다.");
      const listPath = otherList ? "/external-parties" : "/facilities";
      router.replace(body.facilityId ? listPath + "?focus=" + body.facilityId : listPath);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPending(false);
    }
  };

  const parseBusinessCertificate = async (file: File, opts?: { highQuality?: boolean }) => {
    const overwrite = !!opts?.highQuality; // 고정밀 재분석 시 기존 값 덮어쓰기
    setCertificateFile(file);
    setCertificateFileName(file.name);
    setCertificateParsing(true);
    setCertificateWarning(null);
    try {
      const form = new FormData();
      form.set("file", file);
      if (opts?.highQuality) form.set("highQuality", "1");
      const res = await fetch("/api/facilities/business-certificate/parse", {
        method: "POST",
        body: form,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error ?? "HTTP " + res.status);
      if ((overwrite || !companyName.trim()) && body.companyName) setCompanyName(String(body.companyName));
      if ((overwrite || !brn.trim()) && body.businessRegistrationNo) setBrn(String(body.businessRegistrationNo));
      if ((overwrite || !representativeName.trim()) && body.representativeName) setRepresentativeName(String(body.representativeName));
      if ((overwrite || !siteAddress.trim()) && body.siteAddress) setSiteAddress(String(body.siteAddress));
      const parsedKinds = Array.isArray(body.businessKinds)
        ? body.businessKinds
            .map((item: { businessType?: unknown; businessItem?: unknown }) => ({
              businessType: String(item.businessType ?? "").trim(),
              businessItem: String(item.businessItem ?? "").trim(),
            }))
            .filter((item: BusinessCertificateKindInput) => item.businessType || item.businessItem)
        : [];
      setCertificateBusinessKinds(
        parsedKinds.length
          ? parsedKinds
          : [{ businessType: String(body.businessType ?? ""), businessItem: String(body.businessItem ?? "") }]
      );
      setCertificateCorporateNo(String(body.corporateRegistrationNo ?? ""));
      setCertificateOcrText(String(body.ocrText ?? ""));
      setCertificateWarning(body.warning ? String(body.warning) : null);
      toast.show(
        body.backendWarming
          ? "OCR 엔진을 기동 중입니다. 1~2분 후 다시 업로드해 주세요."
          : opts?.highQuality
            ? "고정밀(Opus) 재분석 완료 — 결과를 확인해 주세요."
            : body.warning
              ? "자동 추출 결과를 확인해 주세요."
              : "사업자등록증 정보를 추출했습니다."
      );
    } catch (err) {
      setCertificateWarning("자동 추출 실패: " + (err as Error).message + " 수동 입력해 주세요.");
    } finally {
      setCertificateParsing(false);
    }
  };

  const updateIndustryRow = (index: number, patch: Partial<IndustryInputRow>) => {
    setIndustryRows((prev) => prev.map((row, idx) => (idx === index ? { ...row, ...patch } : row)));
  };

  const removeIndustryRow = (index: number) => {
    setIndustryRows((prev) => (prev.length <= 1 ? [{ code: "", name: "" }] : prev.filter((_, idx) => idx !== index)));
  };

  const updateCertificateKind = (index: number, patch: Partial<BusinessCertificateKindInput>) => {
    setCertificateBusinessKinds((prev) => prev.map((row, idx) => (idx === index ? { ...row, ...patch } : row)));
  };

  const removeCertificateKind = (index: number) => {
    setCertificateBusinessKinds((prev) =>
      prev.length <= 1 ? [{ businessType: "", businessItem: "" }] : prev.filter((_, idx) => idx !== index)
    );
  };

  return (
    <div className="cdash cd-fields-white flex flex-col gap-5 p-4 md:p-5 rounded-lg min-h-full" data-theme={theme}>
      <CdPageHeader
        icon={<FileText className="w-5 h-5" />}
        eyebrow="Facility · New"
        title={otherList ? "기타 업체·기관 등록" : "사업장 수동 등록"}
        subtitle={otherList ? "입력 항목은 사업장과 같습니다. 거래가 생기면 거래처로 승격합니다." : "수동 등록한 사업장은 IEPS 수집 데이터와 자동 병합되지 않습니다."}
        help="IEPS에서 수집되지 않은 사업장을 등록합니다. 나중에 같은 사업장이 수집되면 ‘중복 병합’에서 직접 합칠 수 있습니다."
        actions={
          <>
            <Link href={otherList ? "/external-parties" : "/facilities"} className="cd-btn cd-btn-ghost cd-btn-sm">
              <ArrowLeft className="w-3.5 h-3.5" /> {otherList ? "기타 업체·기관" : "사업장 마스터"}
            </Link>
          </>
        }
      />

      <section className="cd-card rounded-lg p-6 cd-reveal delay-1 grid grid-cols-1 md:grid-cols-2 gap-4">
        <Field label="상호 *">
          <input
            className="cd-input"
            value={companyName}
            onChange={(e) => setCompanyName(e.target.value)}
            placeholder="예: 주식회사 OO"
            required
          />
        </Field>
        <Field label="사업자등록번호">
          <input
            className="cd-input"
            value={brn}
            onChange={(e) => setBrn(e.target.value)}
            placeholder="123-45-67890"
          />
        </Field>
        <div className="md:col-span-2 flex flex-col gap-2">
          <Field label={hasMultipleSites ? "소재지 (대표)" : "소재지"}>
            <input
              className="cd-input"
              value={siteAddress}
              onChange={(e) => setSiteAddress(e.target.value)}
              placeholder="경기도 화성시 ..."
            />
          </Field>
          <label className="flex items-center gap-1.5 text-xs font-semibold cd-text-muted select-none">
            <input
              type="checkbox"
              checked={hasMultipleSites}
              onChange={(e) => {
                const checked = e.target.checked;
                setHasMultipleSites(checked);
                if (checked && additionalSiteAddresses.length === 0) {
                  setAdditionalSiteAddresses([""]);
                }
              }}
            />
            복수 사업장 (동일 사업자등록번호로 소재지가 2개 이상)
          </label>
          {hasMultipleSites && (
            <div className="grid gap-2 rounded-lg border cd-border-c cd-surface-bg p-3">
              <div className="cd-hint">
                대표 소재지 외 추가 운영 소재지를 입력합니다. (지역·중복 검증·계약 매칭은 대표 소재지 기준으로 동작합니다.)
              </div>
              {additionalSiteAddresses.map((addr, index) => (
                <div key={index} className="grid grid-cols-[1fr_auto] gap-2 items-center">
                  <input
                    className="cd-input"
                    value={addr}
                    onChange={(e) =>
                      setAdditionalSiteAddresses((prev) =>
                        prev.map((item, idx) => (idx === index ? e.target.value : item))
                      )
                    }
                    placeholder={"추가 소재지 " + (index + 1)}
                  />
                  <div className="flex gap-1">
                    <button
                      type="button"
                      className="rounded-lg border cd-border-c cd-card-bg px-2 py-2 cd-text-muted hover:bg-[color:var(--cd-surface)]"
                      onClick={() => setAdditionalSiteAddresses((prev) => [...prev, ""])}
                      title="추가 소재지 행 추가"
                    >
                      <Plus className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      className="rounded-lg border cd-error-border cd-error-bg px-2 py-2 cd-error-text hover:cd-error-bg"
                      onClick={() =>
                        setAdditionalSiteAddresses((prev) =>
                          prev.length <= 1 ? [""] : prev.filter((_, idx) => idx !== index)
                        )
                      }
                      title="추가 소재지 행 삭제"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
        <Field label="전화번호">
          <input
            className="cd-input"
            value={phoneNumber}
            onChange={(e) => setPhoneNumber(e.target.value)}
            placeholder="031-000-0000"
          />
        </Field>
        <Field label="대표자명">
          <textarea
            className="cd-input"
            value={representativeName}
            onChange={(e) => setRepresentativeName(e.target.value)}
            placeholder={"예: 홍길동\n복수 대표자는 줄바꿈으로 구분"}
            rows={2}
          />
        </Field>
        <div className="md:col-span-2 rounded-lg border cd-border-c cd-surface-bg p-4 grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="md:col-span-2">
            <h2 className="text-sm font-semibold cd-text flex items-center gap-2">
              <FileText className="w-4 h-4 cd-text-primary" />
              업종 코드 기반
            </h2>
            <p className="text-xs cd-text-faint mt-1">통합허가 계획서 또는 공장등록증 등에 기재된 표준산업분류 코드를 입력합니다.</p>
          </div>
          <div className="md:col-span-2 grid gap-2">
            {industryRows.map((row, index) => (
              <div key={index} className="grid grid-cols-1 md:grid-cols-[150px_1fr_auto] gap-2 items-end">
                <Field label={index === 0 ? "업종 코드 (5자리)" : "업종 코드"}>
                  <input
                    className="cd-input"
                    value={row.code}
                    onChange={(e) => {
                      const code = e.target.value;
                      // KSIC 일치 시 업종명 자동완성 — 비어있거나 이전 자동입력값일 때만 덮어씀
                      const matched = lookupKsicName(ksicMap, code);
                      updateIndustryRow(
                        index,
                        matched && (row.name.trim() === "" || row.autoName)
                          ? { code, name: matched, autoName: true }
                          : { code }
                      );
                    }}
                    placeholder="예: 22221"
                    maxLength={5}
                  />
                </Field>
                <Field label={index === 0 ? "업종명" : "업종명"}>
                  <input
                    className="cd-input"
                    value={row.name}
                    onChange={(e) => updateIndustryRow(index, { name: e.target.value, autoName: false })}
                    placeholder="예: 자동차용 플라스틱 부품 제조업"
                  />
                </Field>
                <div className="flex gap-1 pb-1">
                  <button
                    type="button"
                    className="rounded-lg border cd-border-c cd-card-bg px-2 py-2 cd-text-muted hover:bg-[color:var(--cd-surface)]"
                    onClick={() => setIndustryRows((prev) => [...prev, { code: "", name: "" }])}
                    title="업종 행 추가"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    className="rounded-lg border cd-error-border cd-error-bg px-2 py-2 cd-error-text hover:cd-error-bg"
                    onClick={() => removeIndustryRow(index)}
                    title="업종 행 삭제"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
        <div className="md:col-span-2 rounded-lg border cd-border-c cd-surface-bg p-4 grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="md:col-span-2 flex items-start justify-between gap-3 flex-wrap">
            <div>
              <h2 className="text-sm font-semibold cd-text flex items-center gap-2">
                <FileText className="w-4 h-4 cd-text-primary" />
                사업자등록증 기반
              </h2>
              <p className="text-xs cd-text-faint mt-1">
                사업자등록증 PDF의 사업의 종류 항목에서 업태·종목을, 등록증의 법인등록번호를 자동 추출합니다.
              </p>
            </div>
            <label className="cd-action rounded-lg px-3 py-2 text-xs font-semibold text-white cd-fill-primary cursor-pointer inline-flex items-center gap-1">
              <Upload className="w-3.5 h-3.5" />
              {certificateParsing ? "추출 중..." : "PDF 첨부·추출"}
              <input
                type="file"
                accept="application/pdf,.pdf"
                className="hidden"
                disabled={certificateParsing}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) parseBusinessCertificate(file);
                }}
              />
            </label>
          </div>
          {certificateFileName && (
            <div className="md:col-span-2 flex items-center gap-2 flex-wrap">
              <p className="text-xs cd-text-faint">첨부 파일: {certificateFileName}</p>
              {certificateFile && (
                <button
                  type="button"
                  disabled={certificateParsing}
                  onClick={() => parseBusinessCertificate(certificateFile, { highQuality: true })}
                  className="rounded-lg px-2.5 py-1 text-[11px] font-semibold border cd-border-c cd-text-muted inline-flex items-center gap-1 disabled:opacity-50"
                  title="저화질 스캔 등 추출이 부정확할 때 Opus로 정밀 재분석(기존 값 덮어씀)"
                >
                  {certificateParsing ? "재분석 중…" : "고정밀 재분석 (Opus)"}
                </button>
              )}
            </div>
          )}
          {certificateWarning && (
            <div className="md:col-span-2 text-xs font-semibold cd-warn-text cd-warn-bg border cd-warn-border rounded-lg px-3 py-2">
              {certificateWarning}
            </div>
          )}
          <div className="md:col-span-2 grid gap-2">
            <div className="cd-hint">
              사업자등록증의 업태·종목이 여러 행으로 기재된 경우 각각 행을 나눠 보정하세요.
            </div>
            {certificateBusinessKinds.map((row, index) => (
              <div key={index} className="grid grid-cols-1 md:grid-cols-[180px_1fr_auto] gap-2 items-end">
                <Field label={index === 0 ? "업태" : "업태"}>
                  <input
                    className="cd-input"
                    value={row.businessType}
                    onChange={(e) => updateCertificateKind(index, { businessType: e.target.value })}
                    placeholder="예: 제조업"
                  />
                </Field>
                <Field label={index === 0 ? "종목" : "종목"}>
                  <input
                    className="cd-input"
                    value={row.businessItem}
                    onChange={(e) => updateCertificateKind(index, { businessItem: e.target.value })}
                    placeholder="예: 건설용기계, 농업기계"
                  />
                </Field>
                <div className="flex gap-1 pb-1">
                  <button
                    type="button"
                    className="rounded-lg border cd-border-c cd-card-bg px-2 py-2 cd-text-muted hover:bg-[color:var(--cd-surface)]"
                    onClick={() => setCertificateBusinessKinds((prev) => [...prev, { businessType: "", businessItem: "" }])}
                    title="업태/종목 행 추가"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    className="rounded-lg border cd-error-border cd-error-bg px-2 py-2 cd-error-text hover:cd-error-bg"
                    onClick={() => removeCertificateKind(index)}
                    title="업태/종목 행 삭제"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
          <Field label="등록증 법인등록번호">
            <input
              className="cd-input"
              value={certificateCorporateNo}
              onChange={(e) => setCertificateCorporateNo(e.target.value)}
              placeholder="000000-0000000"
            />
          </Field>
          <Field label="법인등록번호 (마스터)"><input className="cd-input" value={corporateRegistrationNo} onChange={e=>setCorporateRegistrationNo(e.target.value)} placeholder="000000-0000000" /></Field>
          <div className="md:col-span-2">
            <Field label="OCR 원문 확인·보정 참고">
              <textarea
                className="cd-textarea min-h-[110px] font-mono text-xs"
                value={certificateOcrText}
                onChange={(e) => setCertificateOcrText(e.target.value)}
                placeholder="자동 추출 시 OCR 원문 일부가 표시됩니다. 인식이 부족하면 위 입력란을 수동 보정하세요."
              />
            </Field>
          </div>
        </div>
        <div className="md:col-span-2">
          <Field label="사업장 별칭">
            <input
              className="cd-input"
              value={alias}
              onChange={(e) => setAlias(e.target.value)}
              placeholder="예: 여수1공장, TDI공장"
            />
          </Field>
        </div>
        {/* 사업장 분류 칸은 종전 절반 폭(전체의 1/4)으로 오른쪽 끝에 두고, 남는 폭에 계약 유형 체크박스를 한 줄로 둔다(2026-11-03 사용자 요청). */}
        <div className="md:col-span-2 grid grid-cols-1 md:grid-cols-[minmax(0,3fr)_minmax(0,1fr)] gap-4">
          {!otherList && (
            <Field label="계약 유형">
              <FacilityContractTypeFields
                serviceCategories={serviceCategories}
                onServiceCategoriesChange={setServiceCategories}
                purchaseContractTypes={purchaseContractTypes}
                onPurchaseContractTypesChange={setPurchaseContractTypes}
              />
            </Field>
          )}
          <Field label="사업장 분류">
            <select
              className="cd-select"
              value={companySize}
              onChange={(e) => setCompanySize(e.target.value as FacilityCompanySize | "")}
            >
              <option value="">미지정</option>
              {FACILITY_COMPANY_SIZE_ORDER.map((size) => (
                <option key={size} value={size}>
                  {FACILITY_COMPANY_SIZE_LABELS[size]}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div className="md:col-span-2">
          <Field label="메모">
            <textarea
              className="cd-textarea"
              value={memo}
              onChange={(e) => setMemo(e.target.value)}
              placeholder="등록 사유, 출처, 영업 상태 등 자유 메모"
            />
          </Field>
        </div>

        {error && (
          <div className="md:col-span-2 text-xs font-semibold cd-error-text cd-error-bg border cd-error-border rounded-lg px-3 py-2">
            {error}
          </div>
        )}
        {sameName && (
          <div className="md:col-span-2">
            <SameNameFacilityNotice
              items={sameName.items}
              pending={pending}
              onContinue={(facility) => handleSubmit({ allowDuplicateBrn: sameName.allowDuplicateBrn, continueFacilityId: facility.facilityId })}
              onRegisterNew={() => handleSubmit({ allowDuplicateBrn: sameName.allowDuplicateBrn, allowSameName: true })}
            />
          </div>
        )}
        {duplicateFacility && (
          <div className="md:col-span-2 rounded-lg border cd-warn-border cd-warn-bg px-4 py-3 text-sm cd-warn-text">
            <div className="font-semibold mb-1">기존 등록 사업장이 확인되었습니다.</div>
            <div className="text-xs leading-relaxed">
              {duplicateFacility.companyName ?? "상호 미기재"}
              {duplicateFacility.businessRegistrationNo ? ` · ${duplicateFacility.businessRegistrationNo}` : ""}
              {duplicateFacility.siteAddress ? ` · ${duplicateFacility.siteAddress}` : ""}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <Link
                href={`/facilities?focus=${encodeURIComponent(duplicateFacility.facilityId)}`}
                className="inline-flex text-xs font-semibold cd-text-primary hover:underline"
              >
                기존 사업장으로 이동
              </Link>
              {duplicateFacility.matchType === "businessRegistrationNo" && (
                <button
                  type="button"
                  onClick={() => handleSubmit({ allowDuplicateBrn: true })}
                  disabled={pending}
                  className="inline-flex items-center gap-1 rounded-lg border cd-warn-border cd-card-bg px-3 py-1.5 text-xs font-semibold cd-warn-text hover:opacity-90 disabled:opacity-50"
                >
                  <Save className="w-3.5 h-3.5" />
                  {pending ? "저장 중…" : "사업자번호 중복 확인 후 그래도 등록"}
                </button>
              )}
            </div>
            {duplicateFacility.matchType === "businessRegistrationNo" && (
              <p className="mt-2 text-[11px] leading-relaxed cd-warn-text">
                동일 법인의 본사·공장 등 같은 사업자등록번호를 사용하는 별도 사업장이면 그대로 등록한 뒤 관계 법인으로 묶을 수 있습니다.
              </p>
            )}
          </div>
        )}

        <div className="md:col-span-2 flex items-center justify-end gap-2 pt-2 border-t cd-border-c/70">
          <Link
            href={otherList ? "/external-parties" : "/facilities"}
            className="cd-btn cd-btn-ghost rounded-lg px-4 py-2 text-sm font-semibold cd-text-muted"
          >
            취소
          </Link>
          <button
            type="button"
            onClick={() => handleSubmit()}
            disabled={pending || !companyName.trim()}
            className="rounded-lg px-4 py-2 text-sm font-semibold text-white cd-fill-primary flex items-center gap-1 disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" />
            {pending ? "저장 중…" : "등록"}
          </button>
        </div>
      </section>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="cd-label-text">
        {label}
      </span>
      {children}
    </div>
  );
}

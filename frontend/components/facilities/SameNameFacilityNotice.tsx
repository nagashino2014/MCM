"use client";

import { Save } from "lucide-react";
import { FacilityListingTag } from "@/components/facilities/FacilityListingTag";
import type { SameNameFacility } from "@/lib/facilities/listing-label";

/** 사업장 등록 때 같은 이름의 업체가 이미 있으면 보여 주는 안내 — 기존 업체에 이어서 등록하거나 새로 등록한다. */
export function SameNameFacilityNotice({
  items,
  pending,
  onContinue,
  onRegisterNew,
}: {
  items: SameNameFacility[];
  pending: boolean;
  onContinue: (facility: SameNameFacility) => void;
  onRegisterNew: () => void;
}) {
  return (
    <div role="alert" className="rounded-lg border cd-warn-border cd-warn-bg px-4 py-3 text-sm cd-warn-text">
      <div className="font-semibold">같은 이름의 업체가 이미 있습니다.</div>
      <ul className="mt-2 grid gap-2 max-h-60 overflow-y-auto">
        {items.map((item) => (
          <li key={item.facilityId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border cd-border-c cd-card-bg px-3 py-2">
            <div className="min-w-0 text-xs">
              <a href={`${item.isOther ? "/external-parties" : "/facilities"}?focus=${encodeURIComponent(item.facilityId)}`} target="_blank" rel="noreferrer" className="font-semibold cd-text-primary hover:underline">
                {item.companyName}
              </a>
              <FacilityListingTag facility={item} />
              <div className="mt-0.5 cd-text-muted">
                {item.businessRegistrationNo ?? "사업자번호 없음"} · {item.siteAddress ?? item.region ?? "주소 없음"}
              </div>
            </div>
            {item.continuable && (
              <button type="button" className="cd-btn cd-btn-primary cd-btn-sm" disabled={pending} onClick={() => onContinue(item)}>
                이 업체에 이어서 등록
              </button>
            )}
          </li>
        ))}
      </ul>
      {items.some((item) => item.continuable) && (
        <p className="mt-2 text-xs leading-relaxed">이어서 등록하면 그 업체의 빈 칸만 채웁니다. 담당자와 이미 적힌 값은 그대로 둡니다.</p>
      )}
      <button
        type="button"
        onClick={onRegisterNew}
        disabled={pending}
        className="mt-2 inline-flex items-center gap-1 rounded-lg border cd-warn-border cd-card-bg px-3 py-1.5 text-xs font-semibold cd-warn-text hover:opacity-90 disabled:opacity-50"
      >
        <Save className="w-3.5 h-3.5" />
        {pending ? "저장 중…" : "다른 곳이므로 새로 등록"}
      </button>
    </div>
  );
}

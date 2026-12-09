import { facilityListingLabel } from "@/lib/facilities/listing-label";

/** 업체 검색 목록의 '간이 등록'·'기타 업체' 표시. 사업장 마스터에 있는 곳에는 붙지 않는다. */
export function FacilityListingTag({ facility }: { facility: Parameters<typeof facilityListingLabel>[0] }) {
  const label = facilityListingLabel(facility);
  if (!label) return null;
  return <span className="ml-2 inline-block shrink-0 rounded-md border cd-warn-border cd-warn-bg px-1.5 py-0.5 text-[10px] font-semibold cd-warn-text">{label}</span>;
}

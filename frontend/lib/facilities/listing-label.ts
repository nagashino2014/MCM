/** 같은 이름으로 이미 등록된 업체(POST /api/facilities/manual 의 409 응답 sameNameFacilities). */
export interface SameNameFacility {
  facilityId: string;
  companyName: string;
  businessRegistrationNo: string | null;
  siteAddress: string | null;
  region: string | null;
  source: string;
  isOther: boolean;
  /** 사업자번호·허가 자료가 없어 입력값으로 이어서 등록할 수 있는 곳 */
  continuable: boolean;
}

/**
 * 업체 검색 목록의 구분 표시 — 사업장 마스터 기본 목록에 없는 곳을 알아보게 한다.
 * 간이 등록: 이름만 먼저 등록해 사업자번호가 아직 없는 곳. 기타 업체: 기타 업체·기관 목록에만 있는 곳.
 */
export function facilityListingLabel(facility: { source?: string | null; businessRegistrationNo?: string | null; isOther?: boolean }): string | null {
  if ((facility.source === "quick-register" || facility.source === "mobile-quick") && !facility.businessRegistrationNo) return "간이 등록";
  return facility.isOther ? "기타 업체" : null;
}

export type FacilityGroupCompanyRole = "group_representative" | "affiliate" | "other";

export type FacilityGroupMembershipRelationType = "site" | "operating_company" | "owner_company" | "other";

export interface FacilityGroup {
  groupId: string;
  groupName: string;
  logoPath: string | null;
  totalRevenue: number | null;
  employeeCount: number | null;
  description: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FacilityGroupDivision {
  divisionId: string;
  groupId: string;
  divisionName: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface FacilityGroupCompany {
  companyId: string;
  groupId: string;
  divisionId: string | null;
  companyName: string;
  businessRegistrationNo: string | null;
  address: string | null;
  phoneNumber: string | null;
  logoPath: string | null;
  groupRole: FacilityGroupCompanyRole;
  isHeadquarters: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface FacilityGroupMembership {
  id: number;
  facilityId: string;
  groupId: string;
  companyId: string;
  relationType: FacilityGroupMembershipRelationType;
  startedAt: string | null;
  endedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FacilityGroupInfo {
  group: FacilityGroup;
  division: FacilityGroupDivision | null;
  company: FacilityGroupCompany;
  membership: FacilityGroupMembership;
  /**
   * 같은 그룹에 등록된 모든 회사와 연결된 사업장(자신 포함) — 발주 주체 '소속 법인·모회사' 검증에서 그룹 대표가 계열사 사업장을
   * 발주한 경우(2026-11-18 이웰·웰크론한텍)와 계열사가 다른 관계 법인 사업장을 발주한 경우(2026-12-29 제이오·제이씨케미칼)를 받아 준다.
   */
  groupCompanies?: Array<{ companyName: string; businessRegistrationNo: string | null }>;
}

export interface FacilityGroupTree extends FacilityGroup {
  divisions: Array<FacilityGroupDivision & { companies: FacilityGroupCompany[] }>;
  companies: FacilityGroupCompany[];
}

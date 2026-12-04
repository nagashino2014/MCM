/**
 * 회사 표기 — 서버·화면 공용 부분(DB import 금지). 서버 조회는 lib/company/brand.ts, 화면은 use-company-brand.ts.
 */

import {
  COMPANY_ADDRESS, COMPANY_BIZ_NO, COMPANY_CEO, COMPANY_CONTACT_EMAIL, COMPANY_EN, COMPANY_KO, COMPANY_PHONE,
} from "@/lib/letter/types";
import { COMPANY_FAX, COMPANY_HOMEPAGE } from "@/lib/quote/types";

/** 기존 회사(KESI) — lib/tenant/context.ts DEFAULT_TENANT_ID 와 같은 값(그 파일은 node:async_hooks 라 화면에서 못 부른다). */
export const KESI_TENANT_ID = "kesi";

export interface CompanyBrand {
  tenantId: string;
  /** "주식회사 ○○" — 공문·계약서·증명서 서명줄, 안내 메일. */
  nameKo: string;
  /** "㈜○○" — 견적서 직인줄 등. */
  nameShort: string;
  /** "(주)○○" — 견적서 머리, 차량 소유자, 설문 주최. */
  nameParen: string;
  nameEn: string;
  ceo: string;
  /** 공문·증명서 주소. */
  address: string;
  /** 계약서 주소(계약서 양식 표기). */
  addressAgreement: string;
  /** 견적서 소재지 칸. */
  addressQuote: string;
  /** 견적서 머리 주소줄. */
  addressQuoteHead: string;
  bizNo: string;
  phone: string;
  fax: string;
  contactEmail: string;
  /** 견적서 홈페이지 칸. */
  homepage: string;
}

/** KESI — 기존 상수 그대로(견적서·계약서의 주소 변형도 기존 코드와 같은 식). */
export const KESI_BRAND: CompanyBrand = {
  tenantId: KESI_TENANT_ID,
  nameKo: COMPANY_KO,
  nameShort: "㈜한국환경안전연구원",
  nameParen: "(주)한국환경안전연구원",
  nameEn: COMPANY_EN,
  ceo: COMPANY_CEO,
  address: COMPANY_ADDRESS,
  addressAgreement: "서울특별시 금천구 가산디지털1로 100 에이스골드타워 12층",
  addressQuote: COMPANY_ADDRESS.replace(" (가산동, 에이스골드타워)", ", 에이스골드타워"),
  addressQuoteHead: `${COMPANY_ADDRESS.replace(" (가산동, 에이스골드타워)", "")}, 에이스골드타워 12층`,
  bizNo: COMPANY_BIZ_NO,
  phone: COMPANY_PHONE,
  fax: COMPANY_FAX,
  contactEmail: COMPANY_CONTACT_EMAIL,
  homepage: COMPANY_HOMEPAGE,
};

const CORP_MARK = /^\s*(?:주식회사|\(주\)|㈜)\s*|\s*(?:주식회사|\(주\)|㈜)\s*$/g;

/** 법인명 표기 세 가지 — "(주)에코씨앤엠" → 주식회사 에코씨앤엠 / ㈜에코씨앤엠 / (주)에코씨앤엠. 주식회사가 아니면 그대로. */
export function corpNameForms(legalName: string): Pick<CompanyBrand, "nameKo" | "nameShort" | "nameParen"> {
  const name = legalName.trim();
  const core = name.replace(CORP_MARK, "").trim();
  if (!core || core === name) return { nameKo: name, nameShort: name, nameParen: name };
  return { nameKo: `주식회사 ${core}`, nameShort: `㈜${core}`, nameParen: `(주)${core}` };
}


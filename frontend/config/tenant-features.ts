/**
 * 회사별 기능 스위치 목록 — 멀티 테넌트 MT-2 2차(docs/multi-tenant-ecocnm-blueprint.md §6).
 *
 * 기능 하나 = 화면·API 경로 + 권한키 접두어 + 내부 틱. 회사가 끈 기능은
 *  - 메뉴·전역 검색·매뉴얼에서 숨기고(config/menu.ts·lib/manual/match.ts),
 *  - 미들웨어가 경로를 막고(lib/auth/edge-config.ts — 화면은 /forbidden, API 는 403),
 *  - 권한 판정이 그 기능의 권한키를 없는 것으로 보고(lib/auth/rbac.ts),
 *  - 내부 틱은 그 회사를 건너뛴다(lib/tenant/route-scope.ts).
 * 값은 tenant_features 표(384)에 있고 행이 없으면 켜짐. 로그인·세션 갱신 시 토큰에 실린다(권한 요약과 같은 시점).
 *
 * ⚠ 미들웨어(edge runtime)가 import 한다 — Node 모듈·DB 를 넣지 말 것.
 */

export interface TenantFeatureDef {
  key: string;
  label: string;
  /** 경로 접두(그 경로와 하위). 끝이 "$" 면 그 경로만. 화면과 API 를 함께 적는다. */
  routes: readonly string[];
  /** 이 기능에만 쓰는 권한키 접두어("intel." 등). */
  permissionPrefixes: readonly string[];
  /** 이 기능의 내부 틱(app/api/internal/<tag>). */
  ticks: readonly string[];
}

export const TENANT_FEATURES: readonly TenantFeatureDef[] = [
  {
    key: "intel",
    label: "영업 발굴(API·스크래핑·RAG·데이터 수집)",
    routes: ["/sales/intel", "/sales/rag", "/data", "/api/sales/intel", "/api/sales/rag", "/api/collect", "/api/collection-configs", "/api/scraper"],
    permissionPrefixes: ["intel.", "data."],
    ticks: ["intel-briefing-tick"],
  },
  {
    key: "bid",
    label: "공공입찰(입찰 알림·증빙서류 패키지)",
    routes: ["/sales/bids", "/api/sales/bids", "/api/sales/upcoming-bids"],
    permissionPrefixes: [],
    ticks: ["bid-collect-tick", "bid-notify-tick"],
  },
  {
    key: "catalog",
    label: "회사소개서",
    routes: ["/sales/catalog", "/api/catalog"],
    permissionPrefixes: ["catalog."],
    ticks: ["catalog-refresh-tick"],
  },
  {
    key: "proposal",
    label: "용역 제안서",
    routes: ["/sales/proposals", "/api/sales/proposals"],
    permissionPrefixes: [],
    ticks: [],
  },
  {
    key: "bonus",
    label: "성과급 산정",
    routes: ["/staffing$", "/staffing/evaluations", "/staffing/statements", "/api/bonus", "/api/bonus-source", "/api/staffing/evaluations"],
    permissionPrefixes: ["bonus."],
    ticks: [],
  },
  {
    key: "payroll",
    label: "급여(급여대장·명세서·근로계약·연말정산)",
    routes: ["/payroll", "/api/payroll"],
    permissionPrefixes: ["payroll."],
    ticks: [],
  },
  {
    key: "finance",
    label: "재무(바로빌·전표·부가세·경비 정산)",
    routes: ["/finance", "/api/finance", "/api/home/finance-alerts"],
    permissionPrefixes: ["finance.", "recon.", "taxinvoice."],
    ticks: ["card-slip-tick"],
  },
];

export const TENANT_FEATURE_KEYS: readonly string[] = TENANT_FEATURES.map((f) => f.key);

/** 권한 요약(perms)에 끼워 넣는 "회사에서 끈 기능" 표식 — 권한키와 겹치지 않는 형식. */
export const FEATURE_OFF_MARK = "!feature:";

export function featureOffMarks(featuresOff: readonly string[] | null | undefined): string[] {
  return (featuresOff ?? []).map((k) => FEATURE_OFF_MARK + k);
}

/** perms 에 실린 표식에서 끈 기능 목록을 꺼낸다. */
export function featuresOffOf(perms: readonly string[] | null | undefined): string[] {
  return (perms ?? []).filter((p) => p.startsWith(FEATURE_OFF_MARK)).map((p) => p.slice(FEATURE_OFF_MARK.length));
}

function routeMatches(route: string, pathname: string): boolean {
  if (route.endsWith("$")) return pathname === route.slice(0, -1);
  return pathname === route || pathname.startsWith(route + "/");
}

/** 경로(쿼리 포함 가능)가 속한 기능 — 없으면 null. */
export function featureOfPath(pathOrHref: string): string | null {
  const path = pathOrHref.split("?")[0];
  for (const f of TENANT_FEATURES) if (f.routes.some((r) => routeMatches(r, path))) return f.key;
  return null;
}

/** 끈 기능 목록 기준으로 경로가 막혔는가. */
export function isPathOffFor(pathOrHref: string, featuresOff: readonly string[]): boolean {
  if (featuresOff.length === 0) return false;
  const f = featureOfPath(pathOrHref);
  return f != null && featuresOff.includes(f);
}

/** perms(표식 포함) 기준으로 경로가 막혔는가 — 메뉴·매뉴얼·미들웨어용. */
export function isPathFeatureOff(pathOrHref: string, perms: readonly string[] | null | undefined): boolean {
  return isPathOffFor(pathOrHref, featuresOffOf(perms));
}

export function featureOfPermission(permissionKey: string): string | null {
  for (const f of TENANT_FEATURES) if (f.permissionPrefixes.some((p) => permissionKey.startsWith(p))) return f.key;
  return null;
}

export function featureOfTick(tag: string): string | null {
  for (const f of TENANT_FEATURES) if (f.ticks.includes(tag)) return f.key;
  return null;
}

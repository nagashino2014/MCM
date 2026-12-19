import {
  House,
  Factory,
  FileSignature,
  Briefcase,
  Database,
  Trash2,
  ClipboardList,
  ClipboardCheck,
  Mail,
  UserCog,
  Wallet,
  Building2,
  Users as UsersIcon,
  UserPlus,
  BookUser,
  Megaphone,
  CalendarDays,
  CalendarClock,
  ListChecks,
  Layers,
  ListTree,
  CarFront,
  SlidersHorizontal,
  Landmark,
  FolderOpen,
  ScrollText,
  Award,
  type LucideIcon,
} from "lucide-react";
import { hasAnyPerm } from "@/lib/auth/perms";
import { menuPermissionKeys } from "./menu-permissions";
import { isPathFeatureOff } from "./tenant-features";

/** 사이드바 카운트 뱃지 데이터 키(/api/nav/badges 응답 필드와 매핑). */
export type MenuBadgeKey = "mailUnread" | "approvalPending" | "todoDue";

export interface MenuSubItem {
  title: string;
  href: string;
  /** 명시 override — 미지정 시 href 로 경로별 권한표(config/menu-permissions.ts)를 조회한다. */
  permissionKey?: string | readonly string[];
}

export interface MenuItem {
  title: string;
  href: string;
  icon: LucideIcon;
  submenu?: MenuSubItem[];
  comingSoon?: boolean;
  /**
   * 사이드바 카테고리 그룹(G1 IA — docs/groupware-ux-overhaul-blueprint.md §2.1):
   * 홈(home) / 협업(collab) / 업무(work) / 사업 운영(main) / 관리(system)
   */
  group?: "home" | "collab" | "work" | "main" | "system";
  /** 카운트 뱃지(안읽은 메일·미결재) 데이터 키. */
  badgeKey?: MenuBadgeKey;
  /**
   * 이 메뉴를 보려면 필요한 권한키(배열이면 하나라도 보유). 미지정 시 href 로 경로별 권한표를 조회한다.
   * 보유 여부는 세션의 권한 요약(session.user.perms, lib/auth/perms.ts)으로 판정한다 —
   * role(minRole) 기반 노출은 role 일원화(2026-10-19, WP5)로 폐지. 역할별 기대값은
   * docs/open-test-permission-plan-2026-10-19.md §4.1.
   */
  permissionKey?: string | readonly string[];
}

export const MENU_ITEMS: MenuItem[] = [
  // ── 홈 ────────────────────────────────────────────
  {
    title: "홈",
    href: "/home",
    icon: House,
    group: "home",
  },
  // ── 협업 (그룹웨어 코어 — 최상단) ──────────────────
  {
    title: "메일",
    href: "/mail",
    icon: Mail,
    group: "collab",
    badgeKey: "mailUnread",
  },
  {
    title: "전자결재",
    href: "/approval",
    icon: ClipboardCheck,
    submenu: [
      { title: "전자결재 홈", href: "/approval" },
      { title: "참조·열람 문서", href: "/approval?box=watched" },
      // 관리자가 받은 반려 요청(2026-12-07) — 경로가 전자결재 홈과 같아 권한키를 직접 적는다
      { title: "반려 요청", href: "/approval?box=cancel-requests", permissionKey: "approval.manage" },
      { title: "공문 작성", href: "/approval/letter" },
      { title: "내부고시 작성", href: "/approval/notice" },
      { title: "문서 상세 조회", href: "/approval/search" },
      { title: "양식별 문서 조회", href: "/approval/records" },
      { title: "데이터 분석", href: "/approval/analytics" },
      { title: "결재 인사이트", href: "/approval/insights" },
      { title: "부재·대결 설정", href: "/approval/absence" },
    ],
    group: "collab",
    badgeKey: "approvalPending",
  },
  // 파일 · 문서함 — 파일함(전 소스 업로드 파일 통합 관리, files.manage RBAC) + 전자결재에서 이동한 문서함.
  {
    title: "파일 · 문서함",
    href: "/files",
    icon: FolderOpen,
    submenu: [
      { title: "파일함", href: "/files" },
      { title: "문서함", href: "/approval/archive" },
      { title: "개인문서함", href: "/files/personal" },
    ],
    group: "collab",
  },
  {
    title: "주소록·조직도",
    href: "/directory",
    icon: BookUser,
    group: "collab",
  },
  {
    title: "공지·게시판",
    href: "/board",
    icon: Megaphone,
    group: "collab",
  },
  // 사규·내규 — 사규 규정집 상시 열람(rules.view) + 원문 임포트·개정·동의 수집(rules.manage, 193)
  //   + 내부 규정(사규와 별도 규정집, 266) 작성·일람. 임포트·검수·작성은 rules.manage(권한표).
  {
    title: "사규·내규",
    href: "/rules",
    icon: ScrollText,
    submenu: [
      { title: "사규 열람", href: "/rules" },
      { title: "사규 원문 임포트·검수", href: "/rules/admin" },
      { title: "내부 규정 작성", href: "/rules/internal/edit" },
      { title: "내부 규정 일람", href: "/rules/internal" },
    ],
    group: "collab",
  },
  {
    title: "일정",
    href: "/calendar",
    icon: CalendarDays,
    group: "collab",
  },
  // 할 일(274, docs/todo-kanban-blueprint.md §7.1) — 전 직원, 뱃지 = 오늘+지연 건수. 탭·상세는 query(?tab=&item=)로 같은 메뉴.
  {
    title: "할 일",
    href: "/todo",
    icon: ListChecks,
    group: "collab",
    badgeKey: "todoDue",
  },
  {
    title: "자산 예약",
    href: "/assets/reservations",
    icon: CarFront,
    submenu: [
      { title: "이용 현황", href: "/assets/reservations" },
      { title: "자산 관리", href: "/assets" },
    ],
    group: "collab",
  },
  // 설문 — 사내 설문(앱 내부 응답 수집) · 외부 설문(구글 폼 링크 + QR 배포 이미지). 마이그 246, survey.*.
  // 사내 설문은 전 직원이 참여하고, 외부 설문은 survey.manage(권한표) 보유자에게만 보인다.
  {
    title: "설문",
    href: "/survey/internal",
    icon: ClipboardCheck,
    submenu: [
      { title: "사내 설문", href: "/survey/internal" },
      { title: "외부 설문", href: "/survey/external" },
    ],
    group: "collab",
  },
  // ── 업무 ──────────────────────────────────────────
  // 업무추진계획 — 보고 작성/목록 work_plan.view · 부서장 감독 work_plan.merge|lock_release · 임원 검토·발표 work_plan.directive.
  {
    title: "업무추진계획",
    href: "/work-plan",
    icon: ClipboardList,
    submenu: [
      { title: "보고 작성/목록", href: "/work-plan" },
      { title: "부서장 감독", href: "/work-plan/oversight" },
      { title: "임원 검토·지시", href: "/work-plan/exec" },
      { title: "발표 모드", href: "/work-plan/present" },
    ],
    group: "work",
  },
  // 성과급 산정 — bonus.view(부서장 self_dept·임원·관리자·인사).
  {
    title: "성과급 산정",
    href: "/staffing",
    icon: UserCog,
    submenu: [
      { title: "지급 대상 LIST", href: "/staffing" },
      { title: "참여도·평점", href: "/staffing/evaluations" },
      { title: "지급 명세서 생성", href: "/staffing/statements" },
    ],
    group: "work",
  },
  // 수행인력 실적 — 인력별 수행 용역 이력·KPI·증빙 일괄 출력(2026-10-02 신설).
  // 관리자·임원(전사)·부서장(소속 부서)만 노출 — 일반 직원은 본인 것도 조회 불가.
  {
    title: "수행인력 실적",
    href: "/staffing/records",
    icon: Award,
    group: "work",
    permissionKey: "staffing.record.view",
  },
  // 급여·근로계약 — 급여대장·근로계약 관리(docs/payroll-labor-contract-blueprint.md).
  // 본인용(내 급여명세서·내 연말정산)은 전 직원, 전 직원 데이터를 다루는 관리 화면은 payroll.view(291) 보유자.
  {
    title: "급여·근로계약",
    href: "/payroll/my",
    icon: Wallet,
    submenu: [
      { title: "내 급여명세서", href: "/payroll/my" },
      { title: "내 연말정산", href: "/payroll/my-yearend" },
      { title: "급여대장", href: "/payroll" },
      { title: "직원별 연봉·근로계약", href: "/payroll/contracts" },
      // 연말정산(P8) — 총급여·기납부 자동 + 간소화 PDF 파싱 + 결정세액 계산.
      { title: "연말정산", href: "/payroll/yearend" },
      { title: "급여 항목·설정", href: "/payroll/settings" },
    ],
    group: "work",
  },
  // 근태·휴가 — 전자결재 하위에서 HR 모듈로 승격(§2.3). 라우트 경로는 무변경(/approval/*).
  // 본인용(내 휴가·내 근태)은 전 직원, 전 직원 데이터를 다루는 관리 화면은 staffing.edit 보유자(§6-4).
  {
    title: "근태·휴가",
    href: "/approval/my-hr",
    icon: CalendarClock,
    submenu: [
      { title: "내 휴가·근태", href: "/approval/my-hr" },
      { title: "직원별 휴가 관리", href: "/approval/leave" },
      { title: "근태·초과근무 관리", href: "/approval/attendance" },
      // 증명서 발급 관리(FRM-P2, 204) — 증명신청서 승인 건의 발급 파이프라인.
      { title: "증명서 발급 관리", href: "/approval/certificates" },
      { title: "연차촉진제도 관리", href: "/approval/leave-promotion" },
      { title: "휴무일 지정", href: "/approval/holidays" },
      { title: "휴가 종류 규정", href: "/approval/leave-types" },
    ],
    group: "work",
  },
  // ── 사업 운영 (원 PermitIQ 도메인 — 보존) ──────────
  {
    title: "사업장",
    href: "/facilities",
    icon: Factory,
    group: "main",
  },
  // 사업장 마스터에 두지 않는 기관·거래 없는 업체(342, 2026-11-06 사용자 요청).
  {
    title: "기타 업체·기관",
    href: "/external-parties",
    icon: BookUser,
    submenu: [
      { title: "목록", href: "/external-parties" },
      { title: "연락처 가져오기", href: "/external-parties/import" },
      // 메일 주소에서 '주소록 추가'로 만든 간이 업체·담당자(357, 2026-11-12). 관리자는 확정·상세정보 요청, 직원은 보완.
      { title: "간이 등록", href: "/external-parties/quick" },
    ],
  },
  {
    title: "계약",
    href: "/contracts",
    icon: FileSignature,
    submenu: [
      // 매입 계약 관리가 생기며 '계약 관리' → '매출 계약 관리'로 개칭(2026-11-02 사용자 요청). 경로는 그대로.
      { title: "매출 계약 관리", href: "/contracts" },
      // 매입 계약 관리(331) — 외주·구독·임대·관리 계약. purchase.view(관리자·대표이사)로 한정(345).
      { title: "매입 계약 관리", href: "/contracts/purchase" },
      { title: "Dashboard", href: "/contracts/dashboard" },
      { title: "수주/수금/발행 현황", href: "/contracts/billing" },
      // 부서 수주·수금 현황(299) — 부서장 전용(billing.dept.view). 전사 현황은 관리자·인사/회계·대표이사만.
      { title: "부서 수주·수금 현황", href: "/contracts/dept-billing" },
      { title: "계약서 작성", href: "/contracts/agreements" },
      { title: "착수계·준공계 작성", href: "/contracts/deliverables" },
      { title: "다운로드/증명서 생성", href: "/contracts/downloads" },
      { title: "대외 신고 대기열", href: "/contracts/filings" },
    ],
    group: "main",
  },
  // 재무 — 바로빌 연동. docs/barobill-finance-blueprint.md F0~F5. finance.view 보유자(관리자·임원 조회).
  // 소메뉴 4개로 나누고, 각 소메뉴 안에서만 탭을 쓴다(연결 관리·부가세는 단일 화면이라 탭 없음).
  {
    title: "재무",
    href: "/finance",
    icon: Landmark,
    submenu: [
      { title: "연결 관리", href: "/finance?tab=connections" },
      { title: "계좌·카드 원장", href: "/finance?tab=bank" },
      { title: "계산서·수금", href: "/finance?tab=invoice" },
      // 부가세 신고(P5) — 카드 집계 + 홈택스 매입·매출 수집 + 신고서 자동 작성.
      { title: "부가세 신고", href: "/finance?tab=vat" },
      // 전표·장부(P3) — 자동분개·계정별원장·시산표+백테스트. accounting-expansion-blueprint §5 P3.
      { title: "전표·장부", href: "/finance?tab=journal" },
      // 손익·자금(P4) — 월별 손익·자금수지 전망.
      { title: "손익·자금", href: "/finance?tab=pnl" },
      // 자산·예산(P6) — 고정자산 상각·운행기록부·연간 예산.
      { title: "자산·예산", href: "/finance?tab=fixedassets" },
      // 개인카드 경비 정산(FRM-P6) — 월 1회 일괄 정산·CMS 생성·부가세 자료 발송.
      { title: "경비 정산", href: "/finance?tab=expsettle" },
    ],
    group: "main",
  },
  {
    title: "영업/마케팅",
    href: "/sales",
    icon: Briefcase,
    submenu: [
      { title: "Salesboard", href: "/sales" },
      { title: "담당자 정보 관리", href: "/sales/contacts" },
      { title: "API & 스크래핑", href: "/sales/intel" },
      { title: "RAG & 영업 발굴", href: "/sales/rag" },
      { title: "공공입찰", href: "/sales/bids" },
      // 견적서 작성 — 전자결재 하위에서 영업으로 이동(2026-10-01 사용자 요청). 라우트 경로는 무변경(/approval/quote).
      { title: "견적서 작성", href: "/approval/quote", permissionKey: "sales.view" },
      // 회사소개서(카탈로그) — 지표·실적 노출·인물·고객사 로고(catalog.view, 관리 화면은 catalog.manage). docs/company-catalog-blueprint.md
      { title: "회사소개서", href: "/sales/catalog" },
      { title: "용역 제안서", href: "/sales/proposals" },
    ],
    group: "main",
  },
  {
    title: "데이터",
    href: "/data/status",
    icon: Database,
    submenu: [
      { title: "수집 현황", href: "/data/status" },
      { title: "검수 대기열", href: "/data/review" },
      { title: "설정", href: "/data/settings" },
    ],
    group: "main",
  },
  // ── 관리 (운영자) ─────────────────────────────────
  // 서브메뉴별 권한키가 다르다(계정 account.manage·rbac.* / 접속기록 security.access_log / AI ai.usage.view / 연동 ops.integration.view / 첨부 security.attachment_policy).
  // 상위 항목은 보이는 서브메뉴가 하나라도 있으면 노출된다.
  {
    title: "사용자 관리",
    href: "/admin/users",
    icon: UsersIcon,
    submenu: [
      { title: "계정·권한 관리", href: "/admin/users" },
      { title: "사용자 등록", href: "/admin/users/registry" },
      // 직급 관리(2026-12-07) — 직급 이름·순위·기본 권한 템플릿 추가·수정·삭제. org.edit.
      { title: "직급 관리", href: "/admin/users/positions" },
      // 직원 일람표(2026-11-08) — 1명 1행 직위·연령·학력·경력·자격증·연봉. 표는 staffing.view 전사, 연봉 칸은 payroll.view 전사.
      { title: "직원 일람표", href: "/admin/users/roster" },
      // 접속기록(PR-P1) — 로그인·열람·다운로드 이력. security.access_log RBAC 가드.
      { title: "접속기록 조회", href: "/admin/access-log" },
      // AI API 사용량·과금(docs/ai-api-usage-management-blueprint.md P1) — ai.usage.view RBAC 가드.
      { title: "AI API 사용량", href: "/admin/ai-usage" },
      // 외부 연동 상태(316, docs/integration-watchdog-blueprint.md) — 근태·영업 수집·입찰·바로빌 신선도. ops.integration.view RBAC 가드.
      { title: "외부 연동 상태", href: "/admin/integrations" },
      // 메일·메신저 첨부 확장자 정책(262) — 전사 기본 + 인원별 예외. security.attachment_policy RBAC 가드.
      { title: "첨부 확장자 정책", href: "/admin/attachment-policy" },
    ],
    group: "system",
  },
  {
    title: "회사 프로필 관리",
    href: "/admin/company-profile",
    icon: Building2,
    group: "system",
  },
  // 통합허가 대상 업종 단일 원천(325) — 사업장·계약·영업·AI 분류가 같은 목록을 읽는다. master.permit_industry.manage RBAC 가드.
  {
    title: "통합허가 업종",
    href: "/admin/permit-industries",
    icon: Layers,
    group: "system",
  },
  // 계약 용역 대분류·세분류 단일 원천(348) — 계약 입력·변경계약·견적·계약서 화면이 같은 목록을 읽는다. master.contract_service.manage RBAC 가드.
  {
    title: "용역 분류",
    href: "/admin/contract-service-categories",
    icon: ListTree,
    group: "system",
  },
  // 홍보·채용공고 — 클로드 디자인 핸드오프 템플릿 기반 채용공고 편집기(마이그 212, recruit.*).
  {
    title: "홍보·채용공고",
    href: "/admin/recruit",
    icon: UserPlus,
    submenu: [
      { title: "채용 공고 관리", href: "/admin/recruit" },
      { title: "템플릿 관리", href: "/admin/recruit/templates" },
    ],
    group: "system",
  },
  // 결재 운영(양식·정책·알림) — 전자결재 하위에서 관리로 이동(§2.3, 운영자 기능). approval.manage.
  {
    title: "결재 운영 설정",
    href: "/approval/forms",
    icon: SlidersHorizontal,
    submenu: [
      { title: "양식 관리", href: "/approval/forms" },
      { title: "데이터 의미 사전", href: "/approval/semantic-concepts" },
      { title: "데이터 관계 맵", href: "/approval/semantics" },
      { title: "데이터 지표", href: "/approval/metrics" },
      { title: "사전검토 정책", href: "/approval/policies" },
      { title: "전결 규정", href: "/approval/final-rules" },
      { title: "고정 결재선", href: "/approval/fixed-lines" },
      { title: "미계약 업체 정리", href: "/approval/unlisted-companies" },
      { title: "결재 알림 설정", href: "/approval/settings" },
    ],
    group: "system",
  },
  // 휴지통 — trash.view(부서장·영업관리·관리자).
  {
    title: "휴지통",
    href: "/trash",
    icon: Trash2,
    group: "system",
  },
];

/** 항목(또는 서브 항목)이 요구하는 권한키 — 명시 override 가 없으면 경로별 권한표에서 가져온다. */
export function menuRequiredKeys(entry: { href: string; permissionKey?: string | readonly string[] }): readonly string[] {
  if (entry.permissionKey === undefined) return menuPermissionKeys(entry.href);
  return typeof entry.permissionKey === "string" ? [entry.permissionKey] : entry.permissionKey;
}

/** 모든 메뉴·서브메뉴가 요구하는 권한키 집합(점검·테스트용). */
export const MENU_PERMISSION_KEYS: string[] = [
  ...new Set(
    MENU_ITEMS.flatMap((m) => [...menuRequiredKeys(m), ...(m.submenu ?? []).flatMap((s) => menuRequiredKeys(s))])
  ),
];

/** 서브메뉴 항목 중 보유 권한으로 열 수 있는 것 — 근태·휴가처럼 본인용/관리용이 한 메뉴에 섞인 경우. */
export function visibleSubmenu(item: MenuItem, perms: readonly string[]): MenuSubItem[] {
  return (item.submenu ?? []).filter((s) => hasAnyPerm(perms, menuRequiredKeys(s)) && !isPathFeatureOff(s.href, perms));
}

/**
 * 메뉴 노출 판정 — 권한 요약(perms)만 본다.
 * 서브메뉴가 있으면 보이는 서브가 하나라도 있어야 노출(상위 href 의 키는 서브가 대표한다).
 */
export function isMenuVisible(item: MenuItem, perms: readonly string[]): boolean {
  if (item.submenu && item.submenu.length > 0) return visibleSubmenu(item, perms).length > 0;
  return hasAnyPerm(perms, menuRequiredKeys(item)) && !isPathFeatureOff(item.href, perms);
}

/**
 * 상위 메뉴의 대표 이동 경로 — 사이드바 대메뉴 클릭(펼침·레일·드로어)·전역 검색이 쓴다.
 * 서브메뉴가 있으면 권한상 보이는 첫 서브메뉴로 보낸다(2026-11-12 직원 요청 4 — 대메뉴를 누르면 첫 소메뉴가 바로 열림).
 * 예: 파일함(files.manage) 없는 직원의 "파일 · 문서함" → 문서함, 재무 → 연결 관리(/finance?tab=connections).
 * 대메뉴 href 는 모두 첫 서브메뉴와 같은 화면이라(재무 /finance 도 기본 탭이 연결 관리) 잃는 화면은 없다.
 */
export function menuEntryHref(item: MenuItem, perms: readonly string[]): string {
  if (!item.submenu?.length) return item.href;
  return visibleSubmenu(item, perms)[0]?.href ?? item.href;
}

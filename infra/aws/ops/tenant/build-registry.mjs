#!/usr/bin/env node
// MT-0 표 분류 등록부 초안 생성 — schema-inventory.json(scan-migrations.mjs 산출) + 아래 분류 규칙.
//
// 등급(docs/multi-tenant-ecocnm-blueprint.md §3)
//   T 테넌트 소유(회사 업무 데이터) · P 그룹 공유(사업장·연락처·영업) · G 공용 참조(공공·법정 기준) · S 플랫폼
// 규칙에 걸리지 않는 표는 T(기본값)로 두고 reason='default-T' 로 표시한다 — 사람이 검토해 확정한다.
// 산출: infra/aws/ops/tenant-table-registry.json (MT-1 이후 test:tenant-registry 가 이 파일을 기준으로 검사)
//
// 사용: node infra/aws/ops/tenant/build-registry.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(here, "..", "..");
const inv = JSON.parse(fs.readFileSync(path.join(here, "schema-inventory.json"), "utf8"));
const outPath = path.resolve(here, "..", "tenant-table-registry.json");

// ── 분류 규칙 ────────────────────────────────────────────────────────────────
/** G 공용 참조 — 회사와 무관한 공공 수집물·법정 기준표·시스템 카탈로그 */
const G = {
  permit_industries: "통합허가 업종 기준(325, KSIC 11차) — 공공 기준",
  permit_scales: "허가 규모 기준 — 공공 기준",
  dart_corp_codes: "DART 법인 코드 — 공공 수집",
  public_bid_notices: "나라장터 입찰공고 원본 — 공공 수집",
  public_order_plans: "나라장터 발주계획 원본 — 공공 수집",
  public_prior_specs: "나라장터 사전규격 원본 — 공공 수집",
  income_tax_brackets: "소득세 세율표 — 법정",
  corp_tax_params: "법인세 기준 — 법정",
  yearend_tax_params: "연말정산 기준값 — 법정",
  depreciation_rates: "감가상각 내용연수·상각률 — 법정",
  vat_deposit_interest_rates: "간주임대료 정기예금 이자율 — 고시",
  ai_model_prices: "AI 모델 단가 — 공급사 가격표",
  permissions: "권한 키 카탈로그 — 코드와 1:1 시스템 목록(템플릿·부여는 T)",
  attachment_ext_catalog: "첨부 확장자 카탈로그 — 시스템 목록(회사 정책은 T)",
  trip_route_cache: "경로 거리 캐시 — 주소 쌍 기준, 회사 무관",
  quote_labor_rates: "엔지니어링 노임단가(공표) — 검토: 회사가 고쳐 쓰면 T",
  quote_labor_rate_sync_log: "노임단가 동기화 이력 — quote_labor_rates 와 같은 등급",
  intel_source_documents: "영업 발굴 원천 문서(뉴스·공고) — 공공 수집",
  intel_source_document_revisions: "원천 문서 개정 — 공공 수집",
  intel_collect_state: "수집기 진행 상태 — 수집기 단위",
  intel_embeddings: "원천 문서 임베딩 — 검토: 회사 데이터 임베딩이 섞이면 분리",
  intel_indicator_observations: "공공 지표 관측값",
  scraper_sources: "범용 스크래퍼 소스 — 수집기 설정(검토: 회사별 수집 대상이면 T)",
  scraper_endpoints: "범용 스크래퍼 엔드포인트 — scraper_sources 와 같은 등급",
  scraper_run_logs: "스크래퍼 실행 이력 — 수집기 단위",
  scrape_logs: "IEPS 수집 이력 — 수집기 단위",
  collection_configs: "IEPS 수집 설정 — 수집기 단위",
};

/** S 플랫폼 — 테넌트 전체를 가로지르는 라우팅·운영 표 */
const S = {
  mail_domains: "메일 도메인 원장 — 두 회사가 koensain.com 공용(§6-3)",
  mailbox_addresses: "메일 주소 원장 — 주소 하나=회사 하나, tenant_id 열 추가(§6-3)",
  mail_aliases: "메일 별칭 → 메일함 라우팅 — 수신 시 회사 판정 전에 조회, tenant_id 열 추가",
  aws_migration_jobs: "AWS 이관 작업 기록 — 운영",
  integration_heartbeats: "배치·수집기 생존 신호 — 검토: 회사별 연동(바로빌 등)이면 tenant_id 포함",
  integration_health: "연동 감시 판정 — 검토: integration_heartbeats 와 같은 등급",
  tenant_groups: "회사 그룹(383)",
  tenants: "회사(383) — 회사 문맥 판정·로그인 목록",
  tenant_features: "회사별 기능 스위치(384)",
  tenant_transfer_log: "회사 간 소속 이동 기록(396) — 출발·도착 회사 열, 앱은 읽기만(옛 회사 세션 끊기)",
};

/** P 그룹 공유 — 사업장 마스터·연락처·영업 정보(12-01 결정 1) */
const P_PREFIXES = ["facility_", "sales_"];
const P_EXTRA = {
  facilities: "사업장 마스터",
  permits: "사업장 허가(IEPS) — 사업장과 함께 공유",
  intel_facility_candidates: "영업 발굴 → 사업장 후보 — 승격 결과가 그룹 공유 마스터",
  intel_business_links: "사업장↔사업 연결 — 검토",
  contact_import_batches: "연락처 가져오기 묶음 — 검토: 사업장 연락처로 들어가므로 P, 작업 이력만이면 T",
  contact_import_companies: "연락처 가져오기 업체 — contact_import_batches 와 같은 등급",
  contact_import_rows: "연락처 가져오기 행 — contact_import_batches 와 같은 등급",
  contact_quick_registrations: "주소록 간이 등록(357) — 검토",
};
/** 규칙상 G 로 보이지만 회사 부서·사용자·사업장을 FK 로 물고 있어 T 로 두는 표(1단계 에코씨앤엠 intel 끔) */
const T_EXPLICIT = {
  intel_projects: "검토: 공공 사업 추출물이지만 owning_dept_id·created_by·facility_id FK 로 KESI 영업과 묶여 있음 — 상용화 때 원천(G)/평가(T) 분리",
  intel_project_events: "검토: intel_projects 와 같은 등급",
  intel_project_signals: "검토: intel_projects 와 같은 등급",
  intel_signals: "검토: facility_id·linked_project_id(sales_projects) FK — KESI 매칭 결과",
};

/** P 접두어에 걸리지만 회사 소유(T)인 표 */
const P_EXCEPT_T = {
  facility_service_categories: "검토: 사업장별 거래(계약) 유형이면 T — 회사마다 계약 유형이 다름(에코씨앤엠=기술진단)",
};

/** 재무 설치 계약·감시 표 — 열 추가만, FK·함수 정의 변경 금지(331 사고) */
const FINANCE_PREFIXES = ["finance_", "vat_", "journal_", "transaction_", "recognition_", "recon_", "fiscal_", "card_", "bank_", "tax_invoice", "hometax_", "opening_balances", "fixed_assets", "ledger_import_", "income_payment_ledger", "receivable_", "expense_", "budget_lines"];

/** 회사소개서·제안서 등 1단계에서 에코씨앤엠에 끄는 기능의 표 */
const FEATURE_OFF_PREFIXES = { catalog_: "catalog", proposal_: "proposal", intel_: "intel", bid_: "bid", bonus_: "bonus" };

/** `_id` 로 끝나지만 무작위가 아닌(사람이 정한) 키 열 — 회사 간 충돌 가능 */
const NATURAL_ID_COLUMNS = new Set(["external_id", "adt_emp_id", "login_id"]);

/** 코드가 ID 문자열을 직접 쓰는 시드 표 — 두 회사에 같은 ID 가 있어야 하므로 복합 PK(MT-0 조사: frm-* 28종·34파일, tpl-* 13종·10파일) */
const CODE_FIXED_ID_TABLES = {
  approval_forms: "코드 상수 frm-*(QUOTE_FORM_ID 등)",
  approval_form_versions: "approval_forms 와 묶음",
  approval_form_actions: "approval_forms 와 묶음",
  approval_form_folders: "양식 폴더 시드",
  approval_line_templates: "form_id 기준 결재선 틀",
  permission_templates: "코드 상수 tpl-*(tpl-system-admin·tpl-ceo 등)",
  contract_service_types: "type_id 시드(KESI 5종) — 에코씨앤엠은 tech-diagnosis",
  contract_service_subtypes: "subtype_id = type_id||'-'||순번 시드",
  // MT-5 2차(393·394): 이름은 *_id 지만 코드가 상수 한 행('default'·'budget-org')으로 쓰는 단일 행 설정 표 —
  // MT-3 판정에서 대리 키로 오인돼 빠졌다. 회사마다 자기 행이 있어야 한다.
  company_profile: "단일 행 profile_id='default'(lib/company/profile.ts)",
  leave_settings: "단일 행 id='default'(lib/approval/leave.ts)",
  attendance_settings: "단일 행 id='default'(lib/adt/settings.ts)",
  meal_out_alert_settings: "단일 행 id='default'(lib/approval/meal-return.ts)",
  ai_budgets: "전체 예산 budget_id='budget-org'(lib/ai/budget.ts)",
};

/** 대리 키 열(*_id)이 들어 있어도 회사 범위가 필요한 고유 키 — 그 열이 코드 고정 ID(tpl-*·frm-*·분류 ID·'budget-org')이거나
 *  NULL 이 되는 열이라 전역 유일이 보장되지 않는다(MT-5 2차 393·394에서 보완). 키 = "표:열+열". */
const FORCE_SCOPE_KEYS = {
  "permission_template_grants:template_id+permission_key+scope_kind+coalesce(scope_dept_id, '__null__')": "template_id = 코드 고정 tpl-*",
  "contract_service_subtypes:type_id+label": "type_id = 회사별 분류 ID",
  "approval_final_rules:form_id+coalesce(user_id, '')+dept_head": "부서장 전결 규칙은 user_id 가 NULL",
  "ai_budget_alerts:budget_id+ym+kind+pct+coalesce(day, '')": "budget_id = 코드 고정 'budget-org'",
};

/** 회사 범위로 바꾸지 않고 일부러 전역 유일로 두는 키 */
const GLOBAL_KEEP = {
  "mailboxes:address": "두 회사가 koensain.com 공용 — 주소는 전체에서 하나(§6-3)",
  "mailboxes:local_part": "같은 이유",
  "users:email_local": "메일 주소 앞자리 = 전역 유일(관리 전용 계정은 NULL)",
  "password_reset_tokens:token_hash": "무작위 토큰",
  "mail_large_attachments:token": "무작위 토큰",
  "agreement_clause_library:body_hash": "검토: 조항 본문 해시 — 회사별 조항 라이브러리면 scope",
};

/** 재무 설치 계약(frontend/lib/finance/*-definition-contract.json)이 구조·RLS 속성을 고정한 표 — MT-1/3/4 제외, MT-F 에서 계약과 함께 */
const FINANCE_PINNED = new Set();
const financeDir = path.resolve(migrationsDir, "..", "..", "frontend", "lib", "finance");
for (const f of fs.readdirSync(financeDir).filter((x) => x.endsWith("-definition-contract.json"))) {
  const json = JSON.parse(fs.readFileSync(path.join(financeDir, f), "utf8"));
  const c = json.contract ?? json;
  for (const r of c.installation?.relations ?? []) FINANCE_PINNED.add(r.name);
  for (const s of c.installation?.structures ?? []) FINANCE_PINNED.add(s.name);
}

/**
 * 마이그레이션 적용 스크립트(staging-apply-migrations.ps1 Test-ProtectedDefinitionMutation)가 회계 보호 대상으로 보는 표.
 * 계약 함수 이름의 첫 토큰 접두어(finance_·payroll_·vat_·r1_·prevent_·reject_ …)로 시작하는 표를 ALTER 하면
 * 회계 유지보수 절차(-AccountingMaintenance: 앱 중지·연결 배출)로만 적용된다 → 일반 회차(MT-1)에서 빼고 MT-F 로.
 */
const ACCOUNTING_GUARD_PREFIXES = new Set();
{
  const manifest = JSON.parse(fs.readFileSync(path.join(here, "..", "accounting-definition-migrations.json"), "utf8"));
  const repoRoot = path.resolve(migrationsDir, "..", "..");
  for (const cf of manifest.contracts ?? []) {
    const c = JSON.parse(fs.readFileSync(path.join(repoRoot, cf), "utf8")).contract;
    for (const f of c.functions ?? []) {
      const m = /^([a-z][a-z0-9]*_)/.exec(String(f.name).toLowerCase());
      if (m) ACCOUNTING_GUARD_PREFIXES.add(m[1]);
    }
  }
}
const isAccountingGuarded = (name) => [...ACCOUNTING_GUARD_PREFIXES].some((p) => name.startsWith(p));

/** S 등급이지만 주소→회사 판정을 위해 tenant_id 열을 갖는 표(§6-3) */
const S_WITH_TENANT = new Set(["mailbox_addresses", "mail_aliases"]);

// ── 시드 행 탐지(마이그레이션의 INSERT INTO … VALUES/SELECT) ────────────────
const seeded = new Map(); // table -> Set(files)
for (const file of fs.readdirSync(migrationsDir).filter((f) => /^\d{3}_.*\.sql$/.test(f)).sort()) {
  const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8").replace(/--[^\n]*/g, "");
  const re = /INSERT\s+INTO\s+(?:public\.)?"?(\w+)"?/gi;
  let m;
  while ((m = re.exec(sql))) {
    const t = m[1].toLowerCase();
    if (!seeded.has(t)) seeded.set(t, new Set());
    seeded.get(t).add(file);
  }
}

// ── 사람 참조 열(소속 이동 영향 보고서 근거, §6-2) ─────────────────────────
const PERSON_COL = /(^|_)(user_id|user_ids|employee_id|employee_ids)$|_by$|^(drafter|approver|assignee|delegate|owner|recipient|author|uploader|driver|target|actor|manager|leader|reviewer|requester|created|updated)_?(user|employee)?_?id$/;

const registry = {};
const counts = { T: 0, P: 0, G: 0, S: 0 };
for (const [name, t] of Object.entries(inv.tables)) {
  let cls = "T";
  let reason = "default-T";
  if (G[name]) { cls = "G"; reason = G[name]; }
  else if (S[name]) { cls = "S"; reason = S[name]; }
  else if (T_EXPLICIT[name]) { cls = "T"; reason = T_EXPLICIT[name]; }
  else if (P_EXCEPT_T[name]) { cls = "T"; reason = P_EXCEPT_T[name]; }
  else if (P_EXTRA[name]) { cls = "P"; reason = P_EXTRA[name]; }
  else if (P_PREFIXES.some((p) => name.startsWith(p))) { cls = "P"; reason = `접두어 ${P_PREFIXES.find((p) => name.startsWith(p))} — 사업장·영업 그룹 공유`; }

  const finance = FINANCE_PREFIXES.some((p) => name.startsWith(p));
  const featureOff = Object.entries(FEATURE_OFF_PREFIXES).find(([p]) => name.startsWith(p))?.[1] ?? null;
  const pk = t.pk ?? [];
  const scopeCol = cls === "P" ? "group_id" : "tenant_id";
  // 대리 키(무작위 ID) 열 — 이 열이 하나라도 들어간 고유 키는 회사 간 충돌이 없다.
  const isSurrogate = (c) => /(^|_)id$/.test(c.replace(/[()"]/g, "")) && !NATURAL_ID_COLUMNS.has(c);
  // 고유 키 처리(MT-3): scope=회사/그룹 열을 앞에 붙임 · keep-global=일부러 전역 유일 · safe=대리 키 포함
  const keyAction = (columns) => {
    const joined = columns.join("+");
    if (GLOBAL_KEEP[`${name}:${joined}`]) return { action: "keep-global", why: GLOBAL_KEEP[`${name}:${joined}`] };
    if (cls === "G" || cls === "S") return { action: "n/a" };
    if (FORCE_SCOPE_KEYS[`${name}:${joined}`]) return { action: "scope", to: [scopeCol, ...columns], why: FORCE_SCOPE_KEYS[`${name}:${joined}`] };
    if (columns.some(isSurrogate)) return { action: "safe" };
    return { action: "scope", to: [scopeCol, ...columns] };
  };
  const naturalKeys = (t.uniques || [])
    .filter((u) => u.columns.join(",") !== pk.join(","))
    .map((u) => ({ name: u.name, columns: u.columns, where: u.where, ...keyAction(u.columns) }));
  // PK 처리: 대리 키 PK 는 그대로, 자연 키 PK(설정 키·연도·코드·고정 시드 ID)는 (scope, …) 복합 PK 로.
  let pkAction = "keep";
  if ((cls === "T" || cls === "P") && pk.length) {
    if (CODE_FIXED_ID_TABLES[name]) pkAction = `composite (${scopeCol}, ${pk.join(", ")}) — ${CODE_FIXED_ID_TABLES[name]}`;
    else if (!pk.some(isSurrogate)) pkAction = `composite (${scopeCol}, ${pk.join(", ")}) — 자연 키 PK`;
  }
  const personColumns = Object.keys(t.columns).filter((c) => PERSON_COL.test(c));
  const fkToUsers = (t.fks || []).filter((f) => ["users", "employee_profiles"].includes(f.refTable)).map((f) => f.columns.join(","));
  const flags = [];
  if (seeded.has(name)) flags.push("seeded");
  if (finance) flags.push("finance-contract");
  if (featureOff) flags.push(`feature-off:${featureOff}`);
  if (/backup|_dup_/.test(name)) flags.push("backup-cleanup-candidate");
  if (reason.startsWith("검토") || reason.includes("검토:")) flags.push("review");
  if (cls === "T" && reason === "default-T") flags.push("review-default");
  const pinned = FINANCE_PINNED.has(name);
  if (pinned) flags.push("finance-pinned");
  const guarded = !pinned && isAccountingGuarded(name);
  if (guarded) flags.push("accounting-guarded");

  // MT-1(383) 처리 — 재무 설치 계약이 고정한 표와 적용 스크립트의 회계 보호 접두어 표는 MT-F 로 미룬다.
  let mt1;
  if (pinned) mt1 = "defer:MT-F (재무 설치 계약 고정 표)";
  else if (guarded && (cls === "T" || cls === "P")) mt1 = "defer:MT-F (적용 스크립트 회계 보호 접두어)";
  else if (cls === "T") mt1 = "add tenant_id";
  else if (cls === "P") mt1 = "add group_id·created_tenant_id·updated_tenant_id";
  else if (S_WITH_TENANT.has(name)) mt1 = "add tenant_id (S — RLS 없음, 주소→회사 판정용)";
  else mt1 = "none";

  registry[name] = {
    class: cls,
    reason,
    flags,
    mt1,
    pk,
    pkAction,
    naturalKeys,
    personColumns: [...new Set([...personColumns, ...fkToUsers])],
    seededIn: seeded.has(name) ? [...seeded.get(name)].sort() : [],
    createdIn: t.createdIn,
  };
  counts[cls]++;
}

const out = {
  version: 1,
  status: "draft — MT-0 초안. class 가 확정되면 flags 에서 review 를 지운다. MT-1 부터 새 표는 같은 커밋에서 등록 필수.",
  generatedFrom: "infra/aws/ops/tenant/schema-inventory.json + build-registry.mjs 규칙",
  counts,
  tables: registry,
};
fs.writeFileSync(outPath, JSON.stringify(out, null, 2) + "\n");
const flagCount = (f) => Object.values(registry).filter((r) => r.flags.includes(f)).length;
console.log(`T=${counts.T} P=${counts.P} G=${counts.G} S=${counts.S} · pinned=${flagCount("finance-pinned")} guarded=${flagCount("accounting-guarded")} · seeded=${flagCount("seeded")} finance=${flagCount("finance-contract")} review=${flagCount("review")} naturalKeyTables=${Object.values(registry).filter((r) => r.naturalKeys.length && r.class !== "G").length}`);
console.log(`→ ${path.relative(process.cwd(), outPath)}`);

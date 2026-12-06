#!/usr/bin/env node
// 회사(테넌트) 개설 — 멀티 테넌트 MT-5 2차(docs/multi-tenant-ecocnm-blueprint.md §4 MT-5 4번·§6-1 에코씨앤엠 시드).
//
// 하는 일(한 트랜잭션):
//   1) 기존 회사(--from, 기본 kesi)의 설정성 시드를 새 회사로 복사 — 권한 템플릿·결재 양식/고정 결재선 틀·휴가 정책·
//      근태 기준·첨부 보존 기준·지출 분류·출장 숙박 수당·견적 상황 코드·AI 전체 예산·할 일 업무 유형.
//      사람·부서·KESI 업무에 묶인 표는 복사하지 않는다(아래 NOT_COPIED — 미리보기에 이유와 함께 표시).
//   2) 회사별 시드(TENANT_PROFILES) — 계약 대분류·세분류, 할 일 업무 유형, 양식의 용역분류 선택지, 회사 프로필.
//   3) 초기 관리자 계정 1개(--admin-login·--admin-name) — 임시 비밀번호는 적용(--apply) 성공 뒤 한 번만 출력하고
//      첫 로그인 때 본인이 바꾼다(must_change_password). --admin-position 을 주면 새 회사에 그 이름의 직급을 만들고
//      (이미 있으면 그대로) 계정에 연결한다 — 직급 표는 복사하지 않으므로 순위는 --admin-position-rank(없으면 기존 회사 같은 이름의 순위).
// 회사 상태(status·login_visible)는 기본으로 바꾸지 않는다 — 여는 시점은 사용자가 정한다(계획서 MT-5 6번).
//   --open-hidden 을 주면 같은 트랜잭션에서 개설 중(provisioning) → active·로그인 목록 숨김(지정 링크 /login?tenant=<id> 로만 로그인).
//
// 멱등: 표마다 "새 회사에 행이 하나도 없을 때만" 넣는다(이미 있으면 건너뜀 — 새 회사 관리자가 고친·지운 값을 되살리지 않는다).
//   한 트랜잭션이라 중간에 실패하면 아무것도 남지 않는다. 미리보기(기본)는 같은 작업을 끝까지 해 보고 ROLLBACK 한다 → 건수가 정확하다.
// 접속: PG* 환경변수(staging-provision-tenant.ps1 이 터널·마스터 시크릿으로 채움) 또는 --database-url.
//   회사 문맥(app.tenant_id·app.group_id)을 표마다 바꿔 가며 읽고 쓴다 — 표 소유자(RLS 우회)든 앱 역할이든 같은 결과.
//
// 사용:
//   node infra/aws/ops/tenant/provision-tenant.mjs --tenant ecocnm                       # 미리보기(변경 없음)
//   node infra/aws/ops/tenant/provision-tenant.mjs --tenant ecocnm --admin-login <로그인 ID> --admin-name <이름> --apply
//     [--admin-position <직급 이름> [--admin-position-rank <순위>]] [--open-hidden]
import crypto from "node:crypto";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const requireFront = createRequire(path.resolve(here, "..", "..", "..", "..", "frontend", "package.json"));
const pg = requireFront("pg");
const bcrypt = requireFront("bcryptjs");

// ── 회사별 시드 ───────────────────────────────────────────────────────────────
/** 새 회사마다 정의해야 개설할 수 있다(정의 없는 회사는 거부 — 기존 회사 업무 분류가 그대로 복사되는 일을 막는다). */
const TENANT_PROFILES = {
  ecocnm: {
    // §6-1: 대분류 '기술진단' 하나, 세분류 3개(이 순서). KESI 분류는 복사하지 않는다.
    contractTypes: [
      {
        type_id: "tech-diagnosis",
        label: "기술진단",
        quote_no_label: "기술진단",
        todo_work_type: "diagnosis",
        is_fallback: true,
        subtypes: ["하수처리시설", "하수관로", "시설및관로"],
      },
    ],
    // 할 일 업무 유형: 회사 공통 유형만 복사 + 기술진단(계약 대분류의 todo_work_type).
    todoWorkTypes: {
      copy: ["sales", "hr_acct", "etc"],
      add: [{ type_key: "diagnosis", label: "기술진단", builtin: 1, sort_order: 10, is_active: 1 }],
    },
    // 결재 양식의 '용역분류' 선택지(출장 신청·출장 보고·초과근무) — KESI 5종 대신.
    formClassFields: ["service_class", "contract_class"],
    formClassOptions: ["기술진단", "기타"],
    // 회사 프로필: 법인명·사업자번호는 tenants 표 값, 나머지는 관리자가 회사 정보 화면에서 입력.
    companyProfile: {},
  },
};

/** 꺼진 기능에 묶인 결재 양식 — 새 회사에서 그 기능이 꺼져 있으면 사용 안 함(use_yn=0)·연계 동작 끔으로 복사한다.
 *  재무·급여 표는 아직 회사 구분이 없어(MT-F) 이 양식들의 승인 연계가 기존 회사 장부에 쓰일 수 있다. */
const FORM_FEATURES = {
  "frm-expense-report": "finance",
  "frm-expense-personal": "finance",
  "frm-purchase-request": "finance",
  "frm-expert-fee": "finance",
  "frm-bonus-payment-plan": "payroll",
  "frm-labor-contract": "payroll",
  "frm-annual-leave-pay": "payroll",
  "frm-bonus-plan": "bonus",
};

/** 복사하지 않는 설정성 표와 이유(미리보기에 표시). */
const NOT_COPIED = [
  ["departments·positions·department_positions·position_default_templates", "조직은 새 회사 관리자가 입력(직급 기본 권한도 그때)"],
  ["approval_line_role_users·approval_line_watchers·contract_type_view_grants·calendar_meeting_rules", "기존 회사 직원 지정"],
  ["contract_service_types·contract_service_subtypes(기존 회사 것)", "회사별 분류 — 위 회사별 시드로 대신"],
  ["contract_industry_options", "통합허가 업종 중심 — 새 회사 관리자가 입력"],
  ["doc_no_sequences·doc_no_pool", "문서번호 순번은 새 회사에서 1부터"],
  ["longevity_reward_rules·yearend_rule_policies·labor_contract_templates·payroll_*", "급여·사규(회사별, 급여는 MT-F)"],
  ["quote_rate_*·process_stage_*·work_plan_templates·work_task_categories·rule_documents·reservable_assets", "기존 회사 업무·자산 고유"],
  ["catalog_*·intel_*·metric_definitions·semantic_concepts·mail_sender_rule_marks", "기존 회사 콘텐츠·개인 설정(회사소개서·영업 발굴은 1단계 끔)"],
];

const PERSON_COLUMNS = new Set(["created_by", "updated_by", "saved_by", "assigned_by"]);
const STAMP_COLUMNS = new Set(["created_at", "updated_at", "saved_at"]);

// ── 인자 ─────────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const out = { from: "kesi", apply: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} 값이 없다`);
      return v;
    };
    if (a === "--tenant") out.tenant = next();
    else if (a === "--from") out.from = next();
    else if (a === "--admin-login") out.adminLogin = next();
    else if (a === "--admin-name") out.adminName = next();
    else if (a === "--database-url") out.databaseUrl = next();
    else if (a === "--admin-position") out.adminPosition = next();
    else if (a === "--admin-position-rank") out.adminPositionRank = next();
    else if (a === "--open-hidden") out.openHidden = true;
    else if (a === "--apply") out.apply = true;
    else throw new Error(`모르는 인자: ${a}`);
  }
  const idRe = /^[a-z][a-z0-9-]{1,31}$/;
  if (!out.tenant || !idRe.test(out.tenant)) throw new Error("--tenant <회사 ID> 가 필요하다(소문자·숫자·-)");
  if (!idRe.test(out.from)) throw new Error("--from 형식 오류");
  if (out.tenant === out.from) throw new Error("--tenant 와 --from 이 같다");
  if (!!out.adminLogin !== !!out.adminName) throw new Error("--admin-login 과 --admin-name 은 함께 준다");
  if (out.adminLogin && !/^[A-Za-z0-9._-]{2,40}$/.test(out.adminLogin)) throw new Error("--admin-login 은 영문·숫자·. _ - 2~40자");
  if (out.adminPosition !== undefined) {
    out.adminPosition = out.adminPosition.trim();
    if (!out.adminLogin) throw new Error("--admin-position 은 --admin-login 과 함께 준다");
    if (!out.adminPosition || out.adminPosition.length > 30) throw new Error("--admin-position 은 1~30자");
  }
  if (out.adminPositionRank !== undefined) {
    if (out.adminPosition === undefined) throw new Error("--admin-position-rank 는 --admin-position 과 함께 준다");
    if (!/^\d{1,3}$/.test(out.adminPositionRank)) throw new Error("--admin-position-rank 는 0~999 정수");
    out.adminPositionRank = Number(out.adminPositionRank);
  }
  return out;
}

// ── 도움 함수 ─────────────────────────────────────────────────────────────────
const ident = (name) => `"${String(name).replace(/"/g, '""')}"`;

async function setTenant(c, t) {
  await c.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.group_id', $2, true)`, [t.tenant_id, t.group_id]);
}

async function tableExists(c, table) {
  return (await c.query(`SELECT to_regclass($1) IS NOT NULL AS ok`, [`public.${table}`])).rows[0].ok;
}

async function columnsOf(c, table) {
  const r = await c.query(
    `SELECT column_name, data_type, is_generated FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`,
    [table]
  );
  return new Map(r.rows.filter((x) => x.is_generated !== "ALWAYS").map((x) => [x.column_name, x.data_type]));
}

/** 회사 열이 PK 에 들어 있는지(394 적용 여부 — 단일 행 설정 표). */
async function pkHasTenant(c, table) {
  const r = await c.query(
    `SELECT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
                     WHERE i.indrelid = to_regclass($1) AND i.indisprimary AND a.attname = 'tenant_id') AS ok`,
    [`public.${table}`]
  );
  return r.rows[0].ok;
}

function prepareValue(col, type, value, ctx) {
  if (col === "tenant_id") return ctx.target.tenant_id;
  if (STAMP_COLUMNS.has(col)) return type === "text" ? ctx.nowIso : ctx.now;
  if (PERSON_COLUMNS.has(col)) return null;
  if (value == null) return value;
  if (type === "json" || type === "jsonb") return JSON.stringify(value);
  return value;
}

async function countRows(c, table, tenantId) {
  return Number((await c.query(`SELECT count(*)::int AS n FROM ${ident(table)} WHERE tenant_id = $1`, [tenantId])).rows[0].n);
}

async function insertRows(c, table, rows, ctx) {
  const cols = await columnsOf(c, table);
  let inserted = 0;
  for (const row of rows) {
    const names = [...cols.keys()].filter((k) => k in row || k === "tenant_id" || STAMP_COLUMNS.has(k));
    const values = names.map((k) => prepareValue(k, cols.get(k), row[k], ctx));
    const sql = `INSERT INTO ${ident(table)} (${names.map(ident).join(", ")}) VALUES (${names.map((_, i) => `$${i + 1}`).join(", ")}) ON CONFLICT DO NOTHING`;
    inserted += (await c.query(sql, values)).rowCount;
  }
  return inserted;
}

/** 양식 필드(배열)의 용역분류 선택지 교체. 바꾼 필드 수를 센다. */
function replaceClassOptions(fields, profile, counter) {
  if (!Array.isArray(fields)) return fields;
  return fields.map((f) => {
    if (f && typeof f === "object" && profile.formClassFields.includes(f.key) && Array.isArray(f.options)) {
      counter.n += 1;
      return { ...f, options: [...profile.formClassOptions] };
    }
    return f;
  });
}

function stripProxyUsers(steps, counter) {
  if (!Array.isArray(steps)) return steps;
  return steps.map((s) => {
    if (s && typeof s === "object" && "proxyUserIds" in s) {
      counter.n += 1;
      const { proxyUserIds: _drop, ...rest } = s;
      return rest;
    }
    return s;
  });
}

const formatBizNo = (v) => {
  const d = String(v ?? "").replace(/\D/g, "");
  return d.length === 10 ? `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}` : v ?? null;
};

function tempPassword() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  const bytes = crypto.randomBytes(12);
  const body = [...bytes].map((b) => alphabet[b % alphabet.length]).join("");
  return `${body.slice(0, 6)}-${body.slice(6)}`;
}

// ── 본 작업 ───────────────────────────────────────────────────────────────────
async function main() {
  const args = parseArgs(process.argv.slice(2));
  const profile = TENANT_PROFILES[args.tenant];
  if (!profile) throw new Error(`회사별 시드 정의가 없다: ${args.tenant} — provision-tenant.mjs 의 TENANT_PROFILES 에 먼저 정의`);

  // PG* 접속(터널)은 앱(lib/db-postgres.ts)과 같은 TLS — 암호화하되 터널 주소(localhost)라 인증서 이름 검증은 하지 않는다.
  const client = new pg.Client(
    args.databaseUrl
      ? { connectionString: args.databaseUrl }
      : { ssl: process.env.PGSSLMODE === "disable" ? false : { rejectUnauthorized: false } }
  );
  await client.connect();
  const report = [];
  const note = (step, status, detail = "") => report.push({ step, status, detail });
  let conflicts = 0;
  let adminSecret = null;
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '5s'");
    const tenants = (await client.query(`SELECT tenant_id, group_id, display_name, legal_name, biz_reg_no, status, login_visible FROM tenants WHERE tenant_id = ANY($1)`, [[args.tenant, args.from]])).rows;
    const target = tenants.find((t) => t.tenant_id === args.tenant);
    const source = tenants.find((t) => t.tenant_id === args.from);
    if (!target) throw new Error(`회사 표에 ${args.tenant} 가 없다(383 시드 확인)`);
    if (!source) throw new Error(`회사 표에 ${args.from} 가 없다`);
    const now = new Date();
    const ctx = { target, source, now, nowIso: now.toISOString() };
    const singletonReady = await pkHasTenant(client, "company_profile");
    if (args.apply && !singletonReady) throw new Error("394(단일 행 설정 표 회사 키) 먼저 적용 — 회사 프로필·설정 행을 넣을 수 없다");

    console.log(`[provision] ${args.apply ? "적용" : "미리보기(ROLLBACK)"} · 새 회사 ${target.tenant_id}(${target.display_name}, ${target.status}, 로그인 목록 ${target.login_visible ? "표시" : "숨김"}, 그룹 ${target.group_id}) ← 기존 회사 ${source.tenant_id}`);

    // 꺼진 기능(새 회사)
    await setTenant(client, target);
    const featuresOff = new Set(
      (await client.query(`SELECT feature_key FROM tenant_features WHERE tenant_id = $1 AND NOT enabled`, [target.tenant_id])).rows.map((r) => r.feature_key)
    );
    const formOff = (formId) => FORM_FEATURES[formId] && featuresOff.has(FORM_FEATURES[formId]);

    /** 기존 회사 행을 읽어(변환) 새 회사가 비어 있으면 넣는다. */
    async function copyTable(table, { filter = () => true, transform = (r) => r, detail = () => "" } = {}) {
      if (!(await tableExists(client, table))) return note(table, "표 없음", "");
      await setTenant(client, target);
      const existing = await countRows(client, table, target.tenant_id);
      await setTenant(client, source);
      const src = (await client.query(`SELECT * FROM ${ident(table)} WHERE tenant_id = $1`, [source.tenant_id])).rows.filter(filter);
      if (existing > 0) return note(table, "건너뜀", `새 회사에 이미 ${existing}행`);
      const rows = src.map(transform).filter(Boolean);
      await setTenant(client, target);
      const n = await insertRows(client, table, rows, ctx);
      const skipped = rows.length - n;
      conflicts += skipped;
      note(table, `${n}행`, [detail(rows), skipped ? `⚠ ${skipped}행 고유 키 충돌로 제외` : ""].filter(Boolean).join(" · "));
    }

    /** 회사별 시드 행을 새 회사가 비어 있으면 넣는다. */
    async function seedTable(table, rows, detail = "") {
      if (!(await tableExists(client, table))) return note(table, "표 없음", "");
      await setTenant(client, target);
      const existing = await countRows(client, table, target.tenant_id);
      if (existing > 0) return note(table, "건너뜀", `새 회사에 이미 ${existing}행`);
      const n = await insertRows(client, table, rows, ctx);
      conflicts += rows.length - n;
      note(table, `${n}행`, [detail, n !== rows.length ? `⚠ ${rows.length - n}행 고유 키 충돌로 제외` : ""].filter(Boolean).join(" · "));
    }

    // 1) 권한 템플릿
    await copyTable("permission_templates");
    await copyTable("permission_template_grants", {
      transform: (r) => ({ ...r, grant_id: `${target.tenant_id}-${r.grant_id}`, scope_dept_id: null }),
      detail: () => "grant_id 는 '<회사>-<원래 ID>'(전역 유일 PK)",
    });

    // 2) 결재 양식·고정 결재선 틀
    await copyTable("approval_form_folders");
    const classCounter = { n: 0 };
    const offForms = [];
    let currentVersion = new Map();
    await copyTable("approval_forms", {
      transform: (r) => {
        currentVersion.set(r.form_id, r.version);
        const off = formOff(r.form_id);
        if (off && Number(r.use_yn) !== 0) offForms.push(r.form_id);
        return { ...r, fields: replaceClassOptions(r.fields, profile, classCounter), use_yn: off ? 0 : r.use_yn };
      },
      detail: () => `용역분류 선택지 교체 ${classCounter.n}곳 · 꺼진 기능 양식 사용 안 함 ${offForms.length}종(${offForms.join(", ")})`,
    });
    if (currentVersion.size === 0) {
      // 새 회사 양식이 이미 있어 건너뛴 경우 — 판 복사도 기존 회사 현재 판 기준으로 판정만 한다.
      await setTenant(client, source);
      currentVersion = new Map((await client.query(`SELECT form_id, version FROM approval_forms WHERE tenant_id = $1`, [source.tenant_id])).rows.map((r) => [r.form_id, r.version]));
    }
    const versionCounter = { n: 0 };
    await copyTable("approval_form_versions", {
      filter: (r) => currentVersion.get(r.form_id) === r.version,
      transform: (r) => ({ ...r, fields: replaceClassOptions(r.fields, profile, versionCounter) }),
      detail: () => `양식마다 현재 판만(지난 판 이력은 기존 회사에 남김) · 용역분류 교체 ${versionCounter.n}곳`,
    });
    let offActions = 0;
    await copyTable("approval_form_actions", {
      transform: (r) => {
        if (formOff(r.form_id) && Number(r.active) !== 0) offActions += 1;
        return { ...r, active: formOff(r.form_id) ? 0 : r.active };
      },
      detail: () => `꺼진 기능 양식의 연계 동작 끔 ${offActions}개`,
    });
    const proxyCounter = { n: 0 };
    await copyTable("approval_line_templates", {
      transform: (r) => ({ ...r, steps: stripProxyUsers(r.steps, proxyCounter) }),
      detail: () => `기존 회사 직원 대리 결재자(proxyUserIds) 제거 ${proxyCounter.n}단계`,
    });
    await copyTable("approval_notify_settings");
    await copyTable("approval_org_folder_policies");

    // 3) 휴가·근태·첨부·지출·출장·견적·AI 예산
    await copyTable("leave_types");
    await copyTable("leave_notice_templates");
    const singletons = ["leave_settings", "attendance_settings", "meal_out_alert_settings"];
    for (const t of singletons) {
      if (!singletonReady) note(t, "보류", "394 미적용 — 적용 뒤 다시 실행");
      else await copyTable(t);
    }
    await copyTable("file_retention_policies");
    await copyTable("expense_categories");
    await copyTable("trip_lodging_allowance_rules");
    await copyTable("quote_situation_codes");
    if (!singletonReady) note("ai_budgets", "보류", "394 미적용 — 적용 뒤 다시 실행");
    else await copyTable("ai_budgets", { transform: (r) => ({ ...r, recipients: [] }), detail: () => "알림 받는 사람은 비움(새 회사 관리자가 지정)" });

    // 4) 할 일 업무 유형(회사 공통 유형 복사 + 회사별 추가)
    const keepTypes = new Set([...profile.todoWorkTypes.copy, ...profile.todoWorkTypes.add.map((t) => t.type_key)]);
    await setTenant(client, target);
    const todoExisting = (await tableExists(client, "todo_work_types")) ? await countRows(client, "todo_work_types", target.tenant_id) : -1;
    if (todoExisting === 0) {
      await setTenant(client, source);
      const src = (await client.query(`SELECT * FROM todo_work_types WHERE tenant_id = $1 AND type_key = ANY($2)`, [source.tenant_id, profile.todoWorkTypes.copy])).rows;
      await setTenant(client, target);
      const n = await insertRows(client, "todo_work_types", [...src, ...profile.todoWorkTypes.add], ctx);
      note("todo_work_types", `${n}행`, `복사 ${profile.todoWorkTypes.copy.join("·")} + 추가 ${profile.todoWorkTypes.add.map((t) => t.label).join("·")}`);
    } else note("todo_work_types", todoExisting < 0 ? "표 없음" : "건너뜀", todoExisting > 0 ? `새 회사에 이미 ${todoExisting}행` : "");
    await copyTable("todo_milestone_kinds", { filter: (r) => keepTypes.has(r.type_key), detail: () => "복사한 업무 유형의 단계만" });

    // 5) 계약 대분류·세분류(회사별 — 기존 회사 것은 복사하지 않음)
    await seedTable(
      "contract_service_types",
      profile.contractTypes.map((t, i) => ({
        type_id: t.type_id, label: t.label, sort_order: (i + 1) * 10, active: true, lock_reason: null,
        quote_no_label: t.quote_no_label, todo_work_type: t.todo_work_type, is_fallback: t.is_fallback,
      })),
      profile.contractTypes.map((t) => t.label).join("·")
    );
    await seedTable(
      "contract_service_subtypes",
      profile.contractTypes.flatMap((t) =>
        t.subtypes.map((label, i) => ({ subtype_id: `${t.type_id}-${i + 1}`, type_id: t.type_id, label, aliases: [], sort_order: (i + 1) * 10, active: true, lock_reason: null }))
      ),
      profile.contractTypes.map((t) => `${t.label}: ${t.subtypes.join("·")}`).join(" / ")
    );

    // 6) 회사 프로필
    if (!singletonReady) note("company_profile", "보류", "394 미적용 — 적용 뒤 다시 실행");
    else
      await seedTable(
        "company_profile",
        [{ profile_id: "default", company_name: target.legal_name ?? target.display_name, biz_reg_no: formatBizNo(target.biz_reg_no), credit: [], finance: [], ...profile.companyProfile }],
        "법인명·사업자번호만(대표·주소·연락처는 회사 정보 화면에서 입력)"
      );

    // 7) 기능 스위치(384 시드 확인만)
    await setTenant(client, target);
    note("tenant_features", "확인", featuresOff.size ? `꺼짐: ${[...featuresOff].sort().join("·")}` : "꺼진 기능 없음(전부 켬)");

    // 8) 초기 관리자 계정
    if (!args.adminLogin) note("관리자 계정", "지정 안 함", "--admin-login·--admin-name 으로 만든다");
    else {
      await setTenant(client, target);
      const dup = (await client.query(`SELECT user_id FROM users WHERE tenant_id = $1 AND (login_id = $2 OR email_local = lower($2))`, [target.tenant_id, args.adminLogin])).rows;
      if (dup.length) note("관리자 계정", "건너뜀", `새 회사에 이미 로그인 ID ${args.adminLogin} 계정이 있다`);
      else {
        // 직급(선택) — 직급 표는 복사하지 않으므로 새 회사에 그 이름 한 행만 만든다(이미 있으면 그대로 쓴다)
        let positionId = null;
        if (args.adminPosition) {
          const have = (await client.query(`SELECT position_id FROM positions WHERE tenant_id = $1 AND position_name = $2`, [target.tenant_id, args.adminPosition])).rows[0];
          if (have) {
            positionId = have.position_id;
            note("관리자 직급", "건너뜀", `${args.adminPosition} — 새 회사에 이미 있다(${positionId})`);
          } else {
            await setTenant(client, source);
            const srcRank = (await client.query(`SELECT rank_order FROM positions WHERE tenant_id = $1 AND position_name = $2`, [source.tenant_id, args.adminPosition])).rows[0]?.rank_order;
            await setTenant(client, target);
            const rank = args.adminPositionRank ?? srcRank ?? 0;
            positionId = "pos-" + crypto.randomBytes(4).toString("hex");
            await client.query(
              `INSERT INTO positions (position_id, position_name, rank_order, is_active, created_at, updated_at, tenant_id) VALUES ($1, $2, $3, 1, $4, $4, $5)`,
              [positionId, args.adminPosition, rank, ctx.nowIso, target.tenant_id]
            );
            note("관리자 직급", "1행", `${args.adminPosition} · 순위 ${rank}${args.adminPositionRank == null && srcRank == null ? "(기본값 — 직급 관리 화면에서 조정)" : ""}`);
          }
        }
        const userId = "u_" + crypto.randomBytes(8).toString("hex");
        const password = tempPassword();
        const hash = await bcrypt.hash(password, 10);
        await client.query(
          `INSERT INTO users (user_id, email, password_hash, name, role, status, login_id, email_local, must_change_password, position_id, created_by, created_at, updated_at, tenant_id)
           VALUES ($1, $2, $3, $4, 'admin', 'active', $5, NULL, 1, $8, NULL, $6, $6, $7)`,
          [userId, `${args.adminLogin}@noemail.local`, hash, args.adminName, args.adminLogin, ctx.nowIso, target.tenant_id, positionId]
        );
        const tpl = (await client.query(`SELECT 1 FROM permission_templates WHERE tenant_id = $1 AND template_id = 'tpl-system-admin'`, [target.tenant_id])).rows.length;
        if (tpl) {
          await client.query(
            `INSERT INTO user_permission_assignments (assignment_id, user_id, template_id, effective_from, reason, assigned_by, assigned_at, tenant_id)
             VALUES ($1, $2, 'tpl-system-admin', $3, $4, NULL, $5, $6) ON CONFLICT DO NOTHING`,
            [`prov-${userId}-tpl-system-admin`, userId, ctx.nowIso.slice(0, 10), "회사 개설 초기 관리자(provision-tenant)", ctx.nowIso, target.tenant_id]
          );
        }
        adminSecret = { loginId: args.adminLogin, userId, password };
        note("관리자 계정", "1개", `${args.adminName} · 로그인 ID ${args.adminLogin}${args.adminPosition ? ` · 직급 ${args.adminPosition}` : ""} · 역할 admin${tpl ? " + tpl-system-admin" : ""} · 첫 로그인 때 비밀번호 변경`);
      }
    }

    // 9) 회사 열기(선택) — 개설 중이면 active·로그인 목록 숨김(지정 링크로만 로그인). 이미 active 면 그대로 둔다.
    if (args.openHidden) {
      const opened = (await client.query(
        `UPDATE tenants SET status = 'active', login_visible = false WHERE tenant_id = $1 AND status = 'provisioning' RETURNING tenant_id`,
        [target.tenant_id]
      )).rows.length;
      note("회사 상태", opened ? "변경" : "건너뜀", opened ? "provisioning → active·로그인 목록 숨김(/login?tenant=" + target.tenant_id + ")" : `이미 ${target.status} — 바꾸지 않음`);
    }

    if (args.apply && conflicts > 0) {
      for (const r of report) console.log(`  ${r.step}  ${r.status}  ${r.detail}`);
      throw new Error(`고유 키 충돌 ${conflicts}행 — 일부만 들어가는 개설을 막으려고 되돌렸다(394 적용·회사 범위 키 확인)`);
    }
    if (args.apply) await client.query("COMMIT");
    else await client.query("ROLLBACK");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    await client.end().catch(() => undefined);
  }

  const width = Math.max(...report.map((r) => r.step.length));
  for (const r of report) console.log(`  ${r.step.padEnd(width)}  ${r.status.padEnd(6)}  ${r.detail}`);
  console.log("[provision] 복사하지 않는 표:");
  for (const [tables, why] of NOT_COPIED) console.log(`  - ${tables}: ${why}`);
  if (args.apply) {
    console.log(args.openHidden ? "[provision] 적용 완료(COMMIT)." : "[provision] 적용 완료(COMMIT). 회사 상태(status·login_visible)는 그대로다.");
    if (adminSecret) {
      console.log(`[provision] 관리자 임시 비밀번호(이 화면에만 한 번 표시 — 첫 로그인 때 바꾼다): ${adminSecret.password}`);
      console.log(`[provision]   로그인: /login?tenant=${args.tenant} · 아이디 ${adminSecret.loginId}  (회사를 active 로 바꾼 뒤부터 로그인된다)`);
    }
  } else {
    console.log("[provision] 미리보기 — ROLLBACK 했다(변경 없음). 적용은 --apply.");
  }
}

main().catch((err) => {
  console.error(`[provision] 실패: ${err?.message ?? err}`);
  process.exitCode = 1;
});

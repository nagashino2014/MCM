#!/usr/bin/env node
// 회사 간 소속 이동 — 멀티 테넌트 MT-5(docs/multi-tenant-ecocnm-blueprint.md §6-2·§6-3).
//
// 원칙: 계정은 옮기고 회사 기록은 남긴다. users 행의 회사를 바꿔 user_id·사번·비밀번호를 유지한다(로그인 때 새 회사를 고른다).
//
// 하는 일(한 트랜잭션, 표 소유자 연결 — RLS 를 받지 않아야 두 회사 행을 함께 본다):
//   1) 차단 판정 — 출발 회사에서 그가 맡고 있는 "살아 있는 역할"(고정 결재선·직원별 결재 규칙·열람자·대결/전결 위임·전결 규칙·
//      부서장/겸직 보직·결재 대기·진행 중 기안·반복 회의 참석자·진행 중 용역 참여·함께 쓰는 할 일 보드·남의 보드의 미완료 할 일)과
//      도착 회사의 고유 키 충돌(로그인 ID·이메일·사번·ADT 사번). 하나라도 있으면 --apply 를 거부한다(출발 회사 화면에서 교체한 뒤 다시).
//   2) 이동(회사 열 변경) — 계정·직원 프로필·학력·경력·자격·인사 문서, 메일함 일체(주소·폴더·메일·첨부·서명·연락처·임시 저장·
//      규칙·앱 비밀번호·가져오기·발송 기록·대용량 첨부), 혼자 쓰는 할 일 보드 일체, 개인 설정(일정·홈·알림·푸시·할 일), 개인 문서함.
//      출발 회사의 부서·직급 지정은 비운다(도착 회사 관리자가 입력).
//   3) 정리(삭제) — 출발 회사의 권한 템플릿 배정·계약 분류 열람 권한·결재선 즐겨찾기·비상 연락망 표시 줄·첨부 확장자 개인 규칙·
//      저장 용량 개별 한도·비밀번호 재설정 토큰·남의 할 일 보드 멤버십·영업 발굴 브리핑 수신.
//   4) 남김 — 결재 문서·결재 이력·계약·견적·급여·근태·휴가 원장·용역 참여 이력·감사/접속 기록·대화방·게시글 등 회사 기록(건수만 보고).
//      이름은 그룹 직원 목록(389)으로 "회사명 이름"이 계속 보인다.
//   5) --keep-catalog: 출발 회사 회사소개서에 계속 싣는다 — 이동 시점의 인사 스냅숏(이름·소속·직급 서열·등급·입사일·사진 키·
//      학력/자격/경력)을 catalog_retained_people(396)에 남긴다. 노출·구획·순서 설정(catalog_people_meta)은 출발 회사에 그대로.
//   6) tenant_transfer_log(396)에 보고서와 함께 한 행 — 앱이 이 기록으로 옛 회사 세션을 끝낸다(lib/tenant/transfer-guard.ts).
//   7) 파일(--apply): 옮긴 행이 가리키는 앱 데이터 버킷 객체(메일 첨부·원문·대용량 첨부·가져오기 업로드·인사 사진·인사 문서·개인 문서)를
//      도착 회사 물리 키로 복사한다(lib/storage/tenant-key.ts 규칙 — KESI 는 키 그대로, 다른 회사는 tenants/<회사>/). 원본은 지우지 않는다
//      (출발 회사 회사소개서가 인사 사진을 계속 쓰고, 되돌릴 때 안전). 복사가 하나라도 실패하면 DB 를 ROLLBACK 한다.
//
// 미리보기(기본)는 같은 작업을 끝까지 해 보고 ROLLBACK 한다(건수가 정확하다). 파일 복사는 --apply 때만.
// 접속: PG* 환경변수(staging-transfer-user-tenant.ps1 이 터널·마스터 시크릿으로 채움) 또는 --database-url.
// 파일: MCM_STORAGE_BUCKET·AWS_REGION(+ AWS_PROFILE) — 없으면 --apply 를 거부한다(--skip-files 로 DB 만 옮길 수 있으나 권하지 않는다).
//
// 사용:
//   node infra/aws/ops/tenant/transfer-user-tenant.mjs --user <로그인 ID|사번|user_id> --to ecocnm                 # 미리보기
//   node infra/aws/ops/tenant/transfer-user-tenant.mjs --user <…> --to ecocnm --keep-catalog --operator <이름> --apply
import crypto from "node:crypto";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const requireFront = createRequire(path.resolve(here, "..", "..", "..", "..", "frontend", "package.json"));
const pg = requireFront("pg");

// ── 표 목록 ───────────────────────────────────────────────────────────────────
// 차단: [표, 설명, 조건] — $1 user_id · $2 employee_id · $3 오늘(KST) · $4 출발 회사
const BLOCKERS = [
  ["approval_line_role_users", "고정 결재선 역할 담당자(335)", `user_id = $1`],
  ["approval_line_templates", "고정 결재선 틀의 결재자·대리 결재자", `steps::text LIKE '%"' || $1 || '"%'`],
  ["approval_line_user_rules", "직원별 추가 결재자·참조·열람(353)", `(drafter_user_id = $1 OR target_user_id = $1)`],
  ["approval_line_watchers", "결재 고정 참조·열람자(346)", `user_id = $1`],
  ["approval_absences", "대결(부재 위임 — 진행·예정)", `(user_id = $1 OR delegate_user_id = $1) AND canceled_at IS NULL AND COALESCE(end_date, '9999') >= $3`],
  ["approval_delegates", "전결·대리 위임(켜짐)", `enabled = 1 AND (user_id = $1 OR delegate_user_id = $1)`],
  ["approval_final_rules", "전결 규칙", `user_id = $1`],
  ["employee_dept_posts", "부서장·겸직 보직(300)", `employee_id = $2 AND revoked_at IS NULL AND (COALESCE(effective_to, '') = '' OR effective_to >= $3)`],
  ["approval_steps", "결재 대기(그가 결재할 차례·예정)", `assignee_user_id = $1 AND status IN ('waiting', 'pending')`],
  ["approval_docs", "진행 중인 기안", `drafter_user_id = $1 AND status IN ('in_progress', 'submitted')`],
  ["calendar_meeting_rules", "반복 회의 참석자", `COALESCE(is_active, 1) = 1 AND (attendee_ids ? $1 OR attendee_ids ? $2)`],
  ["service_participants", "진행 중인 용역 참여", `employee_id = $2 AND (COALESCE(participated_to, '') = '' OR participated_to >= $3)`],
  ["todo_boards", "다른 사람과 함께 쓰는 할 일 보드 소유",
    `owner_user_id = $1 AND archived_at IS NULL AND EXISTS (SELECT 1 FROM todo_board_members bm WHERE bm.board_id = todo_boards.board_id AND bm.user_id <> $1)`],
  ["todo_items", "남의 할 일 보드에서 맡은 미완료 할 일",
    `assignee_user_id = $1 AND completed_at IS NULL AND archived_at IS NULL AND EXISTS (SELECT 1 FROM todo_boards b WHERE b.board_id = todo_items.board_id AND b.owner_user_id IS DISTINCT FROM $1)`],
];
// 경고(막지 않음): 이름은 그룹 직원 목록으로 계속 보이거나, 남겨도 업무가 멈추지 않는 것
const WARNINGS = [
  ["sales_projects", "영업건 담당(그룹 공유 — 이름은 '회사명 이름'으로 계속 표시)", `owner_employee_id = $2`],
  ["sales_project_members", "영업건 참여(그룹 공유)", `employee_id = $2`],
  ["sales_assignees", "영업 담당자 목록(그룹 공유 — 계속 고를 수 있음)", `employee_id = $2`],
  ["approval_docs", "기안 임시 저장(출발 회사에 보이지 않게 남음)", `drafter_user_id = $1 AND status = 'draft'`],
  ["intel_briefing_profiles", "영업 발굴 브리핑 프로필 소유(출발 회사 — 수신은 정리됨)", `owner_user_id = $1 AND enabled`],
  ["chat_room_members", "대화방 참여(출발 회사 — 남김, 읽기 불가)", `user_id = $1 AND left_at IS NULL`],
];
// 남김(건수 보고)
const KEPT = [
  ["approval_docs", "결재 문서(기안)", `drafter_user_id = $1`],
  ["approval_steps", "결재 이력(결재자)", `assignee_user_id = $1`],
  ["service_participation_spans", "용역 참여 이력", `employee_id = $2`],
  ["attendance_daily", "근태 기록", `employee_id = $2`],
  ["annual_leave_ledger", "연차 원장", `employee_id = $2`],
  ["special_leave_ledger", "특별휴가 원장", `employee_id = $2`],
  ["labor_contracts", "근로계약", `employee_id = $2`],
  ["bonus_statements", "성과급 명세", `employee_id = $2`],
  ["yearend_settlements", "연말정산", `employee_id = $2`],
  ["employee_hr_events", "인사 발령 이력(출발 회사 기록)", `employee_id = $2`],
  ["employee_housing_supports", "사택 지원(출발 회사 기록)", `employee_id = $2`],
  ["expense_settlement_items", "경비 정산 항목", `employee_id = $2 OR user_id = $1`],
  ["work_plan_items", "업무 보고 담당 표시", `manager_employee_id = $2 OR primary_employee_id = $2 OR secondary_employee_id = $2`],
  ["chat_messages", "보낸 대화 메시지", `sender_id = $1`],
  ["board_posts", "게시글", `author_user_id = $1`],
  ["access_log", "접속 기록", `actor_user_id = $1`],
];
// 이동: 사람 열로 찾는 표
const MOVE_BY_USER = [
  ["mail_large_attachments", "user_id"],
  ["calendar_prefs", "user_id"],
  ["home_layouts", "user_id"],
  ["mobile_notify_prefs", "user_id"],
  ["mobile_notify_quiet_hours", "user_id"],
  ["mobile_push_tokens", "user_id"],
  ["todo_user_prefs", "user_id"],
  ["personal_documents", "user_id"],
];
const MOVE_BY_EMPLOYEE = ["employee_careers", "employee_certifications", "employee_documents", "employee_educations"];
const MAILBOX_CHILDREN = [
  "mailbox_addresses", "mail_folders", "mail_messages", "mail_message_state", "mail_signatures", "mail_contacts", "mail_drafts",
  "mail_sender_rules", "mail_sender_rule_marks", "mail_spam_senders", "mail_app_passwords", "mail_import_jobs", "mail_send_log",
];
const MESSAGE_CHILDREN = ["mail_attachments", "mail_read_receipts"];
const BOARD_CHILDREN = ["todo_columns", "todo_items", "todo_board_members", "todo_board_progress_snapshots", "todo_board_rules", "todo_templates"];
const ITEM_CHILDREN = ["todo_activity", "todo_comments", "todo_item_deps", "todo_item_shares", "todo_notifications", "todo_rule_runs"];
// 정리(출발 회사에서 삭제)
const DELETES = [
  ["user_permission_assignments", "권한 템플릿 배정", `user_id = $1`],
  ["contract_type_view_grants", "계약 분류 열람 권한(377)", `user_id = $1`],
  ["approval_line_presets", "결재선 즐겨찾기(출발 회사 직원 지정)", `owner_user_id = $1`],
  ["password_reset_tokens", "비밀번호 재설정 토큰", `user_id = $1`],
  ["attachment_ext_user_policy", "첨부 확장자 개인 규칙", `user_id = $1`],
  ["attachment_ext_user_rules", "첨부 확장자 개인 규칙(목록)", `user_id = $1`],
  ["user_storage_quotas", "저장 용량 개별 한도", `user_id = $1`],
  ["emergency_contact_entries", "비상 연락망 표시 줄(본인·겸직 줄)", `employee_id = $2 OR same_as_employee_id = $2`],
  ["intel_briefing_recipients", "영업 발굴 브리핑 수신", `user_id = $1`],
];

/** 그룹 공유 파일 접두어 — lib/storage/tenant-key.ts GROUP_SHARED_KEY_PREFIXES 와 같다. */
const GROUP_SHARED_KEY_PREFIXES = ["uploads/logos/", "facilities/", "business-cards/"];
function physicalKey(logical, t) {
  const key = String(logical).replace(/^\/+/, "");
  if (GROUP_SHARED_KEY_PREFIXES.some((p) => key.startsWith(p))) return t.group_id === "kesi-group" ? key : `groups/${t.group_id}/${key}`;
  return t.tenant_id === "kesi" ? key : `tenants/${t.tenant_id}/${key}`;
}

// ── 인자 ─────────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const out = { from: "kesi", apply: false, keepCatalog: false, skipFiles: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} 값이 없다`);
      return v;
    };
    if (a === "--user") out.user = next().trim();
    else if (a === "--from") out.from = next();
    else if (a === "--to") out.to = next();
    else if (a === "--database-url") out.databaseUrl = next();
    else if (a === "--operator") out.operator = next().trim().slice(0, 60);
    else if (a === "--keep-catalog") out.keepCatalog = true;
    else if (a === "--skip-files") out.skipFiles = true;
    else if (a === "--apply") out.apply = true;
    else throw new Error(`모르는 인자: ${a}`);
  }
  const idRe = /^[a-z][a-z0-9-]{1,31}$/;
  if (!out.user) throw new Error("--user <로그인 ID|사번|user_id> 가 필요하다");
  if (!out.to || !idRe.test(out.to)) throw new Error("--to <회사 ID> 가 필요하다");
  if (!idRe.test(out.from)) throw new Error("--from 형식 오류");
  if (out.to === out.from) throw new Error("--to 와 --from 이 같다");
  return out;
}

const kstToday = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);

async function tableExists(c, table) {
  return (await c.query(`SELECT to_regclass($1) IS NOT NULL AS ok`, [`public.${table}`])).rows[0].ok;
}
async function columnExists(c, table, column) {
  return (await c.query(
    `SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
    [table, column]
  )).rows.length > 0;
}
const ident = (name) => `"${String(name).replace(/"/g, '""')}"`;
/** 조건마다 쓰는 자리표시자가 달라도 네 값($1~$4)을 늘 함께 넘길 수 있게 모두 한 번씩 참조한다(값에는 영향 없음). */
const BIND_ALL = `(TRUE OR ($1::text || $2::text || $3::text || $4::text) IS NULL)`;

// ── 파일 복사 ─────────────────────────────────────────────────────────────────
async function copyFiles(keys, from, to) {
  const bucket = process.env.MCM_STORAGE_BUCKET?.trim();
  if (!bucket) throw new Error("MCM_STORAGE_BUCKET 이 없다 — 파일을 복사할 수 없어 되돌린다(--skip-files 는 권하지 않음)");
  const { S3Client, HeadObjectCommand, CopyObjectCommand } = requireFront("@aws-sdk/client-s3");
  const s3 = new S3Client({ region: process.env.AWS_REGION || "ap-northeast-2" });
  const result = { copied: 0, missing: 0, optionalMissing: 0, missingKeys: [] };
  const queue = [...keys];
  const worker = async () => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      const src = physicalKey(item.key, from);
      const dst = physicalKey(item.key, to);
      if (src === dst) continue;
      try {
        await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: src }));
      } catch (err) {
        const status = err?.$metadata?.httpStatusCode;
        if (status === 404 || err?.name === "NotFound") {
          if (item.optional) result.optionalMissing++;
          else {
            result.missing++;
            if (result.missingKeys.length < 20) result.missingKeys.push(item.key);
          }
          continue;
        }
        throw err;
      }
      const copySource = `${bucket}/${src}`.split("/").map(encodeURIComponent).join("/");
      await s3.send(new CopyObjectCommand({ Bucket: bucket, Key: dst, CopySource: copySource, MetadataDirective: "COPY" }));
      result.copied++;
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return result;
}

// ── 본체 ─────────────────────────────────────────────────────────────────────
async function main() {
  const args = parseArgs(process.argv.slice(2));
  // PG* 접속(터널)은 개설 스크립트·앱과 같은 TLS — 암호화하되 터널 주소(localhost)라 인증서 이름 검증은 하지 않는다.
  const client = new pg.Client(
    args.databaseUrl
      ? { connectionString: args.databaseUrl }
      : { ssl: process.env.PGSSLMODE === "disable" ? false : { rejectUnauthorized: false } }
  );
  await client.connect();
  const report = { blockers: [], warnings: [], moved: [], deleted: [], kept: [], conflicts: [], catalog: null, files: null };
  const today = kstToday();
  let transferId = null;
  try {
    await client.query("BEGIN");
    // 두 회사 행을 함께 봐야 한다 — RLS 를 받지 않는 연결(표 소유자·슈퍼유저)인지 확인
    const who = (await client.query(
      `SELECT r.rolsuper OR r.rolbypassrls OR EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'users' AND tableowner = current_user) AS ok
         FROM pg_roles r WHERE r.rolname = current_user`
    )).rows[0];
    if (!who?.ok) throw new Error("표 소유자(또는 RLS 우회 역할)로 접속해야 한다 — 앱 역할로는 다른 회사 행이 보이지 않는다");
    for (const t of ["tenant_transfer_log", "catalog_retained_people"]) {
      if (!(await tableExists(client, t))) throw new Error(`${t} 가 없다 — 396 을 먼저 적용한다`);
    }
    // 이동 행의 회사 열은 명시하지만, 기본값(app_tenant_id())이 필요한 INSERT 에 대비해 출발 회사 문맥을 넣는다.
    const tenants = (await client.query(`SELECT tenant_id, group_id, display_name, status FROM tenants WHERE tenant_id = ANY($1)`, [[args.from, args.to]])).rows;
    const from = tenants.find((t) => t.tenant_id === args.from);
    const to = tenants.find((t) => t.tenant_id === args.to);
    if (!from) throw new Error(`출발 회사 '${args.from}' 가 없다`);
    if (!to) throw new Error(`도착 회사 '${args.to}' 가 없다`);
    if (to.status !== "active") throw new Error(`도착 회사 '${args.to}' 가 active 가 아니다(${to.status}) — 개설·열기 먼저`);
    if (from.group_id !== to.group_id) throw new Error("같은 그룹 회사 사이에서만 옮길 수 있다(영업·사업장 공유 범위가 달라진다)");
    await client.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.group_id', $2, true)`, [from.tenant_id, from.group_id]);

    // 대상 계정
    const users = (await client.query(
      `SELECT u.user_id, u.login_id, u.email, u.email_local, u.name, u.status, u.tenant_id,
              COALESCE(u.employee_id, e.employee_id) AS employee_id, e.employee_no, e.adt_emp_no
         FROM users u
         LEFT JOIN employee_profiles e ON e.user_id = u.user_id AND e.tenant_id = u.tenant_id
        WHERE u.tenant_id = $2 AND (u.user_id = $1 OR u.login_id = $1 OR lower(u.email) = lower($1) OR e.employee_no = $1)`,
      [args.user, from.tenant_id]
    )).rows;
    if (users.length !== 1) throw new Error(`출발 회사에서 '${args.user}' 계정을 하나로 정하지 못했다(${users.length}건)`);
    const u = users[0];
    const uid = u.user_id;
    const eid = u.employee_id ?? null;
    const P = [uid, eid, today, from.tenant_id];
    console.log(`[transfer] 대상: ${u.name} (user ${uid}${eid ? ` · 직원 ${eid}` : ""}${u.employee_no ? ` · 사번 ${u.employee_no}` : ""}) — ${from.display_name} → ${to.display_name}`);

    // 1) 차단·경고·남김
    // 회사 표는 출발 회사 행만, 그룹 공유 표(영업 — 회사 열 없음)는 그 그룹 행만 센다
    const countRows = async (table, where) => {
      if (!(await tableExists(client, table))) return null;
      const scope = (await columnExists(client, table, "tenant_id"))
        ? `tenant_id = $4`
        : (await columnExists(client, table, "group_id"))
          ? `group_id = (SELECT group_id FROM tenants WHERE tenant_id = $4)`
          : `TRUE`;
      return Number((await client.query(`SELECT count(*)::int AS n FROM ${ident(table)} WHERE ${scope} AND (${where}) AND ${BIND_ALL}`, P)).rows[0].n);
    };
    for (const [table, label, where] of BLOCKERS) {
      const n = await countRows(table, where);
      if (n) report.blockers.push({ table, label, count: n });
    }
    for (const [table, label, where] of WARNINGS) {
      const n = await countRows(table, where);
      if (n) report.warnings.push({ table, label, count: n });
    }
    for (const [table, label, where] of KEPT) {
      const n = await countRows(table, where);
      if (n) report.kept.push({ table, label, count: n });
    }
    // 도착 회사 고유 키 충돌
    const clash = async (label, sql, params) => {
      if ((await client.query(sql, params)).rows.length) report.conflicts.push(label);
    };
    await clash("로그인 ID", `SELECT 1 FROM users WHERE tenant_id = $1 AND login_id = $2 AND user_id <> $3`, [to.tenant_id, u.login_id, uid]);
    await clash("이메일", `SELECT 1 FROM users WHERE tenant_id = $1 AND email = $2 AND user_id <> $3`, [to.tenant_id, u.email, uid]);
    if (eid) {
      await clash("사번", `SELECT 1 FROM employee_profiles WHERE tenant_id = $1 AND employee_no = $2 AND employee_id <> $3`, [to.tenant_id, u.employee_no, eid]);
      await clash("ADT 사번", `SELECT 1 FROM employee_profiles WHERE tenant_id = $1 AND adt_emp_no = $2 AND employee_id <> $3`, [to.tenant_id, u.adt_emp_no, eid]);
    }

    // 2) 회사소개서 — 정리·이동 전에(인사 기록이 출발 회사에 있을 때) 스냅숏을 뜬다
    const catalogMeta = eid && (await tableExists(client, "catalog_people_meta"))
      ? (await client.query(`SELECT display_override, section_override, order_no FROM catalog_people_meta WHERE tenant_id = $1 AND employee_id = $2`, [from.tenant_id, eid])).rows[0] ?? null
      : null;
    if (eid && args.keepCatalog) {
      const hr = (await client.query(
        `SELECT e.name, d.dept_name, p.position_name, p.rank_order, e.env_grade, e.eng_grade, e.hired_at, e.photo_storage_key, e.photo_public_path,
                json_build_object(
                  'edu', COALESCE((SELECT json_agg(json_build_object('level', ed.degree_level, 'school', ed.school_name, 'major', COALESCE(ed.major, ''))
                                     ORDER BY ed.display_order, ed.graduation_date DESC NULLS LAST)
                                     FROM employee_educations ed WHERE ed.employee_id = e.employee_id), '[]'::json),
                  'certs', COALESCE((SELECT json_agg(c.certification_name ORDER BY c.display_order, c.certification_name)
                                       FROM employee_certifications c WHERE c.employee_id = e.employee_id), '[]'::json),
                  'careers', COALESCE((SELECT json_agg(json_build_object('from', COALESCE(cr.worked_from, ''), 'to', COALESCE(cr.worked_to, ''),
                                                                         'company', COALESCE(cr.company_name, ''), 'position', COALESCE(cr.final_position, ''))
                                         ORDER BY cr.display_order, cr.worked_from)
                                         FROM employee_careers cr WHERE cr.employee_id = e.employee_id), '[]'::json)
                ) AS hr_detail
           FROM employee_profiles e
           LEFT JOIN departments d ON d.tenant_id = e.tenant_id AND d.dept_id = e.dept_id
           LEFT JOIN positions p ON p.tenant_id = e.tenant_id AND p.position_id = e.position_id
          WHERE e.employee_id = $1 AND e.tenant_id = $2`,
        [eid, from.tenant_id]
      )).rows[0];
      if (hr) {
        const now = new Date().toISOString();
        await client.query(
          `INSERT INTO catalog_retained_people (tenant_id, employee_id, name, dept_name, position_name, rank_order, env_grade, eng_grade, hired_at,
                                                photo_storage_key, photo_public_path, hr_detail, moved_to_tenant_id, source_user_id, status, retained_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14, 'active', $15, $15)
           ON CONFLICT (tenant_id, employee_id) DO UPDATE SET
             name = EXCLUDED.name, dept_name = EXCLUDED.dept_name, position_name = EXCLUDED.position_name, rank_order = EXCLUDED.rank_order,
             env_grade = EXCLUDED.env_grade, eng_grade = EXCLUDED.eng_grade, hired_at = EXCLUDED.hired_at,
             photo_storage_key = EXCLUDED.photo_storage_key, photo_public_path = EXCLUDED.photo_public_path, hr_detail = EXCLUDED.hr_detail,
             moved_to_tenant_id = EXCLUDED.moved_to_tenant_id, source_user_id = EXCLUDED.source_user_id, status = 'active', updated_at = EXCLUDED.updated_at`,
          [from.tenant_id, eid, hr.name, hr.dept_name, hr.position_name, hr.rank_order, hr.env_grade, hr.eng_grade, hr.hired_at,
           hr.photo_storage_key, hr.photo_public_path, JSON.stringify(hr.hr_detail), to.tenant_id, uid, now]
        );
        report.catalog = { kept: true, name: hr.name, dept: hr.dept_name, position: hr.position_name, meta: catalogMeta, photo: Boolean(hr.photo_storage_key) };
      }
    } else if (eid) {
      report.catalog = { kept: false, meta: catalogMeta };
    }
    // 같은 사람이 도착 회사로 돌아오는 경우 — 도착 회사에 남아 있던 스냅숏은 끝낸다(이제 재직자로 나온다)
    if (eid) {
      const ended = (await client.query(
        `UPDATE catalog_retained_people SET status = 'ended', updated_at = $3 WHERE tenant_id = $1 AND employee_id = $2 AND status = 'active'`,
        [to.tenant_id, eid, new Date().toISOString()]
      )).rowCount;
      if (ended) report.moved.push({ table: "catalog_retained_people", label: "도착 회사 회사소개서 스냅숏 종료(복귀)", count: ended });
    }

    // 3) 파일 키(이동 전 행에서 모은다)
    const fileKeys = [];
    const addKeys = (rows, col, optional = false) => {
      for (const r of rows) if (r[col]) fileKeys.push({ key: String(r[col]), optional });
    };
    const mailboxIds = (await client.query(`SELECT mailbox_id FROM mailboxes WHERE tenant_id = $1 AND user_id = $2`, [from.tenant_id, uid])).rows.map((r) => r.mailbox_id);
    if (mailboxIds.length) {
      const att = (await client.query(
        `SELECT a.s3_key FROM mail_attachments a JOIN mail_messages m ON m.message_id = a.message_id WHERE m.mailbox_id = ANY($1) AND a.s3_key IS NOT NULL`,
        [mailboxIds]
      )).rows;
      addKeys(att, "s3_key");
      addKeys(att.map((r) => ({ k: `${r.s3_key}.preview.pdf` })), "k", true);
      const msgs = (await client.query(`SELECT imap_raw_key, raw_s3_key FROM mail_messages WHERE mailbox_id = ANY($1)`, [mailboxIds])).rows;
      addKeys(msgs, "imap_raw_key");
      // 수신 원문(inbound/)은 메일 수신 버킷 — 회사 구분 없는 버킷이라 복사하지 않는다
      addKeys(msgs.filter((r) => r.raw_s3_key && !String(r.raw_s3_key).startsWith("inbound/")), "raw_s3_key");
      for (const r of (await client.query(`SELECT uploads FROM mail_import_jobs WHERE mailbox_id = ANY($1)`, [mailboxIds])).rows) {
        const list = Array.isArray(r.uploads) ? r.uploads : [];
        for (const up of list) if (up?.key) fileKeys.push({ key: String(up.key), optional: false });
      }
    }
    addKeys((await client.query(`SELECT storage_key FROM mail_large_attachments WHERE tenant_id = $1 AND user_id = $2`, [from.tenant_id, uid])).rows, "storage_key");
    addKeys((await client.query(`SELECT storage_key FROM personal_documents WHERE tenant_id = $1 AND user_id = $2`, [from.tenant_id, uid])).rows, "storage_key");
    if (eid) {
      addKeys((await client.query(`SELECT photo_storage_key FROM employee_profiles WHERE employee_id = $1`, [eid])).rows, "photo_storage_key");
      addKeys((await client.query(`SELECT storage_key FROM employee_documents WHERE employee_id = $1`, [eid])).rows, "storage_key");
    }
    const uniqKeys = [...new Map(fileKeys.filter((k) => k.key && !k.key.startsWith("tenants/") && !k.key.startsWith("groups/")).map((k) => [k.key, k])).values()];

    // 4) 이동
    const move = async (table, where, params, label = table) => {
      if (!(await tableExists(client, table))) return;
      const n = (await client.query(`UPDATE ${ident(table)} SET tenant_id = $1 WHERE tenant_id = $2 AND (${where})`, [to.tenant_id, from.tenant_id, ...params])).rowCount;
      if (n) report.moved.push({ table, label, count: n });
    };
    // 혼자 쓰는 할 일 보드(다른 멤버 없음)
    const boardIds = (await client.query(
      `SELECT board_id FROM todo_boards b WHERE tenant_id = $1 AND owner_user_id = $2
          AND NOT EXISTS (SELECT 1 FROM todo_board_members bm WHERE bm.board_id = b.board_id AND bm.user_id <> $2)`,
      [from.tenant_id, uid]
    )).rows.map((r) => r.board_id);
    const itemIds = boardIds.length
      ? (await client.query(`SELECT item_id FROM todo_items WHERE board_id = ANY($1)`, [boardIds])).rows.map((r) => r.item_id)
      : [];
    // 정리(삭제)는 이동 전에 — 남의 보드 멤버십만 지운다(혼자 쓰는 보드의 자기 멤버 행은 보드와 함께 옮긴다)
    const del = async (table, label, where) => {
      if (!(await tableExists(client, table))) return;
      const n = (await client.query(`DELETE FROM ${ident(table)} WHERE tenant_id = $4 AND (${where}) AND ${BIND_ALL}`, P)).rowCount;
      if (n) report.deleted.push({ table, label, count: n });
    };
    for (const [table, label, where] of DELETES) await del(table, label, where);
    if (await tableExists(client, "todo_board_members")) {
      const n = (await client.query(
        `DELETE FROM todo_board_members WHERE tenant_id = $1 AND user_id = $2 AND NOT (board_id = ANY($3::text[]))`,
        [from.tenant_id, uid, boardIds]
      )).rowCount;
      if (n) report.deleted.push({ table: "todo_board_members", label: "남의 할 일 보드 멤버십", count: n });
    }

    await move("users", `user_id = $3`, [uid], "계정");
    await client.query(`UPDATE users SET dept_id = NULL, position_id = NULL WHERE user_id = $1`, [uid]);
    if (eid) {
      await move("employee_profiles", `employee_id = $3`, [eid], "직원 프로필");
      await client.query(`UPDATE employee_profiles SET dept_id = NULL, position_id = NULL WHERE employee_id = $1`, [eid]);
      for (const t of MOVE_BY_EMPLOYEE) await move(t, `employee_id = $3`, [eid]);
    }
    for (const [t, col] of MOVE_BY_USER) await move(t, `${ident(col)} = $3`, [uid]);
    if (mailboxIds.length) {
      await move("mailboxes", `mailbox_id = ANY($3)`, [mailboxIds], "메일함");
      for (const t of MESSAGE_CHILDREN) {
        if (await columnExists(client, t, "message_id")) {
          await move(t, `message_id IN (SELECT message_id FROM mail_messages WHERE mailbox_id = ANY($3))`, [mailboxIds]);
        }
      }
      for (const t of MAILBOX_CHILDREN) if (await columnExists(client, t, "mailbox_id")) await move(t, `mailbox_id = ANY($3)`, [mailboxIds]);
    }
    if (boardIds.length) {
      for (const t of ITEM_CHILDREN) if (itemIds.length && (await columnExists(client, t, "item_id"))) await move(t, `item_id = ANY($3)`, [itemIds]);
      for (const t of BOARD_CHILDREN) if (await columnExists(client, t, "board_id")) await move(t, `board_id = ANY($3)`, [boardIds]);
      await move("todo_boards", `board_id = ANY($3)`, [boardIds], "혼자 쓰는 할 일 보드");
    }
    // 보드 밖 개인 템플릿
    await move("todo_templates", `owner_user_id = $3 AND board_id IS NULL`, [uid], "할 일 개인 템플릿");

    // 5) 기록
    transferId = `tt-${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    report.files = { keys: uniqKeys.length, copied: null };
    await client.query(
      `INSERT INTO tenant_transfer_log (transfer_id, user_id, employee_id, from_tenant_id, to_tenant_id, report, operator)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
      [transferId, uid, eid, from.tenant_id, to.tenant_id, JSON.stringify(report), args.operator ?? null]
    );

    // 6) 출력
    const line = (xs) => xs.map((x) => `    - ${x.label}: ${x.count}`).join("\n") || "    (없음)";
    console.log(`[transfer] 차단(살아 있는 역할):\n${line(report.blockers)}`);
    console.log(`[transfer] 고유 키 충돌(도착 회사): ${report.conflicts.length ? report.conflicts.join(", ") : "없음"}`);
    console.log(`[transfer] 경고(막지 않음):\n${line(report.warnings)}`);
    console.log(`[transfer] 이동:\n${line(report.moved)}`);
    console.log(`[transfer] 정리(출발 회사에서 삭제):\n${line(report.deleted)}`);
    console.log(`[transfer] 남김(출발 회사 기록):\n${line(report.kept)}`);
    if (report.catalog) {
      console.log(report.catalog.kept
        ? `[transfer] 회사소개서: 출발 회사에 계속 싣는다 — 스냅숏(${report.catalog.dept ?? "-"} ${report.catalog.position ?? "-"}, 사진 ${report.catalog.photo ? "있음" : "없음"}), 노출 설정 ${report.catalog.meta ? "있음(그대로 사용)" : "없음(자동 규칙)"}`
        : `[transfer] 회사소개서: 출발 회사 회사소개서에서 빠진다${report.catalog.meta ? " — ⚠ 노출 설정이 있는 인물이다(계속 실으려면 --keep-catalog)" : "(계속 실으려면 --keep-catalog)"}`);
    }
    console.log(`[transfer] 파일: 앱 데이터 버킷 객체 ${uniqKeys.length}개를 도착 회사 키로 복사(--apply 때, 원본은 남김)`);

    if (!args.apply) {
      await client.query("ROLLBACK");
      console.log(`[transfer] 미리보기 — ROLLBACK 했다(변경 없음).${report.blockers.length || report.conflicts.length ? " ⚠ 차단 항목을 먼저 정리해야 --apply 가 된다." : " 적용은 --apply."}`);
      return;
    }
    if (report.blockers.length || report.conflicts.length) {
      throw new Error("차단 항목·고유 키 충돌이 있어 되돌렸다 — 출발 회사 화면에서 역할을 다른 사람으로 바꾼 뒤 다시 실행한다");
    }
    if (!args.skipFiles && uniqKeys.length) {
      const r = await copyFiles(uniqKeys, from, to);
      report.files = { keys: uniqKeys.length, ...r };
      await client.query(`UPDATE tenant_transfer_log SET report = $2::jsonb WHERE transfer_id = $1`, [transferId, JSON.stringify(report)]);
      console.log(`[transfer] 파일 복사: ${r.copied}개 복사 · 원본 없음 ${r.missing}개${r.missingKeys.length ? ` (예: ${r.missingKeys.slice(0, 5).join(", ")})` : ""} · 미리보기 파일 없음 ${r.optionalMissing}개`);
    } else if (args.skipFiles && uniqKeys.length) {
      console.log(`[transfer] ⚠ --skip-files — 파일 ${uniqKeys.length}개를 복사하지 않았다(도착 회사에서 첨부·사진이 열리지 않는다)`);
    }
    await client.query("COMMIT");
    console.log(`[transfer] 적용 완료(COMMIT) — 기록 ${transferId}. 옛 회사 세션은 1분 안에 끝나고, 다음 로그인에서 '${to.display_name}'을 고른다.`);
    console.log(`[transfer] 다음: ${to.display_name} 관리자가 부서·직급·입사일·권한을 입력한다.`);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    await client.end().catch(() => undefined);
  }
}

main().catch((err) => {
  console.error(`[transfer] 실패: ${err?.message ?? err}`);
  process.exitCode = 1;
});

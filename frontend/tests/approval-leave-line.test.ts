import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { POST as docsRoute } from "../app/api/approval/docs/route";
import { POST as resolveRoute } from "../app/api/approval/fixed-line/route";
import { GET as linesRoute, PUT as saveLinesRoute } from "../app/api/approval/fixed-lines/route";
import { actOnDoc } from "../lib/approval/docs";
import { getDb, rowsToObjects, withDbWrite } from "../lib/db";
import { runWithTenant } from "../lib/tenant/context";

// 휴가 종류별 예외 결재선(401) — 기안 화면 조회·저장·상신·재기안·관리 화면 저장을 실제 라우트로 확인한다.
// APPROVAL_LINE_TEST_DATABASE_URL(로컬 일회용 PG, 스테이징 스키마 + 401, 앱 역할 접속)이 있을 때만 돈다.

const url = process.env.DATABASE_URL ?? "";
const skip = !url && "APPROVAL_LINE_TEST_DATABASE_URL 없음";
if (url && !/@(localhost|127\.0\.0\.1)[:/]/.test(url)) throw new Error("로컬 일회용 DB 에서만 돌립니다.");

const FORM = "frm-leave-request";
const LONG = [{ role: "dept_head" }, { role: "exec" }, { role: "ceo" }];
const CHILDBIRTH = [{ leaveTypes: ["childbirth_self"], steps: LONG }];
const NOW = new Date().toISOString();

type Row = Record<string, unknown>;
const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => rowsToObjects(await (await getDb()).exec(sql, params));

const as = <T>(userId: string, fn: () => Promise<T>): Promise<T> => {
  (globalThis as { __testUserId?: string }).__testUserId = userId;
  return runWithTenant("kesi", fn);
};
const req = (path: string, method: string, body?: unknown) =>
  new NextRequest(`http://localhost${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });

const resolve = (userId: string, leaveType: string | null) =>
  as(userId, async () => (await resolveRoute(req("/api/approval/fixed-line", "POST", { formId: FORM, fieldValues: leaveType ? { leave_type: leaveType } : {} }))).json());
const names = (r: { steps: { name: string }[] }) => r.steps.map((s) => s.name).join("→");

/** 화면과 같은 저장·상신 요청. line 을 비우면 결재선 잠금을 모르는 옛 모바일 앱처럼 서버가 채운다. */
const post = (userId: string, action: "save" | "submit", leaveType: string, line: string[] = [], docId: string | null = null) =>
  as(userId, async () => {
    const res = await docsRoute(
      req("/api/approval/docs", "POST", {
        action,
        docId,
        formId: FORM,
        title: "휴가신청",
        fieldValues: { leave_type: leaveType, period: { from: "2027-01-04", to: "2027-01-04" }, use_days: "1", reason: "시험" },
        line: line.map((assigneeUserId) => ({ stepType: "approve", assigneeUserId })),
      })
    );
    return { status: res.status, body: (await res.json()) as { docId?: string; docNo?: string; error?: string } };
  });
const stepsOf = (docId: string) =>
  runWithTenant("kesi", async () =>
    (await q(`SELECT assignee_user_id, delegated_from, line_role, status, act_type FROM approval_steps WHERE doc_id = $1 ORDER BY step_order`, [docId])).map((r) => ({
      user: String(r.assignee_user_id),
      from: r.delegated_from != null ? String(r.delegated_from) : null,
      role: String(r.line_role),
      status: String(r.status),
    }))
  );
/** 결재자가 지금 자기 차례 단계를 처리한다. */
const act = (docId: string, userId: string, action: "approve" | "reject") =>
  runWithTenant("kesi", async () => {
    const step = (await q(`SELECT step_id FROM approval_steps WHERE doc_id = $1 AND assignee_user_id = $2 AND status = 'pending'`, [docId, userId]))[0];
    assert.ok(step, `${userId} 차례가 아닙니다.`);
    return actOnDoc({ docId, stepId: String(step.step_id), actorUserId: userId, action, comment: "시험" });
  });
const lineOf = async (docId: string) => (await stepsOf(docId)).map((s) => s.user).join("→");
const setLines = (leaveTypeLines: unknown, extra: Row = {}) =>
  as("lt-admin", async () => {
    const res = await saveLinesRoute(
      req("/api/approval/fixed-lines", "PUT", {
        kind: "template", formId: FORM, steps: [{ role: "dept_head" }], enforceWhen: null, enabled: true, headDrafterTo: "ceo", leaveTypeLines, ...extra,
      })
    );
    return { status: res.status, body: (await res.json()) as { error?: string } };
  });

/** 직원 = 계정 id 그대로 [id, 이름, 부서, 권한] */
const PEOPLE: Array<[string, string, string, string]> = [
  ["lt-ceo", "대표", "lt-top", "member"],
  ["lt-exec", "본부장", "lt-top", "member"],
  ["lt-head", "부서장", "lt-d1", "member"],
  ["lt-staff", "직원", "lt-d1", "member"],
  ["lt-labhead", "연구소장", "lt-lab", "member"],
  ["lt-labstaff", "연구원", "lt-lab", "member"],
  ["lt-extra", "추가결재", "lt-d1", "member"],
  ["lt-admin", "운영자", "lt-d1", "admin"],
];

test("준비 — 사람·부서·양식·역할", { skip }, async () => {
  await runWithTenant("kesi", async () => {
    await withDbWrite(async (t) => {
      const run = (sql: string, p: unknown[] = []) => t.run(sql, p);
      for (const d of ["lt-top", "lt-d1", "lt-lab"])
        await run(`INSERT INTO departments (dept_id, dept_name, created_at, updated_at) VALUES ($1, $1, $2, $2) ON CONFLICT DO NOTHING`, [d, NOW]);
      for (const [id, name, dept, role] of PEOPLE) {
        await run(
          `INSERT INTO users (user_id, email, password_hash, name, role, status, dept_id, employee_id, created_at, updated_at)
           VALUES ($1, $1 || '@example.invalid', 'x', $2, $4, 'active', $3, $1, $5, $5) ON CONFLICT DO NOTHING`,
          [id, name, dept, role, NOW]
        );
        await run(
          `INSERT INTO employee_profiles (employee_id, user_id, name, dept_id, status, created_at, updated_at)
           VALUES ($1, $1, $2, $3, 'active', $4, $4) ON CONFLICT DO NOTHING`,
          [id, name, dept, NOW]
        );
      }
      for (const key of ["approval.view", "approval.manage"])
        await run(
          `INSERT INTO permissions (permission_key, module, action, description, created_at) VALUES ($1, 'approval', split_part($1, '.', 2), $1, $2) ON CONFLICT DO NOTHING`,
          [key, NOW]
        );
      for (const [tpl, keys] of [["lt-tpl-member", ["approval.view"]], ["lt-tpl-admin", ["approval.view", "approval.manage"]]] as const) {
        await run(
          `INSERT INTO permission_templates (template_id, template_name, is_active, created_at, updated_at) VALUES ($1, $1, 1, $2, $2) ON CONFLICT DO NOTHING`,
          [tpl, NOW]
        );
        for (const key of keys)
          await run(
            `INSERT INTO permission_template_grants (grant_id, template_id, permission_key, scope_kind, effect, created_at)
             VALUES ($1 || ':' || $2, $1, $2, 'all', 'allow', $3) ON CONFLICT DO NOTHING`,
            [tpl, key, NOW]
          );
      }
      for (const [id, , , role] of PEOPLE)
        await run(
          `INSERT INTO user_permission_assignments (assignment_id, user_id, template_id, effective_from, assigned_at)
           VALUES ('a-' || $1, $1, $2, '2000-01-01', $3) ON CONFLICT DO NOTHING`,
          [id, role === "admin" ? "lt-tpl-admin" : "lt-tpl-member", NOW]
        );
      for (const [id, dept] of [["lt-head", "lt-d1"], ["lt-labhead", "lt-lab"]])
        await run(
          `INSERT INTO employee_dept_posts (post_id, employee_id, dept_id, post_kind, created_at, updated_at)
           VALUES ('post-' || $1, $1, $2, 'head', $3, $3) ON CONFLICT DO NOTHING`,
          [id, dept, NOW]
        );
      await run(`DELETE FROM approval_line_role_users`);
      for (const [role, dept, user] of [
        ["ceo", "*", "lt-ceo"], ["exec", "*", "lt-exec"], ["exec", "lt-lab", "lt-labhead"], ["manager", "*", "lt-admin"],
        ["exec_member", "*", "lt-exec"], ["exec_member", "*", "lt-labhead"],
      ])
        await run(
          `INSERT INTO approval_line_role_users (entry_id, role, dept_id, user_id, updated_at) VALUES ($1 || $2 || $3, $1, $2, $3, $4)`,
          [role, dept, user, NOW]
        );
      for (const [key, label] of [["annual", "연차"], ["childbirth_self", "출산(여성 본인)"], ["childbirth_spouse", "출산(배우자)"], ["etc", "기타"]])
        await run(
          `INSERT INTO leave_types (key, label, group_name, active, created_at, updated_at) VALUES ($1, $2, '시험', 1, $3, $3) ON CONFLICT DO NOTHING`,
          [key, label, NOW]
        );
      const fields = [
        { key: "leave_type", label: "휴가 종류", type: "leave_type", required: true, row: 1, span: 3 },
        { key: "period", label: "기간", type: "period", required: true, row: 2, span: 2 },
        { key: "use_days", label: "사용일수", type: "number", row: 2, span: 1 },
        { key: "reason", label: "사유", type: "multitext", row: 3, span: 3 },
      ];
      await run(
        `INSERT INTO approval_forms (form_id, name, fields, doc_no_rule, created_at, updated_at) VALUES ($1, '휴가신청서', $2::jsonb, '휴가신청', $3, $3)
         ON CONFLICT DO NOTHING`,
        [FORM, JSON.stringify(fields), NOW]
      );
      await run(`DELETE FROM approval_line_user_rules`);
      await run(`DELETE FROM approval_absences`);
    });
  });
  const saved = await setLines(CHILDBIRTH);
  assert.equal(saved.status, 200, saved.body.error);
});

test("기안 화면 조회 — 출산만 세 단계, 나머지는 그대로", { skip }, async () => {
  for (const t of [null, "annual", "childbirth_spouse", "etc"]) {
    const r = await resolve("lt-staff", t);
    assert.equal(names(r), "부서장", String(t));
    assert.equal(r.leaveTypeLabel, null);
    assert.deepEqual(r.watchFields, ["leave_type"]);
  }
  const birth = await resolve("lt-staff", "childbirth_self");
  assert.equal(names(birth), "부서장→본부장→대표");
  assert.equal(birth.leaveTypeLabel, "출산(여성 본인)");
  // 종류를 이름으로 저장한 옛 문서도 같은 종류로 본다
  assert.equal(names(await resolve("lt-staff", "출산(여성 본인)")), "부서장→본부장→대표");
});

test("기안자가 부서장·임원·대표이사·연구소 직원", { skip }, async () => {
  const line = async (u: string) => names(await resolve(u, "childbirth_self"));
  assert.equal(await line("lt-head"), "본부장→대표");
  assert.equal(await line("lt-exec"), "대표");
  assert.equal(await line("lt-ceo"), "대표");
  // 연구소는 부서장과 임원이 같은 사람 — 한 번만
  assert.equal(await line("lt-labstaff"), "연구소장→대표");
  assert.equal(await line("lt-labhead"), "대표");
});

test("상신 — 서버가 정한 결재선으로 저장, 다른 결재선은 거부", { skip }, async () => {
  const birth = await post("lt-staff", "submit", "childbirth_self");
  assert.equal(birth.status, 200, birth.body.error);
  const steps = await stepsOf(birth.body.docId!);
  assert.deepEqual(steps.map((s) => s.user), ["lt-head", "lt-exec", "lt-ceo"]);
  assert.deepEqual(steps.map((s) => s.role), ["dept_head", "exec", "ceo"]);
  assert.deepEqual(steps.map((s) => s.status), ["pending", "waiting", "waiting"]);

  const annual = await post("lt-staff", "submit", "annual");
  assert.equal(annual.status, 200, annual.body.error);
  assert.equal(await lineOf(annual.body.docId!), "lt-head");

  // 옛 화면이 부서장만 담아 보내면 정해진 결재선을 알려 주며 거부한다
  const stale = await post("lt-staff", "submit", "childbirth_self", ["lt-head"]);
  assert.equal(stale.status, 400);
  assert.match(stale.body.error ?? "", /부서장\(부서장\) → 본부장\(임원\) → 대표\(대표이사\)/);
});

test("임시저장 뒤 종류를 바꿔 상신·반려 뒤 재기안", { skip }, async () => {
  const draft = await post("lt-staff", "save", "annual");
  assert.equal(await lineOf(draft.body.docId!), "lt-head");
  const sent = await post("lt-staff", "submit", "childbirth_self", ["lt-head", "lt-exec", "lt-ceo"], draft.body.docId!);
  assert.equal(sent.status, 200, sent.body.error);
  assert.equal(await lineOf(sent.body.docId!), "lt-head→lt-exec→lt-ceo");

  await act(sent.body.docId!, "lt-head", "reject");
  const again = await post("lt-staff", "submit", "annual", [], sent.body.docId!);
  assert.equal(again.status, 200, again.body.error);
  assert.equal(await lineOf(again.body.docId!), "lt-head");
});

test("부재 — 임원은 대결자에게, 대표이사(최종)는 넘기지 않는다", { skip }, async () => {
  const absent = (user: string, delegate: string | null) =>
    runWithTenant("kesi", () =>
      withDbWrite((t) =>
        t.run(
          `INSERT INTO approval_absences (absence_id, user_id, start_date, end_date, mode, delegate_user_id, created_by, created_at, updated_at)
           VALUES ('abs-' || $1, $1, '2000-01-01', '2099-12-31', $3, $2, $1, $4, $4)`,
          [user, delegate, delegate ? "delegate" : "skip", NOW]
        )
      )
    );
  await absent("lt-exec", "lt-extra");
  await absent("lt-ceo", "lt-extra");
  const doc = await post("lt-staff", "submit", "childbirth_self");
  assert.equal(doc.status, 200, doc.body.error);
  await act(doc.body.docId!, "lt-head", "approve");
  assert.deepEqual((await stepsOf(doc.body.docId!)).slice(1).map((s) => [s.user, s.from]), [["lt-extra", "lt-exec"], ["lt-ceo", null]]);
  await act(doc.body.docId!, "lt-extra", "approve");
  const last = (await stepsOf(doc.body.docId!))[2];
  assert.deepEqual([last.user, last.from, last.status], ["lt-ceo", null, "pending"]);
  await runWithTenant("kesi", () => withDbWrite((t) => t.run(`DELETE FROM approval_absences`)));
});

test("직원별 추가 결재자(353) — 이미 있는 사람은 다시 넣지 않고 새 사람만 끼운다", { skip }, async () => {
  await runWithTenant("kesi", () =>
    withDbWrite(async (t) => {
      for (const [target, pos] of [["lt-ceo", "last"], ["lt-exec", "before_last"], ["lt-extra", "first"]])
        await t.run(
          `INSERT INTO approval_line_user_rules (rule_id, drafter_user_id, form_id, kind, target_user_id, position, updated_at)
           VALUES ('r-' || $1, 'lt-staff', '*', 'approve', $1, $2, $3)`,
          [target, pos, NOW]
        );
    })
  );
  assert.equal(names(await resolve("lt-staff", "childbirth_self")), "추가결재→부서장→본부장→대표");
  assert.equal(names(await resolve("lt-staff", "annual")), "추가결재→부서장→본부장→대표");
  await runWithTenant("kesi", () => withDbWrite((t) => t.run(`DELETE FROM approval_line_user_rules`)));
});

test("담당자가 비면 그 종류만 상신이 막힌다", { skip }, async () => {
  await runWithTenant("kesi", () => withDbWrite((t) => t.run(`UPDATE employee_profiles SET status = 'inactive' WHERE employee_id = 'lt-exec'`)));
  const birth = await post("lt-staff", "submit", "childbirth_self");
  assert.notEqual(birth.status, 200);
  assert.match(birth.body.error ?? "", /'임원' 결재자가 지정돼 있지 않거나/);
  assert.equal((await post("lt-staff", "submit", "annual")).status, 200);
  await runWithTenant("kesi", () => withDbWrite((t) => t.run(`UPDATE employee_profiles SET status = 'active' WHERE employee_id = 'lt-exec'`)));
});

test("관리 화면 — 미리보기·잘못된 입력·규칙 변경은 상신된 문서를 바꾸지 않는다", { skip }, async () => {
  const sent = await post("lt-staff", "submit", "childbirth_self");
  const snap = await as("lt-admin", async () => (await linesRoute(req("/api/approval/fixed-lines?preview=1", "GET"))).json());
  const me = snap.preview.find((p: { userId: string }) => p.userId === "lt-staff");
  assert.equal(me.lines[FORM].text, "부서장");
  assert.equal(me.lines[`${FORM}#0`].text, "부서장 → 본부장 → 대표");
  const tpl = snap.templates.find((t: { formId: string }) => t.formId === FORM);
  assert.equal(tpl.hasLeaveType, true);
  assert.ok(snap.leaveTypes.some((t: { key: string }) => t.key === "childbirth_self"));

  assert.match((await setLines([{ leaveTypes: [], steps: LONG }])).body.error ?? "", /휴가 종류를 1개 이상/);
  assert.match((await setLines([{ leaveTypes: ["etc"], steps: [] }])).body.error ?? "", /결재 단계를 1개 이상/);
  assert.match((await setLines([...CHILDBIRTH, ...CHILDBIRTH])).body.error ?? "", /같은 휴가 종류/);
  assert.match((await setLines(CHILDBIRTH, { steps: [] })).body.error ?? "", /기본 결재 단계/);

  // 예외 값을 보내지 않는 옛 화면의 저장은 예외를 지우지 않는다
  assert.equal((await setLines(undefined)).status, 200);
  assert.equal(names(await resolve("lt-staff", "childbirth_self")), "부서장→본부장→대표");
  // 다른 종류 추가 — 한 예외에 여러 종류
  assert.equal((await setLines([{ leaveTypes: ["childbirth_self", "childbirth_spouse"], steps: LONG }])).status, 200);
  assert.equal(names(await resolve("lt-staff", "childbirth_spouse")), "부서장→본부장→대표");
  // 모두 지우면 기본 결재선, 이미 상신된 문서는 그대로
  assert.equal((await setLines([])).status, 200);
  assert.equal(names(await resolve("lt-staff", "childbirth_self")), "부서장");
  assert.equal(await lineOf(sent.body.docId!), "lt-head→lt-exec→lt-ceo");
  await setLines(CHILDBIRTH);
});

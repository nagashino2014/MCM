import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import { NextRequest } from "next/server";
import { DELETE as deleteRoute } from "../app/api/approval/docs/[docId]/route";
import { GET as exportRoute } from "../app/api/approval/search/export/route";
import { GET as searchRoute } from "../app/api/approval/search/route";
import { POST as viewersRoute } from "../app/api/approval/search/viewers/route";
import {
  docIdInQuery,
  docSearchParams,
  EMPTY_DOC_SEARCH,
  likeContains,
  matchSnippet,
  normalizeSearchText,
  parseDocSearch,
  resolveDocSearchPeriod,
  searchTerms,
  type DocSearchQuery,
  type DocSearchResponse,
} from "../lib/approval/doc-search-query";
import { getDb, rowsToObjects, withDbWrite } from "../lib/db";
import { runWithTenant } from "../lib/tenant/context";

// ── 조건 해석(DB 없음) ─────────────────────────────────────────────────────

test("조건 ↔ 주소 — 왕복해도 같고 기본값은 주소에 남지 않는다", () => {
  assert.equal(docSearchParams(EMPTY_DOC_SEARCH).toString(), "");
  assert.deepEqual(parseDocSearch(new URLSearchParams()), EMPTY_DOC_SEARCH);
  const full: DocSearchQuery = {
    q: "통합 허가 100%",
    period: "custom",
    from: "2026-01-02",
    to: "2026-03-04",
    basis: "completed",
    formIds: ["f1", "f2"],
    statuses: ["approved", "canceled"],
    drafterIds: ["u1"],
    drafterName: "김",
    deptIds: ["d1", "d2"],
    deptName: "환경",
    approverIds: ["u2"],
    approverName: "이",
    watcherIds: ["u3"],
    watcherName: "박",
    docNo: "휴가-2026",
    title: "A&B=C",
    urgent: true,
    attached: true,
    sort: "title",
    dir: "asc",
    page: 3,
  };
  assert.deepEqual(parseDocSearch(new URLSearchParams(docSearchParams(full).toString())), full);
});

test("조건 해석 — 모르는 값·잘못된 날짜·임시저장 상태는 버린다", () => {
  const q = parseDocSearch(new URLSearchParams("status=draft&status=approved&status=approved&sort=evil;drop&dir=up&page=-2&period=custom&from=2026-02-30&to=x"));
  assert.deepEqual(q.statuses, ["approved"]);
  assert.equal(q.sort, "submitted");
  assert.equal(q.dir, "desc");
  assert.equal(q.page, 1);
  assert.equal(q.period, "all");
});

test("빠른 기간 — 한국 날짜 기준으로 다시 계산한다", () => {
  const at = (period: DocSearchQuery["period"], today: string) => resolveDocSearchPeriod({ period, from: "", to: "" }, today);
  assert.deepEqual(at("today", "2026-12-18"), { from: "2026-12-18", to: "2026-12-18" });
  assert.deepEqual(at("1w", "2026-01-03"), { from: "2025-12-27", to: "2026-01-03" });
  assert.deepEqual(at("1m", "2026-03-31"), { from: "2026-02-28", to: "2026-03-31" });
  assert.deepEqual(at("3m", "2026-01-15"), { from: "2025-10-15", to: "2026-01-15" });
  assert.deepEqual(at("year", "2026-12-18"), { from: "2026-01-01", to: "2026-12-18" });
  assert.deepEqual(at("all", "2026-12-18"), { from: "", to: "" });
});

test("검색어 — 띄어쓰기·대소문자·숫자 쉼표를 무시하고 LIKE 특수문자는 글자로 찾는다", () => {
  assert.equal(normalizeSearchText(" 통합 허가 ABC 1,234,000 원"), "통합허가abc1234000원");
  assert.deepEqual(searchTerms("  출장  비 출장 "), ["출장", "비"]);
  assert.equal(likeContains("50%_a\\b"), "%50\\%\\_a\\\\b%");
  assert.equal(docIdInQuery("https://x.test/approval?docId=adoc-abc123&x=1"), "adoc-abc123");
  assert.equal(docIdInQuery("통합허가"), null);
});

test("일치 위치 — 띄어쓰기가 달라도 원문을 보이고 앞뒤를 자른다", () => {
  assert.equal(matchSnippet("울산 통합 허가 현장 조사", "통합허가"), "울산 통합 허가 현장 조사");
  const long = `${"가".repeat(60)} 1,250,000원 ${"나".repeat(60)}`;
  const s = matchSnippet(long, "1250000");
  assert.ok(s && s.startsWith("…") && s.endsWith("…") && s.includes("1,250,000원"));
  assert.equal(matchSnippet("내용", "(없음)"), null);
});

// ── 검색·권한(로컬 DB) ────────────────────────────────────────────────────

const dbUrl = process.env.DATABASE_URL ?? "";
const skip = dbUrl ? false : "APPROVAL_SEARCH_TEST_DATABASE_URL 이 없어 건너뜀";
if (dbUrl && !["127.0.0.1", "localhost", "[::1]"].includes(new URL(dbUrl).hostname)) {
  throw new Error("문서 상세 조회 시험은 로컬 DB 에서만 돌린다(문서를 만들고 지운다).");
}

// 밖으로 나가는 요청(푸시 등)은 막고 기록한다.
const outbound: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL) => {
  outbound.push(String(input));
  throw new Error("시험 중 외부 요청 차단");
}) as typeof fetch;

const U = { manager: "ds-manager", reader: "ds-reader", staff: "ds-staff", kim: "ds-kim", lee: "ds-lee", gone: "ds-gone" };
const as = (userId: string | null) => ((globalThis as { __testUserId?: string | null }).__testUserId = userId);
const inKesi = <T>(fn: () => Promise<T>) => runWithTenant("kesi", fn);

async function search(qs: string, user = U.manager): Promise<DocSearchResponse & { status: number; error?: string }> {
  as(user);
  return inKesi(async () => {
    const res = await searchRoute(new NextRequest(`http://localhost/api/approval/search?${qs}`));
    return { status: res.status, ...(await res.json()) };
  });
}
/** 전체 기간에서 찾은 문서 id(가나다순) */
const found = async (qs: string) => {
  const r = await search(`period=all&size=50&${qs}`);
  assert.equal(r.status, 200, r.error);
  assert.equal(r.total, r.rows.length);
  return r.rows.map((x) => x.docId).sort();
};
const q = (params: Record<string, string>) => new URLSearchParams(params).toString();

async function addViewers(user: string, docIds: string[], userIds: string[]) {
  as(user);
  return inKesi(async () => {
    const res = await viewersRoute(
      new NextRequest("http://localhost/api/approval/search/viewers", { method: "POST", body: JSON.stringify({ docIds, userIds }) })
    );
    return { status: res.status, body: await res.json() };
  });
}
const rowsOf = (sql: string, values: unknown[] = []) => inKesi(async () => rowsToObjects(await (await getDb()).exec(sql, values)));

const CLEAN = [
  "DELETE FROM approval_watchers WHERE doc_id LIKE 'dsdoc-%'",
  "DELETE FROM approval_steps WHERE doc_id LIKE 'dsdoc-%'",
  "DELETE FROM approval_docs WHERE doc_id LIKE 'dsdoc-%'",
  "DELETE FROM approval_forms WHERE form_id LIKE 'dsform-%'",
  "DELETE FROM user_permission_assignments WHERE user_id LIKE 'ds-%'",
  "DELETE FROM permission_template_grants WHERE template_id LIKE 'dstpl-%'",
  "DELETE FROM permission_templates WHERE template_id LIKE 'dstpl-%'",
  "UPDATE employee_profiles SET user_id = NULL WHERE employee_id LIKE 'ds-%'",
  "DELETE FROM users WHERE user_id LIKE 'ds-%'",
  "DELETE FROM employee_profiles WHERE employee_id LIKE 'ds-%'",
  "DELETE FROM departments WHERE dept_id LIKE 'ds-%' AND parent_dept_id IS NOT NULL",
  "DELETE FROM departments WHERE dept_id LIKE 'ds-%'",
];

type Seed = {
  id: string;
  no?: string | null;
  canceledNo?: string;
  form?: string;
  title: string;
  status?: string;
  urgent?: number;
  drafter?: [string, string];
  dept?: [string, string];
  values?: Record<string, unknown>;
  submitted?: string | null;
  completed?: string | null;
  steps?: { user: string; name: string; status?: string; comment?: string; from?: string }[];
  watchers?: [string, string][];
};

const DOCS: Seed[] = [
  {
    id: "dsdoc-a",
    no: "출장-2026-0001",
    title: "울산 사업장 출장 신청",
    drafter: [U.kim, "김하나"],
    dept: ["ds-dept-air", "대기팀"],
    values: {
      purpose: "<p>통합</p><p>허가 현장 조사 &amp; 면담</p>",
      rows: [{ place: "울산 공장", amount: 1250000, rowId: "secretRowKey" }],
      _internal: "내부값숨김",
      siteId: "secretSiteKey",
      rate: "할인 50%_특약",
    },
    submitted: "2026-11-30T15:00:00.000Z", // 한국 12-01 00:00
    completed: "2026-12-02T01:00:00.000Z",
    status: "approved",
    steps: [{ user: U.lee, name: "이두리", status: "approved", comment: "일정 조정 후 진행하세요" }],
    watchers: [[U.staff, "ref"]],
  },
  {
    id: "dsdoc-b",
    no: "출장-2026-0002",
    title: "여수 출장 신청",
    urgent: 1,
    drafter: [U.lee, "이두리"],
    dept: ["ds-dept-env", "환경본부"],
    values: { purpose: "수질 측정", file_attachments: [{ key: "k/1", name: "현장 사진.pdf", size: 10 }, { key: "k/2", name: "약도.png", size: 5 }] },
    submitted: "2026-11-30T14:59:59.000Z", // 한국 11-30 23:59
    status: "in_progress",
    steps: [{ user: U.kim, name: "김하나", status: "pending", from: U.staff }],
  },
  {
    id: "dsdoc-c",
    form: "dsform-2",
    no: null,
    canceledNo: "지출-2026-0009",
    title: "취소된 지출",
    drafter: [U.kim, "김하나"],
    dept: ["ds-dept-other", "총무팀"],
    values: { total: "1,250,000", rate: "50퍼센트" },
    submitted: "2026-12-05T03:00:00.000Z",
    status: "canceled",
  },
  { id: "dsdoc-d", form: "dsform-2", no: "지출-2026-0010", title: "반려된 지출", drafter: [U.lee, "이두리"], dept: ["ds-dept-other", "총무팀"], submitted: "2026-12-06T03:00:00.000Z", status: "rejected" },
  { id: "dsdoc-draft", title: "남의 임시저장 울산", drafter: [U.kim, "김하나"], submitted: null, status: "draft", values: { purpose: "통합허가" } },
];

test("문서 상세 조회 — 로컬 DB", { skip }, async (t) => {
  await inKesi(() =>
    withDbWrite(async (txn) => {
      for (const sql of CLEAN) await txn.run(sql);
      const now = new Date().toISOString();
      for (const [id, name, parent] of [["ds-dept-env", "환경본부", null], ["ds-dept-air", "대기팀", "ds-dept-env"], ["ds-dept-other", "총무팀", null]]) {
        await txn.run("INSERT INTO departments (dept_id, dept_name, parent_dept_id, created_at, updated_at) VALUES ($1,$2,$3,$4,$4)", [id, name, parent, now]);
      }
      const people = [[U.manager, "관리자"], [U.reader, "대표"], [U.staff, "박사원"], [U.kim, "김하나"], [U.lee, "이두리"], [U.gone, "퇴사자"]];
      for (const [id, name] of people) {
        const status = id === U.gone ? "inactive" : "active";
        await txn.run("INSERT INTO employee_profiles (employee_id, name, dept_id, status, created_at, updated_at) VALUES ($1,$2,'ds-dept-env',$3,$4,$4)", [id, name, status, now]);
        await txn.run(
          "INSERT INTO users (user_id, email, password_hash, name, role, employee_id, created_at, updated_at) VALUES ($1,$2,'x',$3,'member',$1,$4,$4)",
          [id, `${id}@example.invalid`, name, now]
        );
      }
      const templates: Record<string, string[]> = {
        "dstpl-manager": ["approval.view", "approval.act", "approval.manage"],
        "dstpl-reader": ["approval.view", "approval.act", "approval.read_all"],
        "dstpl-staff": ["approval.view", "approval.act"],
      };
      for (const [tpl, keys] of Object.entries(templates)) {
        await txn.run("INSERT INTO permission_templates (template_id, template_name, created_at, updated_at) VALUES ($1,$1,$2,$2)", [tpl, now]);
        for (const key of keys) {
          await txn.run(
            "INSERT INTO permission_template_grants (grant_id, template_id, permission_key, scope_kind, created_at) VALUES ($1,$2,$3,'all',$4)",
            [`${tpl}:${key}`, tpl, key, now]
          );
        }
      }
      for (const [user, tpl] of [[U.manager, "dstpl-manager"], [U.reader, "dstpl-reader"], [U.staff, "dstpl-staff"], [U.kim, "dstpl-staff"]]) {
        await txn.run(
          "INSERT INTO user_permission_assignments (assignment_id, user_id, template_id, effective_from, assigned_at) VALUES ($1,$1,$2,'2020-01-01',$3)",
          [user, tpl, now]
        );
      }
      const fields = JSON.stringify([{ key: "purpose", label: "출장 목적", type: "richtext", row: 1 }, { key: "rows", label: "방문지", type: "table", row: 2 }]);
      await txn.run("INSERT INTO approval_forms (form_id, name, fields, created_at, updated_at) VALUES ('dsform-1','출장 시험 양식',$1::jsonb,$2,$2),('dsform-2','지출 시험 양식','[]'::jsonb,$2,$2)", [fields, now]);
      for (const d of DOCS) {
        await txn.run(
          `INSERT INTO approval_docs (doc_id, doc_no, canceled_doc_no, form_id, title, urgent, status, drafter_user_id, drafter_name, dept_id, dept_name, field_values, submitted_at, completed_at, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$15)`,
          [d.id, d.no ?? null, d.canceledNo ?? null, d.form ?? "dsform-1", d.title, d.urgent ?? 0, d.status, d.drafter?.[0], d.drafter?.[1], d.dept?.[0] ?? null, d.dept?.[1] ?? null, JSON.stringify(d.values ?? {}), d.submitted ?? null, d.completed ?? null, now]
        );
        for (const [i, s] of (d.steps ?? []).entries()) {
          await txn.run(
            "INSERT INTO approval_steps (step_id, doc_id, step_order, assignee_user_id, assignee_name, status, comment, delegated_from, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
            [`${d.id}-s${i}`, d.id, i + 1, s.user, s.name, s.status ?? "waiting", s.comment ?? null, s.from ?? null, now]
          );
        }
        for (const [user, kind] of d.watchers ?? []) {
          await txn.run("INSERT INTO approval_watchers (watcher_id, doc_id, user_id, kind, created_at) VALUES ($1,$2,$3,$4,$5)", [`${d.id}-${user}`, d.id, user, kind, now]);
        }
      }
    })
  );

  await t.test("권한 — 운영자·전 문서 열람자만 조회하고 일반 직원·비로그인은 막힌다", async () => {
    const manager = await search("period=all");
    assert.equal(manager.status, 200);
    assert.equal(manager.canManage, true);
    const reader = await search("period=all", U.reader);
    assert.equal(reader.status, 200);
    assert.equal(reader.canManage, false);
    assert.equal(reader.total, manager.total);
    assert.equal((await search("period=all", U.staff)).status, 403);
    assert.equal((await search("period=all", null as unknown as string)).status, 401);
    for (const [user, status] of [[U.staff, 403], [U.reader, 200], [U.manager, 200]] as const) {
      as(user);
      const res = await inKesi(() => exportRoute(new NextRequest("http://localhost/api/approval/search/export?period=all")));
      assert.equal(res.status, status);
    }
  });

  await t.test("임시저장은 어떤 조건으로도 나오지 않는다", async () => {
    assert.deepEqual(await found(""), ["dsdoc-a", "dsdoc-b", "dsdoc-c", "dsdoc-d"]);
    assert.deepEqual(await found(q({ q: "임시저장" })), []);
    assert.deepEqual(await found(q({ q: "dsdoc-draft" })), []);
    assert.deepEqual(await found("status=draft"), ["dsdoc-a", "dsdoc-b", "dsdoc-c", "dsdoc-d"]);
  });

  await t.test("회사가 다르면 문서가 보이지 않는다(RLS)", async () => {
    as(U.manager);
    const { searchDocs } = await import("../lib/approval/doc-search");
    const r = await runWithTenant("ecocnm", () => searchDocs({ ...EMPTY_DOC_SEARCH, period: "all" }, null));
    assert.equal(r.rows.some((x) => x.docId.startsWith("dsdoc-")), false);
  });

  await t.test("통합 검색어 — 모든 위치에서 찾는다", async () => {
    assert.deepEqual(await found(q({ q: "여수" })), ["dsdoc-b"]); // 제목
    assert.deepEqual(await found(q({ q: "2026-0010" })), ["dsdoc-d"]); // 문서번호
    assert.deepEqual(await found(q({ q: "지출-2026-0009" })), ["dsdoc-c"]); // 취소로 반납된 번호
    assert.deepEqual(await found(q({ q: "이두리" })), ["dsdoc-b", "dsdoc-d"]); // 기안자(결재자 이름은 상세 조건으로 찾는다)
    assert.deepEqual(await found(q({ q: "대기팀" })), ["dsdoc-a"]); // 부서
    assert.deepEqual(await found(q({ q: "지출시험양식" })), ["dsdoc-c", "dsdoc-d"]); // 양식명
    assert.deepEqual(await found(q({ q: "울산공장" })), ["dsdoc-a"]); // 표 안의 값
    assert.deepEqual(await found(q({ q: "일정조정" })), ["dsdoc-a"]); // 결재 의견
    assert.deepEqual(await found(q({ q: "현장사진.pdf" })), ["dsdoc-b"]); // 첨부 이름
    assert.deepEqual(await found(q({ q: "dsdoc-a0000000" })), []);
  });

  await t.test("통합 검색어 — AND·띄어쓰기·태그·숫자 쉼표", async () => {
    assert.deepEqual(await found(q({ q: "출장 측정" })), ["dsdoc-b"]);
    assert.deepEqual(await found(q({ q: "울산 여수" })), []);
    assert.deepEqual(await found(q({ q: "통합허가" })), ["dsdoc-a"]); // 문단이 나뉘어도
    assert.deepEqual(await found(q({ q: "통합 허가" })), ["dsdoc-a"]);
    assert.deepEqual(await found(q({ q: "조사 & 면담" })), ["dsdoc-a"]); // 엔티티
    assert.deepEqual(await found(q({ q: "1,250,000" })), ["dsdoc-a", "dsdoc-c"]);
    assert.deepEqual(await found(q({ q: "1250000" })), ["dsdoc-a", "dsdoc-c"]);
  });

  await t.test("내부 값(식별자·밑줄 칸)은 검색되지 않는다", async () => {
    for (const word of ["secretRowKey", "secretSiteKey", "내부값숨김", "k/1"]) assert.deepEqual(await found(q({ q: word })), [], word);
  });

  await t.test("LIKE 특수문자·따옴표는 글자 그대로 — 주입되지 않는다", async () => {
    assert.deepEqual(await found(q({ q: "50%" })), ["dsdoc-a"]);
    assert.deepEqual(await found(q({ q: "%_특약" })), ["dsdoc-a"]);
    assert.deepEqual(await found(q({ q: "울_산" })), []);
    assert.deepEqual(await found(q({ title: "%" })), []);
    assert.deepEqual(await found(q({ docNo: "_" })), []);
    for (const evil of ["' OR 1=1 --", "\\", "$1", "'; DELETE FROM approval_docs; --"]) {
      assert.deepEqual(await found(q({ q: evil })), [], evil);
      assert.deepEqual(await found(q({ drafter: evil })), [], evil);
      assert.deepEqual(await found(q({ form: evil, drafterId: evil })), [], evil);
    }
    assert.equal((await search("period=all")).total, 4);
  });

  await t.test("일치 위치 — 입력 칸 이름·의견 작성자·첨부를 알려 준다", async () => {
    const places = async (text: string) => (await search(`period=all&${q({ q: text })}`)).rows[0].matches.map((m) => `${m.place}|${m.text}`);
    assert.deepEqual(await places("통합허가"), ["출장 목적|통합 허가 현장 조사 & 면담"]);
    assert.deepEqual(await places("일정조정"), ["의견(이두리)|일정 조정 후 진행하세요"]);
    assert.deepEqual(await places("현장사진"), ["첨부|현장 사진.pdf"]);
    assert.deepEqual(await places("울산 공장"), ["제목|", "방문지|울산 공장"]);
  });

  await t.test("상세 조건 — 사람·부서·번호·제목·상태·양식·긴급·첨부", async () => {
    assert.deepEqual(await found(q({ drafter: "김" })), ["dsdoc-a", "dsdoc-c"]);
    assert.deepEqual(await found(q({ drafterId: U.lee })), ["dsdoc-b", "dsdoc-d"]);
    assert.deepEqual(await found(`drafterId=${U.lee}&${q({ drafter: "김하나" })}`), ["dsdoc-a", "dsdoc-b", "dsdoc-c", "dsdoc-d"]);
    assert.deepEqual(await found("deptId=ds-dept-env"), ["dsdoc-a", "dsdoc-b"]); // 하위 부서 포함
    assert.deepEqual(await found("deptId=ds-dept-air"), ["dsdoc-a"]);
    assert.deepEqual(await found(q({ dept: "총무" })), ["dsdoc-c", "dsdoc-d"]);
    assert.deepEqual(await found(q({ approverId: U.kim })), ["dsdoc-b"]);
    assert.deepEqual(await found(q({ approverId: U.staff })), ["dsdoc-b"]); // 대결의 원결재자
    assert.deepEqual(await found(q({ approver: "박사원" })), ["dsdoc-b"]);
    assert.deepEqual(await found(q({ approver: "이두리" })), ["dsdoc-a"]);
    assert.deepEqual(await found(q({ watcherId: U.staff })), ["dsdoc-a"]);
    assert.deepEqual(await found(q({ watcher: "박사" })), ["dsdoc-a"]);
    assert.deepEqual(await found(q({ docNo: "지출-2026" })), ["dsdoc-c", "dsdoc-d"]);
    assert.deepEqual(await found(q({ title: "출장신청" })), ["dsdoc-a", "dsdoc-b"]);
    assert.deepEqual(await found("status=approved&status=rejected"), ["dsdoc-a", "dsdoc-d"]);
    assert.deepEqual(await found("form=dsform-2"), ["dsdoc-c", "dsdoc-d"]);
    assert.deepEqual(await found("form=dsform-1&form=dsform-2&status=canceled"), ["dsdoc-c"]);
    assert.deepEqual(await found("urgent=1"), ["dsdoc-b"]);
    assert.deepEqual(await found("attached=1"), ["dsdoc-b"]);
    assert.deepEqual(await found(`${q({ q: "출장", drafter: "김하나" })}&status=approved&form=dsform-1`), ["dsdoc-a"]);
  });

  await t.test("기간 — 한국 날짜 경계, 완료일 기준", async () => {
    const ranged = async (qs: string) => (await search(`period=custom&${qs}`)).rows.map((r) => r.docId).sort();
    assert.deepEqual(await ranged("from=2026-12-01&to=2026-12-01"), ["dsdoc-a"]);
    assert.deepEqual(await ranged("to=2026-11-30"), ["dsdoc-b"]);
    assert.deepEqual(await ranged("from=2026-12-05"), ["dsdoc-c", "dsdoc-d"]);
    assert.deepEqual(await ranged("from=2026-12-02&to=2026-12-02&basis=completed"), ["dsdoc-a"]);
    assert.deepEqual(await found("basis=completed"), ["dsdoc-a"]);
  });

  await t.test("정렬 — 양방향, 빈 값은 늘 뒤", async () => {
    const order = async (qs: string) => (await search(`period=all&${qs}`)).rows.map((r) => r.docId.slice(-1)).join("");
    assert.equal(await order("sort=submitted&dir=desc"), "dcab");
    assert.equal(await order("sort=submitted&dir=asc"), "bacd");
    assert.equal(await order("sort=completed&dir=asc"), "adcb");
    assert.equal(await order("sort=completed&dir=desc"), "adcb");
    assert.equal(await order("sort=status&dir=asc"), "badc");
    assert.equal(await order("sort=docNo&dir=asc"), "cdab"); // 취소 문서는 원래 번호 자리
    for (const key of ["form", "title", "drafter", "dept"]) {
      const value = { form: "formName", title: "title", drafter: "drafterName", dept: "deptName" }[key] as "title";
      const asc = (await search(`period=all&sort=${key}&dir=asc`)).rows.map((r) => r[value]);
      const desc = (await search(`period=all&sort=${key}&dir=desc`)).rows.map((r) => r[value]);
      assert.deepEqual(asc, [...desc].reverse(), key);
    }
  });

  await t.test("쪽 나눔 — 건수는 전체, 겹치거나 빠지는 문서가 없다", async () => {
    const seen: string[] = [];
    for (const page of [1, 2, 3, 4]) {
      const r = await search(`period=all&sort=dept&dir=asc&size=1&page=${page}`);
      assert.equal(r.total, 4);
      assert.equal(r.rows.length, 1);
      seen.push(r.rows[0].docId);
    }
    assert.equal(new Set(seen).size, 4);
    const beyond = await search("period=all&size=2&page=9");
    assert.deepEqual([beyond.total, beyond.rows.length], [4, 0]);
    assert.equal((await search("period=all&size=99999")).status, 200);
  });

  await t.test("조건 태그 이름 — 주소의 id 를 이름으로 돌려준다", async () => {
    const r = await search(`period=all&form=dsform-2&drafterId=${U.lee}&deptId=ds-dept-air`);
    assert.deepEqual(r.labels, { forms: { "dsform-2": "지출 시험 양식" }, users: { [U.lee]: "이두리" }, depts: { "ds-dept-air": "대기팀" } });
  });

  await t.test("목록 다운로드 — 쪽과 상관없이 전체 결과를 화면 순서로, 접속기록을 남긴다", async () => {
    as(U.reader);
    const res = await inKesi(() => exportRoute(new NextRequest("http://localhost/api/approval/search/export?period=all&sort=submitted&dir=asc&page=3&size=1")));
    assert.equal(res.status, 200);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load((await res.arrayBuffer()) as never);
    const text = JSON.stringify(book.worksheets[0].getSheetValues());
    const at = ["여수 출장 신청", "울산 사업장 출장 신청", "취소된 지출", "반려된 지출"].map((s) => text.indexOf(s));
    assert.ok(at.every((n, i) => n > 0 && (i === 0 || n > at[i - 1])), String(at));
    assert.ok(text.includes("이두리(승인)"));
    const logs = await rowsOf("SELECT * FROM access_log WHERE actor_user_id = $1 AND target_kind = 'approval_doc_search'", [U.reader]);
    assert.ok(logs.length >= 1);
  });

  await t.test("열람자 추가 — 열람 전용·일반 직원은 API 에서도 막힌다", async () => {
    for (const user of [U.reader, U.staff]) assert.equal((await addViewers(user, ["dsdoc-a"], [U.staff])).status, 403);
    assert.equal((await rowsOf("SELECT 1 FROM approval_watchers WHERE doc_id LIKE 'dsdoc-%'")).length, 1);
  });

  await t.test("열람자 추가 — 이미 볼 수 있는 사람은 건너뛰고, 다시 해도 중복이 없다", async () => {
    // a: staff 는 이미 참조자, kim 은 기안자 / b: staff 는 원결재자, kim 은 결재자 → 새로 들어가는 것은 reader 뿐
    const first = await addViewers(U.manager, ["dsdoc-a", "dsdoc-b", "dsdoc-a"], [U.staff, U.kim, U.reader]);
    assert.deepEqual(first, { status: 200, body: { added: 2, docs: 2, skipped: 4 } });
    const again = await addViewers(U.manager, ["dsdoc-a", "dsdoc-b"], [U.reader]);
    assert.deepEqual(again.body, { added: 0, docs: 0, skipped: 2 });
    const rows = await rowsOf("SELECT doc_id, user_id, kind, fixed FROM approval_watchers WHERE doc_id LIKE 'dsdoc-%' AND user_id = $1 ORDER BY doc_id", [U.reader]);
    assert.deepEqual(rows.map((r) => [r.doc_id, r.kind, Number(r.fixed)]), [["dsdoc-a", "view", 0], ["dsdoc-b", "view", 0]]);
    const audit = await rowsOf("SELECT target_id FROM audit_log WHERE action = 'approval_viewers_add' AND actor_user_id = $1", [U.manager]);
    assert.ok(audit.length >= 2);
    assert.deepEqual(await found(q({ watcherId: U.reader })), ["dsdoc-a", "dsdoc-b"]);
  });

  await t.test("열람자 추가 — 임시저장·없는 문서·퇴사자가 섞이면 아무것도 넣지 않는다", async () => {
    const count = async () => (await rowsOf("SELECT 1 FROM approval_watchers WHERE doc_id LIKE 'dsdoc-%'")).length;
    const before = await count();
    assert.equal((await addViewers(U.manager, ["dsdoc-c", "dsdoc-draft"], [U.staff])).status, 409);
    assert.equal((await addViewers(U.manager, ["dsdoc-c", "dsdoc-none"], [U.staff])).status, 409);
    assert.equal((await addViewers(U.manager, ["dsdoc-c"], [U.staff, U.gone])).status, 400);
    assert.equal((await addViewers(U.manager, [], [U.staff])).status, 400);
    assert.equal((await addViewers(U.manager, ["dsdoc-c"], [])).status, 400);
    assert.equal(await count(), before);
  });

  await t.test("일괄 삭제가 쓰는 기존 삭제 API — 열람 전용·일반 직원은 남의 문서를 지울 수 없다", async () => {
    const del = async (user: string, docId: string) => {
      as(user);
      const res = await inKesi(() => deleteRoute(new NextRequest(`http://localhost/api/approval/docs/${docId}`, { method: "DELETE" }), { params: Promise.resolve({ docId }) }));
      return { status: res.status, body: await res.json() };
    };
    assert.equal((await del(U.reader, "dsdoc-d")).status, 403);
    assert.equal((await del(U.staff, "dsdoc-d")).status, 403);
    assert.equal((await found("")).length, 4);
    const ok = await del(U.manager, "dsdoc-d");
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.deepEqual(await found(""), ["dsdoc-a", "dsdoc-b", "dsdoc-c"]);
    const missing = await del(U.manager, "dsdoc-d");
    assert.ok(missing.status >= 400 && missing.body.error, "실패 사유가 온다");
    assert.equal((await rowsOf("SELECT 1 FROM audit_log WHERE action = 'approval_doc_delete' AND target_id = 'dsdoc-d'")).length >= 1, true);
  });

  await t.test("외부 요청이 없었다", () => assert.deepEqual(outbound, []));

  await inKesi(() =>
    withDbWrite(async (txn) => {
      for (const sql of CLEAN) await txn.run(sql);
    })
  );
});

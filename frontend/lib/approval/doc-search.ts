/**
 * 문서 상세 조회(/approval/search) 서버 검색 — 결재 운영자(approval.manage)·전 문서 열람자(approval.read_all) 전용.
 * 그 두 권한은 access.ts 규칙상 모든 상신 문서를 열 수 있으므로 문서별 열람 판정은 하지 않는다(호출부가 반드시 권한을 막는다).
 * 임시저장(draft)은 남의 것이 보이지 않게 늘 뺀다. 회사 구분은 RLS 가 한다(getDb 전용).
 *
 * 통합 검색어는 문서마다 검색 글(제목·번호·기안자·부서·양식·본문 값·의견·첨부 이름)을 즉석에서 펼쳐 비교한다.
 * 다른 조건으로 먼저 거른 문서에만 펼치므로 색인 표를 따로 두지 않는다.
 */
import crypto from "node:crypto";
import { getDb, rowsToObjects, withDbWrite } from "@/lib/db";
import { recordAuditLogInline } from "@/lib/auth/audit";
import { notifyWatchers } from "@/lib/approval/notify";
import { AGREEMENT_FORM_ID } from "@/lib/agreement/types";
import { LETTER_FORM_ID } from "@/lib/letter/types";
import {
  docIdInQuery,
  likeContains,
  matchSnippet,
  normalizeSearchText,
  resolveDocSearchPeriod,
  searchTerms,
  type DocSearchMatch,
  type DocSearchQuery,
  type DocSearchResponse,
  type DocSearchRow,
  type DocSearchSort,
  type DocViewerAddResult,
} from "@/lib/approval/doc-search-query";

/** SQL 조각을 만들며 값은 항상 자리표시자로만 넣는다. */
class Args {
  readonly values: unknown[] = [];
  add(v: unknown): string {
    this.values.push(v);
    return `$${this.values.length}`;
  }
}

// ── 검색 글 ──────────────────────────────────────────────────────────────

/** 태그·엔티티를 뗀 글(리치 편집기 본문은 HTML 로 저장된다). "농도 < 5" 같은 부등호는 남는다. 칸 구분 글자(chr(1))는 넘지 않는다. */
const PLAIN_SQL = (x: string) =>
  `replace(replace(replace(replace(regexp_replace(${x}, '</?[a-zA-Z][^>\\x01]*>', ' ', 'g'), '&nbsp;', ' '), '&lt;', '<'), '&gt;', '>'), '&amp;', '&')`;

/** 자모가 나뉜 글(맥에서 올린 파일 이름 등)을 합친다 — 대부분은 이미 합쳐져 있어 검사만 하고 지나간다. */
const NFC_SQL = (x: string) => `CASE WHEN ${x} IS NFC NORMALIZED THEN ${x} ELSE normalize(${x}, NFC) END`;

/** 띄어쓰기·대소문자·숫자 쉼표를 없앤다. 공백은 정규식보다 translate 가 3배 빠르다. */
const FOLD_SQL = (x: string) =>
  `lower(regexp_replace(translate(${x}, E' \\t\\n\\r\\u00A0\\u200B\\u3000', ''), '(\\d),(?=\\d{3})', '\\1', 'g'))`;

/** normalizeSearchText 와 같은 규칙. 태그 자리는 공백이라 여기서 함께 사라진다("통합</b>허가" = "통합허가"). */
const NORM_SQL = (x: string) => FOLD_SQL(NFC_SQL(x));

/** 본문 값 안에서 사람이 읽는 글이 아닌 칸(식별자·저장 위치·내부 구분값) — 검색·일치 표시에서 뺀다. */
const SKIP_KEY_RE = "(Id|Ids|Key|_id|_ids|_key)$|^(id|ids|key|url|size|kind|type|mode|send_mode|doc_stage|letter_kind|internal_cc_target)$";

/** 첨부가 저장되는 칸 — 일반·공문 file_attachments, 계약서 attachments, 견적 attachments_list(공문의 같은 이름 칸은 붙임 글이라 key 가 없다). */
const ATTACHMENT_FIELDS = ["file_attachments", "attachments", "attachments_list"];
const ATTACHMENT_COUNT_SQL = `(${ATTACHMENT_FIELDS.map(
  (f) => `jsonb_array_length(jsonb_path_query_array(d.field_values, '$.${f}[*].key'))`
).join(" + ")})`;

/**
 * 문서 1건(d·f)의 검색 글을 (kind, label, txt) 행으로 펼친다. label 은 본문이면 입력 칸 key, 의견이면 결재자 이름.
 * jsonpath 는 strict — lax 는 배열을 저절로 풀어 형 판정이 어긋난다.
 */
const DOC_TEXT_SQL = `
  SELECT 'title' AS kind, NULL::text AS label, d.title AS txt
  UNION ALL SELECT 'docNo', NULL, d.doc_no
  UNION ALL SELECT 'docNo', NULL, d.canceled_doc_no
  UNION ALL SELECT 'drafter', NULL, d.drafter_name
  UNION ALL SELECT 'dept', NULL, d.dept_name
  UNION ALL SELECT 'form', NULL, f.name
  UNION ALL SELECT 'comment', s.assignee_name, s.comment FROM approval_steps s WHERE s.doc_id = d.doc_id AND s.comment <> ''
  UNION ALL
  SELECT CASE WHEN e.key = ANY('{${ATTACHMENT_FIELDS.join(",")}}') THEN 'file' ELSE 'body' END, e.key, leaf.txt
    FROM jsonb_each(CASE WHEN jsonb_typeof(d.field_values) = 'object' THEN d.field_values ELSE '{}'::jsonb END) e
    CROSS JOIN LATERAL (
      SELECT e.value #>> '{}' AS txt WHERE jsonb_typeof(e.value) IN ('string', 'number')
      UNION ALL
      SELECT v #>> '{}' FROM jsonb_path_query(e.value, 'strict $.** ? (@.type() == "array")[*] ? (@.type() == "string" || @.type() == "number")', '{}', true) v
      UNION ALL
      SELECT kv->>'value' FROM jsonb_path_query(e.value, 'strict $.** ? (@.type() == "object").keyvalue()', '{}', true) kv
       WHERE jsonb_typeof(kv->'value') IN ('string', 'number') AND kv->>'key' !~ '${SKIP_KEY_RE}'
    ) leaf
   WHERE left(e.key, 1) <> '_' AND e.key !~ '${SKIP_KEY_RE}'`;

// ── 조건 ────────────────────────────────────────────────────────────────

/** 한국 날짜의 시작 시각(UTC ISO) — submitted_at·completed_at 은 toISOString() 글이라 글자 비교로 범위를 거른다. */
function kstDayStartUtc(date: string, addDays = 0): string {
  return new Date(Date.parse(`${date}T00:00:00+09:00`) + addDays * 86_400_000).toISOString();
}

const nameLike = (args: Args, column: string, name: string) =>
  `${NORM_SQL(`COALESCE(${column}, '')`)} LIKE ${args.add(likeContains(normalizeSearchText(name)))}`;

const anyOf = (parts: string[]) => (parts.length ? `(${parts.join(" OR ")})` : null);

function buildWhere(query: DocSearchQuery, args: Args): string {
  const where: (string | null)[] = ["d.status <> 'draft'"];

  const range = resolveDocSearchPeriod(query);
  const dateColumn = query.basis === "completed" ? "d.completed_at" : "d.submitted_at";
  if (range.from) where.push(`${dateColumn} >= ${args.add(kstDayStartUtc(range.from))}`);
  if (range.to) where.push(`${dateColumn} < ${args.add(kstDayStartUtc(range.to, 1))}`);
  // 완료일 기준은 기간이 '전체'여도 완료된 문서만
  if (query.basis === "completed") where.push("d.completed_at IS NOT NULL");

  if (query.formIds.length) where.push(`d.form_id = ANY(${args.add(query.formIds)}::text[])`);
  if (query.statuses.length) where.push(`d.status = ANY(${args.add(query.statuses)}::text[])`);
  if (query.urgent) where.push("d.urgent = 1");
  if (query.attached) where.push(`${ATTACHMENT_COUNT_SQL} > 0`);

  const drafter: string[] = [];
  if (query.drafterIds.length) drafter.push(`d.drafter_user_id = ANY(${args.add(query.drafterIds)}::text[])`);
  if (query.drafterName) drafter.push(nameLike(args, "d.drafter_name", query.drafterName));
  where.push(anyOf(drafter));

  const dept: string[] = [];
  if (query.deptIds.length) {
    // 부서를 고르면 하위 부서 문서도 함께 찾는다. 없어진 부서 id 도 그대로 비교한다.
    const ids = args.add(query.deptIds);
    dept.push(`d.dept_id = ANY(${ids}::text[])`);
    dept.push(`d.dept_id IN (
      WITH RECURSIVE sub AS (
        SELECT dept_id FROM departments WHERE dept_id = ANY(${ids}::text[])
        UNION SELECT c.dept_id FROM departments c JOIN sub ON c.parent_dept_id = sub.dept_id
      ) SELECT dept_id FROM sub)`);
  }
  if (query.deptName) dept.push(nameLike(args, "d.dept_name", query.deptName));
  where.push(anyOf(dept));

  // 결재자 — 대결로 넘어간 단계는 원결재자로도 찾는다.
  const approver: string[] = [];
  if (query.approverIds.length) {
    const ids = args.add(query.approverIds);
    approver.push(`s.assignee_user_id = ANY(${ids}::text[]) OR s.delegated_from = ANY(${ids}::text[])`);
  }
  if (query.approverName) {
    approver.push(nameLike(args, "s.assignee_name", query.approverName));
    approver.push(`EXISTS (SELECT 1 FROM users u JOIN employee_profiles ep ON ep.employee_id = u.employee_id
       WHERE u.user_id = s.delegated_from AND ${nameLike(args, "ep.name", query.approverName)})`);
  }
  if (approver.length) where.push(`EXISTS (SELECT 1 FROM approval_steps s WHERE s.doc_id = d.doc_id AND ${anyOf(approver)})`);

  const watcher: string[] = [];
  if (query.watcherIds.length) watcher.push(`w.user_id = ANY(${args.add(query.watcherIds)}::text[])`);
  if (query.watcherName) {
    watcher.push(`EXISTS (SELECT 1 FROM users u JOIN employee_profiles ep ON ep.employee_id = u.employee_id
       WHERE u.user_id = w.user_id AND ${nameLike(args, "ep.name", query.watcherName)})`);
  }
  if (watcher.length) where.push(`EXISTS (SELECT 1 FROM approval_watchers w WHERE w.doc_id = d.doc_id AND ${anyOf(watcher)})`);

  if (query.docNo) where.push(anyOf([nameLike(args, "d.doc_no", query.docNo), nameLike(args, "d.canceled_doc_no", query.docNo)]));
  if (query.title) where.push(nameLike(args, "d.title", query.title));

  return where.filter(Boolean).join(" AND ");
}

/** 통합 검색어 조건 — 단어마다 문서 글 어딘가에 있으면 된다(AND). 칸 사이에는 구분 글자를 넣어 이어 붙은 우연 일치를 막는다. */
function buildTextMatch(query: DocSearchQuery, args: Args): string {
  const terms = searchTerms(query.q);
  if (!terms.length) return "true";
  const hits = terms.map((t) => `h.txt LIKE ${args.add(likeContains(t))}`).join(" AND ");
  // 칸마다 하지 않고 문서 글을 한 번에 이어 붙여 정규화한다. OFFSET 0 = 단어 수만큼 다시 계산하지 않게 막는다.
  const byText = `(SELECT ${hits} FROM (
      SELECT COALESCE(${FOLD_SQL(PLAIN_SQL(NFC_SQL("r.raw")))}, '') AS txt
        FROM (SELECT string_agg(t.txt, chr(1)) AS raw FROM (${DOC_TEXT_SQL}) t WHERE t.txt <> '') r OFFSET 0) h)`;
  const docId = docIdInQuery(query.q);
  return docId ? `(d.doc_id = ${args.add(docId)} OR ${byText})` : byText;
}

const SORT_SQL: Record<DocSearchSort, string> = {
  docNo: "doc_no_shown",
  submitted: "submitted_at",
  form: "form_name",
  title: "title",
  drafter: "drafter_name",
  dept: "dept_name",
  status: "array_position(ARRAY['in_progress', 'approved', 'rejected', 'canceled'], status)",
  completed: "completed_at",
};

// ── 조회 ────────────────────────────────────────────────────────────────

/**
 * 조건에 맞는 문서와 정확한 전체 건수. limit = null 이면 전부(엑셀).
 * 건수와 목록을 한 문장으로 읽어 둘이 어긋나지 않는다.
 */
export async function searchDocs(
  query: DocSearchQuery,
  page: { limit: number; offset: number } | null
): Promise<{ total: number; rows: DocSearchRow[] }> {
  const args = new Args();
  const where = buildWhere(query, args);
  const text = buildTextMatch(query, args);
  const order = `${SORT_SQL[query.sort]} ${query.dir === "asc" ? "ASC" : "DESC"} NULLS LAST, submitted_at DESC NULLS LAST, doc_id`;
  const limit = page ? `LIMIT ${args.add(page.limit)} OFFSET ${args.add(page.offset)}` : "";
  const db = await getDb();
  // base 를 먼저 확정(MATERIALIZED)해 비싼 본문 비교를 다른 조건에 맞는 문서에만 한다.
  const raw = rowsToObjects(
    await db.exec(
      `WITH base AS MATERIALIZED (
         SELECT d.doc_id FROM approval_docs d WHERE ${where}
       ), hit AS MATERIALIZED (
         SELECT d.doc_id, d.doc_no, d.canceled_doc_no, COALESCE(d.doc_no, d.canceled_doc_no) AS doc_no_shown, f.name AS form_name,
                d.title, d.urgent, d.status, d.drafter_name, d.dept_name, d.submitted_at, d.completed_at
           FROM base b
           JOIN approval_docs d ON d.doc_id = b.doc_id
           JOIN approval_forms f ON f.form_id = d.form_id
          WHERE ${text}
       ), page AS (
         SELECT hit.*, row_number() OVER (ORDER BY ${order}) AS rn FROM hit ORDER BY rn ${limit}
       )
       SELECT c.total, p.*, ${ATTACHMENT_COUNT_SQL} AS attachment_count
         FROM (SELECT count(*)::int AS total FROM hit) c
         LEFT JOIN page p ON true
         LEFT JOIN approval_docs d ON d.doc_id = p.doc_id
        ORDER BY p.rn`,
      args.values
    )
  );
  const str = (v: unknown) => (v == null ? null : String(v));
  const rows = raw
    .filter((r) => r.doc_id != null)
    .map((r) => ({
      docId: String(r.doc_id),
      docNo: str(r.doc_no),
      canceledDocNo: str(r.canceled_doc_no),
      formName: String(r.form_name ?? ""),
      title: String(r.title ?? ""),
      urgent: Number(r.urgent ?? 0) === 1,
      attachmentCount: Number(r.attachment_count ?? 0),
      status: String(r.status ?? ""),
      drafterName: str(r.drafter_name),
      deptName: str(r.dept_name),
      submittedAt: str(r.submitted_at),
      completedAt: str(r.completed_at),
      matches: [] as DocSearchMatch[],
    }));
  return { total: Number(raw[0]?.total ?? 0), rows };
}

const PLACE_LABEL: Record<string, string> = {
  title: "제목",
  docNo: "문서번호",
  drafter: "기안자",
  dept: "부서",
  form: "양식",
  comment: "의견",
  file: "첨부",
};
/** 목록 행에 이미 보이는 칸 — 내용을 되풀이하지 않고 위치 이름만 알린다. */
const SHOWN_PLACES = ["title", "docNo", "form", "drafter", "dept"];
const PLACE_ORDER = [...SHOWN_PLACES, "body", "comment", "file"];
const MATCHES_PER_DOC = 3;

/** 화면에 보이는 문서들의 일치 위치 — 단어마다 한 곳씩, 문서당 최대 3곳. */
export async function findMatches(q: string, docIds: string[]): Promise<Map<string, DocSearchMatch[]>> {
  const out = new Map<string, DocSearchMatch[]>();
  const terms = searchTerms(q);
  if (!terms.length || !docIds.length) return out;
  const db = await getDb();
  const rows = rowsToObjects(
    await db.exec(
      `SELECT d.doc_id, t.kind, t.label, ${PLAIN_SQL("t.txt")} AS txt, fl.label AS field_label
         FROM approval_docs d
         JOIN approval_forms f ON f.form_id = d.form_id
         LEFT JOIN approval_form_versions v ON v.form_id = d.form_id AND v.version = d.form_version
         CROSS JOIN LATERAL (${DOC_TEXT_SQL}) t
         LEFT JOIN LATERAL (
           SELECT x->>'label' AS label FROM jsonb_array_elements(
             CASE WHEN jsonb_typeof(COALESCE(v.fields, f.fields)) = 'array' THEN COALESCE(v.fields, f.fields) ELSE '[]'::jsonb END) x
            WHERE t.kind = 'body' AND x->>'key' = t.label LIMIT 1
         ) fl ON true
        WHERE d.doc_id = ANY($1::text[]) AND t.txt <> ''
          AND EXISTS (SELECT 1 FROM unnest($2::text[]) p WHERE ${NORM_SQL(PLAIN_SQL("t.txt"))} LIKE p)`,
      [docIds, terms.map(likeContains)]
    )
  );
  const byDoc = new Map<string, Record<string, unknown>[]>();
  for (const r of rows) {
    const id = String(r.doc_id);
    byDoc.set(id, [...(byDoc.get(id) ?? []), r]);
  }
  for (const [docId, list] of byDoc) {
    list.sort((a, b) => PLACE_ORDER.indexOf(String(a.kind)) - PLACE_ORDER.indexOf(String(b.kind)));
    const found: DocSearchMatch[] = [];
    for (const term of terms) {
      const r = list.find((x) => normalizeSearchText(String(x.txt)).includes(term));
      if (!r) continue;
      const kind = String(r.kind);
      const place =
        kind === "body"
          ? String(r.field_label ?? "") || "본문"
          : kind === "comment" && r.label
            ? `의견(${String(r.label)})`
            : PLACE_LABEL[kind] ?? "본문";
      const text = SHOWN_PLACES.includes(kind) ? "" : matchSnippet(String(r.txt), term) ?? "";
      if (!found.some((m) => m.place === place && m.text === text)) found.push({ place, text });
    }
    out.set(docId, found.slice(0, MATCHES_PER_DOC));
  }
  return out;
}

/** 조건 태그용 이름 — 주소에는 id 만 있으므로 새로고침해도 이름을 보이게 조회해 준다. */
export async function searchLabels(query: DocSearchQuery): Promise<DocSearchResponse["labels"]> {
  const userIds = [...new Set([...query.drafterIds, ...query.approverIds, ...query.watcherIds])];
  const labels: DocSearchResponse["labels"] = { forms: {}, users: {}, depts: {} };
  const db = await getDb();
  const load = async (target: Record<string, string>, ids: string[], sql: string) => {
    if (!ids.length) return;
    for (const r of rowsToObjects(await db.exec(sql, [ids]))) target[String(r.id)] = String(r.name ?? r.id);
  };
  await Promise.all([
    load(labels.forms, query.formIds, `SELECT form_id AS id, name FROM approval_forms WHERE form_id = ANY($1::text[])`),
    load(
      labels.users,
      userIds,
      `SELECT u.user_id AS id, ep.name FROM users u JOIN employee_profiles ep ON ep.employee_id = u.employee_id WHERE u.user_id = ANY($1::text[])`
    ),
    load(labels.depts, query.deptIds, `SELECT dept_id AS id, dept_name AS name FROM departments WHERE dept_id = ANY($1::text[])`),
  ]);
  return labels;
}

/** 엑셀용 결재선 요약 — "홍길동(승인) → 김철수(대기)". */
export async function lineTexts(docIds: string[]): Promise<Map<string, string>> {
  if (!docIds.length) return new Map();
  const db = await getDb();
  const rows = rowsToObjects(
    await db.exec(
      `SELECT doc_id, string_agg(
                COALESCE(assignee_name, '-') || '(' ||
                CASE status WHEN 'approved' THEN '승인' WHEN 'rejected' THEN '반려' WHEN 'pending' THEN '대기'
                            WHEN 'skipped' THEN '생략' ELSE '예정' END || ')',
                ' → ' ORDER BY step_order, created_at, step_id) AS line
         FROM approval_steps WHERE doc_id = ANY($1::text[]) GROUP BY doc_id`,
      [docIds]
    )
  );
  return new Map(rows.map((r) => [String(r.doc_id), String(r.line ?? "")]));
}

// ── 열람자 일괄 추가 ──────────────────────────────────────────────────────

const VIEWER_DOC_MAX = 100;
const VIEWER_USER_MAX = 50;

function userError(message: string, status = 400): Error {
  return Object.assign(new Error(message), { status });
}

/** 공문·계약서는 직접 지정한(fixed=0) 참조·열람자를 발송 메일의 참조(Cc)에 넣는다 — 운영자가 나중에 넣은 열람자는 대외 메일에 실리지 않게 fixed=1 로 둔다. */
const MAIL_CC_FORM_IDS = [LETTER_FORM_ID, AGREEMENT_FORM_ID];

/**
 * 선택 문서에 열람자를 넣는다(approval.manage 전용 — 호출부가 막는다).
 * 이미 참조·열람자인 사람, 기안자, 결재선에 있는 사람은 건너뛴다(이미 볼 수 있다). 감사 로그는 문서마다 남긴다.
 * 알림은 기존 참조·열람 안내 규칙 그대로 — 결재가 진행 중인 문서만, 새로 넣은 사람에게 앱 푸시 1회.
 */
export async function addDocViewers(actorUserId: string, docIdsInput: string[], userIdsInput: string[]): Promise<DocViewerAddResult> {
  const docIds = [...new Set(docIdsInput.filter(Boolean))];
  const userIds = [...new Set(userIdsInput.filter(Boolean))];
  if (!docIds.length) throw userError("문서를 선택하세요.");
  if (!userIds.length) throw userError("열람자를 선택하세요.");
  if (docIds.length > VIEWER_DOC_MAX) throw userError(`한 번에 ${VIEWER_DOC_MAX}건까지 추가할 수 있습니다.`);
  if (userIds.length > VIEWER_USER_MAX) throw userError(`한 번에 ${VIEWER_USER_MAX}명까지 추가할 수 있습니다.`);

  const addedByDoc = new Map<string, string[]>();
  let skipped = 0;
  await withDbWrite(async (txn) => {
    const active = new Map(
      rowsToObjects(
        await txn.exec(
          `SELECT u.user_id, ep.name FROM users u JOIN employee_profiles ep ON ep.employee_id = u.employee_id AND ep.status = 'active'
            WHERE u.user_id = ANY($1::text[]) AND COALESCE(u.status, 'active') = 'active'`,
          [userIds]
        )
      ).map((r) => [String(r.user_id), String(r.name ?? "")])
    );
    if (active.size !== userIds.length) throw userError("계정이 없거나 퇴사한 직원이 섞여 있습니다. 열람자를 다시 선택하세요.");
    // 같은 문서에 동시에 추가해도 중복 행이 생기지 않게 문서 행을 잠근다(id 순 — 교착 방지).
    const docs = rowsToObjects(
      await txn.exec(
        `SELECT doc_id, form_id, drafter_user_id FROM approval_docs
          WHERE doc_id = ANY($1::text[]) AND status <> 'draft' ORDER BY doc_id FOR UPDATE`,
        [docIds]
      )
    );
    if (docs.length !== docIds.length) throw userError("선택한 문서 중 삭제되었거나 회수된 문서가 있습니다. 다시 검색해 선택하세요.", 409);
    const involved = new Set<string>();
    for (const r of rowsToObjects(
      await txn.exec(
        `SELECT doc_id, user_id FROM approval_watchers WHERE doc_id = ANY($1::text[])
         UNION SELECT doc_id, assignee_user_id FROM approval_steps WHERE doc_id = ANY($1::text[])
         UNION SELECT doc_id, delegated_from FROM approval_steps WHERE doc_id = ANY($1::text[]) AND delegated_from IS NOT NULL`,
        [docIds]
      )
    )) {
      involved.add(`${r.doc_id}:${r.user_id}`);
    }
    const now = new Date().toISOString();
    for (const d of docs) {
      const docId = String(d.doc_id);
      const fresh = userIds.filter((u) => u !== d.drafter_user_id && !involved.has(`${docId}:${u}`));
      skipped += userIds.length - fresh.length;
      if (!fresh.length) continue;
      for (const userId of fresh) {
        await txn.run(
          `INSERT INTO approval_watchers (watcher_id, doc_id, user_id, kind, created_at, fixed) VALUES ($1, $2, $3, 'view', $4, $5)`,
          ["awch-" + crypto.randomUUID().replace(/-/g, "").slice(0, 14), docId, userId, now, MAIL_CC_FORM_IDS.includes(String(d.form_id)) ? 1 : 0]
        );
      }
      addedByDoc.set(docId, fresh);
      await recordAuditLogInline(txn, {
        actorUserId,
        action: "approval_viewers_add",
        targetTable: "approval_docs",
        targetId: docId,
        after: { viewers: fresh.map((userId) => ({ userId, name: active.get(userId) })) },
      });
    }
  });
  // 커밋 뒤 안내 — 실패해도 추가 결과는 유지(notifyWatchers 가 안에서 잡는다)
  void (async () => {
    for (const [docId, ids] of addedByDoc) await notifyWatchers(docId, ids);
  })();
  return { added: [...addedByDoc.values()].reduce((n, ids) => n + ids.length, 0), docs: addedByDoc.size, skipped };
}

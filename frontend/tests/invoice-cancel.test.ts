// 계산서 발행 취소 — 모의 바로빌로 검증한다(실제 바로빌에는 아무것도 보내지 않는다).
// DB 시험은 일회용 로컬 DB(스테이징 스키마 사본)를 INVOICE_CANCEL_TEST_DB 로 줄 때만 돈다. 127.0.0.1 이 아니면 거부한다.

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { Client } from "pg";
import { runWithTenant } from "../lib/tenant/context";
import { cancelIssuedTaxInvoice, issueModifyTaxInvoice, type TaxInvoiceInput } from "../lib/barobill/tax-invoice";
import { coveredStages, decideCancelMode, isAppOnlyCanceled, liveOriginals, type InvoiceForCancel, type StageForCancel } from "../lib/barobill/invoice-cancel-rules";
import { buildCancelPlan, cancelStageInvoice } from "../lib/barobill/invoice-cancel";
import { refreshInvoiceStates } from "../lib/barobill/invoicing";

// ── 모의 바로빌 ──
interface Doc { state: number; nts: number }
const docs = new Map<string, Doc>();
let calls: string[] = [];
/** 메서드별 장애 — lost: 처리는 되고 응답만 끊김 / down: 처리도 안 됨 / 음수: 그 코드로 거부. */
let faults: Record<string, "lost" | "down" | number> = {};

globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
  assert.match(String(url), /^https:\/\/testws\.baroservice\.com\//, "모의 대상이 아닌 주소로 요청했습니다.");
  const xml = String(init?.body);
  const tag = (name: string) => xml.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1] ?? "";
  const method = xml.match(/<soap:Body>\s*<(\w+)/)![1];
  const reply = (inner: string) => new Response(`<r><${method}Result>${inner}</${method}Result></r>`);
  if (method === "GetErrString") return reply("모의 오류");
  calls.push(method);
  const fault = faults[method];
  if (fault === "down") throw new Error("연결 끊김");
  if (typeof fault === "number") return reply(String(fault));
  const key = tag("MgtKey") || tag("MgtNum");
  const doc = docs.get(key);
  let result = "1";
  if (method === "GetTaxInvoiceState") {
    result = doc
      ? `<MgtKey>${key}</MgtKey><BarobillState>${doc.state}</BarobillState><NTSSendState>${doc.nts}</NTSSendState><NTSSendKey>KEY-${key}</NTSSendKey>`
      : "<BarobillState>-21002</BarobillState>";
  } else if (method === "ProcTaxInvoice") {
    assert.equal(tag("ProcType"), "ISSUE_CANCEL");
    if (doc?.state === 3014 && doc.nts === 1) doc.state = 5031;
    else result = "-21007";
  } else if (method === "RegistModifyTaxInvoice") {
    if (doc) result = "-11024";
    else docs.set(key, { state: 1000, nts: 1 });
  } else if (method === "IssueTaxInvoice") {
    if (doc?.state === 1000) doc.state = 3014;
    else result = "-21007";
  } else if (method === "DeleteTaxInvoice") docs.delete(key);
  else throw new Error(`모의하지 않은 메서드: ${method}`);
  if (fault === "lost") throw new Error("응답 끊김");
  return reply(result);
}) as typeof fetch;

const count = (method: string) => calls.filter((c) => c === method).length;
const kesi = <T,>(fn: () => Promise<T>) => runWithTenant("kesi", fn);

beforeEach(() => {
  docs.clear();
  calls = [];
  faults = {};
});

// ── 판정 규칙 ──
test("바로빌 상태별 처리 방법", () => {
  const mode = (barobillState: number, ntsSendState: number) => decideCancelMode({ barobillState, ntsSendState });
  assert.equal(mode(3014, 1), "send_cancel");
  assert.equal(mode(3014, 2), "sending");
  assert.equal(mode(3014, 3), "sending");
  assert.equal(mode(3014, 4), "sent");
  assert.equal(mode(3014, 5), "unsupported");
  assert.equal(mode(1000, 1), "unsupported");
  assert.equal(mode(5031, 1), "already_canceled");
  assert.equal(decideCancelMode(null), "not_found");
  assert.equal(decideCancelMode(undefined), "unknown");
});

const inv = (over: Partial<InvoiceForCancel>): InvoiceForCancel => ({
  invoiceId: "i1", milestoneId: "m1", writeDate: "2026-12-31", amountTotal: 1000, modifyCode: null, originalInvoiceId: null, canceledAt: null, ...over,
});
const stage = (over: Partial<StageForCancel>): StageForCancel => ({
  milestoneId: "m1", stageLabel: "잔금", amount: 1000, invoiceIssued: true, invoiceIssuedAt: "2026-12-31", invoiceAmount: 1000, ...over,
});

test("전액 상쇄된 원본만 살아 있는 계산서에서 빠진다", () => {
  const ids = (list: InvoiceForCancel[]) => liveOriginals(list).map((i) => i.invoiceId);
  assert.deepEqual(ids([inv({}), inv({ invoiceId: "x", modifyCode: "6", originalInvoiceId: "i1", amountTotal: -1000 })]), []);
  assert.deepEqual(ids([inv({}), inv({ invoiceId: "x", modifyCode: "2", originalInvoiceId: "i1", amountTotal: -300 })]), ["i1"]);
  assert.deepEqual(ids([inv({}), inv({ invoiceId: "x", modifyCode: "6", originalInvoiceId: "i1", amountTotal: -1000, canceledAt: "t" })]), ["i1"]);
  assert.deepEqual(ids([inv({ canceledAt: "t" })]), []);
});

test("묶음 발행은 합계가 정확히 맞을 때만 여러 단계로 본다", () => {
  const m2 = stage({ milestoneId: "m2", stageLabel: "중도금", amount: 500, invoiceAmount: 500 });
  const ids = (total: number, stages: StageForCancel[], originals = [inv({ amountTotal: total })]) =>
    coveredStages(inv({ amountTotal: total }), stages, originals).map((s) => s.milestoneId);
  assert.deepEqual(ids(1500, [stage({}), m2]), ["m1", "m2"]);
  assert.deepEqual(ids(1600, [stage({}), m2]), ["m1"]);
  assert.deepEqual(ids(1000, [stage({}), m2]), ["m1"]);
  assert.deepEqual(ids(1500, [stage({}), { ...m2, invoiceIssuedAt: "2026-12-30" }]), ["m1"]);
  assert.deepEqual(ids(1500, [stage({}), m2], [inv({ amountTotal: 1500 }), inv({ invoiceId: "i2", milestoneId: "m2" })]), ["m1"]);
});

test("앱에서만 취소된 계산서 판별", () => {
  assert.equal(isAppOnlyCanceled({ canceledAt: "t", barobillState: 3014, ntsSendState: 1 }), true);
  assert.equal(isAppOnlyCanceled({ canceledAt: "t", barobillState: 5031, ntsSendState: 1 }), false);
  assert.equal(isAppOnlyCanceled({ canceledAt: "t", barobillState: 3014, ntsSendState: 4 }), false);
  assert.equal(isAppOnlyCanceled({ canceledAt: null, barobillState: 3014, ntsSendState: 1 }), false);
});

// ── 바로빌 호출 ──
test("발행 취소 — 응답이 끊겨도 상태로 확인하고, 확인 못 하면 실패로 둔다", async () => {
  docs.set("K", { state: 3014, nts: 1 });
  faults = { ProcTaxInvoice: "lost" };
  assert.equal((await kesi(() => cancelIssuedTaxInvoice("K", "취소"))).barobillState, 5031);

  docs.set("K", { state: 3014, nts: 1 });
  faults = { ProcTaxInvoice: "down" };
  await assert.rejects(kesi(() => cancelIssuedTaxInvoice("K", "취소")), /연결 끊김/);

  docs.set("K", { state: 3014, nts: 1 });
  faults = { ProcTaxInvoice: "lost", GetTaxInvoiceState: "down" };
  await assert.rejects(kesi(() => cancelIssuedTaxInvoice("K", "취소")), /결과를 확인하지 못했습니다/);

  docs.set("K", { state: 3014, nts: 4 });
  faults = {};
  await assert.rejects(kesi(() => cancelIssuedTaxInvoice("K", "취소")), /-21007/);
});

const modifyInput = {
  issueDirection: 1, taxInvoiceType: 1, taxType: 1, taxCalcType: 1, purposeType: 2, modifyCode: "6", writeDate: "20261231",
  amountTotal: "-1000", taxTotal: "-100", totalAmount: "-1100",
  invoicer: { mgtNum: "M1", corpNum: "0000000000", corpName: "우리", ceoName: "", addr: "", bizType: "", bizClass: "", contactId: "", contactName: "", tel: "", hp: "", email: "" },
  invoicee: { corpNum: "1111111111", corpName: "거래처", ceoName: "", addr: "", bizType: "", bizClass: "", contactName: "", tel: "", hp: "", email: "" },
  items: [],
} as unknown as TaxInvoiceInput;

test("수정세금계산서 — 임시저장에서 멈추지 않고 발급까지, 다시 눌러도 한 장", async () => {
  assert.equal((await kesi(() => issueModifyTaxInvoice(modifyInput, "ORIG"))).barobillState, 3014);
  assert.equal(count("IssueTaxInvoice"), 1);
  await kesi(() => issueModifyTaxInvoice(modifyInput, "ORIG"));
  assert.equal(count("RegistModifyTaxInvoice"), 1);
  assert.equal(count("IssueTaxInvoice"), 1);
});

test("수정세금계산서 — 응답이 끊긴 저장·발급은 이어서 처리하고, 거부되면 저장본을 치운다", async () => {
  faults = { RegistModifyTaxInvoice: "lost", IssueTaxInvoice: "lost" };
  assert.equal((await kesi(() => issueModifyTaxInvoice(modifyInput, "ORIG"))).barobillState, 3014);
  docs.clear();
  faults = { IssueTaxInvoice: -26004 };
  await assert.rejects(kesi(() => issueModifyTaxInvoice(modifyInput, "ORIG")), /-26004/);
  assert.equal(docs.size, 0);
});

// ── 앱 기록 ──
const dbUrl = process.env.INVOICE_CANCEL_TEST_DB;
if (dbUrl) {
  assert.equal(new URL(dbUrl).hostname, "127.0.0.1", "일회용 로컬 DB 에서만 돌립니다.");
  process.env.DATABASE_URL = dbUrl;
  process.env.PGSSL = "disable";
}
const actor = { userId: "u1", canSend: true };

async function withSeed(fn: (sql: (text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>) => Promise<void>) {
  const client = new Client({ connectionString: dbUrl });
  await client.connect();
  const sql = async (text: string, params?: unknown[]) => (await client.query(text, params)).rows as Record<string, unknown>[];
  try {
    await sql(`SELECT set_config('app.tenant_id','kesi',false), set_config('app.group_id','kesi-group',false), set_config('session_replication_role','replica',false)`);
    for (const t of ["contract_invoices", "contract_documents", "tax_invoices", "contract_payment_milestones", "contracts", "audit_log"]) await sql(`DELETE FROM ${t}`);
    await sql(`INSERT INTO contracts (contract_id, contract_title, counterparty_facility_id, created_at, updated_at) VALUES ('c1','시험 계약','f1','t','t')`);
    for (const [id, amount] of [["m1", 1000], ["m2", 500]] as const) {
      await sql(
        `INSERT INTO contract_payment_milestones (milestone_id, contract_id, stage_key, stage_label, stage_order, amount, invoice_issued, invoice_issued_at, invoice_amount, collected_amount, created_at, updated_at)
         VALUES ($1,'c1',$1,$1,1,$2,1,'2026-12-31',$2,0,'t','t')`, [id, amount]);
      await sql(
        `INSERT INTO contract_documents (document_id, contract_id, milestone_id, document_type, display_name, storage_key, created_at, updated_at) VALUES ($1,'c1',$2,'tax_invoice','계산서','','t','t')`,
        [`d-${id}`, id]);
    }
    await sql(`SELECT set_config('session_replication_role','origin',false)`);
    await fn(sql);
  } finally {
    await client.end();
  }
}
const addInvoice = (sql: (t: string, p?: unknown[]) => Promise<unknown>, id: string, amount: number, over: { canceledAt?: string; milestone?: string } = {}) =>
  sql(
    `INSERT INTO tax_invoices (invoice_id, mgt_key, contract_id, milestone_id, write_date, amount_total, tax_total, total_amount, barobill_state, nts_send_state, canceled_at)
     VALUES ($1,$1,'c1',$4,'2026-12-31',$2,$2::numeric/10,$2::numeric*1.1,3014,1,$3)`, [id, amount, over.canceledAt ?? null, over.milestone ?? "m1"]);
const issued = async (sql: (t: string, p?: unknown[]) => Promise<Record<string, unknown>[]>) =>
  Object.fromEntries((await sql(`SELECT milestone_id, invoice_issued FROM contract_payment_milestones ORDER BY 1`)).map((r) => [r.milestone_id, r.invoice_issued]));
const canceledAt = async (sql: (t: string, p?: unknown[]) => Promise<Record<string, unknown>[]>, id: string) =>
  (await sql(`SELECT canceled_at FROM tax_invoices WHERE invoice_id=$1`, [id]))[0].canceled_at;

test("전송 전 — 바로빌 취소 성공 뒤 단계·PDF·원장·감사를 정리", { skip: !dbUrl }, () => withSeed(async (sql) => {
  await addInvoice(sql, "T1", 1000);
  docs.set("T1", { state: 3014, nts: 1 });
  const plan = await kesi(() => buildCancelPlan("c1", "m1"));
  assert.equal(plan.invoices[0].mode, "send_cancel");
  assert.equal(count("ProcTaxInvoice"), 0, "창을 여는 것만으로는 보내지 않는다");
  const result = await kesi(() => cancelStageInvoice("c1", "m1", { action: "cancel", invoiceId: "T1" }, actor));
  assert.deepEqual([result.sentToBarobill, result.resetStages], [true, 1]);
  assert.deepEqual(await issued(sql), { m1: 0, m2: 1 });
  assert.ok(await canceledAt(sql, "T1"));
  assert.equal((await sql(`SELECT 1 FROM contract_documents WHERE milestone_id='m1'`)).length, 0);
  assert.equal((await sql(`SELECT 1 FROM audit_log WHERE action='tax_invoice_cancel'`)).length, 1);
  await assert.rejects(kesi(() => cancelStageInvoice("c1", "m1", { action: "cancel", invoiceId: "T1" }, actor)), /찾을 수 없습니다/);
  assert.equal(count("ProcTaxInvoice"), 1);
}));

test("거부·조회 실패·전송 완료·권한 없음 — 앱 기록을 바꾸지 않는다", { skip: !dbUrl }, () => withSeed(async (sql) => {
  await addInvoice(sql, "T1", 1000);
  const attempt = (who = actor) => kesi(() => cancelStageInvoice("c1", "m1", { action: "cancel", invoiceId: "T1" }, who));
  docs.set("T1", { state: 3014, nts: 1 });
  await assert.rejects(attempt({ ...actor, canSend: false }), /권한/);
  faults = { ProcTaxInvoice: -10000 };
  await assert.rejects(attempt(), /-10000/);
  faults = { GetTaxInvoiceState: "down" };
  await assert.rejects(attempt(), /읽지 못했습니다/);
  faults = {};
  docs.set("T1", { state: 3014, nts: 4 });
  await assert.rejects(attempt(), /국세청에 전송된/);
  await assert.rejects(kesi(() => cancelStageInvoice("c1", "m1", { action: "app_only" }, actor)), /바로빌로 발행한/);
  assert.deepEqual(await issued(sql), { m1: 1, m2: 1 });
  assert.equal(await canceledAt(sql, "T1"), null);
}));

test("동시에 두 번 눌러도 취소는 한 번만 기록", { skip: !dbUrl }, () => withSeed(async (sql) => {
  await addInvoice(sql, "T1", 1000);
  docs.set("T1", { state: 3014, nts: 1 });
  const attempt = () => kesi(() => cancelStageInvoice("c1", "m1", { action: "cancel", invoiceId: "T1" }, actor));
  const results = await Promise.allSettled([attempt(), attempt()]);
  const reset = results.map((r) => (r.status === "fulfilled" ? r.value.resetStages : 0));
  assert.equal(reset[0] + reset[1], 1);
  assert.equal((await sql(`SELECT 1 FROM audit_log WHERE action='tax_invoice_cancel'`)).length, 1);
}));

test("묶음 발행은 함께 되돌리고, 다른 단계에서 열어도 찾는다", { skip: !dbUrl }, () => withSeed(async (sql) => {
  await addInvoice(sql, "T1", 1500);
  docs.set("T1", { state: 3014, nts: 1 });
  assert.deepEqual((await kesi(() => buildCancelPlan("c1", "m2"))).invoices[0].stageLabels, ["m1", "m2"]);
  await kesi(() => cancelStageInvoice("c1", "m2", { action: "cancel", invoiceId: "T1" }, actor));
  assert.deepEqual(await issued(sql), { m1: 0, m2: 0 });
}));

test("같은 단계에 다른 계산서가 살아 있으면 단계를 비우지 않는다", { skip: !dbUrl }, () => withSeed(async (sql) => {
  await addInvoice(sql, "T1", 1000);
  await addInvoice(sql, "T2", 1000);
  docs.set("T1", { state: 3014, nts: 1 });
  docs.set("T2", { state: 3014, nts: 1 });
  await kesi(() => cancelStageInvoice("c1", "m1", { action: "cancel", invoiceId: "T1" }, actor));
  assert.deepEqual(await issued(sql), { m1: 1, m2: 1 });
}));

test("앱에서만 취소됐던 계산서 — 바로빌에만 취소를 보내고 다시 발행된 단계는 그대로", { skip: !dbUrl }, () => withSeed(async (sql) => {
  await addInvoice(sql, "T1", 1000, { canceledAt: "before" });
  docs.set("T1", { state: 3014, nts: 1 });
  const plan = await kesi(() => buildCancelPlan("c1", "m1"));
  assert.deepEqual([plan.invoices[0].appCanceled, plan.invoices[0].mode, plan.appOnlyReason], [true, "send_cancel", "closed"]);
  await kesi(() => cancelStageInvoice("c1", "m1", { action: "cancel", invoiceId: "T1" }, actor));
  assert.equal(docs.get("T1")!.state, 5031);
  assert.equal(await canceledAt(sql, "T1"), "before");
  assert.deepEqual(await issued(sql), { m1: 1, m2: 1 });
}));

test("직접 등록한 계산서 — 바로빌을 전혀 부르지 않는다", { skip: !dbUrl }, () => withSeed(async (sql) => {
  assert.equal((await kesi(() => buildCancelPlan("c1", "m1"))).appOnlyReason, "manual");
  await kesi(() => cancelStageInvoice("c1", "m1", { action: "app_only" }, actor));
  assert.deepEqual(await issued(sql), { m1: 0, m2: 1 });
  assert.deepEqual(calls, []);
}));

test("앱 저장이 실패한 뒤 다시 누르면 바로빌에 또 보내지 않고 앱 기록만 맞춘다", { skip: !dbUrl }, () => withSeed(async (sql) => {
  await addInvoice(sql, "T1", 1000);
  docs.set("T1", { state: 5031, nts: 1 });
  const result = await kesi(() => cancelStageInvoice("c1", "m1", { action: "cancel", invoiceId: "T1" }, actor));
  assert.deepEqual([result.sentToBarobill, result.resetStages, count("ProcTaxInvoice")], [false, 1, 0]);
}));

test("상태 갱신 — 바로빌에서 직접 취소한 건을 원장에 반영하고, 앱에서만 취소된 건의 전송도 드러낸다", { skip: !dbUrl }, () => withSeed(async (sql) => {
  await addInvoice(sql, "T1", 1000);
  await addInvoice(sql, "T2", 500, { canceledAt: "before", milestone: "m2" });
  docs.set("T1", { state: 5031, nts: 1 });
  docs.set("T2", { state: 3014, nts: 4 });
  assert.deepEqual(await kesi(() => refreshInvoiceStates()), { checked: 2, updated: 2 });
  assert.ok(await canceledAt(sql, "T1"));
  assert.equal((await sql(`SELECT nts_send_state AS n FROM tax_invoices WHERE invoice_id='T2'`))[0].n, 4);
  assert.deepEqual(await issued(sql), { m1: 1, m2: 1 });
}));

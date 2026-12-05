// 견적 발송 대장(quotations, 136) DB 접근 — 승인 시 pending 등록, 발송/생성 파이프라인의
// 상태 선점/확정, 목록/상세 조회, 수신처·결과 사후 편집.
// 문서 원본은 approval_docs.field_values 이고 이 테이블은 발송·산출물 메타 + 산정 스냅샷 대장이다.
// ⚠ lib/approval/docs.ts 와의 순환 import 금지 — 여기서는 db 만 사용한다(공문 store 관례).

import crypto from "node:crypto";
import { getDb, rowsToObjects, withDbWrite, type PgDatabase } from "@/lib/db";
import { lockSentDraft } from "@/lib/approval/draft-lock";
import { quoteNoLabelFor } from "@/lib/contracts/service-categories-server";
import { docStageOf, parseSendHistory, type SendHistoryEntry } from "@/lib/approval/doc-stage";
import {
  QUOTE_FORM_ID,
  QUOTE_RULE_PREFIX,
  parseQuoteNo,
  type QuoteFieldValues,
  type QuoteRecipient,
  type QuoteResult,
  type QuoteRevisionItem,
  type QuoteSendStatus,
  type QuotationRow,
  type SituationEntry,
} from "./types";

/** 견적번호 사용 가능 여부 — 발송 대장(quotations.quote_no)과 결재 문서(approval_docs.doc_no) 합집합(공문 패턴). */
export async function checkQuoteNoAvailable(quoteNo: string, excludeDocId?: string | null): Promise<{ available: boolean; usedBy: string | null }> {
  const db = await getDb();
  const rows = rowsToObjects(
    await db.exec(
      `SELECT title FROM quotations WHERE quote_no = $1 AND ($2::text IS NULL OR doc_id <> $2)
        UNION ALL
       SELECT title FROM approval_docs WHERE doc_no = $1 AND ($2::text IS NULL OR doc_id <> $2)`,
      [quoteNo, excludeDocId ?? null]
    )
  );
  if (!rows.length) return { available: true, usedBy: null };
  return { available: false, usedBy: rows[0].title != null ? String(rows[0].title) : "(제목 없음)" };
}

/**
 * 견적번호 직접 지정(관리자, 2026-09-30 공문 assignManualDocNo 이식) — draft 의 doc_no 를 선점하고
 * 해당 종류 시퀀스를 GREATEST 로 동기화한다. 종류 라벨은 문서의 용역 대분류와 일치해야 한다
 * (상신 채번이 service_type 으로 시퀀스를 고르므로 어긋나면 번호 체계가 섞인다).
 */
export async function assignManualQuoteNo(txn: PgDatabase, docId: string, quoteNo: string, serviceType: string): Promise<void> {
  const parsed = parseQuoteNo(quoteNo);
  if (!parsed) throw Object.assign(new Error("견적번호 형식이 올바르지 않습니다(예: 2026-통합허가-0012)."), { status: 400 });
  const label = await quoteNoLabelFor(serviceType);
  if (parsed.label !== label) {
    throw Object.assign(new Error(`견적번호 종류(${parsed.label})가 용역 분류(${label})와 다릅니다.`), { status: 400 });
  }
  const dup = rowsToObjects(
    await txn.exec(
      `SELECT 1 FROM quotations WHERE quote_no = $1 AND doc_id <> $2
        UNION ALL
       SELECT 1 FROM approval_docs WHERE doc_no = $1 AND doc_id <> $2`,
      [quoteNo, docId]
    )
  );
  if (dup.length) throw Object.assign(new Error(`이미 사용 중인 견적번호입니다(${quoteNo}).`), { status: 400 });
  await txn.run(`UPDATE approval_docs SET doc_no = $2 WHERE doc_id = $1`, [docId, quoteNo]);
  const ruleKey = QUOTE_RULE_PREFIX + label;
  await txn.run(
    `INSERT INTO doc_no_sequences (rule_key, year, last_seq) VALUES ($1, $2, $3)
     ON CONFLICT (tenant_id, rule_key, year) DO UPDATE SET last_seq = GREATEST(doc_no_sequences.last_seq, EXCLUDED.last_seq)`,
    [ruleKey, parsed.year, parsed.seq]
  );
  await txn.run(`DELETE FROM doc_no_pool WHERE rule_key = $1 AND year = $2 AND seq = $3`, [ruleKey, parsed.year, parsed.seq]);
}

function newQuoteId(): string {
  return "qt-" + crypto.randomUUID().replace(/-/g, "").slice(0, 14);
}

function parseJsonArr<T>(raw: unknown): T[] {
  if (raw == null) return [];
  try {
    const v = typeof raw === "string" ? JSON.parse(raw) : raw;
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

function mapRow(r: Record<string, unknown>): QuotationRow {
  return {
    quoteId: String(r.quote_id ?? ""),
    docId: String(r.doc_id ?? ""),
    quoteNo: r.quote_no != null ? String(r.quote_no) : null,
    year: r.year != null ? String(r.year) : null,
    title: r.title != null ? String(r.title) : null,
    serviceType: r.service_type != null ? String(r.service_type) : null,
    serviceSubtype: r.service_subtype != null ? String(r.service_subtype) : null,
    recipients: parseJsonArr<QuoteRecipient>(r.recipients),
    ccRefs: parseJsonArr<QuoteRecipient>(r.cc_refs),
    drafterName: r.drafter_name != null ? String(r.drafter_name) : null,
    issueDate: r.issue_date != null ? String(r.issue_date) : null,
    validUntil: r.valid_until != null ? String(r.valid_until) : null,
    totalAmount: r.total_amount != null ? Number(r.total_amount) : null,
    xlsxKey: r.xlsx_key != null ? String(r.xlsx_key) : null,
    pdfKey: r.pdf_key != null ? String(r.pdf_key) : null,
    sendMode: String(r.send_mode ?? "mail") === "direct" ? "direct" : "mail",
    sendStatus: (String(r.send_status ?? "pending") as QuoteSendStatus) ?? "pending",
    sendError: r.send_error != null ? String(r.send_error) : null,
    sendAttempts: Number(r.send_attempts ?? 0),
    sentAt: r.sent_at != null ? String(r.sent_at) : null,
    situation: parseJsonArr<SituationEntry>(r.situation),
    result: (["pending", "won", "lost", "dropped"].includes(String(r.result)) ? String(r.result) : "pending") as QuotationRow["result"],
    resultNote: r.result_note != null ? String(r.result_note) : null,
    resultAt: r.result_at != null ? String(r.result_at) : null,
    resultAmount: r.result_amount != null ? Number(r.result_amount) : null,
    resultReason: r.result_reason != null ? String(r.result_reason) : null,
    contractId: r.contract_id != null ? String(r.contract_id) : null,
    rootDocId: r.root_doc_id != null ? String(r.root_doc_id) : null,
    version: r.version != null ? Number(r.version) : 1,
    revisionReason: r.revision_reason != null ? String(r.revision_reason) : null,
    prevTotalAmount: r.prev_total_amount != null ? Number(r.prev_total_amount) : null,
    docStage: r.doc_stage === "final" ? "final" : "draft",
    sendHistory: parseSendHistory(r.send_history),
    createdAt: String(r.created_at ?? ""),
  };
}

// ── 버전 관리(재견적, 269) ──

const QUOTE_GROUP_WHERE = `d.form_id = $1 AND (d.doc_id = $2 OR d.field_values->>'quote_root_doc_id' = $2)`;
/** 번호가 확정된 버전 = 상신했거나 초안을 송부한 버전(336 — 초안은 결재 없이 송부한다) */
const QUOTE_LOCKED = `(d.status <> 'draft' OR d.field_values ? 'draft_sent_at')`;

/** 아무 버전의 doc_id → 그 용역 건의 원본 doc_id. 견적 문서가 아니면 null */
export async function resolveQuoteRootDocId(docId: string): Promise<string | null> {
  const db = await getDb();
  const rows = rowsToObjects(
    await db.exec(`SELECT doc_id, field_values->>'quote_root_doc_id' AS root FROM approval_docs WHERE doc_id = $1 AND form_id = $2`, [docId, QUOTE_FORM_ID])
  );
  if (!rows.length) return null;
  return rows[0].root != null && String(rows[0].root) ? String(rows[0].root) : String(rows[0].doc_id);
}

/**
 * 저장 시 버전 확정 — 같은 용역 건에서 이미 상신했거나 송부한 버전의 최대값 + 1.
 * 원본은 암묵적으로 1. 임시저장마다 재계산하므로 상신 시점의 값이 곧 확정 버전이 된다(기안 = 자동 버전업).
 */
export async function resolveQuoteVersion(txn: PgDatabase, rootDocId: string, excludeDocId: string): Promise<number> {
  const rows = rowsToObjects(
    await txn.exec(
      `SELECT COALESCE(MAX(COALESCE((d.field_values->>'quote_version')::int, 1)), 1) AS v
         FROM approval_docs d
        WHERE ${QUOTE_GROUP_WHERE} AND d.doc_id <> $3 AND ${QUOTE_LOCKED}`,
      [QUOTE_FORM_ID, rootDocId, excludeDocId]
    )
  );
  return Number(rows[0]?.v ?? 1) + 1;
}

/** 용역 건의 상신·송부된 전 버전 목록(버전 오름차순). 발송 시각·견적번호는 대장(quotations)에서 보강 */
export async function listQuoteRevisions(rootDocId: string): Promise<QuoteRevisionItem[]> {
  const db = await getDb();
  const rows = rowsToObjects(
    await db.exec(
      `SELECT d.doc_id, d.doc_no, d.status, d.submitted_at, d.drafter_name, d.field_values,
              q.sent_at, q.issue_date, q.total_amount, q.send_history
         FROM approval_docs d LEFT JOIN quotations q ON q.doc_id = d.doc_id
        WHERE ${QUOTE_GROUP_WHERE} AND ${QUOTE_LOCKED}`,
      [QUOTE_FORM_ID, rootDocId]
    )
  );
  const items = rows.map((r) => {
    let v: Partial<QuoteFieldValues> = {};
    try {
      v = typeof r.field_values === "string" ? JSON.parse(String(r.field_values)) : ((r.field_values ?? {}) as Partial<QuoteFieldValues>);
    } catch {
      v = {};
    }
    const sites = Array.isArray(v.sites) ? v.sites : [];
    const total = r.total_amount != null ? Number(r.total_amount) : sites.reduce((acc, s) => acc + (Number(s?.amounts?.final) || 0), 0);
    return {
      docId: String(r.doc_id),
      version: Number(v.quote_version ?? 1) || 1,
      quoteNo: r.doc_no != null ? String(r.doc_no) : null,
      status: String(r.status ?? ""),
      submittedAt: r.submitted_at != null ? String(r.submitted_at) : null,
      sentAt: r.sent_at != null ? String(r.sent_at) : null,
      issueDate: r.issue_date != null ? String(r.issue_date) : (v.issue_date ?? null),
      drafterName: r.drafter_name != null ? String(r.drafter_name) : null,
      totalAmount: Math.round(total),
      prevTotalAmount: v.prev_total_amount != null ? Number(v.prev_total_amount) : null,
      revisionReason: v.revision_reason ?? null,
      stage: docStageOf(v as Record<string, unknown>),
      draftSentAt: v.draft_sent_at ?? null,
      sendHistory: parseSendHistory(r.send_history),
    } satisfies QuoteRevisionItem;
  });
  return items.sort((a, b) => a.version - b.version || (a.submittedAt ?? "").localeCompare(b.submittedAt ?? ""));
}

/** 견적일 + 1개월 (유효기간 고정 정책의 계산값) */
function validUntilOf(issueDate: string): string {
  const d = new Date(issueDate + "T00:00:00Z");
  d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString().slice(0, 10);
}

/**
 * 최종 승인 시 발송 대장 등록(actOnDoc 트랜잭션 내 — 가벼운 upsert 만). 초안 송부(336) 직전에도 같은 함수로
 * 대장을 만든다(결재 없이 보내는 초안도 산출물·송부 이력을 대장에 남긴다).
 * 견적 양식 문서가 아니면 no-op. 이미 발송 완료(sent)면 상태를 되돌리지 않는다.
 * 사업장 라인(quotation_sites) 스냅샷도 여기서 적재한다(재승인 시 갱신).
 */
export async function markQuotePendingOnApproval(txn: PgDatabase, docId: string): Promise<void> {
  const rows = rowsToObjects(
    await txn.exec(
      `SELECT d.doc_no, d.title, d.drafter_name, d.field_values FROM approval_docs d
        WHERE d.doc_id = $1 AND d.form_id = $2`,
      [docId, QUOTE_FORM_ID]
    )
  );
  if (!rows.length) return;
  const r = rows[0];
  let values: Partial<QuoteFieldValues> = {};
  try {
    values = typeof r.field_values === "string" ? JSON.parse(String(r.field_values)) : ((r.field_values ?? {}) as Partial<QuoteFieldValues>);
  } catch {
    values = {};
  }
  const docNo = r.doc_no != null ? String(r.doc_no) : null;
  const now = new Date().toISOString();
  const issueDate = String(values.issue_date ?? now.slice(0, 10));
  const sites = Array.isArray(values.sites) ? values.sites : [];
  const totalAmount = sites.reduce((acc, s) => acc + (Number(s?.amounts?.final) || 0), 0);
  const sendMode = values.send_mode === "direct" ? "direct" : "mail";
  const inserted = rowsToObjects(
    await txn.exec(
      `INSERT INTO quotations
         (quote_id, doc_id, quote_no, year, title, service_type, service_subtype, recipients, cc_refs,
          drafter_name, issue_date, valid_until, total_amount, send_mode, situation, send_status, sales_project_id, created_at, updated_at,
          root_doc_id, version, revision_reason, prev_total_amount, doc_stage)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $11, $12, $13, $14, $15::jsonb, 'pending', $16, $17, $17,
               $18, $19, $20, $21, $22)
       ON CONFLICT (doc_id) DO UPDATE SET
         doc_stage = EXCLUDED.doc_stage,
         root_doc_id = EXCLUDED.root_doc_id,
         version = EXCLUDED.version,
         revision_reason = EXCLUDED.revision_reason,
         prev_total_amount = EXCLUDED.prev_total_amount,
         quote_no = EXCLUDED.quote_no,
         title = EXCLUDED.title,
         service_type = EXCLUDED.service_type,
         service_subtype = EXCLUDED.service_subtype,
         recipients = EXCLUDED.recipients,
         cc_refs = EXCLUDED.cc_refs,
         issue_date = EXCLUDED.issue_date,
         valid_until = EXCLUDED.valid_until,
         total_amount = EXCLUDED.total_amount,
         send_mode = EXCLUDED.send_mode,
         situation = EXCLUDED.situation,
         send_status = CASE WHEN quotations.send_status = 'sent' THEN 'sent' ELSE 'pending' END,
         updated_at = EXCLUDED.updated_at
       RETURNING quote_id`,
      [
        newQuoteId(),
        docId,
        docNo,
        docNo ? docNo.slice(0, 4) : now.slice(0, 4),
        String(r.title ?? ""),
        String(values.service_type ?? ""),
        String(values.service_subtype ?? ""),
        JSON.stringify(values.recipients ?? []),
        JSON.stringify(values.cc_refs ?? []),
        r.drafter_name != null ? String(r.drafter_name) : null,
        issueDate,
        validUntilOf(issueDate),
        Math.round(totalAmount),
        sendMode,
        JSON.stringify(values.situation ?? []),
        values.sales_project_id != null ? String(values.sales_project_id) : null,
        now,
        // 버전 관리(269) — 원본은 root = 자기 자신, version 1
        values.quote_root_doc_id ? String(values.quote_root_doc_id) : docId,
        Number(values.quote_version ?? 1) || 1,
        values.revision_reason ?? null,
        values.prev_total_amount != null ? Math.round(Number(values.prev_total_amount)) : null,
        docStageOf(values as Record<string, unknown>),
      ]
    )
  );
  // 사업장 라인 스냅샷 재적재(재승인 대비 전체 교체)
  const quoteId = String(inserted[0]?.quote_id ?? "");
  if (quoteId) {
    await txn.run(`DELETE FROM quotation_sites WHERE quote_id = $1`, [quoteId]);
    for (const s of sites) {
      await txn.run(
        `INSERT INTO quotation_sites (quote_id, site_seq, facility_id, site_label, factors, md_matrix, rates, amounts, remarks)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, $8::jsonb, $9)`,
        [
          quoteId,
          Number(s.siteSeq) || 0,
          s.facilityId != null ? String(s.facilityId) : null,
          String(s.siteLabel ?? ""),
          JSON.stringify(s.factors ?? {}),
          JSON.stringify(s.mdMatrix ?? []),
          JSON.stringify(s.rates ?? {}),
          JSON.stringify(s.amounts ?? {}),
          s.remarks != null ? String(s.remarks) : null,
        ]
      );
    }
  }
}

/** 생성/발송 선점 — pending|failed|generated|sent → generating. 0행이면 이미 진행 중(중복 실행 가드).
 *  sent 포함 = 재발송(2026-11-03: 종전엔 발송 완료 건의 [재발송]이 조용히 건너뛰었다). */
export async function claimQuoteSend(docId: string): Promise<QuotationRow | null> {
  let row: QuotationRow | null = null;
  await withDbWrite(async (txn) => {
    const rows = rowsToObjects(
      await txn.exec(
        `UPDATE quotations
            SET send_status = 'generating', send_attempts = send_attempts + 1, send_error = NULL, updated_at = $2
          WHERE doc_id = $1 AND send_status IN ('pending', 'failed', 'generated', 'sent')
          RETURNING *`,
        [docId, new Date().toISOString()]
      )
    );
    row = rows.length ? mapRow(rows[0]) : null;
  });
  return row;
}

export async function setQuoteArtifacts(docId: string, xlsxKey: string | null, pdfKey: string | null): Promise<void> {
  await withDbWrite(async (txn) => {
    await txn.run(`UPDATE quotations SET xlsx_key = $2, pdf_key = $3, updated_at = $4 WHERE doc_id = $1`, [
      docId,
      xlsxKey,
      pdfKey,
      new Date().toISOString(),
    ]);
  });
}

/**
 * 생성/발송 확정 — mode=direct 는 산출물 생성만으로 완료(generated),
 * mode=mail 은 발송 성공 시 sent / 실패 시 failed.
 */
export async function finishQuoteSend(
  docId: string,
  result: {
    ok: boolean;
    mode: "mail" | "direct";
    error?: string | null;
    messageId?: string | null;
    /** 성공 시 송부 이력 1건(336) — sentAt 은 여기서 찍는다 */
    history?: Omit<SendHistoryEntry, "sentAt">;
  }
): Promise<void> {
  const now = new Date().toISOString();
  await withDbWrite(async (txn) => {
    if (!result.ok) {
      await txn.run(`UPDATE quotations SET send_status = 'failed', send_error = $2, updated_at = $3 WHERE doc_id = $1`, [
        docId,
        String(result.error ?? "발송 실패"),
        now,
      ]);
    } else if (result.mode === "direct") {
      await txn.run(`UPDATE quotations SET send_status = 'generated', send_error = NULL, updated_at = $2 WHERE doc_id = $1`, [docId, now]);
    } else {
      await txn.run(
        `UPDATE quotations SET send_status = 'sent', sent_at = $2, sent_message_id = $3, send_error = NULL, updated_at = $2 WHERE doc_id = $1`,
        [docId, now, result.messageId ?? null]
      );
    }
    if (result.ok && result.history) {
      await txn.run(`UPDATE quotations SET send_history = send_history || jsonb_build_array($2::jsonb) WHERE doc_id = $1`, [
        docId,
        JSON.stringify({ sentAt: now, ...result.history }),
      ]);
      // 초안 송부 성공 → 그 버전을 잠근다(수정은 재견적으로). 승인 문서(최종안)는 no-op.
      await lockSentDraft(txn, docId, now);
    }
  });
}

export async function getQuoteByDocId(docId: string): Promise<QuotationRow | null> {
  const db = await getDb();
  const rows = rowsToObjects(await db.exec(`SELECT * FROM quotations WHERE doc_id = $1`, [docId]));
  return rows.length ? mapRow(rows[0]) : null;
}

export async function getQuoteById(quoteId: string): Promise<QuotationRow | null> {
  const db = await getDb();
  const rows = rowsToObjects(await db.exec(`SELECT * FROM quotations WHERE quote_id = $1`, [quoteId]));
  return rows.length ? mapRow(rows[0]) : null;
}

/** 발송견적 목록 — 양식별 문서 조회 '발송견적' 탭. from/to = YYYY-MM. drafterUserId 지정 시 그 사람이 기안한 견적만. */
export async function listQuotes(params: {
  from?: string | null;
  to?: string | null;
  q?: string | null;
  limit?: number;
  drafterUserId?: string | null;
}): Promise<QuotationRow[]> {
  const db = await getDb();
  const cond: string[] = [];
  const args: unknown[] = [];
  if (params.drafterUserId) {
    args.push(params.drafterUserId);
    cond.push(`doc_id IN (SELECT doc_id FROM approval_docs WHERE drafter_user_id = $${args.length})`);
  }
  if (params.from) {
    args.push(params.from);
    cond.push(`substr(COALESCE(issue_date, created_at), 1, 7) >= $${args.length}`);
  }
  if (params.to) {
    args.push(params.to);
    cond.push(`substr(COALESCE(issue_date, created_at), 1, 7) <= $${args.length}`);
  }
  if (params.q?.trim()) {
    args.push(`%${params.q.trim()}%`);
    cond.push(`(title ILIKE $${args.length} OR quote_no ILIKE $${args.length} OR drafter_name ILIKE $${args.length})`);
  }
  args.push(Math.min(500, Math.max(1, params.limit ?? 200)));
  const rows = rowsToObjects(
    await db.exec(
      `SELECT * FROM quotations
        ${cond.length ? "WHERE " + cond.join(" AND ") : ""}
        ORDER BY quote_no DESC NULLS LAST, created_at DESC
        LIMIT $${args.length}`,
      args
    )
  );
  return rows.map(mapRow);
}

/** 수신처·참조·수주 결과 사후 편집. 수신처 변경은 approval_docs.field_values 에도 반영(재발송 대비). */
export async function updateQuoteMeta(
  quoteId: string,
  patch: {
    recipients?: QuoteRecipient[];
    ccRefs?: QuoteRecipient[];
    result?: QuoteResult;
    resultNote?: string | null;
    resultAt?: string | null;
    resultAmount?: number | null;
    resultReason?: string | null;
    contractId?: string | null;
  }
): Promise<void> {
  await withDbWrite(async (txn) => {
    const sets: string[] = [];
    const args: unknown[] = [quoteId];
    if (patch.recipients !== undefined) {
      args.push(JSON.stringify(patch.recipients));
      sets.push(`recipients = $${args.length}::jsonb`);
    }
    if (patch.ccRefs !== undefined) {
      args.push(JSON.stringify(patch.ccRefs));
      sets.push(`cc_refs = $${args.length}::jsonb`);
    }
    if (patch.result !== undefined) {
      args.push(patch.result);
      sets.push(`result = $${args.length}`);
    }
    if (patch.resultNote !== undefined) {
      args.push(patch.resultNote);
      sets.push(`result_note = $${args.length}`);
    }
    if (patch.resultAt !== undefined) {
      args.push(patch.resultAt);
      sets.push(`result_at = $${args.length}`);
    }
    if (patch.resultAmount !== undefined) {
      args.push(patch.resultAmount);
      sets.push(`result_amount = $${args.length}`);
    }
    if (patch.resultReason !== undefined) {
      args.push(patch.resultReason);
      sets.push(`result_reason = $${args.length}`);
    }
    if (patch.contractId !== undefined) {
      args.push(patch.contractId);
      sets.push(`contract_id = $${args.length}`);
    }
    if (!sets.length) return;
    args.push(new Date().toISOString());
    sets.push(`updated_at = $${args.length}`);
    await txn.run(`UPDATE quotations SET ${sets.join(", ")} WHERE quote_id = $1`, args);
    if (patch.recipients !== undefined || patch.ccRefs !== undefined) {
      const merge: Record<string, unknown> = {};
      if (patch.recipients !== undefined) merge.recipients = patch.recipients;
      if (patch.ccRefs !== undefined) merge.cc_refs = patch.ccRefs;
      await txn.run(
        `UPDATE approval_docs SET field_values = field_values || $2::jsonb
          WHERE doc_id = (SELECT doc_id FROM quotations WHERE quote_id = $1)`,
        [quoteId, JSON.stringify(merge)]
      );
    }
  });
}

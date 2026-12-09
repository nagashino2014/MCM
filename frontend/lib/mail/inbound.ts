/**
 * 코넨사인 메일 — 수신 파이프라인(P2).
 * SES Receipt Rule(S3 저장 + SNS 통지) → SNS→SQS → next tick 이 이 함수로 폴링·파싱·적재.
 * 흐름: SQS 수신 → SES 통지 JSON 파싱 → 수신 버킷에서 원문 MIME GET → mailparser 파싱 →
 *       수신자 로컬파트로 mailbox 해석(별칭 fan-out) → mail_messages(direction='in') + 첨부 + inbox 적재.
 * 멱등: UNIQUE(mailbox_id, rfc_message_id) — 재수신/재처리 시 중복 적재 안 됨.
 * 설계: docs/company-email-blueprint.md §4-P2.
 */
import crypto from "node:crypto";
import {
  SQSClient,
  GetQueueUrlCommand,
  ReceiveMessageCommand,
  DeleteMessageCommand,
} from "@aws-sdk/client-sqs";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { simpleParser, type AddressObject, type ParsedMail } from "mailparser";
import { getDb, rowsToObjects, withDbWrite } from "@/lib/db";
import { getS3Client } from "@/lib/storage/logo-storage";
import { putContractDocument, sanitizeFilename } from "@/lib/storage/contract-document-storage";
import { ensureMailbox, getSystemFolderId, listMailDomains, MAIL_DOMAIN, resolveMailboxAddresses } from "@/lib/mail/mailbox";
import { cleanSnippet, htmlToPlainText } from "@/lib/mail/mime";
import { isSpamFor } from "@/lib/mail/spam";
import { applySenderRuleToNewMail, senderCategoryFor } from "@/lib/mail/sender-rules";
import { mailPushSkipReason, notifyNewInboxMails, type InboxMailForPush } from "@/lib/mail/inbound-push";
import { groupAddressesByTenant } from "@/lib/mail/tenant-resolve";
import { runWithTenant } from "@/lib/tenant/context";
import { splitScanDestinations, storeScanMail } from "@/lib/contracts/scan-inbox";

let sqs: InstanceType<typeof SQSClient> | null = null;
let cachedQueueUrl: string | null = null;

function getSqs(): InstanceType<typeof SQSClient> {
  sqs ??= new SQSClient({ region: process.env.AWS_REGION ?? "ap-northeast-2" });
  return sqs;
}

function newId(prefix: string): string {
  return prefix + "-" + crypto.randomUUID().replace(/-/g, "").slice(0, 14);
}

/** 수신 큐 이름 — env 우선, 없으면 스토리지 버킷(mcm-...-data)에서 접두어 유도. */
function inboundQueueName(): string | null {
  const explicit = process.env.MAIL_INBOUND_QUEUE_NAME?.trim();
  if (explicit) return explicit;
  const bucket = process.env.MCM_STORAGE_BUCKET?.trim();
  if (bucket && bucket.endsWith("-data")) return bucket.slice(0, -"-data".length) + "-mail-inbound";
  return null;
}

/** 큐 URL 을 이름으로 조회(캐시). 큐가 아직 없으면 null → tick no-op. */
async function resolveQueueUrl(): Promise<string | null> {
  if (cachedQueueUrl) return cachedQueueUrl;
  const name = inboundQueueName();
  if (!name) return null;
  try {
    const out = await getSqs().send(new GetQueueUrlCommand({ QueueName: name }));
    cachedQueueUrl = out.QueueUrl ?? null;
    return cachedQueueUrl;
  } catch {
    return null; // 큐 미생성(인프라 미적용) 등
  }
}

interface SesNotification {
  bucketName: string;
  objectKey: string;
  destination: string[];
  sesMessageId: string | null;
}

/** SQS 본문(raw delivery = SES 수신 통지 JSON)에서 S3 위치·수신자 추출. */
function parseNotification(body: string): SesNotification | null {
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(body);
  } catch {
    return null;
  }
  // SNS 봉투가 붙어온 경우(raw delivery 미적용 대비) 한 겹 벗긴다.
  if (typeof j.Message === "string" && !("receipt" in j)) {
    try {
      j = JSON.parse(j.Message);
    } catch {
      return null;
    }
  }
  const receipt = j.receipt as { action?: { bucketName?: string; objectKey?: string }; recipients?: string[] } | undefined;
  const mail = j.mail as { destination?: string[]; messageId?: string } | undefined;
  const action = receipt?.action;
  if (!action?.bucketName || !action?.objectKey) return null;
  // 수신자 = 봉투(SMTP RCPT TO) 중 Receipt Rule 이 매칭한 주소(receipt.recipients).
  // mail.destination 은 MIME 헤더 To/Cc 라 Bcc 수신이 빠지고, 아마란스 자동전달(헤더 To=.com, 봉투=.app)도 못 받는다.
  // recipients 가 없는 통지(구형·수동 재처리)만 헤더로 폴백한다.
  const envelope = Array.isArray(receipt?.recipients) ? receipt!.recipients!.map(String) : [];
  return {
    bucketName: String(action.bucketName),
    objectKey: String(action.objectKey),
    destination: envelope.length ? envelope : Array.isArray(mail?.destination) ? mail!.destination!.map(String) : [],
    sesMessageId: mail?.messageId ? String(mail.messageId) : null,
  };
}

async function fetchRawMime(bucket: string, key: string): Promise<Buffer> {
  const out = await getS3Client().send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const body = out.Body as unknown as { transformToByteArray?: () => Promise<Uint8Array> };
  if (body?.transformToByteArray) return Buffer.from(await body.transformToByteArray());
  // 폴백: 스트림 수집
  const chunks: Buffer[] = [];
  for await (const c of out.Body as unknown as AsyncIterable<Buffer>) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks);
}

function addrList(a: AddressObject | AddressObject[] | undefined): { name?: string; address: string }[] {
  if (!a) return [];
  const arr = Array.isArray(a) ? a : [a];
  const out: { name?: string; address: string }[] = [];
  for (const obj of arr) {
    for (const v of obj.value ?? []) {
      if (v.address) out.push({ name: v.name || undefined, address: v.address });
    }
  }
  return out;
}

interface TargetMailbox {
  mailboxId: string;
  address: string;
}

/**
 * 수신자 → mailbox 해석. 먼저 주소 원장(280, 도메인 무관 전체 주소)으로 찾고,
 * 남은 회사 도메인(MAIL_DOMAIN + mail_domains 등록 도메인) 주소는 로컬파트로 해석한다. 별칭이면 대상 mailbox 로 fan-out.
 * 등록 도메인 전체를 받는 이유: koensain.com MX 를 SES 로 옮기면(2단계) 원장에 .com 주소가 없는 직원 메일도
 * 앱 앞자리(.com 로컬파트 = 앱 이메일 앞자리)로 배달돼야 한다. SES 에 도착하는 도메인은 Receipt Rule 이 정하므로
 * inbound_mode 전환(338)과 MX 변경 순서가 어긋나도 메일이 빠지지 않는다.
 */
async function resolveRecipients(destinations: string[]): Promise<TargetMailbox[]> {
  const result = new Map<string, TargetMailbox>();
  const byAddress = await resolveMailboxAddresses(destinations);
  const mailboxIds = [...new Set([...byAddress.values()].map((r) => r.mailboxId))];
  const companyDomains = new Set([MAIL_DOMAIN, ...(await listMailDomains()).map((d) => d.domain)]);

  const locals = new Set<string>();
  for (const d of destinations) {
    const m = d.toLowerCase().match(/^([^@]+)@(.+)$/);
    if (m && companyDomains.has(m[2]) && !byAddress.has(`${m[1]}@${m[2]}`)) locals.add(m[1]);
  }
  if (!locals.size && !mailboxIds.length) return [];
  const db = await getDb();
  const localArr = [...locals];

  if (mailboxIds.length) {
    const rows = rowsToObjects(
      await db.exec(`SELECT mailbox_id, address FROM mailboxes WHERE mailbox_id = ANY($1::text[]) AND status = 'active'`, [mailboxIds])
    );
    for (const r of rows) result.set(String(r.mailbox_id), { mailboxId: String(r.mailbox_id), address: String(r.address) });
  }
  if (!locals.size) return [...result.values()];

  const direct = rowsToObjects(
    await db.exec(
      `SELECT mailbox_id, address, local_part FROM mailboxes WHERE local_part = ANY($1::text[]) AND status = 'active'`,
      [localArr]
    )
  );
  for (const r of direct) result.set(String(r.mailbox_id), { mailboxId: String(r.mailbox_id), address: String(r.address) });

  // 미생성 메일함 자동 보장(G6-A) — mailbox 는 최초 웹메일 사용 시 lazy 생성이라,
  // 아직 안 쓴 직원의 회사주소(users.email_local 기반, 주소록·자동완성에 노출)로 온 메일이
  // 유실되지 않도록 수신 시점에 mailbox 를 생성해 배달한다.
  const matchedLocals = new Set(direct.map((r) => String(r.local_part)));
  const unmatched = localArr.filter((l) => !matchedLocals.has(l));
  if (unmatched.length) {
    const userRows = rowsToObjects(
      await db.exec(
        `SELECT user_id FROM users WHERE LOWER(COALESCE(email_local, '')) = ANY($1::text[]) AND status = 'active'`,
        [unmatched]
      )
    );
    for (const u of userRows) {
      try {
        const mb = await ensureMailbox(String(u.user_id));
        result.set(mb.mailboxId, { mailboxId: mb.mailboxId, address: mb.address });
      } catch {
        // local 유도 불가·주소 충돌 등은 기존 동작(해당 수신자 미배달) 유지
      }
    }
  }

  // 별칭/배포리스트 fan-out.
  const aliases = rowsToObjects(
    await db.exec(
      `SELECT target_mailbox_ids FROM mail_aliases
        WHERE alias_local = ANY($1::text[]) AND active = 1 AND tenant_id = app_tenant_id()`,
      [localArr]
    )
  );
  const aliasTargetIds = new Set<string>();
  for (const a of aliases) {
    const ids = a.target_mailbox_ids;
    const parsed = Array.isArray(ids) ? ids : typeof ids === "string" ? JSON.parse(ids || "[]") : [];
    for (const id of parsed) aliasTargetIds.add(String(id));
  }
  if (aliasTargetIds.size) {
    const rows = rowsToObjects(
      await db.exec(`SELECT mailbox_id, address FROM mailboxes WHERE mailbox_id = ANY($1::text[]) AND status = 'active'`, [
        [...aliasTargetIds],
      ])
    );
    for (const r of rows) result.set(String(r.mailbox_id), { mailboxId: String(r.mailbox_id), address: String(r.address) });
  }
  return [...result.values()];
}

/**
 * 파싱된 메일을 한 mailbox 의 받은편지함에 적재(멱등). 새로 적재하면 true.
 * 새로 적재한 메일이 푸시 기준(inbound-push.ts)을 통과하면 pushOut 에 담는다 — 발송은 배치 끝에 묶어서.
 */
async function storeForMailbox(
  target: TargetMailbox,
  parsed: ParsedMail,
  notif: SesNotification,
  pushOut?: InboxMailForPush[]
): Promise<boolean> {
  const rfcMessageId =
    (parsed.messageId && String(parsed.messageId)) ||
    (notif.sesMessageId ? `<ses-${notif.sesMessageId}@${MAIL_DOMAIN}>` : `<${crypto.randomUUID()}@${MAIL_DOMAIN}>`);

  const db = await getDb();
  // 멱등 선점: 이미 이 mailbox 에 같은 Message-ID 가 있으면 skip.
  const msgId = newId("mmsg");
  const now = new Date().toISOString();
  const from = addrList(parsed.from);
  const to = addrList(parsed.to);
  const cc = addrList(parsed.cc);
  const references = Array.isArray(parsed.references)
    ? parsed.references
    : parsed.references
      ? [parsed.references]
      : [];
  const threadId = references.length ? String(references[0]) : parsed.inReplyTo ? String(parsed.inReplyTo) : rfcMessageId;
  const html = parsed.html || null;
  const text = parsed.text ?? (html ? htmlToPlainText(html) : "");
  const snippet = cleanSnippet(text || "");
  const receivedAt = parsed.date ? new Date(parsed.date).toISOString() : now;
  const attachments = (parsed.attachments ?? []).filter((a) => a.content && (a.content as Buffer).length);

  const inserted = rowsToObjects(
    await db.exec(
      `INSERT INTO mail_messages
         (message_id, mailbox_id, direction, rfc_message_id, thread_id, in_reply_to, references_json,
          from_addr, to_addrs, cc_addrs, bcc_addrs, reply_to, subject, snippet, body_text, body_html,
          raw_s3_key, size_bytes, has_attachments, ses_message_id, received_at, created_at)
       VALUES ($1,$2,'in',$3,$4,$5,$6::jsonb,$7,$8::jsonb,$9::jsonb,'[]'::jsonb,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$19)
       ON CONFLICT (mailbox_id, rfc_message_id) DO NOTHING
       RETURNING message_id`,
      [
        msgId,
        target.mailboxId,
        rfcMessageId,
        threadId,
        parsed.inReplyTo ? String(parsed.inReplyTo) : null,
        JSON.stringify(references.map(String)),
        from[0]?.address ?? null,
        JSON.stringify(to),
        JSON.stringify(cc),
        parsed.replyTo ? addrList(parsed.replyTo)[0]?.address ?? null : null,
        parsed.subject ?? "",
        snippet,
        text,
        html,
        notif.objectKey,
        null,
        attachments.length ? 1 : 0,
        notif.sesMessageId,
        receivedAt,
      ]
    )
  );
  if (!inserted.length) return false; // 이미 적재됨

  // 첨부 저장(app_data 버킷) + inbox 배치.
  const stored: { filename: string; contentType: string; size: number; s3Key: string; contentId: string | null }[] = [];
  for (const a of attachments) {
    const fname = sanitizeFilename(a.filename || "attachment");
    const storageKey = ["mail", target.mailboxId, msgId, fname].join("/");
    const buf = a.content as Buffer;
    const s3 = await putContractDocument(storageKey, buf, a.contentType || "application/octet-stream");
    stored.push({
      filename: fname,
      contentType: a.contentType || "application/octet-stream",
      size: buf.length,
      s3Key: s3.storageKey,
      contentId: a.contentId ? String(a.contentId).replace(/[<>]/g, "") : null,
    });
  }

  // 스팸 판정(G2-12) — 차단 발신자·키워드 매칭 시 받은편지함 대신 스팸함으로.
  const spam = await isSpamFor(target.mailboxId, from[0]?.address ?? null, parsed.subject ?? "");
  const inboxFolderId = await getSystemFolderId(target.mailboxId, spam ? "spam" : "inbox");
  // 발신자 자동 분류(305) — 보낸 사람 팝업에서 지정한 분류를 받은편지함 라벨로 붙인다(스팸이면 적용 안 함).
  const categoryId = spam ? null : await senderCategoryFor(target.mailboxId, from[0]?.address ?? null);
  await withDbWrite(async (wdb) => {
    for (const s of stored) {
      await wdb.run(
        `INSERT INTO mail_attachments (attachment_id, message_id, filename, content_type, size_bytes, s3_key, content_id, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [newId("matt"), msgId, s.filename, s.contentType, s.size, s.s3Key, s.contentId, now]
      );
    }
    await wdb.run(
      `INSERT INTO mail_message_state (message_id, folder_id, mailbox_id, is_read, category_id, created_at)
       VALUES ($1,$2,$3,0,$4,$5) ON CONFLICT (message_id, folder_id) DO NOTHING`,
      [msgId, inboxFolderId, target.mailboxId, categoryId, now]
    );
  });
  // 규칙이 붙인 라벨 기록(337) — [자동 분류 해제] 때 미분류로 되돌린다.
  if (categoryId) await applySenderRuleToNewMail(target.mailboxId, msgId, from[0]?.address ?? null);
  const skip = mailPushSkipReason({
    spam,
    categoryId,
    headers: parsed.headers as Map<string, unknown>,
    fromAddress: from[0]?.address ?? null,
    mailboxAddress: target.address,
  });
  if (!skip) {
    pushOut?.push({
      mailboxId: target.mailboxId,
      messageId: msgId,
      fromName: from[0]?.name ?? null,
      fromAddress: from[0]?.address ?? null,
      subject: parsed.subject ?? "",
    });
  }
  return true;
}

export interface InboundTickResult {
  polled: number;
  stored: number;
  skipped?: string;
}

/**
 * 수신 큐를 1배치 폴링해 처리한다. next instrumentation 타이머가 주기 호출.
 * 성공/영구실패(수신자 없음) 메시지는 삭제, 일시 오류는 남겨(가시성 타임아웃 후 재시도, 5회 후 DLQ).
 */
export async function processInboundBatch(): Promise<InboundTickResult> {
  const queueUrl = await resolveQueueUrl();
  if (!queueUrl) return { polled: 0, stored: 0, skipped: "queue-unavailable" };

  const recv = await getSqs().send(
    new ReceiveMessageCommand({
      QueueUrl: queueUrl,
      MaxNumberOfMessages: 10,
      WaitTimeSeconds: 2,
      VisibilityTimeout: 300,
    })
  );
  const messages = recv.Messages ?? [];
  if (!messages.length) return { polled: 0, stored: 0 };

  let stored = 0;
  // 새 메일 푸시는 받는 사람 회사 문맥으로 보낸다(푸시 토큰·알림 설정은 회사 소유).
  const pushByTenant = new Map<string, InboxMailForPush[]>();
  for (const m of messages) {
    try {
      const notif = parseNotification(m.Body ?? "");
      if (!notif) {
        // 파싱 불가 통지 → 영구 실패로 보고 삭제(재시도 무의미).
        await deleteMsg(queueUrl, m.ReceiptHandle);
        continue;
      }
      // 수신 큐는 회사 공용 — 받는 주소마다 회사를 정하고(395, §6-3) 그 회사 문맥에서 메일함을 찾고 저장한다.
      //   한 메일이 두 회사 주소로 오면 회사마다 따로 저장된다. 회사를 못 정한 주소는 기존 회사 판정으로 넘긴다.
      // 계약서 스캔 주소(scan+<앞자리>@…, 397)는 메일함이 아니라 스캔 수신함으로 간다 — 일반 수신자와 따로 처리한다.
      const { scan: scanDestinations, rest: mailDestinations } = splitScanDestinations(notif.destination);
      const groups = await groupAddressesByTenant(mailDestinations);
      const plan: Array<{ tenantId: string; targets: TargetMailbox[] }> = [];
      for (const [tenantId, addrs] of groups) {
        const targets = await runWithTenant(tenantId, () => resolveRecipients(addrs));
        if (targets.length) plan.push({ tenantId, targets });
      }
      if (!plan.length && !scanDestinations.length) {
        // 우리 메일함에 해당 수신자 없음 → 영구, 삭제.
        console.warn("[mail-inbound] 수신자 mailbox 없음", notif.destination);
        await deleteMsg(queueUrl, m.ReceiptHandle);
        continue;
      }
      const raw = await fetchRawMime(notif.bucketName, notif.objectKey);
      const parsed = await simpleParser(raw);
      if (scanDestinations.length) {
        stored += await storeScanMail(scanDestinations, parsed, {
          sender: addrList(parsed.from)[0]?.address ?? null,
          fallbackMessageId: notif.sesMessageId ? `<ses-${notif.sesMessageId}@${MAIL_DOMAIN}>` : `<${notif.objectKey}@${MAIL_DOMAIN}>`,
        });
      }
      for (const { tenantId, targets } of plan) {
        const pushQueue = pushByTenant.get(tenantId) ?? [];
        pushByTenant.set(tenantId, pushQueue);
        await runWithTenant(tenantId, async () => {
          for (const t of targets) {
            if (await storeForMailbox(t, parsed, notif, pushQueue)) stored++;
          }
        });
      }
      await deleteMsg(queueUrl, m.ReceiptHandle);
    } catch (err) {
      // 일시 오류(S3/DB) — 메시지를 남겨 재시도(가시성 타임아웃 후). 로그만.
      console.error("[mail-inbound] 메시지 처리 실패(재시도 예정)", err);
    }
  }
  // 새 메일 푸시 — 적재가 끝난 뒤 fire-and-forget(발송 실패·지연이 수신 처리를 막지 않는다).
  for (const [tenantId, pushQueue] of pushByTenant) {
    if (pushQueue.length) void runWithTenant(tenantId, () => notifyNewInboxMails(pushQueue));
  }
  return { polled: messages.length, stored };
}

async function deleteMsg(queueUrl: string, receiptHandle: string | undefined): Promise<void> {
  if (!receiptHandle) return;
  await getSqs().send(new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: receiptHandle }));
}

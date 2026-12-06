#!/usr/bin/env npx ts-node
/**
 * AWS SQS worker wrapper for cli-collect.
 *
 * The existing cli-collect pipeline remains the single implementation of
 * scrape/download/parse/upsert. This worker only translates SQS messages into
 * cli-collect arguments so ECS tasks do not depend on Next.js child_process.
 */

import { spawn } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { connectQualityDb, qualityTenant } from "../lib/facility-quality/postgres";
import { processQualityRun } from "../lib/facility-enrichment/runner";
import { processContactSearch } from "../lib/contact-import/search";
import { resolveWorkerBackendUrl } from "../lib/worker-backend";

type JobType = "collect" | "parse" | "facility-enrich" | "contact-import-search";
type ParseCategory = "integratedFirst" | "integratedChange" | "annualReport";

interface QueueMessage {
  jobId: string;
  type: JobType;
  config: unknown;
  runId?: string;
  maxPages?: number;
  backendUrl?: string;
  dryRun?: boolean;
  parseOnly?: ParseCategory;
  /** 요청한 회사·그룹(MT-4). 이 필드가 없는 옛 메시지는 기존 회사(kesi)로 처리한다. */
  tenantId?: string;
  groupId?: string;
}

type RuntimeDb = ReturnType<typeof connectQualityDb>;

/** 회사마다 연결 풀 하나 — 한 번의 drain 이 여러 회사의 작업을 처리할 수 있다. */
const runtimeDbs = new Map<string, RuntimeDb>();
async function runtimeDbFor(body: QueueMessage): Promise<RuntimeDb> {
  const tenant = qualityTenant(body.tenantId, body.groupId);
  const key = tenant.tenantId + "|" + tenant.groupId;
  let db = runtimeDbs.get(key);
  if (!db) { db = connectQualityDb(tenant); runtimeDbs.set(key, db); }
  await db.ready;
  return db;
}

const QUEUE_URL = process.env.MCM_JOB_QUEUE_URL;
const REGION = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || "ap-northeast-2";

if (!QUEUE_URL) {
  throw new Error("MCM_JOB_QUEUE_URL is required");
}

async function loadAwsSqs() {
  return import("@aws-sdk/client-sqs");
}

function runCliCollect(message: QueueMessage): Promise<void> {
  const backendUrl = resolveWorkerBackendUrl(message.backendUrl);
  return new Promise((resolve, reject) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcm-worker-"));
    const configPath = path.join(tmpDir, "collection-config.json");
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      fs.rmSync(tmpDir, { recursive: true, force: true });
      if (error) reject(error);
      else resolve();
    };

    try {
      fs.writeFileSync(configPath, JSON.stringify(message.config, null, 2), "utf8");
      const args = [
        "ts-node",
        "--project",
        "tsconfig.json",
        "scripts/cli-collect.ts",
        "--json-progress",
        "--config=" + configPath,
      ];
      if (message.maxPages != null) args.push("--max-pages=" + message.maxPages);
      if (backendUrl) args.push("--backend=" + backendUrl);
      if (message.dryRun) args.push("--dry-run");
      if (message.type === "collect") args.push("--download-only");
      if (message.type === "parse" && message.parseOnly) args.push("--parse-only=" + message.parseOnly);

      const child = spawn("npx", args, {
        cwd: path.resolve(__dirname, ".."),
        env: { ...process.env, MCM_JOB_ID: message.jobId },
        stdio: "inherit",
        shell: process.platform === "win32",
      });

      child.on("exit", (code) => finish(code === 0 ? undefined : new Error(`cli-collect exited with code ${code}`)));
      child.on("error", (err) => finish(err));
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

async function pollOnce(): Promise<boolean> {
  const aws = await loadAwsSqs();
  const client = new aws.SQSClient({ region: REGION });
  const received = await client.send(
    new aws.ReceiveMessageCommand({
      QueueUrl: QUEUE_URL,
      MaxNumberOfMessages: 1,
      WaitTimeSeconds: 20,
      VisibilityTimeout: 900,
    })
  );

  const message = received.Messages?.[0];
  if (!message?.Body || !message.ReceiptHandle) return false;

  const body = JSON.parse(message.Body) as QueueMessage;
  console.log(`[worker] received ${body.type} job ${body.jobId}`);
  let visibilityLost = false;
  const heartbeat = setInterval(() => {
    client.send(new aws.ChangeMessageVisibilityCommand({ QueueUrl: QUEUE_URL, ReceiptHandle: message.ReceiptHandle!, VisibilityTimeout: 900 }))
      .catch(() => { visibilityLost = true; });
  }, 60000);
  try {
    if (body.type === "facility-enrich") {
      const runtimeDb = await runtimeDbFor(body);
      if (!body.runId || !/^[a-f0-9-]{36}$/.test(body.runId)) throw new Error("Invalid facility quality run ID");
      await processQualityRun(runtimeDb.db, runtimeDb.tx, body.runId);
    } else if (body.type === "contact-import-search") {
      const runtimeDb = await runtimeDbFor(body);
      const result = await processContactSearch(runtimeDb.db, runtimeDb.tx);
      console.log(`[worker] contact search processed=${result.processed} stopped=${result.stopped.join(",")}`);
    } else if (body.type === "collect" || body.type === "parse") await runCliCollect(body);
    else throw new Error("Unsupported worker job type");
    if (visibilityLost) throw new Error("SQS visibility heartbeat failed; durable progress retained");
  } finally { clearInterval(heartbeat); }

  await client.send(
    new aws.DeleteMessageCommand({
      QueueUrl: QUEUE_URL,
      ReceiptHandle: message.ReceiptHandle,
    })
  );
  console.log(`[worker] completed ${body.jobId}`);
  return true;
}

async function main() {
  // 기동 때 기본 연결의 역할 검사를 먼저 해 둔다(설정 오류를 첫 작업 전에 드러낸다).
  await runtimeDbFor({ jobId: "startup", type: "facility-enrich", config: null });
  try {
    const once = process.argv.includes("--once");
    const drain = process.argv.includes("--drain");
    do {
      const processed = await pollOnce();
      if (drain && !processed) break;
    } while (!once);
  } finally {
    await Promise.all([...runtimeDbs.values()].map(db => db.close()));
  }
}

main().catch((err) => {
  console.error("[worker] failed", err);
  process.exit(1);
});

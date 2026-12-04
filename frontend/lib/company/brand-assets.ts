/**
 * 회사별 문서 양식·직인·로고 파일 — 멀티 테넌트 MT-2 2차(docs/multi-tenant-ecocnm-blueprint.md §4 MT-2 6).
 *
 * 공문·계약서·증명서·견적서 등이 쓰는 회사 고유 파일(public/letter/stamp.png·logo.png, public/quote/logo.png,
 * 회사 상호·주소·직인이 박힌 public/hwpx/*.hwpx)을 한곳에서 읽는다.
 *  - KESI: 지금처럼 public/<경로> 그대로(같은 바이트).
 *  - 다른 회사: 데이터 버킷의 논리 키 `brand-assets/<경로>`(물리 키 tenants/<회사>/brand-assets/…, lib/storage/tenant-key.ts).
 *    없으면 **KESI 파일로 대신하지 않는다** — 필수 파일은 BrandAssetMissingError, 선택 파일(로고)은 null.
 * 회사별로 기억한다(KESI 는 계속, 다른 회사는 5분).
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { DEFAULT_TENANT_ID } from "@/lib/tenant/context";
import { resolveTenantId } from "@/lib/tenant/request-tenant";

/** 회사마다 따로 두는 파일. 새 회사 고유 파일을 쓰면 여기에 더한다. */
export const BRAND_ASSET_FILES = [
  "letter/logo.png",
  "letter/stamp.png",
  "quote/logo.png",
  "hwpx/agreement.hwpx",
  "hwpx/certificate.hwpx",
  "hwpx/certificate-career.hwpx",
  "hwpx/certificate-employment.hwpx",
  "hwpx/completion.hwpx",
  "hwpx/letter.hwpx",
  "hwpx/payment.hwpx",
  "hwpx/start-notice.hwpx",
] as const;
export type BrandAssetFile = (typeof BRAND_ASSET_FILES)[number];

export const BRAND_ASSET_KEY_PREFIX = "brand-assets/";

export class BrandAssetMissingError extends Error {
  constructor(readonly file: string) {
    super(`이 회사의 문서 양식 파일이 아직 등록되지 않았습니다(${file}). 관리자에게 등록을 요청하세요.`);
    this.name = "BrandAssetMissingError";
  }
}

/** 다른 오류는 삼키던 기존 catch 에서 이 오류만 다시 던질 때. */
export function rethrowBrandAssetMissing(err: unknown): void {
  if (err instanceof BrandAssetMissingError) throw err;
}

const OTHER_TTL_MS = 5 * 60 * 1000;
type AssetCache = Map<string, { bytes: Buffer | null; at: number }>;
const g = globalThis as unknown as { __mcmBrandAssets?: AssetCache };
const cache: AssetCache = g.__mcmBrandAssets ?? (g.__mcmBrandAssets = new Map());

async function readTenantObject(file: string): Promise<Buffer | null> {
  const bucket = process.env.MCM_STORAGE_BUCKET?.trim();
  if (!bucket) return null;
  // 순환 import 를 피하려고 여기서 불러온다(logo-storage → db → …).
  const { getS3Client } = await import("@/lib/storage/logo-storage");
  try {
    const out = await getS3Client().send(new GetObjectCommand({ Bucket: bucket, Key: BRAND_ASSET_KEY_PREFIX + file }));
    const bytes = await out.Body?.transformToByteArray();
    return bytes ? Buffer.from(bytes) : null;
  } catch (err) {
    const name = (err as { name?: string })?.name;
    if (name === "NoSuchKey" || name === "NotFound") return null;
    throw err;
  }
}

export async function readBrandAsset(file: BrandAssetFile, opts: { optional: true }): Promise<Buffer | null>;
export async function readBrandAsset(file: BrandAssetFile, opts?: { optional?: false }): Promise<Buffer>;
export async function readBrandAsset(file: BrandAssetFile, opts: { optional?: boolean } = {}): Promise<Buffer | null> {
  const tenantId = await resolveTenantId();
  const key = tenantId + "|" + file;
  const hit = cache.get(key);
  let bytes: Buffer | null;
  if (hit && (tenantId === DEFAULT_TENANT_ID || Date.now() - hit.at < OTHER_TTL_MS)) {
    bytes = hit.bytes;
  } else {
    if (tenantId === DEFAULT_TENANT_ID) {
      try {
        bytes = await readFile(path.join(process.cwd(), "public", file));
      } catch {
        bytes = null;
      }
    } else {
      bytes = await readTenantObject(file);
    }
    cache.set(key, { bytes, at: Date.now() });
  }
  if (bytes) return bytes;
  if (opts.optional) return null;
  if (tenantId === DEFAULT_TENANT_ID) throw new Error(`문서 양식 파일을 읽지 못했습니다(public/${file}).`);
  throw new BrandAssetMissingError(file);
}

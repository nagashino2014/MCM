/**
 * S3 객체 키의 회사 구분 — 멀티 테넌트 MT-2 2차(docs/multi-tenant-ecocnm-blueprint.md §4 MT-2 5).
 *
 * DB 에는 지금처럼 **논리 키**(contracts/documents/… 등)를 저장하고, S3 에 보낼 때만 물리 키로 바꾼다.
 *  - 회사 소유 파일: KESI 는 그대로, 다른 회사는 `tenants/<회사>/<논리 키>`.
 *  - 그룹 공유 파일(사업장·사업장 그룹 로고·사업자등록증·사업장 문서·명함 — 표 등급 P): KESI 그룹은 그대로,
 *    다른 그룹은 `groups/<그룹>/<논리 키>` — 같은 그룹 회사끼리는 같은 객체를 본다.
 * 바꾸기는 getS3Client() 의 미들웨어가 모든 명령(Put·Get·Head·Delete·미리서명)에 똑같이 하므로 호출부는 모른다.
 * 대상은 앱 데이터 버킷(MCM_STORAGE_BUCKET)뿐 — 메일 수신 버킷처럼 SES 등 바깥이 키를 정하는 버킷은 그대로 둔다.
 * 다른 회사 객체는 논리 키로 가리킬 방법이 없다 — 논리 키가 `tenants/`·`groups/` 로 시작하면 거부한다.
 * KESI 기존 객체는 옮기지 않는다.
 */

import type { S3Client } from "@aws-sdk/client-s3";
import { DEFAULT_GROUP_ID, DEFAULT_TENANT_ID } from "@/lib/tenant/context";

/** 그룹 공유 표(P)의 파일 논리 키 접두어 — 새 공유 파일 종류를 만들면 여기에 더한다. */
export const GROUP_SHARED_KEY_PREFIXES: readonly string[] = [
  "uploads/logos/", // 사업장·사업장 그룹·그룹사 로고(lib/storage/logo-storage.ts)
  "facilities/", // 사업자등록증·사업장 문서
  "business-cards/", // 사업장 담당자 명함
];

const RESERVED_ROOTS = ["tenants/", "groups/"];

export interface StorageTenant {
  tenantId: string;
  groupId: string;
}

export function physicalStorageKey(logicalKey: string, t: StorageTenant): string {
  const key = logicalKey.replace(/^\/+/, "");
  if (RESERVED_ROOTS.some((r) => key.startsWith(r))) {
    throw new Error("저장소 키가 올바르지 않습니다.");
  }
  if (GROUP_SHARED_KEY_PREFIXES.some((p) => key.startsWith(p))) {
    return t.groupId === DEFAULT_GROUP_ID ? logicalKey : `groups/${t.groupId}/${key}`;
  }
  return t.tenantId === DEFAULT_TENANT_ID ? logicalKey : `tenants/${t.tenantId}/${key}`;
}

const MIDDLEWARE_NAME = "mcmTenantStorageKey";

/**
 * S3 클라이언트에 물리 키 변환을 건다. 회사는 요청 문맥(currentTenant — DB 와 같은 판정)에서 정한다.
 * dataBucket 은 호출 때마다 읽는다(기본: MCM_STORAGE_BUCKET).
 */
export function attachTenantStorageKey(
  client: S3Client,
  resolve: () => Promise<StorageTenant>,
  dataBucket: () => string | undefined = () => process.env.MCM_STORAGE_BUCKET?.trim(),
): void {
  client.middlewareStack.add(
    (next) => async (args) => {
      const input = args.input as { Key?: unknown; Bucket?: unknown } | undefined;
      const bucket = dataBucket();
      if (input && typeof input.Key === "string" && !!bucket && input.Bucket === bucket) {
        const Key = physicalStorageKey(input.Key, await resolve());
        if (Key !== input.Key) return next({ ...args, input: { ...input, Key } as typeof args.input });
      }
      return next(args);
    },
    { step: "initialize", name: MIDDLEWARE_NAME, override: true },
  );
}

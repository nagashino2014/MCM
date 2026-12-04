/**
 * 회사별 외부 연동 — 멀티 테넌트 MT-2 2차(docs/multi-tenant-ecocnm-blueprint.md §4 MT-2 7).
 *
 * 회사 명의로 나가는 연동(바로빌 세금계산서·계좌·카드, 카카오 알림톡)은 지금 KESI 자격증명(환경변수)뿐이다.
 * 다른 회사 문맥에서 이 자격증명을 쓰면 KESI 명의로 계산서가 발행되거나 KESI 채널로 알림톡이 나간다 → 막는다.
 *  - KESI: 지금처럼 환경변수(동작 변화 없음).
 *  - 다른 회사: 연동 설정이 생기기 전까지(MT-5 알림톡·MT-F 바로빌) "설정되지 않음".
 * 호출 관문 한 곳씩에서 검사한다 — 바로빌 soapCall(lib/barobill/client.ts), 알림톡 sendAlimtalk(lib/notify/kakao-solapi.ts).
 * 회사 공통 서비스(OCR·AI·지도·공공데이터·시스템 알림 메일 no-reply@)는 대상이 아니다.
 */

import { DEFAULT_TENANT_ID } from "./context";
import { resolveTenantId } from "./request-tenant";

export const TENANT_INTEGRATIONS = {
  barobill: "바로빌(세금계산서·계좌·카드)",
  solapi: "카카오 알림톡(솔라피)",
} as const;
export type TenantIntegrationKey = keyof typeof TENANT_INTEGRATIONS;

export class IntegrationNotConfiguredError extends Error {
  constructor(readonly integration: TenantIntegrationKey) {
    super(`이 회사의 ${TENANT_INTEGRATIONS[integration]} 연동이 아직 설정되지 않았습니다. 관리자에게 문의하세요.`);
    this.name = "IntegrationNotConfiguredError";
  }
}

/** 지금 회사 문맥에서 이 연동을 쓸 수 있는가 — 회사별 설정 표가 생기면 여기서 읽는다. */
export async function integrationAvailable(key: TenantIntegrationKey): Promise<boolean> {
  void key;
  return (await resolveTenantId()) === DEFAULT_TENANT_ID;
}

export async function assertIntegration(key: TenantIntegrationKey): Promise<void> {
  if (!(await integrationAvailable(key))) throw new IntegrationNotConfiguredError(key);
}

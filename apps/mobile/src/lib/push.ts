/**
 * 푸시 알림(M1) — Expo Push Service.
 *
 * 흐름: 권한 요청 → Expo push token 획득 → 서버 등록(/api/mobile/push/register)
 *       → 알림 수신(포그라운드 배너 / 백그라운드 탭 → 딥링크).
 *
 * ⚠ 실기기에서만 동작한다(시뮬레이터·Expo Go(Android)는 토큰 발급 불가).
 */
import * as Notifications from "expo-notifications";
import * as Device from "expo-device";
import Constants from "expo-constants";
import { Platform } from "react-native";

import { isActiveChatLink } from "./active-chat";
import { apiFetch } from "./api";

/**
 * 포그라운드에서도 배너를 띄운다(SDK 54+ 필드명: shouldShowBanner/List).
 * 단, 지금 화면에 띄운 대화방의 새 메시지는 띄우지 않는다 — 이미 보고 있다(2026-11-12).
 */
Notifications.setNotificationHandler({
  handleNotification: async (n) => {
    const watching = isActiveChatLink((n.request.content.data as { link?: unknown } | undefined)?.link);
    return {
      shouldShowBanner: !watching,
      shouldShowList: !watching,
      shouldPlaySound: !watching,
      shouldSetBadge: true,
    };
  },
});

function projectId(): string | undefined {
  return (
    (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId ??
    Constants.easConfig?.projectId
  );
}

/** 안드로이드는 채널이 없으면 알림이 조용히 무시된다. */
async function ensureAndroidChannel(): Promise<void> {
  if (Platform.OS !== "android") return;
  await Notifications.setNotificationChannelAsync("default", {
    name: "기본 알림",
    importance: Notifications.AndroidImportance.HIGH,
    vibrationPattern: [0, 250, 250, 250],
    lightColor: "#4A63D8",
  });
}

/** 실패한 단계 — 화면에서 원인을 구분해 보여 주기 위해 돌려준다. */
export type PushRegisterStage = "permission" | "channel" | "token" | "server";

export type PushRegisterResult =
  | { ok: true; token: string }
  | { ok: false; reason: "denied" }
  | { ok: false; reason: "unsupported" }
  | { ok: false; reason: "error"; stage: PushRegisterStage; message: string };

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * 권한을 확인·요청하고 토큰을 서버에 등록한다.
 * `promptIfNeeded=false` 면 이미 허용된 경우에만 조용히 갱신한다(앱 시작 시 호출용).
 */
export async function registerForPush(promptIfNeeded = false): Promise<PushRegisterResult> {
  let stage: PushRegisterStage = "permission";
  try {
    // 웹(PC 위젯·브라우저)은 Expo 푸시 토큰을 받을 수 없다. 위젯에서는 권한 요청이 Tauri ACL 로 거부됐다(2026-12-01).
    if (Platform.OS === "web" || !Device.isDevice) return { ok: false, reason: "unsupported" };

    const current = await Notifications.getPermissionsAsync();
    let status = current.status;
    if (status !== "granted") {
      if (!promptIfNeeded) return { ok: false, reason: "denied" };
      const req = await Notifications.requestPermissionsAsync({
        ios: { allowAlert: true, allowBadge: true, allowSound: true },
      });
      status = req.status;
    }
    if (status !== "granted") return { ok: false, reason: "denied" };

    stage = "channel";
    await ensureAndroidChannel();

    // 안드로이드는 빌드에 google-services.json(FCM)이 없으면 여기서 예외가 난다.
    stage = "token";
    const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId: projectId() });
    if (!token) return { ok: false, reason: "error", stage, message: "빈 토큰" };

    // apiFetch 는 4xx·5xx 에서도 throw 하지 않으므로 상태 코드를 직접 확인한다.
    stage = "server";
    const res = await apiFetch("/api/mobile/push/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        expoToken: token,
        platform: Platform.OS === "ios" ? "ios" : "android",
        deviceId: Device.modelName ?? null,
        appVersion: Constants.expoConfig?.version ?? null,
      }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: unknown };
      const detail = typeof data.error === "string" && data.error ? data.error : `HTTP ${res.status}`;
      return { ok: false, reason: "error", stage, message: detail };
    }
    return { ok: true, token };
  } catch (e) {
    console.warn(`[push] 등록 실패(${stage}):`, e);
    return { ok: false, reason: "error", stage, message: errorMessage(e) };
  }
}

/** 로그아웃 시 이 기기로 더는 알림이 가지 않도록 폐기한다. */
export async function unregisterPush(): Promise<void> {
  try {
    if (!Device.isDevice) return;
    const { status } = await Notifications.getPermissionsAsync();
    if (status !== "granted") return;
    const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId: projectId() });
    if (!token) return;
    await apiFetch(`/api/mobile/push/register?expoToken=${encodeURIComponent(token)}`, {
      method: "DELETE",
    });
  } catch {
    // 폐기 실패는 조용히 무시(다음 로그인 시 토큰이 새 사용자로 이전된다).
  }
}


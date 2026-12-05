import type { Href } from "expo-router";

/**
 * 돌아갈 화면 기록이 없을 때 뒤로가기가 갈 곳(2026-12-05 직원 요청).
 *
 * 알림으로 상세 화면을 바로 연 경우에는 스택에 그 화면 하나뿐이라 `router.back()` 이 아무 일도 하지 않는다.
 *  - 앱을 막 켠 상태(콜드 스타트)에서 푸시를 누른 경우
 *  - PC 위젯이 Windows 알림 클릭으로 주 창 주소를 `/m-app/approval/<id>` 로 다시 연 경우
 * 이때는 그 기능의 목록(없으면 홈)으로 **바꿔** 들어간다 — 사용자가 본 흐름과 같은 "한 단계 위".
 *
 * 경로는 `usePathname()` 형식(그룹 이름 없음, 예: /approval/abc)이다. 위에서부터 처음 맞는 규칙을 쓴다.
 */
const RULES: [RegExp, Href][] = [
  [/^\/approval\//, "/(tabs)/approval"],
  [/^\/mail\//, "/(tabs)/mail"],
  [/^\/chat\//, "/(tabs)/chat"],
  [/^\/board\//, "/(tabs)/collab"],
  [/^\/todo\/./, "/todo"],
  [/^\/briefings\//, "/notifications"],
  [/^\/notification-settings$/, "/notifications"],
  [/^\/facility\//, "/facilities"],
  [/^\/survey\//, "/surveys"],
  [/^\/work-report\//, "/work-reports"],
  [/^\/manual\/./, "/manual"],
];

export function backFallbackFor(pathname: string | null | undefined): Href {
  const p = pathname || "/";
  for (const [re, href] of RULES) if (re.test(p)) return href;
  return "/(tabs)";
}

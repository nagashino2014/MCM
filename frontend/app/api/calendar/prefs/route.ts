// 일정 메뉴(G6-C) 사용자 설정 — 켜둔 태그 + '선택' 대상(개인/부서/전사).
// GET: 현재 설정 + refPeople(개별 지정 인원의 이름·직급) / PUT: 부분 저장(넘긴 필드만 병합).
// '선택' 대상은 홈 캘린더 위젯·일정 메뉴·모바일 앱이 함께 쓴다(2026-12-03).

import { NextResponse } from "next/server";
import { authErrorToResponse, requireSession } from "@/lib/auth/guards";
import { loadCalendarPrefs, saveCalendarPrefs } from "@/lib/calendar/prefs";
import { resolvePeople } from "@/lib/calendar/entries";
import type { CalendarPerson, CalendarPrefs, CalendarPrefsResponse } from "@/lib/calendar/types";

/** 설정 + 개별 지정 인원 이름(지정 순서 유지, 퇴사 등으로 못 찾은 id 는 이름 없이 남긴다). */
async function withPeople(prefs: CalendarPrefs): Promise<CalendarPrefsResponse> {
  const map = await resolvePeople(prefs.refs.employeeIds);
  const refPeople: CalendarPerson[] = prefs.refs.employeeIds.map(
    (id) => map.get(id) ?? { employeeId: id, name: "(확인 불가)", positionName: null, deptName: null }
  );
  return { ...prefs, refPeople };
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const ctx = await requireSession();
    const prefs = await loadCalendarPrefs(ctx.userId);
    return NextResponse.json(await withPeople(prefs));
  } catch (err) {
    return authErrorToResponse(err);
  }
}

export async function PUT(req: Request) {
  try {
    const ctx = await requireSession();
    const body = (await req.json()) as Partial<CalendarPrefs>;
    await saveCalendarPrefs(ctx.userId, { tags: body.tags, refs: body.refs });
    const prefs = await loadCalendarPrefs(ctx.userId);
    return NextResponse.json(await withPeople(prefs));
  } catch (err) {
    return authErrorToResponse(err);
  }
}

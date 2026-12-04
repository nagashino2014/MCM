// 뉴스 발주 신호 수집 오케스트레이션. 네이버 뉴스 검색 → Haiku 분류 → facilities 매칭 → 적재.
// 2트랙: 회사명이 facilities(통합허가 대상)와 매칭되면 증설(트랙A, matched), 아니면 신설/신규 리드(트랙B, unmatched).
// DART collect.ts 의 facilities 매칭 패턴 재사용. source='news', news_stage='detailed'.

import crypto from "node:crypto";
import { getDb, rowsToObjects, withDbWrite, type PgDatabase } from "@/lib/db";
import { searchNews, type NewsItem } from "./naver-news-client";
import { classifyNewsDetailed, type NewsClassification } from "./news-classifier";
import { buildFacilityMatcher, type FacilityMatcher } from "./facility-matcher";
import { type IntelSignalGrade } from "./signal-extractor";
import { EMPTY_INDUSTRY_TAG, industryTagForFacility, type IndustryTag } from "./industry-rules";
import type { IntelIndustryItem } from "./intel-settings";
import { feedbackKey, formatFeedbackExamples, loadFeedbackBlocklist, loadFeedbackExamples } from "./intel-feedback";

function id(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(8).toString("hex")}`;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// 발주 신호 검색 키워드(설비투자·신증설 정황). 최신순 수집.
const KEYWORDS = [
  "공장 증설", "공장 신설", "생산시설 투자", "신규 공장 건설",
  "공장 착공", "증설 투자", "공장 신축", "생산라인 증설",
];
const NAVER_THROTTLE_MS = 200;
const HAIKU_THROTTLE_MS = 120;

// Haiku confidence → 신호 등급
const GRADE_BY_CONFIDENCE: Record<NewsClassification["confidence"], IntelSignalGrade> = {
  high: "confirmed",
  medium: "candidate",
  low: "monitoring",
};

export interface CollectNewsOptions {
  keywords?: string[];
  displayPerKeyword?: number; // 키워드당 검색 건수(1~200, 기본 30 — 100 초과는 API 페이지 분할). 테스트는 소량
  maxClassify?: number; // Haiku 분류 상한(비용·테스트 제어). 미지정=전량
  industries?: IntelIndustryItem[]; // 업종 태깅 후보군(설정). 미전달 시 태깅 생략
}

export interface CollectNewsResult {
  scanned: number; // 검색으로 모은 유니크 뉴스 수
  classified: number; // Haiku 분류한 뉴스 수
  failed: number; // 응답 미완료·JSON·원문 근거 검증 실패
  skipped: number; // 배경·검토 필요·비대상 판정
  signals: number; // isSignal=true (발주 신호) 수
  inserted: number; // 신규 저장
  matched: number; // facilities 매칭(증설=트랙A) 수
  newLead: number; // 미매칭(신설=트랙B 신규 리드) 수
  byGrade: Record<IntelSignalGrade, number>;
}

export async function collectNewsSignals(opts: CollectNewsOptions = {}): Promise<CollectNewsResult> {
  const db = await getDb();
  const keywords = opts.keywords?.length ? opts.keywords : KEYWORDS;
  const display = Math.min(Math.max(opts.displayPerKeyword ?? 30, 1), 200);
  const maxClassify = opts.maxClassify != null && opts.maxClassify >= 0 ? opts.maxClassify : Infinity;

  const result: CollectNewsResult = {
    scanned: 0, classified: 0, failed: 0, skipped: 0, signals: 0, inserted: 0, matched: 0, newLead: 0,
    byGrade: { confirmed: 0, candidate: 0, monitoring: 0, excluded: 0 },
  };

  // 1) facilities 매칭 모집단 — 공용 매처(법인격·사이트 접미사·음차·별칭 대응)
  const matcher = await buildFacilityMatcher(db);

  // 2) 키워드별 최신순 검색 → 유니크(link) 뉴스 수집. 기수집 link 는 Haiku 전에 제외(야간 배치
  //    반복 실행 시 같은 기사 중복 분류 방지 — 비용 절감).
  const seen = new Set(
    rowsToObjects(await db.exec(`SELECT external_id FROM intel_signals WHERE source = 'news'`)).map((r) =>
      String(r.external_id)
    )
  );
  const byLink = new Map<string, NewsItem>();
  for (const kw of keywords) {
    try {
      const { items } = await searchNews(kw, { display, sort: "date" });
      for (const it of items) if (it.link && !seen.has(it.link) && !byLink.has(it.link)) byLink.set(it.link, it);
    } catch {
      // 개별 키워드 실패는 건너뜀
    }
    await sleep(NAVER_THROTTLE_MS);
  }
  const news = [...byLink.values()];
  result.scanned = news.length;

  // 3)~4) Haiku 분류 → 적재(기간 다시 수집과 공용)
  await classifyAndStoreNews(db, news, { industries: opts.industries, maxClassify }, result, { matcher });

  const nowIso = new Date().toISOString();
  await withDbWrite(async (wdb) => {
    await wdb.run(
      `INSERT INTO intel_collect_state (source, last_run_at, last_cursor, updated_at)
       VALUES ('news',$1,$1,$1)
       ON CONFLICT (source) DO UPDATE SET last_run_at = EXCLUDED.last_run_at, updated_at = EXCLUDED.updated_at`,
      [nowIso]
    );
  });

  return result;
}

/** 분류 문맥 — 기간 다시 수집처럼 여러 묶음을 처리할 때 매처·few-shot 을 한 번만 만든다. */
export interface NewsClassifyContext {
  matcher?: FacilityMatcher;
  feedbackBlock?: string;
  /** 분류 100건마다 진행 상황 콜백(긴 다시 수집 로그용) */
  onClassified?: (result: CollectNewsResult) => void;
}

/**
 * 뉴스 묶음을 Haiku 로 분류해 신호만 적재한다 — 야간 수집(collectNewsSignals)과 기간 다시 수집이 공용.
 * result 에 누적 집계한다. news 는 이미 기수집 link 를 걸러낸 목록이어야 한다.
 */
export async function classifyAndStoreNews(
  db: PgDatabase,
  news: NewsItem[],
  opts: { industries?: IntelIndustryItem[]; maxClassify?: number },
  result: CollectNewsResult,
  ctx: NewsClassifyContext = {}
): Promise<void> {
  // Haiku 분류 → 신호만 선별 + 회사명 매칭 + 업종 태깅(매칭이면 facilities 마스터 우선)
  // 삭제 피드백 few-shot: 최근 삭제 사례를 "이런 것은 false" 실례로 프롬프트에 주입(배치당 1회 로드)
  const feedbackBlock = ctx.feedbackBlock ?? formatFeedbackExamples(await loadFeedbackExamples(db, "news"));
  const matcher = ctx.matcher ?? (await buildFacilityMatcher(db));
  const maxClassify = opts.maxClassify ?? Infinity;
  interface Prepared { it: NewsItem; cls: NewsClassification; facilityId: string | null; tag: IndustryTag }
  const prepared: Prepared[] = [];
  for (const it of news) {
    if (result.classified >= maxClassify) break;
    if (ctx.onClassified && result.classified > 0 && result.classified % 100 === 0) ctx.onClassified(result);
    const classification = await classifyNewsDetailed(it.title, it.description, opts.industries, feedbackBlock,
      { inputKind: "search_excerpt", publishedAt: it.pubDate });
    result.classified++;
    await sleep(HAIKU_THROTTLE_MS);
    const cls = classification.classification;
    if (classification.status === "failed" || !cls) { result.failed++; continue; }
    if (!cls.isSignal) { result.skipped++; continue; }
    result.signals++;
    // 회사명 → facilities 매칭(조달대행 기관 제외는 매처 내부에서 처리)
    const facilityId = matcher.matchName(cls.companyName)?.facilityId ?? null;
    const tag: IndustryTag = facilityId
      ? await industryTagForFacility(db, facilityId)
      : opts.industries?.length
        ? { industry: cls.industry, relevance: cls.industryRelevance, note: cls.relevanceNote }
        : EMPTY_INDUSTRY_TAG;
    prepared.push({ it, cls, facilityId, tag });
  }

  // upsert (source='news', news_stage='detailed')
  const nowIso = new Date().toISOString();
  await withDbWrite(async (wdb) => {
    // 사용자가 사유와 함께 삭제한 신호는 재수집하지 않는다(intel_signal_feedback)
    const blocklist = await loadFeedbackBlocklist(wdb);
    for (const p of prepared) {
      if (blocklist.has(feedbackKey("news", p.it.link))) continue;
      // 검색 발췌만으로 확정 신호를 만들지 않는다. 분류기 외에도 저장 경계에서 제한한다.
      const grade = p.cls.confidence === "high" ? "candidate" : GRADE_BY_CONFIDENCE[p.cls.confidence];
      const matched = !!p.facilityId;
      const raw = JSON.stringify({
        press: p.it.press, originalLink: p.it.originalLink, description: p.it.description,
        classification: p.cls,
      });
      const signalId = id("isig");
      const ins = rowsToObjects(
        await wdb.exec(
          `INSERT INTO intel_signals
             (signal_id, source, external_id, company_name, report_name, signal_type, signal_grade,
              disclosed_at, url, raw_json, summary, press, news_stage,
              facility_id, match_status, match_type, status,
              industry, industry_relevance, relevance_note, created_at, updated_at)
           VALUES ($1,'news',$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,'detailed',$12,$13,'direct','new',$14,$15,$16,$17,$17)
           ON CONFLICT (tenant_id, source, external_id) DO NOTHING
           RETURNING signal_id`,
          [
            signalId, p.it.link, p.cls.companyName, p.it.title, p.cls.signalType, grade,
            p.it.pubDate || null, p.it.link, raw, p.cls.summary, p.it.press,
            p.facilityId, matched ? "matched" : "unmatched",
            p.tag.industry, p.tag.relevance, p.tag.note, nowIso,
          ]
        )
      );
      if (!ins.length) continue;
      result.inserted++;
      result.byGrade[grade]++;
      if (matched) result.matched++;
      else result.newLead++;
      // 확정(high) + 대상 업종 유관(none/low 제외) 신호만 alerts 고지
      if (grade === "confirmed" && p.tag.relevance !== "none" && p.tag.relevance !== "low") {
        await wdb.run(
          `INSERT INTO alerts (severity, source, code, title, body, payload_json, created_at)
           VALUES ('info','intel','news-signal',$1,$2,$3::jsonb,$4)`,
          [
            `${p.cls.companyName ?? "미상"} · ${p.cls.signalType === "new_site" ? "신설" : p.cls.signalType === "expansion" ? "증설" : "투자"} 뉴스`,
            p.cls.summary ?? p.it.title,
            JSON.stringify({ signalId, facilityId: p.facilityId, signalType: p.cls.signalType, grade, track: matched ? "A" : "B" }),
            nowIso,
          ]
        );
      }
    }
  });
}

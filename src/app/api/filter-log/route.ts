import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// /api/filter-log — سجل قرارات الفلترة + صحة البوت الحية
// يجمع /api/filter_stats (آخر 100 قرار + إحصاءات) و /ready (الاتصال والإصدار)
// كاش ذاكرة 10 ثوانٍ حتى لا يُقصف البوت مع تحديث الواجهة المتكرر.
const SERVICE_URL = (process.env.E3FY2_SERVICE_URL || "https://matchsehaa.duckdns.org/wabot").replace(/\/$/, "");

let cache: { at: number; payload: unknown } | null = null;
const TTL = 10_000;

async function jget(url: string, ms: number) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { cache: "no-store", signal: ctrl.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function GET() {
  if (cache && Date.now() - cache.at < TTL) {
    return NextResponse.json(cache.payload);
  }
  const [stats, ready] = await Promise.all([
    jget(`${SERVICE_URL}/api/filter_stats`, 15000),
    jget(`${SERVICE_URL}/ready`, 8000),
  ]);
  const payload = {
    fetchedAt: new Date().toISOString(),
    reachable: Boolean(stats || ready),
    ready: ready
      ? {
          botConnected: ready.bot_connected ?? null,
          dbConnected: ready.db_connected ?? null,
          activeWatchers: ready.active_watchers ?? null,
          gitCommit: ready.git_commit ?? null,
        }
      : null,
    filter: stats
      ? {
          version: stats.filter_version ?? null,
          enabled: stats.filter_enabled ?? null,
          threshold: stats.ai_threshold ?? null,
          ai: stats.ai_classifier
            ? {
                calls: stats.ai_classifier.calls ?? 0,
                accepts: stats.ai_classifier.accepts ?? 0,
                rejects: stats.ai_classifier.rejects ?? 0,
                errors: stats.ai_classifier.errors ?? 0,
              }
            : null,
          dedup: stats.semantic_dedup
            ? {
                totalSeen: stats.semantic_dedup.total_seen ?? 0,
                duplicates: stats.semantic_dedup.total_duplicates ?? 0,
              }
            : null,
          db: stats.db_stats
            ? {
                total: stats.db_stats.total ?? 0,
                accepts: stats.db_stats.accepts ?? 0,
                rejects: stats.db_stats.rejects ?? 0,
              }
            : null,
        }
      : null,
    decisions: Array.isArray(stats?.decisions)
      ? stats.decisions.slice(0, 50).map((d: Record<string, unknown>) => ({
          id: d.id,
          preview: d.text_preview ?? "",
          decision: d.decision ?? "",
          category: d.category ?? "",
          confidence: typeof d.confidence === "number" ? d.confidence : 0,
          createdAt: typeof d.created_at === "number" ? d.created_at : 0,
        }))
      : [],
  };
  cache = { at: Date.now(), payload };
  return NextResponse.json(payload);
}

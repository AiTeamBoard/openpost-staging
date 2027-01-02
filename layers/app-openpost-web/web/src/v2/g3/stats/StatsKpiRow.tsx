/* Top 4 KPI summary cards responding live to the active filters. */
import * as React from "react";
import { Eye, Heart, Layers, Users } from "lucide-react";
import type { StatsKpis } from "@/v2/statsAnalytics";
import { DeltaBadge, fmtNum, fmtPct } from "./shared";

function KpiCard({
  icon: Icon,
  label,
  value,
  delta,
  deltaSuffix,
  children,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  value: string;
  delta?: number | null;
  deltaSuffix?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col justify-between rounded-xl border bg-card p-4">
      <div className="flex items-center justify-between gap-2 text-xs font-medium text-muted-foreground">
        <span>{label}</span>
        <Icon className="h-4 w-4 shrink-0" aria-hidden />
      </div>
      <div className="mt-2 flex flex-wrap items-baseline gap-2">
        <span className="text-2xl font-bold tracking-tight tabular-nums">{value}</span>
        {delta !== null && delta !== undefined && <DeltaBadge value={delta} suffix={deltaSuffix} />}
      </div>
      <div className="mt-2 space-y-0.5 text-xs text-muted-foreground">{children}</div>
    </div>
  );
}

export function StatsKpiRow({ kpis }: { kpis: StatsKpis }) {
  const reactionsParts = [
    `${fmtNum(kpis.likesTotal)} лайк.`,
    `${fmtNum(kpis.commentsTotal)} комм.`,
    `${fmtNum(kpis.sharesTotal)} реп.`,
    ...(kpis.savesTotal > 0 ? [`${fmtNum(kpis.savesTotal)} сохр.`] : []),
  ];

  return (
    <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <KpiCard icon={Eye} label="Общий охват (просмотры)" value={fmtNum(kpis.totalReach)} delta={kpis.reachDeltaPct} deltaSuffix="%">
        <p>
          Медиана на пост: <strong className="font-medium text-foreground tabular-nums">{fmtNum(kpis.medianReach)}</strong> · {kpis.measuredPosts} из{" "}
          {kpis.totalPosts} с цифрами
        </p>
        <p className="text-[11px]">Сумма просмотров постов без дедупликации зрителей</p>
      </KpiCard>

      <KpiCard icon={Users} label="Подписчики каналов" value={fmtNum(kpis.subscribersTotal)} delta={kpis.subscribersDelta}>
        <p>
          Замерено <strong className="font-medium text-foreground tabular-nums">{kpis.measuredAccounts}</strong> из {kpis.totalAccounts} наших активных каналов
        </p>
        <p className="text-[11px]">Чужие площадки не считаются; pull_count и др. — отдельно</p>
      </KpiCard>

      <KpiCard icon={Heart} label="Вовлечённость (реакции)" value={fmtNum(kpis.engagementTotal)}>
        <p>
          Медианный ER: <strong className="font-medium text-foreground tabular-nums">{fmtPct(kpis.medianErPct)}</strong>
        </p>
        <p className="truncate text-[11px]">{reactionsParts.join(" · ")}</p>
      </KpiCard>

      <KpiCard icon={Layers} label="Посты и действия" value={fmtNum(kpis.totalPosts)}>
        <p className="flex flex-wrap items-center gap-1.5">
          <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] font-medium text-emerald-900 dark:bg-emerald-950/80 dark:text-emerald-200 tabular-nums">
            ↑ {kpis.betterCount} лучше
          </span>
          <span className="rounded bg-red-100 px-1.5 py-0.5 text-[11px] font-medium text-red-900 dark:bg-red-950/80 dark:text-red-200 tabular-nums">
            ↓ {kpis.worseCount} хуже
          </span>
          {kpis.usualCount > 0 && <span className="text-[11px] tabular-nums">{kpis.usualCount} обычно</span>}
        </p>
        <p className="text-[11px]">
          {kpis.clicksTotal !== null || kpis.followsTotal !== null
            ? `Клики: ${fmtNum(kpis.clicksTotal)} · Подписки с постов: ${fmtNum(kpis.followsTotal)}`
            : kpis.avgWatchSecMedian !== null
              ? `Медиана просмотра видео: ${kpis.avgWatchSecMedian.toFixed(1)} с`
              : "Клики и подписки с постов не переданы"}
        </p>
      </KpiCard>
    </div>
  );
}

/* Content plan schedule helpers: human wording and dates in the project timezone. */
import type { PlanSchedule } from "./api";

/** 1 = Mon … 7 = Sun (PlanSchedule.weekdays). */
export const WEEKDAYS: Array<{ value: number; short: string; plural: string }> = [
  { value: 1, short: "Пн", plural: "понедельникам" },
  { value: 2, short: "Вт", plural: "вторникам" },
  { value: 3, short: "Ср", plural: "средам" },
  { value: 4, short: "Чт", plural: "четвергам" },
  { value: 5, short: "Пт", plural: "пятницам" },
  { value: 6, short: "Сб", plural: "субботам" },
  { value: 7, short: "Вс", plural: "воскресеньям" },
];

/** «по понедельникам в 10:00», «по будням в 09:30», «каждый месяц 5-го в 12:00». */
export function describeSchedule(schedule: PlanSchedule | null, cron: string): string {
  if (!schedule) return `свой cron: ${cron}`;
  const at = `в ${schedule.time}`;
  switch (schedule.frequency) {
    case "daily":
      return `каждый день ${at}`;
    case "weekly": {
      const days = [...(schedule.weekdays ?? [])].sort((a, b) => a - b);
      if (days.length === 7) return `каждый день ${at}`;
      if (days.join() === "1,2,3,4,5") return `по будням ${at}`;
      if (days.join() === "6,7") return `по выходным ${at}`;
      if (days.length === 1) return `по ${WEEKDAYS[days[0] - 1]?.plural ?? "?"} ${at}`;
      return `${days.map((d) => WEEKDAYS[d - 1]?.short.toLowerCase() ?? "?").join(", ")} ${at}`;
    }
    case "monthly":
      return `каждый месяц, ${schedule.monthDay ?? 1}-го числа ${at}`;
    default:
      return cron;
  }
}

function safeTz(timeZone: string | undefined): string | undefined {
  if (!timeZone) return undefined;
  try {
    new Intl.DateTimeFormat("ru-RU", { timeZone });
    return timeZone;
  } catch {
    return undefined;
  }
}

/** «пн 07.12 10:00» in the given timezone (project timezone: plan times are set in it). */
export function formatRun(iso: string | null | undefined, timeZone?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const parts = new Intl.DateTimeFormat("ru-RU", {
    timeZone: safeTz(timeZone),
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("weekday").replace(".", "")} ${get("day")}.${get("month")} ${get("hour")}:${get("minute")}`;
}

/* Small date helper for post growth chart labels. */
import { DAY_MS } from "@/v2/statsAnalytics";

export function daysSinceLabel(publishedAt: string, measuredAt: string): string {
  const days = Math.max(0, Math.round((Date.parse(measuredAt) - Date.parse(publishedAt)) / DAY_MS));
  return `${days} д`;
}

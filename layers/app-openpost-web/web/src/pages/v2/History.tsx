// Screen 9 «История версий» (/project/:projectId/publication/:publicationId/variant/:variantId/history). Implementation: src/v2/g2/HistoryScreen.tsx.
import type { V2ServerProps } from "@/v2/V2Page";
import { HistoryScreenPage } from "@/v2/g2/HistoryScreen";

export default function History(props: V2ServerProps) {
  return <HistoryScreenPage server={props} />;
}

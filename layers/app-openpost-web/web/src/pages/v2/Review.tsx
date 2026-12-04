// Screen 7 «Согласование» (/project/:projectId/review). Implementation: src/v2/g2/ReviewQueue.tsx.
import type { V2ServerProps } from "@/v2/V2Page";
import { ReviewQueuePage } from "@/v2/g2/ReviewQueue";

export default function Review(props: V2ServerProps) {
  return <ReviewQueuePage server={props} />;
}

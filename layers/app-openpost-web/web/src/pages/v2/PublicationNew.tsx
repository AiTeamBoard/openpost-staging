// «Пост вручную» (/project/:projectId/publication/new). Implementation: src/v2/g2/NewPublication.tsx.
import type { V2ServerProps } from "@/v2/V2Page";
import { NewPublicationPage } from "@/v2/g2/NewPublication";

export default function PublicationNew(props: V2ServerProps) {
  return <NewPublicationPage server={props} />;
}

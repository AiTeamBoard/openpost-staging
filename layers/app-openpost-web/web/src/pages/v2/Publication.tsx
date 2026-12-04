// Screen 8 «Редактор публикации» (/project/:projectId/publication/:publicationId/variant/:variantId). Implementation: src/v2/g2/PublicationEditor.tsx.
import type { V2ServerProps } from "@/v2/V2Page";
import { PublicationEditorPage } from "@/v2/g2/PublicationEditor";

export default function Publication(props: V2ServerProps) {
  return <PublicationEditorPage server={props} />;
}

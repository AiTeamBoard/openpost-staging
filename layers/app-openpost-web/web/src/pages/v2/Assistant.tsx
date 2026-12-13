// «Ассистент» — the same chat as the panel on the right of every screen, full width (own address /assistant,
// routes.assistant). The chat is adminizer's own module (v2/assistant/AgentView); this screen only gives it a page.
// The assistant acts with the person's own rights and never approves — that stays with the human in «На согласовании».
import { V2Page, type V2ServerProps } from "@/v2/V2Page";
import { AgentView, useAssistantAgent } from "@/v2/assistant/AgentView";

export default function Assistant(props: V2ServerProps) {
  const { state, retry } = useAssistantAgent(true);
  return (
    <V2Page server={props} title="Ассистент" padded={false} assistant={false}>
      <div className="h-full min-h-0">
        <AgentView state={state} retry={retry} layout="page" />
      </div>
    </V2Page>
  );
}

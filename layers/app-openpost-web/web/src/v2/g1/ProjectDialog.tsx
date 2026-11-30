import * as React from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { blankToNull, gql, PROJECT_FIELDS, readError, type ProjectInput, type ProjectRow } from "./api";
import { Field, FormError, TimezoneInput } from "./ui";

export const AGENT_PROMPT_HINT =
  "Тон и голос бренда, аудитория, о чём писать и о чём нельзя, запреты (эмодзи, обещания скидок, конкуренты), обязательные хэштеги и подписи.";

function defaultTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/Moscow";
  } catch {
    return "Europe/Moscow";
  }
}

export interface ProjectDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** null = create. */
  project: ProjectRow | null;
  onSaved: (project: ProjectRow) => void;
}

/** «+ Проект» / «Изменить проект»: название, таймзона, описание, промпт агента. */
export function ProjectDialog({ open, onOpenChange, project, onSaved }: ProjectDialogProps) {
  const [name, setName] = React.useState("");
  const [timezone, setTimezone] = React.useState("Europe/Moscow");
  const [description, setDescription] = React.useState("");
  const [agentPrompt, setAgentPrompt] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<unknown>(null);

  React.useEffect(() => {
    if (!open) return;
    setName(project?.name ?? "");
    setTimezone(project?.timezone ?? defaultTimezone());
    setDescription(project?.description ?? "");
    setAgentPrompt(project?.agentPrompt ?? "");
    setError(null);
  }, [open, project]);

  const badField = error ? readError(error).field : null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    const input: ProjectInput = {
      name: name.trim(),
      timezone: timezone.trim() || "UTC",
      description: blankToNull(description),
      agentPrompt: blankToNull(agentPrompt),
    };
    try {
      const saved = project
        ? (await gql<{ updateProject: ProjectRow }>(
            `mutation G1UpdateProject($id: Int!, $input: ProjectInput!) { updateProject(id: $id, input: $input) { ${PROJECT_FIELDS} } }`,
            { id: project.id, input },
          )).updateProject
        : (await gql<{ createProject: ProjectRow }>(
            `mutation G1CreateProject($input: ProjectInput!) { createProject(input: $input) { ${PROJECT_FIELDS} } }`,
            { input },
          )).createProject;
      onSaved(saved);
      onOpenChange(false);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{project ? "Изменить проект" : "Новый проект"}</DialogTitle>
            <DialogDescription>Описание и промпт агента можно заполнить позже в настройках проекта.</DialogDescription>
          </DialogHeader>
          <Field label="Название" htmlFor="project-name">
            <Input id="project-name" value={name} onChange={(e) => setName(e.target.value)} required autoFocus aria-invalid={badField === "name" || undefined} />
          </Field>
          <Field label="Таймзона" htmlFor="project-tz" hint="В ней считаются расписания контент-планов и время публикаций.">
            <TimezoneInput id="project-tz" value={timezone} onChange={setTimezone} invalid={badField === "timezone"} />
          </Field>
          <Field label="Описание" htmlFor="project-description">
            <Textarea id="project-description" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Ресторан итальянской кухни в центре Казани" />
          </Field>
          <Field label="Промпт агента" htmlFor="project-prompt" hint={AGENT_PROMPT_HINT}>
            <Textarea id="project-prompt" rows={5} value={agentPrompt} onChange={(e) => setAgentPrompt(e.target.value)} />
          </Field>
          <FormError error={error} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              Отмена
            </Button>
            <Button type="submit" disabled={busy || !name.trim()}>
              {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}
              {project ? "Сохранить" : "Создать проект"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

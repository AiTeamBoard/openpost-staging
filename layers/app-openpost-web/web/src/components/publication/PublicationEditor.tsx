import React, { useRef, useState } from "react";
import { useProjects } from "@/contexts/ProjectsContext";
import { Publication, PublicationVersion, Channel, Category, CHANNEL_CONFIG } from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { X, Trash2, Plus } from "lucide-react";
import { format } from "date-fns";
import RichTextEditor from "./RichTextEditor";

interface PublicationEditorProps {
  projectId: string;
  channels: Channel[];
  categories: Category[];
  publication: Publication | null;
  selectedDate: Date;
  onClose: () => void;
}

interface VersionDraft {
  id: string;
  channelId: string;
  text: string;
  date: string;
  time: string;
  mediaUrls: string[];
}

const EMPTY_RUBRIC_VALUE = "__none__";

const PublicationEditor = ({
  projectId,
  channels,
  categories,
  publication,
  selectedDate,
  onClose,
}: PublicationEditorProps) => {
  const { addPublication, updatePublication, deletePublication, uploadVariantMedia, removeVariantMedia } = useProjects();
  const isEdit = !!publication;

  const defaultDate = format(selectedDate, "yyyy-MM-dd");
  const defaultTime = "12:00";

  const initVersions = (): VersionDraft[] => {
    if (publication && publication.versions.length > 0) {
      return publication.versions.map(v => ({
        id: v.id,
        channelId: v.channelId,
        text: v.text,
        date: format(new Date(v.scheduledAt), "yyyy-MM-dd"),
        time: format(new Date(v.scheduledAt), "HH:mm"),
        mediaUrls: v.mediaUrls ?? [],
      }));
    }
    return [{
      id: `v-${Date.now()}`,
      channelId: channels[0]?.id || "",
      text: "",
      date: defaultDate,
      time: defaultTime,
      mediaUrls: [],
    }];
  };

  const [versions, setVersions] = useState<VersionDraft[]>(initVersions);
  const [firstComment, setFirstComment] = useState(publication?.firstComment || "");
  const [rubricId, setRubricId] = useState<string>(publication?.rubricId || EMPTY_RUBRIC_VALUE);
  const [activeVersionIdx, setActiveVersionIdx] = useState(0);
  const [isUploadingMedia, setIsUploadingMedia] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const usedChannelIds = versions.map(v => v.channelId);
  const availableChannels = channels.filter(ch => !usedChannelIds.includes(ch.id));

  const addVersion = () => {
    if (availableChannels.length === 0) return;
    const newVersion: VersionDraft = {
      id: `v-${Date.now()}`,
      channelId: availableChannels[0].id,
      text: versions[0]?.text || "",
      date: defaultDate,
      time: defaultTime,
      mediaUrls: [],
    };
    setVersions(prev => [...prev, newVersion]);
    setActiveVersionIdx(versions.length);
  };

  const removeVersion = (idx: number) => {
    if (versions.length <= 1) return;
    setVersions(prev => prev.filter((_, i) => i !== idx));
    setActiveVersionIdx(Math.max(0, activeVersionIdx >= idx ? activeVersionIdx - 1 : activeVersionIdx));
  };

  const updateVersion = (idx: number, updates: Partial<VersionDraft>) => {
    setVersions(prev => prev.map((v, i) => i === idx ? { ...v, ...updates } : v));
  };

  const buildPub = (status: Publication["status"]): Publication => {
    const pubVersions: PublicationVersion[] = versions.map(v => ({
      id: v.id,
      channelId: v.channelId,
      text: v.text,
      scheduledAt: status === "waiting" ? new Date().toISOString() : new Date(`${v.date}T${v.time}`).toISOString(),
      mediaUrls: v.mediaUrls,
    }));

    const normalizedRubricId = rubricId === EMPTY_RUBRIC_VALUE ? null : rubricId;

    return {
      id: publication?.id || `pub-${Date.now()}`,
      versions: pubVersions,
      status,
      rubricId: normalizedRubricId,
      firstComment: firstComment || undefined,
      mediaUrls: Array.from(new Set(pubVersions.flatMap((version) => version.mediaUrls ?? []))),
    };
  };

  const save = (status: Publication["status"]) => {
    const pub = buildPub(status);
    if (isEdit) updatePublication(projectId, pub.id, pub);
    else addPublication(projectId, pub);
    onClose();
  };

  const handleDelete = () => {
    if (publication) {
      deletePublication(projectId, publication.id);
      onClose();
    }
  };

  const activeVersion = versions[activeVersionIdx];
  const activeChannel = channels.find(ch => ch.id === activeVersion?.channelId);
  const maxChars = activeChannel ? CHANNEL_CONFIG[activeChannel.type].maxChars : 4096;
  const activeVersionId = activeVersion?.id ?? "";
  const canUploadMedia = isEdit && /^\d+$/.test(activeVersionId);

  const handleSelectMediaClick = () => {
    if (!canUploadMedia || isUploadingMedia) {
      return;
    }

    fileInputRef.current?.click();
  };

  const handleMediaUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";

    if (!file || !activeVersion || !canUploadMedia) {
      return;
    }

    setIsUploadingMedia(true);
    const mediaUrl = await uploadVariantMedia(activeVersion.id, file);
    setIsUploadingMedia(false);

    if (!mediaUrl) {
      return;
    }

    setVersions((prev) =>
      prev.map((version, index) =>
        index === activeVersionIdx
          ? {
              ...version,
              mediaUrls: version.mediaUrls.includes(mediaUrl)
                ? version.mediaUrls
                : [...version.mediaUrls, mediaUrl],
            }
          : version
      )
    );
  };

  const handleMediaDelete = async (mediaUrl: string) => {
    if (!activeVersion || !canUploadMedia) {
      return;
    }

    const isRemoved = await removeVariantMedia(activeVersion.id, mediaUrl);
    if (!isRemoved) {
      return;
    }

    setVersions((prev) =>
      prev.map((version, index) =>
        index === activeVersionIdx
          ? {
              ...version,
              mediaUrls: version.mediaUrls.filter((url) => url !== mediaUrl),
            }
          : version
      )
    );
  };

  const activeVersionMediaUrls = activeVersion?.mediaUrls ?? [];

  return (
    <>
      <div className="fixed inset-0 bg-foreground/20 z-40 animate-fade-in" onClick={onClose} />
      <div className="fixed top-0 right-0 bottom-0 w-full max-w-lg bg-card border-l z-50 animate-slide-in-right flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b">
          <h3 className="font-semibold text-foreground text-sm">
            {isEdit ? "Редактирование" : "Новая публикация"}
          </h3>
          <Button variant="ghost" size="icon" className="h-7 w-7" onClick={onClose}>
            <X className="h-4 w-4" />
          </Button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* Rubric */}
          <div className="space-y-1.5">
            <Label className="text-xs">Рубрика</Label>
            <Select value={rubricId} onValueChange={setRubricId}>
              <SelectTrigger className="h-9 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={EMPTY_RUBRIC_VALUE}>Без рубрики</SelectItem>
                {categories.map((category) => (
                  <SelectItem key={category.id} value={category.id}>
                    {category.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Version tabs */}
          <div className="space-y-2">
            <Label className="text-xs">Версии публикации</Label>
            <div className="flex flex-wrap gap-1.5">
              {versions.map((v, idx) => {
                const ch = channels.find(c => c.id === v.channelId);
                return (
                  <button
                    key={v.id}
                    onClick={() => setActiveVersionIdx(idx)}
                    className={`flex items-center gap-1 px-2.5 py-1.5 rounded-md border text-xs transition-colors ${
                      activeVersionIdx === idx
                        ? "bg-primary/10 border-primary text-primary"
                        : "bg-card border-border text-muted-foreground hover:border-primary/40"
                    }`}
                  >
                    {ch ? `${CHANNEL_CONFIG[ch.type].shortLabel} ${ch.name}` : "—"}
                    {versions.length > 1 && (
                      <span
                        onClick={(e) => { e.stopPropagation(); removeVersion(idx); }}
                        className="ml-1 hover:text-destructive"
                      >
                        <X className="h-3 w-3" />
                      </span>
                    )}
                  </button>
                );
              })}
              {availableChannels.length > 0 && (
                <button
                  onClick={addVersion}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-dashed border-border text-xs text-muted-foreground hover:border-primary/40 hover:text-foreground transition-colors"
                >
                  <Plus className="h-3 w-3" />
                  Версия
                </button>
              )}
            </div>
          </div>

          {activeVersion && (
            <>
              {/* Channel selector for active version */}
              <div className="space-y-1.5">
                <Label className="text-xs">Канал</Label>
                <Select
                  value={activeVersion.channelId}
                  onValueChange={(val) => updateVersion(activeVersionIdx, { channelId: val })}
                >
                  <SelectTrigger className="h-9 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {channels.map(ch => {
                      const usedByOther = usedChannelIds.includes(ch.id) && ch.id !== activeVersion.channelId;
                      return (
                        <SelectItem key={ch.id} value={ch.id} disabled={usedByOther}>
                          {CHANNEL_CONFIG[ch.type].shortLabel} — {ch.name}
                          {usedByOther && " (занят)"}
                        </SelectItem>
                      );
                    })}
                  </SelectContent>
                </Select>
                {activeChannel && (
                  <p className="text-[10px] text-muted-foreground">
                    Лимит: {CHANNEL_CONFIG[activeChannel.type].maxChars} символов
                  </p>
                )}
              </div>

              {/* Rich text */}
              <div className="space-y-1.5">
                <Label className="text-xs">Текст</Label>
                <RichTextEditor
                  content={activeVersion.text}
                  onChange={(html) => updateVersion(activeVersionIdx, { text: html })}
                  placeholder={`Текст для ${activeChannel?.name || "канала"}...`}
                  maxChars={maxChars}
                />
              </div>

              {/* Date & Time for this version */}
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label className="text-xs">Дата отправки</Label>
                  <Input
                    type="date"
                    value={activeVersion.date}
                    onChange={(e) => updateVersion(activeVersionIdx, { date: e.target.value })}
                    className="h-9 text-xs"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs">Время</Label>
                  <Input
                    type="time"
                    value={activeVersion.time}
                    onChange={(e) => updateVersion(activeVersionIdx, { time: e.target.value })}
                    className="h-9 text-xs"
                  />
                </div>
              </div>
            </>
          )}

          {/* First comment */}
          <div className="space-y-1.5">
            <Label className="text-xs">Первый комментарий</Label>
            <Textarea
              rows={2}
              value={firstComment}
              onChange={(e) => setFirstComment(e.target.value)}
              placeholder="Опционально..."
              className="text-xs"
            />
          </div>

          {/* Media */}
          <div className="space-y-1.5">
            <Label className="text-xs">Медиа</Label>
            <input
              ref={fileInputRef}
              type="file"
              className="hidden"
              onChange={handleMediaUpload}
            />
            <Button
              variant="outline"
              size="sm"
              className="w-full"
              onClick={handleSelectMediaClick}
              disabled={!canUploadMedia || isUploadingMedia}
            >
              <Plus className="h-3.5 w-3.5 mr-1" />
              {isUploadingMedia ? "Загрузка..." : "Добавить файл"}
            </Button>
            {!canUploadMedia && (
              <p className="text-[10px] text-muted-foreground">
                Для загрузки медиа сначала сохраните публикацию, чтобы версии получили ID в бэкенде.
              </p>
            )}
            {activeVersionMediaUrls.length > 0 && (
              <div className="space-y-2 pt-1">
                {activeVersionMediaUrls.map((mediaUrl, index) => {
                  const isImage = mediaUrl.startsWith("data:image/");
                  return (
                    <div key={`${mediaUrl}-${index}`} className="rounded-md border p-2 space-y-2">
                      {isImage && (
                        <img
                          src={mediaUrl}
                          alt={`media-${index + 1}`}
                          className="w-full h-32 object-cover rounded"
                        />
                      )}
                      <div className="flex items-center justify-between gap-2">
                        <a
                          href={mediaUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[11px] text-primary truncate"
                        >
                          Файл {index + 1}
                        </a>
                        {canUploadMedia && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-6 px-2 text-[11px]"
                            onClick={() => void handleMediaDelete(mediaUrl)}
                          >
                            Удалить
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="border-t px-4 py-3 space-y-2">
          <div className="flex gap-2">
            <Button variant="outline" size="sm" className="flex-1" onClick={() => save("draft")}>
              Черновик
            </Button>
            <Button size="sm" className="flex-1" onClick={() => save("scheduled")}>
              Запланировать
            </Button>
            <Button variant="secondary" size="sm" onClick={() => save("waiting")}>
              Сейчас
            </Button>
          </div>
          {isEdit && (
            <Button variant="destructive" size="sm" className="w-full" onClick={handleDelete}>
              <Trash2 className="h-3.5 w-3.5 mr-1" />
              Удалить
            </Button>
          )}
        </div>
      </div>
    </>
  );
};

export default PublicationEditor;

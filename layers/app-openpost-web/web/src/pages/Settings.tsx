import React, { useEffect, useState } from "react";
import { AppProviders } from "@/components/AppProviders";
import { AuthUser } from "@/contexts/AuthContext";
import { DashboardQueryResponse, useProjects } from "@/contexts/ProjectsContext";
import { navigate } from "@/lib/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { ArrowLeft, PenSquare, Plus, Trash2, X } from "lucide-react";
import { Channel, ChannelType, CHANNEL_CONFIG } from "@/types";

interface SettingsPageProps {
  user: AuthUser;
  dashboard: DashboardQueryResponse;
  projectId: string;
}

const TIMEZONES = ["Europe/Moscow", "Europe/Kiev", "Europe/London", "America/New_York", "America/Los_Angeles", "Asia/Tokyo", "Asia/Dubai"];
const CHANNEL_TYPES: ChannelType[] = ["telegram", "vk", "twitter", "facebook", "webhook"];

const SettingsBody = ({ projectId }: { projectId: string }) => {
  const { projects, updateProject, deleteProject } = useProjects();
  const project = projects.find((p) => p.id === projectId);

  const [name, setName] = useState(project?.name || "");
  const [timezone, setTimezone] = useState(project?.timezone || "Europe/Moscow");
  const [channelModalOpen, setChannelModalOpen] = useState(false);
  const [newChannelType, setNewChannelType] = useState<ChannelType>("telegram");
  const [newChannelName, setNewChannelName] = useState("");
  const [newChannelToken, setNewChannelToken] = useState("");
  const [editingChannel, setEditingChannel] = useState<Channel | null>(null);
  const [editChannelType, setEditChannelType] = useState<ChannelType>("telegram");
  const [editChannelName, setEditChannelName] = useState("");
  const [editChannelToken, setEditChannelToken] = useState("");
  const [editChannelTokenTouched, setEditChannelTokenTouched] = useState(false);
  const [newCategory, setNewCategory] = useState("");

  useEffect(() => {
    if (!project) {
      return;
    }

    setName(project.name);
    setTimezone(project.timezone);
  }, [project]);

  if (!project) {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center gap-4 text-muted-foreground">
        <p>Проект не найден.</p>
        <Button variant="outline" size="sm" onClick={() => navigate("/")}>К проектам</Button>
      </div>
    );
  }

  const handleSave = async () => {
    await updateProject(project.id, { name: name.trim(), timezone });
  };

  const handleDeleteChannel = async (chId: string) => {
    await updateProject(project.id, { channels: project.channels.filter((c) => c.id !== chId) });
  };

  const handleAddChannel = async () => {
    if (!newChannelName.trim()) return;
    const ch: Channel = {
      id: `ch-${Date.now()}`,
      type: newChannelType,
      name: newChannelName.trim(),
      token: newChannelToken,
      tokenTouched: newChannelToken.trim().length > 0,
    };
    await updateProject(project.id, { channels: [...project.channels, ch] });
    setNewChannelName("");
    setNewChannelToken("");
    setChannelModalOpen(false);
  };

  const handleOpenEditChannel = (channel: Channel) => {
    setEditingChannel(channel);
    setEditChannelType(channel.type);
    setEditChannelName(channel.name);
    setEditChannelToken("");
    setEditChannelTokenTouched(false);
  };

  const handleUpdateChannel = async () => {
    if (!editingChannel || !editChannelName.trim()) return;

    const updatedChannel: Channel = {
      ...editingChannel,
      type: editChannelType,
      name: editChannelName.trim(),
      token: editChannelToken,
      tokenTouched: editChannelTokenTouched,
      hasStoredToken: editChannelTokenTouched
        ? editChannelToken.trim().length > 0
        : Boolean(editingChannel.hasStoredToken),
    };

    await updateProject(project.id, {
      channels: project.channels.map((channel) =>
        channel.id === editingChannel.id ? updatedChannel : channel
      ),
    });
    setEditingChannel(null);
  };

  const handleClearChannelToken = () => {
    setEditChannelToken("");
    setEditChannelTokenTouched(true);
  };

  const handleAddCategory = async () => {
    if (!newCategory.trim()) return;
    await updateProject(project.id, {
      categories: [...project.categories, { id: `cat-${Date.now()}`, name: newCategory.trim() }],
    });
    setNewCategory("");
  };

  const handleDeleteCategory = async (catId: string) => {
    await updateProject(project.id, { categories: project.categories.filter((c) => c.id !== catId) });
  };

  const handleDeleteProject = async () => {
    if (confirm("Удалить проект? Это действие необратимо.")) {
      await deleteProject(project.id);
      navigate("/");
    }
  };

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b bg-card">
        <div className="container flex h-14 items-center gap-3">
          <Button variant="ghost" size="sm" onClick={() => navigate(`/projects/${projectId}/calendar`)}>
            <ArrowLeft className="h-4 w-4 mr-1" />
            Назад
          </Button>
          <span className="font-semibold text-foreground text-sm">Настройки проекта</span>
        </div>
      </header>

      <main className="container py-8 max-w-xl space-y-8">
        <section className="space-y-4">
          <h3 className="text-sm font-semibold text-foreground uppercase tracking-wider">Основное</h3>
          <div className="space-y-3 p-4 border rounded-lg bg-card">
            <div className="space-y-2">
              <Label>Название</Label>
              <Input value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>Таймзона</Label>
              <Select value={timezone} onValueChange={setTimezone}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {TIMEZONES.map((tz) => <SelectItem key={tz} value={tz}>{tz}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <Button size="sm" onClick={handleSave}>Сохранить</Button>
          </div>
        </section>

        <section className="space-y-4">
          <h3 className="text-sm font-semibold text-foreground uppercase tracking-wider">Каналы</h3>
          <div className="p-4 border rounded-lg bg-card space-y-2">
            {project.channels.length === 0 && (
              <p className="text-sm text-muted-foreground">Нет подключённых каналов</p>
            )}
            {project.channels.map((ch) => (
              <div key={ch.id} className="flex items-center justify-between py-2 px-3 rounded-md bg-muted/50">
                <div>
                  <span className="text-xs font-medium text-muted-foreground">{CHANNEL_CONFIG[ch.type].label}</span>
                  <span className="mx-2 text-muted-foreground">·</span>
                  <span className="text-sm font-medium text-foreground">{ch.name}</span>
                  {ch.hasStoredToken && (
                    <>
                      <span className="mx-2 text-muted-foreground">·</span>
                      <span className="text-xs text-muted-foreground">Токен сохранён</span>
                    </>
                  )}
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7"
                    onClick={() => handleOpenEditChannel(ch)}
                    aria-label={`Редактировать канал ${ch.name}`}
                  >
                    <PenSquare className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7 text-destructive"
                    onClick={() => handleDeleteChannel(ch.id)}
                    aria-label={`Удалить канал ${ch.name}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            ))}
            <Button variant="outline" size="sm" onClick={() => setChannelModalOpen(true)}>
              <Plus className="h-3.5 w-3.5 mr-1" />
              Добавить
            </Button>
          </div>
        </section>

        <section className="space-y-4">
          <h3 className="text-sm font-semibold text-foreground uppercase tracking-wider">Рубрики</h3>
          <div className="p-4 border rounded-lg bg-card space-y-2">
            <div className="flex flex-wrap gap-2">
              {project.categories.map((cat) => (
                <span key={cat.id} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-muted text-sm text-foreground">
                  {cat.name}
                  <button onClick={() => handleDeleteCategory(cat.id)} className="text-muted-foreground hover:text-destructive">
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
            <div className="flex gap-2 mt-2">
              <Input
                placeholder="Новая рубрика"
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value)}
                className="max-w-[200px]"
                onKeyDown={(e) => e.key === "Enter" && handleAddCategory()}
              />
              <Button variant="outline" size="sm" onClick={handleAddCategory} disabled={!newCategory.trim()}>
                <Plus className="h-3.5 w-3.5 mr-1" />
                Добавить
              </Button>
            </div>
          </div>
        </section>

        <section className="space-y-4">
          <h3 className="text-sm font-semibold text-destructive uppercase tracking-wider">Опасная зона</h3>
          <div className="p-4 border border-destructive/30 rounded-lg bg-card">
            <p className="text-sm text-muted-foreground mb-3">Удаление проекта необратимо. Все публикации и настройки будут потеряны.</p>
            <Button variant="destructive" size="sm" onClick={handleDeleteProject}>
              <Trash2 className="h-3.5 w-3.5 mr-1.5" />
              Удалить проект
            </Button>
          </div>
        </section>
      </main>

      <Dialog open={channelModalOpen} onOpenChange={setChannelModalOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Добавить канал</DialogTitle>
            <DialogDescription>
              Укажите тип, название и токен для нового канала.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label>Тип</Label>
              <Select value={newChannelType} onValueChange={(v) => setNewChannelType(v as ChannelType)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {CHANNEL_TYPES.map((t) => <SelectItem key={t} value={t}>{CHANNEL_CONFIG[t].label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Название</Label>
              <Input value={newChannelName} onChange={(e) => setNewChannelName(e.target.value)} placeholder="Мой канал" />
            </div>
            <div className="space-y-2">
              <Label>Токен / credentials</Label>
              <Input value={newChannelToken} onChange={(e) => setNewChannelToken(e.target.value)} placeholder="bot123:ABC..." />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setChannelModalOpen(false)}>Отмена</Button>
            <Button onClick={handleAddChannel} disabled={!newChannelName.trim()}>Подключить</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(editingChannel)} onOpenChange={(open) => !open && setEditingChannel(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Настроить канал</DialogTitle>
            <DialogDescription>
              Можно обновить название/тип канала и заменить или очистить сохранённый токен.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label>Тип</Label>
              <Select value={editChannelType} onValueChange={(v) => setEditChannelType(v as ChannelType)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {CHANNEL_TYPES.map((t) => <SelectItem key={t} value={t}>{CHANNEL_CONFIG[t].label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Название</Label>
              <Input value={editChannelName} onChange={(e) => setEditChannelName(e.target.value)} placeholder="Мой канал" />
            </div>
            <div className="space-y-2">
              <Label>Токен / credentials</Label>
              <Input
                value={editChannelToken}
                onChange={(e) => {
                  setEditChannelToken(e.target.value);
                  setEditChannelTokenTouched(true);
                }}
                placeholder={editingChannel?.hasStoredToken ? "Токен уже сохранён. Введите новый для замены." : "bot123:ABC..."}
              />
              {editingChannel?.hasStoredToken && !editChannelTokenTouched && (
                <p className="text-xs text-muted-foreground">Текущий токен хранится на сервере и скрыт.</p>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleClearChannelToken}
              >
                Очистить токен
              </Button>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditingChannel(null)}>Отмена</Button>
            <Button onClick={handleUpdateChannel} disabled={!editChannelName.trim()}>Сохранить</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

const Settings = ({ user, dashboard, projectId }: SettingsPageProps) => (
  <AppProviders user={user} dashboard={dashboard}>
    <SettingsBody projectId={projectId} />
  </AppProviders>
);

export default Settings;

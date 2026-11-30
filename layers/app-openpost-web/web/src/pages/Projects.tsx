import React, { useState } from "react";
import { AppProviders } from "@/components/AppProviders";
import { AuthUser, useAuth } from "@/contexts/AuthContext";
import { DashboardQueryResponse, useProjects } from "@/contexts/ProjectsContext";
import { navigate } from "@/lib/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Send, Plus, LogOut, FolderOpen } from "lucide-react";

interface ProjectsPageProps {
  user: AuthUser;
  dashboard: DashboardQueryResponse;
}

const TIMEZONES = [
  "Europe/Moscow",
  "Europe/Kiev",
  "Europe/London",
  "America/New_York",
  "America/Los_Angeles",
  "Asia/Tokyo",
  "Asia/Dubai",
];

const ProjectsBody = () => {
  const { logout } = useAuth();
  const { projects, addProject, isLoading } = useProjects();
  const [modalOpen, setModalOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newTimezone, setNewTimezone] = useState("Europe/Moscow");
  const [isCreating, setIsCreating] = useState(false);

  const handleCreate = async () => {
    if (!newName.trim()) return;
    setIsCreating(true);
    await addProject(newName.trim(), newTimezone);
    setIsCreating(false);
    setNewName("");
    setNewTimezone("Europe/Moscow");
    setModalOpen(false);
  };

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b bg-card">
        <div className="container flex h-14 items-center justify-between">
          <div className="flex items-center gap-2">
            <Send className="h-5 w-5 text-primary" />
            <span className="font-bold text-foreground">OpenPost</span>
          </div>
          <Button variant="ghost" size="sm" onClick={logout}>
            <LogOut className="h-4 w-4 mr-1.5" />
            Выйти
          </Button>
        </div>
      </header>

      <main className="container py-8 max-w-2xl">
        <div className="flex items-center justify-between mb-6">
          <h2 className="text-xl font-semibold text-foreground">Ваши проекты</h2>
          <Button size="sm" onClick={() => setModalOpen(true)}>
            <Plus className="h-4 w-4 mr-1.5" />
            Проект
          </Button>
        </div>

        {isLoading ? (
          <div className="text-center py-16 text-muted-foreground">
            <p>Загрузка проектов...</p>
          </div>
        ) : projects.length === 0 ? (
          <div className="text-center py-16 text-muted-foreground">
            <FolderOpen className="h-12 w-12 mx-auto mb-3 opacity-40" />
            <p>Нет проектов. Создайте первый!</p>
          </div>
        ) : (
          <div className="space-y-2">
            {projects.map((project) => (
              <button
                key={project.id}
                onClick={() => navigate(`/projects/${project.id}/calendar`)}
                className="w-full text-left px-4 py-3.5 rounded-lg border bg-card hover:bg-accent/60 transition-colors group"
              >
                <div className="flex items-center justify-between">
                  <div>
                    <p className="font-medium text-foreground group-hover:text-primary transition-colors">
                      {project.name}
                    </p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {project.timezone} · {project.publications.length} публикаций · {project.channels.length} каналов
                    </p>
                  </div>
                  <span className="text-muted-foreground text-sm">→</span>
                </div>
              </button>
            ))}
          </div>
        )}
      </main>

      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Новый проект</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label>Название</Label>
              <Input
                placeholder="Мой проект"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label>Таймзона</Label>
              <Select value={newTimezone} onValueChange={setNewTimezone}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TIMEZONES.map((tz) => (
                    <SelectItem key={tz} value={tz}>{tz}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setModalOpen(false)}>Отмена</Button>
            <Button onClick={handleCreate} disabled={!newName.trim() || isCreating}>
              {isCreating ? "Создание..." : "Создать"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

const Projects = ({ user, dashboard }: ProjectsPageProps) => (
  <AppProviders user={user} dashboard={dashboard}>
    <ProjectsBody />
  </AppProviders>
);

export default Projects;

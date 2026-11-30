import React, { useState } from "react";
import { AppProviders } from "@/components/AppProviders";
import { AuthUser } from "@/contexts/AuthContext";
import { DashboardQueryResponse, useProjects } from "@/contexts/ProjectsContext";
import { navigate } from "@/lib/navigation";
import { CalendarView, Publication, PublicationStatus } from "@/types";
import { Button } from "@/components/ui/button";
import { ArrowLeft, Settings, Plus, ChevronLeft, ChevronRight } from "lucide-react";
import CalendarMonthView from "@/components/calendar/CalendarMonthView";
import CalendarWeekView from "@/components/calendar/CalendarWeekView";
import CalendarDayView from "@/components/calendar/CalendarDayView";
import PublicationEditor from "@/components/publication/PublicationEditor";
import StatusSidebar from "@/components/calendar/StatusSidebar";
import PublicationList from "@/components/calendar/PublicationList";
import { format, addMonths, subMonths, addWeeks, subWeeks, addDays, subDays } from "date-fns";
import { ru } from "date-fns/locale";

interface CalendarPageProps {
  user: AuthUser;
  dashboard: DashboardQueryResponse;
  projectId: string;
}

const CalendarBody = ({ projectId }: { projectId: string }) => {
  const { projects } = useProjects();
  const project = projects.find((p) => p.id === projectId);

  const [view, setView] = useState<CalendarView>("month");
  const [currentDate, setCurrentDate] = useState(new Date());
  const [selectedDate, setSelectedDate] = useState<Date>(new Date());
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingPub, setEditingPub] = useState<Publication | null>(null);
  const [statusFilter, setStatusFilter] = useState<PublicationStatus | null>(null);

  if (!project) {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center gap-4 text-muted-foreground">
        <p>Проект не найден.</p>
        <Button variant="outline" size="sm" onClick={() => navigate("/")}>К проектам</Button>
      </div>
    );
  }

  const filteredPubs = statusFilter
    ? project.publications.filter((p) => p.status === statusFilter)
    : project.publications;

  const handlePrev = () => {
    if (view === "month") setCurrentDate((d) => subMonths(d, 1));
    else if (view === "week") setCurrentDate((d) => subWeeks(d, 1));
    else setCurrentDate((d) => subDays(d, 1));
  };

  const handleNext = () => {
    if (view === "month") setCurrentDate((d) => addMonths(d, 1));
    else if (view === "week") setCurrentDate((d) => addWeeks(d, 1));
    else setCurrentDate((d) => addDays(d, 1));
  };

  const periodLabel = (() => {
    if (view === "month") return format(currentDate, "LLLL yyyy", { locale: ru });
    if (view === "week") {
      const start = new Date(currentDate);
      start.setDate(start.getDate() - start.getDay() + 1);
      const end = new Date(start);
      end.setDate(end.getDate() + 6);
      return `${format(start, "d MMM", { locale: ru })} — ${format(end, "d MMM yyyy", { locale: ru })}`;
    }
    return format(currentDate, "d MMMM yyyy", { locale: ru });
  })();

  const openCreate = () => {
    setEditingPub(null);
    setEditorOpen(true);
  };

  const openEdit = (pub: Publication) => {
    setEditingPub(pub);
    setEditorOpen(true);
  };

  return (
    <div className="min-h-screen bg-background flex flex-col">
      <header className="border-b bg-card shrink-0">
        <div className="container flex h-14 items-center justify-between">
          <div className="flex items-center gap-3">
            <Button variant="ghost" size="sm" onClick={() => navigate("/")}>
              <ArrowLeft className="h-4 w-4 mr-1" />
              Проекты
            </Button>
            <span className="text-sm text-muted-foreground">|</span>
            <span className="font-semibold text-foreground text-sm">{project.name}</span>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => navigate(`/projects/${projectId}/settings`)}>
              <Settings className="h-4 w-4 mr-1.5" />
              Настройки
            </Button>
            <Button size="sm" onClick={openCreate}>
              <Plus className="h-4 w-4 mr-1.5" />
              Публикация
            </Button>
          </div>
        </div>
      </header>

      <div className="border-b bg-card shrink-0">
        <div className="container flex h-12 items-center justify-between">
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="icon" className="h-8 w-8" onClick={handlePrev}>
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <span className="text-sm font-medium min-w-[180px] text-center capitalize">{periodLabel}</span>
            <Button variant="ghost" size="icon" className="h-8 w-8" onClick={handleNext}>
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
          <div className="flex items-center gap-1 bg-muted rounded-lg p-0.5">
            {(["month", "week", "day"] as CalendarView[]).map((v) => (
              <button
                key={v}
                onClick={() => setView(v)}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                  view === v ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {v === "month" ? "Месяц" : v === "week" ? "Неделя" : "День"}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="flex flex-1 overflow-hidden">
        <StatusSidebar
          publications={project.publications}
          activeFilter={statusFilter}
          onFilterChange={(s) => setStatusFilter(s === statusFilter ? null : s)}
        />

        <div className="flex-1 overflow-auto p-4">
          {view === "month" && (
            <>
              <CalendarMonthView
                currentDate={currentDate}
                publications={filteredPubs}
                selectedDate={selectedDate}
                onSelectDate={setSelectedDate}
              />
              <div className="mt-4">
                <PublicationList
                  publications={filteredPubs}
                  date={selectedDate}
                  channels={project.channels}
                  onClickPublication={openEdit}
                />
              </div>
            </>
          )}
          {view === "week" && (
            <CalendarWeekView
              currentDate={currentDate}
              publications={filteredPubs}
              channels={project.channels}
              onClickPublication={openEdit}
            />
          )}
          {view === "day" && (
            <CalendarDayView
              currentDate={currentDate}
              publications={filteredPubs}
              channels={project.channels}
              onClickPublication={openEdit}
            />
          )}
        </div>
      </div>

      {editorOpen && (
        <PublicationEditor
          projectId={project.id}
          channels={project.channels}
          categories={project.categories}
          publication={editingPub}
          selectedDate={selectedDate}
          onClose={() => setEditorOpen(false)}
        />
      )}
    </div>
  );
};

const Calendar = ({ user, dashboard, projectId }: CalendarPageProps) => (
  <AppProviders user={user} dashboard={dashboard}>
    <CalendarBody projectId={projectId} />
  </AppProviders>
);

export default Calendar;

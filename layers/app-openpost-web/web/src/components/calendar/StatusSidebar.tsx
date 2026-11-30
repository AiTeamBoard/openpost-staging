import React from "react";
import { Publication, PublicationStatus, STATUS_CONFIG } from "@/types";

interface StatusSidebarProps {
  publications: Publication[];
  activeFilter: PublicationStatus | null;
  onFilterChange: (status: PublicationStatus) => void;
}

const STATUSES: PublicationStatus[] = ["draft", "scheduled", "waiting", "published", "error"];

const StatusSidebar = ({ publications, activeFilter, onFilterChange }: StatusSidebarProps) => {
  const counts = STATUSES.reduce((acc, s) => {
    acc[s] = publications.filter((p) => p.status === s).length;
    return acc;
  }, {} as Record<PublicationStatus, number>);

  return (
    <aside className="w-48 border-r bg-card shrink-0 p-3 hidden md:block">
      <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-2 px-2">Статусы</p>
      <div className="space-y-0.5">
        {STATUSES.map((status) => {
          const cfg = STATUS_CONFIG[status];
          const isActive = activeFilter === status;
          return (
            <button
              key={status}
              onClick={() => onFilterChange(status)}
              className={`w-full flex items-center justify-between px-2 py-1.5 rounded-md text-xs transition-colors ${
                isActive ? "bg-accent text-accent-foreground" : "hover:bg-muted text-foreground"
              }`}
            >
              <span className="flex items-center gap-1.5">
                <span>{cfg.icon}</span>
                <span>{cfg.label}</span>
              </span>
              <span className="text-muted-foreground font-medium">{counts[status]}</span>
            </button>
          );
        })}
      </div>
    </aside>
  );
};

export default StatusSidebar;

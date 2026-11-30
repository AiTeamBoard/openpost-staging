import React from "react";
import { Publication, getPublicationDate } from "@/types";
import {
  startOfMonth, endOfMonth, startOfWeek, endOfWeek,
  eachDayOfInterval, isSameMonth, isSameDay, isToday, format,
} from "date-fns";

interface CalendarMonthViewProps {
  currentDate: Date;
  publications: Publication[];
  selectedDate: Date;
  onSelectDate: (date: Date) => void;
}

const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

const CalendarMonthView = ({ currentDate, publications, selectedDate, onSelectDate }: CalendarMonthViewProps) => {
  const monthStart = startOfMonth(currentDate);
  const monthEnd = endOfMonth(currentDate);
  const calStart = startOfWeek(monthStart, { weekStartsOn: 1 });
  const calEnd = endOfWeek(monthEnd, { weekStartsOn: 1 });
  const days = eachDayOfInterval({ start: calStart, end: calEnd });

  const pubsByDay = (day: Date) => publications.filter((p) => isSameDay(getPublicationDate(p), day));

  return (
    <div>
      <div className="grid grid-cols-7 gap-px mb-1">
        {WEEKDAYS.map((d) => (
          <div key={d} className="text-center text-[10px] font-semibold text-muted-foreground uppercase py-1">{d}</div>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-px bg-border rounded-lg overflow-hidden">
        {days.map((day) => {
          const inMonth = isSameMonth(day, currentDate);
          const today = isToday(day);
          const selected = isSameDay(day, selectedDate);
          const pubs = pubsByDay(day);
          return (
            <button
              key={day.toISOString()}
              onClick={() => onSelectDate(day)}
              className={`relative h-20 p-1.5 text-left transition-colors ${inMonth ? "bg-card" : "bg-muted/30"} ${selected ? "ring-2 ring-primary ring-inset" : ""} hover:bg-accent/40`}
            >
              <span className={`text-xs font-medium ${today ? "bg-primary text-primary-foreground w-5 h-5 rounded-full inline-flex items-center justify-center" : inMonth ? "text-foreground" : "text-muted-foreground"}`}>
                {format(day, "d")}
              </span>
              {pubs.length > 0 && (
                <div className="flex gap-0.5 mt-1 flex-wrap">
                  {pubs.slice(0, 3).map((p) => (
                    <span key={p.id} className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: `hsl(var(--status-${p.status}))` }} />
                  ))}
                  {pubs.length > 3 && <span className="text-[8px] text-muted-foreground">+{pubs.length - 3}</span>}
                </div>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
};

export default CalendarMonthView;

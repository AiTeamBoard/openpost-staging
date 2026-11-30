import React from "react";
import { Publication, Channel, getPublicationDate } from "@/types";
import { PublicationCard } from "./PublicationList";
import { startOfWeek, addDays, isSameDay, format, isToday } from "date-fns";
import { ru } from "date-fns/locale";

interface CalendarWeekViewProps {
  currentDate: Date;
  publications: Publication[];
  channels: Channel[];
  onClickPublication: (pub: Publication) => void;
}

const CalendarWeekView = ({ currentDate, publications, channels, onClickPublication }: CalendarWeekViewProps) => {
  const weekStart = startOfWeek(currentDate, { weekStartsOn: 1 });
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));

  return (
    <div className="grid grid-cols-7 gap-2">
      {days.map((day) => {
        const dayPubs = publications
          .filter((p) => isSameDay(getPublicationDate(p), day))
          .sort((a, b) => getPublicationDate(a).getTime() - getPublicationDate(b).getTime());
        return (
          <div key={day.toISOString()} className="min-h-[200px]">
            <div className={`text-center py-1.5 mb-2 rounded-md ${isToday(day) ? "bg-primary text-primary-foreground" : "bg-muted"}`}>
              <p className="text-[10px] font-semibold uppercase">{format(day, "EEE", { locale: ru })}</p>
              <p className="text-sm font-bold">{format(day, "d")}</p>
            </div>
            <div className="space-y-1">
              {dayPubs.map((pub) => (
                <PublicationCard key={pub.id} pub={pub} channels={channels} onClick={() => onClickPublication(pub)} />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
};

export default CalendarWeekView;

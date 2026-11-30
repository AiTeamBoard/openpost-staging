import React from "react";
import { Publication, Channel, getPublicationDate } from "@/types";
import { PublicationCard } from "./PublicationList";
import { isSameDay, format } from "date-fns";
import { ru } from "date-fns/locale";

interface CalendarDayViewProps {
  currentDate: Date;
  publications: Publication[];
  channels: Channel[];
  onClickPublication: (pub: Publication) => void;
}

const CalendarDayView = ({ currentDate, publications, channels, onClickPublication }: CalendarDayViewProps) => {
  const dayPubs = publications
    .filter((p) => isSameDay(getPublicationDate(p), currentDate))
    .sort((a, b) => getPublicationDate(a).getTime() - getPublicationDate(b).getTime());

  return (
    <div>
      <h3 className="text-sm font-semibold text-foreground mb-3 capitalize">
        {format(currentDate, "EEEE, d MMMM", { locale: ru })}
      </h3>
      {dayPubs.length === 0 ? (
        <p className="text-sm text-muted-foreground py-8 text-center">Нет публикаций</p>
      ) : (
        <div className="space-y-1.5 max-w-lg">
          {dayPubs.map((pub) => (
            <PublicationCard key={pub.id} pub={pub} channels={channels} onClick={() => onClickPublication(pub)} />
          ))}
        </div>
      )}
    </div>
  );
};

export default CalendarDayView;

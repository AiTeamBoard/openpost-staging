import React from "react";
import { Publication, Channel, STATUS_CONFIG, CHANNEL_CONFIG, getPublicationDate, getPublicationPreview, getPublicationChannels } from "@/types";
import { format, isSameDay } from "date-fns";

interface PublicationListProps {
  publications: Publication[];
  date: Date;
  channels: Channel[];
  onClickPublication: (pub: Publication) => void;
}

const PublicationList = ({ publications, date, channels, onClickPublication }: PublicationListProps) => {
  const dayPubs = publications
    .filter((p) => isSameDay(getPublicationDate(p), date))
    .sort((a, b) => getPublicationDate(a).getTime() - getPublicationDate(b).getTime());

  if (dayPubs.length === 0) {
    return (
      <div className="text-center py-6 text-sm text-muted-foreground">
        Нет публикаций на {format(date, "d MMMM")}
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
        Публикации на {format(date, "d MMMM")}
      </p>
      {dayPubs.map((pub) => (
        <PublicationCard key={pub.id} pub={pub} channels={channels} onClick={() => onClickPublication(pub)} />
      ))}
    </div>
  );
};

export const PublicationCard = ({
  pub,
  channels,
  onClick,
}: {
  pub: Publication;
  channels: Channel[];
  onClick: () => void;
}) => {
  const cfg = STATUS_CONFIG[pub.status];
  const time = format(getPublicationDate(pub), "HH:mm");
  const pubChannelIds = getPublicationChannels(pub);
  const pubChannels = channels.filter((c) => pubChannelIds.includes(c.id));
  const preview = getPublicationPreview(pub);

  return (
    <button
      onClick={onClick}
      className="w-full text-left px-3 py-2.5 rounded-lg border bg-card hover:bg-accent/40 transition-colors group"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <span className="text-xs font-mono text-muted-foreground">{time}</span>
            <span className={`inline-flex items-center gap-0.5 text-[10px] font-medium px-1.5 py-0.5 rounded ${cfg.className}`}>
              {cfg.icon} {cfg.label}
            </span>
            {pub.versions.length > 1 && (
              <span className="text-[10px] text-muted-foreground">{pub.versions.length} версий</span>
            )}
          </div>
          <p className="text-sm text-foreground truncate">{preview}</p>
        </div>
        <div className="flex gap-1 shrink-0 mt-1">
          {pubChannels.map((ch) => (
            <span
              key={ch.id}
              className="text-[9px] font-bold px-1 py-0.5 rounded bg-muted text-muted-foreground"
            >
              {CHANNEL_CONFIG[ch.type].shortLabel}
            </span>
          ))}
        </div>
      </div>
    </button>
  );
};

export default PublicationList;

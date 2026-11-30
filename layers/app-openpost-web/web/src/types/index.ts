export type PublicationStatus = "draft" | "scheduled" | "waiting" | "published" | "error";
export type ChannelType = "telegram" | "vk" | "twitter" | "facebook" | "webhook";
export type CalendarView = "month" | "week" | "day";

export interface Channel {
  id: string;
  type: ChannelType;
  name: string;
  token: string;
  hasStoredToken?: boolean;
  tokenTouched?: boolean;
}

export interface Category {
  id: string;
  name: string;
}

export interface PublicationVersion {
  id: string;
  channelId: string;
  text: string; // HTML from rich editor
  scheduledAt: string;
  mediaUrls?: string[];
}

export interface Publication {
  id: string;
  versions: PublicationVersion[];
  status: PublicationStatus;
  rubricId?: string | null;
  firstComment?: string;
  mediaUrls: string[];
}

// Helper to get earliest scheduledAt from versions
export const getPublicationDate = (pub: Publication): Date => {
  if (pub.versions.length === 0) return new Date();
  return new Date(
    pub.versions.reduce((earliest, v) =>
      new Date(v.scheduledAt) < new Date(earliest.scheduledAt) ? v : earliest
    ).scheduledAt
  );
};

// Helper to get combined text preview
export const getPublicationPreview = (pub: Publication): string => {
  if (pub.versions.length === 0) return "";
  // Strip HTML tags for preview
  const text = pub.versions[0].text;
  return text.replace(/<[^>]*>/g, "").slice(0, 100);
};

// Helper to get all channel ids
export const getPublicationChannels = (pub: Publication): string[] => {
  return pub.versions.map(v => v.channelId);
};

export interface Project {
  id: string;
  name: string;
  timezone: string;
  channels: Channel[];
  categories: Category[];
  publications: Publication[];
}

export const STATUS_CONFIG: Record<PublicationStatus, { label: string; icon: string; className: string }> = {
  draft: { label: "Черновик", icon: "✎", className: "status-draft" },
  scheduled: { label: "Запланировано", icon: "📅", className: "status-scheduled" },
  waiting: { label: "Ожидает", icon: "◷", className: "status-waiting" },
  published: { label: "Опубликовано", icon: "✓", className: "status-published" },
  error: { label: "Ошибка", icon: "✕", className: "status-error" },
};

export const CHANNEL_CONFIG: Record<ChannelType, { label: string; shortLabel: string; maxChars: number }> = {
  telegram: { label: "Telegram", shortLabel: "TG", maxChars: 4096 },
  vk: { label: "ВКонтакте", shortLabel: "VK", maxChars: 16384 },
  twitter: { label: "Twitter", shortLabel: "TW", maxChars: 280 },
  facebook: { label: "Facebook", shortLabel: "FB", maxChars: 63206 },
  webhook: { label: "Webhook", shortLabel: "WH", maxChars: 10000 },
};

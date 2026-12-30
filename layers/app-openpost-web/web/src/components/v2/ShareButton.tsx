import * as React from "react";
import { Share2 } from "lucide-react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { shareUrl } from "@/v2/share";

export interface ShareButtonProps extends Omit<ButtonProps, "onClick"> {
  /** URL (absolute or relative) or lazy factory returning one. Defaults to `window.location.href`. */
  url?: string | (() => string | Promise<string>);
  title?: string;
  label?: string;
  copiedMessage?: string;
  iconOnly?: boolean;
}

export function ShareButton({
  url,
  title,
  label = "Поделиться",
  copiedMessage,
  iconOnly = false,
  variant = "outline",
  size = iconOnly ? "icon" : "sm",
  ...rest
}: ShareButtonProps) {
  const [busy, setBusy] = React.useState(false);

  const handleClick = async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (busy) return;
    setBusy(true);
    try {
      const target = typeof url === "function" ? await url() : url;
      await shareUrl(target, title, copiedMessage);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button
      {...rest}
      type="button"
      variant={variant}
      size={size}
      disabled={busy || rest.disabled}
      onClick={(e) => void handleClick(e)}
      aria-label={rest["aria-label"] ?? (iconOnly ? label : undefined)}
      title={label}
    >
      <Share2 className={iconOnly ? "h-4 w-4" : "h-3.5 w-3.5"} aria-hidden />
      {!iconOnly && label}
    </Button>
  );
}

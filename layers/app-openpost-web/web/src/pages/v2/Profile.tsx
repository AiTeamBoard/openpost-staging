// Screen 19 «Профиль» (UI-v2 §19, P2): user info and logout. Agent G1.
import * as React from "react";
import { Bot, Info, LogOut, Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { V2Page, type V2ServerProps } from "@/v2/V2Page";
import { routes } from "@/v2/routes";
import { colorFromString, initials } from "@/v2/format";

export default function ProfilePage(props: V2ServerProps) {
  const { user } = props;
  const name = user.name || user.email || "Пользователь";
  return (
    <V2Page server={props} title="Профиль">
      <div className="mx-auto max-w-2xl space-y-6">
        <section className="flex items-center gap-4 rounded-xl border bg-card p-4 md:p-6">
          <span
            aria-hidden
            className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full text-lg font-semibold text-white"
            style={{ backgroundColor: colorFromString(name) }}
          >
            {initials(name)}
          </span>
          <dl className="min-w-0 flex-1 space-y-0.5">
            <dt className="sr-only">Имя</dt>
            <dd className="truncate text-lg font-semibold">{name}</dd>
            {user.email && (
              <>
                <dt className="sr-only">Email</dt>
                <dd className="truncate text-sm text-muted-foreground">{user.email}</dd>
              </>
            )}
            <dt className="sr-only">ID</dt>
            <dd className="text-xs text-muted-foreground">ID пользователя: {String(user.id)}</dd>
          </dl>
        </section>

        <section aria-labelledby="profile-tg" className="space-y-2 rounded-xl border bg-card p-4 md:p-6">
          <h2 id="profile-tg" className="text-base font-semibold">
            Telegram
          </h2>
          <p className="flex items-start gap-2 text-sm text-muted-foreground">
            <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            Привязка Telegram в профиле появится позже. Сейчас, если вы вошли через Telegram, уведомления о согласовании и ошибках
            публикации по вашим проектам приходят туда (когда в проекте не заданы отдельные чаты).
          </p>
        </section>

        <section className="flex flex-wrap gap-2">
          <Button asChild variant="outline">
            <a href={routes.connectApp()}>
              <Smartphone className="mr-1.5 h-4 w-4" aria-hidden /> Подключить приложение
            </a>
          </Button>
          <Button asChild variant="outline">
            <a href={routes.agents()}>
              <Bot className="mr-1.5 h-4 w-4" aria-hidden /> Агенты и ключи
            </a>
          </Button>
          <form method="POST" action="/auth/logout">
            <Button type="submit" variant="destructive">
              <LogOut className="mr-1.5 h-4 w-4" aria-hidden /> Выйти
            </Button>
          </form>
        </section>
      </div>
    </V2Page>
  );
}

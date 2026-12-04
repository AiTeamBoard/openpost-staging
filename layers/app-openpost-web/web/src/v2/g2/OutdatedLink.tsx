/** Shown when the link names a version that is no longer the current one: nobody should judge the wrong text. */
export function OutdatedLink({ href, number }: { href: string; number: number | null | undefined }) {
  return (
    <div role="alert" className="border-b bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
      Ссылка ведёт на прежнюю версию. Текущая версия{number ? ` ${number}` : ""} новее: решение принимается по ней.{" "}
      <a href={href} className="underline">
        Сравнить версии
      </a>
    </div>
  );
}

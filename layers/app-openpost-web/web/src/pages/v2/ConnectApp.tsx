// «Подключить приложение» (touch screen 30): a one-time QR code for the OpenPost app and the connected
// devices with «Отключить». Own address /profile/app (routes.connectApp). Data: /api/mobile/web/* of
// layers/app-openpost-mobile-api — web session only; there is deliberately no GraphQL / MCP for it.
import * as React from "react";
import qrcode from "qrcode-generator";
import { Laptop, Loader2, MonitorSmartphone, QrCode, RefreshCw, Smartphone, Tablet, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import { V2Page, type V2ServerProps } from "@/v2/V2Page";
import { formatAgo, formatShortDateTime } from "@/v2/format";
import { ConfirmDialog, CopyField, EmptyState, ErrorState, LoadingState } from "@/v2/g1/ui";

interface PairingCode {
  code: string;
  expiresAt: string;
  ttlSeconds: number;
  server: string;
  serverName: string;
  qr: string;
}

interface Device {
  id: string;
  name: string;
  platform: string;
  appVersion: string | null;
  connectedVia: string;
  connectedAt: string;
  lastSeenAt: string | null;
}

class ApiError extends Error {
  constructor(message: string, public code?: string) {
    super(message);
  }
}

async function call<T>(method: string, path: string): Promise<T> {
  const res = await fetch(`/api/mobile/web${path}`, {
    method,
    credentials: "same-origin",
    headers: method === "GET" ? {} : { "Content-Type": "application/json" },
    body: method === "GET" ? undefined : "{}",
  });
  const body = (await res.json().catch(() => ({}))) as { result?: T; error?: { code: string; message: string } };
  if (!res.ok || body.error) throw new ApiError(body.error?.message ?? `HTTP ${res.status}`, body.error?.code ?? (res.status === 401 ? "UNAUTHENTICATED" : undefined));
  return body.result as T;
}

const PLATFORM: Record<string, { label: string; icon: React.ComponentType<{ className?: string }> }> = {
  android: { label: "Android", icon: Smartphone },
  ios: { label: "iOS", icon: Smartphone },
  ipados: { label: "iPadOS", icon: Tablet },
  web: { label: "Браузер", icon: MonitorSmartphone },
  wasm: { label: "Браузер", icon: MonitorSmartphone },
  desktop: { label: "Компьютер", icon: Laptop },
};

/** The QR as SVG squares (no innerHTML). */
function QrImage({ value, label }: { value: string; label: string }) {
  const cells = React.useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(value);
    qr.make();
    const n = qr.getModuleCount();
    const dark: Array<[number, number]> = [];
    for (let r = 0; r < n; r += 1) for (let c = 0; c < n; c += 1) if (qr.isDark(r, c)) dark.push([c, r]);
    return { n, dark };
  }, [value]);
  const margin = 2;
  const size = cells.n + margin * 2;
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" className="h-full w-full">
      <rect width={size} height={size} fill="#fff" />
      <path fill="#0D264F" d={cells.dark.map(([x, y]) => `M${x + margin} ${y + margin}h1v1h-1z`).join("")} />
    </svg>
  );
}

function useNow(active: boolean): number {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!active) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

function leftText(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export default function ConnectAppPage(props: V2ServerProps) {
  const [code, setCode] = React.useState<PairingCode | null>(null);
  const [codeError, setCodeError] = React.useState<unknown>(null);
  const [making, setMaking] = React.useState(false);
  const [devices, setDevices] = React.useState<Device[] | null>(null);
  const [devicesError, setDevicesError] = React.useState<unknown>(null);
  const [pending, setPending] = React.useState<Device | null>(null);
  const known = React.useRef<Set<string> | null>(null);

  const expiresAt = code ? new Date(code.expiresAt).getTime() : 0;
  const now = useNow(!!code);
  const live = !!code && now < expiresAt;

  const loadDevices = React.useCallback(async () => {
    try {
      const result = await call<{ devices: Device[] }>("GET", "/devices");
      // A device that appeared while the code is shown has just been connected with it.
      if (known.current) {
        for (const d of result.devices) if (!known.current.has(d.id)) toast.success(`Подключено: ${d.name}`);
      }
      known.current = new Set(result.devices.map((d) => d.id));
      setDevices(result.devices);
      setDevicesError(null);
    } catch (e) {
      setDevicesError(e);
    }
  }, []);

  const makeCode = React.useCallback(async () => {
    setMaking(true);
    try {
      setCode(await call<PairingCode>("POST", "/pairing-codes"));
      setCodeError(null);
    } catch (e) {
      setCodeError(e);
    } finally {
      setMaking(false);
    }
  }, []);

  React.useEffect(() => {
    void makeCode();
    void loadDevices();
  }, [makeCode, loadDevices]);

  // While a code can still be used, watch for the device it connects.
  React.useEffect(() => {
    if (!live) return undefined;
    const t = setInterval(() => void loadDevices(), 3000);
    return () => clearInterval(t);
  }, [live, loadDevices]);

  const revoke = async (device: Device) => {
    try {
      await call("DELETE", `/devices/${device.id}`);
      toast.success(`«${device.name}» отключено`);
      await loadDevices();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <V2Page server={props} title="Подключить приложение">
      <div className="mx-auto max-w-3xl space-y-6">
        <section aria-labelledby="connect-app" className="rounded-xl border bg-card p-4 md:p-6">
          <h2 id="connect-app" className="flex items-center gap-2 text-base font-semibold">
            <QrCode className="h-4 w-4" aria-hidden /> Мобильное приложение
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            В приложении OpenPost нажмите «Добавить подключение» и наведите камеру на код. Без камеры — введите адрес сервера и
            короткий код вручную. Приложение войдёт под вашим именем и сможет согласовывать посты.
          </p>

          {codeError && !code ? (
            <ErrorState error={codeError} onRetry={() => void makeCode()} className="mt-4" />
          ) : !code ? (
            <LoadingState label="Готовим код…" />
          ) : (
            <div className="mt-4 flex flex-col gap-6 sm:flex-row sm:items-start">
              <div className="relative mx-auto h-56 w-56 shrink-0 overflow-hidden rounded-xl border bg-white p-2 sm:mx-0">
                <QrImage value={code.qr} label={`QR-код подключения к ${code.server}`} />
                {!live && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-white/90 text-center text-sm text-slate-800">
                    <span className="font-medium">Код истёк</span>
                    <Button size="sm" onClick={() => void makeCode()} disabled={making}>
                      <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Новый код
                    </Button>
                  </div>
                )}
              </div>
              <div className="min-w-0 flex-1 space-y-4">
                <CopyField id="connect-server" label="Адрес сервера" value={code.server} />
                <div className="space-y-1">
                  <div className="text-sm font-medium">Код для ручного ввода</div>
                  <div
                    className="select-all font-mono text-3xl font-semibold tracking-[0.2em] text-foreground"
                    aria-live="polite"
                    data-testid="pairing-code"
                  >
                    {live ? code.code : "—"}
                  </div>
                  <p className="text-sm text-muted-foreground">
                    действует {Math.round(code.ttlSeconds / 60)} минут · одноразовый
                    {live && <span className="ml-1 tabular-nums">· осталось {leftText(expiresAt - now)}</span>}
                  </p>
                </div>
                <Button variant="outline" onClick={() => void makeCode()} disabled={making}>
                  {making ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : <RefreshCw className="mr-1.5 h-4 w-4" aria-hidden />}
                  Новый код
                </Button>
                <p className="text-xs text-muted-foreground">Новый код отменяет прежний. Код никому не пересылайте.</p>
              </div>
            </div>
          )}
        </section>

        <section aria-labelledby="connected-devices" className="space-y-3">
          <h2 id="connected-devices" className="text-base font-semibold">
            Подключённые устройства
          </h2>
          {devicesError && !devices ? (
            <ErrorState error={devicesError} onRetry={() => void loadDevices()} />
          ) : !devices ? (
            <LoadingState label="Загружаем устройства…" />
          ) : devices.length === 0 ? (
            <EmptyState icon={Smartphone} title="Устройств пока нет" description="Когда приложение подключится по коду или паролю, оно появится здесь." />
          ) : (
            <ul className="divide-y rounded-xl border bg-card">
              {devices.map((d) => {
                const meta = PLATFORM[d.platform] ?? { label: d.platform, icon: Smartphone };
                const Icon = meta.icon;
                return (
                  <li key={d.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                    <Icon className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{d.name}</div>
                      <div className="text-xs text-muted-foreground">
                        {meta.label}
                        {d.appVersion ? ` · ${d.appVersion}` : ""} · подключено {formatShortDateTime(d.connectedAt)}
                        {d.connectedVia === "pairing" ? " по QR" : " паролем"}
                      </div>
                    </div>
                    <div className="text-xs text-muted-foreground" title={d.lastSeenAt ? formatShortDateTime(d.lastSeenAt) : undefined}>
                      последний вход: {d.lastSeenAt ? formatAgo(d.lastSeenAt, new Date(now)) : "—"}
                    </div>
                    <Button variant="outline" size="sm" onClick={() => setPending(d)}>
                      <Unplug className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Отключить
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      <ConfirmDialog
        open={!!pending}
        onOpenChange={(o) => !o && setPending(null)}
        title={pending ? `Отключить «${pending.name}»?` : ""}
        description={<p>Приложение на этом устройстве сразу выйдет из OpenPost. Подключить его снова можно новым кодом.</p>}
        confirmLabel="Отключить"
        destructive
        onConfirm={async () => {
          if (pending) await revoke(pending);
        }}
      />
    </V2Page>
  );
}

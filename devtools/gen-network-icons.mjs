// Генератор layers/app-openpost-web/web/src/v2/networkIcons.ts из пакета simple-icons (CC0; товарные знаки принадлежат владельцам).
// Запуск: node devtools/gen-network-icons.mjs <папка распакованного simple-icons/package>
import fs from "node:fs";
import path from "node:path";

const root = process.argv[2];
if (!root) throw new Error("укажите папку simple-icons/package");
const data = JSON.parse(fs.readFileSync(path.join(root, "data/simple-icons.json"), "utf8"));
const hexOf = Object.fromEntries(data.map((d) => [d.slug, d.hex]));

/** Наша площадка → slug в simple-icons. Нет в списке или нет значка — остаётся буквенная метка. */
const MAP = {
  telegram: "telegram", max: "max", vk: "vk", ok: "odnoklassniki", twitter: "x", facebook: "facebook",
  instagram: "instagram", tiktok: "tiktok", youtube: "youtube", threads: "threads", bluesky: "bluesky",
  reddit: "reddit", hackernews: "ycombinator", medium: "medium", devto: "devdotto", producthunt: "producthunt",
  sourceforge: "sourceforge", alternativeto: "alternativeto", dockerhub: "docker", github: "github",
  google_play: "googleplay", app_store: "appstore", crunchbase: "crunchbase", pinterest: "pinterest",
  mastodon: "mastodon", discord: "discord", viber: "viber", tumblr: "tumblr", yandex_maps: null, google_business: "googlemaps",
};

const out = {};
for (const [network, slug] of Object.entries(MAP)) {
  if (!slug) continue;
  const file = path.join(root, "icons", `${slug}.svg`);
  if (!fs.existsSync(file)) { console.warn("нет значка:", network, slug); continue; }
  const svg = fs.readFileSync(file, "utf8");
  const d = svg.match(/<path d="([^"]+)"/)?.[1];
  if (!d) { console.warn("нет path:", network); continue; }
  out[network] = { path: d, hex: `#${hexOf[slug]}` };
}

const body = Object.entries(out)
  .map(([k, v]) => `  ${k}: { path: ${JSON.stringify(v.path)}, color: ${JSON.stringify(v.hex)} },`)
  .join("\n");
const target = path.resolve("layers/app-openpost-web/web/src/v2/networkIcons.ts");
fs.writeFileSync(
  target,
  `/*\n * Значки площадок (контуры 24×24). Сгенерировано devtools/gen-network-icons.mjs из simple-icons (CC0);\n * товарные знаки принадлежат владельцам площадок и используются только для обозначения самой площадки.\n * Не править руками: поменяйте MAP в генераторе и запустите его заново.\n */\nexport interface NetworkGlyph {\n  /** SVG path, viewBox 0 0 24 24. */\n  path: string;\n  /** Фирменный цвет площадки. */\n  color: string;\n}\n\nexport const NETWORK_GLYPHS: Record<string, NetworkGlyph> = {\n${body}\n};\n`,
);
console.log("записано", Object.keys(out).length, "значков →", target);

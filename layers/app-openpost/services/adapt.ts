/**
 * The brief of «adapt this post for another platform» (translate, reframe, follow a note). Same wording as
 * the UI's «Добавить площадку» dialog (app-openpost-web PublicationEditor.adaptTask): keep them in step.
 */

export const REFRAMES = {
  "9:16": "Вертикальный 9:16",
  "16:9": "Горизонтальный 16:9",
  "1:1": "Квадрат 1:1",
  "4:5": "Вертикальный 4:5",
} as const;
export type Reframe = keyof typeof REFRAMES;

function languageName(code: string): string {
  try {
    return new Intl.DisplayNames(["ru"], { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
}

export function adaptInstructions(sourceName: string, language: string | null, frame: Reframe | null, note: string | null): string | null {
  if (!language && !frame && !note) return null;
  return [
    `Основа — вариант «${sourceName}», его текст и медиа скопированы сюда.`,
    language &&
      `Адаптируй под аудиторию площадки, язык: ${languageName(language)} (${language}). Адаптировать нужно всё: заголовок, текст, хэштеги, а в видео и на картинках — речь (переозвучить), субтитры и надписи. Ничего на исходном языке остаться не должно. Это адаптация, а не дословный перевод.`,
    frame &&
      `Переделай видео и картинки в кадр ${frame}. Перекомпонуй кадр, субтитры и надписи под новые пропорции: не растягивай, не обрезай важное и не добавляй чёрные поля.`,
    (language || frame) && "Замени медиа на переделанные.",
    "Если что-то сделать не получается, спроси, а не отправляй как есть.",
    note && `\n\nПожелания человека (учесть обязательно):\n${note}`,
  ]
    .filter(Boolean)
    .join(" ");
}

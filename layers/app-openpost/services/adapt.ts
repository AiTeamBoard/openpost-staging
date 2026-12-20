/**
 * The brief of «adapt this post for another platform» (translate, reframe, video ↔ photo, follow a note). Same wording as
 * the UI's «Добавить площадку» dialog (app-openpost-web PublicationEditor.adaptTask): keep them in step.
 */

export const REFRAMES = {
  "9:16": "Вертикальный 9:16",
  "16:9": "Горизонтальный 16:9",
  "1:1": "Квадрат 1:1",
  "4:5": "Вертикальный 4:5",
} as const;
export type Reframe = keyof typeof REFRAMES;

/** Change the kind of media: make a video out of the pictures, or pictures out of the video. */
export const CONVERSIONS = {
  video: "Видео из фото и картинок",
  photo: "Картинки из видео",
} as const;
export type Conversion = keyof typeof CONVERSIONS;

function conversionBrief(convert: Conversion, frame: Reframe | null): string {
  const inFrame = frame ? ` в кадре ${frame}` : "";
  return convert === "video"
    ? `Сделай из фото и картинок видео${inFrame}: смонтируй ролик (движение камеры, переходы, надписи из текста поста, по возможности музыка или озвучка), а не слайд-шоу из статичных кадров. Это видео заменит исходные картинки.`
    : `Сделай из видео картинки${inFrame}: выбери самые выразительные кадры (или обложку) и оформи их надписями из текста поста. Картинки заменят исходное видео.`;
}

function languageName(code: string): string {
  try {
    return new Intl.DisplayNames(["ru"], { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
}

export function adaptInstructions(
  sourceName: string,
  language: string | null,
  frame: Reframe | null,
  note: string | null,
  convert: Conversion | null = null,
): string | null {
  if (!language && !frame && !note && !convert) return null;
  return [
    `Основа — вариант «${sourceName}», его текст и медиа скопированы сюда.`,
    language &&
      `Адаптируй под аудиторию площадки, язык: ${languageName(language)} (${language}). Адаптировать нужно всё: заголовок, текст, хэштеги, а в видео и на картинках — речь (переозвучить), субтитры и надписи. Ничего на исходном языке остаться не должно. Это адаптация, а не дословный перевод.`,
    convert && conversionBrief(convert, frame),
    frame &&
      !convert &&
      `Переделай видео и картинки в кадр ${frame}. Перекомпонуй кадр, субтитры и надписи под новые пропорции: не растягивай, не обрезай важное и не добавляй чёрные поля.`,
    (language || frame || convert) && "Замени медиа на переделанные.",
    "Если что-то сделать не получается, спроси, а не отправляй как есть.",
    note && `\n\nПожелания человека (учесть обязательно):\n${note}`,
  ]
    .filter(Boolean)
    .join(" ");
}

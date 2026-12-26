import type { Guide, GuideLanguage } from "convex/shared/guides/types";
import { plain, type Words } from "@/guides/words";
import { formatDate } from "@/shared/format/dates";
import { goTo, shownLink } from "./share-text";
import { shotsOf, taken } from "./shots";

/** The day the pictures were taken, so somebody with an old print can tell. */
export function madeOn(guide: Guide, language: GuideLanguage) {
  const made = taken(guide)?.made;
  return made ? formatDate(made, language === "th" ? { locale: "th" } : {}) : "";
}

const INK = "#1d2433", SOFT = "#5d6472", LINE = "#d9d5cb", TINT = "#f3f0e8";
const FONT = 'Manrope, "Noto Sans Thai", "Sukhumvit Set", Thonburi, "Leelawadee UI", sans-serif';
/** The page's width and margin, and a step's picture. Drawn larger, so zooming in stays sharp. */
const W = 1080, EDGE = 56, PIC = { w: 460, h: 400 }, SHARP = 1.5;
const JPEG = { type: "image/jpeg", quality: 0.85 };
/** Off the page where the browser has it: there the file is made at once, not when the page (a guide is playing) is idle. */
const blank = () => ("OffscreenCanvas" in window ? new OffscreenCanvas(1, 1) : document.createElement("canvas"));
/** Thai has no spaces between words, so lines break where the browser's own dictionary says. */
function wrap(ctx: CanvasRenderingContext2D, text: string, width: number, language: GuideLanguage) {
  const lines = [""];
  for (const { segment, isWordLike } of new Intl.Segmenter(language, { granularity: "word" }).segment(text)) {
    const at = lines.length - 1, line = lines[at] + segment;
    // A full stop hangs over the edge rather than starting a line.
    if (lines[at] && (isWordLike || segment.length > 1) && ctx.measureText(line.trimEnd()).width > width) lines.push(segment.trimStart()); else lines[at] = line;
  }
  return lines;
}

/**
 * The whole guide as one picture for a chat: each step's words beside its screen, big enough to read on a phone without
 * zooming. Whoever gets it needs no login and no app.
 */
export async function drawPage(guide: Guide, language: GuideLanguage, words: Words): Promise<Blob> {
  const shots = shotsOf(guide), canvas = blank(), ctx = canvas.getContext("2d") as CanvasRenderingContext2D | null, th = language === "th";
  if (!ctx || !shots.every(Boolean)) throw new Error("A step has no picture");
  const images = await Promise.all(shots.map(async (shot) => { const image = new Image(); image.src = shot!.src; await image.decode(); return image; }));
  await Promise.all([700, 500].map((weight) => document.fonts.load(`${weight} 38px Manrope`)));

  /** Sets text from `y` down and gives where it ends. Without `draw` it only measures. */
  const set = (text: string, x: number, y: number, width: number, [weight, size, ink]: readonly [number, number, string], draw = true) => {
    ctx.font = `${weight} ${size}px ${FONT}`;
    const lines = wrap(ctx, text, width, language), tall = Math.round(size * (th ? 1.5 : 1.34));
    if (draw) { ctx.fillStyle = ink; ctx.textBaseline = "middle"; lines.forEach((line, i) => ctx.fillText(line, x, y + tall * (i + 0.5))); }
    return y + tall * lines.length;
  };
  const TITLE = [700, 56, INK] as const, WAY = [700, 32, INK] as const, SMALL = [500, 26, SOFT] as const, DO = [700, 36, INK] as const, WHY = [500, 28, SOFT] as const, IF = [500, 30, INK] as const;
  const dot = (label: string, x: number, y: number) => {
    ctx.fillStyle = INK;
    ctx.beginPath(); ctx.arc(x + 28, y + 28, 28, 0, Math.PI * 2); ctx.fill();
    ctx.font = `700 30px ${FONT}`; ctx.fillStyle = "#fff"; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(label, x + 28, y + 30); ctx.textAlign = "left";
  };
  const wide = W - EDGE * 2;
  const page = (draw: boolean) => {
    let y = set(guide.title[language], EDGE, 52, wide, TITLE, draw) + 8;
    y = set(`${th ? "ไปที่" : "Go to"} ${goTo(guide, language, words)}`, EDGE, y, wide, WAY, draw) + 28;
    guide.steps.forEach((step, i) => {
      if (draw) { ctx.fillStyle = LINE; ctx.fillRect(EDGE, y, wide, 2); }
      // A phone's screen stands beside the words. A computer's goes under them: cut to that size, it would lose the item's name.
      const top = y + 26, shot = shots[i]!, under = shot.w > shot.h, { w, h } = under ? { w: wide, h: 380 } : PIC;
      const left = under ? EDGE + 78 : EDGE, room = under ? wide - 78 : wide - PIC.w - 36;
      let end = set(plain(step.do[language], step, words), left, under ? top + 2 : top + 74, room, DO, draw);
      if (step.why) end = set(plain(step.why[language], step, words), left, end + (under ? 4 : 12), room, WHY, draw);
      const x = under ? EDGE : W - EDGE - w, at = under ? Math.max(end, top + 56) + 20 : top;
      if (draw) {
        dot(String(i + 1), EDGE, top);
        const high = (shot.w * h) / w, from = Math.max(0, Math.min(shot.h - high, shot.at * shot.h - high / 2));
        ctx.save();
        ctx.beginPath(); ctx.roundRect(x, at, w, h, 18); ctx.clip();
        ctx.drawImage(images[i], 0, from, shot.w, high, x, at, w, h);
        ctx.restore();
        ctx.strokeStyle = LINE; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.roundRect(x, at, w, h, 18); ctx.stroke();
      }
      y = Math.max(end, at + h) + 26;
    });
    if (guide.whatIf) {
      const { ask, steps } = guide.whatIf, inside = (at: number, paint: boolean) => {
        let end = set(ask[language], EDGE + 32, at + 28, wide - 64, DO, paint) + 10;
        steps.forEach((step, i) => { end = set(`${i + 1}. ${plain(step.do[language], step, words)}`, EDGE + 32, end, wide - 64, IF, paint) + 6; if (step.why && !guide.steps.some(({ why }) => why === step.why)) end = set(plain(step.why[language], step, words), EDGE + 32, end - 4, wide - 64, SMALL, paint) + 8; });
        return end + 22;
      };
      const end = inside(y, false);
      if (draw) { ctx.fillStyle = TINT; ctx.beginPath(); ctx.roundRect(EDGE, y, wide, end - y, 18); ctx.fill(); inside(y, true); }
      y = end + 20;
    }
    y = set(`${th ? "ภาพเป็นข้อมูลตัวอย่าง" : "Pictures show sample data"} · ${madeOn(guide, language)}`, EDGE, y + 8, wide, SMALL, draw);
    return set(`${th ? "ฉบับล่าสุด" : "Newest version"}: ${shownLink(guide)}`, EDGE, y, wide, SMALL, draw) + 40;
  };
  canvas.width = W * SHARP;
  canvas.height = page(false) * SHARP;
  ctx.scale(SHARP, SHARP);
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, W, canvas.height);
  ctx.imageSmoothingQuality = "high";
  page(true);
  if (!(canvas instanceof HTMLCanvasElement)) return canvas.convertToBlob(JPEG);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("No picture"))), JPEG.type, JPEG.quality));
}

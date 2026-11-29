import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Encoded length of a recording in milliseconds (requires ffprobe). */
export async function videoDurationMs(file: string) {
  const probe = async (args: string[]) => (await run("ffprobe", ["-v", "error", ...args, file])).stdout.trim();
  let seconds = Number(await probe(["-show_entries", "format=duration", "-of", "csv=p=0"]));
  if (!Number.isFinite(seconds)) {
    // Streamed WebM files can omit the container duration; fall back to the last video packet.
    const packets = await probe(["-select_streams", "v:0", "-show_entries", "packet=pts_time", "-of", "csv=p=0"]);
    seconds = Number(packets.split("\n").filter(Boolean).pop());
  }
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error(`Could not read the duration of ${path.basename(file)}`);
  return Math.round(seconds * 1000);
}

/** Solid colour painted at a known clock time at the start of every recording. */
export const SYNC_COLOR = "#ff00ff";
const SYNC_SEARCH_S = 5;

/**
 * Video time (ms) of the first frame showing the sync colour at the centre of the picture.
 * Magenta is far from anything the app renders (YUV ≈ 106/202/222 vs white 235/128/128).
 */
export async function syncFrameMs(file: string) {
  const filter = "crop=16:16:(iw-16)/2:(ih-16)/2,signalstats,metadata=print:file=-";
  const { stdout } = await run("ffmpeg", ["-v", "error", "-i", file, "-vf", filter, "-f", "null", "-"], { maxBuffer: 64 * 1024 * 1024 });
  let pts: number | undefined, u: number | undefined, v: number | undefined, before = false;
  for (const line of stdout.split("\n")) {
    const frame = /pts_time:([\d.]+)/.exec(line);
    if (frame) {
      if (pts !== undefined) before = true; // A complete earlier frame without the sync colour.
      [pts, u, v] = [Number(frame[1]), undefined, undefined];
      // The switch happens ~1 s after recording starts; never mistake later app frames for it.
      if (pts > SYNC_SEARCH_S) break;
    }
    u = Number(/UAVG=([\d.]+)/.exec(line)?.[1] ?? u);
    v = Number(/VAVG=([\d.]+)/.exec(line)?.[1] ?? v);
    if (pts !== undefined && u > 170 && v > 170) {
      // Without an earlier frame the video may have started after the switch, so the time is unproven.
      if (!before) throw new Error(`${path.basename(file)} starts on the sync colour; recording began too late`);
      return Math.round(pts * 1000);
    }
  }
  throw new Error(`No sync frame found in ${path.basename(file)}`);
}

import { execFile, spawn } from "node:child_process";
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
 * Streams ffmpeg output and stops decoding immediately once the sync frame is found.
 */
export function syncFrameMs(file: string): Promise<number> {
  const filter = "crop=16:16:(iw-16)/2:(ih-16)/2,signalstats,metadata=print:file=-";
  return new Promise((resolve, reject) => {
    const child = spawn(
      "ffmpeg",
      ["-v", "error", "-t", String(SYNC_SEARCH_S), "-i", file, "-vf", filter, "-f", "null", "-"],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let settled = false;
    let pending = "";
    let stderr = "";
    let pts: number | undefined, u: number | undefined, v: number | undefined, before = false;

    const finish = (outcome: { ok: true; value: number } | { ok: false; error: Error }) => {
      if (settled) return;
      settled = true;
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      if (outcome.ok) resolve(outcome.value);
      else reject(outcome.error);
    };

    const inspectLine = (line: string) => {
      if (settled) return;
      const frame = /pts_time:([\d.]+)/.exec(line);
      if (frame) {
        if (pts !== undefined) before = true; // A complete earlier frame without the sync colour.
        [pts, u, v] = [Number(frame[1]), undefined, undefined];
        if (pts > SYNC_SEARCH_S) {
          finish({ ok: false, error: new Error(`No sync frame found in ${path.basename(file)}`) });
          return;
        }
      }
      u = Number(/UAVG=([\d.]+)/.exec(line)?.[1] ?? u);
      v = Number(/VAVG=([\d.]+)/.exec(line)?.[1] ?? v);
      if (pts !== undefined && u > 170 && v > 170) {
        // Without an earlier frame the video may have started after the switch, so the time is unproven.
        if (!before) {
          finish({ ok: false, error: new Error(`${path.basename(file)} starts on the sync colour; recording began too late`) });
          return;
        }
        finish({ ok: true, value: Math.round(pts * 1000) });
      }
    };

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) inspectLine(line);
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => { stderr += chunk; });
    child.on("error", (error) => finish({ ok: false, error }));
    child.on("close", (code) => {
      if (pending) inspectLine(pending);
      if (!settled) {
        const detail = code && stderr.trim() ? `: ${stderr.trim()}` : "";
        finish({ ok: false, error: new Error(`No sync frame found in ${path.basename(file)}${detail}`) });
      }
    });
  });
}

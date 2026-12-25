import { useEffect, useState } from "react";
import { timeLeft } from "./timer";

/** Sound and vibration of the five-minute warning, wherever on the page the person is looking. */
let audio: AudioContext | null = null;
export const soundOn = () => audio !== null;

/** Only from a tap: a browser plays nothing otherwise. */
export function setSound(on: boolean) {
  void audio?.close();
  audio = on && typeof AudioContext !== "undefined" ? new AudioContext() : null;
}

/** Two short tones. */
function chime(context: AudioContext) {
  for (const at of [0, 0.35]) {
    const tone = context.createOscillator(), level = context.createGain();
    tone.frequency.value = 660;
    level.gain.setValueAtTime(0.15, context.currentTime + at);
    level.gain.exponentialRampToValueAtTime(0.001, context.currentTime + at + 0.3);
    tone.connect(level).connect(context.destination);
    tone.start(context.currentTime + at);
    tone.stop(context.currentTime + at + 0.3);
  }
}

/** Runs the warning once for one start on this device, also after a reload. */
function firstWarning(key: string) {
  try {
    if (sessionStorage.getItem(key)) return false;
    sessionStorage.setItem(key, "1");
  } catch { /* No storage: it may sound again after a reload. */ }
  return true;
}

/** The time left of a running treatment, ticking; rings once when the last five minutes begin. */
export function useTimeLeft(visitKey: string, startedAt: number, minutes: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, []);
  const time = timeLeft(startedAt, minutes, now);
  useEffect(() => {
    if (!time.ending || !firstWarning(`visit-warned:${visitKey}:${startedAt}`)) return;
    navigator.vibrate?.([200, 100, 200]);
    if (audio) chime(audio);
  }, [time.ending, visitKey, startedAt]);
  return time;
}

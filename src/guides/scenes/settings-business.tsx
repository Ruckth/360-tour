import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { SettingsForm } from "@/components/admin/AdminSettingsForm";
import { answer, createFakeConvex, write } from "../engine/fake-convex";
import { sampleSettings } from "../sample/resort";
import type { SceneMaker } from "./scene";

/** Settings › Business as the owner sees it: the resort's profile form. */
const nothing = () => undefined;

function Business() {
  const settings = useQuery(api.settings.settings.get, {});
  return settings ? <div className="mx-auto w-full max-w-6xl px-4 py-4 sm:px-6 sm:py-6"><SettingsForm section="business" settings={settings} onDirtyChange={nothing} /></div> : null;
}

export const settingsBusiness: SceneMaker = () => {
  let settings = sampleSettings();
  const client = createFakeConvex(
    [answer(api.settings.settings.get)(() => settings)],
    [write(api.settings.settings.update)(({ business }) => {
      settings = { ...settings, ...business, revision: settings.revision + 1, updatedAt: Date.now() };
      return null;
    })],
  );
  return { client, role: "owner", start: "/admin/settings", pages: { "/admin/settings": <Business /> } };
};

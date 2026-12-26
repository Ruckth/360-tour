import type { ReactNode } from "react";
import type { SceneClient } from "../engine/fake-convex";

/** One sample screen: the app's own pages over sample data kept in memory. */
export type Scene = {
  client: SceneClient;
  /** Who the sample person is. "manager" is a branch manager, "owner" the company owner. */
  role: "owner" | "manager";
  /** The page the first step starts on. */
  start: string;
  /** Every page the guide passes through, by its path: links between them work. */
  pages: Record<string, ReactNode>;
};
/** Called for each opening, so every play starts from the same data. */
export type SceneMaker = () => Scene;

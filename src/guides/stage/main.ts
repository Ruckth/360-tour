import { setUpStageWindow } from "../engine/stage-window";
import "./stage.css";

declare global { interface Window { /** All files named in the page have come (index.html). */ fetched: Promise<unknown> } }

// `warm`: the page only wants the files in the browser's store for later (index.html fetches them); nothing runs.
if (location.hash.includes("warm")) void window.fetched.then(() => parent.postMessage({ guideStage: true, type: "warm" }, "*"), () => undefined);
else {
  // The app's modules read the window as they load, so the frame's own window comes first.
  setUpStageWindow();
  void import("./stage").then(({ startStage }) => startStage());
}

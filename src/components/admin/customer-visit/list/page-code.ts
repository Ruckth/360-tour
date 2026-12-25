import { loadPart } from "../load/load-part";

const load = <Module>(part: () => Promise<Module>, then: (module: Module) => void = () => {}) => void loadPart(part).then(then, () => {});

/**
 * The code of a customer's page, fetched while today's list is read, so a tap waits for none of it. What doesn't
 * arrive is fetched by the page itself. Only VisitList imports this: from anything the page shows it would be an import cycle.
 */
export function loadPageCode() {
  load(() => import("../page/VisitPage"));
  load(() => import("./parts/ListBeside"));
  load(() => import("./parts/TodayStrip"));
  load(() => import("../page/visit-code"), (code) => code.loadVisitCode());
}

import { useMemo, useState } from "react";
import { useQueries, type RequestForQueries } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { HEALTH_CARD_FORMS } from "convex/shared/visitAnswers";
import type { VisitCardId } from "convex/shared/visitActivities";
import type { FunctionReturnType } from "convex/server";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { useStaffAccess } from "@/components/admin/staff-access";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { CameraPanel } from "../files/pieces/LazyCamera";
import { useOpenedFiles } from "../files/use-files";
import { RESULTS, useOpenedResults } from "../health/ui/common";
import { LAB_VIEWS, Reports } from "../health/ui/LabViews";
import { NUMBER_VIEWS, Numbers } from "../health/ui/NumbersViews";
import { Muscle, SCAN_VIEWS } from "../health/ui/ScanViews";
import type { ComparePanelProps } from "../types";
import { CompareFrame, useCustomerName } from "./CompareFrame";
import { closedSet, comparablePhotos, type PhotoAngle } from "./compare-rules";
import { ANSWER_VIEWS, AnswersCompare, type FormAnswers } from "./pieces/AnswersCompare";
import { BODY_VIEWS, BodyHistory, VISIT_VIEWS, VisitHistory } from "./pieces/HistoryViews";
import { PHOTO_VIEWS, PhotoCompare } from "./pieces/PhotoCompare";
import { FIRST_PHOTOS, photosQuery } from "./pieces/photos-query";
import { useRememberedView } from "./remember-view";

const TYPES = [
  ["cmp", "Photos"], ["nums", "Numbers"], ["lab", "Blood test"], ["scan", "Muscle"], ["body", "Body map"], ["answers", "Answers"], ["hist", "Visits"],
] as const;
type Type = (typeof TYPES)[number][0];
/** The types that read health results; reading them is written down, so only the one on screen asks. */
const HEALTH: readonly Type[] = ["nums", "lab", "scan"];
/** `?compare=files` is the card of forms and photos: its answers. */
const typeOf = (card: string): Type | undefined => card === "files" ? "answers" : TYPES.find(([id]) => id === card)?.[0];

const ids = <T extends string>(views: readonly (readonly [T, string])[]) => views.map(([id]) => id);
/** The charted health forms are records of their own (health results), not answers. */
const asked = (forms: FunctionReturnType<typeof api.visits.forms.list> | null | undefined) => (forms ?? []).filter((form) => !HEALTH_CARD_FORMS.includes(form.key));
type Permissions = ComparePanelProps["permissions"];

/** Which types this person may open at all, by their list alone: nothing is read to find out. */
function useMayCompare(permissions: Permissions): Type[] {
  const healthOn = useStaffAccess().customerSwitches?.health === true;
  const has = (...any: Permissions[number][]) => any.some((item) => permissions.includes(item));
  const health = healthOn && has("healthSee");
  const may: Record<Type, boolean> = {
    cmp: has("photoSee"), nums: health, lab: health, scan: health,
    body: has("treat", "care"), answers: has("forms", "care", "healthSee"), hist: has("care"),
  };
  return TYPES.flatMap(([id]) => may[id] ? [id] : []);
}

/** One thing over time, over the whole screen. Reading only; `card` is the one asked for in `?compare=`. */
export default function ComparePanel({ visit, customerId, permissions, card, onClose }: ComparePanelProps) {
  return customerId ? <Panel visit={visit} customerId={customerId} permissions={permissions} card={card} onClose={onClose} />
    : <CompareFrame description="Earlier results and visits of this customer." onClose={onClose}><p className="text-sm text-muted-foreground">Link a customer to compare.</p></CompareFrame>;
}

type BodyProps = Pick<ComparePanelProps, "visit" | "permissions"> & { customerId: Id<"customers"> };

function Panel({ visit, customerId, permissions, card, onClose }: BodyProps & Pick<ComparePanelProps, "card" | "onClose">) {
  const types = useMayCompare(permissions);
  // What is on screen stays on screen: a right taken away says so, and nothing else is opened instead.
  const [type, setType] = useState<Type | undefined>(() => typeOf(card) ?? types[0]);
  const name = useCustomerName(customerId, visit.key);
  const open = !!type && types.includes(type);
  const props = { visit, customerId, permissions };
  const setting = (id: VisitCardId) => visit.cards.find((item) => item.id === id)?.view;
  return (
    <CompareFrame name={name} description="Earlier results and visits of this customer." onClose={onClose}>
      {types.length > 1 ? (
        <ToggleGroup sizing="fit" variant="segmented" aria-label="What to compare" value={type!} onValueChange={(next: Type) => setType(next)}>
          {TYPES.filter(([id]) => types.includes(id)).map(([id, label]) => <ToggleGroupItem key={id} value={id}>{label}</ToggleGroupItem>)}
        </ToggleGroup>
      ) : types.length === 1 && open ? <h3 className="text-sm font-semibold">{TYPES.find(([id]) => id === type)![1]}</h3> : null}
      {!open ? <p role="status" className="text-sm">You can’t see this. Ask a manager if you need it.</p>
        : type === "cmp" ? <Photos {...props} setting={setting("cmp")} />
          : HEALTH.includes(type) ? <HealthView {...props} type={type} setting={setting(type as VisitCardId)} />
            : type === "answers" ? <Answers {...props} />
              : <History {...props} type={type as "body" | "hist"} />}
    </CompareFrame>
  );
}

const loading = <SkeletonRows label="Loading" rows={4} />;
const lost = (what: string) => <p role="status" className="text-sm">You can no longer see {what}.</p>;
const failed = <p role="alert" className="text-sm">Couldn’t open this. Close Compare and try again.</p>;

/** The one query of the type on screen; `null` asks nothing yet. */
function useOne<T>(request: RequestForQueries[string] | null): T | Error | undefined {
  const requests = useMemo((): RequestForQueries => request ? { one: request } : {}, [request]);
  return useQueries(requests).one as T | Error | undefined;
}

function Photos({ visit, customerId, permissions, setting }: BodyProps & { setting?: string }) {
  const opened = useOpenedFiles(customerId, useMemo(() => permissions.filter((item) => item === "photoSee"), [permissions]), { first: FIRST_PHOTOS });
  const request = useMemo(() => opened.ready ? photosQuery(customerId) : null, [opened.ready, customerId]);
  const answer = useOne<FunctionReturnType<typeof api.visits.files.list>>(request);
  const [view, setView] = useRememberedView("cmp", ids(PHOTO_VIEWS), setting);
  const [camera, setCamera] = useState<{ angle?: PhotoAngle; area?: string } | null>(null);
  if (answer instanceof Error) return lost("these photos");
  if (opened.failed) return failed;
  const files = answer?.page ?? opened.first;
  if (!files) return loading;
  return (
    <>
      {answer && !answer.isDone ? <p className="text-xs text-muted-foreground">Only the newest 100 photos are shown.</p> : null}
      <PhotoCompare full files={files} view={view} setView={setView} onTake={permissions.includes("photoAdd") ? (angle, area) => setCamera({ angle, area }) : undefined} />
      {camera ? <CameraPanel customerId={customerId} earlier={comparablePhotos(files)} area={camera.area ?? visit.activityKey} visit={visit} startAngle={camera.angle} onClose={() => setCamera(null)} /> : null}
    </>
  );
}

type Health = FunctionReturnType<typeof api.visits.health.results>;

function HealthView({ customerId, type, setting }: BodyProps & { type: Type; setting?: string }) {
  const healthOn = useStaffAccess().customerSwitches?.health === true;
  const opened = useOpenedResults(customerId, healthOn);
  const request = useMemo(() => opened.ready ? { query: api.visits.health.results, args: { customerId, limit: RESULTS } } : null, [opened.ready, customerId]);
  const live = useOne<Health>(request);
  if (!healthOn || live instanceof Error) return lost("these results");
  if (opened.failed) return failed;
  const data = live ?? opened.answer;
  if (!data) return loading;
  if (data.consent?.state !== "agreed") return <p role="status" className="text-sm">The customer hasn’t agreed to keeping health records, so nothing is shown.</p>;
  return (
    <>
      {data.more ? <p className="text-xs text-muted-foreground">Only the newest 100 results are shown.</p> : null}
      {type === "nums" ? <Nums data={data} setting={setting} customerId={customerId} /> : type === "lab" ? <Lab data={data} setting={setting} /> : <Scan data={data} setting={setting} />}
    </>
  );
}
const HEALTH_SEE: Permissions = ["healthSee"];
const NONE: Permissions = [];

function Nums({ data, setting, customerId }: { data: Health; setting?: string; customerId: Id<"customers"> }) {
  const [view, setView] = useRememberedView("nums", ids(NUMBER_VIEWS), setting);
  return <Numbers full data={data} view={view} setView={setView} customerId={customerId} add={false} />;
}
function Lab({ data, setting }: { data: Health; setting?: string }) {
  const [view, setView] = useRememberedView("lab", ids(LAB_VIEWS), setting);
  return <Reports full data={data} view={view} setView={setView} />;
}
function Scan({ data, setting }: { data: Health; setting?: string }) {
  const [view, setView] = useRememberedView("scan", ids(SCAN_VIEWS), setting);
  return <Muscle full data={data} view={view} setView={setView} />;
}

/** Every form, archived ones too: what was answered on them stays readable. */
function Answers({ customerId, permissions }: BodyProps) {
  // Health answers are only read by someone who opened them today.
  const healthOn = useStaffAccess().customerSwitches?.health === true;
  const opened = useOpenedFiles(customerId, healthOn && permissions.includes("healthSee") ? HEALTH_SEE : NONE);
  const list = useOne<FunctionReturnType<typeof api.visits.forms.list>>(useMemo(() => opened.ready ? { query: api.visits.forms.list, args: { history: true } } : null, [opened.ready]));
  const forms = list instanceof Error ? null : list;
  const requests = useMemo((): RequestForQueries => Object.fromEntries(asked(forms)
    .map((form) => [form.key, { query: api.visits.answers.compare, args: { customerId, formKey: form.key, limit: 10 } }])), [customerId, forms]);
  const answered = useQueries(requests);
  const [view, setView] = useRememberedView("answers", ids(ANSWER_VIEWS), undefined);
  if (list instanceof Error) return lost("these answers");
  if (opened.failed) return failed;
  const results = asked(forms).map((form) => ({ form, result: answered[form.key] as FunctionReturnType<typeof api.visits.answers.compare> | Error | undefined }));
  const waiting = !forms || results.some(({ result }) => result === undefined);
  const shown: FormAnswers[] = results.flatMap(({ form, result }) => {
    if (!result || result instanceof Error) return [];
    // A form of which nothing may be read at all is left out; a single closed set keeps its place and date.
    return result.answers.some((item) => !closedSet(item)) ? [{ key: form.key, name: form.name, answers: result.answers, more: result.more }] : [];
  });
  return waiting ? loading : <AnswersCompare forms={shown} view={view} setView={setView} />;
}

function History({ customerId, type }: BodyProps & { type: "body" | "hist" }) {
  const history = useOne<FunctionReturnType<typeof api.visits.care.history>>(useMemo(() => ({ query: api.visits.care.history, args: { customerId, limit: 50 } }), [customerId]));
  if (history instanceof Error) return lost(type === "body" ? "body maps" : "visits");
  if (!history) return loading;
  return type === "body" ? <Maps history={history} /> : <Past history={history} />;
}
function Maps({ history }: { history: FunctionReturnType<typeof api.visits.care.history> }) {
  const [view, setView] = useRememberedView("body", ids(BODY_VIEWS), undefined);
  return <BodyHistory visits={history.visits} more={history.more} view={view} setView={setView} />;
}
function Past({ history }: { history: FunctionReturnType<typeof api.visits.care.history> }) {
  const [view, setView] = useRememberedView("hist", ids(VISIT_VIEWS), undefined);
  return <VisitHistory visits={history.visits} more={history.more} view={view} setView={setView} />;
}

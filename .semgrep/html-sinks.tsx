// Fixtures for html-sinks.yml, checked by `semgrep --test` in scripts/audit-sast.sh. Not app code: the
// scan, ESLint and TypeScript all skip .semgrep/.
declare const userInput: string;
declare const el: HTMLElement;
declare function toHtml(text: string): { __html: string };

export function Inline() {
  // ruleid: raw-html-sink
  return <div dangerouslySetInnerHTML={{ __html: userInput }} />;
}

export function MultiLine() {
  // Semgrep starts a parenthesised JSX match at the "(".
  // ruleid: raw-html-sink
  return (
    <div
      className="card"
      dangerouslySetInnerHTML={{ __html: userInput }}
    />
  );
}

export function SeparateObject() {
  const html = { __html: userInput };
  // ruleid: raw-html-sink
  return <div dangerouslySetInnerHTML={html} />;
}

export function BuiltByCall() {
  // ruleid: raw-html-sink
  return <div dangerouslySetInnerHTML={toHtml(userInput)} />;
}

export function SpreadProps() {
  // ruleid: raw-html-sink
  const props = { className: "card", dangerouslySetInnerHTML: { __html: userInput } };
  return <div {...props} />;
}

export function ComputedKey() {
  // ruleid: raw-html-sink
  const props = { ["dangerouslySetInnerHTML"]: { __html: userInput } };
  return <div {...props} />;
}

export function StaticHtml() {
  // ok: raw-html-sink
  return <div dangerouslySetInnerHTML={{ __html: "<b>Static</b>" }} />;
}

export function Text() {
  // ok: raw-html-sink
  return <div title={userInput}>{userInput}</div>;
}

export function domSinks() {
  // ruleid: raw-html-sink
  el.innerHTML = userInput;
  // ruleid: raw-html-sink
  el["innerHTML"] = userInput;
  // ruleid: raw-html-sink
  el.innerHTML += userInput;
  // ruleid: raw-html-sink
  el.outerHTML = userInput;
  // ruleid: raw-html-sink
  el["outerHTML"] = userInput;
  // ruleid: raw-html-sink
  el.insertAdjacentHTML("beforeend", userInput);
  // ruleid: raw-html-sink
  el["insertAdjacentHTML"]("beforeend", userInput);
  // ruleid: raw-html-sink
  document.write(userInput);
  // ruleid: raw-html-sink
  document.write("<p>", userInput, "</p>");
  // ruleid: raw-html-sink
  document["write"](userInput);
  // ruleid: raw-html-sink
  document["writeln"]("<p>", userInput);
  // ok: raw-html-sink
  document.write("<p>Static</p>", "<p>Also static</p>");
  // ok: raw-html-sink
  el.innerHTML = "";
  // ok: raw-html-sink
  el.textContent = userInput;
  // ok: raw-html-sink
  el.setAttribute("title", userInput);
}

export function plainObjects() {
  // A plain object with an innerHTML field is not a DOM element.
  const draft = { innerHTML: "", outerHTML: "" };
  // ok: raw-html-sink
  draft.innerHTML = userInput;
  // ok: raw-html-sink
  draft["outerHTML"] = userInput;
  let typed: { innerHTML: string } = { innerHTML: "" };
  // ok: raw-html-sink
  typed.innerHTML = userInput;
  return [draft, typed];
}

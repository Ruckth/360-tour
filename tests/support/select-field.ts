import { act } from "react";

export async function openSelect(trigger: HTMLElement) {
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  return [...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')];
}

export async function chooseOption(trigger: HTMLElement, label: string) {
  const options = await openSelect(trigger);
  const option = options.find(item => item.textContent === label);
  if (!option) throw new Error(`Missing option "${label}". Choices: ${options.map(item => item.textContent).join(", ")}`);
  await act(async () => option.click());
}

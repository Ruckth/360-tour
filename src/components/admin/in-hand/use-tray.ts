import { useState } from "react";

/** Which choice of the bar is open, one at a time. `done`: something was chosen in it, so Enter then means the main button. */
export function useTray<Tray extends string>(saving: boolean, first: Tray | null = null) {
  const [tray, setTray] = useState(first), [chose, setChose] = useState(false);
  return {
    setTray,
    opens: (name: Tray) => ({ open: tray === name, disabled: saving, chose, onOpenChange: (open: boolean) => { setChose(false); setTray(open ? name : null); } }),
    done: () => { setChose(true); setTray(null); },
  };
}

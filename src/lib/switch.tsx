// Apple Liquid Glass Switch for Piko Settings with blue active tint.

import { useState, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  GlassSwitch,
  SPRINGS,
  springFrom,
  type SpringConfig,
} from "@zakisheriff/liquid-glass";
import "@zakisheriff/liquid-glass/styles.css";
import "./switch.css";

// Keep switch motion smooth and settled without wobble.
const pikoSprings = SPRINGS as unknown as Record<keyof typeof SPRINGS, SpringConfig>;
pikoSprings.snap = springFrom(0.32, 1);
pikoSprings.lift = springFrom(0.24, 1);
pikoSprings.settle = springFrom(0.32, 1);
pikoSprings.release = springFrom(0.34, 1);
pikoSprings.jelly = springFrom(0.24, 1);

export type SwitchBridge = {
  get: (key: string) => boolean;
  set: (key: string, value: boolean) => void;
  disabled?: (key: string) => boolean;
};

function SwitchHost({
  slotKey,
  label,
  bridge,
}: {
  slotKey: string;
  label: string;
  bridge: SwitchBridge;
}) {
  const [checked, setChecked] = useState(() => bridge.get(slotKey));

  useEffect(() => {
    setChecked(bridge.get(slotKey));
  }, [bridge, slotKey]);

  return (
    <GlassSwitch
      checked={checked}
      tint="#0a84ff"
      aria-label={label}
      disabled={bridge.disabled?.(slotKey) ?? false}
      onChange={(next) => {
        setChecked(next);
        bridge.set(slotKey, next);
      }}
    />
  );
}

export function mountSwitches(root: ParentNode, bridge: SwitchBridge): () => void {
  const roots: Root[] = [];
  root.querySelectorAll<HTMLElement>("[data-switch]").forEach((slot) => {
    const slotKey = slot.dataset.switch;
    if (!slotKey) return;
    const host = createRoot(slot);
    roots.push(host);
    host.render(
      <SwitchHost slotKey={slotKey} label={slot.dataset.switchLabel ?? ""} bridge={bridge} />,
    );
  });
  return () => {
    for (const host of roots) host.unmount();
  };
}

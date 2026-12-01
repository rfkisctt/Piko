// Apple Liquid Glass Switch for Piko Settings
// The real refracting switch from @zakisheriff/liquid-glass: the knob is a
// clear lens that lifts out of the track, drags, and drops back with a wobble.
// The bridge below keeps the rest of the settings renderer unchanged.

import { useState, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { GlassSwitch } from "@zakisheriff/liquid-glass";
import "@zakisheriff/liquid-glass/styles.css";
import "./switch.css";

export type SwitchBridge = {
  get: (key: string) => boolean;
  set: (key: string, value: boolean) => void;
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
      aria-label={label}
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

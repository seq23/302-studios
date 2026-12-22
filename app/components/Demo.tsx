// The sample studio's frame (registry `demo: true`; Me.demo): a one-line banner on every screen and the
// disclaimer under every screen and the kit page. Nothing here exists in a client's studio.
import { useEffect } from "react";
import { useApp } from "../state";

export const DEMO_DISCLAIMER = "Demo studio. Nova Bellamy, her numbers and the brands shown are made up. Footage is licensed stock or used with consent.";
export const DEMO_GET_YOURS = "mailto:info@my302studio.com?subject=I%20saw%20the%20sample%20studio";

export function DemoBanner() {
  const demo = !!useApp().me?.demo;
  // The sticky sidebar starts under the banner.
  useEffect(() => {
    if (!demo) return;
    document.documentElement.style.setProperty("--demo-bar", "2.5rem");
    return () => {
      document.documentElement.style.removeProperty("--demo-bar");
    };
  }, [demo]);
  if (!demo) return null;
  return (
    <div className="demo-banner" role="note" data-demo-banner>
      <span>Sample studio, pretend data.</span>
      <a href={DEMO_GET_YOURS}>Get your own →</a>
    </div>
  );
}

export function DemoDisclaimer() {
  if (!useApp().me?.demo) return null;
  return (
    <p className="demo-disclaimer" data-demo-disclaimer>
      {DEMO_DISCLAIMER}
    </p>
  );
}

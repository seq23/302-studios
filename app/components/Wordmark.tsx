// The studio's wordmark, set in its theme's display face (studios/<slug>.json → theme.wordmark).
// Text by default: one component, a theme per studio. A client's own logo, when it gave one, is
// shown beside the name (an <img>, never inline SVG: an uploaded SVG must not run in the page).
import { studio } from "../lib/studio";

export function Wordmark({ size = "md" }: { size?: "md" | "lg" }) {
  const w = studio().wordmark;
  const hasLogo = studio().logo === true;
  return (
    <span className={`wordmark wordmark-${size}${hasLogo ? " wordmark-has-logo" : ""}`} aria-label={studio().appName}>
      {hasLogo ? (
        <span className="wordmark-logo">
          <img src="/api/studio/logo" alt={studio().appName} width={size === "lg" ? 64 : 32} height={size === "lg" ? 64 : 32} />
        </span>
      ) : w.mark ? (
        <span className="wordmark-mark" aria-hidden="true">
          {w.mark}
        </span>
      ) : null}
      <span className="wordmark-text" aria-hidden="true">
        <span className="wordmark-name">{w.name}</span>
        {w.tag ? <span className="wordmark-tag">{w.tag}</span> : null}
      </span>
    </span>
  );
}

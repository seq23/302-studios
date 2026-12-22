// ROUTE LEDGER (collision slot): one line per screen. scripts/validators/screens-registered.mjs
// checks every file in app/pages has a route here and a help guide in help/guides.
import { Navigate, Outlet, Route, Routes } from "react-router-dom";
import { Shell } from "./components/Shell";
import { useApp } from "./state";
import { studio } from "./lib/studio";
import { Login } from "./pages/Login";
import { Home } from "./pages/Home";
import { Dump } from "./pages/Dump";
import { Review } from "./pages/Review";
import { Calendar } from "./pages/Calendar";
import { Clipping } from "./pages/Clipping";
import { ClientBrain } from "./pages/ClientBrain";
import { Research } from "./pages/Research";
import { Stats } from "./pages/Stats";
import { Voice } from "./pages/Voice";
import { Settings } from "./pages/Settings";
import { Setup } from "./pages/Setup";
import { Start } from "./pages/Start";
import { Connect } from "./pages/Connect";
import { Deals } from "./pages/Deals";
import { MediaKit } from "./pages/MediaKit";
import { MediaKitPrint } from "./pages/MediaKit";
import { Help } from "./pages/Help";
import { HelpGuide } from "./pages/HelpGuide";
import { Photos } from "./pages/Photos";
import { DumpFiles } from "./pages/DumpFiles";
import { Sponsored } from "./pages/Sponsored";
import { RejectedBin } from "./components/RejectedBin";
import { Lanes } from "./pages/Lanes";
import { DemoBanner, DemoDisclaimer } from "./components/Demo";
import { Work } from "./pages/Work";
import { BrandExamples } from "./pages/BrandExamples";

export function App() {
  const { me, ready, unreachable, paused, refreshMe } = useApp();
  if (!ready) return null;
  if (!me && unreachable) return <Unreachable onRetry={refreshMe} words={paused ?? undefined} />;
  return (
    <>
    <DemoBanner />
    <Routes>
      <Route element={<KitFrame />}>
        <Route path="/kit/:slug" element={<MediaKit />} />
        <Route path="/kit/:slug/print" element={<MediaKitPrint />} />
      </Route>
      {!me ? (
        <Route path="*" element={<Login />} />
      ) : (
        <Route element={<Shell />}>
          <Route index element={<Home />} />
          <Route path="/dump" element={<Dump />} />
          <Route path="/dump/:id" element={<Dump />} />
          <Route path="/dump/:id/files" element={<DumpFiles />} />
          <Route path="/photos" element={<Photos />} />
          <Route path="/review" element={<Review />} />
          <Route path="/calendar" element={<Calendar />} />
          <Route path="/calendar/bin" element={<RejectedBin />} />
          <Route path="/brain" element={<ClientBrain />} />
          <Route path="/research" element={<Research />} />
          <Route path="/stats" element={<Stats />} />
          <Route path="/voice" element={<Voice />} />
          <Route path="/settings" element={<Settings />} />
          {/* Screens that need her own keys or accounts: a sample visitor is sent Home (worker/lib/demo.ts). */}
          <Route element={<NotInDemo />}>
            <Route path="/start" element={<Start />} />
            <Route path="/setup" element={<Setup />} />
            <Route path="/settings/connections" element={<Connect />} />
            <Route path="/clipping" element={<Clipping />} />
          </Route>
          <Route path="/deals" element={<Deals />} />
          <Route path="/deals/sponsored" element={<Sponsored />} />
          <Route path="/deals/sponsored/:id" element={<Sponsored />} />
          <Route path="/lanes" element={<Lanes />} />
          <Route path="/work" element={<Work />} />
          <Route path="/work/:id" element={<Work />} />
          <Route path="/brand-examples" element={<BrandExamples />} />
          <Route path="/help" element={<Help />} />
          <Route path="/help/:slug" element={<HelpGuide />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      )}
    </Routes>
    </>
  );
}

/** /api/me failed for a reason other than "not logged in": say so and offer a retry. */
/** The public kit pages carry the demo disclaimer in a sample studio. */
function KitFrame() {
  return (
    <>
      <Outlet />
      <DemoDisclaimer />
    </>
  );
}

/** Routes under this need her own accounts: in a sample studio they go Home. */
function NotInDemo() {
  const { me } = useApp();
  return me?.demo ? <Navigate to="/" replace /> : <Outlet />;
}

function Unreachable({ onRetry, words }: { onRetry: () => Promise<void>; words?: string }) {
  return (
    <div className="login-wrap">
      <div className="login-card">
        <div className="login-title">
          <h1>{studio().appName}</h1>
        </div>
        <p className="section">{words ?? "We could not reach your dashboard just now. Check your connection, then try again."}</p>
        <button type="button" className="btn big block" data-primary onClick={() => void onRetry()}>
          Try again
        </button>
      </div>
    </div>
  );
}

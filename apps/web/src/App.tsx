import { lazy, Suspense, useEffect, type ReactNode } from "react";
import { flushPendingReviews, releaseHeldReview } from "./lib/api";
import { useLocation } from "./lib/router";
import { hideSplash } from "./lib/splash";
import { AddScreen } from "./screens/Add";
import { CardScreen } from "./screens/Card";
import { CardsScreen } from "./screens/Cards";
import { ReviewScreen } from "./screens/Review";
import { TodayScreen } from "./screens/Today";
import { TabBar } from "./ui/TabBar";

// Screens opened now and then load on first visit, each in a chunk of its own with what only it
// needs (passkeys, unzip, grammar forms): the start of the app, Today and a session, stays small.
// The service worker precaches every chunk, so they open at once after the first launch.
const AccessScreen = lazy(() => import("./screens/Access").then((m) => ({ default: m.AccessScreen })));
const GrammarScreen = lazy(() => import("./screens/Grammar").then((m) => ({ default: m.GrammarScreen })));
const InviteScreen = lazy(() => import("./screens/Invite").then((m) => ({ default: m.InviteScreen })));
const LeechesScreen = lazy(() => import("./screens/Leeches").then((m) => ({ default: m.LeechesScreen })));
const LoginScreen = lazy(() => import("./screens/Login").then((m) => ({ default: m.LoginScreen })));
const PicturesScreen = lazy(() => import("./screens/Pictures").then((m) => ({ default: m.PicturesScreen })));
const ShadowingScreen = lazy(() => import("./screens/Shadowing").then((m) => ({ default: m.ShadowingScreen })));
const SoundsScreen = lazy(() => import("./screens/Sounds").then((m) => ({ default: m.SoundsScreen })));
const StatsScreen = lazy(() => import("./screens/Stats").then((m) => ({ default: m.StatsScreen })));

/** Nothing while a lazy screen's chunk loads: it takes a moment, a spinner would only flash. */
const Lazy = ({ children }: { children: ReactNode }) => <Suspense fallback={null}>{children}</Suspense>;

export function App() {
  const { route, param, group, root, all } = useLocation();

  // Today lifts the splash itself once its numbers are in.
  useEffect(() => {
    if (route !== "today") hideSplash();
  }, [route]);

  useEffect(() => {
    // Nobody is signed in yet on these, and a stored review would send the browser to /login.
    if (location.pathname === "/login" || location.hash.startsWith("#/invite/")) return;
    // A rating held for going back that the closed app never sent.
    void releaseHeldReview();
    const onOnline = () => void flushPendingReviews();
    addEventListener("online", onOnline);
    return () => removeEventListener("online", onOnline);
  }, []);

  if (route === "login") return <Lazy><LoginScreen /></Lazy>;
  if (route === "invite") return <Lazy><InviteScreen code={param!} /></Lazy>;
  // A group gets a fresh screen per filter, so going from one tag to another starts over.
  const groupKey = group && JSON.stringify(group);
  if (route === "review") return <ReviewScreen key={`meaning${groupKey}`} mode="meaning" group={group} />;
  if (route === "listen") return <ReviewScreen key={`listening${groupKey}`} mode="listening" group={group} />;
  // "Learn" on a card or a group: a session on those words alone, as "Learn" on Today is on the pool.
  if (route === "learn")
    return param ? (
      <ReviewScreen key={`learn${param}`} mode="mixed" all session focus={{ card: Number(param) }} />
    ) : (
      <ReviewScreen key={`learn${groupKey}`} mode="mixed" all session focus={{ group: group ?? {} }} />
    );
  // "Learn" on Today: new words and reviews together, a stretch of answers at a time.
  if (route === "session") return <ReviewScreen key="session" mode="mixed" all session />;
  if (route === "grammar") return <Lazy><GrammarScreen /></Lazy>;
  if (route === "mix") return <ReviewScreen key={`mixed${groupKey}${all ? ":all" : ""}`} mode="mixed" group={group} all={all} />;
  // The speech schedule one way only: said aloud, or picked from options.
  if (route === "speech") return <ReviewScreen key={`speech${groupKey}`} mode="mixed" only="aloud" group={group} />;
  if (route === "choose") return <ReviewScreen key={`choose${groupKey}`} mode="mixed" only="choice" group={group} />;
  if (route === "shadow") return <Lazy><ShadowingScreen /></Lazy>;
  if (route === "sounds") return <Lazy><SoundsScreen /></Lazy>;

  return (
    <div className="shell">
      {route === "add" ? (
        <AddScreen />
      ) : route === "cards" ? (
        <CardsScreen key="cards" filter={param === "queued" || param === "paused" || param === "phrases" ? param : undefined} root={root} />
      ) : route === "card" ? (
        <CardScreen key={param} id={Number(param)} />
      ) : route === "stats" ? (
        <Lazy><StatsScreen /></Lazy>
      ) : route === "leeches" ? (
        <Lazy><LeechesScreen /></Lazy>
      ) : route === "access" ? (
        <Lazy><AccessScreen /></Lazy>
      ) : route === "pictures" ? (
        <Lazy><PicturesScreen /></Lazy>
      ) : (
        <TodayScreen />
      )}
      <TabBar route={route} />
    </div>
  );
}

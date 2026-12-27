import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import icon from "@/assets/memnoter-icon.png";
import { voiceFor } from "./voice";

const hold = 3400;
const exit = 420;

// A short welcome before the cursor tour starts.
export function OnboardingIntro({ onDone, muted }: { onDone: () => void; muted: boolean }) {
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (leaving) {
      const timeout = window.setTimeout(onDone, exit);
      return () => window.clearTimeout(timeout);
    }
    // With a recorded welcome, stay until it has been said.
    const clip = muted ? undefined : voiceFor("welcome");
    const audio = clip ? new Audio(clip) : undefined;
    let held = false, heard = !audio;
    const leave = () => { if (held && heard) setLeaving(true); };
    if (audio) {
      audio.onended = audio.onerror = () => { heard = true; leave(); };
      void audio.play().catch(() => { heard = true; leave(); });
    }
    const timeout = window.setTimeout(() => { held = true; leave(); }, hold);
    return () => { window.clearTimeout(timeout); audio?.pause(); };
  }, [leaving, onDone]);

  return <div className="tour-welcome" data-leaving={leaving || undefined}>
    <Button className="tour-welcome-skip" variant="ghost" size="sm" onClick={() => setLeaving(true)}>Skip</Button>
    <h1>
      <span className="tour-welcome-to">Welcome to</span>{" "}
      <span className="tour-welcome-name"><img src={icon} alt="" />Memnoter</span>
    </h1>
    <p>Where everything you learn comes together.</p>
  </div>;
}

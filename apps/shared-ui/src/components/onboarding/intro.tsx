import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import icon from "@/assets/memnoter-icon.png";

const hold = 3400;
const exit = 420;

// A short welcome before the cursor tour starts.
export function OnboardingIntro({ onDone }: { onDone: () => void }) {
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (leaving) {
      const timeout = window.setTimeout(onDone, exit);
      return () => window.clearTimeout(timeout);
    }
    const timeout = window.setTimeout(() => setLeaving(true), hold);
    return () => window.clearTimeout(timeout);
  }, [leaving, onDone]);

  return <div className="tour-welcome" data-leaving={leaving || undefined}>
    <Button className="tour-welcome-skip" variant="ghost" size="sm" onClick={() => setLeaving(true)}>Skip</Button>
    <h1>
      <span className="tour-welcome-to">Welcome to</span>{" "}
      <span className="tour-welcome-name"><img src={icon} alt="" />Memnoter</span>
    </h1>
    <p>Write notes, study your files and lectures, and remember all of it.</p>
  </div>;
}

import { LockKeyhole } from "lucide-react";
import { useEffect, useState, type CSSProperties } from "react";
import { Button } from "@/components/ui/button";

const ideas = [
  {
    heading: "Your notes are your flashcards.",
    body: "Write a question and its answer in your notes. Memnoter turns that line into a card.",
    duration: 5000,
  },
  {
    heading: "Cards come back just before you forget.",
    body: "As you remember more, there’s more time between reviews.",
    duration: 5200,
  },
  {
    heading: "Everything stays on your device.",
    body: "No account needed. Your notes are available offline, with automatic backups.",
    duration: 4600,
  },
];

function Remembering() {
  return <svg viewBox="0 0 380 210">
    <path className="tour-axis" d="M10 180H370" />
    <path className="tour-curve-guide" d="M10 30C40 130 90 160 370 170" />
    <path className="tour-curve" pathLength="1" d="M10 30C22 100 40 122 56 128V30C76 96 104 116 128 120V30C170 84 214 102 252 106V30C300 56 340 66 370 70" />
    {[[56, 1100], [128, 1900], [252, 3300]].map(([x, delay]) =>
      <circle key={x} className="tour-review-dot" cx={x} cy="180" r="5" style={{ animationDelay: `${delay}ms` }} />)}
    <text x="10" y="202">Today</text><text x="324" y="202">1 month</text>
  </svg>;
}

function Devices() {
  return <>
    <div className="tour-device tour-laptop"><span /><span /><span /></div>
    <div className="tour-device-link" />
    <div className="tour-device-packet"><LockKeyhole size={13} /></div>
    <div className="tour-device tour-phone"><span /><span /><span /></div>
    <p className="tour-device-caption">Sync is optional and end-to-end encrypted</p>
  </>;
}

export function OnboardingIntro({ onDone }: { onDone: () => void }) {
  const [idea, setIdea] = useState(0);
  const { heading, body, duration } = ideas[idea];

  useEffect(() => {
    const timeout = window.setTimeout(() => idea === ideas.length - 1 ? onDone() : setIdea(idea + 1), duration);
    return () => window.clearTimeout(timeout);
  }, [idea, duration, onDone]);

  return <div className="tour-intro-wrap">
    <div className="tour-intro">
      <Button className="tour-intro-skip" variant="ghost" onClick={onDone} aria-label="Skip introduction">Skip</Button>
      <div className="tour-illustration" key={idea} aria-hidden="true">
        {idea === 0 && <>
          <p className="tour-card-line">The red planet <span>::</span> <span>Mars</span></p>
          <div className="tour-flip">
            <div className="tour-flip-inner">
              <div className="tour-face">The red planet</div>
              <div className="tour-face tour-face-back">Mars</div>
            </div>
          </div>
        </>}
        {idea === 1 && <Remembering />}
        {idea === 2 && <Devices />}
      </div>
      <div className="tour-intro-copy" aria-live="polite">
        <div key={idea}>
          <h2>{heading}</h2>
          <p>{body}</p>
        </div>
      </div>
      <div className="tour-intro-progress" aria-hidden="true">
        {ideas.map((entry, i) => <span key={entry.heading}>
          <i data-state={i === idea ? "active" : i < idea ? "done" : "waiting"} style={{ "--tour-idea-duration": `${duration}ms` } as CSSProperties} />
        </span>)}
      </div>
    </div>
  </div>;
}

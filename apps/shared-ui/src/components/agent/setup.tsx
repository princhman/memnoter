import { useEffect, useState, type ReactNode } from "react";
import { useSelector } from "@tanstack/react-store";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { AgentId } from "@/lib/agent/settings";
import { CANCELLED, cancelSetup, checkSetup, resumeSetup, setup, setupPercent, setupStep, setupSummary, type Probe } from "@/lib/agent/setup";

/** What is missing, asked while this is on screen and after each set up. */
export function useProbe(agent: AgentId) {
  const running = useSelector(setup, state => state.running);
  const [checked, setChecked] = useState<{ agent: AgentId; probe?: Probe }>();
  useEffect(() => { void resumeSetup(); }, []);
  useEffect(() => {
    if (running) return;
    let live = true;
    void checkSetup(agent).then(probe => { if (live) setChecked({ agent, probe }); });
    return () => { live = false; };
  }, [agent, running]);
  return checked?.agent === agent ? checked.probe : undefined;
}

/** The Set up button, what it will do, and how it is going. */
export function SetupControls({ agent, probe, onSetUp }: { agent: AgentId; probe?: Probe; onSetUp: () => void }): ReactNode {
  const state = useSelector(setup, state => state);
  if (state.running === agent) return <div className="flex flex-col items-start gap-2">
    <p><span role="status">{setupStep(agent, state)}</span> {setupPercent(state)}</p>
    <Button size="sm" variant="outline" onClick={cancelSetup}>Cancel</Button>
  </div>;
  const failed = state.failed?.agent === agent ? state.failed.text : undefined;
  const summary = probe && setupSummary(agent, probe);
  return <div className="flex flex-col items-start gap-2">
    {failed ? <p role="alert" className={failed === CANCELLED ? "text-muted-foreground" : "text-destructive"}>{failed}</p> : summary && <p className="text-muted-foreground">{summary}</p>}
    <Button size="sm" disabled={!!state.running} onClick={onSetUp}><Download />{failed ? "Try again" : "Set up"}</Button>
  </div>;
}

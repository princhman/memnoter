import { useState, type ReactNode } from "react";
import { useSelector } from "@tanstack/react-store";
import { LogIn } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { openExternalLink } from "@/lib/backend";
import type { AgentId } from "@/lib/agent/settings";
import { cancelSignIn, sendSignInCode, signIn, type SignInMethod } from "@/lib/agent/sign-in";

/** Claude's page shows a code when it was opened by hand. */
function CodeField() {
  const [code, setCode] = useState("");
  const [short, setShort] = useState(false);
  return <form className="flex w-full max-w-sm flex-col gap-1" onSubmit={event => {
    event.preventDefault();
    // The CLI wants the whole code, which has a # in it.
    if (!code.trim().includes("#")) return setShort(true);
    void sendSignInCode(code);
    setCode("");
  }}>
    <div className="flex gap-2">
      <Input aria-label="Code from the browser" placeholder="Paste the code from the browser" autoComplete="off" spellCheck={false}
        value={code} onChange={event => { setCode(event.target.value); setShort(false); }} className="h-7 bg-muted" />
      <Button type="submit" size="sm" variant="outline" disabled={!code.trim()}>Continue</Button>
    </div>
    {short && <p role="alert" className="text-destructive">Copy the whole code, including the # in the middle.</p>}
  </form>;
}

function Waiting({ agent }: { agent: AgentId }) {
  const link = useSelector(signIn, state => state.link);
  const [opened, setOpened] = useState(false);
  return <div className="flex w-full flex-col items-start gap-2">
    <p role="status">Finish signing in in your browser</p>
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="outline" onClick={cancelSignIn}>Cancel</Button>
      {link && <Button size="sm" variant="ghost" onClick={() => { setOpened(true); openExternalLink(link); }}>Open the sign-in page</Button>}
    </div>
    {opened && agent === "claude" && <CodeField />}
  </div>;
}

/** The Sign in button, and what it turns into while the browser is open. */
export function SignInControls({ agent, onSignIn, children }: { agent: AgentId; onSignIn: (method?: SignInMethod) => void; children?: ReactNode }) {
  const waiting = useSelector(signIn, state => state.waiting);
  const failed = useSelector(signIn, state => state.failed);
  if (waiting === agent) return <Waiting agent={agent} />;
  return <div className="flex flex-col items-start gap-2">
    {failed?.agent === agent && <p role="alert" className="text-muted-foreground">{failed.text}</p>}
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" disabled={!!waiting} onClick={() => onSignIn()}><LogIn />Sign in</Button>
      {agent === "claude" && <DropdownMenu>
        <DropdownMenuTrigger render={<Button size="sm" variant="ghost" disabled={!!waiting} />}>Other ways</DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-auto">
          <DropdownMenuItem onClick={() => onSignIn("console")}>Anthropic Console (API billing)</DropdownMenuItem>
          <DropdownMenuItem onClick={() => onSignIn("sso")}>Single sign-on (SSO)</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>}
      {children}
    </div>
  </div>;
}

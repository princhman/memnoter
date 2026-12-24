import { useEffect, useState } from "react";
import { useSelector } from "@tanstack/react-store";
import { SignInControls } from "@/components/agent/sign-in";
import { agentSettings, AGENT_NAMES, setAgentSettings, type AgentId, type ApprovalLevel } from "@/lib/agent/settings";
import { checkAccount, signIn, startSignIn, type Account } from "@/lib/agent/sign-in";
import { SettingSwitch, settingRowClass } from "./setting-switch";
import { settingsCopy, type SettingCopy } from "./settings-copy";
import { StudyChoice } from "./study-option-fields";

const APPROVALS = [["all", "Every change"], ["delete", "Only deletions"], ["never", "Never"]] as const;

function ChoiceRow({ setting, value, choices, onChange }: { setting: SettingCopy; value: string; choices: readonly (readonly [string, string])[]; onChange: (value: string) => void }) {
  return <div id={setting.id} className={`${settingRowClass} items-center`}>
    <div className="flex flex-col gap-1">
      <h2 className="font-medium">{setting.label}</h2>
      {setting.description && <p className="text-sm text-muted-foreground">{setting.description}</p>}
    </div>
    <StudyChoice label={setting.label} value={value} choices={choices} onChange={onChange} />
  </div>;
}

const ACCOUNTS: Record<Account, string> = { "signed-in": "Signed in", "signed-out": "Signed out", missing: "Not installed", unknown: "Could not check" };

/** Whether the chosen agent is signed in, asked only while this can be seen. */
function AccountRow({ agent }: { agent: AgentId }) {
  const waiting = useSelector(signIn, state => state.waiting);
  const [checked, setChecked] = useState<{ agent: AgentId; account?: Account }>();
  useEffect(() => {
    if (waiting === agent) return;
    let live = true;
    void checkAccount(agent).then(account => { if (live) setChecked({ agent, account }); });
    return () => { live = false; };
  }, [agent, waiting]);
  const account = checked?.agent === agent ? checked.account : undefined;
  return <div id={settingsCopy.agentAccount.id} className="flex scroll-mt-4 flex-col gap-2">
    <div className="flex flex-col gap-1">
      <h2 className="font-medium">{settingsCopy.agentAccount.label}</h2>
      <p role="status" className="text-sm text-muted-foreground">{`${AGENT_NAMES[agent]}: ${waiting === agent ? "Signing in" : account ? ACCOUNTS[account] : "Checking"}`}</p>
    </div>
    {(account === "signed-out" || waiting === agent) && <div className="text-sm"><SignInControls agent={agent} onSignIn={method => void startSignIn(agent, method)} /></div>}
  </div>;
}

export function AgentsSection({ visible, shown }: { visible: (setting: SettingCopy) => boolean; shown: boolean }) {
  const { enabled, agent, approval } = useSelector(agentSettings, state => state);
  return <div className="flex flex-col gap-4">
    {visible(settingsCopy.agentChat) && <SettingSwitch setting={settingsCopy.agentChat} checked={enabled} onCheckedChange={enabled => setAgentSettings({ enabled })} />}
    {enabled && visible(settingsCopy.agentDefault) && <ChoiceRow setting={settingsCopy.agentDefault} value={agent}
      choices={Object.entries(AGENT_NAMES)} onChange={agent => setAgentSettings({ agent: agent as AgentId })} />}
    {enabled && shown && visible(settingsCopy.agentAccount) && <AccountRow agent={agent} />}
    {enabled && visible(settingsCopy.agentApproval) && <ChoiceRow setting={settingsCopy.agentApproval} value={approval}
      choices={APPROVALS} onChange={approval => setAgentSettings({ approval: approval as ApprovalLevel })} />}
  </div>;
}

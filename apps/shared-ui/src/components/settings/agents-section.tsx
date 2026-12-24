import { useSelector } from "@tanstack/react-store";
import { agentSettings, AGENT_NAMES, setAgentSettings, type AgentId, type ApprovalLevel } from "@/lib/agent/settings";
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

export function AgentsSection({ visible }: { visible: (setting: SettingCopy) => boolean }) {
  const { enabled, agent, approval } = useSelector(agentSettings, state => state);
  return <div className="flex flex-col gap-4">
    {visible(settingsCopy.agentChat) && <SettingSwitch setting={settingsCopy.agentChat} checked={enabled} onCheckedChange={enabled => setAgentSettings({ enabled })} />}
    {enabled && visible(settingsCopy.agentDefault) && <ChoiceRow setting={settingsCopy.agentDefault} value={agent}
      choices={Object.entries(AGENT_NAMES)} onChange={agent => setAgentSettings({ agent: agent as AgentId })} />}
    {enabled && visible(settingsCopy.agentApproval) && <ChoiceRow setting={settingsCopy.agentApproval} value={approval}
      choices={APPROVALS} onChange={approval => setAgentSettings({ approval: approval as ApprovalLevel })} />}
  </div>;
}

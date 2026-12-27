import { useSelector } from "@tanstack/react-store";
import { appStore, moduleNavigationPreference, setModuleNavigationPreference } from "@/lib/store";
import { SettingSwitch } from "./setting-switch";
import { settingsCopy } from "./settings-copy";

export function ContentsPageSection({ moduleId, moduleName }: { moduleId: string; moduleName: string }) {
  const checked = useSelector(appStore, state => moduleNavigationPreference(state, moduleId, "openNotesAsOutline"));
  return <SettingSwitch setting={settingsCopy.contentsPage} checked={checked} moduleName={moduleName}
    onCheckedChange={enabled => setModuleNavigationPreference(moduleId, "openNotesAsOutline", enabled)} />;
}

export default function OutlineSection({ moduleId, moduleName }: { moduleId: string; moduleName: string }) {
  const foldableBlocks = useSelector(appStore, state => moduleNavigationPreference(state, moduleId, "foldableBlocksInOutline"));
  const sidebarSections = useSelector(appStore, state => moduleNavigationPreference(state, moduleId, "sidebarSections"));
  return (
    <>
      <SettingSwitch setting={settingsCopy.sidebar} checked={sidebarSections} moduleName={moduleName}
        onCheckedChange={enabled => setModuleNavigationPreference(moduleId, "sidebarSections", enabled)} />
      <SettingSwitch setting={settingsCopy.foldable} checked={foldableBlocks} moduleName={moduleName}
        onCheckedChange={enabled => setModuleNavigationPreference(moduleId, "foldableBlocksInOutline", enabled)} />
    </>
  );
}

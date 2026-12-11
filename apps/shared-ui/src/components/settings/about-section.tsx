import { settingsCopy } from "./settings-copy";
import { BetaNotice } from "@/components/beta-notice";
import { useAppVersion } from "@/lib/app-version";

export default function AboutSection() {
  const version = useAppVersion();
  return (
    <section className="flex flex-col gap-1">
      <h2 id={settingsCopy.about.id} className="font-medium">{settingsCopy.about.label}</h2>
      <p className="text-sm text-muted-foreground">
        Memnoter{version ? ` v${version}` : ""}
        {import.meta.env.VITE_BUILD_STAMP ? `, build ${import.meta.env.VITE_BUILD_STAMP}` : ""}
      </p>
      <p className="text-sm text-muted-foreground"><BetaNotice /></p>
    </section>
  );
}

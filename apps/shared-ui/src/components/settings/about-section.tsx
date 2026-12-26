import { Button } from "@/components/ui/button";
import { onboardingAvailable, REPLAY_ONBOARDING } from "@/lib/onboarding";
import { settingsCopy } from "./settings-copy";
import { BetaNotice } from "@/components/beta-notice";
import { openExternalLink } from "@/lib/backend";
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
      {onboardingAvailable && <div className="pt-1">
        <Button id="replay-onboarding" variant="secondary" size="sm"
          onClick={() => window.dispatchEvent(new Event(REPLAY_ONBOARDING))}>Replay onboarding tour</Button>
      </div>}
      <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1 text-sm">
        {Object.entries({ "Privacy Policy": "privacy", Support: "support" }).map(([label, path]) => (
          <a key={path} href={`https://memnoter.com/${path}`} className="text-link underline underline-offset-3 hover:text-foreground"
            onClick={event => {
              event.preventDefault();
              openExternalLink(event.currentTarget.href);
            }}>
            {label}
          </a>
        ))}
      </div>
    </section>
  );
}

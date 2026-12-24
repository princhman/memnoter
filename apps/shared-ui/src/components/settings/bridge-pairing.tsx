import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { readPairing, regeneratePairing } from "@/lib/references/bridge";
import { settingsCopy } from "./settings-copy";

const key = ["reference-bridge"];

/** The token the browser extension pairs with, shown while References is on. */
export function BridgePairing() {
  const client = useQueryClient();
  const { data, error } = useQuery({ queryKey: key, queryFn: readPairing, gcTime: 0, retry: false });
  const regenerate = useMutation({
    mutationFn: regeneratePairing,
    onSuccess: pairing => client.setQueryData(key, pairing),
  });
  const [copied, setCopied] = useState(false);
  const failure = error ?? regenerate.error;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(data!.token);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch (error) {
      toast.error(String(error));
    }
  };
  return <div id={settingsCopy.pairing.id} className="flex scroll-mt-4 flex-col gap-2">
    <div className="flex flex-col gap-1">
      <h2 className="font-medium">{settingsCopy.pairing.label}</h2>
      <p className="text-sm text-muted-foreground">{settingsCopy.pairing.description}</p>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <Input readOnly aria-label="Pairing token" value={data?.token ?? ""} className="min-w-0 flex-1 basis-56 font-mono text-xs"
        onFocus={event => event.currentTarget.select()} />
      <Button size="sm" variant="secondary" disabled={!data} onClick={() => void copy()}>{copied ? "Copied" : "Copy"}</Button>
      <Button size="sm" variant="secondary" disabled={!data || regenerate.isPending} onClick={() => regenerate.mutate()}>Regenerate</Button>
    </div>
    {failure && <p role="alert" className="text-sm text-destructive">{String(failure instanceof Error ? failure.message : failure)}</p>}
  </div>;
}

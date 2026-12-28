import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { call, capabilities, listen } from "@/lib/backend";
import { useLectureStatus } from "@/lib/lecture";

/** Windows and Linux ask here before closing the app would end a recording. */
export default function CloseWhileRecording() {
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const clip = !!useLectureStatus()?.clip;

  useEffect(() => {
    if (!capabilities.appExit) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    void listen("confirm-recording-close", () => {
      // Without this answer, the next press of close stops the recording and
      // closes. A window too slow for that has nothing left to ask about.
      void call<boolean>("recording_close_asked").then(setOpen).catch(console.error);
    }).then(unlisten => { if (disposed) unlisten(); else stop = unlisten; }).catch(console.error);
    return () => { disposed = true; stop?.(); };
  }, []);

  const stopAndClose = async () => {
    setClosing(true);
    try {
      await call("recording_stop_and_close");
    } catch (error) {
      toast.error("Memnoter could not close", { description: String(error instanceof Error ? error.message : error) });
    } finally {
      // The window stays up if something else has yet to be saved.
      setClosing(false);
      setOpen(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={next => { if (!closing) setOpen(next); }}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Stop recording and close?</DialogTitle>
          <DialogDescription>{clip ? "The recording is saved to Files instead of your note."
            : "The lecture is saved, and transcribed when you next open Memnoter."}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" disabled={closing}>Cancel</Button>} />
          <Button disabled={closing} onClick={() => void stopAndClose()}>Stop and close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

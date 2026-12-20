import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * Asked before leaving a branch whose working copy has changes that are not in a saved
 * version. The working copy is kept on the server either way; this only makes sure the
 * reader knows the changes are not recorded in the history yet.
 */
export function SwitchBranchDialog({
  open,
  fromName,
  toName,
  canSave,
  flush,
  onStay,
  onSwitch,
  onSaveFirst,
}: {
  open: boolean;
  fromName: string;
  toName: string;
  canSave: boolean;
  /** Sends anything typed but not yet sent. False when it could not all be sent. */
  flush: () => Promise<boolean>;
  onStay: () => void;
  onSwitch: () => void;
  onSaveFirst: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [unsent, setUnsent] = useState(false);

  useEffect(() => {
    if (open) {
      setBusy(false);
      setUnsent(false);
    }
  }, [open]);

  async function go() {
    // Already told that some text is only on this device: switch anyway.
    if (unsent) {
      onSwitch();
      return;
    }
    setBusy(true);
    const sent = await flush();
    setBusy(false);
    if (sent) onSwitch();
    else setUnsent(true);
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (!next && !busy ? onStay() : undefined)}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-2xl">Changes not in a saved version</DialogTitle>
          <DialogDescription>
            <span className="font-mono text-xs">{fromName}</span> has changes since its last saved version. They stay on
            this branch and will be here when you come back, but they are not recorded in the version history until a
            version is saved.
          </DialogDescription>
        </DialogHeader>
        {unsent ? (
          <p role="alert" className="rounded-md border border-warning/25 bg-warning-soft px-3.5 py-3 text-sm text-warning">
            Some of your last changes have not reached the server. They are kept on this device and sent the next time
            you open this branch here.
          </p>
        ) : null}
        <DialogFooter className="gap-2 sm:justify-between">
          <Button type="button" variant="ghost" onClick={onStay} disabled={busy}>
            Stay on this branch
          </Button>
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <Button type="button" variant="outline" onClick={() => void go()} disabled={busy}>
              {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
              {unsent ? "Switch anyway" : `Switch to ${toName}`}
            </Button>
            {canSave ? (
              <Button type="button" onClick={onSaveFirst} disabled={busy}>
                Save a version first
              </Button>
            ) : null}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

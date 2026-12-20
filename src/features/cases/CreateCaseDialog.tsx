import { AlertCircle, Loader2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { PermissionNotice } from "@/components/feedback/states";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { api, describeError, hasCode, type CreateCaseResponse } from "@/lib/api";
import { useMutation } from "@/lib/hooks/useMutation";

interface Fields {
  name: string;
  client_name: string;
  external_ref: string;
  restricted: boolean;
}

const EMPTY: Fields = { name: "", client_name: "", external_ref: "", restricted: false };

/** C2 · POST /cases. Only offered to firm partners; the server enforces it regardless. */
export function CreateCaseDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (created: CreateCaseResponse) => void;
}) {
  const [fields, setFields] = useState<Fields>(EMPTY);
  const [touched, setTouched] = useState(false);

  const create = useMutation(async (input: Fields) => {
    const created = await api.cases.create({
      name: input.name.trim(),
      client_name: input.client_name.trim(),
      external_ref: input.external_ref.trim(),
      restricted: input.restricted,
    });
    onCreated(created);
  });
  const { reset } = create;

  useEffect(() => {
    if (open) {
      setFields(EMPTY);
      setTouched(false);
      reset();
    }
  }, [open, reset]);

  const missing = {
    name: touched && fields.name.trim() === "",
    client_name: touched && fields.client_name.trim() === "",
    external_ref: touched && fields.external_ref.trim() === "",
  };
  const refTaken = hasCode(create.error, "name_conflict");
  const denied = hasCode(create.error, "permission_denied");
  const otherError = create.error && !refTaken && !denied ? create.error : null;

  function set<K extends keyof Fields>(key: K, value: Fields[K]) {
    setFields((current) => ({ ...current, [key]: value }));
    if (create.error) reset();
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (!fields.name.trim() || !fields.client_name.trim() || !fields.external_ref.trim()) return;
    void create.mutate(fields);
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (create.pending ? undefined : onOpenChange(next))}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-2xl">New case</DialogTitle>
          <DialogDescription>
            You will be the first partner on this case. Other people join only when you add or
            invite them.
          </DialogDescription>
        </DialogHeader>

        {denied && hasCode(create.error, "permission_denied") ? (
          <PermissionNotice
            permission={create.error.requiredPermission ?? "firm.partner"}
            className="py-6"
          >
            Only partners of the firm can create cases.
          </PermissionNotice>
        ) : (
          <form onSubmit={onSubmit} noValidate className="space-y-5">
            {otherError ? (
              <div
                role="alert"
                className="flex gap-2.5 rounded-md border border-destructive/25 bg-destructive-soft px-3.5 py-3 text-sm text-destructive"
              >
                <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
                <div>
                  <p>{describeError(otherError).message}</p>
                  {describeError(otherError).requestId ? (
                    <p className="mt-1 font-mono text-xs opacity-80">
                      Request ID {describeError(otherError).requestId}
                    </p>
                  ) : null}
                </div>
              </div>
            ) : null}

            <div className="space-y-2">
              <Label htmlFor="case-name">Case name</Label>
              <Input
                id="case-name"
                value={fields.name}
                onChange={(e) => set("name", e.target.value)}
                aria-invalid={missing.name}
                aria-describedby={missing.name ? "case-name-error" : undefined}
                placeholder="Sahyadri acquisition"
              />
              {missing.name ? (
                <p id="case-name-error" className="text-xs text-destructive">
                  Enter a name for the case.
                </p>
              ) : null}
            </div>

            <div className="space-y-2">
              <Label htmlFor="case-client">Client</Label>
              <Input
                id="case-client"
                value={fields.client_name}
                onChange={(e) => set("client_name", e.target.value)}
                aria-invalid={missing.client_name}
                aria-describedby={missing.client_name ? "case-client-error" : undefined}
                placeholder="Sahyadri Components Private Limited"
              />
              {missing.client_name ? (
                <p id="case-client-error" className="text-xs text-destructive">
                  Enter the client's name.
                </p>
              ) : null}
            </div>

            <div className="space-y-2">
              <Label htmlFor="case-ref">Reference</Label>
              <Input
                id="case-ref"
                value={fields.external_ref}
                onChange={(e) => set("external_ref", e.target.value)}
                aria-invalid={missing.external_ref || refTaken}
                aria-describedby="case-ref-help"
                placeholder="A-ACQ-001"
                className="font-mono"
              />
              <p
                id="case-ref-help"
                className={
                  missing.external_ref || refTaken
                    ? "text-xs text-destructive"
                    : "text-xs text-muted-foreground"
                }
              >
                {refTaken
                  ? "This reference is already used by another case in your firm."
                  : missing.external_ref
                    ? "Enter a reference."
                    : "Your firm's own reference. It must be unique within the firm."}
              </p>
            </div>

            <div className="flex items-start justify-between gap-6 rounded-md border bg-background px-4 py-3.5">
              <div>
                <Label htmlFor="case-restricted">Restricted case</Label>
                <p
                  id="case-restricted-help"
                  className="mt-1 text-xs leading-relaxed text-muted-foreground"
                >
                  AI assistance is turned off for a restricted case.
                </p>
              </div>
              <Switch
                id="case-restricted"
                checked={fields.restricted}
                onCheckedChange={(checked) => set("restricted", checked)}
                aria-describedby="case-restricted-help"
              />
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={create.pending}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={create.pending}>
                {create.pending ? (
                  <>
                    <Loader2 className="animate-spin" aria-hidden /> Creating…
                  </>
                ) : (
                  "Create case"
                )}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

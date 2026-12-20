import { AlertCircle, ArrowRight, Loader2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { api, describeError, hasCode, type EvidenceEntry, type EvidenceFieldKey, type UnknownReason } from "@/lib/api";
import { useIdempotencyKey } from "@/lib/hooks/useIdempotencyKey";
import { useMutation } from "@/lib/hooks/useMutation";
import { QualifierBadge } from "./badges";
import { FIELD_KEYS, buildCorrection, fieldLabel, formatValue, isUnknown, paiseToRupees, rupeesToPaise, type EvidenceRow } from "./model";

const MAX_NOTE = 2000;
const isFieldKey = (key: string): key is EvidenceFieldKey => (FIELD_KEYS as readonly string[]).includes(key);

/** The text a value field starts with when correcting an existing entry. */
function initialText(entry: EvidenceEntry | null): string {
  if (!entry || isUnknown(entry.value)) return "";
  const value = entry.value;
  if ("date" in value) return value.date ?? "";
  if ("amount_minor" in value) return value.amount_minor !== null ? paiseToRupees(value.amount_minor) : "";
  if ("days" in value) return value.days !== null ? String(value.days) : "";
  return "";
}

/**
 * E3 · POST /cases/{case_id}/evidence/corrections. A correction is a new entry beside the
 * one it corrects: the extracted value, its passage and its qualifier stay exactly as they
 * were. It is not an approval.
 */
export function EvidenceCorrectionDialog({
  caseId,
  open,
  onOpenChange,
  target,
  onSaved,
  onStale,
}: {
  caseId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The entry being corrected; null adds a value that corrects nothing in particular. */
  target: EvidenceRow | null;
  onSaved: (entry: EvidenceEntry) => void;
  /** The table changed under us (the entry was already replaced, or is gone). */
  onStale: () => void;
}) {
  const [field, setField] = useState<EvidenceFieldKey>("liability_cap");
  const [known, setKnown] = useState(true);
  const [text, setText] = useState("");
  const [reason, setReason] = useState<UnknownReason | "">("");
  const [note, setNote] = useState("");
  const [touched, setTouched] = useState(false);
  const keyFor = useIdempotencyKey();
  const entry = target?.entry ?? null;
  // An entry can be replaced once; correcting an already replaced one adds a separate value.
  const replaces = entry && !target?.supersededBy ? entry.id : null;

  const save = useMutation(async (body: Parameters<typeof api.evidence.correct>[1]) => {
    onSaved(await api.evidence.correct(caseId, body, { idempotencyKey: keyFor(JSON.stringify(body)) }));
  });
  const { reset } = save;

  const entryId = entry?.id;
  useEffect(() => {
    if (!open) return;
    setField(entry && isFieldKey(entry.field_key) ? entry.field_key : "liability_cap");
    setKnown(entry ? !isUnknown(entry.value) : true);
    setText(initialText(entry));
    setReason(entry && isUnknown(entry.value) ? (entry.value.unknown_reason ?? "") : "");
    setNote("");
    setTouched(false);
    reset();
    // Only when the dialog opens for an entry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, entryId]);

  const built = buildCorrection(known ? { known: true, field, text } : { known: false, field, reason });
  const valueError = touched && !built.ok ? built.error : null;
  const noteError = touched && note.trim() === "" ? "Say why this value is right, for the record." : null;
  const stale = hasCode(save.error, "name_conflict", "not_found");
  const serverError = save.error
    ? hasCode(save.error, "name_conflict")
      ? "Someone else has already corrected this entry. Close this to see the latest values."
      : hasCode(save.error, "not_found")
        ? "This entry is no longer there. Close this to see the latest values."
        : hasCode(save.error, "validation_error")
          ? `The server did not accept the value: ${save.error.message}`
          : describeError(save.error).message
    : null;
  const paise = field === "liability_cap" && known ? rupeesToPaise(text) : null;

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (!built.ok || note.trim() === "") return;
    void save.mutate({
      field_key: field,
      value: built.value,
      display_text: built.displayText,
      note: note.trim(),
      supersedes_entry_id: replaces,
    });
  }

  function close() {
    onOpenChange(false);
    if (stale) onStale();
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (save.pending ? undefined : next ? onOpenChange(true) : close())}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="text-2xl">{entry ? "Correct this value" : "Add a value"}</DialogTitle>
          <DialogDescription>
            {entry
              ? "Your correction is recorded as a new entry with your name. The original stays on record with its source and is never changed."
              : "Records a value a lawyer knows from outside the files. It is shown apart from extracted values and is not an approval."}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} noValidate className="space-y-5">
          {serverError ? (
            <div role="alert" className="flex gap-2.5 rounded-md border border-destructive/25 bg-destructive-soft px-3.5 py-3 text-sm text-destructive">
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
              <p>{serverError}</p>
            </div>
          ) : null}

          {entry ? (
            <div className="grid gap-3 rounded-md border bg-secondary/40 p-3.5 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:items-center">
              <div className="min-w-0">
                <p className="eyebrow">{entry.kind === "extracted" ? "Extracted value" : "Earlier correction"}</p>
                <p className="mt-1 font-serif text-lg break-words">{formatValue(entry.value)}</p>
                <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <QualifierBadge qualifier={entry.qualifier} />
                  <span>{fieldLabel(entry.field_key)}</span>
                </div>
              </div>
              <ArrowRight className="hidden size-4 text-muted-foreground sm:block" aria-hidden />
              <div className="min-w-0">
                <p className="eyebrow">Your correction</p>
                <p className="mt-1 font-serif text-lg break-words" aria-live="polite">
                  {built.ok ? formatValue(built.value) : "Not entered yet"}
                </p>
                <p className="mt-1.5 text-xs text-muted-foreground">Entered by hand</p>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <Label htmlFor="correction-field">Field</Label>
              <Select
                value={field}
                onValueChange={(next) => {
                  if (!isFieldKey(next)) return;
                  setField(next);
                  setText("");
                }}
              >
                <SelectTrigger id="correction-field" className="w-full bg-paper">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {FIELD_KEYS.map((key) => (
                    <SelectItem key={key} value={key}>
                      {fieldLabel(key)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <fieldset className="space-y-3">
            <legend className="text-sm font-medium">Is the value known?</legend>
            <RadioGroup value={known ? "known" : "unknown"} onValueChange={(next) => setKnown(next === "known")} className="flex flex-wrap gap-x-6 gap-y-2">
              <div className="flex items-center gap-2">
                <RadioGroupItem id="correction-known" value="known" />
                <Label htmlFor="correction-known" className="font-normal">
                  Yes, enter it
                </Label>
              </div>
              <div className="flex items-center gap-2">
                <RadioGroupItem id="correction-unknown" value="unknown" />
                <Label htmlFor="correction-unknown" className="font-normal">
                  No, it is unknown
                </Label>
              </div>
            </RadioGroup>
          </fieldset>

          {known ? (
            <div className="space-y-2">
              <Label htmlFor="correction-value">
                {field === "effective_date" ? "Date" : field === "liability_cap" ? "Amount in rupees (INR)" : "Notice period in days"}
              </Label>
              <Input
                id="correction-value"
                type={field === "effective_date" ? "date" : "text"}
                inputMode={field === "effective_date" ? undefined : field === "liability_cap" ? "decimal" : "numeric"}
                value={text}
                onChange={(event) => {
                  setText(event.target.value);
                  if (save.error) reset();
                }}
                aria-invalid={valueError !== null}
                aria-describedby="correction-value-help"
                placeholder={field === "liability_cap" ? "4,000,000" : field === "notice_period" ? "30" : undefined}
                autoComplete="off"
                className="bg-paper"
              />
              <p id="correction-value-help" className={valueError ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
                {valueError ??
                  (field === "liability_cap"
                    ? paise !== null
                      ? `Saved as ${paise.toLocaleString("en-US")} paise.`
                      : "Saved in paise, so no rounding can occur."
                    : field === "notice_period"
                      ? "Zero is a real value meaning no notice is needed. If the period is not known, choose unknown above."
                      : "The date is saved exactly as entered.")}
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              <Label htmlFor="correction-reason">Why is it unknown?</Label>
              <Select value={reason} onValueChange={(next) => setReason(next as UnknownReason)}>
                <SelectTrigger id="correction-reason" className="w-full bg-paper" aria-invalid={valueError !== null}>
                  <SelectValue placeholder="Choose a reason" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="clause_absent">The documents have no such clause</SelectItem>
                  <SelectItem value="stated_undecided">The documents say it is not agreed yet</SelectItem>
                </SelectContent>
              </Select>
              <p className={valueError ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
                {valueError ?? "Unknown is recorded as unknown. It is never stored or shown as zero."}
              </p>
            </div>
          )}

          <div className="space-y-2">
            <Label htmlFor="correction-note">Reason for the correction</Label>
            <Textarea
              id="correction-note"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              maxLength={MAX_NOTE}
              rows={3}
              aria-invalid={noteError !== null}
              aria-describedby="correction-note-help"
              placeholder="Client change request of 19 June"
              className="bg-paper"
            />
            <p id="correction-note-help" className={noteError ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
              {noteError ?? "Kept with the correction and shown to everyone on the case."}
            </p>
          </div>

          {entry?.qualifier ? (
            <p className="text-xs leading-relaxed text-muted-foreground">
              The original keeps its “{entry.qualifier}” qualifier. A correction is a lawyer's own entry, so it carries
              no qualifier of its own.
            </p>
          ) : null}
          {entry && target?.supersededBy ? (
            <p className="text-xs leading-relaxed text-muted-foreground">
              This entry has already been replaced once, so your value is added as a separate entry.
            </p>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={close} disabled={save.pending}>
              {stale ? "Close" : "Cancel"}
            </Button>
            <Button type="submit" disabled={save.pending || stale}>
              {save.pending ? <Loader2 className="animate-spin" aria-hidden /> : null}
              Save correction
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CloudOff,
  Eye,
  GitBranch,
  GitBranchPlus,
  History,
  Loader2,
  MessageSquarePlus,
  Save,
  ShieldAlert,
  Sparkles,
  GitPullRequestArrow,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { RoleBadge, StatusBadge, UserAvatar } from "@/components/data/badges";
import { ErrorState, NotFoundScreen } from "@/components/feedback/states";
import { AppLink } from "@/components/nav/AppLink";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useMe } from "@/features/auth/session";
import { CreateBranchDialog } from "@/features/branches/CreateBranchDialog";
import { SwitchBranchDialog } from "@/features/branches/SwitchBranchDialog";
import { useCan, useCase } from "@/features/cases/CaseLayout";
import { CommentsPanel } from "@/features/comments/CommentsPanel";
import { API_MODE, api, hasCode, type Branch, type BranchRef, type DocumentDetail } from "@/lib/api";
import { useAsync } from "@/lib/hooks/useAsync";
import { blockText } from "@/lib/sync/blocks";
import type { SyncClient, SyncSnapshot } from "@/lib/sync/client";
import { blocksWithPeople } from "@/lib/sync/presence";
import { cn } from "@/lib/utils";
import { DocumentEditor, type BlockAnchor, type DocumentEditorHandle } from "./DocumentEditor";
import { EditConflictsPanel } from "./EditConflictsPanel";
import { EditorAiPanel } from "./EditorAiPanel";
import { SaveVersionDialog } from "./SaveVersionDialog";
import { useBranchSync } from "./useBranchSync";

function Notice({
  tone,
  icon,
  children,
  action,
}: {
  tone: "warning" | "info" | "danger";
  icon: ReactNode;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 rounded-md border px-3.5 py-2.5 text-sm [&_svg]:size-4 [&_svg]:shrink-0",
        tone === "warning" && "border-warning/25 bg-warning-soft text-warning",
        tone === "info" && "border-info/25 bg-info-soft text-info",
        tone === "danger" && "border-destructive/25 bg-destructive-soft text-destructive",
      )}
    >
      <p className="flex min-w-0 items-start gap-2">
        <span className="mt-0.5">{icon}</span>
        <span>{children}</span>
      </p>
      {action}
    </div>
  );
}

/** Where the typed text is: on the server, on its way, or only on this device. */
function SyncStatus({ snapshot }: { snapshot: SyncSnapshot }) {
  // Stopped with everything already on the server (a live role change): nothing was lost.
  if (snapshot.stopped && !snapshot.notSaved && snapshot.stopped !== "rejected") {
    return <StatusBadge icon={<Eye aria-hidden />}>Read only</StatusBadge>;
  }
  if (snapshot.stopped) {
    return (
      <StatusBadge tone="danger" icon={<ShieldAlert aria-hidden />}>
        Not saved
      </StatusBadge>
    );
  }
  if (snapshot.mode === "read") {
    return <StatusBadge icon={<Eye aria-hidden />}>Read only</StatusBadge>;
  }
  if (!snapshot.online) {
    return (
      <StatusBadge tone="warning" icon={<CloudOff aria-hidden />}>
        {snapshot.sync === "saved" ? "Offline" : "Offline · changes waiting on this device"}
      </StatusBadge>
    );
  }
  if (snapshot.sync !== "saved") {
    return (
      <StatusBadge tone="info" icon={<Loader2 className="animate-spin" aria-hidden />}>
        {snapshot.sync === "sending" ? "Saving…" : "Unsaved changes"}
      </StatusBadge>
    );
  }
  return (
    <StatusBadge tone="success" icon={<Check aria-hidden />}>
      All changes saved
    </StatusBadge>
  );
}

/** The live list's state when it is not connected. The sample services have no socket. */
const PRESENCE_LABEL: Record<Exclude<SyncSnapshot["connection"], "connected">, string> = {
  connecting: "Connecting",
  reconnecting: "Reconnecting",
  fallback: "Polling",
  closed: API_MODE === "mock" ? "Sample · not live" : "Not live",
};

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="eyebrow">{label}</dt>
      <dd className="mt-1 text-sm break-words">{children}</dd>
    </div>
  );
}

function BranchEditor({
  detail,
  branch,
  branchRef,
  client,
  snapshot,
  switchTo,
  onSwitchDone,
  setActiveBlock,
}: {
  detail: DocumentDetail;
  branch: Branch;
  branchRef: BranchRef;
  client: SyncClient;
  snapshot: SyncSnapshot;
  /** The branch the reader asked to open while this one has changes not in a saved version. */
  switchTo: Branch | null;
  onSwitchDone: (go: boolean) => void;
  setActiveBlock: (blockId: string | null) => void;
}) {
  const me = useMe();
  const { detail: caseDetail } = useCase();
  // The list is only true while the socket is open: a list from before a drop is not shown.
  const connected = snapshot.connection === "connected";
  const presence = snapshot.presence;
  const people = useMemo(() => (connected ? presence : []), [connected, presence]);
  const canEdit = useCan("doc.edit");
  const canComment = useCan("doc.comment");
  const canUseAi = useCan("ai.use");
  const editorRef = useRef<DocumentEditorHandle>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  /** Set while "Save a version first" is in progress: switch once the version is saved. */
  const [switchAfterSave, setSwitchAfterSave] = useState(false);
  const [anchor, setAnchor] = useState<BlockAnchor | null>(null);
  const [composeRequest, setComposeRequest] = useState(0);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiCaptureRequest, setAiCaptureRequest] = useState(0);
  const [marks, setMarks] = useState<{ counts: Record<string, number>; active: string | null }>({ counts: {}, active: null });
  const onMarks = useCallback(
    (counts: Record<string, number>, active: string | null) => setMarks({ counts, active }),
    [],
  );
  const getBlocks = useCallback(() => client.getBlocks(), [client]);
  const [conflictCount, setConflictCount] = useState(0);
  const [resolvedCount, setResolvedCount] = useState(0);

  useEffect(() => client.onRemoteContent((blocks) => editorRef.current?.setBlocks(blocks)), [client]);

  // Where the reader is, for the other people in the draft: the block only, sent when it changes.
  const activeBlockId = anchor?.blockId ?? null;
  useEffect(() => setActiveBlock(activeBlockId), [activeBlockId, setActiveBlock]);
  // Where the other people are, for the markers in the text.
  const presenceMarks = useMemo(() => blocksWithPeople(people, me.user.id), [people, me.user.id]);

  // Closing the tab with unsent text: the browser asks first. (The text is also kept on this device.)
  // The same after a live role change that left text on this screen only.
  const unsent =
    (snapshot.sync !== "saved" && !snapshot.stopped) || (snapshot.stopped === "read_only" && snapshot.notSaved);
  useEffect(() => {
    if (!unsent) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsent]);

  const onChange = useCallback((blocks: Parameters<SyncClient["setLocal"]>[0]) => client.setLocal(blocks), [client]);
  const showBlock = useCallback((blockId: string) => editorRef.current?.showBlock(blockId), []);
  const onResolved = useCallback(() => {
    client.clearConflicts();
    setResolvedCount((n) => n + 1);
    void client.refresh();
  }, [client]);
  const onOutdated = useCallback(() => void client.refresh(), [client]);

  const live = snapshot.branch ?? branch;
  // Both must hold: the draft's own mode, and a permission the server has confirmed. While
  // permissions are unconfirmed after a role change the text stays, but cannot be changed.
  const editable = snapshot.mode === "edit" && !snapshot.stopped && canEdit;
  // Read on each render: the snapshot changes whenever the text does.
  const blocks = client.getBlocks();
  const reloadKey = `${snapshot.workingVersion}:${snapshot.conflicts.length}:${resolvedCount}`;

  return (
    <>
      <div className="mt-5 space-y-2.5">
        {snapshot.stopped === "access_lost" ? (
          <Notice tone="danger" icon={<ShieldAlert aria-hidden />}>
            You no longer have access to this draft. {snapshot.notSaved ? "Your last changes were not saved; the text below is your copy and is read-only." : "The text below is read-only."}
          </Notice>
        ) : snapshot.stopped === "read_only" ? (
          <Notice tone="danger" icon={<ShieldAlert aria-hidden />}>
            Your role on this case no longer allows editing.{" "}
            {snapshot.notSaved
              ? "Your last changes were not saved; the text below is your copy and is read-only."
              : "The text below is read-only."}
          </Notice>
        ) : snapshot.stopped === "rejected" ? (
          <Notice
            tone="danger"
            icon={<ShieldAlert aria-hidden />}
            action={
              <Button size="sm" variant="outline" onClick={() => window.location.reload()}>
                Reload the draft
              </Button>
            }
          >
            Your last changes could not be saved. The text below is your copy; copy anything you need before reloading.
          </Notice>
        ) : null}
        {!snapshot.stopped && snapshot.mode === "read" ? (
          <Notice tone="info" icon={<Eye aria-hidden />}>
            You are reading this draft. Your role on this case does not include editing.
          </Notice>
        ) : null}
        {!snapshot.stopped && !snapshot.online ? (
          <Notice tone="warning" icon={<CloudOff aria-hidden />}>
            No connection. Keep writing: your changes are kept on this device and sent when the connection returns.
          </Notice>
        ) : null}
        {snapshot.recovered && snapshot.online && !snapshot.stopped ? (
          <Notice tone="info" icon={<Check aria-hidden />}>
            Changes you made earlier on this device were sent when the draft opened.
          </Notice>
        ) : null}
        {conflictCount > 0 ? (
          <Notice
            tone="warning"
            icon={<AlertTriangle aria-hidden />}
            action={
              <a href="#edit-conflicts" className="font-medium underline underline-offset-4">
                Review
              </a>
            }
          >
            {conflictCount === 1 ? "1 edit was" : `${conflictCount} edits were`} not applied because the text had
            already changed. Both wordings are kept until someone chooses.
          </Notice>
        ) : null}
      </div>

      <div className="mt-5 grid gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0">
          <DocumentEditor
            ref={editorRef}
            initialBlocks={client.getBlocks()}
            editable={editable}
            onChange={onChange}
            commentMarks={marks}
            presenceMarks={presenceMarks}
            onAnchorChange={setAnchor}
            header={
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 py-2">
                <div className="flex flex-wrap items-center gap-1.5" aria-live="polite">
                  <SyncStatus snapshot={snapshot} />
                  {snapshot.connection === "connected" ? (
                    <StatusBadge tone="success">Live</StatusBadge>
                  ) : snapshot.connection === "fallback" ? (
                    <StatusBadge tone="outline">Polling</StatusBadge>
                  ) : null}
                  {people.length > 1 ? (
                    <span title={people.map((u) => u.display_name).join(", ")}>
                      <StatusBadge tone="outline">
                        {people.length} viewing
                      </StatusBadge>
                    </span>
                  ) : null}
                  <StatusBadge tone={snapshot.dirty ? "warning" : "outline"}>
                    {snapshot.dirty ? "Changes since the last saved version" : "Matches the last saved version"}
                  </StatusBadge>
                  {conflictCount > 0 ? (
                    <a href="#edit-conflicts" className="rounded-[5px]">
                      <StatusBadge tone="danger" icon={<AlertTriangle aria-hidden />}>
                        {conflictCount === 1 ? "1 edit conflict" : `${conflictCount} edit conflicts`}
                      </StatusBadge>
                    </a>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {canUseAi ? (
                    <Button
                      variant={aiOpen ? "secondary" : "outline"}
                      size="sm"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        setAiOpen(true);
                        setAiCaptureRequest((n) => n + 1);
                      }}
                      title="Open Gemini AI Assistant for the selected passage"
                    >
                      <Sparkles aria-hidden className="text-brass" /> AI Assistant
                    </Button>
                  ) : null}
                  {canComment ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!anchor}
                      title={anchor ? undefined : "Click a paragraph or select a passage first"}
                      onClick={() => setComposeRequest((n) => n + 1)}
                    >
                      <MessageSquarePlus aria-hidden /> Comment
                    </Button>
                  ) : null}
                  {canEdit && editable ? (
                    <Button
                      size="sm"
                      onClick={() => setSaveOpen(true)}
                      disabled={!snapshot.dirty && snapshot.sync === "saved"}
                      title={!snapshot.dirty && snapshot.sync === "saved" ? "Nothing has changed since the last saved version" : undefined}
                    >
                      <Save aria-hidden /> Save version
                    </Button>
                  ) : null}
                </div>
              </div>
            }
          />
        </div>

        <aside className="space-y-6">
          {aiOpen ? (
            <EditorAiPanel
              branchRef={branchRef}
              branchName={live.name}
              headVersion={live.head_version}
              anchor={anchor}
              getBlocks={getBlocks}
              canUse={canUseAi}
              editable={editable}
              aiEnabled={caseDetail.ai_enabled}
              restricted={caseDetail.restricted}
              captureRequest={aiCaptureRequest}
              onClose={() => setAiOpen(false)}
              onShowBlock={showBlock}
              beforeAccept={async () => {
                await client.flush();
              }}
              onAccepted={() => client.refresh()}
              onInsertAtCursor={(text) => editorRef.current?.insertAtCursor(text) ?? false}
            />
          ) : null}
          <EditConflictsPanel
            branchRef={branchRef}
            userId={me.user.id}
            canResolve={canEdit && editable}
            reloadKey={reloadKey}
            onShowBlock={showBlock}
            onResolved={onResolved}
            onCount={setConflictCount}
          />
          <CommentsPanel
            branchRef={branchRef}
            caseId={branchRef.caseId}
            headRevisionId={live.head_revision_id}
            canComment={canComment}
            canSave={canEdit && editable}
            getBlocks={getBlocks}
            anchor={anchor}
            composeRequest={composeRequest}
            onShowBlock={showBlock}
            onMarks={onMarks}
          />
          <section aria-label="About this draft">
            <h3 className="eyebrow">About this draft</h3>
            <dl className="mt-2.5 space-y-4 panel p-4">
              <Fact label="Branch">
                <span className="font-mono text-xs">{live.name}</span>
                {live.is_default ? <span className="text-muted-foreground"> · main line</span> : null}
              </Fact>
              <Fact label="Started by">{live.created_by.display_name}</Fact>
              {detail.origin ? (
                <Fact label="Imported from">
                  <AppLink
                    dest={{ to: "source", caseId: detail.document.case_id, fileId: detail.origin.id }}
                    className="font-medium text-primary underline-offset-4 hover:underline"
                  >
                    {detail.origin.display_name}, version {detail.origin.revision_no}
                  </AppLink>
                </Fact>
              ) : null}
              {snapshot.role ? (
                <Fact label="Your role">
                  <RoleBadge role={snapshot.role} />
                </Fact>
              ) : null}
            </dl>
          </section>
          <section aria-label="People in this draft">
            <div className="flex items-center justify-between gap-2">
              <h3 className="eyebrow">People in this draft</h3>
              {snapshot.connection === "connected" ? (
                <StatusBadge tone="success">Live</StatusBadge>
              ) : (
                <StatusBadge tone="outline">{PRESENCE_LABEL[snapshot.connection]}</StatusBadge>
              )}
            </div>
            <div className="panel mt-2.5 p-4">
              {people.length > 0 ? (
                <ul className="space-y-2.5">
                  {people.map((person) => {
                    const self = person.user_id === me.user.id;
                    const at = self ? undefined : blocks.find((block) => block.block_id === person.active_block_id);
                    const excerpt = at ? blockText(at).trim() : "";
                    return (
                      <li key={person.user_id} className="text-sm">
                        <div className="flex items-center gap-2.5">
                          <UserAvatar name={person.display_name} className="size-7" />
                          <span className="min-w-0 truncate font-medium">{person.display_name}</span>
                          {self ? (
                            <span className="text-xs text-muted-foreground">(you)</span>
                          ) : (
                            <span className="ml-auto text-xs text-muted-foreground capitalize">{person.role}</span>
                          )}
                        </div>
                        {at ? (
                          <button
                            type="button"
                            onClick={() => showBlock(at.block_id)}
                            className="mt-1 ml-[2.375rem] block max-w-[calc(100%-2.375rem)] truncate rounded-sm text-left text-xs text-info underline-offset-4 hover:underline"
                          >
                            Working in: {excerpt === "" ? "an empty paragraph" : `“${excerpt.slice(0, 60)}”`}
                          </button>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <>
                  <p className="flex items-center gap-2.5 text-sm">
                    <UserAvatar name={me.user.display_name} className="size-7" />
                    <span className="min-w-0 truncate font-medium">{me.user.display_name}</span>
                    <span className="text-xs text-muted-foreground">(you)</span>
                  </p>
                  <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
                    {API_MODE === "mock"
                      ? "Changes by other people appear here within a few seconds. The sample workspace has no live connection, so only you are shown."
                      : "Changes by other people appear here within a few seconds. The list of people in the draft returns when the live connection does."}
                  </p>
                </>
              )}
            </div>
          </section>
        </aside>
      </div>

      {canEdit ? (
        <SaveVersionDialog
          branchRef={branchRef}
          branchName={live.name}
          headVersion={live.head_version}
          open={saveOpen}
          onOpenChange={(next) => {
            setSaveOpen(next);
            if (!next) setSwitchAfterSave(false);
          }}
          beforeSave={() => client.flush()}
          onOutdated={onOutdated}
          onSaved={(result) => {
            setSaveOpen(false);
            if (result.unchanged) {
              toast.info("Nothing to save", { description: "The draft already matches the last saved version." });
            } else {
              toast.success(`Version ${result.revision.revision_no} saved`, {
                description: result.revision.change_note,
              });
            }
            void client.refresh();
            if (switchAfterSave) {
              setSwitchAfterSave(false);
              onSwitchDone(true);
            }
          }}
        />
      ) : null}
      <SwitchBranchDialog
        open={switchTo !== null && !saveOpen}
        fromName={live.name}
        toName={switchTo?.name ?? ""}
        canSave={canEdit && editable}
        flush={() => client.flush()}
        onStay={() => onSwitchDone(false)}
        onSwitch={() => onSwitchDone(true)}
        onSaveFirst={() => {
          setSwitchAfterSave(true);
          setSaveOpen(true);
        }}
      />
    </>
  );
}

/**
 * The draft editor: D2 for the document and its branches, B5/B6 for the working copy
 * (REST with polling), B4 to save a version, B7/B8 for edit conflicts.
 */
export function DocumentEditorScreen({
  docId,
  branchId,
  onBranchChange,
}: {
  docId: string;
  branchId: string | undefined;
  onBranchChange: (branchId: string) => void;
}) {
  const { detail: caseDetail, roleChanged } = useCase();
  const caseId = caseDetail.id;
  const me = useMe();
  const canEdit = useCan("doc.edit");
  const document = useAsync((signal) => api.documents.get(caseId, docId, { signal }), [caseId, docId]);
  /** Branches created here since the draft was loaded. */
  const [created, setCreated] = useState<Branch[]>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [switchTo, setSwitchTo] = useState<string | null>(null);

  const loaded = document.data?.branches;
  const branches = useMemo(
    () => [...(loaded ?? []), ...created.filter((b) => b.document_id === docId && !(loaded ?? []).some((l) => l.id === b.id))],
    [loaded, created, docId],
  );
  const branch = branches.find((b) => b.id === branchId) ?? (branchId ? undefined : branches.find((b) => b.is_default) ?? branches[0]);
  // The hook needs a branch on every render; an empty ID never reaches the server (see below).
  const sync = useBranchSyncWhen(branch ? { caseId, documentId: docId, branchId: branch.id } : null, me.user.id);

  // A live role change (`role.changed` on the socket, or the role on a polled working copy):
  // the case header, tabs and permissions follow without a reload.
  const liveRole = sync.snapshot?.role ?? null;
  const shownRole = useRef(caseDetail.my_role);
  shownRole.current = caseDetail.my_role;
  useEffect(() => {
    if (liveRole && liveRole !== shownRole.current) roleChanged(liveRole);
  }, [liveRole, roleChanged]);

  const back = (
    <AppLink
      dest={{ to: "case", caseId, tab: "workspace" }}
      className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft className="size-4" aria-hidden /> Back to workspace
    </AppLink>
  );

  if (document.status === "loading") {
    return (
      <div role="status" aria-label="Loading draft" className="mx-auto w-full max-w-[88rem] space-y-4 px-4 py-6 sm:px-6 lg:py-8">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-8 w-80 max-w-full" />
        <Skeleton className="h-[28rem] w-full" />
      </div>
    );
  }
  if (document.status === "error") {
    // A draft in another case, or one that does not exist: the same screen either way.
    if (hasCode(document.error, "not_found")) return <NotFoundScreen className="pt-16" />;
    return <ErrorState error={document.error} onRetry={document.refetch} className="pt-16" />;
  }
  if (!branch) return <NotFoundScreen className="pt-16" />;

  const { client, snapshot, setActiveBlock } = sync;
  // Until the case has been read again, the draft's own state already rules out editing.
  const editingStopped = Boolean(snapshot?.stopped);
  const branchRef = { caseId, documentId: docId, branchId: branch.id };
  const live = snapshot?.branch ?? branch;
  const ready = snapshot?.phase === "ready";

  // The working copy stays on the server, but changes that are not in a saved version are
  // not in the history: say so before leaving the branch.
  function requestBranch(next: string) {
    if (next === branch?.id) return;
    const unsaved = ready && !snapshot.stopped && (snapshot.sync !== "saved" || (snapshot.dirty && snapshot.mode === "edit"));
    if (unsaved) setSwitchTo(next);
    else onBranchChange(next);
  }

  return (
    <div className="mx-auto w-full max-w-[88rem] px-4 py-6 sm:px-6 lg:py-8">
      {back}
      <header className="mt-3 flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0">
          <p className="eyebrow">Draft</p>
          <h2 className="page-title mt-0.5 break-words">{document.data.document.title}</h2>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <GitBranch className="size-4 text-muted-foreground" aria-hidden />
          <Select value={branch.id} onValueChange={requestBranch}>
            <SelectTrigger className="h-9 w-52 max-w-full font-mono text-xs" aria-label="Branch">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {branches.map((item) => (
                <SelectItem key={item.id} value={item.id} className="font-mono text-xs">
                  {item.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {canEdit && !editingStopped ? (
            <Button variant="outline" onClick={() => setCreateOpen(true)}>
              <GitBranchPlus aria-hidden /> New branch
            </Button>
          ) : null}
          <Button variant="outline" asChild>
            <AppLink dest={{ to: "history", caseId, docId, branch: branch.id }}>
              <History aria-hidden /> Version history
            </AppLink>
          </Button>
          <Button variant="outline" asChild>
            <AppLink dest={{ to: "reviews", caseId, doc: docId }}>
              <GitPullRequestArrow aria-hidden /> Reviews
            </AppLink>
          </Button>
        </div>
      </header>

      {!client || !snapshot || snapshot.phase === "loading" ? (
        <div role="status" aria-label="Loading draft text" className="mt-6 space-y-3">
          <Skeleton className="h-9 w-64" />
          <Skeleton className="h-[28rem] w-full" />
        </div>
      ) : snapshot.phase === "failed" ? (
        hasCode(snapshot.loadError, "not_found") ? (
          <NotFoundScreen className="pt-16" />
        ) : (
          <ErrorState error={snapshot.loadError} onRetry={() => void client.start()} className="pt-16" />
        )
      ) : (
        <BranchEditor
          // A different branch is a different text: start the editor afresh.
          key={branch.id}
          detail={document.data}
          branch={branch}
          branchRef={branchRef}
          client={client}
          snapshot={snapshot}
          setActiveBlock={setActiveBlock}
          switchTo={branches.find((b) => b.id === switchTo) ?? null}
          onSwitchDone={(go) => {
            const next = switchTo;
            setSwitchTo(null);
            if (go && next) onBranchChange(next);
          }}
        />
      )}

      {canEdit && !editingStopped ? (
        <CreateBranchDialog
          caseId={caseId}
          docId={docId}
          open={createOpen}
          onOpenChange={setCreateOpen}
          starts={[{ revisionId: live.head_revision_id, label: `The last saved version of ${live.name}` }]}
          defaultStart={live.head_revision_id}
          note={
            live.dirty
              ? `${live.name} has changes since its last saved version. They are not carried into the new branch; save a version first if you want them.`
              : undefined
          }
          onCreated={(next) => {
            setCreated((list) => [...list, next]);
            setCreateOpen(false);
            toast.success(`Branch ${next.name} created`, { description: "You are now working on the new branch." });
            requestBranch(next.id);
          }}
        />
      ) : null}
    </div>
  );
}

const NO_BRANCH: BranchRef = { caseId: "", documentId: "", branchId: "" };

/** `useBranchSync`, idle until the document has told us which branch to open. */
function useBranchSyncWhen(ref: BranchRef | null, userId: string) {
  return useBranchSync(ref ?? NO_BRANCH, userId);
}

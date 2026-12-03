"use client";

import { useQueryClient } from "@tanstack/react-query";
import {
  CheckCheck,
  ChevronDown,
  ChevronUp,
  CloudOff,
  ExternalLink,
  Flag,
  FolderSearch,
  Keyboard,
  RefreshCw,
  Settings2,
  Users,
} from "lucide-react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";

import { BoxLayer, boxColors, type DraftBox, draftBoxColor } from "@/components/annotate/box-layer";
import { ClearAnnotationsDialog } from "@/components/annotate/clear-annotations-dialog";
import { EventList, LabelsSummary } from "@/components/annotate/event-list";
import { QueueRail, TagRail } from "@/components/annotate/panel-rails";
import { ShortcutsDialog } from "@/components/annotate/shortcuts-dialog";
import { type PanelPrefs, TaggingPanel } from "@/components/annotate/tagging-panel";
import { VideoDetailsDialog } from "@/components/annotate/video-details-dialog";
import { RemoveVideoDialog } from "@/components/annotate/remove-video-dialog";
import { VideoQueue } from "@/components/annotate/video-queue";
import { type PlayerHandle, VideoPlayer } from "@/components/annotate/video-player";
import { ErrorState } from "@/components/error-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useHotkeys } from "@/hooks/use-hotkeys";
import { useHydrated } from "@/hooks/use-hydrated";
import {
  invalidateReview,
  keys,
  streamUrlQuery,
  useActivity,
  useSyncStorage,
  useRestoreVideos,
  useAnnotation,
  useProject,
  useSaveAnnotation,
  useStreamUrl,
  useFrameRate,
  useVideos,
} from "@/hooks/queries";
import { api, ApiError, errorMessage, isConflict } from "@/lib/api";
import { eventColor } from "@/lib/colors";
import { formatTime, frameAt, joinNames, newId } from "@/lib/format";
import { pendingSave } from "@/lib/pending-save";
import {
  type DraftValues,
  emptyDraft,
  hotkeyTargets,
  missingRequired,
  draftHasValues,
  draftValue,
  missingRequiredLabels,
  reconcileDraft,
  clearedValue,
  formatValue,
  isFlagged,
  reviewField,
  setDraftValue,
  toggledValue,
  withLabelDefaults,
} from "@/lib/schema";
import { createTimeStore } from "@/lib/time-store";
import type {
  AnnotationEvent,
  BatchResult,
  BoundingBox,
  LabelValue,
  Project,
  StreamUrl,
  VideoAnnotation,
  VideoFrameRate,
  VideoItem,
  VideoList,
  VideoRef,
} from "@/lib/types";
import { cn } from "@/lib/utils";

/* -------------------------------------------------------------------------- */
/* Gate: project → storage → video list                                       */
/* -------------------------------------------------------------------------- */

export function AnnotateWorkspace() {
  const { projectId } = useParams<{ projectId: string }>();
  const searchParams = useSearchParams();
  const hydrated = useHydrated();
  const projectQ = useProject(projectId);
  // Render data only after hydration so the first client render matches the server HTML.
  const project = hydrated ? projectQ.data : undefined;
  const configured = Boolean(project?.storage.is_configured);
  const videosQ = useVideos(projectId, configured);
  const list = videosQ.data;
  // The queue is built from the latest sync; only this (a button press) lists the bucket again.
  const sync = useSyncStorage(projectId);
  const runSync = () =>
    sync.mutate(undefined, {
      onSuccess: ({ sync: s }) =>
        toast.success(
          s ? `Synced · ${s.video_count.toLocaleString()} video${s.video_count === 1 ? "" : "s"}` : "Synced",
        ),
      onError: (err) => {
        const { title, hint } = errorMessage(err);
        toast.error(`Sync failed: ${title}`, { description: hint ?? undefined });
      },
    });

  // Once the workspace has been shown it stays mounted: replacing it with an error or empty screen
  // because a background refresh failed would throw away unsaved events.
  const [workspaceShown, setWorkspaceShown] = useState(false);
  if (list && list.videos.length > 0 && !workspaceShown) setWorkspaceShown(true);
  // Unless the queue is now empty (e.g. its last video was deleted) and nothing is waiting to be saved:
  // then show the empty screen rather than a video that is no longer in the project.
  if (list && list.videos.length === 0 && workspaceShown && !pendingSave.hasPending()) setWorkspaceShown(false);

  // A failed refresh while data is on screen is reported, not rendered as a full-page error.
  useEffect(() => {
    if (!videosQ.errorUpdatedAt || !videosQ.data || !videosQ.error) return;
    const { title, hint } = errorMessage(videosQ.error);
    toast.error(`Couldn't refresh the queue: ${title}`, { description: hint ?? undefined });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per failed refresh
  }, [videosQ.errorUpdatedAt]);

  if (!hydrated || projectQ.isPending) return <WorkspaceSkeleton />;
  if (!project) return <ErrorState className="h-full" error={projectQ.error} onRetry={() => projectQ.refetch()} />;

  const settingsLink = (
    <Button asChild size="sm" variant="outline">
      <Link href={`/projects/${projectId}/settings`}>
        <Settings2 /> Open settings
      </Link>
    </Button>
  );

  if (!configured && !workspaceShown) {
    return (
      <Empty className="h-full">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CloudOff />
          </EmptyMedia>
          <EmptyTitle>Connect your S3 bucket</EmptyTitle>
          <EmptyDescription>Add your bucket, folder prefix and credentials to load the video queue.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button asChild>
            <Link href={`/projects/${projectId}/settings`}>
              <Settings2 /> Configure storage
            </Link>
          </Button>
        </EmptyContent>
      </Empty>
    );
  }
  if (!list) {
    if (videosQ.error)
      return (
        <ErrorState className="h-full" error={videosQ.error} onRetry={() => videosQ.refetch()} action={settingsLink} />
      );
    return <WorkspaceSkeleton />;
  }
  if (list.videos.length === 0 && !workspaceShown && project.access === "coach") {
    return (
      <Empty className="h-full">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Flag />
          </EmptyMedia>
          <EmptyTitle>Nothing to review here</EmptyTitle>
          <EmptyDescription>No videos in {project.name} are flagged for coach review right now.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button asChild size="sm" variant="outline">
            <Link href="/review">Coach review</Link>
          </Button>
        </EmptyContent>
      </Empty>
    );
  }
  if (list.videos.length === 0 && !workspaceShown) {
    const syncButton = (
      <Button size="sm" onClick={runSync} disabled={sync.isPending}>
        {sync.isPending ? <Spinner /> : <RefreshCw />} Sync storage
      </Button>
    );
    return (
      <Empty className="h-full">
        <EmptyHeader>
          <EmptyMedia variant="icon">{list.sync ? <FolderSearch /> : <RefreshCw />}</EmptyMedia>
          {list.sync ? (
            <>
              <EmptyTitle>No videos found</EmptyTitle>
              <EmptyDescription>
                The latest sync found no .mp4 or .mov files under{" "}
                <code className="font-mono">
                  s3://{list.bucket}/{list.prefix}
                </code>
                . Added some since? Sync again.
              </EmptyDescription>
            </>
          ) : (
            <>
              <EmptyTitle>Sync the storage to load the videos</EmptyTitle>
              <EmptyDescription>
                Lemon reads the folder only when you ask it to. Sync now to list the videos in{" "}
                <code className="font-mono">
                  s3://{list.bucket}/{list.prefix}
                </code>
                .
              </EmptyDescription>
            </>
          )}
        </EmptyHeader>
        <EmptyContent className="flex-row justify-center">
          {syncButton}
          {settingsLink}
        </EmptyContent>
      </Empty>
    );
  }

  return (
    <Workspace
      project={project}
      list={list}
      refreshing={videosQ.isFetching || sync.isPending}
      // A coach's queue is the flagged videos (re-read); everyone else syncs the storage.
      onRefresh={project.access === "coach" ? () => videosQ.refetch() : runSync}
      initialKey={searchParams.get("v")}
    />
  );
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

const sortEvents = (evs: AnnotationEvent[]) =>
  [...evs].sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id));

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** Next video that still needs work, searching forward from `current` and wrapping. */
function findNextTodo(videos: VideoItem[], current: string | null): string | null {
  const i = videos.findIndex((v) => v.key === current);
  const order = [...videos.slice(i + 1), ...videos.slice(0, Math.max(i, 0))];
  return order.find((v) => v.status !== "completed" && !v.missing)?.key ?? null;
}

const lastVideoKey = (projectId: string) => `lemon.last-video.${projectId}`;

function readLastVideo(projectId: string): string | null {
  try {
    return localStorage.getItem(lastVideoKey(projectId));
  } catch {
    return null;
  }
}

/** Autosave this long after the last change. */
const AUTOSAVE_MS = 1200;

/** A cached copy of a video's annotations older than this is re-checked when the video is opened. */
const RECHECK_AFTER_MS = 10_000;

/** The saved copy the editor's content is based on: what a save says it started from. */
interface SavedBase {
  key: string;
  revision: string | null;
  /** Server time of that save (null: nothing saved). Activity snapshots older than this are stale. */
  savedAt: string | null;
}

/** One step of undo history: what the video's annotation looked like, and which event was being edited
 * (the box being drawn belongs to that edit, or to the next capture when none). */
interface HistoryEntry {
  events: AnnotationEvent[];
  labels: Record<string, LabelValue>;
  draftBox: DraftBox | null;
  editingId: string | null;
}

const HISTORY_LIMIT = 100;

const baseOf = (key: string, data: VideoAnnotation | null | undefined): SavedBase => ({
  key,
  revision: data?.revision ?? null,
  savedAt: data?.updated_at ?? null,
});

function pickInitial(videos: VideoItem[], requested: string | null): string | null {
  if (requested && videos.some((v) => v.key === requested)) return requested;
  return videos.find((v) => v.status !== "completed" && !v.missing)?.key ?? videos[0]?.key ?? null;
}

function describeMediaError(err: MediaError | null): string {
  switch (err?.code) {
    case MediaError.MEDIA_ERR_NETWORK:
      return "A network error interrupted streaming from S3.";
    case MediaError.MEDIA_ERR_DECODE:
      return "The video could not be decoded. It may be corrupt or use a codec your browser can't play.";
    case MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED:
      return "This browser can't play this file. MP4/MOV must be encoded with H.264 (HEVC/H.265 and ProRes won't play in most browsers), or S3 refused access to the object.";
    default:
      return "Playback failed.";
  }
}

/* Workspace preferences persisted per browser: tagging behaviour + which side panels are open. */
interface WorkspacePrefs extends PanelPrefs {
  queueOpen: boolean;
  panelOpen: boolean;
}
const PREFS_KEY = "lemon.workspace-prefs";
const DEFAULT_PREFS: WorkspacePrefs = { pauseOnCapture: false, keepValues: false, queueOpen: true, panelOpen: true };
const prefListeners = new Set<() => void>();
let prefCache: WorkspacePrefs | null = null;
const prefsStore = {
  read(): WorkspacePrefs {
    if (prefCache) return prefCache;
    try {
      prefCache = { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") };
    } catch {
      prefCache = DEFAULT_PREFS;
    }
    return prefCache!;
  },
  write(p: WorkspacePrefs) {
    prefCache = p;
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(p));
    } catch {
      /* private mode */
    }
    prefListeners.forEach((l) => l());
  },
  subscribe(fn: () => void) {
    prefListeners.add(fn);
    return () => prefListeners.delete(fn);
  },
};

/* -------------------------------------------------------------------------- */
/* Workspace                                                                  */
/* -------------------------------------------------------------------------- */

function Workspace({
  project,
  list,
  refreshing,
  onRefresh,
  initialKey,
}: {
  project: Project;
  list: VideoList;
  refreshing: boolean;
  onRefresh: () => void;
  initialKey: string | null;
}) {
  const qc = useQueryClient();
  const router = useRouter();
  const projectId = project.id;
  const schema = project.label_schema;
  const { skip_seconds: skipSeconds } = project.settings;
  const videos = list.videos;

  const playerRef = useRef<PlayerHandle>(null);
  const [timeStore] = useState(createTimeStore);
  const prefs = useSyncExternalStore(prefsStore.subscribe, prefsStore.read, () => DEFAULT_PREFS);

  const [activeKey, setActiveKey] = useState<string | null>(() =>
    pickInitial(videos, initialKey ?? readLastVideo(project.id)),
  );
  const activeKeyRef = useRef(activeKey);
  useEffect(() => {
    activeKeyRef.current = activeKey;
  }, [activeKey]);

  const urlQ = useStreamUrl(projectId, activeKey);
  // The video's own frame rate (read from its file), for frame numbers, frame stepping and box frames.
  // Until it arrives, or when it can't be read, the project's FPS setting.
  const rateQ = useFrameRate(projectId, activeKey);
  const fps = rateQ.data?.key === activeKey ? rateQ.data.fps : project.settings.fps;
  const annQ = useAnnotation(projectId, activeKey);
  const saveMut = useSaveAnnotation(projectId);
  const activityQ = useActivity(projectId, activeKey);
  const activity = activityQ.data;

  // Local, editable copy of the active video's events.
  const [events, setEvents] = useState<AnnotationEvent[]>([]);
  // Whole-video answers, saved with the video (as opposed to per-timestamp events).
  const [labels, setLabels] = useState<Record<string, LabelValue>>({});
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const versionRef = useRef(0);
  /** versionRef value covered by the last successful save (nothing newer to write when equal). */
  const savedVersionRef = useRef(0);
  const [contentVersion, setContentVersion] = useState(0);
  /** The saved copy the editor is based on. Saves send its revision; the server refuses outdated ones. */
  const baseRef = useRef<SavedBase | null>(null);
  const [adopted, setAdopted] = useState<SavedBase | null>(null);

  const [draft, setDraft] = useState<DraftValues>(() => emptyDraft(schema));
  const [draftSchema, setDraftSchema] = useState(schema);
  if (draftSchema !== schema) {
    // The schema was edited in Settings: drop values for removed fields / event types.
    setDraftSchema(schema);
    setDraft((d) => reconcileDraft(d, schema));
  }
  const [editingId, setEditingId] = useState<string | null>(null);
  // The edited event's time, as typed in the timeline (applied with the rest of the edit). Null: unchanged.
  const [editTime, setEditTime] = useState<number | null>(null);
  const [preEditDraft, setPreEditDraft] = useState<DraftValues | null>(null);
  // The bounding box for the next capture (or the event being edited) and the frame it was drawn on,
  // plus box mode (drawing on the paused frame).
  const [draftBox, setDraftBox] = useState<DraftBox | null>(null);
  const [preEditBox, setPreEditBox] = useState<DraftBox | null>(null);
  const [boxMode, setBoxMode] = useState(false);
  const [flashId, setFlashId] = useState<string | null>(null);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showRequired, setShowRequired] = useState(false);
  const [showRequiredLabels, setShowRequiredLabels] = useState(false);
  const [detailsVideo, setDetailsVideo] = useState<VideoItem | null>(null);
  // Videos waiting for "Clear annotations" / "Delete" to be confirmed (one, or a selection).
  const [clearVideos, setClearVideos] = useState<VideoItem[] | null>(null);
  const [removeVideos, setRemoveVideos] = useState<VideoItem[] | null>(null);
  // Videos selected in the queue to clear or delete together; null when not selecting.
  const [selection, setSelection] = useState<Set<string> | null>(null);
  const restoreMut = useRestoreVideos(projectId);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const lastRefresh = useRef<{ key: string; at: number } | null>(null);

  // Adopt server data once per video switch (derived-state pattern, no effect needed).
  if (activeKey && annQ.isSuccess && loadedKey !== activeKey) {
    setLoadedKey(activeKey);
    setAdopted(baseOf(activeKey, annQ.data));
    setEvents(sortEvents(annQ.data?.events ?? []));
    setLabels(withLabelDefaults(schema, annQ.data?.labels));
    setDirty(false);
    setShowRequiredLabels(false);
    setEditingId(null);
    setEditTime(null);
    setPreEditDraft(null);
    setPreEditBox(null);
  }
  // Before any save can run (layout effects run ahead of timers and user input).
  useLayoutEffect(() => {
    if (adopted) baseRef.current = adopted;
  }, [adopted]);
  const ready = Boolean(activeKey) && loadedKey === activeKey;
  const activeVideo = videos.find((v) => v.key === activeKey) ?? null;
  const editingIndex = editingId ? events.findIndex((e) => e.id === editingId) : -1;
  const editing = editingIndex >= 0 ? { event: events[editingIndex], index: editingIndex } : null;
  // Where the edited event will be once the edit is applied.
  const editAt = editing ? (editTime ?? editing.event.timestamp) : null;

  /** Count a content change. The state copy is rendered together with `events`/`labels`, so a save can
   * record exactly which version its content is (versionRef alone may already be ahead of a render). */
  const bumpVersion = () => {
    versionRef.current++;
    setContentVersion(versionRef.current);
  };

  /* ---------------------------- undo / redo ----------------------------- */

  // Ctrl+Z / Ctrl+Y over this video's events, whole-video answers and the box being drawn. The latest
  // state is read from a ref so a change made from an older closure (e.g. a toast's Undo) records it right.
  const latest = useRef<HistoryEntry>({ events, labels, draftBox, editingId });
  useLayoutEffect(() => {
    latest.current = { events, labels, draftBox, editingId };
  });
  const undoStack = useRef<HistoryEntry[]>([]);
  const redoStack = useRef<HistoryEntry[]>([]);
  const lastChange = useRef<{ kind: string; at: number } | null>(null);

  /** Remember the state before a change. Answers typed in quick succession count as one change. */
  const remember = (kind: "events" | "labels" | "box") => {
    const now = Date.now();
    const last = lastChange.current;
    lastChange.current = { kind, at: now };
    if (kind === "labels" && last?.kind === kind && now - last.at < 1000) return;
    undoStack.current = [...undoStack.current.slice(1 - HISTORY_LIMIT), latest.current];
    redoStack.current = [];
  };
  const forgetHistory = () => {
    undoStack.current = [];
    redoStack.current = [];
    lastChange.current = null;
  };

  const mutateEvents = (fn: (prev: AnnotationEvent[]) => AnnotationEvent[]) => {
    remember("events");
    setEvents((prev) => sortEvents(fn(prev)));
    setDirty(true);
    bumpVersion();
  };

  const changeLabels = (next: Record<string, LabelValue>) => {
    remember("labels");
    setLabels(next);
    setDirty(true);
    bumpVersion();
  };
  const coachField = reviewField(schema, project.settings.coach_review_field);
  // A coach from another workspace: the queue holds only flagged videos, and storage stays hidden.
  const coachView = project.access === "coach";

  /* ------------------------------ switching ------------------------------ */

  const doSwitch = (key: string) => {
    // Drop a cached presigned URL that is about to expire rather than flash an old one.
    const cached = qc.getQueryData<StreamUrl>(keys.streamUrl(projectId, key));
    if (cached && new Date(cached.expires_at).getTime() - Date.now() < 3 * 60_000) {
      qc.removeQueries({ queryKey: keys.streamUrl(projectId, key) });
    }
    // A copy cached a while ago (e.g. prefetched for Save & Next) may be outdated: show it, but re-check.
    const saved = qc.getQueryState(keys.annotation(projectId, key));
    if (saved?.dataUpdatedAt && Date.now() - saved.dataUpdatedAt > RECHECK_AFTER_MS) {
      qc.invalidateQueries({ queryKey: keys.annotation(projectId, key) });
    }
    setActiveKey(key);
    setLoadedKey(null);
    setEvents([]);
    setLabels({});
    setShowRequiredLabels(false);
    setEditingId(null);
    setEditTime(null);
    setPreEditDraft(null);
    setDraftBox(null);
    setPreEditBox(null);
    setBoxMode(false);
    forgetHistory();
    setMediaError(null);
    setDirty(false);
    setShowRequired(false);
    if (!prefs.keepValues) setDraft(emptyDraft(schema));
    window.history.replaceState(null, "", `?v=${encodeURIComponent(key)}`);
  };

  /** Switching never discards work: pending changes are saved first (and stay put if that fails). */
  const requestSwitch = async (key: string) => {
    if (key === activeKey) return;
    if (dirty && ready) {
      try {
        await save("save");
      } catch {
        return; // the error toast is already shown; stay on this video
      }
    }
    doSwitch(key);
  };

  const goRelative = (dir: 1 | -1) => {
    const i = videos.findIndex((v) => v.key === activeKey);
    const next = videos[i + dir];
    if (next) requestSwitch(next.key);
  };

  // Warm up the next video so Save & Next is instant.
  useEffect(() => {
    const next = findNextTodo(videos, activeKey);
    if (!next) return;
    qc.prefetchQuery(streamUrlQuery(projectId, next));
    qc.prefetchQuery({
      queryKey: keys.annotation(projectId, next),
      queryFn: () => api.getAnnotation(projectId, next),
      staleTime: Infinity,
    });
  }, [activeKey, videos, projectId, qc]);

  /* -------------------------------- saving ------------------------------- */

  const saveChain = useRef<Promise<unknown>>(Promise.resolve());
  /** Saves run one after another, in the order they were requested. Each one sends the content as it
   * was when requested, together with that content's version, so a queued save can never mark newer
   * edits (made while it waited) as saved. `withLabels` saves labels changed in the same event handler:
   * they aren't rendered yet, so their version is the one just counted. */
  const save = (mode: "save" | "complete", withLabels?: Record<string, LabelValue>) => {
    const snapshot = withLabels
      ? { version: versionRef.current, events, labels: withLabels }
      : { version: contentVersion, events, labels };
    const run = saveChain.current.then(
      () => saveNow(mode, snapshot),
      () => saveNow(mode, snapshot),
    );
    saveChain.current = run.catch(() => {});
    return run;
  };

  const saveNow = async (
    mode: "save" | "complete",
    { version, events, labels }: { version: number; events: AnnotationEvent[]; labels: Record<string, LabelValue> },
  ) => {
    const key = activeKeyRef.current;
    if (!key || loadedKey !== key) return null;
    // Plain saves with nothing new are skipped (autosave may fire after an explicit save).
    if (mode === "save" && version === savedVersionRef.current) return null;
    // Status from the latest saved copy, never a stale render: a queued autosave must not demote
    // a video that Save & Next just marked completed.
    const previous = qc.getQueryData<VideoAnnotation | null>(keys.annotation(projectId, key))?.status;
    const status = mode === "complete" || previous === "completed" ? "completed" : "in_progress";
    const url = urlQ.data?.key === key ? urlQ.data : undefined;
    const base = baseRef.current?.key === key ? baseRef.current : null;
    try {
      const saved = await saveMut.mutateAsync({
        key,
        body: {
          status,
          events,
          labels,
          streaming_url: url?.url ?? null,
          streaming_url_expires_at: url?.expires_at ?? null,
          duration_seconds: playerRef.current?.getDuration() || null,
          // Frames are numbered at this video's own rate once it's known (else the project's setting).
          fps: qc.getQueryData<VideoFrameRate>(keys.frameRate(projectId, key))?.fps,
          base_revision: base?.revision ?? null,
        },
      });
      if (activeKeyRef.current === key) baseRef.current = baseOf(key, saved);
      // Only mark clean if nothing changed while the request was in flight.
      savedVersionRef.current = Math.max(savedVersionRef.current, version);
      if (versionRef.current === version && activeKeyRef.current === key) {
        setEvents(sortEvents(saved.events));
        setLabels(withLabelDefaults(schema, saved.labels));
        setDirty(false);
        // Directly, not via the effect: effects don't run while this view is hidden, and a stale
        // registration would make the browser warn about work that is already saved.
        pendingSave.register(projectId, null);
      }
      return saved;
    } catch (err) {
      if (isConflict(err)) {
        showConflict(key, err);
      } else {
        const { title, hint } = errorMessage(err);
        toast.error(`Save failed: ${title}`, { description: hint ?? undefined });
      }
      throw err;
    }
  };

  /* ------------------------- shared editing (conflicts) ------------------------ */

  /** Replace the editor's content with a saved copy (someone else's newer save, or a reload). */
  const adoptServerCopy = (key: string, data: VideoAnnotation | null) => {
    if (editingId) {
      // The edited event may have changed or gone: leave edit mode and restore the capture values.
      setEditingId(null);
      setEditTime(null);
      setShowRequired(false);
      setDraft(preEditDraft ?? emptyDraft(schema));
      setPreEditDraft(null);
      setDraftBox(preEditBox);
      setPreEditBox(null);
      setBoxMode(false);
    }
    setEvents(sortEvents(data?.events ?? []));
    setLabels(withLabelDefaults(schema, data?.labels));
    setDirty(false);
    // Undoing back into the replaced content would bring it back over the saved copy.
    forgetHistory();
    baseRef.current = baseOf(key, data);
    // Nothing left to save: an autosave queued for the replaced content must not write it back.
    bumpVersion();
    savedVersionRef.current = versionRef.current;
    pendingSave.register(projectId, null);
  };

  /** "Load theirs": discard local edits and show the saved copy. */
  const loadServerCopy = async (key: string) => {
    try {
      const data = await qc.fetchQuery({
        queryKey: keys.annotation(projectId, key),
        queryFn: () => api.getAnnotation(projectId, key),
        staleTime: 0,
      });
      if (activeKeyRef.current !== key) return;
      adoptRef.current(key, data);
      toast.success("Loaded the saved version", { duration: 2000 });
    } catch (err) {
      const { title, hint } = errorMessage(err);
      toast.error(`Couldn't load it: ${title}`, { description: hint ?? undefined });
    }
  };

  /** "Keep mine": save the local edits on top of the copy that was saved meanwhile. */
  const keepMine = (key: string, revision: string | null, savedAt: string | null) => {
    if (activeKeyRef.current !== key) {
      toast.error("Switch back to that video to keep your changes.");
      return;
    }
    baseRef.current = { key, revision, savedAt };
    saveRef
      .current("save")
      .then((s) => s && toast.success("Saved your version", { duration: 2000 }))
      .catch(() => {});
  };

  const showConflict = (key: string, err: ApiError) => {
    const d = err.details as { revision?: string | null; updated_at?: string | null; cleared?: boolean };
    toast.error(err.message, {
      id: `conflict:${key}`,
      description: d.cleared
        ? "Your changes are not saved. Keep them to save them again, or reload the cleared video."
        : "Your changes are not saved. Load their version (yours are discarded), or keep yours (replaces theirs).",
      duration: Infinity,
      action: { label: d.cleared ? "Reload" : "Load theirs", onClick: () => void loadServerCopy(key) },
      cancel: { label: "Keep mine", onClick: () => keepMine(key, d.revision ?? null, d.updated_at ?? null) },
    });
  };

  const saveOnly = () => {
    if (!ready) return;
    save("save")
      .then((s) =>
        s
          ? toast.success("Saved", { description: s.video_filename })
          : toast.success("Already saved", { description: "Changes are saved automatically.", duration: 1500 }),
      )
      .catch(() => {});
  };

  const saveAndNext = async () => {
    if (!ready) return;
    const missingLabels = missingRequiredLabels(schema, labels);
    if (missingLabels.length) {
      setShowRequiredLabels(true);
      toast.error(`Fill in required field${missingLabels.length === 1 ? "" : "s"} first`, {
        description: missingLabels.map((f) => f.label).join(", "),
      });
      return;
    }
    // Per-timestamp selections only count once captured. Don't let them vanish silently.
    if (!editingId && events.length === 0 && (draftHasValues(draft, schema) || draftBox)) {
      toast.error("These timestamp values haven't been captured yet", {
        description: "Press Enter (Capture) to record them at the current time, or discard them.",
        action: {
          label: "Discard",
          onClick: () => {
            setDraft(emptyDraft(schema));
            setDraftBox(null);
          },
        },
      });
      return;
    }
    const current = activeKeyRef.current;
    const version = versionRef.current;
    try {
      const saved = await save("complete");
      if (!saved) return;
    } catch {
      return;
    }
    if (activeKeyRef.current !== current) return;
    if (versionRef.current !== version) {
      toast.info("Saved. You made changes while saving, so you're still on this video.");
      return;
    }
    const latest = qc.getQueryData<VideoList>(keys.videos(projectId))?.videos ?? videos;
    const next = findNextTodo(latest, current);
    if (next) {
      doSwitch(next);
      toast.success("Saved — next video", { duration: 1500 });
    } else {
      toast.success("All videos in this queue are completed", {
        description: "Use Export Project JSON to write the final file.",
      });
    }
  };

  /** Coach review: clear this video's flag (saving any changes made too), then open the next flagged video. */
  const finishReview = async () => {
    if (!ready || !coachField) return;
    const current = activeKeyRef.current;
    const next = { ...labels, [coachField.key]: clearedValue(coachField) };
    changeLabels(next);
    const version = versionRef.current;
    try {
      if (!(await save("save", next))) return;
    } catch {
      return; // the error (or conflict) toast is already shown
    }
    // A coach's queue is the flagged videos, so this one leaves it.
    if (coachView) qc.invalidateQueries({ queryKey: keys.videos(projectId) });
    if (activeKeyRef.current !== current || versionRef.current !== version) return;
    let flagged: string[] = [];
    try {
      const list = await qc.fetchQuery({
        queryKey: keys.review(projectId),
        queryFn: () => api.reviewVideos(projectId),
        staleTime: 0,
      });
      flagged = list.videos.map((v) => v.key).filter((k) => k !== current && videos.some((v) => v.key === k));
    } catch {
      /* the review is saved; just don't move on */
    }
    if (activeKeyRef.current !== current) return;
    if (flagged[0]) {
      doSwitch(flagged[0]);
      toast.success("Review done — next flagged video", { duration: 2000 });
    } else if (coachView) {
      // Nothing else here the coach may open: back to the list of every project.
      toast.success("Review done", { description: "No other videos in this project are flagged for review." });
      router.push("/review");
    } else {
      toast.success("Review done", {
        description: "No other videos in this project are flagged for review.",
        action: { label: "Coach review", onClick: () => router.push("/review") },
      });
    }
  };

  // Autosave: write changes to disk shortly after the last edit, so work persists until it is
  // cleared on purpose. A ref keeps the timer from restarting on unrelated re-renders.
  const saveRef = useRef(save);
  const flushRef = useRef<() => void>(() => {});
  const adoptRef = useRef(adoptServerCopy);
  const switchRef = useRef(requestSwitch);
  const finishReviewRef = useRef(finishReview);
  useEffect(() => {
    saveRef.current = save;
    adoptRef.current = adoptServerCopy;
    switchRef.current = requestSwitch;
    finishReviewRef.current = finishReview;
    flushRef.current = () => {
      if (dirty && ready) save("save").catch(() => {});
    };
  });

  // This view stays mounted (hidden) while another tab of the app is open, so opening a video from
  // there (e.g. Coach review) arrives as a new ?v= rather than a fresh mount. Our own switches set ?v=
  // to the active video, so they don't trigger this.
  useEffect(() => {
    if (initialKey && initialKey !== activeKeyRef.current && videos.some((v) => v.key === initialKey)) {
      void switchRef.current(initialKey);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the requested video changes
  }, [initialKey]);

  // Someone else saved (or cleared) the open video and it was re-read: take their copy, unless there
  // are local edits, including an event being edited (saving those will then ask which version to
  // keep; leaving edit mode lets this run again).
  useEffect(() => {
    const base = baseRef.current;
    const data = annQ.data;
    if (!ready || !activeKey || data === undefined || base?.key !== activeKey) return;
    if ((data?.revision ?? null) === base.revision || dirty || editingId || saveMut.isPending) return;
    // A read that started before this tab's own latest save can finish after it: never go back in time.
    if (data && base.savedAt && new Date(data.updated_at).getTime() < new Date(base.savedAt).getTime()) return;
    adoptRef.current(activeKey, data);
    toast.info(
      data
        ? `Updated with ${data.updated_by ?? "someone else"}'s latest save`
        : "Someone cleared this video's annotations",
      { duration: 4000 },
    );
  }, [annQ.data, activeKey, ready, dirty, editingId, saveMut.isPending]);

  // The heartbeat says the open video changed on the server: re-read it (the effect above applies it).
  useEffect(() => {
    const base = baseRef.current;
    if (!activity || !ready || !activeKey || dirty || base?.key !== activeKey) return;
    // A snapshot taken before the copy on screen was saved can't tell anything new.
    if (base.savedAt && new Date(activity.as_of).getTime() < new Date(base.savedAt).getTime()) return;
    if ((activity.videos[activeKey]?.revision ?? null) !== base.revision) {
      qc.invalidateQueries({ queryKey: keys.annotation(projectId, activeKey) });
    }
  }, [activity, activeKey, ready, dirty, projectId, qc]);
  useEffect(() => {
    if (!dirty || !ready) return;
    const id = setTimeout(() => saveRef.current("save").catch(() => {}), AUTOSAVE_MS);
    return () => clearTimeout(id);
  }, [dirty, ready, events, labels]);
  // Leaving the Annotate view (another tab of the app) or unmounting saves immediately.
  useEffect(() => () => flushRef.current(), []);

  // Remember where the user was, per project.
  useEffect(() => {
    if (!activeKey) return;
    try {
      localStorage.setItem(lastVideoKey(projectId), activeKey);
    } catch {
      /* private mode */
    }
  }, [activeKey, projectId]);

  // Export (header) saves pending edits first, and closing the tab warns about them. Registered
  // without a cleanup on purpose: it must stay active while this route is hidden behind Settings.
  useEffect(() => {
    pendingSave.register(projectId, dirty ? () => save("save") : null);
  });

  /* ------------------------------- events -------------------------------- */

  const fullValues = (d: DraftValues): DraftValues => {
    const r = reconcileDraft(d, schema);
    return { ...r, note: r.note.trim() };
  };

  /** True when every required field has a value; otherwise highlights them and explains why. */
  const requiredFilled = () => {
    const missing = missingRequired(schema, fullValues(draft));
    if (!missing.length) {
      setShowRequired(false);
      return true;
    }
    setShowRequired(true);
    toast.error(`Fill in required field${missing.length === 1 ? "" : "s"} first`, {
      description: missing.map((f) => f.label).join(", "),
    });
    return false;
  };

  /** Record the draft as an event at the playhead (or at its box's frame). False when it couldn't. */
  const capture = (): boolean => {
    if (!ready || !urlQ.data || mediaError) {
      toast.error("Load a video before capturing timestamps.");
      return false;
    }
    if (!requiredFilled()) return false;
    const player = playerRef.current;
    if (!player) return false;
    if (prefs.pauseOnCapture) player.pause();
    // A box belongs to the frame it was drawn on, even if the playhead has moved since.
    const t = draftBox ? draftBox.time : player.getTime();
    const ev: AnnotationEvent = {
      id: newId(),
      timestamp: round3(t),
      frame: frameAt(t, fps),
      ...fullValues(draft),
      box: draftBox?.box ?? null,
    };
    mutateEvents((prev) => [...prev, ev]);
    setFlashId(ev.id);
    setDraft(prefs.keepValues ? { ...draft, note: "" } : emptyDraft(schema));
    setDraftBox(null);
    setBoxMode(false);
    return true;
  };

  /** Select an event to edit (timeline row, marker or its box). Switching from another event keeps the
   * changes made to that one, like selecting another shape in a drawing tool. */
  const startEdit = (ev: AnnotationEvent) => {
    if (editingId === ev.id) {
      playerRef.current?.pause();
      playerRef.current?.seek(editAt ?? ev.timestamp);
      return;
    }
    if (editingId) {
      if (!applyEdit()) return;
    } else {
      setPreEditDraft(draft);
      setPreEditBox(draftBox);
    }
    setEditingId(ev.id);
    setEditTime(null);
    setDraft({
      event_name: ev.event_name,
      checkboxes: { ...ev.checkboxes },
      attributes: { ...ev.attributes },
      note: ev.note,
    });
    setDraftBox(ev.box ? { box: ev.box, time: ev.timestamp } : null);
    // A box event opens ready to move or resize its box (Esc stops, Enter updates).
    setBoxMode(Boolean(ev.box));
    playerRef.current?.pause();
    playerRef.current?.seek(ev.timestamp);
  };

  const exitEdit = () => {
    setEditingId(null);
    setEditTime(null);
    setShowRequired(false);
    setDraft(preEditDraft ?? emptyDraft(schema));
    setPreEditDraft(null);
    setDraftBox(preEditBox);
    setPreEditBox(null);
    setBoxMode(false);
  };

  /** Box mode on the paused frame, or back off. A box already drawn (or the edited event) brings the
   * playhead back to its own frame; remove the box first to draw one somewhere else. */
  const toggleBoxMode = () => {
    if (boxMode) return setBoxMode(false);
    const player = playerRef.current;
    if (!ready || !urlQ.data || mediaError || !player) {
      toast.error("Load a video before drawing a box.");
      return;
    }
    player.pause();
    const anchor = draftBox?.time ?? editAt;
    if (anchor != null) player.seek(anchor);
    setBoxMode(true);
  };

  /** The box button (B): with a box drawn, save it as an event (like Enter) and start another box on the
   * same frame; otherwise draw one. While editing it adjusts that event's box. */
  const addBox = () => {
    if (editing || !draftBox) return toggleBoxMode();
    const { time } = draftBox;
    if (!capture()) return;
    playerRef.current?.pause();
    playerRef.current?.seek(time);
    setBoxMode(true);
  };
  const boxButtonLabel = editing
    ? boxMode
      ? "Stop adjusting the box"
      : "Adjust this event's box"
    : draftBox
      ? "Save this box and draw another"
      : boxMode
        ? "Stop drawing boxes"
        : "Draw a bounding box";

  const drawBox = (box: BoundingBox, fresh: boolean) => {
    if (editing && fresh) {
      // A new box dragged out while editing another: keep that edit, the new box is for the next capture.
      if (!applyEdit()) return;
      exitEdit();
      remember("box");
      setDraftBox({ box, time: editAt ?? editing.event.timestamp });
      setBoxMode(true);
      return;
    }
    const time = editAt ?? round3(playerRef.current?.getTime() ?? 0);
    remember("box");
    setDraftBox({ box, time });
  };

  /** A click on the picture away from every box: done editing (the changes are kept). */
  const clickBackground = () => {
    if (editing) updateEvent();
  };

  /** "+ Add box" on the video: like the box button, and while editing it finishes that edit first. */
  const addBoxOnFrame = () => {
    if (editing) {
      if (!applyEdit()) return;
      exitEdit();
      setBoxMode(true);
    } else if (draftBox) addBox();
    else if (!boxMode) toggleBoxMode();
  };

  /** Step back (undo) or forward (redo) through the history; `from` is the stack to take a step from. */
  const stepHistory = (from: React.RefObject<HistoryEntry[]>, to: React.RefObject<HistoryEntry[]>) => {
    const entry = from.current.pop();
    if (!entry) return;
    const now = latest.current;
    to.current.push(now);
    lastChange.current = null;
    // Only the saved content needs saving again (a step that just moves the box being drawn doesn't).
    if (entry.events !== now.events || entry.labels !== now.labels) {
      setEvents(entry.events);
      setLabels(entry.labels);
      setDirty(true);
      bumpVersion();
    }
    // The box being drawn only comes back into the edit (or capture) it was drawn for.
    if (entry.editingId === editingId) {
      setDraftBox(entry.draftBox);
      if (entry.draftBox) {
        playerRef.current?.pause();
        playerRef.current?.seek(entry.draftBox.time);
      }
    }
    if (editingId && !entry.events.some((e) => e.id === editingId)) exitEdit();
  };
  const undo = () => stepHistory(undoStack, redoStack);
  const redo = () => stepHistory(redoStack, undoStack);

  /** Write the edit into its event (only when something changed). False when required fields are empty.
   * `time`: move the event there; otherwise to the time typed in the timeline, if any. */
  const applyEdit = (time?: number): boolean => {
    if (!editingId || !requiredFilled()) return false;
    const id = editingId;
    const current = events.find((e) => e.id === id);
    if (!current) return true;
    const values = fullValues(draft);
    const at = round3(time ?? editTime ?? current.timestamp);
    // Merge over the stored event so values for fields no longer in the schema are kept.
    const next: AnnotationEvent = {
      ...current,
      ...(at !== current.timestamp && { timestamp: at, frame: frameAt(at, fps) }),
      event_name: values.event_name,
      note: values.note,
      box: draftBox?.box ?? null,
      checkboxes: { ...current.checkboxes, ...values.checkboxes },
      attributes: { ...current.attributes, ...values.attributes },
    };
    if (JSON.stringify(next) !== JSON.stringify({ ...current, box: current.box ?? null })) {
      mutateEvents((prev) => prev.map((e) => (e.id === id ? next : e)));
      setFlashId(id);
    }
    return true;
  };

  /** Finish the edit. `atPlayhead` (Enter / the Update button): also move the event to the playhead, so
   * scrubbing to another moment and pressing Enter re-times it. Left where it was (or where it was typed)
   * when the playhead is still on that frame. */
  const updateEvent = (atPlayhead = false) => {
    if (!editingId) return;
    let time: number | undefined;
    const player = playerRef.current;
    if (atPlayhead && player && editAt != null) {
      const t = player.getTime();
      if (Math.abs(t - editAt) >= 0.5 / fps) time = t;
    }
    if (!applyEdit(time)) return;
    setFlashId(editingId);
    exitEdit();
  };

  /** A new time typed for the edited event: show that frame (and keep its box with it). */
  const changeEditTime = (t: number) => {
    if (!editingId) return;
    const at = round3(t);
    setEditTime(at);
    setDraftBox((b) => b && { ...b, time: at });
    playerRef.current?.pause();
    playerRef.current?.seek(at);
  };

  const deleteEvent = (ev: AnnotationEvent) => {
    const key = activeKey;
    mutateEvents((prev) => prev.filter((e) => e.id !== ev.id));
    if (editingId === ev.id) exitEdit();
    toast(`Deleted event at ${formatTime(ev.timestamp)}`, {
      action: {
        label: "Undo",
        onClick: () => {
          if (activeKeyRef.current !== key) toast.error("Switch back to that video to undo.");
          else mutateEvents((prev) => (prev.some((e) => e.id === ev.id) ? prev : [...prev, ev]));
        },
      },
    });
  };

  const seekTo = (ev: AnnotationEvent) => playerRef.current?.seek(ev.timestamp);

  /* ---------------------------- queue actions ---------------------------- */

  /** Opens the video in a new tab with a fresh presigned URL. */
  const openVideoInTab = async (video: VideoItem) => {
    // Open synchronously so the popup isn't blocked, then point it at the URL once signed.
    const win = window.open("", "_blank");
    try {
      const cached = qc.getQueryData<StreamUrl>(keys.streamUrl(projectId, video.key));
      if (cached && new Date(cached.expires_at).getTime() - Date.now() < 60_000) {
        qc.removeQueries({ queryKey: keys.streamUrl(projectId, video.key) });
      }
      const { url } = await qc.fetchQuery(streamUrlQuery(projectId, video.key));
      if (win) win.location.href = url;
      else window.open(url, "_blank", "noopener");
    } catch (err) {
      win?.close();
      const { title, hint } = errorMessage(err);
      toast.error(title, { description: hint ?? undefined });
    }
  };

  /**
   * The saved version of `video` this user has seen: the copy on screen for the open video; otherwise
   * this tab's own copy if it is newer than the latest heartbeat (e.g. saved here a moment ago), else the
   * heartbeat. Clearing and deleting send it, and the server refuses if someone saved a newer one since.
   */
  const seenRevision = (video: VideoItem) => {
    const base = baseRef.current;
    const ownCopy = qc.getQueryData<VideoAnnotation | null>(keys.annotation(projectId, video.key));
    const ownIsNewer = ownCopy && (!activity || new Date(ownCopy.updated_at) >= new Date(activity.as_of));
    return video.key === activeKeyRef.current && base?.key === video.key
      ? base.revision
      : ownIsNewer
        ? ownCopy.revision
        : activity
          ? (activity.videos[video.key]?.revision ?? null)
          : undefined;
  };

  /** Each video with the saved version this user saw, so the server skips ones saved by someone since. */
  const refsFor = (targets: VideoItem[]): VideoRef[] =>
    targets.map((v) => {
      const seen = seenRevision(v);
      return seen === undefined ? { key: v.key } : { key: v.key, revision: seen ?? "" };
    });

  /** Videos a batch action left alone because someone saved them since: say so, and re-read them. */
  const reportSkipped = (skipped: BatchResult["skipped"], action: "cleared" | "deleted") => {
    if (!skipped.length) return;
    for (const { key } of skipped) qc.invalidateQueries({ queryKey: keys.annotation(projectId, key) });
    qc.invalidateQueries({ queryKey: ["projects", projectId, "activity"] });
    const one = skipped.length === 1;
    const who = joinNames([...new Set(skipped.map((v) => v.updated_by ?? "Someone else"))]);
    toast.warning(
      one ? `${skipped[0].key.split("/").pop()} was not ${action}` : `${skipped.length} videos were not ${action}`,
      {
        description: `${who} saved ${one ? "it" : "them"} after you last saw ${one ? "it" : "them"}. Open ${
          one ? "it" : "them"
        } to see the latest version, then try again if you still want to.`,
        duration: 8000,
      },
    );
  };

  const ensureNoSaveRunning = () => {
    if (saveMut.isPending) {
      toast.error("A save is in progress. Try again in a moment.");
      throw new Error("save in progress");
    }
  };

  /** "Clear annotations" for one video or a selection: back to not started, for everyone. */
  const clearAnnotations = async (targets: VideoItem[]) => {
    ensureNoSaveRunning();
    await Promise.all(targets.map((v) => qc.cancelQueries({ queryKey: keys.annotation(projectId, v.key) })));
    let result: BatchResult;
    try {
      // Always asked: the queue's status may be a few seconds old.
      result = await api.clearAnnotations(projectId, refsFor(targets));
    } catch (err) {
      const { title, hint } = errorMessage(err);
      toast.error(`Couldn't clear annotations: ${title}`, { description: hint ?? undefined });
      throw err;
    }
    const done = new Set(result.done);
    for (const key of done) {
      qc.setQueryData(keys.annotation(projectId, key), null);
      qc.removeQueries({ queryKey: keys.details(projectId, key) });
    }
    qc.setQueryData<VideoList>(keys.videos(projectId), (prev) =>
      prev
        ? {
            ...prev,
            videos: prev.videos.flatMap((v) =>
              !done.has(v.key)
                ? [v]
                : v.missing // annotations were all that kept a deleted video in the queue
                  ? []
                  : [{ ...v, status: "not_started" as const, event_count: 0, annotated_at: null }],
            ),
          }
        : prev,
    );
    qc.invalidateQueries({ queryKey: keys.projects, exact: true });
    invalidateReview(qc, projectId);
    const current = activeKeyRef.current;
    if (current && done.has(current)) {
      setLabels(withLabelDefaults(schema, undefined));
      setEvents([]);
      setDirty(false);
      baseRef.current = baseOf(current, null);
      pendingSave.register(projectId, null);
      setEditingId(null);
      setPreEditDraft(null);
      // New version so an in-flight save can't restore the old events, but nothing left to save:
      // a later Save must not write an empty "in progress" file for the video just cleared.
      bumpVersion();
      savedVersionRef.current = versionRef.current;
    }
    setSelection(null);
    if (done.size) {
      const name = done.size === 1 ? targets.find((v) => done.has(v.key))?.filename : `${done.size} videos`;
      toast.success(`Cleared annotations for ${name}`, {
        description: "The previous versions are kept in Lemon's trash, so they can still be recovered.",
      });
    }
    reportSkipped(result.skipped, "cleared");
  };

  /** "Delete" for one video or a selection: out of the queue and export for everyone, annotations
   * cleared, the S3 files kept (and restorable). */
  const deleteVideos = async (targets: VideoItem[]) => {
    ensureNoSaveRunning();
    await Promise.all(targets.map((v) => qc.cancelQueries({ queryKey: keys.annotation(projectId, v.key) })));
    let result: BatchResult;
    try {
      result = await api.removeVideos(projectId, refsFor(targets));
    } catch (err) {
      const { title, hint } = errorMessage(err);
      toast.error(`Couldn't delete ${targets.length === 1 ? "the video" : "the videos"}: ${title}`, {
        description: hint ?? undefined,
      });
      throw err;
    }
    const gone = new Set(result.done);
    // Where to go if the open video went: the next one still to do after it, else the next one.
    const current = activeKeyRef.current;
    let next: string | null = null;
    if (current && gone.has(current)) {
      const i = videos.findIndex((v) => v.key === current);
      const after = [...videos.slice(i + 1), ...videos.slice(0, Math.max(i, 0))].filter(
        (v) => !gone.has(v.key) && !v.missing,
      );
      next = (after.find((v) => v.status !== "completed") ?? after[0])?.key ?? null;
    }

    for (const key of gone) {
      qc.setQueryData(keys.annotation(projectId, key), null);
      qc.removeQueries({ queryKey: keys.details(projectId, key) });
    }
    qc.setQueryData<VideoList>(keys.videos(projectId), (prev) =>
      prev ? { ...prev, videos: prev.videos.filter((v) => !gone.has(v.key)) } : prev,
    );
    qc.invalidateQueries({ queryKey: keys.projects, exact: true });
    qc.invalidateQueries({ queryKey: keys.project(projectId), exact: true }); // its list of deleted videos
    invalidateReview(qc, projectId);
    if (current && gone.has(current)) {
      // Its unsaved edits go with it: nothing is left to save.
      pendingSave.register(projectId, null);
      bumpVersion();
      savedVersionRef.current = versionRef.current;
      if (next) doSwitch(next);
    }
    setSelection(null);
    if (gone.size) {
      const deleted = [...gone];
      const one = deleted.length === 1;
      const name = one ? targets.find((v) => v.key === deleted[0])?.filename : `${deleted.length} videos`;
      toast.success(`Deleted ${name} from the project`, {
        description: `The ${one ? "file is" : "files are"} still in S3. Restore ${
          one ? "it" : "them"
        } any time under Settings > General.`,
        action: {
          label: "Undo",
          onClick: () =>
            restoreMut.mutate(deleted, {
              onSuccess: () => toast.success(`${name} ${one ? "is" : "are"} back in the queue`),
              onError: (err) => {
                const { title, hint } = errorMessage(err);
                toast.error(`Couldn't restore: ${title}`, { description: hint ?? undefined });
              },
            }),
        },
      });
    }
    reportSkipped(result.skipped, "deleted");
  };

  /* ------------------------------- layout -------------------------------- */

  const toggleQueue = () => prefsStore.write({ ...prefs, queueOpen: !prefs.queueOpen });

  /** Events a clear / delete would remove: saved ones, and the unsaved ones on the open video. */
  const eventsIn = (targets: VideoItem[] | null) =>
    (targets ?? []).reduce((n, v) => n + (v.key === activeKey && ready ? events.length : v.event_count), 0);
  const togglePanel = () => prefsStore.write({ ...prefs, panelOpen: !prefs.panelOpen });

  /* ----------------------------- media errors ---------------------------- */

  const onMediaError = useCallback(
    (err: MediaError | null) => {
      const key = activeKeyRef.current;
      if (!key) return;
      const last = lastRefresh.current;
      // Most failures mid-session are an expired presigned URL: fetch a fresh one once a minute.
      if (!last || last.key !== key || Date.now() - last.at > 60_000) {
        lastRefresh.current = { key, at: Date.now() };
        qc.invalidateQueries({ queryKey: keys.streamUrl(projectId, key) });
        return;
      }
      setMediaError(describeMediaError(err));
    },
    [qc, projectId],
  );

  const retryMedia = () => {
    setMediaError(null);
    lastRefresh.current = null;
    if (activeKey) qc.invalidateQueries({ queryKey: keys.streamUrl(projectId, activeKey) });
  };

  /* ------------------------------- hotkeys ------------------------------- */

  useHotkeys(
    (e) => {
      const p = playerRef.current;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "s") return void saveOnly();
      if (mod && e.key === "Enter") return void saveAndNext();
      // Ctrl+Z / Ctrl+Y (or Ctrl+Shift+Z). Inside a text box the browser's own text undo applies instead.
      if (mod && e.key.toLowerCase() === "z") return e.shiftKey ? redo() : undo();
      if (mod && e.key.toLowerCase() === "y") return redo();
      if (e.key === "Escape") {
        if (boxMode) setBoxMode(false);
        else if (editingId) exitEdit();
        (document.activeElement as HTMLElement | null)?.blur?.();
        return;
      }
      if (e.altKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) return goRelative(e.key === "ArrowDown" ? 1 : -1);
      if (mod || e.altKey) return false;

      switch (e.key) {
        case " ":
        case "k":
        case "K":
          return p?.toggle();
        case "ArrowLeft":
          return e.shiftKey ? p?.seekBy(-1) : p?.stepFrames(-1);
        case "ArrowRight":
          return e.shiftKey ? p?.seekBy(1) : p?.stepFrames(1);
        case ",":
          return p?.stepFrames(-1);
        case ".":
          return p?.stepFrames(1);
        case "j":
        case "J":
          return p?.seekBy(-skipSeconds);
        case "l":
        case "L":
          return p?.seekBy(skipSeconds);
        case "[":
          return p?.changeSpeed(-1);
        case "]":
          return p?.changeSpeed(1);
        case "Enter":
        case "m":
        case "M":
          return void (editingId ? updateEvent(true) : capture());
        case "Delete":
        case "Backspace":
          if (!editing) return false;
          return deleteEvent(editing.event);
        case "?":
          return setShowShortcuts(true);
        case "q":
        case "Q":
          return toggleQueue();
        case "t":
        case "T":
          return togglePanel();
        case "b":
        case "B":
          return addBox();
      }

      const digit = /^(?:Digit|Numpad)(\d)$/.exec(e.code);
      if (digit) {
        const n = Number(digit[1]);
        if (e.shiftKey) {
          if (n === 0) return setDraft((d) => ({ ...d, event_name: null }));
          const type = schema.event_types[n - 1];
          if (type) return setDraft((d) => ({ ...d, event_name: type }));
          return;
        }
        const target = n > 0 ? hotkeyTargets(schema)[n - 1] : undefined;
        if (target?.field.scope === "video") {
          const { field, option } = target;
          return changeLabels({ ...labels, [field.key]: toggledValue(field, labels[field.key], option) });
        }
        if (target) {
          const { field, option } = target;
          return setDraft((d) => setDraftValue(d, field, toggledValue(field, draftValue(d, field), option)));
        }
        return;
      }
      return false;
    },
    {
      allowInInputs: (e) =>
        // A box that handles Escape itself (the event time) gets it first.
        (e.key === "Escape" && !(e.target as HTMLElement).hasAttribute("data-own-escape")) ||
        ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "s" || e.key === "Enter")),
    },
  );

  /* -------------------------------- render ------------------------------- */

  const playerOverlay = urlQ.isPending ? (
    <div className="flex flex-col items-center gap-2 text-sm text-white/70">
      <Spinner className="size-6" /> Preparing secure stream…
    </div>
  ) : urlQ.error ? (
    <ErrorState error={urlQ.error} onRetry={() => urlQ.refetch()} className="text-white [&_p]:text-white/70" compact />
  ) : mediaError ? (
    <ErrorState
      error={new Error(mediaError)}
      onRetry={retryMedia}
      className="text-white [&_p]:text-white/70"
      compact
      action={
        urlQ.data && (
          <Button size="sm" variant="outline" asChild>
            <a href={urlQ.data.url} target="_blank" rel="noreferrer">
              <ExternalLink /> Open file
            </a>
          </Button>
        )
      }
    />
  ) : null;

  const status = annQ.data?.status ?? "not_started";
  const forCoach = ready && coachField != null && isFlagged(coachField, labels[coachField.key]);
  const completedCount = videos.filter((v) => v.status === "completed").length;
  const presence = activity?.presence ?? [];
  const othersHere = presence.filter((p) => p.video_key === activeKey);
  const columns = `${prefs.queueOpen ? "20rem" : "3.25rem"} minmax(0,1fr) ${prefs.panelOpen ? "21rem" : "3.25rem"}`;

  return (
    <div
      style={{ "--ws-cols": columns } as React.CSSProperties}
      className="flex h-full flex-col overflow-y-auto lg:grid lg:[grid-template-columns:var(--ws-cols)] lg:overflow-hidden lg:transition-[grid-template-columns] lg:duration-200 lg:ease-out"
    >
      <aside className="flex max-h-80 min-h-0 shrink-0 flex-col border-b lg:max-h-none lg:border-b-0">
        {/* Kept mounted while collapsed so the search / filter survive. Always shown on small screens. */}
        <div className={cn("flex min-h-0 flex-1 flex-col lg:border-r", !prefs.queueOpen && "lg:hidden")}>
          <VideoQueue
            videos={videos}
            prefix={list.prefix}
            activeKey={activeKey}
            activeDirty={dirty}
            truncated={list.truncated}
            refreshing={refreshing}
            onSelect={requestSwitch}
            onRefresh={onRefresh}
            onCollapse={toggleQueue}
            bucket={list.bucket}
            activeEventCount={ready ? events.length : 0}
            onShowDetails={setDetailsVideo}
            onOpenVideo={openVideoInTab}
            onClear={setClearVideos}
            onRemove={setRemoveVideos}
            selection={coachView ? null : selection}
            onSelectionChange={setSelection}
            storageKey={`lemon.queue.${projectId}`}
            presence={presence}
            unsynced={!list.sync && !coachView}
            limited={coachView}
          />
        </div>
        {!prefs.queueOpen && <QueueRail completed={completedCount} total={videos.length} onExpand={toggleQueue} />}
      </aside>

      <section className="flex shrink-0 flex-col lg:min-h-0 lg:overflow-hidden">
        <div className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="truncate text-sm font-medium" title={activeVideo?.filename ?? activeKey ?? ""}>
                {activeVideo?.filename ?? activeKey}
              </span>
              {status === "completed" && (
                <Badge variant="outline" className="border-emerald-500/40 text-emerald-600 dark:text-emerald-400">
                  Completed
                </Badge>
              )}
              {forCoach && (
                <>
                  <Badge
                    variant="outline"
                    className="shrink-0 border-violet-500/40 text-violet-700 dark:text-violet-300"
                  >
                    <Flag /> For coach review
                  </Badge>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        size="xs"
                        variant="outline"
                        className="shrink-0"
                        onClick={() => void finishReviewRef.current()}
                      >
                        <CheckCheck /> Done reviewing
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent className="max-w-64">
                      Sets “{coachField.label}” to {formatValue(clearedValue(coachField)) || "no answer"}, saves your
                      changes and opens the next flagged video. It stays in the queue.
                    </TooltipContent>
                  </Tooltip>
                </>
              )}
              {othersHere.length > 0 && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Badge variant="outline" className="shrink-0 border-sky-500/40 text-sky-700 dark:text-sky-300">
                      <Users /> {joinNames(othersHere.map((p) => p.name))} {othersHere.length === 1 ? "is" : "are"} also
                      here
                    </Badge>
                  </TooltipTrigger>
                  <TooltipContent className="max-w-64">
                    Saves are checked against each other: if you both change this video, whoever saves second chooses
                    which version to keep. Nothing is overwritten silently.
                  </TooltipContent>
                </Tooltip>
              )}
            </div>
          </div>
          {!coachView && (
            <span
              className={cn(
                "hidden max-w-[40%] min-w-0 truncate font-mono text-[11px] text-muted-foreground xl:block",
                // Room for the filename next to the review badge and button.
                forCoach && "xl:hidden 2xl:block",
              )}
              title={`s3://${list.bucket}/${activeKey}`}
            >
              s3://{list.bucket}/{activeKey}
            </span>
          )}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon" onClick={() => goRelative(-1)} aria-label="Previous video">
                <ChevronUp />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Previous video (Alt+↑)</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon" onClick={() => goRelative(1)} aria-label="Next video">
                <ChevronDown />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Next video (Alt+↓)</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setShowShortcuts(true)}
                aria-label="Keyboard shortcuts"
              >
                <Keyboard />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Keyboard shortcuts (?)</TooltipContent>
          </Tooltip>
        </div>

        <div className="shrink-0">
          <VideoPlayer
            ref={playerRef}
            mediaKey={activeKey ?? ""}
            src={urlQ.data && urlQ.data.key === activeKey ? urlQ.data.url : null}
            fps={fps}
            skipSeconds={skipSeconds}
            timeStore={timeStore}
            events={ready ? events : []}
            eventTypes={schema.event_types}
            selectedEventId={editingId}
            onMarkerClick={startEdit}
            onMediaError={onMediaError}
            onPlay={() => setBoxMode(false)}
            overlay={playerOverlay}
            boxMode={boxMode}
            onToggleBoxMode={addBox}
            boxLabel={boxButtonLabel}
            frameLayer={
              ready && (
                <BoxLayer
                  timeStore={timeStore}
                  fps={fps}
                  drawing={boxMode}
                  draft={draftBox}
                  onDraw={drawBox}
                  events={events}
                  editingId={editingId}
                  onSelect={startEdit}
                  onBackground={clickBackground}
                  onAddBox={addBoxOnFrame}
                />
              )
            }
          />
        </div>

        <div className="flex h-9 shrink-0 items-center justify-between border-b px-4 text-xs">
          <span className="font-medium">
            Timeline{" "}
            <span className="ml-1 text-muted-foreground tabular-nums">{ready ? events.length : "–"} events</span>
          </span>
          <EventLegend eventTypes={schema.event_types} />
        </div>
        <div className="min-h-48 flex-1 lg:min-h-0 lg:overflow-y-auto">
          {annQ.error ? (
            <ErrorState error={annQ.error} onRetry={() => annQ.refetch()} compact />
          ) : !ready ? (
            <div className="space-y-2 p-4">
              <Skeleton className="h-8" />
              <Skeleton className="h-8" />
              <Skeleton className="h-8 w-2/3" />
            </div>
          ) : (
            <>
              <LabelsSummary schema={schema} labels={labels} />
              <EventList
                events={events}
                boxColors={boxColors(events, fps)}
                schema={schema}
                timeStore={timeStore}
                selectedId={editingId}
                flashId={flashId}
                onSeek={seekTo}
                onEdit={startEdit}
                onDelete={deleteEvent}
                editTime={editAt}
                maxTime={() => playerRef.current?.getDuration() ?? 0}
                onEditTime={changeEditTime}
              />
            </>
          )}
        </div>
      </section>

      <aside className="shrink-0 border-t lg:min-h-0 lg:border-t-0">
        <div className={cn("h-full lg:border-l", !prefs.panelOpen && "lg:hidden")}>
          <TaggingPanel
            schema={schema}
            fps={fps}
            timeStore={timeStore}
            draft={draft}
            onDraftChange={setDraft}
            box={draftBox}
            boxColor={draftBox ? draftBoxColor(events, draftBox.time, editingId, fps) : undefined}
            boxMode={boxMode}
            onToggleBoxMode={toggleBoxMode}
            onAddBox={addBox}
            onRemoveBox={() => {
              remember("box");
              setDraftBox(null);
              setBoxMode(false);
            }}
            onGoToBox={(time) => {
              playerRef.current?.pause();
              playerRef.current?.seek(time);
            }}
            labels={labels}
            onLabelsChange={changeLabels}
            showRequiredLabelErrors={showRequiredLabels}
            editing={editing}
            prefs={prefs}
            onPrefsChange={(p) => prefsStore.write({ ...prefs, ...p })}
            disabled={!ready}
            onCapture={capture}
            onUpdate={() => updateEvent(true)}
            editTime={editAt}
            onCancelEdit={exitEdit}
            onDelete={() => editing && deleteEvent(editing.event)}
            dirty={dirty}
            saving={saveMut.isPending}
            status={status}
            savedAt={annQ.data?.updated_at ?? null}
            eventCount={ready ? events.length : 0}
            onSave={saveOnly}
            onSaveNext={saveAndNext}
            onCollapse={togglePanel}
            showRequiredErrors={showRequired}
          />
        </div>
        {!prefs.panelOpen && (
          <TagRail
            onExpand={togglePanel}
            onCapture={editingId ? () => updateEvent(true) : capture}
            onSave={saveOnly}
            onSaveNext={saveAndNext}
            canCapture={ready}
            dirty={dirty}
            saving={saveMut.isPending}
          />
        )}
      </aside>

      <ShortcutsDialog open={showShortcuts} onOpenChange={setShowShortcuts} />

      <VideoDetailsDialog
        projectId={projectId}
        video={detailsVideo}
        onOpenChange={(open) => !open && setDetailsVideo(null)}
        onOpenVideo={openVideoInTab}
      />

      <ClearAnnotationsDialog
        videos={clearVideos}
        eventCount={eventsIn(clearVideos)}
        onOpenChange={(open) => !open && setClearVideos(null)}
        onConfirm={clearAnnotations}
      />

      <RemoveVideoDialog
        videos={removeVideos}
        eventCount={eventsIn(removeVideos)}
        onOpenChange={(open) => !open && setRemoveVideos(null)}
        onConfirm={deleteVideos}
      />
    </div>
  );
}

function EventLegend({ eventTypes }: { eventTypes: string[] }) {
  if (eventTypes.length === 0) return null;
  return (
    <div className="hidden min-w-0 items-center gap-3 overflow-hidden text-muted-foreground sm:flex">
      {eventTypes.map((t) => (
        <span key={t} className="flex shrink-0 items-center gap-1.5">
          <span className="size-2 rounded-full" style={{ backgroundColor: eventColor(t, eventTypes) }} />
          {t}
        </span>
      ))}
    </div>
  );
}

export function WorkspaceSkeleton() {
  return (
    <div className="grid h-full grid-cols-1 lg:grid-cols-[20rem_minmax(0,1fr)_21rem]">
      <div className="hidden space-y-2 border-r p-3 lg:block">
        <Skeleton className="h-20" />
        {Array.from({ length: 8 }).map((_, i) => (
          <Skeleton key={i} className="h-9" />
        ))}
      </div>
      <div className="space-y-3 p-3">
        <Skeleton className="aspect-video w-full" />
        <Skeleton className="h-8" />
        <Skeleton className="h-8" />
      </div>
      <div className="hidden space-y-3 border-l p-4 lg:block">
        <Skeleton className="h-9" />
        <Skeleton className="h-32" />
        <Skeleton className="h-11" />
      </div>
    </div>
  );
}

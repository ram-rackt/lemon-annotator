"use client";

import { ListVideo, Pencil, SquareDashed, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { eventColor } from "@/lib/colors";
import { formatTime, parseTime } from "@/lib/format";
import { formatValue, isEmptyValue, videoFields } from "@/lib/schema";
import { type TimeStore, useTimeSelector } from "@/lib/time-store";
import type { AnnotationEvent, LabelSchema, LabelValue } from "@/lib/types";
import { cn } from "@/lib/utils";

interface Props {
  events: AnnotationEvent[];
  /** Colour of each event's box, matching the box on the video. */
  boxColors: Map<string, string>;
  schema: LabelSchema;
  timeStore: TimeStore;
  selectedId: string | null;
  flashId: string | null;
  onSeek: (ev: AnnotationEvent) => void;
  onEdit: (ev: AnnotationEvent) => void;
  onDelete: (ev: AnnotationEvent) => void;
  /** Time of the event being edited (it may differ from its saved timestamp until the edit is applied). */
  editTime: number | null;
  /** Video length, the latest time that can be typed (0: unknown, no limit). */
  maxTime: () => number;
  onEditTime: (t: number) => void;
}

/** Chronological log of events for the active video. Assumes `events` is sorted by time. */
export function EventList({
  events,
  boxColors,
  schema,
  timeStore,
  selectedId,
  flashId,
  onSeek,
  onEdit,
  onDelete,
  editTime,
  maxTime,
  onEditTime,
}: Props) {
  const labels = Object.fromEntries(schema.fields.map((f) => [f.key, f.label]));
  const flashRef = useRef<HTMLDivElement>(null);

  // Index of the last event at or before the playhead.
  const selector = useCallback(
    (t: number) => {
      let lo = 0,
        hi = events.length - 1,
        ans = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (events[mid].timestamp <= t + 0.001) {
          ans = mid;
          lo = mid + 1;
        } else hi = mid - 1;
      }
      return ans;
    },
    [events],
  );
  const currentIndex = useTimeSelector(timeStore, selector);

  useEffect(() => {
    flashRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [flashId]);

  if (events.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 p-10 text-center text-sm text-muted-foreground">
        <ListVideo className="size-5" />
        <p>No events yet.</p>
        <p className="text-xs">
          Play the video and press <kbd className="rounded bg-muted px-1 font-sans">Enter</kbd> to capture a timestamp.
        </p>
      </div>
    );
  }

  return (
    <div className="divide-y">
      {events.map((ev, i) => {
        const trueBoxes = Object.entries(ev.checkboxes).filter(([, v]) => v);
        const attrs = Object.entries(ev.attributes).filter(([, v]) => !isEmptyValue(v));
        // Nothing but the time (and maybe a note): the note stands on its own.
        const bare =
          trueBoxes.length + attrs.length === 0 && !ev.event_name && !ev.box && schema.event_types.length === 0;
        const selected = ev.id === selectedId;
        return (
          <div
            key={ev.id}
            ref={ev.id === flashId ? flashRef : undefined}
            className={cn(
              "group flex items-center gap-3 px-4 py-2 text-sm transition-colors",
              selected ? "bg-blue-500/10" : i === currentIndex ? "bg-muted/60" : "hover:bg-muted/40",
              ev.id === flashId && "animate-in fade-in-0 slide-in-from-top-1 duration-300",
            )}
          >
            <span className="w-6 shrink-0 text-right font-mono text-[11px] text-muted-foreground tabular-nums">
              {i + 1}
            </span>
            {selected && editTime != null ? (
              <TimeInput value={editTime} max={maxTime} onChange={onEditTime} />
            ) : (
              <button
                type="button"
                onClick={() => onSeek(ev)}
                className="shrink-0 rounded px-1.5 py-0.5 font-mono text-xs tabular-nums hover:bg-muted"
                title={`Jump to ${formatTime(ev.timestamp)}${ev.frame != null ? ` (frame ${ev.frame})` : ""}`}
              >
                {formatTime(ev.timestamp)}
              </button>
            )}
            <span
              className="size-2 shrink-0 rounded-full"
              style={{ backgroundColor: eventColor(ev.event_name, schema.event_types) }}
            />
            <button
              type="button"
              onClick={() => onEdit(ev)}
              className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-left"
            >
              {(ev.event_name || schema.event_types.length > 0) && (
                <span className={cn("font-medium", !ev.event_name && "text-muted-foreground italic")}>
                  {ev.event_name ?? "Unlabeled"}
                </span>
              )}
              {trueBoxes.map(([k]) => (
                <Badge key={k} variant="secondary" className="h-5 rounded font-normal">
                  {labels[k] ?? k}
                </Badge>
              ))}
              {attrs.map(([k, v]) => (
                <Badge key={k} variant="outline" className="h-auto min-h-5 rounded font-normal whitespace-normal">
                  <span className="text-muted-foreground">{labels[k] ?? k}:</span> {formatValue(v)}
                </Badge>
              ))}
              {ev.box && (
                <Badge
                  variant="outline"
                  className="h-5 gap-1 rounded font-normal"
                  style={{ borderColor: boxColors.get(ev.id) }}
                >
                  <SquareDashed className="size-3" style={{ color: boxColors.get(ev.id) }} /> Box
                </Badge>
              )}
              {ev.note ? (
                bare ? (
                  <span className="truncate">{ev.note}</span>
                ) : (
                  <span className="truncate text-xs text-muted-foreground">— {ev.note}</span>
                )
              ) : (
                bare && <span className="text-muted-foreground italic">No values</span>
              )}
            </button>
            <div className="flex shrink-0 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
              <Button variant="ghost" size="icon-xs" onClick={() => onEdit(ev)} aria-label="Edit event">
                <Pencil />
              </Button>
              <Button variant="ghost" size="icon-xs" onClick={() => onDelete(ev)} aria-label="Delete event">
                <Trash2 />
              </Button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * The edited event's time, typed in. Applied on Enter or when leaving the box; a value that isn't a time
 * (or lies outside the video) is refused and the box goes back to the current time.
 */
function TimeInput({
  value,
  max: getMax,
  onChange,
}: {
  value: number;
  max: () => number;
  onChange: (t: number) => void;
}) {
  const [text, setText] = useState(() => formatTime(value));
  // Follow the time when it changes from elsewhere (derived-state pattern, no effect needed).
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    setText(formatTime(value));
  }
  const [invalid, setInvalid] = useState(false);
  // Escape leaves the box without applying what was typed.
  const discard = useRef(false);

  const commit = () => {
    if (discard.current) {
      discard.current = false;
      return;
    }
    const t = parseTime(text);
    const max = getMax();
    if (t === null || (max > 0 && t > max + 0.001)) {
      toast.error(t === null ? "That isn't a time" : "That's past the end of the video", {
        description: `Type it like ${formatTime(value)} (minutes:seconds.milliseconds)${max > 0 ? `, up to ${formatTime(max)}` : ""}.`,
      });
      setText(formatTime(value));
      setInvalid(false);
      return;
    }
    setInvalid(false);
    setText(formatTime(t));
    if (Math.abs(t - value) >= 0.0005) onChange(t);
  };

  return (
    <input
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        setInvalid(parseTime(e.target.value) === null);
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          // Revert only; a second Escape (outside the box) cancels the whole edit as usual.
          e.preventDefault();
          discard.current = true;
          setText(formatTime(value));
          setInvalid(false);
          e.currentTarget.blur();
          return;
        }
        if (e.key !== "Enter" || e.ctrlKey || e.metaKey) return;
        e.preventDefault();
        e.currentTarget.blur(); // applies it (onBlur), and hands Enter back to the shortcuts
      }}
      onFocus={(e) => e.currentTarget.select()}
      data-own-escape=""
      spellCheck={false}
      inputMode="decimal"
      aria-label="Event time"
      title="Type a new time (minutes:seconds.milliseconds), then press Enter"
      className={cn(
        "w-[5.75rem] shrink-0 rounded border bg-background px-1.5 py-0.5 font-mono text-xs tabular-nums outline-none",
        "border-blue-500/50 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/30",
        invalid && "border-destructive focus:border-destructive focus:ring-destructive/30",
      )}
    />
  );
}

/** Read-only overview of the whole-video labels saved (or being edited) for this video. */
export function LabelsSummary({ schema, labels }: { schema: LabelSchema; labels: Record<string, LabelValue> }) {
  const fields = videoFields(schema);
  if (fields.length === 0) return null;
  const answered = fields.filter((f) => !isEmptyValue(labels[f.key]));
  return (
    <div className="border-b px-4 py-3">
      {answered.length === 0 ? (
        <p className="py-2 text-sm text-muted-foreground">
          No video labels yet. Pick them in the panel on the right, then Save.
        </p>
      ) : (
        <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-6 gap-y-2 text-sm">
          {fields.map((f) => (
            <div key={f.key} className="contents">
              <dt className="truncate text-muted-foreground">{f.label}</dt>
              <dd className="min-w-0">
                {isEmptyValue(labels[f.key]) ? (
                  <span className="text-muted-foreground/60">—</span>
                ) : (
                  <span className="flex flex-wrap gap-1">
                    {(Array.isArray(labels[f.key]) ? (labels[f.key] as string[]) : [formatValue(labels[f.key])]).map(
                      (v) => (
                        <Badge
                          key={v}
                          variant="secondary"
                          className="h-auto min-h-5 rounded font-normal whitespace-normal"
                        >
                          {v}
                        </Badge>
                      ),
                    )}
                  </span>
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

import { ChevronsRightIcon } from "lucide-react";
import { type KeyboardEvent, type PointerEvent, useRef, useState } from "react";

import { cn } from "~/lib/utils";

const KEYBOARD_STEP = 0.1;
/** How far along a released thumb still counts as having reached the end. */
const CONFIRM_AT = 0.95;

/** A destructive action behind a drag to the end of a track, so that no single click runs it. */
export function SlideToConfirm(props: {
  readonly label: string;
  readonly disabled: boolean;
  readonly onConfirm: () => void;
}) {
  const [progress, setProgress] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const drag = useRef<{ readonly startX: number; readonly travel: number } | null>(null);

  const settle = (reached: number) => {
    const confirmed = reached >= CONFIRM_AT;
    setProgress(confirmed ? 1 : 0);
    if (confirmed) props.onConfirm();
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const track = event.currentTarget.parentElement;
    if (props.disabled || event.button !== 0 || track === null) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      startX: event.clientX,
      travel:
        track.clientWidth - event.currentTarget.offsetWidth - 2 * event.currentTarget.offsetLeft,
    };
    setIsDragging(true);
  };
  const progressAt = (event: PointerEvent<HTMLDivElement>) =>
    drag.current === null
      ? 0
      : Math.min(1, Math.max(0, (event.clientX - drag.current.startX) / drag.current.travel));
  const onPointerEnd = (event: PointerEvent<HTMLDivElement>, reached: number) => {
    if (drag.current === null) return;
    drag.current = null;
    setIsDragging(false);
    event.currentTarget.releasePointerCapture(event.pointerId);
    settle(reached);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (props.disabled || step === 0) return;
    event.preventDefault();
    const next = Math.min(1, Math.max(0, progress + step * KEYBOARD_STEP));
    if (next >= CONFIRM_AT) settle(1);
    else setProgress(next);
  };

  return (
    <div
      className={cn(
        "relative h-12 w-full select-none overflow-hidden rounded-full bg-destructive/12 text-destructive-foreground",
        props.disabled && "opacity-60",
      )}
    >
      <span
        className="pointer-events-none absolute inset-0 flex items-center justify-center ps-12 font-medium text-sm"
        style={{ opacity: 1 - progress }}
      >
        {props.label}
      </span>
      {/* Its width is the track less both insets, so moving it by a share of itself ends at the edge. */}
      <div
        className={cn(
          "pointer-events-none absolute inset-y-1 start-1 end-1",
          !isDragging && "transition-transform duration-200 motion-reduce:transition-none",
        )}
        style={{ transform: `translateX(calc(${progress} * (100% - 2.5rem)))` }}
      >
        <div
          role="slider"
          tabIndex={props.disabled ? -1 : 0}
          aria-label={props.label}
          aria-disabled={props.disabled}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
          className="pointer-events-auto flex size-10 cursor-grab touch-none items-center justify-center rounded-full bg-destructive text-white shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-inset active:cursor-grabbing"
          onPointerDown={onPointerDown}
          onPointerMove={(event) => {
            if (drag.current !== null) setProgress(progressAt(event));
          }}
          onPointerUp={(event) => onPointerEnd(event, progressAt(event))}
          onPointerCancel={(event) => onPointerEnd(event, 0)}
          onKeyDown={onKeyDown}
        >
          <ChevronsRightIcon className="size-5" />
        </div>
      </div>
    </div>
  );
}

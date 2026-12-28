import { useGT } from "gt-react-native";
import { useEffectEvent, useRef, useState, type ReactElement } from "react";
import { View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, type SharedValue } from "react-native-reanimated";

import { cn } from "../../lib/cn";

/** How far from the border, on either side, a drag may start. */
const GRAB_DISTANCE = 14;
const DRAG_THRESHOLD = 8;
const ACCESSIBILITY_RESIZE_STEP = 24;

function sidebarResizeGesture(input: {
  readonly enabled: boolean;
  readonly border: number;
  readonly onStart: () => void;
  readonly onUpdate: (translation: number) => void;
  readonly onEnd: (translation: number, cancelled: boolean) => void;
}) {
  return Gesture.Pan()
    .enabled(input.enabled)
    .maxPointers(1)
    .hitSlop({ left: GRAB_DISTANCE - input.border, width: 2 * GRAB_DISTANCE })
    .activeOffsetX([-DRAG_THRESHOLD, DRAG_THRESHOLD])
    .failOffsetY([-DRAG_THRESHOLD, DRAG_THRESHOLD])
    .shouldCancelWhenOutside(false)
    .runOnJS(true)
    .onStart(() => input.onStart())
    .onUpdate((event) => input.onUpdate(event.translationX))
    .onEnd((event, success) => input.onEnd(event.translationX, !success));
}

/**
 * Resizes the sidebar with a sideways drag that starts near its border. The gesture sits on the
 * columns rather than on a strip over the border, so taps, scrolls and row swipes there still
 * reach the list and the page.
 */
export function WorkspaceSidebarResizeArea(props: {
  readonly enabled: boolean;
  /** The border at rest, not the one under the finger. */
  readonly border: number;
  readonly width: number;
  readonly onResize: (width: number) => void;
  /** `null` when the drag was cancelled, for example by folding the phone. */
  readonly onResizeEnd: (width: number | null) => void;
  /** The view holding the columns. */
  readonly children: ReactElement;
}) {
  const { enabled, border } = props;
  const startWidth = useRef(0);
  const handleStart = useEffectEvent(() => {
    startWidth.current = props.width;
  });
  const handleUpdate = useEffectEvent((translation: number) =>
    props.onResize(startWidth.current + translation),
  );
  const handleEnd = useEffectEvent((translation: number, cancelled: boolean) =>
    props.onResizeEnd(cancelled ? null : startWidth.current + translation),
  );
  const createArea = () => ({
    enabled,
    border,
    gesture: sidebarResizeGesture({
      enabled,
      border,
      onStart: () => handleStart(),
      onUpdate: (translation) => handleUpdate(translation),
      onEnd: (translation, cancelled) => handleEnd(translation, cancelled),
    }),
  });
  // Rebuilt only when the area moves: a gesture replaced in the middle of a drag could lose it.
  const [area, setArea] = useState(createArea);
  if (area.enabled !== enabled || area.border !== border) setArea(createArea());
  return <GestureDetector gesture={area.gesture}>{props.children}</GestureDetector>;
}

/** The grip drawn on the border between the sidebar and the page. */
export function WorkspaceSidebarGrip(props: {
  readonly railWidth: SharedValue<number>;
  readonly sidebarWidth: SharedValue<number>;
  readonly floating: boolean;
  readonly dragging: boolean;
  readonly width: number;
  readonly onResize: (width: number) => void;
}) {
  const gt = useGT();
  const { railWidth, sidebarWidth, dragging } = props;
  const position = useAnimatedStyle(() => ({ left: railWidth.value + sidebarWidth.value - 4 }));
  return (
    <Animated.View
      className="absolute inset-y-0 w-2 items-center justify-center"
      pointerEvents="none"
      style={[props.floating ? { zIndex: 3, elevation: 8 } : null, position]}
    >
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={gt`Resize Sidebar`}
        accessibilityValue={{ text: gt`${{ width: Math.round(props.width) }} points wide` }}
        accessibilityActions={[
          { name: "increment", label: gt`Make pane wider` },
          { name: "decrement", label: gt`Make pane narrower` },
        ]}
        onAccessibilityAction={({ nativeEvent }) => {
          const step = nativeEvent.actionName === "increment" ? 1 : -1;
          props.onResize(props.width + step * ACCESSIBILITY_RESIZE_STEP);
        }}
        className={cn(
          "h-12 rounded-full",
          dragging ? "w-1.5 bg-primary" : "w-1 bg-header-foreground/40",
        )}
      />
    </Animated.View>
  );
}

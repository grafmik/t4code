import { useEffectEvent, useState } from "react";
import { View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Reanimated, {
  ReduceMotion,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";

const THUMB_SIZE = 48;
const INSET = 4;
/** How far along a released thumb still counts as having reached the end. */
const CONFIRM_AT = 0.95;

/** A destructive action behind a drag to the end of a track, as an iPhone used to unlock. */
export function SlideToConfirm(props: {
  readonly label: string;
  readonly disabled: boolean;
  readonly onConfirm: () => void;
}) {
  const offset = useSharedValue(0);
  const travel = useSharedValue(0);
  const onConfirm = useEffectEvent(() => props.onConfirm());
  const [gesture] = useState(() =>
    Gesture.Pan()
      .activeOffsetX([-4, 4])
      .failOffsetY([-24, 24])
      .shouldCancelWhenOutside(false)
      .onUpdate((event) => {
        offset.set(Math.min(travel.get(), Math.max(0, event.translationX)));
      })
      .onFinalize((_event, succeeded) => {
        const reached = succeeded && travel.get() > 0 && offset.get() >= travel.get() * CONFIRM_AT;
        offset.set(
          withTiming(reached ? travel.get() : 0, {
            duration: 180,
            reduceMotion: ReduceMotion.System,
          }),
        );
        if (reached) runOnJS(onConfirm)();
      }),
  );
  const thumbStyle = useAnimatedStyle(() => ({ transform: [{ translateX: offset.get() }] }));
  const labelStyle = useAnimatedStyle(() => ({
    opacity: travel.get() > 0 ? 1 - offset.get() / travel.get() : 1,
  }));

  return (
    <View
      accessible
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: props.disabled }}
      accessibilityActions={[{ name: "activate" }]}
      onAccessibilityAction={() => {
        if (!props.disabled) props.onConfirm();
      }}
      className={cn("justify-center rounded-full bg-danger", props.disabled && "opacity-60")}
      pointerEvents={props.disabled ? "none" : "auto"}
      style={{ height: THUMB_SIZE + 2 * INSET, paddingHorizontal: INSET }}
      onLayout={({ nativeEvent }) => travel.set(nativeEvent.layout.width - THUMB_SIZE - 2 * INSET)}
    >
      <Reanimated.View
        pointerEvents="none"
        style={[
          { position: "absolute", left: THUMB_SIZE + INSET, right: INSET, alignItems: "center" },
          labelStyle,
        ]}
      >
        <Text className="font-t3-medium text-danger-foreground" numberOfLines={1}>
          {props.label}
        </Text>
      </Reanimated.View>
      <GestureDetector gesture={gesture}>
        <Reanimated.View
          collapsable={false}
          style={[{ width: THUMB_SIZE, height: THUMB_SIZE }, thumbStyle]}
        >
          <View className="flex-1 items-center justify-center rounded-full bg-danger-foreground">
            <SymbolView name="chevron.right" size={20} tintColorClassName="accent-danger" />
          </View>
        </Reanimated.View>
      </GestureDetector>
    </View>
  );
}

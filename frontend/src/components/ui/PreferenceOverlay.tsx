import {
  DialogSurface as Surface,
  makeStyles,
  mergeClasses,
} from "@fluentui/react-components";
import { FormOverlay as Form } from "@siiway/ui-react";
import type { ComponentProps } from "react";
import { useOverlayMode } from "../../lib/prefs";

const useStyles = makeStyles({
  drawer: {
    "& > .fui-DialogBody": {
      width: "100%",
      minWidth: 0,
      height: "100%",
      minHeight: 0,
    },
    "& .fui-DialogContent": {
      minWidth: 0,
      minHeight: 0,
      maxHeight: "none !important",
      overflowY: "auto",
    },
  },
});

export function PreferenceSurface({
  style,
  ...props
}: ComponentProps<typeof Surface>) {
  const mode = useOverlayMode();
  const styles = useStyles();
  if (mode !== "drawer") return <Surface {...props} style={style} />;
  return (
    <Surface
      {...props}
      className={mergeClasses(props.className, styles.drawer)}
      style={{
        ...style,
        margin: "0 0 0 auto",
        height: "100dvh",
        maxHeight: "100dvh",
        maxWidth: style?.maxWidth ?? 640,
        width: "100%",
        borderRadius: 0,
      }}
    />
  );
}

export function FormOverlay(props: ComponentProps<typeof Form>) {
  const mode = useOverlayMode();
  return <Form mode={mode} {...props} />;
}

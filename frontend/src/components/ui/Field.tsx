import {
  Field as FluentField,
  type FieldProps as FluentFieldProps,
} from "@fluentui/react-components";
import type { ReactNode } from "react";
import { MarkdownContent } from "./markdown";

export type FieldProps = Omit<FluentFieldProps, "hint"> & {
  hint?: ReactNode;
};

/**
 * Fluent's Field, with its hint rendered as Markdown when it is a string (the
 * helpful text under a label may use `code`, **bold**, lists, …). Non-string
 * hints (elements) pass through unchanged.
 */
export function Field({ hint, ...props }: FieldProps) {
  if (typeof hint !== "string") {
    return <FluentField hint={hint as FluentFieldProps["hint"]} {...props} />;
  }
  return (
    <FluentField
      {...props}
      hint={hint ? <MarkdownContent className="vs-field-hint" allowImages>{hint}</MarkdownContent> : undefined}
    />
  );
}

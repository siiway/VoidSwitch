// The shared Void-Token create/edit fields. Both the personal page (MyToken)
// and the admin Tokens page render this so the name field and the model
// allow-list editor stay identical on both. It is fully controlled: the caller
// owns the draft and the overlay, this component only renders the fields and
// edits the model set.
//
// The model picker is the library's `SearchSelect` (searchable multi-select with
// removable chips); an independent glob box sits below it for patterns that a
// checkbox list cannot express, with a live preview of what the pattern covers.

import { Badge, Button, Input, Text, tokens } from "@fluentui/react-components";
import { DismissRegular } from "@fluentui/react-icons";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { api } from "../api/client";
import type { ModelEntry } from "../api/types";
import type { Translations } from "../i18n/locales/en";
import { globMatch } from "../lib/glob";
import {
  Field,
SearchSelect, useAsync,
} from "./ui";

type TK = keyof Translations;

/** The allow-list editor: a searchable multi-select plus an explicit glob box. */
function AllowedModelsEditor({
  value,
  onChange,
  disabled,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const models = useAsync<ModelEntry[]>(() => api.get("/api/models"), []);
  const [glob, setGlob] = useState("");

  const known = useMemo(
    () =>
      (models.data ?? [])
        .filter((m) => m.enabled)
        .map((m) => ({
          value: m.model_id,
          label: m.display_name || m.model_id,
          keywords: [m.model_id],
          display: m.model_id,
          group: m.category_name || t("models.filterUncategorized" as TK),
        })),
    [models.data, t],
  );
  const knownSet = useMemo(() => new Set(known.map((m) => m.value)), [known]);

  const options = useMemo(() => {
    const pick = known.map((m) => ({
      value: m.value,
      label: m.label,
      keywords: m.keywords,
      display: m.display,
      group: m.group,
    }));
    // Selections the current catalog does not list (a removed model, or a glob)
    // stay visible so the user can still see and remove them.
    for (const v of value) {
      if (!knownSet.has(v)) pick.push({ value: v, label: v, keywords: [], display: v, group: t("models.filterUncategorized" as TK) });
    }
    return pick;
  }, [known, knownSet, value, t]);

  const addGlob = () => {
    const rule = glob.trim();
    if (!rule || value.includes(rule)) return;
    onChange([...value, rule]);
    setGlob("");
  };

  // Preview which catalog models the typed glob matches right now; the wording
  // makes clear this is a snapshot, not a promise about future models.
  const globPreview = useMemo(() => {
    const rule = glob.trim();
    return rule ? known.filter((m) => globMatch(rule, m.value)) : null;
  }, [glob, known]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0, width: "100%" }}>
      <Field
        label={t("tokens.allowedModelsHint" as TK)}
        hint={t("tokens.selectedCount" as TK).replace("{count}", String(value.length))}
      >
        <SearchSelect
          label={t("tokens.searchModels" as TK)}
          options={options}
          value={value.filter((v) => knownSet.has(v))}
          onChange={(next) => {
            // Keep any glob (a value the catalog does not list) in the set — it
            // is removed from its own chip row below, not from the picker.
            const globs = value.filter((v) => !knownSet.has(v));
            onChange([...next, ...globs]);
          }}
          multiple
          loading={models.loading}
          error={models.error ?? undefined}
          empty={t("tokens.noModelsToPick" as TK)}
          noMatch={t("tokens.noModelsToPickHint" as TK)}
          disabled={disabled}
          renderOption={(option) => (
            <div style={{ display: "flex", flexDirection: "column", minWidth: 0, overflowWrap: "anywhere" }}>
              <span>{option.label}</span>
              <span style={{ color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase100 }}>
                {option.value}
              </span>
            </div>
          )}
        />
      </Field>

      {value.some((v) => !knownSet.has(v)) ? (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center" }}>
          <Text size={100} style={{ color: tokens.colorNeutralForeground3 }}>
            {t("tokens.globsSelectedLabel" as TK)}
          </Text>
          {value
            .filter((v) => !knownSet.has(v))
            .map((rule) => (
              <Badge key={rule} appearance="outline" size="small">
                <span style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
                  {rule}
                  <Button
                    size="small"
                    appearance="transparent"
                    icon={<DismissRegular />}
                    disabled={disabled}
                    aria-label={`${t("common.delete" as TK)}: ${rule}`}
                    onClick={() => onChange(value.filter((v) => v !== rule))}
                    style={{ minWidth: 0, height: 16, padding: 0 }}
                  />
                </span>
              </Badge>
            ))}
        </div>
      ) : null}

      <Field label={t("tokens.globLabel" as TK)} hint={t("tokens.globHint" as TK)}>
        <div style={{ display: "flex", gap: 8 }}>
          <Input
            value={glob}
            disabled={disabled}
            placeholder={t("tokens.globPlaceholder" as TK)}
            onChange={(_, d) => setGlob(d.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addGlob();
              }
            }}
            style={{ flex: 1, minWidth: 0 }}
          />
          <Button
            type="button"
            disabled={disabled || !glob.trim() || value.includes(glob.trim())}
            onClick={addGlob}
          >
            {t("tokens.addGlob" as TK)}
          </Button>
        </div>
      </Field>
      {globPreview ? (
        <Text size={100} style={{ color: tokens.colorNeutralForeground3 }}>
          {globPreview.length === 0
            ? t("tokens.globPreviewNone" as TK)
            : t("tokens.globPreview")
                .replace("{count}", String(globPreview.length))
                .replace("{ids}", globPreview.slice(0, 4).map((m) => m.value).join(", "))}
        </Text>
      ) : null}
      <Text size={100} style={{ color: tokens.colorNeutralForeground3 }}>
        {t("tokens.emptyMeansAll" as TK)}
      </Text>
    </div>
  );
}

export interface TokenDraft {
  name: string;
  allowedModels: string[];
}

/**
 * The token editor body, rendered inside a `FormOverlay`. `name`/`allowedModels`
 * are the caller's draft; edits report through `onChange`. When `userIdField` is
 * set, an extra user-id input is shown for the admin create flow.
 */
export function TokenForm({
  name,
  allowedModels,
  onChange,
  userIdField,
  userId,
  onUserIdChange,
}: {
  name: string;
  allowedModels: string[];
  onChange: (next: TokenDraft) => void;
  userIdField?: boolean;
  userId?: string;
  onUserIdChange?: (next: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <Field label={t("tokens.mintName" as TK)}>
        <Input
          value={name}
          placeholder={t("tokens.mintNamePlaceholder" as TK)}
          onChange={(_, d) => onChange({ name: d.value, allowedModels })}
        />
      </Field>
      {userIdField ? (
        <Field label={t("tokens.userIdHint" as TK)}>
          <Input value={userId ?? ""} onChange={(_, d) => onUserIdChange?.(d.value)} />
        </Field>
      ) : null}
      <AllowedModelsEditor
        value={allowedModels}
        onChange={(next) => onChange({ name, allowedModels: next })}
      />
    </div>
  );
}

/**
 * Whether saving this edit would lift a restriction: switching from a non-empty
 * allow-list to empty (or to a lone "*") grants every model the owner can reach.
 * The caller confirms only in that case, on save — never as a keystroke takes
 * effect — so a mistyped clear can still be undone before it is committed.
 */
export function liftsRestriction(before: string[], after: string[]): boolean {
  const wasRestricted = before.length > 0;
  const trimmed = after.map((s) => s.trim()).filter(Boolean);
  const nowUnrestricted =
    trimmed.length === 0 || (trimmed.length === 1 && trimmed[0] === "*");
  return wasRestricted && nowUnrestricted;
}

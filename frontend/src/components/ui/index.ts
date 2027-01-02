// VoidSwitch's shared UI, in one import: the SiiWay components pages use,
// and the pieces that are VoidSwitch's own — the page header with its
// refresh button, the dense data table, the toasts and the confirm dialog,
// the hooks for loading data, and click-to-copy.
//
//   import { PageHeader, DataTable, useAsync, useNotify } from "../components/ui";
//   import { Button, Tooltip } from "@fluentui/react-components";
//
// Fluent's own components come from Fluent, as before.

export {
  // Page structure
  StatusPage,
  EmptyState,
  FormPage,
  DetailHeader,
  BackButton,
  LoadingPage,
  // Lists
  FilterBuilder,
  matchesWildcard,
  nextSort,
  isRowAction,
  type LayoutColumn,
  type ColumnLayout,
  type ListSort,
  type FilterCondition,
  type FilterField,
  type FilterOperator,
  DataList,
  DataListRow,
  DataListName,
  DataListLink,
  DataListSkeleton,
  ListSearch,
  // Settings
  SettingsPage,
  SettingsCard,
  SettingsRow,
  SettingsBody,
  SettingsFooter,
  SaveFooter,
  SettingsSubhead,
  SettingsToast,
  // Inputs
  Segmented,
  Select,
  CheckboxField,
  PasswordInput,
  DurationInput,
  ColorPickerInput,
  ThemeSwitch,
  ThemeMenu,
  // Hooks
  useDebouncedSearch,
  usePageClamp,
  useToastMessage,
  useSearchShortcut,
  type DataListColumn,
} from "@siiway/ui-react";

export { SearchSelect, type SearchChoice, type SearchSelectProps } from "@siiway/ui-react";
export { validFilter } from "./filters";

export { PageHeader } from "./PageHeader";
export { FormOverlay, PreferenceSurface, PreferenceDialog } from "./PreferenceOverlay";
export { RequestDetailDialog, chatLinkFor } from "../RequestDetailDialog";
export {
  OPERATORS_BY_TYPE,
  defaultOperator,
  filterQuery,
  firstValue,
  isoToLocalInput,
  localInputToIso,
  settingValue,
  valuesOf,
  windowSince,
  withCondition,
} from "./filters";
export { DataTable, TableEmptyRow, useCellClasses, useRowClasses } from "./DataTable";
export {
  ColumnOptions,
  ColumnResizeHandle,
  columnTableStyle,
  visibleColumns,
  useColumnReorder,
  MIN_COLUMN_WIDTH,
  actionColumnWidth,
} from "./columns";
export {
  Loading,
  ErrorText,
  StatusBadge,
  Pager,
  InfoCard,
  InfoGrid,
  parseDate,
  formatDate,
  formatDateMs,
  MultiSelectFilter,
  UserHandle,
} from "./blocks";
export {
  ToastProvider,
  ConfirmProvider,
  useNotify,
  useNotifyToast,
  useConfirm,
  type Notify,
  type Confirm,
  type ConfirmOptions,
  type Intent,
} from "./feedback";
export { useAsync, useDebouncedValue, type AsyncState } from "./async";
export { CopyField, CopyableCode, ClickToCopy } from "./copy";
export { MarkdownContent } from "./markdown";
export { RowActionsProvider, useRowActionsMenu, openRowActions, type RowAction } from "./RowActionsMenu";
export { Field } from "./Field";
export { CopyButton, CopyIdText, CopyIdTrigger, useCopy } from "./copy";
export {
  useQueryState,
  useQuerySearch,
  useQueryPatch,
  buildQuery,
  queryString,
  queryNumber,
  queryEnum,
  queryFlag,
  queryStrings,
  type QueryCodec,
  type QuerySearchState,
} from "../../lib/queryState";

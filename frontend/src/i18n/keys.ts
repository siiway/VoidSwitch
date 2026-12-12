// The translation keys as a type: every dot-delimited path into the English
// strings, such as "nav.brand" or "common.save". The English file is the
// source of truth; the Chinese one is typed against it, so a key missing
// there fails the type check.
//
// Modules that aren't components (the navigation's definition) use it to
// name a string without pulling in react-i18next.

import type { Translations } from "./locales/en";

type Paths<T, P extends string = ""> = T extends Record<string, unknown>
  ? {
      [K in keyof T & string]: T[K] extends Record<string, unknown>
        ? Paths<T[K], `${P}${K}.`>
        : `${P}${K}`;
    }[keyof T & string]
  : P;

/** A dot-delimited translation key, e.g. `"nav.brand"`. */
export type TranslationKey = Paths<Translations>;

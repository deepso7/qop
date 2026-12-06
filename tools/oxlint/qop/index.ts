import { eslintCompatPlugin } from "@oxlint/plugins";

import { noIntlInFunctionRule } from "./rules/no-intl-in-function.ts";
import { noRnFalsyAndRule } from "./rules/no-rn-falsy-and.ts";
import { noRnRawTextRule } from "./rules/no-rn-raw-text.ts";
import { noScrollStateUpdateRule } from "./rules/no-scroll-state-update.ts";
import { noUnhandledHapticsRule } from "./rules/no-unhandled-haptics.ts";
import { noUntransactedMigrationRule } from "./rules/no-untransacted-migration.ts";
import { noWithUniwindBuiltinRule } from "./rules/no-with-uniwind-builtin.ts";
import { requireAccessibilityActionNameRule } from "./rules/require-accessibility-action-name.ts";

/** QOP repository rules enforcing React Native, Uniwind, and SQLite invariants mechanically. */
const qopPlugin = eslintCompatPlugin({
  meta: { name: "qop" },
  rules: {
    "no-intl-in-function": noIntlInFunctionRule,
    "no-rn-falsy-and": noRnFalsyAndRule,
    "no-rn-raw-text": noRnRawTextRule,
    "no-scroll-state-update": noScrollStateUpdateRule,
    "no-unhandled-haptics": noUnhandledHapticsRule,
    "no-untransacted-migration": noUntransactedMigrationRule,
    "no-with-uniwind-builtin": noWithUniwindBuiltinRule,
    "require-accessibility-action-name": requireAccessibilityActionNameRule,
  },
});

export default qopPlugin;

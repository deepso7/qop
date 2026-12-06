import { eslintCompatPlugin } from "@oxlint/plugins";

import { noIntlInFunctionRule } from "./rules/no-intl-in-function.ts";
import { noRnFalsyAndRule } from "./rules/no-rn-falsy-and.ts";
import { noRnRawTextRule } from "./rules/no-rn-raw-text.ts";
import { noScrollStateUpdateRule } from "./rules/no-scroll-state-update.ts";
import { noWithUniwindBuiltinRule } from "./rules/no-with-uniwind-builtin.ts";

/** QOP repository rules enforcing React Native and Uniwind correctness invariants mechanically. */
const qopPlugin = eslintCompatPlugin({
  meta: { name: "qop" },
  rules: {
    "no-intl-in-function": noIntlInFunctionRule,
    "no-rn-falsy-and": noRnFalsyAndRule,
    "no-rn-raw-text": noRnRawTextRule,
    "no-scroll-state-update": noScrollStateUpdateRule,
    "no-with-uniwind-builtin": noWithUniwindBuiltinRule,
  },
});

export default qopPlugin;

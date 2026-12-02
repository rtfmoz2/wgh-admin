// ESLint flat config: base JS hygiene plus the Svelte plugin's
// recommended rules, which understand .svelte files (reactivity,
// a11y, runes usage) where generic JS rules cannot.
import js from "@eslint/js";
import svelte from "eslint-plugin-svelte";
import globals from "globals";

export default [
  // Plain JS files: the recommended rule set, browser globals on.
  {
    files: ["**/*.js"],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    rules: { ...js.configs.recommended.rules },
  },
  // Svelte files: the plugin's processor + recommended Svelte rules.
  ...svelte.configs["flat/recommended"],
  { ignores: ["dist/**"] },
];

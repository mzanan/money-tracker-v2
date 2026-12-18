import path from "node:path";

import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import turboConfig from "eslint-config-turbo/flat";
import unusedImports from "eslint-plugin-unused-imports";

const solidButtonRule = {
  selector:
    "JSXOpeningElement[name.name=/^(button|a)$/] JSXAttribute[name.name='className'] Literal[value=/rounded-full/][value=/bg-white/]",
  message:
    'Inline solid button/anchor styling, reuse <Pill variant="solid"> (@/components/ui/Pill) instead of hand-written bg-white rounded-full classes.',
};

const webDir = "apps/web";

const scopeToWeb = (config) => ({
  ...config,
  files: config.files
    ? config.files.map((pattern) => `${webDir}/${pattern}`)
    : [`${webDir}/**`],
});

const eslintConfig = defineConfig([
  ...nextVitals.map(scopeToWeb),
  ...nextTs,
  ...turboConfig,
  {
    plugins: { "unused-imports": unusedImports },
    rules: {
      "unused-imports/no-unused-imports": "error",
      "unused-imports/no-unused-vars": [
        "warn",
        {
          vars: "all",
          varsIgnorePattern: "^_",
          args: "after-used",
          argsIgnorePattern: "^_",
        },
      ],
      "no-restricted-syntax": ["error", solidButtonRule],
    },
  },
  {
    files: [`${webDir}/**`],
    settings: { next: { rootDir: path.join(import.meta.dirname, webDir) } },
  },
  {
    files: ["packages/shared/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"],
    rules: {
      "no-restricted-syntax": [
        "error",
        solidButtonRule,
        {
          selector: "ImportExpression",
          message:
            "packages/shared is pure TypeScript: no dynamic imports, use a static import.",
        },
      ],
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "react",
                "react/*",
                "react-dom",
                "react-dom/*",
                "react-native",
                "react-native/*",
              ],
              message: "packages/shared is pure TypeScript: no React.",
            },
            {
              group: ["next", "next/*"],
              message: "packages/shared is pure TypeScript: no Next.js.",
            },
            {
              group: [
                "convex",
                "convex/*",
                "convex-*",
                "@convex-dev/*",
                "@money-tracker/backend",
                "@money-tracker/backend/*",
              ],
              message: "packages/shared is pure TypeScript: no Convex.",
            },
            {
              group: ["web", "web/*", "**/apps/**"],
              message: "packages/shared never imports an app.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["packages/backend/convex/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"],
    ignores: [
      "packages/backend/convex/functions.ts",
      "packages/backend/convex/_generated/**",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/_generated/**"],
              importNames: [
                "query",
                "mutation",
                "action",
                "httpAction",
                "internalQuery",
                "internalMutation",
                "internalAction",
              ],
              message:
                "Use the builders in convex/functions.ts so the user is always resolved from ctx.auth.",
            },
            {
              group: ["convex/server"],
              importNames: [
                "queryGeneric",
                "mutationGeneric",
                "actionGeneric",
                "httpActionGeneric",
                "internalQueryGeneric",
                "internalMutationGeneric",
                "internalActionGeneric",
              ],
              message:
                "Use the builders in convex/functions.ts so the user is always resolved from ctx.auth.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["packages/backend/convex/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"],
    ignores: [
      "packages/backend/convex/**/*.*.*",
      "packages/backend/convex/_generated/**",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        solidButtonRule,
        {
          selector: "ImportExpression",
          message:
            "Import statically so the builder ban and the isolation suite see every import.",
        },
      ],
    },
  },
  globalIgnores([
    "**/.next/**",
    "**/out/**",
    "**/build/**",
    "**/dist/**",
    "**/coverage/**",
    "**/next-env.d.ts",
    "**/convex/_generated/**",
  ]),
]);

export default eslintConfig;

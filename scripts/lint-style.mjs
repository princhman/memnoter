// Project style rules no installed linter covers:
//   em-dash        no em dashes, in code, comments, docs or UI text;
//   middle-dot     no dot symbols (· • ⋅) used as separators within text;
//   surface-outline  no outline around floating surfaces (popups, popovers,
//                  menus, dialogs, tooltips) or cards, including tinted
//                  buttons: their shadow or background sets them apart in light mode.
//                  Dark floating surfaces rely on fill plus a stronger shadow.
//                  Dividers inside them are fine.
//   manual-deploy  no hand deploys or deploy workflows for Cloudflare apps:
//                  Cloudflare deploys apps/sync from sync-release and apps/marketing from main.
// A line containing `lint-allow: <rule>` is exempt, for text that has to show
// the character itself.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import postcss from "postcss";

const CHECKED = /\.(ts|tsx|mjs|js|css|md|rs|html|swift|ya?ml|sh)$|(^|\/)package\.json$/;
const STYLE_CHECKED = /\.(ts|tsx|mjs|js|css|md|rs|html|swift)$/;
const MANUAL_DEPLOY = /(?<![\w-])wrangler(?:@[\w.]+)?["']?\s+deploy\b|(?<![\w-])wrangler-action\b/;
// A workflow running a package's deploy script deploys by hand too.
const WORKFLOW_DEPLOY = /\b(?:pnpm|npm|yarn)(?:\s+-{1,2}[\w-]+(?:[ =][^\s#-][^\s#]*)?)*\s+(?:run\s+)?(["']?)deploy\1(?![\w-])/;
// Kept until the Cloudflare dashboard's deploy command is confirmed not to use it.
const ALLOWED_DEPLOY = { file: "apps/sync/package.json", line: /^"deploy": "wrangler deploy",?$/ };
const SKIPPED = /(^|\/)(node_modules|dist|target)\/|^apps\/marketing\/editor\/|routeTree\.gen\.ts$|pnpm-lock/;
// The shared marker identifies surfaces independently of component names.
const SURFACE = /\.floating-surface(?![\w-])/;
// Tailwind classes that draw a ring around a surface, as shadcn outlines do.
const RING_CLASS = /(?<![\w-])(?:[\w-]+:)*ring-(?:1|px|foreground\/\d+|border|sidebar-border)(?![\w/-])/;
// A border on all four sides; on a rounded box that outlines a card. The
// shadcn primitives in components/ui keep theirs: inputs and outline buttons
// are controls, not cards.
const BORDER_CLASS = /(?<![\w-])(?:[\w-]+:)*border(?:-(?:current|border|foreground|input|sidebar-border)(?:\/\d+)?)?(?![\w/-])/;
const ROUNDED_CLASS = /(?<![\w-])(?:[\w-]+:)*rounded(?:-[\w]+)?(?![\w/-])/;
const CHROME_COLOR = /(?<![\w-])(?:[\w-]+:)*(?:bg|text|border|ring|fill|stroke)-(?:blue|violet|purple)-\d{2,3}(?![\w-])/;
const PASSIVE_COPY = /(["'`])(?:Saved(?:[.!…]?| (?:in|to|locally)\b[^"'`]*)|Draft saved\b[^"'`]*)\1|>\s*(?:Saved(?:[.!…]?| (?:in|to|locally)\b[^<]*)|Draft saved\b[^<]*)\s*</g;

const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
  encoding: "utf8",
})
  .split("\n")
  .filter((file) => CHECKED.test(file) && !SKIPPED.test(file) && file !== "scripts/lint-style.mjs");

const problems = [];
const report = (file, line, rule, message) => {
  const text = lines.get(file)?.[line - 1] ?? "";
  if (!text.includes(`lint-allow: ${rule}`)) problems.push(`${file}:${line}  ${rule}  ${message}`);
};
const lines = new Map();

for (const file of files) {
  let source;
  try {
    source = readFileSync(file, "utf8");
  } catch {
    continue; // Deleted but not yet staged.
  }
  lines.set(file, source.split("\n"));

  lines.get(file).forEach((text, index) => {
    const allowed = file === ALLOWED_DEPLOY.file && ALLOWED_DEPLOY.line.test(text.trim());
    if (!allowed && (MANUAL_DEPLOY.test(text) || (file.startsWith(".github/") && WORKFLOW_DEPLOY.test(text)))) {
      report(file, index + 1, "manual-deploy", "Cloudflare apps deploy through Workers Builds. Direct deploys and deploy workflows are forbidden");
    }
    if (!STYLE_CHECKED.test(file)) return;
    if (file.startsWith("apps/shared-ui/src/") && CHROME_COLOR.test(text)) {
      report(file, index + 1, "chrome-palette", "use the primary/accent tokens for app controls; drawing and highlight colors belong to document content");
    }
    if (text.includes("\u2014")) report(file, index + 1, "em-dash", "use a comma, colon or full stop");
    if (/[·•⋅]/.test(text)) {
      report(file, index + 1, "middle-dot", "write the parts as words, or split them");
    }
    if (/\.(tsx?|jsx?)$/.test(file) && RING_CLASS.test(text)) {
      report(file, index + 1, "surface-outline", `"${text.match(RING_CLASS)[0]}" outlines a surface`);
    }
    if (
      /\.(tsx?|jsx?)$/.test(file) &&
      !file.startsWith("apps/shared-ui/src/components/ui/") &&
      BORDER_CLASS.test(text) &&
      ROUNDED_CLASS.test(text)
    ) {
      report(file, index + 1, "surface-outline", `"${text.match(BORDER_CLASS)[0]}" outlines a card`);
    }
  });

  if (/^(?:apps\/shared-ui\/src\/.*\.tsx|apps\/(?:ios\/Sources|apple-shared|desktop\/native)\/.*\.swift)$/.test(file)) {
    for (const match of source.matchAll(PASSIVE_COPY)) {
      report(file, source.slice(0, match.index).split("\n").length, "passive-success", "show pending, unsaved or failed states; omit passive save confirmations");
    }
  }

  if (file.endsWith(".css")) {
    postcss.parse(source, { from: file }).walkRules((rule) => {
      // The surface itself, not a control inside it such as `.dialog input`.
      const subjects = rule.selectors.map((selector) => selector.trim().split(/[\s>+~]+/).pop());
      if (!subjects.some((subject) => SURFACE.test(subject))) return;
      rule.each((decl) => {
        if (decl.type !== "decl") return;
        const value = decl.value.trim();
        const outlines =
          (["border", "outline"].includes(decl.prop) && !/^(none|0)\b/.test(value)) ||
          (decl.prop === "box-shadow" && /\b0 0 0 1px\b/.test(value));
        if (outlines) {
          report(file, decl.source.start.line, "surface-outline",
            `${decl.prop} outlines "${rule.selector.replace(/\s+/g, " ")}"`);
        }
      });
    });
  }
}

if (problems.length) {
  console.error(problems.join("\n"));
  console.error(`\n${problems.length} style problem${problems.length === 1 ? "" : "s"}`);
  process.exit(1);
}

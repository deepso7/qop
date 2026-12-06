import { execFile } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { Effect, Schema } from "effect";

const execFileAsync = promisify(execFile);

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

const PackageJsonSchema = Schema.Struct({
  dependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  name: Schema.optional(Schema.String),
  scripts: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});

interface DocViolation {
  readonly file: string;
  readonly message: string;
}

const isCheckedDocPath = (relPath: string): boolean =>
  relPath === "AGENTS.md" ||
  relPath === "CLAUDE.md" ||
  relPath === "CONTEXT.md" ||
  relPath === "README.md" ||
  relPath.endsWith("/README.md") ||
  relPath.startsWith(".cursor/") ||
  relPath.startsWith("docs/");

const fileExists = (absPath: string): Effect.Effect<boolean> =>
  Effect.promise(() =>
    access(absPath)
      .then(() => true)
      .catch(() => false)
  );

const listTrackedDocs = Effect.tryPromise({
  catch: (cause) => new Error(`Failed to list tracked docs: ${String(cause)}`),
  try: async () => {
    const { stdout } = await execFileAsync(
      "git",
      ["ls-files", "*.md", "*.mdc", ".cursor/**", "docs/**"],
      { cwd: REPO_ROOT, encoding: "utf-8" }
    );

    return stdout
      .split("\n")
      .map((line) => line.trim())
      .filter(
        (line) =>
          line.length > 0 &&
          !line.startsWith("contracts/lib/") &&
          isCheckedDocPath(line)
      );
  },
});

const readPackageJson = (relPath: string) =>
  Effect.tryPromise({
    catch: (cause) => new Error(`Failed to read ${relPath}: ${String(cause)}`),
    try: async () => {
      const raw = await readFile(path.join(REPO_ROOT, relPath), "utf-8");

      return Schema.decodeUnknownSync(PackageJsonSchema)(JSON.parse(raw));
    },
  });

const listWorkspacePackageJsons = Effect.tryPromise({
  catch: (cause) =>
    new Error(`Failed to list workspace package.json files: ${String(cause)}`),
  try: async () => {
    const { stdout } = await execFileAsync(
      "git",
      ["ls-files", "package.json", "*/package.json", "*/*/package.json"],
      { cwd: REPO_ROOT, encoding: "utf-8" }
    );

    return stdout
      .split("\n")
      .map((line) => line.trim())
      .filter(
        (line) =>
          line.length > 0 &&
          !line.startsWith(".agents/") &&
          !line.startsWith("contracts/lib/")
      );
  },
});

const EXPO_DOC_VERSION_RE = /docs\.expo\.dev\/versions\/v(?<major>\d+)\./gu;

const PNPM_FILTER_RE =
  /pnpm\s+--filter\s+(?<pkg>@?[a-z0-9/_-]+)\s+(?:run\s+)?(?<script>[a-z0-9:_-]+)/gu;

const MARKDOWN_LINK_RE = /\[[^\]]+\]\((?<target>[^)\s#]+)(?:#[^)]*)?\)/gu;

const REPOS_REF_RE = /(?:^|[\s`('"./])\.repos(?:\/|\b)/u;

const EXPO_MAJOR_RE = /^(?<major>\d+)\./u;

const NON_SCRIPT_PNPM_VERBS = new Set([
  "add",
  "dlx",
  "exec",
  "install",
  "remove",
  "run",
  "up",
  "update",
]);

const findExpoVersionViolations = (
  relPath: string,
  content: string,
  expoMajor: string
): DocViolation[] => {
  const violations: DocViolation[] = [];

  for (const match of content.matchAll(EXPO_DOC_VERSION_RE)) {
    const docMajor = match.groups?.major;

    if (docMajor && docMajor !== expoMajor) {
      violations.push({
        file: relPath,
        message: `Expo docs URL references v${docMajor}, but mobile/package.json uses expo v${expoMajor}.`,
      });
    }
  }

  return violations;
};

const findPnpmScriptViolations = (
  relPath: string,
  content: string,
  scriptsByPackage: ReadonlyMap<string, ReadonlySet<string>>
): DocViolation[] => {
  const violations: DocViolation[] = [];

  for (const match of content.matchAll(PNPM_FILTER_RE)) {
    const pkgName = match.groups?.pkg;
    const scriptName = match.groups?.script;

    if (!pkgName || !scriptName || NON_SCRIPT_PNPM_VERBS.has(scriptName)) {
      continue;
    }

    const scripts = scriptsByPackage.get(pkgName);

    if (!scripts) {
      violations.push({
        file: relPath,
        message: `Unknown workspace package "${pkgName}" in \`pnpm --filter ${pkgName} ${scriptName}\`.`,
      });
    } else if (!scripts.has(scriptName)) {
      violations.push({
        file: relPath,
        message: `Missing script "${scriptName}" in package "${pkgName}" (\`pnpm --filter ${pkgName} ${scriptName}\`).`,
      });
    }
  }

  return violations;
};

const isExternalTarget = (target: string): boolean =>
  target.startsWith("http://") ||
  target.startsWith("https://") ||
  target.startsWith("mailto:") ||
  target.startsWith("file://");

const findBrokenLinkViolations = (
  relPath: string,
  absPath: string,
  content: string
) =>
  Effect.gen(function* () {
    const violations: DocViolation[] = [];

    for (const match of content.matchAll(MARKDOWN_LINK_RE)) {
      const target = match.groups?.target;

      if (!target || isExternalTarget(target)) {
        continue;
      }

      const resolved = path.resolve(path.dirname(absPath), target);
      const exists = yield* fileExists(resolved);

      if (!exists) {
        violations.push({
          file: relPath,
          message: `Broken relative link "${target}".`,
        });
      }
    }

    return violations;
  });

const checkDocFile = (
  relPath: string,
  expoMajor: string,
  scriptsByPackage: ReadonlyMap<string, ReadonlySet<string>>,
  hasReposDir: boolean
) =>
  Effect.gen(function* () {
    const absPath = path.join(REPO_ROOT, relPath);

    const content = yield* Effect.tryPromise({
      catch: (cause) =>
        new Error(`Failed to read ${relPath}: ${String(cause)}`),
      try: () => readFile(absPath, "utf-8"),
    });

    const linkViolations = yield* findBrokenLinkViolations(
      relPath,
      absPath,
      content
    );

    const reposViolations: DocViolation[] =
      !hasReposDir && REPOS_REF_RE.test(content)
        ? [
            {
              file: relPath,
              message:
                "References `.repos/`, which does not exist in this repository.",
            },
          ]
        : [];

    return [
      ...findExpoVersionViolations(relPath, content, expoMajor),
      ...findPnpmScriptViolations(relPath, content, scriptsByPackage),
      ...linkViolations,
      ...reposViolations,
    ];
  });

const program = Effect.gen(function* () {
  const mobilePkg = yield* readPackageJson("mobile/package.json");
  const expoVersion = mobilePkg.dependencies?.expo ?? "";
  const expoMajor = EXPO_MAJOR_RE.exec(expoVersion)?.groups?.major;

  if (!expoMajor) {
    return yield* Effect.fail(
      new Error(`Could not determine expo major version from "${expoVersion}".`)
    );
  }

  const pkgPaths = yield* listWorkspacePackageJsons;

  const parsedPkgs = yield* Effect.all(
    pkgPaths.map((pkgPath) => readPackageJson(pkgPath)),
    { concurrency: 8 }
  );

  const scriptsByPackage = new Map<string, ReadonlySet<string>>();

  for (const pkg of parsedPkgs) {
    if (pkg.name) {
      scriptsByPackage.set(pkg.name, new Set(Object.keys(pkg.scripts ?? {})));
    }
  }

  const hasReposDir = yield* fileExists(path.join(REPO_ROOT, ".repos"));
  const trackedDocs = yield* listTrackedDocs;

  const docs = (yield* Effect.all(
    trackedDocs.map((doc) =>
      fileExists(path.join(REPO_ROOT, doc)).pipe(
        Effect.map((exists) => (exists ? doc : null))
      )
    ),
    { concurrency: 8 }
  )).filter((doc): doc is string => doc !== null);

  const results = yield* Effect.all(
    docs.map((doc) =>
      checkDocFile(doc, expoMajor, scriptsByPackage, hasReposDir)
    ),
    { concurrency: 8 }
  );

  const violations = results.flat();

  if (violations.length > 0) {
    for (const violation of violations) {
      console.error(`${violation.file}: ${violation.message}`);
    }

    return yield* Effect.fail(
      new Error(`Found ${violations.length} agent-doc drift violation(s).`)
    );
  }

  console.log(
    `Checked ${docs.length} agent-facing doc(s): 0 drift violations.`
  );
});

Effect.runPromise(program).catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});

import { execFileSync } from "node:child_process";
import { join } from "node:path";

const BACKEND = join(import.meta.dirname, "../../backend");

// Deletes this run's throwaway users and, by cascade, their documents.
const globalTeardown = (): void => {
  const tag = process.env["E2E_RUN_TAG"];

  if (tag === undefined) return;

  execFileSync(
    "bun",
    ["run", "src/scripts/e2e-document-labels-database.ts", "cleanup", tag],
    {
      cwd: BACKEND,
      env: {
        ...process.env,
        DATABASE_URL: process.env["TEST_DATABASE_URL"] ?? "",
      },
      stdio: "inherit",
    },
  );
};

export default globalTeardown;

import { copyFile, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The bundle is dist/cli.mjs, so the skill sits one folder up in the package.
const SKILL_SOURCE = fileURLToPath(
  new URL("../skills/captureflow/SKILL.md", import.meta.url),
);
const OPENCODE_COMMAND_SOURCE = fileURLToPath(
  new URL("../skills/opencode/captureflow.md", import.meta.url),
);

function customSkillsDir(argv: string[], cwd: string): string | null {
  const at = argv.indexOf("--dir");
  const custom = at >= 0 ? argv[at + 1] : undefined;
  return custom ? resolve(cwd, custom) : null;
}

function opencodeRoot(argv: string[], cwd: string): string {
  if (argv.includes("--project")) return join(cwd, ".opencode");
  return join(
    process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
    "opencode",
  );
}

export function skillDir(argv: string[], cwd = process.cwd()): string {
  const custom = customSkillsDir(argv, cwd);
  if (custom) return join(custom, "captureflow");
  if (argv.includes("--opencode")) {
    return join(opencodeRoot(argv, cwd), "skills", "captureflow");
  }
  const root = argv.includes("--project") ? cwd : homedir();
  return join(root, ".claude", "skills", "captureflow");
}

// OpenCode turns each file in commands/ into a /command, so the skill alone
// is not enough there.
export function commandFile(
  argv: string[],
  cwd = process.cwd(),
): string | null {
  if (!argv.includes("--opencode")) return null;
  const custom = customSkillsDir(argv, cwd);
  if (custom) return join(dirname(custom), "commands", "captureflow.md");
  return join(opencodeRoot(argv, cwd), "commands", "captureflow.md");
}

export async function installSkill(
  argv: string[],
): Promise<{ skill: string; command: string | null }> {
  const dir = skillDir(argv);
  await mkdir(dir, { recursive: true });
  const skill = join(dir, "SKILL.md");
  await copyFile(SKILL_SOURCE, skill);

  const command = commandFile(argv);
  if (command) {
    await mkdir(dirname(command), { recursive: true });
    await copyFile(OPENCODE_COMMAND_SOURCE, command);
  }
  return { skill, command };
}

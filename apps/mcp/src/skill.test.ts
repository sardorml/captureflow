import { mkdtemp, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commandFile, installSkill, skillDir } from "./skill";

beforeEach(() => {
  vi.stubEnv("XDG_CONFIG_HOME", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("skillDir", () => {
  it("defaults to the user's Claude Code skills", () => {
    expect(skillDir([], "/repo")).toBe(
      join(homedir(), ".claude", "skills", "captureflow"),
    );
  });

  it("uses the project with --project", () => {
    expect(skillDir(["install-skill", "--project"], "/repo")).toBe(
      "/repo/.claude/skills/captureflow",
    );
  });

  it("takes another agent's skills folder with --dir", () => {
    expect(skillDir(["--dir", ".agents/skills"], "/repo")).toBe(
      "/repo/.agents/skills/captureflow",
    );
  });

  it("defaults to the user's OpenCode skills with --opencode", () => {
    expect(skillDir(["--opencode"], "/repo")).toBe(
      join(homedir(), ".config", "opencode", "skills", "captureflow"),
    );
  });

  it("uses XDG_CONFIG_HOME for the OpenCode config folder", () => {
    vi.stubEnv("XDG_CONFIG_HOME", "/xdg");
    expect(skillDir(["--opencode"], "/repo")).toBe(
      "/xdg/opencode/skills/captureflow",
    );
    expect(commandFile(["--opencode"], "/repo")).toBe(
      "/xdg/opencode/commands/captureflow.md",
    );
  });

  it("uses the project's OpenCode folder with --opencode --project", () => {
    expect(skillDir(["--opencode", "--project"], "/repo")).toBe(
      "/repo/.opencode/skills/captureflow",
    );
  });

  it("takes an OpenCode skills folder with --opencode --dir", () => {
    expect(skillDir(["--opencode", "--dir", ".opencode/skills"], "/repo")).toBe(
      "/repo/.opencode/skills/captureflow",
    );
  });
});

describe("commandFile", () => {
  it("is only for OpenCode", () => {
    expect(commandFile([], "/repo")).toBeNull();
    expect(commandFile(["--project"], "/repo")).toBeNull();
  });

  it("defaults to the user's OpenCode commands", () => {
    expect(commandFile(["--opencode"], "/repo")).toBe(
      join(homedir(), ".config", "opencode", "commands", "captureflow.md"),
    );
  });

  it("uses the project's OpenCode commands with --project", () => {
    expect(commandFile(["--opencode", "--project"], "/repo")).toBe(
      "/repo/.opencode/commands/captureflow.md",
    );
  });

  it("puts commands beside a custom skills folder", () => {
    expect(
      commandFile(["--opencode", "--dir", ".opencode/skills"], "/repo"),
    ).toBe("/repo/.opencode/commands/captureflow.md");
  });
});

describe("installSkill", () => {
  it("installs only the skill for Claude Code", async () => {
    const root = await mkdtemp(join(tmpdir(), "captureflow-skill-"));
    try {
      const installed = await installSkill([
        "install-skill",
        "--dir",
        join(root, "skills"),
      ]);
      expect(installed.skill).toBe(
        join(root, "skills", "captureflow", "SKILL.md"),
      );
      expect(installed.command).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("installs the skill and OpenCode command", async () => {
    const root = await mkdtemp(join(tmpdir(), "captureflow-skill-"));
    try {
      const installed = await installSkill([
        "install-skill",
        "--opencode",
        "--dir",
        join(root, "skills"),
      ]);
      expect(installed.skill).toBe(
        join(root, "skills", "captureflow", "SKILL.md"),
      );
      expect(installed.command).toBe(join(root, "commands", "captureflow.md"));
      expect(await readFile(installed.skill, "utf8")).toContain(
        "name: captureflow",
      );
      expect(await readFile(installed.command!, "utf8")).toContain(
        "$ARGUMENTS",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

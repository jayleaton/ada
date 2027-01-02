import { describe, expect, it } from "vite-plus/test";

import { buildPrContentPrompt, buildThreadTitlePrompt } from "./textGenerationPrompts.ts";
import { normalizeCliError } from "./textGenerationUtils.ts";

describe("normalizeCliError", () => {
  it("does not expose CLI failure details in the public error message", () => {
    const result = normalizeCliError(
      "codex",
      "generateCommitMessage",
      new Error("request failed with access_token=secret-token"),
      "Failed to generate a commit message",
    );

    expect(result.detail).toBe("Failed to generate a commit message");
    expect(result.message).not.toContain("secret-token");
  });
});

describe("buildPrContentPrompt", () => {
  const change = {
    baseBranch: "main",
    headBranch: "feature/subtract",
    commitSummary: "Add subtract helper",
    diffSummary: "math.ts | 4 ++++",
    diffPatch: "+export function subtract(a: number, b: number) {",
  };
  const requiredHeadings =
    "body must be markdown and include headings '## Summary' and '## Testing'";

  it("lets custom instructions replace the default body format", () => {
    const { prompt } = buildPrContentPrompt({
      ...change,
      policy: {
        kind: "custom",
        inferRepositoryConventions: false,
        changeRequestInstructions:
          "Always leave the PR/MR description completely empty. Do not include headings, summaries, testing notes, or attribution.",
      },
    });
    expect(prompt).toContain("Always leave the PR/MR description completely empty.");
    expect(prompt).not.toContain(requiredHeadings);
  });
});

describe("buildThreadTitlePrompt", () => {
  it("asks Captain threads for a 1-2 word project or initiative name without forbidding the project name", () => {
    const initial = buildThreadTitlePrompt({
      message: "Coordinate the Acme web redesign and iOS sync fixes.",
      projectTitle: "Documents",
      titleStyle: "captain",
    }).prompt;
    expect(initial).toContain("1-2 word project, product, or initiative name");
    expect(initial).toContain("Never return three or more words");
    expect(initial).toContain('generic workspace folder (such as "Documents" or "Desktop")');
    expect(initial).not.toContain('Never include the project name ("Documents")');
    expect(initial.endsWith("shorten the title to its most important one or two words.")).toBe(
      true,
    );

    const regenerated = buildThreadTitlePrompt({
      message: "USER:\nCoordinate the Acme web redesign and iOS sync fixes.",
      previousTitle: "Documents",
      projectTitle: "Acme",
      titleStyle: "captain",
    }).prompt;
    expect(regenerated).toContain("1-2 word project, product, or initiative name");
    expect(regenerated).not.toContain('Never include the project name ("Acme")');
    expect(regenerated.endsWith("shorten the title to its most important one or two words.")).toBe(
      true,
    );
  });

  it("keeps standard 2-4 word non-project rules for regular threads and lets custom user instructions override", () => {
    const standard = buildThreadTitlePrompt({
      message: "Fix flaky login redirect",
      projectTitle: "Acme",
    }).prompt;
    expect(standard).toContain("Aim for 24 characters and 2-4 words.");
    expect(standard).toContain('Never include the project name ("Acme")');

    const customCaptain = buildThreadTitlePrompt({
      message: "Coordinate the Acme release",
      projectTitle: "Acme",
      titleStyle: "captain",
      instructions: "Always prefix titles with [OPS].",
    }).prompt;
    expect(customCaptain).toContain("Follow the user's title instructions");
    expect(customCaptain).toContain("Always prefix titles with [OPS].");
  });
});

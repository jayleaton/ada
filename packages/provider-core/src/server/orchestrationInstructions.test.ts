import { assert, describe, it } from "@effect/vitest";

import {
  T3_CODE_COMPUTER_TOOL_INSTRUCTIONS,
  T3_CODE_COMPUTER_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH,
  T3_CODE_BROWSER_TOOL_INSTRUCTIONS,
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
  T3_CODE_ORCHESTRATION_INSTRUCTIONS,
  t3AcpPromptWithInstructions,
  t3OrchestrationPrompt,
  t3OrchestrationSystemPrompt,
} from "./orchestrationInstructions.ts";

describe("T3 device instructions", () => {
  it.each([
    ["device", "## Ada devices"],
    ["browser", "## Ada browser"],
  ] as const)(
    "reach OpenCode and Cursor only when the session holds %s access",
    (tool, heading) => {
      const prompt = (input: {
        readonly granted: boolean;
        readonly orchestrationDelivered: boolean;
        readonly delivered: boolean;
      }) =>
        t3OrchestrationPrompt({
          prompt: "Check the login screen.",
          hasT3Mcp: true,
          hasDeviceTools: tool === "device" && input.granted,
          hasBrowserTools: tool === "browser" && input.granted,
          hasComputerTools: false,
          orchestrationDelivered: input.orchestrationDelivered,
          deviceInstructionsDelivered: tool === "device" && input.delivered,
          browserInstructionsDelivered: tool === "browser" && input.delivered,
          computerInstructionsDelivered: false,
        });
      const block =
        tool === "device"
          ? T3_CODE_DEVICE_TOOL_INSTRUCTIONS
          : T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim();
      assert.include(
        t3OrchestrationSystemPrompt(true, tool === "device", tool === "browser"),
        block,
      );
      assert.notInclude(t3OrchestrationSystemPrompt(true, false, false), heading);
      assert.isUndefined(t3OrchestrationSystemPrompt(false, true, true));

      assert.include(
        prompt({ granted: true, orchestrationDelivered: false, delivered: false }),
        block,
      );
      assert.notInclude(
        prompt({ granted: false, orchestrationDelivered: false, delivered: false }),
        heading,
      );

      const late = prompt({ granted: true, orchestrationDelivered: true, delivered: false });
      assert.include(late, block);
      assert.notInclude(late, T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
      assert.equal(
        prompt({ granted: true, orchestrationDelivered: true, delivered: true }),
        "Check the login screen.",
      );
    },
  );

  it("send a provider's own guidance to a conversation that already had the rest", () => {
    const providerRun = (providerInstructionsDelivered: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasComputerTools: false,
        hasBrowserTools: false,
        orchestrationDelivered: true,
        deviceInstructionsDelivered: false,
        computerInstructionsDelivered: false,
        browserInstructionsDelivered: false,
        providerInstructions: "Mark awaited shells.",
        providerInstructionsDelivered,
      });
    assert.include(providerRun(false), "Mark awaited shells.");
    assert.notInclude(providerRun(false), T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(providerRun(true), "Check the login screen.");
  });

  it("reach ACP agents again when device access changes mid-thread", () => {
    const state = {
      interactionMode: "default",
      hasT3Mcp: true,
      hasDeviceTools: false,
      hasComputerTools: false,
      hasBrowserTools: false,
    } as const;
    const withDevices = t3AcpPromptWithInstructions({
      prompt: "Check the login screen.",
      state: { ...state, hasDeviceTools: true },
      previousState: state,
    });
    for (const hasBrowserTools of [false, true]) {
      const next = { ...state, hasBrowserTools };
      const text = t3AcpPromptWithInstructions({
        prompt: "Hi.",
        state: next,
        previousState: state,
      });
      assert.equal(text.includes("## Ada browser"), hasBrowserTools);
      assert.equal(
        t3AcpPromptWithInstructions({ prompt: "Again.", state: next, previousState: next }),
        "Again.",
      );
      assert.notInclude(
        t3AcpPromptWithInstructions({
          prompt: "No browser.",
          state,
          previousState: { ...state, hasBrowserTools: true },
        }),
        "## Ada browser",
      );
    }
    assert.include(withDevices, T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.equal(
      t3AcpPromptWithInstructions({ prompt: "Again.", state, previousState: state }),
      "Again.",
    );
    assert.notInclude(t3AcpPromptWithInstructions({ prompt: "Hi.", state }), "## Ada devices");
    const withProxy = t3AcpPromptWithInstructions({
      prompt: "Render a chart.",
      state: { ...state, toolExposure: "deferred-proxy" },
    });
    assert.include(withProxy, "including `delegate_task`");
    assert.include(withProxy, "tool_call({ name, arguments })");
    assert.notInclude(t3AcpPromptWithInstructions({ prompt: "Hi.", state }), "tool_call(");
  });
});

describe("T3 computer instructions", () => {
  it("route native-app work through computer_use and keep typed words in `text`", () => {
    for (const intent of [
      "`computer_use`",
      "`computer_look`",
      "`computer_act`",
      "`osascript`",
      "`text`",
      "`decisionId`",
      "`computer_control`",
      "`computer_stop`",
    ]) {
      assert.include(T3_CODE_COMPUTER_TOOL_INSTRUCTIONS, intent);
    }
    // The card is the person's; an agent that thinks it can approve will retry around one.
    assert.include(T3_CODE_COMPUTER_TOOL_INSTRUCTIONS, "you cannot approve it");
    assert.notInclude(T3_CODE_COMPUTER_TOOL_INSTRUCTIONS, "ToolSearch");
    const loadLine =
      " Load them with ToolSearch `select:mcp__t3-code__computer_status,mcp__t3-code__computer_look,mcp__t3-code__computer_act,mcp__t3-code__computer_control,mcp__t3-code__computer_use,mcp__t3-code__computer_stop`.";
    assert.include(T3_CODE_COMPUTER_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH, loadLine);
    assert.equal(
      T3_CODE_COMPUTER_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH.replace(loadLine, ""),
      T3_CODE_COMPUTER_TOOL_INSTRUCTIONS,
    );
  });

  it("reach a session only when it holds computer access", () => {
    assert.include(t3OrchestrationSystemPrompt(true, false, false, true), "## Ada computer use");
    assert.notInclude(t3OrchestrationSystemPrompt(true, true, true), "## Ada computer use");
    assert.isUndefined(t3OrchestrationSystemPrompt(false, false, false, true));

    const firstRun = (hasComputerTools: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Send the draft in Notes.",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasComputerTools,
        hasBrowserTools: false,
        orchestrationDelivered: false,
        deviceInstructionsDelivered: false,
        computerInstructionsDelivered: false,
        browserInstructionsDelivered: false,
      });
    assert.include(firstRun(true), T3_CODE_COMPUTER_TOOL_INSTRUCTIONS);
    assert.notInclude(firstRun(false), "## Ada computer use");

    const laterRun = (computerInstructionsDelivered: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Send the draft in Notes.",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasComputerTools: true,
        hasBrowserTools: false,
        orchestrationDelivered: true,
        deviceInstructionsDelivered: false,
        computerInstructionsDelivered,
        browserInstructionsDelivered: false,
      });
    assert.include(laterRun(false), T3_CODE_COMPUTER_TOOL_INSTRUCTIONS);
    assert.equal(laterRun(true), "Send the draft in Notes.");
  });

  it("reach ACP agents again when computer access changes mid-thread", () => {
    const state = {
      interactionMode: "default",
      hasT3Mcp: true,
      hasDeviceTools: false,
      hasComputerTools: false,
      hasBrowserTools: false,
    } as const;
    const withComputer = t3AcpPromptWithInstructions({
      prompt: "Send the draft in Notes.",
      state: { ...state, hasComputerTools: true },
      previousState: state,
    });
    assert.include(withComputer, T3_CODE_COMPUTER_TOOL_INSTRUCTIONS);
    assert.equal(
      t3AcpPromptWithInstructions({ prompt: "Again.", state, previousState: state }),
      "Again.",
    );
    assert.notInclude(t3AcpPromptWithInstructions({ prompt: "Hi.", state }), "## Ada computer use");
  });
});

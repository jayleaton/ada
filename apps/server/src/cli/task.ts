import { CLI_COMMAND } from "@t3tools/shared/branding";
import { ThreadTaskListResult, type ThreadTaskView } from "@t3tools/contracts/threadTask";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";

import { projectLocationFlags } from "./config.ts";
import {
  environmentFlag,
  inEnvironment,
  jsonFlag,
  printJson,
  reportThreadErrors,
  ThreadUsageError,
  withThreadTools,
  type ThreadTools,
} from "./thread.ts";

/** Gateway tools wrap their result in this envelope. */
const TaskReadResult = Schema.Struct({ data: ThreadTaskListResult });

/** Every task this environment holds, as the user sees them. */
const readAllTasks = Effect.fn("cli.task.readAll")(function* (tools: ThreadTools) {
  const { data } = yield* tools.call("t3_task_read", {}, TaskReadResult);
  return data.tasks;
});

/** A task by its id or its worker chat's thread id. */
const findTask = (tasks: ReadonlyArray<ThreadTaskView>, identifier: string) =>
  tasks.find(({ task }) => task.taskId === identifier || task.workerThreadId === identifier);

const taskLine = ({ task, workerRun }: ThreadTaskView) =>
  [task.taskId, task.status.padEnd(7), workerRun.padEnd(13), task.updatedAt, task.summary].join(
    "  ",
  );

const taskListCommand = Command.make("list", {
  ...projectLocationFlags,
  environment: environmentFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("List agent tasks with their status, worker run state, and last update."),
  Command.withHandler((flags) =>
    withThreadTools(
      { ...flags, clientLabel: `${CLI_COMMAND} task cli` },
      Effect.fn("cli.task.list")(function* (tools) {
        const tasks = yield* readAllTasks(inEnvironment(tools, flags.environment));
        if (flags.json) return yield* printJson(tasks);
        for (const view of tasks) yield* Console.log(taskLine(view));
      }),
    ).pipe(reportThreadErrors),
  ),
);

const taskShowCommand = Command.make("show", {
  ...projectLocationFlags,
  task: Argument.String("task").pipe(
    Argument.withDescription("Task id, or the thread id of the chat working on it."),
  ),
  environment: environmentFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Show one agent task: status, summary, what it waits on, and evidence."),
  Command.withHandler((flags) =>
    withThreadTools(
      { ...flags, clientLabel: `${CLI_COMMAND} task cli` },
      Effect.fn("cli.task.show")(function* (tools) {
        const identifier = flags.task.trim();
        const view = findTask(
          yield* readAllTasks(inEnvironment(tools, flags.environment)),
          identifier,
        );
        if (view === undefined) {
          const where = Option.match(flags.environment, {
            onNone: () => "",
            onSome: (environmentId) => ` on ${environmentId}`,
          });
          return yield* new ThreadUsageError({
            detail: `No task matches '${identifier}'${where}.`,
          });
        }
        if (flags.json) return yield* printJson(view);
        const { task } = view;
        yield* Console.log(task.summary);
        yield* Console.log(
          [task.taskId, task.status, `worker ${view.workerRun}`, `revision ${task.revision}`].join(
            "  ",
          ),
        );
        yield* Console.log(`Worker thread ${task.workerThreadId}, owner ${task.ownerThreadId}`);
        yield* Console.log(`Updated ${task.updatedAt}`);
        if (task.needs !== null) yield* Console.log(`Needs: ${task.needs}`);
        if (task.waitingOn !== null) {
          yield* Console.log(
            `Waiting on ${task.waitingOn.kind}${view.continuationLive ? "" : " (no longer live)"}`,
          );
        }
        if (task.checkBack != null) {
          yield* Console.log(`Check back by ${task.checkBack.at}: ${task.checkBack.note}`);
        }
        if (view.sync !== null && view.sync.state !== "synced") {
          yield* Console.log(
            `Sync ${view.sync.state}${view.sync.lastError === null ? "" : `: ${view.sync.lastError}`}`,
          );
        }
        if (view.accepted) yield* Console.log("Accepted.");
        for (const evidence of task.evidence) yield* Console.log(`Evidence: ${evidence}`);
      }),
    ).pipe(reportThreadErrors),
  ),
);

export const taskCommand = Command.make("task").pipe(
  Command.withDescription("Read agent tasks on the running server or a linked environment."),
  Command.withSubcommands([taskListCommand, taskShowCommand]),
);

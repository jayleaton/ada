// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's Crypto has no createHmac.
import * as NodeCrypto from "node:crypto";

import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import type { ManagedPolicyDocument } from "@t3tools/contracts/managedPolicy";
import { ScheduledTaskUpsertInput } from "@t3tools/contracts/scheduledTask";
import { SecretRequestError } from "@t3tools/contracts/secretRequest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";

import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";
import * as ScheduledTaskTestkit from "./ScheduledTaskService.testkit.ts";

const decodeUpsertInput = Schema.decodeUnknownEffect(ScheduledTaskUpsertInput);
it.effect("preserves omitted dedupe settings and reports duplicate and coalesced deliveries", () =>
  withService(({ service, launches }) =>
    Effect.gen(function* () {
      const dedupe = {
        replayKey: "{{headers.delivery-id}}",
        coalesceKey: "{{body.group}}",
        coalesceWindowSeconds: 10,
      };
      const { task } = yield* service.upsert(
        yield* webhookTaskInput({ schedule: { type: "webhook", dedupe } }),
      );
      const updated = yield* service.upsert(yield* webhookTaskInput());
      assert.deepEqual(
        updated.task.schedule.type === "webhook" && updated.task.schedule.dedupe,
        dedupe,
      );
      const request = (id: string, bodyText = "{}") =>
        requestFor(task, {
          headers: { "delivery-id": id },
          bodyText,
          body: new TextEncoder().encode(bodyText),
        });
      yield* service.triggerWebhook(request("A"));
      yield* Queue.take(launches);
      yield* service.triggerWebhook(request("B1", '{"group":"B"}'));
      for (let i = 0; i < 5; i++) {
        const duplicate = yield* service.triggerWebhook(request("A"));
        assert.equal(duplicate._tag === "accepted" && duplicate.outcome, "duplicate");
        const coalesced = yield* service.triggerWebhook(request(`B${i + 2}`, '{"group":"B"}'));
        assert.equal(coalesced._tag === "accepted" && coalesced.outcome, "coalesced");
      }
      assert.isTrue(
        (yield* service.listWebhookDeliveries({ id: task.id })).deliveries.every(
          (delivery) => delivery.outcome !== "duplicate" && delivery.outcome !== "coalesced",
        ),
      );
      const fresh = yield* service.triggerWebhook(request("C"));
      assert.equal(fresh._tag === "accepted" && fresh.outcome, "accepted");
      yield* Queue.take(launches);
      const cleared = yield* service.upsert(
        yield* webhookTaskInput({ schedule: { type: "webhook", dedupe: {} } }),
      );
      assert.deepEqual(
        cleared.task.schedule.type === "webhook" && cleared.task.schedule.dedupe,
        {},
      );
    }),
  ),
);

const waitForSpan = <A, E, R>(work: Effect.Effect<A, E, R>, name: string) =>
  Effect.gen(function* () {
    const done = yield* Deferred.make<void>();
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        const end = span.end.bind(span);
        span.end = (...args) => {
          end(...args);
          if (span.name === name) Deferred.doneUnsafe(done, Effect.void);
        };
        return span;
      },
    });
    const result = yield* work.pipe(Effect.withTracer(tracer));
    yield* Deferred.await(done);
    return result;
  });

type LaunchInput = ThreadLaunchService.ThreadLaunchInput;

const drainPendingDispatch = (workers: Map<string, Effect.Effect<void>>) =>
  waitForSpan(workers.get("webhook-coalescing")!, "ScheduledTaskService.dispatchPendingWebhook");

const webhookTaskInput = (overrides: Record<string, unknown> = {}) =>
  decodeUpsertInput({
    id: "scheduled-task:hook",
    title: "Review PRs",
    prompt: "Review this PR: {{body.pull_request.url}}",
    enabled: true,
    schedule: { type: "webhook" },
    projectId: "project-webhook",
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: "codex", model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    ...overrides,
  });

const pullRequestBody = new TextEncoder().encode(
  JSON.stringify({ pull_request: { url: "https://github.com/org/repo/pull/45" } }),
);

const signatureFor = (secret: string) =>
  `sha256=${NodeCrypto.createHmac("sha256", secret).update(pullRequestBody).digest("hex")}`;

const requestFor = (
  task: { readonly id: string; readonly webhook?: { readonly path: string } | undefined },
  overrides: Partial<ScheduledTaskService.WebhookTriggerRequest> = {},
): ScheduledTaskService.WebhookTriggerRequest => ({
  hookId: task.id,
  token: task.webhook?.path.split("/").at(-1) ?? "",
  method: "POST",
  path: `/api/hooks/${task.id}`,
  query: "",
  headers: { "content-type": "application/json" },
  body: pullRequestBody,
  bodyText: new TextDecoder().decode(pullRequestBody),
  ...overrides,
});

const withServiceOn = <A, E>(
  sql: SqlClient.SqlClient,
  body: (input: {
    readonly sql: SqlClient.SqlClient;
    readonly service: ScheduledTaskService.ScheduledTaskService["Service"];
    readonly launches: Queue.Queue<LaunchInput>;
    readonly secretsByRef: Map<string, string>;
  }) => Effect.Effect<A, E, never>,
  options: {
    readonly onFrame?: () => void;
    readonly frameGate?: {
      readonly started: Deferred.Deferred<void>;
      readonly release: Deferred.Deferred<void>;
    };
    readonly completedLaunches?: Set<string>;
    readonly failLaunches?: { remaining: number };
    readonly gate?: Deferred.Deferred<void>;
    readonly gateForTask?: (input: LaunchInput) => Deferred.Deferred<void> | undefined;
    readonly tailnetOrigin?: string;
    readonly sql?: SqlClient.SqlClient;
    readonly workers?: Map<string, Effect.Effect<void>>;
    readonly policy?: ManagedPolicyDocument;
  } = {},
) =>
  Effect.gen(function* () {
    const launches = yield* Queue.unbounded<LaunchInput>();
    const secretsByRef = new Map<string, string>();
    const layerDependencies = Layer.mergeAll(
      NodePlatformCrypto.layerDigest,
      NodePlatformCrypto.layerMac,
      options.frameGate === undefined && options.onFrame === undefined
        ? NodePlatformCrypto.layer
        : Layer.effect(
            SecureRandom.SecureRandom,
            Effect.gen(function* () {
              const crypto = yield* SecureRandom.SecureRandom;
              return {
                ...crypto,
                randomBytes: (size: number) =>
                  Effect.suspend(() => {
                    if (size === 6) options.onFrame?.();
                    return size === 6 && options.frameGate !== undefined
                      ? Deferred.succeed(options.frameGate.started, undefined).pipe(
                          Effect.andThen(Deferred.await(options.frameGate.release)),
                          Effect.andThen(crypto.randomBytes(size)),
                        )
                      : crypto.randomBytes(size);
                  }),
              };
            }),
          ).pipe(Layer.provide(NodePlatformCrypto.layer)),
      options.workers === undefined
        ? Scheduler.layer
        : Layer.succeed(Scheduler.Scheduler, {
            register: <E, R>(name: string, work: Effect.Effect<void, E, R>) =>
              Effect.gen(function* () {
                const context = yield* Effect.context<R>();
                options.workers!.set(name, work.pipe(Effect.provideContext(context), Effect.orDie));
              }),
          }),
      Layer.mock(ThreadLaunchService.ThreadLaunchService)({
        launch: (input) =>
          Effect.suspend(() => {
            if (options.completedLaunches?.has(input.commandId))
              return Effect.succeed({ threadId: "thread-1", resumed: false } as never);
            options.completedLaunches?.add(input.commandId);
            return Queue.offer(launches, input).pipe(
              Effect.andThen(
                (options.gateForTask?.(input) ?? options.gate)
                  ? Deferred.await((options.gateForTask?.(input) ?? options.gate)!)
                  : Effect.void,
              ),
              Effect.andThen(
                Effect.sync(() => {
                  if (options.failLaunches && options.failLaunches.remaining-- > 0)
                    throw new Error("injected start failure");
                }),
              ),
              Effect.as({ threadId: "thread-1", resumed: false } as never),
            );
          }),
      }),
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
        namedProjectsRoot: "/projects",
        isScratchProject: () => Effect.succeed(false),
      }),
      Layer.mock(ThreadManagementService.ThreadManagementService)({}),
      ScheduledTaskTestkit.layerLocalProjects(),
      Layer.mock(SecretRequests.SecretRequests)({
        consume: ({ ref }) => {
          const value = secretsByRef.get(ref);
          secretsByRef.delete(ref);
          return value === undefined
            ? Effect.fail(new SecretRequestError({ reason: "ref_unavailable" }))
            : Effect.succeed(value);
        },
      }),
      Layer.succeed(
        ScheduledTaskService.ScheduledTaskWebhookOrigin,
        Effect.succeed({ tailnetOrigin: options.tailnetOrigin ?? null }),
      ),
      ManagedPolicy.layerTest(options.policy),
    );
    return yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      return yield* body({ sql, service, launches, secretsByRef });
    }).pipe(
      Effect.provide(
        Layer.fresh(ScheduledTaskService.layer.pipe(Layer.provide(layerDependencies))),
      ),
    );
  }).pipe(Effect.provideService(SqlClient.SqlClient, sql));

const withService = <A, E>(
  body: Parameters<typeof withServiceOn<A, E>>[1],
  options?: Parameters<typeof withServiceOn<A, E>>[2],
) =>
  options?.sql === undefined
    ? Effect.gen(function* () {
        return yield* withServiceOn(yield* SqlClient.SqlClient, body, options);
      }).pipe(Effect.provide(SqlitePersistence.layerMemory))
    : withServiceOn(options.sql, body, options);

it.effect("dispatches exactly the rendered prompt and logs the delivery", () =>
  withService(({ service, launches }) =>
    Effect.gen(function* () {
      const { task } = yield* service.upsert(yield* webhookTaskInput());
      assert.equal(task.nextRunAt, null);
      assert.isDefined(task.webhook);
      assert.isTrue(task.webhook!.path.startsWith("/api/hooks/scheduled-task%3Ahook/"));
      assert.equal(task.webhook!.url, null);

      const result = yield* service.triggerWebhook(requestFor(task));
      assert.equal(result._tag, "accepted");
      const launched = yield* Queue.take(launches);
      const framed =
        /^Review this PR: <(webhook-data-[0-9a-f]{12})>https:\/\/github\.com\/org\/repo\/pull\/45<\/\1>\n\nText between <\1> and <\/\1> was copied from the webhook request\./;
      const frame = framed.exec(launched.initialMessage?.text ?? "")?.[1];
      assert.isDefined(frame);
      assert.equal(
        launched.commandId,
        `scheduled-task:${task.id}:webhook:${result._tag === "accepted" ? result.deliveryId : ""}`,
      );

      const { deliveries } = yield* service.listWebhookDeliveries({
        id: task.id,
        acceptAnyOutcome: true,
      });
      assert.equal(deliveries.length, 1);
      assert.equal(deliveries[0]?.outcome, "accepted");
      const { delivery } = yield* service.getWebhookDelivery({
        id: task.id,
        deliveryId: deliveries[0]!.id,
      });
      assert.equal(delivery.body, new TextDecoder().decode(pullRequestBody));
      assert.equal(delivery.renderedPrompt, launched.initialMessage?.text);
      const {
        query: _query,
        headers: _headers,
        body: _body,
        bodyTruncated: _bodyTruncated,
        renderedPrompt: _renderedPrompt,
        ...summary
      } = delivery;
      assert.deepEqual(deliveries[0], summary);

      yield* service.triggerWebhook(requestFor(task));
      const next = framed.exec((yield* Queue.take(launches)).initialMessage?.text ?? "")?.[1];
      assert.isDefined(next);
      assert.notEqual(next, frame);
    }),
  ),
);
it.effect("gives webhook tasks a tailnet-only URL when this machine has a tailnet address", () =>
  withService(
    ({ service }) =>
      Effect.gen(function* () {
        const { task } = yield* service.upsert(yield* webhookTaskInput());
        const token = task.webhook!.path.split("/").at(-1);
        assert.equal(
          task.webhook?.url,
          `https://studio.tail1234.ts.net/api/hooks/scheduled-task%3Ahook/${token}`,
        );
      }),
    { tailnetOrigin: "https://studio.tail1234.ts.net" },
  ),
);
it.effect("answers not found for a wrong token or unknown hook without logging", () =>
  withService(({ service }) =>
    Effect.gen(function* () {
      const { task } = yield* service.upsert(yield* webhookTaskInput());
      const wrongToken = yield* service.triggerWebhook(requestFor(task, { token: "nope" }));
      assert.equal(wrongToken._tag, "not_found");
      const unknown = yield* service.triggerWebhook(requestFor(task, { hookId: "missing" }));
      assert.equal(unknown._tag, "not_found");
      assert.equal(
        (yield* service.listWebhookDeliveries({ id: task.id, acceptAnyOutcome: true })).deliveries
          .length,
        0,
      );
    }),
  ),
);
it.effect("rotating the token retires the old URL and saving keeps it", () =>
  withService(({ service }) =>
    Effect.gen(function* () {
      const input = yield* webhookTaskInput();
      const { task } = yield* service.upsert(input);
      const saved = yield* service.upsert(yield* webhookTaskInput({ title: "Renamed" }));
      assert.equal(saved.task.webhook?.path, task.webhook?.path);

      const rotated = yield* service.rotateWebhookToken({ id: task.id });
      assert.notEqual(rotated.task.webhook?.path, task.webhook?.path);
      assert.equal((yield* service.triggerWebhook(requestFor(task)))._tag, "not_found");
      assert.equal((yield* service.triggerWebhook(requestFor(rotated.task)))._tag, "accepted");
    }),
  ),
);
it.effect("checks the configured signature and keeps the secret write-only", () =>
  withService(({ service }) =>
    Effect.gen(function* () {
      const { task } = yield* service.upsert(
        yield* webhookTaskInput({
          schedule: {
            type: "webhook",
            signature: {
              header: "X-Hub-Signature-256",
              encoding: "hex",
              prefix: "sha256=",
              secret: "s3cret",
            },
          },
        }),
      );
      assert.deepEqual(task.schedule, {
        type: "webhook",
        signature: { header: "x-hub-signature-256", encoding: "hex", prefix: "sha256=" },
      });
      assert.isTrue(task.webhook?.hasSecret);

      const unsigned = yield* service.triggerWebhook(requestFor(task));
      assert.equal(unsigned._tag, "rejected_signature");

      const signature = `sha256=${NodeCrypto.createHmac("sha256", "s3cret").update(pullRequestBody).digest("hex")}`;
      const signed = yield* service.triggerWebhook(
        requestFor(task, {
          headers: { "content-type": "application/json", "x-hub-signature-256": signature },
        }),
      );
      assert.equal(signed._tag, "accepted");

      const resaved = yield* service.upsert(
        yield* webhookTaskInput({
          schedule: {
            type: "webhook",
            signature: { header: "x-hub-signature-256", encoding: "hex", prefix: "sha256=" },
          },
        }),
      );
      assert.isTrue(resaved.task.webhook?.hasSecret);

      const outcomes = (yield* service.listWebhookDeliveries({
        id: task.id,
        acceptAnyOutcome: true,
      })).deliveries.map((delivery) => [delivery.outcome, delivery.signatureVerified]);
      assert.deepEqual(outcomes.toSorted(), [
        ["accepted", true],
        ["rejected_signature", false],
      ]);
    }),
  ),
);
it.effect("a policy without webhook tasks keeps existing ones but refuses saves and requests", () =>
  withService(({ service, sql }) =>
    Effect.gen(function* () {
      const { task } = yield* service.upsert(yield* webhookTaskInput());
      const timer = yield* webhookTaskInput({
        id: "scheduled-task:timer",
        schedule: { type: "interval", everyMs: 3_600_000 },
      });
      yield* withService(
        ({ service, launches }) =>
          Effect.gen(function* () {
            const blocked = "Example Corp's policy does not allow webhook tasks.";
            const listed = (yield* service.list()).tasks.find(({ id }) => id === task.id);
            assert.equal(listed?.blockedByPolicy, blocked);
            assert.isTrue(listed?.enabled);

            const refused = yield* service.upsert(yield* webhookTaskInput()).pipe(Effect.flip);
            assert.equal(refused.message, blocked);
            const created = yield* service
              .upsert(yield* webhookTaskInput({ id: "scheduled-task:new-hook" }))
              .pipe(Effect.flip);
            assert.equal(created.message, blocked);

            // Turned off, it can still be edited, but not turned back on.
            yield* service.setEnabled({ id: task.id, enabled: false });
            yield* service.upsert(yield* webhookTaskInput({ enabled: false }));
            const reenabled = yield* service
              .setEnabled({ id: task.id, enabled: true })
              .pipe(Effect.flip);
            assert.equal(reenabled.message, blocked);

            const result = yield* service.triggerWebhook(requestFor(task));
            assert.equal(result._tag, "blocked_by_policy");
            assert.equal(yield* Queue.size(launches), 0);
            assert.equal((yield* sql`SELECT * FROM scheduled_task_webhook_deliveries`).length, 0);

            // Timer tasks are unaffected, including a webhook task switched to a timer.
            assert.isUndefined((yield* service.upsert(timer)).task.blockedByPolicy);
            const switched = yield* service.upsert(
              yield* webhookTaskInput({ schedule: { type: "interval", everyMs: 3_600_000 } }),
            );
            assert.isUndefined(switched.task.blockedByPolicy);
          }),
        {
          sql,
          policy: {
            schemaVersion: 1,
            organization: "Example Corp",
            limits: { webhookTasks: false },
          },
        },
      );
    }),
  ),
);
it.effect("logs but does not run deliveries to a disabled task, and refuses run now", () =>
  withService(({ service, launches }) =>
    Effect.gen(function* () {
      const { task } = yield* service.upsert(yield* webhookTaskInput({ enabled: false }));
      assert.equal((yield* service.triggerWebhook(requestFor(task)))._tag, "disabled");
      assert.equal(yield* Queue.size(launches), 0);
      const runNow = yield* service.runNow({ id: task.id }).pipe(Effect.flip);
      assert.equal(runNow.message, "Webhook tasks run when their URL receives a request.");
    }),
  ),
);
it.effect("keeps credential headers and query values out of the delivery log", () =>
  withService(({ service }) =>
    Effect.gen(function* () {
      const { task } = yield* service.upsert(yield* webhookTaskInput({ enabled: false }));
      yield* service.triggerWebhook(
        requestFor(task, {
          query: "page=2&api_key=k",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer sender-token",
            "x-webhook-key": "k",
            "x-github-event": "push",
          },
        }),
      );
      const [summary] = (yield* service.listWebhookDeliveries({
        id: task.id,
        acceptAnyOutcome: true,
      })).deliveries;
      const { delivery } = yield* service.getWebhookDelivery({
        id: task.id,
        deliveryId: summary!.id,
      });
      assert.equal(delivery.query, "page=2&api_key=[redacted]");
      assert.equal(delivery.headers.authorization, "[redacted]");
      assert.equal(delivery.headers["x-webhook-key"], "[redacted]");
      assert.equal(delivery.headers["x-github-event"], "push");
    }),
  ),
);

const githubSignature = (secret: string) =>
  `sha256=${NodeCrypto.createHmac("sha256", secret).update(pullRequestBody).digest("hex")}`;

it.effect("a signature can take the user's secret by ref, which works only once", () =>
  withService(({ service, launches, secretsByRef }) =>
    Effect.gen(function* () {
      secretsByRef.set("secret-ref:00000000000000000000000000000001", "github-secret");
      const githubSchedule = (secretRef: string) => ({
        type: "webhook",
        signature: { header: "x-hub-signature-256", encoding: "hex", prefix: "sha256=", secretRef },
      });
      const { task } = yield* service.upsert(
        yield* webhookTaskInput({
          schedule: githubSchedule("secret-ref:00000000000000000000000000000001"),
        }),
      );
      assert.isTrue(task.webhook!.hasSecret);
      const signed = yield* service.triggerWebhook(
        requestFor(task, {
          headers: {
            "content-type": "application/json",
            "x-hub-signature-256": githubSignature("github-secret"),
          },
        }),
      );
      assert.equal(signed._tag, "accepted");
      yield* Queue.take(launches);

      const reused = yield* service
        .upsert(
          yield* webhookTaskInput({
            id: "scheduled-task:other",
            schedule: githubSchedule("secret-ref:00000000000000000000000000000001"),
          }),
        )
        .pipe(Effect.flip);
      assert.include(reused.message, "already used");
    }),
  ),
);
it.effect("refuses a max delivery age but saves the null that older clients send", () =>
  withService(({ service }) =>
    Effect.gen(function* () {
      const failure = yield* service
        .upsert(
          yield* webhookTaskInput({ schedule: { type: "webhook", maxDeliveryAgeMinutes: 90 } }),
        )
        .pipe(Effect.flip);
      assert.include(failure.message, "no longer supported");
      const { task } = yield* service.upsert(
        yield* webhookTaskInput({ schedule: { type: "webhook", maxDeliveryAgeMinutes: null } }),
      );
      assert.deepEqual(task.schedule, { type: "webhook", signature: null });
    }),
  ),
);
it.effect("dedupes replay keys per task, persists them, and expires them after seven days", () =>
  withService(
    ({ service, launches, sql }) =>
      Effect.gen(function* () {
        const schedule = { type: "webhook", dedupe: { replayKey: "{{headers.delivery-id}}" } };
        const { task } = yield* service.upsert(yield* webhookTaskInput({ schedule }));
        const request = requestFor(task, { headers: { "delivery-id": "A" } });
        const first = yield* service.triggerWebhook(request);
        assert.equal(first._tag === "accepted" && first.outcome, "accepted");
        yield* Queue.take(launches);
        const replay = yield* service.triggerWebhook(request);
        assert.equal(replay._tag === "accepted" && replay.outcome, "duplicate");
        assert.equal(yield* Queue.size(launches), 0);
        const other = yield* service.upsert(
          yield* webhookTaskInput({ id: "scheduled-task:other", schedule }),
        );
        yield* service.triggerWebhook(requestFor(other.task, { headers: request.headers }));
        yield* Queue.take(launches);
        yield* withService(
          ({ service: restarted }) =>
            Effect.gen(function* () {
              const replay = yield* restarted.triggerWebhook(request);
              assert.equal(replay._tag === "accepted" && replay.outcome, "duplicate");
            }),
          { sql, workers: new Map() },
        );
        yield* TestClock.adjust("7 days");
        const expired = yield* service.triggerWebhook(request);
        assert.equal(expired._tag === "accepted" && expired.outcome, "accepted");
        yield* Queue.take(launches);
        assert.include(
          (yield* service.listWebhookDeliveries({
            id: task.id,
            acceptAnyOutcome: true,
          })).deliveries.map((d) => d.outcome),
          "duplicate",
        );
      }),
    { workers: new Map() },
  ),
);
it.effect("recovers a persisted coalescing window after restarting the service", () => {
  const workers = new Map<string, Effect.Effect<void>>();
  return withService(
    ({ service, sql }) =>
      Effect.gen(function* () {
        const { task } = yield* service.upsert(
          yield* webhookTaskInput({
            schedule: {
              type: "webhook",
              dedupe: { coalesceKey: "{{headers.content-type}}", coalesceWindowSeconds: 10 },
            },
          }),
        );
        yield* service.triggerWebhook(requestFor(task));
        yield* TestClock.adjust("4 seconds");
        const restartedWorkers = new Map<string, Effect.Effect<void>>();
        yield* withService(
          ({ launches }) =>
            Effect.gen(function* () {
              yield* restartedWorkers.get("webhook-coalescing")!;
              assert.equal(yield* Queue.size(launches), 0);
              yield* TestClock.adjust("6 seconds");
              yield* restartedWorkers.get("webhook-coalescing")!;
              yield* Queue.take(launches);
              yield* restartedWorkers.get("webhook-coalescing")!;
              assert.equal(yield* Queue.size(launches), 0);
              assert.equal((yield* sql`SELECT * FROM scheduled_task_webhook_pending`).length, 0);
            }),
          { sql, workers: restartedWorkers },
        );
      }),
    { workers },
  );
});
it.effect("queue-full deliveries release replay keys so a later retry runs", () =>
  Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    yield* withService(
      ({ service, launches }) =>
        Effect.gen(function* () {
          const { task } = yield* service.upsert(
            yield* webhookTaskInput({
              schedule: { type: "webhook", dedupe: { replayKey: "{{headers.delivery-id}}" } },
            }),
          );
          const request = (i: number) =>
            requestFor(task, { headers: { "delivery-id": String(i) } });
          for (let i = 0; i < 20; i++) yield* service.triggerWebhook(request(i));
          yield* Queue.take(launches);
          const full = yield* service.triggerWebhook(request(20));
          assert.equal(full._tag === "rate_limited" && full.outcome, "queue_full");
          yield* Deferred.succeed(gate, undefined);
          for (let i = 1; i < 20; i++) yield* Queue.take(launches);
          const retry = yield* service.triggerWebhook(request(20));
          assert.equal(retry._tag === "accepted" && retry.outcome, "accepted");
          yield* Queue.take(launches);
        }),
      { gate },
    );
  }),
);
it.effect("guards bad-signature floods separately from valid run admission", () =>
  withService(({ service, sql }) =>
    Effect.gen(function* () {
      const { task } = yield* service.upsert(
        yield* webhookTaskInput({
          schedule: {
            type: "webhook",
            signature: { header: "signature", encoding: "hex", prefix: "", secret: "secret" },
          },
        }),
      );
      const results = yield* Effect.forEach(Array.from({ length: 75 }), () =>
        service.triggerWebhook(requestFor(task)),
      );
      assert.equal(results.filter((result) => result._tag === "rejected_signature").length, 60);
      assert.equal(results.filter((result) => result._tag === "rate_limited").length, 15);
      assert.equal((yield* sql`SELECT * FROM scheduled_task_webhook_deliveries`).length, 51);
    }),
  ),
);
it.effect("start failures release replay keys for redelivery", () =>
  withService(
    ({ service, sql, launches }) =>
      Effect.gen(function* () {
        const { task } = yield* service.upsert(
          yield* webhookTaskInput({
            schedule: { type: "webhook", dedupe: { replayKey: "{{body}}" } },
          }),
        );
        const request = requestFor(task);
        yield* waitForSpan(
          service.triggerWebhook(request),
          "ScheduledTaskService.runWebhookDelivery",
        );
        yield* Queue.take(launches);
        assert.equal((yield* sql`SELECT * FROM scheduled_task_webhook_replay_keys`).length, 0);
        assert.equal((yield* service.list()).tasks[0]!.lastRunError, "injected start failure");
        const retry = yield* waitForSpan(
          service.triggerWebhook(request),
          "ScheduledTaskService.runWebhookDelivery",
        );
        assert.equal(retry._tag === "accepted" && retry.outcome, "accepted");
        yield* Queue.take(launches);
        assert.equal((yield* service.list()).tasks[0]!.lastRunStatus, "succeeded");
      }),
    { failLaunches: { remaining: 1 } },
  ),
);
it.effect("main retention keeps fifty runs and preserves filtered and dedupe buckets", () =>
  withService(({ service, sql, launches }) =>
    Effect.gen(function* () {
      const { task } = yield* service.upsert(yield* webhookTaskInput());
      yield* service.triggerWebhook(requestFor(task));
      yield* Queue.take(launches);
      for (const outcome of ["filtered", "duplicate"]) {
        yield* sql`WITH RECURSIVE n(value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM n WHERE value < 20)
        INSERT INTO scheduled_task_webhook_deliveries
        SELECT ${outcome} || n.value, d.task_id, d.received_at, d.method, d.query, d.headers_json, d.body,
          d.body_bytes, d.body_truncated, ${outcome}, d.signature_verified, d.missing_fields_json, d.rendered_prompt, d.error
        FROM n CROSS JOIN (SELECT * FROM scheduled_task_webhook_deliveries WHERE outcome = 'accepted' LIMIT 1) d`;
      }
      for (let i = 0; i < 59; i++) {
        assert.equal((yield* service.triggerWebhook(requestFor(task)))._tag, "accepted");
        yield* Queue.take(launches);
      }
      const counts = yield* sql<{
        outcome: string;
        count: number;
      }>`SELECT outcome, COUNT(*) AS count FROM scheduled_task_webhook_deliveries GROUP BY outcome ORDER BY outcome`;
      assert.deepEqual(counts, [
        { outcome: "accepted", count: 50 },
        { outcome: "duplicate", count: 20 },
        { outcome: "filtered", count: 20 },
      ]);
    }),
  ),
);
it.effect("checks filters after the signature, and runs only matching deliveries", () =>
  withService(({ service, launches }) =>
    Effect.gen(function* () {
      const { task } = yield* service.upsert(
        yield* webhookTaskInput({
          schedule: {
            type: "webhook",
            signature: {
              header: "x-hub-signature-256",
              encoding: "hex",
              prefix: "sha256=",
              secret: "s3cret",
            },
            filters: [
              { path: "headers.x-github-event", op: "equals", value: "pull_request" },
              { path: "body.action", op: "in", value: ["opened", "reopened"] },
            ],
          },
        }),
      );
      const delivery = (
        event: string,
        action: string,
        options: { readonly signed?: boolean } = {},
      ) => {
        const body = new TextEncoder().encode(
          JSON.stringify({ action, pull_request: { url: "https://github.com/org/repo/pull/45" } }),
        );
        const signature = `sha256=${NodeCrypto.createHmac("sha256", "s3cret").update(body).digest("hex")}`;
        return requestFor(task, {
          headers: {
            "content-type": "application/json",
            "x-github-event": event,
            ...(options.signed === false ? {} : { "x-hub-signature-256": signature }),
          },
          body,
          bodyText: new TextDecoder().decode(body),
        });
      };

      // A request failing a filter is still refused first for its signature.
      const unsigned = yield* service.triggerWebhook(delivery("push", "opened", { signed: false }));
      assert.equal(unsigned._tag, "rejected_signature");

      const wrongEvent = yield* service.triggerWebhook(delivery("push", "opened"));
      const wrongAction = yield* service.triggerWebhook(delivery("pull_request", "closed"));
      assert.deepInclude(wrongEvent, { _tag: "accepted", outcome: "filtered" });
      assert.deepInclude(wrongAction, { _tag: "accepted", outcome: "filtered" });
      assert.equal(yield* Queue.size(launches), 0);
      const [listed] = (yield* service.list()).tasks;
      assert.equal(listed?.runCount, 0);
      assert.equal(listed?.lastRunStatus, "never");

      const matched = yield* service.triggerWebhook(delivery("pull_request", "opened"));
      assert.deepInclude(matched, { _tag: "accepted", outcome: "accepted" });
      assert.include((yield* Queue.take(launches)).initialMessage?.text ?? "", "pull/45");

      const deliveries = (yield* service.listWebhookDeliveries({
        id: task.id,
        acceptAnyOutcome: true,
      })).deliveries;
      const filtered = deliveries
        .filter((entry) => entry.outcome === "filtered")
        .map((entry) => [entry.signatureVerified, entry.error]);
      assert.sameDeepMembers(filtered, [
        [true, "Filter 1 (headers.x-github-event) did not match."],
        [true, "Filter 2 (body.action) did not match."],
      ]);
    }),
  ),
);

const keyed = (key: string) => ({ "content-type": "application/json", "idempotency-key": key });

/** The claim id a caller key takes for a task, as a stopped server would have left it. */
const keyHash = (taskId: string, key: string) =>
  NodeCrypto.createHash("sha256").update(`${taskId}\n${key}`).digest("hex");

const claimCount = (sql: SqlClient.SqlClient) =>
  sql<{ n: number }>`SELECT COUNT(*) AS n FROM scheduled_task_webhook_relay_deliveries`.pipe(
    Effect.map((rows) => Number(rows[0]?.n ?? 0)),
  );

it.effect("runs a retried caller key once and a new key again", () =>
  withService(({ service, launches }) =>
    Effect.gen(function* () {
      const { task } = yield* service.upsert(yield* webhookTaskInput());
      const first = yield* service.triggerWebhook(requestFor(task, { headers: keyed("job-1") }));
      assert.equal(first._tag, "accepted");
      assert.equal(first._tag === "accepted" ? first.outcome : "", "accepted");
      yield* Queue.take(launches);

      const retried = yield* service.triggerWebhook(
        requestFor(task, { headers: keyed(" job-1 ") }),
      );
      assert.deepEqual(retried, { ...first, outcome: "duplicate" } as typeof retried);
      assert.equal(yield* Queue.size(launches), 0);

      const other = yield* service.triggerWebhook(requestFor(task, { headers: keyed("job-2") }));
      assert.equal(other._tag === "accepted" ? other.outcome : "", "accepted");
      assert.notEqual(
        other._tag === "accepted" ? other.deliveryId : "",
        first._tag === "accepted" ? first.deliveryId : "",
      );
      yield* Queue.take(launches);
      assert.equal(yield* Queue.size(launches), 0);
      assert.equal((yield* service.listWebhookDeliveries({ id: task.id })).deliveries.length, 2);
    }),
  ),
);
it.effect("scopes a caller key to its task", () =>
  withService(({ service, launches }) =>
    Effect.gen(function* () {
      const { task } = yield* service.upsert(yield* webhookTaskInput());
      const { task: other } = yield* service.upsert(
        yield* webhookTaskInput({ id: "scheduled-task:other" }),
      );
      const a = yield* service.triggerWebhook(requestFor(task, { headers: keyed("same") }));
      const b = yield* service.triggerWebhook(requestFor(other, { headers: keyed("same") }));
      assert.equal(a._tag === "accepted" ? a.outcome : "", "accepted");
      assert.equal(b._tag === "accepted" ? b.outcome : "", "accepted");
      yield* Queue.take(launches);
      yield* Queue.take(launches);
    }),
  ),
);
it.effect("concurrent requests with one caller key start one run", () =>
  withService(({ service, launches }) =>
    Effect.gen(function* () {
      const { task } = yield* service.upsert(yield* webhookTaskInput());
      const results = yield* Effect.all(
        Array.from({ length: 5 }, () =>
          service.triggerWebhook(requestFor(task, { headers: keyed("race") })),
        ),
        { concurrency: "unbounded" },
      );
      const outcomes = results.map((result) => (result._tag === "accepted" ? result.outcome : ""));
      assert.equal(outcomes.filter((outcome) => outcome === "accepted").length, 1);
      assert.equal(outcomes.filter((outcome) => outcome === "duplicate").length, 4);
      assert.equal(
        new Set(results.map((result) => (result._tag === "accepted" ? result.deliveryId : "")))
          .size,
        1,
      );
      yield* Queue.take(launches);
      assert.equal(yield* Queue.size(launches), 0);
    }),
  ),
);
it.effect("a caller key stays claimed across a restart and is trimmed after 48 hours", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // Two services over one database, as before and after a restart.
    const first = yield* withServiceOn(sql, ({ service, launches }) =>
      Effect.gen(function* () {
        const { task } = yield* service.upsert(yield* webhookTaskInput());
        const result = yield* service.triggerWebhook(requestFor(task, { headers: keyed("boot") }));
        yield* Queue.take(launches);
        yield* service.awaitWebhookDeliveries;
        return { task, result };
      }),
    );
    yield* withServiceOn(sql, ({ service, launches }) =>
      Effect.gen(function* () {
        const replay = yield* service.triggerWebhook(
          requestFor(first.task, { headers: keyed("boot") }),
        );
        assert.deepEqual(replay, { ...first.result, outcome: "duplicate" } as typeof replay);
        assert.equal(yield* Queue.size(launches), 0);

        // Past the retention window the next claim trims the old one.
        yield* TestClock.adjust("49 hours");
        const later = yield* service.triggerWebhook(
          requestFor(first.task, { headers: keyed("other") }),
        );
        assert.equal(later._tag === "accepted" ? later.outcome : "", "accepted");
        yield* Queue.take(launches);
        yield* service.awaitWebhookDeliveries;
        // Only the new key's claim and its finished marker remain.
        assert.equal(yield* claimCount(sql), 2);
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
it.effect("an invalid caller key is refused without running or claiming", () =>
  withService(({ sql, service, launches }) =>
    Effect.gen(function* () {
      const { task } = yield* service.upsert(yield* webhookTaskInput());
      for (const key of ["", "   ", "has space", "tab\tkey", "caf\u00e9", "x".repeat(201)]) {
        const result = yield* service.triggerWebhook(requestFor(task, { headers: keyed(key) }));
        assert.equal(result._tag, "invalid_idempotency_key");
      }
      assert.equal(yield* Queue.size(launches), 0);
      assert.equal(yield* claimCount(sql), 0);
      assert.equal((yield* service.listWebhookDeliveries({ id: task.id })).deliveries.length, 0);
      const longest = yield* service.triggerWebhook(
        requestFor(task, { headers: keyed("x".repeat(200)) }),
      );
      assert.equal(longest._tag, "accepted");
    }),
  ),
);
it.effect("a rejected or paused request does not burn the caller key", () =>
  withService(({ sql, service, launches }) =>
    Effect.gen(function* () {
      const { task } = yield* service.upsert(
        yield* webhookTaskInput({
          schedule: {
            type: "webhook",
            signature: {
              header: "x-hub-signature-256",
              encoding: "hex",
              prefix: "sha256=",
              secret: "github-secret",
            },
          },
        }),
      );
      const unsigned = yield* service.triggerWebhook(requestFor(task, { headers: keyed("burn") }));
      assert.equal(unsigned._tag, "rejected_signature");
      assert.equal(yield* claimCount(sql), 0);

      yield* service.setEnabled({ id: task.id, enabled: false });
      const signed = {
        ...keyed("burn"),
        "x-hub-signature-256": signatureFor("github-secret"),
      };
      const paused = yield* service.triggerWebhook(requestFor(task, { headers: signed }));
      assert.equal(paused._tag, "disabled");
      assert.equal(yield* claimCount(sql), 0);

      yield* service.setEnabled({ id: task.id, enabled: true });
      const ran = yield* service.triggerWebhook(requestFor(task, { headers: signed }));
      assert.equal(ran._tag === "accepted" ? ran.outcome : "", "accepted");
      yield* Queue.take(launches);
    }),
  ),
);
it.effect("a rate-limited keyed request leaves the key free for a later retry", () =>
  withService(({ sql, service, launches }) =>
    Effect.gen(function* () {
      const { task } = yield* service.upsert(yield* webhookTaskInput({ enabled: false }));
      yield* Effect.forEach(Array.from({ length: 60 }), () =>
        service.triggerWebhook(requestFor(task)),
      );
      const limited = yield* service.triggerWebhook(requestFor(task, { headers: keyed("later") }));
      assert.equal(limited._tag, "rate_limited");
      assert.equal(yield* claimCount(sql), 0);
      yield* service.upsert(yield* webhookTaskInput());
      yield* TestClock.adjust("61 seconds");
      const retried = yield* service.triggerWebhook(requestFor(task, { headers: keyed("later") }));
      assert.equal(retried._tag === "accepted" ? retried.outcome : "", "accepted");
      yield* Queue.take(launches);
    }),
  ),
);
it.effect("a full queue releases the caller key so the retry can run", () =>
  Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    yield* withService(
      ({ service, launches }) =>
        Effect.gen(function* () {
          const { task } = yield* service.upsert(yield* webhookTaskInput());
          // Fill the task's queue; the first launch holds at the gate.
          const filled = yield* Effect.forEach(Array.from({ length: 20 }), (_, index) =>
            service.triggerWebhook(requestFor(task, { headers: keyed(`fill-${index}`) })),
          );
          assert.isTrue(filled.every((result) => result._tag === "accepted"));
          const refused = yield* service.triggerWebhook(
            requestFor(task, { headers: keyed("overflow") }),
          );
          assert.equal(refused._tag === "rate_limited" ? refused.outcome : "", "queue_full");
          yield* Queue.take(launches);
          yield* Deferred.succeed(gate, undefined);
          yield* Effect.forEach(Array.from({ length: 19 }), () => Queue.take(launches));
          const retried = yield* service.triggerWebhook(
            requestFor(task, { headers: keyed("overflow") }),
          );
          assert.equal(retried._tag === "accepted" ? retried.outcome : "", "accepted");
          yield* Queue.take(launches);
        }),
      { gate },
    );
  }),
);

const pullRequestFilterInput = () =>
  webhookTaskInput({
    schedule: {
      type: "webhook",
      filters: [{ path: "headers.x-github-event", op: "equals", value: "pull_request" }],
    },
  });

it.effect("a filtered keyed delivery releases its claim, so a redelivery is evaluated again", () =>
  withService(({ service, launches }) =>
    Effect.gen(function* () {
      const { task } = yield* service.upsert(yield* pullRequestFilterInput());
      const held = (event: string) => ({
        headers: { ...keyed("filtered"), "x-github-event": event },
      });
      const first = yield* service.triggerWebhook(requestFor(task, held("push")));
      const again = yield* service.triggerWebhook(requestFor(task, held("push")));
      assert.deepInclude(first, { _tag: "accepted", outcome: "filtered" });
      assert.deepInclude(again, { _tag: "accepted", outcome: "filtered" });
      const ran = yield* service.triggerWebhook(requestFor(task, held("pull_request")));
      assert.deepInclude(ran, { _tag: "accepted", outcome: "accepted" });
      yield* Queue.take(launches);
      const replayed = yield* service.triggerWebhook(requestFor(task, held("pull_request")));
      assert.deepInclude(replayed, { _tag: "accepted", outcome: "duplicate" });
    }),
  ),
);
it.effect("a keyed delivery a stopped server claimed but never ran runs on the next retry", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const task = yield* withServiceOn(sql, ({ service }) =>
      Effect.map(Effect.flatMap(webhookTaskInput(), service.upsert), (upserted) => upserted.task),
    );
    // The previous server committed the claim, then exited before the run started.
    const hash = keyHash(task.id, "lost");
    yield* sql`
      INSERT INTO scheduled_task_webhook_relay_deliveries (relay_delivery_id, task_id, seen_at)
      VALUES (${`idempotency:${hash}`}, ${task.id}, ${"1970-01-01T00:00:00.000Z"})
    `;
    yield* withServiceOn(sql, ({ service, launches }) =>
      Effect.gen(function* () {
        const retried = yield* service.triggerWebhook(requestFor(task, { headers: keyed("lost") }));
        assert.deepEqual(retried, {
          _tag: "accepted",
          deliveryId: `delivery:key:${hash}`,
          outcome: "accepted",
        } as typeof retried);
        const launch = yield* Queue.take(launches);
        assert.equal(launch.commandId, `scheduled-task:${task.id}:webhook:delivery:key:${hash}`);
        yield* service.awaitWebhookDeliveries;

        // Finished now: the next retry is a duplicate and starts nothing.
        const again = yield* service.triggerWebhook(requestFor(task, { headers: keyed("lost") }));
        assert.equal(again._tag === "accepted" ? again.outcome : "", "duplicate");
        assert.equal(yield* Queue.size(launches), 0);
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
it.effect(
  "a keyed run dispatched just before the server stopped is retried under the same command id",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const first = yield* withServiceOn(sql, ({ service, launches }) =>
        Effect.gen(function* () {
          const { task } = yield* service.upsert(yield* webhookTaskInput());
          yield* service.triggerWebhook(requestFor(task, { headers: keyed("edge") }));
          const launch = yield* Queue.take(launches);
          yield* service.awaitWebhookDeliveries;
          return { task, launch };
        }),
      );
      // The run was dispatched, but the server stopped before marking it finished.
      yield* sql`
        DELETE FROM scheduled_task_webhook_relay_deliveries
        WHERE relay_delivery_id = ${`idempotency-done:${keyHash(first.task.id, "edge")}`}
      `;
      yield* withServiceOn(sql, ({ service, launches }) =>
        Effect.gen(function* () {
          yield* service.triggerWebhook(requestFor(first.task, { headers: keyed("edge") }));
          // The same command id, which the orchestrator's receipts turn into a no-op.
          const replay = yield* Queue.take(launches);
          assert.equal(replay.commandId, first.launch.commandId);
          assert.equal(replay.initialMessage?.messageId, first.launch.initialMessage?.messageId);
          yield* service.awaitWebhookDeliveries;
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

const CLEANUP_DAY_MS = 86_400_000;

it.effect("an archived webhook keeps its URL and accepts deliveries again once restored", () =>
  withService(
    ({ service, launches }) =>
      Effect.gen(function* () {
        const { task } = yield* service.upsert(yield* webhookTaskInput());
        yield* TestClock.adjust(29 * CLEANUP_DAY_MS);
        yield* service.cleanupStale();
        assert.isUndefined((yield* service.list()).tasks[0]?.archivedAt);
        yield* TestClock.adjust(CLEANUP_DAY_MS);
        yield* service.cleanupStale();
        const [archived] = (yield* service.list()).tasks;
        assert.equal(archived?.archiveReason, "webhook_unused");
        assert.isFalse(archived?.enabled);
        assert.equal(archived?.webhook?.path, task.webhook?.path);
        assert.equal((yield* service.triggerWebhook(requestFor(task)))._tag, "disabled");

        const restored = yield* service.setEnabled({ id: task.id, enabled: true });
        assert.isUndefined(restored.task.archivedAt);
        assert.equal(restored.task.webhook?.path, task.webhook?.path);
        assert.equal((yield* service.triggerWebhook(requestFor(task)))._tag, "accepted");
        yield* Queue.take(launches);
      }),
    { workers: new Map() },
  ),
);
it.effect("deletes an archived task and its deliveries 30 days after archiving it", () =>
  withService(
    ({ service, sql }) =>
      Effect.gen(function* () {
        const { task } = yield* service.upsert(yield* webhookTaskInput({ enabled: false }));
        // A rejected delivery restarts the unused-webhook clock.
        yield* TestClock.adjust(20 * CLEANUP_DAY_MS);
        assert.equal((yield* service.triggerWebhook(requestFor(task)))._tag, "disabled");
        yield* TestClock.adjust(20 * CLEANUP_DAY_MS);
        yield* service.cleanupStale();
        assert.isUndefined((yield* service.list()).tasks[0]?.archivedAt);
        yield* TestClock.adjust(10 * CLEANUP_DAY_MS);
        yield* service.cleanupStale();
        assert.equal((yield* service.list()).tasks[0]?.archiveReason, "webhook_unused");

        yield* TestClock.adjust(30 * CLEANUP_DAY_MS - 1);
        yield* service.cleanupStale();
        assert.equal((yield* service.list()).tasks.length, 1);
        yield* TestClock.adjust(1);
        yield* service.cleanupStale();
        assert.equal((yield* service.list()).tasks.length, 0);
        const deliveries = yield* sql`
        SELECT 1 FROM scheduled_task_webhook_deliveries WHERE task_id = ${task.id}
      `;
        assert.equal(deliveries.length, 0);
      }),
    { workers: new Map() },
  ),
);
it.effect("a webhook restored while the sweep is about to delete it still runs its delivery", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const sweepPaused = yield* Deferred.make<void>();
    const resumeSweep = yield* Deferred.make<void>();
    let pauseNextTransaction = false;
    // The delete is the sweep's only transaction, so this pauses it right before deleting.
    const pausingSql = new Proxy(sql, {
      get(target, key, receiver) {
        if (key !== "withTransaction") return Reflect.get(target, key, receiver);
        return <A, E, R>(work: Effect.Effect<A, E, R>) =>
          Effect.gen(function* () {
            if (pauseNextTransaction) {
              pauseNextTransaction = false;
              yield* Deferred.succeed(sweepPaused, undefined);
              yield* Deferred.await(resumeSweep);
            }
            return yield* sql.withTransaction(work);
          });
      },
    });
    yield* withServiceOn(
      pausingSql,
      ({ service, launches }) =>
        Effect.gen(function* () {
          const { task } = yield* service.upsert(yield* webhookTaskInput({ enabled: false }));
          yield* TestClock.adjust(30 * CLEANUP_DAY_MS);
          yield* service.cleanupStale();
          assert.equal((yield* service.list()).tasks[0]?.archiveReason, "webhook_unused");
          yield* TestClock.adjust(30 * CLEANUP_DAY_MS);
          pauseNextTransaction = true;
          const sweep = yield* service.cleanupStale().pipe(Effect.forkChild);
          yield* Deferred.await(sweepPaused);

          yield* service.setEnabled({ id: task.id, enabled: true });
          assert.equal((yield* service.triggerWebhook(requestFor(task)))._tag, "accepted");
          yield* service.awaitWebhookDeliveries;
          assert.equal(yield* Queue.size(launches), 1);
          yield* Deferred.succeed(resumeSweep, undefined);
          yield* Fiber.join(sweep);
          assert.equal((yield* service.list()).tasks.length, 1);
        }),
      { workers: new Map() },
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a delivery queued behind a run does not start once the task is paused", () =>
  Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    const deliveryReleased = yield* Deferred.make<void>();
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        const end = span.end.bind(span);
        span.end = (...args) => {
          end(...args);
          if (span.name === "ScheduledTaskService.releaseFailedDelivery") {
            Deferred.doneUnsafe(deliveryReleased, Effect.void);
          }
        };
        return span;
      },
    });
    yield* withService(
      ({ service, launches }) =>
        Effect.gen(function* () {
          const { task } = yield* service.upsert(yield* webhookTaskInput());
          yield* service.triggerWebhook(requestFor(task));
          const queued = yield* service.triggerWebhook(requestFor(task));
          yield* Queue.take(launches);
          yield* service.setEnabled({ id: task.id, enabled: false });
          yield* Deferred.succeed(gate, undefined);
          const deliveryId = queued._tag === "accepted" ? queued.deliveryId : undefined;
          yield* Deferred.await(deliveryReleased);
          const delivery = (yield* service.getWebhookDelivery({
            id: task.id,
            deliveryId: deliveryId!,
          })).delivery;
          assert.equal(delivery.outcome, "dispatch_failed");
          assert.equal(delivery.error, "The task was paused before this delivery ran.");
          assert.equal(yield* Queue.size(launches), 0);
        }),
      { gate },
    ).pipe(Effect.withTracer(tracer));
  }),
);

it.effect("failed windows release every member's replay key", () => {
  const workers = new Map<string, Effect.Effect<void>>();
  return withService(
    ({ service, sql, launches }) =>
      Effect.gen(function* () {
        const { task } = yield* service.upsert(
          yield* webhookTaskInput({
            prompt: "{{body.value}}",
            schedule: {
              type: "webhook",
              dedupe: {
                replayKey: "{{headers.delivery-id}}",
                coalesceKey: "{{body.group}}",
                coalesceWindowSeconds: 10,
              },
            },
          }),
        );
        const request = (id: string) => {
          const bodyText = JSON.stringify({ group: "same", value: id });
          return requestFor(task, {
            bodyText,
            body: new TextEncoder().encode(bodyText),
            headers: { "delivery-id": id },
          });
        };
        yield* service.triggerWebhook(request("A"));
        for (let i = 0; i < 12; i++) yield* service.triggerWebhook(request(`B${i}`));
        yield* TestClock.adjust("10 seconds");
        yield* drainPendingDispatch(workers);
        yield* Queue.take(launches);
        assert.equal((yield* sql`SELECT 1 FROM scheduled_task_webhook_replay_keys`).length, 0);
        const retry = yield* service.triggerWebhook(request("B11"));
        assert.equal(retry._tag === "accepted" && retry.outcome, "accepted");
        yield* TestClock.adjust("10 seconds");
        yield* drainPendingDispatch(workers);
        assert.include((yield* Queue.take(launches)).initialMessage!.text, "B11");
        assert.equal((yield* service.list()).tasks[0]!.runCount, 2);
      }),
    { workers, failLaunches: { remaining: 1 } },
  );
});

it.effect("coalesces 3 deliveries into one run with the latest body, headers and query", () => {
  const count = 3;
  const workers = new Map<string, Effect.Effect<void>>();
  return withService(
    ({ service, launches }) =>
      Effect.gen(function* () {
        const { task } = yield* service.upsert(
          yield* webhookTaskInput({
            prompt: "{{body.value}} {{headers.version}} {{query.version}}",
            schedule: {
              type: "webhook",
              dedupe: { coalesceKey: "{{body.key}}", coalesceWindowSeconds: 10 },
            },
          }),
        );
        for (let value = 1; value <= count; value++) {
          const bodyText = JSON.stringify({ key: "B", value });
          yield* service.triggerWebhook(
            requestFor(task, {
              bodyText,
              body: new TextEncoder().encode(bodyText),
              headers: { version: String(value) },
              query: `version=${value}`,
            }),
          );
          if (value < count) yield* TestClock.adjust("2 seconds");
        }
        const owner = (yield* service.listWebhookDeliveries({
          id: task.id,
          acceptAnyOutcome: true,
        })).deliveries.find((delivery) => delivery.outcome === "accepted")!;
        assert.isTrue(owner.pendingWindow);
        const beforeDispatch = (yield* service.getWebhookDelivery({
          id: task.id,
          deliveryId: owner.id,
          acceptAnyOutcome: true,
        })).delivery;
        assert.isTrue(beforeDispatch.pendingWindow);
        assert.equal(beforeDispatch.body, JSON.stringify({ key: "B", value: count }));
        assert.equal(beforeDispatch.headers.version, String(count));
        assert.equal(beforeDispatch.query, `version=${count}`);
        assert.equal(
          beforeDispatch.bodyBytes,
          new TextEncoder().encode(beforeDispatch.body).byteLength,
        );
        assert.equal(yield* Queue.size(launches), 0);
        yield* workers.get("webhook-coalescing")!;
        assert.equal(yield* Queue.size(launches), 0);
        yield* TestClock.adjust("6 seconds");
        yield* workers.get("webhook-coalescing")!;
        const launched = yield* Queue.take(launches);
        assert.equal(
          (launched.initialMessage!.text.match(new RegExp(`>${count}<`, "g")) ?? []).length,
          3,
        );
        yield* workers.get("webhook-coalescing")!;
        assert.equal(yield* Queue.size(launches), 0);
        const outcomes = (yield* service.listWebhookDeliveries({
          id: task.id,
          acceptAnyOutcome: true,
        })).deliveries.map((d) => d.outcome);
        const afterDispatch = (yield* service.getWebhookDelivery({
          id: task.id,
          deliveryId: owner.id,
          acceptAnyOutcome: true,
        })).delivery;
        assert.isFalse(afterDispatch.pendingWindow);
        assert.equal(afterDispatch.body, beforeDispatch.body);
        assert.include(afterDispatch.renderedPrompt!, `>${count}<`);
        assert.equal(outcomes.filter((o) => o === "accepted").length, 1);
        assert.equal(outcomes.filter((o) => o === "coalesced").length, count - 1);
      }),
    { workers },
  );
});

it.effect("counts a failed persisted webhook only once when release is retried", () => {
  const workers = new Map<string, Effect.Effect<void>>();
  return withService(
    ({ service, sql, launches }) =>
      Effect.gen(function* () {
        const { task } = yield* service.upsert(
          yield* webhookTaskInput({
            schedule: {
              type: "webhook",
              dedupe: { coalesceKey: "{{headers.content-type}}", coalesceWindowSeconds: 10 },
            },
          }),
        );
        yield* service.triggerWebhook(requestFor(task));
        yield* sql`CREATE TRIGGER fail_release BEFORE UPDATE OF last_run_status ON scheduled_tasks
          WHEN OLD.last_run_status = 'running'
          BEGIN SELECT RAISE(ABORT, 'disk full'); END`;
        yield* TestClock.adjust("11 seconds");
        yield* waitForSpan(
          workers.get("webhook-coalescing")!,
          "ScheduledTaskService.dispatchPendingWebhook",
        );
        yield* Queue.take(launches);
        assert.equal((yield* service.list()).tasks[0]!.runCount, 1);
        yield* sql`DROP TRIGGER fail_release`;
        yield* workers.get("scheduled-tasks")!;
        const [recovered] = (yield* service.list()).tasks;
        assert.equal(recovered?.lastRunStatus, "failed");
        assert.equal(recovered?.runCount, 1);
        assert.equal(yield* Queue.size(launches), 0);
      }),
    { workers, failLaunches: { remaining: 1 } },
  );
});

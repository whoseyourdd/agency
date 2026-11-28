import { AgencyError, TICKET_ID_PATTERN, archiveRun, type NewTicket } from "agency-core";
import type { AgencyContext, ToolDefinition, ToolEditor } from "./host.js";
import type { AgencyRuntime } from "./runtime.js";

const TICKET_ID = {
  type: "string",
  pattern: "^/?(feat|fix|chore|refactor|docs)-[a-z0-9][a-z0-9-]*$",
  description: "Ticket id such as feat-login-endpoint, fix-cookie-parser, docs-readme",
};
const STRING = { type: "string" };
const STRINGS = { type: "array", items: { type: "string" } };

function object(properties: Record<string, unknown>, required: string[] = []) {
  return { type: "object", properties, required, additionalProperties: false };
}

function requireTicketId(value: unknown): string {
  if (typeof value !== "string" || !TICKET_ID_PATTERN.test(value)) {
    throw new AgencyError(
      `invalid ticket id ${String(value)} (expected {prefix}-{slug}, prefix one of feat, fix, chore, refactor, docs)`,
    );
  }
  return value;
}

function json(value: unknown): { content: string } {
  return { content: JSON.stringify(value) };
}

const PLAN_TICKET = object(
  {
    id: TICKET_ID,
    prefix: { type: "string", enum: ["feat", "fix", "chore", "refactor", "docs"] },
    title: { type: "string", minLength: 1 },
    deps: STRINGS,
    scope: STRINGS,
    acceptance: STRINGS,
    parent: { anyOf: [TICKET_ID, { type: "null" }] },
    skills: STRINGS,
  },
  ["title"],
);

export function toolDefinitions(runtime: AgencyRuntime): ToolDefinition[] {
  return [
    {
      name: "tickets_plan",
      description:
        "Stage the PM's ticket graph as pending. Nothing spawns until the human approves; call again with approved:true (and no tickets) only after explicit confirmation in chat.",
      input: object({
        goal: STRING,
        tickets: { type: "array", items: PLAN_TICKET, minItems: 1 },
        approved: { type: "boolean" },
      }),
      options: { namespace: "agency", codemode: true },
      execute: async (input, context) => {
        runtime.noteControlSession((context as { sessionID?: string } | undefined)?.sessionID);
        if (input.approved === true) {
          const dispatched = await runtime.promote();
          const board = runtime.statusCounts();
          return json({
            dispatched: dispatched.claimed,
            errors: dispatched.errors,
            board,
            ...(dispatched.claimed.length === 0
              ? {
                  note:
                    "nothing dispatched — no pending/ready tickets matched a free slot; " +
                    "check `board` (pending tickets need re-approval via promote, blocked ones need tickets_unblock)",
                }
              : {}),
          });
        }
        const staged = runtime.stage(input.tickets as NewTicket[]);
        return json({
          staged: staged.map((ticket) => ticket.id),
          status: "pending",
          next: "await human approval, then call tickets_plan with approved:true",
        });
      },
    },
    {
      name: "tickets_status",
      description: "Read tickets.yaml and print the board summary.",
      input: object({}),
      options: { namespace: "agency", codemode: true },
      execute: async (input, context) => {
        runtime.noteControlSession((context as { sessionID?: string } | undefined)?.sessionID);
        return { content: runtime.statusReport() };
      },
    },
    {
      name: "tickets_unblock",
      description:
        "Captain tool: return a blocked ticket to ready with a reason (recovery for refused merges / resolved FIX parents).",
      input: object({ ticketId: STRING, reason: STRING }),
      options: { namespace: "agency", codemode: true },
      execute: async (input) => {
        const ticket = runtime.scheduler.unblock(input.ticketId, input.reason || "unblocked by PM");
        return json({ ticket: ticket.id, status: ticket.status });
      },
    },
    {
      name: "tickets_file_fix",
      description: "PM files a FIX ticket (parent linked) for a finding; it stays pending until promotion.",
      input: object(
        { title: STRING, parent: TICKET_ID, deps: STRINGS, scope: STRINGS, acceptance: STRINGS },
        ["title"],
      ),
      options: { namespace: "agency", codemode: true },
      execute: async (input) => {
        if (typeof input.title !== "string" || !input.title.trim()) {
          throw new AgencyError("tickets_file_fix needs a title");
        }
        const ticket = runtime.store.create({
          prefix: "fix",
          title: input.title,
          parent: typeof input.parent === "string" ? requireTicketId(input.parent) : null,
          deps: Array.isArray(input.deps) ? input.deps.map(String) : [],
          scope: Array.isArray(input.scope) ? input.scope.map(String) : [],
          acceptance: Array.isArray(input.acceptance) ? input.acceptance.map(String) : [],
        });
        return json({ ticket: ticket.id, status: ticket.status });
      },
    },
    {
      name: "tickets_merge",
      description: "Merge a review ticket into integration through the acceptance + integration-test gate.",
      input: object({ ticketId: TICKET_ID }, ["ticketId"]),
      options: { namespace: "agency", codemode: true },
      execute: async (input) => {
        const ticketId = requireTicketId(input.ticketId);
        const result = await runtime.merge(ticketId);
        return json({
          ok: result.ok,
          ticket: result.ticket.id,
          status: result.ticket.status,
          commit: result.commit,
          finding: result.finding,
        });
      },
    },
    {
      name: "tickets_cancel",
      description: "Cancel a ticket and revoke its open attempt.",
      input: object({ ticketId: TICKET_ID }, ["ticketId"]),
      options: { namespace: "agency", codemode: true },
      execute: async (input) => {
        const ticket = await runtime.cancel(requireTicketId(input.ticketId));
        return json({ ticket: ticket.id, status: ticket.status });
      },
    },
    {
      name: "tickets_pause",
      description: "Stop dispatching new attempts; running attempts drain to their next report.",
      input: object({}),
      options: { namespace: "agency", codemode: true },
      execute: async () => {
        runtime.pause();
        return json({ paused: true });
      },
    },
    {
      name: "tickets_abort",
      description: "Revoke every open attempt and park the run; a human must resume explicitly.",
      input: object({}),
      options: { namespace: "agency", codemode: true },
      execute: async () => json({ parked: await runtime.abort(), paused: true }),
    },
    {
      name: "tickets_archive",
      description:
        "Archive the finished run: copy every ticket/attempt to .agency/runs/<runId>/tickets.yaml, then reset tickets.yaml to empty so the PM reads only the current run. Refuses while any ticket is pending/ready/in_progress/review/blocked; force:\"true\" overrides. After archive nothing dispatches until a new graph is staged with tickets_plan.",
      input: object({
        runId: STRING,
        force: { type: "string", enum: ["true", "false"] },
      }),
      options: { namespace: "agency", codemode: true },
      execute: async (input) => {
        const archived = archiveRun(runtime.store, {
          runId: typeof input.runId === "string" && input.runId.trim() ? input.runId.trim() : undefined,
          force: input.force === "true",
        });
        return json(archived);
      },
    },
    {
      name: "tickets_claim",
      description:
        "Headless/manual fallback only: claim a ready ticket and get its subagent dispatch package ({ agent, prompt } for your own subagent tool). Normal dispatch is automatic after tickets_plan(approved:true).",
      input: object({ ticketId: TICKET_ID, slot: STRING }, ["ticketId"]),
      options: { namespace: "agency", codemode: true },
      execute: async (input, context) => {
        runtime.noteControlSession((context as { sessionID?: string } | undefined)?.sessionID);
        const dispatch = await runtime.claimForSubagent(
          requireTicketId(input.ticketId),
          typeof input.slot === "string" ? input.slot : undefined,
        );
        await runtime.pump();
        return json({
          ticket: dispatch.ticket.id,
          agent: dispatch.agent,
          attemptId: dispatch.attempt.attempt_id,
          prompt: dispatch.prompt,
          next: `launch your subagent tool with agent "${dispatch.agent}" and this prompt; the executor reports via tickets_report/tickets_escalate`,
        });
      },
    },
    {
      name: "tickets_update",
      description: "Append a note (and optional commit hashes) to a ticket.",
      input: object({ ticketId: TICKET_ID, note: STRING, commits: STRINGS }, ["ticketId", "note"]),
      options: { namespace: "agency", codemode: true },
      execute: async (input) => {
        const ticketId = requireTicketId(input.ticketId);
        if (typeof input.note !== "string" || !input.note.trim()) {
          throw new AgencyError("tickets_update needs a note");
        }
        if (Array.isArray(input.commits) && input.commits.length > 0) {
          const ticket = runtime.store.require(ticketId);
          runtime.store.updateTicket(ticketId, {
            commits: [...ticket.commits, ...input.commits.map(String)],
          });
          runtime.store.addNote(ticketId, input.note);
        } else {
          runtime.store.addNote(ticketId, input.note);
        }
        return json({ ticket: ticketId, status: runtime.store.require(ticketId).status });
      },
    },
    {
      name: "tickets_report",
      description: "Executor reports a finished ticket: commit hashes, success flag, and a summary.",
      input: object(
        {
          ticketId: TICKET_ID,
          attemptId: STRING,
          commits: STRINGS,
          ok: { type: "boolean" },
          summary: STRING,
        },
        ["ticketId", "attemptId", "commits"],
      ),
      options: { namespace: "agency", codemode: true },
      execute: async (input) => {
        const ticketId = requireTicketId(input.ticketId);
        if (typeof input.attemptId !== "string" || !input.attemptId) {
          throw new AgencyError("tickets_report needs the current attemptId");
        }
        const result = await runtime.report({
          ticketId,
          attemptId: input.attemptId,
          commits: Array.isArray(input.commits) ? input.commits.map(String) : [],
          ok: input.ok !== false,
          summary: typeof input.summary === "string" ? input.summary : undefined,
        });
        return json({
          ticket: result.ticket.id,
          status: result.ticket.status,
          merged: result.merge?.ok ?? null,
        });
      },
    },
    {
      name: "tickets_escalate",
      description: "Executor files one FIX ticket for a missing prerequisite, with one line + file:line evidence.",
      input: object(
        { ticketId: TICKET_ID, attemptId: STRING, finding: STRING, slot: STRING },
        ["ticketId", "attemptId", "finding"],
      ),
      options: { namespace: "agency", codemode: true },
      execute: async (input) => {
        const ticketId = requireTicketId(input.ticketId);
        if (typeof input.attemptId !== "string" || !input.attemptId) {
          throw new AgencyError("tickets_escalate needs the current attemptId");
        }
        if (typeof input.finding !== "string" || !input.finding.trim()) {
          throw new AgencyError("tickets_escalate needs a finding");
        }
        const outcome = await runtime.escalate({
          ticketId,
          attemptId: input.attemptId,
          finding: input.finding,
          slot: typeof input.slot === "string" ? input.slot : undefined,
        });
        return json({ ticket: outcome.ticket.id, fix: outcome.fix.id });
      },
    },
    {
      name: "board_post",
      description: "Post to a board thread; refs are required and text is capped/scrubbed by the core.",
      input: object(
        {
          thread: STRING,
          kind: {
            type: "string",
            enum: ["finding", "proposal", "question", "decision", "pm", "human"],
          },
          text: STRING,
          refs: { type: "array", items: { type: "string" }, minItems: 1 },
          slot: STRING,
        },
        ["thread", "kind", "text", "refs"],
      ),
      options: { namespace: "agency", codemode: true },
      execute: async (input) => {
        if (!Array.isArray(input.refs) || input.refs.length === 0) {
          throw new AgencyError("board_post requires at least one ref");
        }
        const post = runtime.board.post(input.thread, {
          slot: typeof input.slot === "string" ? input.slot : "pm",
          kind: input.kind,
          text: input.text,
          refs: input.refs.map(String),
        });
        return json(post);
      },
    },
    {
      name: "board_read",
      description: "Read a board thread, newest posts last.",
      input: object({ thread: STRING, limit: { type: "integer", minimum: 1 } }, ["thread"]),
      options: { namespace: "agency", codemode: true },
      execute: async (input) => {
        const posts = runtime.board.read(input.thread);
        const limit = typeof input.limit === "number" ? input.limit : posts.length;
        return json(posts.slice(-limit));
      },
    },
  ];
}

export async function registerTools(ctx: AgencyContext, runtime: AgencyRuntime): Promise<void> {
  await ctx.tool.transform((editor: ToolEditor) => {
    editor.namespace({
      name: "agency",
      description: "Ticket-driven dev agency: plan, dispatch and merge reviewable tickets.",
    });
    for (const tool of toolDefinitions(runtime)) editor.add(tool);
  });
}

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { AuditLog, type AuditEventType } from "./audit.js";
import { LockHeldError, StateLock } from "./lock.js";
import {
  AgencyError,
  InvalidTransitionError,
  TICKET_ID_PATTERN,
  type Attempt,
  type AttemptStatus,
  type Ticket,
  type TicketPrefix,
  type TicketStatus,
} from "./types.js";

const LIFECYCLE: Record<TicketStatus, readonly TicketStatus[]> = {
  pending: ["ready", "cancelled"],
  ready: ["in_progress", "blocked", "cancelled"],
  in_progress: ["review", "ready", "blocked", "cancelled"],
  review: ["done", "in_progress", "blocked", "cancelled"],
  // done may regress on restart reconciliation (§4.1).
  done: ["blocked"],
  blocked: ["ready", "cancelled"],
  cancelled: [],
};

export function branchFor(ticketId: string): string {
  return `tickets/${ticketId.replace(/^\/+/, "")}`;
}

/** Lowercase kebab slug, capped so a long finding cannot produce an unusable id. */
function slugify(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return slug || "ticket";
}

export interface NewTicket {
  id?: string;
  prefix?: TicketPrefix;
  /** Desired slug; defaults to a slug of the title. */
  name?: string;
  title: string;
  status?: TicketStatus;
  deps?: string[];
  scope?: string[];
  acceptance?: string[];
  parent?: string | null;
  branch?: string;
  skills?: string[];
}

export interface TransitionOptions {
  note?: string;
  attempt_id?: string;
  slot?: string;
  event?: AuditEventType;
  audit?: boolean;
}

export interface UpdateOptions {
  attempt_id?: string;
  note?: string;
  event?: AuditEventType;
  audit?: boolean;
}

interface StoreFile {
  version: number;
  tickets: Ticket[];
  attempts: Attempt[];
}

const DEFAULT_EVENT: Partial<Record<TicketStatus, AuditEventType>> = {
  blocked: "block",
  done: "merge",
};

export class TicketStore {
  readonly stateDir: string;
  readonly ticketsFile: string;
  readonly audit: AuditLog;
  tickets: Ticket[] = [];
  attempts: Attempt[] = [];
  private readonly lock: StateLock;

  constructor(stateDir = ".agency", audit?: AuditLog) {
    this.stateDir = stateDir;
    this.ticketsFile = join(stateDir, "tickets.yaml");
    this.audit = audit ?? new AuditLog(join(stateDir, "audit.jsonl"));
    this.lock = new StateLock(join(stateDir, "state.lock"));
  }

  static load(stateDir = ".agency"): TicketStore {
    const store = new TicketStore(stateDir);
    store.load();
    return store;
  }

  load(): void {
    if (!existsSync(this.ticketsFile)) {
      this.tickets = [];
      this.attempts = [];
      return;
    }
    const data = parseYaml(readFileSync(this.ticketsFile, "utf8")) as StoreFile | Ticket[] | null;
    if (Array.isArray(data)) {
      this.tickets = data;
      this.attempts = [];
    } else {
      this.tickets = data?.tickets ?? [];
      this.attempts = data?.attempts ?? [];
    }
  }

  save(): void {
    mkdirSync(this.stateDir, { recursive: true });
    try {
      this.lock.acquire();
    } catch (error) {
      if (error instanceof LockHeldError) {
        throw new AgencyError(`cannot write ${this.ticketsFile}: ${error.message}`);
      }
      throw error;
    }
    try {
      this.absorbDiskState();
      const data: StoreFile = { version: 1, tickets: this.tickets, attempts: this.attempts };
      writeFileSync(this.ticketsFile, stringifyYaml(data));
    } finally {
      this.lock.release();
    }
  }

  /**
   * Fold in entries another writer persisted since this instance loaded, so two
   * writers on disjoint tickets cannot lose each other's work. An entry already
   * in memory wins.
   * shortcut: same-ticket concurrent edits are last-write-wins; lock the whole
   * read-modify-write cycle if that ever matters.
   */
  private absorbDiskState(): void {
    if (!existsSync(this.ticketsFile)) return;
    const data = parseYaml(readFileSync(this.ticketsFile, "utf8")) as StoreFile | Ticket[] | null;
    const diskTickets = Array.isArray(data) ? data : data?.tickets ?? [];
    const diskAttempts = Array.isArray(data) ? [] : data?.attempts ?? [];
    const ticketIds = new Set(this.tickets.map((ticket) => ticket.id));
    for (const ticket of diskTickets) {
      if (!ticketIds.has(ticket.id)) this.tickets.push(ticket);
    }
    const attemptIds = new Set(this.attempts.map((attempt) => attempt.attempt_id));
    for (const attempt of diskAttempts) {
      if (!attemptIds.has(attempt.attempt_id)) this.attempts.push(attempt);
    }
  }

  get(id: string): Ticket | undefined {
    return this.tickets.find((ticket) => ticket.id === id);
  }

  require(id: string): Ticket {
    const ticket = this.get(id);
    if (!ticket) throw new AgencyError(`unknown ticket ${id}`);
    return ticket;
  }

  nextId(prefix: TicketPrefix, name = "ticket"): string {
    const base = `${prefix}-${slugify(name)}`;
    if (!this.get(base)) return base;
    let suffix = 2;
    while (this.get(`${base}-${suffix}`)) suffix++;
    return `${base}-${suffix}`;
  }

  create(input: NewTicket, opts: { audit?: boolean } = {}): Ticket {
    const id = input.id ?? this.nextId(input.prefix ?? "feat", input.name ?? input.title);
    if (!TICKET_ID_PATTERN.test(id)) throw new AgencyError(`invalid ticket id ${id}`);
    if (this.get(id)) throw new AgencyError(`ticket ${id} already exists`);
    const ticket: Ticket = {
      id,
      title: input.title,
      status: input.status ?? "pending",
      deps: input.deps ?? [],
      scope: input.scope ?? [],
      acceptance: input.acceptance ?? [],
      parent: input.parent ?? null,
      escalations: 0,
      assignee: null,
      branch: input.branch ?? branchFor(id),
      commits: [],
      notes: [],
      attemptId: null,
      escalationFix: null,
      failures: 0,
      skills: input.skills ?? [],
    };
    this.tickets.push(ticket);
    this.save();
    if (opts.audit !== false) {
      this.audit.append({ type: "update", ticket: id, to: ticket.status, note: "ticket created" });
    }
    return ticket;
  }

  transition(id: string, to: TicketStatus, opts: TransitionOptions = {}): Ticket {
    const ticket = this.require(id);
    const from = ticket.status;
    if (from === to) throw new InvalidTransitionError(`${id}: already ${to}`);
    if (!LIFECYCLE[from].includes(to)) {
      throw new InvalidTransitionError(`${id}: ${from} -> ${to} is not a legal transition`);
    }
    ticket.status = to;
    if (from === "in_progress" && to !== "in_progress") ticket.attemptId = null;
    if (opts.note) ticket.notes.push(opts.note);
    this.save();
    if (opts.audit !== false) {
      this.audit.append({
        type: opts.event ?? DEFAULT_EVENT[to] ?? "update",
        ticket: id,
        attempt_id: opts.attempt_id,
        slot: opts.slot,
        from,
        to,
        note: opts.note,
      });
    }
    return ticket;
  }

  updateTicket(id: string, patch: Partial<Ticket>, opts: UpdateOptions = {}): Ticket {
    const ticket = this.require(id);
    const { id: _id, status: _status, ...rest } = patch;
    Object.assign(ticket, rest);
    this.save();
    if (opts.audit !== false) {
      this.audit.append({
        type: opts.event ?? "update",
        ticket: id,
        attempt_id: opts.attempt_id,
        note: opts.note,
      });
    }
    return ticket;
  }

  addNote(id: string, note: string, opts: { audit?: boolean } = {}): Ticket {
    const ticket = this.require(id);
    ticket.notes.push(note);
    this.save();
    if (opts.audit !== false) {
      this.audit.append({ type: "update", ticket: id, note });
    }
    return ticket;
  }

  openAttempts(): Attempt[] {
    return this.attempts.filter((attempt) => attempt.status === "open");
  }

  findAttempt(attemptId: string): Attempt | undefined {
    return this.attempts.find((attempt) => attempt.attempt_id === attemptId);
  }

  addAttempt(attempt: Attempt, opts: { audit?: boolean } = {}): Attempt {
    this.attempts.push(attempt);
    this.save();
    if (opts.audit !== false) {
      this.audit.append({
        type: "claim",
        ticket: attempt.ticket,
        attempt_id: attempt.attempt_id,
        slot: attempt.slot,
      });
    }
    return attempt;
  }

  closeAttempt(
    attemptId: string,
    status: Exclude<AttemptStatus, "open">,
    finding?: string,
    opts: { audit?: boolean } = {},
  ): Attempt {
    const attempt = this.findAttempt(attemptId);
    if (!attempt) throw new AgencyError(`unknown attempt ${attemptId}`);
    if (attempt.status !== "open") throw new AgencyError(`attempt ${attemptId} is already ${attempt.status}`);
    attempt.status = status;
    attempt.endedAt = new Date().toISOString();
    if (finding) attempt.finding = finding;
    this.save();
    if (opts.audit !== false) {
      this.audit.append({
        type: "update",
        ticket: attempt.ticket,
        attempt_id: attemptId,
        note: finding ?? status,
      });
    }
    return attempt;
  }
}

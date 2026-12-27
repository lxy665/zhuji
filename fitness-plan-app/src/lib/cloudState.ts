import type { ShareCopyResult, SharedPlan, SharePlacement } from './planSharing';
import type { AppData, ChatMessage, PlanEvent, Settings, Suggestion } from './types';

export type EventPayload = Omit<PlanEvent, 'id'>;
export type RemoteRecord = { key: string; cloudId: string; version: number; event: EventPayload | null };
export type Mutation = { mutationId: string; key: string; expectedVersion: number; event: EventPayload | null };
export type Entry = {
  localId: string;
  remote?: RemoteRecord;
  desired?: EventPayload | null;
  pending?: Mutation;
  conflict?: boolean;
  error?: string;
};
export const sectionNames = ['templates', 'library', 'settings', 'suggestions', 'chat', 'planning', 'localReplans'] as const;
export type SectionKind = typeof sectionNames[number];
export type SectionPayload = AppData[SectionKind];
export type ServerSection = { revision: number; payload: SectionPayload };
export type SectionState = { revision: number; value: SectionPayload; pending?: boolean; conflict?: ServerSection };

export function cloudSettings(settings: Settings): Settings {
  return {
    ...settings,
    ai: {
      enabled: settings.ai.enabled,
      autoSuggest: settings.ai.autoSuggest,
      lastAutoAt: settings.ai.lastAutoAt,
      apiKey: '',
      baseUrl: '',
      model: '',
    },
  };
}

export type QueuedProductEvent = {
  id: string; name: string; subject?: string; category?: string; app_version: string; occurred_at: string;
};

export type CalendarShareJob = { plan: SharedPlan; placement: SharePlacement; operationId?: string; error?: string };

export type Workspace = {
  calendarShareQueue?: Record<string, CalendarShareJob>;
  calendarShareReceipts?: Record<string, ShareCopyResult>;
  productEvents: QueuedProductEvent[];
  sections: Partial<Record<SectionKind, SectionState>>;
  cursor: number;
  entries: Record<string, Entry>;
  imported: string[];
  importing: string[];
  importBackup?: PlanEvent[];
  suggestions: Suggestion[];
  chat: ChatMessage[];
};

export function emptyWorkspace(): Workspace {
  return { sections: {}, productEvents: [], cursor: 0, entries: {}, imported: [], importing: [], suggestions: [], chat: [] };
}

function optional<T>(value: T): T {
  return Object.fromEntries(Object.entries(value as object).filter(([, item]) => item != null)) as T;
}

function cleanEvent(event: EventPayload): EventPayload {
  const clean = optional(event);
  const items = clean.workout.items.map(optional);
  const ids = new Set(items.map((item) => item.id));
  const actuals = Object.fromEntries(
    Object.entries(clean.actuals ?? {}).filter(([id]) => ids.has(id)).map(([id, value]) => [id, optional(value)])
  );
  return {
    ...clean,
    workout: { ...clean.workout, startTime: clean.workout.startTime.padStart(5, '0'), items },
    actuals,
  };
}

export function visibleEvents(workspace: Workspace): PlanEvent[] {
  return Object.values(workspace.entries).flatMap((entry) => {
    const event = entry.desired === undefined ? entry.remote?.event : entry.desired;
    return event ? [{ ...cleanEvent(event), id: entry.localId }] : [];
  });
}

function eventMatches(a: EventPayload | null, b: EventPayload | null) {
  // All aggregate fields are plain data. Ignore object key order and missing optional values.
  const canonical = (value: unknown): string =>
    JSON.stringify(value, (_key, part: unknown) => {
      if (!part || typeof part !== 'object' || Array.isArray(part)) return part;
      return Object.fromEntries(Object.entries(part).sort(([a], [b]) => a.localeCompare(b)));
    });
  return canonical(a) === canonical(b);
}

function queue(key: string, entry: Entry, event: EventPayload | null, id: () => string): Entry {
  return {
    ...entry, desired: event, conflict: false, error: undefined,
    pending: { key, mutationId: id(), expectedVersion: entry.remote?.version ?? 0, event },
  };
}

const keyFor = (id: string) => 'event:' + id;
const idFor = (record: RemoteRecord) => record.key.startsWith('event:') ? record.key.slice(6) : record.cloudId;

function payload({ id: _id, ...event }: PlanEvent): EventPayload {
  return cleanEvent(event);
}

export function replaceEvents(workspace: Workspace, events: PlanEvent[], id: () => string): Workspace {
  const next = new Map(events.map((event) => [event.id, event]));
  const before = new Map(visibleEvents(workspace).map((event) => [event.id, event]));
  const entries = { ...workspace.entries };
  const keys = new Map(Object.entries(entries).map(([key, entry]) => [entry.localId, key]));
  for (const localId of new Set([...before.keys(), ...next.keys()])) {
    const previous = before.get(localId);
    const event = next.get(localId);
    if (previous && event && eventMatches(payload(previous), payload(event))) continue;
    const key = keys.get(localId) ?? keyFor(localId);
    const current = entries[key] ?? { localId };
    const desired = event ? payload(event) : null;
    entries[key] = current.conflict || (current.pending && !current.error)
      ? { ...current, desired }
      : queue(key, current, desired, id);
  }
  return { ...workspace, entries };
}

export function importEvents(workspace: Workspace, events: PlanEvent[], id: () => string): Workspace {
  const entries = { ...workspace.entries };
  const importing = new Set(workspace.importing);
  for (const event of events) {
    const key = keyFor(event.id);
    if (entries[key] || workspace.imported.includes(key)) continue;
    entries[key] = queue(key, { localId: event.id }, payload(event), id);
    importing.add(key);
  }
  return { ...workspace, entries, importing: [...importing] };
}

export function mergePage(workspace: Workspace, records: RemoteRecord[], cursor: number): Workspace {
  const entries = { ...workspace.entries };
  for (const remote of records) {
    const existing = entries[remote.key];
    if (!existing?.remote || remote.version >= existing.remote.version) {
      entries[remote.key] = { ...existing, localId: existing?.localId ?? idFor(remote), remote };
    }
  }
  return { ...workspace, entries, cursor };
}

export function acknowledge(
  workspace: Workspace, sent: Mutation, remote: RemoteRecord | null, conflict: boolean, id: () => string
): Workspace {
  const entry = workspace.entries[sent.key];
  if (entry?.pending?.mutationId !== sent.mutationId) return workspace;
  const confirmed = workspace.importing.includes(sent.key) && remote !== null;
  const server = remote && (!entry.remote || remote.version >= entry.remote.version) ? remote : entry.remote;
  const next = { ...entry, remote: server, pending: undefined, error: undefined };
  const desired = entry.desired ?? null;
  let replacement: Entry = { ...next, desired: undefined, conflict: false };
  if (conflict && !(confirmed && eventMatches(desired, sent.event))) {
    replacement = { ...next, desired, conflict: true };
  } else if (!eventMatches(desired, sent.event)) {
    replacement = queue(sent.key, next, desired, id);
  }
  return {
    ...workspace,
    entries: { ...workspace.entries, [sent.key]: replacement },
    importing: confirmed ? workspace.importing.filter((key) => key !== sent.key) : workspace.importing,
    imported: confirmed ? [...workspace.imported, sent.key] : workspace.imported,
  };
}

export function resolveEntry(workspace: Workspace, key: string, keepLocal: boolean, id: () => string): Workspace {
  const entry = workspace.entries[key];
  if (!entry?.conflict && !entry?.error) return workspace;
  const next = keepLocal
    ? queue(key, entry, entry.desired ?? null, id)
    : { ...entry, desired: undefined, pending: undefined, conflict: false, error: undefined };
  return {
    ...workspace,
    entries: { ...workspace.entries, [key]: next },
    importing: keepLocal ? workspace.importing : workspace.importing.filter((item) => item !== key),
  };
}

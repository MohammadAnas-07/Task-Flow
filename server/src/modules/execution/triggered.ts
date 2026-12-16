// Starts the workflows an outbox event triggers: ACTIVE workflows of the event's own project only (no
// cross-project scan), on their latest published version. Called by the event dispatcher, so it may run more
// than once per event; the run idempotency key (event id + workflow id) makes a repeat find the same run.
//
// Loop guard: events written by a workflow action carry origin { runId, workflowId, depth }. A workflow is
// never started by its own action's event, and a chain of workflow-triggered runs stops at MAX_TRIGGER_DEPTH.
import prisma from '../../lib/prisma.js';
import logger from '../../lib/logger.js';
import { buildTriggerContext, triggersForEvent } from '../workflows/triggers.ts';
import { startRun } from './engine.ts';

export const MAX_TRIGGER_DEPTH = 3;

type Origin = { runId: string; workflowId: string; depth: number };
type TriggerEvent = { id: string; type: string; payload: unknown };

const originOf = (payload: Record<string, unknown>): Origin | null => {
  const o = payload.origin as Partial<Origin> | undefined;
  return o && typeof o.workflowId === 'string' && Number.isInteger(o.depth) ? (o as Origin) : null;
};

// task.updated changedFields filter: start only when a listed field changed. An event without the list
// (written before the filter existed) matches no filtered workflow.
export const changedFieldMatches = (definition: unknown, payload: Record<string, unknown>): boolean => {
  const wanted = (definition as { trigger?: { config?: { changedFields?: unknown } } }).trigger?.config?.changedFields;
  if (!Array.isArray(wanted)) return true;
  const changed = Array.isArray(payload.changedFields) ? payload.changedFields : [];
  return wanted.some((field) => changed.includes(field));
};

// Returns the number of runs started or found (a repeat delivery finds the runs it started before).
export const startTriggeredRuns = async (event: TriggerEvent): Promise<number> => {
  const triggerTypes = triggersForEvent(event.type).map((t) => t.type);
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  if (!triggerTypes.length || typeof payload.projectId !== 'string') return 0;
  const origin = originOf(payload);
  const depth = origin ? origin.depth + 1 : 0;
  if (depth > MAX_TRIGGER_DEPTH) {
    logger.warn({ eventId: event.id, workflowId: origin?.workflowId, depth }, 'Workflow trigger chain too deep, not started');
    return 0;
  }

  const workflows = await prisma.workflow.findMany({
    where: { projectId: payload.projectId, status: 'ACTIVE' },
    select: { id: true, versions: { orderBy: { versionNumber: 'desc' }, take: 1, select: { id: true, definition: true } } },
  });
  let started = 0;
  for (const workflow of workflows) {
    const version = workflow.versions[0];
    const triggerType = (version?.definition as { trigger?: { type?: unknown } } | null)?.trigger?.type;
    if (!version || typeof triggerType !== 'string' || !triggerTypes.includes(triggerType)) continue;
    if (origin?.workflowId === workflow.id) continue; // its own action's event
    if (!changedFieldMatches(version.definition, payload)) continue;
    let context: Record<string, unknown>;
    try {
      context = buildTriggerContext(triggerType, payload);
    } catch (err) {
      // The same payload fails the same way on every retry, so skip it rather than dead-letter the event.
      logger.warn({ err, eventId: event.id, workflowId: workflow.id }, 'Workflow trigger payload invalid, not started');
      continue;
    }
    // Database errors propagate: the dispatcher retries the event and the key finds runs already started.
    await startRun({
      projectId: payload.projectId,
      workflowVersionId: version.id,
      idempotencyKey: `${event.id}:${workflow.id}`,
      context,
      triggerPayload: { eventId: event.id, eventType: event.type },
      depth,
    });
    started += 1;
  }
  return started;
};

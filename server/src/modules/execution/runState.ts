// Run state machine: the only place a WorkflowRun changes status. Each change is a conditional
// updateMany on the current status, so when two workers race on one run exactly one wins.
import prisma from '../../lib/prisma.js';
import { ERROR_MAX_CHARS, TERMINAL_RUN_STATUSES, type RunStatus } from '../workflows/repository.ts';
import { redactText } from './redact.ts';

export const TRANSITIONS: Readonly<Record<RunStatus, readonly RunStatus[]>> = {
  PENDING: ['QUEUED', 'FAILED', 'CANCELLED'], // FAILED here = rejected by a limit
  QUEUED: ['RUNNING', 'FAILED', 'CANCELLED'],
  RUNNING: ['RUNNING', 'WAITING', 'SUCCEEDED', 'FAILED', 'CANCELLED'], // RUNNING -> RUNNING is the per-step heartbeat
  WAITING: ['RUNNING', 'FAILED', 'CANCELLED'],
  SUCCEEDED: [],
  FAILED: [],
  CANCELLED: [],
};

export const canTransition = (from: string, to: string): boolean =>
  (TRANSITIONS as Record<string, readonly string[]>)[from]?.includes(to) ?? false;

export const isTerminal = (status: string): boolean => (TERMINAL_RUN_STATUSES as readonly string[]).includes(status);

type Extra = { errorSummary?: string; resumeAt?: Date; startedAt?: Date };

// Moves the run to `to` if its current status allows it (optionally only from `onlyFrom`).
// Returns false when the run is missing, in another project, or in a state that cannot move to `to`.
export const transition = async (
  projectId: string,
  runId: string,
  to: RunStatus,
  extra: Extra = {},
  onlyFrom?: readonly RunStatus[]
): Promise<boolean> => {
  const from = (Object.keys(TRANSITIONS) as RunStatus[]).filter((s) => canTransition(s, to) && (!onlyFrom || onlyFrom.includes(s)));
  const finished = isTerminal(to);
  const { count } = await prisma.workflowRun.updateMany({
    // A run flagged for cancel never advances (QUEUED/RUNNING/WAITING); it can only finish.
    where: { id: runId, projectId, status: { in: from }, ...(!finished && { cancelRequested: false }) },
    data: {
      status: to,
      startedAt: extra.startedAt,
      resumeAt: to === 'WAITING' ? extra.resumeAt : null,
      errorSummary: extra.errorSummary === undefined ? undefined : redactText(extra.errorSummary, ERROR_MAX_CHARS),
      ...(finished && { completedAt: new Date() }),
    },
  });
  return count === 1;
};

// Finishes a run whose cancel was requested. Called when an advancing transition lost to the flag.
export const cancelIfRequested = async (projectId: string, runId: string): Promise<boolean> => {
  const { count } = await prisma.workflowRun.updateMany({
    where: { id: runId, projectId, cancelRequested: true, status: { in: ['PENDING', 'QUEUED', 'RUNNING', 'WAITING'] } },
    data: { status: 'CANCELLED', resumeAt: null, completedAt: new Date() },
  });
  return count === 1;
};

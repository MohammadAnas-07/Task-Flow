// Task writes shared by the HTTP controller and the workflow executors. Each runs inside the caller's
// transaction and records its outbox event there, so the task and its event commit together.
// Access checks (role, membership) stay with the caller.
const { recordEvent } = require('../modules/events/outbox.ts');

// Same shape the task API returns.
const TASK_INCLUDE = {
  assignee: { select: { id: true, name: true, email: true } },
  creator: { select: { id: true, name: true, email: true } },
};

// `origin` marks writes made by a workflow run ({ runId, workflowId, depth }); the trigger wiring reads it
// to stop a workflow from retriggering itself.
const createTaskInTx = async (tx, { projectId, actorId, data, origin }) => {
  const task = await tx.task.create({
    data: { ...data, projectId, creatorId: actorId },
    include: { ...TASK_INCLUDE, comments: true },
  });
  const event = await recordEvent(tx, 'TASK_CREATED', task.id, {
    projectId,
    actorId,
    task,
    assignedTo: data.assigneeId && data.assigneeId !== actorId ? data.assigneeId : null,
    ...(origin && { origin }),
  });
  return { task, eventId: event.id };
};

// `previous` is the task row before the change (already checked to be in the project).
// Fields whose value differs from the stored task. The controller sets every key present in the body,
// so presence alone would mark unchanged fields; task.updated trigger filters read this list.
const sameValue = (a, b) => {
  if (a instanceof Date || b instanceof Date) return (a ? new Date(a).getTime() : null) === (b ? new Date(b).getTime() : null);
  if (Array.isArray(a) || Array.isArray(b)) return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
  return (a ?? null) === (b ?? null);
};
const changedFieldsOf = (previous, data) => Object.keys(data).filter((k) => !sameValue(data[k], previous[k]));

const updateTaskInTx = async (tx, { projectId, actorId, previous, data, origin }) => {
  const task = await tx.task.update({
    where: { id: previous.id },
    data,
    include: { ...TASK_INCLUDE, comments: { include: { user: { select: { id: true, name: true, email: true } } } } },
  });
  const reassigned = data.assigneeId !== undefined && data.assigneeId !== previous.assigneeId && data.assigneeId && data.assigneeId !== actorId;
  const statusChanged = data.status !== undefined && data.status !== previous.status;
  const event = await recordEvent(tx, 'TASK_UPDATED', task.id, {
    projectId,
    actorId,
    task,
    assignedTo: reassigned ? data.assigneeId : null,
    statusChangedTo: statusChanged ? data.status : null,
    changedFields: changedFieldsOf(previous, data),
    ...(origin && { origin }),
  });
  return { task, eventId: event.id, statusChanged };
};

module.exports = { createTaskInTx, updateTaskInTx, changedFieldsOf };

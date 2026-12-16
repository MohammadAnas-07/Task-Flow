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
    ...(origin && { origin }),
  });
  return { task, eventId: event.id, statusChanged };
};

module.exports = { createTaskInTx, updateTaskInTx };

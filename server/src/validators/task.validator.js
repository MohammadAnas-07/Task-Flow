const { body, query, text, oneOf, id, TASK_STATUSES, TASK_PRIORITIES } = require('./common');

const MAX_ORDER = 100000;
const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 50;
const date = (chain, label) =>
  chain.isLength({ max: 40 }).bail().isISO8601({ strict: true }).withMessage(`${label} must be a valid date`);

const taskFields = (title) => [
  title,
  text(body('description').optional({ values: 'null' }), 'Description', { max: 1000 }),
  oneOf(body('priority').optional(), 'Priority', TASK_PRIORITIES),
  oneOf(body('status').optional(), 'Status', TASK_STATUSES),
  // '' or null clears the assignee
  id(body('assigneeId').optional({ values: 'falsy' }), 'Assignee ID'),
  date(body('dueDate').optional({ values: 'falsy' }), 'Due date'),
  body('tags').optional()
    .isArray({ max: MAX_TAGS }).withMessage(`Tags must be a list of at most ${MAX_TAGS}`),
  text(body('tags.*'), 'Tag', { min: 1, max: MAX_TAG_LENGTH }),
  // Number only: strings like "3" or "NaN" are rejected, not coerced.
  body('order').optional()
    .custom((v) => Number.isInteger(v) && v >= 0 && v <= MAX_ORDER).withMessage(`Order must be a whole number from 0 to ${MAX_ORDER}`),
];

const createTaskValidator = taskFields(text(body('title'), 'Title', { min: 2, max: 200 }));
const updateTaskValidator = taskFields(text(body('title').optional(), 'Title', { min: 2, max: 200 }));

const listTasksValidator = [
  oneOf(query('status').optional({ values: 'falsy' }), 'Status', TASK_STATUSES),
  oneOf(query('priority').optional({ values: 'falsy' }), 'Priority', TASK_PRIORITIES),
  id(query('assigneeId').optional({ values: 'falsy' }), 'Assignee ID'),
  text(query('tag').optional({ values: 'falsy' }), 'Tag', { max: MAX_TAG_LENGTH }),
  date(query('dueDateStart').optional({ values: 'falsy' }), 'Start date'),
  date(query('dueDateEnd').optional({ values: 'falsy' }), 'End date'),
  oneOf(query('sortBy').optional({ values: 'falsy' }), 'Sort field', ['updatedAt', 'dueDate', 'priority', 'createdAt', 'order']),
  oneOf(query('sortOrder').optional({ values: 'falsy' }), 'Sort order', ['asc', 'desc']),
];

module.exports = { createTaskValidator, updateTaskValidator, listTasksValidator, MAX_TAG_LENGTH };

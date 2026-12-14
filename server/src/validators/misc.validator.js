const { body, query, text, oneOf, id, isPlainObject, TASK_STATUSES } = require('./common');

const commentValidator = [text(body('content'), 'Comment', { min: 1, max: 2000 })];

const savedViewValidator = [
  text(body('name'), 'View name', { min: 1, max: 100 }),
  body('filters').optional().custom(isPlainObject).withMessage('Filters must be an object').bail()
    .custom((v) => JSON.stringify(v).length <= 2000).withMessage('Filters are too large'),
  body('sort').optional().custom(isPlainObject).withMessage('Sort must be an object').bail()
    .custom((v) => JSON.stringify(v).length <= 500).withMessage('Sort is too large'),
];

const integrationEventsValidator = [
  body('events').isArray({ max: 10 }).withMessage('Events must be a list'),
  oneOf(body('events.*'), 'Event', ['TASK_CREATED', 'TASK_UPDATED', 'DEADLINE']),
];

const integrationProjectQuery = [id(query('projectId'), 'projectId')];

const meetingNotesValidator = [text(body('notes'), 'Notes', { min: 1, max: 20000 })];

const exportValidator = [oneOf(body('format'), 'Format', ['CSV', 'PDF'])];

const searchValidator = [text(query('q').optional(), 'Search', { max: 100 })];

const myTasksValidator = [oneOf(query('status').optional({ values: 'falsy' }), 'Status', TASK_STATUSES)];

module.exports = {
  commentValidator, savedViewValidator, integrationEventsValidator, integrationProjectQuery,
  meetingNotesValidator, exportValidator, searchValidator, myTasksValidator,
};

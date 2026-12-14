const { body, text, email, oneOf } = require('./common');

const createProjectValidator = [
  text(body('name'), 'Project name', { min: 2, max: 100 }),
  text(body('description').optional({ values: 'null' }), 'Description', { max: 500 }),
];

const updateProjectValidator = [
  text(body('name').optional(), 'Project name', { min: 2, max: 100 }),
  text(body('description').optional({ values: 'null' }), 'Description', { max: 500 }),
];

const addMemberValidator = [
  email(),
  oneOf(body('role').optional(), 'Role', ['ADMIN', 'MEMBER']),
];

module.exports = { createProjectValidator, updateProjectValidator, addMemberValidator };

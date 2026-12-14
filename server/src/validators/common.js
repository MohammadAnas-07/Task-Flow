const { body, query } = require('express-validator');
const { normalizeEmail } = require('../lib/userLookup');

const isString = (v) => typeof v === 'string';
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Text field: must be a string (never an array/object), trimmed, length-checked. Too long is rejected, not truncated.
// The length check runs before any other validator, which caps the work a regex can do.
const text = (chain, label, { min = 0, max }) =>
  chain
    .custom(isString).withMessage(`${label} must be text`).bail()
    .trim()
    .isLength({ min, max }).withMessage(min ? `${label} must be between ${min} and ${max} characters` : `${label} cannot exceed ${max} characters`).bail();

const email = () =>
  text(body('email'), 'Email', { min: 1, max: 254 })
    .customSanitizer(normalizeEmail)
    .isEmail().withMessage('Invalid email address');

const oneOf = (chain, label, values) => chain.custom(isString).withMessage(`${label} must be text`).bail().isIn(values).withMessage(`${label} must be one of ${values.join(', ')}`);

const id = (chain, label) => text(chain, label, { min: 1, max: 64 });

const TASK_STATUSES = ['TODO', 'IN_PROGRESS', 'DONE'];
const TASK_PRIORITIES = ['LOW', 'MEDIUM', 'HIGH'];

module.exports = { body, query, text, email, oneOf, id, isString, isPlainObject, TASK_STATUSES, TASK_PRIORITIES };

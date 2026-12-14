const express = require('express');
const { extractTasksFromNotes } = require('../controllers/ai.controller');
const validate = require('../middleware/validate.middleware');
const { meetingNotesValidator } = require('../validators/misc.validator');
const authMiddleware = require('../middleware/auth.middleware');
const { limits } = require('../middleware/security.middleware');

const router = express.Router();

// Parse meeting notes into structured tasks
router.post('/meeting-notes', limits.ai, authMiddleware, meetingNotesValidator, validate, extractTasksFromNotes);

module.exports = router;

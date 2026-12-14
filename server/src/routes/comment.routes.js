const express = require('express');
const router = express.Router({ mergeParams: true });
const validate = require('../middleware/validate.middleware');
const { commentValidator } = require('../validators/misc.validator');
const authMiddleware = require('../middleware/auth.middleware');
const { requireRole } = require('../middleware/role.middleware');
const { getComments, createComment } = require('../controllers/comment.controller');

router.use(authMiddleware);
router.use(requireRole('ADMIN', 'MEMBER'));

router.get('/', getComments);
router.post('/', commentValidator, validate, createComment);

module.exports = router;

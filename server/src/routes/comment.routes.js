const express = require('express');
const router = express.Router({ mergeParams: true });
const authMiddleware = require('../middleware/auth.middleware');
const { requireRole } = require('../middleware/role.middleware');
const { getComments, createComment } = require('../controllers/comment.controller');

router.use(authMiddleware);
router.use(requireRole('ADMIN', 'MEMBER'));

router.get('/', getComments);
router.post('/', createComment);

module.exports = router;

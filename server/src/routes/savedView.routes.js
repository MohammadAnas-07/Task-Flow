const express = require('express');
const router = express.Router({ mergeParams: true });
const authMiddleware = require('../middleware/auth.middleware');
const { requireRole } = require('../middleware/role.middleware');
const { getSavedViews, createSavedView, deleteSavedView } = require('../controllers/savedView.controller');

router.use(authMiddleware);
router.use(requireRole('ADMIN', 'MEMBER'));

router.get('/', getSavedViews);
router.post('/', createSavedView);
router.delete('/:viewId', deleteSavedView);

module.exports = router;

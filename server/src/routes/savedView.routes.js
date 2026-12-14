const express = require('express');
const router = express.Router({ mergeParams: true });
const validate = require('../middleware/validate.middleware');
const { savedViewValidator } = require('../validators/misc.validator');
const authMiddleware = require('../middleware/auth.middleware');
const { requireRole } = require('../middleware/role.middleware');
const { getSavedViews, createSavedView, deleteSavedView } = require('../controllers/savedView.controller');

router.use(authMiddleware);
router.use(requireRole('ADMIN', 'MEMBER'));

router.get('/', getSavedViews);
router.post('/', savedViewValidator, validate, createSavedView);
router.delete('/:viewId', deleteSavedView);

module.exports = router;

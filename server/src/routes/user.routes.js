const express = require('express');
const router = express.Router();
const { getDashboard, getMyTasks } = require('../controllers/user.controller');
const validate = require('../middleware/validate.middleware');
const { myTasksValidator } = require('../validators/misc.validator');
const authMiddleware = require('../middleware/auth.middleware');

router.get('/', authMiddleware, getDashboard);
router.get('/tasks', authMiddleware, myTasksValidator, validate, getMyTasks);

module.exports = router;

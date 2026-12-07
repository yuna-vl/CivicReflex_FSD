const express = require('express');
const auth = require('../../middleware/auth');
const requireRole = require('../../middleware/requireRole');
const duplicatesController = require('./duplicates.controller');

const router = express.Router();

router.use(auth);

// Submission-time safe candidate discovery (available to any authenticated user)
router.post('/candidates', duplicatesController.findCandidates);

// Authority/admin-only duplicate inspection, merge, unmerge, and merge history
router.get('/history', requireRole('authority', 'admin'), duplicatesController.getHistory);
router.get(
  '/reports/:reportId',
  requireRole('authority', 'admin'),
  duplicatesController.getReportDuplicateDetails
);
router.post('/merge', requireRole('authority', 'admin'), duplicatesController.mergeReports);
router.post('/unmerge', requireRole('authority', 'admin'), duplicatesController.unmergeReports);

module.exports = router;

const express = require('express');
const router = express.Router();
const { Setting } = require('../models');
const genericController = require('../controllers/genericController')(Setting);
const { getSettings, getShellBootstrap, updateSettings, verifySettingsPassword, updateSettingsAppearance, executeIntegration, getServicesCatalogue, getSettingById, updateSettingById, saveIntegrationEntry, deleteIntegrationEntry } = require('../controllers/settingController');
const { createBackup, restoreBackup, downloadSafetyBackup } = require('../controllers/backupController');
const { getBackupSchedule, updateBackupSchedule, generateCronSecret, downloadAutoBackup } = require('../controllers/autoBackupController');
const { getOrderExpiry, updateOrderExpiry } = require('../controllers/orderExpiryController');
const { getTwoFactorSettings, updateTwoFactorSettings } = require('../controllers/twoFactorSettingsController');
const { protect } = require('../middleware/auth');
const { requireStaff } = require('../middleware/admin');
const { requirePermission } = require('../middleware/permissions');
const { requireSettingsUnlock, requireSettingsSavePassword } = require('../middleware/settingsLock');


// Settings hold integration credentials and drive outbound calls — every
// route here requires a signed-in staff account.
router.use(protect, requireStaff);

// ── Settings Lock (Ahsan's order) ───────────────────────────────────
// Entering Settings requires re-verifying your own password: this
// endpoint checks it and mints the short-lived unlock proof the full
// reads below demand. Declared before '/:id' so "verify-password" is
// not read as a settings id.
router.post('/verify-password', requirePermission('Settings', 'view'), verifySettingsPassword);

// Standard settings fetch and update. The READ is behind the entry
// lock (a merely-signed-in session gets 403 SETTINGS_LOCKED, no panel
// data); the WRITE is behind the per-save security check (the
// caller's own password rides with the save — see
// middleware/settingsLock).
router.route('/')
    .get(requirePermission('Settings', 'view'), requireSettingsUnlock, getSettings)
    .put(requirePermission('Settings', 'edit'), requireSettingsSavePassword, updateSettings);

// ── Backup & Recovery (Ahsan's order) ───────────────────────────────
// A backup file carries the store's integration credentials, so
// creating one is a data-OUT operation and restoring one REPLACES the
// store's data: both are Super-Admin-only AND Settings saves under
// the Lock — the per-save password check runs server-side before
// anything is generated or restored (missing/wrong → 403, no file
// leaks, nothing is written). The Super Admin test mirrors the
// codebase's other SA-only operations (2FA reset, role management).
// Declared before '/:id' so "backup" is not read as a settings id.
const requireSuperAdmin = (req, res, next) => {
    if (req.user?.role === 'Super Admin') return next();
    return res.status(403).json({
        message: 'Only Super Admin can create or restore backups.',
    });
};
router.post('/backup', requirePermission('Settings', 'edit'), requireSuperAdmin, requireSettingsSavePassword, createBackup);
router.post('/backup/restore', requirePermission('Settings', 'edit'), requireSuperAdmin, requireSettingsSavePassword, restoreBackup);
// The pre-restore safety snapshot (GAP C) downloads behind exactly
// the same gates — it carries the same integration secrets.
router.get('/backup/safety', requirePermission('Settings', 'edit'), requireSuperAdmin, requireSettingsSavePassword, downloadSafetyBackup);
// Automatic (scheduled) backups: the schedule + cron-secret controls
// for the same panel. Reads sit behind the entry lock like every
// Settings read; writes and the one-time secret generation are
// Settings saves (per-save password), Super Admin only — the secret
// authorizes unattended full-store backups, so it is minted under
// exactly the backup gates. Automatic snapshot downloads carry the
// same secrets as the safety copy and share its gates.
router.get('/backup/schedule', requirePermission('Settings', 'view'), requireSuperAdmin, requireSettingsUnlock, getBackupSchedule);
router.put('/backup/schedule', requirePermission('Settings', 'edit'), requireSuperAdmin, requireSettingsSavePassword, updateBackupSchedule);
router.post('/backup/cron-secret', requirePermission('Settings', 'edit'), requireSuperAdmin, requireSettingsSavePassword, generateCronSecret);
router.get('/backup/auto/:id', requirePermission('Settings', 'edit'), requireSuperAdmin, requireSettingsSavePassword, downloadAutoBackup);
// Stripe unpaid-order auto-expiry (Phase 13): the Settings → Payment
// Methods control. Same gates as the backup schedule — the read sits
// behind the entry lock, the write is a per-save-password Settings
// save, Super Admin only (it lives on the Super-Admin-only Payment
// Methods tab and it arms an unattended canceller).
router.get('/order-expiry', requirePermission('Settings', 'view'), requireSuperAdmin, requireSettingsUnlock, getOrderExpiry);
router.put('/order-expiry', requirePermission('Settings', 'edit'), requireSuperAdmin, requireSettingsSavePassword, updateOrderExpiry);

// Staff two-factor enforcement (owner's order, 2026-12-08): the
// on/off switch for mandatory staff 2FA, managed from
// Settings → Users & Roles. Same gates as the order-expiry control —
// the read sits behind the entry lock, the write is a per-save-
// password Settings save, Super Admin only. Declared before '/:id'
// so "two-factor" is not read as a settings id.
router.get('/two-factor', requirePermission('Settings', 'view'), requireSuperAdmin, requireSettingsUnlock, getTwoFactorSettings);
router.put('/two-factor', requirePermission('Settings', 'edit'), requireSuperAdmin, requireSettingsSavePassword, updateTwoFactorSettings);

// Universal Driver execution route (to trigger dynamic integrations).
// NOT a save and NOT password-gated: it executes the saved entry — or
// the panel's unsaved form values when the Test flow sends them — and
// persists nothing either way.
router.post('/execute', requirePermission('Settings', 'edit'), executeIntegration);

// The service catalogue (categories → sub-services → field schemas,
// structure only, no values) the integrations panel renders from. A
// Settings-panel read, so it sits behind the same entry lock.
router.get('/services/catalogue', requirePermission('Settings', 'view'), requireSettingsUnlock, getServicesCatalogue);

// Shell bootstrap: the appearance section + general's language and
// currency ONLY — the universal rendering basics the shell applies
// for EVERY staff
// session, including roles with no Settings view (the Settings page
// itself stays permission-gated, and no other settings data leaves
// through here). Staff guard comes from router.use above; no
// Settings permission is required for this slice by design, and the
// Settings Lock never applies to it — a locked session's panel must
// still paint themed. Must be declared before '/:id' so "bootstrap"
// is not read as a settings id.
router.get('/bootstrap', getShellBootstrap);

// The universal appearance write (TopBar theme toggle, palette Keep):
// appearance-only, deliberately NOT password-gated — see
// updateSettingsAppearance. Declared before '/:id' so "appearance"
// is not read as a settings id.
router.put('/appearance', requirePermission('Settings', 'edit'), updateSettingsAppearance);

// Per-entry integration writes — every service entry in the panel has
// its OWN Save and Remove, which write/delete exactly that one entry
// (matched by slug) and leave the rest of the array untouched. Both
// are Settings saves, so both carry the per-save security check. Must
// be declared before '/:id' so "integrations" is not read as a
// settings id.
router.route('/integrations/:serviceSlug')
    .put(requirePermission('Settings', 'edit'), requireSettingsSavePassword, saveIntegrationEntry)
    .delete(requirePermission('Settings', 'delete'), requireSettingsSavePassword, deleteIntegrationEntry);

// Generic ID based routes — reads/writes use the masking handlers
// above (a settings document carries integration secrets); only the
// delete stays on the generic controller. Same lock treatment as the
// section routes: read behind the entry lock, writes behind the
// per-save security check.
router.route('/:id')
    .get(requirePermission('Settings', 'view'), requireSettingsUnlock, getSettingById)
    .put(requirePermission('Settings', 'edit'), requireSettingsSavePassword, updateSettingById)
    .delete(requirePermission('Settings', 'delete'), requireSettingsSavePassword, genericController.remove);

module.exports = router;

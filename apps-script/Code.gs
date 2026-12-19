/**
 * KK Phone Rental Backend v16.7.0_CRM_PRO_PHASE3_6_17_OVERRIDE_SAVE_ISOLATION_FIX
 * Phase 1 recovery-stable baseline + audited booking/override guards + dynamic range optimization
 * Keep in sync with backend sheets: Dashboard K31:K42, Web Packages A4:N, use_case_override in 04_Event_Overrides!G.
 */
const KK_ADMIN_VERSION = 'v16.7.0_CRM_PRO_PHASE3_9_5_13_FULL_BACKEND_AUDIT';
const KK_PHASE1_DIRECT_FALLBACK_DISABLED = false;

const KK = {
  dashboard: '00_Admin_Dashboard',
  events: '01_Events',
  assets: '02_Assets',
  packages: '03_Packages',
  overrides: '04_Event_Overrides',
  accessories: '06_Accessory_Stock',
  webReady: '08_Web_Ready',
  webPackages: '09_Web_Packages',
  bookings: '00_Master_Booking',
  health: '10_Admin_Health_Check',
  modelMaster: 'Model_Master',
  customerStats: '11_Customer_Stats',
  bookingArchive: '12_Booking_Archive',
  eventArchive: '13_Event_Archive',
  overrideArchive: '14_Event_Override_Archive',
  adminAuditLog: '15_Admin_Audit_Log',
  adminErrorLog: '16_Admin_Error_Log',
  visibilityLocks: '18_Event_Visibility_Locks'
};

const KK_NAMED_RANGES = [
  { name: 'KK_EVENT_CREATE_INPUTS', sheet: KK.dashboard, a1: 'B6:B13' },
  { name: 'KK_EVENT_CREATED_ID', sheet: KK.dashboard, a1: 'B13' },
  { name: 'KK_EVENT_PACKAGE_ROWS', sheet: KK.dashboard, a1: 'A17:I46' },
  { name: 'KK_ADD_ASSET_INPUTS', sheet: KK.dashboard, a1: 'K6:K11' },
  { name: 'KK_ACCESSORY_INPUT_ROWS', sheet: KK.dashboard, a1: 'J16:N26' },
  { name: 'KK_QUICK_BOOKING_INPUTS', sheet: KK.dashboard, a1: 'K31:K42' },
  { name: 'KK_QUICK_BOOKING_ASSIGNED_ASSETS', sheet: KK.dashboard, a1: 'K38:K39' }
];

function onOpen() {
  try {
    SpreadsheetApp.getUi()
      .createMenu('KK Admin')
      .addItem('Setup/Repair Named Ranges', 'kkSetupNamedRanges')
      .addItem('Phase 1: Create/Repair Log Sheets', 'kkEnsurePhase1Sheets')
      .addItem('Phase 1: Show Version Health', 'kkShowPhase1Health')
      .addSeparator()
      .addItem('1) Create Event from Dashboard', 'kkCreateEventFromDashboard')
      .addItem('2) Add Assets from Dashboard', 'kkAddAssetsFromDashboard')
      .addItem('3) Update Accessory Stock', 'kkUpdateAccessoryStockFromDashboard')
      .addItem('4) Add Quick Booking', 'kkAddQuickBookingFromDashboard')
      .addSeparator()
      .addItem('Convert Event Drive Image URLs', 'kkConvertEventDriveUrls')
      .addItem('Repair Lens Stock (ZEISS/G1 only)', 'kkRepairLensCompatibilityPatch')
      .addItem('Run Basic Health Check', 'kkRunBasicHealthCheck')
      .addSeparator()
      .addItem('CRM: Generate Admin API Key', 'kkGenerateAdminApiKey')
      .addItem('CRM: Set Poster Folder ID', 'kkSetPosterFolderId')
      .addItem('CRM: Set Customer Drive Root Folder ID', 'kkSetCustomerDriveRootFolderId')
      .addItem('CRM: Authorize Drive Access', 'kkAuthorizeDriveAccess')
      .addItem('CRM: Show Setup Info', 'kkShowAdminCrmSetupInfo')
      .addSeparator()
      .addItem('CRM: Run 30-day Archive Cleanup', 'kkCleanupOldData30Days')
      .addItem('CRM: Install Daily Cleanup Trigger', 'kkInstallDailyCleanupTrigger')
      .addItem('CRM: Run 31-day Drive File Cleanup', 'kkCleanupExpiredCustomerDriveFolders')
      .addItem('CRM: Install Daily Drive Cleanup Trigger', 'kkInstallDailyDriveCleanupTrigger')
      .addToUi();
  } catch (err) {
    Logger.log('onOpen skipped because Spreadsheet UI is not available in this context: ' + (err && err.message ? err.message : err));
  }
}

function kkSafeAlert_(message) {
  const text = String(message || '');
  try {
    SpreadsheetApp.getUi().alert(text);
  } catch (err) {
    Logger.log(text);
  }
}

function kkRedactSecretText_(value) {
  let safe=String(value==null?'':value);
  try{
    const props=PropertiesService.getScriptProperties();
    for(const key of ['KK_ADMIN_API_KEY','KK_CORE_PRIVATE_READ_KEY','KK_LINE_INITIAL_OUTBOX_DISPATCH_SECRET']){
      const secret=String(props.getProperty(key)||'');
      if(secret.length>=16)safe=safe.split(secret).join('[redacted]');
    }
  }catch(_){return '[redaction unavailable]';}
  return safe;
}

function kkSafeStringify_(value, maxLen) {
  const limit = maxLen || 1500;
  try {
    const clean = JSON.parse(JSON.stringify(value || {}, function(key, val) {
      if (key === 'apiKey' || key === 'api_key' || key === 'readKey' || key === 'KK_CORE_PRIVATE_READ_KEY' || key === 'outbox_dispatch_key' || key === 'initial_dispatch_key' || key === 'context_json' || key === 'initial_notification') return '[redacted]';
      if (key === 'base64') return '[base64 omitted]';
      if (typeof val === 'string' && val.length > 300) return val.slice(0, 300) + '…';
      return val;
    }));
    const text = JSON.stringify(clean);
    return kkRedactSecretText_(text.length > limit ? text.slice(0, limit) + '…' : text);
  } catch (err) {
    return '[unserializable payload]';
  }
}

function kkEnsurePhase1Sheets() {
  const lock = kkAcquireDocumentLock_('owner setup sheets', 12000);
  try {
    kkEnsureCrmArchiveSheets_();
    kkEnsureAdminLogSheets_();
    SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
  kkSafeAlert_('Phase 1 sheets are ready:\n- ' + KK.adminAuditLog + '\n- ' + KK.adminErrorLog);
}

function kkEnsureAdminLogSheets_() {
  kkEnsureSheetWithHeaders_(KK.adminAuditLog, [
    'timestamp','version','action','status','duration_ms','summary','event_id','booking_id','row_number','admin_source'
  ]);
  kkEnsureSheetWithHeaders_(KK.adminErrorLog, [
    'timestamp','version','action','error_message','duration_ms','payload_summary','stack','admin_source'
  ]);
  kkEnsureSheetWithHeaders_(KK.visibilityLocks, [
    'lock_id','event_id','event_name','event_date','venue','identity_key','lock_state','lock_reason',
    'first_locked_at','last_changed_at','changed_by','explicit_reopen_required','source_evidence','notes'
  ]);
  return true;
}

// PERFORMANCE FIX: O(1) Append instead of slow appendRow()
function kkAppendRowSafe_(sheetName, row) {
  let lock;
  try {
    lock = kkAcquireDocumentLock_('append audit/error log', 12000);
    kkEnsureAdminLogSheets_();
    const sh = kkCanonicalWorkbook_().getSheetByName(sheetName);
    const targetRow = Math.max(sh.getLastRow() + 1, 2);
    sh.getRange(targetRow, 1, 1, row.length).setValues([row]);
    SpreadsheetApp.flush();
  } catch (logErr) {
    Logger.log('Could not write to ' + sheetName + ': ' + (logErr && logErr.message ? logErr.message : logErr));
  } finally {
    if (lock) lock.releaseLock();
  }
}

function kkAuditLog_(action, payload, result, startedAt) {
  const duration = startedAt ? (Date.now() - startedAt) : '';
  kkAppendRowSafe_(KK.adminAuditLog, [
    new Date(),
    KK_ADMIN_VERSION,
    action || '',
    'OK',
    duration,
    kkSafeStringify_(result, 800),
    result && result.event_id ? result.event_id : (payload && payload.event_id ? payload.event_id : ''),
    result && result.booking_id ? result.booking_id : '',
    result && result.row_number ? result.row_number : '',
    payload && payload.proxyVersion ? payload.proxyVersion : ''
  ]);
}

function kkErrorLog_(action, payload, err, startedAt) {
  const duration = startedAt ? (Date.now() - startedAt) : '';
  kkAppendRowSafe_(KK.adminErrorLog, [
    new Date(),
    KK_ADMIN_VERSION,
    action || '',
    kkRedactSecretText_(err && err.message ? err.message : String(err)),
    duration,
    kkSafeStringify_(payload, 1000),
    kkRedactSecretText_(err && err.stack ? String(err.stack).slice(0, 1500) : ''),
    payload && payload.proxyVersion ? payload.proxyVersion : ''
  ]);
}

function kkSheetExists_(name) {
  return !!kkCanonicalWorkbook_().getSheetByName(name);
}

function kkProjectAuthorityDiagnostics_() {
  const timezone = String(Session.getScriptTimeZone() || '').trim();
  const triggers = ScriptApp.getProjectTriggers().map(function(trigger) {
    return {
      handler_function: String(trigger.getHandlerFunction() || ''),
      event_type: String(trigger.getEventType() || ''),
      trigger_source: String(trigger.getTriggerSource() || '')
    };
  });
  const cleanup = triggers.filter(function(trigger) {
    return trigger.handler_function === 'kkCleanupOldData30DaysAuto';
  });
  const driveCleanup = triggers.filter(function(trigger) {
    return trigger.handler_function === 'kkCleanupExpiredCustomerDriveFoldersAuto';
  });
  return {
    project_timezone: timezone,
    installed_trigger_count: triggers.length,
    installed_triggers: triggers,
    cleanup_trigger_present: cleanup.length > 0,
    cleanup_trigger_count: cleanup.length,
    cleanup_trigger_handler: 'kkCleanupOldData30DaysAuto',
    cleanup_trigger_schedule: 'UNVERIFIED_BY_TRIGGER_API',
    drive_cleanup_trigger_present: driveCleanup.length > 0,
    drive_cleanup_trigger_count: driveCleanup.length,
    drive_cleanup_trigger_handler: 'kkCleanupExpiredCustomerDriveFoldersAuto'
  };
}

function kkPhase1Diagnostics_(payload) {
  const props = PropertiesService.getScriptProperties();
  const frontendSheetId = payload && payload.frontendSheetId ? String(payload.frontendSheetId).trim() : '';
  const spreadsheetId = kkCanonicalWorkbook_().getId();
  const authority = kkProjectAuthorityDiagnostics_();
  return {
    admin_api_version: KK_ADMIN_VERSION,
    spreadsheet_id: spreadsheetId,
    frontend_sheet_id: frontendSheetId,
    frontend_backend_same_sheet: !!frontendSheetId && frontendSheetId === spreadsheetId,
    admin_api_key_set: !!String(props.getProperty('KK_ADMIN_API_KEY') || '').trim(),
    poster_folder_id_set: !!kkPosterFolderId_(),
    poster_folder_id: kkPosterFolderId_(),
    customer_drive_root_set: !!kkCustomerDriveRootFolderId_(),
    customer_drive_root_folder_id: kkCustomerDriveRootFolderId_(),
    audit_log_sheet_exists: kkSheetExists_(KK.adminAuditLog),
    error_log_sheet_exists: kkSheetExists_(KK.adminErrorLog),
    log_sheets_ready: kkSheetExists_(KK.adminAuditLog) && kkSheetExists_(KK.adminErrorLog),
    direct_fallback_disabled: KK_PHASE1_DIRECT_FALLBACK_DISABLED,
    project_timezone: authority.project_timezone,
    installed_trigger_count: authority.installed_trigger_count,
    installed_triggers: authority.installed_triggers,
    cleanup_trigger_present: authority.cleanup_trigger_present,
    cleanup_trigger_count: authority.cleanup_trigger_count,
    cleanup_trigger_handler: authority.cleanup_trigger_handler,
    cleanup_trigger_schedule: authority.cleanup_trigger_schedule,
    drive_cleanup_trigger_present: authority.drive_cleanup_trigger_present,
    drive_cleanup_trigger_count: authority.drive_cleanup_trigger_count,
    drive_cleanup_trigger_handler: authority.drive_cleanup_trigger_handler,
    generated_at: kkApiDateTime_(new Date())
  };
}

function kkShowPhase1Health() {
  const d = kkPhase1Diagnostics_({});
  kkSafeAlert_(
    'KK Phone Rental Phase 1 Health\n\n' +
    'Version: ' + d.admin_api_version + '\n' +
    'Spreadsheet ID: ' + d.spreadsheet_id + '\n' +
    'API key set: ' + d.admin_api_key_set + '\n' +
    'Poster folder set: ' + d.poster_folder_id_set + '\n' +
    'Audit log exists: ' + d.audit_log_sheet_exists + '\n' +
    'Error log exists: ' + d.error_log_sheet_exists + '\n' +
    'Project timezone: ' + d.project_timezone + '\n' +
    'Installed triggers: ' + d.installed_trigger_count + '\n' +
    'Cleanup trigger present: ' + d.cleanup_trigger_present
  );
}

// Canonical runtime: an owner-attested bound workbook, usable from /exec,
// editor and triggers. No caller-supplied ID or active-document fallback.
// Google: bound active-parent methods are unavailable in Web App/API execution.
// Binding changes require a drained cutover; never point two writer projects at
// the same canonical Sheet. Script Properties are owner-controlled, not HTTP input.
function kkCanonicalOwnerBinding_() {
  const props = PropertiesService.getScriptProperties();
  const id = String(props.getProperty('KK_CANONICAL_WORKBOOK_ID') || '').trim();
  const scriptId = String(ScriptApp.getScriptId() || '').trim();
  const binding = String(props.getProperty('KK_CANONICAL_VERIFIED_BINDING') || '');
  if (!/^[A-Za-z0-9_-]{20,200}$/.test(id) ||
      !/^[A-Za-z0-9_-]{20,200}$/.test(scriptId) ||
      binding !== scriptId + ':' + id)
    throw new Error('CANONICAL_WORKBOOK_BINDING_REQUIRED');
  return id;
}

function kkCanonicalRuntimeBinding_() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('KK_CANONICAL_RUNTIME_ENABLED') !== '1')
    throw new Error('CANONICAL_RUNTIME_DISABLED');
  return kkCanonicalOwnerBinding_();
}

function kkCanonicalWorkbook_() {
  const id = kkCanonicalRuntimeBinding_();
  const ss = SpreadsheetApp.openById(id);
  if (!ss || ss.getId() !== id) throw new Error('CANONICAL_WORKBOOK_ID_MISMATCH');
  return ss;
}

// Run only in the owning bound editor, while old deployments, triggers,
// external writers and LINE automation are stopped. This action is NOT exposed
// by doPost. Do not infer or copy a binding from a different project.
function kkBindCanonicalWorkbookFromEditor() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('KK_CANONICAL_RUNTIME_ENABLED') !== '0')
    throw new Error('CANONICAL_BIND_REQUIRES_DISABLED');
  const id = String(props.getProperty('KK_CANONICAL_WORKBOOK_ID') || '').trim();
  const scriptId = String(ScriptApp.getScriptId() || '').trim();
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (!/^[A-Za-z0-9_-]{20,200}$/.test(id) ||
      !/^[A-Za-z0-9_-]{20,200}$/.test(scriptId) ||
      !active || active.getId() !== id)
    throw new Error('CANONICAL_EDITOR_PARENT_MISMATCH');
  for (const sheet of [KK.bookings, KK.events, KK.packages, KK.assets, KK.webReady, KK.webPackages]) {
    if (!active.getSheetByName(sheet)) throw new Error('CANONICAL_EDITOR_SCHEMA_MISSING');
  }
  const binding = scriptId + ':' + id;
  const existing = String(props.getProperty('KK_CANONICAL_VERIFIED_BINDING') || '');
  if (existing && existing !== binding) throw new Error('CANONICAL_BINDING_CONFLICT');
  // Carry forward only the exact previously installed lens marker, never run
  // formula repair while binding. Missing/stale evidence requires owner review.
  const documentProps = PropertiesService.getDocumentProperties();
  if (!existing) {
    if (documentProps && documentProps.getProperty('KK_LENS_COMPAT_PATCH_VERSION') === KK_LENS_COMPAT_PATCH_VERSION)
      props.setProperty('KK_LENS_COMPAT_PATCH_VERSION', KK_LENS_COMPAT_PATCH_VERSION);
    else props.deleteProperty('KK_LENS_COMPAT_PATCH_VERSION');
  }
  props.setProperty('KK_CANONICAL_VERIFIED_BINDING', binding);
  return {ok:true,binding_verified:true};
}

function kkSheet_(name) {
  const sh = kkCanonicalWorkbook_().getSheetByName(name);
  if (!sh) throw new Error('Missing sheet: ' + name);
  return sh;
}

// PERFORMANCE FIX: Helpers for Dynamic Ranging
function kkGetDynamicRange_(sheetName, startRow, startCol, numCols) {
  const sh = kkSheet_(sheetName);
  const lastRow = sh.getLastRow();
  if (lastRow < startRow) return null;
  return sh.getRange(startRow, startCol, lastRow - startRow + 1, numCols);
}

function kkGetValues_(sheetName, startRow, startCol, numCols) {
  // Read only through the last row containing visible data in the first few
  // requested columns. Formula-driven sheets can have formulas copied thousands
  // of rows downward; Sheet.getLastRow() then reports those rows even when the
  // formulas display "". Scanning up to three leading columns also avoids
  // dropping a newly written row while its generated ID cell is still blank.
  const sh = kkSheet_(sheetName);
  const physicalLastRow = sh.getLastRow();
  if (physicalLastRow < startRow) return [];

  const scanCount = physicalLastRow - startRow + 1;
  const scanCols = Math.min(Math.max(Number(numCols || 1), 1), 3);
  const keyValues = sh.getRange(startRow, startCol, scanCount, scanCols).getDisplayValues();
  let lastDataOffset = -1;
  for (let i = keyValues.length - 1; i >= 0; i--) {
    const hasVisibleData = keyValues[i].some(value => String(value || '').trim() !== '');
    if (hasVisibleData) {
      lastDataOffset = i;
      break;
    }
  }
  if (lastDataOffset < 0) return [];
  return sh.getRange(startRow, startCol, lastDataOffset + 1, numCols).getValues();
}

function kkSetupNamedRanges() {
  const lock = kkAcquireDocumentLock_('owner setup named ranges', 12000);
  try {
    const ss = kkCanonicalWorkbook_();
    KK_NAMED_RANGES.forEach(cfg => {
      ss.getNamedRanges()
        .filter(nr => nr.getName() === cfg.name)
        .forEach(nr => nr.remove());
      ss.setNamedRange(cfg.name, kkSheet_(cfg.sheet).getRange(cfg.a1));
    });
    kkEnsureCrmArchiveSheets_();
    kkEnsureAdminLogSheets_();
    SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
  kkSafeAlert_('Named ranges have been created/repaired: ' + KK_NAMED_RANGES.length + '\nArchive/customer/log sheets checked.');
}

function kkRange_(name, sheetName, fallbackA1) {
  const ss = kkCanonicalWorkbook_();
  const named = ss.getRangeByName(name);
  if (named) return named;
  return kkSheet_(sheetName).getRange(fallbackA1);
}

function kkBlank_(value) {
  return value === '' || value === null || typeof value === 'undefined';
}

function kkRowBlank_(row) {
  return row.every(kkBlank_);
}

// PERFORMANCE FIX: Optimized Empty Rows Scanner (No O(MaxRows) scanning)
function kkEmptyRows_(sheetName, keyCol, startRow, writeStartCol, writeColCount, needed) {
  const sh = kkSheet_(sheetName);
  const last = Math.max(sh.getLastRow(), startRow - 1);
  const rows = [];
  const neededRows = Math.max(Number(needed || 1), 1);

  if (last >= startRow) {
    const scanRows = last - startRow + 1;
    const keyValues = sh.getRange(startRow, keyCol, scanRows, 1).getValues();
    const candidateRows = [];
    for (let i = 0; i < scanRows; i++) {
      if (kkBlank_(keyValues[i][0])) candidateRows.push(startRow + i);
    }
    if (candidateRows.length > 0) {
      if (candidateRows.length <= 8) {
        for (let k = 0; k < candidateRows.length && rows.length < neededRows; k++) {
          const rNum = candidateRows[k];
          const guardRow = sh.getRange(rNum, writeStartCol, 1, writeColCount).getValues()[0];
          if (kkRowBlank_(guardRow)) rows.push(rNum);
        }
      } else {
        const guardValues = sh.getRange(startRow, writeStartCol, scanRows, writeColCount).getValues();
        for (let k = 0; k < candidateRows.length && rows.length < neededRows; k++) {
          const rNum = candidateRows[k];
          if (kkRowBlank_(guardValues[rNum - startRow])) rows.push(rNum);
        }
      }
    }
  }

  let next = Math.max(last + 1, startRow);
  const missing = neededRows - rows.length;
  if (missing > 0) {
    const maxRows = sh.getMaxRows();
    const requiredLastRow = next + missing - 1;
    if (requiredLastRow > maxRows) {
      sh.insertRowsAfter(maxRows, requiredLastRow - maxRows);
    }
    for (let i = 0; i < missing; i++) rows.push(next + i);
  }
  return rows;
}

function kkFirstEmptyRow_(sheetName, keyCol, startRow, writeStartCol, writeColCount) {
  return kkEmptyRows_(sheetName, keyCol, startRow, writeStartCol || keyCol, writeColCount || 1, 1)[0];
}

function kkSlug_(text) {
  return String(text || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toUpperCase()
    .slice(0, 28) || 'EVENT';
}

function kkDateObj_(value) {
  if (value instanceof Date) {
    if (isNaN(value.getTime())) throw new Error('Invalid date: ' + value);
    return value;
  }
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error('Invalid date: ' + value);
  const raw = String(value).trim();
  const dmy = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  // Date-only values use the script's local calendar, not JS's ambiguous
  // slash parser or its silent rollover of impossible calendar days.
  if (!raw || (raw.includes('/') && !dmy)) throw new Error('Invalid date: ' + value);
  const d = dmy
    ? new Date(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1]))
    : iso ? new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])) : new Date(typeof value === 'string' ? raw : value);
  if (isNaN(d.getTime())) throw new Error('Invalid date: ' + value);
  const parts = dmy ? [Number(dmy[3]),Number(dmy[2]),Number(dmy[1])] :
    iso ? [Number(iso[1]),Number(iso[2]),Number(iso[3])] : null;
  if (parts && (d.getFullYear() !== parts[0] || d.getMonth()+1 !== parts[1] || d.getDate() !== parts[2]))
    throw new Error('Invalid date: ' + value);
  return d;
}

function kkDateKey_(dateValue) {
  return Utilities.formatDate(kkDateObj_(dateValue), Session.getScriptTimeZone(), 'yyyyMMdd');
}

function kkSameDate_(a, b) {
  if (!a || !b) return false;
  return kkDateKey_(a) === kkDateKey_(b);
}

function kkNormalizeVisibilityText_(value) {
  return String(value == null ? '' : value)
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[\s\-_.,/\\()[\]{}:;'"\`<>“”‘’]+/g, '');
}

function kkVisibilityIdentityKey_(eventName, eventDate, venue) {
  const name = kkNormalizeVisibilityText_(eventName);
  const date = eventDate ? Utilities.formatDate(kkDateObj_(eventDate), Session.getScriptTimeZone(), 'yyyy-MM-dd') : '';
  const place = kkNormalizeVisibilityText_(venue);
  return name && date ? [name, date, place].join('|') : '';
}

function kkVisibilityLockRows_() {
  if (!kkSheetExists_(KK.visibilityLocks)) return [];
  return kkGetValues_(KK.visibilityLocks, 2, 1, 14);
}

function kkVisibilityLockObject_(row, rowNumber) {
  const r = row || [];
  return {
    row_number: Number(rowNumber || 0),
    lock_id: String(r[0] || '').trim(),
    event_id: String(r[1] || '').trim(),
    event_name: String(r[2] || '').trim(),
    event_date: r[3] || '',
    venue: String(r[4] || '').trim(),
    identity_key: String(r[5] || '').trim(),
    lock_state: String(r[6] || '').trim().toUpperCase(),
    lock_reason: String(r[7] || '').trim(),
    first_locked_at: r[8] || '',
    last_changed_at: r[9] || '',
    changed_by: String(r[10] || '').trim(),
    explicit_reopen_required: kkIsTrue_(r[11]),
    source_evidence: String(r[12] || '').trim(),
    notes: String(r[13] || '').trim()
  };
}

function kkFindVisibilityHistory_(eventId, eventName, eventDate, venue) {
  const eid = String(eventId || '').trim();
  const identity = kkVisibilityIdentityKey_(eventName, eventDate, venue);
  const rows = kkVisibilityLockRows_();
  let identityFallback = null;
  for (let i = 0; i < rows.length; i++) {
    const obj = kkVisibilityLockObject_(rows[i], i + 2);
    if (eid && obj.event_id === eid) return obj;
    const rowIdentity = obj.identity_key || kkVisibilityIdentityKey_(obj.event_name, obj.event_date, obj.venue);
    if (identity && rowIdentity === identity && !identityFallback) identityFallback = obj;
  }
  return identityFallback;
}

function kkAssertCreateEventHistoryAllowed_(eventName, eventDate, venue) {
  const history = kkFindVisibilityHistory_('', eventName, eventDate, venue);
  if (!history) return true;
  if (history.lock_state === 'LOCKED') {
    throw new Error('EVENT_VISIBILITY_TOMBSTONE_LOCKED: owner-hidden historical event cannot be recreated automatically');
  }
  throw new Error('EVENT_HISTORY_RECREATE_PROHIBITED: historical Core event must be reconciled instead of recreated');
}

function kkUpsertVisibilityLock_(eventId, eventName, eventDate, venue, state, payload) {
  kkEnsureAdminLogSheets_();
  const wantedState = String(state || '').trim().toUpperCase();
  if (!['LOCKED','REOPENED','SEEN_CORE'].includes(wantedState)) throw new Error('Invalid visibility lock state: ' + wantedState);
  const existing = kkFindVisibilityHistory_(eventId, eventName, eventDate, venue);
  const sh = kkSheet_(KK.visibilityLocks);
  const now = new Date();
  const row = existing && existing.row_number ? existing.row_number : kkFirstEmptyRow_(KK.visibilityLocks, 1, 2, 1, 14);
  const input = payload || {};
  const reason = String(input.visibility_lock_reason || (existing && existing.lock_reason) || (wantedState === 'LOCKED' ? 'OWNER_HIDE_VIA_ADMIN' : 'HISTORICAL_OWNER_HIDE')).trim();
  const firstLockedAt = existing && existing.first_locked_at ? existing.first_locked_at : (wantedState === 'LOCKED' ? now : '');
  const changedBy = String(input.visibility_changed_by || (wantedState === 'REOPENED' ? 'OWNER_EXPLICIT_REOPEN' : (wantedState === 'LOCKED' ? 'OWNER_EXPLICIT_HIDE' : 'SYSTEM_HISTORY_BACKFILL'))).trim();
  const sourceEvidence = String(input.visibility_source_evidence || input.request_id || (existing && existing.source_evidence) || '').trim();
  const note = wantedState === 'LOCKED'
    ? 'Persistent owner tombstone; storefront formulas fail closed even if Core visibility is overwritten.'
    : (wantedState === 'REOPENED'
      ? 'Historical owner tombstone explicitly reopened; history retained to prevent silent recreation.'
      : 'Historical Core identity retained to prevent automatic recreation after row removal.');
  sh.getRange(row, 1, 1, 14).setValues([[
    (existing && existing.lock_id) || ('LOCK|' + String(eventId || '').trim()),
    String(eventId || '').trim(),
    String(eventName || '').trim(),
    kkDateObj_(eventDate),
    String(venue || '').trim(),
    kkVisibilityIdentityKey_(eventName, eventDate, venue),
    wantedState,
    reason,
    firstLockedAt,
    now,
    changedBy,
    wantedState === 'LOCKED',
    sourceEvidence,
    note
  ]]);
  return { row_number: row, lock_state: wantedState };
}

function kkGenerateUniqueEventId_(eventName, eventDate) {
  const base = `EVT-${kkDateKey_(eventDate)}-${kkSlug_(eventName)}`;
  const events = kkGetValues_(KK.events, 5, 1, 1).flat().map(v => String(v || '').trim()).filter(Boolean);
  if (!events.includes(base)) return base;
  for (let i = 2; i < 100; i++) {
    const id = `${base}-${i}`;
    if (!events.includes(id)) return id;
  }
  throw new Error('Cannot generate unique event_id');
}

function kkExtractDriveFileId_(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  const patterns = [
    /\/file\/d\/([a-zA-Z0-9_-]{15,})/,
    /[?&]id=([a-zA-Z0-9_-]{15,})/,
    /\/thumbnail\?id=([a-zA-Z0-9_-]{15,})/,
    /googleusercontent\.com\/d\/([a-zA-Z0-9_-]{15,})/,
    /lh[3-6]\.googleusercontent\.com\/d\/([a-zA-Z0-9_-]{15,})/,
    /uc\?export=(?:view|download)&id=([a-zA-Z0-9_-]{15,})/
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (m && m[1]) return m[1];
  }
  if (!/^https?:\/\//i.test(s) && /^[a-zA-Z0-9_-]{20,}$/.test(s)) return s;
  return '';
}

function kkDrivePermissionApiSetAnyone_(fileId) {
  const id = String(fileId || '').trim();
  if (!id) throw new Error('Missing Drive file ID');
  const url = 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(id) +
    '/permissions?supportsAllDrives=true&sendNotificationEmail=false';
  const resp = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    payload: JSON.stringify({ role: 'reader', type: 'anyone' }),
    muteHttpExceptions: true
  });
  const code = resp.getResponseCode();
  if ((code >= 200 && code < 300) || code === 409) return { ok: true, status: code, method: 'Drive API' };
  const body = String(resp.getContentText() || '').slice(0, 500);
  throw new Error('Drive API HTTP ' + code + (body ? ': ' + body : ''));
}

function kkEnsureDriveFilePublic_(fileId, options) {
  const id = String(fileId || '').trim();
  if (!id) return { file_id: '', view_url: '', public_checked: false, sharing_warning: '' };
  const errors = [];
  let viewUrl = '';

  try {
    const file = DriveApp.getFileById(id);
    viewUrl = file.getUrl();
    try {
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      return {
        file_id: id,
        view_url: viewUrl,
        public_checked: true,
        sharing_warning: ''
      };
    } catch (shareErr) {
      errors.push('DriveApp.setSharing: ' + (shareErr && shareErr.message ? shareErr.message : String(shareErr)));
    }
  } catch (fileErr) {
    errors.push('DriveApp.getFileById: ' + (fileErr && fileErr.message ? fileErr.message : String(fileErr)));
  }

  try {
    kkDrivePermissionApiSetAnyone_(id);
    if (!viewUrl) {
      try { viewUrl = DriveApp.getFileById(id).getUrl(); } catch (ignore) {}
    }
    return {
      file_id: id,
      view_url: viewUrl,
      public_checked: true,
      sharing_warning: ''
    };
  } catch (apiErr) {
    errors.push('Drive API permissions.create: ' + (apiErr && apiErr.message ? apiErr.message : String(apiErr)));
  }

  return {
    file_id: id,
    view_url: viewUrl,
    public_checked: false,
    sharing_warning: 'Poster URL was saved, but Apps Script could not change Drive sharing automatically. Details: ' + errors.join(' | ')
  };
}

function kkNormalizePoster_(url, options) {
  const opts = options || {};
  const s = String(url || '').trim();
  if (!s) return { url: '', drive_file_id: '', view_url: '', public_checked: false };
  if (/drive\.google\.com\/(drive\/u\/\d+\/)?folders\//i.test(s) || /drive\.google\.com\/drive\/folders\//i.test(s)) {
    throw new Error('Poster URL must be a Google Drive FILE link, not a folder link.');
  }

  const id = kkExtractDriveFileId_(s);
  if (id) {
    const publicInfo = opts.ensurePublic ? kkEnsureDriveFilePublic_(id, { strict: opts.strictPublic === true }) : { file_id: id, view_url: '', public_checked: false, sharing_warning: '' };
    return {
      url: 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(id) + '&sz=w1200',
      drive_file_id: id,
      view_url: publicInfo.view_url || '',
      public_checked: !!publicInfo.public_checked,
      sharing_warning: publicInfo.sharing_warning || ''
    };
  }

  if (/drive\.google\.com/i.test(s)) {
    throw new Error('Cannot read Google Drive file ID from Poster URL.');
  }

  if (!/^https?:\/\//i.test(s)) {
    throw new Error('Poster URL must be a Google Drive file link, Drive file ID, or direct http(s) image URL.');
  }

  return { url: s, drive_file_id: '', view_url: s, public_checked: false };
}

function kkDriveThumbnail_(url) {
  return kkNormalizePoster_(url, { ensurePublic: false }).url;
}

function kkPosterForWrite_(url, options) {
  const opts = options || {};
  return kkNormalizePoster_(url, { ensurePublic: true, strictPublic: opts.strictPublic === true });
}

function kkExtractDriveFolderId_(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  const folderMatch = s.match(/\/folders\/([a-zA-Z0-9_-]+)/);
  if (folderMatch) return folderMatch[1];
  const idMatch = s.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (idMatch) return idMatch[1];
  return s.replace(/[^a-zA-Z0-9_-]/g, '');
}

function kkIsTrue_(v) {
  return v === true || String(v).toUpperCase() === 'TRUE' || String(v) === '1' || String(v).toLowerCase() === 'yes';
}

function kkActiveHold_(status) {
  return ['pending', 'confirmed', 'prepared', 'picked_up'].includes(String(status || '').toLowerCase().trim());
}

function kkAssetIsRentableAvailable_(statusValue, rentableValue) {
  const status = String(statusValue || '').toLowerCase().trim();
  const rentableBlank = kkBlank_(rentableValue);
  const rentable = rentableBlank ? status === 'available' : kkIsTrue_(rentableValue);
  return status === 'available' && rentable;
}

// Phase 3.6.10: G2 was removed from the production asset database.
// Keep only ZEISS_2_35X / G1 as compatible lens aliases for the public Vivo X300 Pro + Lens package.
// Do NOT recreate a G2 row in Model_Master and do NOT count deleted G2 assets in public stock.
const KK_LENS_COMPAT_PATCH_VERSION = 'v16.7.0_PHASE3_9_5_14_EXACT_MODEL_HOLDS_20261124';
const KK_COMPATIBLE_ZEISS_LENS_GROUPS = ['ZEISS_2_35X', 'G1'];

function kkIsRetiredG2LensGroup_(modelGroup) {
  const normalized = String(modelGroup || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return normalized === 'G2';
}

function kkLensGroupAliases_(modelGroup) {
  const raw = String(modelGroup || '').trim();
  const normalized = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (['ZEISS235X', 'ZEISS235', 'ZEISS2350X', 'G1'].includes(normalized)) return KK_COMPATIBLE_ZEISS_LENS_GROUPS.slice();
  return raw ? [raw] : [];
}

function kkAssetModelMatches_(assetType, assetModelGroup, expectedModelGroup) {
  const type = String(assetType || '').toLowerCase().trim();
  const assetModel = String(assetModelGroup || '').trim();
  const expectedModel = String(expectedModelGroup || '').trim();
  if (!expectedModel || expectedModel === 'NONE') return true;
  if (type !== 'lens') return assetModel === expectedModel;
  return kkLensGroupAliases_(expectedModel).includes(assetModel);
}

function kkFormulaLensCriteria_(cellRef) {
  // Strict production stock policy: G2/G_2 is retired from public selling stock.
  // ZEISS_2_35X and G1 are counted together. G2 rows intentionally match nothing.
  return 'IF(REGEXMATCH(UPPER(REGEXREPLACE(' + cellRef + ',"[^A-Za-z0-9]","")),"^G2$"),"__RETIRED_G2_DO_NOT_COUNT__",IF(REGEXMATCH(UPPER(' + cellRef + '),"^(ZEISS_2_35X|G1)$"),{"ZEISS_2_35X","G1"},' + cellRef + '))';
}

function kkFormulaLensAssetCount_(rowNumber) {
  const f='F'+rowNumber;
  // Native Sheets COUNTIFS with an array criterion can count only the first
  // alias outside ARRAYFORMULA. Use two scalar counts; each physical lens
  // belongs to exactly one group, so G1 and ZEISS_2_35X are counted once.
  const count=group=>`COUNTIFS('02_Assets'!$B$5:$B,"lens",'02_Assets'!$C$5:$C,${group},'02_Assets'!$E$5:$E,"available",'02_Assets'!$G$5:$G,TRUE)`;
  const alias=`IF(${f}="ZEISS_2_35X",${count('"G1"')},IF(${f}="G1",${count('"ZEISS_2_35X"')},0))`;
  return `IF(REGEXMATCH(UPPER(REGEXREPLACE(${f},"[^A-Za-z0-9]","")),"^G2$"),0,${count(f)}+${alias})`;
}

function kkPhone004StartDay_() {
  return 20261122; // verified owner asset record, 2026-11-24
}

function kkX300RetireDay_() {
  return 20270101; // OWNER_RETIRE_X300_20261208: last rental 2026-12-31, non-rentable from 2027-01-01
}

function kkAssetDateEligible_(assetId,assetType,eventDate) {
  const day = Number(kkDateKey_(eventDate));
  if (assetType === 'phone' && assetId === 'PHONE-004') {
    return day >= kkPhone004StartDay_();
  }
  if (assetType === 'phone' && assetId === 'PHONE-001') {
    const retireDay = (typeof kkX300RetireDay_ === 'function') ? kkX300RetireDay_() : 20270101;
    return day < retireDay;
  }
  return true;
}

// Each active hold reserves its selected model/lens across ALL events on the
// same day. Unknown legacy model holds consume each relevant pool conservatively.
function kkFormulaActiveBookingCount_(eventIdExpr, packageRegex, groupColumn, groupExpr) {
  const flag=packageRegex==='phone_only|phone_lens_bundle'?'AJ':
    packageRegex==='lens_only|phone_lens_bundle'?'AK':'';
  if(!flag||!['AL','AM'].includes(groupColumn))throw new Error('STOCK_FORMULA_GROUP_INVALID');
  const dayKey=`"EVT-"&MID(${eventIdExpr},5,8)&"-*"`;
  const prefix=`COUNTIFS('00_Master_Booking'!$D$5:$D,${dayKey},'00_Master_Booking'!$${flag}$5:$${flag},TRUE,'00_Master_Booking'!$${groupColumn}$5:$${groupColumn},`;
  return `(${prefix}${groupExpr})+${prefix}""))`;
}

function kkFormulaLensBookedCount_(rowNumber) {
  const f='F'+rowNumber;
  const booked=kkFormulaActiveBookingCount_(`B${rowNumber}`,'lens_only|phone_lens_bundle','AM',f);
  const dayKey=`"EVT-"&MID(B${rowNumber},5,8)&"-*"`;
  const alias=`IF(${f}="ZEISS_2_35X","G1",IF(${f}="G1","ZEISS_2_35X","__NO_ALIAS__"))`;
  const aliasBooked=`COUNTIFS('00_Master_Booking'!$D$5:$D,${dayKey},'00_Master_Booking'!$AK$5:$AK,TRUE,'00_Master_Booking'!$AM$5:$AM,${alias})`;
  return `IF(REGEXMATCH(UPPER(REGEXREPLACE(${f},"[^A-Za-z0-9]","")),"^G2$"),0,${booked}+${aliasBooked})`;
}

function kkFormulaPhoneRawCount_(rowNumber) {
  const r = rowNumber;
  const booked = kkFormulaActiveBookingCount_(`B${r}`, 'phone_only|phone_lens_bundle','AL',`D${r}`);
  // PHONE-004 becomes publicly bookable on 2026-11-22 per the live
  // 02_Assets!F12 PUBLIC_BOOKING_START_2026-11-22 owner-controlled record.
  // Keep the event-day eligibility gate in the generator (not generated cells).
  // Never deduct PHONE-003 or change same-day booking/lens holds.
  const phone004PublicStartYmd = kkPhone004StartDay_();
  const x300RetireYmd = (typeof kkX300RetireDay_ === 'function') ? kkX300RetireDay_() : 20270101;
  const preStart = `IF(AND(D${r}="VIVO_X500_PRO_MAX",IFERROR(VALUE(MID(B${r},5,8)),0)<${phone004PublicStartYmd}),COUNTIFS('02_Assets'!$A$5:$A,"PHONE-004",'02_Assets'!$B$5:$B,"phone",'02_Assets'!$C$5:$C,"VIVO_X500_PRO_MAX",'02_Assets'!$E$5:$E,"available",'02_Assets'!$G$5:$G,TRUE),0)`;
  const retiredX300 = `IF(AND(D${r}="VIVO_X300_PRO",IFERROR(VALUE(MID(B${r},5,8)),0)>=${x300RetireYmd}),COUNTIFS('02_Assets'!$B$5:$B,"phone",'02_Assets'!$C$5:$C,"VIVO_X300_PRO",'02_Assets'!$E$5:$E,"available",'02_Assets'!$G$5:$G,TRUE),0)`;
  return `(COUNTIFS('02_Assets'!$B$5:$B,"phone",'02_Assets'!$C$5:$C,D${r},'02_Assets'!$E$5:$E,"available",'02_Assets'!$G$5:$G,TRUE)-${preStart}-${retiredX300}-${booked})`;
}

function kkFormulaWebPackageAvailable_(rowNumber, rawMode) {
  const r = rowNumber;
  const phoneRaw = kkFormulaPhoneRawCount_(r);
  const lensRaw = `(${kkFormulaLensAssetCount_(r)}-${kkFormulaLensBookedCount_(r)})`;
  if (rawMode) {
    return `=IF(B${r}="","",IF(C${r}="lens_only",${lensRaw},IF(C${r}="phone_lens_bundle",MIN(${phoneRaw},${lensRaw}),${phoneRaw})))`;
  }
  return `=IF(B${r}="","",IF(C${r}="lens_only",MAX(0,${lensRaw}),IF(C${r}="phone_lens_bundle",MIN(MAX(0,${phoneRaw}),MAX(0,${lensRaw})),MAX(0,${phoneRaw}))))`;
}


function kkWebPackageTemplateFormula_(rowNumber) {
  const r = rowNumber;
  // Phase 3.6.15 price sanity fix:
  // Do NOT infer template_id from row order. Row-order matching breaks as soon as old/hidden
  // packages, retired G2 rows, or regenerated public package rows exist. Use the actual
  // 09_Web_Packages!A package_id instead. Supported shapes:
  //   TPL-XXX
  //   EVT-YYYY-TPL-XXX
  //   EVT-YYYY-<template_id without TPL prefix>
  return `IF(A${r}="","",IFERROR(REGEXEXTRACT(A${r},"(TPL-.+)$"),IF(LEFT(A${r},LEN(B${r}&"-"))=B${r}&"-",RIGHT(A${r},LEN(A${r})-LEN(B${r}&"-")),A${r})))`;
}

function kkWebPackageStandardPriceFormula_(rowNumber) {
  const r = rowNumber;
  const tplExpr = kkWebPackageTemplateFormula_(r);
  return `IF(A${r}="","",IFERROR(VLOOKUP(${tplExpr},'03_Packages'!$A$5:$E,5,FALSE),0))`;
}

function kkWebPackagePriceFormula_(rowNumber, templateId) {
  const r = rowNumber;
  const tplExpr = templateId
    ? `"${String(templateId || '').replace(/"/g, '""')}"`
    : kkWebPackageTemplateFormula_(r);
  const standardExpr = templateId
    ? `IFERROR(VLOOKUP(${tplExpr},'03_Packages'!$A$5:$E,5,FALSE),0)`
    : kkWebPackageStandardPriceFormula_(r);
  // Use FILTER + COUNTIFS to read the latest matching override row. LOOKUP(2,1/(...)) returns #N/A in the live Sheet for valid matches.
  // 1) old SUMIFS formula ignored override price = 0 and could sum duplicate old rows;
  // 2) public 09_Web_Packages did not always recalculate after an override save.
  return `=IF(B${r}="","",IFERROR(INDEX(FILTER('04_Event_Overrides'!$C$5:$C,'04_Event_Overrides'!$A$5:$A=B${r},'04_Event_Overrides'!$B$5:$B=${tplExpr},'04_Event_Overrides'!$C$5:$C<>""),COUNTIFS('04_Event_Overrides'!$A$5:$A,B${r},'04_Event_Overrides'!$B$5:$B,${tplExpr},'04_Event_Overrides'!$C$5:$C,"<>")),${standardExpr}))`;
}

function kkRepairWebPackagePriceFormulas_() {
  const web=kkSheet_(KK.webPackages),startRow=5,endRow=web.getLastRow();
  if(endRow<startRow)return 0;
  const values=web.getRange(startRow,8,endRow-startRow+1,1).getValues();
  const formulas=web.getRange(startRow,8,endRow-startRow+1,1).getFormulas();
  const events=web.getRange(startRow,2,endRow-startRow+1,1).getValues();
  let restored=0;
  for(let idx=0;idx<values.length;idx++){
    if(!events[idx][0]||formulas[idx][0]||(values[idx][0]!==''&&values[idx][0]!==null))continue;
    const row=startRow+idx;
    web.getRange(row,8).setFormula(kkWebPackagePriceFormula_(row,''));
    restored++;
  }
  return restored;
}

function kkPriceLensCanonical_(lensGroup) {
  const raw = String(lensGroup || '').trim();
  const norm = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (norm === 'ZEISS235X' || norm === 'ZEISS235' || norm === 'G1') return 'ZEISS_2_35X_G1';
  if (norm === 'G2') return '__RETIRED_G2__';
  return raw.toUpperCase();
}

function kkWebPackageRowMatchesTemplate_(webRow, eventId, templateId, targetPackage) {
  const eid = String(eventId || '').trim();
  const tid = String(templateId || '').trim();
  const webPackageId = String(webRow[0] || '').trim();
  const webEventId = String(webRow[1] || '').trim();
  if (!webPackageId || webEventId !== eid) return false;

  const rowTemplateId = kkNormalizeTemplateIdForEvent_(eid, webPackageId);
  if (rowTemplateId === tid || webPackageId === tid) return true;

  // Fallback for older generated rows whose package_id is not the exact template_id.
  // Do not use row order. Match by the real package shape. This keeps override price
  // connected to the visible public package even after G2/G1 cleanup or old rows.
  if (!targetPackage) return false;
  const rowType = String(webRow[2] || '').trim();
  const rowModel = String(webRow[3] || '').trim();
  const rowLens = String(webRow[5] || '').trim();
  const pkgType = String(targetPackage.package_type || '').trim();
  const pkgModel = String(targetPackage.model_group || '').trim();
  const pkgLens = String(targetPackage.lens_group || '').trim();
  return rowType === pkgType && rowModel === pkgModel && kkPriceLensCanonical_(rowLens) === kkPriceLensCanonical_(pkgLens);
}

function kkDirectApplyOverridePriceToWebPackages_(eventId, templateId, overridePrice) {
  const web = kkSheet_(KK.webPackages);
  const eid = String(eventId || '').trim();
  const tid = kkNormalizeTemplateIdForEvent_(eid, templateId);
  const hasPrice = !(overridePrice === '' || overridePrice === null || typeof overridePrice === 'undefined');
  const priceValue = hasPrice ? Number(overridePrice) : '';
  const targetPackage = kkGetPackageByTemplateId_(tid);

  const startRow = 5;
  const rows = kkGetValues_(KK.webPackages, startRow, 1, 14);
  let updated = 0;
  rows.forEach((row, idx) => {
    if (!kkWebPackageRowMatchesTemplate_(row, eid, tid, targetPackage)) return;
    const sheetRow = startRow + idx;
    const priceCell = web.getRange(sheetRow, 8); // 09_Web_Packages!H
    if (hasPrice) {
      // Write the public-facing price directly. This fixes the real issue where
      // 04_Event_Overrides saved correctly but 09_Web_Packages!H did not visibly change.
      priceCell.setValue(priceValue);
    } else {
      priceCell.setFormula(kkWebPackagePriceFormula_(sheetRow, tid));
    }
    updated++;
  });
  SpreadsheetApp.flush();
  return updated;
}

function kkRefreshWebPackagePriceForOverride_(eventId, templateId, overridePrice) {
  // Phase 3.6.17 safety fix:
  // Do NOT repair/reset the full 09_Web_Packages!H column during a single override save.
  // The previous full-column repair rewrote other events back to formula/default price,
  // so saving event A could make event B lose its manually-applied override.
  // Only touch the web-package row(s) for the event/package that was just saved.
  const applied = kkDirectApplyOverridePriceToWebPackages_(eventId, templateId, overridePrice);
  SpreadsheetApp.flush();
  return applied || 0;
}

function kkFormulaBookingAssetGroup_(rowNumber,kind) {
  const r=rowNumber;
  if(!['phone','lens'].includes(kind))throw new Error('BOOKING_HINT_KIND_INVALID');
  const cell=(kind==='phone'?'J':'K')+r;
  const column=kind==='phone'?2:4;
  const tpl=`IFERROR(REGEXEXTRACT(T${r},"\\[KK_TEMPLATE:(TPL-[A-Za-z0-9-]+)\\]"),"")`;
  return `=IF(D${r}="","",IF(${cell}<>"",IFERROR(VLOOKUP(${cell},'02_Assets'!$A$5:$C,3,FALSE),""),IFERROR(VLOOKUP(${tpl},'03_Packages'!$A$5:$D,${column},FALSE),"")))`;
}

function kkFormulaBookingPrice_(rowNumber) {
  const r = rowNumber;
  const lensCriteria = kkFormulaLensCriteria_('AM' + r);
  const lensOnly = `MAX(SUMIFS('09_Web_Packages'!$H$5:$H,'09_Web_Packages'!$B$5:$B,D${r},'09_Web_Packages'!$C$5:$C,I${r},'09_Web_Packages'!$F$5:$F,${lensCriteria}))`;
  const bundle = `MAX(SUMIFS('09_Web_Packages'!$H$5:$H,'09_Web_Packages'!$B$5:$B,D${r},'09_Web_Packages'!$C$5:$C,I${r},'09_Web_Packages'!$D$5:$D,AL${r},'09_Web_Packages'!$F$5:$F,${lensCriteria}))`;
  const phoneOnly = `SUMIFS('09_Web_Packages'!$H$5:$H,'09_Web_Packages'!$B$5:$B,D${r},'09_Web_Packages'!$C$5:$C,I${r},'09_Web_Packages'!$D$5:$D,AL${r})`;
  // Honor the locked native quote; keep historical price calculation.
  const quote = `IFERROR(VALUE(REGEXEXTRACT(T${r},"\\[KK_QUOTE:([1-9][0-9]{0,7})\\]")),0)`;
  return `=IF(${quote}>0,${quote},IF(I${r}="","",IF(I${r}="lens_only",IFERROR(${lensOnly},0),IF(I${r}="phone_lens_bundle",IFERROR(${bundle},0),IFERROR(${phoneOnly},0)))))`;
}

function kkEnsureZeissLensModelMaster_() {
  // G2 was intentionally removed from production data. This helper only keeps the
  // existing ZEISS/G1 display clean and never inserts G2 back into Model_Master.
  const sh = kkSheet_(KK.modelMaster);
  const rows = kkGetValues_(KK.modelMaster, 5, 1, 5);
  for (let i = 0; i < rows.length; i++) {
    const group = String(rows[i][0] || '').trim();
    if (group === 'ZEISS_2_35X' || group === 'G1') {
      const rowNumber = i + 5;
      const display = String(rows[i][1] || '').trim();
      const type = String(rows[i][2] || '').trim().toLowerCase();
      if (!display || display === group || type !== 'lens') {
        sh.getRange(rowNumber, 2, 1, 2).setValues([['Lens Vivo', 'lens']]);
      }
    }
  }
}

function kkRetireG2AssetsAndPackages_() {
  // Hard guard for the current production setup: public inventory is 2 phones + ZEISS/G1 lenses only.
  // G2/G_2 rows may stay in the sheet for history/admin notes, but they must not affect stock, booking, or public packages.
  let changed = 0;

  const assets = kkSheet_(KK.assets);
  const assetRows = kkGetValues_(KK.assets, 5, 1, 7);
  assetRows.forEach((r, i) => {
    const group = r[2];
    if (!kkIsRetiredG2LensGroup_(group)) return;
    const row = i + 5;
    const status = String(r[4] || '').toLowerCase().trim();
    const rentable = kkBlank_(r[6]) ? '' : kkIsTrue_(r[6]);
    if (status !== 'inactive' || rentable !== false) {
      assets.getRange(row, 5).setValue('inactive');  // status
      assets.getRange(row, 7).setValue(false);       // rentable
      changed++;
    }
  });

  const packages = kkSheet_(KK.packages);
  const pkgRows = kkGetValues_(KK.packages, 5, 1, 10);
  pkgRows.forEach((r, i) => {
    const lensGroup = r[3];
    if (!kkIsRetiredG2LensGroup_(lensGroup)) return;
    const row = i + 5;
    packages.getRange(row, 8).setValue(false); // active
    packages.getRange(row, 9).setValue(false); // bookable if the column exists in this backend layout
    changed++;
  });
  return changed;
}

function kkFormulaWebPackageStatus_(rowNumber) {
  const r = rowNumber;
  const templateExpr = kkWebPackageTemplateFormula_(r);
  const pkgInactiveExpr = `IFERROR(VLOOKUP(${templateExpr},'03_Packages'!$A$5:$H,8,FALSE),FALSE)<>TRUE`;
  const activePhoneOnly = `SUMPRODUCT(N('00_Master_Booking'!$D$5:$D=B${r}),N(REGEXMATCH(LOWER('00_Master_Booking'!$C$5:$C),"^(pending|confirmed|prepared|picked_up)$")),N(LOWER('00_Master_Booking'!$I$5:$I)="phone_only"))`;
  const lockedById = `COUNTIFS('18_Event_Visibility_Locks'!$B$2:$B,B${r},'18_Event_Visibility_Locks'!$G$2:$G,"LOCKED")>0`;
  const lockedByIdentity = `COUNTIFS('18_Event_Visibility_Locks'!$C$2:$C,IFERROR(VLOOKUP(B${r},'01_Events'!$A$5:$I,2,FALSE),""),'18_Event_Visibility_Locks'!$D$2:$D,IFERROR(VLOOKUP(B${r},'01_Events'!$A$5:$I,3,FALSE),""),'18_Event_Visibility_Locks'!$E$2:$E,IFERROR(VLOOKUP(B${r},'01_Events'!$A$5:$I,4,FALSE),""),'18_Event_Visibility_Locks'!$G$2:$G,"LOCKED")>0`;
  const historicalDifferentId = `COUNTIFS('18_Event_Visibility_Locks'!$C$2:$C,IFERROR(VLOOKUP(B${r},'01_Events'!$A$5:$I,2,FALSE),""),'18_Event_Visibility_Locks'!$D$2:$D,IFERROR(VLOOKUP(B${r},'01_Events'!$A$5:$I,3,FALSE),""),'18_Event_Visibility_Locks'!$E$2:$E,IFERROR(VLOOKUP(B${r},'01_Events'!$A$5:$I,4,FALSE),""),'18_Event_Visibility_Locks'!$B$2:$B,"<>"&B${r})>0`;
  const x300RetireYmd = (typeof kkX300RetireDay_ === 'function') ? kkX300RetireDay_() : 20270101;
  const retiredX300Pkg = `AND(D${r}="VIVO_X300_PRO",IFERROR(VALUE(MID(B${r},5,8)),0)>=${x300RetireYmd})`;
  return `=ARRAY_CONSTRAIN(ARRAYFORMULA(IF(B${r}="","",IF(OR(${lockedById},${lockedByIdentity},${historicalDifferentId},${retiredX300Pkg},IFERROR(VLOOKUP(B${r},'01_Events'!$A$5:$I,9,FALSE),"")<>"OK",IFERROR(VLOOKUP(B${r},'01_Events'!$A$5:$I,6,FALSE),"")<>"open",IFERROR(VLOOKUP(B${r},'01_Events'!$A$5:$I,7,FALSE),FALSE)<>TRUE,${pkgInactiveExpr},COUNTIFS('04_Event_Overrides'!$A$5:$A,B${r},'04_Event_Overrides'!$B$5:$B,${templateExpr},'04_Event_Overrides'!$D$5:$D,FALSE)>0,AND(C${r}="lens_only",${activePhoneOnly}=0)),"hidden",IF(I${r}>0,"available","full")))),1,1)`;
}

function kkFormulaWebReadyAction_(rowNumber) {
  const r = rowNumber;
  const lockedById = `COUNTIFS('18_Event_Visibility_Locks'!$B$2:$B,A${r},'18_Event_Visibility_Locks'!$G$2:$G,"LOCKED")>0`;
  const lockedByIdentity = `COUNTIFS('18_Event_Visibility_Locks'!$C$2:$C,B${r},'18_Event_Visibility_Locks'!$D$2:$D,IFERROR(VLOOKUP(A${r},'01_Events'!$A$5:$I,3,FALSE),""),'18_Event_Visibility_Locks'!$E$2:$E,D${r},'18_Event_Visibility_Locks'!$G$2:$G,"LOCKED")>0`;
  const historicalDifferentId = `COUNTIFS('18_Event_Visibility_Locks'!$C$2:$C,B${r},'18_Event_Visibility_Locks'!$D$2:$D,IFERROR(VLOOKUP(A${r},'01_Events'!$A$5:$I,3,FALSE),""),'18_Event_Visibility_Locks'!$E$2:$E,D${r},'18_Event_Visibility_Locks'!$B$2:$B,"<>"&A${r})>0`;
  return `=IF(A${r}="","",IF(OR(${lockedById},${lockedByIdentity},${historicalDifferentId},IFERROR(VLOOKUP(A${r},'01_Events'!$A$5:$I,9,FALSE),"")<>"OK",IFERROR(VLOOKUP(A${r},'01_Events'!$A$5:$I,6,FALSE),"")<>"open",IFERROR(VLOOKUP(A${r},'01_Events'!$A$5:$I,7,FALSE),FALSE)<>TRUE),"hide",IF(G${r}>0,"show","show_full")))`;
}

function kkFormulaWebReadyBookingStatus_(rowNumber) {
  const r = rowNumber;
  // H is lens-only or bundle add-on stock; it must not reopen a sold-out phone rental.
  // A hidden event remains hidden, and a full phone date stays visible for waitlist.
  return `=IF(A${r}="","",IF(J${r}="hide","ซ่อนจากเว็บ",IF(AND(J${r}="show",G${r}>0),"เปิดจอง","เต็มแล้ว")))`;
}

// READ-ONLY owner preflight. Never overwrite a manual status or a drifted formula.
// Live evidence on 2026-11-01: 09_Web_Packages!J144 is a deliberate literal "hidden"
// on an existing-renter lens-only package. Package J is OUT OF SCOPE here.
function kkPreflightOwnerVisibilityLockFormulas_() {
  const startRow = 5, rowCount = 996;
  const web = kkSheet_(KK.webReady);
  const values = web.getRange(startRow, 1, rowCount, 10).getDisplayValues();
  const formulas = web.getRange(startRow, 9, rowCount, 2).getFormulas();
  const issues = [];
  let populatedRows = 0, legacyRows = 0, alreadySafeRows = 0, blankRows = 0;
  // Count the ACTUAL write blast radius, including the blank-event fill-down
  // formulas. legacy_rows alone counts only populated event IDs and therefore
  // substantially understates how many formula pairs Apply would replace.
  let blankFormulaRows = 0, blankEmptyRows = 0,
    plannedChangeRows = 0, safeFormulaPairsAll = 0,
    phoneZeroMarkedOpen = 0, phoneZeroLensPositiveMarkedOpen = 0;
  for (let i = 0; i < rowCount; i++) {
    const r = startRow + i;
    const v = values[i] || [];
    const f = formulas[i] || [];
    const id = String(v[0] || '').trim();
    const status = String(f[0] || '').trim();
    const action = String(f[1] || '').trim();
    // Owner-gated cutover MUST compare complete A1 expressions. Checking only
    // substrings lets an altered formula piggyback on known stock/lock fragments.
    const safeStatus = kkFormulaWebReadyBookingStatus_(r);
    const safeAction = kkFormulaWebReadyAction_(r);
    const legacyStatus = '=IF(A' + r + '="","",IF(J' + r +
      '="hide","ซ่อนจากเว็บ",IF(MAX(G' + r + ',H' + r +
      ')>0,"เปิดจอง","เต็มแล้ว")))';
    const legacyAction = safeAction.replace(
      'IF(G' + r + '>0,"show","show_full")',
      'IF(MAX(G' + r + ',H' + r + ')>0,"show","show_full")'
    );
    const recognized = (status === legacyStatus || status === safeStatus) &&
      (action === legacyAction || action === safeAction);
    if (!id) {
      blankRows++;
      // A blank event ID with other A:H data is an orphan, not a safe empty
      // fill-down slot. Block BEFORE formula writes or owner approval.
      if (v.slice(1, 8).some(value =>
          String(value == null ? '' : value).trim())) issues.push(r);
      // Empty event rows may still contain legitimate fill-down formulas.
      // Count them as planned writes; a truly blank cell pair stays untouched.
      if (status || action) {
        if (!recognized) issues.push(r);
        else {
          blankFormulaRows++;
          if (status === safeStatus && action === safeAction) safeFormulaPairsAll++;
          else plannedChangeRows++;
        }
      } else if (String(v[8] || '').trim() || String(v[9] || '').trim()) {
        issues.push(r);
      } else blankEmptyRows++;
      continue;
    }
    populatedRows++;
    if (!recognized) issues.push(r);
    else if (status !== safeStatus || action !== safeAction) {
      legacyRows++;
      plannedChangeRows++;
    } else {
      alreadySafeRows++;
      safeFormulaPairsAll++;
    }
    // Aggregate anomaly counts only: never log event IDs or customer data.
    // These are actual rendered I/J values, not proof of a valid booking.
    const phoneCount = Number(String(v[6] == null ? '' : v[6]).replace(/,/g, ''));
    const lensCount = Number(String(v[7] == null ? '' : v[7]).replace(/,/g, ''));
    if (String(v[6] == null ? '' : v[6]).trim() &&
        Number.isFinite(phoneCount) && phoneCount === 0 &&
        String(v[9] || '').trim() === 'show' &&
        String(v[8] || '').trim() === 'เปิดจอง') {
      phoneZeroMarkedOpen++;
      if (Number.isFinite(lensCount) && lensCount > 0)
        phoneZeroLensPositiveMarkedOpen++;
    }
  }
  return {
    status: issues.length || populatedRows === 0 ? 'BLOCKED' : 'READY_FOR_OWNER_APPROVAL',
    pass: issues.length === 0 && populatedRows > 0,
    checked_rows: rowCount,
    populated_rows: populatedRows,
    blank_rows: blankRows,
    // A no-write preflight receipt. Expected live baseline at 8 Nov:
    // 996 scanned, 438 populated, 557 blank-event formula pairs, 1 truly
    // empty pair, 995 planned writes (1990 formula cells), 2 phone-zero OPEN.
    blank_formula_rows: blankFormulaRows,
    blank_without_formula_rows: blankEmptyRows,
    legacy_rows: legacyRows,
    already_safe_rows: alreadySafeRows,
    planned_change_rows: plannedChangeRows,
    planned_change_cells: plannedChangeRows * 2,
    safe_formula_pairs_all: safeFormulaPairsAll,
    phone_zero_marked_open: phoneZeroMarkedOpen,
    phone_zero_lens_positive_marked_open: phoneZeroLensPositiveMarkedOpen,
    unexpected_rows: issues.slice(0, 25),
    unexpected_count: issues.length,
    production_writes: 0
  };
}

// Explicit owner repair only, never executed by public snapshot/API routes.
// A successful dry run is NOT release approval. Owner must retain a rollback copy.
// Plan only exact-known legacy formula rows. An already-safe or deliberately
// blank owner row is never overwritten by a bulk Stock repair.
function kkWebReadyOwnerRepairSpans_(previous, ids, generated, startRow) {
  if (!Array.isArray(previous) || !Array.isArray(ids) ||
      !Array.isArray(generated) || previous.length !== generated.length ||
      ids.length !== generated.length) {
    throw new Error('WEB_READY_FORMULA_ROLLBACK_SNAPSHOT_INVALID');
  }
  const spans = [];
  let first = -1, next = [], before = [];
  function flush() {
    if (first >= 0) spans.push({startRow: startRow + first,
      formulas: next, before: before});
    first = -1;
    next = [];
    before = [];
  }
  for (let i = 0; i < generated.length; i++) {
    const row = startRow + i;
    const pair = previous[i], expected = generated[i], id = ids[i];
    if (!Array.isArray(pair) || pair.length !== 2 ||
        typeof pair[0] !== 'string' || typeof pair[1] !== 'string' ||
        !Array.isArray(expected) || expected.length !== 2 ||
        !Array.isArray(id) || typeof id[0] === 'undefined') {
      throw new Error('WEB_READY_FORMULA_ROLLBACK_SNAPSHOT_INVALID');
    }
    const status = pair[0], action = pair[1];
    if (status === expected[0] && action === expected[1]) {
      flush();
      continue;
    }
    if (status === '' && action === '' && !String(id[0] || '').trim()) {
      flush();
      continue;
    }
    const legacyStatus = '=IF(A' + row + '="","",IF(J' + row +
      '="hide","ซ่อนจากเว็บ",IF(MAX(G' + row + ',H' + row +
      ')>0,"เปิดจอง","เต็มแล้ว")))';
    const legacyAction = expected[1].replace(
      'IF(G' + row + '>0,"show","show_full")',
      'IF(MAX(G' + row + ',H' + row + ')>0,"show","show_full")'
    );
    if (!((status === legacyStatus || status === expected[0]) &&
          (action === legacyAction || action === expected[1]))) {
      throw new Error('WEB_READY_FORMULA_SNAPSHOT_DRIFT');
    }
    if (first < 0) first = i;
    next.push(expected);
    before.push(pair);
  }
  flush();
  // A strangely fragmented workbook is an owner conflict, not permission to
  // issue unbounded provider writes. Inspect it before rerunning a repair.
  if (spans.length > 25) throw new Error('WEB_READY_FORMULA_REPAIR_FRAGMENTED');
  return spans;
}

// Inspect recalculated DISPLAY values after owner-only formula replacement.
// Formula-text readback alone can report a false success if Google Sheets still
// renders an OPEN phone slot with G=0. This function is pure/read-only; no PII,
// identifiers or raw cell contents appear in its returned diagnostic receipt.
function kkValidateOwnerWebReadyPhoneResults_(rows, startRow) {
  const offset = Number(startRow == null ? 5 : startRow);
  if (!Array.isArray(rows) || rows.length !== 996 || offset !== 5)
    throw new Error('WEB_READY_OWNER_RESULTS_SHAPE_INVALID');
  let populated = 0, open = 0, full = 0, hidden = 0, blank = 0;
  const issues = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i], at = offset + i;
    if (!Array.isArray(row) || row.length < 10)
      throw new Error('WEB_READY_OWNER_RESULTS_SHAPE_INVALID');
    const id = String(row[0] == null ? '' : row[0]).trim();
    if (!id) {
      // An orphan row can hide a real formula/data issue behind blank event ID.
      if (row.some(v => String(v == null ? '' : v).trim())) issues.push(at);
      else blank++;
      continue;
    }
    populated++;
    const rawPhone = String(row[6] == null ? '' : row[6]).replace(/,/g, '').trim();
    const count = Number(rawPhone);
    const status = String(row[8] == null ? '' : row[8]).trim();
    const action = String(row[9] == null ? '' : row[9]).trim();
    if (!rawPhone || !Number.isSafeInteger(count) || count < 0) {
      issues.push(at);
      continue;
    }
    if (action === 'hide' && status === 'ซ่อนจากเว็บ') hidden++;
    else if (action === 'show' && count > 0 && status === 'เปิดจอง') open++;
    else if (action === 'show_full' && count === 0 && status === 'เต็มแล้ว') full++;
    else issues.push(at);
  }
  return {
    pass: issues.length === 0 && populated > 0,
    verified_event_rows: populated,
    verified_open: open,
    verified_full: full,
    verified_hidden: hidden,
    empty_rows: blank,
    invalid_count: issues.length,
    invalid_rows: issues.slice(0, 25),
    owner_production_writes: 0
  };
}

// Assert upstream A:H is unchanged across the provider write boundary. This
// includes event, date, poster, phone/lens availability and owner-controlled
// details but returns only a count; it never exposes identifiers.
function kkOwnerWebReadyUpstreamChanged_(before, after) {
  if (!Array.isArray(before) || !Array.isArray(after) ||
      before.length !== 996 || after.length !== 996)
    throw new Error('WEB_READY_OWNER_UPSTREAM_SHAPE_INVALID');
  let changed = 0;
  for (let i = 0; i < before.length; i++) {
    if (!Array.isArray(before[i]) || !Array.isArray(after[i]) ||
        before[i].length < 10 || after[i].length < 10)
      throw new Error('WEB_READY_OWNER_UPSTREAM_SHAPE_INVALID');
    for (let j = 0; j < 8; j++) {
      if (String(before[i][j] == null ? '' : before[i][j]) !==
          String(after[i][j] == null ? '' : after[i][j])) {
        changed++;
        break;
      }
    }
  }
  return changed;
}

// Explicit owner repair only, never executed by public snapshot/API routes.
// Preserve existing source and owner locks. External backup still required
// before any authorized owner invocation.
function kkRepairOwnerVisibilityLockFormulas_() {
  const lock = kkAcquireDocumentLock_('owner Web Ready I:J formula repair', 12000);
  try {
    const preflight = kkPreflightOwnerVisibilityLockFormulas_();
    if (!preflight.pass) throw new Error(
      'WEB_READY_FORMULA_PREFLIGHT_BLOCKED: unexpected rows=' +
      preflight.unexpected_rows.join(',')
    );
    const startRow = 5, rowCount = 996, endRow = startRow + rowCount - 1;
    const safe = [];
    for (let row = startRow; row <= endRow; row++) {
      safe.push([
        kkFormulaWebReadyBookingStatus_(row),
        kkFormulaWebReadyAction_(row)
      ]);
    }
    const web = kkSheet_(KK.webReady);
    const beforeValues = web.getRange(startRow, 1, rowCount, 10).getDisplayValues();
    const previous = web.getRange(startRow, 9, rowCount, 2).getFormulas();
    const ids = web.getRange(startRow, 1, rowCount, 1).getDisplayValues();
    // Fail closed on drift after preflight and before any write. A blank row
    // without formulas is kept blank; a safe row is kept unchanged.
    const spans = kkWebReadyOwnerRepairSpans_(previous, ids, safe, startRow);
    if (!spans.length) {
      // Idempotence is safe only when the displayed customer outcome is also
      // correct. A no-op must not certify stale OPEN phones or invalid rows.
      const verified = kkValidateOwnerWebReadyPhoneResults_(beforeValues, startRow);
      if (!verified.pass || verified.verified_event_rows !== preflight.populated_rows)
        throw new Error('WEB_READY_OWNER_ALREADY_SAFE_FORMULAS_BAD_VALUES');
      return 0;
    }
    let attempted = 0;
    try {
      for (const span of spans) {
        attempted++;
        web.getRange(span.startRow, 9, span.formulas.length, 2)
          .setFormulas(span.formulas);
      }
      SpreadsheetApp.flush();
      for (const span of spans) {
        const got = web.getRange(span.startRow, 9, span.formulas.length, 2)
          .getFormulas();
        if (got.length !== span.formulas.length ||
            span.formulas.some((pair, i) => !got[i] ||
              got[i][0] !== pair[0] || got[i][1] !== pair[1])) {
          throw new Error('WEB_READY_FORMULA_READBACK_MISMATCH');
        }
      }
      // Validate actual recalculated outcomes rather than treating exact
      // formula text as proof that customers see the correct booking status.
      const afterValues = web.getRange(startRow, 1, rowCount, 10).getDisplayValues();
      if (kkOwnerWebReadyUpstreamChanged_(beforeValues, afterValues) > 0)
        throw new Error('WEB_READY_OWNER_UPSTREAM_CHANGED');
      const verified = kkValidateOwnerWebReadyPhoneResults_(afterValues, startRow);
      if (!verified.pass || verified.verified_event_rows !== preflight.populated_rows)
        throw new Error('WEB_READY_OWNER_RECALCULATION_NOT_SAFE');
    } catch (writeError) {
      // Restore only spans that may have been touched, in reverse order.
      // Provider error messages and private owner formulas never leave this API.
      try {
        for (let i = attempted - 1; i >= 0; i--) {
          const span = spans[i];
          web.getRange(span.startRow, 9, span.before.length, 2)
            .setFormulas(span.before);
        }
        SpreadsheetApp.flush();
        for (let i = attempted - 1; i >= 0; i--) {
          const span = spans[i];
          const got = web.getRange(span.startRow, 9, span.before.length, 2)
            .getFormulas();
          if (got.length !== span.before.length ||
              span.before.some((pair, j) => !got[j] ||
                got[j][0] !== pair[0] || got[j][1] !== pair[1])) {
            throw new Error('WEB_READY_ROLLBACK_READBACK_MISMATCH');
          }
        }
      } catch (rollbackError) {
        throw new Error('WEB_READY_FORMULA_REPAIR_ROLLBACK_FAILED');
      }
      throw new Error('WEB_READY_FORMULA_REPAIR_ROLLED_BACK');
    }
    return spans.reduce((n, span) => n + span.formulas.length, 0);
  } finally {
    lock.releaseLock();
  }
}

// Storefront policy: standalone lens rental is hidden by default.
// It becomes visible only when the same event has an active phone_only booking,
// meaning at least one physical lens is spare. active_override=FALSE remains a kill switch.
function kkRepairLensCompatibilityFormulas_() {
  // Explicit owner repair only, after staging proof and drained backup.
  const web=kkSheet_(KK.webPackages),booking=kkSheet_(KK.bookings);
  const startRow=5,webEnd=web.getLastRow(),bookingEnd=booking.getMaxRows();
  const avail=[],status=[],raw=[],bookingPrice=[],activeHold=[],phoneHold=[],lensHold=[],modelHints=[];
  for(let row=startRow;row<=webEnd;row++){
    avail.push([kkFormulaWebPackageAvailable_(row,false)]);
    status.push([kkFormulaWebPackageStatus_(row)]);
    raw.push([kkFormulaWebPackageAvailable_(row,true)]);
  }
  for(let row=startRow;row<=bookingEnd;row++){
    bookingPrice.push([kkFormulaBookingPrice_(row)]);
    activeHold.push([`=IF(D${row}="","",OR(C${row}="pending",C${row}="confirmed",C${row}="prepared",C${row}="picked_up"))`]);
    phoneHold.push([`=IF(D${row}="","",AND(Z${row}=TRUE,OR(I${row}="phone_only",I${row}="phone_lens_bundle")))`]);
    lensHold.push([`=IF(D${row}="","",AND(Z${row}=TRUE,OR(I${row}="lens_only",I${row}="phone_lens_bundle")))`]);
    modelHints.push([kkFormulaBookingAssetGroup_(row,'phone'),kkFormulaBookingAssetGroup_(row,'lens')]);
  }
  // Do not touch A:G, H prices, K:L notes or N use-case. Owner locks stay in J.
  const writes=[];
  function stage(sheet,col,values){
    if(!values.length)return;
    const range=sheet.getRange(startRow,col,values.length,values[0].length);
    const before=range.getValues(),beforeFormulas=range.getFormulas();
    writes.push({range,values,before:before.map((row,i)=>row.map((v,j)=>beforeFormulas[i][j]||v))});
  }
  stage(booking,24,bookingPrice);stage(booking,26,activeHold);
  stage(booking,36,phoneHold);stage(booking,37,lensHold);stage(booking,38,modelHints);
  stage(web,9,avail);stage(web,10,status);stage(web,13,raw);
  let attempted=0;
  try {
    for(const w of writes){attempted++;w.range.setFormulas(w.values);}
    SpreadsheetApp.flush();
    for(const w of writes){
      const got=w.range.getFormulas();
      if(got.length!==w.values.length||w.values.some((row,i)=>!got[i]||row.some((v,j)=>got[i][j]!==v)))
        throw new Error('STOCK_FORMULA_READBACK_MISMATCH');
      const display=w.range.getDisplayValues();
      if(display.some(row=>row.some(v=>/^#(?:REF!|ERROR!|VALUE!|N\/A|DIV\/0!|NAME\?|NUM!|NULL!)/.test(String(v)))))
        throw new Error('STOCK_FORMULA_RECALCULATION_FAILED');
    }
  } catch(writeError) {
    try {
      for(let i=attempted-1;i>=0;i--)writes[i].range.setValues(writes[i].before);
      SpreadsheetApp.flush();
      for(let i=0;i<attempted;i++){
        const w=writes[i],got=w.range.getValues(),formulas=w.range.getFormulas();
        if(w.before.some((row,j)=>row.some((v,k)=>String(formulas[j][k]||got[j][k])!==String(v))))
          throw new Error('STOCK_FORMULA_ROLLBACK_MISMATCH');
      }
    } catch(rollbackError){throw new Error('STOCK_FORMULA_ROLLBACK_FAILED');}
    throw new Error('STOCK_FORMULA_REPAIR_ROLLED_BACK');
  }
}

function kkEnsureLensCompatibilityPatchInstalled_(forceOwnerRepair) {
  const props = PropertiesService.getScriptProperties();
  if (!forceOwnerRepair && props.getProperty('KK_LENS_COMPAT_PATCH_VERSION') === KK_LENS_COMPAT_PATCH_VERSION) return false;
  const lock = kkTryDocumentLock_('lens compatibility owner repair', 3000);
  if (!lock) {
    if (forceOwnerRepair) throw new Error('LENS_COMPAT_REPAIR_LOCK_BUSY');
    return false;
  }
  try {
    if (!forceOwnerRepair && props.getProperty('KK_LENS_COMPAT_PATCH_VERSION') === KK_LENS_COMPAT_PATCH_VERSION) return false;
    props.deleteProperty('KK_LENS_COMPAT_PATCH_VERSION');
    // This formula migration never mutates assets or package master rows.
    kkRepairLensCompatibilityFormulas_();
    SpreadsheetApp.flush();
    props.setProperty('KK_LENS_COMPAT_PATCH_VERSION', KK_LENS_COMPAT_PATCH_VERSION);
    return true;
  } finally {
    lock.releaseLock();
  }
}

function kkRepairLensCompatibilityPatch() {
  const installed = kkEnsureLensCompatibilityPatchInstalled_(true);
  kkSafeAlert_((installed ? 'Repaired' : 'Already current') + ': lens compatibility formulas are ready. Public Web Packages will count only ZEISS_2_35X/G1 lenses. Standalone lens rental stays hidden unless the event has an active phone-only booking. G2/G_2 rows are retired from selling stock. Price formulas use package_id/template_id from 09_Web_Packages!A, not row order.');
}

function kkGetEventById_(eventId) {
  const id = String(eventId || '').trim();
  if (id && typeof kkSheet_ === 'function') {
    const sh = kkSheet_(KK.events);
    if (sh && typeof sh.createTextFinder === 'function' && typeof sh.getLastRow === 'function') {
      const lastRow = sh.getLastRow();
      if (lastRow >= 5) {
        const colRange = sh.getRange(5, 1, lastRow - 4, 1);
        const found = colRange.createTextFinder(id).matchEntireCell(true).matchCase(true).matchFormulaText(false).findAll();
        if (found.length > 1) throw new Error('EVENT_ID_AMBIGUOUS');
        if (found.length === 1) {
          const r = sh.getRange(found[0].getRow(), 1, 1, 9).getValues()[0];
          if (String(r[0] || '').trim() === id) {
            return { event_id: r[0], event_name: r[1], event_date: r[2], venue: r[3], status: r[5], active: kkIsTrue_(r[6]), data_health: r[8] };
          }
        }
        throw new Error('Event not found: ' + eventId);
      }
    }
  }
  const rows = kkGetValues_(KK.events, 5, 1, 9);
  const matches = id ? rows.filter(r => String(r[0] || '').trim() === id) : [];
  if (matches.length > 1) throw new Error('EVENT_ID_AMBIGUOUS');
  if (!matches.length) throw new Error('Event not found: ' + eventId);
  const r = matches[0];
  return { event_id: r[0], event_name: r[1], event_date: r[2], venue: r[3], status: r[5], active: kkIsTrue_(r[6]), data_health: r[8] };
}

function kkGetPackageByTemplateId_(templateId) {
  const id = String(templateId || '').trim();
  if (id && typeof kkSheet_ === 'function') {
    const sh = kkSheet_(KK.packages);
    if (sh && typeof sh.createTextFinder === 'function' && typeof sh.getLastRow === 'function') {
      const lastRow = sh.getLastRow();
      if (lastRow >= 5) {
        const colRange = sh.getRange(5, 1, lastRow - 4, 1);
        const found = colRange.createTextFinder(id).matchEntireCell(true).matchCase(true).matchFormulaText(false).findAll();
        if (found.length > 1) throw new Error('BOOKING_TEMPLATE_AMBIGUOUS');
        if (found.length === 1) {
          const r = sh.getRange(found[0].getRow(), 1, 1, 10).getValues()[0];
          if (String(r[0] || '').trim() === id) {
            return { template_id: r[0], model_group: r[1], package_type: r[2], lens_group: r[3], standard_price: r[4], display_name: r[5], active: kkIsTrue_(r[7]), use_case: r[9] || '' };
          }
        }
        throw new Error('Template/package not found: ' + templateId);
      }
    }
  }
  const rows = kkGetValues_(KK.packages, 5, 1, 10);
  const matches = id ? rows.filter(r => String(r[0] || '').trim() === id) : [];
  if (matches.length > 1) throw new Error('BOOKING_TEMPLATE_AMBIGUOUS');
  if (!matches.length) throw new Error('Template/package not found: ' + templateId);
  const r = matches[0];
  return { template_id: r[0], model_group: r[1], package_type: r[2], lens_group: r[3], standard_price: r[4], display_name: r[5], active: kkIsTrue_(r[7]), use_case: r[9] || '' };
}

function kkGetPackageSpecByType_(packageType) {
  const wanted = String(packageType || '').toLowerCase().trim();
  if (!wanted) throw new Error('Booking missing package_type');
  const rows = kkGetValues_(KK.packages, 5, 1, 10);
  const active=[],historical=[];
  for (const r of rows) {
    const type = String(r[2] || '').toLowerCase().trim();
    if (type !== wanted) continue;
    const spec = {
      template_id: r[0],
      model_group: String(r[1] || '').trim(),
      package_type: type,
      lens_group: String(r[3] || '').trim(),
      active: kkIsTrue_(r[7])
    };
    if(spec.active)active.push(spec);
    else historical.push(spec);
  }
  const candidates=active.length?active:historical;
  if(candidates.length===1)return candidates[0];
  if(candidates.length>1)throw new Error('BOOKING_TEMPLATE_OWNER_REVIEW_REQUIRED');
  throw new Error('No package master found for package_type: ' + wanted);
}

// Keep count-only pending/confirmed holds valid, but require physical assignments
// before preparation/handover; extra or identical asset IDs are never valid.
function kkAssertBookingAssetShape_(row, requireAssigned) {
  const type = String(row[8] || '').toLowerCase().trim();
  const phone = String(row[9] || '').trim(), lens = String(row[10] || '').trim();
  const needsPhone = type === 'phone_only' || type === 'phone_lens_bundle';
  const needsLens = type === 'lens_only' || type === 'phone_lens_bundle';
  if ((!needsPhone && !needsLens) || (!needsPhone && phone) || (!needsLens && lens) ||
      (phone && phone === lens) || (requireAssigned && ((needsPhone && !phone) || (needsLens && !lens))))
    throw new Error('BOOKING_ASSET_SHAPE_INVALID');
}

function kkRequireBookingAssetGroup_(value) {
  const group = String(value || '').trim();
  if (!group || group.toUpperCase() === 'NONE') throw new Error('BOOKING_ASSET_SHAPE_INVALID');
  return group;
}

function kkAssignMissingAssetsForPreparedBooking_(bookingRow, nextStatus, eventDate) {
  const status = String(nextStatus || '').toLowerCase().trim();
  // Pending/confirmed bookings reserve stock by package count. A physical Asset ID is
  // assigned only when admin prepares or hands over the equipment.
  if (!['prepared', 'picked_up'].includes(status)) return bookingRow;

  const next = bookingRow;
  kkAssertBookingAssetShape_(next, false);
  const packageType = String(next[8] || '').toLowerCase().trim();
  const needsPhone = packageType === 'phone_only' || packageType === 'phone_lens_bundle';
  const needsLens = packageType === 'lens_only' || packageType === 'phone_lens_bundle';
  if ((!needsPhone || String(next[9] || '').trim()) && (!needsLens || String(next[10] || '').trim())) return next;

  const selectedTemplateId=kkBookingTemplateIdFromNote_(next[19]);
  const spec=selectedTemplateId?kkGetPackageByTemplateId_(selectedTemplateId):kkGetPackageSpecByType_(packageType);
  if(String(spec.package_type||'').toLowerCase().trim()!==packageType)throw new Error('Booking template/type mismatch');
  if (needsPhone && !String(next[9] || '').trim()) {
    next[9] = kkFindAvailableAsset_('phone', kkRequireBookingAssetGroup_(spec.model_group), eventDate);
  }
  if (needsLens && !String(next[10] || '').trim()) {
    next[10] = kkFindAvailableAsset_('lens', kkRequireBookingAssetGroup_(spec.lens_group), eventDate);
  }
  kkAssertBookingAssetShape_(next, true);
  return next;
}

function kkEventDateMap_() {
  const map = Object.create(null);
  kkGetValues_(KK.events, 5, 1, 3).forEach(r => {
    const id = String(r[0] || '').trim();
    if (!id) return;
    // Duplicate event IDs cannot establish a reliable reservation date.
    map[id] = Object.prototype.hasOwnProperty.call(map, id) ? null : r[2];
  });
  return map;
}

// A physical hold with an orphaned/ambiguous/unparseable event date is
// conservatively treated as a collision for that ID on any date.
function kkPhysicalHoldMayOverlapDate_(storedDate, targetDate) {
  if (!storedDate) return true;
  try { return kkSameDate_(storedDate, targetDate); }
  catch (_) { return true; }
}

function kkAssertEventDateChangeSafe_(eventId, nextEventDate) {
  const eid = String(eventId || '').trim();
  if (!eid || !nextEventDate) return true;
  const currentEvent = kkGetEventById_(eid);
  if (currentEvent && currentEvent.event_date && kkSameDate_(currentEvent.event_date, nextEventDate)) return true;

  const eventDates = kkEventDateMap_();
  const bookings = kkGetValues_(KK.bookings, 5, 1, 20);
  const moving = { phone: Object.create(null), lens: Object.create(null) };

  bookings.forEach(r => {
    const status = String(r[2] || '').toLowerCase().trim();
    if (!kkActiveHold_(status) || String(r[3] || '').trim() !== eid) return;
    const phoneId = String(r[9] || '').trim();
    const lensId = String(r[10] || '').trim();
    if (phoneId) moving.phone[phoneId] = true;
    if (lensId) moving.lens[lensId] = true;
  });
  if (!Object.keys(moving.phone).length && !Object.keys(moving.lens).length) return true;

  bookings.forEach(r => {
    const status = String(r[2] || '').toLowerCase().trim();
    const otherEventId = String(r[3] || '').trim();
    if (!kkActiveHold_(status) || otherEventId === eid) return;
    const otherDate = eventDates[otherEventId];
    if (!kkPhysicalHoldMayOverlapDate_(otherDate, nextEventDate)) return;
    const phoneId = String(r[9] || '').trim();
    const lensId = String(r[10] || '').trim();
    if (phoneId && kkAssetHeldByBooking_(moving, phoneId)) {
      throw new Error('EVENT_DATE_ASSET_COLLISION: ' + phoneId + ' is already reserved by ' + otherEventId + ' on ' + kkDateKey_(nextEventDate));
    }
    if (lensId && kkAssetHeldByBooking_(moving, lensId)) {
      throw new Error('EVENT_DATE_ASSET_COLLISION: ' + lensId + ' is already reserved by ' + otherEventId + ' on ' + kkDateKey_(nextEventDate));
    }
  });
  return true;
}


function kkBookedAssetIdsForDate_(eventDate, excludeRow) {
  const eventDates = kkEventDateMap_();
  const booked = { phone: Object.create(null), lens: Object.create(null) };
  const skipRow = Number(excludeRow || 0);
  const rows = kkGetValues_(KK.bookings, 5, 3, 9);
  rows.forEach((r, i) => {
    const sourceRow = i + 5;
    if (skipRow && sourceRow === skipRow) return;
    const status = r[0];
    const eventId = r[1];
    const phoneId = r[7];
    const lensId = r[8];
    if (!kkActiveHold_(status)) return;
    if (!kkPhysicalHoldMayOverlapDate_(eventDates[String(eventId || '').trim()], eventDate)) return;
    if (phoneId) booked.phone[String(phoneId).trim()] = true;
    if (lensId) booked.lens[String(lensId).trim()] = true;
  });
  return booked;
}

// Physical asset IDs are global identities, independent of type or model.
function kkAssetIdentityCounts_(rows) {
  const counts = new Map();
  for (const row of rows) {
    const id = String(row[0] || '').trim();
    if (id) counts.set(id, (counts.get(id) || 0) + 1);
  }
  return counts;
}

function kkAssetHeldByBooking_(booked, assetId) {
  return ['phone', 'lens'].some(type =>
    Object.prototype.hasOwnProperty.call(booked[type] || {}, assetId) && !!booked[type][assetId]);
}

function kkFindAvailableAsset_(assetType, modelGroup, eventDate) {
  const type = String(assetType || '').toLowerCase();
  const model = String(modelGroup || '').trim();
  if (!model || model === 'NONE') return '';
  const booked = kkBookedAssetIdsForDate_(eventDate);
  const rows = kkGetValues_(KK.assets, 5, 1, 7);
  const counts = kkAssetIdentityCounts_(rows);
  for (const r of rows) {
    const assetId = String(r[0] || '').trim();
    const rowType = String(r[1] || '').toLowerCase().trim();
    const rowModel = String(r[2] || '').trim();
    const status = String(r[4] || '').toLowerCase().trim();
    const rentable = kkAssetIsRentableAvailable_(status, r[6]);
    if (!assetId || rowType !== type || !kkAssetModelMatches_(type, rowModel, model) || !rentable) continue;
    if (!kkAssetDateEligible_(assetId,type,eventDate)) continue;
    if (counts.get(assetId) !== 1) throw new Error('ASSET_ID_AMBIGUOUS');
    if (kkAssetHeldByBooking_(booked, assetId)) continue;
    return assetId;
  }
  throw new Error(`No available ${type} asset for model ${model} on ${kkDateKey_(eventDate)}`);
}

function kkValidateManualAsset_(assetId, assetType, modelGroup, eventDate, excludeRow) {
  assetId = String(assetId || '').trim();
  if (!assetId) return;
  const type = String(assetType || '').toLowerCase().trim();
  const model = String(modelGroup || '').trim();
  const rows = kkGetValues_(KK.assets, 5, 1, 7);
  const booked = kkBookedAssetIdsForDate_(eventDate, excludeRow);
  if ((kkAssetIdentityCounts_(rows).get(assetId) || 0) > 1) throw new Error('ASSET_ID_AMBIGUOUS');
  let found = false;

  for (const r of rows) {
    const rowId = String(r[0] || '').trim();
    if (rowId !== assetId) continue;
    found = true;
    const rowType = String(r[1] || '').toLowerCase().trim();
    const rowModel = String(r[2] || '').trim();
    const status = String(r[4] || '').toLowerCase().trim();
    const rentable = kkAssetIsRentableAvailable_(status, r[6]);
    if (rowType !== type) throw new Error(`${assetId} is not a ${type} asset`);
    if (!kkAssetModelMatches_(type, rowModel, model)) throw new Error(`${assetId} model is ${rowModel}, expected compatible ${model}`);
    if (!rentable || !kkAssetDateEligible_(assetId,type,eventDate)) throw new Error(`${assetId} is not rentable/available on the event date`);
    if (kkAssetHeldByBooking_(booked, assetId)) throw new Error(`${assetId} is already booked on ${kkDateKey_(eventDate)}`);
    return;
  }
  if (!found) throw new Error(`Asset not found: ${assetId}`);
}

function kkCreateEventFromDashboard() {
  const ui = SpreadsheetApp.getUi();
  try {
    const eventInputs = kkRange_('KK_EVENT_CREATE_INPUTS', KK.dashboard, 'B6:B13').getValues().flat();
    const pkgRows = kkRange_('KK_EVENT_PACKAGE_ROWS', KK.dashboard, 'A17:I46').getValues();
    const overrides = [];
    const seen = {};
    pkgRows.forEach(row => {
      const usePkg = kkIsTrue_(row[0]);
      const templateId = String(row[1] || '').trim();
      const overridePrice = row[4];
      const hide = kkIsTrue_(row[5]);
      const overrideNote = row[6];
      const sortOverride = row[7];
      const useCaseOverride = row[8];
      if (!templateId || seen[templateId]) return;
      seen[templateId] = true;
      const shouldWrite = !usePkg || hide || overridePrice !== '' || overrideNote !== '' || sortOverride !== '' || useCaseOverride !== '';
      if (!shouldWrite) return;
      overrides.push({
        template_id: templateId,
        override_price: overridePrice === '' ? '' : overridePrice,
        active_override: (!usePkg || hide) ? false : '',
        override_note: overrideNote || '',
        sort_order_override: sortOverride === '' ? '' : sortOverride,
        use_case_override: useCaseOverride || ''
      });
    });

    const result = kkApiCreateEvent_({
      event_name: eventInputs[0],
      event_date: eventInputs[1],
      venue: eventInputs[2],
      poster_url: eventInputs[3],
      note: eventInputs[4],
      status: eventInputs[5] || 'open',
      active_on_web: kkBlank_(eventInputs[6]) ? true : kkIsTrue_(eventInputs[6]),
      event_price_overrides: overrides,
      visibility_changed_by: 'SHEET_DASHBOARD'
    });
    kkRange_('KK_EVENT_CREATED_ID', KK.dashboard, 'B13').setValue(result.event_id);
    ui.alert('Created event: ' + result.event_id);
  } catch (error) {
    ui.alert('❌ เกิดข้อผิดพลาด:\n' + (error && error.message ? error.message : String(error)));
  }
}

function kkNextAssetIds_(assetType, qty) {
  const type = String(assetType || '').toLowerCase().trim();
  const prefix = type === 'lens' ? 'LENS' : 'PHONE';
  const values = kkGetValues_(KK.assets, 5, 1, 1).flat().filter(String);
  let max = 0;
  values.forEach(id => {
    const m = String(id).match(new RegExp('^' + prefix + '-(\\d+)$'));
    if (m) max = Math.max(max, Number(m[1]));
  });
  return Array.from({ length: qty }, (_, i) => `${prefix}-${String(max + i + 1).padStart(3, '0')}`);
}

function kkAddAssetsFromDashboard() {
  const ui = SpreadsheetApp.getUi();
  try {
    const inputs = kkRange_('KK_ADD_ASSET_INPUTS', KK.dashboard, 'K6:K11').getValues().flat();
    const result = kkApiAddAssets_({
      asset_type: inputs[0],
      model_group: inputs[1],
      quantity: inputs[2],
      serial_prefix: inputs[3],
      status: inputs[4] || 'available',
      notes: inputs[5],
      rentable: String(inputs[4] || 'available').toLowerCase().trim() === 'available'
    });
    ui.alert('Added assets: ' + (result.asset_ids || []).join(', '));
  } catch (error) {
    ui.alert('❌ เกิดข้อผิดพลาด:\n' + (error && error.message ? error.message : String(error)));
  }
}

function kkUpdateAccessoryStockFromDashboard() {
  const ui = SpreadsheetApp.getUi();
  let lock = null;
  try {
    lock = kkAcquireDocumentLock_('update accessory stock', 12000);
    const rows = kkRange_('KK_ACCESSORY_INPUT_ROWS', KK.dashboard, 'J16:N26').getValues();
    const sh = kkSheet_(KK.accessories);
    const existing = kkGetValues_(KK.accessories, 5, 1, 1).flat();
    const rowByType = {};
    existing.forEach((v, i) => {
      const key = String(v || '').trim();
      if (key && rowByType[key] === undefined) rowByType[key] = i + 5;
    });
    let count = 0;
    const seenThisRun = {};
    rows.forEach(row => {
      const type = String(row[0] || '').trim();
      if (!type || seenThisRun[type]) return;
      seenThisRun[type] = true;
      const total = Number(row[1]);
      const damaged = Number(row[2] || 0);
      const notes = row[3] || '';
      if (!Number.isFinite(total) || !Number.isInteger(total) || total < 0) throw new Error('Accessory total_qty must be a non-negative integer: ' + type);
      if (!Number.isFinite(damaged) || !Number.isInteger(damaged) || damaged < 0) throw new Error('Accessory damaged_qty must be a non-negative integer: ' + type);
      if (damaged > total) throw new Error('Accessory damaged_qty cannot exceed total_qty: ' + type);
      let targetRow = rowByType[type];
      if (!targetRow) {
        targetRow = kkFirstEmptyRow_(KK.accessories, 1, 5, 1, 5);
        rowByType[type] = targetRow;
      }
      sh.getRange(targetRow, 1, 1, 3).setValues([[type, total, damaged]]);
      sh.getRange(targetRow, 5).setValue(notes);
      count++;
    });
    SpreadsheetApp.flush();
    ui.alert('Updated accessory rows: ' + count);
  } catch (error) {
    ui.alert('❌ เกิดข้อผิดพลาด:\n' + (error && error.message ? error.message : String(error)));
  } finally {
    if (lock) lock.releaseLock();
  }
}

function kkAddQuickBookingFromDashboard() {
  const ui = SpreadsheetApp.getUi();
  try {
    const bookingInputs = kkRange_('KK_QUICK_BOOKING_INPUTS', KK.dashboard, 'K31:K42').getValues().flat();
    const result = kkApiCreateBooking_({
      event_id: bookingInputs[0],
      template_id: bookingInputs[1],
      customer_name: bookingInputs[2],
      customer_contact: bookingInputs[3],
      customer_phone: bookingInputs[4],
      contact_channel: bookingInputs[5] || 'LINE',
      booking_status: bookingInputs[6] || 'confirmed',
      phone_asset_id: bookingInputs[7],
      lens_asset_id: bookingInputs[8],
      payment_status: bookingInputs[9] || 'unpaid',
      amount_received: bookingInputs[10],
      booking_note: bookingInputs[11]
    });
    kkRange_('KK_QUICK_BOOKING_ASSIGNED_ASSETS', KK.dashboard, 'K38:K39').setValues([[result.phone_asset_id || ''], [result.lens_asset_id || '']]);
    ui.alert(
      '✅ Added booking ' + (result.booking_id || '') + ' (row ' + (result.row_number || '-') + ')\n' +
      'Phone: ' + (result.phone_asset_id || '-') + '\nLens: ' + (result.lens_asset_id || '-')
    );
  } catch (error) {
    ui.alert('❌ เกิดข้อผิดพลาด:\n' + (error && error.message ? error.message : String(error)));
  }
}

function kkConvertEventDriveUrls() {
  let lock = null;
  try {
    lock = kkAcquireDocumentLock_('convert event poster URLs', 12000);
    const range = kkGetDynamicRange_(KK.events, 5, 5, 1);
    if (!range) return kkSafeAlert_('No events to convert.');
    const values = range.getValues();
    let count = 0;
    values.forEach((r, i) => {
      const before = r[0];
      const after = kkPosterForWrite_(before).url;
      if (before && before !== after) { values[i][0] = after; count++; }
    });
    if (count > 0) {
      range.setValues(values);
      SpreadsheetApp.flush();
    }
    kkSafeAlert_('Converted image URLs: ' + count);
  } finally {
    if (lock) lock.releaseLock();
  }
}

function kkRunBasicHealthCheck() {
  SpreadsheetApp.flush();
  const sh = kkCanonicalWorkbook_().getSheetByName(KK.health);
  if (sh) SpreadsheetApp.setActiveSheet(sh);
  kkSafeAlert_('Health Check recalculated. Please review rows with CHECK.');
}

function kkApiJson_(obj, statusCode) {
  const output = ContentService.createTextOutput(JSON.stringify(obj));
  output.setMimeType(ContentService.MimeType.JSON);
  return output;
}

function kkApiOk_(data) {
  return Object.assign({ ok: true }, data || {});
}

function kkApiFail_(err) {
  return { ok: false, error: err && err.message ? err.message : String(err) };
}

function kkApiRequireKey_(payload) {
  const expected = String(PropertiesService.getScriptProperties().getProperty('KK_ADMIN_API_KEY') || '').trim();
  const provided = String(payload && payload.apiKey || '').trim();
  if (!expected) throw new Error('Missing Script Property KK_ADMIN_API_KEY. In Google Sheet menu, run KK Admin > CRM: Generate Admin API Key.');
  let diff = expected.length ^ provided.length;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ (provided.charCodeAt(i) || 0);
  if (!provided || diff !== 0) throw new Error('Invalid admin API key');
}

// Separate, read-only capability. The existing Admin key can create/update
// bookings and MUST NOT be accepted for private Core reads.
function kkApiRequirePrivateReadKey_(payload){
  const props=PropertiesService.getScriptProperties();
  const expected=String(props.getProperty('KK_CORE_PRIVATE_READ_KEY')||'');
  const admin=String(props.getProperty('KK_ADMIN_API_KEY')||'').trim();
  const supplied=String(payload&&payload.readKey||'');
  // Match the exact raw owner-local base64url key contract. Never normalize
  // either credential: whitespace changes the key at the transport boundary.
  if(expected.length<32 || expected!==expected.trim() ||
     !/^[A-Za-z0-9_-]+$/.test(expected) ||
     (admin&&expected===admin))throw new Error('PRIVATE_CORE_READER_KEY_NOT_READY');
  // Fixed-size comparison avoids an early exit on a wrong byte.
  let difference=expected.length^supplied.length;
  for(let i=0;i<expected.length;i++) difference|=expected.charCodeAt(i)^(supplied.charCodeAt(i)||0);
  if(difference!==0)throw new Error('PRIVATE_CORE_READER_KEY_INVALID');
}

// Zero-cost fallback when Google service-account provisioning is unavailable.
// Explicitly disabled by default in Script Properties. The dedicated
// KK_CORE_PRIVATE_READ_KEY (NOT the mutating Admin API key) authenticates reads.
// The action is selected before authentication but dispatch is AFTER auth. No
// ad-hoc tabs or arbitrary A1 ranges are accepted.
const KK_PRIVATE_CORE_READ_ALLOWLIST = Object.freeze({
  '01_Events':['A4:I','A4:Z'],
  '00_Master_Booking':['A4:X'],
  '02_Assets':['A4:G'],
  '03_Packages':['A4:J'],
  '04_Event_Overrides':['A4:G'],
  '08_Web_Ready':['A4:K','A4:J500'],
  '09_Web_Packages':['A4:N','A4:M','A4:L'],
  '11_Customer_Stats':['A1:H'],
  '10_Admin_Health_Check':['A4:D','A4:B40'],
  'Model_Master':['A4:E'],
  '18_Event_Visibility_Locks':['A1:N','A1:N500'],
  '_Rental_Dashboard_Data':['A1:O'],
  '13_Event_Archive':['A1:Z']
});
const KK_PRIVATE_CORE_CACHE_TTL_SEC_ = 1800;
const KK_PRIVATE_CORE_ADMIN_CACHE_TTL_SEC_ = 1800;
const KK_PRIVATE_CORE_CACHE_ASCII_CHUNK_ = 80000;
const KK_PRIVATE_CORE_CACHE_RAW_CHUNK_ = 28000;
const KK_PRIVATE_CORE_CACHE_MAX_CHUNKS_ = 20;
const KK_PRIVATE_CORE_CACHEABLE_SHEETS_ = Object.freeze({
  // Live inventory/pricing is formula-derived and can change via external Sheets API writes.
  // Those writes do not invoke kkPrivateCoreCacheInvalidate_. Never cache these two feeds
  // independently in GAS; Vercel can still coalesce the dual-tab read.
  // 08_Web_Ready and 09_Web_Packages intentionally excluded.
  '01_Events': 1800,
  '02_Assets': 1800,
  '03_Packages': 1800,
  '04_Event_Overrides': 1800,
  '10_Admin_Health_Check': 1800,
  '11_Customer_Stats': 1800,
  '18_Event_Visibility_Locks': 1800,
  'Model_Master': 1800,
  '_Rental_Dashboard_Data': 1800,
  '13_Event_Archive': 1800
});
// Keep getDisplayValues() for tabs with leading-zero phone numbers or custom time formats;
// use 3-4x faster getValues() + deterministic formatting for reference/catalog tabs.
const KK_PRIVATE_CORE_DISPLAY_ONLY_SHEETS_ = Object.freeze({
  '00_Master_Booking': true,
  '11_Customer_Stats': true,
  '_Rental_Dashboard_Data': true
});

function kkPrivateCoreEffectiveEnd_(sh, sheet, start, requestedEnd) {
  // 00_Master_Booking has pre-filled empty-string formulas in Y..AM down to row 1000;
  // scanning cols A:D via getValues() avoids calling getDisplayValues() on ~880 blank rows.
  if (sheet !== '00_Master_Booking' || requestedEnd <= start + 200) return requestedEnd;
  try {
    const probeRng = sh.getRange('A' + start + ':D' + requestedEnd);
    if (!probeRng || typeof probeRng.getValues !== 'function') return requestedEnd;
    const probe = probeRng.getValues();
    let lastIdx = 0;
    for (let i = probe.length - 1; i >= 1; i--) {
      const r = probe[i];
      if (r && (r[0] !== '' && r[0] !== null && r[0] !== undefined ||
                r[3] !== '' && r[3] !== null && r[3] !== undefined)) {
        lastIdx = i;
        break;
      }
    }
    return start + lastIdx;
  } catch (_) {
    return requestedEnd;
  }
}

function kkPrivateCoreTrimTrailingEmpty_(rows) {
  if (!Array.isArray(rows) || rows.length <= 1) return rows;
  let end = rows.length - 1;
  while (end > 0) {
    const r = rows[end];
    let hasValue = false;
    if (Array.isArray(r)) {
      for (let i = 0; i < r.length; i++) {
        if (r[i] !== '' && r[i] !== null && r[i] !== undefined) { hasValue = true; break; }
      }
    }
    if (hasValue) break;
    end--;
  }
  return end === rows.length - 1 ? rows : rows.slice(0, end + 1);
}

function kkPrivateCoreReadRangeValues_(rng, sheet, tz) {
  let values;
  if (!Object.prototype.hasOwnProperty.call(KK_PRIVATE_CORE_DISPLAY_ONLY_SHEETS_, sheet) && typeof rng.getValues === 'function') {
    values = rng.getValues().map(function(row) {
      return row.map(function(v) {
        if (v === null || v === undefined) return '';
        if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
        if (v instanceof Date && typeof Utilities !== 'undefined' && Utilities && typeof Utilities.formatDate === 'function') {
          return Utilities.formatDate(v, tz, 'dd/MM/yyyy');
        }
        return String(v);
      });
    });
  } else {
    values = rng.getDisplayValues();
  }
  return kkPrivateCoreTrimTrailingEmpty_(values);
}

function kkPrivateCoreCacheKey_(boundId, sheet, range) {
  if (!Object.prototype.hasOwnProperty.call(KK_PRIVATE_CORE_CACHEABLE_SHEETS_, sheet)) return '';
  return 'KK_PCR_V2:' + String(boundId || '').slice(0, 16) + ':' + sheet + ':' + range;
}

function kkPrivateCoreCacheTtl_(sheet) {
  return KK_PRIVATE_CORE_CACHEABLE_SHEETS_[sheet] || KK_PRIVATE_CORE_ADMIN_CACHE_TTL_SEC_;
}

function kkPrivateCoreCacheGet_(cacheKey, boundId) {
  if (!cacheKey || typeof CacheService === 'undefined' || !CacheService || typeof CacheService.getScriptCache !== 'function') return null;
  try {
    const cache = CacheService.getScriptCache();
    const metaRaw = cache.get(cacheKey + ':m');
    if (!metaRaw) return null;
    const meta = JSON.parse(metaRaw);
    if (!meta || meta.spreadsheet_id !== boundId || !Number.isInteger(meta.chunks) || meta.chunks < 1 || meta.chunks > KK_PRIVATE_CORE_CACHE_MAX_CHUNKS_) return null;
    const keys = [];
    for (let i = 0; i < meta.chunks; i++) keys.push(cacheKey + ':c' + i);
    const map = cache.getAll(keys);
    let encoded = '';
    for (let i = 0; i < keys.length; i++) {
      if (typeof map[keys[i]] !== 'string') return null;
      encoded += map[keys[i]];
    }
    let raw = encoded;
    if (meta.enc === 'gz64') {
      if (typeof Utilities === 'undefined' || !Utilities || typeof Utilities.ungzip !== 'function' || typeof Utilities.base64Decode !== 'function' || typeof Utilities.newBlob !== 'function') return null;
      raw = Utilities.ungzip(Utilities.newBlob(Utilities.base64Decode(encoded), 'application/x-gzip')).getDataAsString('UTF-8');
    }
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.spreadsheet_id !== boundId || !Array.isArray(parsed.values)) return null;
    return parsed;
  } catch (_) {
    return null;
  }
}

function kkPrivateCoreCacheGetMany_(cacheKeys, boundId) {
  const out = {};
  if (!Array.isArray(cacheKeys) || !cacheKeys.length || typeof CacheService === 'undefined' || !CacheService || typeof CacheService.getScriptCache !== 'function') return out;
  try {
    const cache = CacheService.getScriptCache();
    const uniqueKeys = [];
    const seen = {};
    for (let i = 0; i < cacheKeys.length; i++) {
      const k = cacheKeys[i];
      if (k && !seen[k]) { seen[k] = true; uniqueKeys.push(k); }
    }
    if (!uniqueKeys.length) return out;
    const metaKeys = uniqueKeys.map(function(k) { return k + ':m'; });
    const metaMap = cache.getAll(metaKeys) || {};
    const parsedMetas = [];
    const chunkKeys = [];
    for (let i = 0; i < uniqueKeys.length; i++) {
      const k = uniqueKeys[i];
      const metaRaw = metaMap[k + ':m'];
      if (!metaRaw) continue;
      let meta;
      try { meta = JSON.parse(metaRaw); } catch (_) { continue; }
      if (!meta || meta.spreadsheet_id !== boundId || !Number.isInteger(meta.chunks) || meta.chunks < 1 || meta.chunks > KK_PRIVATE_CORE_CACHE_MAX_CHUNKS_) continue;
      const keys = [];
      for (let c = 0; c < meta.chunks; c++) {
        const ck = k + ':c' + c;
        keys.push(ck);
        chunkKeys.push(ck);
      }
      parsedMetas.push({ key: k, meta: meta, chunkKeys: keys });
    }
    if (!parsedMetas.length) return out;
    const chunkMap = cache.getAll(chunkKeys) || {};
    for (let i = 0; i < parsedMetas.length; i++) {
      const item = parsedMetas[i];
      let encoded = '';
      let complete = true;
      for (let c = 0; c < item.chunkKeys.length; c++) {
        const piece = chunkMap[item.chunkKeys[c]];
        if (typeof piece !== 'string') { complete = false; break; }
        encoded += piece;
      }
      if (!complete) continue;
      try {
        let raw = encoded;
        if (item.meta.enc === 'gz64') {
          if (typeof Utilities === 'undefined' || !Utilities || typeof Utilities.ungzip !== 'function' || typeof Utilities.base64Decode !== 'function' || typeof Utilities.newBlob !== 'function') continue;
          raw = Utilities.ungzip(Utilities.newBlob(Utilities.base64Decode(encoded), 'application/x-gzip')).getDataAsString('UTF-8');
        }
        const parsed = JSON.parse(raw);
        if (parsed && parsed.spreadsheet_id === boundId && Array.isArray(parsed.values)) {
          out[item.key] = parsed;
        }
      } catch (_) { continue; }
    }
  } catch (_) {}
  return out;
}

function kkPrivateCoreCachePut_(cacheKey, data, ttlSec) {
  if (!cacheKey || typeof CacheService === 'undefined' || !CacheService || typeof CacheService.getScriptCache !== 'function') return;
  try {
    const raw = JSON.stringify(data);
    let encoded = raw;
    let enc = 'raw';
    let chunkSize = KK_PRIVATE_CORE_CACHE_RAW_CHUNK_;
    if (typeof Utilities !== 'undefined' && Utilities && typeof Utilities.gzip === 'function' && typeof Utilities.newBlob === 'function' && typeof Utilities.base64Encode === 'function') {
      encoded = Utilities.base64Encode(Utilities.gzip(Utilities.newBlob(raw, 'application/json')).getBytes());
      enc = 'gz64';
      chunkSize = KK_PRIVATE_CORE_CACHE_ASCII_CHUNK_;
    }
    const chunks = Math.ceil(encoded.length / chunkSize);
    if (chunks < 1 || chunks > KK_PRIVATE_CORE_CACHE_MAX_CHUNKS_) return;
    const batch = {};
    for (let i = 0; i < chunks; i++) {
      batch[cacheKey + ':c' + i] = encoded.slice(i * chunkSize, (i + 1) * chunkSize);
    }
    batch[cacheKey + ':m'] = JSON.stringify({ spreadsheet_id: data.spreadsheet_id, chunks: chunks, enc: enc });
    CacheService.getScriptCache().putAll(batch, Number(ttlSec) || KK_PRIVATE_CORE_CACHE_TTL_SEC_);
  } catch (_) {}
}

const KK_PRIVATE_CORE_ACTION_INVALIDATION_ = Object.freeze({
  createBooking: ['10_Admin_Health_Check', '11_Customer_Stats', '_Rental_Dashboard_Data'],
  updateBooking: ['10_Admin_Health_Check', '11_Customer_Stats', '_Rental_Dashboard_Data'],
  createBookingDriveFolder: ['10_Admin_Health_Check'],
  cleanupExpiredDriveFolders: ['10_Admin_Health_Check'],
  createLineBookingPending: ['10_Admin_Health_Check', '11_Customer_Stats'],
  decideLineBookingPending: ['10_Admin_Health_Check', '11_Customer_Stats', '_Rental_Dashboard_Data'],
  acceptLineBookingTerms: ['10_Admin_Health_Check'],
  createEvent: ['01_Events', '04_Event_Overrides', '18_Event_Visibility_Locks', '10_Admin_Health_Check', '_Rental_Dashboard_Data'],
  updateEvent: ['01_Events', '04_Event_Overrides', '18_Event_Visibility_Locks', '10_Admin_Health_Check', '_Rental_Dashboard_Data'],
  bulkSetEventPackageVisibility: ['01_Events', '04_Event_Overrides', '18_Event_Visibility_Locks', '10_Admin_Health_Check'],
  uploadPoster: ['10_Admin_Health_Check'],
  upsertEventOverride: ['04_Event_Overrides', '10_Admin_Health_Check'],
  createPackage: ['03_Packages', '10_Admin_Health_Check'],
  updatePackage: ['03_Packages', '10_Admin_Health_Check'],
  addAssets: ['02_Assets', 'Model_Master', '10_Admin_Health_Check'],
  updateAsset: ['02_Assets', 'Model_Master', '10_Admin_Health_Check'],
  deleteAsset: ['02_Assets', 'Model_Master', '10_Admin_Health_Check'],
  updateAccessoryStock: ['10_Admin_Health_Check']
});
const KK_PRIVATE_CORE_READ_ONLY_ACTIONS_ = Object.freeze([
  'snapshot', 'phase1Health', 'privateCoreRead', 'privateCoreReadBatch', 'listAccessories',
  'lineNativeConsentReadiness', 'lineOwnerOutboxReadiness', 'lineInitialOutboxReadiness'
]);

function kkPrivateCoreCacheInvalidate_(action) {
  if (typeof CacheService === 'undefined' || !CacheService || typeof CacheService.getScriptCache !== 'function') return;
  try {
    const boundId = String(PropertiesService.getScriptProperties().getProperty('KK_CANONICAL_WORKBOOK_ID') || '').trim();
    if (!boundId) return;
    const act = String(action || '').trim();
    const targetSheets = (act && Object.prototype.hasOwnProperty.call(KK_PRIVATE_CORE_ACTION_INVALIDATION_, act))
      ? KK_PRIVATE_CORE_ACTION_INVALIDATION_[act]
      : Object.keys(KK_PRIVATE_CORE_CACHEABLE_SHEETS_);
    const keys = [];
    targetSheets.forEach(function (sheetName) {
      if (!Object.prototype.hasOwnProperty.call(KK_PRIVATE_CORE_CACHEABLE_SHEETS_, sheetName)) return;
      const ranges = KK_PRIVATE_CORE_READ_ALLOWLIST[sheetName] || [];
      ranges.forEach(function (r) {
        keys.push(kkPrivateCoreCacheKey_(boundId, sheetName, r) + ':m');
      });
    });
    if (keys.length) CacheService.getScriptCache().removeAll(keys);
  } catch (_) {}
}

function kkClearPrivateCoreCache() {
  kkPrivateCoreCacheInvalidate_();
  Logger.log('KK_PRIVATE_CORE_CACHE_CLEARED ' + new Date().toISOString());
  return { cleared: true };
}

function kkApiPrivateCoreRead_(payload){
  const props=PropertiesService.getScriptProperties();
  if(String(props.getProperty('KK_CORE_PRIVATE_READ_ENABLED')||'')!=='1') throw new Error('PRIVATE_CORE_READ_DISABLED');
  const runtimeFlag=String(props.getProperty('KK_CANONICAL_RUNTIME_ENABLED')||'');
  if(runtimeFlag!=='0' && runtimeFlag!=='1') throw new Error('CANONICAL_RUNTIME_FLAG_INVALID');
  const boundId=kkCanonicalOwnerBinding_();
  if(String(payload&&payload.coreSheetId||'')!==boundId) throw new Error('PRIVATE_CORE_ID_MISMATCH');
  const sheet=String(payload&&payload.sheet||'');
  const range=String(payload&&payload.range||'');
  if(!Object.prototype.hasOwnProperty.call(KK_PRIVATE_CORE_READ_ALLOWLIST,sheet) ||
     KK_PRIVATE_CORE_READ_ALLOWLIST[sheet].indexOf(range)<0) throw new Error('PRIVATE_CORE_RANGE_DENIED');
  const match=range.match(/^([A-Z]+)(\d+):([A-Z]+)(\d*)$/);
  if(!match) throw new Error('PRIVATE_CORE_RANGE_INVALID');
  const cacheKey=(typeof kkPrivateCoreCacheKey_==='function')?kkPrivateCoreCacheKey_(boundId,sheet,range):'';
  const cached=(cacheKey&&typeof kkPrivateCoreCacheGet_==='function')?kkPrivateCoreCacheGet_(cacheKey,boundId):null;
  if(cached) return {data:cached};
  const ss=SpreadsheetApp.openById(boundId);
  if(!ss || ss.getId()!==boundId) throw new Error('CANONICAL_WORKBOOK_ID_MISMATCH');
  const sh=ss.getSheetByName(sheet);
  if(!sh) throw new Error('PRIVATE_CORE_SOURCE_MISSING');
  const start=Number(match[2]);
  const requestedEnd=match[4]?Number(match[4]):sh.getLastRow();
  // Refuse huge datasets rather than secretly truncating or consuming paid quota.
  if(requestedEnd>4000 || requestedEnd<start) throw new Error('PRIVATE_CORE_RANGE_NOT_READY');
  const effectiveEnd=(!match[4] && typeof kkPrivateCoreEffectiveEnd_==='function')?kkPrivateCoreEffectiveEnd_(sh,sheet,start,requestedEnd):requestedEnd;
  const safeRange=match[1]+start+':'+match[3]+effectiveEnd;
  const rng=sh.getRange(safeRange);
  const tz=(typeof Session!=='undefined'&&Session&&typeof Session.getScriptTimeZone==='function')?Session.getScriptTimeZone():'Asia/Bangkok';
  const values=(typeof kkPrivateCoreReadRangeValues_==='function')?kkPrivateCoreReadRangeValues_(rng,sheet,tz):rng.getDisplayValues();
  const result={spreadsheet_id:ss.getId(),sheet:sheet,range:range,values:values};
  if(cacheKey&&typeof kkPrivateCoreCachePut_==='function') {
    const ttl=(typeof kkPrivateCoreCacheTtl_==='function')?kkPrivateCoreCacheTtl_(sheet):300;
    kkPrivateCoreCachePut_(cacheKey,result,ttl);
  }
  return {data:result};
}

function kkApiPrivateCoreReadBatch_(payload){
  const props=PropertiesService.getScriptProperties();
  if(String(props.getProperty('KK_CORE_PRIVATE_READ_ENABLED')||'')!=='1') throw new Error('PRIVATE_CORE_READ_DISABLED');
  const runtimeFlag=String(props.getProperty('KK_CANONICAL_RUNTIME_ENABLED')||'');
  if(runtimeFlag!=='0' && runtimeFlag!=='1') throw new Error('CANONICAL_RUNTIME_FLAG_INVALID');
  const boundId=kkCanonicalOwnerBinding_();
  if(String(payload&&payload.coreSheetId||'')!==boundId) throw new Error('PRIVATE_CORE_ID_MISMATCH');
  const reqItems=Array.isArray(payload&&payload.items)?payload.items:null;
  if(!reqItems || !reqItems.length || reqItems.length>15) throw new Error('PRIVATE_CORE_BATCH_INVALID');
  const parsed=reqItems.map(function(item){
    const sheet=String(item&&item.sheet||'');
    const range=String(item&&item.range||'');
    if(!Object.prototype.hasOwnProperty.call(KK_PRIVATE_CORE_READ_ALLOWLIST,sheet) ||
       KK_PRIVATE_CORE_READ_ALLOWLIST[sheet].indexOf(range)<0) throw new Error('PRIVATE_CORE_RANGE_DENIED');
    const match=range.match(/^([A-Z]+)(\d+):([A-Z]+)(\d*)$/);
    if(!match) throw new Error('PRIVATE_CORE_RANGE_INVALID');
    const cacheKey=(typeof kkPrivateCoreCacheKey_==='function')?kkPrivateCoreCacheKey_(boundId,sheet,range):'';
    return {sheet:sheet,range:range,match:match,cacheKey:cacheKey,cached:null};
  });
  const cacheHits=(typeof kkPrivateCoreCacheGetMany_==='function')
    ? kkPrivateCoreCacheGetMany_(parsed.map(function(e){return e.cacheKey;}),boundId)
    : {};
  parsed.forEach(function(entry){
    if(entry.cacheKey && cacheHits[entry.cacheKey]) entry.cached=cacheHits[entry.cacheKey];
  });
  let ss=null;
  const tz=(typeof Session!=='undefined'&&Session&&typeof Session.getScriptTimeZone==='function')?Session.getScriptTimeZone():'Asia/Bangkok';
  const items=parsed.map(function(entry){
    if(entry.cached) return entry.cached;
    if(!ss){
      ss=SpreadsheetApp.openById(boundId);
      if(!ss || ss.getId()!==boundId) throw new Error('CANONICAL_WORKBOOK_ID_MISMATCH');
    }
    const sh=ss.getSheetByName(entry.sheet);
    if(!sh) throw new Error('PRIVATE_CORE_SOURCE_MISSING');
    const start=Number(entry.match[2]);
    const requestedEnd=entry.match[4]?Number(entry.match[4]):sh.getLastRow();
    if(requestedEnd>4000 || requestedEnd<start) throw new Error('PRIVATE_CORE_RANGE_NOT_READY');
    const effectiveEnd=(!entry.match[4] && typeof kkPrivateCoreEffectiveEnd_==='function')?kkPrivateCoreEffectiveEnd_(sh,entry.sheet,start,requestedEnd):requestedEnd;
    const safeRange=entry.match[1]+start+':'+entry.match[3]+effectiveEnd;
    const rng=sh.getRange(safeRange);
    const values=kkPrivateCoreReadRangeValues_(rng,entry.sheet,tz);
    const result={spreadsheet_id:ss.getId(),sheet:entry.sheet,range:entry.range,values:values};
    if(entry.cacheKey&&typeof kkPrivateCoreCachePut_==='function'){
      const ttl=(typeof kkPrivateCoreCacheTtl_==='function')?kkPrivateCoreCacheTtl_(entry.sheet):300;
      kkPrivateCoreCachePut_(entry.cacheKey,result,ttl);
    }
    return result;
  });
  return {data:{spreadsheet_id:boundId,items:items}};
}


// Historical helper names retained for callers; both now use ONE ScriptLock.
// Never fall back to DocumentLock: Web Apps return null and split lock domains
// would allow concurrent writes during migration.
function kkAcquireDocumentLock_(label, waitMs) {
  kkCanonicalRuntimeBinding_();
  const lock = LockService.getScriptLock();
  if (!lock) throw new Error('CANONICAL_SCRIPT_LOCK_UNAVAILABLE');
  const ms = Math.max(1000, Number(waitMs || 8000));
  if (!lock.tryLock(ms)) {
    throw new Error('ระบบกำลังบันทึก/คำนวณจากคำสั่งก่อนหน้าอยู่ กรุณารอ 10-20 วินาทีแล้วกดอีกครั้ง (' + String(label || 'document lock') + ')');
  }
  return lock;
}

function kkTryDocumentLock_(label, waitMs) {
  kkCanonicalRuntimeBinding_();
  const lock = LockService.getScriptLock();
  if (!lock) throw new Error('CANONICAL_SCRIPT_LOCK_UNAVAILABLE');
  const ms = Math.max(1000, Number(waitMs || 3000));
  if (!lock.tryLock(ms)) {
    Logger.log('Skipped lock-dependent background task because document lock is busy: ' + String(label || 'document lock'));
    return null;
  }
  return lock;
}

function doPost(e) {
  const startedAt = Date.now();
  let payload = {};
  let action = '';
  let keyOk = false;
  // Keep dispatch classification local so the private-read-only route remains
  // independently executable without initial-notification helper dependencies.
  const isInitialAction=function(){
    return ['lineInitialOutboxReadiness','claimLineBookingInitialDelivery','settleLineBookingInitialDelivery'].includes(action) ||
      (action==='createLineBookingPending' && payload && (payload.initial_notification || payload.initial_dispatch_key ||
        (typeof kkLineInitialOutboxEnabled_==='function' && kkLineInitialOutboxEnabled_())));
  };
  const assertTestWriter=function(){
    if(!['createLineBookingPending','acceptLineBookingTerms','decideLineBookingPending',
      'lineNativeConsentReadiness','lineInitialOutboxReadiness','lineOwnerOutboxReadiness',
      'claimLineBookingInitialDelivery','settleLineBookingInitialDelivery',
      'claimLineBookingDecisionDelivery','settleLineBookingDecisionDelivery'].includes(action))return false;
    const configured=PropertiesService.getScriptProperties().getProperty('KK_LINE_BOOKING_TEST_SHEET_ID');
    const requested=payload.line_test_sheet_id;
    if(!configured && requested===undefined)return false;
    const workbook=kkCanonicalWorkbook_();
    if(typeof configured!=='string'||!/^[A-Za-z0-9_-]{20,200}$/.test(configured)||
        requested!==configured||workbook.getId()!==configured||!kkLineNativeConsentEnabled_())
      throw new Error('LINE_BOOKING_TEST_WRITER_UNVERIFIED');
    return true;
  };
  try {
    payload = e && e.postData && e.postData.contents ? JSON.parse(e.postData.contents) : {};
    action = String(payload.action || '').trim();
    let testWriter = false;
    if(action==='privateCoreRead') {
      kkApiRequirePrivateReadKey_(payload);
    } else if(action==='privateCoreReadBatch') {
      kkApiRequirePrivateReadKey_(payload);
    } else {
      kkApiRequireKey_(payload);
      kkCanonicalWorkbook_();
      testWriter=assertTestWriter();
    }
    keyOk = true;
    let result;

    switch (action) {
      case 'snapshot': result = kkApiSnapshot_(payload); break;
      case 'privateCoreRead': result = kkApiPrivateCoreRead_(payload); break;
      case 'privateCoreReadBatch': result = kkApiPrivateCoreReadBatch_(payload); break;
      case 'phase1Health': result = { data: kkPhase1Diagnostics_(payload) }; break;
      case 'uploadPoster': result = kkApiUploadPoster_(payload); break;
      case 'createEvent': result = kkApiCreateEvent_(payload); break;
      case 'updateEvent': result = kkApiUpdateEvent_(payload); break;
      case 'createPackage': result = kkApiCreatePackage_(payload); break;
      case 'updatePackage': result = kkApiUpdatePackage_(payload); break;
      case 'upsertEventOverride': result = kkApiUpsertEventOverride_(payload); break;
      case 'bulkSetEventPackageVisibility': result = kkApiBulkSetEventPackageVisibility_(payload); break;
      case 'addAssets': result = kkApiAddAssets_(payload); break;
      case 'updateAsset': result = kkApiUpdateAsset_(payload); break;
      case 'deleteAsset': result = kkApiDeleteAsset_(payload); break;
      case 'listAccessories': result = kkApiListAccessories_(); break;
      case 'updateAccessoryStock': result = kkApiUpdateAccessoryStock_(payload); break;
      case 'createBooking': result = kkApiCreateBooking_(payload); break;
      case 'createLineBookingPending': result = kkApiCreateLineBookingPending_(payload); break;
      case 'acceptLineBookingTerms': result = kkApiAcceptLineBookingTerms_(payload); break;
      case 'lineNativeConsentReadiness':
        result = kkApiLineNativeConsentReadiness_(payload);
        if(testWriter)result.line_test_writer_version='KK_LINE_TEST_WRITER_V2';
        break;
      case 'decideLineBookingPending': result = kkApiDecideLineBookingPending_(payload); break;
      case 'lineOwnerOutboxReadiness':
        result = kkApiLineOwnerOutboxReadiness_(payload);
        if(testWriter)result.line_test_writer_version='KK_LINE_TEST_WRITER_V2';
        break;
      case 'claimLineBookingDecisionDelivery': result = kkApiClaimLineBookingDecisionDelivery_(payload); break;
      case 'settleLineBookingDecisionDelivery': result = kkApiSettleLineBookingDecisionDelivery_(payload); break;
      case 'lineInitialOutboxReadiness': result = kkApiLineInitialOutboxReadiness_(payload); break;
      case 'claimLineBookingInitialDelivery': result = kkApiClaimLineBookingInitialDelivery_(payload); break;
      case 'settleLineBookingInitialDelivery': result = kkApiSettleLineBookingInitialDelivery_(payload); break;
      case 'updateBooking': result = kkApiUpdateBooking_(payload); break;
      case 'createBookingDriveFolder': result = kkApiCreateBookingDriveFolder_(payload); break;
      case 'cleanupExpiredDriveFolders': result = kkApiCleanupExpiredDriveFolders_(payload); break;
      case 'cleanupOldData': result = kkApiCleanupOldData_(payload); break;
      default: throw new Error('Unknown action: ' + action);
    }
    if (isInitialAction()) {
      // Initial context contains private customer details. Persist transition
      // metadata only, including for the create-Pending producer action.
      kkAuditLog_(action, {booking_id:payload.booking_id}, {
        booking_id:result.booking_id,outbox_id:result.outbox_id,state:result.state
      },startedAt);
    } else if (action === 'acceptLineBookingTerms' || action === 'lineNativeConsentReadiness' ||
        (action === 'decideLineBookingPending' && result && result.terms_confirmation_required===true)) {
      // Never log a customer LINE ID, recipient or private dispatcher credential.
      kkAuditLog_(action,{booking_id:payload.booking_id},{
        booking_id:result.booking_id,terms_confirmed:result.terms_confirmed===true,
        terms_confirmation_required:result.terms_confirmation_required===true,
        idempotent_replay:result.idempotent_replay
      },startedAt);
    } else if (action === 'lineOwnerOutboxReadiness' || action === 'claimLineBookingDecisionDelivery' || action === 'settleLineBookingDecisionDelivery' ||
        (action === 'decideLineBookingPending' && result && result.outbox_mode === KK_LINE_OWNER_OUTBOX_VERSION_)) {
      // This ledger contains LINE recipient IDs and credentials; the admin audit
      // stores only transition metadata, never the customer contact or secret.
      kkAuditLog_(action, { booking_id: payload.booking_id }, {
        booking_id: result.booking_id, outbox_id: result.outbox_id, outbox_state: result.outbox_state
      }, startedAt);
    } else if (action && action !== 'snapshot' && action !== 'phase1Health' && action !== 'listAccessories' && action !== 'privateCoreReadBatch' && action !== 'privateCoreRead') kkAuditLog_(action, payload, result, startedAt);
    if (action && typeof kkPrivateCoreCacheInvalidate_ === 'function' && KK_PRIVATE_CORE_READ_ONLY_ACTIONS_.indexOf(action) < 0) {
      kkPrivateCoreCacheInvalidate_(action);
    }
    return kkApiJson_(kkApiOk_(Object.assign({ admin_api_version: KK_ADMIN_VERSION }, result || {})));
  } catch (err) {
    if (keyOk && action && typeof kkPrivateCoreCacheInvalidate_ === 'function' && KK_PRIVATE_CORE_READ_ONLY_ACTIONS_.indexOf(action) < 0) {
      kkPrivateCoreCacheInvalidate_(action);
    }
    if (isInitialAction()) {
      const safeError=new Error('LINE_INITIAL_OUTBOX_ACTION_FAILED');
      if(keyOk)kkErrorLog_(action,{booking_id:String(payload.booking_id||'').trim()},safeError,startedAt);
      return kkApiJson_(Object.assign({admin_api_version:KK_ADMIN_VERSION},kkApiFail_(safeError)));
    }
    if (keyOk && (action === 'acceptLineBookingTerms' || action === 'lineNativeConsentReadiness')) {
      kkErrorLog_(action,{booking_id:String(payload.booking_id||'').trim()},
        new Error('LINE_NATIVE_CONSENT_ACTION_FAILED'),startedAt);
    } else if (keyOk && action === 'updateBooking' &&
        ['LINE_BOOKING_CONTACT_PINNED','LINE_BOOKING_CONTACT_READBACK_FAILED','LINE_OWNER_DECISION_REQUIRED'].includes(err?.message)) {
      kkErrorLog_(action,{booking_id:String(payload.booking_id||'').trim()},err,startedAt);
    } else if (keyOk && (action === 'lineOwnerOutboxReadiness' || action === 'claimLineBookingDecisionDelivery' || action === 'settleLineBookingDecisionDelivery')) {
      kkErrorLog_(action, {booking_id: String(payload.booking_id || '').trim()}, 
        new Error('LINE_OWNER_OUTBOX_ACTION_FAILED'), startedAt);
    } else if (keyOk && action !== 'privateCoreReadBatch' && action !== 'privateCoreRead') kkErrorLog_(action || (payload && payload.action) || '', payload, err, startedAt);
    if(action==='privateCoreRead' || action==='privateCoreReadBatch') return kkApiJson_({ok:false,admin_api_version:KK_ADMIN_VERSION,error_code:'PRIVATE_CORE_READ_UNAVAILABLE',error:'Private Core read unavailable'});
    return kkApiJson_(Object.assign({ admin_api_version: KK_ADMIN_VERSION }, kkApiFail_(err)));
  }
}

function doGet() {
  // Public unauthenticated liveness only; NEVER disclose canonical Sheet ID or
  // internal workbook metadata. Authenticated phase1Health supplies admin checks.
  return kkApiJson_({
    ok: true,
    version: KK_ADMIN_VERSION,
    message: 'KK Phone Rental Admin CRM API is running. Use POST through the Vercel proxy.'
  });
}

function kkApiDate_(value) {
  if (!value) return '';
  let d;
  try { d = kkDateObj_(value); } catch (_) { return String(value); }
  return Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy-MM-dd');
}

function kkApiDateTime_(value) {
  if (!value) return '';
  const d = value instanceof Date ? value : new Date(value);
  if (isNaN(d.getTime())) return String(value);
  return Utilities.formatDate(d, Session.getScriptTimeZone(), "yyyy-MM-dd'T'HH:mm:ss");
}

function kkApiBoolOrBlank_(value) {
  if (value === '' || value === null || typeof value === 'undefined') return '';
  return kkIsTrue_(value);
}

function kkApiNumber_(value, fieldName, allowBlank) {
  if ((value === '' || value === null || typeof value === 'undefined') && allowBlank) return '';
  // Only scalar amounts/order values are valid. Keep historical blank defaults.
  if (value !== null && value !== undefined && typeof value !== 'number' && typeof value !== 'string')
    throw new Error(fieldName + ' must be a non-negative number');
  const n = Number(value === null || value === undefined || value === '' ? 0 : value);
  if (!Number.isFinite(n) || n < 0) throw new Error(fieldName + ' must be a non-negative number');
  return n;
}

function kkModelDisplayMap_() {
  const map = {};
  const rows = kkGetValues_(KK.modelMaster, 5, 1, 5);
  if (!rows.length) return map;
  rows.forEach(r => {
    const key = String(r[0] || '').trim();
    if (!key) return;
    map[key] = {
      model_group: key,
      model_display: r[1] || key,
      asset_type: String(r[2] || '').toLowerCase().trim(),
      active: kkIsTrue_(r[3]),
      notes: r[4] || ''
    };
  });
  return map;
}

function kkAssertModelGroupType_(modelGroup, expectedType) {
  const group = String(modelGroup || '').trim();
  const type = String(expectedType || '').toLowerCase().trim();
  if (!group || group === 'NONE') throw new Error('model_group is required for ' + type + ' asset/package');
  if (type === 'lens' && kkIsRetiredG2LensGroup_(group)) throw new Error('Retired model_group cannot be used for new asset/package: ' + group);
  const model = kkModelDisplayMap_()[group];
  if (!model) throw new Error('Unknown model_group: ' + group);
  if (!model.active) throw new Error('Inactive model_group: ' + group);
  if (String(model.asset_type || '').toLowerCase().trim() !== type) {
    throw new Error('model_group ' + group + ' is ' + String(model.asset_type || '-') + ', expected ' + type);
  }
  return model;
}

function kkNormalizeAssetModelDisplay_(assetType, modelGroup, modelDisplay) {
  const type = String(assetType || '').toLowerCase().trim();
  const group = String(modelGroup || '').trim();
  const display = String(modelDisplay || '').trim();
  const normalizedGroup = group.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const displayIsFallback = !display || display.toUpperCase().replace(/[^A-Z0-9]/g, '') === normalizedGroup;
  if (type === 'lens' && displayIsFallback && /^(G1|ZEISS235X|ZEISS235|LENSVIVO)$/.test(normalizedGroup)) return 'Lens Vivo';
  return display || group || '';
}

function kkApiWebReadyRows_() {
  return kkGetValues_(KK.webReady, 5, 1, 11).filter(r => r[0]).map(r => ({
    event_id: String(r[0] || '').trim(),
    event_name: r[1] || '',
    event_date: kkApiDate_(r[2]),
    venue: r[3] || '',
    poster_image_url: r[4] || '',
    event_note: r[5] || '',
    available_phone_count: Number(r[6] || 0),
    available_lens_count: Number(r[7] || 0),
    booking_status_for_web: r[8] || '',
    action_for_web: r[9] || '',
    line_message_template: r[10] || ''
  }));
}

function kkApiWebPackageRows_(eventIdFilter) {
  const sh = kkSheet_(KK.webPackages);
  const lastRow = sh.getLastRow();
  if (lastRow < 5) return [];
  const evId = String(eventIdFilter || '').trim();
  let raw;
  if (evId && typeof sh.createTextFinder === 'function') {
    const colRange = sh.getRange(5, 2, lastRow - 4, 1);
    if (colRange && typeof colRange.createTextFinder === 'function') {
      const found = colRange.createTextFinder(evId).matchEntireCell(true).matchCase(true).matchFormulaText(false).findAll();
      if (!found.length) return [];
      const rowNums = found.map(r => r.getRow()).sort((a, b) => a - b);
      const minRow = rowNums[0], maxRow = rowNums[rowNums.length - 1];
      raw = (maxRow - minRow + 1 <= 40)
        ? sh.getRange(minRow, 1, maxRow - minRow + 1, 14).getValues()
        : rowNums.map(rn => sh.getRange(rn, 1, 1, 14).getValues()[0]);
    }
  }
  if (!raw) raw = sh.getRange(5, 1, lastRow - 4, 14).getValues();
  return raw.filter(r => r[0] && r[1] && (!evId || String(r[1] || '').trim() === evId) && !kkIsRetiredG2LensGroup_(r[5])).map(r => ({
    package_id: String(r[0] || '').trim(),
    event_id: String(r[1] || '').trim(),
    package_type: r[2] || '',
    model_group: r[3] || '',
    model_display: r[4] || '',
    lens_group: r[5] || '',
    lens_display: r[6] || '',
    price: Number(r[7] || 0),
    available_count: Number(r[8] || 0),
    package_status: r[9] || '',
    sort_order: r[10] || '',
    web_note: r[11] || '',
    raw_available_count: Number(r[12] || 0),
    use_case: r[13] || ''
  }));
}

function kkTemplateIdFromWebPackageId_(packageId, eventId) {
  const pkgId = String(packageId || '').trim();
  const evId = String(eventId || '').trim();
  if (!pkgId) return '';
  const tplPos = pkgId.indexOf('TPL-');
  if (tplPos >= 0) return pkgId.slice(tplPos);
  if (evId && pkgId.indexOf(evId + '-') === 0) return pkgId.slice(evId.length + 1);
  return pkgId;
}

function kkNormalizeTemplateIdForEvent_(eventId, templateId) {
  const raw = String(templateId || '').trim();
  if (!raw) return '';
  const normalized = kkTemplateIdFromWebPackageId_(raw, eventId);
  return normalized || raw;
}

function kkIsWebPackageBookable_(p) {
  if (!p) return false;
  const status = String(p.package_status || '').toLowerCase().trim();
  const count = Number(p.available_count || 0);
  const price = Number(p.price || 0);
  return (status === 'available' || status === 'open') && Number.isSafeInteger(count) && count > 0 && Number.isFinite(price) && price > 0;
}

function kkAssertWebPackageBookable_(eventId, templateId) {
  const normalizedTemplateId = kkNormalizeTemplateIdForEvent_(eventId, templateId);
  const eventRows = kkApiWebPackageRows_(eventId).filter(p => String(p.event_id || '').trim() === String(eventId || '').trim());
  // Missing package data must fail closed for both manual and LINE booking.
  const matches = eventRows.filter(p => {
    const webPackageId = String(p.package_id || '').trim();
    const webTemplateId = kkTemplateIdFromWebPackageId_(webPackageId, p.event_id || eventId);
    return webPackageId === normalizedTemplateId || webTemplateId === normalizedTemplateId;
  });
  if(matches.length!==1)throw new Error('Package is not visible or is ambiguous in 09_Web_Packages: ' + normalizedTemplateId);
  const row=matches[0];
  if (!kkIsWebPackageBookable_(row)) {
    throw new Error('งานนี้เต็มแล้วหรือแพ็กเกจนี้ไม่พร้อมจอง: ' + normalizedTemplateId + ' / status=' + String(row.package_status || '-') + ' / available_count=' + String(row.available_count || 0) + ' / price=' + String(row.price || 0));
  }
  return row;
}

function kkLineVerifiedQuote_(row,pkg,display) {
  if(!row || String(row.package_type||'').toLowerCase().trim()!==String(pkg.package_type||'').toLowerCase().trim() ||
      String(row.model_group||'').trim()!==String(pkg.model_group||'').trim() ||
      String(row.lens_group||'').trim()!==String(pkg.lens_group||'').trim() ||
      !Number.isInteger(Number(row.available_count)) || Number(row.available_count)<=0 ||
      /\[INQUIRY_ONLY\]/i.test(String(row.web_note||'')) || /\bINQUIRY_ONLY\b/i.test(String(row.use_case||'')))
    throw new Error('LINE_CANONICAL_PACKAGE_UNVERIFIED');
  const price=Number(row.price);
  if(!Number.isSafeInteger(price)||price<1||price>99999999||display!==price.toLocaleString('en-US')+' บาท')
    throw new Error('LINE_CANONICAL_QUOTE_CHANGED');
  return price;
}

function kkApiSnapshot_(payload) {
  // Snapshot is a read-only request. Never repair formulas or force a sheet-wide
  // recalculation here: both operations can make normal Admin refreshes exceed
  // the Vercel proxy timeout when the spreadsheet is busy. Repairs remain
  // available from the explicit KK Admin repair menu.
  const snapshotStartedAt = Date.now();
  const lensPatchReady = PropertiesService.getScriptProperties()
    .getProperty('KK_LENS_COMPAT_PATCH_VERSION') === KK_LENS_COMPAT_PATCH_VERSION;

  const modelMap = kkModelDisplayMap_();

  const events = kkGetValues_(KK.events, 5, 1, 9)
    .filter(r => r[0])
    .map(r => ({
      event_id: String(r[0] || '').trim(),
      event_name: r[1] || '',
      event_date: kkApiDate_(r[2]),
      venue: r[3] || '',
      poster_url: r[4] || '',
      status: r[5] || '',
      active_on_web: kkIsTrue_(r[6]),
      note: r[7] || '',
      data_health: r[8] || ''
    }));
  const eventById = {};
  events.forEach(e => { eventById[e.event_id] = e; });

  const packages = kkGetValues_(KK.packages, 5, 1, 10)
    .filter(r => r[0])
    .map(r => ({
      template_id: String(r[0] || '').trim(),
      model_group: r[1] || '',
      package_type: r[2] || '',
      lens_group: r[3] || '',
      standard_price: r[4] || 0,
      display_name: r[5] || '',
      active: kkIsTrue_(r[7]),
      use_case: r[9] || ''
    }));

  const packageDisplayByKey = {};
  const packageDisplayByType = {};
  packages.forEach(p => {
    const type = String(p.package_type || '').trim();
    const model = String(p.model_group || '').trim();
    const lens = String(p.lens_group || '').trim();
    const label = p.display_name || p.template_id || type;
    if (type) packageDisplayByType[type] = packageDisplayByType[type] || label;
    if (type) {
      const lensKeys = lens && lens !== 'NONE' ? kkLensGroupAliases_(lens) : [lens];
      lensKeys.forEach(lensKey => { packageDisplayByKey[[type, model, lensKey].join('|')] = label; });
    }
  });

  const overrides = kkGetValues_(KK.overrides, 5, 1, 7)
    .map((r, i) => ({ row_number: i + 5, row: r }))
    .filter(o => o.row[0] && o.row[1])
    .map(o => ({
      row_number: o.row_number,
      event_id: String(o.row[0] || '').trim(),
      template_id: String(o.row[1] || '').trim(),
      override_price: o.row[2] === '' || o.row[2] === null ? '' : o.row[2],
      active_override: o.row[3] === '' || o.row[3] === null ? '' : kkIsTrue_(o.row[3]),
      override_note: o.row[4] || '',
      sort_order_override: o.row[5] || '',
      use_case_override: o.row[6] || ''
    }));

  const assets = kkGetValues_(KK.assets, 5, 1, 7)
    .filter(r => r[0])
    .map(r => {
      const modelGroup = String(r[2] || '').trim();
      const model = modelMap[modelGroup] || {};
      return {
        asset_id: String(r[0] || '').trim(),
        asset_type: String(r[1] || '').toLowerCase().trim(),
        model_group: modelGroup,
        model_display: kkNormalizeAssetModelDisplay_(r[1], modelGroup, model.model_display || modelGroup || ''),
        serial: r[3] || '',
        status: r[4] || '',
        notes: r[5] || '',
        rentable_setting: kkBlank_(r[6]) ? '' : kkIsTrue_(r[6]),
        rentable: kkAssetIsRentableAvailable_(r[4], r[6])
      };
    });

  const assetById = {};
  assets.forEach(a => { assetById[a.asset_id] = a; });

  const bookings = kkGetValues_(KK.bookings, 5, 1, 20)
    .map((r, i) => ({ row_number: i + 5, row: r }))
    .filter(o => o.row[3] || o.row[4])
    .map(o => {
      const r = o.row;
      const eventId = String(r[3] || '').trim();
      const event = eventById[eventId] || {};
      const phoneId = String(r[9] || '').trim();
      const lensId = String(r[10] || '').trim();
      const phone = assetById[phoneId] || {};
      const lens = assetById[lensId] || {};
      const status = String(r[2] || '').toLowerCase().trim();
      const payment = String(r[13] || '').toLowerCase().trim();
      let work_task = '';
      if (status === 'picked_up') work_task = 'รับคืน/ตรวจเครื่อง';
      else if (status === 'prepared') work_task = 'พร้อมส่งมอบ/รอลูกค้ารับ';
      else if (['pending','confirmed'].includes(status)) work_task = 'เตรียมส่งมอบ';
      else if (status === 'returned') work_task = 'อัปโหลดไฟล์/ส่งลิงก์';
      else if (status === 'uploaded') work_task = 'ปิดงาน';
      if (payment && payment !== 'paid' && status !== 'cancelled') work_task = work_task ? work_task + ' + ตามชำระเงิน' : 'ตามชำระเงิน';

      const packageType = String(r[8] || '').trim();
      const packageDisplay =
        packageDisplayByKey[[packageType, phone.model_group || '', lens.model_group || ''].join('|')] ||
        packageDisplayByKey[[packageType, phone.model_group || '', 'NONE'].join('|')] ||
        packageDisplayByKey[[packageType, 'NONE', lens.model_group || ''].join('|')] ||
        packageDisplayByType[packageType] || packageType;

      const eventDate = event.event_date || '';
      const isPastEvent = eventDate ? kkIsPastEventDate_(eventDate) : false;
      const isFinalStatus = ['cancelled', 'completed', 'no_show'].includes(status);
      const isCancelled = status === 'cancelled';
      const isActiveHold = kkActiveHold_(status);
      const isWorkflowOpen = ['pending', 'confirmed', 'prepared', 'picked_up', 'returned', 'uploaded'].includes(status);
      const shouldShowCurrent = !isFinalStatus && isWorkflowOpen;

      return {
        row_number: o.row_number,
        booking_id: r[0] || '',
        created_at: kkApiDateTime_(r[1]),
        booking_status: r[2] || '',
        event_id: eventId,
        event_name: event.event_name || eventId,
        event_date: event.event_date || '',
        venue: event.venue || '',
        customer_name: r[4] || '',
        customer_contact: r[5] || '',
        customer_phone: r[6] || '',
        contact_channel: r[7] || '',
        package_type: packageType,
        package_display: packageDisplay,
        phone_asset_id: phoneId,
        phone_model_display: phone.model_display || phoneId || '',
        phone_model_group: phone.model_group || '',
        lens_asset_id: lensId,
        lens_model_display: lens.model_display || lensId || '',
        lens_model_group: lens.model_group || '',
        pickup_time: r[11] || '',
        payment_status: r[13] || '',
        amount_received: r[14] || 0,
        return_status: r[15] || '',
        file_transfer_status: r[16] || '',
        drive_link: r[17] || '',
        drive_uploaded_at: kkBookingDriveUploadedAtFromNote_(r[19]),
        drive_cleaned_at: kkBookingDriveCleanedAtFromNote_(r[19]),
        damage_fee: Number(r[18] || 0) || 0,
        work_task: work_task,
        is_cancelled: isCancelled,
        is_past_event: isPastEvent,
        is_active_hold: isActiveHold,
        should_show_current: shouldShowCurrent,
        note: kkBookingNoteForDisplay_(r[19])
      };
    }).reverse();

  const currentBookings = bookings.filter(b => b.should_show_current);

  const todayKey = kkApiDate_(new Date());
  const todayWorking = bookings
    .filter(b => b.event_date === todayKey && !['cancelled','completed','no_show'].includes(String(b.booking_status || '').toLowerCase()))
    .sort((a, b) => String(a.pickup_time || '').localeCompare(String(b.pickup_time || '')));

  const webReady = kkApiWebReadyRows_();
  const webPackages = kkApiWebPackageRows_();

  const health = kkGetValues_(KK.health, 5, 1, 4)
    .filter(r => r.some(v => v !== '' && v !== null))
    .map(r => ({ check: r[0] || '', status: r[1] || '', detail: r[2] || '', note: r[3] || '' }));

  const customerStats = kkReadCustomerStats_();
  const phase1Diagnostics = kkPhase1Diagnostics_(payload || {});

  return { data: {
    events: events,
    packages: packages,
    overrides: overrides,
    assets: assets,
    bookings: bookings,
    current_bookings: currentBookings,
    web_ready: webReady,
    web_packages: webPackages,
    today_working: todayWorking,
    today_key: todayKey,
    model_master: Object.keys(modelMap).map(k => modelMap[k]),
    customers: customerStats,
    health: health,
    generated_at: kkApiDateTime_(new Date()),
    spreadsheet_id: kkCanonicalWorkbook_().getId(),
    admin_api_version: KK_ADMIN_VERSION,
    frontend_sheet_id: phase1Diagnostics.frontend_sheet_id || '',
    phase1_diagnostics: phase1Diagnostics,
    performance: {
      snapshot_ms: Date.now() - snapshotStartedAt,
      lens_patch_ready: lensPatchReady,
      range_mode: 'trimmed-by-leading-columns'
    }
  } };
}

function kkApiVerifyEventWebReady_(eventId, expectedPosterUrl) {
  SpreadsheetApp.flush();
  const result = { web_ready_found: false, web_ready_poster_url: '', web_ready_action: '', web_ready_row_number: 0, web_ready_warning: '' };
  const id = String(eventId || '').trim();
  if (!id) return result;

  const rows = kkGetValues_(KK.webReady, 5, 1, 11);
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i][0] || '').trim() !== id) continue;
    result.web_ready_found = true;
    result.web_ready_poster_url = String(rows[i][4] || '').trim();
    result.web_ready_action = String(rows[i][9] || '').trim();
    result.web_ready_row_number = i + 5;
    break;
  }
  const expected = String(expectedPosterUrl || '').trim();
  if (expected && result.web_ready_found && !result.web_ready_poster_url) {
    result.web_ready_warning = 'Poster saved to 01_Events, but 08_Web_Ready poster_image_url is still blank. Check formulas in 08_Web_Ready column E.';
  }
  return result;
}

function kkNormalizeCreateEventOverrides_(rawOverrides) {
  if (rawOverrides === '' || rawOverrides === null || typeof rawOverrides === 'undefined') return [];
  let overrides = rawOverrides;
  if (typeof rawOverrides === 'string') {
    try { overrides = rawOverrides.trim() ? JSON.parse(rawOverrides) : []; }
    catch (err) { throw new Error('event_price_overrides must be valid JSON'); }
  }
  if (!Array.isArray(overrides)) throw new Error('event_price_overrides must be an array');
  const seen = {};
  return overrides.map(item => {
    const templateId = String(item && item.template_id || '').trim();
    if (!templateId) throw new Error('event_price_overrides has missing template_id');
    if (seen[templateId]) throw new Error('Duplicate price override template_id: ' + templateId);
    seen[templateId] = true;
    const pkg = kkGetPackageByTemplateId_(templateId);
    if (!pkg.active) throw new Error('Cannot override inactive package: ' + templateId);

    const hasOverridePrice = !(item.override_price === '' || item.override_price === null || typeof item.override_price === 'undefined');
    const overridePrice = hasOverridePrice ? kkApiNumber_(item.override_price, 'override_price', false) : '';
    const activeOverride = kkApiBoolOrBlank_(item.active_override);
    const overrideNote = item.override_note === undefined ? '' : String(item.override_note || '');
    const sortOrderOverride = item.sort_order_override === undefined || item.sort_order_override === '' ? '' : kkApiNumber_(item.sort_order_override, 'sort_order_override', false);
    const useCaseOverride = item.use_case_override === undefined ? '' : String(item.use_case_override || '');

    if (overridePrice === '' && activeOverride === '' && !overrideNote && sortOrderOverride === '' && !useCaseOverride) return null;
    return { template_id: templateId, override_price: overridePrice, active_override: activeOverride, override_note: overrideNote, sort_order_override: sortOrderOverride, use_case_override: useCaseOverride };
  }).filter(Boolean);
}

function kkWriteEventOverrides_(eventId, overrides) {
  if (!overrides || !overrides.length) return 0;
  const sh = kkSheet_(KK.overrides);
  let count = 0;
  overrides.forEach(o => {
    let row = kkFindOverrideRow_(eventId, o.template_id);
    if (!row) row = kkFirstEmptyRow_(KK.overrides, 1, 5, 1, 7);
    sh.getRange(row, 1, 1, 7).setValues([[eventId, o.template_id, o.override_price, o.active_override, o.override_note, o.sort_order_override, o.use_case_override]]);
    count++;
  });
  return count;
}

function kkApplyCreateEventOverridePricesToWebPackages_(eventId, overrides) {
  // Phase 3.9.1 fix:
  // Creating a new event can save 04_Event_Overrides correctly while 09_Web_Packages!H
  // still shows the default price because public package rows/formulas are generated
  // asynchronously by Sheets. Apply only the just-created event/package prices directly
  // to H and never touch other events.
  if (!overrides || !overrides.length) return { attempted: 0, applied: 0, pending: 0 };

  let attempted = 0;
  let applied = 0;
  const pending = [];

  SpreadsheetApp.flush();
  Utilities.sleep(250);

  overrides.forEach(o => {
    attempted++;
    const rows = kkRefreshWebPackagePriceForOverride_(eventId, o.template_id, o.override_price);
    if (rows) {
      applied += rows;
    } else {
      pending.push(o);
    }
  });

  // If 09_Web_Packages rows were not visible on the first pass, wait once and retry
  // only the missing rows. This keeps the create-event flow deterministic without
  // doing a full-column price repair.
  if (pending.length) {
    SpreadsheetApp.flush();
    Utilities.sleep(750);
    for (let i = pending.length - 1; i >= 0; i--) {
      const o = pending[i];
      const rows = kkRefreshWebPackagePriceForOverride_(eventId, o.template_id, o.override_price);
      if (rows) {
        applied += rows;
        pending.splice(i, 1);
      }
    }
  }

  SpreadsheetApp.flush();
  return { attempted: attempted, applied: applied, pending: pending.length };
}

function kkApiUploadPoster_(payload) {
  const folderId = kkPosterFolderId_();
  if (!folderId) throw new Error('Missing Script Property KK_POSTER_FOLDER_ID. Run KK Admin > CRM: Set Poster Folder ID.');
  const base64 = String(payload.base64 || '').trim();
  const mimeType = String(payload.mimeType || 'image/jpeg').trim().toLowerCase();
  const fileName = String(payload.fileName || ('poster-' + Date.now() + '.jpg')).replace(/[\/:*?"<>|]+/g, '-').slice(0, 120);

  if (!base64) throw new Error('Missing poster file data');
  if (!/^image\/(jpeg|jpg|png|webp)$/i.test(mimeType)) throw new Error('Poster file must be JPG, PNG, or WEBP.');

  const bytes = Utilities.base64Decode(base64);
  if (bytes.length > 3 * 1024 * 1024) throw new Error('Poster image is too large. Please use a file below 3 MB.');

  const folder = DriveApp.getFolderById(folderId);
  const file = folder.createFile(Utilities.newBlob(bytes, mimeType, fileName));
  const publicInfo = kkEnsureDriveFilePublic_(file.getId(), { strict: false });
  const posterUrl = 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(file.getId()) + '&sz=w1200';

  return {
    file_id: file.getId(),
    view_url: publicInfo.view_url || file.getUrl(),
    url: posterUrl,
    poster_url: posterUrl,
    public_checked: !!publicInfo.public_checked,
    sharing_warning: publicInfo.sharing_warning || ''
  };
}

function kkApiCreateEvent_(payload) {
  const lock = kkAcquireDocumentLock_('write operation', 12000);
  try {
    const eventName = String(payload.event_name || '').trim();
    const eventDate = payload.event_date;
    const venue = String(payload.venue || '').trim();
    const status = String(payload.status || 'open').toLowerCase().trim();
    const active = payload.active_on_web === undefined ? true : kkIsTrue_(payload.active_on_web);
    const note = payload.note || '';
    if (!eventName || !eventDate || !venue) throw new Error('Please fill event_name, event_date and venue');
    if (!['open', 'closed'].includes(status)) throw new Error('status must be open or closed');
    const parsedDate = kkDateObj_(eventDate);
    kkAssertCreateEventHistoryAllowed_(eventName, parsedDate, venue);
    const priceOverrides = kkNormalizeCreateEventOverrides_(payload.event_price_overrides);
    const eventId = kkGenerateUniqueEventId_(eventName, parsedDate);
    const row = kkFirstEmptyRow_(KK.events, 1, 5, 1, 8);
    const sh = kkSheet_(KK.events);
    // Complete admission checks before support-sheet or poster mutations.
    kkEnsureAdminLogSheets_();
    const posterInfo = kkPosterForWrite_(payload.poster_url || '');
    const poster = posterInfo.url;
    sh.getRange(row, 1, 1, 8).setValues([[eventId, eventName, parsedDate, venue, poster, status, active, note]]);
    const visibilityHistory = kkUpsertVisibilityLock_(eventId, eventName, eventDate, venue, active ? 'SEEN_CORE' : 'LOCKED', payload);
    const overridesCreated = kkWriteEventOverrides_(eventId, priceOverrides);
    const createOverrideApply = kkApplyCreateEventOverridePricesToWebPackages_(eventId, priceOverrides);
    SpreadsheetApp.flush();
    const savedPoster = String(sh.getRange(row, 5).getValue() || '').trim();
    if (poster && !savedPoster) throw new Error('Poster uploaded, but poster_url was not written to 01_Events. Please try saving again.');
    const webReady = kkApiVerifyEventWebReady_(eventId, savedPoster);
    return Object.assign({
      event_id: eventId, row_number: row, poster_url: savedPoster, overrides_created: overridesCreated,
      visibility_history_state: visibilityHistory.lock_state,
      create_override_price_rows_applied: createOverrideApply.applied, create_override_price_rows_pending: createOverrideApply.pending,
      poster_drive_file_id: posterInfo.drive_file_id || '', poster_public_checked: !!posterInfo.public_checked, poster_public_warning: posterInfo.sharing_warning || ''
    }, webReady);
  } finally {
    lock.releaseLock();
  }
}


function kkSnapshotWebPackagePricesForEvent_(eventId) {
  const eid = String(eventId || '').trim();
  const snapshot = [];
  if (!eid) return snapshot;
  const rows = kkGetValues_(KK.webPackages, 5, 1, 14);
  const sheet = kkSheet_(KK.webPackages);
  rows.forEach((row, idx) => {
    if (String(row[1] || '').trim() !== eid) return;
    const sheetRow = idx + 5;
    const cell = sheet.getRange(sheetRow, 8); // 09_Web_Packages!H price
    snapshot.push({ row: sheetRow, value: cell.getValue(), formula: cell.getFormula() });
  });
  return snapshot;
}

function kkRestoreWebPackagePricesForEvent_(snapshot) {
  if (!snapshot || !snapshot.length) return 0;
  const sheet = kkSheet_(KK.webPackages);
  let restored = 0;
  snapshot.forEach(item => {
    if (!item || !item.row) return;
    const cell = sheet.getRange(item.row, 8); // 09_Web_Packages!H price
    // Preserve exactly what was visible before poster/event update.
    // If it was a manually applied override value, keep that value.
    // If it was still a formula, keep the formula.
    if (item.formula) cell.setFormula(item.formula);
    else cell.setValue(item.value);
    restored++;
  });
  if (restored) SpreadsheetApp.flush();
  return restored;
}

// Web Package stock formulas derive the reservation day from immutable
// EVT-YYYYMMDD identity, not the editable event date. Cross-day moves need
// a coordinated identity migration, not an in-place date-only write.
function kkAssertEventStockDayIdentity_(eventId, eventDate) {
  const match = String(eventId || '').trim().match(/^EVT-(\d{8})-/);
  if (!match || match[1] !== String(kkDateKey_(eventDate)))
    throw new Error('EVENT_DATE_ID_MIGRATION_REQUIRED');
}

function kkApiUpdateEvent_(payload) {
  const lock = kkAcquireDocumentLock_('update event', 12000);
  try {
    const eventId = String(payload.event_id || '').trim();
    if (!eventId) throw new Error('event_id is required');
    const rows = kkGetValues_(KK.events, 5, 1, 8);
    const matches = rows.filter(r => String(r[0] || '').trim() === eventId);
    if (matches.length > 1) throw new Error('EVENT_ID_AMBIGUOUS');
    if (!matches.length) throw new Error('Event not found: ' + eventId);
    const priceSnapshot = kkSnapshotWebPackagePricesForEvent_(eventId);
    const sh = kkSheet_(KK.events);
    for (let i = 0; i < rows.length; i++) {
      if (String(rows[i][0] || '').trim() !== eventId) continue;
      const rowNumber = i + 5;
      const current = rows[i].slice();
      if (payload.event_name) current[1] = String(payload.event_name).trim();
      if (payload.event_date) {
        const nextEventDate = kkDateObj_(payload.event_date);
        if (!kkSameDate_(current[2], nextEventDate)) kkAssertEventStockDayIdentity_(eventId, nextEventDate);
        kkAssertEventDateChangeSafe_(eventId, nextEventDate);
        current[2] = nextEventDate;
      }
      if (payload.venue) current[3] = String(payload.venue).trim();
      if (payload.status) {
        const nextEventStatus = String(payload.status).toLowerCase().trim();
        if (!['open', 'closed'].includes(nextEventStatus)) throw new Error('status must be open or closed');
        current[5] = nextEventStatus;
      }
      const active = kkApiBoolOrBlank_(payload.active_on_web);
      // Historical hidden drift can be retained for audit, but cannot reopen.
      if (active === true) kkAssertEventStockDayIdentity_(eventId, current[2]);
      const currentActive = kkIsTrue_(current[6]);
      const ownerReopenIntent = String(payload.visibility_owner_intent || '').trim() === 'explicit_owner_reopen';
      const visibilityHistory = kkFindVisibilityHistory_(eventId, current[1], current[2], current[3]);
      if (active === true && visibilityHistory && visibilityHistory.lock_state === 'LOCKED' && !ownerReopenIntent) {
        throw new Error('EVENT_VISIBILITY_TOMBSTONE_LOCKED: owner-hidden event requires explicit owner reopen intent');
      }
      if (currentActive === false && active === true && !ownerReopenIntent) {
        throw new Error('EVENT_VISIBILITY_OWNER_LOCKED: owner-hidden event requires explicit owner reopen intent');
      }
      if (active !== '') current[6] = active;
      if (payload.note !== undefined && payload.note !== '') current[7] = payload.note;
      // Reject unsafe identity/date/visibility requests before poster writes.
      const posterInfo = payload.poster_url ? kkPosterForWrite_(payload.poster_url) : { url: '', drive_file_id: '', public_checked: false };
      if (payload.poster_url) current[4] = posterInfo.url;
      sh.getRange(rowNumber, 1, 1, 8).setValues([current]);
      let visibilityLockState = '';
      if (active === false) {
        visibilityLockState = kkUpsertVisibilityLock_(eventId, current[1], current[2], current[3], 'LOCKED', payload).lock_state;
      } else if (active === true && ownerReopenIntent) {
        visibilityLockState = kkUpsertVisibilityLock_(eventId, current[1], current[2], current[3], 'REOPENED', payload).lock_state;
      }
      SpreadsheetApp.flush();
      const savedPoster = String(sh.getRange(rowNumber, 5).getValue() || '').trim();
      if (payload.poster_url && !savedPoster) throw new Error('Poster uploaded, but poster_url was not written to 01_Events. Please try saving again.');
      const restoredWebPrices = kkRestoreWebPackagePricesForEvent_(priceSnapshot);
      const webReady = kkApiVerifyEventWebReady_(eventId, savedPoster);
      return Object.assign({
        event_id: eventId, row_number: rowNumber, poster_url: savedPoster,
        poster_drive_file_id: posterInfo.drive_file_id || '', poster_public_checked: !!posterInfo.public_checked, poster_public_warning: posterInfo.sharing_warning || '',
        web_package_prices_preserved: restoredWebPrices,
        visibility_lock_state: visibilityLockState
      }, webReady);
    }
    throw new Error('Event not found: ' + eventId);
  } finally {
    lock.releaseLock();
  }
}

function kkGenerateUniqueTemplateId_(displayName) {
  const base = 'TPL-' + kkSlug_(displayName);
  const existing = kkGetValues_(KK.packages, 5, 1, 1).flat().map(v => String(v || '').trim()).filter(String);
  if (!existing.includes(base)) return base;
  for (let i = 2; i < 100; i++) {
    const id = base + '-' + i;
    if (!existing.includes(id)) return id;
  }
  throw new Error('Cannot generate unique template_id');
}

function kkApiCreatePackage_(payload) {
  const lock = kkAcquireDocumentLock_('create package', 12000);
  try {
    const displayName = String(payload.display_name || '').trim();
    if (!displayName) throw new Error('display_name is required');
    const templateId = String(payload.template_id || '').trim() || kkGenerateUniqueTemplateId_(displayName);
    const modelGroup = String(payload.model_group || 'NONE').trim() || 'NONE';
    const packageType = String(payload.package_type || '').toLowerCase().trim();
    const lensGroup = String(payload.lens_group || 'NONE').trim() || 'NONE';
    const standardPrice = kkApiNumber_(payload.standard_price, 'standard_price', false);
    const active = payload.active === undefined ? true : kkIsTrue_(payload.active);
    const useCase = payload.use_case || '';
    if (!['phone_only', 'lens_only', 'phone_lens_bundle'].includes(packageType)) throw new Error('package_type must be phone_only, lens_only or phone_lens_bundle');
    if ((packageType === 'phone_only' || packageType === 'phone_lens_bundle') && (!modelGroup || modelGroup === 'NONE')) throw new Error('model_group is required for phone packages');
    if ((packageType === 'lens_only' || packageType === 'phone_lens_bundle') && (!lensGroup || lensGroup === 'NONE')) throw new Error('lens_group is required for lens packages');
    if (packageType === 'phone_only' || packageType === 'phone_lens_bundle') kkAssertModelGroupType_(modelGroup, 'phone');
    if (packageType === 'lens_only' || packageType === 'phone_lens_bundle') kkAssertModelGroupType_(lensGroup, 'lens');

    const existing = kkGetValues_(KK.packages, 5, 1, 1).flat().map(v => String(v || '').trim());
    if (existing.includes(templateId)) throw new Error('template_id already exists: ' + templateId);
    const row = kkFirstEmptyRow_(KK.packages, 1, 5, 1, 10);
    kkSheet_(KK.packages).getRange(row, 1, 1, 10).setValues([[templateId, modelGroup, packageType, lensGroup, standardPrice, displayName, '', active, '', useCase]]);
    SpreadsheetApp.flush();
    return { template_id: templateId, row_number: row };
  } finally {
    lock.releaseLock();
  }
}

function kkApiUpdatePackage_(payload) {
  const lock = kkAcquireDocumentLock_('update package', 12000);
  try {
    const templateId = String(payload.template_id || '').trim();
    if (!templateId) throw new Error('template_id is required');
    const sh = kkSheet_(KK.packages);
    const rows = kkGetValues_(KK.packages, 5, 1, 10);
    for (let i = 0; i < rows.length; i++) {
      if (String(rows[i][0] || '').trim() !== templateId) continue;
      const rowNumber = i + 5;
      const current = rows[i].slice();
      if (payload.standard_price !== '' && payload.standard_price !== undefined) current[4] = kkApiNumber_(payload.standard_price, 'standard_price', false);
      if (payload.display_name) current[5] = String(payload.display_name).trim();
      const active = kkApiBoolOrBlank_(payload.active);
      if (active !== '') current[7] = active;
      if (payload.use_case !== undefined && payload.use_case !== '') current[9] = payload.use_case;
      sh.getRange(rowNumber, 1, 1, 10).setValues([current]);
      SpreadsheetApp.flush();
      return { template_id: templateId, row_number: rowNumber };
    }
    throw new Error('Package not found: ' + templateId);
  } finally {
    lock.releaseLock();
  }
}

function kkFindOverrideRows_(eventId, templateId) {
  const eid = String(eventId || '').trim();
  const tid = String(templateId || '').trim();
  const rows = kkGetValues_(KK.overrides, 5, 1, 2);
  const matches = [];
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i][0] || '').trim() === eid && String(rows[i][1] || '').trim() === tid) matches.push(i + 5);
  }
  return matches;
}

function kkFindOverrideRow_(eventId, templateId) {
  const matches = kkFindOverrideRows_(eventId, templateId);
  // IMPORTANT: price formulas use LOOKUP/latest matching override row.
  // Therefore edit the latest row, not the first, otherwise Admin may show the new
  // value from row 1 while 09_Web_Packages still applies a later duplicate row.
  return matches.length ? matches[matches.length - 1] : 0;
}

function kkClearOlderOverrideDuplicates_(eventId, templateId, keepRow) {
  const matches = kkFindOverrideRows_(eventId, templateId).filter(r => Number(r) !== Number(keepRow));
  if (!matches.length) return 0;
  const sh = kkSheet_(KK.overrides);
  matches.forEach(r => sh.getRange(r, 1, 1, 7).clearContent());
  return matches.length;
}

function kkApiUpsertEventOverride_(payload) {
  const lock = kkAcquireDocumentLock_('write operation', 12000);
  try {
    const eventId = String(payload.event_id || '').trim();
    let templateId = String(payload.template_id || '').trim();
    if (!eventId || !templateId) throw new Error('Please select event and package');
    kkGetEventById_(eventId);
    templateId = kkNormalizeTemplateIdForEvent_(eventId, templateId);
    kkGetPackageByTemplateId_(templateId);
    
    const hasOverridePrice = !(payload.override_price === '' || payload.override_price === null || typeof payload.override_price === 'undefined');
    const sh = kkSheet_(KK.overrides);
    let row = kkFindOverrideRow_(eventId, templateId);
    const existingCells = row ? sh.getRange(row, 1, 1, 7).getValues()[0] : null;
    if (!row) row = kkFirstEmptyRow_(KK.overrides, 1, 5, 1, 7);

    const overridePrice = hasOverridePrice
      ? kkApiNumber_(payload.override_price, 'override_price', false)
      : (payload.override_price === undefined && existingCells ? existingCells[2] : '');
    const activeOverride = payload.active_override === undefined
      ? (existingCells ? existingCells[3] : '')
      : kkApiBoolOrBlank_(payload.active_override);
    const overrideNote = payload.override_note === undefined
      ? (existingCells ? existingCells[4] : '')
      : String(payload.override_note || '');
    const sortOrderOverride = payload.sort_order_override === undefined
      ? (existingCells ? existingCells[5] : '')
      : (payload.sort_order_override === '' ? '' : kkApiNumber_(payload.sort_order_override, 'sort_order_override', false));
    const useCaseOverride = payload.use_case_override === undefined
      ? (existingCells ? existingCells[6] : '')
      : String(payload.use_case_override || '');

    sh.getRange(row, 1, 1, 7).setValues([[eventId, templateId, overridePrice, activeOverride, overrideNote, sortOrderOverride, useCaseOverride]]);
    const duplicate_overrides_cleared = kkClearOlderOverrideDuplicates_(eventId, templateId, row);
    const refreshedWebPriceRows = kkRefreshWebPackagePriceForOverride_(eventId, templateId, overridePrice);
    SpreadsheetApp.flush();
    if (refreshedWebPriceRows) Utilities.sleep(250);
    return { event_id: eventId, template_id: templateId, row_number: row, override_price: overridePrice, active_override: activeOverride, use_case_override: useCaseOverride, duplicate_overrides_cleared: duplicate_overrides_cleared, web_price_rows_refreshed: refreshedWebPriceRows };
  } finally {
    lock.releaseLock();
  }
}


function kkApiBulkSetEventPackageVisibility_(payload) {
  const lock = kkAcquireDocumentLock_('bulk event package visibility', 12000);
  try {
    const eventId = String(payload.event_id || '').trim();
    const mode = String(payload.mode || '').toLowerCase().trim();
    if (!eventId) throw new Error('Please select event');
    if (!['hide', 'show', 'inherit'].includes(mode)) throw new Error('mode must be hide, show, or inherit');
    kkGetEventById_(eventId);

    const activeOverride = mode === 'hide' ? false : (mode === 'show' ? true : '');
    const packages = kkGetValues_(KK.packages, 5, 1, 10)
      .filter(r => String(r[0] || '').trim())
      .filter(r => kkIsTrue_(r[7]))
      .filter(r => !kkIsRetiredG2LensGroup_(r[3]))
      .map(r => String(r[0] || '').trim());

    if (!packages.length) throw new Error('No active package master found');

    const sh = kkSheet_(KK.overrides);
    let updated = 0;
    let created = 0;
    let duplicatesCleared = 0;

    packages.forEach(templateId => {
      let row = kkFindOverrideRow_(eventId, templateId);
      let values;
      if (row) {
        values = sh.getRange(row, 1, 1, 7).getValues()[0];
      } else {
        row = kkFirstEmptyRow_(KK.overrides, 1, 5, 1, 7);
        values = [eventId, templateId, '', '', '', '', ''];
        created++;
      }
      // Preserve price, note, sort order and use case. Only change active_override.
      values[0] = eventId;
      values[1] = templateId;
      values[3] = activeOverride;
      sh.getRange(row, 1, 1, 7).setValues([values]);
      duplicatesCleared += kkClearOlderOverrideDuplicates_(eventId, templateId, row);
      updated++;
    });

    SpreadsheetApp.flush();
    Utilities.sleep(250);
    return {
      event_id: eventId,
      mode: mode,
      active_override: activeOverride,
      packages_updated: updated,
      overrides_created: created,
      duplicate_overrides_cleared: duplicatesCleared
    };
  } finally {
    lock.releaseLock();
  }
}

function kkApiAddAssets_(payload) {
  const lock = kkAcquireDocumentLock_('write operation', 12000);
  try {
    const assetType = String(payload.asset_type || '').toLowerCase().trim();
    const modelGroup = String(payload.model_group || '').trim();
    const qty = Number(payload.quantity || 0);
    const serialPrefix = String(payload.serial_prefix || '').trim();
    const status = String(payload.status || 'available').toLowerCase().trim();
    const notes = payload.notes || '';
    let rentable = payload.rentable === false ? false : true;
    if (!['phone', 'lens'].includes(assetType)) throw new Error('asset_type must be phone or lens');
    if (!['available', 'repair', 'inactive'].includes(status)) throw new Error('status must be available, repair, or inactive');
    if (status !== 'available') rentable = false;
    if (!modelGroup || qty < 1 || qty > 50 || Math.floor(qty) !== qty) throw new Error('Please fill model_group and integer quantity 1-50');
    kkAssertModelGroupType_(modelGroup, assetType);
    
    const sh = kkSheet_(KK.assets);
    const ids = kkNextAssetIds_(assetType, qty);
    const targetRows = kkEmptyRows_(KK.assets, 1, 5, 1, 7, qty);
    const data = ids.map((id, i) => [id, assetType, modelGroup, serialPrefix ? serialPrefix + '-' + String(i + 1).padStart(3, '0') : '', status, notes, rentable]);
    const contiguous = targetRows.every((row, i) => i === 0 || row === targetRows[i - 1] + 1);
    if (contiguous) sh.getRange(targetRows[0], 1, qty, 7).setValues(data);
    else targetRows.forEach((row, i) => sh.getRange(row, 1, 1, 7).setValues([data[i]]));
    SpreadsheetApp.flush();
    return { asset_ids: ids, rows: targetRows };
  } finally {
    lock.releaseLock();
  }
}

function kkFindAssetRow_(assetId) {
  const key = String(assetId || '').trim();
  if (!key) throw new Error('asset_id is required');
  const values = kkGetValues_(KK.assets, 5, 1, 1).flat();
  for (let i = 0; i < values.length; i++) {
    if (String(values[i] || '').trim() === key) return i + 5;
  }
  throw new Error('Asset not found: ' + key);
}

function kkActiveBookingWarningForAsset_(assetId) {
  const key = String(assetId || '').trim();
  if (!key) return '';
  const rows = kkGetValues_(KK.bookings, 5, 1, 20);
  let count = 0;
  rows.forEach(r => {
    const status = String(r[2] || '').toLowerCase().trim();
    if (!kkActiveHold_(status)) return;
    if (String(r[9] || '').trim() === key || String(r[10] || '').trim() === key) count++;
  });
  return count ? 'Asset นี้ยังถูกผูกกับ booking ที่ยัง active ' + count + ' รายการ ถ้าเปลี่ยนเป็น repair/inactive ควร reassign booking ด้วย' : '';
}

function kkApiUpdateAsset_(payload) {
  const lock = kkAcquireDocumentLock_('write operation', 12000);
  try {
    const assetId = String(payload.asset_id || '').trim();
    const status = String(payload.status || '').toLowerCase().trim();
    if (!assetId) throw new Error('asset_id is required');
    if (!['available', 'repair', 'inactive'].includes(status)) throw new Error('status must be available, repair, or inactive');
    const hasRentable = payload.rentable !== undefined;
    const row = kkFindAssetRow_(assetId);
    const sh = kkSheet_(KK.assets);
    const current = sh.getRange(row, 1, 1, 7).getValues()[0];
    let rentable = hasRentable ? kkIsTrue_(payload.rentable) : kkIsTrue_(current[6]);
    if (status !== 'available') rentable = false;
    sh.getRange(row, 5).setValue(status);
    sh.getRange(row, 7).setValue(rentable);
    SpreadsheetApp.flush();
    const warning = status !== 'available' ? kkActiveBookingWarningForAsset_(assetId) : '';
    return { asset_id: assetId, row_number: row, status: status, rentable: rentable, active_booking_warning: warning };
  } finally {
    lock.releaseLock();
  }
}


function kkAssetUsageSummary_(assetId) {
  const key = String(assetId || '').trim();
  const summary = { current_total: 0, current_active: 0, archive_total: 0 };
  if (!key) return summary;

  const bookingRows = kkGetValues_(KK.bookings, 5, 1, 20);
  bookingRows.forEach(r => {
    const phoneId = String(r[9] || '').trim();
    const lensId = String(r[10] || '').trim();
    if (phoneId !== key && lensId !== key) return;
    summary.current_total += 1;
    const status = String(r[2] || '').toLowerCase().trim();
    if (kkActiveHold_(status) || ['returned', 'uploaded'].includes(status)) summary.current_active += 1;
  });

  const archiveSheet = kkCanonicalWorkbook_().getSheetByName(KK.bookingArchive);
  if (archiveSheet) {
    const lastRow = archiveSheet.getLastRow();
    const lastCol = archiveSheet.getLastColumn();
    if (lastRow >= 2 && lastCol >= 1) {
      const rows = archiveSheet.getRange(2, 1, lastRow - 1, lastCol).getValues();
      rows.forEach(r => {
        if (r.some(v => String(v || '').trim() === key)) summary.archive_total += 1;
      });
    }
  }
  return summary;
}

function kkApiDeleteAsset_(payload) {
  const lock = kkAcquireDocumentLock_('write operation', 12000);
  try {
    const assetId = String(payload.asset_id || '').trim();
    if (!assetId) throw new Error('asset_id is required');
    const row = kkFindAssetRow_(assetId);
    const usage = kkAssetUsageSummary_(assetId);
    if (usage.current_active > 0) {
      throw new Error('ลบไม่ได้: Asset นี้ยังผูกกับ booking ที่ยัง active อยู่ ' + usage.current_active + ' รายการ ให้ย้าย asset ออกจาก booking หรือเปลี่ยนเป็น inactive ก่อน');
    }
    if (usage.current_total > 0 || usage.archive_total > 0) {
      throw new Error('ลบไม่ได้: Asset นี้เคยถูกใช้ในประวัติ booking แล้ว เพื่อไม่ให้ประวัติ CRM/รายงานเพี้ยน ให้เปลี่ยน Status เป็น inactive และ Rentable เป็นปิดแทน');
    }
    const sh = kkSheet_(KK.assets);
    sh.getRange(row, 1, 1, 7).clearContent();
    SpreadsheetApp.flush();
    return { asset_id: assetId, deleted: true, row_number: row, usage: usage };
  } finally {
    lock.releaseLock();
  }
}

function kkIsPastEventDate_(value) {
  if (!value) return true;
  const d = new Date(kkDateObj_(value).getTime());
  d.setHours(0, 0, 0, 0);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return d.getTime() < today.getTime();
}

function kkIsCurrentOrFutureEventDate_(value) {
  if (!value) return false;
  return !kkIsPastEventDate_(value);
}


function kkFindBookingRow_(rowNumber, bookingId) {
  const sh = kkSheet_(KK.bookings);
  const id = String(bookingId || '').trim();

  // booking_id is the stable identity. row_number from public GViz snapshots is
  // only a display hint because GViz can collapse physical blank rows.
  if (id) {
    if (sh && typeof sh.createTextFinder === 'function' && typeof sh.getLastRow === 'function') {
      const lastRow = sh.getLastRow();
      if (lastRow >= 5) {
        const colRange = sh.getRange(5, 1, lastRow - 4, 1);
        const found = colRange.createTextFinder(id).matchEntireCell(true).matchCase(true).matchFormulaText(false).findAll();
        if (found.length === 1) return found[0].getRow();
        if (found.length > 1) throw new Error('Duplicate booking_id: ' + id);
        throw new Error('Booking not found: ' + id);
      }
    }
    const values = kkGetValues_(KK.bookings, 5, 1, 1);
    const matches = [];
    for (let i = 0; i < values.length; i++) {
      if (String(values[i][0] || '').trim() === id) matches.push(i + 5);
    }
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) throw new Error('Duplicate booking_id: ' + id);
    throw new Error('Booking not found: ' + id);
  }

  const n = Number(rowNumber || 0);
  if (n >= 5 && n <= sh.getMaxRows()) {
    const rowValues = sh.getRange(n, 1, 1, 4).getValues()[0];
    if (!rowValues[0] && !rowValues[3]) throw new Error('Booking row is empty: ' + n);
    return n;
  }
  throw new Error('booking_id or row_number is required');
}

function kkAssertBookingAssetsNotDoubleBooked_(rowNumber, bookingRow, nextStatus) {
  if (!kkActiveHold_(nextStatus)) return;
  const eventId = String(bookingRow[3] || '').trim();
  const phoneId = String(bookingRow[9] || '').trim();
  const lensId = String(bookingRow[10] || '').trim();
  if (!eventId) throw new Error('Booking missing event_id');
  const event = kkGetEventById_(eventId);
  const booked = kkBookedAssetIdsForDate_(event.event_date, rowNumber);
  if (phoneId && lensId && phoneId === lensId) throw new Error('BOOKING_ASSET_SHAPE_INVALID');
  if (phoneId && kkAssetHeldByBooking_(booked, phoneId)) throw new Error('Cannot reactivate booking: phone is already booked on this event date: ' + phoneId);
  if (lensId && kkAssetHeldByBooking_(booked, lensId)) throw new Error('Cannot reactivate booking: lens is already booked on this event date: ' + lensId);
}


function kkBookingRequestId_(payload) {
  const requestId = String(payload && payload.request_id || '').trim();
  if (!requestId) return '';
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(requestId)) throw new Error('Invalid booking request_id');
  return requestId;
}

function kkBookingRequestMarker_(requestId) {
  return requestId ? '[KK_REQ:' + requestId + ']' : '';
}

function kkBookingNoteWithRequest_(note, requestId) {
  const base = String(note || '').replace(/\s*\[KK_REQ:[A-Za-z0-9._:-]{8,128}\]\s*/g, ' ').trim();
  const marker = kkBookingRequestMarker_(requestId);
  return marker ? (base ? base + ' ' + marker : marker) : base;
}

function kkBookingTemplateIdFromNote_(note) {
  const matches=Array.from(String(note||'').matchAll(/\[KK_TEMPLATE:(TPL-[A-Za-z0-9-]{3,160})\]/g));
  if(matches.length>1)throw new Error('BOOKING_TEMPLATE_AMBIGUOUS');
  return matches.length?matches[0][1]:'';
}

function kkBookingQuotedPriceFromNote_(note) {
  const matches=Array.from(String(note||'').matchAll(/\[KK_QUOTE:([1-9][0-9]{0,7})\]/g));
  if(matches.length>1)throw new Error('BOOKING_QUOTE_AMBIGUOUS');
  return matches.length?Number(matches[0][1]):0;
}

function kkBookingNoteWithTemplate_(note, templateId, quotedPrice) {
  const clean=String(note||'').replace(/\s*\[KK_(?:TEMPLATE|QUOTE|DRIVE_PRE|DRIVE_UP|DRIVE_CLEANED):[^\]\r\n]*\]\s*/g,' ')
    .replace(/(?:TERMS_ACK_BACKEND|TERMS_AT):[^\s|]*/g,'').trim();
  const id=String(templateId||'').trim(), price=Number(quotedPrice||0);
  if(id&&!/^TPL-[A-Za-z0-9-]{3,160}$/.test(id))throw new Error('BOOKING_TEMPLATE_INVALID');
  if(price&&(!id||!Number.isSafeInteger(price)||price<1||price>99999999))throw new Error('BOOKING_QUOTE_INVALID');
  return [clean,id?'[KK_TEMPLATE:'+id+']':'',price?'[KK_QUOTE:'+price+']':''].filter(Boolean).join(' ');
}

function kkBookingDriveUploadedAtFromNote_(note) {
  const m = String(note || '').match(/\[KK_DRIVE_UP:(\d{4}-\d{2}-\d{2})\]/);
  return m ? m[1] : '';
}

function kkBookingDriveCleanedAtFromNote_(note) {
  const m = String(note || '').match(/\[KK_DRIVE_CLEANED:(\d{4}-\d{2}-\d{2})\]/);
  return m ? m[1] : '';
}

function kkBookingHasPreCreatedDrive_(note) {
  return /\[KK_DRIVE_PRE:1\]/.test(String(note || ''));
}

function kkBookingNoteWithDriveMeta_(note, meta) {
  // Keep receipt fields byte-exact and separated. A Drive edit cannot mint
  // consent by trimming malformed evidence or joining detached fields.
  const drive = /\[KK_DRIVE_(?:PRE|UP|CLEANED):[^\]\r\n]*\]/g;
  const segments = String(note || '').split(' | ').map(function(segment) {
    if (/(?:TERMS_ACK_BACKEND|TERMS_AT):/.test(segment)) return segment.replace(drive, ' ');
    return segment.replace(drive, '').trim();
  });
  const m = meta || {};
  const parts = [];
  if (m.preCreated) parts.push('[KK_DRIVE_PRE:1]');
  if (m.uploadedAt && /^\d{4}-\d{2}-\d{2}$/.test(String(m.uploadedAt))) parts.push('[KK_DRIVE_UP:' + m.uploadedAt + ']');
  if (m.cleanedAt && /^\d{4}-\d{2}-\d{2}$/.test(String(m.cleanedAt))) parts.push('[KK_DRIVE_CLEANED:' + m.cleanedAt + ']');
  const tags = parts.join(' ');
  if (/(?:TERMS_ACK_BACKEND|TERMS_AT):/.test(segments[0])) {
    if (tags) segments.unshift(tags);
  } else {
    segments[0] = [segments[0], tags].filter(Boolean).join(' ');
  }
  if (segments.length > 1 && !segments[0]) segments.shift();
  return segments.join(' | ');
}

function kkBookingNoteForUpdate_(note, previous) {
  const old=String(previous||'');
  const isReceiptSegment=v=>/^(?:TERMS_ACK_BACKEND|TERMS_AT):/.test(v);
  note=String(note||'').split(' | ').map(v=>v.replace(/(?:TERMS_ACK_BACKEND|TERMS_AT):[^\s|]*/g,'').trim()).filter(Boolean).join(' | ');
  note=note.replace(/\s*\[KK_DRIVE_(?:PRE|UP|CLEANED):[^\]\r\n]*\]\s*/g,' ').replace(/\s{2,}/g,' ').trim();
  const clean=kkBookingNoteWithTemplate_(kkBookingNoteWithRequest_(note,kkBookingRequestIdFromNote_(old)),
    kkBookingTemplateIdFromNote_(old),kkBookingQuotedPriceFromNote_(old));
  const preDrive=/\[KK_DRIVE_PRE:1\]/.test(old)?'[KK_DRIVE_PRE:1]':'';
  const upMatch=old.match(/\[KK_DRIVE_UP:(\d{4}-\d{2}-\d{2})\]/);
  const cleanedMatch=old.match(/\[KK_DRIVE_CLEANED:(\d{4}-\d{2}-\d{2})\]/);
  const withDriveMeta=[clean,preDrive,upMatch?upMatch[0]:'',cleanedMatch?cleanedMatch[0]:''].filter(Boolean).join(' ');
  // Only old receipt fields are immutable. Free-text remarks remain editable.
  // Preserve a separator for detached historical fields so editing remarks
  // cannot make incomplete evidence eligible for approval.
  const receipt=[];let previousIndex=-1;
  old.split(' | ').forEach((segment,index)=>{
    if(!isReceiptSegment(segment))return;
    if(previousIndex>=0&&index>previousIndex+1)receipt.push('');
    receipt.push(segment);previousIndex=index;
  });
  return receipt.length?[withDriveMeta].concat(receipt).join(' | '):withDriveMeta;
}

function kkBookingBindingMatches_(row, claim) {
  if(!claim||claim.template_binding_version!=='KK_TEMPLATE_BINDING_V1')return true;
  return kkBookingTemplateIdFromNote_(row[19])===claim.template_id &&
    String(row[8]||'').toLowerCase().trim()===claim.bound_package_type &&
    kkBookingQuotedPriceFromNote_(row[19])===Number(claim.quoted_price||0);
}

function kkBookingNoteForDisplay_(note) {
  return String(note || '')
    .replace(/\s*\[KK_REQ:[A-Za-z0-9._:-]{8,128}\]\s*/g, ' ')
    .replace(/\s*\[KK_(?:TEMPLATE|QUOTE|DRIVE_PRE|DRIVE_UP|DRIVE_CLEANED):[^\]\r\n]*\]\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function kkBookingRequestIdFromNote_(note) {
  const m = String(note || '').match(/\[KK_REQ:([A-Za-z0-9._:-]{8,128})\]/);
  return m ? m[1] : '';
}

function kkFindBookingByRequestId_(requestId) {
  const marker = kkBookingRequestMarker_(requestId);
  if (!marker) return null;
  const rows = kkGetValues_(KK.bookings, 5, 1, 20);
  let match = null;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] || [];
    const note = String(row[19] || '');
    if (note.indexOf(marker) < 0) continue;
    const markers = Array.from(note.matchAll(/\[KK_REQ:([A-Za-z0-9._:-]{8,128})\]/g));
    if (match || markers.length !== 1 || markers[0][1] !== requestId)
      throw new Error('BOOKING_REQUEST_AMBIGUOUS');
    match = { row_number: i + 5, row: row };
  }
  return match;
}

function kkAssertManualBookingReplayIdentity_(row, payload) {
  const eventId = String(payload.event_id || '').trim();
  const templateId = kkNormalizeTemplateIdForEvent_(eventId, payload.template_id);
  const storedTemplate = kkBookingTemplateIdFromNote_(row[19]);
  const name = String(payload.customer_name || '').trim();
  if (!eventId || !templateId || !storedTemplate || !name ||
      String(row[3] || '').trim() !== eventId || storedTemplate !== templateId ||
      String(row[4] || '').trim() !== name)
    throw new Error('BOOKING_REQUEST_IDENTITY_CONFLICT');
  // Contact fields are optional, but a provided identity must not contradict
  // the stored booking. Never compare mutable status, payment or asset state.
  for (const [key,index] of [['customer_contact',5],['customer_phone',6]]) {
    const value = String(payload[key] || '').trim();
    if (value && String(row[index] || '').trim() !== value)
      throw new Error('BOOKING_REQUEST_IDENTITY_CONFLICT');
  }
}

function kkBookingIdValues_() {
  const ids = [];
  const bookingSh = typeof kkSheet_ === 'function' ? kkSheet_(KK.bookings) : null;
  const bookingLastRow = bookingSh && typeof bookingSh.createTextFinder === 'function' && typeof bookingSh.getLastRow === 'function'
    ? bookingSh.getLastRow() : 0;
  const currentRows = bookingLastRow >= 5
    ? bookingSh.getRange(5, 1, bookingLastRow - 4, 1).getValues()
    : kkGetValues_(KK.bookings, 5, 1, 1);
  currentRows.forEach(r => {
    const id = String(r[0] || '').trim();
    if (id) ids.push(id);
  });
  const archive = kkCanonicalWorkbook_().getSheetByName(KK.bookingArchive);
  if (archive && archive.getLastRow() >= 2) {
    archive.getRange(2, 7, archive.getLastRow() - 1, 1).getValues().forEach(r => {
      const id = String(r[0] || '').trim();
      if (id) ids.push(id);
    });
  }
  return ids;
}

function kkBookingIdsForPrefix_(prefix) {
  const bookingSh = typeof kkSheet_ === 'function' ? kkSheet_(KK.bookings) : null;
  if (!bookingSh || typeof bookingSh.createTextFinder !== 'function' || typeof bookingSh.getLastRow !== 'function') {
    return null;
  }
  const ids = [];
  const collect = (sh, startRow, col) => {
    if (!sh || typeof sh.getLastRow !== 'function') return;
    const lastRow = sh.getLastRow();
    if (lastRow < startRow) return;
    const colRange = sh.getRange(startRow, col, lastRow - startRow + 1, 1);
    if (!colRange || typeof colRange.createTextFinder !== 'function') return;
    const found = colRange.createTextFinder(prefix).matchEntireCell(false).matchCase(true).matchFormulaText(false).findAll();
    found.forEach(cell => {
      const id = String(cell.getValue() || '').trim();
      if (id) ids.push(id);
    });
  };
  collect(bookingSh, 5, 1);
  const archive = kkCanonicalWorkbook_().getSheetByName(KK.bookingArchive);
  if (archive) collect(archive, 2, 7);
  return ids;
}

function kkGenerateUniqueBookingId_(eventDate) {
  const day = kkDateKey_(eventDate);
  const prefix = 'BK-' + day + '-';
  let maxSeq = 0;
  const used = {};
  const existingIds = kkBookingIdsForPrefix_(prefix) || kkBookingIdValues_();
  existingIds.forEach(id => {
    used[id] = true;
    if (id.indexOf(prefix) !== 0) return;
    const suffix = id.slice(prefix.length);
    if (/^\d+$/.test(suffix)) maxSeq = Math.max(maxSeq, Number(suffix));
  });
  for (let seq = maxSeq + 1; seq < maxSeq + 10000; seq++) {
    const candidate = prefix + String(seq).padStart(3, '0');
    if (!used[candidate]) return candidate;
  }
  throw new Error('Unable to allocate unique booking_id for ' + day);
}

function kkBookingCreateResult_(rowNumber, row, replay) {
  const current = row || [];
  const bookingId = String(current[0] || '').trim();
  if (!bookingId) throw new Error('Booking canonical booking_id readback failed');
  return {
    row_number: rowNumber,
    booking_id: bookingId,
    booking_status: current[2] || '',
    phone_asset_id: current[9] || '',
    lens_asset_id: current[10] || '',
    idempotent_replay: replay === true
  };
}

function kkBookingArchiveIdentity_(bookingRow, eventDateOverride) {
  const r = bookingRow || [];
  const customerKey = kkCustomerKey_(r[4], r[5], r[6]);
  const created = r[1] instanceof Date ? r[1].getTime() : String(r[1] || '').trim();
  const eventDate = eventDateOverride instanceof Date ? eventDateOverride.getTime() : String(eventDateOverride || '').trim();
  return [
    String(r[0] || '').trim(),
    String(r[3] || '').trim(),
    customerKey,
    created,
    eventDate
  ].join('|');
}

function kkRebuildCustomerStatsFromArchive_() {
  kkEnsureCrmArchiveSheets_();
  const archive = kkSheet_(KK.bookingArchive);
  const stats = kkSheet_(KK.customerStats);
  const lastRow = archive.getLastRow();
  const rows = lastRow >= 2 ? archive.getRange(2, 1, lastRow - 1, Math.max(26, archive.getLastColumn())).getValues() : [];
  const seen = {};
  const byCustomer = {};

  rows.forEach(a => {
    // Archive metadata A:F, original booking A:T starts at G.
    const booking = a.slice(6, 26);
    const status = String(booking[2] || '').toLowerCase().trim();
    if (!['picked_up', 'returned', 'uploaded', 'completed'].includes(status)) return;
    const customerKey = String(a[5] || '').trim() || kkCustomerKey_(booking[4], booking[5], booking[6]);
    if (!customerKey) return;
    const eventDate = a[3] || booking[1] || '';
    const identity = kkBookingArchiveIdentity_(booking, eventDate);
    if (seen[identity]) return;
    seen[identity] = true;

    const rentalDate = eventDate ? kkDateObj_(eventDate) : (booking[1] ? kkDateObj_(booking[1]) : new Date());
    let item = byCustomer[customerKey];
    if (!item) {
      item = byCustomer[customerKey] = {
        key: customerKey,
        name: booking[4] || '',
        contact: booking[5] || '',
        phone: booking[6] || '',
        count: 0,
        first: rentalDate,
        last: rentalDate,
        lastEvent: a[2] || '',
        lastStatus: booking[2] || ''
      };
    }
    item.count++;
    if (rentalDate < item.first) item.first = rentalDate;
    if (rentalDate >= item.last) {
      item.last = rentalDate;
      item.lastEvent = a[2] || item.lastEvent;
      item.lastStatus = booking[2] || item.lastStatus;
    }
    if (booking[4]) item.name = booking[4];
    if (booking[5]) item.contact = booking[5];
    if (booking[6]) item.phone = booking[6];
  });

  const output = Object.keys(byCustomer).sort().map(key => {
    const x = byCustomer[key];
    return [x.key, x.name, x.contact, x.phone, x.count, x.first, x.last, x.lastEvent, x.lastStatus, new Date()];
  });

  if (stats.getLastRow() >= 2) stats.getRange(2, 1, stats.getLastRow() - 1, 10).clearContent();
  if (output.length) stats.getRange(2, 1, output.length, 10).setValues(output);
  return output.length;
}

function kkLineBookingRequestKey_(requestId) {
  const id = String(requestId || '').trim();
  if (!/^line:[a-f0-9]{48}$/.test(id)) throw new Error('Invalid deterministic LINE request_id');
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, id, Utilities.Charset.UTF_8);
  return 'KK_LINE_BOOKING_REQ_' + digest.map(function(b) {
    return ('0' + ((b + 256) % 256).toString(16)).slice(-2);
  }).join('');
}

// The old non-outbox replay path must not trust a cached OK or row hint.
// Bind the authenticated caller's request to the unique canonical pending row.
function kkLineLegacyReplayReadback_(payload, claim) {
  const norm = v => String(v == null ? '' : v).trim();
  const requestId = norm(payload.request_id), eventId = norm(payload.event_id);
  const templateId = kkNormalizeTemplateIdForEvent_(eventId, payload.template_id);
  const customerName = norm(payload.customer_name), contact = norm(payload.customer_contact);
  const phone = norm(payload.customer_phone), pickup = norm(payload.pickup_time);
  if (!claim || claim.initial_mode || !requestId || claim.request_id !== requestId ||
      !eventId || norm(claim.event_id) !== eventId || !templateId || norm(claim.template_id) !== templateId ||
      !customerName || !contact || payload.phone_asset_id || payload.lens_asset_id)
    throw new Error('LINE_BOOKING_REPLAY_IDENTITY_CONFLICT');
  for (const [key,value] of [['customer_name',customerName],['customer_contact',contact],['customer_phone',phone]]) {
    if (Object.prototype.hasOwnProperty.call(claim,key) && norm(claim[key]) !== value)
      throw new Error('LINE_BOOKING_REPLAY_IDENTITY_CONFLICT');
  }
  const bookingId = norm(claim.booking_id), rowHint = Number(claim.row_number);
  if (!bookingId || !Number.isInteger(rowHint) || rowHint < 5) return null;
  const unique = kkFindBookingByRequestId_(requestId);
  if (!unique || unique.row_number !== rowHint || norm(unique.row[0]) !== bookingId ||
      kkFindBookingRow_(rowHint, bookingId) !== rowHint) return null;
  const persisted = kkLineBookingClaimReadback_(Object.assign({},claim,{
    customer_name:customerName,customer_contact:contact,customer_phone:phone
  }));
  if (!persisted || kkBookingTemplateIdFromNote_(persisted.row[19]) !== templateId ||
      norm(persisted.row[11]) !== pickup) return null;
  return persisted;
}

function kkLineBookingClaimReadback_(claim) {
  const row = Number(claim && claim.row_number || 0);
  const bookingId = String(claim && claim.booking_id || '').trim();
  if (!Number.isInteger(row) || row < 5 || !bookingId) return null;
  const sh = kkSheet_(KK.bookings);
  const readback = sh.getRange(row, 1, 1, 20).getValues()[0];
  if (String(readback[0] || '').trim() !== bookingId) return null;
  if (String(readback[2] || '').toLowerCase().trim() !== 'pending') return null;
  if (String(readback[3] || '').trim() !== String(claim.event_id || '').trim()) return null;
  if (String(readback[4] || '').trim() !== String(claim.customer_name || '').trim()) return null;
  // LINE identity is authoritative even when international renters provide no phone.
  const lineContact = String(readback[5] || '').trim();
  if (!lineContact) return null;
  if (String(claim.customer_contact || '').trim() &&
      lineContact !== String(claim.customer_contact || '').trim()) return null;
  if (String(readback[6] || '').trim() !== String(claim.customer_phone || '').trim()) return null;
  if (String(readback[7] || '').toUpperCase().trim() !== 'LINE') return null;
  if (String(readback[9] || '').trim() || String(readback[10] || '').trim()) return null;
  if (String(readback[13] || '').toLowerCase().trim() !== 'unpaid') return null;
  if (Number(readback[14] || 0) !== 0) return null;
  if (kkBookingRequestIdFromNote_(readback[19]) !== String(claim.request_id || '').trim()) return null;
  if(!kkBookingBindingMatches_(readback,claim))return null;
  return { row_number: row, row: readback };
}

function kkApiCreateLineBookingPending_(payload) {
  const lock = kkAcquireDocumentLock_('LINE pending booking intake', 12000);
  try {
    // This feature is independently OFF until its private schema and both
    // producer/consumer bindings are explicitly provisioned. Existing harnesses
    // extracting only the legacy writer retain their unchanged disabled path.
    // Never add customer LINE identifiers / private notification receipts to a
    // Core workbook shared with everyone. Read public ACL before any claim,
    // outbox intent or Booking write. A failure must remain fail-closed.
    if(typeof kkLineNativeConsentEnabled_==='function' && kkLineNativeConsentEnabled_()){
      kkLineNativeConsentRequirePrivateCore_();
      kkRequireExactStockFormulaReady_();
    }
    const initial = typeof kkLineInitialOutboxEnabled_ === 'function' && kkLineInitialOutboxEnabled_()
      ? kkLineInitialOutboxPrepare_(payload) : null;
    if(!initial && (payload.initial_notification || payload.initial_dispatch_key))throw new Error('LINE_INITIAL_OUTBOX_DISABLED');
    const serializeClaim=initial?kkLineInitialOutboxClaimJson_:JSON.stringify;
    const requestId = String(payload.request_id || '').trim();
    const requestKey = kkLineBookingRequestKey_(requestId);
    const props = PropertiesService.getScriptProperties();
    const existingRaw = String(props.getProperty(requestKey) || '').trim();
    if (existingRaw) {
      let existing = null;
      try { existing = JSON.parse(existingRaw); } catch (_) {}
      if (existing && existing.status === 'OK' && existing.booking_id) {
        if(initial)return kkLineInitialOutboxReplay_(payload,existing,initial);
        const verified = kkLineLegacyReplayReadback_(payload,existing);
        if (!verified) throw new Error('LINE_BOOKING_REPLAY_CANONICAL_UNVERIFIED');
        return {
          row_number: verified.row_number,
          booking_id: String(existing.booking_id),
          booking_status: 'pending',
          payment_status: 'unpaid',
          phone_asset_id: '',
          lens_asset_id: '',
          request_id: requestId,
          idempotent_replay: true
        };
      }
      if (existing && existing.status === 'PENDING') {
        if(initial)return kkLineInitialOutboxReplay_(payload,existing,initial);
        const reconciled = kkLineLegacyReplayReadback_(payload,existing);
        if (reconciled) {
          props.setProperty(requestKey, JSON.stringify(Object.assign({},existing,{
            status: 'OK',
            request_id: requestId,
            booking_id: String(existing.booking_id),
            row_number: reconciled.row_number,
            event_id: String(existing.event_id || ''),
            template_id: String(existing.template_id || ''),
            completed_at: new Date().toISOString(),
            reconciled: true
          })));
          return {
            row_number: reconciled.row_number,
            booking_id: String(existing.booking_id),
            booking_status: 'pending',
            payment_status: 'unpaid',
            phone_asset_id: '',
            lens_asset_id: '',
            request_id: requestId,
            idempotent_replay: true,
            reconciled: true
          };
        }
      }
      throw new Error('LINE booking request is pending or uncertain; exact readback did not reconcile safely');
    }

    const eventId = String(payload.event_id || '').trim();
    let templateId = String(payload.template_id || '').trim();
    const customerName = String(payload.customer_name || '').trim();
    const customerPhone = String(payload.customer_phone || '').trim();
    // A verified LINE contact identifies international customers without a phone.
    // Caller identity is enforced upstream; keep canonical customer_contact mandatory.
    const customerContact = String(payload.customer_contact || '').trim();
    const pickupTime = String(payload.pickup_time || '').trim();
    if (!eventId || !templateId || !customerName || !customerContact) {
      throw new Error('LINE booking requires event_id, template_id, customer_name and customer_contact');
    }
    if (payload.phone_asset_id || payload.lens_asset_id) {
      throw new Error('Pending LINE intake must not assign physical assets');
    }
    if(initial){
      kkLineInitialOutboxMatchCustomer_(initial.context,customerName,customerPhone,pickupTime,customerContact);
      if(initial.ledger.getLastRow()+2>1001)throw new Error('LINE_INITIAL_OUTBOX_CAPACITY_REVIEW_REQUIRED');
    }

    templateId = kkNormalizeTemplateIdForEvent_(eventId, templateId);
    const event = kkGetEventById_(eventId);
    if (kkIsPastEventDate_(event.event_date)) throw new Error('Cannot create booking for a past event date: ' + kkApiDate_(event.event_date));
    const pkg = kkGetPackageByTemplateId_(templateId);
    if (String(event.status).toLowerCase() !== 'open') throw new Error('Event is not open: ' + eventId);
    if (!event.active) throw new Error('Event is not active_on_web: ' + eventId);
    if (!pkg.active) throw new Error('Package is inactive: ' + templateId);
    const webPackage=kkAssertWebPackageBookable_(eventId, templateId);
    const quotedPrice=initial?kkLineVerifiedQuote_(webPackage,pkg,initial.context.price_display):0;
    const pkgType = String(pkg.package_type || '').toLowerCase().trim();
    if(initial && (!pkgType || pkgType.length>100))throw new Error('LINE_INITIAL_OUTBOX_PACKAGE_TYPE_UNVERIFIED');

    const bindingPin={template_binding_version:'KK_TEMPLATE_BINDING_V1',bound_package_type:pkgType,quoted_price:quotedPrice};
    const initialPin=initial?Object.assign({},bindingPin,{
      initial_mode:KK_LINE_INITIAL_OUTBOX_VERSION_,initial_context_json:initial.contextJson,
      initial_context_hash:initial.contextHash,initial_owner_target:initial.ownerTarget,
      initial_customer_name:customerName,initial_customer_contact:customerContact,
      initial_customer_phone:customerPhone,initial_package_type:pkgType
    }):bindingPin;

    // First claim blocks duplicate redelivery before any Booking mutation.
    props.setProperty(requestKey, serializeClaim(Object.assign({
      status: 'PENDING',
      request_id: requestId,
      event_id: eventId,
      template_id: templateId,
      customer_name: customerName,
      customer_contact: customerContact,
      customer_phone: customerPhone,
      claimed_at: new Date().toISOString()
    },initialPin)));

    const row = kkFirstEmptyRow_(KK.bookings, 4, 5, 2, 19);
    const bookingId = kkGenerateUniqueBookingId_(event.event_date);
    // Current 9.5.13 schema owns canonical IDs in column A directly. Persist the exact
    // row + canonical ID before setValues so an uncertain write can be reconciled.
    props.setProperty(requestKey, serializeClaim(Object.assign({
      status: 'PENDING',
      request_id: requestId,
      event_id: eventId,
      template_id: templateId,
      customer_name: customerName,
      customer_contact: customerContact,
      customer_phone: customerPhone,
      row_number: row,
      booking_id: bookingId,
      claimed_at: new Date().toISOString()
    },initialPin)));

    // Both independent initial deliveries are durable before the Booking row.
    // A partial intent or uncertain Booking write never allocates a replacement.
    if(initial)kkLineInitialOutboxCreateIntents_(initial,bookingId,requestId,customerContact);

    const bookingNote = kkBookingNoteWithTemplate_(kkBookingNoteWithRequest_(payload.booking_note || 'LINE webhook intake', requestId),templateId,quotedPrice);
    const sh = kkSheet_(KK.bookings);
    sh.getRange(row, 1, 1, 20).setValues([[
      bookingId, new Date(), 'pending', eventId, customerName, customerContact, customerPhone, 'LINE',
      pkgType, '', '', pickupTime, '', 'unpaid', 0, '', '', '', 0, bookingNote
    ]]);
    SpreadsheetApp.flush();

    const persisted = kkLineBookingClaimReadback_({
      request_id: requestId,
      event_id: eventId,
      customer_name: customerName,
      customer_contact: customerContact,
      customer_phone: customerPhone,
      row_number: row,
      booking_id: bookingId,
      template_id: templateId,
      template_binding_version: bindingPin.template_binding_version,
      bound_package_type: pkgType, quoted_price: quotedPrice
    });
    if (!persisted) throw new Error('LINE pending booking exact A:T readback failed');

    props.setProperty(requestKey, serializeClaim(Object.assign({
      status: 'OK',
      request_id: requestId,
      booking_id: bookingId,
      row_number: row,
      event_id: eventId,
      template_id: templateId,
      completed_at: new Date().toISOString()
    },initialPin)));

    if(initial)return kkLineInitialOutboxReplay_(payload,JSON.parse(props.getProperty(requestKey)),initial);

    return {
      row_number: row,
      booking_id: bookingId,
      booking_status: 'pending',
      payment_status: 'unpaid',
      phone_asset_id: '',
      lens_asset_id: '',
      request_id: requestId,
      idempotent_replay: false
    };
  } finally {
    lock.releaseLock();
  }
}



// Initial notifications have a separate default-OFF private contract. The tab is
// owner-provisioned; this code never creates a tab or schedules a sender.
const KK_LINE_INITIAL_OUTBOX_VERSION_ = 'KK_LINE_INITIAL_OUTBOX_V1';
const KK_LINE_INITIAL_OUTBOX_SHEET_ = '20_Line_Initial_Outbox';
const KK_LINE_INITIAL_OUTBOX_KINDS_ = ['OWNER_APPROVAL_PUSH','CUSTOMER_PENDING_REPLY'];
const KK_LINE_INITIAL_OUTBOX_HEADERS_ = ['outbox_id','booking_id','kind','state','claim_key',
  'provider_message_id','provider_request_id','recipient','request_id','context_json','context_hash','message_hash','updated_at','created_at'];

function kkLineInitialOutboxEnabled_() {
  return String(PropertiesService.getScriptProperties().getProperty('KK_LINE_INITIAL_OUTBOX_V1_ENABLED')||'')==='true';
}
function kkLineInitialOutboxRequireDispatch_(payload) {
  if(!kkLineInitialOutboxEnabled_())throw new Error('LINE_INITIAL_OUTBOX_DISABLED');
  const props=PropertiesService.getScriptProperties();
  const secret=String(props.getProperty('KK_LINE_INITIAL_OUTBOX_DISPATCH_SECRET')||'');
  if(!/^[A-Za-z0-9_-]{32,128}$/.test(secret) || secret===String(props.getProperty('KK_ADMIN_API_KEY')||'') ||
      secret===String(props.getProperty('KK_LINE_OWNER_OUTBOX_DISPATCH_SECRET')||''))
    throw new Error('LINE_INITIAL_OUTBOX_DISPATCH_NOT_READY');
  const supplied=String(payload&&payload.initial_dispatch_key||'');
  let difference=secret.length^supplied.length;
  for(let i=0;i<secret.length;i++)difference|=secret.charCodeAt(i)^(supplied.charCodeAt(i)||0);
  if(difference!==0)throw new Error('LINE_INITIAL_OUTBOX_DISPATCH_UNAUTHORIZED');
}
function kkLineInitialOutboxOwner_() {
  const owner=String(PropertiesService.getScriptProperties().getProperty('KK_LINE_INITIAL_OUTBOX_OWNER_TARGET')||'');
  if(!/^[UCR][0-9a-f]{32}$/.test(owner))throw new Error('LINE_INITIAL_OUTBOX_OWNER_NOT_READY');
  return owner;
}
function kkLineInitialOutboxSha_(value) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,value,Utilities.Charset.UTF_8)
    .map(function(b){return ('0'+((b+256)%256).toString(16)).slice(-2);}).join('');
}
function kkLineInitialOutboxUtf8Bytes_(value) {
  try{return encodeURIComponent(value).replace(/%[0-9a-f]{2}/gi,'x').length;}
  catch(_){throw new Error('LINE_INITIAL_OUTBOX_CONTEXT_INVALID');}
}
function kkLineInitialOutboxClaimJson_(claim) {
  const json=JSON.stringify(claim);
  if(kkLineInitialOutboxUtf8Bytes_(json)>8500)throw new Error('LINE_INITIAL_OUTBOX_CLAIM_SIZE_INVALID');
  return json;
}
function kkLineInitialOutboxId_(kind,bookingId) {
  return 'LINE_INITIAL_V1_'+kkLineInitialOutboxSha_(kind+':'+bookingId).slice(0,48);
}
function kkLineInitialOutboxSheet_() {
  const sh=kkSheet_(KK_LINE_INITIAL_OUTBOX_SHEET_);
  const header=sh.getRange(1,1,1,14).getValues()[0].map(function(v){return String(v||'').trim();});
  if(JSON.stringify(header)!==JSON.stringify(KK_LINE_INITIAL_OUTBOX_HEADERS_))throw new Error('LINE_INITIAL_OUTBOX_SCHEMA_MISMATCH');
  return sh;
}
function kkLineInitialOutboxContext_(raw,hash) {
  const fields=['version','event_name','event_date','venue','poster_image_url','package_name',
    'price_display','nickname','phone','pickup_time','terms_status','terms_version'];
  if(typeof raw!=='string' || raw.length>8192 || kkLineInitialOutboxUtf8Bytes_(raw)>6000 || !/^[a-f0-9]{64}$/.test(String(hash||'')) || kkLineInitialOutboxSha_(raw)!==hash)
    throw new Error('LINE_INITIAL_OUTBOX_CONTEXT_INVALID');
  let context;try{context=JSON.parse(raw);}catch(_){throw new Error('LINE_INITIAL_OUTBOX_CONTEXT_INVALID');}
  if(!context || Array.isArray(context) || Object.keys(context).sort().join('|')!==fields.slice().sort().join('|') ||
      fields.some(function(k){return typeof context[k]!=='string' || context[k].length>512;}) ||
      context.version!==KK_LINE_INITIAL_OUTBOX_VERSION_ || !context.event_name.trim() || !context.event_date.trim() ||
      !context.package_name.trim() || !context.price_display.trim() || !context.nickname.trim() ||
      !['NOT_CONFIRMED','LINE_MESSAGE_CONFIRMED','VERIFIED_LINE_IDENTITY_TERMS_ACCEPTED'].includes(context.terms_status))
    throw new Error('LINE_INITIAL_OUTBOX_CONTEXT_INVALID');
  return context;
}
function kkLineInitialOutboxPrepare_(payload) {
  kkLineInitialOutboxRequireDispatch_(payload);
  const ledger=kkLineInitialOutboxSheet_(),owner=kkLineInitialOutboxOwner_();
  const note=payload.initial_notification;
  if(!note || note.mode!==KK_LINE_INITIAL_OUTBOX_VERSION_ || note.owner_target!==owner)
    throw new Error('LINE_INITIAL_OUTBOX_MODE_OR_OWNER_MISMATCH');
  const context=kkLineInitialOutboxContext_(note.context_json,note.context_hash);
  return {ledger:ledger,ownerTarget:owner,contextJson:note.context_json,contextHash:note.context_hash,context:context};
}
function kkLineInitialOutboxMatchCustomer_(context,name,phone,pickup,contact) {
  if(context.nickname!==name || context.phone!==phone || context.pickup_time!==pickup || !/^U[0-9a-f]{32}$/.test(contact))
    throw new Error('LINE_INITIAL_OUTBOX_CUSTOMER_MISMATCH');
}
function kkLineInitialOutboxFindMany_(sh,outboxIds) {
  const wanted={},rowsById={};
  outboxIds.forEach(function(id){wanted[id]=true;rowsById[id]=null;});
  for(let start=2,last=sh.getLastRow();start<=last;start+=500){
    const ids=sh.getRange(start,1,Math.min(500,last-start+1),1).getValues();
    for(let i=0;i<ids.length;i++){
      const val=String(ids[i][0]||'');
      if(!wanted[val])continue;
      if(rowsById[val]!==null)throw new Error('LINE_INITIAL_OUTBOX_DUPLICATE_ID');
      rowsById[val]=start+i;
    }
  }
  const matchedRows=outboxIds.map(function(id){return rowsById[id];}).filter(function(r){return r!==null;});
  if(!matchedRows.length)return outboxIds.map(function(){return null;});
  const minRow=Math.min.apply(null,matchedRows),maxRow=Math.max.apply(null,matchedRows);
  const cellMap={};
  if(maxRow-minRow+1<=10){
    const block=sh.getRange(minRow,1,maxRow-minRow+1,14).getValues();
    matchedRows.forEach(function(rn){
      cellMap[rn]=block[rn-minRow].map(function(v){return String(v==null?'':v);});
    });
  }else{
    matchedRows.forEach(function(rn){
      cellMap[rn]=sh.getRange(rn,1,1,14).getValues()[0].map(function(v){return String(v==null?'':v);});
    });
  }
  return outboxIds.map(function(id){
    const rn=rowsById[id];
    return rn===null?null:{row:rn,cells:cellMap[rn]};
  });
}
function kkLineInitialOutboxFind_(sh,outboxId) {
  return kkLineInitialOutboxFindMany_(sh,[outboxId])[0];
}
function kkLineInitialOutboxWrite_(sh,row,cells) {
  const next=cells.slice(0,14).map(function(v){return String(v==null?'':v);});
  next[12]=new Date().toISOString();
  sh.getRange(row,1,1,14).setValues([next]);SpreadsheetApp.flush();
  const after=sh.getRange(row,1,1,14).getValues()[0].map(function(v){return String(v==null?'':v);});
  if(JSON.stringify(next)!==JSON.stringify(after))throw new Error('LINE_INITIAL_OUTBOX_EXACT_READBACK_FAILED');
  return {row:row,cells:after};
}
function kkLineInitialOutboxCreateIntents_(initial,bookingId,requestId,contact) {
  const sh=initial.ledger;
  const ids=KK_LINE_INITIAL_OUTBOX_KINDS_.map(function(kind){return kkLineInitialOutboxId_(kind,bookingId);});
  if(kkLineInitialOutboxFindMany_(sh,ids).some(function(r){return !!r;}))
    throw new Error('LINE_INITIAL_OUTBOX_EXISTING_INTENT_CONFLICT');
  const now=new Date().toISOString();
  KK_LINE_INITIAL_OUTBOX_KINDS_.forEach(function(kind){
    kkLineInitialOutboxWrite_(sh,sh.getLastRow()+1,[kkLineInitialOutboxId_(kind,bookingId),bookingId,kind,'INTENT','','','',
      kind==='OWNER_APPROVAL_PUSH'?initial.ownerTarget:contact,requestId,initial.contextJson,initial.contextHash,'',now,now]);
  });
}
function kkLineInitialOutboxCanonical_(claim,requestId,context,contact,settlement) {
  if(!claim || !['OK','PENDING'].includes(claim.status) || claim.request_id!==requestId || !/^line:[a-f0-9]{48}$/.test(requestId))
    throw new Error('LINE_INITIAL_OUTBOX_REQUEST_UNVERIFIED');
  const expected=Object.assign({},claim,{customer_name:context.nickname,customer_phone:context.phone,customer_contact:contact});
  let canonical=kkLineBookingClaimReadback_(expected);
  if(!canonical && settlement){
    // Receipt settlement grants no send authority. A fast owner decision may
    // legitimately update status/assets/payment before its earlier Push receipt
    // is acknowledged. Keep the original Booking/request/customer binding exact.
    const row=Number(claim.row_number||0);
    if(Number.isInteger(row) && row>=5){
      const current=kkSheet_(KK.bookings).getRange(row,1,1,20).getValues()[0];
      if(String(current[0]||'')===claim.booking_id && ['confirmed','cancelled'].includes(String(current[2]||'').toLowerCase().trim()) &&
          String(current[3]||'').trim()===claim.event_id && String(current[4]||'').trim()===context.nickname &&
          String(current[5]||'').trim()===contact && String(current[6]||'').trim()===context.phone &&
          String(current[7]||'').toUpperCase().trim()==='LINE' && kkBookingRequestIdFromNote_(current[19])===requestId)
        canonical={row_number:row,row:current};
    }
  }
  if(!canonical || String(canonical.row[11]||'').trim()!==context.pickup_time || !/^U[0-9a-f]{32}$/.test(String(canonical.row[5]||'')))
    throw new Error('LINE_INITIAL_OUTBOX_CANONICAL_BOOKING_UNVERIFIED');
  if(!kkBookingBindingMatches_(canonical.row,claim))throw new Error('LINE_INITIAL_OUTBOX_CANONICAL_TEMPLATE_OR_QUOTE_MISMATCH');
  if(claim.initial_mode===KK_LINE_INITIAL_OUTBOX_VERSION_ && (!claim.initial_package_type ||
      String(canonical.row[8]||'').toLowerCase().trim()!==claim.initial_package_type))
    throw new Error('LINE_INITIAL_OUTBOX_CANONICAL_PACKAGE_TYPE_MISMATCH');
  return canonical;
}
function kkLineInitialOutboxRecords_(initial,bookingId,requestId,contact,marked) {
  const ids=KK_LINE_INITIAL_OUTBOX_KINDS_.map(function(kind){return kkLineInitialOutboxId_(kind,bookingId);});
  const records=kkLineInitialOutboxFindMany_(initial.ledger,ids);
  if(!marked || records.some(function(r){return !r;}))return null;
  records.forEach(function(record,i){
    const c=record.cells,kind=KK_LINE_INITIAL_OUTBOX_KINDS_[i];
    if(c[0]!==kkLineInitialOutboxId_(kind,bookingId) || c[1]!==bookingId || c[2]!==kind ||
       !['INTENT','READY','CLAIMED','SENT','UNCERTAIN','CANCELLED'].includes(c[3]) ||
       c[7]!== (i===0?initial.ownerTarget:contact) || c[8]!==requestId || c[9]!==initial.contextJson || c[10]!==initial.contextHash ||
       (['INTENT','READY'].includes(c[3]) && (c[4] || c[5] || c[6] || c[11])) ||
       (['CLAIMED','SENT','UNCERTAIN'].includes(c[3]) && (!kkLineInitialOutboxClaimKey_(c[4]) || !/^[a-f0-9]{64}$/.test(c[11]))) ||
       (c[3]==='SENT' && (!kkLineInitialOutboxReceipt_(c[5]) || (c[6]&&!kkLineInitialOutboxReceipt_(c[6])))))
      throw new Error('LINE_INITIAL_OUTBOX_IDENTITY_OR_STATE_MISMATCH');
  });
  return records;
}
function kkLineInitialOutboxDelivery_(bookingId,requestId,kind,initial,contact,record) {
  const c=record?record.cells:null;
  return {outbox_id:kkLineInitialOutboxId_(kind,bookingId),booking_id:bookingId,request_id:requestId,kind:kind,
    recipient:kind==='OWNER_APPROVAL_PUSH'?initial.ownerTarget:contact,state:c?c[3]:'MISSING',claim_key:c?c[4]:'',
    provider_message_id:c?c[5]:'',provider_request_id:c?c[6]:'',message_hash:c?c[11]:''};
}
function kkLineInitialOutboxReplay_(payload,claim,initial) {
  const marked=claim.initial_mode===KK_LINE_INITIAL_OUTBOX_VERSION_;
  if(marked && (claim.initial_context_json!==initial.contextJson || claim.initial_context_hash!==initial.contextHash || claim.initial_owner_target!==initial.ownerTarget ||
      claim.initial_customer_name!==initial.context.nickname || claim.initial_customer_phone!==initial.context.phone ||
      claim.initial_customer_contact!==String(payload.customer_contact||'').trim() ||
      claim.event_id!==String(payload.event_id||'').trim() || claim.template_id!==kkNormalizeTemplateIdForEvent_(claim.event_id,String(payload.template_id||'').trim())))
    throw new Error('LINE_INITIAL_OUTBOX_REQUEST_CONTEXT_MISMATCH');
  const contact=marked?claim.initial_customer_contact:String(payload.customer_contact||'').trim();
  const requestId=String(payload.request_id||'').trim(),bookingId=String(claim.booking_id||'');
  kkLineInitialOutboxMatchCustomer_(initial.context,String(payload.customer_name||'').trim(),String(payload.customer_phone||'').trim(),String(payload.pickup_time||'').trim(),contact);
  let records=kkLineInitialOutboxRecords_(initial,bookingId,requestId,contact,marked);
  // A decided booking can acknowledge redelivery only when neither initial
  // notification needs work. Reuse settlement's exact decided-row binding.
  const complete=claim.status==='OK' && records && records.every(record=>record.cells[3]==='SENT'||record.cells[3]==='CANCELLED');
  const canonical=kkLineInitialOutboxCanonical_(claim,requestId,initial.context,contact,complete);
  const status=String(canonical.row[2]||'').toLowerCase().trim();
  if(status!=='pending'){
    const match=kkFindBookingByRequestId_(requestId);
    if(!match || match.row_number!==canonical.row_number || kkFindBookingRow_('',bookingId)!==canonical.row_number)
      throw new Error('LINE_INITIAL_OUTBOX_CANONICAL_BOOKING_UNVERIFIED');
  }else if(records){
    records=records.map(function(record){
      if(record.cells[3]!=='INTENT')return record;
      const next=record.cells.slice();next[3]='READY';return kkLineInitialOutboxWrite_(initial.ledger,record.row,next);
    });
    if(claim.status==='PENDING')PropertiesService.getScriptProperties().setProperty(kkLineBookingRequestKey_(requestId),
      kkLineInitialOutboxClaimJson_(Object.assign({},claim,{status:'OK',completed_at:new Date().toISOString(),reconciled:true})));
  }
  return {row_number:canonical.row_number,booking_id:bookingId,booking_status:status,
    payment_status:String(canonical.row[13]||'').toLowerCase().trim(),
    phone_asset_id:String(canonical.row[9]||'').trim(),lens_asset_id:String(canonical.row[10]||'').trim(),
    request_id:requestId,idempotent_replay:true,delivery_review_required:!records,
    initial_outbox:{mode:KK_LINE_INITIAL_OUTBOX_VERSION_,booking_id:bookingId,request_id:requestId,
      context_json:initial.contextJson,context_hash:initial.contextHash,owner_target:initial.ownerTarget,
      deliveries:KK_LINE_INITIAL_OUTBOX_KINDS_.map(function(kind,i){return kkLineInitialOutboxDelivery_(bookingId,requestId,kind,initial,contact,records?records[i]:null);})}};
}
function kkLineInitialOutboxClaimKey_(key) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(key||''));
}
function kkLineInitialOutboxReceipt_(id) {
  return typeof id==='string' && id.length>0 && id.length<=200 && id.trim()===id && !/[\u0000-\u0020\u007f]/.test(id);
}
function kkLineInitialOutboxLoad_(payload,settlement) {
  const bookingId=String(payload.booking_id||''),requestId=String(payload.request_id||''),kind=String(payload.kind||'');
  if(!bookingId || bookingId.length>128 || !/^line:[a-f0-9]{48}$/.test(requestId) || !KK_LINE_INITIAL_OUTBOX_KINDS_.includes(kind) ||
      payload.outbox_id!==kkLineInitialOutboxId_(kind,bookingId) || !kkLineInitialOutboxClaimKey_(payload.claim_key) ||
      !/^[a-f0-9]{64}$/.test(String(payload.context_hash||'')) || !/^[a-f0-9]{64}$/.test(String(payload.message_hash||'')))
    throw new Error('LINE_INITIAL_OUTBOX_CLAIM_INVALID');
  let claim;try{claim=JSON.parse(PropertiesService.getScriptProperties().getProperty(kkLineBookingRequestKey_(requestId))||'null');}catch(_){}
  if(!claim || claim.initial_mode!==KK_LINE_INITIAL_OUTBOX_VERSION_ || claim.booking_id!==bookingId || claim.initial_context_hash!==payload.context_hash)
    throw new Error('LINE_INITIAL_OUTBOX_REQUEST_CONTEXT_MISMATCH');
  const initial={ledger:kkLineInitialOutboxSheet_(),ownerTarget:kkLineInitialOutboxOwner_(),contextJson:claim.initial_context_json,contextHash:claim.initial_context_hash};
  initial.context=kkLineInitialOutboxContext_(initial.contextJson,initial.contextHash);
  if(initial.ownerTarget!==claim.initial_owner_target || initial.context.nickname!==claim.initial_customer_name || initial.context.phone!==claim.initial_customer_phone)
    throw new Error('LINE_INITIAL_OUTBOX_REQUEST_CONTEXT_MISMATCH');
  kkLineInitialOutboxCanonical_(claim,requestId,initial.context,claim.initial_customer_contact,settlement);
  const records=kkLineInitialOutboxRecords_(initial,bookingId,requestId,claim.initial_customer_contact,true);
  if(!records)throw new Error('LINE_INITIAL_OUTBOX_INTENT_MISSING');
  const record=records[KK_LINE_INITIAL_OUTBOX_KINDS_.indexOf(kind)];
  if(record.cells[11] && record.cells[11]!==payload.message_hash)throw new Error('LINE_INITIAL_OUTBOX_MESSAGE_HASH_MISMATCH');
  return {initial:initial,records:records,record:record,contact:claim.initial_customer_contact};
}
function kkApiLineInitialOutboxReadiness_(payload) {
  kkLineInitialOutboxRequireDispatch_(payload);kkLineInitialOutboxSheet_();
  return {initial_outbox_mode:KK_LINE_INITIAL_OUTBOX_VERSION_,ready:true,columns:14,owner_target:kkLineInitialOutboxOwner_()};
}
function kkApiClaimLineBookingInitialDelivery_(payload) {
  kkLineInitialOutboxRequireDispatch_(payload);
  const lock=kkAcquireDocumentLock_('LINE initial notification claim',12000);
  try{
    const loaded=kkLineInitialOutboxLoad_(payload),record=loaded.record;
    let claimed=false,after=record;
    if(record.cells[3]==='READY' && (payload.kind!=='CUSTOMER_PENDING_REPLY' || loaded.records[0].cells[3]==='SENT')){
      const next=record.cells.slice();next[3]='CLAIMED';next[4]=payload.claim_key;next[11]=payload.message_hash;
      after=kkLineInitialOutboxWrite_(loaded.initial.ledger,record.row,next);claimed=true;
    }
    return Object.assign({mode:KK_LINE_INITIAL_OUTBOX_VERSION_,context_hash:loaded.initial.contextHash,claimed:claimed},
      kkLineInitialOutboxDelivery_(payload.booking_id,payload.request_id,payload.kind,loaded.initial,loaded.contact,after));
  }finally{lock.releaseLock();}
}
function kkApiSettleLineBookingInitialDelivery_(payload) {
  kkLineInitialOutboxRequireDispatch_(payload);
  const lock=kkAcquireDocumentLock_('LINE initial notification settlement',12000);
  try{
    const state=String(payload.delivery_state||''),provider=payload.provider_message_id||'',request=payload.provider_request_id||'';
    if(!['SENT','UNCERTAIN'].includes(state) || (state==='SENT' && (!kkLineInitialOutboxReceipt_(provider) || (request&&!kkLineInitialOutboxReceipt_(request)))) ||
       (state==='UNCERTAIN' && (provider || request)))throw new Error('LINE_INITIAL_OUTBOX_SETTLEMENT_INVALID');
    const loaded=kkLineInitialOutboxLoad_(payload,true),record=loaded.record;
    if(record.cells[4]!==payload.claim_key || record.cells[11]!==payload.message_hash)throw new Error('LINE_INITIAL_OUTBOX_CLAIM_MISMATCH');
    let after=record;
    if(record.cells[3]==='SENT'){
      if(state!=='SENT' || record.cells[5]!==provider || record.cells[6]!==request)throw new Error('LINE_INITIAL_OUTBOX_ALREADY_SETTLED');
    }else{
      if(!['CLAIMED','UNCERTAIN'].includes(record.cells[3]))throw new Error('LINE_INITIAL_OUTBOX_ALREADY_SETTLED');
      const next=record.cells.slice();next[3]=state;next[5]=provider;next[6]=request;
      after=kkLineInitialOutboxWrite_(loaded.initial.ledger,record.row,next);
    }
    return Object.assign({mode:KK_LINE_INITIAL_OUTBOX_VERSION_,context_hash:loaded.initial.contextHash},
      kkLineInitialOutboxDelivery_(payload.booking_id,payload.request_id,payload.kind,loaded.initial,loaded.contact,after));
  }finally{lock.releaseLock();}
}

// LINE owner-decision outbox is bound to this SAME spreadsheet's DocumentLock.
// It is deliberately disabled until the owner provisions a private tab with the
// exact schema and separately approves BOTH producer and consumer rollouts.
// Never auto-create a tab, overwrite owner locks, or auto-retry uncertain sends.
const KK_LINE_OWNER_OUTBOX_VERSION_ = 'KK_LINE_OWNER_OUTBOX_V1';
const KK_LINE_OWNER_OUTBOX_SHEET_ = '19_Line_Decision_Outbox';
const KK_LINE_OWNER_OUTBOX_MESSAGE_TYPE_ = 'CUSTOMER_DECISION';
const KK_LINE_OWNER_OUTBOX_HEADERS_ =
  ['outbox_id','booking_id','decision','state','retry_key','provider_message_id','recipient','message_type','request_id','updated_at','created_at'];

function kkLineOwnerOutboxEnabled_() {
  return String(PropertiesService.getScriptProperties()
    .getProperty('KK_LINE_OWNER_OUTBOX_V1_ENABLED') || '') === 'true';
}
function kkLineOwnerOutboxRequireEnabled_() {
  if (!kkLineOwnerOutboxEnabled_()) throw new Error('LINE_OWNER_OUTBOX_DISABLED');
}
function kkLineOwnerOutboxDispatchReady_() {
  const props=PropertiesService.getScriptProperties();
  const secret=String(props.getProperty('KK_LINE_OWNER_OUTBOX_DISPATCH_SECRET')||'');
  const admin=String(props.getProperty('KK_ADMIN_API_KEY')||'');
  return /^[A-Za-z0-9_-]{32,128}$/.test(secret) && secret!==admin;
}
function kkLineOwnerOutboxRequireDispatch_(payload) {
  kkLineOwnerOutboxRequireEnabled_();
  if (!kkLineOwnerOutboxDispatchReady_()) throw new Error('LINE_OWNER_OUTBOX_DISPATCH_NOT_READY');
  const expected=String(PropertiesService.getScriptProperties()
    .getProperty('KK_LINE_OWNER_OUTBOX_DISPATCH_SECRET')||'');
  const supplied=String(payload&&payload.outbox_dispatch_key||'');
  let difference=expected.length^supplied.length;
  for(let i=0;i<expected.length;i++)difference|=expected.charCodeAt(i)^(supplied.charCodeAt(i)||0);
  if(difference!==0)throw new Error('LINE_OWNER_OUTBOX_DISPATCH_UNAUTHORIZED');
}
function kkLineOwnerOutboxId_(bookingId) {
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,
    'KK_LINE_OWNER_OUTBOX_V1:' + String(bookingId), Utilities.Charset.UTF_8);
  return 'LINE_OWNER_V1_' + digest.map(function(byte){
    return ('0' + ((byte + 256) % 256).toString(16)).slice(-2);
  }).join('').slice(0,48);
}
function kkLineOwnerOutboxSheet_() {
  const sh = kkSheet_(KK_LINE_OWNER_OUTBOX_SHEET_);
  const header = sh.getRange(1,1,1,11).getValues()[0].map(function(v){return String(v||'').trim();});
  if (JSON.stringify(header) !== JSON.stringify(KK_LINE_OWNER_OUTBOX_HEADERS_))
    throw new Error('LINE_OWNER_OUTBOX_SCHEMA_MISMATCH');
  return sh;
}
function kkLineOwnerOutboxFind_(sh, outboxId) {
  const last = sh.getLastRow();
  if (last < 2) return null;
  let found = null;
  // Admission is capped separately; existing receipts must stay recoverable
  // after legacy/imported rows exceed that cap. Bound each read allocation.
  for (let start=2;start<=last;start+=1000) {
    const matches=sh.getRange(start,1,Math.min(1000,last-start+1),1).getValues();
    for (let i=0;i<matches.length;i++) {
      if (String(matches[i][0]||'').trim() !== outboxId) continue;
      if (found) throw new Error('LINE_OWNER_OUTBOX_DUPLICATE_ID');
      found = {row:start+i,cells:sh.getRange(start+i,1,1,11).getValues()[0]};
    }
  }
  return found;
}
function kkLineOwnerOutboxAssert_(record,bookingId,decision,outboxId,recipient,requestId) {
  if (!record || String(record.cells[0]||'') !== outboxId ||
      String(record.cells[1]||'') !== bookingId ||
      String(record.cells[2]||'') !== decision ||
      String(record.cells[7]||'') !== KK_LINE_OWNER_OUTBOX_MESSAGE_TYPE_ ||
      (requestId && String(record.cells[8]||'') !== requestId) ||
      (recipient && String(record.cells[6]||'') !== recipient) ||
      !['INTENT','READY','CLAIMED','SENT','UNCERTAIN'].includes(String(record.cells[3]||'')))
    throw new Error('LINE_OWNER_OUTBOX_IDENTITY_OR_STATE_MISMATCH');
  return record;
}
function kkLineOwnerOutboxWrite_(sh,row,cells) {
  const values = cells.slice(0,11).map(function(v){return String(v==null?'':v);});
  values[9] = new Date().toISOString();
  sh.getRange(row,1,1,11).setValues([values]);
  SpreadsheetApp.flush();
  const after = sh.getRange(row,1,1,11).getValues()[0].map(function(v){return String(v==null?'':v);});
  if (JSON.stringify(after) !== JSON.stringify(values))
    throw new Error('LINE_OWNER_OUTBOX_EXACT_READBACK_FAILED');
  return {row: row,cells: after};
}
function kkLineOwnerOutboxIsUser_(contact) {
  return /^U[0-9a-f]{32}$/.test(contact);
}
function kkLineOwnerOutboxCanonical_(bookingId) {
  const row=kkFindBookingRow_('',bookingId), sh=kkSheet_(KK.bookings);
  const current=sh.getRange(row,1,1,20).getValues()[0];
  const requestId=String(kkBookingRequestIdFromNote_(current[19])||'');
  if (String(current[0]||'').trim()!==bookingId ||
      String(current[7]||'').toUpperCase().trim()!=='LINE' ||
      !/^line:[a-f0-9]{48}$/.test(requestId))
    throw new Error('LINE_OWNER_OUTBOX_CANONICAL_BOOKING_UNVERIFIED');
  const contact=String(current[5]||'').trim();
  if (!kkLineOwnerOutboxIsUser_(contact)) throw new Error('LINE_OWNER_OUTBOX_CUSTOMER_CONTACT_UNVERIFIED');
  // Revalidate the admission pin at decision/claim/settlement, even if the
  // initial card was delivered earlier. A spreadsheet edit cannot silently
  // substitute another template/quote. Unmarked historical rows retain the
  // prior exact identity rules; a marked row without its claim is uncertain.
  const raw=PropertiesService.getScriptProperties().getProperty(kkLineBookingRequestKey_(requestId));
  let claim=null;
  if(raw){
    try{claim=JSON.parse(raw);}catch(_){throw new Error('LINE_OWNER_OUTBOX_ADMISSION_CLAIM_INVALID');}
    if(!claim||typeof claim!=='object')throw new Error('LINE_OWNER_OUTBOX_ADMISSION_CLAIM_INVALID');
  }
  const marked=/\[KK_(?:TEMPLATE|QUOTE):/.test(String(current[19]||''));
  if((marked||claim&&claim.template_binding_version==='KK_TEMPLATE_BINDING_V1') &&
     (!claim||claim.template_binding_version!=='KK_TEMPLATE_BINDING_V1'||claim.status!=='OK'||
      claim.booking_id!==bookingId||claim.request_id!==requestId||
      String(claim.event_id||'').trim()!==String(current[3]||'').trim()||
      (claim.initial_customer_contact&&claim.initial_customer_contact!==contact)||
      !kkBookingBindingMatches_(current,claim)))
    throw new Error('LINE_OWNER_OUTBOX_CANONICAL_TEMPLATE_OR_QUOTE_MISMATCH');
  return {row: row,sh: sh,current: current,contact: contact,requestId: requestId};
}
function kkLineOwnerOutboxEnvelope_(bookingId,decision,canonical,record,replay) {
  const state = record ? String(record.cells[3]) : 'MISSING';
  const retry = record && record.cells[4];
  const providerId = record && record.cells[5];
  const settled = state === 'SENT' && typeof retry === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(retry) &&
    typeof providerId === 'string' && /^\S{1,200}$/.test(providerId) && kkLineOwnerOutboxIsUser_(canonical.contact);
  const target=decision==='approve'?'confirmed':'cancelled';
  return {
    row_number:canonical.row,booking_id:bookingId,decision:decision,
    booking_status:target,payment_status:String(canonical.current[13]||'').toLowerCase().trim(),
    customer_contact:canonical.contact,phone_asset_id:String(canonical.current[9]||'').trim(),
    lens_asset_id:String(canonical.current[10]||'').trim(),
    outbox_mode:KK_LINE_OWNER_OUTBOX_VERSION_,
    outbox_id:kkLineOwnerOutboxId_(bookingId),
    outbox_state:state === 'SENT' && !settled ? 'UNCERTAIN' : state,
    ...(settled ? {retry_key:retry,provider_message_id:providerId} : {}),
    // Existing server versions must NEVER push without an outbox claim.
    idempotent_replay:true,
    delivery_review_required: state !== 'READY' && !settled
  };
}
// Cancellation is a booking state transition, not a refund or receipt edit.
// All three governed writers use the same guard under the existing DocumentLock.
function kkAssertCancellationSafety_(current,next,deliveryOnly) {
  const norm=v=>String(v==null?'':v).trim().toLowerCase();
  const zero=v=>v==null||v===''||(typeof v==='number'&&v===0)||(typeof v==='string'&&/^0(?:\.0{1,2})?$/.test(v.trim()));
  if(norm(next[2])!=='cancelled')return;
  const prior=norm(current[2]);
  if(prior==='cancelled'&&!deliveryOnly){
    // Historical cancellation may have unresolved receipt evidence; allow
    // nonfinancial edits but never rewrite its original financial cells.
    if(norm(next[13])!==norm(current[13])||!(next[14]===current[14]||(zero(next[14])&&zero(current[14]))))
      throw new Error('CANCELLED_RECEIPT_CHANGE_REQUIRES_RECONCILIATION');
    next[13]=current[13];next[14]=current[14];
    return;
  }
  if(!deliveryOnly&&!['pending','confirmed','prepared'].includes(prior))
    throw new Error('CANCEL_AFTER_HANDOVER_REQUIRES_REVIEW');
  if(deliveryOnly&&prior!=='cancelled')throw new Error('CANCEL_DELIVERY_STATE_INVALID');
  // Do not equate a scheduled pickup time or allocated asset with handover.
  // Return/file evidence, a Drive link or damage fee are independent blockers.
  const hasPreCreatedEmptyDrive=row=>/\[KK_DRIVE_PRE:1\]/.test(String(row[19]||''))&&!/\[KK_DRIVE_UP:/.test(String(row[19]||''));
  const hasEvidence=row=>!!norm(row[12])||
    !['','pending','not_returned','none'].includes(norm(row[15]))||
    !['','pending','not_uploaded','not_sent','not_delivered','none'].includes(norm(row[16]))||
    (!!norm(row[17])&&!hasPreCreatedEmptyDrive(row))||!zero(row[18]);
  if(hasEvidence(current)||hasEvidence(next))
    throw new Error('CANCEL_HANDOVER_EVIDENCE_REQUIRES_REVIEW');
  if(norm(current[13])!=='unpaid'||!zero(current[14])||norm(next[13])!=='unpaid'||!zero(next[14]))
    throw new Error('CANCEL_RECEIPT_REQUIRES_RECONCILIATION');
  // Preserve even the distinction between blank and numeric zero.
  next[13]=current[13];next[14]=current[14];
}
function kkAssertCancellationReceiptReadback_(expected,persisted) {
  if(String(expected[2]||'').trim().toLowerCase()!=='cancelled')return;
  if(expected[13]!==persisted[13]||expected[14]!==persisted[14])
    throw new Error('CANCEL_RECEIPT_READBACK_FAILED');
}

function kkApiDecideLineBookingPendingDurable_(payload) {
  // A generic Admin API key is insufficient to approve a governed LINE booking.
  // Only the signed owner webhook's designated private dispatcher can decide.
  kkLineOwnerOutboxRequireDispatch_(payload);
  const lock=kkAcquireDocumentLock_('LINE owner booking decision and outbox',12000);
  try {
    const bookingId=String(payload.booking_id||'').trim();
    const decision=String(payload.decision||'').toLowerCase().trim();
    if (!bookingId || !['approve','reject'].includes(decision))
      throw new Error('LINE_OWNER_OUTBOX_DECISION_INVALID');
    // Fail before mutating Booking if the private outbox schema is absent/drifted.
    if(typeof kkLineNativeConsentEnabled_==='function' && kkLineNativeConsentEnabled_())
      kkLineNativeConsentRequirePrivateCore_();
    const ledger=kkLineOwnerOutboxSheet_();
    const canonical=kkLineOwnerOutboxCanonical_(bookingId);
    // The staging button signs both identifiers. Compare them under the same
    // lock as the ledger and Booking, before any state transition.
    if ((payload.line_test_sheet_id || payload.request_id !== undefined) &&
        payload.request_id !== canonical.requestId) throw new Error('LINE_OWNER_REQUEST_MISMATCH');
    const status=String(canonical.current[2]||'').toLowerCase().trim();
    const target=decision==='approve'?'confirmed':'cancelled';
    const outboxId=kkLineOwnerOutboxId_(bookingId);
    let record=kkLineOwnerOutboxFind_(ledger,outboxId);
    if (record) kkLineOwnerOutboxAssert_(record,bookingId,decision,outboxId,canonical.contact,canonical.requestId);
    if (status===target) {
      // Crash after Booking commit but before READY write: recover the durable
      // intent. Old bookings without an intent are NOT retroactively sent.
      if (record && record.cells[3]==='INTENT') {
        if(decision==='reject')kkAssertCancellationSafety_(canonical.current,canonical.current.slice(),true);
        const next=record.cells.slice();next[3]='READY';
        record=kkLineOwnerOutboxWrite_(ledger,record.row,next);
      }
      return kkLineOwnerOutboxEnvelope_(bookingId,decision,canonical,record,true);
    }
    if (status!=='pending') throw new Error('LINE_OWNER_OUTBOX_BOOKING_ALREADY_DECIDED');
    if(!kkLineNativeConsentApprovalReady_(canonical.current[19],decision)){
      // No canonical mutation, no owner outbox INTENT and no provider send.
      return {booking_id:bookingId,decision:decision,booking_status:'pending',
        terms_confirmation_required:true,idempotent_replay:true,
        outbox_mode:KK_LINE_OWNER_OUTBOX_VERSION_,outbox_id:'',outbox_state:'CONSENT_REQUIRED'};
    }
    const next=canonical.current.slice();next[2]=target;
    kkAssertCancellationSafety_(canonical.current,next,false);
    if (record && record.cells[3]!=='INTENT')
      throw new Error('LINE_OWNER_OUTBOX_PENDING_STATE_CONFLICT');
    if (!record) {
      if (ledger.getLastRow()>=20000) throw new Error('LINE_OWNER_OUTBOX_CAPACITY_REVIEW_REQUIRED');
      const now=new Date().toISOString();
      record=kkLineOwnerOutboxWrite_(ledger,ledger.getLastRow()+1,
        [outboxId,bookingId,decision,'INTENT','','',canonical.contact,KK_LINE_OWNER_OUTBOX_MESSAGE_TYPE_,canonical.requestId,now,now]);
    }
    kkLineOwnerOutboxAssert_(record,bookingId,decision,outboxId,canonical.contact,canonical.requestId);
    // The INTENT was durably written and read back BEFORE the booking changes.
    canonical.sh.getRange(canonical.row,1,1,20).setValues([next]);
    SpreadsheetApp.flush();
    const persisted=kkLineOwnerOutboxCanonical_(bookingId);
    if (String(persisted.current[2]||'').toLowerCase().trim()!==target ||
        persisted.contact!==canonical.contact ||
        kkBookingRequestIdFromNote_(persisted.current[19])!==
        kkBookingRequestIdFromNote_(canonical.current[19]))
      throw new Error('LINE_OWNER_OUTBOX_DECISION_READBACK_FAILED');
    kkAssertCancellationReceiptReadback_(next,persisted.current);
    const ready=record.cells.slice();ready[3]='READY';
    record=kkLineOwnerOutboxWrite_(ledger,record.row,ready);
    if (decision === 'approve' && typeof kkTryAutoCreateBookingDriveFolder_ === 'function') {
      kkTryAutoCreateBookingDriveFolder_(canonical.sh, canonical.row, persisted.current);
    }
    return kkLineOwnerOutboxEnvelope_(bookingId,decision,persisted,record,false);
  } finally {lock.releaseLock();}
}
function kkApiLineOwnerOutboxReadiness_(payload) {
  // Verify the *same* private dispatcher credential that claim/settle use.
  // Without this preflight, a mismatched deploy could commit a Booking decision
  // and only then discover that it cannot authorize the customer notification.
  kkLineOwnerOutboxRequireDispatch_(payload);
  // Pure read-only schema preflight: this must succeed before changing Booking.
  kkLineOwnerOutboxSheet_();
  if(!kkLineOwnerOutboxDispatchReady_())throw new Error('LINE_OWNER_OUTBOX_DISPATCH_NOT_READY');
  return {outbox_mode:KK_LINE_OWNER_OUTBOX_VERSION_,ready:true,columns:11};
}
function kkApiClaimLineBookingDecisionDelivery_(payload) {
  kkLineOwnerOutboxRequireDispatch_(payload);
  const lock=kkAcquireDocumentLock_('LINE owner notification claim',12000);
  try {
    const bookingId=String(payload.booking_id||'').trim();
    const decision=String(payload.decision||'').trim();
    const retryKey=String(payload.retry_key||'').trim();
    const outboxId=String(payload.outbox_id||'').trim();
    if (!bookingId || !['approve','reject'].includes(decision) ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(retryKey) ||
        outboxId!==kkLineOwnerOutboxId_(bookingId))
      throw new Error('LINE_OWNER_OUTBOX_CLAIM_INVALID');
    const ledger=kkLineOwnerOutboxSheet_();
    const record=kkLineOwnerOutboxAssert_(kkLineOwnerOutboxFind_(ledger,outboxId),bookingId,decision,outboxId);
    const canonical=kkLineOwnerOutboxCanonical_(bookingId);
    kkLineOwnerOutboxAssert_(record,bookingId,decision,outboxId,canonical.contact,canonical.requestId);
    const target=decision==='approve'?'confirmed':'cancelled';
    if (String(canonical.current[2]||'').toLowerCase().trim()!==target)
      throw new Error('LINE_OWNER_OUTBOX_BOOKING_NOT_COMMITTED');
    if (record.cells[3]!=='READY')
      return {booking_id:bookingId,decision:decision,outbox_id:outboxId,
        outbox_mode:KK_LINE_OWNER_OUTBOX_VERSION_,outbox_state:String(record.cells[3]),claimed:false};
    if (!kkLineOwnerOutboxIsUser_(canonical.contact))
      throw new Error('LINE_OWNER_OUTBOX_RECIPIENT_UNVERIFIED');
    if(decision==='reject')kkAssertCancellationSafety_(canonical.current,canonical.current.slice(),true);
    const next=record.cells.slice();next[3]='CLAIMED';next[4]=retryKey;
    const claimed=kkLineOwnerOutboxWrite_(ledger,record.row,next);
    return {booking_id:bookingId,decision:decision,outbox_id:outboxId,
      outbox_mode:KK_LINE_OWNER_OUTBOX_VERSION_,outbox_state:String(claimed.cells[3]),
      claimed:true,retry_key:retryKey,customer_contact:canonical.contact};
  } finally {lock.releaseLock();}
}
function kkApiSettleLineBookingDecisionDelivery_(payload) {
  kkLineOwnerOutboxRequireDispatch_(payload);
  const lock=kkAcquireDocumentLock_('LINE owner notification settlement',12000);
  try {
    const bookingId=String(payload.booking_id||'').trim();
    const decision=String(payload.decision||'').trim();
    const retryKey=String(payload.retry_key||'').trim();
    const outboxId=String(payload.outbox_id||'').trim();
    const state=String(payload.delivery_state||'').trim();
    const providerId=String(payload.provider_message_id||'').trim();
    if (!bookingId || !['approve','reject'].includes(decision) ||
        outboxId!==kkLineOwnerOutboxId_(bookingId) ||
        !['SENT','UNCERTAIN'].includes(state) ||
        (state==='SENT' && (!providerId || providerId.length>200)) ||
        (state==='UNCERTAIN' && providerId))
      throw new Error('LINE_OWNER_OUTBOX_SETTLEMENT_INVALID');
    const ledger=kkLineOwnerOutboxSheet_();
    const record=kkLineOwnerOutboxAssert_(kkLineOwnerOutboxFind_(ledger,outboxId),bookingId,decision,outboxId);
    if (!retryKey || String(record.cells[4])!==retryKey)
      throw new Error('LINE_OWNER_OUTBOX_RETRY_KEY_MISMATCH');
    if (record.cells[3]==='SENT' && state==='SENT' && String(record.cells[5])===providerId)
      return {booking_id:bookingId,decision:decision,outbox_id:outboxId,
        outbox_mode:KK_LINE_OWNER_OUTBOX_VERSION_,outbox_state:'SENT',provider_message_id:providerId};
    if (record.cells[3]!=='CLAIMED') throw new Error('LINE_OWNER_OUTBOX_ALREADY_SETTLED');
    // A second canonical booking readback before acknowledging provider receipt.
    const canonical=kkLineOwnerOutboxCanonical_(bookingId);
    kkLineOwnerOutboxAssert_(record,bookingId,decision,outboxId,canonical.contact,canonical.requestId);
    if (String(canonical.current[2]||'').toLowerCase().trim()!==
        (decision==='approve'?'confirmed':'cancelled'))
      throw new Error('LINE_OWNER_OUTBOX_STATUS_DRIFT');
    const next=record.cells.slice();next[3]=state;next[5]=providerId;
    const done=kkLineOwnerOutboxWrite_(ledger,record.row,next);
    return {booking_id:bookingId,decision:decision,outbox_id:outboxId,
      outbox_mode:KK_LINE_OWNER_OUTBOX_VERSION_,outbox_state:String(done.cells[3]),
      provider_message_id:String(done.cells[5]||'')};
  } finally {lock.releaseLock();}
}

// LINE-native affirmative Terms receipt: attached to the existing canonical
// Booking row under the same document lock. No second store, no LINE Login.
// Disabled until the owner provisions and verifies the distinct dispatcher key.
function kkLineNativeConsentRequirePrivateCore_(){
  // DriveApp distinguishes a public file from owner-private/member-only file.
  // Protecting or hiding tabs does not protect LINE IDs in a publicly shared
  // workbook. Fail closed if access cannot be verified.
  const ss=kkCanonicalWorkbook_();
  if(!ss || typeof ss.getId!=='function')throw new Error('LINE_NATIVE_CONSENT_CORE_UNVERIFIED');
  const file=DriveApp.getFileById(ss.getId());
  const access=file.getSharingAccess();
  if(access!==DriveApp.Access.PRIVATE)
    throw new Error('LINE_NATIVE_CONSENT_PUBLIC_CORE_DENIED');
}
function kkLineNativeConsentEnabled_(){
  return String(PropertiesService.getScriptProperties().getProperty('KK_LINE_NATIVE_CONSENT_V1_ENABLED')||'')==='true';
}
function kkLineNativeConsentMarker_(){return 'TERMS_ACK_BACKEND:KK-TERMS-2026-11-06';}
function kkLineNativeConsentReceiptTime_(note){
  const segments=String(note||'').split(' | ');
  const reserved=segments.filter(v=>/^(?:TERMS_ACK_BACKEND|TERMS_AT):/.test(v));
  if(reserved.length!==2 || reserved[0]!==kkLineNativeConsentMarker_() ||
      segments[segments.indexOf(reserved[0])+1]!==reserved[1])return '';
  const match=/^TERMS_AT:(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)$/.exec(reserved[1]);
  if(!match)return '';
  const time=Date.parse(match[1]);
  return Number.isFinite(time)&&new Date(time).toISOString()===match[1]?match[1]:'';
}
function kkLineNativeConsentApprovalReady_(note,decision){
  return !kkLineNativeConsentEnabled_() || decision!=='approve' || Boolean(kkLineNativeConsentReceiptTime_(note));
}
function kkLineNativeConsentRequireDispatch_(payload){
  if(!kkLineNativeConsentEnabled_())throw new Error('LINE_NATIVE_CONSENT_DISABLED');
  const props=PropertiesService.getScriptProperties();
  const secret=String(props.getProperty('KK_LINE_NATIVE_CONSENT_DISPATCH_SECRET')||'');
  if(!/^[A-Za-z0-9_-]{32,128}$/.test(secret) ||
      ['KK_ADMIN_API_KEY','KK_LINE_INITIAL_OUTBOX_DISPATCH_SECRET',
       'KK_LINE_OWNER_OUTBOX_DISPATCH_SECRET'].some(function(key){
        return secret===String(props.getProperty(key)||'');
      }))throw new Error('LINE_NATIVE_CONSENT_DISPATCH_NOT_READY');
  const supplied=String(payload&&payload.native_consent_dispatch_key||'');
  let difference=secret.length^supplied.length;
  for(let i=0;i<secret.length;i++)difference|=secret.charCodeAt(i)^(supplied.charCodeAt(i)||0);
  if(difference!==0)throw new Error('LINE_NATIVE_CONSENT_DISPATCH_DENIED');
}
function kkRequireExactStockFormulaReady_(){
  if(PropertiesService.getScriptProperties().getProperty('KK_LENS_COMPAT_PATCH_VERSION')!==KK_LENS_COMPAT_PATCH_VERSION)
    throw new Error('LINE_STOCK_FORMULA_MIGRATION_NOT_READY');
}

function kkApiLineNativeConsentReadiness_(payload){
  // A Vercel-side flag is not proof the deployed canonical writer enforces the
  // same Terms gate. Signed test admission must read this exact version first.
  kkLineNativeConsentRequireDispatch_(payload);
  if(!kkLineInitialOutboxEnabled_() || !kkLineOwnerOutboxEnabled_())
    throw new Error('LINE_NATIVE_CONSENT_OUTBOX_NOT_READY');
  // Successful capability metadata must also attest that the source sheet
  // cannot be read anonymously. Otherwise a feature flag is not safe to run.
  kkLineNativeConsentRequirePrivateCore_();
  kkRequireExactStockFormulaReady_();
  return {native_consent_ready:true,native_consent_version:'KK_LINE_NATIVE_CONSENT_V1',
    terms_version:'KK-TERMS-2026-11-06'};
}
function kkVerifyLineReadinessReadOnly() {
  const startedAt = Date.now();
  const props = PropertiesService.getScriptProperties();
  const report = {
    native_consent: null,
    initial_outbox: null,
    owner_outbox: null,
    all_ready: false,
    elapsed_ms: 0
  };
  try {
    report.native_consent = kkApiLineNativeConsentReadiness_({
      native_consent_dispatch_key: String(props.getProperty('KK_LINE_NATIVE_CONSENT_DISPATCH_SECRET') || '')
    });
  } catch (e) {
    report.native_consent = { ok: false, error: String(e && e.message || e) };
  }
  try {
    report.initial_outbox = kkApiLineInitialOutboxReadiness_({
      initial_dispatch_key: String(props.getProperty('KK_LINE_INITIAL_OUTBOX_DISPATCH_SECRET') || '')
    });
  } catch (e) {
    report.initial_outbox = { ok: false, error: String(e && e.message || e) };
  }
  try {
    report.owner_outbox = kkApiLineOwnerOutboxReadiness_({
      outbox_dispatch_key: String(props.getProperty('KK_LINE_OWNER_OUTBOX_DISPATCH_SECRET') || '')
    });
  } catch (e) {
    report.owner_outbox = { ok: false, error: String(e && e.message || e) };
  }
  report.all_ready = !!(
    report.native_consent && report.native_consent.native_consent_ready === true &&
    report.initial_outbox && report.initial_outbox.ready === true &&
    report.owner_outbox && report.owner_outbox.ready === true
  );
  report.elapsed_ms = Date.now() - startedAt;
  Logger.log('KK_LINE_READINESS_CHECK ' + JSON.stringify(report));
  return report;
}
function kkBenchmarkLineBookingLookupReadOnly() {
  const t0 = Date.now();
  const mark = {};
  kkLineNativeConsentRequirePrivateCore_();
  mark.private_core_ms = Date.now() - t0;
  const t1 = Date.now();
  const sh = kkSheet_(KK.webReady);
  const wrLast = sh.getLastRow();
  const showCell = wrLast >= 5 ? sh.getRange(5, 10, wrLast - 4, 1).createTextFinder('show').matchEntireCell(true).matchFormulaText(false).findNext() : null;
  const sampleRow = showCell ? sh.getRange(showCell.getRow(), 1, 1, 10).getValues()[0] : null;
  const eventId = sampleRow && sampleRow[0] ? String(sampleRow[0]).trim() : '';
  mark.sample_event_id = eventId;
  mark.find_sample_ms = Date.now() - t1;
  if (eventId) {
    const t2 = Date.now();
    const ev = kkGetEventById_(eventId);
    mark.get_event_ms = Date.now() - t2;
    const t3 = Date.now();
    const pkgs = kkApiWebPackageRows_(eventId);
    mark.get_event_packages_ms = Date.now() - t3;
    mark.event_package_count = pkgs.length;
    const bookable = pkgs.find(kkIsWebPackageBookable_);
    if (bookable) {
      const tpl = kkNormalizeTemplateIdForEvent_(eventId, bookable.package_id);
      const t4 = Date.now();
      kkGetPackageByTemplateId_(tpl);
      mark.get_package_ms = Date.now() - t4;
      const t5 = Date.now();
      kkAssertWebPackageBookable_(eventId, tpl);
      mark.assert_bookable_ms = Date.now() - t5;
    }
    const t6 = Date.now();
    kkFirstEmptyRow_(KK.bookings, 4, 5, 2, 19);
    mark.first_empty_row_ms = Date.now() - t6;
    const t7 = Date.now();
    kkGenerateUniqueBookingId_(ev.event_date);
    mark.generate_id_ms = Date.now() - t7;
  }
  mark.total_ms = Date.now() - t0;
  Logger.log('KK_BOOKING_LOOKUP_BENCH ' + JSON.stringify(mark));
  return mark;
}
function kkAuditPosterDriveAclReadOnly() {
  const startedAt = Date.now();
  const rootIds = [
    '1avy3Up3NJskqB7kCzQoQPWKK3-j1qJqS',
    '1haTk15ElLwZM8NFcLvK36tbyLZo5wnzw',
    '1uIfM-KV6FrJRQIP0ZNso7-ibZiSo1nwQ',
    '1m6sOf1vl6l_tHscb-tNkTUjlEy82ELHl'
  ];
  const visitedFolders = {};
  const visitedFiles = {};
  const summary = {
    folders_scanned: 0,
    folder_public_writers: 0,
    folder_public_readers: 0,
    files_scanned: 0,
    file_public_writers: 0,
    file_public_readers: 0,
    file_private: 0,
    file_other: 0,
    writer_folder_ids: [],
    writer_file_ids: [],
    elapsed_ms: 0
  };
  function inspectSharing(item) {
    const access = String(item.getSharingAccess());
    const perm = String(item.getSharingPermission());
    const isPublic = access === String(DriveApp.Access.ANYONE) || access === String(DriveApp.Access.ANYONE_WITH_LINK);
    if (!isPublic) return 'private';
    if (perm === String(DriveApp.Permission.EDIT)) return 'writer';
    if (perm === String(DriveApp.Permission.VIEW) || perm === String(DriveApp.Permission.COMMENT)) return 'reader';
    return 'other';
  }
  function walk(folder, depth) {
    if (!folder || depth > 8) return;
    const fid = String(folder.getId());
    if (visitedFolders[fid]) return;
    visitedFolders[fid] = true;
    summary.folders_scanned++;
    const fRole = inspectSharing(folder);
    if (fRole === 'writer') {
      summary.folder_public_writers++;
      summary.writer_folder_ids.push(fid);
    } else if (fRole === 'reader') {
      summary.folder_public_readers++;
    }
    const files = folder.getFiles();
    while (files.hasNext()) {
      const f = files.next();
      const id = String(f.getId());
      if (visitedFiles[id]) continue;
      visitedFiles[id] = true;
      summary.files_scanned++;
      const role = inspectSharing(f);
      if (role === 'writer') {
        summary.file_public_writers++;
        if (summary.writer_file_ids.length < 30) summary.writer_file_ids.push(id);
      } else if (role === 'reader') summary.file_public_readers++;
      else if (role === 'private') summary.file_private++;
      else summary.file_other++;
    }
    const subs = folder.getFolders();
    while (subs.hasNext()) walk(subs.next(), depth + 1);
  }
  rootIds.forEach(function (id) {
    try { walk(DriveApp.getFolderById(id), 0); } catch (_) {}
  });
  summary.elapsed_ms = Date.now() - startedAt;
  Logger.log('KK_POSTER_ACL_AUDIT ' + JSON.stringify(summary));
  return summary;
}
function kkApiAcceptLineBookingTerms_(payload){
  kkLineNativeConsentRequireDispatch_(payload);
  const bookingId=String(payload.booking_id||'').trim();
  const requestId=String(payload.request_id||'').trim();
  const userId=String(payload.source_user_id||'').trim();
  const version=String(payload.terms_version||'').trim();
  if(!/^[A-Za-z0-9_-]{1,90}$/.test(bookingId) ||
      !/^line:[a-f0-9]{48}$/.test(requestId) ||
      !/^U[0-9a-f]{32}$/.test(userId) ||
      version!=='KK-TERMS-2026-11-06')
    throw new Error('LINE_NATIVE_CONSENT_INVALID_IDENTITIES');
  kkLineNativeConsentRequirePrivateCore_();
  const lock=kkAcquireDocumentLock_('LINE native consent receipt',12000);
  try{
    const row=kkFindBookingRow_('',bookingId);
    const sh=kkSheet_(KK.bookings);
    const current=sh.getRange(row,1,1,20).getValues()[0];
    const note=String(current[19]||'');
    const status=String(current[2]||'').toLowerCase().trim();
    if(String(current[0]||'').trim()!==bookingId ||
        !['pending','confirmed','prepared','picked_up','returned','uploaded','completed','no_show','cancelled'].includes(status) ||
        String(current[7]||'').toUpperCase().trim()!=='LINE' ||
        String(current[5]||'').trim()!==userId ||
        kkBookingRequestIdFromNote_(note)!==requestId)
      throw new Error('LINE_NATIVE_CONSENT_BOOKING_IDENTITY_OR_STATUS_MISMATCH');
    const existingTime=kkLineNativeConsentReceiptTime_(note);
    if(status==='cancelled'&&!existingTime)
      return {booking_id:bookingId,request_id:requestId,booking_status:status,
        terms_version:version,terms_confirmed:false,idempotent_replay:true};
    if(status!=='pending'&&!existingTime)
      throw new Error('LINE_NATIVE_CONSENT_BOOKING_IDENTITY_OR_STATUS_MISMATCH');
    const replay=Boolean(existingTime);
    const expectedTime=existingTime||new Date().toISOString();
    if(!replay){
      // Only the verified affirmative postback can replace incomplete evidence.
      const clean=note.split(' | ').filter(v=>!/^(?:TERMS_ACK_BACKEND|TERMS_AT):/.test(v)).join(' | ');
      if(clean.length>1200)throw new Error('LINE_NATIVE_CONSENT_NOTE_CAPACITY');
      sh.getRange(row,20).setValue(clean+' | '+kkLineNativeConsentMarker_()+' | TERMS_AT:'+expectedTime);
      SpreadsheetApp.flush();
    }
    const after=sh.getRange(row,1,1,20).getValues()[0];
    if(String(after[0]||'').trim()!==bookingId ||
        String(after[2]||'').toLowerCase().trim()!==status ||
        String(after[5]||'').trim()!==userId ||
        kkBookingRequestIdFromNote_(after[19])!==requestId ||
        String(after[7]||'').toUpperCase().trim()!=='LINE' ||
        kkLineNativeConsentReceiptTime_(after[19])!==expectedTime)
      throw new Error('LINE_NATIVE_CONSENT_EXACT_READBACK_FAILED');
    return {booking_id:bookingId,request_id:requestId,booking_status:status,
      terms_version:version,terms_confirmed:true,idempotent_replay:replay};
  }finally{lock.releaseLock();}
}

function kkApiDecideLineBookingPending_(payload) {
  // GAS may be called directly through the admin action, bypassing Vercel's
  // native preflight. Native decisions must never fall through to the legacy
  // non-durable writer or mutate a broadly shared Core workbook.
  if(typeof kkLineNativeConsentEnabled_==='function' && kkLineNativeConsentEnabled_()){
    if(!kkLineInitialOutboxEnabled_() || !kkLineOwnerOutboxEnabled_())
      throw new Error('LINE_NATIVE_CONSENT_OUTBOX_NOT_READY');
    kkLineNativeConsentRequirePrivateCore_();
  }
  if (kkLineOwnerOutboxEnabled_()) return kkApiDecideLineBookingPendingDurable_(payload);
  const lock = kkAcquireDocumentLock_('LINE owner booking decision', 12000);
  try {
    const bookingId = String(payload.booking_id || '').trim();
    const decision = String(payload.decision || '').toLowerCase().trim();
    if (!bookingId) throw new Error('booking_id is required');
    if (!['approve', 'reject'].includes(decision)) throw new Error('decision must be approve or reject');

    const row = kkFindBookingRow_('', bookingId);
    const sh = kkSheet_(KK.bookings);
    const current = sh.getRange(row, 1, 1, 20).getValues()[0];
    if (String(current[0] || '').trim() !== bookingId) throw new Error('Booking identity mismatch: ' + bookingId);
    if (String(current[7] || '').toUpperCase().trim() !== 'LINE') throw new Error('Owner decision is limited to LINE bookings');

    const requestId = kkBookingRequestIdFromNote_(current[19]);
    if (!/^line:[a-f0-9]{48}$/.test(String(requestId || ''))) {
      throw new Error('Booking is not a governed LINE pending intake: ' + bookingId);
    }

    const customerContact = String(current[5] || '').trim();
    if (!customerContact) throw new Error('LINE customer contact missing: ' + bookingId);

    const currentStatus = String(current[2] || '').toLowerCase().trim();
    const targetStatus = decision === 'approve' ? 'confirmed' : 'cancelled';
    if (currentStatus === targetStatus) {
      return {
        row_number: row,
        booking_id: bookingId,
        booking_status: currentStatus,
        payment_status: String(current[13] || '').toLowerCase().trim(),
        customer_contact: customerContact,
        phone_asset_id: String(current[9] || '').trim(),
        lens_asset_id: String(current[10] || '').trim(),
        decision: decision,
        idempotent_replay: true
      };
    }
    if (currentStatus !== 'pending') {
      throw new Error('LINE pending booking already decided: ' + bookingId + ' / status=' + currentStatus);
    }
    if(!kkLineNativeConsentApprovalReady_(current[19],decision)){
      return {booking_id:bookingId,decision:decision,booking_status:'pending',
        terms_confirmation_required:true,idempotent_replay:true};
    }

    const next = current.slice();
    next[2] = targetStatus;
    kkAssertCancellationSafety_(current,next,false);
    sh.getRange(row, 1, 1, 20).setValues([next]);
    SpreadsheetApp.flush();

    const persisted = sh.getRange(row, 1, 1, 20).getValues()[0];
    if (String(persisted[0] || '').trim() !== bookingId) throw new Error('Booking identity readback failed: ' + bookingId);
    if (String(persisted[2] || '').toLowerCase().trim() !== targetStatus) throw new Error('Owner decision readback failed: ' + bookingId);
    if (kkBookingRequestIdFromNote_(persisted[19]) !== requestId) throw new Error('LINE request identity readback failed: ' + bookingId);
    if (String(persisted[5] || '').trim() !== customerContact) throw new Error('LINE customer contact readback failed: ' + bookingId);
    kkAssertCancellationReceiptReadback_(next,persisted);

    return {
      row_number: row,
      booking_id: bookingId,
      booking_status: targetStatus,
      payment_status: String(persisted[13] || '').toLowerCase().trim(),
      customer_contact: customerContact,
      phone_asset_id: String(persisted[9] || '').trim(),
      lens_asset_id: String(persisted[10] || '').trim(),
      decision: decision,
      idempotent_replay: false
    };
  } finally {
    lock.releaseLock();
  }
}


function kkApiCreateBooking_(payload) {
  const lock = kkAcquireDocumentLock_('write operation', 12000);
  try {
    const requestId = kkBookingRequestId_(payload);
    const prior = requestId ? kkFindBookingByRequestId_(requestId) : null;
    if (prior) {
      kkAssertManualBookingReplayIdentity_(prior.row, payload);
      return kkBookingCreateResult_(prior.row_number, prior.row, true);
    }

    const eventId = String(payload.event_id || '').trim();
    let templateId = String(payload.template_id || '').trim();
    const customerName = String(payload.customer_name || '').trim();
    const customerContact = payload.customer_contact || '';
    const customerPhone = payload.customer_phone || '';
    const contactChannel = payload.contact_channel || 'LINE';
    const bookingStatus = String(payload.booking_status || 'confirmed').toLowerCase().trim();
    let phoneAssetId = String(payload.phone_asset_id || '').trim();
    let lensAssetId = String(payload.lens_asset_id || '').trim();
    const pickupTime = String(payload.pickup_time || '').trim();
    const paymentStatus = String(payload.payment_status || 'unpaid').toLowerCase().trim();
    const amountReceived = kkApiNumber_(payload.amount_received, 'amount_received', true) || 0;
    let bookingNote = kkBookingNoteWithRequest_(payload.booking_note || '', requestId);

    // Booking must never repair stock or formulas under a nested lock. A
    // missing migration marker is an explicit owner readiness gate.
    if (PropertiesService.getScriptProperties().getProperty('KK_LENS_COMPAT_PATCH_VERSION') !== KK_LENS_COMPAT_PATCH_VERSION)
      throw new Error('LENS_COMPAT_OWNER_REVIEW_REQUIRED');
    if (!eventId || !templateId || !customerName) throw new Error('Please fill event_id, template_id and customer_name');
    if (!['pending', 'confirmed', 'prepared', 'picked_up', 'returned', 'uploaded', 'completed', 'no_show', 'cancelled'].includes(bookingStatus)) throw new Error('Invalid booking_status');
    if (!['unpaid', 'partial', 'paid', 'refunded'].includes(paymentStatus)) throw new Error('Invalid payment_status');
    if(bookingStatus==='cancelled')throw new Error('CANCEL_REQUIRES_EXISTING_BOOKING');

    templateId = kkNormalizeTemplateIdForEvent_(eventId, templateId);
    const event = kkGetEventById_(eventId);
    if (kkIsPastEventDate_(event.event_date)) throw new Error('Cannot create booking for a past event date: ' + kkApiDate_(event.event_date));
    const pkg = kkGetPackageByTemplateId_(templateId);
    bookingNote=kkBookingNoteWithTemplate_(bookingNote,templateId,0);
    if (String(event.status).toLowerCase() !== 'open') throw new Error('Event is not open: ' + eventId);
    if (!event.active) throw new Error('Event is not active_on_web: ' + eventId);
    if (!pkg.active) throw new Error('Package is inactive: ' + templateId);
    kkAssertWebPackageBookable_(eventId, templateId);

    const pkgType = String(pkg.package_type || '').toLowerCase().trim();
    const needsPhone = pkgType === 'phone_only' || pkgType === 'phone_lens_bundle';
    const needsLens = pkgType === 'lens_only' || pkgType === 'phone_lens_bundle';
    const validGroup = value => !!String(value || '').trim() && String(value).trim().toUpperCase() !== 'NONE';
    if ((!needsPhone && !needsLens) || (needsPhone && !validGroup(pkg.model_group)) ||
        (needsLens && !validGroup(pkg.lens_group)) || (!needsPhone && phoneAssetId) || (!needsLens && lensAssetId))
      throw new Error('BOOKING_ASSET_SHAPE_INVALID');
    if (phoneAssetId) kkValidateManualAsset_(phoneAssetId, 'phone', pkg.model_group, event.event_date);
    if (lensAssetId) kkValidateManualAsset_(lensAssetId, 'lens', pkg.lens_group, event.event_date);
    if ((pkgType === 'phone_only' || pkgType === 'phone_lens_bundle') && !phoneAssetId) phoneAssetId = kkFindAvailableAsset_('phone', pkg.model_group, event.event_date);
    if ((pkgType === 'lens_only' || pkgType === 'phone_lens_bundle') && !lensAssetId) lensAssetId = kkFindAvailableAsset_('lens', pkg.lens_group, event.event_date);
    if ((needsPhone && !phoneAssetId) || (needsLens && !lensAssetId) || (phoneAssetId && phoneAssetId === lensAssetId))
      throw new Error('BOOKING_ASSET_SHAPE_INVALID');

    const row = kkFirstEmptyRow_(KK.bookings, 4, 5, 2, 19);
    const bookingId = kkGenerateUniqueBookingId_(event.event_date);
    const bookingSheet = kkSheet_(KK.bookings);
    bookingSheet.getRange(row, 1, 1, 20).setValues([[
      bookingId, new Date(), bookingStatus, eventId, customerName, customerContact, customerPhone, contactChannel,
      pkgType, phoneAssetId, lensAssetId, pickupTime, '', paymentStatus, amountReceived, '', '', '', 0, bookingNote
    ]]);
    SpreadsheetApp.flush();
    const persisted = bookingSheet.getRange(row, 1, 1, 20).getValues()[0];
    if (String(persisted[0] || '').trim() !== bookingId) throw new Error('Booking canonical booking_id readback failed');
    if (typeof kkTryAutoCreateBookingDriveFolder_ === 'function') {
      const updatedWithDrive = kkTryAutoCreateBookingDriveFolder_(bookingSheet, row, persisted, event);
      if (updatedWithDrive) return kkBookingCreateResult_(row, updatedWithDrive, false);
    }
    return kkBookingCreateResult_(row, persisted, false);
  } finally {
    lock.releaseLock();
  }
}

function kkAssertNativeLineBookingEdit_(current, next) {
  if(!kkLineNativeConsentEnabled_() || !/\[KK_REQ:line:[a-f0-9]{48}\]/.test(String(current[19]||'')))return false;
  // Consent and delivery receipts bind the original private LINE recipient.
  if(String(next[5]||'').trim()!==String(current[5]||'').trim() ||
      String(next[7]||'').trim().toUpperCase()!==String(current[7]||'').trim().toUpperCase())
    throw new Error('LINE_BOOKING_CONTACT_PINNED');
  const status=String(current[2]||'').toLowerCase().trim();
  const nextStatus=String(next[2]||'').toLowerCase().trim();
  if(['pending','cancelled'].includes(status) && status!==nextStatus &&
      !(status==='pending'&&nextStatus==='cancelled'))
    throw new Error('LINE_OWNER_DECISION_REQUIRED');
  return true;
}

function kkApiUpdateBooking_(payload) {
  const lock = kkAcquireDocumentLock_('write operation', 12000);
  try {
    const row = kkFindBookingRow_(payload.row_number, payload.booking_id);
    const sh = kkSheet_(KK.bookings);
    const current = sh.getRange(row, 1, 1, 20).getValues()[0];
    if (!current[0] && !current[3]) throw new Error('Booking row is empty: ' + row);
    
    const nextStatus = String(payload.booking_status || current[2] || '').toLowerCase().trim();
    const paymentStatus = String(payload.payment_status || current[13] || '').toLowerCase().trim();
    const amountReceived = payload.amount_received === undefined || payload.amount_received === '' ? current[14] : kkApiNumber_(payload.amount_received, 'amount_received', true);

    if (!['pending', 'confirmed', 'prepared', 'picked_up', 'returned', 'uploaded', 'completed', 'no_show', 'cancelled'].includes(nextStatus)) throw new Error('Invalid booking_status');
    if (!['unpaid', 'partial', 'paid', 'refunded'].includes(paymentStatus)) throw new Error('Invalid payment_status');
    const next = current.slice();
    if (payload.booking_status !== undefined && payload.booking_status !== '') next[2] = nextStatus;
    if (payload.customer_name !== undefined && payload.customer_name !== '') next[4] = String(payload.customer_name || '').trim();
    if (payload.customer_contact !== undefined) next[5] = payload.customer_contact || '';
    if (payload.customer_phone !== undefined) next[6] = payload.customer_phone || '';
    if (payload.contact_channel !== undefined && payload.contact_channel !== '') next[7] = payload.contact_channel || 'LINE';
    if (payload.phone_asset_id !== undefined) next[9] = String(payload.phone_asset_id || '').trim();
    if (payload.lens_asset_id !== undefined) next[10] = String(payload.lens_asset_id || '').trim();
    if (payload.pickup_time !== undefined) next[11] = payload.pickup_time || '';
    if (payload.payment_status !== undefined && payload.payment_status !== '') next[13] = paymentStatus;
    if (payload.amount_received !== undefined && payload.amount_received !== '') next[14] = amountReceived;
    if (payload.return_status !== undefined) {
      const returnStatus = String(payload.return_status || '').toLowerCase().trim();
      if (!['', 'complete', 'returned', 'missing_item', 'damaged'].includes(returnStatus)) throw new Error('Invalid return_status');
      next[15] = returnStatus;
    }
    if (payload.file_transfer_status !== undefined) {
      const transferStatus = String(payload.file_transfer_status || '').toLowerCase().trim();
      if (!['', 'pending', 'uploading', 'uploaded', 'sent'].includes(transferStatus)) throw new Error('Invalid file_transfer_status');
      next[16] = transferStatus;
    }
    if (payload.drive_link !== undefined) {
      const driveLink = String(payload.drive_link || '').trim();
      if (driveLink && (driveLink.length > 500 || !/^https:\/\/\S+$/i.test(driveLink) || /[\\\s]/.test(driveLink))) {
        throw new Error('Invalid drive_link: must be blank or a valid https:// URL');
      }
      next[17] = driveLink;
    }
    if (payload.damage_fee !== undefined) {
      next[18] = payload.damage_fee === '' ? 0 : kkApiNumber_(payload.damage_fee, 'damage_fee', true);
    }
    if (payload.booking_note !== undefined) {
      next[19] = kkBookingNoteForUpdate_(payload.booking_note || '',current[19]);
    }
    if (typeof kkSyncBookingDriveMetaOnUpdate_ === 'function') {
      kkSyncBookingDriveMetaOnUpdate_(current, next, nextStatus);
    }
    const nativeLineBooking=kkAssertNativeLineBookingEdit_(current,next);
    if (nativeLineBooking) {
      next[5] = current[5];
      next[7] = current[7];
    }
    kkAssertCancellationSafety_(current,next,false);
    const cancelDrive = typeof kkClearCancelledPreCreatedDrive_ === 'function'
      ? kkClearCancelledPreCreatedDrive_(current, next, nextStatus) : null;
    if (!String(next[4] || '').trim()) throw new Error('customer_name is required');

    const eventId = String(next[3] || '').trim();
    const event = kkGetEventById_(eventId);

    // Critical workflow guard: older bookings may reserve package stock correctly but
    // still have blank physical Asset IDs. When admin clicks “เตรียมแล้ว” (prepared)
    // or “รับแล้ว” (picked_up), assign the missing phone/lens automatically.
    const selectedTemplateId=kkBookingTemplateIdFromNote_(next[19]);
    let selectedSpec=selectedTemplateId?kkGetPackageByTemplateId_(selectedTemplateId):null;
    if(selectedSpec&&String(selectedSpec.package_type||'').toLowerCase().trim()!==String(next[8]||'').toLowerCase().trim())throw new Error('Booking template/type mismatch');
    if (kkActiveHold_(nextStatus)) kkAssertBookingAssetShape_(next, false);
    kkAssignMissingAssetsForPreparedBooking_(next, nextStatus, event.event_date);

    if (kkActiveHold_(nextStatus)) {
      // Do not re-require "available" for an asset that already belongs to this booking.
      // Unrelated edits (payment/customer/status) must not fail just because the asset's
      // master status changed after assignment. Revalidate availability only when the
      // asset itself changes or when a previously closed booking is reactivated.
      const currentStatus = String(current[2] || '').toLowerCase().trim();
      const reactivating = !kkActiveHold_(currentStatus);
      const phoneChanged = String(next[9] || '').trim() !== String(current[9] || '').trim();
      const lensChanged = String(next[10] || '').trim() !== String(current[10] || '').trim();
      const validatePhone = !!String(next[9] || '').trim() && (reactivating || phoneChanged);
      const validateLens = !!String(next[10] || '').trim() && (reactivating || lensChanged);
      // Do not use an empty model as a wildcard for legacy bookings when
      // assigning or reactivating assets. Ambiguous legacy rows need review.
      if ((validatePhone || validateLens) && !selectedSpec) selectedSpec = kkGetPackageSpecByType_(next[8]);
      if (validatePhone) kkValidateManualAsset_(next[9], 'phone', kkRequireBookingAssetGroup_(selectedSpec.model_group), event.event_date, row);
      if (validateLens) kkValidateManualAsset_(next[10], 'lens', kkRequireBookingAssetGroup_(selectedSpec.lens_group), event.event_date, row);
    }
    kkAssertBookingAssetsNotDoubleBooked_(row, next, nextStatus);

    // One canonical A:T row write prevents a later range write from leaving the
    // booking half-updated if Sheets fails mid-mutation.
    const bookingId = String(current[0] || '').trim();
    sh.getRange(row, 1, 1, 20).setValues([next]);
    SpreadsheetApp.flush();
    const persisted = sh.getRange(row, 1, 1, 20).getValues()[0];
    if (String(persisted[0] || '').trim() !== bookingId) throw new Error('Booking identity readback failed: ' + bookingId);
    if (nativeLineBooking && (persisted[5] !== current[5] || persisted[7] !== current[7]))
      throw new Error('LINE_BOOKING_CONTACT_READBACK_FAILED');
    if (String(persisted[2] || '').toLowerCase().trim() !== String(next[2] || '').toLowerCase().trim()) throw new Error('Booking status readback failed: ' + bookingId);
    if (String(persisted[13] || '').toLowerCase().trim() !== String(next[13] || '').toLowerCase().trim()) throw new Error('Booking payment readback failed: ' + bookingId);
    kkAssertCancellationReceiptReadback_(next,persisted);
    if (String(persisted[9] || '').trim() !== String(next[9] || '').trim() || String(persisted[10] || '').trim() !== String(next[10] || '').trim()) throw new Error('Booking asset readback failed: ' + bookingId);
    const driveCleanup = cancelDrive ? cancelDrive(persisted) : '';
    if (cancelDrive) {
      const verified = sh.getRange(row, 1, 1, 20).getValues()[0];
      if (verified[0] !== persisted[0] || verified[2] !== 'cancelled') throw new Error('CANCEL_DRIVE_READBACK_FAILED');
      kkAssertCancellationReceiptReadback_(next, verified);
      persisted[17] = verified[17];
    }

    return {
      row_number: row,
      booking_id: persisted[0] || '',
      booking_status: persisted[2],
      payment_status: persisted[13],
      phone_asset_id: persisted[9],
      lens_asset_id: persisted[10],
      return_status: persisted[15] || '',
      file_transfer_status: persisted[16] || '',
      drive_link: persisted[17] || '',
      ...(driveCleanup ? {drive_cleanup_status:driveCleanup} : {}),
      damage_fee: Number(persisted[18] || 0) || 0
    };
  } finally {
    lock.releaseLock();
  }
}

function kkApiListAccessories_() {
  const rows = kkGetValues_(KK.accessories, 5, 1, 5);
  const accessories = rows
    .map((r, i) => ({
      row_number: i + 5,
      accessory_type: String(r[0] || '').trim(),
      total_qty: Number(r[1] || 0) || 0,
      damaged_qty: Number(r[2] || 0) || 0,
      available_qty: Math.max(0, Number(r[3] !== '' && r[3] !== null && r[3] !== undefined ? r[3] : (Number(r[1] || 0) - Number(r[2] || 0))) || 0),
      notes: String(r[4] || '')
    }))
    .filter(item => !!item.accessory_type);
  return { accessories: accessories };
}

function kkApiUpdateAccessoryStock_(payload) {
  const lock = kkAcquireDocumentLock_('update accessory stock', 12000);
  try {
    const items = Array.isArray(payload && payload.items) ? payload.items : [payload || {}];
    if (!items.length) throw new Error('Accessory item is required');
    const sh = kkSheet_(KK.accessories);
    const existing = kkGetValues_(KK.accessories, 5, 1, 1).flat();
    const rowByKey = {};
    existing.forEach((v, i) => {
      const key = String(v || '').trim().toLowerCase();
      if (key && rowByKey[key] === undefined) rowByKey[key] = i + 5;
    });
    let updated = 0;
    items.forEach(item => {
      const type = String((item && item.accessory_type) || '').trim();
      if (!type || type.length > 80 || /^[=+\-@]/.test(type)) throw new Error('Invalid accessory_type');
      const total = Number(item.total_qty);
      const damaged = Number(item.damaged_qty === undefined || item.damaged_qty === '' ? 0 : item.damaged_qty);
      const notes = String(item.notes === undefined || item.notes === null ? '' : item.notes).slice(0, 300);
      if (!Number.isFinite(total) || !Number.isInteger(total) || total < 0) throw new Error('Accessory total_qty must be a non-negative integer: ' + type);
      if (!Number.isFinite(damaged) || !Number.isInteger(damaged) || damaged < 0) throw new Error('Accessory damaged_qty must be a non-negative integer: ' + type);
      if (damaged > total) throw new Error('Accessory damaged_qty cannot exceed total_qty: ' + type);
      const key = type.toLowerCase();
      let targetRow = rowByKey[key];
      const isNew = !targetRow;
      if (isNew) {
        targetRow = kkFirstEmptyRow_(KK.accessories, 1, 5, 1, 5);
        rowByKey[key] = targetRow;
      }
      sh.getRange(targetRow, 1, 1, 3).setValues([[type, total, damaged]]);
      if (isNew || !String(sh.getRange(targetRow, 4).getFormula() || '').trim()) {
        sh.getRange(targetRow, 4).setFormula('=MAX(0,B' + targetRow + '-C' + targetRow + ')');
      }
      sh.getRange(targetRow, 5).setValue(notes);
      updated++;
    });
    SpreadsheetApp.flush();
    return Object.assign({ updated: updated }, kkApiListAccessories_());
  } finally {
    lock.releaseLock();
  }
}

function kkEnsureSheetWithHeaders_(name, headers) {
  const ss = kkCanonicalWorkbook_();
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  const existing = sh.getRange(1, 1, 1, headers.length).getValues()[0];
  let needsHeaders = false;
  for (let i = 0; i < headers.length; i++) {
    if (existing[i] !== headers[i]) { needsHeaders = true; break; }
  }
  if (needsHeaders) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    sh.setFrozenRows(1);
  }
  return sh;
}

function kkEnsureCrmArchiveSheets_() {
  const bookingHeaders = kkSheet_(KK.bookings).getRange('A4:T4').getValues()[0];
  kkEnsureSheetWithHeaders_(KK.customerStats, [
    'customer_key','customer_name','customer_contact','customer_phone','rental_count',
    'first_rental_date','last_rental_date','last_event_name','last_booking_status','updated_at'
  ]);
  kkEnsureSheetWithHeaders_(KK.bookingArchive, ['archived_at','source_row','event_name','event_date','venue','customer_key'].concat(bookingHeaders));
  const eventHeaders = kkSheet_(KK.events).getRange('A4:I4').getValues()[0];
  kkEnsureSheetWithHeaders_(KK.eventArchive, ['archived_at','source_row'].concat(eventHeaders));
  const overrideHeaders = kkSheet_(KK.overrides).getRange('A4:G4').getValues()[0];
  kkEnsureSheetWithHeaders_(KK.overrideArchive, ['archived_at','source_row'].concat(overrideHeaders));
}

function kkCustomerKey_(name, contact, phone) {
  const p = String(phone || '').replace(/\D+/g, '');
  if (p) return 'phone:' + p;
  const c = String(contact || '').trim().toLowerCase();
  if (c) return 'contact:' + c;
  const n = String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return n ? 'name:' + n : '';
}

function kkReadCustomerStats_() {
  return kkGetValues_(KK.customerStats, 2, 1, 10)
    .filter(r => r[0])
    .map(r => ({
      customer_key: r[0] || '',
      customer_name: r[1] || '',
      customer_contact: r[2] || '',
      customer_phone: r[3] || '',
      rental_count: r[4] || 0,
      first_rental_date: kkApiDate_(r[5]),
      last_rental_date: kkApiDate_(r[6]),
      last_event_name: r[7] || '',
      last_booking_status: r[8] || '',
      updated_at: kkApiDateTime_(r[9])
    }))
    .sort((a, b) => Number(b.rental_count || 0) - Number(a.rental_count || 0));
}

function kkUpsertCustomerStat_(booking, event) {
  const customerName = booking[4] || '';
  const contact = booking[5] || '';
  const phone = booking[6] || '';
  const key = kkCustomerKey_(customerName, contact, phone);
  if (!key) return false;
  const status = String(booking[2] || '').toLowerCase().trim();
  // Customer Stats rental_count must count real rentals only.
  // Do not count pending/confirmed/prepared/cancelled/no_show rows that were merely archived.
  if (!['picked_up', 'returned', 'uploaded', 'completed'].includes(status)) return false;

  const sh = kkSheet_(KK.customerStats);
  const rows = kkGetValues_(KK.customerStats, 2, 1, 10);
  let targetRow = 0;
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i][0] || '').trim() === key) { targetRow = i + 2; break; }
  }
  if (!targetRow) targetRow = Math.max(sh.getLastRow() + 1, 2);

  const current = targetRow <= sh.getLastRow() ? sh.getRange(targetRow, 1, 1, 10).getValues()[0] : [];
  const rentalDate = event && event.event_date ? kkDateObj_(event.event_date) : (booking[1] ? kkDateObj_(booking[1]) : new Date());
  const currentCount = Number(current[4] || 0);
  const firstDate = current[5] ? kkDateObj_(current[5]) : rentalDate;
  const lastDate = current[6] ? kkDateObj_(current[6]) : rentalDate;

  sh.getRange(targetRow, 1, 1, 10).setValues([[
    key,
    customerName || current[1] || '',
    contact || current[2] || '',
    phone || current[3] || '',
    currentCount + 1,
    firstDate < rentalDate ? firstDate : rentalDate,
    lastDate > rentalDate ? lastDate : rentalDate,
    event && event.event_name ? event.event_name : (current[7] || ''),
    booking[2] || current[8] || '',
    new Date()
  ]]);
  return true;
}

// PERFORMANCE FIX: O(1) Batch Archiving & Range Clearing
function kkCleanupOldData30Days_() {
  const lock = kkAcquireDocumentLock_('write operation', 12000);
  try {
    kkEnsureCrmArchiveSheets_();
    const threshold = new Date();
    threshold.setDate(threshold.getDate() - 30);
    threshold.setHours(0, 0, 0, 0);

    const eventMap = {};
    const eventRows = kkGetValues_(KK.events, 5, 1, 9);
    eventRows.forEach((r, i) => {
      if (!r[0]) return;
      eventMap[String(r[0]).trim()] = {
        row_number: i + 5,
        event_id: r[0], event_name: r[1], event_date: r[2], venue: r[3], row: r
      };
    });

    const bookingSh = kkSheet_(KK.bookings);
    const bookingArchive = kkSheet_(KK.bookingArchive);
    const bookings = kkGetValues_(KK.bookings, 5, 1, 20);
    let customerStatsUpdated = 0;
    let skippedOrphanBookings = 0;
    
    const bookingArchiveRows = [];
    const bookingClearA1s = [];

    bookings.forEach((r, i) => {
      const hasData = r[3] || r[4];
      if (!hasData) return;
      const event = eventMap[String(r[3] || '').trim()] || null;
      // Fail closed: never archive a booking from created_at when its linked
      // event cannot be resolved. A future booking created >30 days early must
      // not disappear merely because its event row is temporarily missing.
      if (!event || !event.event_date) { skippedOrphanBookings++; return; }
      const basisDate = kkDateObj_(event.event_date);
      if (basisDate >= threshold) return;

      const sourceRow = i + 5;
      const customerKey = kkCustomerKey_(r[4], r[5], r[6]);
      bookingArchiveRows.push([
        new Date(), sourceRow, event ? event.event_name : '', event ? event.event_date : '', event ? event.venue : '', customerKey
      ].concat(r));
      
      bookingClearA1s.push(`A${sourceRow}:T${sourceRow}`);
    });

    if (bookingArchiveRows.length > 0) {
      bookingArchive.getRange(Math.max(bookingArchive.getLastRow() + 1, 2), 1, bookingArchiveRows.length, bookingArchiveRows[0].length).setValues(bookingArchiveRows);
      bookingSh.getRangeList(bookingClearA1s).clearContent();
    }

    const eventSh = kkSheet_(KK.events);
    const eventArchive = kkSheet_(KK.eventArchive);
    const eventArchiveRows = [];
    const eventClearA1s = [];
    const archivedEventIds = {};

    Object.keys(eventMap).forEach(id => {
      const ev = eventMap[id];
      if (!ev.event_date || kkDateObj_(ev.event_date) >= threshold) return;
      eventArchiveRows.push([new Date(), ev.row_number].concat(ev.row));
      archivedEventIds[id] = true;
      eventClearA1s.push(`A${ev.row_number}:H${ev.row_number}`);
    });

    if (eventArchiveRows.length > 0) {
      eventArchive.getRange(Math.max(eventArchive.getLastRow() + 1, 2), 1, eventArchiveRows.length, eventArchiveRows[0].length).setValues(eventArchiveRows);
      eventSh.getRangeList(eventClearA1s).clearContent();
    }

    const overrideSh = kkSheet_(KK.overrides);
    const overrideArchive = kkSheet_(KK.overrideArchive);
    const overrideRows = kkGetValues_(KK.overrides, 5, 1, 7);
    const overrideArchiveRows = [];
    const overrideClearA1s = [];

    overrideRows.forEach((r, i) => {
      const eventId = String(r[0] || '').trim();
      if (!eventId || !archivedEventIds[eventId]) return;
      const sourceRow = i + 5;
      overrideArchiveRows.push([new Date(), sourceRow].concat(r));
      overrideClearA1s.push(`A${sourceRow}:G${sourceRow}`);
    });

    if (overrideArchiveRows.length > 0) {
      overrideArchive.getRange(Math.max(overrideArchive.getLastRow() + 1, 2), 1, overrideArchiveRows.length, overrideArchiveRows[0].length).setValues(overrideArchiveRows);
      overrideSh.getRangeList(overrideClearA1s).clearContent();
    }

    SpreadsheetApp.flush();
    // Rebuild from archive as source-of-truth so a partial previous cleanup
    // cannot double-increment or permanently undercount Customer Stats.
    customerStatsUpdated = kkRebuildCustomerStatsFromArchive_();
    SpreadsheetApp.flush();
    return {
      archived_bookings: bookingArchiveRows.length,
      archived_events: eventArchiveRows.length,
      archived_overrides: overrideArchiveRows.length,
      customer_stats_updated: customerStatsUpdated,
      skipped_orphan_bookings: skippedOrphanBookings,
      threshold_date: kkApiDate_(threshold)
    };
  } finally {
    lock.releaseLock();
  }
}

function kkCleanupOldData30Days() {
  const ui = SpreadsheetApp.getUi();
  const resp = ui.alert(
    'Run 30-day Archive Cleanup?',
    'ระบบจะย้าย booking/event ที่เก่ากว่า 30 วันไป archive และอัปเดต 11_Customer_Stats ก่อนล้างข้อมูลจากชีตทำงาน ต้องการทำต่อไหม?',
    ui.ButtonSet.YES_NO
  );
  if (resp !== ui.Button.YES) return;
  const result = kkCleanupOldData30Days_();
  ui.alert(
    'Cleanup completed\n' +
    'Archived bookings: ' + result.archived_bookings + '\n' +
    'Archived events: ' + result.archived_events + '\n' +
    'Customer stats updated: ' + result.customer_stats_updated + '\n' +
    'Threshold: ' + result.threshold_date
  );
}

function kkCleanupOldData30DaysAuto() {
  kkCleanupOldData30Days_();
}

function kkInstallDailyCleanupTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'kkCleanupOldData30DaysAuto')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('kkCleanupOldData30DaysAuto')
    .timeBased()
    .everyDays(1)
    .atHour(3)
    .create();
  kkSafeAlert_('Installed daily cleanup trigger at around 03:00.');
}

function kkApiCleanupOldData_(payload) {
  return kkCleanupOldData30Days_();
}

function kkGenerateAdminApiKey() {
  const key = Utilities.getUuid() + '-' + Utilities.getUuid();
  PropertiesService.getScriptProperties().setProperty('KK_ADMIN_API_KEY', key);
  kkSafeAlert_('Generated KK_ADMIN_API_KEY. Copy this key to Vercel ENV KK_ADMIN_API_KEY:\n\n' + key);
}

function kkSetPosterFolderId() {
  const ui = SpreadsheetApp.getUi();
  const resp = ui.prompt(
    'Set Poster Folder ID',
    'Paste Google Drive folder ID or folder URL for event posters:',
    ui.ButtonSet.OK_CANCEL
  );
  if (resp.getSelectedButton() !== ui.Button.OK) return;
  const folderId = kkExtractDriveFolderId_(resp.getResponseText());
  if (!folderId) throw new Error('Folder ID is blank');
  PropertiesService.getScriptProperties().setProperty('KK_POSTER_FOLDER_ID', folderId);
  ui.alert('Saved KK_POSTER_FOLDER_ID:\n' + folderId + '\n\nNext step: run KK Admin > CRM: Authorize Drive Access once.');
}

function kkAuthorizeDriveAccess() {
  const posterId = kkPosterFolderId_();
  const customerRootId = kkCustomerDriveRootFolderId_();
  if (!posterId && !customerRootId) {
    kkSafeAlert_('Missing KK_POSTER_FOLDER_ID and KK_CUSTOMER_DRIVE_ROOT_FOLDER_ID. Set at least one folder ID first.');
    return;
  }
  const lines = [];
  if (posterId) lines.push('Poster folder OK: ' + DriveApp.getFolderById(posterId).getName() + ' (' + posterId + ')');
  if (customerRootId) lines.push('Customer Drive root OK: ' + DriveApp.getFolderById(customerRootId).getName() + ' (' + customerRootId + ')');
  kkSafeAlert_('Drive permission OK\n' + lines.join('\n'));
}

function kkShowAdminCrmSetupInfo() {
  const props = PropertiesService.getScriptProperties();
  const hasKey = props.getProperty('KK_ADMIN_API_KEY') ? 'YES' : 'NO';
  const posterId = kkPosterFolderId_();
  const customerRootId = kkCustomerDriveRootFolderId_();
  const hasFolder = posterId ? 'YES (' + posterId + ')' : 'NO';
  const hasCustomerDriveRoot = customerRootId ? 'YES (' + customerRootId + ')' : 'NO';
  kkSafeAlert_(
    'KK Admin CRM API Setup v16.7.0_CRM_PRO_PHASE3_6_7\n\n' +
    '1) Deploy Apps Script as Web app. Execute as: Me. Access: Anyone with the link.\n' +
    '2) Copy the /exec URL to Vercel ENV KK_ADMIN_SCRIPT_URL.\n' +
    '3) Generate API key and copy to Vercel ENV KK_ADMIN_API_KEY.\n' +
    '4) Set Vercel ENV KK_ADMIN_PIN for /admin login.\n\n' +
    'Current Script Properties:\n' +
    'KK_ADMIN_API_KEY: ' + hasKey + '\n' +
    'KK_POSTER_FOLDER_ID: ' + hasFolder + '\n' +
    'KK_CUSTOMER_DRIVE_ROOT_FOLDER_ID: ' + hasCustomerDriveRoot
  );
}

// ============================================================
// CUSTOMER GOOGLE DRIVE AUTO-FOLDER & 31-DAY AUTO-TRASH RETENTION
// ============================================================

const KK_DEFAULT_DRIVE_RETENTION_DAYS = 31;
// Owner-approved canonical Google Drive folder IDs (Script Properties still override when explicitly set)
const KK_DEFAULT_POSTER_FOLDER_ID = '1m6sOf1vl6l_tHscb-tNkTUjlEy82ELHl';
const KK_DEFAULT_CUSTOMER_DRIVE_ROOT_FOLDER_ID = '1aSnHwW-ni61Lp-07LQrIwmB_SMbJ-BJR';

function kkPosterFolderId_() {
  const configured = String(PropertiesService.getScriptProperties().getProperty('KK_POSTER_FOLDER_ID') || '').trim();
  if (configured) return configured;
  return typeof KK_DEFAULT_POSTER_FOLDER_ID === 'string' ? KK_DEFAULT_POSTER_FOLDER_ID : '';
}

function kkCustomerDriveRootFolderId_() {
  const configured = String(PropertiesService.getScriptProperties().getProperty('KK_CUSTOMER_DRIVE_ROOT_FOLDER_ID') || '').trim();
  if (configured) return configured;
  return typeof KK_DEFAULT_CUSTOMER_DRIVE_ROOT_FOLDER_ID === 'string' ? KK_DEFAULT_CUSTOMER_DRIVE_ROOT_FOLDER_ID : '';
}

function kkIsStrictDriveUrl_(url) {
  const s = String(url || '').trim();
  return /^https:\/\/(?:drive|docs)\.google\.com\//i.test(s) && !/[\\\s]/.test(s);
}

function kkCustomerDriveFolderName_(customerName, bookingId, eventName) {
  const cleanPart = function(v, maxLen) {
    return String(v || '').replace(/[\\/:*?"<>|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
  };
  const customer = cleanPart(customerName, 48) || 'Customer';
  const bk = cleanPart(bookingId, 32) || 'BK';
  const ev = cleanPart(eventName, 64);
  return [customer, bk, ev].filter(Boolean).join(' - ');
}

function kkIsDirectChildOfFolder_(folder, rootFolderId) {
  if (!folder || !rootFolderId) return false;
  try {
    const parents = folder.getParents();
    while (parents.hasNext()) {
      const parent = parents.next();
      if (String(parent.getId() || '').trim() === String(rootFolderId).trim()) return true;
    }
  } catch (_) {}
  return false;
}

function kkSyncBookingDriveMetaOnUpdate_(current, next, nextStatus) {
  const prevLink = String(current[17] || '').trim();
  const nextLink = String(next[17] || '').trim();
  const nextTransfer = String(next[16] || '').toLowerCase().trim();
  const linkChanged = prevLink !== nextLink;
  let preCreated = kkBookingHasPreCreatedDrive_(next[19]);
  let uploadedAt = kkBookingDriveUploadedAtFromNote_(next[19]);
  let cleanedAt = kkBookingDriveCleanedAtFromNote_(next[19]);

  if (!nextLink) {
    preCreated = false;
    uploadedAt = '';
    cleanedAt = '';
  } else if (linkChanged) {
    preCreated = false;
    cleanedAt = '';
    uploadedAt = '';
  }

  const isMarkedUploaded = kkIsStrictDriveUrl_(nextLink) && (nextStatus === 'uploaded' || nextTransfer === 'uploaded' || nextTransfer === 'sent');
  if (isMarkedUploaded) {
    preCreated = false;
    if (!uploadedAt) uploadedAt = kkApiDate_(new Date());
  }

  if (preCreated !== kkBookingHasPreCreatedDrive_(next[19]) ||
      uploadedAt !== kkBookingDriveUploadedAtFromNote_(next[19]) ||
      cleanedAt !== kkBookingDriveCleanedAtFromNote_(next[19])) {
    next[19] = kkBookingNoteWithDriveMeta_(next[19], {
      preCreated: preCreated,
      uploadedAt: uploadedAt,
      cleanedAt: cleanedAt
    });
  }
}

// Called under the existing document lock. Read both indexes before making
// a cleanup decision, including rows that are active or not cleanup candidates.
function kkDriveBookingReferences_() {
  const entries = [];
  function collect(sheet, start, rows, cols, archive) {
    rows.forEach(function(r, index) {
      const link = String(r[cols.drive] || '').trim();
      if (!link) return;
      entries.push({sheet: sheet, num: start + index, cols: cols, archive: archive,
        booking: r[cols.id], status: r[cols.status], event: r[cols.event], date: r[cols.date],
        link: link, folderId: kkExtractDriveFolderId_(link), note: r[cols.note]});
    });
  }
  const master = kkSheet_(KK.bookings);
  const lastMaster = master.getLastRow();
  if (lastMaster >= 5) collect(master, 5, master.getRange(5, 1, lastMaster - 4, 20).getValues(),
    {id:0, status:2, event:3, drive:17, note:19}, false);
  if (kkSheetExists_(KK.bookingArchive)) {
    const sh = kkSheet_(KK.bookingArchive);
    const last = sh.getLastRow();
    if (last > 1) {
      const width = Math.min(sh.getLastColumn(), 40);
      const headers = sh.getRange(1, 1, 1, width).getValues()[0].map(function(h) {
        return String(h || '').trim().toLowerCase().replace(/[\s\-]+/g, '_');
      });
      function required(name) {
        const index = headers.indexOf(name);
        if (index < 0 || index !== headers.lastIndexOf(name)) throw new Error('DRIVE_ARCHIVE_HEADER_UNVERIFIED');
        return index;
      }
      const cols = {id:required('booking_id'), status:required('booking_status'),
        event:headers.indexOf('event_id'), date:headers.indexOf('event_date'), drive:required('drive_link'),
        note:required(headers.includes('staff_note') ? 'staff_note' : 'booking_note')};
      collect(sh, 2, sh.getRange(2, 1, last - 1, width).getValues(), cols, true);
    }
  }
  return entries;
}

function kkClearCancelledPreCreatedDrive_(current, next, nextStatus) {
  if (nextStatus !== 'cancelled' || !kkBookingHasPreCreatedDrive_(current[19]) ||
      kkBookingDriveUploadedAtFromNote_(current[19])) return;
  const link = String(current[17] || '').trim();
  const rootId = kkCustomerDriveRootFolderId_();
  const folderId = kkExtractDriveFolderId_(link);
  if (!rootId || !folderId || folderId === rootId || !kkIsStrictDriveUrl_(link) ||
      String(next[17] || '').trim() !== link) return;
  const bookingId = String(current[0] || '').trim();
  const references = () => kkDriveBookingReferences_().filter(r => r.folderId === folderId);
  function safeFolder() {
    const folder = DriveApp.getFolderById(folderId);
    if (folder.getId() !== folderId || folder.isTrashed() || !kkIsDirectChildOfFolder_(folder, rootId) ||
        folder.getFiles().hasNext() || folder.getFolders().hasNext()) return null;
    return folder;
  }
  const refs = references();
  if (!bookingId || refs.length !== 1 || refs[0].archive || refs[0].booking !== current[0] ||
      refs[0].link !== link || refs[0].note !== current[19] || !safeFolder())
    throw new Error('CANCEL_DRIVE_REVIEW_REQUIRED');
  // Keep both the link and PRE marker in the canonical cancellation. A
  // provider failure or a new file must leave enough information to reconcile.
  return function(persisted) {
    if (!persisted || String(persisted[0] || '').trim() !== bookingId ||
        persisted[2] !== 'cancelled' || String(persisted[17] || '').trim() !== link ||
        persisted[19] !== next[19] || !kkBookingHasPreCreatedDrive_(persisted[19]))
      throw new Error('CANCEL_DRIVE_READBACK_FAILED');
    function uniqueCancellation() {
      const all = references(), ref = all[0];
      return all.length === 1 && !ref.archive && ref.num === refs[0].num &&
        ref.booking === persisted[0] && ref.status === 'cancelled' && ref.event === persisted[3] &&
        ref.link === link && ref.note === persisted[19] && kkCustomerDriveRootFolderId_() === rootId;
    }
    try {
      const folder = safeFolder();
      if (!folder || !uniqueCancellation() || folder.getFiles().hasNext() || folder.getFolders().hasNext() ||
          folder.isTrashed() || !kkIsDirectChildOfFolder_(folder, rootId)) return 'REVIEW_REQUIRED';
      folder.setTrashed(true);
      if (!DriveApp.getFolderById(folderId).isTrashed() || !uniqueCancellation()) return 'REVIEW_REQUIRED';
      const range = refs[0].sheet.getRange(refs[0].num, 18, 1, 3);
      const before = range.getValues()[0];
      if (before.some((v, i) => v !== persisted[17+i])) return 'REVIEW_REQUIRED';
      const cleaned = ['', before[1], kkBookingNoteWithDriveMeta_(before[2], {preCreated:false})];
      range.setValues([cleaned]);
      SpreadsheetApp.flush();
      const after = range.getValues()[0];
      return cleaned.every((v, i) => v === after[i]) ? 'TRASHED' : 'REVIEW_REQUIRED';
    } catch (_) {
      // The cancellation was committed. Do not retry the booking mutation.
      return 'REVIEW_REQUIRED';
    }
  };
}

function kkCreateCustomerDriveFolder_(bookingId, customerName, eventName) {
  const rootId = kkCustomerDriveRootFolderId_();
  if (!rootId) {
    throw new Error('Missing Script Property KK_CUSTOMER_DRIVE_ROOT_FOLDER_ID. Run KK Admin > CRM: Set Customer Drive Root Folder ID.');
  }
  const root = DriveApp.getFolderById(rootId);
  const folderName = kkCustomerDriveFolderName_(customerName, bookingId, eventName);
  const folder = root.createFolder(folderName);
  try {
    folder.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  } catch (shareErr) {
    Logger.log('kkCreateCustomerDriveFolder_ setSharing warning for ' + bookingId + ': ' + (shareErr && shareErr.message ? shareErr.message : String(shareErr)));
  }
  const folderId = String(folder.getId() || '').trim();
  const driveLink = 'https://drive.google.com/drive/folders/' + folderId;
  return { folder_id: folderId, folder_name: folderName, drive_link: driveLink };
}

function kkTryAutoCreateBookingDriveFolder_(bookingSheet, rowNumber, persistedRow, eventObj) {
  const rootId = kkCustomerDriveRootFolderId_();
  if (!rootId) return null;
  const autoFlag = String(PropertiesService.getScriptProperties().getProperty('KK_AUTO_CREATE_BOOKING_DRIVE_FOLDER') || '').trim().toLowerCase();
  if (autoFlag === 'false' || autoFlag === '0' || autoFlag === 'off') return null;
  if (!persistedRow || String(persistedRow[17] || '').trim()) return null;
  const bookingId = String(persistedRow[0] || '').trim();
  const status = String(persistedRow[2] || '').toLowerCase().trim();
  if (!bookingId || ['cancelled', 'no_show'].includes(status)) return null;
  try {
    let eventName = eventObj && eventObj.event_name ? String(eventObj.event_name) : '';
    if (!eventName && persistedRow[3]) {
      try {
        const ev = kkGetEventById_(String(persistedRow[3]).trim());
        eventName = ev && ev.event_name ? String(ev.event_name) : String(persistedRow[3]);
      } catch (_) {
        eventName = String(persistedRow[3] || '');
      }
    }
    const created = kkCreateCustomerDriveFolder_(bookingId, persistedRow[4], eventName);
    const next = persistedRow.slice();
    next[17] = created.drive_link;
    next[19] = kkBookingNoteWithDriveMeta_(next[19], {
      preCreated: true,
      uploadedAt: '',
      cleanedAt: ''
    });
    bookingSheet.getRange(rowNumber, 1, 1, 20).setValues([next]);
    SpreadsheetApp.flush();
    return bookingSheet.getRange(rowNumber, 1, 1, 20).getValues()[0];
  } catch (err) {
    Logger.log('kkTryAutoCreateBookingDriveFolder_ non-fatal skip for ' + bookingId + ': ' + (err && err.message ? err.message : String(err)));
    return null;
  }
}

function kkApiCreateBookingDriveFolder_(payload) {
  const lock = kkAcquireDocumentLock_('create booking drive folder', 12000);
  try {
    const row = kkFindBookingRow_(payload && payload.row_number, payload && payload.booking_id);
    const sh = kkSheet_(KK.bookings);
    const current = sh.getRange(row, 1, 1, 20).getValues()[0];
    const bookingId = String(current[0] || '').trim();
    if (!bookingId) throw new Error('Booking row is empty: ' + row);
    const status = String(current[2] || '').toLowerCase().trim();
    if (['cancelled', 'no_show'].includes(status)) throw new Error('Cannot create Drive folder for cancelled/no_show booking: ' + bookingId);

    let eventName = String(current[3] || '').trim();
    try {
      const ev = kkGetEventById_(eventName);
      if (ev && ev.event_name) eventName = String(ev.event_name);
    } catch (_) {}
    const folderName = kkCustomerDriveFolderName_(current[4], bookingId, eventName);

    const existingLink = String(current[17] || '').trim();
    if (kkIsStrictDriveUrl_(existingLink)) {
      return {
        row_number: row,
        booking_id: bookingId,
        folder_id: kkExtractDriveFolderId_(existingLink),
        folder_name: folderName,
        drive_link: existingLink,
        reused: true
      };
    }

    const created = kkCreateCustomerDriveFolder_(bookingId, current[4], eventName);
    const next = current.slice();
    next[17] = created.drive_link;
    const isAlreadyUploaded = status === 'uploaded' || ['uploaded', 'sent'].includes(String(current[16] || '').toLowerCase().trim());
    next[19] = kkBookingNoteWithDriveMeta_(next[19], {
      preCreated: !isAlreadyUploaded,
      uploadedAt: isAlreadyUploaded ? (kkBookingDriveUploadedAtFromNote_(next[19]) || kkApiDate_(new Date())) : '',
      cleanedAt: ''
    });
    sh.getRange(row, 1, 1, 20).setValues([next]);
    SpreadsheetApp.flush();
    const persisted = sh.getRange(row, 1, 1, 20).getValues()[0];
    if (String(persisted[0] || '').trim() !== bookingId || String(persisted[17] || '').trim() !== created.drive_link) {
      throw new Error('Drive folder link readback failed for booking: ' + bookingId);
    }
    return {
      row_number: row,
      booking_id: bookingId,
      folder_id: created.folder_id,
      folder_name: created.folder_name,
      drive_link: created.drive_link,
      reused: false
    };
  } finally {
    lock.releaseLock();
  }
}

function kkDriveFolderLatestFileDate_(folder) {
  let latest = null;
  let scanned = 0;
  function observe(item) {
    const stamp = item.getLastUpdated();
    if (!stamp || !Number.isFinite(stamp.getTime())) throw new Error('DRIVE_DATE_UNKNOWN');
    if (!latest || stamp.getTime() > latest.getTime()) latest = stamp;
  }
  function walk(dir, depth) {
    observe(dir);
    const files = dir.getFiles();
    while (files.hasNext()) {
      if (++scanned > 200) throw new Error('DRIVE_SCAN_LIMIT');
      observe(files.next());
    }
    const subs = dir.getFolders();
    while (subs.hasNext()) {
      if (depth >= 2 || ++scanned > 200) throw new Error('DRIVE_SCAN_LIMIT');
      walk(subs.next(), depth + 1);
    }
  }
  try { walk(folder, 0); } catch (_) { return null; }
  return latest;
}

function kkCleanupExpiredCustomerDriveFolders_(options) {
  const lock = kkAcquireDocumentLock_('drive 31-day retention cleanup', 12000);
  try {
    const opts = options || {};
    const dryRun = Boolean(opts.dry_run);
    const rootId = kkCustomerDriveRootFolderId_();
    if (!rootId) {
      throw new Error('Missing Script Property KK_CUSTOMER_DRIVE_ROOT_FOLDER_ID. Run KK Admin > CRM: Set Customer Drive Root Folder ID.');
    }
    const envRaw = PropertiesService.getScriptProperties().getProperty('KK_DRIVE_RETENTION_DAYS');
    const envDays = envRaw !== null && String(envRaw).trim() !== '' ? Number(envRaw) : KK_DEFAULT_DRIVE_RETENTION_DAYS;
    const hasReqDays = opts.retention_days !== undefined && opts.retention_days !== null && String(opts.retention_days).trim() !== '';
    const reqDays = hasReqDays ? Number(opts.retention_days) : envDays;
    const retentionDays = Math.max(30, Number.isFinite(reqDays) ? Math.floor(reqDays) : KK_DEFAULT_DRIVE_RETENTION_DAYS);

    const now = opts.now ? new Date(opts.now) : new Date();
    const todayIso = kkApiDate_(now);
    const todayDate = kkDateObj_(todayIso);

    function readEventDates() {
      const byId = new Map();
      kkGetValues_(KK.events, 5, 1, 9).forEach(function(r) {
        if (!r[0]) return;
        const key = String(r[0]).trim();
        // Conflicting dates must never select the older retention boundary.
        byId.set(key, byId.has(key) ? null : r[2]);
      });
      return byId;
    }
    const eventDateById = readEventDates();

    const scanned = [];
    let eligibleCount = 0;
    let trashedCount = 0;
    let skippedOutsideRoot = 0;
    let alreadyTrashedCount = 0;
    let errorsCount = 0;

    const refs = kkDriveBookingReferences_();
    const counts = new Map();
    refs.forEach(r => counts.set(r.folderId, (counts.get(r.folderId) || 0) + 1));
    const processRow = function(ref) {
      const {sheet:sheetObj, num:rowNum, booking:bookingId, status, event:eventId,
        date:eventDateRaw, link:driveLink, note:noteVal, archive:isArchive, cols} = ref;
      const noteColIndex = cols.note + 1;
      const link = String(driveLink || '').trim();
      if (!link || !kkIsStrictDriveUrl_(link)) return;
      if (kkBookingDriveCleanedAtFromNote_(noteVal)) return;
      const folderId = kkExtractDriveFolderId_(link);
      if (!folderId || folderId === rootId || !String(bookingId || '').trim() || counts.get(folderId) !== 1) return;

      const st = String(status || '').toLowerCase().trim();
      const isUploadedOrClosed = ['uploaded', 'completed'].includes(st);
      const isCancelledPreCreated = ['cancelled', 'no_show'].includes(st) && kkBookingHasPreCreatedDrive_(noteVal);
      if (!isUploadedOrClosed && !isCancelledPreCreated) return;

      let folder;
      try {
        folder = DriveApp.getFolderById(folderId);
      } catch (e) {
        errorsCount++;
        return;
      }

      if (!kkIsDirectChildOfFolder_(folder, rootId)) {
        skippedOutsideRoot++;
        return;
      }
      if (typeof folder.isTrashed === 'function' && folder.isTrashed()) {
        alreadyTrashedCount++;
        return;
      }

      const uploadedTag = kkBookingDriveUploadedAtFromNote_(noteVal);
      // An old upload tag must never mask a newer file. An incomplete
      // traversal is unknown, even when an older date is available.
      const driveLatest = kkDriveFolderLatestFileDate_(folder);
      if (!driveLatest) { errorsCount++; return; }
      let basisDate = driveLatest;
      let basisSource = 'drive_last_updated';
      function useLater(value, source) {
        if (!value) return true;
        try {
          const date = kkDateObj_(value);
          if (!date || !Number.isFinite(date.getTime())) return false;
          if (date.getTime() >= basisDate.getTime()) { basisDate = date; basisSource = source; }
          return true;
        } catch (_) { return false; }
      }
      const eventKey = String(eventId || '').trim();
      const scheduled = eventDateById.get(eventKey);
      if (scheduled === null || !useLater(eventDateRaw, 'event_date') ||
          !useLater(scheduled, 'event_date') || !useLater(uploadedTag, 'drive_uploaded_at')) { errorsCount++; return; }
      const basisIso = kkApiDate_(basisDate);
      const basisDayDate = kkDateObj_(basisIso);
      const ageDays = Math.floor((todayDate.getTime() - basisDayDate.getTime()) / 86400000);
      if (ageDays < retentionDays) return;

      eligibleCount++;
      const item = {
        booking_id: String(bookingId || ''),
        folder_id: folderId,
        folder_name: String(folder.getName() || ''),
        basis_date: basisIso,
        basis_source: basisSource,
        age_days: ageDays,
        source_sheet: isArchive ? KK.bookingArchive : KK.bookings,
        trashed: false
      };

      if (!dryRun) {
        const same = (a,b) => a === b || (a && b && typeof a.getTime === 'function' &&
          typeof b.getTime === 'function' && a.getTime() === b.getTime());
        function unchanged() {
          const fresh = kkDriveBookingReferences_().filter(r => r.folderId === folderId);
          const current = fresh[0];
          if (fresh.length !== 1 || current.num !== rowNum || current.archive !== isArchive ||
              current.booking !== bookingId || current.status !== status || current.event !== eventId ||
              !same(current.date,eventDateRaw) || current.link !== link || current.note !== noteVal ||
              JSON.stringify(current.cols) !== JSON.stringify(cols)) return false;
          const updated = readEventDates();
          return eventDateById.has(eventKey) === updated.has(eventKey) &&
            same(scheduled,updated.get(eventKey)) && kkCustomerDriveRootFolderId_() === rootId &&
            PropertiesService.getScriptProperties().getProperty('KK_DRIVE_RETENTION_DAYS') === envRaw;
        }
        // Traversing Drive may be slow. Re-read both reference indexes and
        // the date inputs after the traversal and again before writing a tag.
        const finalDate = kkDriveFolderLatestFileDate_(folder);
        if (!finalDate || finalDate.getTime() !== driveLatest.getTime() ||
            folder.getId() !== folderId || !kkIsDirectChildOfFolder_(folder, rootId) ||
            folder.isTrashed() || !unchanged()) { errorsCount++; return; }
        // DocumentLock fences cooperating sheet writers, but not file uploads or moves.
        // Acquire a fresh handle after the sheet reads, then check Drive last.
        let target;
        try {
          target = DriveApp.getFolderById(folderId);
          if (target.getId() !== folderId || target.isTrashed() || !kkIsDirectChildOfFolder_(target,rootId)) {
            errorsCount++; return;
          }
          const latest = kkDriveFolderLatestFileDate_(target);
          if (!latest || latest.getTime() !== driveLatest.getTime() ||
              !kkIsDirectChildOfFolder_(target,rootId) || target.isTrashed()) { errorsCount++; return; }
        } catch (_) { errorsCount++; return; }
        target.setTrashed(true);
        const trashed = DriveApp.getFolderById(folderId);
        if (trashed.getId() !== folderId || !trashed.isTrashed() || !unchanged()) throw new Error('DRIVE_TRASH_READBACK_FAILED');
        const updatedNote = kkBookingNoteWithDriveMeta_(noteVal, {
          preCreated: false,
          uploadedAt: uploadedTag,
          cleanedAt: todayIso
        });
        const cell = sheetObj.getRange(rowNum, noteColIndex);
        cell.setValue(updatedNote);
        SpreadsheetApp.flush();
        if (cell.getValues()[0][0] !== updatedNote) throw new Error('DRIVE_NOTE_READBACK_FAILED');
        item.trashed = true;
        trashedCount++;
      }
      if (scanned.length < 100) scanned.push(item);
    };

    refs.forEach(processRow);

    return {
      dry_run: dryRun,
      retention_days: retentionDays,
      checked_at: todayIso,
      eligible_count: eligibleCount,
      trashed_count: trashedCount,
      already_trashed_count: alreadyTrashedCount,
      skipped_outside_root_count: skippedOutsideRoot,
      errors_count: errorsCount,
      items: scanned
    };
  } finally {
    lock.releaseLock();
  }
}

function kkApiCleanupExpiredDriveFolders_(payload) {
  const p = payload || {};
  return kkCleanupExpiredCustomerDriveFolders_({
    dry_run: p.dry_run !== false,
    retention_days: p.retention_days
  });
}

function kkCleanupExpiredCustomerDriveFolders() {
  const ui = SpreadsheetApp.getUi();
  const preview = kkCleanupExpiredCustomerDriveFolders_({ dry_run: true });
  if (!preview.eligible_count) {
    ui.alert('No customer Drive folders older than ' + preview.retention_days + ' days found.');
    return;
  }
  const resp = ui.alert(
    'Move ' + preview.eligible_count + ' expired Drive folders to Trash?',
    'พบโฟลเดอร์ลูกค้าครบ ' + preview.retention_days + ' วันจำนวน ' + preview.eligible_count + ' โฟลเดอร์ ต้องการย้ายลงถังขยะ Google Drive (Trash) เลยไหม?',
    ui.ButtonSet.YES_NO
  );
  if (resp !== ui.Button.YES) return;
  const result = kkCleanupExpiredCustomerDriveFolders_({ dry_run: false });
  ui.alert(
    'Drive Retention Cleanup completed\n' +
    'Trashed folders: ' + result.trashed_count + '/' + result.eligible_count + '\n' +
    'Skipped outside root: ' + result.skipped_outside_root_count + '\n' +
    'Retention window: ' + result.retention_days + ' days'
  );
}

function kkCleanupExpiredCustomerDriveFoldersAuto() {
  kkCleanupExpiredCustomerDriveFolders_({ dry_run: false });
}

function kkInstallDailyDriveCleanupTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(function(t) { return t.getHandlerFunction() === 'kkCleanupExpiredCustomerDriveFoldersAuto'; })
    .forEach(function(t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('kkCleanupExpiredCustomerDriveFoldersAuto')
    .timeBased()
    .everyDays(1)
    .atHour(4)
    .create();
  kkSafeAlert_('Installed daily 31-day Drive retention cleanup trigger at around 04:00.');
}

function kkSetCustomerDriveRootFolderId() {
  const ui = SpreadsheetApp.getUi();
  const resp = ui.prompt(
    'Set Customer Drive Root Folder ID',
    'Paste the Google Drive root folder ID or folder URL where customer photo/video folders will be created:',
    ui.ButtonSet.OK_CANCEL
  );
  if (resp.getSelectedButton() !== ui.Button.OK) return;
  const folderId = kkExtractDriveFolderId_(resp.getResponseText());
  if (!folderId) throw new Error('Folder ID is blank');
  PropertiesService.getScriptProperties().setProperty('KK_CUSTOMER_DRIVE_ROOT_FOLDER_ID', folderId);
  ui.alert('Saved KK_CUSTOMER_DRIVE_ROOT_FOLDER_ID:\n' + folderId + '\n\nNext step: run KK Admin > CRM: Authorize Drive Access once (and install Daily Drive Cleanup Trigger if desired).');
}

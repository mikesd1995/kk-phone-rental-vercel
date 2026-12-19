'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const CODE_GS = fs.readFileSync(path.join(ROOT, 'apps-script/Code.gs'), 'utf8');
const ADMIN_HTML = fs.readFileSync(path.join(ROOT, 'admin/index.html'), 'utf8');
const ADMIN_JS = fs.readFileSync(path.join(ROOT, 'admin/admin.js'), 'utf8');

function extractFunction(src, name) {
  const marker = 'function ' + name + '(';
  const start = src.indexOf(marker);
  assert.ok(start >= 0, 'Missing function ' + name);
  const nextFn = src.indexOf('\nfunction ', start + marker.length);
  return nextFn > start ? src.slice(start, nextFn) : src.slice(start);
}

function buildDriveHarness(options = {}) {
  const propsStore = Object.assign({
    KK_CUSTOMER_DRIVE_ROOT_FOLDER_ID: 'ROOT_CUST_FOLDER_01'
  }, options.props || {});

  const folders = new Map();
  let folderSeq = 0;

  function makeFolder({ id, name, parentIds = [], lastUpdated = new Date('2026-11-01T00:00:00Z'), files = [], trashed = false }) {
    const f = {
      id,
      name,
      parentIds: [...parentIds],
      lastUpdated,
      files,
      trashed,
      sharing: null,
      getId() { return this.id; },
      getName() { return this.name; },
      getLastUpdated() { return this.lastUpdated; },
      isTrashed() { return this.trashed; },
      setTrashed(flag) { this.trashed = Boolean(flag); },
      setSharing(access, perm) { this.sharing = { access, perm }; },
      getParents() {
        let idx = 0;
        const list = this.parentIds.map(pid => ({ getId: () => pid }));
        return { hasNext: () => idx < list.length, next: () => list[idx++] };
      },
      getFiles() {
        let idx = 0;
        const list = this.files;
        return { hasNext: () => idx < list.length, next: () => list[idx++] };
      },
      getFolders() {
        return { hasNext: () => false, next: () => null };
      },
      createFolder(childName) {
        folderSeq += 1;
        const child = makeFolder({
          id: 'SUB_FOLDER_' + folderSeq,
          name: childName,
          parentIds: [this.id],
          lastUpdated: new Date('2026-12-16T00:00:00Z')
        });
        folders.set(child.id, child);
        return child;
      }
    };
    folders.set(id, f);
    return f;
  }

  makeFolder({ id: 'ROOT_CUST_FOLDER_01', name: 'KK Customer Files Root', parentIds: [] });
  (options.seedFolders || []).forEach(spec => makeFolder(spec));

  const ARCHIVE_HEADERS = [
    'archived_at', 'source_row', 'event_name', 'event_date', 'venue', 'customer_key',
    'booking_id', 'created_at', 'booking_status', 'event_id', 'customer_name',
    'customer_contact', 'customer_phone', 'channel', 'package_type', 'phone_asset_id',
    'lens_asset_id', 'pickup_time', 'return_time', 'payment_status', 'amount_received',
    'return_status', 'file_transfer_status', 'drive_link', 'damage_fee', 'staff_note'
  ];
  const archiveHeaders = options.archiveHeaders || ARCHIVE_HEADERS;
  const masterRows = (options.masterRows || []).map(r => r.slice());
  const archiveRows = (options.archiveRows || []).map(r => r.slice());
  const eventsById = options.eventsById || {
    'EVT-20261216-SIAM': { event_id: 'EVT-20261216-SIAM', event_name: 'รักแห่งสยาม The Musical', event_date: '2026-12-16' }
  };

  function makeSheet(rows, startRow, headerRow) {
    return {
      getLastRow() { return rows.length ? startRow + rows.length - 1 : startRow - 1; },
      getLastColumn() { return headerRow ? headerRow.length : 20; },
      getRange(r, c, numRows = 1, numCols = 1) {
        return {
          getValues() {
            const out = [];
            for (let i = 0; i < numRows; i++) {
              const currRow = r + i;
              const row = (headerRow && currRow === 1) ? headerRow : (rows[currRow - startRow] || []);
              out.push(row.slice(c - 1, c - 1 + numCols));
            }
            return out;
          },
          setValues(vals) {
            for (let i = 0; i < vals.length; i++) {
              const idx = r - startRow + i;
              if (!rows[idx]) rows[idx] = [];
              for (let j = 0; j < vals[i].length; j++) rows[idx][c - 1 + j] = vals[i][j];
            }
          },
          setValue(val) {
            const idx = r - startRow;
            if (!rows[idx]) rows[idx] = [];
            rows[idx][c - 1] = val;
          }
        };
      }
    };
  }

  const masterSheet = makeSheet(masterRows, 5, null);
  const archiveSheet = makeSheet(archiveRows, 2, archiveHeaders);
  let lockReleases = 0;

  const ctx = vm.createContext({
    KK: { bookings: '00_Master_Booking', events: '01_Events', bookingArchive: '12_Booking_Archive' },
    KK_DEFAULT_DRIVE_RETENTION_DAYS: 31,
    KK_DEFAULT_POSTER_FOLDER_ID: (CODE_GS.match(/const KK_DEFAULT_POSTER_FOLDER_ID = '([^']+)'/) || [])[1],
    KK_DEFAULT_CUSTOMER_DRIVE_ROOT_FOLDER_ID: (CODE_GS.match(/const KK_DEFAULT_CUSTOMER_DRIVE_ROOT_FOLDER_ID = '([^']+)'/) || [])[1],
    Logger: { log() {} },
    SpreadsheetApp: { flush() {} },
    PropertiesService: {
      getScriptProperties() {
        return {
          getProperty(k) { return Object.prototype.hasOwnProperty.call(propsStore, k) ? propsStore[k] : ''; },
          setProperty(k, v) { propsStore[k] = String(v); }
        };
      }
    },
    DriveApp: {
      Access: { ANYONE_WITH_LINK: 'ANYONE_WITH_LINK', PRIVATE: 'PRIVATE' },
      Permission: { VIEW: 'VIEW', EDIT: 'EDIT' },
      getFolderById(id) {
        if (!folders.has(id)) throw new Error('Folder not found: ' + id);
        return folders.get(id);
      }
    },
    kkAcquireDocumentLock_() {
      return { releaseLock() { lockReleases += 1; } };
    },
    kkSheet_(name) {
      if (name === '00_Master_Booking') return masterSheet;
      if (name === '12_Booking_Archive') return archiveSheet;
      throw new Error('Unknown sheet: ' + name);
    },
    kkSheetExists_(name) {
      return name === '12_Booking_Archive' ? archiveRows.length > 0 : true;
    },
    kkGetValues_(name) {
      if (name === '00_Master_Booking') return masterRows.map(r => r.slice());
      if (name === '01_Events') return Object.values(eventsById).map(e => [e.event_id, e.event_name, e.event_date]);
      return [];
    },
    kkGetEventById_(id) {
      if (!eventsById[id]) throw new Error('Event not found: ' + id);
      return eventsById[id];
    },
    kkFindBookingRow_(rowNum, bookingId) {
      const id = String(bookingId || '').trim();
      if (id) {
        const idx = masterRows.findIndex(r => String(r[0] || '').trim() === id);
        if (idx >= 0) return idx + 5;
      }
      return Number(rowNum);
    },
    kkApiDate_(d) {
      const dt = new Date(d);
      return dt.toISOString().slice(0, 10);
    },
    kkDateObj_(v) {
      if (v instanceof Date) return new Date(v.getTime());
      const m = String(v || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (!m) throw new Error('Invalid date: ' + v);
      return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    }
  });

  const neededFns = [
    'kkExtractDriveFolderId_',
    'kkBookingRequestMarker_',
    'kkBookingNoteWithRequest_',
    'kkBookingRequestIdFromNote_',
    'kkBookingTemplateIdFromNote_',
    'kkBookingQuotedPriceFromNote_',
    'kkBookingNoteWithTemplate_',
    'kkBookingDriveUploadedAtFromNote_',
    'kkBookingDriveCleanedAtFromNote_',
    'kkBookingHasPreCreatedDrive_',
    'kkBookingNoteWithDriveMeta_',
    'kkBookingNoteForUpdate_',
    'kkBookingNoteForDisplay_',
    'kkAssertCancellationSafety_',
    'kkPosterFolderId_',
    'kkCustomerDriveRootFolderId_',
    'kkIsStrictDriveUrl_',
    'kkCustomerDriveFolderName_',
    'kkIsDirectChildOfFolder_',
    'kkSyncBookingDriveMetaOnUpdate_',
    'kkDriveBookingReferences_',
    'kkClearCancelledPreCreatedDrive_',
    'kkCreateCustomerDriveFolder_',
    'kkTryAutoCreateBookingDriveFolder_',
    'kkApiCreateBookingDriveFolder_',
    'kkDriveFolderLatestFileDate_',
    'kkCleanupExpiredCustomerDriveFolders_'
  ];
  for (const name of neededFns) {
    vm.runInContext(extractFunction(CODE_GS, name), ctx, { filename: name + '.gs' });
  }

  return { ctx, folders, masterRows, archiveRows, propsStore, lockReleases: () => lockReleases };
}

test('kkApiCreateBookingDriveFolder_ creates read-only folder under root, tags preCreated, and is idempotent', () => {
  const row = [
    'BK-20261216-003', '2026-12-16', 'confirmed', 'EVT-20261216-SIAM', 'คุณมายด์ / VIP',
    'U' + 'a'.repeat(32), '0890000000', 'LINE', 'phone_lens_bundle', 'P-01', 'L-01',
    '18:00', '', 'unpaid', 0, '', '', '', 0, 'นัดรับหน้างาน'
  ];
  const h = buildDriveHarness({ masterRows: [row] });

  const first = h.ctx.kkApiCreateBookingDriveFolder_({ booking_id: 'BK-20261216-003' });
  assert.equal(first.reused, false);
  assert.equal(first.folder_name, 'คุณมายด์ VIP - BK-20261216-003 - รักแห่งสยาม The Musical');
  assert.equal(first.drive_link, 'https://drive.google.com/drive/folders/SUB_FOLDER_1');
  assert.equal(h.masterRows[0][17], first.drive_link);
  assert.match(h.masterRows[0][19], /\[KK_DRIVE_PRE:1\]/);
  assert.equal(h.ctx.kkBookingNoteForDisplay_(h.masterRows[0][19]), 'นัดรับหน้างาน');

  const createdFolder = h.folders.get('SUB_FOLDER_1');
  assert.deepEqual(createdFolder.sharing, { access: 'ANYONE_WITH_LINK', perm: 'VIEW' });

  // Second call must reuse existing link without creating a duplicate folder
  const second = h.ctx.kkApiCreateBookingDriveFolder_({ booking_id: 'BK-20261216-003' });
  assert.equal(second.reused, true);
  assert.equal(second.drive_link, first.drive_link);
  assert.equal(h.folders.has('SUB_FOLDER_2'), false);
  assert.equal(h.lockReleases(), 2);
});

test('kkAssertCancellationSafety_ allows cancelling pre-created empty Drive folder but still blocks real Drive links', () => {
  const h = buildDriveHarness();
  const baseRow = [
    'BK-20261216-010', '2026-12-16', 'confirmed', 'EVT-20261216-SIAM', 'Customer',
    'U' + 'a'.repeat(32), '', 'LINE', 'phone_only', 'P-01', '', '18:00', '',
    'unpaid', 0, '', '', 'https://drive.google.com/drive/folders/SUB_FOLDER_1', 0, ''
  ];

  // Manual Drive link without [KK_DRIVE_PRE:1] MUST block cancellation
  const manualNext = baseRow.slice();
  manualNext[2] = 'cancelled';
  assert.throws(() => h.ctx.kkAssertCancellationSafety_(baseRow, manualNext, false), /CANCEL_HANDOVER_EVIDENCE_REQUIRES_REVIEW/);

  // Auto-precreated empty Drive folder ([KK_DRIVE_PRE:1] with no [KK_DRIVE_UP:]) allows cancellation before handover
  const preRow = baseRow.slice();
  preRow[19] = 'note [KK_DRIVE_PRE:1]';
  const preNext = preRow.slice();
  preNext[2] = 'cancelled';
  assert.doesNotThrow(() => h.ctx.kkAssertCancellationSafety_(preRow, preNext, false));

  // Once marked uploaded ([KK_DRIVE_UP:...]), cancellation is blocked again
  const uploadedRow = baseRow.slice();
  uploadedRow[19] = 'note [KK_DRIVE_PRE:1] [KK_DRIVE_UP:2026-12-17]';
  const uploadedNext = uploadedRow.slice();
  uploadedNext[2] = 'cancelled';
  assert.throws(() => h.ctx.kkAssertCancellationSafety_(uploadedRow, uploadedNext, false), /CANCEL_HANDOVER_EVIDENCE_REQUIRES_REVIEW/);
});

test('kkSyncBookingDriveMetaOnUpdate_ stamps upload date and kkBookingNoteForUpdate_ strips forged client tags', () => {
  const h = buildDriveHarness();
  const current = [
    'BK-20261216-003', '2026-12-16', 'returned', 'EVT-20261216-SIAM', 'Mind',
    'U' + 'a'.repeat(32), '', 'LINE', 'phone_only', 'P-01', '', '18:00', '',
    'paid', 990, 'returned', '', 'https://drive.google.com/drive/folders/SUB_FOLDER_1', 0, 'ok [KK_DRIVE_PRE:1]'
  ];
  const next = current.slice();
  next[16] = 'uploaded';
  next[19] = h.ctx.kkBookingNoteForUpdate_('edited [KK_DRIVE_UP:2020-01-01] [KK_DRIVE_CLEANED:2020-01-02]', current[19]);
  assert.equal(h.ctx.kkBookingDriveUploadedAtFromNote_(next[19]), '');
  assert.equal(h.ctx.kkBookingDriveCleanedAtFromNote_(next[19]), '');
  assert.equal(h.ctx.kkBookingHasPreCreatedDrive_(next[19]), true);

  h.ctx.kkSyncBookingDriveMetaOnUpdate_(current, next, 'uploaded');
  assert.equal(h.ctx.kkBookingHasPreCreatedDrive_(next[19]), false);
  assert.match(h.ctx.kkBookingDriveUploadedAtFromNote_(next[19]), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(h.ctx.kkBookingNoteForDisplay_(next[19]), 'edited');
});

test('kkCleanupExpiredCustomerDriveFolders_ enforces 31-day upload-date window, root fence, dry-run, and archive support', () => {
  const h = buildDriveHarness({
    seedFolders: [
      // 1. Uploaded 32 days ago -> eligible for trash
      { id: 'FLD_EXPIRED_MASTER', name: 'Old Customer - BK-1', parentIds: ['ROOT_CUST_FOLDER_01'], lastUpdated: new Date('2026-11-10T00:00:00Z') },
      // 2. Event was 40 days ago, but uploaded only 20 days ago -> MUST NOT trash yet!
      { id: 'FLD_RECENT_UPLOAD', name: 'Late Upload - BK-2', parentIds: ['ROOT_CUST_FOLDER_01'], lastUpdated: new Date('2026-11-26T00:00:00Z') },
      // 3. Old folder OUTSIDE customer root (e.g. poster or personal folder) -> MUST SKIP!
      { id: 'FLD_OUTSIDE_ROOT', name: 'Poster Folder', parentIds: ['OTHER_ROOT_99'], lastUpdated: new Date('2026-10-01T00:00:00Z') },
      // 4. Archived row uploaded 35 days ago -> eligible for trash
      { id: 'FLD_EXPIRED_ARCHIVE', name: 'Archived Customer - BK-4', parentIds: ['ROOT_CUST_FOLDER_01'], lastUpdated: new Date('2026-11-05T00:00:00Z') }
    ],
    masterRows: [
      ['BK-1', '2026-11-10', 'completed', 'EVT-1', 'Old', '', '', 'LINE', 'phone_only', '', '', '', '', 'paid', 990, 'returned', 'uploaded', 'https://drive.google.com/drive/folders/FLD_EXPIRED_MASTER', 0, 'done [KK_DRIVE_UP:2026-11-14]'],
      ['BK-2', '2026-11-01', 'completed', 'EVT-1', 'RecentUp', '', '', 'LINE', 'phone_only', '', '', '', '', 'paid', 990, 'returned', 'uploaded', 'https://drive.google.com/drive/folders/FLD_RECENT_UPLOAD', 0, 'done [KK_DRIVE_UP:2026-11-26]'],
      ['BK-3', '2026-10-01', 'completed', 'EVT-1', 'Outside', '', '', 'LINE', 'phone_only', '', '', '', '', 'paid', 990, 'returned', 'uploaded', 'https://drive.google.com/drive/folders/FLD_OUTSIDE_ROOT', 0, 'done [KK_DRIVE_UP:2026-10-02]']
    ],
    archiveRows: [
      // 6 archive prefix cols + 20 booking cols
      ['2026-12-10', 5, 'Past Show', '2026-11-05', 'Impact', 'contact:u4',
        'BK-4', '2026-11-05', 'completed', 'EVT-OLD', 'Archived', '', '', 'LINE', 'phone_only', '', '', '', '', 'paid', 990, 'returned', 'uploaded', 'https://drive.google.com/drive/folders/FLD_EXPIRED_ARCHIVE', 0, 'arch [KK_DRIVE_UP:2026-11-10]']
    ]
  });

  // Dry run must preview 2 eligible, skip 1 outside root, and trash 0
  const dry = h.ctx.kkCleanupExpiredCustomerDriveFolders_({ dry_run: true, retention_days: 10, now: '2026-12-16T10:00:00Z' });
  assert.equal(dry.retention_days, 30, 'retention_days must clamp to >= 30');
  assert.equal(dry.eligible_count, 2);
  assert.equal(dry.trashed_count, 0);
  assert.equal(dry.skipped_outside_root_count, 1);
  assert.equal(h.folders.get('FLD_EXPIRED_MASTER').isTrashed(), false);
  assert.equal(h.folders.get('FLD_EXPIRED_ARCHIVE').isTrashed(), false);

  // Live run with default 31 days
  const live = h.ctx.kkCleanupExpiredCustomerDriveFolders_({ dry_run: false, now: '2026-12-16T10:00:00Z' });
  assert.equal(live.retention_days, 31);
  assert.equal(live.eligible_count, 2);
  assert.equal(live.trashed_count, 2);
  assert.equal(live.skipped_outside_root_count, 1);
  assert.equal(h.folders.get('FLD_EXPIRED_MASTER').isTrashed(), true);
  assert.equal(h.folders.get('FLD_EXPIRED_ARCHIVE').isTrashed(), true);
  assert.equal(h.folders.get('FLD_RECENT_UPLOAD').isTrashed(), false);
  assert.equal(h.folders.get('FLD_OUTSIDE_ROOT').isTrashed(), false);
  assert.match(h.masterRows[0][19], /\[KK_DRIVE_CLEANED:2026-12-16\]/);
  assert.match(h.archiveRows[0][25], /\[KK_DRIVE_CLEANED:2026-12-16\]/);

  // Re-run must be idempotent (0 eligible)
  const rerun = h.ctx.kkCleanupExpiredCustomerDriveFolders_({ dry_run: false, now: '2026-12-16T12:00:00Z' });
  assert.equal(rerun.eligible_count, 0);
  assert.equal(rerun.trashed_count, 0);
});

test('kkBookingNoteWithTemplate_ strips forged Drive tags on create and kkClearCancelledPreCreatedDrive_ cleans empty cancelled folders', () => {
  const h = buildDriveHarness({
    seedFolders: [
      { id: 'EMPTY_PRE_1', name: 'Cancel Me - BK-99', parentIds: ['ROOT_CUST_FOLDER_01'], files: [] }
    ]
  });
  const createdNote = h.ctx.kkBookingNoteWithTemplate_('hello [KK_DRIVE_UP:2020-01-01] [KK_DRIVE_PRE:1] [KK_DRIVE_CLEANED:2020-01-02]', 'TPL-X300-200', 990);
  assert.equal(h.ctx.kkBookingDriveUploadedAtFromNote_(createdNote), '');
  assert.equal(h.ctx.kkBookingDriveCleanedAtFromNote_(createdNote), '');
  assert.equal(h.ctx.kkBookingHasPreCreatedDrive_(createdNote), false);
  assert.match(createdNote, /\[KK_TEMPLATE:TPL-X300-200\]/);

  const current = [
    'BK-99', '2026-12-16', 'confirmed', 'EVT-20261216-SIAM', 'Cancel Me',
    'U' + 'a'.repeat(32), '', 'LINE', 'phone_only', 'P-01', '', '18:00', '',
    'unpaid', 0, '', '', 'https://drive.google.com/drive/folders/EMPTY_PRE_1', 0, 'remark [KK_DRIVE_PRE:1]'
  ];
  const next = current.slice();
  next[2] = 'cancelled';
  h.masterRows.push(current.slice());
  const cleanup = h.ctx.kkClearCancelledPreCreatedDrive_(current, next, 'cancelled');
  assert.equal(next[17], current[17], 'preserve the reference until Drive confirms trash');
  assert.equal(h.ctx.kkBookingHasPreCreatedDrive_(next[19]), true);
  const folder = h.folders.get('EMPTY_PRE_1');
  assert.equal(folder.isTrashed(), false, 'no Drive side effect during validation');
  assert.throws(() => cleanup(current), /CANCEL_DRIVE_READBACK_FAILED/);
  assert.equal(folder.isTrashed(), false);
  h.masterRows[0] = next.slice();
  h.masterRows.push([...current]);
  assert.equal(cleanup(h.masterRows[0]),'REVIEW_REQUIRED');
  assert.equal(folder.isTrashed(), false, 'a second reference must block cleanup');
  h.masterRows.pop();
  folder.files.push({});
  assert.equal(cleanup(h.masterRows[0]),'REVIEW_REQUIRED');
  assert.equal(folder.isTrashed(), false, 'a file added after validation must be safe');
  folder.files.length = 0;
  const trash = folder.setTrashed;
  for (const failed of [() => {}, () => { throw Error('Drive offline'); }]) {
    folder.setTrashed = failed;
    assert.equal(cleanup(h.masterRows[0]),'REVIEW_REQUIRED');
    assert.equal(folder.isTrashed(), false);
    assert.equal(h.masterRows[0][17], current[17]);
    assert.equal(h.ctx.kkBookingHasPreCreatedDrive_(h.masterRows[0][19]), true);
  }
  folder.setTrashed = trash;
  assert.equal(cleanup(h.masterRows[0]),'TRASHED');
  assert.equal(folder.isTrashed(), true);
  assert.equal(h.masterRows[0][17], '');
  assert.equal(h.ctx.kkBookingHasPreCreatedDrive_(h.masterRows[0][19]), false);
  assert.equal(h.masterRows[0][19], 'remark');
});

test('Admin UI wires Auto-Create Drive Folder, Copy Folder Name, /portal/ message link, and 31-day Drive cleanup buttons', () => {
  assert.match(ADMIN_HTML, /id="editCreateDriveFolderBtn"/);
  assert.match(ADMIN_HTML, /id="editCopyFolderNameBtn"/);
  assert.match(ADMIN_HTML, /id="adminDriveScanDryRunBtn"/);
  assert.match(ADMIN_HTML, /id="adminDriveCleanupRunBtn"/);
  assert.match(ADMIN_JS, /api\("createBookingDriveFolder"/);
  assert.match(ADMIN_JS, /api\("cleanupExpiredDriveFolders"/);
  assert.match(ADMIN_JS, /meta\[name="kk-site-origin"\]/);
  assert.match(ADMIN_JS, /\$\{siteOrigin\}\/portal\//);
  assert.doesNotMatch(ADMIN_JS, /showNotice\([^)]+,\s*"err"\)/);
  const fallbackSrc = fs.readFileSync(path.join(ROOT, 'server/admin-sheet-fallback.js'), 'utf8');
  assert.match(fallbackSrc, /DRIVE_PRE\|DRIVE_UP\|DRIVE_CLEANED/);
  assert.match(fallbackSrc, /drive_uploaded_at:extractDriveTagDate/);
  assert.match(ADMIN_HTML, /https:\/\/drive\.google\.com\/drive\/folders\/1m6sOf1vl6l_tHscb-tNkTUjlEy82ELHl/);
  assert.match(ADMIN_HTML, /https:\/\/drive\.google\.com\/drive\/folders\/1aSnHwW-ni61Lp-07LQrIwmB_SMbJ-BJR/);
});

test('AG-30 — Canonical Drive folder IDs default to owner-approved Poster & Customer folders and still allow Script Property override', () => {
  const withDefaults = buildDriveHarness({
    props: { KK_POSTER_FOLDER_ID: '', KK_CUSTOMER_DRIVE_ROOT_FOLDER_ID: '' }
  });
  assert.equal(withDefaults.ctx.kkPosterFolderId_(), '1m6sOf1vl6l_tHscb-tNkTUjlEy82ELHl');
  assert.equal(withDefaults.ctx.kkCustomerDriveRootFolderId_(), '1aSnHwW-ni61Lp-07LQrIwmB_SMbJ-BJR');

  const withOverrides = buildDriveHarness({
    props: { KK_POSTER_FOLDER_ID: 'CUSTOM_POSTER_99', KK_CUSTOMER_DRIVE_ROOT_FOLDER_ID: 'CUSTOM_CUST_99' }
  });
  assert.equal(withOverrides.ctx.kkPosterFolderId_(), 'CUSTOM_POSTER_99');
  assert.equal(withOverrides.ctx.kkCustomerDriveRootFolderId_(), 'CUSTOM_CUST_99');
});

test('retention refuses a fresh upload, an incomplete scan, shared folders and unverified archive status', () => {
  const url = 'https://drive.google.com/drive/folders/FLD_GUARD';
  const row = Array(20).fill('');
  Object.assign(row, {0:'BK-1',2:'completed',3:'EVT-1',17:url,19:'[KK_DRIVE_UP:2026-09-01]'});
  const options = {masterRows:[row],seedFolders:[{id:'FLD_GUARD',name:'Guard',parentIds:['ROOT_CUST_FOLDER_01']}]};
  const h = buildDriveHarness(options);
  const folder = h.folders.get('FLD_GUARD');
  const check = () => h.ctx.kkCleanupExpiredCustomerDriveFolders_({dry_run:false,now:'2026-12-16T12:00:00Z'});
  folder.files.push({getLastUpdated:()=>new Date('2026-12-15T00:00:00Z')});
  assert.equal(check().eligible_count,0);
  folder.files[0]={getLastUpdated(){throw new Error('unreadable')}};
  assert.equal(check().errors_count,1);
  folder.files=Array(201).fill({getLastUpdated:()=>new Date('2026-10-01T00:00:00Z')});
  assert.equal(check().errors_count,1);
  folder.files=[];
  h.masterRows.push(Object.assign(row.slice(),{0:'BK-2',2:'confirmed'}));
  assert.equal(check().eligible_count,0);
  h.masterRows.pop();
  h.archiveRows.push([...Array(6).fill(''),...Object.assign(row.slice(),{0:'BK-3',2:'pending'})]);
  assert.equal(check().eligible_count,0);
  h.masterRows.pop();
  assert.equal(check().eligible_count,0);
  assert.equal(folder.isTrashed(),false);
  const drift=buildDriveHarness({...options,archiveRows:[row],archiveHeaders:['booking_id','drive_link','staff_note']});
  assert.throws(()=>drift.ctx.kkCleanupExpiredCustomerDriveFolders_({dry_run:false}),/DRIVE_ARCHIVE_HEADER_UNVERIFIED/);
  assert.equal(drift.folders.get('FLD_GUARD').isTrashed(),false);
});

test('retention re-reads all owners and retention inputs after the last Drive traversal', () => {
  const url = 'https://drive.google.com/drive/folders/REF_GUARD_2026';
  const row = Object.assign(Array(20).fill(''), {0:'BK-1',2:'completed',3:'EVT-1',17:url,19:'[KK_DRIVE_UP:2026-09-01]'});
  for (const point of [1,2]) for (const change of ['master','archive','event','date','days','root','identity','link','note']) {
    const events = {'EVT-1':{event_id:'EVT-1',event_date:'2026-09-01'}};
    const h=buildDriveHarness({masterRows:[row],eventsById:events,
      seedFolders:[{id:'REF_GUARD_2026',name:'test',parentIds:['ROOT_CUST_FOLDER_01']}]});
    const folder=h.folders.get('REF_GUARD_2026');
    let reads=0;
    folder.getLastUpdated=function() {
      if (++reads === point) {
        const shared=Object.assign(row.slice(),{0:'BK-2',2:'confirmed'});
        if (change==='master') h.masterRows.push(shared);
        if (change==='archive') h.archiveRows.push([...Array(6).fill(''),...shared]);
        if (change==='event') h.masterRows[0][3]='EVT-NEW';
        if (change==='date') events['EVT-1'].event_date='2026-12-16';
        if (change==='days') h.propsStore.KK_DRIVE_RETENTION_DAYS='180';
        if (change==='root') h.propsStore.KK_CUSTOMER_DRIVE_ROOT_FOLDER_ID='OTHER_ROOT';
        if (change==='identity') h.masterRows[0][0]='BK-REPLACED';
        if (change==='link') h.masterRows[0][17]='';
        if (change==='note') h.masterRows[0][19]='new note';
      }
      return this.lastUpdated;
    };
    const r=h.ctx.kkCleanupExpiredCustomerDriveFolders_({dry_run:false,now:'2026-12-16T12:00:00Z'});
    assert.equal(r.trashed_count,0,change+' at '+point);
    assert.equal(folder.isTrashed(),false,change);
    assert.equal(r.errors_count,1,change);
    assert.doesNotMatch(h.masterRows[0][19],/DRIVE_CLEANED/);
  }
});

test('retention reopens the folder after slow sheet reads and checks the final Drive state', () => {
  const id='REF_DRIVE_2026';
  const link='https://drive.google.com/drive/folders/'+id;
  const note='[KK_DRIVE_UP:2026-09-01]';
  for (const change of ['moved','uploaded','wrong-folder','read-failed','trashed']) {
    const row=Object.assign(Array(20).fill(''),{0:'BK-1',2:'completed',3:'EVT-1',17:link,19:note});
    const h=buildDriveHarness({masterRows:[row],eventsById:{'EVT-1':{event_id:'EVT-1',event_date:'2026-09-01'}},
      seedFolders:[{id,name:'old',parentIds:['ROOT_CUST_FOLDER_01']}]});
    const folder=h.folders.get(id);
    const read=h.ctx.kkGetValues_;
    let eventReads=0, trashCalls=0;
    folder.setTrashed=flag=>{trashCalls++;folder.trashed=flag;};
    h.ctx.kkGetValues_=function(name,...args){
      const result=read(name,...args);
      if(name==='01_Events' && ++eventReads===2) {
        if(change==='moved')folder.parentIds=['OTHER_ROOT'];
        if(change==='uploaded')folder.files.push({getLastUpdated:()=>new Date('2026-12-16T00:00:00Z')});
        if(change==='wrong-folder')h.folders.set(id,{...folder,getId:()=> 'OTHER_FOLDER'});
        if(change==='read-failed')folder.getFiles=()=>{throw Error('Drive unavailable');};
        if(change==='trashed')folder.trashed=true;
      }
      return result;
    };
    const result=h.ctx.kkCleanupExpiredCustomerDriveFolders_({dry_run:false,now:'2026-12-16T10:00:00Z'});
    assert.equal(eventReads,2,change);
    assert.equal(trashCalls,0,change);
    assert.equal(result.trashed_count,0,change);
    assert.equal(result.errors_count,1,change);
    assert.equal(h.masterRows[0][19],note,change);
  }
});

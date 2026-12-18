/* KK Phone Rental — Unified Ops Hub Sites (Authenticated Read-Only Control Plane)
 * Strict boundary: NO auto-merge, NO auto-deploy, NO auto-production write, NO storefront edits.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else factory().mount(root.document, root);
})(typeof window === 'undefined' ? globalThis : window, function () {
  'use strict';

  const AUTH_URL = '/api/kk-admin-auth';
  const HUB_SNAPSHOT_URL = '/api/kk-admin?action=opsHubSnapshot';
  const HUB_RECORD_URL = '/api/kk-admin?action=opsHubRecord';
  const HUB_ULTRADEEP_URL = '/api/kk-admin?action=opsHubUltraDeepScan';
  const OPS_SNAPSHOT_URL = '/api/kk-admin?action=operationsSnapshot';
  const LOCAL_STORAGE_KEY = 'kk_ops_hub_local_drafts_v1';
  const MAX_SNAPSHOT_AGE_MS = 180000;

  const ACTIVE_BOOKING_STATUSES = new Set(['pending', 'confirmed', 'prepared', 'picked_up', 'returned', 'uploaded']);
  const CLOSED_BOOKING_STATUSES = new Set(['completed', 'complete', 'cancelled', 'canceled', 'no_show', 'rejected', 'closed']);
  const SAFE_OWNER_LOCKS = new Set(['SEEN_CORE', 'REOPENED']);

  const STATUS_META = {
    passed: { label: 'ผ่านแล้ว', desc: 'ตรวจผ่านตามเกณฑ์ Safety Gate แล้ว' },
    checking: { label: 'กำลังตรวจ', desc: 'อยู่ระหว่างตรวจติดตามหรือดำเนินการ' },
    blocked: { label: 'ติดปัญหา', desc: 'พบปัญหา/HOLD ห้ามข้าม Safety Gate' },
    awaiting_evidence: { label: 'รอหลักฐาน', desc: 'รอลิงก์หลักฐานหรืออนุมัติจาก Owner' }
  };

  const CATEGORY_LABELS = {
    tech_backlog: 'งานฝ่ายเทคนิค',
    release_gate: 'ตรวจ Release Gate',
    booking_ops: 'ติดตามบุกกิ้ง',
    storefront_qa: 'ตรวจงานหน้าบ้าน',
    event_scanner: 'สแกนอีเวนต์ใหม่',
    competitor_pricing: 'ติดตามราคาคู่แข่ง'
  };

  const PLATFORM_LABELS = {
    github: 'GitHub',
    vercel: 'Vercel',
    line: 'LINE',
    make: 'Make',
    telegram: 'Telegram',
    supabase: 'Supabase'
  };

  const SENSITIVE_PATTERN = /\b(?:0\d{8,9}|password|passwd|secret|token|api[_ -]?key|bearer\s+\S+|customer[_ -]?phone|customer[_ -]?name)\b/i;

  function cleanText(v, max = 500) {
    return String(v == null ? '' : v).trim().slice(0, max);
  }

  function safeHttpsUrl(raw) {
    const s = cleanText(raw, 1000);
    if (!s) return '';
    try {
      const u = new URL(s);
      return u.protocol === 'https:' ? u.href : '';
    } catch (_) {
      return '';
    }
  }

  function isoDate(v) {
    const s = cleanText(v, 40);
    let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (!m) {
      const dmy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
      if (dmy) m = [s, dmy[3], dmy[2], dmy[1]];
    }
    if (!m) return '';
    let y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (y > 2500) y -= 543;
    const dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return '';
    return String(y).padStart(4, '0') + '-' + String(mo).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  }

  function bangkokToday(now = new Date()) {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Bangkok',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(now);
    const p = Object.fromEntries(parts.filter(x => x.type !== 'literal').map(x => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}`;
  }

  function bangkokClock(rawOrDate = new Date()) {
    const dt = rawOrDate instanceof Date ? rawOrDate : new Date(rawOrDate);
    if (Number.isNaN(dt.getTime())) return cleanText(rawOrDate, 40) || '—';
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Bangkok',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(dt);
    const p = Object.fromEntries(parts.filter(x => x.type !== 'literal').map(x => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute} ICT`;
  }

  function daysBetween(dateA, dateB) {
    if (!dateA || !dateB) return null;
    const a = Date.parse(dateA + 'T00:00:00Z');
    const b = Date.parse(dateB + 'T00:00:00Z');
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    return Math.round((b - a) / 86400000);
  }

  function el(doc, tag, cls, textValue) {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (textValue !== undefined && textValue !== null) node.textContent = cleanText(textValue, 2000);
    return node;
  }

  function safeLink(doc, href, label, cls) {
    const safe = safeHttpsUrl(href);
    if (!safe) return el(doc, 'span', 'tiny', label || '—');
    const a = doc.createElement('a');
    a.href = safe;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    if (cls) a.className = cls;
    a.textContent = cleanText(label || safe, 140);
    return a;
  }

  function analyzeLiveOperations(source, now = new Date()) {
    const root = source && typeof source === 'object' ? source : null;
    if (!root || root.ok === false) {
      return { ok: false, error: 'LIVE_SNAPSHOT_UNAVAILABLE', meta: { fresh: false, viaPublic: true, locksAvailable: false }, records: [], summary: null };
    }
    const d = root.data && typeof root.data === 'object' ? root.data : root;
    if (d.projection_version !== 'kk-admin-ops-projection-v1') {
      return { ok: false, error: 'OPS_PROJECTION_REQUIRED', meta: { fresh: false, viaPublic: true, locksAvailable: false }, records: [], summary: null };
    }
    const required = ['events', 'web_ready', 'web_packages', 'bookings'];
    if (required.some(k => !Array.isArray(d[k]))) {
      return { ok: false, error: 'SOURCE_INCOMPLETE', meta: { fresh: false, viaPublic: true, locksAvailable: false }, records: [], summary: null };
    }

    const sourceTime = cleanText(d.generated_at, 60);
    const localBangkok = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(sourceTime);
    const fetchedMs = Date.parse(localBangkok ? sourceTime + '+07:00' : sourceTime);
    const fresh = Number.isFinite(fetchedMs) && fetchedMs <= now.getTime() + 15000 && (now.getTime() - fetchedMs) <= MAX_SNAPSHOT_AGE_MS;
    const reader = cleanText(d.fallback_reader || '', 60).toLowerCase();
    const srcLabel = cleanText(d.snapshot_source || '', 60).toLowerCase();
    const viaPublic = reader.includes('public') || reader.includes('gviz') || srcLabel.includes('public') || srcLabel.includes('gviz');
    const locksAvailable = Array.isArray(d.visibility_locks);

    const coreMap = new Map();
    for (const ev of d.events) {
      const id = cleanText(ev.event_id, 120);
      if (id) coreMap.set(id, ev);
    }

    const lockMap = new Map();
    if (locksAvailable) {
      for (const lk of d.visibility_locks) {
        const id = cleanText(lk.event_id, 120);
        if (id) lockMap.set(id, cleanText(lk.lock_state, 40).toUpperCase() || 'UNKNOWN');
      }
    }

    const pkgByEvent = new Map();
    for (const pk of d.web_packages) {
      const id = cleanText(pk.event_id, 120);
      if (!id) continue;
      if (!pkgByEvent.has(id)) pkgByEvent.set(id, []);
      pkgByEvent.get(id).push(pk);
    }

    const bookingByEvent = new Map();
    const seenBookingIds = new Set();
    let orphanBookings = 0;
    let unknownStatusBookings = 0;

    for (const bk of d.bookings) {
      const evId = cleanText(bk.event_id, 120);
      const bkId = cleanText(bk.booking_id, 160);
      const st = cleanText(bk.booking_status, 40).toLowerCase();
      if (!evId || !coreMap.has(evId)) orphanBookings += 1;
      if (!evId) continue;
      const entry = bookingByEvent.get(evId) || { active: 0, total: 0, invalid: false };
      if (!bkId || seenBookingIds.has(bkId)) {
        entry.invalid = true;
      } else {
        seenBookingIds.add(bkId);
      }
      if (ACTIVE_BOOKING_STATUSES.has(st)) {
        entry.active += 1;
        entry.total += 1;
      } else if (CLOSED_BOOKING_STATUSES.has(st)) {
        entry.total += 1;
      } else {
        entry.invalid = true;
        unknownStatusBookings += 1;
      }
      bookingByEvent.set(evId, entry);
    }

    const today = bangkokToday(now);
    const records = [];
    let visibleCount = 0;
    let thumIoVisibleCount = 0;
    let totalActiveBookings = 0;
    let safeLockCount = 0;
    let holdLockCount = 0;
    let upcoming30dCount = 0;
    let storefrontIssuesCount = 0;

    for (const row of d.web_ready) {
      const id = cleanText(row.event_id, 120);
      if (!id) continue;
      const core = coreMap.get(id) || null;
      const action = cleanText(row.action_for_web, 40).toLowerCase() || 'unknown';
      const isVisible = action === 'show' || action === 'show_full';
      const dateStr = isoDate(row.event_date || (core && core.event_date));
      const diffDays = daysBetween(today, dateStr);
      const isUpcoming30d = diffDays !== null && diffDays >= 0 && diffDays <= 30;
      const poster = cleanText(row.poster_image_url, 1200);
      const isThumIo = /thum\.io/i.test(poster);
      const hasValidPoster = Boolean(safeHttpsUrl(poster)) && !isThumIo;

      const lockState = locksAvailable ? (lockMap.get(id) || 'UNKNOWN') : 'UNKNOWN';
      const lockSafe = SAFE_OWNER_LOCKS.has(lockState);

      const bk = bookingByEvent.get(id) || { active: 0, total: 0, invalid: false };
      const activeBookings = bk.invalid ? null : bk.active;

      const pkgs = pkgByEvent.get(id) || [];
      const phonePkg = pkgs.find(p => cleanText(p.package_type, 40) === 'phone_only');
      const bundlePkg = pkgs.find(p => cleanText(p.package_type, 40) === 'phone_lens_bundle');
      const phonePrice = phonePkg && Number.isFinite(Number(phonePkg.price)) ? Number(phonePkg.price) : null;
      const bundlePrice = bundlePkg && Number.isFinite(Number(bundlePkg.price)) ? Number(bundlePkg.price) : null;
      const phoneCount = Number.isInteger(Number(row.available_phone_count)) && Number(row.available_phone_count) >= 0 ? Number(row.available_phone_count) : null;

      const gateReasons = [];
      const qaIssues = [];
      if (!fresh) gateReasons.push('Snapshot ไม่สด (>3 นาที)');
      if (viaPublic) gateReasons.push('แหล่งข้อมูลไม่ใช่ Private Reader');
      if (!core) {
        gateReasons.push('Orphan ใน 08_Web_Ready (ไม่พบใน 01_Events)');
        qaIssues.push('Orphan Web Ready');
      }
      if (!lockSafe) gateReasons.push(locksAvailable ? `Owner Lock = ${lockState}` : 'ไม่มีหลักฐาน Owner Locks');
      if (activeBookings === null) {
        gateReasons.push('Booking integrity ไม่ครบ/ซ้ำ/สถานะไม่รู้จัก');
      } else if (activeBookings > 0) {
        gateReasons.push(`มี Active Booking ${activeBookings} รายการ`);
      }
      if (isVisible && isThumIo) qaIssues.push('ใช้ภาพ thum.io แทนโปสเตอร์จริง');
      if (isVisible && !poster) qaIssues.push('ไม่มีลิงก์โปสเตอร์');
      if (isVisible && phoneCount === 0 && action === 'show') qaIssues.push('เปิดแสดงแต่ available_phone_count = 0');
      if (isVisible && (phonePrice === null || bundlePrice === null)) qaIssues.push('ราคาแพ็กเกจไม่ครบ');
      if (core && core.active_on_web === false && isVisible) {
        qaIssues.push('Core active_on_web=false แต่ Web Ready แสดงผล');
        gateReasons.push('Core กับ 08_Web_Ready ไม่ตรงกัน');
      }

      if (isVisible) visibleCount += 1;
      if (isVisible && isThumIo) thumIoVisibleCount += 1;
      if (activeBookings !== null) totalActiveBookings += activeBookings;
      if (lockSafe) safeLockCount += 1;
      else holdLockCount += 1;
      if (isUpcoming30d) upcoming30dCount += 1;
      if (qaIssues.length) storefrontIssuesCount += 1;

      records.push({
        event_id: id,
        event_name: cleanText(row.event_name || (core && core.event_name) || id, 180),
        event_date: dateStr,
        venue: cleanText(row.venue, 140),
        web_action: action,
        is_visible: isVisible,
        is_upcoming_30d: isUpcoming30d,
        poster_ok: hasValidPoster,
        poster_thum_io: isThumIo,
        phone_price: phonePrice,
        bundle_price: bundlePrice,
        phone_count: phoneCount,
        lock_state: lockState,
        lock_safe: lockSafe,
        active_bookings: activeBookings,
        gate_pass: gateReasons.length === 0,
        gate_reasons: gateReasons,
        qa_issues: qaIssues
      });
    }

    records.sort((a, b) => (a.event_date || '9999-99-99').localeCompare(b.event_date || '9999-99-99'));

    return {
      ok: true,
      error: '',
      meta: {
        generated_at: sourceTime,
        fresh,
        viaPublic,
        locksAvailable,
        source: srcLabel || reader || 'private-reader'
      },
      records,
      summary: {
        total_events: d.events.length,
        web_ready_count: records.length,
        visible_count: visibleCount,
        thum_io_visible: thumIoVisibleCount,
        active_bookings: totalActiveBookings,
        orphan_bookings: orphanBookings,
        unknown_status_bookings: unknownStatusBookings,
        safe_locks: safeLockCount,
        hold_locks: holdLockCount,
        upcoming_30d: upcoming30dCount,
        storefront_issues: storefrontIssuesCount
      }
    };
  }

  function computePriceDelta(kkPrice, competitorPrice) {
    const kk = Number(kkPrice);
    const comp = Number(competitorPrice);
    if (!Number.isFinite(kk) || !Number.isFinite(comp) || kkPrice === null || competitorPrice === null) return null;
    return comp - kk;
  }

  function applyLiveSignalsToItems(baseItems, liveAnalysis, localDrafts) {
    const items = (Array.isArray(baseItems) ? baseItems : []).map(item => ({
      ...item,
      evidence_links: Array.isArray(item.evidence_links) ? [...item.evidence_links] : [],
      platforms: Array.isArray(item.platforms) ? [...item.platforms] : [],
      safety_gates: Array.isArray(item.safety_gates) ? [...item.safety_gates] : []
    }));

    // Merge local draft status updates onto matching items
    const drafts = localDrafts && Array.isArray(localDrafts.records) ? localDrafts.records : [];
    for (const dr of drafts) {
      if (!dr || !dr.work_item_id) continue;
      const target = items.find(x => x.id === dr.work_item_id);
      if (!target) continue;
      if (STATUS_META[dr.status]) target.status = dr.status;
      if (dr.at) target.updated_at = dr.at;
      if (dr.next_action) target.next_action = dr.next_action;
      if (Array.isArray(dr.evidence_links)) {
        for (const u of dr.evidence_links) {
          const safe = safeHttpsUrl(u);
          if (safe && !target.evidence_links.some(l => l.url === safe)) {
            target.evidence_links.push({ label: 'Local Draft Evidence', url: safe });
          }
        }
      }
    }

    // Reflect real live snapshot checks on the live operational work items
    if (liveAnalysis && liveAnalysis.ok && liveAnalysis.summary) {
      const s = liveAnalysis.summary;
      const sfItem = items.find(x => x.id === 'OPS-STOREFRONT-POSTERS');
      if (sfItem) {
        if (s.thum_io_visible > 0) {
          sfItem.status = 'blocked';
          sfItem.must_close = true;
          sfItem.summary = `พบโปสเตอร์ image.thum.io บนหน้าบ้าน ${s.thum_io_visible} งาน และประเด็น QA หน้าบ้าน ${s.storefront_issues} รายการ (จากงานแสดงผล ${s.visible_count} งาน)`;
          sfItem.next_action = 'เปลี่ยนโปสเตอร์บน 01_Events เป็นโปสเตอร์งานจริงก่อนรัน visual-qa';
        } else if (s.storefront_issues > 0) {
          sfItem.status = 'checking';
          sfItem.summary = `0 visible thum.io rows · งานแสดงผล ${s.visible_count} งาน · พบข้อสังเกต QA หน้าบ้าน ${s.storefront_issues} รายการ`;
        } else {
          sfItem.status = 'passed';
          sfItem.summary = `ผ่านตรวจสด: งานแสดงผล ${s.visible_count} งาน · 0 visible thum.io · 0 ข้อสังเกต QA หน้าบ้าน`;
        }
      }

      const bkItem = items.find(x => x.id === 'OPS-BOOKING-GUARD');
      if (bkItem) {
        if (s.orphan_bookings > 0 || s.unknown_status_bookings > 0 || !liveAnalysis.meta.fresh) {
          bkItem.status = 'blocked';
          bkItem.must_close = true;
          bkItem.summary = `Fail-Closed HOLD: Active Bookings ${s.active_bookings} · Orphan ${s.orphan_bookings} · Unknown ${s.unknown_status_bookings} · Snapshot Fresh=${liveAnalysis.meta.fresh}`;
        } else if (!liveAnalysis.meta.locksAvailable || s.hold_locks > 0) {
          bkItem.status = 'awaiting_evidence';
          bkItem.summary = `Active Bookings ${s.active_bookings} · Owner Locks Ready ${s.safe_locks} / HOLD ${s.hold_locks} (ตรวจราย Event ก่อนแก้ไขทุกครั้ง)`;
        } else {
          bkItem.status = 'passed';
          bkItem.summary = `Active Bookings ${s.active_bookings} · Owner Locks Ready ${s.safe_locks} · 0 Orphan/Unknown Bookings`;
        }
      }

      const scanItem = items.find(x => x.id === 'OPS-SCANNER-DISCOVERY');
      if (scanItem) {
        scanItem.summary = `ตรวจพบอีเวนต์ใน 30 วันข้างหน้า ${s.upcoming_30d} งาน (จากทั้งหมด ${s.total_events} งานใน 01_Events) · งานแสดงผลหน้าบ้าน ${s.visible_count} งาน`;
      }
    }

    return items;
  }

  function filterWorkItems(items, filters = {}) {
    const q = cleanText(filters.search, 120).toLowerCase();
    const status = cleanText(filters.status, 40);
    const category = cleanText(filters.category, 40);
    const platform = cleanText(filters.platform, 40);
    const dateFrom = isoDate(filters.dateFrom);
    const dateTo = isoDate(filters.dateTo);

    return (Array.isArray(items) ? items : []).filter(item => {
      if (status && item.status !== status) return false;
      if (category && item.category !== category) return false;
      if (platform && (!Array.isArray(item.platforms) || !item.platforms.includes(platform))) return false;
      const itemDate = isoDate(item.date || item.updated_at);
      if (dateFrom && itemDate && itemDate < dateFrom) return false;
      if (dateTo && itemDate && itemDate > dateTo) return false;
      if (q) {
        const hay = [item.id, item.title, item.summary, item.next_action, item.owner, CATEGORY_LABELS[item.category] || ''].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function computeStatusCounts(items) {
    const counts = { passed: 0, checking: 0, blocked: 0, awaiting_evidence: 0, total: 0 };
    for (const item of Array.isArray(items) ? items : []) {
      counts.total += 1;
      if (Object.hasOwn(counts, item.status)) counts[item.status] += 1;
    }
    return counts;
  }

  function loadLocalDrafts(storage) {
    try {
      const raw = storage && storage.getItem(LOCAL_STORAGE_KEY);
      if (!raw) return { records: [], competitor_prices: [] };
      const parsed = JSON.parse(raw);
      return {
        records: Array.isArray(parsed.records) ? parsed.records : [],
        competitor_prices: Array.isArray(parsed.competitor_prices) ? parsed.competitor_prices : []
      };
    } catch (_) {
      return { records: [], competitor_prices: [] };
    }
  }

  function saveLocalDrafts(storage, drafts) {
    try {
      if (storage) storage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(drafts));
    } catch (_) {
      // Ignore storage quota errors cleanly
    }
  }

  function mount(doc, win) {
    if (!doc || !win) return;
    const $ = id => doc.getElementById(id);

    const state = {
      hub: null,
      live: null,
      drafts: loadLocalDrafts(win.localStorage),
      items: [],
      competitors: [],
      history: [],
      activeTab: 'board',
      selectedItemId: '',
      filters: { search: '', status: '', category: '', platform: '', dateFrom: '', dateTo: '' },
      lockSearch: '',
      lockGateFilter: ''
    };

    function setBanner(kind, message) {
      const b = $('statusBanner');
      if (!b) return;
      b.className = 'status' + (kind ? ' ' + kind : '');
      b.textContent = message;
    }

    function recomputeDerived() {
      const baseItems = state.hub && Array.isArray(state.hub.work_items) ? state.hub.work_items : [];
      state.items = applyLiveSignalsToItems(baseItems, state.live, state.drafts);

      const baseComp = state.hub && Array.isArray(state.hub.competitor_prices) ? state.hub.competitor_prices : [];
      state.competitors = [...state.drafts.competitor_prices, ...baseComp];

      const baseHist = state.hub && Array.isArray(state.hub.change_history) ? state.hub.change_history : [];
      const draftHist = state.drafts.records.map(r => ({
        id: r.id,
        at: r.at,
        actor: r.actor || 'Owner Admin',
        category: r.category,
        work_item_id: r.work_item_id || '',
        status: r.status,
        summary: r.summary,
        evidence_links: Array.isArray(r.evidence_links) ? r.evidence_links : [],
        storage: r.storage || 'local_draft'
      }));
      state.history = [...draftHist, ...baseHist].sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    }

    function renderKpis() {
      const box = $('statusKpis');
      if (!box) return;
      box.textContent = '';
      const counts = computeStatusCounts(state.items);
      for (const key of ['passed', 'checking', 'blocked', 'awaiting_evidence']) {
        const meta = STATUS_META[key];
        const btn = el(doc, 'button', `kpi-card ${key}`);
        btn.type = 'button';
        btn.setAttribute('aria-label', `กรองสถานะ ${meta.label}`);
        btn.append(
          el(doc, 'span', '', meta.label),
          el(doc, 'strong', '', String(counts[key])),
          el(doc, 'small', '', meta.desc)
        );
        btn.addEventListener('click', () => {
          state.filters.status = state.filters.status === key ? '' : key;
          if ($('filterStatus')) $('filterStatus').value = state.filters.status;
          renderAll();
        });
        box.append(btn);
      }
    }

    function renderOpsPulse() {
      const grid = $('opsPulseGrid');
      const metaEl = $('opsPulseMeta');
      const chip = $('liveSnapChip');
      if (!grid) return;
      grid.textContent = '';

      if (!state.live || !state.live.ok || !state.live.summary) {
        if (metaEl) metaEl.textContent = `ไม่สามารถโหลด Live Snapshot (${state.live && state.live.error ? state.live.error : 'OFFLINE'}) — ระบบยึดหลัก Fail-Closed HOLD`;
        if (chip) { chip.className = 'chip lock'; chip.textContent = 'Live Snapshot: HOLD / Unavailable'; }
        grid.append(el(doc, 'div', 'pulse-box', 'ไม่สามารถโหลดข้อมูลสดจาก /api/kk-admin?action=operationsSnapshot ได้'));
        return;
      }

      const s = state.live.summary;
      const m = state.live.meta;
      if (metaEl) metaEl.textContent = `อัปเดตล่าสุด: ${bangkokClock(m.generated_at)} · Source: ${m.source} · Fresh: ${m.fresh ? 'YES' : 'STALE'}`;
      if (chip) {
        chip.className = 'chip ' + (m.fresh && !m.viaPublic ? 'ok' : 'lock');
        chip.textContent = m.fresh && !m.viaPublic ? `Live Snapshot: สด (${s.visible_count} งานหน้าบ้าน)` : 'Live Snapshot: STALE / HOLD';
      }

      const cells = [
        [String(s.total_events), 'อีเวนต์ใน 01_Events'],
        [String(s.visible_count), 'งานแสดงผลหน้าบ้าน (08_Web_Ready)'],
        [String(s.active_bookings), 'Active Bookings (ไม่ระบุ PII)'],
        [`${s.safe_locks} / ${s.hold_locks}`, 'Owner Locks (Ready / HOLD)'],
        [String(s.thum_io_visible), 'โปสเตอร์ thum.io บนหน้าบ้าน'],
        [String(s.upcoming_30d), 'อีเวนต์ใน 30 วันข้างหน้า']
      ];
      for (const [val, label] of cells) {
        const b = el(doc, 'div', 'pulse-box');
        b.append(el(doc, 'strong', '', val), el(doc, 'span', '', label));
        grid.append(b);
      }
    }

    function renderPlatforms() {
      const grid = $('platformGrid');
      if (!grid || !state.hub || !state.hub.platforms) return;
      grid.textContent = '';
      for (const key of ['github', 'vercel', 'line', 'make', 'telegram', 'supabase']) {
        const p = state.hub.platforms[key];
        if (!p) continue;
        const linkedCount = state.items.filter(i => Array.isArray(i.platforms) && i.platforms.includes(key)).length;
        const card = el(doc, 'div', 'platform-card' + (state.filters.platform === key ? ' active-filter' : ''));
        const head = el(doc, 'div', 'platform-head');
        head.append(
          el(doc, 'strong', '', p.label),
          el(doc, 'span', `state ${p.status}`, STATUS_META[p.status] ? STATUS_META[p.status].label : p.status)
        );
        const actions = el(doc, 'div', 'platform-actions');
        const filterBtn = el(doc, 'button', 'mini-btn', `กรอง (${linkedCount})`);
        filterBtn.type = 'button';
        filterBtn.addEventListener('click', () => {
          state.filters.platform = state.filters.platform === key ? '' : key;
          if ($('filterPlatform')) $('filterPlatform').value = state.filters.platform;
          renderAll();
        });
        actions.append(filterBtn, safeLink(doc, p.url, 'เปิด ↗', 'link-inline'));
        card.append(head, el(doc, 'div', 'platform-summary', p.read_only_summary), actions);
        grid.append(card);
      }
    }

    function renderCloseoutAndNext() {
      const mustEl = $('mustCloseList');
      const nextEl = $('nextActionsList');
      if (!mustEl || !nextEl) return;
      mustEl.textContent = '';
      nextEl.textContent = '';

      const rank = { blocked: 0, awaiting_evidence: 1, checking: 2, passed: 3 };
      const prio = { P0: 0, P1: 1, P2: 2 };
      const sortFn = (a, b) => (rank[a.status] ?? 9) - (rank[b.status] ?? 9) || (prio[a.priority] ?? 9) - (prio[b.priority] ?? 9);

      const mustClose = state.items.filter(i => i.status !== 'passed' && (i.must_close || i.priority === 'P0' || i.priority === 'P1')).sort(sortFn);
      const nextList = state.items.filter(i => i.status !== 'passed' && i.next_action).sort(sortFn);

      if ($('mustCloseBadge')) $('mustCloseBadge').textContent = `${mustClose.length} รายการ`;
      if ($('nextActionsBadge')) $('nextActionsBadge').textContent = `${nextList.length} รายการ`;

      if (!mustClose.length) {
        mustEl.append(el(doc, 'div', 'tiny', 'ไม่มีงาน P0/P1 ค้างปิดในขณะนี้'));
      } else {
        for (const item of mustClose) {
          const row = el(doc, 'div', 'closeout-item');
          const left = el(doc, 'div');
          left.append(
            el(doc, 'strong', '', `[${item.priority}] ${item.title}`),
            el(doc, 'p', '', `${CATEGORY_LABELS[item.category] || item.category} · ${item.next_action}`)
          );
          const right = el(doc, 'div', 'tag-row');
          right.append(el(doc, 'span', `state ${item.status}`, STATUS_META[item.status].label));
          const btn = el(doc, 'button', 'mini-btn', 'ตรวจ');
          btn.type = 'button';
          btn.addEventListener('click', () => openDetail(item.id));
          right.append(btn);
          row.append(left, right);
          mustEl.append(row);
        }
      }

      if (!nextList.length) {
        nextEl.append(el(doc, 'div', 'tiny', 'ทุกงานผ่านเกณฑ์ครบแล้ว'));
      } else {
        for (const item of nextList) {
          const row = el(doc, 'div', 'closeout-item');
          const left = el(doc, 'div');
          left.append(
            el(doc, 'strong', '', item.next_action),
            el(doc, 'p', '', `${item.id} · ${item.title}`)
          );
          const btn = el(doc, 'button', 'mini-btn', 'แนบหลักฐาน');
          btn.type = 'button';
          btn.addEventListener('click', () => prefillEvidenceForm(item));
          row.append(left, btn);
          nextEl.append(row);
        }
      }
    }

    function openDetail(itemId) {
      const item = state.items.find(x => x.id === itemId);
      const drawer = $('detailDrawer');
      const body = $('detailBody');
      if (!item || !drawer || !body) return;
      state.selectedItemId = itemId;
      if ($('detailTitle')) $('detailTitle').textContent = `${item.id} · ${item.title}`;
      body.textContent = '';

      const grid = el(doc, 'div', 'detail-grid');
      const left = el(doc, 'div');
      left.append(
        el(doc, 'p', '', item.summary),
        el(doc, 'p', 'tiny', `ผู้รับผิดชอบ: ${item.owner} · วันที่: ${item.date} · อัปเดตล่าสุด: ${bangkokClock(item.updated_at)}`),
        el(doc, 'p', '', `สิ่งที่ต้องทำต่อ: ${item.next_action || '—'}`)
      );

      const linksHead = el(doc, 'strong', '', 'ลิงก์หลักฐานที่แนบไว้:');
      left.append(linksHead);
      if (!item.evidence_links.length) {
        left.append(el(doc, 'p', 'tiny', 'ยังไม่มีลิงก์หลักฐาน — กดปุ่มด้านล่างเพื่อแนบหลักฐาน'));
      } else {
        const ul = el(doc, 'ul', 'gate-list');
        for (const lk of item.evidence_links) {
          const li = el(doc, 'li');
          li.append(safeLink(doc, lk.url, lk.label || lk.url, 'link-inline'));
          ul.append(li);
        }
        left.append(ul);
      }

      const right = el(doc, 'div');
      right.append(el(doc, 'strong', '', 'Safety Gates ที่ต้องผ่านก่อน Merge / Deploy / Production Write:'));
      const gates = el(doc, 'ul', 'gate-list');
      for (const g of item.safety_gates) gates.append(el(doc, 'li', '', g));
      if (!item.safety_gates.length) gates.append(el(doc, 'li', '', 'ยึดหลัก Read-Only Default และตรวจ Owner Locks ก่อนแก้ไข'));
      right.append(gates);

      const actRow = el(doc, 'div', 'form-actions');
      const evBtn = el(doc, 'button', 'btn primary', 'อัปเดตสถานะ / แนบหลักฐานรายการนี้');
      evBtn.type = 'button';
      evBtn.addEventListener('click', () => prefillEvidenceForm(item));
      actRow.append(evBtn);
      if (item.mode_boundary === 'gated_write') {
        const wLink = doc.createElement('a');
        wLink.href = '/admin/app';
        wLink.className = 'btn write-zone-btn';
        wLink.textContent = 'ไปโซนเขียน Production (ต้องผ่าน Gate ก่อน) →';
        actRow.append(wLink);
      }
      right.append(actRow);

      grid.append(left, right);
      body.append(grid);
      drawer.hidden = false;
    }

    function prefillEvidenceForm(item) {
      switchTab('evidence');
      if ($('evWorkItem')) $('evWorkItem').value = item.id;
      if ($('evCategory')) $('evCategory').value = item.category;
      if ($('evStatus')) $('evStatus').value = item.status;
      if ($('evPlatform') && item.platforms && item.platforms[0]) $('evPlatform').value = item.platforms[0];
      if ($('evSummary')) $('evSummary').focus();
    }

    function renderBoard() {
      const tbody = $('boardRows');
      if (!tbody) return;
      tbody.textContent = '';
      const filtered = filterWorkItems(state.items, state.filters);
      const hasFilters = Object.values(state.filters).some(Boolean);
      if ($('resultCount')) $('resultCount').textContent = `แสดง ${filtered.length} จาก ${state.items.length} รายการ`;
      if ($('resetFiltersBtn')) $('resetFiltersBtn').hidden = !hasFilters;

      if (!filtered.length) {
        const tr = el(doc, 'tr');
        const td = el(doc, 'td', 'tiny', 'ไม่พบรายการงานที่ตรงกับตัวกรอง');
        td.colSpan = 7;
        tr.append(td);
        tbody.append(tr);
        return;
      }

      for (const item of filtered) {
        const tr = el(doc, 'tr');

        const tdTitle = el(doc, 'td');
        tdTitle.append(
          el(doc, 'div', 'title-cell', item.title),
          el(doc, 'div', 'mono', `${item.id} · ${item.date} · ${item.priority}`)
        );

        const tdCat = el(doc, 'td');
        tdCat.append(el(doc, 'span', 'tag', CATEGORY_LABELS[item.category] || item.category));

        const tdStatus = el(doc, 'td');
        tdStatus.append(el(doc, 'span', `state ${item.status}`, STATUS_META[item.status] ? STATUS_META[item.status].label : item.status));

        const tdBoundary = el(doc, 'td');
        tdBoundary.append(el(
          doc,
          'span',
          item.mode_boundary === 'gated_write' ? 'state gw' : 'state ro',
          item.mode_boundary === 'gated_write' ? 'GATED WRITE' : 'READ-ONLY'
        ));

        const tdPlatforms = el(doc, 'td');
        const pWrap = el(doc, 'div', 'tag-row');
        for (const p of item.platforms) pWrap.append(el(doc, 'span', 'tag', PLATFORM_LABELS[p] || p));
        tdPlatforms.append(pWrap);

        const tdNext = el(doc, 'td');
        tdNext.append(
          el(doc, 'div', '', item.next_action || '—'),
          el(doc, 'div', 'tiny', `หลักฐาน: ${item.evidence_links.length} ลิงก์ · Safety Gates: ${item.safety_gates.length} ข้อ`)
        );

        const tdAct = el(doc, 'td');
        const btn = el(doc, 'button', 'mini-btn', 'ตรวจ / หลักฐาน');
        btn.type = 'button';
        btn.addEventListener('click', () => openDetail(item.id));
        tdAct.append(btn);

        tr.append(tdTitle, tdCat, tdStatus, tdBoundary, tdPlatforms, tdNext, tdAct);
        tbody.append(tr);
      }
    }

    function renderLocksTab() {
      const tbody = $('lockRows');
      const sumEl = $('lockSummary');
      if (!tbody) return;
      tbody.textContent = '';

      if (!state.live || !state.live.ok) {
        if (sumEl) sumEl.textContent = 'ไม่สามารถโหลด Live Snapshot — ถือว่าทุกงานติด HOLD (Fail-Closed)';
        return;
      }

      const q = cleanText(state.lockSearch, 120).toLowerCase();
      const gf = cleanText(state.lockGateFilter, 40);
      const list = state.live.records.filter(r => {
        if (gf === 'hold' && r.gate_pass) return false;
        if (gf === 'pass' && !r.gate_pass) return false;
        if (gf === 'active_booking' && !(r.active_bookings > 0)) return false;
        if (q) {
          const hay = `${r.event_id} ${r.event_name} ${r.venue}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      const shown = list.slice(0, 120);
      if (sumEl) sumEl.textContent = `พบ ${list.length} งาน (แสดง ${shown.length} รายการแรก) · ผ่านเบื้องต้น ${list.filter(r => r.gate_pass).length} · ติด HOLD ${list.filter(r => !r.gate_pass).length}`;

      for (const r of shown) {
        const tr = el(doc, 'tr');
        const tdEv = el(doc, 'td');
        tdEv.append(el(doc, 'div', 'title-cell', r.event_name), el(doc, 'div', 'mono', `${r.event_id} · ${r.event_date || '—'} · ${r.venue || '—'}`));

        const tdWeb = el(doc, 'td');
        tdWeb.append(el(doc, 'span', 'tag', r.web_action));

        const tdLock = el(doc, 'td');
        tdLock.append(el(doc, 'span', r.lock_safe ? 'state passed' : 'state blocked', r.lock_state));

        const tdBk = el(doc, 'td');
        const bkText = r.active_bookings === null ? 'UNKNOWN (HOLD)' : String(r.active_bookings);
        tdBk.append(el(doc, 'span', r.active_bookings === 0 ? 'state passed' : 'state awaiting_evidence', bkText));

        const tdGate = el(doc, 'td');
        if (r.gate_pass) {
          tdGate.append(el(doc, 'span', 'state passed', 'PASS เบื้องต้น'));
        } else {
          tdGate.append(el(doc, 'span', 'state blocked', 'HOLD'), el(doc, 'div', 'tiny', r.gate_reasons.join(' · ')));
        }

        const tdWrite = el(doc, 'td');
        const link = doc.createElement('a');
        link.href = '/admin/app';
        link.className = r.gate_pass ? 'mini-btn' : 'btn write-zone-btn';
        link.textContent = r.gate_pass ? 'เปิด CRM →' : 'ติด HOLD (ตรวจก่อน)';
        tdWrite.append(link);

        tr.append(tdEv, tdWeb, tdLock, tdBk, tdGate, tdWrite);
        tbody.append(tr);
      }
    }

    function renderScannerTab() {
      const qaGrid = $('scannerQaGrid');
      const tbody = $('scannerRows');
      if (!qaGrid || !tbody) return;
      qaGrid.textContent = '';
      tbody.textContent = '';

      if (!state.live || !state.live.ok || !state.live.summary) {
        qaGrid.append(el(doc, 'div', 'qa-card', 'ยังไม่มี Live Snapshot สำหรับตรวจหน้าบ้านและสแกนอีเวนต์ใหม่'));
        return;
      }

      const s = state.live.summary;
      const cards = [
        ['โปสเตอร์หน้าบ้าน (08_Web_Ready)', s.thum_io_visible === 0 ? 'ผ่านแล้ว: 0 visible thum.io' : `ติดปัญหา: พบ ${s.thum_io_visible} งานใช้ thum.io`, s.thum_io_visible === 0 ? 'passed' : 'blocked'],
        ['งานเข้าใหม่ / 30 วันข้างหน้า', `พบ ${s.upcoming_30d} งานในช่วง 30 วันข้างหน้า จากทั้งหมด ${s.total_events} งาน`, 'checking'],
        ['ข้อสังเกต QA หน้าบ้าน', s.storefront_issues === 0 ? 'ผ่านแล้ว: ไม่พบความคลาดเคลื่อน' : `พบ ${s.storefront_issues} รายการที่ควรตรวจซ้ำ`, s.storefront_issues === 0 ? 'passed' : 'awaiting_evidence']
      ];
      for (const [title, desc, st] of cards) {
        const c = el(doc, 'div', 'qa-card');
        c.append(el(doc, 'h3', '', title), el(doc, 'span', `state ${st}`, STATUS_META[st].label), el(doc, 'p', '', desc));
        qaGrid.append(c);
      }

      const interesting = state.live.records.filter(r => r.is_upcoming_30d || r.qa_issues.length > 0).slice(0, 100);
      for (const r of interesting) {
        const tr = el(doc, 'tr');
        const tdEv = el(doc, 'td');
        tdEv.append(el(doc, 'div', 'title-cell', r.event_name), el(doc, 'div', 'mono', `${r.event_id} · ${r.event_date || '—'}`));
        tr.append(
          tdEv,
          el(doc, 'td', '', r.venue || '—'),
          el(doc, 'td', '', r.web_action),
          el(doc, 'td', '', r.poster_thum_io ? 'thum.io (ต้องเปลี่ยน)' : (r.poster_ok ? 'HTTPS จริง' : 'ไม่มีภาพ')),
          el(doc, 'td', '', `${r.phone_price ?? '—'} / ${r.bundle_price ?? '—'}`),
          el(doc, 'td', 'tiny', r.qa_issues.length ? r.qa_issues.join(' · ') : 'ปกติ')
        );
        tbody.append(tr);
      }
    }

    function renderCompetitorsTab() {
      const tbody = $('competitorRows');
      if (!tbody) return;
      tbody.textContent = '';

      for (const c of state.competitors) {
        const tr = el(doc, 'tr');
        const delta = computePriceDelta(c.kk_price_thb, c.competitor_price_thb);
        const deltaText = delta === null ? 'รอราคาคู่แข่ง' : (delta > 0 ? `KK ถูกกว่า ฿${delta}` : (delta < 0 ? `KK แพงกว่า ฿${Math.abs(delta)}` : 'เท่ากัน'));
        const deltaCls = delta === null ? 'tiny' : (delta >= 0 ? 'delta-good' : 'delta-warn');

        const tdModel = el(doc, 'td');
        tdModel.append(el(doc, 'div', 'title-cell', c.device_model), el(doc, 'div', 'mono', `${c.package_tier || 'phone_only'} · ${c.storage || 'registry'}`));

        const tdStatus = el(doc, 'td');
        tdStatus.append(
          el(doc, 'span', `state ${c.status}`, STATUS_META[c.status] ? STATUS_META[c.status].label : c.status),
          el(doc, 'div', 'tiny', c.notes || '')
        );
        if (c.source_url) tdStatus.append(safeLink(doc, c.source_url, 'เปิดหลักฐาน ↗', 'link-inline'));

        tr.append(
          tdModel,
          el(doc, 'td', '', c.competitor_name || '—'),
          el(doc, 'td', '', c.kk_price_thb != null ? `฿${c.kk_price_thb}` : '—'),
          el(doc, 'td', '', c.competitor_price_thb != null ? `฿${c.competitor_price_thb}` : '—'),
          el(doc, 'td', deltaCls, deltaText),
          el(doc, 'td', '', c.checked_date || '—'),
          tdStatus
        );
        tbody.append(tr);
      }
    }

    function renderEvidenceTab() {
      const sel = $('evWorkItem');
      if (sel && sel.options.length <= 1) {
        for (const item of state.items) {
          const opt = doc.createElement('option');
          opt.value = item.id;
          opt.textContent = `${item.id} · ${item.title}`;
          sel.append(opt);
        }
      }

      const timeline = $('historyTimeline');
      if (!timeline) return;
      timeline.textContent = '';

      if (!state.history.length) {
        timeline.append(el(doc, 'div', 'tiny', 'ยังไม่มีประวัติการเปลี่ยนแปลง'));
        return;
      }

      for (const h of state.history.slice(0, 80)) {
        const card = el(doc, 'div', 'timeline-item');
        const head = el(doc, 'div', 'timeline-head');
        const tags = el(doc, 'div', 'tag-row');
        tags.append(
          el(doc, 'span', `state ${h.status}`, STATUS_META[h.status] ? STATUS_META[h.status].label : h.status),
          el(doc, 'span', 'tag', CATEGORY_LABELS[h.category] || h.category || 'ops_hub'),
          el(doc, 'span', 'tag', h.storage === 'supabase_ledger' ? 'Supabase Ledger' : (h.storage === 'local_draft' ? 'Local Draft' : 'Registry'))
        );
        head.append(tags, el(doc, 'span', 'mono', `${bangkokClock(h.at)} · ${h.actor || 'System'}`));
        card.append(head, el(doc, 'div', 'timeline-body', h.summary));
        if (Array.isArray(h.evidence_links) && h.evidence_links.length) {
          const lkRow = el(doc, 'div', 'tag-row');
          for (const u of h.evidence_links) lkRow.append(safeLink(doc, u, 'หลักฐาน ↗', 'link-inline'));
          card.append(lkRow);
        }
        timeline.append(card);
      }
    }

    function switchTab(name) {
      state.activeTab = name;
      doc.querySelectorAll('.tab[data-tab]').forEach(btn => {
        const active = btn.getAttribute('data-tab') === name;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      doc.querySelectorAll('.tab-section').forEach(sec => {
        sec.hidden = sec.id !== 'tab-' + name;
      });
    }

    function renderAll() {
      recomputeDerived();
      renderKpis();
      renderOpsPulse();
      renderPlatforms();
      renderCloseoutAndNext();
      renderBoard();
      renderLocksTab();
      renderScannerTab();
      renderCompetitorsTab();
      renderEvidenceTab();
    }

    async function submitRecord(payload, msgEl) {
      if (SENSITIVE_PATTERN.test(JSON.stringify(payload))) {
        if (msgEl) msgEl.textContent = 'ปฏิเสธการบันทึก: ห้ามใส่เบอร์โทร, รหัสผ่าน, Token หรือ PII ลูกค้า';
        return false;
      }
      if (msgEl) msgEl.textContent = 'กำลังตรวจสอบและบันทึกหลักฐาน...';
      try {
        const resp = await win.fetch(HUB_RECORD_URL, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const body = await resp.json().catch(() => ({}));
        if (!resp.ok || !body.ok) {
          const errText = Array.isArray(body.errors) && body.errors.length ? body.errors.join(', ') : (body.error_code || 'บันทึกไม่สำเร็จ');
          if (msgEl) msgEl.textContent = `ไม่ผ่านเกณฑ์ตรวจสอบ: ${errText}`;
          return false;
        }

        const rec = body.record;
        if (body.persisted === 'supabase_ledger') {
          if (msgEl) msgEl.textContent = `บันทึกลง Supabase Ledger สำเร็จ (${body.memory_id || rec.id})`;
          await loadAll();
        } else {
          state.drafts.records.unshift(rec);
          if (rec.record_type === 'competitor_price' && rec.competitor) {
            state.drafts.competitor_prices.unshift({
              id: rec.id,
              competitor_name: rec.competitor.competitor_name,
              device_model: rec.competitor.device_model,
              package_tier: rec.competitor.package_tier,
              kk_price_thb: rec.competitor.kk_price_thb,
              competitor_price_thb: rec.competitor.competitor_price_thb,
              checked_date: isoDate(rec.at) || bangkokToday(),
              status: rec.status,
              source_url: (rec.evidence_links && rec.evidence_links[0]) || '',
              notes: rec.summary,
              storage: 'local_draft'
            });
          }
          saveLocalDrafts(win.localStorage, state.drafts);
          if (msgEl) msgEl.textContent = 'บันทึกเป็น Local Draft สำเร็จ (Ledger กลางเป็นโหมด Read-Only — กด Export JSON เพื่อสำรองได้)';
          renderAll();
        }
        return true;
      } catch (_) {
        if (msgEl) msgEl.textContent = 'เชื่อมต่อเซิร์ฟเวอร์ไม่สำเร็จ กรุณาลองใหม่';
        return false;
      }
    }

    async function loadAll() {
      setBanner('', 'กำลังตรวจสิทธิ์ Admin Session และดึงสถานะจริงล่าสุด...');
      try {
        const authResp = await win.fetch(AUTH_URL, { credentials: 'same-origin', cache: 'no-store' });
        const auth = await authResp.json().catch(() => ({}));
        if (!authResp.ok || !auth.authenticated) {
          win.location.replace('/admin');
          return;
        }

        const [hubResp, opsResp] = await Promise.all([
          win.fetch(HUB_SNAPSHOT_URL, { credentials: 'same-origin', cache: 'no-store' }),
          win.fetch(OPS_SNAPSHOT_URL, { credentials: 'same-origin', cache: 'no-store' }).catch(() => null)
        ]);

        if (hubResp.status === 401) {
          win.location.replace('/admin');
          return;
        }
        const hubJson = await hubResp.json().catch(() => null);
        if (!hubResp.ok || !hubJson || !hubJson.ok) {
          setBanner('error', 'ไม่สามารถโหลดข้อมูล Ops Hub ได้ กรุณากดรีเฟรชอีกครั้ง');
          return;
        }
        state.hub = hubJson;

        if (opsResp && opsResp.ok) {
          const opsJson = await opsResp.json().catch(() => null);
          state.live = analyzeLiveOperations(opsJson, new Date());
        } else {
          state.live = { ok: false, error: 'OPERATIONS_SNAPSHOT_UNAVAILABLE', meta: { fresh: false, viaPublic: true, locksAvailable: false }, records: [], summary: null };
        }

        if ($('syncMeta')) $('syncMeta').textContent = `อัปเดตสถานะจริง: ${bangkokClock(hubJson.generated_at)} · Origin: ${hubJson.site_origin}`;
        const lChip = $('ledgerModeChip');
        if (lChip && hubJson.ledger) {
          lChip.className = 'chip ' + (hubJson.ledger.writable ? 'ok' : 'info');
          lChip.textContent = hubJson.ledger.writable
            ? `Ledger: Supabase Direct (${hubJson.ledger.row_count} บันทึก)`
            : `Ledger: ${hubJson.ledger.mode} (Local Draft + Export พร้อมใช้)`;
        }

        if ($('app')) $('app').hidden = false;
        renderAll();
        setBanner(
          'ready',
          `พร้อมใช้งาน (Read-Only Control Plane) · โหลด ${state.items.length} รายการงานครบ 6 สายงาน · อัปเดต ${bangkokClock(hubJson.generated_at)}`
        );
      } catch (_) {
        setBanner('error', 'เกิดข้อผิดพลาดระหว่างโหลดสถานะจริง กรุณาลองรีเฟรช');
      }
    }

    // Bind UI controls
    if ($('ultraDeepMonth') && !$('ultraDeepMonth').value) {
      $('ultraDeepMonth').value = bangkokToday().slice(0, 7);
    }

    function renderUltraDeepResult(res) {
      const panel = $('ultraDeepResultPanel');
      if (!panel) return;
      panel.textContent = '';
      panel.hidden = false;
      const s = res.summary || {};
      const statsRow = el(doc, 'div', 'pulse-grid');
      const items = [
        [String(res.scan_status || 'DONE'), 'สถานะ Scan'],
        [String(s.candidate_count || 0), 'พบ Candidate'],
        [String(s.verified_count || 0), 'ยืนยันแล้ว (Verified)'],
        [String(s.hold_count || 0), 'ติด HOLD'],
        [String(s.competitor_evidence_count || 0), 'หลักฐานราคาคู่แข่ง'],
        [String(s.planned_mutations_count || 0), 'แผนอัปเดต (Read-Only)']
      ];
      for (const [val, label] of items) {
        const box = el(doc, 'div', 'pulse-box');
        box.append(el(doc, 'strong', '', val), el(doc, 'span', '', label));
        statsRow.append(box);
      }
      panel.append(statsRow);

      if (Array.isArray(res.blockers) && res.blockers.length) {
        panel.append(el(doc, 'p', 'tiny', `Blockers: ${res.blockers.join(' · ')}`));
      }

      if (Array.isArray(res.planned_events) && res.planned_events.length) {
        const ul = el(doc, 'ul', 'gate-list');
        for (const ev of res.planned_events.slice(0, 12)) {
          ul.append(el(doc, 'li', '', `[${ev.action}] ${ev.title || ev.event_key} · ${ev.event_date || '—'} · ${ev.venue || '—'}`));
        }
        panel.append(ul);
      }

      const actions = el(doc, 'div', 'form-actions');
      const saveBtn = el(doc, 'button', 'mini-btn', 'บันทึกผล Ultra Deep Scan เข้า Audit Log');
      saveBtn.type = 'button';
      saveBtn.addEventListener('click', () => {
        submitRecord({
          record_type: 'work_item_update',
          work_item_id: 'OPS-SCANNER-DISCOVERY',
          category: 'event_scanner',
          status: res.scan_status === 'V2_READ_ONLY_READY' ? 'passed' : 'checking',
          platforms: ['vercel', 'github'],
          summary: `Ultra Deep Scan (${res.month}, ${res.scan_mode}): ${res.scan_status} · candidates=${s.candidate_count || 0}, verified=${s.verified_count || 0}, competitor_evidence=${s.competitor_evidence_count || 0}, production_writes=0`,
          next_action: res.blockers && res.blockers.length ? `ตรวจ blockers: ${res.blockers[0]}` : 'ตรวจรายการงานใหม่ก่อนเพิ่มใน /admin/app'
        }, $('ultraDeepStatus'));
      });
      actions.append(saveBtn);
      panel.append(actions);
    }

    if ($('runUltraDeepBtn')) {
      $('runUltraDeepBtn').addEventListener('click', async () => {
        const btn = $('runUltraDeepBtn');
        const st = $('ultraDeepStatus');
        const month = ($('ultraDeepMonth') && $('ultraDeepMonth').value) || bangkokToday().slice(0, 7);
        const scanMode = ($('ultraDeepMode') && $('ultraDeepMode').value) || 'ultra_deep';
        btn.disabled = true;
        if (st) st.textContent = `กำลังรัน Ultra Deep Scan (Read-Only) เดือน ${month} ... อาจใช้เวลา 10–30 วินาที (production_writes = 0)`;
        try {
          const resp = await win.fetch(HUB_ULTRADEEP_URL, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ month, scan_mode: scanMode })
          });
          const body = await resp.json().catch(() => ({}));
          if (!resp.ok || !body.ok) {
            if (st) st.textContent = `Ultra Deep Scan ไม่สำเร็จ (${body.error_code || resp.status}): ${body.message || 'ตรวจสอบสถานะเครือข่าย/ปลายทาง'}`;
          } else {
            if (st) st.textContent = `สแกนเสร็จสิ้น (${bangkokClock(body.ran_at)}) · ${body.scan_status} · production_writes = 0`;
            renderUltraDeepResult(body);
          }
        } catch (_) {
          if (st) st.textContent = 'เชื่อมต่อ Ultra Deep Scan ไม่สำเร็จ กรุณาลองใหม่';
        } finally {
          btn.disabled = false;
        }
      });
    }

    if ($('refreshBtn')) $('refreshBtn').addEventListener('click', loadAll);
    if ($('closeDetailBtn')) $('closeDetailBtn').addEventListener('click', () => { if ($('detailDrawer')) $('detailDrawer').hidden = true; });

    const bindFilter = (id, key, evt = 'input') => {
      const node = $(id);
      if (!node) return;
      node.addEventListener(evt, () => {
        state.filters[key] = node.value;
        renderAll();
      });
    };
    bindFilter('filterSearch', 'search', 'input');
    bindFilter('filterStatus', 'status', 'change');
    bindFilter('filterCategory', 'category', 'change');
    bindFilter('filterPlatform', 'platform', 'change');
    bindFilter('filterDateFrom', 'dateFrom', 'change');
    bindFilter('filterDateTo', 'dateTo', 'change');

    if ($('resetFiltersBtn')) {
      $('resetFiltersBtn').addEventListener('click', () => {
        state.filters = { search: '', status: '', category: '', platform: '', dateFrom: '', dateTo: '' };
        ['filterSearch', 'filterStatus', 'filterCategory', 'filterPlatform', 'filterDateFrom', 'filterDateTo'].forEach(id => {
          if ($(id)) $(id).value = '';
        });
        renderAll();
      });
    }

    if ($('lockSearch')) $('lockSearch').addEventListener('input', e => { state.lockSearch = e.target.value; renderLocksTab(); });
    if ($('lockGateFilter')) $('lockGateFilter').addEventListener('change', e => { state.lockGateFilter = e.target.value; renderLocksTab(); });

    doc.querySelectorAll('.tab[data-tab]').forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.getAttribute('data-tab')));
    });

    if ($('competitorForm')) {
      $('competitorForm').addEventListener('submit', async e => {
        e.preventDefault();
        const url = cleanText($('compUrl').value, 1000);
        const ok = await submitRecord({
          record_type: 'competitor_price',
          category: 'competitor_pricing',
          status: $('compStatus').value,
          competitor_name: $('compName').value,
          device_model: $('compModel').value,
          package_tier: $('compTier').value,
          kk_price_thb: Number($('compKkPrice').value),
          competitor_price_thb: Number($('compOtherPrice').value),
          evidence_links: url ? [url] : [],
          summary: $('compNotes').value,
          platforms: ['vercel']
        }, $('compFormMsg'));
        if (ok) $('competitorForm').reset();
      });
    }

    if ($('evidenceForm')) {
      $('evidenceForm').addEventListener('submit', async e => {
        e.preventDefault();
        const url = cleanText($('evUrl').value, 1000);
        const ok = await submitRecord({
          record_type: $('evWorkItem').value ? 'work_item_update' : 'evidence_note',
          work_item_id: $('evWorkItem').value,
          category: $('evCategory').value,
          status: $('evStatus').value,
          platforms: [$('evPlatform').value],
          evidence_links: url ? [url] : [],
          summary: $('evSummary').value,
          next_action: $('evNextAction').value
        }, $('evFormMsg'));
        if (ok) $('evidenceForm').reset();
      });
    }

    if ($('exportJsonBtn')) {
      $('exportJsonBtn').addEventListener('click', () => {
        const blob = new Blob([JSON.stringify({ exported_at: new Date().toISOString(), drafts: state.drafts }, null, 2)], { type: 'application/json' });
        const a = doc.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `kk-ops-hub-drafts-${bangkokToday()}.json`;
        a.click();
        URL.revokeObjectURL(a.href);
      });
    }

    if ($('importJsonInput')) {
      $('importJsonInput').addEventListener('change', async e => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        try {
          const parsed = JSON.parse(await file.text());
          const incoming = parsed && parsed.drafts ? parsed.drafts : parsed;
          if (Array.isArray(incoming.records)) state.drafts.records = incoming.records.slice(0, 200);
          if (Array.isArray(incoming.competitor_prices)) state.drafts.competitor_prices = incoming.competitor_prices.slice(0, 200);
          saveLocalDrafts(win.localStorage, state.drafts);
          renderAll();
          if ($('evFormMsg')) $('evFormMsg').textContent = 'นำเข้าไฟล์สำรอง JSON สำเร็จ';
        } catch (_) {
          if ($('evFormMsg')) $('evFormMsg').textContent = 'ไฟล์ JSON ไม่ถูกต้อง';
        }
        e.target.value = '';
      });
    }

    loadAll();
  }

  return {
    STATUS_META,
    CATEGORY_LABELS,
    PLATFORM_LABELS,
    safeHttpsUrl,
    isoDate,
    bangkokToday,
    bangkokClock,
    computePriceDelta,
    analyzeLiveOperations,
    applyLiveSignalsToItems,
    filterWorkItems,
    computeStatusCounts,
    mount
  };
});

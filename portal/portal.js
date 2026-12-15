(function () {
  'use strict';

  const AUTH_API = '/api/kk-customer-auth';
  const TERMS_VERSION = 'KK-TERMS-2026-11-06';
  const $ = id => document.getElementById(id);

  const state = {
    lang: 'th',
    theme: 'light',
    view: 'loading',
    tab: 'active',
    csrf: '',
    termsVersion: TERMS_VERSION,
    bookings: { active_bookings: [], past_bookings: [], summary: { active_count: 0, completed_count: 0, files_ready_count: 0, total_count: 0 } }
  };

  const COPY = {
    th: {
      brandSub: 'พอร์ทัลลูกค้า',
      backStorefront: '← ดูตารางงาน',
      eyebrow: 'KK PHONE RENTAL · CUSTOMER PORTAL',
      title: 'เช็กสถานะคิวและรับไฟล์ Google Drive',
      lead: 'ตรวจสอบรายการจองปัจจุบัน ประวัติการเช่า และลิงก์ดาวน์โหลดไฟล์รูป/วิดีโอจากบัญชี LINE ของคุณอย่างปลอดภัย',
      loadingTitle: 'กำลังตรวจสอบสถานะการเข้าสู่ระบบ...',
      loadingDesc: 'เชื่อมต่อกับระบบยืนยันตัวตนของ KK Phone Rental',
      disabledBadge: 'LINE OA Self-Service พร้อมใช้งานทันที',
      disabledTitle: 'ระบบเข้าสู่ระบบผ่านเว็บ (LINE Login) กำลังเตรียมเปิดให้บริการ',
      disabledDesc: 'ระหว่างรอเปิดเชื่อม LINE Login บนหน้าเว็บ คุณสามารถเช็กสถานะคิวและขอรับลิงก์ Google Drive ได้ทันทีผ่านแชท LINE OA ของร้าน (ฟรี ไม่มีค่าใช้จ่าย)',
      disabledTipTitle: 'วิธีเช็กคิวทันทีใน 5 วินาที',
      disabledKeyword: 'เช็คสถานะ',
      quickBookingPlaceholder: 'รหัสจอง เช่น BK-20261218-001 (ไม่ใส่ก็ได้)',
      copyBtn: 'คัดลอกคำสั่ง',
      copiedBtn: 'คัดลอกแล้ว ✓',
      disabledLineCta: 'เช็กคิวทันทีผ่าน LINE OA (1 คลิก)',
      disabledStorefrontCta: 'ดูตารางงานและคิวว่าง',
      step1Title: '1. เลือกงานและเช็กคิวว่าง',
      step1Desc: 'ดูวันคอนเสิร์ต รุ่นมือถือ และราคาจริงที่หน้าแรก',
      step2Title: '2. จองคิวผ่าน LINE OA',
      step2Desc: 'ไม่เก็บมัดจำล่วงหน้า จ่ายเงินตอนรับเครื่องหน้างาน',
      step3Title: '3. รับเครื่อง & โหลดไฟล์ Drive',
      step3Desc: 'รับ-คืนหน้างาน และรับลิงก์ Google Drive เก็บไฟล์ 30 วัน',
      guestBadge: 'ยืนยันตัวตนผ่าน LINE อย่างปลอดภัย',
      guestTitle: 'เข้าสู่ระบบด้วย LINE เพื่อดูคิวของคุณ',
      guestDesc: 'ระบบจะแสดงเฉพาะรายการจองและลิงก์ Google Drive ที่ผูกกับบัญชี LINE ของคุณเท่านั้น โดยไม่เปิดเผยเบอร์โทรหรือข้อมูลของลูกค้ารายอื่น',
      trust1: 'ใช้เฉพาะ LINE Login อย่างเป็นทางการ (OAuth 2.1 + PKCE)',
      trust2: 'แยกข้อมูลลูกค้ารายบุคคลแบบเข้มงวด (Cross-customer isolation)',
      trust3: 'ออกจากระบบได้ทุกเมื่อ และไม่โพสต์แทนคุณ',
      lineLoginBtn: 'เข้าสู่ระบบด้วย LINE',
      guestLineOa: 'ติดต่อแอดมินทาง LINE OA',
      termsBadge: 'ยืนยันเงื่อนไขการใช้บริการ',
      termsTitle: 'กรุณายืนยันเงื่อนไขฉบับปัจจุบันก่อนดูรายละเอียด',
      termsDesc: 'ระบบจะบันทึกการยอมรับเงื่อนไขฉบับนี้ครั้งเดียวสำหรับบัญชี LINE ของคุณ',
      termsSubmit: 'ยืนยันและเปิดดูคิวของฉัน',
      termsLogout: 'ออกจากระบบ',
      sessionPill: 'เข้าสู่ระบบผ่าน LINE แล้ว',
      refreshBtn: 'รีเฟรช',
      logoutBtn: 'ออกจากระบบ',
      kpiActive: 'คิวที่กำลังดำเนินการ',
      kpiCompleted: 'งานที่เสร็จสิ้นแล้ว',
      kpiFiles: 'ไฟล์ Google Drive พร้อมโหลด',
      tabActive: 'คิวปัจจุบัน',
      tabFiles: 'ไฟล์ Google Drive',
      tabPast: 'ประวัติทั้งหมด',
      driveTipTitle: 'คำแนะนำการดาวน์โหลดไฟล์ Google Drive',
      driveTipDesc: 'Google Drive Preview อาจลดความคมชัด กรุณากดดาวน์โหลดลงเครื่องเพื่อความชัดเต็ม 100% ทางร้านเก็บไฟล์ไว้ให้ประมาณ 30 วันหลังจบงาน',
      footerStorefront: 'หน้าหลัก / ตารางงาน',
      footerTerms: 'เงื่อนไขการใช้บริการ',
      footerPrivacy: 'นโยบายความเป็นส่วนตัว',
      emptyActiveTitle: 'ยังไม่มีคิวจองที่กำลังดำเนินการ',
      emptyActiveDesc: 'ดูตารางคอนเสิร์ตและคิวว่างได้ที่หน้าแรกของร้าน',
      emptyFilesTitle: 'ยังไม่มีไฟล์ Google Drive ที่พร้อมดาวน์โหลด',
      emptyFilesDesc: 'เมื่อจบงานและทางร้านอัปโหลดไฟล์เรียบร้อย ลิงก์จะแสดงที่นี่โดยอัตโนมัติ',
      emptyPastTitle: 'ยังไม่มีประวัติการเช่าที่ผ่านมา',
      emptyPastDesc: 'รายการที่เสร็จสิ้นหรือยกเลิกแล้วจะแสดงในหน้านี้',
      labelDate: 'วันที่งาน',
      labelPackage: 'แพ็กเกจ',
      labelPrice: 'ราคาเช่า',
      labelPickup: 'เวลารับเครื่อง',
      openDrive: 'เปิดไฟล์ Google Drive ↗',
      drivePending: 'รออัปโหลดไฟล์หลังจบงาน',
      errSessionExpired: 'เซสชันหมดอายุแล้ว กรุณาเข้าสู่ระบบผ่าน LINE ใหม่อีกครั้ง',
      errLoadFailed: 'ไม่สามารถโหลดรายการจองได้ชั่วคราว กรุณาลองกดรีเฟรชอีกครั้ง',
      errAcceptFailed: 'ไม่สามารถบันทึกการยอมรับเงื่อนไขได้ กรุณาลองใหม่อีกครั้ง',
      errLogoutFailed: 'ไม่สามารถออกจากระบบได้ กรุณาลองใหม่อีกครั้ง'
    },
    en: {
      brandSub: 'Customer Portal',
      backStorefront: '← Browse events',
      eyebrow: 'KK PHONE RENTAL · CUSTOMER PORTAL',
      title: 'My Bookings & Google Drive Files',
      lead: 'Safely check your active reservations, rental history, and Google Drive download links tied to your verified LINE account.',
      loadingTitle: 'Checking your session...',
      loadingDesc: 'Connecting to KK Phone Rental customer verification',
      disabledBadge: 'LINE OA Self-Service Available Now',
      disabledTitle: 'Web LINE Login is being prepared for launch',
      disabledDesc: 'While web LINE Login awaits channel activation, you can check your booking status and request Google Drive links immediately via our LINE OA chat (free).',
      disabledTipTitle: 'Check your booking in 5 seconds',
      disabledKeyword: 'check status',
      quickBookingPlaceholder: 'Optional Booking ID (e.g. BK-20261218-001)',
      copyBtn: 'Copy command',
      copiedBtn: 'Copied ✓',
      disabledLineCta: 'Check status via LINE OA (1-tap)',
      disabledStorefrontCta: 'Browse open events',
      step1Title: '1. Pick event & check slots',
      step1Desc: 'See real-time availability, phone models & pricing',
      step2Title: '2. Reserve on LINE OA',
      step2Desc: 'Zero upfront deposit — pay in person at handover',
      step3Title: '3. Pick up & get Drive files',
      step3Desc: 'On-site handover and 30-day Google Drive delivery',
      guestBadge: 'Verified LINE Authentication',
      guestTitle: 'Sign in with LINE to view your bookings',
      guestDesc: 'Only reservations and Google Drive links tied to your LINE account are shown. Phone numbers and other customers\' records are never exposed.',
      trust1: 'Official LINE Login only (OAuth 2.1 + PKCE)',
      trust2: 'Strict per-customer data isolation',
      trust3: 'Sign out anytime — read-only portal',
      lineLoginBtn: 'Sign in with LINE',
      guestLineOa: 'Message staff on LINE OA',
      termsBadge: 'Terms Confirmation',
      termsTitle: 'Confirm current rental terms to continue',
      termsDesc: 'Your acceptance is recorded once for your verified LINE account.',
      termsSubmit: 'Confirm & view my bookings',
      termsLogout: 'Sign out',
      sessionPill: 'Signed in with LINE',
      refreshBtn: 'Refresh',
      logoutBtn: 'Sign out',
      kpiActive: 'Active bookings',
      kpiCompleted: 'Completed rentals',
      kpiFiles: 'Google Drive files ready',
      tabActive: 'Active',
      tabFiles: 'Drive Files',
      tabPast: 'History',
      driveTipTitle: 'Google Drive Download Tip',
      driveTipDesc: 'Google Drive Preview may compress photos/videos. Always download files directly to your device for full quality. Files are retained for ~30 days.',
      footerStorefront: 'Home / Events',
      footerTerms: 'Terms of Service',
      footerPrivacy: 'Privacy Policy',
      emptyActiveTitle: 'No active bookings found',
      emptyActiveDesc: 'Browse upcoming concerts and available slots on our storefront.',
      emptyFilesTitle: 'No Google Drive links ready yet',
      emptyFilesDesc: 'Once your rental is returned and files are uploaded, download links will appear here.',
      emptyPastTitle: 'No past rental history yet',
      emptyPastDesc: 'Completed and past reservations will appear here.',
      labelDate: 'Event date',
      labelPackage: 'Package',
      labelPrice: 'Price',
      labelPickup: 'Pick-up time',
      openDrive: 'Open Google Drive ↗',
      drivePending: 'Files will appear after event completion',
      errSessionExpired: 'Your session expired. Please sign in with LINE again.',
      errLoadFailed: 'Unable to load your bookings right now. Please try refreshing.',
      errAcceptFailed: 'Could not save your Terms acceptance. Please try again.',
      errLogoutFailed: 'Could not complete sign out. Please try again.'
    }
  };

  function t(key) {
    return (COPY[state.lang] && COPY[state.lang][key]) || COPY.th[key] || '';
  }

  function statusInfo(status) {
    const s = String(status || '').trim().toLowerCase();
    const en = state.lang === 'en';
    const map = {
      pending: { label: en ? 'Pending confirmation' : 'รอร้านยืนยันคิว', cls: 'warn' },
      confirmed: { label: en ? 'Confirmed' : 'ยืนยันคิวแล้ว', cls: 'ok' },
      prepared: { label: en ? 'Equipment prepared' : 'เตรียมอุปกรณ์แล้ว', cls: 'info' },
      picked_up: { label: en ? 'Picked up (in use)' : 'รับอุปกรณ์แล้ว', cls: 'info' },
      returned: { label: en ? 'Returned (uploading files)' : 'คืนเครื่องแล้ว (รอส่งไฟล์)', cls: 'warn' },
      uploaded: { label: en ? 'Files uploaded' : 'อัปโหลดไฟล์แล้ว', cls: 'ok' },
      completed: { label: en ? 'Completed' : 'เสร็จสิ้นแล้ว', cls: 'ok' },
      cancelled: { label: en ? 'Cancelled' : 'ยกเลิกแล้ว', cls: 'err' },
      no_show: { label: en ? 'No show' : 'ไม่มารับตามนัด', cls: 'err' }
    };
    return map[s] || { label: en ? 'In progress' : 'กำลังดำเนินการ', cls: 'info' };
  }

  function packageLabel(code) {
    const k = String(code || '').trim().toLowerCase();
    const en = state.lang === 'en';
    if (k === 'phone_lens_bundle') return en ? 'Phone + Lens Bundle' : 'มือถือ + เลนส์เสริม';
    if (k === 'phone_only') return en ? 'Phone Only' : 'เฉพาะมือถือ';
    if (k === 'lens_only') return en ? 'Lens Only' : 'เฉพาะเลนส์เสริม';
    return String(code || '').trim() || (en ? 'Rental package' : 'แพ็กเกจเช่า');
  }

  function formatPrice(val) {
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return '—';
    const f = n.toLocaleString('en-US');
    return state.lang === 'en' ? `${f} THB` : `฿${f}`;
  }

  function safeDriveHref(url) {
    if (!url) return '';
    try {
      const u = new URL(String(url));
      const host = u.hostname.toLowerCase();
      if (u.protocol === 'https:' && (host === 'drive.google.com' || host === 'docs.google.com')) return u.href;
    } catch (_) {}
    return '';
  }

  function showAlert(msg) {
    const el = $('portal-alert');
    if (!el) return;
    if (!msg) {
      el.hidden = true;
      el.textContent = '';
    } else {
      el.textContent = msg;
      el.hidden = false;
    }
  }

  function setView(name) {
    state.view = name;
    ['loading', 'disabled', 'guest', 'terms', 'dashboard'].forEach(v => {
      const sec = $('state-' + v);
      if (sec) sec.hidden = v !== name;
    });
  }

  function applyTheme(theme) {
    state.theme = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', state.theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', state.theme === 'dark' ? '#071426' : '#f4f6f8');
    const btn = $('portal-theme-toggle');
    if (btn) {
      btn.textContent = state.theme === 'dark' ? '☀️' : '🌙';
      btn.setAttribute('aria-pressed', state.theme === 'dark' ? 'true' : 'false');
    }
  }

  function applyLanguage(lang) {
    state.lang = lang === 'en' ? 'en' : 'th';
    document.documentElement.lang = state.lang;
    document.querySelectorAll('.portal-lang-btn').forEach(btn => {
      const active = btn.getAttribute('data-lang') === state.lang;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    const textMap = [
      ['portal-brand-sub', 'brandSub'],
      ['portal-back-storefront', 'backStorefront'],
      ['portal-eyebrow', 'eyebrow'],
      ['portal-title', 'title'],
      ['portal-lead', 'lead'],
      ['loading-title', 'loadingTitle'],
      ['loading-desc', 'loadingDesc'],
      ['disabled-badge', 'disabledBadge'],
      ['disabled-title', 'disabledTitle'],
      ['disabled-desc', 'disabledDesc'],
      ['disabled-tip-title', 'disabledTipTitle'],
      ['disabled-keyword', 'disabledKeyword'],
      ['copy-keyword-btn', 'copyBtn'],
      ['disabled-line-cta', 'disabledLineCta'],
      ['disabled-storefront-cta', 'disabledStorefrontCta'],
      ['step-1-title', 'step1Title'],
      ['step-1-desc', 'step1Desc'],
      ['step-2-title', 'step2Title'],
      ['step-2-desc', 'step2Desc'],
      ['step-3-title', 'step3Title'],
      ['step-3-desc', 'step3Desc'],
      ['guest-badge', 'guestBadge'],
      ['guest-title', 'guestTitle'],
      ['guest-desc', 'guestDesc'],
      ['trust-1', 'trust1'],
      ['trust-2', 'trust2'],
      ['trust-3', 'trust3'],
      ['line-login-btn', 'lineLoginBtn'],
      ['guest-line-oa-cta', 'guestLineOa'],
      ['terms-badge', 'termsBadge'],
      ['terms-title', 'termsTitle'],
      ['terms-desc', 'termsDesc'],
      ['portal-terms-submit', 'termsSubmit'],
      ['portal-terms-logout', 'termsLogout'],
      ['session-pill-text', 'sessionPill'],
      ['portal-refresh-btn', 'refreshBtn'],
      ['portal-logout-btn', 'logoutBtn'],
      ['kpi-active-label', 'kpiActive'],
      ['kpi-completed-label', 'kpiCompleted'],
      ['kpi-files-label', 'kpiFiles'],
      ['tab-active', 'tabActive'],
      ['tab-files', 'tabFiles'],
      ['tab-past', 'tabPast'],
      ['drive-tip-title', 'driveTipTitle'],
      ['drive-tip-desc', 'driveTipDesc'],
      ['footer-storefront', 'footerStorefront'],
      ['footer-terms', 'footerTerms'],
      ['footer-privacy', 'footerPrivacy']
    ];
    textMap.forEach(([id, key]) => {
      const el = $(id);
      if (el) el.textContent = t(key);
    });

    const termsHref = state.lang === 'en' ? '/en/terms/' : '/terms/';
    const privacyHref = state.lang === 'en' ? '/en/privacy/' : '/privacy/';
    if ($('footer-terms')) $('footer-terms').setAttribute('href', termsHref);
    if ($('footer-privacy')) $('footer-privacy').setAttribute('href', privacyHref);

    const tipDesc = $('disabled-tip-desc');
    if (tipDesc) {
      tipDesc.replaceChildren();
      const kwCode = document.createElement('code');
      kwCode.id = 'disabled-keyword';
      kwCode.textContent = t('disabledKeyword');
      const exCode = document.createElement('code');
      exCode.textContent = state.lang === 'en' ? 'check status BK-20261218-001' : 'เช็คสถานะ BK-20261218-001';
      if (state.lang === 'en') {
        tipDesc.append('Enter an optional booking ID (e.g. ', exCode, ') and tap below — LINE OA opens pre-filled with ', kwCode, ' so you just tap Send.');
      } else {
        tipDesc.append('กรอกรหัสจอง (ไม่ใส่ก็ได้ เช่น ', exCode, ') แล้วกดปุ่มด้านล่าง ระบบจะเปิดแชท LINE OA พร้อมข้อความ ', kwCode, ' ให้อัตโนมัติ แค่กดส่งก็เห็นสถานะคิวทันที');
      }
    }

    const termsLbl = $('portal-terms-label');
    if (termsLbl) {
      termsLbl.replaceChildren();
      const aTerms = document.createElement('a');
      aTerms.href = termsHref;
      aTerms.target = '_blank';
      aTerms.rel = 'noopener noreferrer';
      aTerms.textContent = t('footerTerms');
      const aPrivacy = document.createElement('a');
      aPrivacy.href = privacyHref;
      aPrivacy.target = '_blank';
      aPrivacy.rel = 'noopener noreferrer';
      aPrivacy.textContent = t('footerPrivacy');
      if (state.lang === 'en') {
        termsLbl.append('I have read and accept ', aTerms, ' and acknowledge ', aPrivacy);
      } else {
        termsLbl.append('ฉันได้อ่านและยอมรับ ', aTerms, ' และรับทราบ ', aPrivacy);
      }
    }

    if ($('quick-booking-id')) {
      $('quick-booking-id').placeholder = t('quickBookingPlaceholder');
    }
    syncQuickLineLink();

    if (state.view === 'dashboard') renderBookings();
  }

  function sanitizeBookingCode(raw) {
    const cleaned = String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24);
    return /^BK-\d{8}-\d{3,4}$/.test(cleaned) ? cleaned : '';
  }

  function buildQuickLineMessage() {
    const base = t('disabledKeyword');
    const raw = $('quick-booking-id') ? $('quick-booking-id').value : '';
    const bk = sanitizeBookingCode(raw);
    return bk ? `${base} ${bk}` : base;
  }

  function syncQuickLineLink() {
    const cta = $('disabled-line-cta');
    if (!cta) return;
    const msg = buildQuickLineMessage();
    cta.setAttribute('href', 'https://line.me/R/oaMessage/@827blnmo/?' + encodeURIComponent(msg));
  }

  function renderBookingCard(b) {
    const card = document.createElement('article');
    card.className = 'booking-card';

    const top = document.createElement('div');
    top.className = 'booking-card-top';

    const titleWrap = document.createElement('div');
    const idEl = document.createElement('div');
    idEl.className = 'booking-id';
    idEl.textContent = b.booking_id || '';
    const h3 = document.createElement('h3');
    h3.className = 'booking-title';
    h3.textContent = b.event_name || b.event_id || (state.lang === 'en' ? 'Rental Booking' : 'รายการเช่า');
    titleWrap.appendChild(idEl);
    titleWrap.appendChild(h3);

    const st = statusInfo(b.booking_status);
    const badge = document.createElement('span');
    badge.className = 'portal-badge ' + st.cls;
    badge.textContent = st.label;

    top.appendChild(titleWrap);
    top.appendChild(badge);
    card.appendChild(top);

    const meta = document.createElement('div');
    meta.className = 'booking-meta';
    const fields = [
      [t('labelDate'), b.event_date || '—'],
      [t('labelPackage'), packageLabel(b.package_type)],
      [t('labelPrice'), formatPrice(b.package_price)],
      [t('labelPickup'), b.pickup_time || '—']
    ];
    fields.forEach(([lbl, val]) => {
      const box = document.createElement('div');
      const sp = document.createElement('span');
      sp.textContent = lbl;
      const stEl = document.createElement('strong');
      stEl.textContent = val;
      box.appendChild(sp);
      box.appendChild(stEl);
      meta.appendChild(box);
    });
    card.appendChild(meta);

    const actions = document.createElement('div');
    actions.className = 'booking-actions';
    const driveHref = safeDriveHref(b.drive_link);
    if (driveHref) {
      const a = document.createElement('a');
      a.className = 'portal-btn primary';
      a.href = driveHref;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = t('openDrive');
      actions.appendChild(a);
    } else if (['pending', 'confirmed', 'prepared', 'picked_up', 'returned'].includes(String(b.booking_status || '').toLowerCase())) {
      const note = document.createElement('span');
      note.className = 'portal-badge info';
      note.textContent = t('drivePending');
      actions.appendChild(note);
    }
    if (actions.childNodes.length) card.appendChild(actions);
    return card;
  }

  function renderBookings() {
    const summary = state.bookings.summary || {};
    if ($('kpi-active')) $('kpi-active').textContent = String(summary.active_count || 0);
    if ($('kpi-completed')) $('kpi-completed').textContent = String(summary.completed_count || 0);
    if ($('kpi-files')) $('kpi-files').textContent = String(summary.files_ready_count || 0);

    const list = $('portal-bookings-list');
    if (!list) return;
    list.replaceChildren();

    const active = state.bookings.active_bookings || [];
    const past = state.bookings.past_bookings || [];
    let rows = active;
    if (state.tab === 'past') rows = past;
    else if (state.tab === 'files') rows = [...active, ...past].filter(b => Boolean(safeDriveHref(b.drive_link)));

    if (!rows.length) {
      const empty = document.createElement('div');
      empty.className = 'portal-empty';
      const strong = document.createElement('strong');
      const p = document.createElement('p');
      if (state.tab === 'files') {
        strong.textContent = t('emptyFilesTitle');
        p.textContent = t('emptyFilesDesc');
      } else if (state.tab === 'past') {
        strong.textContent = t('emptyPastTitle');
        p.textContent = t('emptyPastDesc');
      } else {
        strong.textContent = t('emptyActiveTitle');
        p.textContent = t('emptyActiveDesc');
      }
      empty.appendChild(strong);
      empty.appendChild(p);
      list.appendChild(empty);
      return;
    }

    rows.forEach(b => list.appendChild(renderBookingCard(b)));
  }

  function clearBookingsDom() {
    state.bookings = { active_bookings: [], past_bookings: [], summary: { active_count: 0, completed_count: 0, files_ready_count: 0, total_count: 0 } };
    if ($('portal-bookings-list')) $('portal-bookings-list').replaceChildren();
  }

  async function fetchBookings() {
    showAlert('');
    const btn = $('portal-refresh-btn');
    if (btn) btn.disabled = true;
    try {
      const res = await fetch(AUTH_API + '?action=bookings', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json' }
      });
      if (res.status === 404) {
        clearBookingsDom();
        setView('disabled');
        return;
      }
      if (res.status === 401 || res.status === 403) {
        const errBody = await res.json().catch(() => null);
        clearBookingsDom();
        if (res.status === 403 && errBody && errBody.status === 'TERMS_ACCEPTANCE_REQUIRED') {
          setView('terms');
          return;
        }
        state.csrf = '';
        setView('guest');
        showAlert(t('errSessionExpired'));
        return;
      }
      if (!res.ok) throw new Error('BOOKINGS_HTTP_' + res.status);
      const data = await res.json();
      if (!data || data.ok !== true) throw new Error('BOOKINGS_INVALID');
      state.bookings = {
        active_bookings: Array.isArray(data.active_bookings) ? data.active_bookings : [],
        past_bookings: Array.isArray(data.past_bookings) ? data.past_bookings : [],
        summary: data.summary || { active_count: 0, completed_count: 0, files_ready_count: 0, total_count: 0 }
      };
      setView('dashboard');
      renderBookings();
    } catch (_) {
      setView('dashboard');
      renderBookings();
      showAlert(t('errLoadFailed'));
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function bootstrap() {
    showAlert('');
    setView('loading');
    try {
      const res = await fetch(AUTH_API + '?action=session', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json' }
      });
      if (res.status === 404) {
        clearBookingsDom();
        setView('disabled');
        return;
      }
      if (!res.ok) throw new Error('SESSION_HTTP_' + res.status);
      const session = await res.json();
      if (!session || session.authenticated !== true) {
        clearBookingsDom();
        state.csrf = '';
        setView('guest');
        return;
      }
      state.csrf = String(session.csrf || '');
      state.termsVersion = String(session.terms_version || TERMS_VERSION);
      if (session.skip_agreement !== true) {
        clearBookingsDom();
        setView('terms');
        return;
      }
      await fetchBookings();
    } catch (_) {
      clearBookingsDom();
      setView('guest');
      showAlert(t('errLoadFailed'));
    }
  }

  async function submitTerms() {
    const check = $('portal-terms-check');
    const submitBtn = $('portal-terms-submit');
    if (!check || !check.checked || !state.csrf) return;
    showAlert('');
    submitBtn.disabled = true;
    try {
      const res = await fetch(AUTH_API + '?action=accept', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'x-kk-csrf': state.csrf
        },
        body: JSON.stringify({ accept: true, terms_version: state.termsVersion })
      });
      if (res.status === 401 || res.status === 403) {
        setView('guest');
        showAlert(t('errSessionExpired'));
        return;
      }
      if (!res.ok) throw new Error('ACCEPT_FAILED');
      await fetchBookings();
    } catch (_) {
      submitBtn.disabled = false;
      showAlert(t('errAcceptFailed'));
    }
  }

  async function logout() {
    showAlert('');
    try {
      const res = await fetch(AUTH_API + '?action=logout', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: state.csrf ? { Accept: 'application/json', 'x-kk-csrf': state.csrf } : { Accept: 'application/json' }
      });
      if (!res.ok && res.status !== 401) throw new Error('LOGOUT_FAILED');
      clearBookingsDom();
      state.csrf = '';
      setView('guest');
    } catch (_) {
      showAlert(t('errLogoutFailed'));
    }
  }

  function initPreferences() {
    let lang = 'th';
    let theme = 'light';
    try {
      const p = new URLSearchParams(window.location.search);
      const qLang = p.get('lang');
      const savedLang = localStorage.getItem('kk_public_language');
      if (qLang === 'en' || qLang === 'th') lang = qLang;
      else if (savedLang === 'en') lang = 'en';
      if (localStorage.getItem('kk_public_theme') === 'dark') theme = 'dark';
    } catch (_) {}
    applyTheme(theme);
    applyLanguage(lang);
  }

  function bindEvents() {
    if ($('portal-theme-toggle')) {
      $('portal-theme-toggle').addEventListener('click', () => {
        const next = state.theme === 'dark' ? 'light' : 'dark';
        try { localStorage.setItem('kk_public_theme', next); } catch (_) {}
        applyTheme(next);
      });
    }

    document.querySelectorAll('.portal-lang-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const next = btn.getAttribute('data-lang') === 'en' ? 'en' : 'th';
        try { localStorage.setItem('kk_public_language', next); } catch (_) {}
        applyLanguage(next);
      });
    });

    if ($('quick-booking-id')) {
      $('quick-booking-id').addEventListener('input', syncQuickLineLink);
    }

    if ($('copy-keyword-btn')) {
      $('copy-keyword-btn').addEventListener('click', async () => {
        const kw = buildQuickLineMessage();
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(kw);
          }
          $('copy-keyword-btn').textContent = t('copiedBtn');
          setTimeout(() => {
            if ($('copy-keyword-btn')) $('copy-keyword-btn').textContent = t('copyBtn');
          }, 1800);
        } catch (_) {}
      });
    }

    if ($('portal-terms-check')) {
      $('portal-terms-check').addEventListener('change', () => {
        if ($('portal-terms-submit')) $('portal-terms-submit').disabled = !$('portal-terms-check').checked;
      });
    }

    if ($('portal-terms-submit')) $('portal-terms-submit').addEventListener('click', submitTerms);
    if ($('portal-terms-logout')) $('portal-terms-logout').addEventListener('click', logout);
    if ($('portal-logout-btn')) $('portal-logout-btn').addEventListener('click', logout);
    if ($('portal-refresh-btn')) $('portal-refresh-btn').addEventListener('click', fetchBookings);

    document.querySelectorAll('.portal-tab').forEach(btn => {
      btn.addEventListener('click', () => {
        state.tab = btn.getAttribute('data-tab') || 'active';
        document.querySelectorAll('.portal-tab').forEach(b => {
          const active = b === btn;
          b.classList.toggle('active', active);
          b.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        renderBookings();
      });
    });
  }

  initPreferences();
  bindEvents();
  bootstrap();
})();

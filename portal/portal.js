(function () {
  'use strict';

  const AUTH_API = '/api/kk-customer-auth';
  const MEDIA_API = '/api/portal/media';
  const TERMS_VERSION = 'KK-TERMS-2026-11-06';
  const $ = id => document.getElementById(id);

  const state = {
    lang: 'th',
    theme: 'light',
    view: 'loading',
    tab: 'active',
    csrf: '',
    termsVersion: TERMS_VERSION,
    alertKey: '',
    alertRetry: null,
    mediaByBooking: {},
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
      quickBookingPlaceholder: 'เช่น BK-20261218-001 (ไม่ใส่ก็ได้)',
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
      labelReturn: 'เวลาคืนเครื่อง',
      labelPayment: 'สถานะการชำระเงิน',
      payPaid: 'ชำระแล้ว',
      payUnpaid: 'ชำระตอนรับเครื่องหน้างาน',
      payPartial: 'ชำระบางส่วน',
      payRefunded: 'คืนเงินแล้ว',
      openDrive: 'เปิดโฟลเดอร์ Drive ↗',
      openMediaGallery: '🎬 ดูแกลเลอรีวิดีโอ 4K / 1080p',
      hideMediaGallery: 'ซ่อนแกลเลอรีวิดีโอ',
      mediaLoading: 'กำลังโหลดรายการวิดีโอจาก Google Drive...',
      mediaLoadError: 'ไม่สามารถโหลดรายการวิดีโอได้ชั่วคราว สามารถกดเปิดโฟลเดอร์ Drive โดยตรงได้',
      mediaEmpty: 'ยังไม่มีไฟล์วิดีโอในโฟลเดอร์นี้',
      mediaRetryBtn: 'โหลดใหม่',
      mediaPreviewBtn: 'พรีวิววิดีโอ',
      mediaDownload4k: '🎬 โหลด 4K ต้นฉบับ',
      mediaDownload1080p: '⚡ โหลด 1080p คมชัดพิเศษ',
      mediaPending1080p: 'กำลังเตรียมไฟล์ 1080p',
      mediaSize4kPrefix: '4K',
      mediaSize1080pPrefix: '1080p',
      mediaIosNote: '📱 ผู้ใช้ iPhone/Safari: ไฟล์ .mp4 จะบันทึกเข้าแอป Files (ไฟล์) ก่อน จากนั้นเปิดไฟล์แล้วกดแชร์ → Save Video เพื่อลงแอปรูปภาพ (Photos)',
      mediaModalCloseAria: 'ปิดหน้าต่างพรีวิว',
      drivePending: 'รออัปโหลดไฟล์หลังจบงาน',
      driveKeepUntil: 'กำหนดดาวน์โหลดโดยประมาณ',
      driveExpiringSoon: 'ใกล้ครบ 30 วันโดยประมาณ',
      driveExpired: 'ผ่านช่วงเก็บไฟล์ประมาณ 30 วันแล้ว สอบถามร้านทาง LINE OA ได้',
      timelineAria: 'ขั้นตอนสถานะการเช่า',
      skipLink: 'ข้ามไปเนื้อหาหลัก',
      themeToggleAria: 'สลับธีมมืด/สว่าง',
      langGroupAria: 'เลือกภาษา',
      kpiAria: 'สรุปคิวของคุณ',
      tabsAria: 'ตัวกรองรายการจอง',
      stepsAria: 'ขั้นตอนใช้งานบริการ',
      footerNavAria: 'ลิงก์สำคัญ',
      errSessionExpired: 'เซสชันหมดอายุแล้ว กรุณาเข้าสู่ระบบผ่าน LINE ใหม่อีกครั้ง',
      errLoginCancelled: 'ยกเลิกการเข้าสู่ระบบผ่าน LINE แล้ว สามารถกดเข้าสู่ระบบใหม่ได้ทุกเมื่อ',
      errAccessDenied: 'บัญชี LINE นี้ยังไม่ได้รับสิทธิ์เข้าใช้งานพอร์ทัลในช่วงทดสอบ สามารถเช็กคิวผ่าน LINE OA ได้ทันที',
      errLoadFailed: 'ไม่สามารถโหลดรายการจองได้ชั่วคราว กรุณาลองกดรีเฟรชอีกครั้ง',
      errAcceptFailed: 'ไม่สามารถบันทึกการยอมรับเงื่อนไขได้ กรุณาลองใหม่อีกครั้ง',
      errLogoutFailed: 'ไม่สามารถออกจากระบบได้ กรุณาลองใหม่อีกครั้ง',
      retryActionBtn: 'ลองใหม่อีกครั้ง',
      copyBookingIdBtn: 'คัดลอกรหัส',
      copiedBookingIdBtn: 'คัดลอกแล้ว ✓',
      copyFailedBtn: 'คัดลอกไม่สำเร็จ',
      benefitsBadge: 'สิทธิประโยชน์มาตรฐานของร้าน',
      benefitsTitle: 'สิ่งที่ลูกค้าทุกคนได้รับเมื่อเช่ากับ KK Phone Rental',
      benefitsNote: 'เงื่อนไขส่วนลดรายบุคคลจะยืนยันตามประวัติการจองจริงในระบบของร้าน',
      ben1Title: 'ไม่มีมัดจำ · ฟรีประกันเครื่อง',
      ben1Desc: 'เพียงฟอล X ของร้าน จองคิวล่วงหน้าได้ทันทีและชำระตอนรับเครื่องหน้างาน',
      ben2Title: 'ลูกค้าใหม่ลด ฿40 / ลูกค้าเก่ามีรีวิวลด ฿100',
      ben2Desc: 'แจ้งแอดมินตอนจองเพื่อตรวจสอบสิทธิ์ส่วนลดตามประวัติการเช่าจริง',
      ben3Title: 'รับ–คืนหน้างาน + สอนใช้งาน',
      ben3Desc: 'พร้อมกระเป๋า แบตสำรอง พัดลม และทีมงานช่วยตั้งค่าถ่ายคอนเสิร์ต',
      ben4Title: 'เก็บไฟล์ Google Drive ฟรี 30 วัน',
      ben4Desc: 'หลังคืนเครื่อง ทางร้านอัปโหลดไฟล์เต็มความละเอียดให้ดาวน์โหลดปลอดภัย',
      navAria: 'เมนูหลัก',
      navExplore: 'คอนเสิร์ต',
      navQueue: 'คิวของฉัน',
      navDrive: 'ไฟล์ Drive',
      navGuide: 'เลนส์ & คู่มือ',
      faqBadge: 'ศูนย์ช่วยเหลือ',
      faqTitle: 'คำถามที่พบบ่อย (Help Center)',
      faqQ1: 'ยังเข้าสู่ระบบ LINE บนหน้าเว็บไม่ได้ เช็กคิวอย่างไร?',
      faqA1: 'กดปุ่ม "เช็กคิวทันทีผ่าน LINE OA" ด้านบน หรือพิมพ์คำว่า เช็คสถานะ ในแชท LINE @827blnmo เพื่อดูสถานะคิวและลิงก์ไฟล์ได้ทันที',
      faqQ2: 'ไฟล์ Google Drive จะได้รับเมื่อไร และเก็บไว้นานกี่วัน?',
      faqA2: 'หลังคืนเครื่องหน้างาน ทางร้านจะทยอยอัปโหลดไฟล์เต็มความละเอียดขึ้น Google Drive และเก็บไว้ให้ประมาณ 30 วัน แนะนำกดดาวน์โหลดลงเครื่องทันที',
      faqQ3: 'ต้องโอนมัดจำก่อนไหม และชำระเงินตอนไหน?',
      faqA3: 'ไม่เก็บมัดจำล่วงหน้าครับ ลูกค้าสามารถตรวจเช็กสภาพเครื่องและชำระค่าเช่าตอนรับเครื่องที่หน้างานได้เลย',
      faqQ4: 'เปลี่ยนบัญชี LINE หรือไม่พบรายการจองในพอร์ทัล ต้องทำอย่างไร?',
      faqA4: 'เพื่อความปลอดภัย ข้อมูลคิวจะผูกกับบัญชี LINE ที่ใช้จองเท่านั้น หากเปลี่ยนบัญชีกรุณาแจ้งรหัสจองให้แอดมินตรวจสอบผ่าน LINE OA @827blnmo'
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
      labelReturn: 'Return time',
      labelPayment: 'Payment status',
      payPaid: 'Paid',
      payUnpaid: 'Pay at venue handover',
      payPartial: 'Partially paid',
      payRefunded: 'Refunded',
      openDrive: 'Open Drive Folder ↗',
      openMediaGallery: '🎬 View 4K / 1080p Video Gallery',
      hideMediaGallery: 'Hide Video Gallery',
      mediaLoading: 'Loading video list from Google Drive...',
      mediaLoadError: 'Unable to load the video list right now. You can open the Drive folder directly.',
      mediaEmpty: 'No video clips found in this folder yet.',
      mediaRetryBtn: 'Retry',
      mediaPreviewBtn: 'Preview clip',
      mediaDownload4k: '🎬 โหลด 4K ต้นฉบับ',
      mediaDownload1080p: '⚡ โหลด 1080p คมชัดพิเศษ',
      mediaPending1080p: 'กำลังเตรียมไฟล์ 1080p',
      mediaSize4kPrefix: '4K',
      mediaSize1080pPrefix: '1080p',
      mediaIosNote: '📱 iPhone / Safari tip: Downloaded .mp4 files save to the Files app first — open the file and tap Share → Save Video to add to Photos.',
      mediaModalCloseAria: 'Close video preview',
      drivePending: 'Files will appear after event completion',
      driveKeepUntil: 'Suggested download date (estimated)',
      driveExpiringSoon: 'Approaching 30 days (estimated)',
      driveExpired: 'Past the estimated 30 days (ask staff on LINE OA)',
      timelineAria: 'Rental status timeline',
      skipLink: 'Skip to main content',
      themeToggleAria: 'Toggle dark or light theme',
      langGroupAria: 'Choose language',
      kpiAria: 'Your booking summary',
      tabsAria: 'Booking filter tabs',
      stepsAria: 'How rental service works',
      footerNavAria: 'Portal links',
      errSessionExpired: 'Your session expired. Please sign in with LINE again.',
      errLoginCancelled: 'LINE sign-in was cancelled. You can try signing in again anytime.',
      errAccessDenied: 'This LINE account is not enabled for portal preview access yet. You can check status via LINE OA right away.',
      errLoadFailed: 'Unable to load your bookings right now. Please try refreshing.',
      errAcceptFailed: 'Could not save your Terms acceptance. Please try again.',
      errLogoutFailed: 'Could not complete sign out. Please try again.',
      retryActionBtn: 'Try again',
      copyBookingIdBtn: 'Copy ID',
      copiedBookingIdBtn: 'Copied ✓',
      copyFailedBtn: 'Copy failed',
      benefitsBadge: 'Standard Store Policy',
      benefitsTitle: 'What every KK Phone Rental customer gets',
      benefitsNote: 'Individual discount eligibility is confirmed against your actual rental record.',
      ben1Title: 'Zero Deposit · Free Insurance',
      ben1Desc: 'Follow our X account to book ahead with no deposit and pay at venue handover.',
      ben2Title: 'New −40 THB / Returning Review −100 THB',
      ben2Desc: 'Let staff know when booking so we can verify your eligible discount tier.',
      ben3Title: 'On-site Handover + Setup Guidance',
      ben3Desc: 'Includes carry pouch, power bank, mini fan, and concert camera setup tips.',
      ben4Title: 'Free 30-Day Google Drive Storage',
      ben4Desc: 'Full-resolution concert photos and videos uploaded safely after return.',
      navAria: 'Main navigation',
      navExplore: 'Concerts',
      navQueue: 'My Queue',
      navDrive: 'Drive Files',
      navGuide: 'Lens & Guide',
      faqBadge: 'Help Center',
      faqTitle: 'Frequently Asked Questions',
      faqQ1: 'How do I check my booking if web LINE Login is not active yet?',
      faqA1: 'Tap "Check status via LINE OA" above or send "check status" in LINE OA @827blnmo to get your live status and Drive link right away.',
      faqQ2: 'When will my Google Drive files be ready and how long are they kept?',
      faqA2: 'After on-site return, staff upload full-resolution files to Google Drive and retain them for ~30 days. Download them to your device promptly.',
      faqQ3: 'Is an upfront deposit required, and when do I pay?',
      faqA3: 'No upfront deposit is required. Inspect the device and pay in person when picking up at the venue.',
      faqQ4: 'I switched LINE accounts or do not see my booking here — what should I do?',
      faqA4: 'For customer privacy, bookings are strictly tied to the LINE account used to reserve. Contact staff on LINE OA @827blnmo with your Booking ID.'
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
      completed: { label: en ? '✓ Completed' : '✓ เสร็จสิ้นแล้ว', cls: 'ok' },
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

  function showAlert(msgOrKey, onRetry) {
    const el = $('portal-alert');
    if (!el) return;
    el.replaceChildren();
    if (!msgOrKey) {
      state.alertKey = '';
      state.alertRetry = null;
      el.hidden = true;
      return;
    }
    const isKey = Boolean(COPY.th && Object.prototype.hasOwnProperty.call(COPY.th, msgOrKey));
    state.alertKey = isKey ? msgOrKey : '';
    state.alertRetry = typeof onRetry === 'function' ? onRetry : null;
    const span = document.createElement('span');
    span.textContent = isKey ? t(msgOrKey) : msgOrKey;
    el.appendChild(span);
    if (state.alertRetry) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'portal-alert-retry';
      btn.id = 'portal-alert-retry-btn';
      btn.textContent = t('retryActionBtn');
      btn.addEventListener('click', state.alertRetry);
      el.appendChild(btn);
    }
    el.hidden = false;
  }

  function setView(name) {
    state.view = name;
    ['loading', 'disabled', 'guest', 'terms', 'dashboard'].forEach(v => {
      const sec = $('state-' + v);
      if (sec) sec.hidden = v !== name;
    });
    const helper = $('portal-guest-helper');
    if (helper) helper.hidden = !(name === 'disabled' || name === 'guest');
    const headerLogout = $('portal-header-logout-btn');
    if (headerLogout) headerLogout.hidden = !(name === 'terms' || name === 'dashboard');
  }

  function applyTheme(theme) {
    state.theme = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', state.theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', state.theme === 'dark' ? '#07080a' : '#f6f5f1');
    const btn = $('portal-theme-toggle');
    if (btn) {
      btn.setAttribute('aria-pressed', state.theme === 'dark' ? 'true' : 'false');
    }
  }

  function applyLanguage(lang) {
    state.lang = lang === 'en' ? 'en' : 'th';
    document.documentElement.lang = state.lang;
    document.title = state.lang === 'en'
      ? 'KK Phone Rental | Check Queue & Receive Files (Customer Portal)'
      : 'KK Phone Rental | เช็กคิวและรับไฟล์ (Customer Portal)';
    document.querySelectorAll('.portal-lang-btn').forEach(btn => {
      const active = btn.getAttribute('data-lang') === state.lang;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    const textMap = [
      ['portal-brand-sub', 'brandSub'],
      ['portal-back-storefront', 'backStorefront'],
      ['portal-header-logout-btn', 'logoutBtn'],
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
      ['footer-privacy', 'footerPrivacy'],
      ['benefits-badge', 'benefitsBadge'],
      ['benefits-title', 'benefitsTitle'],
      ['benefits-note', 'benefitsNote'],
      ['ben-1-title', 'ben1Title'],
      ['ben-1-desc', 'ben1Desc'],
      ['ben-2-title', 'ben2Title'],
      ['ben-2-desc', 'ben2Desc'],
      ['ben-3-title', 'ben3Title'],
      ['ben-3-desc', 'ben3Desc'],
      ['ben-4-title', 'ben4Title'],
      ['ben-4-desc', 'ben4Desc'],
      ['faq-badge', 'faqBadge'],
      ['faq-title', 'faqTitle'],
      ['faq-q1', 'faqQ1'],
      ['faq-a1', 'faqA1'],
      ['faq-q2', 'faqQ2'],
      ['faq-a2', 'faqA2'],
      ['faq-q3', 'faqQ3'],
      ['faq-a3', 'faqA3'],
      ['faq-q4', 'faqQ4'],
      ['faq-a4', 'faqA4'],
      ['portal-desk-explore', 'navExplore'],
      ['portal-desk-queue', 'navQueue'],
      ['portal-desk-drive', 'navDrive'],
      ['portal-desk-guide', 'navGuide'],
      ['portal-bnav-explore-label', 'navExplore'],
      ['portal-bnav-queue-label', 'navQueue'],
      ['portal-bnav-drive-label', 'navDrive'],
      ['portal-bnav-guide-label', 'navGuide']
    ];
    textMap.forEach(([id, key]) => {
      const el = $(id);
      if (el) el.textContent = t(key);
    });

    const termsHref = state.lang === 'en' ? '/en/terms/' : '/terms/';
    const privacyHref = state.lang === 'en' ? '/en/privacy/' : '/privacy/';
    if ($('footer-terms')) $('footer-terms').setAttribute('href', termsHref);
    if ($('footer-privacy')) $('footer-privacy').setAttribute('href', privacyHref);

    const skipEl = document.querySelector('.skip-link');
    if (skipEl) skipEl.textContent = t('skipLink');
    if ($('portal-theme-toggle')) $('portal-theme-toggle').setAttribute('aria-label', t('themeToggleAria'));
    const langGroup = document.querySelector('.portal-lang-switch');
    if (langGroup) langGroup.setAttribute('aria-label', t('langGroupAria'));
    const kpiSec = document.querySelector('.portal-kpis');
    if (kpiSec) kpiSec.setAttribute('aria-label', t('kpiAria'));
    const tabsEl = document.querySelector('.portal-tabs');
    if (tabsEl) tabsEl.setAttribute('aria-label', t('tabsAria'));
    if ($('portal-steps-list')) $('portal-steps-list').setAttribute('aria-label', t('stepsAria'));
    if ($('portal-footer-nav')) $('portal-footer-nav').setAttribute('aria-label', t('footerNavAria'));
    if ($('portal-desktop-app-nav')) $('portal-desktop-app-nav').setAttribute('aria-label', t('navAria'));
    if ($('portal-bottom-nav')) $('portal-bottom-nav').setAttribute('aria-label', t('navAria'));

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

    if (state.alertKey) showAlert(state.alertKey, state.alertRetry);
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

  const TIMELINE_ORDER = ['pending', 'confirmed', 'prepared', 'picked_up', 'returned', 'uploaded', 'completed'];

  function timelineStepLabel(stepKey) {
    const en = state.lang === 'en';
    const labels = {
      pending: en ? 'Requested' : 'จองคิว',
      confirmed: en ? 'Confirmed' : 'ยืนยันแล้ว',
      prepared: en ? 'Prepared' : 'เตรียมเครื่อง',
      picked_up: en ? 'Picked up' : 'รับเครื่อง',
      returned: en ? 'Returned' : 'คืนเครื่อง',
      uploaded: en ? 'Files ready' : 'อัปไฟล์แล้ว',
      completed: en ? 'Completed' : 'เสร็จสิ้น'
    };
    return labels[stepKey] || stepKey;
  }

  function paymentLabel(raw) {
    const k = String(raw || '').trim().toLowerCase();
    if (!k) return '';
    if (k === 'paid' || k === 'completed' || k === 'settled') return t('payPaid');
    if (k === 'unpaid' || k === 'pending' || k === 'due') return t('payUnpaid');
    if (k === 'partial') return t('payPartial');
    if (k === 'refunded') return t('payRefunded');
    return String(raw || '').trim();
  }

  const TH_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
  const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function parseEventDateUtc(raw) {
    const s = String(raw || '').trim();
    if (!s) return NaN;
    if (/^\d{5}(?:\.\d+)?$/.test(s)) {
      const serial = Number(s);
      if (Number.isFinite(serial) && serial >= 40000 && serial <= 70000) {
        return Date.UTC(1899, 11, 30) + Math.floor(serial) * 86400000;
      }
    }
    let y = 0;
    let mo = 0;
    let da = 0;
    let m = s.match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/);
    if (m) {
      y = Number(m[1]);
      mo = Number(m[2]);
      da = Number(m[3]);
    } else {
      m = s.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
      if (!m) return NaN;
      da = Number(m[1]);
      mo = Number(m[2]);
      y = Number(m[3]);
    }
    if (y > 2500) y -= 543;
    if (y < 2000 || y > 2200 || mo < 1 || mo > 12 || da < 1 || da > 31) return NaN;
    const ts = Date.UTC(y, mo - 1, da);
    const check = new Date(ts);
    if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== da) return NaN;
    return ts;
  }

  function formatUtcDateLabel(ts) {
    if (!Number.isFinite(ts)) return '';
    const d = new Date(ts);
    const da = d.getUTCDate();
    const mo = d.getUTCMonth();
    const y = d.getUTCFullYear();
    if (state.lang === 'en') {
      return `${da} ${EN_MONTHS[mo]} ${y}`;
    }
    return `${da} ${TH_MONTHS[mo]} ${y + 543}`;
  }

  function formatEventDateDisplay(raw) {
    const ts = parseEventDateUtc(raw);
    if (Number.isFinite(ts)) return formatUtcDateLabel(ts);
    return String(raw || '').trim() || '—';
  }

  function driveRetentionInfo(bookingOrDate, nowMs) {
    // This is a download recommendation. Only the backend can see later Drive edits.
    const dates = bookingOrDate && typeof bookingOrDate === 'object'
      ? [bookingOrDate.event_date, bookingOrDate.drive_uploaded_at] : [bookingOrDate];
    const ts = Math.max(...dates.map(parseEventDateUtc).filter(Number.isFinite));
    if (!Number.isFinite(ts)) return null;
    const expireTs = ts + 30 * 86400000;
    const dateLabel = formatUtcDateLabel(expireTs);
    const now = Number.isFinite(nowMs) ? nowMs : Date.now();
    if (now >= expireTs) return { cls: 'expired', text: `${t('driveExpired')} (${dateLabel})` };
    const daysLeft = Math.ceil((expireTs - now) / 86400000);
    if (daysLeft <= 7) return { cls: 'warn', text: `${t('driveExpiringSoon')} · ${dateLabel}` };
    return { cls: '', text: `${t('driveKeepUntil')} ${dateLabel}` };
  }

  function renderBookingTimeline(statusRaw) {
    const s = String(statusRaw || '').trim().toLowerCase();
    const idx = TIMELINE_ORDER.indexOf(s);
    if (idx < 0) return null;
    const ol = document.createElement('ol');
    ol.className = 'booking-timeline';
    ol.setAttribute('aria-label', t('timelineAria'));
    const isDoneAll = s === 'completed';
    TIMELINE_ORDER.forEach((stepKey, i) => {
      const li = document.createElement('li');
      const stepCls = isDoneAll
        ? (i === idx ? ' done current is-completed' : ' done')
        : (i < idx ? ' done' : (i === idx ? ' current' : ''));
      li.className = 'booking-timeline-step' + stepCls;
      if (i === idx) li.setAttribute('aria-current', 'step');
      const dot = document.createElement('span');
      dot.className = 'booking-timeline-dot';
      dot.setAttribute('aria-hidden', 'true');
      const lbl = document.createElement('span');
      lbl.textContent = timelineStepLabel(stepKey);
      li.appendChild(dot);
      li.appendChild(lbl);
      ol.appendChild(li);
    });
    return ol;
  }

  function renderBookingCard(b) {
    const card = document.createElement('article');
    card.className = 'booking-card';

    const top = document.createElement('div');
    top.className = 'booking-card-top';

    const titleWrap = document.createElement('div');
    const idRow = document.createElement('div');
    idRow.className = 'booking-id-row';
    const idEl = document.createElement('div');
    idEl.className = 'booking-id';
    const bkId = String(b.booking_id || '').trim();
    idEl.textContent = bkId;
    idRow.appendChild(idEl);
    if (bkId) {
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'booking-copy-id-btn';
      copyBtn.textContent = t('copyBookingIdBtn');
      copyBtn.setAttribute('aria-label', `${t('copyBookingIdBtn')} ${bkId}`);
      copyBtn.addEventListener('click', async () => {
        try {
          if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
            throw new Error('CLIPBOARD_UNAVAILABLE');
          }
          await navigator.clipboard.writeText(bkId);
          copyBtn.textContent = t('copiedBookingIdBtn');
          setTimeout(() => { copyBtn.textContent = t('copyBookingIdBtn'); }, 1800);
        } catch (_) {
          copyBtn.textContent = t('copyFailedBtn');
          setTimeout(() => { copyBtn.textContent = t('copyBookingIdBtn'); }, 2200);
        }
      });
      idRow.appendChild(copyBtn);
    }
    const h3 = document.createElement('h3');
    h3.className = 'booking-title';
    h3.textContent = b.event_name || b.event_id || (state.lang === 'en' ? 'Rental Booking' : 'รายการเช่า');
    titleWrap.appendChild(idRow);
    titleWrap.appendChild(h3);

    const st = statusInfo(b.booking_status);
    const badge = document.createElement('span');
    badge.className = 'portal-badge ' + st.cls;
    badge.textContent = st.label;

    top.appendChild(titleWrap);
    top.appendChild(badge);
    card.appendChild(top);

    const timeline = renderBookingTimeline(b.booking_status);
    if (timeline) card.appendChild(timeline);

    const meta = document.createElement('div');
    meta.className = 'booking-meta';
    const fields = [
      [t('labelDate'), formatEventDateDisplay(b.event_date)],
      [t('labelPackage'), packageLabel(b.package_type)],
      [t('labelPrice'), formatPrice(b.package_price)],
      [t('labelPickup'), b.pickup_time || '—']
    ];
    if (b.return_time) fields.push([t('labelReturn'), b.return_time]);
    const payText = paymentLabel(b.payment_status);
    if (payText) fields.push([t('labelPayment'), payText]);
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
      if (bkId) {
        const mediaEntry = state.mediaByBooking[bkId];
        const galleryBtn = document.createElement('button');
        galleryBtn.type = 'button';
        galleryBtn.className = 'portal-btn primary';
        galleryBtn.textContent = mediaEntry && mediaEntry.open ? t('hideMediaGallery') : t('openMediaGallery');
        galleryBtn.addEventListener('click', () => loadBookingMedia(bkId));
        actions.appendChild(galleryBtn);
      }
      const a = document.createElement('a');
      a.className = 'portal-btn secondary';
      a.href = driveHref;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = t('openDrive');
      actions.appendChild(a);
      const retention = driveRetentionInfo(b);
      if (retention) {
        const retEl = document.createElement('span');
        retEl.className = 'booking-drive-retention' + (retention.cls ? ' ' + retention.cls : '');
        retEl.textContent = retention.text;
        actions.appendChild(retEl);
      }
    } else if (['pending', 'confirmed', 'prepared', 'picked_up', 'returned'].includes(String(b.booking_status || '').toLowerCase())) {
      const note = document.createElement('span');
      note.className = 'portal-badge info';
      note.textContent = t('drivePending');
      actions.appendChild(note);
    }
    if (actions.childNodes.length) card.appendChild(actions);
    if (driveHref && bkId) {
      const galleryWrap = renderMediaGallerySection(bkId);
      if (galleryWrap) card.appendChild(galleryWrap);
    }
    return card;
  }

  function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n >= 1024 * 1024 * 1024) return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
    if (n >= 1024 * 1024) return Math.round(n / (1024 * 1024)) + ' MB';
    return Math.max(1, Math.round(n / 1024)) + ' KB';
  }

  function formatDuration(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return '';
    const totalSec = Math.round(n / 1000);
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const pad = v => String(v).padStart(2, '0');
    return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
  }

  function safeDriveMediaHref(raw, expectedPrefix) {
    const s = String(raw || '').trim();
    if (!s) return '';
    try {
      const u = new URL(s);
      if (u.protocol !== 'https:' || u.username || u.password) return '';
      if (u.hostname.toLowerCase() !== 'drive.google.com') return '';
      if (expectedPrefix && !u.href.startsWith(expectedPrefix)) return '';
      return u.href;
    } catch (_) {
      return '';
    }
  }

  function safeThumbHref(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    try {
      const u = new URL(s);
      if (u.protocol !== 'https:' || u.username || u.password) return '';
      const host = u.hostname.toLowerCase();
      if (host === 'drive.google.com' || host.endsWith('.googleusercontent.com')) return u.href;
      return '';
    } catch (_) {
      return '';
    }
  }

  function closeMediaModal() {
    const modal = $('portal-media-modal');
    const iframe = $('portal-media-iframe');
    if (iframe) iframe.setAttribute('src', 'about:blank');
    if (modal) modal.hidden = true;
    document.body.classList.remove('media-modal-open');
  }

  function openMediaModal(video) {
    const previewHref = safeDriveMediaHref(video && video.previewUrl, 'https://drive.google.com/file/d/');
    const modal = $('portal-media-modal');
    const iframe = $('portal-media-iframe');
    if (!modal || !iframe || !previewHref) return;

    if ($('portal-media-modal-title')) $('portal-media-modal-title').textContent = String(video.name || t('mediaPreviewBtn'));
    const metaParts = [];
    const dur = formatDuration(video.durationMillis);
    const sz4k = formatBytes(video.sizeBytes4k);
    const sz1080 = formatBytes(video.sizeBytes1080p);
    if (dur) metaParts.push(dur);
    if (sz4k) metaParts.push(`${t('mediaSize4kPrefix')} ${sz4k}`);
    if (sz1080) metaParts.push(`${t('mediaSize1080pPrefix')} ${sz1080}`);
    if ($('portal-media-modal-meta')) $('portal-media-modal-meta').textContent = metaParts.join(' · ');

    const dl4k = $('portal-modal-dl-4k');
    const href4k = safeDriveMediaHref(video.download4kUrl, 'https://drive.google.com/uc?');
    if (dl4k) {
      dl4k.textContent = t('mediaDownload4k');
      dl4k.href = href4k || '#';
      dl4k.hidden = !href4k;
    }

    const dl1080 = $('portal-modal-dl-1080p');
    const dl1080Pending = $('portal-modal-dl-1080p-pending');
    const href1080 = safeDriveMediaHref(video.download1080pUrl, 'https://drive.google.com/uc?');
    if (dl1080 && dl1080Pending) {
      if (href1080) {
        dl1080.textContent = t('mediaDownload1080p');
        dl1080.href = href1080;
        dl1080.hidden = false;
        dl1080Pending.hidden = true;
      } else {
        dl1080.hidden = true;
        dl1080Pending.textContent = t('mediaPending1080p');
        dl1080Pending.hidden = false;
      }
    }

    if ($('portal-modal-ios-note')) $('portal-modal-ios-note').textContent = t('mediaIosNote');
    if ($('portal-media-modal-close')) $('portal-media-modal-close').setAttribute('aria-label', t('mediaModalCloseAria'));

    iframe.setAttribute('src', previewHref);
    modal.hidden = false;
    document.body.classList.add('media-modal-open');
    if ($('portal-media-modal-close')) $('portal-media-modal-close').focus();
  }

  async function loadBookingMedia(bookingId, { force = false } = {}) {
    const id = String(bookingId || '').trim();
    if (!id) return;
    const existing = state.mediaByBooking[id];
    if (existing && existing.loading) return;
    if (existing && existing.loaded && !force) {
      existing.open = !existing.open;
      renderBookings();
      return;
    }

    const pending = { open: true, loading: true, loaded: false, error: false, videos: [] };
    state.mediaByBooking[id] = pending;
    renderBookings();

    try {
      const res = await fetch(`${MEDIA_API}?booking_id=${encodeURIComponent(id)}`, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json' }
      });
      // A late reply from a prior session must not update or sign out the current user.
      if (state.mediaByBooking[id] !== pending) return;
      if (res.status === 401) {
        clearBookingsDom();
        state.csrf = '';
        setView('guest');
        showAlert('errSessionExpired');
        return;
      }
      if (!res.ok) throw new Error('MEDIA_HTTP_' + res.status);
      const data = await res.json();
      if (state.mediaByBooking[id] !== pending) return;
      if (!data || data.ok !== true) throw new Error('MEDIA_INVALID');
      state.mediaByBooking[id] = {
        open: true,
        loading: false,
        loaded: true,
        error: false,
        videos: Array.isArray(data.videos) ? data.videos : []
      };
    } catch (_) {
      if (state.mediaByBooking[id] !== pending) return;
      state.mediaByBooking[id] = {
        open: true,
        loading: false,
        loaded: false,
        error: true,
        videos: []
      };
    }
    renderBookings();
  }

  function renderMediaGallerySection(bookingId) {
    const entry = state.mediaByBooking[bookingId];
    if (!entry || !entry.open) return null;

    const section = document.createElement('section');
    section.className = 'media-gallery';
    section.setAttribute('aria-label', `${t('openMediaGallery')} ${bookingId}`);

    const iosNote = document.createElement('p');
    iosNote.className = 'media-ios-note';
    iosNote.textContent = t('mediaIosNote');
    section.appendChild(iosNote);

    if (entry.loading) {
      const loadMsg = document.createElement('p');
      loadMsg.className = 'media-status-msg';
      loadMsg.textContent = t('mediaLoading');
      section.appendChild(loadMsg);
      return section;
    }

    if (entry.error) {
      const errWrap = document.createElement('div');
      errWrap.className = 'media-status-row';
      const errMsg = document.createElement('span');
      errMsg.className = 'media-status-msg';
      errMsg.textContent = t('mediaLoadError');
      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'portal-mini-btn';
      retryBtn.textContent = t('mediaRetryBtn');
      retryBtn.addEventListener('click', () => loadBookingMedia(bookingId, { force: true }));
      errWrap.appendChild(errMsg);
      errWrap.appendChild(retryBtn);
      section.appendChild(errWrap);
      return section;
    }

    if (!entry.videos.length) {
      const emptyMsg = document.createElement('p');
      emptyMsg.className = 'media-status-msg';
      emptyMsg.textContent = t('mediaEmpty');
      section.appendChild(emptyMsg);
      return section;
    }

    const grid = document.createElement('div');
    grid.className = 'media-grid';

    entry.videos.forEach(video => {
      const clip = document.createElement('article');
      clip.className = 'media-clip-card';

      const thumbBtn = document.createElement('button');
      thumbBtn.type = 'button';
      thumbBtn.className = 'media-thumb-btn';
      thumbBtn.setAttribute('aria-label', `${t('mediaPreviewBtn')}: ${String(video.name || '')}`);
      thumbBtn.addEventListener('click', () => openMediaModal(video));

      const thumbSrc = safeThumbHref(video.thumbnailLink);
      if (thumbSrc) {
        const img = document.createElement('img');
        img.className = 'media-thumb-img';
        img.src = thumbSrc;
        img.alt = String(video.name || '');
        img.loading = 'lazy';
        img.referrerPolicy = 'no-referrer';
        thumbBtn.appendChild(img);
      } else {
        const ph = document.createElement('span');
        ph.className = 'media-thumb-placeholder';
        ph.textContent = '▶';
        ph.setAttribute('aria-hidden', 'true');
        thumbBtn.appendChild(ph);
      }

      const playBadge = document.createElement('span');
      playBadge.className = 'media-play-badge';
      playBadge.textContent = '▶';
      playBadge.setAttribute('aria-hidden', 'true');
      thumbBtn.appendChild(playBadge);

      const durText = formatDuration(video.durationMillis);
      if (durText) {
        const durPill = document.createElement('span');
        durPill.className = 'media-duration-pill';
        durPill.textContent = durText;
        thumbBtn.appendChild(durPill);
      }
      clip.appendChild(thumbBtn);

      const body = document.createElement('div');
      body.className = 'media-clip-body';

      const nameEl = document.createElement('div');
      nameEl.className = 'media-clip-name';
      nameEl.textContent = String(video.name || '');
      body.appendChild(nameEl);

      const badges = document.createElement('div');
      badges.className = 'media-size-badges';
      const sz4k = formatBytes(video.sizeBytes4k);
      if (sz4k) {
        const b4k = document.createElement('span');
        b4k.className = 'media-size-badge';
        b4k.textContent = `${t('mediaSize4kPrefix')} · ${sz4k}`;
        badges.appendChild(b4k);
      }
      const sz1080 = formatBytes(video.sizeBytes1080p);
      if (sz1080) {
        const b1080 = document.createElement('span');
        b1080.className = 'media-size-badge accent';
        b1080.textContent = `${t('mediaSize1080pPrefix')} · ${sz1080}`;
        badges.appendChild(b1080);
      }
      if (badges.childNodes.length) body.appendChild(badges);

      const dlActions = document.createElement('div');
      dlActions.className = 'media-dl-actions';

      const href4k = safeDriveMediaHref(video.download4kUrl, 'https://drive.google.com/uc?');
      if (href4k) {
        const btn4k = document.createElement('a');
        btn4k.className = 'portal-btn primary media-dl-btn';
        btn4k.href = href4k;
        btn4k.target = '_blank';
        btn4k.rel = 'noopener noreferrer';
        btn4k.textContent = t('mediaDownload4k');
        dlActions.appendChild(btn4k);
      }

      const href1080 = safeDriveMediaHref(video.download1080pUrl, 'https://drive.google.com/uc?');
      if (href1080) {
        const btn1080 = document.createElement('a');
        btn1080.className = 'portal-btn secondary media-dl-btn';
        btn1080.href = href1080;
        btn1080.target = '_blank';
        btn1080.rel = 'noopener noreferrer';
        btn1080.textContent = t('mediaDownload1080p');
        dlActions.appendChild(btn1080);
      } else {
        const pendingBtn = document.createElement('button');
        pendingBtn.type = 'button';
        pendingBtn.className = 'portal-btn secondary media-dl-btn media-btn-pending';
        pendingBtn.disabled = true;
        pendingBtn.textContent = t('mediaPending1080p');
        dlActions.appendChild(pendingBtn);
      }

      body.appendChild(dlActions);
      clip.appendChild(body);
      grid.appendChild(clip);
    });

    section.appendChild(grid);
    return section;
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

  let bookingsGeneration = 0;
  function clearBookingsDom() {
    bookingsGeneration++;
    state.tab = 'active';
    state.userPickedTab = false;
    const check = $('portal-terms-check');
    const submit = $('portal-terms-submit');
    if (check) check.checked = false;
    if (submit) submit.disabled = true;
    const refresh = $('portal-refresh-btn');
    if (refresh) refresh.disabled = false;
    state.mediaByBooking = {};
    closeMediaModal();
    state.bookings = { active_bookings: [], past_bookings: [], summary: { active_count: 0, completed_count: 0, files_ready_count: 0, total_count: 0 } };
    if ($('portal-bookings-list')) $('portal-bookings-list').replaceChildren();
    for (const id of ['kpi-active', 'kpi-completed', 'kpi-files']) {
      if ($(id)) $(id).textContent = '0';
    }
    document.querySelectorAll('.portal-tab').forEach(tab => {
      const current = tab.getAttribute('data-tab') === 'active';
      tab.classList.toggle('active', current);
      tab.setAttribute('aria-selected', String(current));
    });
  }

  async function fetchBookings() {
    const generation = ++bookingsGeneration;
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
      if (generation !== bookingsGeneration) return;
      if (res.status === 404) {
        clearBookingsDom();
        setView('disabled');
        return;
      }
      if (res.status === 401 || res.status === 403) {
        const errBody = await res.json().catch(() => null);
        if (generation !== bookingsGeneration) return;
        clearBookingsDom();
        if (res.status === 403 && errBody && errBody.status === 'TERMS_ACCEPTANCE_REQUIRED') {
          setView('terms');
          return;
        }
        state.csrf = '';
        setView('guest');
        showAlert('errSessionExpired');
        return;
      }
      if (!res.ok) throw new Error('BOOKINGS_HTTP_' + res.status);
      const data = await res.json();
      if (generation !== bookingsGeneration) return;
      if (!data || data.ok !== true) throw new Error('BOOKINGS_INVALID');
      state.bookings = {
        active_bookings: Array.isArray(data.active_bookings) ? data.active_bookings : [],
        past_bookings: Array.isArray(data.past_bookings) ? data.past_bookings : [],
        summary: data.summary || { active_count: 0, completed_count: 0, files_ready_count: 0, total_count: 0 }
      };
      if (!state.userPickedTab && state.tab === 'active' && state.bookings.active_bookings.length === 0 && state.bookings.past_bookings.length > 0) {
        state.tab = 'past';
        document.querySelectorAll('.portal-tab').forEach(tb => {
          const isMatch = tb.getAttribute('data-tab') === 'past';
          tb.classList.toggle('active', isMatch);
          tb.setAttribute('aria-selected', isMatch ? 'true' : 'false');
        });
      }
      setView('dashboard');
      renderBookings();
    } catch (_) {
      if (generation !== bookingsGeneration) return;
      // Do not present a network failure as a customer with no bookings.
      if (state.view !== 'dashboard') setView('dashboard');
      showAlert('errLoadFailed', fetchBookings);
    } finally {
      if (btn && generation === bookingsGeneration) btn.disabled = false;
    }
  }

  function consumeAuthErrorParam() {
    try {
      const u = new URL(window.location.href);
      const code = String(u.searchParams.get('auth_error') || '').trim().toLowerCase();
      if (!code) return '';
      u.searchParams.delete('auth_error');
      window.history.replaceState(null, '', u.pathname + (u.search ? u.search : '') + (u.hash || ''));
      if (code === 'cancelled') return 'errLoginCancelled';
      if (code === 'denied') return 'errAccessDenied';
    } catch (_) {}
    return '';
  }

  async function bootstrap() {
    const authErrKey = consumeAuthErrorParam();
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
        if (authErrKey) showAlert(authErrKey);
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
      showAlert('errLoadFailed', bootstrap);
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
        clearBookingsDom();
        state.csrf = '';
        setView('guest');
        showAlert('errSessionExpired');
        return;
      }
      if (!res.ok) throw new Error('ACCEPT_FAILED');
      await fetchBookings();
    } catch (_) {
      submitBtn.disabled = false;
      showAlert('errAcceptFailed');
    }
  }

  async function logout() {
    showAlert('');
    const btns = ['portal-header-logout-btn', 'portal-logout-btn', 'portal-terms-logout'].map($).filter(Boolean);
    btns.forEach(b => { b.disabled = true; });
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
      showAlert('errLogoutFailed');
    } finally {
      btns.forEach(b => { b.disabled = false; });
    }
  }

  function syncAppShellNav(activeKey) {
    const key = activeKey || (state.tab === 'files' ? 'drive' : 'queue');
    document.querySelectorAll('[data-portal-nav]').forEach(el => {
      const isActive = el.getAttribute('data-portal-nav') === key;
      el.classList.toggle('is-active', isActive);
      if (isActive) el.setAttribute('aria-current', 'page');
      else el.removeAttribute('aria-current');
    });
  }

  function activatePortalTab(tabName, options) {
    const opts = options || {};
    const nextTab = ['active', 'files', 'past'].includes(tabName) ? tabName : 'active';
    state.tab = nextTab;
    if (opts.userPicked) state.userPickedTab = true;
    document.querySelectorAll('.portal-tab').forEach(b => {
      const active = b.getAttribute('data-tab') === nextTab;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    syncAppShellNav(nextTab === 'files' ? 'drive' : 'queue');
    if (opts.render !== false && state.view === 'dashboard') renderBookings();
  }

  function applyRequestedTabFromUrl() {
    try {
      const hash = String(window.location.hash || '').toLowerCase();
      const params = new URLSearchParams(window.location.search);
      const qTab = String(params.get('tab') || '').toLowerCase();
      if (hash === '#drive' || hash === '#files' || qTab === 'files' || qTab === 'drive') {
        activatePortalTab('files', { userPicked: true, render: state.view === 'dashboard' });
        return 'files';
      }
      if (qTab === 'past' || hash === '#past') {
        activatePortalTab('past', { userPicked: true, render: state.view === 'dashboard' });
        return 'past';
      }
    } catch (_) {}
    syncAppShellNav('queue');
    return 'active';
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
          if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
            throw new Error('CLIPBOARD_UNAVAILABLE');
          }
          await navigator.clipboard.writeText(kw);
          $('copy-keyword-btn').textContent = t('copiedBtn');
          setTimeout(() => {
            if ($('copy-keyword-btn')) $('copy-keyword-btn').textContent = t('copyBtn');
          }, 1800);
        } catch (_) {
          $('copy-keyword-btn').textContent = t('copyFailedBtn');
          setTimeout(() => {
            if ($('copy-keyword-btn')) $('copy-keyword-btn').textContent = t('copyBtn');
          }, 2200);
        }
      });
    }

    if ($('portal-terms-check')) {
      $('portal-terms-check').addEventListener('change', () => {
        if ($('portal-terms-submit')) $('portal-terms-submit').disabled = !$('portal-terms-check').checked;
      });
    }

    if ($('portal-terms-submit')) $('portal-terms-submit').addEventListener('click', submitTerms);
    if ($('portal-terms-logout')) $('portal-terms-logout').addEventListener('click', logout);
    if ($('portal-header-logout-btn')) $('portal-header-logout-btn').addEventListener('click', logout);
    if ($('portal-logout-btn')) $('portal-logout-btn').addEventListener('click', logout);
    if ($('portal-refresh-btn')) $('portal-refresh-btn').addEventListener('click', fetchBookings);

    if ($('portal-media-modal-close')) {
      $('portal-media-modal-close').addEventListener('click', closeMediaModal);
    }
    if ($('portal-media-modal')) {
      $('portal-media-modal').addEventListener('click', e => {
        if (e.target === $('portal-media-modal')) closeMediaModal();
      });
    }
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && $('portal-media-modal') && !$('portal-media-modal').hidden) {
        closeMediaModal();
      }
    });

    document.querySelectorAll('.portal-tab').forEach(btn => {
      btn.addEventListener('click', () => {
        activatePortalTab(btn.getAttribute('data-tab') || 'active', { userPicked: true, render: true });
      });
    });

    document.querySelectorAll('[data-portal-nav]').forEach(link => {
      link.addEventListener('click', ev => {
        const target = link.getAttribute('data-portal-nav');
        if (target === 'drive') {
          ev.preventDefault();
          activatePortalTab('files', { userPicked: true, render: true });
          try { window.history.replaceState(null, '', '/portal/#drive'); } catch (_) {}
          const focusEl = $('state-dashboard') && !$('state-dashboard').hidden ? $('tab-files') : $('portal-main');
          if (focusEl && typeof focusEl.scrollIntoView === 'function') focusEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
          return;
        }
        if (target === 'queue') {
          ev.preventDefault();
          const preferred = (state.bookings.active_bookings.length === 0 && state.bookings.past_bookings.length > 0) ? 'past' : 'active';
          activatePortalTab(preferred, { userPicked: true, render: true });
          try { window.history.replaceState(null, '', '/portal/'); } catch (_) {}
          window.scrollTo({ top: 0, behavior: 'smooth' });
          return;
        }
        if (target === 'guide') {
          ev.preventDefault();
          syncAppShellNav('guide');
          const faqEl = $('portal-faq');
          if (faqEl && typeof faqEl.scrollIntoView === 'function') faqEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    });

    window.addEventListener('hashchange', applyRequestedTabFromUrl);
  }

  initPreferences();
  applyRequestedTabFromUrl();
  bindEvents();
  bootstrap();
})();

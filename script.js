// KK Phone Rental Frontend v16.6.2_LINE_AUDITED — Phase 1 recovery-stable baseline
// Backend contract:
// - 08_Web_Ready!A4:K = event-level output
// - 09_Web_Packages!A4:N = package-level output, including M raw_available_count and N use_case
// Improvements:
// - Vercel API proxy first, with read-only Google Sheets fallback for outage recovery
// - Safer package mapping so raw_available_count is not mistaken for pkg_active
// - Availability uses package_status + available_count, with raw negative protection
// - Keeps existing compact modal and 2-column card UX
// - Adds month dropdown selector and removes soon-only filter button

var APP       = window.KK_CONFIG || {};
var SITE_ORIGIN = String(APP.siteOrigin || APP.siteUrl || "https://kk-phone-rental.vercel.app").replace(/\/+$/, "");
var SITE_URL  = SITE_ORIGIN + "/";
var SITE_HOST = SITE_ORIGIN.replace(/^https?:\/\//i, "").split("/")[0] || "kk-phone-rental.vercel.app";
var KK_APP_VERSION = APP.appVersion || "v16.7.0_CRM_PRO_PHASE3_9_5_4_BOOKING_STOCK_RESERVATION_FIX";
var DEFAULT_TITLE = "KK Phone Rental | เช่ามือถือคอนเสิร์ต แฟนมีท และอีเวนต์";
var DEFAULT_DESCRIPTION = "KK Phone Rental บริการเช่ามือถือสำหรับคอนเสิร์ต แฟนมีต และอีเวนต์ เลือกงาน เช็กคิวว่าง และจองผ่าน LINE OA";
var DEFAULT_OG_IMAGE = APP.headerImage || "https://lh3.googleusercontent.com/d/16v6ZDbxmqNEkxIpDNsm0ABrDjMT0_tu9=w1600";
var SHEET_ID  = "api-only"; // A customer browser must never contain the private Core workbook ID.
var WEB_SHEET = APP.webSheetName || "08_Web_Ready";
var WEB_RANGE = APP.webRange     || "A4:K";
var PKG_SHEET = APP.pkgSheetName || "09_Web_Packages";
var PKG_RANGE = APP.pkgRange     || "A4:N"; // M raw_available_count, N use_case from backend
var LINE_URL  = APP.lineDirectUrl|| "https://line.me/R/ti/p/%40827blnmo";
var LINE_OA_ID = APP.lineOAId || "@827blnmo";
var LINE_OA   = "https://line.me/R/oaMessage/" + encodeURIComponent(LINE_OA_ID) + "/?";
var API_ENDPOINT = APP.apiEndpoint || "/api/kk-data";
var USE_API = APP.useVercelApi !== false && typeof window !== "undefined" && window.location.protocol !== "file:" && !(APP.disableDirectFallback !== true && (new URLSearchParams(window.location.search)).get("direct") === "1");

var concertsData  = [];

function bangkokParts(now){
  var parts=new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Bangkok",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(now||new Date());
  var out={};
  parts.forEach(function(p){if(p.type!=="literal")out[p.type]=p.value;});
  return out;
}
function bangkokDayKey(now){
  var p=bangkokParts(now);
  return p.year+"-"+p.month+"-"+p.day;
}
function bangkokMidnightTs(dayKey){
  return Date.parse(String(dayKey||"")+"T00:00:00+07:00");
}
function eventDateKey(raw){
  var value=String(raw||"").trim();
  if(!value)return "";
  if(/^\d{5}$/.test(value))return new Date(Date.UTC(1899,11,30)+Number(value)*86400000).toISOString().slice(0,10);
  var m=value.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if(m){var y=Number(m[3]);if(y>2500)y-=543;return String(y).padStart(4,"0")+"-"+String(Number(m[2])).padStart(2,"0")+"-"+String(Number(m[1])).padStart(2,"0");}
  m=value.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
  if(m){var y2=Number(m[1]);if(y2>2500)y2-=543;return String(y2).padStart(4,"0")+"-"+String(Number(m[2])).padStart(2,"0")+"-"+String(Number(m[3])).padStart(2,"0");}
  var d=parseDate(value);
  if(!d)return "";
  return String(d.getFullYear()).padStart(4,"0")+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");
}
var TODAY_TS = bangkokMidnightTs(bangkokDayKey(new Date()));
var URL_PARAMS = new URLSearchParams(window.location.search);
var DEBUG_MODE = URL_PARAMS.get("debug")==="1";
var SHOW_PAST  = URL_PARAMS.get("showPast")==="1";
var REQUESTED_EVENT = String(URL_PARAMS.get("event") || URL_PARAMS.get("e") || "").trim();
var REQUESTED_FILTER = String(URL_PARAMS.get("filter") || "all").trim().toLowerCase();
var currentFilter = ["all","available","full"].indexOf(REQUESTED_FILTER)>=0 ? REQUESTED_FILTER : "all";
var REQUESTED_SOON = String(URL_PARAMS.get("soon") || "").trim().toLowerCase();
var soonOnly = REQUESTED_SOON==="1" || REQUESTED_SOON==="true" || REQUESTED_FILTER==="soon";
var REQUESTED_MONTH = String(URL_PARAMS.get("month") || "all").trim().toLowerCase();
var currentMonth = (REQUESTED_MONTH==="__soon14__" || /^\d{4}-\d{2}$/.test(REQUESTED_MONTH)) ? REQUESTED_MONTH : "all";
var currentSearch = String(URL_PARAMS.get("q") || "").trim();
var BROWSE_PAGE_SIZE = 24;
var browseLimit = BROWSE_PAGE_SIZE;
var TH_MONTHS_SHORT = ["ม.ค.","ก.พ.","มี.ค.","เม.ย.","พ.ค.","มิ.ย.","ก.ค.","ส.ค.","ก.ย.","ต.ค.","พ.ย.","ธ.ค."];
var EN_MONTHS_SHORT = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
var PRELOADED_IMAGES = {};
var REQUESTED_LANG = String(URL_PARAMS.get("lang")||"").trim().toLowerCase();
var currentLang = (REQUESTED_LANG==="en"||REQUESTED_LANG==="th") ? REQUESTED_LANG : getStoredLanguage();
if(currentLang!=="th"&&currentLang!=="en") currentLang="th";
var activeModalEvent = null;
var lastDataLoadAt = 0;
var storefrontRefreshPromise = null;
var STALE_REFRESH_MS = 3*60*1000;

var I18N = {
  th: {
    meta_title:"KK Phone Rental | เช่ามือถือสำหรับคอนเสิร์ต แฟนมีต และอีเวนต์",
    meta_description:"KK Phone Rental บริการเช่ามือถือสำหรับคอนเสิร์ต แฟนมีต และอีเวนต์ เลือกงาน เช็กคิวว่าง แล้วจองผ่าน LINE OA",
    event_meta_description:"เช่ามือถือสำหรับงาน {event} วันที่ {date} ดูแพ็กเกจและจองผ่าน LINE OA",
    brand_subtitle:"Concert Phone Rental",
    hero_body:"เช่ามือถือสำหรับคอนเสิร์ตและแฟนมีต · เลือกงาน เช็กคิวว่าง แล้วรับ–คืนที่หน้างาน",
    hero_cta:"เลือกงานที่ต้องการ",
    hero_secondary:"เช่ายังไง?",
    benefit_insurance:"จองง่ายขึ้น · ฟรีประกันเครื่องและไม่ต้องวางมัดจำ",
    benefit_onsite:"รับ–คืนหน้างาน · พร้อมสอนใช้ก่อนเข้าคอน",
    benefit_drive:"ส่งไฟล์ผ่าน Google Drive · เก็บให้ฟรี 30 วัน",
    benefit_discount:"ลูกค้าใหม่ลด 40฿ · ลูกค้าเก่ามีรีวิวลด 100฿",
    proof_deposit_title:"ไม่วางมัดจำ", proof_deposit_body:"พร้อมประกันเครื่องฟรี",
    proof_onsite_title:"หน้างาน", proof_onsite_body:"รับ–คืน + สอนใช้",
    proof_drive_title:"30 วัน", proof_drive_body:"เก็บไฟล์บน Drive",
    hero_trust_1_title:"เครื่องแท้ 100%", hero_trust_1_body:"คุณภาพเชื่อถือได้",
    hero_trust_2_title:"รับ–คืนหน้างาน", hero_trust_2_body:"สะดวก รวดเร็ว",
    hero_trust_3_title:"มีทีมงานดูแล", hero_trust_3_body:"ตลอดการใช้งาน",
    events_eyebrow:"UPCOMING EVENTS", events_title:"เลือกงานของคุณ แล้วเช็กคิวว่างได้เลย", events_body:"กดโปสเตอร์ → ดูแพ็กเกจและราคา → จองคิว", journey_kicker:"จองง่ายใน 3 ขั้นตอน", journey_1_title:"เลือกงาน", journey_1_body:"เลือกงานที่คุณจะไป", journey_2_title:"เลือกแพ็กเกจ", journey_2_body:"ดูรุ่น ราคา และคิวว่าง", journey_3_title:"จองผ่าน LINE", journey_3_body:"ร้านยืนยันคิว แล้วรับเครื่องหน้างาน",
    value_steps:"เลือกงาน > ดูแพ็กเกจและคิวว่าง > จองผ่าน LINE",
    value_note:"ไม่พบงานที่ต้องการ? สอบถามผ่าน LINE OA ได้",
    follow_promo:"ติดตาม X ร้าน · ไม่ต้องวางมัดจำ · ฟรีประกันเครื่อง",
    faq_button:"FAQ",
    language_aria:"เลือกภาษา",
    skip_link:"ข้ามไปดูงาน",
    theme_to_light_aria:"ใช้ธีมสว่าง",
    theme_to_dark_aria:"ใช้ธีมมืด",
    benefit_group_aria:"จุดเด่นบริการ",
    browse_group_aria:"ค้นหาและกรองงาน",
    journey_aria:"ขั้นตอนการจอง",
    select_month_aria:"เลือกเดือน",
    filter_group_aria:"เลือกเดือนและกรองสถานะงาน",
    search_placeholder:"ค้นหาชื่องาน / ศิลปิน / สถานที่",
    search_short:"ค้นหางาน",
    soon_short:"14 วันนี้",
    filter_all_compact:"ทุกงาน",
    filter_available_compact:"ยังมีคิว",
    search_aria:"ค้นหางาน ศิลปิน หรือสถานที่",
    search_empty:"ไม่พบงานที่ตรงกับคำค้น “{query}”",
    search_results:"พบ {count} งาน",
    browse_results:"แสดง {count} งาน",
    clear_filters:"ล้างตัวกรอง",
    load_more:"ดูงานเพิ่มเติมอีก {count} งาน",
    card_waitlist:"คิวเต็ม · เปิดรับจองคิวหลุด",
    search_line:"ถามร้านเรื่อง “{query}”",
    share_event:"แชร์งานนี้",
    share_copied:"คัดลอกสรุปและลิงก์งานแล้ว",
    add_to_calendar:"เพิ่มลงปฏิทิน",
    calendar_saved:"บันทึกปฏิทินแล้ว",
    filter_soon:"ใกล้ถึงวันงาน 14 วัน",
    filter_soon_count:"ใกล้ถึงวันงาน 14 วัน ({count})",
    empty_soon:"ยังไม่มีงานในช่วง 14 วันนี้{month}",
    share_summary_title:"📱 เช่ามือถือไปคอน — {event}",
    share_summary_price_from:"✨ เริ่ม {price}฿/วัน · ไม่เก็บมัดจำล่วงหน้า · รับ–คืนหน้างาน",
    share_summary_waitlist:"📌 คิวเต็ม · เปิดรับจองคิวหลุดผ่าน LINE OA",
    share_summary_ask:"✨ สอบถามแพ็กเกจและราคาได้ทาง LINE OA · ไม่เก็บมัดจำล่วงหน้า",
    card_venue:"{venue}",
    card_price_from:"เริ่ม {price}฿",
    card_price_ask:"สอบถามราคา",
    select_month:"ทุกเดือน",
    soon_14_days:"เร็วๆ นี้ (14 วัน)",
    in_soon_14:"ในช่วง 14 วันนี้",
    filter_all:"ทุกงาน",
    filter_available:"ยังมีคิว",
    filter_waitlist:"รอคิวหลุด",
    section_title:"เลือกงาน แล้วเช็กคิวว่าง",
    updated_prefix:"ตรวจสอบข้อมูลเมื่อ",
    loading_aria:"กำลังโหลดข้อมูลงาน",
    loading_text:"กำลังตรวจสอบคิวว่าง...",
    line_book:"ทัก LINE เพื่อจอง",
    sticky_line:"ทัก LINE เพื่อจอง",
    footer_tagline:"เช่ามือถือสำหรับคอนเสิร์ตและแฟนมีต",
    footer_trust:"รับ–คืนหน้างาน · จองผ่าน LINE",
    modal_close_aria:"ปิดหน้าต่าง",
    modal_title_placeholder:"ชื่องาน",
    modal_date_placeholder:"วันที่",
    modal_venue_placeholder:"สถานที่",
    modal_nickname_label:"ชื่อเล่น",
    modal_phone_label:"เบอร์โทร (ไม่บังคับ)",
    modal_nickname_placeholder:"ชื่อเล่นบนการ์ดจอง",
    modal_phone_placeholder:"เบอร์โทร (ไม่บังคับ)",
    venue_chips_aria:"กรองตามสถานที่จัดงาน",
    lens_guide_summary:"📸 เลือกเลนส์ยังไงให้ตรงโซน? · ดูรีวิวซูมจริง",
    lens_guide_li1:"เฉพาะเครื่อง: บัตรหลุม / แถวหน้า / งาน Fanmeet ระยะใกล้",
    lens_guide_li2:"+เลนส์ 200mm: โซนกลาง / อัฒจันทร์ชั้น 1–2 (Impact, Thunder Dome)",
    lens_guide_li3:"+เลนส์ 400mm: บัตรดอย / สนามกีฬาใหญ่ (ราชมังฯ) ซูมหน้าเมนชัด",
    lens_guide_link:"ดูรีวิวและภาพซูมจริงที่ @KK_PhoneRental (#รีวิวkkphone) ↗",
    lens_tile1_title:"เฉพาะเครื่อง",
    lens_tile1_sub:"หลุม / แถวหน้า / Fanmeet",
    lens_tile2_title:"+เลนส์ 200mm",
    lens_tile2_sub:"ชั้น 1–2 · Impact / UOB LIVE",
    lens_tile3_title:"+เลนส์ 400mm",
    lens_tile3_sub:"บัตรดอย · ราชมังฯ / อารีน่า",
    modal_note_strong:"เลือกแพ็กเกจที่ต้องการ:",
    modal_note_body:"ถ้างานยังว่างให้กด “จองเลย” ถ้างานเต็มให้จองคิวหลุดผ่าน LINE ได้เลย",
    close:"ปิด",
    faq_close_aria:"ปิด FAQ",
    faq_title:"FAQ · คำถามที่พบบ่อย",
    faq_q1:"Q: เช่ามือถือยังไง?",
    faq_a1:"A: เลือกงาน ดูแพ็กเกจและคิวว่าง แล้วจองผ่าน LINE OA เพื่อให้ร้านยืนยันคิว",
    faq_q2:"Q: ในเซ็ตเช่ามีอุปกรณ์อะไรให้บ้าง?",
    faq_a2:"A: อุปกรณ์พื้นฐานมีตัวเครื่องมือถือ กระเป๋าใส่มือถือ และแบตสำรอง หากเช่าเลนส์เพิ่มจะมีถุงใส่เลนส์และผ้าเช็ดเลนส์ให้ด้วย",
    faq_q3:"Q: รับและคืนมือถือที่ไหน?",
    faq_a3:"A: รับและคืนมือถือพร้อมอุปกรณ์ที่หน้างานเท่านั้น",
    faq_q4:"Q: ต้องวางมัดจำหรือมีค่าประกันเครื่องไหม?",
    faq_a4:"A: ตอนนี้ร้านยังอยู่ในช่วงโปรโมชั่น จึงไม่เก็บค่ามัดจำและค่าประกัน เพียงฟอล X ของทางร้าน",
    faq_q5:"Q: การจ่ายเงินต้องจ่ายยังไง?",
    faq_a5:"A: จ่ายเงินตอนรับอุปกรณ์ที่หน้างาน",
    faq_q6:"Q: ต้องใช้เอกสารอะไรในการเช่า?",
    faq_a6:"A: รูปถ่ายบัตรประชาชน ใบขับขี่ หรือ Passport คู่กับหลักฐานการเข้างาน และถ่ายคู่กับมือถือและอุปกรณ์ตอนรับของอีกครั้ง",
    faq_q7:"Q: ทำไมไฟล์จาก Google Drive ไม่ชัด?",
    faq_a7:"A: Google Drive Preview อาจลดคุณภาพของภาพ ต้องกดดาวน์โหลดลงเครื่องก่อน ภาพจึงจะชัด",
    faq_q8:"Q: ไฟล์บน Google Drive เก็บไว้ได้กี่วัน?",
    faq_a8:"A: ร้านจะเก็บไฟล์ไว้ประมาณ 30 วัน หลังจากนั้นจะไม่สามารถเข้าถึงไฟล์ได้ แนะนำให้ดาวน์โหลดทันทีหลังได้รับลิงก์ค่ะ",
    every_month:"ทุกเดือน",
    full_availability:"คิวเต็ม · จองคิวหลุดได้",
    one_phone_left:"เหลือ 1 เครื่องสุดท้าย",
    phones_available:"ว่าง {count} เครื่อง",
    lens_only_available:"เหลือ Lens อย่างเดียว",
    available:"ว่าง",
    empty_available:"ยังไม่มีงานที่มีอุปกรณ์ว่าง{month}",
    empty_waitlist:"ยังไม่มีงานที่เปิดรอคิวหลุด{month}",
    empty_all:"ยังไม่มีงานที่เปิดให้จอง{month}",
    in_month:"ในเดือน {month} ",
    no_event_data:"ยังไม่มีข้อมูลงานในขณะนี้",
    empty_detail:"ถ้ามีงานที่อยากเช่า สามารถทัก LINE OA มาสอบถามได้เลย",
    contact_line:"ทัก LINE OA",
    badge_full:"คิวเต็ม",
    badge_today:"งานวันนี้",
    badge_soon:"ใกล้ถึงวันงาน",
    badge_available:"ว่าง {count} เครื่อง",
    badge_lens:"Lens ว่าง",
    badge_inquiry:"สอบถามราคา",
    inquiry_available:"เช็กคิว / สอบถามราคากับร้าน",
    ask_this:"ถามร้าน",
    inquiry_line:"สอบถามทาง LINE",
    inquiry_details:"ส่งชื่องานให้ร้านเช็กคิวและราคาได้เลย ยังไม่มีการจองในขั้นตอนนี้",
    card_aria_available:"ดูอุปกรณ์ที่ว่างสำหรับงาน {event}",
    card_aria_waitlist:"จองคิวหลุดสำหรับงาน {event}",
    no_image:"ยังไม่มีรูป",
    tap_available:"เลือกรุ่นที่ถูกใจ",
    tap_waitlist:"จองคิวหลุด",
    pkg_phone_only:"เฉพาะมือถือ",
    pkg_lens_only:"เลนส์เสริม",
    pkg_bundle:"มือถือ + เลนส์",
    pkg_ask:"สอบถามแพ็กเกจผ่าน LINE OA",
    pkg_tagline_phone:"เหมาะกับถ่ายเวทีไกล ซูมชัด",
    pkg_tagline_lens:"เลนส์เสริมสำหรับซูมไกล",
    pkg_tagline_bundle:"เซ็ตครบ ประหยัดกว่า",
    ask_price:"สอบถามราคา",
    per_day:" บาท/วัน",
    add_lens_label:"เลนส์ซูมเสริม",
    lens_included_label:"เลนส์ซูมที่รวมในเซ็ต",
    lens_none_option:"เฉพาะเครื่อง",
    book_this:"จองเลย",
    book_aria:"จอง {package} สำหรับงาน {event}",
    full_title:"งานนี้เต็มแล้ว",
    full_body:"กดจองคิวหลุดไว้ได้เลย ถ้ามีลูกค้ายกเลิก ร้านจะได้เช็กคิวให้",
    waitlist_line:"จองคิวหลุดผ่าน LINE",
    waitlist_aria:"จองคิวหลุดสำหรับงาน {event}",
    event_details:"รายละเอียดงาน",
    booking_interest:"สนใจเช่า {package}",
    line_booking_header:"สนใจเช่ามือถือ",
    line_model:"รุ่น",
    line_event:"งาน",
    line_date:"วันที่",
    line_venue:"สถานที่",
    line_price:"ราคา",
    line_nickname:"ชื่อเล่น",
    line_phone:"เบอร์โทร",
    line_pickup:"เวลาที่สะดวกรับอุปกรณ์",
    waitlist_title:"ขอจองคิวหลุด",
    line_package:"แพ็กเกจที่สนใจ",
    waitlist_note:"ถ้ามีคิวหลุด รบกวนแจ้งกลับด้วยค่ะ",
    unspecified:"ไม่ระบุ",
    error_title:"ไม่สามารถโหลดข้อมูลคิวได้ชั่วคราว",
    error_detail:"ลองรีเฟรชอีกครั้ง หรือสอบถามผ่าน LINE OA",
    error_line:"ทัก LINE OA มาสอบถาม",
    error_retry:"ลองโหลดข้อมูลใหม่",
    refreshed:"อัปเดตคิวล่าสุดแล้ว",
    nav_aria:"เมนูหลัก",
    nav_explore:"คอนเสิร์ต",
    nav_queue:"คิวของฉัน",
    nav_drive:"ไฟล์ Drive",
    nav_guide:"เลนส์ & คู่มือ",
    urgent_title:"งานด่วนใกล้ถึงวันงาน",
    urgent_sub:"แตะโปสเตอร์เช็กคิวทันที",
    urgent_today:"วันนี้",
    urgent_tomorrow:"พรุ่งนี้",
    urgent_days:"อีก {days} วัน",
    view_toggle_aria:"สลับมุมมองรายการงาน",
    view_grid:"กริด",
    view_list:"รายการ",
    guide_lens_title:"เลือกเลนส์ให้เหมาะกับโซนที่นั่ง",
    guide_lens_x:"รีวิวจริง @KK_PhoneRental ↗",
    smart_lens_badge_400:"แนะนำ 400mm",
    smart_lens_reason_400:"สนามใหญ่/อารีน่า ระยะเวทีไกล แนะนำ 400mm เจาะหน้าศิลปินคมชัดจากอัฒจันทร์",
    smart_lens_badge_200:"แนะนำ 200mm",
    smart_lens_reason_200:"ฮอลล์ขนาดกลาง แนะนำ 200mm ภาพคมแสงน้อยไม่สั่น พอดีทุกโซน",
    smart_lens_badge_fanmeet:"เฉพาะเครื่อง / 200mm",
    smart_lens_reason_fanmeet:"งานแฟนมีตใกล้เวที ใช้เฉพาะเครื่องได้สบาย หรือเสริม 200mm สำหรับโซนกลาง–หลัง",
    smart_lens_badge_default:"ทิปเลือกเลนส์",
    smart_lens_reason_default:"ฮอลล์/ชั้น 1–2 เลือก 200mm · บัตรดอย/สนามกีฬาเลือก 400mm",
    lens_rec_pill:"แนะนำ"
  },
  en: {
    meta_title:"KK Phone Rental | Phone Rental for Concerts and Events",
    meta_description:"Phone rental for concerts, fan meetings and events. Choose an event, check availability, and book directly with KK Phone Rental via LINE OA.",
    event_meta_description:"Rent a phone for {event} on {date}. View available packages and book via LINE OA.",
    brand_subtitle:"Concert Phone Rental",
    hero_body:"Phone rental for concerts and fan meetings. Pick up and return at the venue.",
    hero_cta:"Choose your event",
    hero_secondary:"How to rent",
    benefit_insurance:"Book with less hassle · Free insurance, no deposit",
    benefit_onsite:"Venue pickup & return · Setup help before the show",
    benefit_drive:"Files via Google Drive · Stored free for 30 days",
    benefit_discount:"New customer −฿40 · Returning review −฿100",
    proof_deposit_title:"No deposit", proof_deposit_body:"Free device insurance",
    proof_onsite_title:"At the venue", proof_onsite_body:"Pickup, return + setup help",
    proof_drive_title:"30 days", proof_drive_body:"Drive file storage",
    hero_trust_1_title:"100% Genuine Phones", hero_trust_1_body:"Trusted quality",
    hero_trust_2_title:"Venue Pickup & Return", hero_trust_2_body:"Fast & convenient",
    hero_trust_3_title:"Dedicated Support", hero_trust_3_body:"Throughout your rental",
    events_eyebrow:"UPCOMING EVENTS", events_title:"Find your event and check availability", events_body:"Tap a poster → compare packages & price → book your slot", journey_kicker:"BOOK IN 3 STEPS", journey_1_title:"Choose event", journey_1_body:"Pick the event you are attending.", journey_2_title:"Choose package", journey_2_body:"Compare models, price and availability.", journey_3_title:"Book via LINE", journey_3_body:"We confirm your booking; pick up at the venue.",
    value_steps:"Choose an event > Compare packages and availability > Book via LINE",
    value_note:"Can't find your event? Ask us on LINE OA.",
    follow_promo:"Follow on X · No deposit · Free insurance",
    faq_button:"FAQ",
    language_aria:"Choose language",
    skip_link:"Skip to events",
    theme_to_light_aria:"Switch to light theme",
    theme_to_dark_aria:"Switch to dark theme",
    benefit_group_aria:"Service benefits",
    browse_group_aria:"Search and filter events",
    journey_aria:"How to book",
    select_month_aria:"Choose month",
    filter_group_aria:"Choose a month and filter event availability",
    search_placeholder:"Search event / artist / venue",
    search_short:"Search events",
    soon_short:"14 days",
    filter_all_compact:"All",
    filter_available_compact:"Open",
    search_aria:"Search events, artists or venues",
    search_empty:"No events match “{query}”",
    search_results:"{count} matches",
    browse_results:"{count} events",
    clear_filters:"Clear filters",
    load_more:"View {count} more events",
    card_waitlist:"Fully booked · Join the waitlist",
    search_line:"Ask us about “{query}”",
    share_event:"Share this event",
    share_copied:"Summary & link copied",
    add_to_calendar:"Add to Calendar",
    calendar_saved:"Calendar saved",
    filter_soon:"Next 14 days",
    filter_soon_count:"Next 14 days ({count})",
    empty_soon:"No events in the next 14 days{month}",
    share_summary_title:"📱 Concert Phone Rental — {event}",
    share_summary_price_from:"✨ From ฿{price}/day · Zero deposit · Venue pickup & return",
    share_summary_waitlist:"📌 Fully booked · Join the waitlist on LINE OA",
    share_summary_ask:"✨ Check packages & availability on LINE OA · Zero upfront deposit",
    card_venue:"{venue}",
    card_price_from:"From ฿{price}",
    card_price_ask:"Ask for price",
    select_month:"All months",
    soon_14_days:"Next 14 days",
    in_soon_14:"in the next 14 days ",
    filter_all:"All events",
    filter_available:"Slots open",
    filter_waitlist:"Waitlist",
    section_title:"Choose an event and check availability",
    updated_prefix:"Data checked at",
    loading_aria:"Loading events",
    loading_text:"Checking availability...",
    line_book:"Book on LINE",
    sticky_line:"Book on LINE",
    footer_tagline:"Phone rental for concerts and fan meetings",
    footer_trust:"Venue pickup & return · Book via LINE",
    modal_close_aria:"Close window",
    modal_title_placeholder:"Event name",
    modal_date_placeholder:"Date",
    modal_venue_placeholder:"Venue",
    modal_nickname_label:"Nickname",
    modal_phone_label:"Phone (optional)",
    modal_nickname_placeholder:"Nickname for LINE card",
    modal_phone_placeholder:"Phone number (optional)",
    venue_chips_aria:"Filter by venue",
    lens_guide_summary:"📸 Which lens fits your seat? · Real zoom samples",
    lens_guide_li1:"Phone only: Standing pit / front rows / close fan meets",
    lens_guide_li2:"+200mm lens: Mid-zone / 1st–2nd tier stands (IMPACT, Thunder Dome)",
    lens_guide_li3:"+400mm lens: Upper stands / big stadiums (Rajamangala) crisp close-ups",
    lens_guide_link:"View real concert zoom reviews on @KK_PhoneRental (#รีวิวkkphone) ↗",
    lens_tile1_title:"Phone only",
    lens_tile1_sub:"Pit / Front row / Fanmeet",
    lens_tile2_title:"+200mm lens",
    lens_tile2_sub:"Tier 1–2 · IMPACT / UOB LIVE",
    lens_tile3_title:"+400mm lens",
    lens_tile3_sub:"Upper stands · Rajamangala",
    modal_note_strong:"Choose a package:",
    modal_note_body:"If slots are open, tap “Book now”. If full, join the waitlist via LINE.",
    close:"Close",
    faq_close_aria:"Close FAQ",
    faq_title:"FAQ · Frequently Asked Questions",
    faq_q1:"Q: How do I rent a phone?",
    faq_a1:"A: Choose your event, compare available packages, then book via LINE OA so we can confirm your booking.",
    faq_q2:"Q: What is included in the rental set?",
    faq_a2:"A: A phone rental includes the phone, a carrying pouch and a power bank. An add-on lens rental also includes a lens pouch and cleaning cloth.",
    faq_q3:"Q: Where do I pick up and return the rental?",
    faq_a3:"A: Phone and accessory pickup and return are available at the event venue only.",
    faq_q4:"Q: Is a deposit or device insurance fee required?",
    faq_a4:"A: During the current promotion, the deposit and insurance fee are waived when you follow our X account.",
    faq_q5:"Q: When do I pay?",
    faq_a5:"A: Payment is made when you pick up the equipment at the event venue.",
    faq_q6:"Q: What documents are required?",
    faq_a6:"A: A photo of your Thai ID card, driving licence or passport together with your event-entry proof, plus another photo with the rented equipment at pick-up.",
    faq_q7:"Q: Why do files look blurry in Google Drive?",
    faq_a7:"A: Google Drive Preview may reduce image quality. Download the file to your device to view the full-quality version.",
    faq_q8:"Q: How long are files stored on Google Drive?",
    faq_a8:"A: Files are stored for approximately 30 days. Please download them as soon as you receive the link.",
    every_month:"Every month",
    full_availability:"Fully booked · Join the waitlist",
    one_phone_left:"Only 1 phone left",
    phones_available:"{count} phones available",
    lens_only_available:"Lens-only package available",
    available:"Available",
    empty_available:"No equipment is available {month}yet.",
    empty_waitlist:"No events are currently accepting waitlist requests {month}.",
    empty_all:"No events are open for booking {month}yet.",
    in_month:"in {month} ",
    no_event_data:"No event information is available right now.",
    empty_detail:"Message us on LINE OA if you would like to ask about another event.",
    contact_line:"Message us on LINE OA",
    badge_full:"Fully Booked",
    badge_today:"Today",
    badge_soon:"Coming Soon",
    badge_available:"{count} Available",
    badge_lens:"Lens Available",
    badge_inquiry:"Ask Price",
    inquiry_available:"Check availability / Ask for price",
    ask_this:"Ask us",
    inquiry_line:"Ask on LINE",
    inquiry_details:"Send the event details to check availability and pricing. This won’t reserve a device.",
    card_aria_available:"View available equipment for {event}",
    card_aria_waitlist:"Join the waitlist for {event}",
    no_image:"No image",
    tap_available:"Check slots & packages",
    tap_waitlist:"Join waitlist",
    pkg_phone_only:"Phone only",
    pkg_lens_only:"Add-on lens",
    pkg_bundle:"Phone + Lens",
    pkg_ask:"Ask about packages via LINE OA",
    pkg_tagline_phone:"Great for distant-stage shots and clear zoom",
    pkg_tagline_lens:"Extra reach for distant-stage shots",
    pkg_tagline_bundle:"Complete set, better value",
    ask_price:"Ask for price",
    per_day:" THB/day",
    add_lens_label:"Telephoto lens",
    lens_included_label:"Included lens",
    lens_none_option:"Phone only",
    book_this:"Book now",
    book_aria:"Book {package} for {event}",
    full_title:"This event is fully booked",
    full_body:"Join the waitlist and we will check for you if another customer cancels.",
    waitlist_line:"Join Waitlist via LINE",
    waitlist_aria:"Join the waitlist for {event}",
    event_details:"Event details",
    booking_interest:"Interested in renting {package}",
    line_booking_header:"Interested in renting a phone",
    line_model:"Model",
    line_event:"Event",
    line_date:"Date",
    line_venue:"Venue",
    line_price:"Price",
    line_nickname:"Nickname",
    line_phone:"Phone number",
    line_pickup:"Preferred equipment pick-up time",
    waitlist_title:"Join waitlist",
    line_package:"Interested package",
    waitlist_note:"Please let me know if a slot becomes available.",
    unspecified:"Not specified",
    error_title:"Unable to load availability right now",
    error_detail:"Please refresh the page or contact us via LINE OA.",
    error_line:"Contact us via LINE OA",
    error_retry:"Try again",
    refreshed:"Availability refreshed",
    nav_aria:"Main navigation",
    nav_explore:"Concerts",
    nav_queue:"My Queue",
    nav_drive:"Drive Files",
    nav_guide:"Lens & Guide",
    urgent_title:"Happening Soon",
    urgent_sub:"Tap any poster to check slots",
    urgent_today:"Today",
    urgent_tomorrow:"Tomorrow",
    urgent_days:"In {days}d",
    view_toggle_aria:"Switch event layout",
    view_grid:"Grid",
    view_list:"List",
    guide_lens_title:"Pick the right lens for your seat",
    guide_lens_x:"Real zoom reviews @KK_PhoneRental ↗",
    smart_lens_badge_400:"400mm Recommended",
    smart_lens_reason_400:"Large stadium or arena — 400mm captures crisp stage close-ups from the stands.",
    smart_lens_badge_200:"200mm Recommended",
    smart_lens_reason_200:"Mid-size concert hall — 200mm balances reach and sharp low-light stability.",
    smart_lens_badge_fanmeet:"Phone / 200mm",
    smart_lens_reason_fanmeet:"Close-up fanmeet — phone-only shines near front rows, or add 200mm for mid/back.",
    smart_lens_badge_default:"Lens Tip",
    smart_lens_reason_default:"Mid-size halls: 200mm · Upper stands or stadiums: 400mm",
    lens_rec_pill:"Match"
  }
};

function getStoredLanguage(){
  try{ var v=localStorage.getItem("kk_public_language"); return v==="en"?"en":"th"; }catch(e){ return "th"; }
}
function tr(key, vars){
  var dict=I18N[currentLang]||I18N.th;
  var out=String(dict[key]!==undefined?dict[key]:(I18N.th[key]!==undefined?I18N.th[key]:key));
  Object.keys(vars||{}).forEach(function(k){out=out.replace(new RegExp("\\{"+k+"\\}","g"),function(){return String(vars[k]);});});
  return out;
}
function setText(selector,key,vars){var el=document.querySelector(selector);if(el)el.textContent=tr(key,vars);}
function setAttr(selector,attr,key,vars){var el=document.querySelector(selector);if(el)el.setAttribute(attr,tr(key,vars));}
function setFaqLanguage(index,qKey,aKey){
  var item=document.querySelector("#faqOverlay .faq-item:nth-child("+index+")"); if(!item)return;
  var q=item.querySelector(".faq-q"), a=item.querySelector(".faq-a");
  if(q)q.innerHTML=esc(tr(qKey))+' <span class="faq-plus">+</span>';
  if(a)a.textContent=tr(aKey);
}
function updateLanguageButtons(){
  var sw=document.getElementById("language-switch"); if(sw)sw.setAttribute("aria-label",tr("language_aria"));
  document.querySelectorAll("[data-lang]").forEach(function(btn){
    var active=btn.getAttribute("data-lang")===currentLang;
    btn.classList.toggle("active",active); btn.setAttribute("aria-pressed",active?"true":"false");
  });
}
function applyPublicLegalLanguage(){
  // Keep footer/legal checkout language consistent with the main TH/EN switch.
  // The legal pages themselves are script-free translated static documents.
  var isEn=currentLang==="en";
  var copy=isEn?{
    footerCustomer:"Customer support",footerSteps:"How to rent",footerPortal:"My bookings & files",headerPortal:"My Bookings",footerLine:"Contact LINE OA",
    footerPolicies:"Information & policies",footerTerms:"Terms of Service",footerPrivacy:"Privacy Policy",
    dialogKicker:"Before browsing",dialogTitle:"Review rental terms",
    dialogDescription:"Please review and confirm the rental terms once before browsing events. LINE bookings will then open without a second prompt.",
    checkPrefix:"I have read and accept ",checkTerms:"the Terms of Service",
    checkMiddle:" and acknowledge ",checkPrivacy:"the Privacy Policy",
    dialogNote:"We remember this confirmation for the current Terms version in this browser only. No legal acknowledgement is added to the LINE draft. Please send your enquiry in LINE and wait for the shop to confirm availability.",
    continueLine:"Confirm and browse events"
  }:{
    footerCustomer:"บริการลูกค้า",footerSteps:"ขั้นตอนการเช่า",footerPortal:"เช็กคิว / รับไฟล์",headerPortal:"เช็กคิว",footerLine:"ติดต่อ LINE OA",
    footerPolicies:"ข้อมูลและข้อตกลง",footerTerms:"เงื่อนไขการใช้บริการ",footerPrivacy:"นโยบายความเป็นส่วนตัว",
    dialogKicker:"ก่อนเริ่มใช้งาน",dialogTitle:"ยืนยันเงื่อนไขการเช่า",
    dialogDescription:"อ่านเงื่อนไขและกดยืนยันครั้งแรกก่อนเลือกงาน จากนั้นจองผ่าน LINE ได้ตามปกติ",
    checkPrefix:"ฉันได้อ่านและยอมรับ ",checkTerms:"เงื่อนไขการใช้บริการ",
    checkMiddle:" และรับทราบ ",checkPrivacy:"นโยบายความเป็นส่วนตัว",
    dialogNote:"ระบบจะจำการกดยืนยันสำหรับเบราว์เซอร์และเงื่อนไขฉบับนี้เท่านั้น โดยไม่แนบข้อความเงื่อนไขซ้ำใน LINE กรุณากดส่งคำขอใน LINE และรอร้านยืนยันคิว",
    continueLine:"ยืนยันและเลือกงาน"
  };
  var values=[
    ["#kk-footer-customer-title",copy.footerCustomer],
    ["#kk-footer-how-to-rent",copy.footerSteps],
    ["#kk-footer-portal-link",copy.footerPortal],
    ["#header-portal-btn",copy.headerPortal],
    ["#kk-footer-line-contact",copy.footerLine],
    ["#kk-footer-policies-title",copy.footerPolicies],
    ["#kk-footer-terms-link",copy.footerTerms],
    ["#kk-footer-privacy-link",copy.footerPrivacy],
    [".kk-booking-agreement-kicker",copy.dialogKicker],
    ["#kk-booking-agreement-title",copy.dialogTitle],
    ["#kk-booking-agreement-description",copy.dialogDescription],
    [".kk-terms-check-prefix",copy.checkPrefix],
    [".kk-terms-check-middle",copy.checkMiddle],
    [".kk-booking-agreement-note",copy.dialogNote],
    ["#kk-booking-terms-continue",copy.continueLine]
  ];
  var identityMode=!!(window.KK_CONFIG&&window.KK_CONFIG.customerLoginEnabled===true);
  values.forEach(function(entry){
    if(identityMode&&(entry[0]===".kk-booking-agreement-note"||entry[0]==="#kk-booking-terms-continue"))return;
    var node=document.querySelector(entry[0]);
    if(node)node.textContent=entry[1];
  });
  if(typeof renderFrontDoorLineLogin==="function") renderFrontDoorLineLogin();
  var termsRoute=isEn?"/en/terms/":"/terms/";
  var privacyRoute=isEn?"/en/privacy/":"/privacy/";
  var terms=document.getElementById("kk-footer-terms-link");
  if(terms)terms.setAttribute("href",termsRoute);
  var privacy=document.getElementById("kk-footer-privacy-link");
  if(privacy)privacy.setAttribute("href",privacyRoute);
  var nav=document.querySelector("footer .legal-footer-nav");
  if(nav)nav.setAttribute("aria-label",isEn?"Service documents":"ข้อมูลการใช้บริการ");
  var checkLinks=document.querySelectorAll("#kk-booking-agreement .kk-booking-agreement-check a");
  if(checkLinks[0]){checkLinks[0].textContent=copy.checkTerms;checkLinks[0].setAttribute("href",termsRoute);}
  if(checkLinks[1]){checkLinks[1].textContent=copy.checkPrivacy;checkLinks[1].setAttribute("href",privacyRoute);}
}
function compactBrowseControls(){
  return typeof window!=="undefined" && typeof window.matchMedia==="function" && window.matchMedia("(max-width: 480px)").matches;
}
function syncBrowseLabels(){
  var compact=compactBrowseControls();
  setAttr("#event-search","placeholder",compact?"search_short":"search_placeholder");
  var buttons=[["all","filter_all","filter_all_compact"],["available","filter_available","filter_available_compact"],["full","filter_waitlist","filter_waitlist"]];
  buttons.forEach(function(entry){
    var button=document.querySelector('[data-filter="'+entry[0]+'"]');
    if(!button)return;
    button.textContent=tr(compact?entry[2]:entry[1]);
    button.setAttribute("aria-label",tr(entry[1]));
  });
}
function applyStaticLanguage(){
  document.documentElement.lang=currentLang;
  setText(".skip-link","skip_link");
  setText(".v3-brand-copy small","brand_subtitle");
  var heroEyebrow=document.querySelector(".v3-eyebrow"); if(heroEyebrow)heroEyebrow.innerHTML=currentLang==="en"?"CONCERT PHONE RENTAL<br><span>EVENT PICKUP</span>":"เช่ามือถือไปคอน<br><span>รับ–คืนหน้างาน</span>";
  var heroTitle=document.querySelector("#v2-intro-title"); if(heroTitle)heroTitle.innerHTML=currentLang==="en"?"BRING THE STAGE<br><em>CLOSER.</em>":"ไกลแค่ไหน<br><em>ก็เก็บโมเมนต์ได้ใกล้กว่า</em>";
  setText(".v3-hero-copy>p","hero_body");
  var heroCta=document.querySelector(".v3-primary"); if(heroCta)heroCta.innerHTML=esc(tr("hero_cta"))+' <span class="kk-hero-inline-arrow" aria-hidden="true">→</span> <span class="kk-hero-arrow-chip" aria-hidden="true">→</span>';
  setText(".v3-secondary","hero_secondary");
  var benefits=document.querySelectorAll(".kk-benefit-grid>div>span:last-child");
  ["benefit_insurance","benefit_onsite","benefit_drive","benefit_discount"].forEach(function(key,index){
    if(benefits[index])benefits[index].textContent=tr(key).replace(/−฿/g,"−\u2060฿");
  });
  var heroTrustItems=document.querySelectorAll(".kk-hero-trust .kk-hero-trust-item");
  [["hero_trust_1_title","hero_trust_1_body"],["hero_trust_2_title","hero_trust_2_body"],["hero_trust_3_title","hero_trust_3_body"]].forEach(function(keys,i){
    if(!heroTrustItems[i])return;
    var s=heroTrustItems[i].querySelector("strong"),sm=heroTrustItems[i].querySelector("small");
    if(s)s.textContent=tr(keys[0]); if(sm)sm.textContent=tr(keys[1]);
  });
  setAttr(".kk-hero-trust","aria-label","benefit_group_aria");
  var proofItems=document.querySelectorAll(".v3-proof>div:not(.kk-proof-label)");
  if(proofItems[0]){var p0s=proofItems[0].querySelector("strong"),p0b=proofItems[0].querySelector("span");if(p0s)p0s.textContent=tr("proof_deposit_title");if(p0b)p0b.textContent=tr("proof_deposit_body");}
  if(proofItems[1]){var p1s=proofItems[1].querySelector("strong"),p1b=proofItems[1].querySelector("span");if(p1s)p1s.textContent=tr("proof_onsite_title");if(p1b)p1b.textContent=tr("proof_onsite_body");}
  if(proofItems[2]){var p2s=proofItems[2].querySelector("strong"),p2b=proofItems[2].querySelector("span");if(p2s)p2s.textContent=tr("proof_drive_title");if(p2b)p2b.textContent=tr("proof_drive_body");}
  setText(".v3-events-heading span","events_eyebrow");
  var eventHeading=document.querySelector(".v3-events-heading h2");
  if(eventHeading)eventHeading.innerHTML=currentLang==="en"?"FIND YOUR EVENT.<br><em>CHECK AVAILABILITY.</em>":"เลือกงานของคุณ<br><em>แล้วเช็กคิวว่างได้เลย</em>";
  var eventBody=document.querySelector(".v3-events-heading p");
  if(eventBody)eventBody.textContent=tr("events_body");
  setText(".kk-journey-kicker","journey_kicker");
  var journey=document.querySelectorAll(".kk-journey-steps>div");
  [["journey_1_title","journey_1_body"],["journey_2_title","journey_2_body"],["journey_3_title","journey_3_body"]].forEach(function(keys,i){
    if(!journey[i])return;var title=journey[i].querySelector("strong"),body=journey[i].querySelector("span");
    if(title)title.textContent=tr(keys[0]);if(body)body.textContent=tr(keys[1]);
  });
  setText(".value-box p:not(.value-note)","value_steps");
  setText(".value-box .value-note","value_note");
  setText("a.quick-link","follow_promo");
  setText("#faq-open-btn","faq_button");
  setAttr("#language-switch","aria-label","language_aria");
  setAttr(".kk-benefit-grid","aria-label","benefit_group_aria");
  setAttr(".browse-controls-shell","aria-label","browse_group_aria");
  setAttr("#booking-journey","aria-label","journey_aria");
  setText(".event-search-wrap .sr-only","search_aria");
  setText(".month-select-wrap .sr-only","select_month_aria");
  setAttr("#content .skeleton-grid","aria-label","loading_aria");
  setText("#content .skeleton-loading-text","loading_text");
  var activeTheme=document.documentElement.getAttribute("data-theme")==="dark"?"dark":"light";
  setAttr("#theme-toggle","aria-label",activeTheme==="dark"?"theme_to_light_aria":"theme_to_dark_aria");
  document.querySelectorAll(".filter-group,.status-filter-bar").forEach(function(el){el.setAttribute("aria-label",tr("filter_group_aria"));});
  syncBrowseLabels();
  setAttr("#event-search","aria-label","search_aria");
  setAttr("#month-filter-select","aria-label","select_month_aria");

  setText("#clear-browse-btn","clear_filters");
  updateSoonQuickFilter(concertsData);
  setText(".sec-title span","section_title");
  setText("#line-btn-label","line_book");
  setText("#sticky-line-label","sticky_line");
  setText("footer .footer-tagline","footer_tagline");
  setText("footer .trust-note","footer_trust");
  setAttr("#modal-x-btn","aria-label","modal_close_aria");
  setText("#modal-title","modal_title_placeholder");
  setText("#modal-date","modal_date_placeholder");
  setText("#modal-venue","modal_venue_placeholder");
  setText("#kk-modal-nickname-label","modal_nickname_label");
  setText("#kk-modal-phone-label","modal_phone_label");
  setAttr("#kk-modal-nickname","placeholder","modal_nickname_placeholder");
  setAttr("#kk-modal-nickname","aria-label","modal_nickname_placeholder");
  setAttr("#kk-modal-phone","placeholder","modal_phone_placeholder");
  setAttr("#kk-modal-phone","aria-label","modal_phone_placeholder");
  setAttr("#kk-venue-chips","aria-label","venue_chips_aria");
  setText("#kk-lens-guide-summary","lens_guide_summary");
  setText("#kk-lens-guide-li1","lens_guide_li1");
  setText("#kk-lens-guide-li2","lens_guide_li2");
  setText("#kk-lens-guide-li3","lens_guide_li3");
  setText("#kk-lens-guide-link","lens_guide_link");
  setText("#kk-lens-tile1-title","lens_tile1_title");
  setText("#kk-lens-tile1-sub","lens_tile1_sub");
  setText("#kk-lens-tile2-title","lens_tile2_title");
  setText("#kk-lens-tile2-sub","lens_tile2_sub");
  setText("#kk-lens-tile3-title","lens_tile3_title");
  setText("#kk-lens-tile3-sub","lens_tile3_sub");
  setText("#modal-share-btn","share_event");
  setText("#modal-cal-btn","add_to_calendar");
  setText("#modal-close","close");
  setAttr("#faq-x-btn","aria-label","faq_close_aria");
  setText("#faq-title","faq_title");
  for(var i=1;i<=8;i++)setFaqLanguage(i,"faq_q"+i,"faq_a"+i);
  setText("#faq-close-btn","close");
  setAttr("#kk-desktop-app-nav","aria-label","nav_aria");
  setAttr("#kk-app-bottom-nav","aria-label","nav_aria");
  setText("#kk-desk-explore","nav_explore");
  setText("#kk-desk-queue","nav_queue");
  setText("#kk-desk-drive","nav_drive");
  setText("#kk-desk-guide","nav_guide");
  setText("#kk-bnav-explore-label","nav_explore");
  setText("#kk-bnav-queue-label","nav_queue");
  setText("#kk-bnav-drive-label","nav_drive");
  setText("#kk-bnav-guide-label","nav_guide");
  setText("#kk-urgent-title","urgent_title");
  setText("#kk-urgent-sub","urgent_sub");
  setAttr("#kk-view-toggle","aria-label","view_toggle_aria");
  setText("#kk-view-grid-label","view_grid");
  setText("#kk-view-list-label","view_list");
  setText("#kk-guide-lens-title","guide_lens_title");
  setText("#kk-guide-lens-x","guide_lens_x");
  setText("#kk-guide-l1-title","lens_tile1_title");
  setText("#kk-guide-l1-sub","lens_tile1_sub");
  setText("#kk-guide-l2-title","lens_tile2_title");
  setText("#kk-guide-l2-sub","lens_tile2_sub");
  setText("#kk-guide-l3-title","lens_tile3_title");
  setText("#kk-guide-l3-sub","lens_tile3_sub");
  applyPublicLegalLanguage();
  updateLanguageButtons();
}
function updateLanguageUrl(){
  try{
    var u=new URL(window.location.href);
    if(currentLang==="en")u.searchParams.set("lang","en"); else u.searchParams.delete("lang");
    window.history.replaceState(null,"",u.toString());
  }catch(e){}
}
function applyLanguage(lang,options){
  options=options||{};
  currentLang=lang==="en"?"en":"th";
  if(options.save!==false){try{localStorage.setItem("kk_public_language",currentLang);}catch(e){}}
  if(options.updateUrl!==false)updateLanguageUrl();
  applyStaticLanguage();
  resetMeta();
  setUpdateDate();
  if(concertsData&&concertsData.length)renderConcerts(concertsData);
  var ov=document.getElementById("overlay");
  if(activeModalEvent&&ov&&ov.classList.contains("active"))showModal(activeModalEvent,{skipTrack:true});
}
function bindLanguageSwitch(){
  document.querySelectorAll("[data-lang]").forEach(function(btn){
    btn.addEventListener("click",function(){
      var next=btn.getAttribute("data-lang")==="en"?"en":"th";
      if(next===currentLang)return;
      applyLanguage(next);
      track("language_change",{language:next});
    });
  });
}


function preferredTheme(){
  try{var saved=localStorage.getItem("kk_public_theme");if(saved==="dark"||saved==="light")return saved;}catch(e){}
  return "light";
}
function applyTheme(theme,options){
  options=options||{};
  var next=theme==="dark"?"dark":"light";
  document.documentElement.setAttribute("data-theme",next);
  var btn=document.getElementById("theme-toggle");
  if(btn){btn.setAttribute("aria-pressed",next==="dark"?"true":"false");btn.setAttribute("aria-label",tr(next==="dark"?"theme_to_light_aria":"theme_to_dark_aria"));}
  var meta=document.querySelector('meta[name="theme-color"]');if(meta)meta.setAttribute("content",next==="dark"?"#071426":"#f4f6f8");
  if(options.save!==false){try{localStorage.setItem("kk_public_theme",next);}catch(e){}}
}
function bindThemeToggle(){
  applyTheme(preferredTheme(),{save:false});
  var btn=document.getElementById("theme-toggle");if(!btn)return;
  btn.addEventListener("click",function(){
    var next=document.documentElement.getAttribute("data-theme")==="dark"?"light":"dark";
    applyTheme(next);track("theme_change",{theme:next});
  });
}

// ─── Helpers ─────────────────────────────────────────────────────────────
function esc(s){ return String(s||"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;"); }
function toNum(v){ var n=Number(String(v||"").replace(/[^0-9.\-]/g,"")); return isNaN(n)?0:n; }
function hasVal(v){ return v!==undefined && v!==null && String(v).trim()!==""; }
function toBool(v){ if(v===true||v===1)return true; var s=String(v||"").trim().toUpperCase(); return s==="TRUE"||s==="YES"||s==="1"||s==="ว่าง"||s==="OPEN"||s==="SHOW"; }
function numberLocale(){return currentLang==="en"?"en-US":"th-TH";}
function fmtPrice(n){ n=toNum(n); return n>0?(currentLang==="en"?n.toLocaleString(numberLocale())+" THB/day":n.toLocaleString(numberLocale())+" บาท/วัน"):tr("unspecified"); }
function fmtPriceLine(n){ n=toNum(n); return n>0?(currentLang==="en"?n.toLocaleString(numberLocale())+" THB":n.toLocaleString(numberLocale())+" บาท"):tr("unspecified"); }
function lineVal(v){ var s=String(v||"").replace(/\s+/g," ").trim(); return s||"-"; }

// Header-safe row utilities: Google Sheets CSV may export Thai headers with line breaks.
function compactKey(k){
  return String(k||"")
    .toLowerCase()
    .replace(/[\s_\-()\[\].:\/\\]+/g,"")
    .replace(/[^a-z0-9ก-๙]/g,"")
    .trim();
}
function pick(obj, keys, fallbackIndex){
  var rawKeys = Object.keys(obj||{}), wanted = keys.map(compactKey);
  for(var i=0;i<rawKeys.length;i++){
    if(wanted.indexOf(compactKey(rawKeys[i]))>=0) return obj[rawKeys[i]];
  }
  if(typeof fallbackIndex==="number"){
    var vals = rawKeys.map(function(k){return obj[k];});
    if(vals[fallbackIndex]!==undefined) return vals[fallbackIndex];
  }
  return "";
}
function normalizePkgRow(p){
  // Backend package headers:
  // A package_id, B event_id, C package_type, D model_group, E model_display,
  // F lens_group, G lens_display, H price, I available_count, J package_status,
  // K sort_order, L web_note, M raw_available_count, N use_case
  var status = pick(p,["package_status","package status","status","สถานะแพ็กเกจ"],9);
  var price  = pick(p,["price","standard_price","standard price","ราคา"],7);
  var modelDisplay = pick(p,["model_display","phone_model_display","ชื่อแสดง\nมือถือ","ชื่อแสดงมือถือ"],4);
  var lensDisplay  = pick(p,["lens_display","lens_model_display","ชื่อแสดง\nเลนส์","ชื่อแสดงเลนส์"],6);
  var pkgType = pick(p,["pkg_type","package_type","package type","ประเภท\nแพ็กเกจ","ประเภทแพ็กเกจ"],2);
  var availableCount = pick(p,["available_count","available count","available_count\n(auto)","จำนวนว่าง"],8);
  var rawAvailableCount = pick(p,["raw_available_count","raw available count","raw_available_count\n(auto)","จำนวนว่างดิบ"],12);
  var useCase = pick(p,["use_case","use case","use_case_note","เหมาะกับ","ข้อความเหมาะกับ"],13);

  return {
    package_id:          pick(p,["package_id","pkg_id","template_id","รหัสแพ็กเกจ\n(Auto)","รหัสแพ็กเกจ"],0),
    event_id:            pick(p,["event_id","event_id\n(ตรงกับ 01_Events)"],1),
    pkg_type:            pkgType,
    model_group:         pick(p,["model_group","model_group\n(จาก Settings)"],3),
    phone_model_display: modelDisplay,
    model_display:       modelDisplay,
    lens_group:          pick(p,["lens_group","lens_group\n(NONE ถ้าไม่มี)"],5),
    lens_model_display:  lensDisplay,
    lens_display:        lensDisplay,
    price:               price,
    web_note:            pick(p,["web_note","package_note","หมายเหตุ\n(สำหรับเว็บ)","หมายเหตุ"],11),
    // ห้าม fallback เป็น index 12 เพราะ column M คือ raw_available_count ไม่ใช่ active flag
    pkg_active:          pick(p,["pkg_active","pkg_active\n(TRUE/FALSE)"]),
    available_count:     availableCount,
    raw_available_count: rawAvailableCount,
    use_case:            useCase,
    package_status:      status,
    sort_order:          pick(p,["sort_order"],10)
  };
}
function isPkgVisible(p){
  var st=String((p&&p.package_status)||"").trim().toLowerCase();
  if(st==="hidden"||st==="hide") return false;
  if(hasVal(p&&p.pkg_active)) return toBool(p.pkg_active);
  return true;
}

// ─── GA4 minimal tracker ──────────────────────────────────────────────────
// ถ้ายังไม่ได้เซ็ต ga4Id ใน config.js (หรือยังเป็น placeholder) ก็ skip ไปเงียบๆ ไม่โหลดสคริปต์ภายนอก
function isValidGa4Id(id){
  var s=String(id||"").trim().toUpperCase();
  return /^G-[A-Z0-9]{6,20}$/.test(s) && s!=="G-XXXXXXXXXX";
}
function initGa4(configObj){
  try{
    var cfg=configObj||APP||{};
    var id=String(cfg.ga4Id||"").trim().toUpperCase();
    if(!isValidGa4Id(id))return false;
    if(typeof document==="undefined"||typeof window==="undefined")return false;
    if(window.__kkGa4LoadedId===id)return true;
    window.__kkGa4LoadedId=id;
    window.dataLayer=window.dataLayer||[];
    if(typeof window.gtag!=="function"){
      window.gtag=function(){window.dataLayer.push(arguments);};
    }
    window.gtag("js",new Date());
    window.gtag("config",id,{anonymize_ip:true,send_page_view:true});
    var s=document.createElement("script");
    s.async=true;
    s.src="https://www.googletagmanager.com/gtag/js?id="+encodeURIComponent(id);
    document.head.appendChild(s);
    return true;
  }catch(_){return false;}
}
function track(name, params){
  try{ if(typeof gtag==="function"){ gtag("event", name, params||{}); } }catch(e){}
}
var SEARCH_MISS_TIMER=null;
var LAST_SEARCH_MISS={query:"",at:0};
function normalizeAnalyticsQuery(value){
  return String(value||"").normalize("NFKC").replace(/\s+/g," ").trim().toLocaleLowerCase("th-TH");
}
function queueSearchMissTrack(query){
  var normalized=normalizeAnalyticsQuery(query);
  clearTimeout(SEARCH_MISS_TIMER);
  if(normalized.length<3)return;
  SEARCH_MISS_TIMER=setTimeout(function(){
    var now=Date.now();
    if(LAST_SEARCH_MISS.query===normalized && now-LAST_SEARCH_MISS.at<30000)return;
    if(normalizeAnalyticsQuery(currentSearch)!==normalized)return;
    LAST_SEARCH_MISS={query:normalized,at:now};
    track("search_no_result",{query:normalized});
  },700);
}
function setMeta(attr, key, val){
  try{
    if(!val)return;
    var el=document.querySelector('meta['+attr+'="'+key+'"]');
    if(el)el.setAttribute("content", val);
  }catch(e){}
}
function eventUrl(c){
  try{ var u=new URL(homeUrl()); u.searchParams.set("event", c.id||""); return u.toString(); }
  catch(e){ return (APP.siteUrl || window.location.href); }
}
function eventShareUrl(c){
  try{ return window.location.origin+"/event/"+encodeURIComponent(String(c&&c.id||"")); }
  catch(e){ return eventUrl(c); }
}
function resetMeta(){
  try{
    var title=tr("meta_title"), desc=tr("meta_description");
    document.title = title;
    setMeta("name","description",desc);
    setMeta("property","og:title",title);
    setMeta("property","og:description",desc);
    setMeta("property","og:url",APP.siteUrl || homeUrl());
    setMeta("property","og:image",DEFAULT_OG_IMAGE);
    setMeta("name","twitter:title",title);
    setMeta("name","twitter:description",desc);
    setMeta("name","twitter:image",DEFAULT_OG_IMAGE);
  }catch(e){}
}
function updateMetaForEvent(c){
  if(!c)return;
  var title=(c.name?c.name+" | ":"")+"KK Phone Rental";
  var desc=tr("event_meta_description",{event:c.name||tr("event_details"),date:c.date||"-"});
  document.title=title;
  setMeta("name","description",desc);
  setMeta("property","og:title",title);
  setMeta("property","og:description",desc);
  setMeta("property","og:url",eventUrl(c));
  if(c.imgFull&&c.imgFull[0])setMeta("property","og:image",c.imgFull[0]);
  setMeta("name","twitter:title",title);
  setMeta("name","twitter:description",desc);
  if(c.imgFull&&c.imgFull[0])setMeta("name","twitter:image",c.imgFull[0]);
}

// ─── Date utils ───────────────────────────────────────────────────────────
function parseDate(s){
  s=String(s||"").trim(); if(!s)return null;
  if(/^\d{5}$/.test(s)){ var _u=new Date(Date.UTC(1899,11,30)+Number(s)*86400000); return new Date(_u.getUTCFullYear(),_u.getUTCMonth(),_u.getUTCDate()); }
  var m=s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if(m){ var y=parseInt(m[3],10); if(y>2500)y-=543; return new Date(y,parseInt(m[2],10)-1,parseInt(m[1],10)); }
  m=s.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
  if(m){ var y2=parseInt(m[1],10); if(y2>2500)y2-=543; return new Date(y2,parseInt(m[2],10)-1,parseInt(m[3],10)); }
  var en={jan:0,feb:1,mar:2,apr:3,may:4,jun:5,jul:6,aug:7,sep:8,oct:9,nov:10,dec:11};
  m=s.match(/^(\d{1,2})\s+([A-Za-z]{3,})\s+(\d{4})$/i);
  if(m){ var mo=en[m[2].toLowerCase().slice(0,3)]; if(mo!==undefined){ var y3=parseInt(m[3],10); if(y3>2500)y3-=543; return new Date(y3,mo,parseInt(m[1],10)); }}
  var th={"ม.ค.":0,"มกราคม":0,"ก.พ.":1,"กุมภาพันธ์":1,"มี.ค.":2,"มีนาคม":2,"เม.ย.":3,"เมษายน":3,"พ.ค.":4,"พฤษภาคม":4,"มิ.ย.":5,"มิถุนายน":5,"ก.ค.":6,"กรกฎาคม":6,"ส.ค.":7,"สิงหาคม":7,"ก.ย.":8,"กันยายน":8,"ต.ค.":9,"ตุลาคม":9,"พ.ย.":10,"พฤศจิกายน":10,"ธ.ค.":11,"ธันวาคม":11};
  for(var k in th){ if(s.indexOf(k)>=0){ var parts=s.split(k); var d2=parseInt(String(parts[0]).replace(/\D/g,""),10); var ym=String(parts[1]||"").match(/\d{4}/); var y4=ym?parseInt(ym[0],10):new Date().getFullYear(); if(y4>2500)y4-=543; if(d2)return new Date(y4,th[k],d2); }}
  return null;
}
function fmtDate(s){ var d=parseDate(s); if(!d)return String(s||""); return String(d.getDate()).padStart(2,"0")+"/"+String(d.getMonth()+1).padStart(2,"0")+"/"+d.getFullYear(); }

// ─── Image utils — FIX 2: w600 thumbnail, w1200 only for modal ───────────
function storefrontPosterOverride(row){
  var name=String((row&&row.event_name)||"").normalize("NFKC").toLowerCase().replace(/\s+/g," ").trim();
  var dateKey=eventDateKey((row&& (row.event_date_text||row.event_date||row.date))||"");
  if(dateKey==="2026-11-14" && name.indexOf("masterz")>=0){
    return "/assets/event-posters/kpop-masterz-special-live-bangkok-2026-11-14.jpeg";
  }
  if(dateKey==="2026-09-28" && name.indexOf("mizumi")>=0 && name.indexOf("pp krit")>=0){
    return "/assets/event-posters/mizumi-ppkrit-pink-aura-2026-09-28.jpg";
  }
  if(dateKey==="2026-10-08" && name.indexOf("unlucky bae")>=0){
    return "/assets/event-posters/unlucky-bae-final-ep-official-2026-10-08.jpg";
  }
  if(dateKey==="2026-10-08" && name.indexOf("cir*crl")>=0 && name.indexOf("anniversary")>=0){
    return "/assets/event-posters/circrl-1st-anniversary-2026-10-08.jpeg";
  }
  if(dateKey==="2026-11-08" && name.indexOf("maxkybas")>=0 && name.indexOf("arcade")>=0){
    return "/assets/event-posters/maxkybas-arcade-2026-11-08.jpg";
  }
  if(dateKey==="2026-09-30" && name.indexOf("nineentertain")>=0 && name.indexOf("24th")>=0){
    return "/assets/event-posters/nineentertain-24th-anniversary-charity-concert-2026-09-30.jpg";
  }
  if(dateKey==="2026-09-30" && (name.indexOf("min min")>=0 || name.indexOf("minmin")>=0) && name.indexOf("teeteepor")>=0){
    return "/assets/event-posters/minmin-teeteepor-frozen-candy-land-2026-09-30.jpg";
  }
  // KHOM KHLANG Special Episode 5: the canonical sheet poster points to an
  // owner-private Drive file, so unauthenticated storefront clients cannot render it.
  // Keep canonical SOT first and retain this publicly-readable owner copy only as the
  // exact-event delivery fallback.
  if(dateKey==="2026-10-05" && name.indexOf("khom khlang")>=0 && name.indexOf("special")>=0 && (name.indexOf("episode 5")>=0 || name.indexOf("ep.5")>=0 || name.indexOf("ep5")>=0)){
    return "https://lh3.googleusercontent.com/d/1f995RLhvIO-aSJb6Hu12lg8BBUgmMAYC=w900";
  }
  // 2026-09-28 missing-poster recovery. These rows are live/bookable in 08_Web_Ready
  // but currently have a blank poster_image_url. Exact-event sources were verified
  // before adding these bounded storefront overrides.
  if(dateKey==="2026-10-04" && name.indexOf("bnk48")>=0 && name.indexOf("cgm48")>=0 && name.indexOf("fan festival")>=0){
    return "https://bnk48ota.com/wp-content/uploads/2026/09/fan-festival2026.jpeg";
  }
  if(dateKey==="2026-10-04" && name.indexOf("idol exchange")>=0 && name.indexOf("before halloween")>=0){
    return "https://scontent-sjc6-1.xx.fbcdn.net/v/t39.30808-6/819068726_1564442942035301_479602733273844169_n.jpg?stp=dst-jpg_tt6&cstp=mx1144x1430&ctp=p600x600&_nc_cat=100&ccb=1-7&_nc_sid=b96d88&_nc_ohc=BxXx_Pb4wZcQ7kNvwEQtgy-&_nc_oc=Adq-Wb6SVXs6Uh1uhvzJkqdu-HZnhhpCR4wK1KU393GSe8XJXoNAX7BLl9HlE_JuyGw&_nc_zt=23&_nc_ht=scontent-sjc6-1.xx&_nc_gid=Y82lgi9EUQf7Sa7d1RKAHA&_nc_ss=7b289&oh=00_AQNnKea7bYxQKcjw4mwHbInAxvy48N-EL-PcEEel0CabXQ&oe=6ABFD343";
  }
  if(dateKey==="2026-10-04" && name.indexOf("aibeck")>=0 && name.indexOf("bangkok")>=0){
    return "https://tm-prod-event-files-v3.ticketmelon.com/abbee918818711f1922201117567899b/poster/22ca6dd890a511f1922201117567899b.png";
  }
  return "";
}
// This exact first-party asset is an approved temporary placeholder, never official event artwork.
function isKKTemporaryBrandArtwork(url){
  var cfg=(typeof APP!=="undefined"&&APP)||(typeof window!=="undefined"&&window.KK_CONFIG)||{};
  var origin=String(cfg.siteOrigin||cfg.siteUrl||"https://kk-phone-rental.vercel.app").replace(/\/+$/,"");
  return String(url||"").trim().split(/[?#]/)[0]===origin+"/assets/kk-brand-hero-final-20260920.png";
}
function eventArtworkAlt(name,isTemporary,lang){
  var n=String(name||"").trim();
  if(isTemporary){
    return (lang==="en"?"Temporary KK illustration for event: ":"ภาพประกอบชั่วคราว KK สำหรับงาน: ")+(n||"—");
  }
  return n||"Event poster";
}
function getDriveId(url){
  var s=String(url||"").trim();
  var pats=[
    /\/file\/d\/([a-zA-Z0-9_-]{15,})/,
    /[?&]id=([a-zA-Z0-9_-]{15,})/,
    /\/thumbnail\?id=([a-zA-Z0-9_-]{15,})/,
    /googleusercontent\.com\/d\/([a-zA-Z0-9_-]{15,})/,
    /lh[3-6]\.googleusercontent\.com\/d\/([a-zA-Z0-9_-]{15,})/,
    /uc\?export=(?:view|download)&id=([a-zA-Z0-9_-]{15,})/
  ];
  for(var i=0;i<pats.length;i++){ var m=s.match(pats[i]); if(m&&m[1])return decodeURIComponent(m[1]).trim(); }
  if(!/^https?:\/\//i.test(s) && /^[a-zA-Z0-9_-]{20,}$/.test(s)) return s;
  return "";
}
function getImgCandidates(url, size){
  // Keep Drive thumbnail as the primary path because it is the proven production baseline.
  // "thumb" = w600 (grid), "full" = w1200 (modal)
  var sz = size==="full" ? "w1200" : "w600";
  var s=String(url||"").trim(); if(!s)return [];
  var id=getDriveId(s);
  if(id)return [
    "https://drive.google.com/thumbnail?id="+encodeURIComponent(id)+"&sz="+sz,
    "https://lh3.googleusercontent.com/d/"+encodeURIComponent(id)+"="+sz,
    "https://drive.google.com/uc?export=view&id="+encodeURIComponent(id)
  ];
  return [s];
}
function setImgFallbackWhenVisible(img, urls, options){
  options=options||{};
  if(typeof img._kkCancelImageVisibilityFallback==="function") img._kkCancelImageVisibilityFallback();
  if(typeof IntersectionObserver==="undefined"){
    setImgFallback(img,urls,options); return;
  }
  var started=false;
  var observer=new IntersectionObserver(function(entries){
    for(var i=0;i<entries.length;i++){
      if(entries[i].isIntersecting||entries[i].intersectionRatio>0){
        if(started)return;
        started=true;
        observer.disconnect();
        img._kkCancelImageVisibilityFallback=null;
        setImgFallback(img,urls,options);
        return;
      }
    }
  },{rootMargin:options.rootMargin||"600px 0px"});
  observer.observe(img);
  img._kkCancelImageVisibilityFallback=function(){
    if(!started) observer.disconnect();
  };
}

function setImgFallback(img, urls, options){
  options=options||{};
  var seen={};
  urls=(urls||[]).filter(function(url){
    var v=String(url||"").trim();
    if(!v||seen[v])return false;
    seen[v]=true; return true;
  });
  var idx=0, attempt=0, timer=null, settled=false;
  var timeoutMs=Math.max(1000,Number(options.timeoutMs||5000));

  // Modal image is reused across events. Cancel any older timeout/handler chain first,
  // otherwise a slow request from the previous event can overwrite the new poster.
  if(typeof img._kkCancelImageFallback==="function") img._kkCancelImageFallback();

  function clearTimer(){ if(timer){ clearTimeout(timer); timer=null; } }
  function cancel(){
    settled=true; clearTimer();
    img.onerror=null; img.onload=null;
  }
  img._kkCancelImageFallback=cancel;

  function imageHasPixels(){ return !!(img && img.complete && Number(img.naturalWidth||0)>0); }
  function settleLoaded(){
    clearTimer(); settled=true;
    img.onerror=null; img.onload=null;
    // Cached / decoded Safari images can settle before the native load event.
    // Apply the exact same-poster backdrop deterministically in that path.
    if(imageHasPixels() && typeof options.onLoaded==="function"){
      try{options.onLoaded(img);}catch(e){}
    }
  }
  function exhausted(){
    // Safari/iOS may paint a cross-origin/Drive image before the expected load callback
    // reaches this fallback chain. Never replace an image that already has decoded pixels.
    if(imageHasPixels()){ settleLoaded(); return; }
    cancel();
    if(img.id==="modal-poster-img"){ img.style.display="none"; return; }
    if(typeof options.onExhausted==="function"){
      try{ options.onExhausted(img); }catch(e){}
      return;
    }
    var w=img.parentElement;
    if(typeof img.remove==="function") img.remove();
    if(w&&!w.querySelector(".poster-placeholder")){
      var ph=document.createElement("div"); ph.className="poster-placeholder";
      ph.innerHTML="<span>"+esc(tr("no_image"))+"</span>"; w.appendChild(ph);
    }
  }
  function next(){
    if(settled)return;
    clearTimer();
    if(imageHasPixels()){ settleLoaded(); return; }
    if(idx>=urls.length){ exhausted(); return; }
    var url=urls[idx++], token=++attempt;
    img.style.display="block";
    img.onload=function(){
      if(settled||token!==attempt)return;
      settleLoaded();
    };
    img.onerror=function(){
      if(settled||token!==attempt)return;
      next();
    };
    img.src=url;
    timer=setTimeout(function(){
      if(settled||token!==attempt)return;
      // Safari/iOS can paint the image while load-event delivery is delayed. If pixels
      // are already present, freeze the successful candidate instead of overwriting it.
      if(imageHasPixels()){ settleLoaded(); return; }
      // Otherwise advance a genuinely stalled Google image request.
      next();
    },timeoutMs);
  }
  next();
}

// ─── CSV + fetch ──────────────────────────────────────────────────────────
function parseCsv(text){
  var rows=[],row=[],val="",q=false;
  text=String(text||"").replace(/^\uFEFF/,"");
  for(var i=0;i<text.length;i++){
    var c=text[i],n=text[i+1];
    if(c==='"'){ if(q&&n==='"'){val+='"';i++;}else q=!q; }
    else if(c===','&&!q){ row.push(val);val=""; }
    else if((c==='\n'||c==='\r')&&!q){ if(c==='\r'&&n==='\n')i++; row.push(val); if(row.some(function(x){return String(x||"").trim()!=="";})){ rows.push(row); } row=[];val=""; }
    else val+=c;
  }
  row.push(val);
  if(row.some(function(x){return String(x||"").trim()!=="";})){ rows.push(row); }
  return rows;
}
function csvToObjects(rows){
  if(!rows||rows.length<2)return [];
  var headers=rows[0].map(function(h){return String(h||"").trim();});
  return rows.slice(1).map(function(row){
    var obj={}; headers.forEach(function(h,i){ if(h)obj[h]=row[i]!==undefined?row[i]:""; });
    return obj;
  }).filter(function(o){ return Object.keys(o).some(function(k){return String(o[k]||"").trim()!=="";});});
}
function abortAfter(ms){ var c=new AbortController(); var t=setTimeout(function(){c.abort();},ms); return {signal:c.signal,clear:function(){clearTimeout(t);}}; }
async function fetchText(url,ms){
  var ab=abortAfter(ms||9000);
  try{ var r=await fetch(url,{cache:"no-store",signal:ab.signal}); if(!r.ok)throw new Error("HTTP "+r.status); return await r.text(); }
  finally{ ab.clear(); }
}
async function withRetry(fn,tries,delay){
  var err; tries=tries||2; delay=delay||700;
  for(var i=0;i<tries;i++){ try{return await fn();}catch(e){err=e;if(i<tries-1)await new Promise(function(r){setTimeout(r,delay);});} }
  throw err;
}
function directSheetUrl(){ throw new Error("Direct Google Sheets browser access is disabled; use /api/kk-data"); }
function apiSheetUrl(name,range){
  var url=API_ENDPOINT+"?sheet="+encodeURIComponent(name)+"&range="+encodeURIComponent(range)+"&compact=1&t="+Date.now();
  if(SHOW_PAST) url+="&showPast=1";
  return url;
}
function csvHeaderLooksValid(name,text){
  var rows=parseCsv(text);
  if(!rows.length)return false;
  var headers=rows[0].map(function(h){return String(h||"").trim().toLowerCase();});
  if(name===WEB_SHEET) return headers.indexOf("event_id")>=0 && headers.indexOf("action_for_web")>=0 && headers.indexOf("poster_image_url")>=0;
  if(name===PKG_SHEET) return headers.indexOf("package_id")>=0 && headers.indexOf("event_id")>=0 && headers.indexOf("available_count")>=0;
  return true;
}
async function fetchValidatedSheetCsv(url,name,range,ms,sourceLabel){
  var text=await fetchText(url,ms||9000);
  if(!csvHeaderLooksValid(name,text)){
    throw new Error("Invalid CSV header from "+sourceLabel+" for "+name+" "+range);
  }
  return text;
}
async function consumeEarlyFeed(name,range){
  try{
    if(typeof window==="undefined"||!window.__kkEarlyFeed)return null;
    var key=(name===WEB_SHEET&&range===WEB_RANGE)?"web":(name===PKG_SHEET&&range===PKG_RANGE)?"pkg":"";
    if(!key||!window.__kkEarlyFeed[key])return null;
    var p=window.__kkEarlyFeed[key];
    window.__kkEarlyFeed[key]=null;
    var text=await p;
    return typeof text==="string"&&csvHeaderLooksValid(name,text)?text:null;
  }catch(_){return null;}
}
async function fetchSheetCsv(name,range,ms){
  if(USE_API){
    var early=await consumeEarlyFeed(name,range);
    if(early)return early;
    try{ return await fetchValidatedSheetCsv(apiSheetUrl(name,range),name,range,ms||15000,"/api/kk-data"); }
    catch(e){
      // Emergency public restore: never let package cards lose all prices because the Vercel
      // package proxy failed. Direct fallback may not include the newest override, but it is safer
      // than showing every event as package-less / ask-price.
      console.warn("KK proxy failed or returned invalid CSV; falling back to read-only Google Sheets", e);
      // Privacy contract: package pricing is not exempt from the API-only mode.
      if(APP.disableDirectFallback) throw e;
    }
  }
  // Never bypass the server's private reader in a browser whose config is API-only.
  if(APP.disableDirectFallback || APP.publicDataMode==='api-only') throw new Error('Browser direct Google Sheets access disabled');
  return await fetchValidatedSheetCsv(directSheetUrl(name,range),name,range,ms||9000,"direct Google Sheets");
}

// ─── Session cache ───────────────────────────────────────────────────────
var CACHE_TTL=0; // Stock and booking availability must refresh live after admin changes.
var PKG_CACHE_TTL=0; // Phase 3.6.12: package price override must be live from /api/kk-data canonical join.
function cacheGet(k,ttl){ try{ var raw=sessionStorage.getItem(k); if(!raw)return null; var o=JSON.parse(raw); var maxAge=(typeof ttl==="number"?ttl:CACHE_TTL); return (Date.now()-o.ts)<maxAge?o.data:null; }catch(e){return null;} }
function cacheSet(k,d){ try{sessionStorage.setItem(k,JSON.stringify({ts:Date.now(),data:d}));}catch(e){} }
function localSwrGet(k,ttl){ try{ var raw=localStorage.getItem(k); if(!raw)return null; var o=JSON.parse(raw); return (Date.now()-o.ts)<ttl?o.data:null; }catch(e){return null;} }
function localSwrSet(k,d){ try{localStorage.setItem(k,JSON.stringify({ts:Date.now(),data:d}));}catch(e){} }

async function fetchWebRows(){
  var k="kk_web_v16_7_0_phase3_9_5_4_stock_live:"+SHEET_ID+":"+WEB_SHEET+":"+WEB_RANGE+":"+(USE_API?"api":"direct"); var c=cacheGet(k,CACHE_TTL); if(!DEBUG_MODE&&c)return c;
  var t=await withRetry(function(){return fetchSheetCsv(WEB_SHEET,WEB_RANGE,15000);},2,700);
  var d=csvToObjects(parseCsv(t)); if(!DEBUG_MODE)cacheSet(k,d); return d;
}
async function fetchPkgRows(){
  var k="kk_pkg_v16_7_0_phase3_6_15_price_source_restore:"+SHEET_ID+":"+PKG_SHEET+":"+PKG_RANGE+":"+(USE_API?"api":"direct"); var c=cacheGet(k,PKG_CACHE_TTL); if(!DEBUG_MODE&&c)return c;
  var t=await withRetry(function(){return fetchSheetCsv(PKG_SHEET,PKG_RANGE,15000);},2,700);
  var d=csvToObjects(parseCsv(t)).map(normalizePkgRow); if(!DEBUG_MODE)cacheSet(k,d); return d;
}

function looksInternalPublicText(raw){
  var s=String(raw||"");
  try{s=s.normalize("NFKC");}catch(e){}
  s=s.trim();
  if(!s)return false;

  // Customer-facing notes must never render machine/internal annotations.
  // This generic guard catches operational tokens even when a new token name appears.
  var machineToken=/(?:^|[\s([{|])(?:[A-Z][A-Z0-9-]{1,})(?:_[A-Z0-9-]+){1,}(?=$|[\s)\]}.,;:|])/;
  if(machineToken.test(s))return true;

  return /(?:^|\b)v\d+(?:\.\d+){1,3}\b|capacity\s*(?:tight|blocked|readback)|exact\s+capacity|readback|owner[_\s-]?locked|core\s+promotion|promotion\s+repair|reopened\s+after|manifest|write\s+transaction|pass[_\s-]?200|policy\s+version|restored\s+\d{4}-\d{2}-\d{2}|scanner\s+raw|verifier\s+backlog|machine[_\s-]?sot|manual[_\s-]?cutover|internal[_\s-]?(?:note|only)|override[_\s-]?(?:note|reason)/i.test(s);
}
function sanitizePublicText(raw){
  var s=String(raw||"").replace(/\[INQUIRY_ONLY\]/ig,"").trim();
  return looksInternalPublicText(s)?"":s;
}

function packagePublicSubtitle(p){
  if(!p)return "";
  var useCase=sanitizePublicText(p.useCase);
  var note=sanitizePublicText(p.note);
  // Package feed copy can be Thai-only. Never leak Thai helper copy into EN UI:
  // prefer an English feed value when present, otherwise use the localized fallback.
  if(currentLang==="en"){
    var englishCandidate=!/[\u0E00-\u0E7F]/.test(useCase)?useCase:"";
    if(!englishCandidate&&!/[\u0E00-\u0E7F]/.test(note))englishCandidate=note;
    if(englishCandidate)return englishCandidate;
    if(p.type==="phone_only")return tr("pkg_tagline_phone");
    if(p.type==="lens_only")return tr("pkg_tagline_lens");
    if(p.type==="phone_lens_bundle")return tr("pkg_tagline_bundle");
    return "";
  }
  if(useCase)return useCase;
  if(note)return note;
  if(p.type==="phone_only")return tr("pkg_tagline_phone");
  if(p.type==="lens_only")return tr("pkg_tagline_lens");
  if(p.type==="phone_lens_bundle")return tr("pkg_tagline_bundle");
  return "";
}

// Generated web-package feeds must remain one-row-per-package_id for rendering.
// If an upstream recovery temporarily leaves duplicate IDs, keep the last occurrence:
// 09_Web_Packages generators materialize their authoritative output after older/manual rows.
function dedupePackageRows(pkgRows){
  var rows=Array.isArray(pkgRows)?pkgRows:[];
  var seen=Object.create(null);
  var out=[];
  for(var i=rows.length-1;i>=0;i--){
    var p=rows[i]||{};
    var id=String(p.package_id||"").trim();
    if(id){
      if(seen[id])continue;
      seen[id]=true;
    }
    out.push(p);
  }
  out.reverse();
  return out;
}

// Apply the same last-occurrence rule to event feed rows. This keeps stale/manual
// output from rendering duplicate event cards when a later generated row exists.
function dedupeWebRowsByEventId(webRows){
  var rows=Array.isArray(webRows)?webRows:[];
  var seen=Object.create(null);
  var out=[];
  for(var i=rows.length-1;i>=0;i--){
    var r=rows[i]||{};
    var id=String(r.event_id||"").trim();
    if(id){
      if(seen[id])continue;
      seen[id]=true;
    }
    out.push(r);
  }
  out.reverse();
  return out;
}

// ─── FIX 1: buildPackagesFromSheet — ใช้ available_count จาก 09_Web_Packages จริง ─
// Keep bundle names identical to LINE canonical matching. The stable lens
// enum, not price, row order or free-text display, identifies the variant.
function storefrontBundleLabel(model, lensGroup){
  var group=String(lensGroup||"").normalize("NFKC").replace(/\s+/g," ").trim().toLowerCase();
  return model+" + Lens"+(group==="zeiss_2_35x"?" 200mm":group==="zeiss_400mm"?" 400mm":"");
}
function buildPackagesFromSheet(pkgRows, eventId, phoneCnt, lensCnt){
  // phoneCnt + lensCnt มาจาก 08_Web_Ready G/H; package count มาจาก 09_Web_Packages I
  var evtPkgs=dedupePackageRows(pkgRows).filter(function(p){
    var rowEvent = String(p.event_id||"").trim();
    return (!rowEvent || rowEvent===String(eventId||"").trim()) && isPkgVisible(p);
  });
  if(!evtPkgs.length)return [];

  return evtPkgs.sort(function(a,b){
    var sa=hasVal(a.sort_order)?toNum(a.sort_order):999999;
    var sb=hasVal(b.sort_order)?toNum(b.sort_order):999999;
    return sa-sb || String(a.package_id||"").localeCompare(String(b.package_id||""));
  }).map(function(p){
    var pkgType      = String(p.pkg_type||"phone_only").trim().toLowerCase();
    var modelDisplay = String(p.model_display||p.phone_model_display||"มือถือ").trim();
    var lensDisplay  = String(p.lens_display||p.lens_model_display||p.lens_group||"").trim();
    var rawNote      = String(p.web_note||p.package_note||"").trim();
    var rawUseCase   = String(p.use_case||"").trim();
    var inquiryOnly  = String(p.package_status||"").trim().toLowerCase()==="inquiry" ||
      /\[INQUIRY_ONLY\]/i.test(rawNote) || /(^|\b)INQUIRY_ONLY(\b|$)/i.test(rawUseCase);
    var note         = sanitizePublicText(rawNote);
    var useCase      = sanitizePublicText(rawUseCase);

    var override = toNum(p.price_override);
    var directPrice = toNum(p.price);
    var price;
    if(inquiryOnly){ price=0; }
    else if(directPrice>0){ price=directPrice; }
    else if(override>0){ price=override; }
    else if(pkgType==="phone_only"){ price=toNum(p.phone_price); }
    else if(pkgType==="lens_only"){  price=toNum(p.lens_price); }
    else{ price=toNum(p.bundle_price||p.phone_price); }

    var spec  = pkgType==="phone_only" ? "เฉพาะมือถือ" : pkgType==="lens_only" ? (lensDisplay||"เลนส์เสริม") : "มือถือ + เลนส์";
    var label = pkgType==="lens_only"  ? (lensDisplay||"Lens") : pkgType==="phone_lens_bundle" ? storefrontBundleLabel(modelDisplay,p.lens_group) : modelDisplay;

    // FIX: ใช้ available_count จาก 09_Web_Packages แทน isOpen&&price>0
    // available_count จาก 09_Web_Packages เป็น source of truth ต่อ package
    var sheetAvailRaw = p.available_count;
    var sheetHasAvail = hasVal(sheetAvailRaw);
    var sheetAvail = toNum(sheetAvailRaw);
    var rawAvailRaw = p.raw_available_count;
    var rawHasAvail = hasVal(rawAvailRaw);
    var rawAvail = toNum(rawAvailRaw);
    var pkgStatus = String(p.package_status||"").trim().toLowerCase();
    var avail;
    if(pkgStatus==="hidden"||pkgStatus==="hide"){
      avail = false;
    } else if(pkgStatus==="available"){
      avail = sheetHasAvail ? sheetAvail > 0 : true;
    } else if(pkgStatus==="full"){
      avail = false;
    } else if(sheetHasAvail){
      // 09_Web_Packages!available_count เป็น source of truth ต่อ package
      avail = sheetAvail > 0;
    } else if(pkgType==="lens_only"){
      // backward compatibility ถ้าใช้ backend เก่า
      avail = lensCnt > 0;
    } else if(pkgType==="phone_lens_bundle"){
      // bundle ต้องมีทั้งเครื่องและเลนส์
      avail = phoneCnt > 0 && lensCnt > 0;
    } else {
      avail = phoneCnt > 0;
    }
    // ปกติ price=0 จะปิดแพ็กเกจ แต่ verified event ที่รอ commercial price ใช้ [INQUIRY_ONLY]
    // เพื่อให้ลูกค้าเห็นงานและทัก LINE ได้โดยไม่ต้องเดาราคา และยังเคารพ stock จริง
    if(price<=0 && !inquiryOnly) avail = false;
    if(rawHasAvail && rawAvail < 0) avail = false;

    return { id:p.package_id||"", model:label, modelGroup:String(p.model_group||"").trim(), modelDisplay:modelDisplay, lensGroup:String(p.lens_group||"").trim(), spec:spec, price:price, note:note, useCase:useCase, inquiryOnly:inquiryOnly, avail:avail, count:sheetAvail, rawCount:rawAvail, type:pkgType, lensDisp:lensDisplay, sort:toNum(p.sort_order) };
  });
}

// Fallback from 08_Web_Ready single row (backward compat)
function buildPackagesFromWebRow(r,feedUnavailable){
  var pkgs=[];
  var model=String(r.phone_model_display||r.allowed_phone_model_group||"มือถือ").trim();
  var lens=String(r.allowed_lens_group||"").trim();
  var note=sanitizePublicText(r.web_note||"");
  // A failed package read cannot confirm that an old price is still bookable.
  var pPrice=feedUnavailable?0:toNum(r.phone_price), lPrice=feedUnavailable?0:toNum(r.lens_price), bPrice=feedUnavailable?0:toNum(r.bundle_price);
  var phoneAvail = r.phone_only_available!==undefined ? toBool(r.phone_only_available) : toNum(r.available_phone_count)>0;
  var lensAvail  = r.lens_only_available!==undefined  ? toBool(r.lens_only_available)  : toNum(r.available_lens_count)>0;
  var bundleAvail= r.phone_lens_available!==undefined ? toBool(r.phone_lens_available) : (phoneAvail&&lensAvail&&bPrice>0);
  var fallbackUseCase=sanitizePublicText(r.use_case||"");
  if(pPrice>0)pkgs.push({model:model, modelGroup:String(r.allowed_phone_model_group||"").trim(), modelDisplay:model, lensGroup:"", spec:"เฉพาะมือถือ",  price:pPrice, note:note, useCase:fallbackUseCase, avail:phoneAvail, type:"phone_only"});
  if(lPrice>0)pkgs.push({model:"Lens", modelGroup:"", modelDisplay:"", lensGroup:lens, spec:lens&&lens!=="NONE"?lens:"เลนส์เสริม",price:lPrice,note:note,useCase:fallbackUseCase,avail:lensAvail,type:"lens_only"});
  if(bPrice>0)pkgs.push({model:model+" + Lens", modelGroup:String(r.allowed_phone_model_group||"").trim(), modelDisplay:model, lensGroup:lens, spec:"มือถือ + เลนส์",price:bPrice,note:note,useCase:fallbackUseCase,avail:bundleAvail,type:"phone_lens_bundle"});
  if(!pkgs.length)pkgs.push({model:model, modelGroup:String(r.allowed_phone_model_group||"").trim(), modelDisplay:model, lensGroup:"", spec:"สอบถามแพ็กเกจผ่าน LINE OA",price:0,note:note,useCase:fallbackUseCase,avail:phoneAvail,inquiryOnly:true,type:"ask"});
  return pkgs;
}

// Explicit allow-list prevents future unknown statuses from surfacing owner-hidden
// events. Missing poster is NEVER a reason to loosen this gate.
function isVisibleWebAction(action){
  var value=String(action||"").trim().toLowerCase();
  return value==="show"||value==="show_full";
}

async function loadData(){
  var results=await Promise.all([
    fetchWebRows(),
    fetchPkgRows().catch(function(){return null;})
  ]);
  var webRows=results[0]||[], pkgRows=results[1]||[];

  var pkgMap={}, pkgPresence={};
  dedupePackageRows(pkgRows).forEach(function(p){
    var id=String(p.event_id||"").trim(); if(!id)return;
    pkgPresence[id]=true;
    if(!pkgMap[id])pkgMap[id]=[];
    if(isPkgVisible(p))pkgMap[id].push(p);
  });

  var rows=dedupeWebRowsByEventId(webRows).filter(function(r){ return isVisibleWebAction(r.action_for_web); });

  return rows.map(function(r){
    var eventId    = String(r.event_id||"").trim();
    var rawDate    = r.event_date_text || r.event_date || r.date || "";
    var rawPoster  = String(r.poster_image_url||"").trim() || storefrontPosterOverride(r);
    var emergencyPoster = storefrontPosterOverride(r);
    var posterThumbCandidates = getImgCandidates(rawPoster,"thumb");
    var posterFullCandidates = getImgCandidates(rawPoster,"full");
    if(emergencyPoster && emergencyPoster!==rawPoster){
      getImgCandidates(emergencyPoster,"thumb").forEach(function(url){
        if(posterThumbCandidates.indexOf(url)<0) posterThumbCandidates.push(url);
      });
      getImgCandidates(emergencyPoster,"full").forEach(function(url){
        if(posterFullCandidates.indexOf(url)<0) posterFullCandidates.push(url);
      });
    }
    function countStock(value){
      var n=Number(String(value||"").replace(/,/g,"").trim());
      return Number.isSafeInteger(n)&&n>0?n:0;
    }
    var phoneCnt=countStock(r.available_phone_count), lensCnt=countStock(r.available_lens_count);
    var canOffer=phoneCnt>0 && String(r.action_for_web||"").trim().toLowerCase()==="show"
      && ["เปิดจอง","open"].includes(String(r.booking_status_for_web||"").trim().toLowerCase());

    var hasPkgSheet = !!pkgPresence[eventId];
    var visiblePkgRows = pkgMap[eventId] || [];
    // Package visibility and event visibility are separate concerns.
    // If every package is hidden, keep the event card online with zero bookable
    // packages so the normal full/waitlist flow can still capture demand.
    var packages = hasPkgSheet
      ? buildPackagesFromSheet(visiblePkgRows, eventId, phoneCnt, lensCnt)
      : buildPackagesFromWebRow(r,results[1]===null);

    // Shared-inventory guard: all phone packages consume the same phone pool and all
    // lens packages consume the same lens pool. Clamp every package to the event-level
    // stock from 08_Web_Ready so one package row cannot make a booked phone reappear.
    packages = packages.map(function(p){
      if(!canOffer || !["phone_only","phone_lens_bundle","lens_only","ask"].includes(p.type)) p.avail=false;
      if(p.type==="phone_only"){
        p.avail = p.avail && phoneCnt>0;
        p.count = phoneCnt;
      } else if(p.type==="lens_only"){
        p.avail = p.avail && lensCnt>0;
        p.count = lensCnt;
      } else if(p.type==="phone_lens_bundle"){
        p.avail = p.avail && phoneCnt>0 && lensCnt>0;
        p.count = Math.min(phoneCnt,lensCnt);
      }
      return p;
    });

    return {
      id:           eventId,
      name:         String(r.event_name||"").trim(),
      date:         fmtDate(rawDate),
      rawDate:      rawDate,
      venue:        String(r.venue||"").trim(),
      rawPoster:    rawPoster,
      // FIX: thumbnail ใช้ w600 (เร็วกว่า w1200 4x)
      img:          posterThumbCandidates[0]||"",
      imgThumb:     posterThumbCandidates,
      imgFull:      posterFullCandidates, // canonical first; verified emergency poster is delivery fallback only
      webNote:      String(r.event_note||r.web_note||"").trim(),
      phoneCnt:     phoneCnt,
      lensCnt:      lensCnt,
      bookingStatus:String(r.booking_status_for_web||"").trim(),
      action:       String(r.action_for_web||"show").trim().toLowerCase(),
      lineTemplate: String(r.line_message_template||"").trim(),
      packages:     packages,
      inquiryOnly:  packages.some(function(p){return p.avail&&p.inquiryOnly;}) &&
                    !packages.some(function(p){return p.avail&&!p.inquiryOnly;}),
      hasPkgSheet:  hasPkgSheet
    };
  });
}

// ─── Concert logic ────────────────────────────────────────────────────────
function concertTs(c){ var key=eventDateKey(c&&c.rawDate); return key?bangkokMidnightTs(key):Number.MAX_SAFE_INTEGER; }
function isFuture(c){ return SHOW_PAST||concertTs(c)>=TODAY_TS; }
function isToday(c){ return concertTs(c)===TODAY_TS; }
function isSoon(c){ var ms=concertTs(c)-TODAY_TS; return ms>=0&&ms<=14*86400000; }
function monthKey(c){ var key=eventDateKey(c&&c.rawDate); return key?key.slice(0,7):""; }
function monthLabel(key){
  if(key==="__soon14__")return tr("soon_14_days");
  var m=String(key||"").match(/^(\d{4})-(\d{2})$/); if(!m)return tr("every_month");
  var year=parseInt(m[1],10), mo=parseInt(m[2],10)-1;
  var months=currentLang==="en"?EN_MONTHS_SHORT:TH_MONTHS_SHORT;
  return (months[mo]||m[2])+" "+year;
}
function getMonthOptions(concerts){
  var seen={}, out=[];
  (concerts||[]).filter(isFuture).forEach(function(c){
    var k=monthKey(c); if(k&&!seen[k]){seen[k]=true; out.push(k);}
  });
  out.sort(); return out;
}
function availPkgs(c){ return (c.packages||[]).filter(function(p){return p.avail;}); }
function availCnt(c){
  // Event-level stock is the canonical shared pool. Never use MAX(package counts):
  // phone_only and phone_lens_bundle draw from the same phones, so taking MAX can
  // make a booked phone appear available again.
  var ap=availPkgs(c).filter(function(p){return !p.inquiryOnly;});
  var phone=Math.max(0,toNum(c&&c.phoneCnt)), lens=Math.max(0,toNum(c&&c.lensCnt));
  if(ap.some(function(p){return p.type==="phone_only";})) return phone;
  if(ap.some(function(p){return p.type==="phone_lens_bundle";})) return Math.min(phone,lens);
  if(ap.some(function(p){return p.type==="lens_only";})) return lens;
  return 0;
}
function availTextFor(c){
  var ap=availPkgs(c), cnt=availCnt(c);
  if(c.inquiryOnly) return tr("inquiry_available");
  if(cnt<=0) return tr("full_availability");
  var hasPhone=ap.some(function(p){return p.type==="phone_only"||p.type==="phone_lens_bundle";});
  var hasLensOnly=ap.some(function(p){return p.type==="lens_only";});
  if(hasPhone) return cnt===1 ? tr("one_phone_left") : tr("phones_available",{count:cnt});
  if(hasLensOnly) return tr("lens_only_available");
  return tr("available");
}
function startingPriceFor(c){
  var min=0;
  var available=(typeof availPkgs==="function")?availPkgs(c):[];
  var list=available.length?available:(c&&c.packages||[]);
  list.forEach(function(p){
    var n=toNum(p&&p.price);
    if(n>0&&(min===0||n<min))min=n;
  });
  return min;
}
function cardPriceText(c){
  if(c.inquiryOnly)return tr("card_price_ask");
  if(availCnt(c)<=0) return tr("card_waitlist");
  var p=startingPriceFor(c);
  return p>0 ? tr("card_price_from",{price:p.toLocaleString(numberLocale())}) : tr("card_price_ask");
}
function hasBrowseFilters(){
  return currentSearch!=="" || currentMonth!=="all" || currentFilter!=="all" || (typeof soonOnly!=="undefined" && soonOnly);
}
function updateVenueQuickChips(){
  var wrap=document.getElementById("kk-venue-chips");
  if(!wrap)return 0;
  wrap.textContent="";
  wrap.hidden=true;
  return 0;
}
function updateSoonQuickFilter(concerts){
  var row=document.getElementById("kk-quick-filter-row");
  var btn=document.getElementById("soon-filter-btn");
  if(!row||!btn)return;
  var list=Array.isArray(concerts)?concerts.filter(isFuture):[];
  var soonCount=list.filter(isSoon).length;
  updateVenueQuickChips();
  row.hidden=(soonCount===0 && !soonOnly);
  btn.hidden=(soonCount===0 && !soonOnly);
  btn.classList.toggle("active",!!soonOnly);
  btn.setAttribute("aria-pressed",soonOnly?"true":"false");
  btn.textContent=tr("filter_soon");
}
function updateBrowseChrome(count){
  var countEl=document.getElementById("event-search-count");
  if(countEl)countEl.textContent=currentLang==="en" && count===1
    ? (currentSearch?"1 match":"1 event")
    : tr(currentSearch?"search_results":"browse_results",{count:count});
  var clearEl=document.getElementById("clear-browse-btn");
  if(clearEl)clearEl.hidden=!hasBrowseFilters();
}

function normalizeSearchText(value){
  return String(value||"").normalize("NFKC").toLocaleLowerCase(currentLang==="en"?"en":"th").replace(/\s+/g," ").trim();
}
function filtered(concerts){
  var vis=concerts.filter(isFuture).sort(function(a,b){return concertTs(a)-concertTs(b)||a.name.localeCompare(b.name,currentLang==="en"?"en":"th");});
  if(typeof soonOnly!=="undefined" && soonOnly) vis=vis.filter(isSoon);
  if(currentMonth==="__soon14__") vis=vis.filter(isSoon);
  else if(currentMonth!=="all") vis=vis.filter(function(c){return monthKey(c)===currentMonth;});
  if(currentSearch){
    var q=normalizeSearchText(currentSearch);
    vis=vis.filter(function(c){
      return normalizeSearchText([c.name,c.venue,c.date,c.webNote].join(" ")).includes(q);
    });
  }
  if(currentFilter==="available")return vis.filter(function(c){return availCnt(c)>0;});
  if(currentFilter==="full") return vis.filter(function(c){return !c.inquiryOnly && availCnt(c)===0;});
  return vis;
}
function emptyMsg(){
  if(currentSearch)return tr("search_empty",{query:currentSearch});
  var m = (currentMonth==="__soon14__" || (typeof soonOnly!=="undefined" && soonOnly)) ? tr("in_soon_14")
    : (currentMonth!=="all" ? tr("in_month",{month:monthLabel(currentMonth)}) : "");
  var msg = (typeof soonOnly!=="undefined" && soonOnly) && currentFilter==="all" && currentMonth==="all" ? tr("empty_soon",{month:""})
    : currentFilter==="available" ? tr("empty_available",{month:m})
    : currentFilter==="full" ? tr("empty_waitlist",{month:m})
    : tr("empty_all",{month:m});
  return String(msg||"").replace(/\s+\./g,".");
}

// ─── DOM ──────────────────────────────────────────────────────────────────
function applyConfig(){
  DEFAULT_OG_IMAGE = APP.headerImage || DEFAULT_OG_IMAGE;
  if(SITE_URL){
    var canonical=document.querySelector('link[rel="canonical"]'); if(canonical)canonical.href=SITE_URL;
  }
  if(APP.headerImage){var h=document.querySelector(".brand-header-img");if(h)h.src=APP.headerImage;}
  resetMeta();
  if(APP.xUrl){document.querySelectorAll("a.quick-link").forEach(function(a){a.href=APP.xUrl;});}
  document.querySelectorAll("a.line-btn,a.sticky-line").forEach(function(a){a.href=LINE_URL;});
}
function setUpdateDate(){
  var p=bangkokParts(new Date()); var el=document.getElementById("update-note");
  if(el)el.textContent=tr("updated_prefix")+": "+p.day+"/"+p.month+"/"+p.year+" "+p.hour+":"+p.minute+" (Bangkok)";
}
function showBrandFallback(){var a=document.getElementById("brandImageCard"),b=document.getElementById("brandFallback");if(a)a.style.display="none";if(b)b.style.display="flex";}

function renderLoadingSkeleton(count){
  var el=document.getElementById("content"); if(!el)return;
  count=count||4;
  var html='<div class="poster-grid skeleton-grid" aria-label="'+esc(tr("loading_aria"))+'">';
  for(var i=0;i<count;i++){
    html+='<div class="concert-card skeleton-card" aria-hidden="true"><div class="poster-img-wrap skeleton-poster"><span></span></div><div class="poster-info skeleton-info"><div class="sk sk-date"></div><div class="sk sk-title"></div><div class="sk sk-title short"></div><div class="sk sk-btn"></div></div></div>';
  }
  html+='</div><div class="loading-text skeleton-loading-text">'+esc(tr("loading_text"))+'</div>';
  el.innerHTML=html;
}
function buildSearchInquiryMsg(query){
  var q=String(query||"").trim();
  if(currentLang==="en") return "Hi, I searched for "+q+" on the KK Phone Rental website but could not find the event. Do you accept rentals for this event?";
  return "สวัสดีค่ะ ค้นหางาน "+q+" ในเว็บไซต์ KK Phone Rental แต่ยังไม่พบ ขอสอบถามว่าร้านรับงานนี้ไหมคะ";
}
function getSearchInquiryUrl(query){ return LINE_OA+encodeURIComponent(buildSearchInquiryMsg(query)); }
function buildEventInquiryMsg(c){
  if(currentLang==="en") return "Hi, I am viewing "+lineVal(c&&c.name)+" on KK Phone Rental. Could you help me check the booking details?";
  return "สวัสดีค่ะ กำลังดูงาน "+lineVal(c&&c.name)+" บนเว็บไซต์ KK Phone Rental ขอสอบถามรายละเอียดการจองค่ะ";
}
function getEventInquiryUrl(c){ return LINE_OA+encodeURIComponent(buildEventInquiryMsg(c)); }
function renderEmpty(msg,detail){
  var el=document.getElementById("content"); if(!el)return;
  var contextual=!!currentSearch;
  var href=contextual?getSearchInquiryUrl(currentSearch):LINE_URL;
  var label=contextual?tr("search_line",{query:currentSearch}):tr("contact_line");
  if(contextual) queueSearchMissTrack(currentSearch);
  el.innerHTML='<div class="empty-state"><h3>'+esc(msg)+'</h3><p>'+esc(detail||tr("empty_detail"))+'</p><a class="empty-line-btn" href="'+esc(href)+'" target="_blank" rel="noopener">'+esc(label)+'</a></div>';
  if(contextual){
    var inquiry=el.querySelector(".empty-line-btn");
    if(inquiry) inquiry.onclick=function(){
      track("search_inquiry_click",{query:normalizeAnalyticsQuery(currentSearch),source:"empty_state"});
    };
  }
}
function getBadgeText(c){ var cnt=availCnt(c), ap=availPkgs(c); if(c.inquiryOnly)return tr("badge_inquiry"); if(cnt<=0)return tr("badge_full"); if(isToday(c))return tr("badge_today"); if(isSoon(c))return tr("badge_soon"); return ap.some(function(p){return p.type==="phone_only"||p.type==="phone_lens_bundle";}) ? tr("badge_available",{count:cnt}) : tr("badge_lens"); }

function renderMonthSelect(concerts){
  var sel=document.getElementById("month-filter-select"); if(!sel)return;
  var opts=getMonthOptions(concerts);
  var hasSoon=(concerts||[]).some(function(c){return isFuture(c)&&isSoon(c);});
  if(currentMonth!=="all" && !(currentMonth==="__soon14__" && hasSoon) && opts.indexOf(currentMonth)<0) currentMonth="all";
  sel.innerHTML="";
  function addOpt(key,label){
    var opt=document.createElement("option");
    opt.value=key;
    opt.textContent=label;
    sel.appendChild(opt);
  }
  addOpt("all",tr("select_month"));
  if(hasSoon) addOpt("__soon14__",tr(typeof compactBrowseControls==="function"&&compactBrowseControls()?"soon_short":"soon_14_days"));
  opts.forEach(function(key){addOpt(key,monthLabel(key));});
  sel.value=currentMonth;
}

function normalizeDedupTitle(name){
  return String(name||"")
    .toLowerCase()
    .replace(/^[^:–—-]{2,45}\bpresents?\b[\s:–—-]*/i,"")
    .replace(/['"`’“”()\[\]{}<>♡♥★☆•·|,:;!?/\\–—-]+/g," ")
    .replace(/\b(?:in\s+bangkok|bangkok|thailand|202\d|256\d|257\d)\b/g," ")
    .replace(/\s+/g," ")
    .trim();
}
function storefrontEventRichness(c){
  var score=0;
  if(availCnt(c)>0) score+=1000+Math.min(availCnt(c),99);
  var img=String((c&&c.rawPoster)||(c&&c.img)||"");
  if(/drive\.google\.com|lh3\.googleusercontent\.com/i.test(img)) score+=100;
  else if(/^https:\/\//i.test(img)) score+=40;
  if(c&&Array.isArray(c.packages)) score+=Math.min(c.packages.length,20);
  return score;
}
function deduplicateStorefrontEvents(list){
  if(!Array.isArray(list)||list.length<2)return Array.isArray(list)?list:[];
  var byKey={};
  var order=[];
  for(var i=0;i<list.length;i++){
    var c=list[i];
    var dt=(typeof parseDate==="function")?parseDate(c&&c.date):null;
    var dKey=dt?(dt.getFullYear()+"-"+String(dt.getMonth()+1).padStart(2,"0")+"-"+String(dt.getDate()).padStart(2,"0")):String(c&&c.date||"").trim();
    var tKey=normalizeDedupTitle(c&&c.name);
    var key=(dKey&&tKey)?(dKey+"||"+tKey):("id||"+String(c&&c.id||i));
    if(!Object.prototype.hasOwnProperty.call(byKey,key)){
      byKey[key]=c;
      order.push(key);
    }else if(storefrontEventRichness(c)>storefrontEventRichness(byKey[key])){
      byKey[key]=c;
    }
  }
  return order.map(function(k){return byKey[k];});
}

var currentViewMode = (function(){
  try{ return localStorage.getItem("kk_public_view_mode")==="list"?"list":"grid"; }catch(_){ return "grid"; }
})();
function syncContentViewMode(){
  var content=document.getElementById("content");
  if(content){
    content.classList.toggle("is-list-view",currentViewMode==="list");
    content.setAttribute("data-view",currentViewMode);
  }
  document.querySelectorAll("#kk-view-toggle [data-view]").forEach(function(btn){
    var active=btn.getAttribute("data-view")===currentViewMode;
    btn.classList.toggle("is-active",active);
    btn.setAttribute("aria-pressed",active?"true":"false");
  });
}
function setViewMode(mode,options){
  options=options||{};
  currentViewMode=mode==="list"?"list":"grid";
  if(options.save!==false){try{localStorage.setItem("kk_public_view_mode",currentViewMode);}catch(_){}}
  syncContentViewMode();
  if(options.track!==false) track("toggle_view_mode",{view:currentViewMode,lang:currentLang});
}
function urgentDayBadge(c){
  var ts=concertTs(c);
  if(ts<=TODAY_TS) return tr("urgent_today");
  var days=Math.round((ts-TODAY_TS)/86400000);
  if(days===1) return tr("urgent_tomorrow");
  return tr("urgent_days",{days:days});
}
function renderUrgentStrip(concerts){
  var strip=document.getElementById("kk-urgent-strip");
  var trackEl=document.getElementById("kk-urgent-track");
  if(!strip||!trackEl)return;
  if(currentSearch||currentFilter==="full"){
    strip.hidden=true;
    return;
  }
  var soonEvents=(Array.isArray(concerts)?concerts:[])
    .filter(function(c){return isFuture(c)&&isSoon(c)&&availCnt(c)>0;})
    .sort(function(a,b){return concertTs(a)-concertTs(b)||String(a.name||"").localeCompare(String(b.name||""),currentLang==="en"?"en":"th");})
    .slice(0,8);
  if(!soonEvents.length){
    strip.hidden=true;
    trackEl.textContent="";
    return;
  }
  trackEl.textContent="";
  soonEvents.forEach(function(c){
    var item=document.createElement("button");
    item.type="button";
    item.className="kk-urgent-card";
    item.setAttribute("role","listitem");
    item.setAttribute("aria-label",tr("card_aria_available",{event:c.name||""}));
    item.onclick=function(){
      track("urgent_strip_open",{event_id:c.id||"",event_name:c.name||"",available:availCnt(c)});
      showModal(c);
    };

    var thumb=document.createElement("div");
    thumb.className="kk-urgent-thumb";
    var imgUrl=c.img?String(c.img).trim():"";
    if(imgUrl){
      var img=document.createElement("img");
      img.alt=String(c.name||"");
      img.width=72; img.height=96;
      img.loading="eager"; img.decoding="async";
      var candidates=c.imgThumb&&c.imgThumb.length?c.imgThumb:[imgUrl];
      setImgFallback(img,candidates,{
        timeoutMs:4000,
        onExhausted:function(){
          if(img.parentElement){
            var fb=document.createElement("span");
            fb.className="kk-urgent-thumb-fb";
            fb.textContent="KK";
            img.parentElement.replaceChild(fb,img);
          }
        }
      });
      thumb.appendChild(img);
    }else{
      var fb=document.createElement("span");
      fb.className="kk-urgent-thumb-fb";
      fb.textContent="KK";
      thumb.appendChild(fb);
    }

    var body=document.createElement("div");
    body.className="kk-urgent-body";
    var topRow=document.createElement("div");
    topRow.className="kk-urgent-meta-row";
    var pill=document.createElement("span");
    pill.className="kk-urgent-pill"+(availCnt(c)===1?" is-low":"");
    pill.textContent=urgentDayBadge(c);
    var dateSm=document.createElement("span");
    dateSm.className="kk-urgent-date";
    dateSm.textContent=String(c.date||"");
    topRow.appendChild(pill);
    topRow.appendChild(dateSm);

    var title=document.createElement("strong");
    title.className="kk-urgent-name";
    title.textContent=String(c.name||"");

    var foot=document.createElement("div");
    foot.className="kk-urgent-foot";
    var price=document.createElement("span");
    price.className="kk-urgent-price";
    price.textContent=cardPriceText(c);
    var venue=document.createElement("span");
    venue.className="kk-urgent-venue";
    venue.textContent=String(c.venue||"");
    foot.appendChild(price);
    if(venue.textContent) foot.appendChild(venue);

    body.appendChild(topRow);
    body.appendChild(title);
    body.appendChild(foot);
    item.appendChild(thumb);
    item.appendChild(body);
    trackEl.appendChild(item);
  });
  strip.hidden=false;
}
function recommendLensForVenue(venue,eventName){
  var text=(String(venue||"")+" "+String(eventName||"")).normalize("NFKC").toLowerCase();
  if(/rajamangala|ราชมัง|national\s*stadium|สนามกีฬาแห่งชาติ|impact\s*arena|อิมแพ็ค\s*อารีน่า|challenger|ชาเลนเจอร์|suphachalasai|ศุภชลาศัย|thunderdome\s*stadium|ธันเดอร์โดม\s*สเตเดียม|stadium|สเตเดียม/.test(text)){
    return {lensKey:"400mm",badge:tr("smart_lens_badge_400"),reason:tr("smart_lens_reason_400"),tone:"400"};
  }
  if(/fan\s*meet|fanmeet|แฟนมีต|fansign|showcase/.test(text)){
    return {lensKey:"200mm",badge:tr("smart_lens_badge_fanmeet"),reason:tr("smart_lens_reason_fanmeet"),tone:"fanmeet"};
  }
  if(/uob\s*live|qsncc|สิริกิติ์|sirikit|thunder\s*dome|ธันเดอร์โดม|union\s*hall|ยูเนี่ยน|siam\s*pic|สยามพิฆเนศ|paragon\s*hall|พารากอน|phenix|true\s*icon|ทรู\s*ไอคอน|bitec|ไบเทค|muang\s*thai|เมืองไทย|bcc\s*hall|centralworld|emlive|mcc\s*hall|ballroom|live\s*house|hall|ฮอลล์|theatre|theater|โรงละคร|impact|อิมแพ็ค/.test(text)){
    return {lensKey:"200mm",badge:tr("smart_lens_badge_200"),reason:tr("smart_lens_reason_200"),tone:"200"};
  }
  return {lensKey:"",badge:tr("smart_lens_badge_default"),reason:tr("smart_lens_reason_default"),tone:"default"};
}

function renderConcerts(concerts){
  concerts=(typeof deduplicateStorefrontEvents==="function")?deduplicateStorefrontEvents(concerts):concerts;
  renderMonthSelect(concerts);
  if(typeof updateSoonQuickFilter==="function") updateSoonQuickFilter(concerts);
  if(typeof renderUrgentStrip==="function") renderUrgentStrip(concerts);
  if(typeof syncContentViewMode==="function") syncContentViewMode();
  var el=document.getElementById("content"); if(!el)return;
  el.innerHTML="";
  if(!concerts||!concerts.length){updateBrowseChrome(0);renderEmpty(tr("no_event_data"));return;}
  var vis=filtered(concerts);
  // Owner 2026-10-12: missing official art is not a visibility/tombstone gate.
  // Preserve action_for_web/booking controls and render a clearly temporary
  // exact-event summary in place of the image; do not invent unrelated posters.
  updateBrowseChrome(vis.length);
  if(!vis.length){renderEmpty(emptyMsg());return;}

  var grid=document.createElement("div"); grid.className="poster-grid";
  var totalMatches=vis.length;
  var page=vis.slice(0,browseLimit);

  // LCP improvement: preload the same CDN candidate that the first card will use.
  var firstPoster=page[0]&&page[0].imgThumb&&page[0].imgThumb[0] ? page[0].imgThumb[0] : (page[0]&&page[0].img ? page[0].img : "");
  if(firstPoster&&!PRELOADED_IMAGES[firstPoster]){
    PRELOADED_IMAGES[firstPoster]=true;
    var lnk=document.createElement("link"); lnk.rel="preload"; lnk.as="image"; lnk.href=firstPoster;
    if("fetchPriority" in lnk) lnk.fetchPriority="high";
    document.head.appendChild(lnk);
  }

  page.forEach(function(c,idx){
    var cnt=availCnt(c), avail=cnt>0||c.inquiryOnly;
    var availText=availTextFor(c);
    var pkgHint="";

    var lowStock=avail&&cnt===1;
    var card=document.createElement("button"); card.type="button"; card.className="concert-card"+(avail?"":" waitlist-card")+(lowStock?" low-stock-card":"");
    card.dataset.eventId=String(c.id||"");
    card.dataset.eventName=String(c.name||"");
    card.dataset.posterSource=String(c.rawPoster||c.img||"");
    card.setAttribute("aria-label", c.inquiryOnly ? tr("inquiry_available")+" · "+c.name : avail ? tr("card_aria_available",{event:c.name}) : tr("card_aria_waitlist",{event:c.name}));
    card.onclick=function(){
      if(!avail) track("waitlist_card_open",{event_name:c.name, available:0, source:"card"});
      showModal(c);
    };

    var imgWrap=document.createElement("div"); imgWrap.className="poster-img-wrap";
    var badge=document.createElement("div"); badge.className="status-badge"+(avail?"":" full")+(isSoon(c)&&avail?" soon":""); badge.textContent=getBadgeText(c); imgWrap.appendChild(badge);
    // A loaded shop-brand illustration is still temporary, not an official event poster.
    // Do not add this label to actual event artwork or change booking/visibility eligibility.
    var temporaryBrandArtwork=isKKTemporaryBrandArtwork(c.rawPoster||c.img);
    if(temporaryBrandArtwork){
      card.dataset.posterStatus="temporary";
      var tempIndicator=document.createElement("span");
      tempIndicator.className="poster-temporary-brand-label";
      tempIndicator.textContent=currentLang==="en"?"TEMPORARY IMAGE":"ภาพประกอบชั่วคราว";
      imgWrap.appendChild(tempIndicator);
    }
    // This artwork-like panel is visibly temporary, not an official event poster.
    // Build it entirely from already-visible verified event name/date/venue.
    function eventSummaryFallback(){
      card.dataset.posterFallback="event-summary";
      card.dataset.posterStatus="temporary";
      var ph=document.createElement("div");
      ph.className="poster-placeholder poster-placeholder-event";
      ph.setAttribute("role","img");
      ph.setAttribute("aria-label",tr("no_image")+" · "+String(c.name||""));
      var kicker=document.createElement("span");
      kicker.className="poster-placeholder-kicker";
      kicker.textContent=currentLang==="en"?"TEMPORARY EVENT ART":"ภาพประกอบชั่วคราว";
      var title=document.createElement("strong");
      title.className="poster-placeholder-title";
      title.textContent=String(c.name||tr("no_image"));
      var meta=document.createElement("span");
      meta.className="poster-placeholder-meta";
      meta.textContent=[String(c.date||"").trim(),String(c.venue||"").trim()].filter(Boolean).join(" · ");
      // An actual, owned image backs the exact-event summary until an official poster exists.
      // Never reuse another event's poster. If even this local image fails, text stays visible.
      var art=document.createElement("img");
      art.className="poster-placeholder-brand-art";
      art.src="/assets/kk-brand-hero-final-20260920.png";
      art.alt="";
      art.setAttribute("aria-hidden","true");
      art.decoding="async";
      art.onerror=function(){if(art.parentElement) art.parentElement.removeChild(art);};
      ph.appendChild(art);
      ph.appendChild(kicker);
      ph.appendChild(title);
      if(meta.textContent) ph.appendChild(meta);
      return ph;
    }

    var imgUrl=c.img?String(c.img).trim():"";
    if(imgUrl){
      var img=document.createElement("img"); img.alt=eventArtworkAlt(c.name,temporaryBrandArtwork,currentLang);
      img.width=400; img.height=500;
      // Keep the first viewport worth of posters eager. Remaining cards stay lazy.
      // Timeout failover handles Safari/iOS requests that remain pending without onerror.
      img.loading=idx<6?"eager":"lazy"; img.decoding="async";
      if("fetchPriority" in img) img.fetchPriority=idx<2?"high":"auto";
      imgWrap.appendChild(img);
      var imgCandidates=c.imgThumb&&c.imgThumb.length?c.imgThumb:[imgUrl];
      var syncPosterTreatment=function(){
        var src=String(img.currentSrc||img.src||"").trim();
        if(!src||!img.naturalWidth||!img.naturalHeight)return;
        imgWrap.style.setProperty("--poster-bg","url("+JSON.stringify(src)+")");
        imgWrap.classList.add("poster-has-image");
      };
      var posterFailure=function(){
        imgWrap.classList.remove("poster-has-image");
        imgWrap.style.removeProperty("--poster-bg");
        card.dataset.posterFailed="1";
        card.dataset.posterFallback="event-summary";
        // Poster delivery must never make a valid bookable event disappear.
        // Render a deterministic exact-event fallback from already-visible business data;
        // never substitute an unrelated series/artist image just to make the poster gate green.
        if(img&&img.parentElement){
          img.parentElement.replaceChild(eventSummaryFallback(),img);
        }
        // Do not reset global search result count to the current page size
        // when a single image exhausts its delivery candidates.
      };
      if(idx<6){
        setImgFallback(img,imgCandidates,{timeoutMs:4000,onExhausted:posterFailure,onLoaded:syncPosterTreatment});
      }else{
        // Do not start a timeout while a native-lazy image is still off-screen.
        // Start the fallback chain when the card is near the viewport.
        setImgFallbackWhenVisible(img,imgCandidates,{timeoutMs:6000,rootMargin:"600px 0px",onExhausted:posterFailure,onLoaded:syncPosterTreatment});
      }
    } else {
      card.dataset.posterMissing="1";
      // A blank poster is no longer grounds to suppress an otherwise showable event.
      imgWrap.appendChild(eventSummaryFallback());
    }

    var info=document.createElement("div"); info.className="poster-info";
    var dateEl=document.createElement("div"); dateEl.className="pi-date"; dateEl.textContent=c.date||"";
    var nameEl=document.createElement("div"); nameEl.className="pi-name"; nameEl.textContent=c.name||"";
    var metaEl=document.createElement("div"); metaEl.className="pi-meta";
    var venueEl=document.createElement("div"); venueEl.className="pi-venue"; venueEl.textContent=tr("card_venue",{venue:c.venue||tr("unspecified")});
    var priceEl=document.createElement("div"); priceEl.className="pi-price"; priceEl.textContent=cardPriceText(c);
    metaEl.appendChild(venueEl); metaEl.appendChild(priceEl);
    var availEl=avail?(function(){ var d=document.createElement("div"); d.className="pi-avail"+(lowStock?" low":""); d.textContent=availText+pkgHint; return d; })():null;
    var tap=document.createElement("div"); tap.className="pi-tap"+(avail?"":" full"); tap.textContent=c.inquiryOnly?tr("badge_inquiry"):avail?tr("tap_available"):tr("tap_waitlist");
    info.appendChild(dateEl); info.appendChild(nameEl); info.appendChild(metaEl); if(availEl) info.appendChild(availEl); info.appendChild(tap);
    card.appendChild(imgWrap); card.appendChild(info); grid.appendChild(card);
  });
  el.appendChild(grid);
  if(page.length<totalMatches){
    var moreWrap=document.createElement("div"); moreWrap.className="browse-more";
    var more=document.createElement("button"); more.type="button"; more.className="browse-more-btn"; more.id="browse-more-btn";
    more.textContent=tr("load_more",{count:totalMatches-page.length});
    more.onclick=function(){ browseLimit+=BROWSE_PAGE_SIZE; renderConcerts(concerts); };
    moreWrap.appendChild(more); el.appendChild(moreWrap);
  }
}

// ─── Modal ────────────────────────────────────────────────────────────────
function packageSpecForLanguage(p){
  if(!p)return "";
  if(p.type==="phone_only")return tr("pkg_phone_only");
  if(p.type==="lens_only")return p.lensDisp||tr("pkg_lens_only");
  if(p.type==="phone_lens_bundle")return tr("pkg_bundle");
  if(p.type==="ask")return tr("pkg_ask");
  return p.spec||"";
}
function modalCustomerValue(id){
  try{
    if(typeof document==="undefined")return "";
    var el=document.getElementById(id);
    return el&&typeof el.value==="string"?el.value.replace(/[\r\n]+/g," ").trim():"";
  }catch(_){return "";}
}
function buildBookingMsg(c,p){
  // Keep LINE OA message short and package-specific.
  // The pick-up field intentionally says "equipment" so lens-only rentals are covered.
  var nick=typeof modalCustomerValue==="function"?modalCustomerValue("kk-modal-nickname"):"";
  var phone=typeof modalCustomerValue==="function"?modalCustomerValue("kk-modal-phone"):"";
  var header=tr("line_booking_header");
  if(header==="line_booking_header") header="สนใจเช่ามือถือ";
  var modelLabel=tr("line_model");
  if(modelLabel==="line_model") modelLabel="รุ่น";
  return [
    header,
    "🎫 "+tr("line_event")+": "+lineVal(c&&c.name),
    "📅 "+tr("line_date")+": "+lineVal(c&&c.date),
    "📍 "+tr("line_venue")+": "+lineVal(c&&c.venue),
    "📱 "+modelLabel+": "+lineVal(p&&p.model),
    "💰 "+tr("line_price")+": "+((p&&p.inquiryOnly)?tr("ask_price"):fmtPriceLine(p&&p.price)),
    "⏰ "+tr("line_pickup")+": ",
    "",
    "👤 "+tr("line_nickname")+": "+nick,
    "📞 "+tr("line_phone")+": "+phone
  ].join("\n");
}
function getBookingUrl(c,p){
  if(p&&(p.inquiryOnly||p.type==="ask"))return getEventInquiryUrl(c);
  return LINE_OA+encodeURIComponent(buildBookingMsg(c,p));
}
function buildWaitlistMsg(c,p){
  var nick=typeof modalCustomerValue==="function"?modalCustomerValue("kk-modal-nickname"):"";
  var phone=typeof modalCustomerValue==="function"?modalCustomerValue("kk-modal-phone"):"";
  return [
    tr("waitlist_title"),
    tr("line_event")+" : "+lineVal(c&&c.name),
    tr("line_date")+" : "+lineVal(c&&c.date),
    tr("line_venue")+" : "+lineVal(c&&c.venue),
    tr("line_package")+" : "+lineVal(p&&p.model),
    "",
    tr("line_nickname")+" : "+nick,
    tr("line_phone")+" : "+phone,
    tr("waitlist_note")
  ].join("\n");
}
function getWaitlistUrl(c,p){ return LINE_OA+encodeURIComponent(buildWaitlistMsg(c,p)); }
function cleanModalBaseModelTitle(p){
  var raw=String((p&&(p.modelDisplay||p.model))||"").trim();
  raw=raw.replace(/\s*\+\s*lens.*$/i,"").replace(/\s*\(\s*(?:200|400)\s*mm\s*\)\s*$/i,"").trim();
  return raw||String((p&&p.model)||"").trim();
}
function modalPackageGroupKey(p){
  var g=String((p&&p.modelGroup)||"").normalize("NFKC").replace(/\s+/g," ").trim().toLowerCase();
  if(g&&g!=="none")return g;
  return cleanModalBaseModelTitle(p).normalize("NFKC").replace(/\s+/g," ").trim().toLowerCase();
}
function modalLensOptionMeta(p){
  var group=String((p&&p.lensGroup)||"").normalize("NFKC").replace(/\s+/g," ").trim().toLowerCase();
  var text=String(((p&&p.lensDisp)||"")+" "+((p&&p.model)||"")).toLowerCase();
  if(group==="zeiss_2_35x"||/\b200\s*mm\b/i.test(text))return {key:"200mm",label:"200mm",rank:1};
  if(group==="zeiss_400mm"||/\b400\s*mm\b/i.test(text))return {key:"400mm",label:"400mm",rank:2};
  var clean=String((p&&p.lensDisp)||"").replace(/^lens\s+/i,"").trim();
  return {key:group||clean.toLowerCase()||"lens",label:clean||"Lens",rank:3};
}
function groupModalPackages(avail){
  var entries=[];
  var phoneMap={};
  (avail||[]).forEach(function(pkg,idx){
    if(!pkg)return;
    if(pkg.type==="phone_only"||pkg.type==="phone_lens_bundle"){
      var key=modalPackageGroupKey(pkg);
      var group=phoneMap[key];
      if(!group){
        group={kind:"phone",key:key,title:cleanModalBaseModelTitle(pkg),base:null,addons:[]};
        phoneMap[key]=group;
        entries.push(group);
      }
      if(pkg.type==="phone_only"&&!group.base){
        group.base={pkg:pkg,availIdx:idx};
        var baseTitle=cleanModalBaseModelTitle(pkg);
        if(baseTitle)group.title=baseTitle;
      }else if(pkg.type==="phone_lens_bundle"){
        var meta=modalLensOptionMeta(pkg);
        var duplicate=group.addons.some(function(a){return a.key===meta.key;});
        if(!duplicate){
          group.addons.push({pkg:pkg,availIdx:idx,key:meta.key,label:meta.label,rank:meta.rank,delta:null});
        }else{
          entries.push({kind:"standalone",pkg:pkg,availIdx:idx});
        }
      }else{
        entries.push({kind:"standalone",pkg:pkg,availIdx:idx});
      }
      return;
    }
    entries.push({kind:"standalone",pkg:pkg,availIdx:idx});
  });
  entries.forEach(function(entry){
    if(entry.kind!=="phone"||!entry.addons.length)return;
    entry.addons.sort(function(a,b){return a.rank-b.rank || a.availIdx-b.availIdx;});
    var basePrice=entry.base&&!entry.base.pkg.inquiryOnly?toNum(entry.base.pkg.price):0;
    entry.addons.forEach(function(addon){
      var addonPrice=!addon.pkg.inquiryOnly?toNum(addon.pkg.price):0;
      addon.delta=(basePrice>0&&addonPrice>basePrice)?(addonPrice-basePrice):null;
    });
  });
  return entries;
}
function showModal(c,options){
  if(!c)return;
  options=options||{};
  activeModalEvent=c;
  document.querySelectorAll("a.sticky-line").forEach(function(a){
    var waitlisted=availCnt(c)<=0&&!c.inquiryOnly;
    a.href=waitlisted?getWaitlistUrl(c,null):getEventInquiryUrl(c);
    a.onclick=function(){
      track(waitlisted?"waitlist_click":"event_inquiry_click",{
        event_id:c.id||"",
        event_name:c.name||"",
        available:availCnt(c),
        source:"sticky_line"
      });
    };
  });
  // NEW: GA4 track modal open
  if(!options.skipTrack)track("view_event_packages",{event_name:c.name, available:availCnt(c)});
  updateMetaForEvent(c);
  setEventUrl(c.id);

  document.getElementById("modal-title").textContent=c.name||tr("event_details");
  var availBadgeEl=document.getElementById("kk-modal-avail-badge");
  if(availBadgeEl){
    var modalCnt=availCnt(c);
    availBadgeEl.textContent=availTextFor(c);
    availBadgeEl.className="modal-avail-pill "+(c.inquiryOnly?"is-inquiry":modalCnt>0?"is-open":"is-full");
    availBadgeEl.hidden=false;
  }
  document.getElementById("modal-date").textContent=(currentLang==="en"?"Date: ":"วันที่: ")+(c.date||"-");
  var venueEl=document.getElementById("modal-venue");
  venueEl.textContent=(currentLang==="en"?"Venue: ":"สถานที่: ")+(c.venue||"-");
  var lensRec=(typeof recommendLensForVenue==="function")?recommendLensForVenue(c.venue,c.name):null;
  var recBox=document.getElementById("kk-smart-lens-rec");
  if(recBox)recBox.hidden=!lensRec||!!c.inquiryOnly||!availPkgs(c).length;
  if(recBox&&!recBox.hidden){
    var recBadge=document.getElementById("kk-smart-lens-badge");
    var recReason=document.getElementById("kk-smart-lens-reason");
    if(recBadge)recBadge.textContent=lensRec.badge;
    if(recReason)recReason.textContent=lensRec.reason;
    recBox.setAttribute("data-rec-tone",lensRec.tone||"default");
  }
  // UX fix: ไม่แสดงรูปโปสเตอร์ซ้ำใน modal
  // รูปยังแสดงเฉพาะบนการ์ด เพื่อให้ modal กระชับและพอดีกับจอมากขึ้น

  var list=document.getElementById("phone-list"); list.innerHTML=""; list.scrollTop=0;
  var avail=availPkgs(c);
  var contactOnly=c.inquiryOnly && avail.length && avail.every(function(p){return p.type==="ask";});
  var customer=document.getElementById("kk-modal-quick-customer");
  var guide=document.getElementById("kk-lens-guide");
  if(customer)customer.hidden=!!c.inquiryOnly;
  if(guide)guide.hidden=!!contactOnly;
  if(contactOnly){
    var inquiry=document.createElement("div");
    inquiry.className="inquiry-box";
    inquiry.textContent=tr("inquiry_details");
    var contact=document.createElement("a");
    contact.className="inquiry-line-btn";
    contact.textContent=tr("inquiry_line");
    contact.href=getEventInquiryUrl(c);
    contact.target="_blank";
    contact.rel="noopener";
    contact.onclick=function(e){
      e.stopPropagation();
      track("event_inquiry_click",{event_id:c.id||"",source:"modal"});
    };
    inquiry.appendChild(contact);
    list.appendChild(inquiry);
    openModal(); return;
  }

  if(!avail.length){
    var fullBox=document.createElement("div");
    fullBox.className="full-booked-box waitlist-box";
    fullBox.textContent=tr("full_title");
    var waitBtn=document.createElement("a");
    waitBtn.className="waitlist-line-btn";
    waitBtn.href=getWaitlistUrl(c,null);
    waitBtn.target="_blank";
    waitBtn.rel="noopener";
    waitBtn.textContent=tr("waitlist_line");
    waitBtn.setAttribute("aria-label",tr("waitlist_aria",{event:c.name||""}));
    waitBtn.onclick=function(e){
      e.stopPropagation();
      track("waitlist_click",{event_id:c.id||"", event_name:c.name, available:0, source:"modal"});
    };
    fullBox.appendChild(waitBtn);
    list.appendChild(fullBox);
    openModal(); return;
  }

  var modalEntries=groupModalPackages(avail);
  modalEntries.forEach(function(entry){
    var isPhoneGroup=entry.kind==="phone";
    var initialChoice=isPhoneGroup?(entry.base||entry.addons[0]):{pkg:entry.pkg,availIdx:entry.availIdx};
    if(!initialChoice||!initialChoice.pkg)return;

    var row=document.createElement("div"); row.className="phone-row";
    var top=document.createElement("div"); top.className="kk-pkg-top";
    var icon=document.createElement("div"); icon.className="ph-icon";
    icon.innerHTML='<svg viewBox="0 0 28 28" fill="none"><rect x="6" y="3" width="16" height="22" rx="3" stroke="currentColor" stroke-width="1.8"/><rect x="10" y="6" width="8" height="1.5" rx="0.75" fill="currentColor"/><circle cx="14" cy="22" r="1.2" fill="currentColor"/></svg>';
    var info=document.createElement("div"); info.className="ph-info";
    var mEl=document.createElement("div"); mEl.className="ph-model";
    mEl.textContent=isPhoneGroup?entry.title:(initialChoice.pkg.model||"");
    info.appendChild(mEl);

    var right=document.createElement("div"); right.className="ph-right";
    var priceEl=document.createElement("div"); priceEl.className="ph-price";
    var bookBtn=document.createElement("a"); bookBtn.className="badge book-pill";
    bookBtn.target="_blank"; bookBtn.rel="noopener";

    var selectedChoice=initialChoice;
    function renderPrice(p,animate){
      priceEl.textContent="";
      if(toNum(p.price)>0){
        priceEl.textContent=toNum(p.price).toLocaleString(numberLocale());
        var sm=document.createElement("span"); sm.textContent=tr("per_day"); priceEl.appendChild(sm);
      } else {
        priceEl.textContent=tr("ask_price");
      }
      if(animate){
        priceEl.classList.remove("is-updated");
        void priceEl.offsetWidth;
        priceEl.classList.add("is-updated");
      }
    }
    function applyChoice(choice,animate){
      selectedChoice=choice;
      var p=choice.pkg;
      renderPrice(p,animate);
      bookBtn.textContent=p.inquiryOnly?tr("ask_this"):tr("book_this");
      bookBtn.href=getBookingUrl(c,p);
      bookBtn.setAttribute("data-pkg-idx",String(choice.availIdx));
      bookBtn.setAttribute("aria-label",p.inquiryOnly?tr("ask_this")+" · "+c.name:tr("book_aria",{package:p.model||"",event:c.name||""}));
      row.classList.toggle("has-lens-selected",p.type==="phone_lens_bundle");
    }
    applyChoice(initialChoice,false);

    // NEW: GA4 track booking click
    bookBtn.onclick=function(e){
      e.stopPropagation();
      var p=selectedChoice.pkg;
      if(p.inquiryOnly){
        track("event_inquiry_click",{event_id:c.id||"",source:"modal"});
        return;
      }
      track("booking_click",{event_id:c.id||"", event_name:c.name, package_type:p.type||"", package:p.model, price:p.price, source:"modal"});
    };
    right.appendChild(priceEl); right.appendChild(bookBtn);
    top.appendChild(icon); top.appendChild(info); top.appendChild(right);
    row.appendChild(top);

    if(isPhoneGroup&&entry.addons.length){
      row.classList.add("has-lens-options");
      var addonBar=document.createElement("div");
      addonBar.className="kk-lens-addons";
      var addonLabel=document.createElement("div");
      addonLabel.className="kk-lens-label";
      addonLabel.textContent=entry.base?tr("add_lens_label"):tr("lens_included_label");
      addonBar.appendChild(addonLabel);

      var trackEl=document.createElement("div");
      trackEl.className="kk-lens-track";
      trackEl.setAttribute("role","group");
      trackEl.setAttribute("aria-label",addonLabel.textContent);

      var chipButtons=[];
      function syncChips(){
        chipButtons.forEach(function(item){
          var active=selectedChoice.availIdx===item.choice.availIdx;
          item.btn.classList.toggle("is-active",active);
          item.btn.setAttribute("aria-pressed",active?"true":"false");
        });
      }
      function addLensOption(choice,key,labelText,deltaVal,isBaseOpt){
        var btn=document.createElement("button");
        btn.type="button";
        btn.className="kk-lens-chip"+(isBaseOpt?" is-base":"");
        btn.setAttribute("data-lens-key",key);

        var nameSpan=document.createElement("span");
        nameSpan.className="kk-lens-chip-name";
        nameSpan.textContent=labelText;
        btn.appendChild(nameSpan);

        if(deltaVal!==null&&deltaVal>0){
          var deltaSpan=document.createElement("span");
          deltaSpan.className="kk-lens-chip-delta";
          deltaSpan.textContent="+"+deltaVal.toLocaleString(numberLocale())+"฿";
          btn.appendChild(deltaSpan);
        }
        if(lensRec&&lensRec.lensKey&&key===lensRec.lensKey&&lensRec.tone!=="fanmeet"){
          btn.classList.add("is-recommended");
          var recTag=document.createElement("span");
          recTag.className="kk-lens-chip-rec";
          recTag.textContent=tr("lens_rec_pill");
          btn.appendChild(recTag);
        }

        btn.onclick=function(e){
          e.preventDefault();
          e.stopPropagation();
          var currentlySelected=selectedChoice.availIdx===choice.availIdx;
          var nextChoice=(currentlySelected&&!isBaseOpt&&entry.base)?entry.base:choice;
          if(nextChoice.availIdx===selectedChoice.availIdx)return;
          applyChoice(nextChoice,true);
          syncChips();
          track("lens_addon_toggle",{
            event_id:c.id||"",
            model:entry.title,
            lens:nextChoice.pkg.type==="phone_lens_bundle"?key:"none",
            price:nextChoice.pkg.price
          });
        };
        chipButtons.push({btn:btn,choice:choice});
        trackEl.appendChild(btn);
      }

      if(entry.base){
        addLensOption(entry.base,"none",tr("lens_none_option"),null,true);
      }
      entry.addons.forEach(function(addon){
        addLensOption(addon,addon.key,addon.label,addon.delta,false);
      });
      syncChips();
      addonBar.appendChild(trackEl);
      row.appendChild(addonBar);
    }

    list.appendChild(row);
  });
  openModal();
}
function refreshModalBookingLinks(){
  if(!activeModalEvent)return;
  var c=activeModalEvent;
  var avail=availPkgs(c);
  document.querySelectorAll("#phone-list a.book-pill").forEach(function(a){
    var idx=Number(a.getAttribute("data-pkg-idx"));
    if(Number.isInteger(idx)&&avail[idx])a.href=getBookingUrl(c,avail[idx]);
  });
  document.querySelectorAll("#phone-list a.waitlist-line-btn").forEach(function(a){
    a.href=getWaitlistUrl(c,null);
  });
}

var PACKAGE_CLOSE_SELECTOR = "#modal-close,#modal-x-btn,[data-modal-close=\"package\"]";
var FAQ_CLOSE_SELECTOR = "#faq-close-btn,#faq-x-btn,[data-modal-close=\"faq\"]";
var packageFocusReturn=null;
var faqFocusReturn=null;
function focusableIn(el){
  if(!el)return [];
  return Array.prototype.slice.call(el.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'))
    .filter(function(x){return !x.hidden && x.offsetParent!==null;});
}
function focusDialog(el,preferred){
  var target=preferred&&el?el.querySelector(preferred):null;
  var list=focusableIn(el);
  (target||list[0]||el).focus&& (target||list[0]||el).focus();
}
function restoreFocus(target){
  if(target&&document.contains(target)&&typeof target.focus==="function"){
    try{target.focus({preventScroll:true});}catch(e){/* Safari fallback: skip focus rather than move viewport */}
  }
}
var modalScrollY=0;
var modalScrollX=0;
function exactScrollRestore(){
  // The page is never moved to a fixed-body coordinate system, so close has no
  // intermediate top-of-page frame to correct. This is only a drift guard.
  var x=modalScrollX,y=modalScrollY;
  if(Math.abs((window.scrollY||window.pageYOffset||0)-y)>1)window.scrollTo(x,y);
}
function lockBody(){
  if(document.body.dataset.modalLocked==="1")return;
  modalScrollX=window.scrollX||window.pageXOffset||0;
  modalScrollY=window.scrollY||window.pageYOffset||0;
  document.body.dataset.modalLocked="1";
  // Modern iOS Safari supports overflow locking. Keep the document in its
  // existing coordinate space instead of position:fixed + negative top,
  // which exposed scrollY=0 for a paint frame during modal close.
  document.documentElement.style.overflow="hidden";
  document.body.style.overflow="hidden";
  document.body.style.touchAction="none";
}
function unlockBodyIfNoModal(){
  var ov=document.getElementById("overlay"), fo=document.getElementById("faqOverlay");
  if((ov&&ov.classList.contains("active"))||(fo&&fo.classList.contains("active")))return;
  if(document.body.dataset.modalLocked!=="1"){
    document.documentElement.style.overflow="";
    document.body.style.overflow="";
    document.body.style.touchAction="";
    return;
  }
  delete document.body.dataset.modalLocked;
  document.documentElement.style.overflow="";
  document.body.style.overflow="";
  document.body.style.touchAction="";
  exactScrollRestore();
}
function homeUrl(){return window.location.origin + "/";}
function setEventUrl(eventId){
  try{
    if(!eventId)return;
    var u=new URL(window.location.href);
    u.searchParams.delete("e");
    u.searchParams.set("event",String(eventId));
    if(currentLang==="en")u.searchParams.set("lang","en");else u.searchParams.delete("lang");
    window.history.replaceState(null,"",u.toString());
  }catch(e){}
}
function clearEventParam(){
  try{
    var u=new URL(window.location.href);
    u.searchParams.delete("event");
    u.searchParams.delete("e");
    if(currentLang==="en")u.searchParams.set("lang","en");else u.searchParams.delete("lang");
    window.history.replaceState(null,"",u.toString());
  }catch(e){}
}
function openModal(){
  var el=document.getElementById("overlay");
  if(!el)return;
  if(!el.classList.contains("active"))packageFocusReturn=document.activeElement;
  el.classList.add("active");
  lockBody();
  setTimeout(function(){
    if(el.classList.contains("active")&&!el.contains(document.activeElement))focusDialog(el,"#modal-x-btn");
  },0);
}
function closeModal(e){
  var el=document.getElementById("overlay");if(e&&el&&e.target!==el&&!(e.target&&typeof e.target.closest==="function"&&e.target.closest(PACKAGE_CLOSE_SELECTOR)))return;
  if(el)el.classList.remove("active");activeModalEvent=null;clearEventParam();resetMeta();unlockBodyIfNoModal();
  document.querySelectorAll("a.sticky-line").forEach(function(a){a.href=LINE_URL;a.onclick=null;});
  restoreFocus(packageFocusReturn);packageFocusReturn=null;
}
function showError(m){
  var el=document.getElementById("content"); if(!el)return;
  el.innerHTML='<div class="empty-state error-state" role="alert" aria-live="assertive"><h3>'+esc(tr("error_title"))+'</h3><p>'+esc(m||tr("error_detail"))+'</p><div class="error-actions"><button class="empty-retry-btn" id="storefront-retry-btn" type="button">'+esc(tr("error_retry"))+'</button><a class="empty-line-btn" href="'+esc(LINE_URL)+'" target="_blank" rel="noopener">'+esc(tr("error_line"))+'</a></div></div>';
}
var SWR_KEY="kk_storefront_swr_v1:"+(SHOW_PAST?"past":"live");
function applyCurrentStorefront(data){
  concertsData=(typeof deduplicateStorefrontEvents==="function")?deduplicateStorefrontEvents(data):data;
  lastDataLoadAt=Date.now();
  if(!DEBUG_MODE&&Array.isArray(data)){
    // An empty current feed also supersedes any older visible events.
    localSwrSet(SWR_KEY,data);
    cacheSet(SWR_KEY,data);
  }
  renderConcerts(concertsData);
  if(!activeModalEvent)return;
  var id=String(activeModalEvent.id||"").trim();
  var current=concertsData.find(function(c){return c.id===id;});
  var card=Array.from(document.querySelectorAll(".concert-card")).find(function(el){return el.dataset.eventId===id;});
  packageFocusReturn=card||document.getElementById("event-search");
  if(!current){
    closeModal();
    document.getElementById("phone-list").replaceChildren();
    return;
  }
  showModal(current,{skipTrack:true});
}
async function refreshStorefrontData(reason){
  if(storefrontRefreshPromise) return storefrontRefreshPromise;
  TODAY_TS=bangkokMidnightTs(bangkokDayKey(new Date()));
  storefrontRefreshPromise=loadData().then(function(data){
    if(typeof setUpdateDate==="function") setUpdateDate();
    applyCurrentStorefront(data);
    if(reason==="retry"){
      var note=document.getElementById("update-note");
      if(note && note.textContent.indexOf(tr("refreshed"))!==0) note.textContent=tr("refreshed")+" · "+note.textContent;
    }
    return data;
  }).finally(function(){storefrontRefreshPromise=null;});
  return storefrontRefreshPromise;
}

function openFaq(){
  var el=document.getElementById("faqOverlay");
  if(el){faqFocusReturn=document.activeElement;el.classList.add("active");lockBody();setTimeout(function(){focusDialog(el,"#faq-x-btn");},0);}
}
function closeFaq(e){
  var el=document.getElementById("faqOverlay");if(e&&el&&e.target!==el&&!(e.target&&typeof e.target.closest==="function"&&e.target.closest(FAQ_CLOSE_SELECTOR)))return;
  if(el)el.classList.remove("active");unlockBodyIfNoModal();restoreFocus(faqFocusReturn);faqFocusReturn=null;
}
function toggleFaq(btn){var item=btn&&btn.parentElement;if(item){item.classList.toggle("active");btn.setAttribute("aria-expanded",item.classList.contains("active")?"true":"false");}}

function syncBrowseUrl(){
  try{
    var u=new URL(window.location.href);
    if(currentFilter==="all")u.searchParams.delete("filter");else u.searchParams.set("filter",currentFilter);
    if(soonOnly)u.searchParams.set("soon","1");else u.searchParams.delete("soon");
    if(currentMonth==="all")u.searchParams.delete("month");else u.searchParams.set("month",currentMonth);
    if(currentSearch)u.searchParams.set("q",currentSearch);else u.searchParams.delete("q");
    window.history.replaceState(null,"",u.toString());
  }catch(e){}
}
function setSoonOnly(next,options){
  options=options||{};
  soonOnly=!!next;
  if(!options.preserveLimit) browseLimit=BROWSE_PAGE_SIZE;
  updateSoonQuickFilter(concertsData);
  if(options.updateUrl)syncBrowseUrl();
  if(concertsData&&concertsData.length) renderConcerts(concertsData);
  else updateBrowseChrome(0);
}
function setFilter(f,options){
  options=options||{};
  currentFilter=["all","available","full"].indexOf(f)>=0?f:"all";
  if(!options.preserveLimit) browseLimit=BROWSE_PAGE_SIZE;
  document.querySelectorAll("[data-filter]").forEach(function(b){var a=b.getAttribute("data-filter")===currentFilter;b.classList.toggle("active",a);b.setAttribute("aria-pressed",a?"true":"false");});
  if(options.updateUrl)syncBrowseUrl();
  if(concertsData&&concertsData.length) renderConcerts(concertsData);
}
function setMonth(month,options){
  options=options||{};
  currentMonth=(month==="__soon14__" || /^\d{4}-\d{2}$/.test(month))?month:"all";
  if(!options.preserveLimit) browseLimit=BROWSE_PAGE_SIZE;
  var sel=document.getElementById("month-filter-select");
  if(sel) sel.value=currentMonth;
  if(options.updateUrl)syncBrowseUrl();
  if(concertsData&&concertsData.length) renderConcerts(concertsData);
}
function setSearch(value,options){
  options=options||{};
  currentSearch=String(value||"").trim();
  if(!options.preserveLimit) browseLimit=BROWSE_PAGE_SIZE;
  if(options.updateUrl)syncBrowseUrl();
  if(concertsData&&concertsData.length)renderConcerts(concertsData);
}
function clearBrowseFilters(){
  currentFilter="all";
  soonOnly=false;
  currentMonth="all";
  currentSearch="";
  browseLimit=BROWSE_PAGE_SIZE;
  document.querySelectorAll("[data-filter]").forEach(function(b){
    var active=b.getAttribute("data-filter")==="all";
    b.classList.toggle("active",active);
    b.setAttribute("aria-pressed",active?"true":"false");
  });
  updateSoonQuickFilter(concertsData);
  var sel=document.getElementById("month-filter-select"); if(sel)sel.value="all";
  var search=document.getElementById("event-search"); if(search)search.value="";
  syncBrowseUrl();
  if(concertsData&&concertsData.length)renderConcerts(concertsData); else updateBrowseChrome(0);
}

window.addEventListener("error",function(e){track("client_error",{surface:"storefront",message:String(e&&e.message||"unknown").slice(0,120)});});
window.addEventListener("unhandledrejection",function(e){track("client_error",{surface:"storefront",message:String(e&&e.reason&&e.reason.message||e&&e.reason||"promise").slice(0,120)});});

var frontDoorLoginFlag = Boolean(APP && (APP.frontDoorLineLoginEnabled === true || APP.customerLoginEnabled === true));
var frontDoorAuthState = frontDoorLoginFlag ? "guest" : "fallback";
var REQUESTED_AUTO_LOGIN = String(URL_PARAMS.get("login") || "").trim().toLowerCase() === "1";
function renderFrontDoorLineLogin(){
  var isEn = currentLang === "en";
  var heroBtn = document.getElementById("hero-line-login-btn");
  var headerBtn = document.getElementById("header-portal-btn");
  if(frontDoorAuthState === "authenticated"){
    if(heroBtn){
      heroBtn.href = "/portal/";
      heroBtn.textContent = isEn ? "✓ My Bookings" : "✓ คิวของฉัน";
      heroBtn.classList.add("is-signed-in");
      heroBtn.classList.remove("is-line-login");
    }
    if(headerBtn){
      headerBtn.href = "/portal/";
      headerBtn.textContent = isEn ? "✓ My Bookings" : "✓ คิวของฉัน";
      headerBtn.classList.add("is-signed-in");
      headerBtn.classList.remove("is-line-login");
    }
    return;
  }
  if(frontDoorAuthState === "guest"){
    if(heroBtn){
      heroBtn.href = "/api/kk-customer-auth?action=start";
      heroBtn.textContent = isEn ? "LINE Login" : "เข้าสู่ระบบ LINE";
      heroBtn.classList.add("is-line-login");
      heroBtn.classList.remove("is-signed-in");
    }
    if(headerBtn){
      headerBtn.href = "/api/kk-customer-auth?action=start";
      headerBtn.textContent = isEn ? "LINE Login" : "เข้าสู่ระบบ LINE";
      headerBtn.classList.add("is-line-login");
      headerBtn.classList.remove("is-signed-in");
    }
    return;
  }
  if(heroBtn){
    heroBtn.href = "/portal/";
    heroBtn.textContent = isEn ? "My Bookings" : "เช็กคิว";
    heroBtn.classList.remove("is-line-login","is-signed-in");
  }
  if(headerBtn){
    headerBtn.href = "/portal/";
    headerBtn.textContent = isEn ? "My Bookings" : "เช็กคิว";
    headerBtn.classList.remove("is-line-login","is-signed-in");
  }
}
function clearAutoLoginParam(){
  try{
    var u = new URL(window.location.href);
    if(u.searchParams.has("login")){
      u.searchParams.delete("login");
      window.history.replaceState(null,"",u.toString());
    }
  }catch(_){}
}
function syncFrontDoorLineLogin(){
  if(!frontDoorLoginFlag){
    frontDoorAuthState = "fallback";
    renderFrontDoorLineLogin();
    return;
  }
  renderFrontDoorLineLogin();
  if(typeof window === "undefined" || typeof window.fetch !== "function") return;
  window.fetch("/api/kk-customer-auth?action=session", {
    method: "GET", credentials: "same-origin", cache: "no-store",
    headers: { Accept: "application/json" }
  }).then(function(r){
    if(!r.ok) throw new Error("AUTH_DISABLED");
    return r.json();
  }).then(function(data){
    frontDoorAuthState = (data && data.authenticated === true) ? "authenticated" : "guest";
    renderFrontDoorLineLogin();
    if(REQUESTED_AUTO_LOGIN){
      clearAutoLoginParam();
      if(frontDoorAuthState === "guest"){
        window.location.assign("/api/kk-customer-auth?action=start");
      }
    }
  }).catch(function(){
    frontDoorAuthState = "fallback";
    renderFrontDoorLineLogin();
  });
}

document.addEventListener("DOMContentLoaded",function(){
  initGa4(APP);
  syncFrontDoorLineLogin();
  bindThemeToggle();
  bindLanguageSwitch();
  applyStaticLanguage();
  if(typeof window.matchMedia==="function"){
    var mobileControls=window.matchMedia("(max-width: 480px)");
    if(mobileControls.addEventListener) mobileControls.addEventListener("change",function(){
      syncBrowseLabels();
      if(concertsData.length)renderMonthSelect(concertsData);
    });
  }
  applyConfig(); setUpdateDate(); renderLoadingSkeleton(4);
  document.querySelectorAll("[data-filter]").forEach(function(b){b.addEventListener("click",function(){setFilter(b.getAttribute("data-filter")||"all",{updateUrl:true});});});
  var monthSelect=document.getElementById("month-filter-select");
  if(monthSelect) monthSelect.addEventListener("change",function(){setMonth(monthSelect.value||"all",{updateUrl:true});});
  var eventSearch=document.getElementById("event-search");
  if(eventSearch){
    eventSearch.value=currentSearch;
    var searchDebounceTimer=null;
    eventSearch.addEventListener("input",function(){
      var nextVal=eventSearch.value;
      if(searchDebounceTimer)clearTimeout(searchDebounceTimer);
      searchDebounceTimer=setTimeout(function(){
        searchDebounceTimer=null;
        setSearch(nextVal,{updateUrl:true});
      },120);
    });
  }
  var clearBrowse=document.getElementById("clear-browse-btn");
  if(clearBrowse)clearBrowse.addEventListener("click",clearBrowseFilters);
  var soonBtn=document.getElementById("soon-filter-btn");
  if(soonBtn)soonBtn.addEventListener("click",function(){
    setSoonOnly(!soonOnly,{updateUrl:true});
    track("toggle_soon_filter",{active:soonOnly,lang:currentLang});
  });
  syncContentViewMode();
  document.querySelectorAll("#kk-view-toggle [data-view]").forEach(function(btn){
    btn.addEventListener("click",function(){
      setViewMode(btn.getAttribute("data-view")||"grid",{save:true,track:true});
    });
  });
  ["kk-bnav-explore","kk-desk-explore"].forEach(function(id){
    var navEl=document.getElementById(id);
    if(navEl)navEl.addEventListener("click",function(e){
      e.preventDefault();
      window.scrollTo({top:0,behavior:"smooth"});
    });
  });
  document.addEventListener("click",function(e){
    var retry=e.target&&e.target.closest&&e.target.closest("#storefront-retry-btn");
    if(!retry)return;
    retry.disabled=true;
    retry.textContent=tr("loading_text");
    refreshStorefrontData("retry").catch(function(err){console.error("storefront retry failed",err);showError(tr("error_detail"));});
  });
  setFilter(currentFilter);
  var bImg=document.querySelector(".brand-header-img"); if(bImg)bImg.addEventListener("error",showBrandFallback);
  var faqBtn=document.getElementById("faq-open-btn"); if(faqBtn)faqBtn.addEventListener("click",openFaq);
  document.querySelectorAll("[data-open-faq]").forEach(function(b){b.addEventListener("click",openFaq);});
  document.querySelectorAll(".faq-q").forEach(function(b){b.addEventListener("click",function(){toggleFaq(b);});});
  var ov=document.getElementById("overlay"); if(ov)ov.addEventListener("click",closeModal);
  var fov=document.getElementById("faqOverlay"); if(fov)fov.addEventListener("click",closeFaq);
  document.querySelectorAll("#overlay .modal,.faq-overlay .modal").forEach(function(m){m.addEventListener("click",function(e){e.stopPropagation();});});
  function bindClose(selector,fn){
    document.querySelectorAll(selector).forEach(function(el){
      ["click","touchend"].forEach(function(evt){
        el.addEventListener(evt,function(e){e.preventDefault();e.stopPropagation();fn();},{passive:false});
      });
    });
  }
  bindClose(PACKAGE_CLOSE_SELECTOR,closeModal);
  bindClose(FAQ_CLOSE_SELECTOR,closeFaq);
  // Capture-phase close handler keeps close buttons working inside LINE/mobile browsers.
  document.addEventListener("click",function(e){
    if(!e.target||typeof e.target.closest!=="function")return;
    if(e.target.closest(FAQ_CLOSE_SELECTOR)){e.preventDefault();e.stopPropagation();closeFaq();return;}
    if(e.target.closest(PACKAGE_CLOSE_SELECTOR)){e.preventDefault();e.stopPropagation();closeModal();return;}
  },true);
  document.addEventListener("visibilitychange",function(){
    if(document.visibilityState!=="visible" || activeModalEvent)return;
    if(lastDataLoadAt && Date.now()-lastDataLoadAt<STALE_REFRESH_MS)return;
    refreshStorefrontData("foreground").catch(function(err){console.warn("foreground availability refresh failed",err);});
  });
    window.addEventListener("popstate",function(){
    var ov=document.getElementById("overlay");
    if(ov&&ov.classList.contains("active")&&!new URL(window.location.href).searchParams.get("event")){
      ov.classList.remove("active");
      activeModalEvent=null;
      resetMeta();
      unlockBodyIfNoModal();
      document.querySelectorAll("a.sticky-line").forEach(function(a){a.href=LINE_URL;a.onclick=null;});
      restoreFocus(packageFocusReturn);
      packageFocusReturn=null;
    }
  });

  function escapeIcsText(val){
    return String(val||"").replace(/\\/g,"\\\\").replace(/;/g,"\\;").replace(/,/g,"\\,").replace(/\r\n|\r|\n/g,"\\n");
  }
  function parseIsoEventYmd(raw){
    var s=String(raw||"").trim();
    var m=s.match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})/);
    if(!m){
      var dmy=s.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/);
      if(dmy) m=[s,dmy[3],dmy[2],dmy[1]];
    }
    if(!m)return null;
    var y=Number(m[1]),mo=Number(m[2]),d=Number(m[3]);
    if(y>2500) y-=543;
    if(!Number.isInteger(y)||mo<1||mo>12||d<1||d>31)return null;
    var dt=new Date(Date.UTC(y,mo-1,d));
    if(dt.getUTCFullYear()!==y||dt.getUTCMonth()!==mo-1||dt.getUTCDate()!==d)return null;
    var next=new Date(Date.UTC(y,mo-1,d+1));
    var pad=function(n){return String(n).padStart(2,"0");};
    return {
      start:String(y).padStart(4,"0")+pad(mo)+pad(d),
      end:String(next.getUTCFullYear()).padStart(4,"0")+pad(next.getUTCMonth()+1)+pad(next.getUTCDate())
    };
  }
  function buildEventIcs(c){
    if(!c)return null;
    var ymd=parseIsoEventYmd(c.date||c.rawDate||"");
    if(!ymd)return null;
    var _baseShare=eventShareUrl(c);var shareUrl=_baseShare+(currentLang==="en"?(_baseShare.indexOf("?")>=0?"&lang=en":"?lang=en"):"");
    var summary="KK Phone Rental — "+String(c.name||c.id||"Event").trim();
    var loc=String(c.venue||"").trim();
    var desc=(currentLang==="en"
      ? "Concert phone rental booking & availability: "+shareUrl+"\nLINE OA: @827blnmo (Zero upfront deposit, on-site handover)"
      : "เช็กคิวว่างและจองมือถือไปคอน: "+shareUrl+"\nLINE OA: @827blnmo (ไม่เก็บมัดจำล่วงหน้า รับ-คืนที่หน้างาน)");
    var stamp=new Date().toISOString().replace(/[-:]/g,"").replace(/\.\d{3}Z$/,"Z");
    var uid=String(c.id||"kk-event").replace(/[^A-Za-z0-9._-]/g,"")+"@"+SITE_HOST;
    return [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//KK Phone Rental//Storefront//TH",
      "CALSCALE:GREGORIAN",
      "BEGIN:VEVENT",
      "UID:"+uid,
      "DTSTAMP:"+stamp,
      "DTSTART;VALUE=DATE:"+ymd.start,
      "DTEND;VALUE=DATE:"+ymd.end,
      "SUMMARY:"+escapeIcsText(summary),
      loc?"LOCATION:"+escapeIcsText(loc):null,
      "DESCRIPTION:"+escapeIcsText(desc),
      "URL:"+shareUrl,
      "BEGIN:VALARM",
      "TRIGGER:-P1D",
      "ACTION:DISPLAY",
      "DESCRIPTION:"+escapeIcsText(summary),
      "END:VALARM",
      "END:VEVENT",
      "END:VCALENDAR"
    ].filter(Boolean).join("\r\n")+"\r\n";
  }

  var calBtn=document.getElementById("modal-cal-btn");
  if(calBtn){
    calBtn.addEventListener("click",function(e){
      e.preventDefault(); e.stopPropagation();
      if(!activeModalEvent)return;
      var ics=buildEventIcs(activeModalEvent);
      if(!ics)return;
      try{
        var blob=new Blob([ics],{type:"text/calendar;charset=utf-8"});
        var url=URL.createObjectURL(blob);
        var a=document.createElement("a");
        var safeSlug=String(activeModalEvent.id||"kk-event").replace(/[^A-Za-z0-9_-]/g,"-").slice(0,48);
        a.href=url;
        a.download=safeSlug+".ics";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function(){ try{ URL.revokeObjectURL(url); }catch(_){} }, 2500);
        calBtn.classList.add("is-copied");
        calBtn.textContent=tr("calendar_saved")+" ✓";
        setTimeout(function(){
          if(calBtn){ calBtn.classList.remove("is-copied"); calBtn.textContent=tr("add_to_calendar"); }
        },2000);
      }catch(_){}
      track("add_to_calendar_ics",{event_id:activeModalEvent.id||"",lang:currentLang});
    });
  }

  function buildEventShareSummary(c){
    var baseShareUrl=eventShareUrl(c);
    var shareUrl=baseShareUrl+(currentLang==="en"?(baseShareUrl.indexOf("?")>=0?"&lang=en":"?lang=en"):"");
    var name=sanitizePublicText(c&&c.name||"")||String(c&&c.id||"KK Phone Rental");
    var dateText=sanitizePublicText(c&&c.date||"");
    var venueText=sanitizePublicText(c&&c.venue||"");
    var metaLine=[dateText?("📅 "+dateText):"",venueText?("📍 "+venueText):""].filter(Boolean).join(" · ");
    var cnt=availCnt(c);
    var price=startingPriceFor(c);
    var priceLine=c.inquiryOnly?tr("share_summary_ask"):cnt<=0
      ? tr("share_summary_waitlist")
      : (price>0 ? tr("share_summary_price_from",{price:price.toLocaleString(numberLocale())}) : tr("share_summary_ask"));
    return [
      tr("share_summary_title",{event:name}),
      metaLine,
      priceLine,
      "🔗 "+shareUrl
    ].filter(Boolean).join("\n");
  }

  var shareBtn=document.getElementById("modal-share-btn");
  var shareResetTimer=null;
  if(shareBtn){
    shareBtn.addEventListener("click",function(e){
      e.preventDefault(); e.stopPropagation();
      if(!activeModalEvent||!activeModalEvent.id)return;
      var shareText=buildEventShareSummary(activeModalEvent);
      var showCopied=function(){
        shareBtn.classList.add("is-copied");
        shareBtn.textContent=tr("share_copied")+" ✓";
        if(shareResetTimer)clearTimeout(shareResetTimer);
        shareResetTimer=setTimeout(function(){
          shareResetTimer=null;
          if(shareBtn){ shareBtn.classList.remove("is-copied"); shareBtn.textContent=tr("share_event"); }
        },2000);
      };
      if(navigator.clipboard&&navigator.clipboard.writeText){
        navigator.clipboard.writeText(shareText).then(showCopied).catch(function(){
          try{ window.prompt(tr("share_event"),shareText); }catch(_){}
        });
      }else{
        try{ window.prompt(tr("share_event"),shareText); }catch(_){}
      }
      track("share_event_link",{event_id:activeModalEvent.id,event_name:activeModalEvent.name||"",lang:currentLang});
    });
  }
  var SWR_MAX_AGE_MS=30*60*1000;
  var paintedFromSwr=false;
  var deepLinkHandled=false;
  function findRequestedEvent(list){
    if(!REQUESTED_EVENT||!Array.isArray(list))return null;
    var wanted=String(REQUESTED_EVENT).trim().toLowerCase();
    return list.find(function(c){return String(c&&c.id||"").trim().toLowerCase()===wanted;})||null;
  }
  if(!DEBUG_MODE){
    var swrSnap=localSwrGet(SWR_KEY,SWR_MAX_AGE_MS)||cacheGet(SWR_KEY,SWR_MAX_AGE_MS);
    if(Array.isArray(swrSnap)&&swrSnap.length){
      // Cached titles can paint immediately. Never build a reservation from old stock or prices.
      var preview=swrSnap.map(function(c){
        return Object.assign({},c,{inquiryOnly:true,packages:[{type:"ask",avail:true,inquiryOnly:true}]});
      });
      concertsData=(typeof deduplicateStorefrontEvents==="function")?deduplicateStorefrontEvents(preview):preview;
      renderConcerts(concertsData);
      paintedFromSwr=true;
      var swrTarget=findRequestedEvent(concertsData);
      if(swrTarget)setTimeout(function(){
        if(lastDataLoadAt||activeModalEvent||deepLinkHandled)return;
        deepLinkHandled=true;
        showModal(swrTarget);
      },40);
    }
  }
  [["kk-modal-nickname","kk_modal_nickname_v1"],["kk-modal-phone","kk_modal_phone_v1"]].forEach(function(pair){
    var input=document.getElementById(pair[0]);
    if(!input)return;
    try{
      var saved=localStorage.getItem(pair[1]);
      if(saved&&!input.value)input.value=saved;
    }catch(_){}
    input.addEventListener("input",function(){
      try{
        var v=String(input.value||"").trim();
        if(v)localStorage.setItem(pair[1],v);
        else localStorage.removeItem(pair[1]);
      }catch(_){}
      refreshModalBookingLinks();
    });
  });
  // Foreground refreshes share the first request while the feed is loading.
  storefrontRefreshPromise=loadData().then(function(data){
      var hadSelection=!!activeModalEvent;
      applyCurrentStorefront(data);
      if(REQUESTED_EVENT&&!deepLinkHandled&&!hadSelection){
        var target=findRequestedEvent(concertsData);
        if(!target){clearEventParam();return;}
        deepLinkHandled=true;
        setTimeout(function(){
          if(!activeModalEvent&&concertsData.includes(target))showModal(target);
        },80);
      }
    })
    .catch(function(e){
      console.error("KK v16.7.0_PHASE3_9_5_BILINGUAL:",e);
      if(!paintedFromSwr) showError(tr("error_detail"));
    }).finally(function(){storefrontRefreshPromise=null;});
});

document.addEventListener("keydown",function(e){
  if(e.key==="Escape"){
    var ov=document.getElementById("overlay"); if(ov&&ov.classList.contains("active"))closeModal();
    var fo=document.getElementById("faqOverlay"); if(fo&&fo.classList.contains("active"))closeFaq();
    return;
  }
  if(e.key==="Tab"){
    var activeOverlay=document.querySelector(".faq-overlay.active")||document.querySelector(".overlay.active");
    if(!activeOverlay)return;
    var list=focusableIn(activeOverlay);
    if(!list.length){e.preventDefault();return;}
    var first=list[0],last=list[list.length-1];
    if(!activeOverlay.contains(document.activeElement)){e.preventDefault();(e.shiftKey?last:first).focus();return;}
    if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}
    else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}
  }
});

// AG-10: Register static-asset-only PWA Service Worker (never caches /api/*, /portal*, /admin*)
if(typeof window!=="undefined"&&"serviceWorker" in navigator){
  window.addEventListener("load",function(){
    try{
      var proto=window.location&&window.location.protocol;
      var host=window.location&&window.location.hostname;
      if(proto==="https:"||host==="localhost"||host==="127.0.0.1"){
        navigator.serviceWorker.register("/sw.js",{scope:"/"}).catch(function(){});
      }
    }catch(_){}
  });
}

// KK Phone Rental — Phase 7 Admin AI Content Studio & Approval UI (AG-06)
// Strictly CSP-safe (zero inline handlers), fail-closed explicit approval dialog,
// zero auto-publish bypass, synced with Supabase public.kk_growth_queue via /api/kk-telegram-growth?mode=admin.
(function(){
'use strict';

const VERSION = 'KK_ADMIN_GROWTH_STUDIO_UI_V1';
const API_URL = '/api/kk-telegram-growth?mode=admin';
const X_LIMIT = 1024;
const X_WEEKLY_LIMIT = 280;

function limitForItem(item){
  const explicit = Number(item && item.x_char_limit);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  return item && item.card_type === 'weekly_calendar' ? X_WEEKLY_LIMIT : X_LIMIT;
}

const $ = s => document.querySelector(s);
const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, m => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[m]));

const STATUS_LABELS = Object.freeze({
  pending: 'รออนุมัติ',
  scheduled: 'ตั้งเวลาแล้ว',
  published: 'โพสต์แล้ว',
  failed: 'ไม่สำเร็จ',
  skipped: 'ข้ามแล้ว'
});

const KIND_LABELS = Object.freeze({
  promo_x: 'โพสต์ X',
  scan_event: 'งานจาก Scanner'
});

let state = {
  loaded: false,
  busy: false,
  status: null,
  counts: { total: 0, pending: 0, scheduled: 0, published: 0, failed: 0, skipped: 0 },
  queue: [],
  events: [],
  nextPrimeSlot: null,
  selectedId: '',
  filterKind: '',
  filterStatus: '',
  filterQuery: '',
  previewBust: 0
};

function pin(){
  try { return sessionStorage.getItem('kk_admin_pin') || ''; } catch (_) { return ''; }
}

function safeXUrl(value){
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return '';
    const host = parsed.hostname.toLowerCase();
    if (host !== 'x.com' && host !== 'www.x.com' && host !== 'twitter.com' && host !== 'www.twitter.com') return '';
    return parsed.toString();
  } catch (_) {
    return '';
  }
}

function safeCardPreviewUrl(value){
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return '';
  if (raw.startsWith('/api/kk-telegram-growth?mode=card&')) return raw;
  return '';
}

function hasUnsavedEditorChanges(item){
  if (!item) return false;
  const box = $('#growthCaptionInput');
  const editLang = $('#growthEditLang');
  const editTpl = $('#growthEditTemplate');
  const captionChanged = Boolean(box && box.value.trim() !== String(item.caption_text || '').trim());
  const langChanged = Boolean(editLang && editLang.value && editLang.value !== (item.lang || 'th'));
  const tplChanged = Boolean(editTpl && editTpl.value && editTpl.value !== (item.template_style || 'canva'));
  return captionChanged || langChanged || tplChanged;
}

function estimateXWeightedLength(input){
  // Keep the editor and the server on the same conservative weighted estimate.
  const normalized = String(input || '').normalize('NFC')
    .replace(/https?:\/\/\S+/gi, 'x'.repeat(23))
    .replace(/(?:\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|(?:\p{Emoji_Presentation}\uFE0F?|\p{Extended_Pictographic}\uFE0F)\p{Emoji_Modifier}?(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)/gu, '🟢');
  let total = 0;
  for (const ch of normalized) {
    const cp = ch.codePointAt(0);
    const single = cp <= 0x10FF || (cp >= 0x2000 && cp <= 0x200D) ||
      (cp >= 0x2010 && cp <= 0x201F) || (cp >= 0x2032 && cp <= 0x2037);
    total += single ? 1 : 2;
  }
  return total;
}

function extractHashtags(input){
  const text = String(input || '').replace(/https?:\/\/\S+/gi, ' ');
  const seen = new Set();
  const out = [];
  const re = /(?:^|[\s(])#([\p{L}\p{M}\p{N}_]{1,64})/gu;
  let m;
  while ((m = re.exec(text)) !== null) {
    const tag = '#' + m[1];
    const key = tag.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(tag);
    }
  }
  return out;
}

function fmtBangkokDateTime(iso){
  const raw = String(iso || '').trim();
  if (!raw) return '—';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  try {
    return new Intl.DateTimeFormat('th-TH', {
      timeZone: 'Asia/Bangkok',
      day: '2-digit',
      month: 'short',
      year: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    }).format(d) + ' น.';
  } catch (_) {
    return raw;
  }
}

function toDatetimeLocalValue(iso){
  const d = new Date(iso || '');
  if (Number.isNaN(d.getTime())) return '';
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function isStudioActive(){
  const panel = $('#tab-growth-studio');
  return !!(panel && panel.classList.contains('active'));
}

function setFeedback(message, level = ''){
  const el = $('#growthFeedback');
  if (!el) return;
  if (!message) {
    el.hidden = true;
    el.textContent = '';
    el.dataset.state = '';
    return;
  }
  el.hidden = false;
  el.textContent = message;
  el.dataset.state = level;
}

async function api(action, params = {}){
  const body = Object.assign({ action }, params);
  const headers = { 'Content-Type': 'application/json' };
  const p = pin();
  if (p && p !== '__SESSION__') headers['X-Admin-Pin'] = p;
  const r = await fetch(API_URL, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers,
    body: JSON.stringify(body)
  });
  const d = await r.json().catch(() => ({ ok: false, error: 'Invalid Growth Studio response' }));
  if (!r.ok || !d.ok) {
    const err = new Error(d.error || `Growth Studio request failed (${r.status})`);
    err.code = d.error_code || '';
    err.status = r.status;
    err.data = d;
    throw err;
  }
  return d;
}

function selectedItem(){
  return state.queue.find(q => q.id === state.selectedId) || null;
}

function filteredQueue(){
  const q = state.filterQuery.trim().toLowerCase();
  return state.queue.filter(item => {
    if (state.filterKind && item.kind !== state.filterKind) return false;
    if (state.filterStatus && item.status !== state.filterStatus) return false;
    if (q) {
      const hay = [item.event_name, item.event_id, item.venue, item.caption_text, item.error_message]
        .filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderStatusBar(){
  const st = state.status || {};
  const sbChip = $('#growthSupabaseChip');
  const xChip = $('#growthXChip');
  const pauseChip = $('#growthPauseChip');
  const pauseBtn = $('#growthPauseToggleBtn');

  if (sbChip) {
    if (st.supabase_reachable) {
      sbChip.textContent = 'Supabase Queue: พร้อมใช้งาน';
      sbChip.dataset.state = 'ok';
    } else if (st.supabase_configured) {
      sbChip.textContent = 'Supabase Queue: เชื่อมต่อขัดข้อง';
      sbChip.dataset.state = 'bad';
    } else {
      sbChip.textContent = 'Supabase Queue: ยังไม่ตั้งค่า';
      sbChip.dataset.state = 'warn';
    }
  }

  if (xChip) {
    if (st.x_buffer_configured) {
      xChip.textContent = `X Publisher: Buffer GraphQL (฿0${st.x_username ? ` · @${st.x_username}` : ''})`;
      xChip.dataset.state = 'ok';
    } else if (st.x_durable_tokens_stored) {
      xChip.textContent = `X Account: @${st.x_username || 'connected'} (Durable OAuth)`;
      xChip.dataset.state = 'ok';
    } else if (st.x_oauth_configured) {
      xChip.textContent = 'X Account: รอต่ออายุผ่าน /xauth';
      xChip.dataset.state = 'warn';
    } else {
      xChip.textContent = 'X Account: ยังไม่ตั้งค่า OAuth';
      xChip.dataset.state = 'bad';
    }
  }

  if (pauseChip) {
    if (st.paused) {
      pauseChip.textContent = st.pause_uncertain
        ? 'Emergency Pause: ล็อกอัตโนมัติ (Fail-Closed)'
        : 'Emergency Pause: เปิดหยุดชั่วคราว';
      pauseChip.dataset.state = 'bad';
    } else {
      pauseChip.textContent = 'ระบบโพสต์: ปกติ (ต้องอนุมัติทุกโพสต์)';
      pauseChip.dataset.state = 'ok';
    }
  }

  if (pauseBtn) {
    pauseBtn.disabled = state.busy || !st.supabase_reachable;
    pauseBtn.textContent = st.paused ? 'เปิดระบบกลับ (Resume)' : 'หยุดชั่วคราว (Pause)';
  }
}

function renderStats(){
  const c = state.counts || {};
  const el = $('#growthStats');
  if (!el) return;
  el.innerHTML = [
    `<div class="growth-stat-card"><span>รออนุมัติ (Pending)</span><strong>${Number(c.pending || 0)}</strong></div>`,
    `<div class="growth-stat-card"><span>ตั้งเวลาแล้ว (Scheduled)</span><strong>${Number(c.scheduled || 0)}</strong></div>`,
    `<div class="growth-stat-card"><span>โพสต์สำเร็จ (Published)</span><strong>${Number(c.published || 0)}</strong></div>`,
    `<div class="growth-stat-card"><span>ไม่สำเร็จ / ข้าม</span><strong>${Number(c.failed || 0)} / ${Number(c.skipped || 0)}</strong></div>`
  ].join('');
}

function renderEventPicker(){
  const sel = $('#growthEventSelect');
  const btn = $('#growthCreateDraftBtn');
  if (!sel) return;
  const prev = sel.value;
  if (!state.events.length) {
    sel.innerHTML = '<option value="">ไม่พบงานที่เปิดคิวหน้าเว็บในขณะนี้</option>';
    if (btn) btn.disabled = true;
    return;
  }
  sel.innerHTML = state.events.map(ev => {
    const priceTxt = ev.min_price > 0 ? `เริ่ม ${Number(ev.min_price).toLocaleString('en-US')}฿` : 'เช็กราคา';
    const stockTxt = `มือถือ ${ev.available_phones} · เลนส์ ${ev.available_lenses}`;
    const conflictTxt = ev.has_active_booking_on_date ? ' · ⚠️ วันนี้มีคิวจองแล้ว' : '';
    const label = `${ev.event_date_display || ev.event_date} · ${ev.event_name} (${priceTxt} · ${stockTxt}${conflictTxt})`;
    return `<option value="${esc(ev.event_id)}">${esc(label)}</option>`;
  }).join('');
  if (prev && state.events.some(e => e.event_id === prev)) sel.value = prev;
  if (btn) btn.disabled = state.busy || !(state.status && state.status.supabase_reachable);
}

function renderQueueList(){
  const list = $('#growthQueueList');
  const countEl = $('#growthQueueCount');
  if (!list) return;
  const rows = filteredQueue();
  if (countEl) countEl.textContent = `${rows.length} รายการ (ทั้งหมด ${state.queue.length})`;
  if (!rows.length) {
    list.innerHTML = '<div class="growth-empty"><strong>ไม่พบรายการในคิว</strong><span>เลือกงานด้านบนเพื่อสร้าง Draft ใหม่ หรือเปลี่ยนตัวกรองสถานะ</span></div>';
    return;
  }
  list.innerHTML = rows.map(item => {
    const isSel = item.id === state.selectedId;
    const statusLabel = STATUS_LABELS[item.status] || item.status;
    const kindLabel = KIND_LABELS[item.kind] || item.kind;
    const schedInfo = item.scheduled_for ? `⏰ ${fmtBangkokDateTime(item.scheduled_for)}` : '';
    const priceInfo = item.min_price > 0 ? `${Number(item.min_price).toLocaleString('en-US')}฿` : '';
    return `<button type="button" class="growth-queue-item${isSel ? ' selected' : ''}" data-queue-id="${esc(item.id)}" aria-pressed="${isSel ? 'true' : 'false'}">
      <div class="growth-queue-top">
        <span class="growth-badge ${esc(item.status)}">${esc(statusLabel)}</span>
        <span class="growth-badge kind">${esc(kindLabel)} · ${esc(String(item.lang || 'th').toUpperCase())}</span>
      </div>
      <div class="growth-queue-title">${esc(item.event_name || item.event_id || 'Untitled')}</div>
      <div class="growth-queue-meta">
        <span>${esc(item.event_date_display || item.event_date || '—')}</span>
        ${priceInfo ? `<span>${esc(priceInfo)}</span>` : ''}
        ${schedInfo ? `<span>${esc(schedInfo)}</span>` : ''}
      </div>
      ${item.caption_text ? `<div class="growth-queue-snippet">${esc(item.caption_text)}</div>` : ''}
    </button>`;
  }).join('');
}

function scheduleBlocker(item){
  if (state.busy || !item?.can_schedule || state.status?.paused) return 'รายการนี้ยังตั้งเวลาไม่ได้';
  if (hasUnsavedEditorChanges(item)) return 'บันทึกการแก้ไขก่อนตั้งเวลาโพสต์';
  const caption = $('#growthCaptionInput')?.value.trim() || '';
  if (!caption || estimateXWeightedLength(caption) > limitForItem(item)) return 'ตรวจความยาวแคปชันก่อนตั้งเวลา';
  return '';
}

function updateCharCounter(){
  const box = $('#growthCaptionInput');
  const counter = $('#growthCharCounter');
  const saveBtn = $('#growthSaveCaptionBtn');
  const approveBtn = $('#growthApproveBtn');
  const item = selectedItem();
  if (!box || !counter) return;

  const reason = scheduleBlocker(item);
  for (const button of [$('#growthSchedulePrimeBtn'), $('#growthScheduleCustomBtn')]) {
    if (button) {
      button.disabled = Boolean(reason);
      button.title = reason;
    }
  }
  const limit = limitForItem(item);
  const weighted = estimateXWeightedLength(box.value);
  const over = weighted > limit;
  const warn = !over && weighted >= Math.floor(limit * 0.88);
  counter.textContent = `${weighted} / ${limit} weighted chars`;
  counter.dataset.state = over ? 'over' : (warn ? 'warn' : 'ok');

  const tagWrap = $('#growthHashtagPreview');
  if (tagWrap) {
    const tags = extractHashtags(box.value);
    if (!tags.length) {
      tagWrap.hidden = true;
      tagWrap.innerHTML = '';
    } else {
      tagWrap.hidden = false;
      tagWrap.innerHTML = tags.map(tag => `<span class="growth-hashtag-pill">${esc(tag)}</span>`).join('');
    }
  }

  const copyBtn = $('#growthCopyCaptionBtn');
  if (copyBtn) copyBtn.disabled = !box.value.trim();

  if (saveBtn) {
    saveBtn.disabled = state.busy || !item || !item.can_edit || !box.value.trim() || over;
  }
  if (approveBtn) {
    const paused = Boolean(state.status && state.status.paused);
    const hasUnsaved = hasUnsavedEditorChanges(item);
    approveBtn.disabled = state.busy || paused || !item || !item.can_approve_publish || over || !box.value.trim() || hasUnsaved;
    approveBtn.title = hasUnsaved ? 'กรุณากดบันทึกแคปชัน/ภาษา/เทมเพลตก่อนอนุมัติโพสต์' : '';
  }
}

function renderEditor(){
  const emptyEl = $('#growthEditorEmpty');
  const detailEl = $('#growthEditorDetail');
  const item = selectedItem();
  if (!emptyEl || !detailEl) return;

  if (!item) {
    emptyEl.hidden = false;
    detailEl.hidden = true;
    return;
  }
  emptyEl.hidden = true;
  detailEl.hidden = false;

  const paused = Boolean(state.status && state.status.paused);
  $('#growthDetailTitle').textContent = item.event_name || item.event_id || 'Draft';
  const badge = $('#growthDetailStatusBadge');
  if (badge) {
    badge.textContent = STATUS_LABELS[item.status] || item.status;
    badge.className = `growth-badge ${item.status}`;
  }
  const metaParts = [
    item.event_date_display || item.event_date || '—',
    item.venue || 'Bangkok',
    item.min_price > 0 ? `เริ่ม ${Number(item.min_price).toLocaleString('en-US')}฿` : '',
    item.event_id || ''
  ].filter(Boolean);
  $('#growthDetailMeta').textContent = metaParts.join(' · ');

  const xLinkWrap = $('#growthPublishedLinkWrap');
  const xLink = $('#growthPublishedLink');
  if (xLinkWrap && xLink) {
    const verifiedXUrl = safeXUrl(item.x_post_url);
    if (verifiedXUrl) {
      xLinkWrap.hidden = false;
      xLink.href = verifiedXUrl;
      xLink.textContent = `ดูโพสต์บน X (${item.x_post_id || 'Published'}) ↗`;
    } else {
      xLinkWrap.hidden = true;
      xLink.removeAttribute('href');
    }
  }

  const alertEl = $('#growthItemAlert');
  if (alertEl) {
    const msg = item.conflict_reason || item.error_message || '';
    if (msg) {
      alertEl.hidden = false;
      alertEl.textContent = item.conflict_code ? `⚠️ ตรวจพบข้อมูลเปลี่ยน (${item.conflict_code}): ${msg}` : `⚠️ ${msg}`;
    } else {
      alertEl.hidden = true;
      alertEl.textContent = '';
    }
  }

  // Promo Card 1080x1350 preview
  const img = $('#growthCardPreviewImg');
  const placeholder = $('#growthCardPlaceholder');
  const fullLink = $('#growthCardFullLink');
  if (img && placeholder && fullLink) {
    const safePreview = safeCardPreviewUrl(item.card_preview_url);
    if (safePreview) {
      const previewSrc = `${safePreview}${state.previewBust ? `&_t=${state.previewBust}` : ''}`;
      img.hidden = false;
      placeholder.hidden = true;
      if (img.getAttribute('src') !== previewSrc) img.setAttribute('src', previewSrc);
      fullLink.hidden = false;
      fullLink.href = safePreview;
    } else {
      img.hidden = true;
      img.removeAttribute('src');
      placeholder.hidden = false;
      placeholder.textContent = item.kind === 'scan_event'
        ? 'รายการงานจาก Scanner (ยังไม่มี Promo Card)'
        : 'ไม่มีพรีวิว Promo Card สำหรับรายการนี้';
      fullLink.hidden = true;
      fullLink.removeAttribute('href');
    }
  }

  const editLang = $('#growthEditLang');
  const editTpl = $('#growthEditTemplate');
  const regenBtn = $('#growthRegenBtn');
  const captionBox = $('#growthCaptionInput');
  const pending = state.savingDraft;
  const draft = pending && pending.id === item.id ? pending : item;
  if (editLang) { editLang.value = draft.lang || 'th'; editLang.disabled = state.busy || !item.can_edit; }
  if (editTpl) { editTpl.value = draft.template_style || 'canva'; editTpl.disabled = state.busy || !item.can_edit; }
  if (regenBtn) regenBtn.disabled = state.busy || !item.can_edit;
  if (captionBox) {
    captionBox.value = draft.caption_text || '';
    captionBox.disabled = state.busy || !item.can_edit;
  }

  const schedBox = $('#growthScheduleBox');
  const schedInput = $('#growthScheduleInput');
  const schedPrimeBtn = $('#growthSchedulePrimeBtn');
  if (schedBox) schedBox.hidden = item.kind !== 'promo_x';
  if (schedInput) {
    const defaultIso = item.scheduled_for || (state.nextPrimeSlot && state.nextPrimeSlot.iso) || '';
    schedInput.value = toDatetimeLocalValue(defaultIso);
    schedInput.disabled = state.busy || paused || !item.can_schedule;
  }
  if (schedPrimeBtn) {
    const slotLabel = state.nextPrimeSlot && (state.nextPrimeSlot.label_th || state.nextPrimeSlot.label);
    const label = slotLabel ? ` (${slotLabel})` : '';
    schedPrimeBtn.textContent = `ตั้งเวลาทองถัดไป${label}`;
  }

  const rejectBtn = $('#growthRejectBtn');
  const rejectReason = $('#growthRejectReason');
  const retryBtn = $('#growthRetryBtn');
  if (rejectBtn) rejectBtn.disabled = state.busy || !item.can_reject;
  if (rejectReason) {
    rejectReason.disabled = state.busy || !item.can_reject;
    if (!item.can_reject) rejectReason.value = '';
  }
  if (retryBtn) {
    retryBtn.hidden = !item.can_retry;
    retryBtn.disabled = state.busy || !item.can_retry;
  }

  const auditList = $('#growthAuditList');
  if (auditList) {
    const trail = Array.isArray(item.audit_trail) ? item.audit_trail.slice().reverse() : [];
    if (!trail.length) {
      auditList.innerHTML = '<li><span>ยังไม่มีประวัติ Audit</span></li>';
    } else {
      auditList.innerHTML = trail.map(e => {
        const extra = [e.actor, e.code, e.reason].filter(Boolean).join(' · ');
        return `<li><span>${esc(fmtBangkokDateTime(e.at))}</span><code>${esc(e.event)}</code>${extra ? `<span>${esc(extra)}</span>` : ''}</li>`;
      }).join('');
    }
  }

  updateCharCounter();
}

function renderScheduledCalendar(){
  const card = $('#growthCalendarCard');
  const list = $('#growthCalendarList');
  const countEl = $('#growthCalendarCount');
  if (!card || !list) return;
  const scheduled = state.queue
    .filter(q => q && q.status === 'scheduled')
    .slice()
    .sort((a, b) => {
      const ta = new Date(a.scheduled_for || 0).getTime() || 0;
      const tb = new Date(b.scheduled_for || 0).getTime() || 0;
      return ta - tb;
    });
  if (!scheduled.length) {
    card.hidden = true;
    list.innerHTML = '';
    if (countEl) countEl.textContent = '0 โพสต์ในตารางเวลา';
    return;
  }
  card.hidden = false;
  if (countEl) countEl.textContent = `${scheduled.length} โพสต์ในตารางเวลา`;
  list.innerHTML = scheduled.map(item => {
    const isSel = item.id === state.selectedId;
    return `<button type="button" class="growth-calendar-slot${isSel ? ' selected' : ''}" data-queue-id="${esc(item.id)}" aria-pressed="${isSel ? 'true' : 'false'}">
      <span class="growth-calendar-time">⏰ ${esc(fmtBangkokDateTime(item.scheduled_for))}</span>
      <span class="growth-calendar-title">${esc(item.event_name || item.event_id || 'Untitled')}</span>
    </button>`;
  }).join('');
}

function renderAll(){
  renderStatusBar();
  renderStats();
  renderScheduledCalendar();
  renderEventPicker();
  renderQueueList();
  renderEditor();
}

function upsertLocalItem(updated){
  if (!updated || !updated.id) return;
  const idx = state.queue.findIndex(q => q.id === updated.id);
  if (idx >= 0) state.queue[idx] = updated;
  else state.queue.unshift(updated);
  recomputeLocalCounts();
}

function recomputeLocalCounts(){
  const c = { total: 0, pending: 0, scheduled: 0, published: 0, failed: 0, skipped: 0, promo_x: 0, scan_event: 0 };
  for (const r of state.queue) {
    c.total += 1;
    if (Object.prototype.hasOwnProperty.call(c, r.status)) c[r.status] += 1;
    if (Object.prototype.hasOwnProperty.call(c, r.kind)) c[r.kind] += 1;
  }
  state.counts = c;
}

async function loadBootstrap({ silent = false } = {}){
  if (state.busy) return;
  state.busy = true;
  if (!silent) setFeedback('กำลังโหลดคิว AI Content Studio และงานที่เปิดหน้าเว็บ...', '');
  renderStatusBar();
  try {
    const res = await api('studioBootstrap', { limit: 80, include_events: true });
    state.loaded = true;
    state.status = res.status || null;
    state.counts = res.counts || state.counts;
    state.queue = Array.isArray(res.queue) ? res.queue : [];
    state.events = Array.isArray(res.events) ? res.events : [];
    state.nextPrimeSlot = res.next_prime_slot || null;
    if (state.selectedId && !state.queue.some(q => q.id === state.selectedId)) {
      state.selectedId = '';
    }
    if (!state.selectedId && state.queue.length) {
      state.selectedId = state.queue[0].id;
    }
    const warnMsg = Array.isArray(res.warnings) && res.warnings.length
      ? res.warnings.map(w => w.message || w.code).join(' · ')
      : '';
    if (warnMsg) setFeedback(`โหลดสำเร็จบางส่วน: ${warnMsg}`, 'warn');
    else if (!silent) setFeedback('', '');
  } catch (err) {
    setFeedback(`โหลด AI Content Studio ไม่สำเร็จ: ${err.message}`, 'bad');
  } finally {
    state.busy = false;
    renderAll();
  }
}

async function handleCreateDraft(){
  const eventId = ($('#growthEventSelect')?.value || '').trim();
  if (!eventId) { setFeedback('กรุณาเลือกงานก่อนสร้าง Draft', 'warn'); return; }
  state.busy = true;
  setFeedback('กำลังสร้าง Draft แคปชันและพรีวิวการ์ด (สถานะ pending ยังไม่โพสต์)...', '');
  renderAll();
  try {
    const existingPending = state.queue.find(q => q && q.kind === 'promo_x' && q.event_id === eventId && q.status === 'pending' && q.review_revision);
    const createPayload = {
      event_id: eventId,
      lang: $('#growthCreateLang')?.value || 'th',
      template_style: $('#growthCreateTemplate')?.value || 'canva',
      variant_index: Number($('#growthCreateVariant')?.value || 0)
    };
    if (existingPending) createPayload.expected_revision = existingPending.review_revision;
    const res = await api('studioCreateDraft', createPayload);
    upsertLocalItem(res.item);
    state.selectedId = res.item.id;
    state.previewBust = Date.now();
    setFeedback(`สร้าง Draft "${res.item.event_name}" เรียบร้อย (รออนุมัติ — ยังไม่โพสต์ลง X)`, 'ok');
  } catch (err) {
    if (err.data && err.data.item) {
      upsertLocalItem(err.data.item);
      state.selectedId = err.data.item.id;
    }
    setFeedback(err.message, err.status === 409 ? 'warn' : 'bad');
  } finally {
    state.busy = false;
    renderAll();
  }
}

async function handleSaveCaption({ regenerate = false } = {}){
  if (state.busy) return;
  const item = selectedItem();
  if (!item) return;
  const captionText = $('#growthCaptionInput')?.value || '';
  const lang = $('#growthEditLang')?.value || item.lang || 'th';
  const templateStyle = $('#growthEditTemplate')?.value || item.template_style || 'canva';

  if (!regenerate) {
    const limit = limitForItem(item);
    const w = estimateXWeightedLength(captionText.trim());
    if (!captionText.trim()) { setFeedback('แคปชันห้ามว่างเปล่า', 'warn'); return; }
    if (w > limit) { setFeedback(`แคปชันยาวเกิน ${limit} weighted chars (${w}/${limit})`, 'bad'); return; }
  }

  state.busy = true;
  state.savingDraft = { id: item.id, lang, template_style: templateStyle, caption_text: captionText };
  setFeedback(regenerate ? 'กำลังร่างแคปชันแบบใหม่...' : 'กำลังบันทึกแคปชัน...', '');
  renderAll();
  try {
    const payload = { id: item.id, lang, template_style: templateStyle, regenerate, expected_revision: item.review_revision };
    if (!regenerate) payload.caption_text = captionText;
    const res = await api('studioUpdateDraft', payload);
    upsertLocalItem(res.item);
    state.savingDraft = null;
    state.previewBust = Date.now();
    setFeedback(regenerate ? 'ร่างแคปชันใหม่เรียบร้อย (ยังรออนุมัติ)' : 'บันทึกแคปชันเรียบร้อย', 'ok');
  } catch (err) {
    setFeedback(err.message, err.status === 409 ? 'warn' : 'bad');
    if (err.status === 409) {
      // Refresh the review revision, keeping the rejected draft visible for a manual decision.
      state.busy = false;
      await loadBootstrap({ silent: true });
    }
  } finally {
    state.busy = false;
    try { renderAll(); } finally { state.savingDraft = null; }
  }
}

async function handleSchedule({ usePrime = false } = {}){
  const item = selectedItem();
  const blocked = scheduleBlocker(item);
  if (blocked) { setFeedback(blocked, 'warn'); return; }
  let scheduledFor = '';
  if (!usePrime) {
    const raw = ($('#growthScheduleInput')?.value || '').trim();
    if (!raw) { setFeedback('กรุณาเลือกวันและเวลาที่ต้องการตั้งโพสต์', 'warn'); return; }
    const dt = new Date(raw);
    if (Number.isNaN(dt.getTime())) { setFeedback('รูปแบบวันเวลาไม่ถูกต้อง', 'warn'); return; }
    scheduledFor = dt.toISOString();
  }
  state.busy = true;
  setFeedback('กำลังบันทึกคิวตั้งเวลาโพสต์...', '');
  renderAll();
  try {
    const reqBody = usePrime
      ? { id: item.id, expected_revision: item.review_revision }
      : { id: item.id, scheduled_for: scheduledFor, expected_revision: item.review_revision };
    const res = await api('studioScheduleItem', reqBody);
    upsertLocalItem(res.item);
    setFeedback(`ตั้งเวลาโพสต์เรียบร้อย: ${fmtBangkokDateTime(res.scheduled_for)}`, 'ok');
  } catch (err) {
    setFeedback(err.message, err.status === 409 ? 'warn' : 'bad');
    if (err.status === 409) { state.busy = false; loadBootstrap({ silent: true }); return; }
  } finally {
    state.busy = false;
    renderAll();
  }
}

function openApproveDialog(){
  const item = selectedItem();
  const dlg = $('#growthApproveDialog');
  if (!item || !dlg || state.busy || state.status?.paused || !item.can_approve_publish) return;
  if (hasUnsavedEditorChanges(item)) {
    setFeedback('กรุณากดบันทึกแคปชัน ภาษา หรือเทมเพลตที่แก้ไขก่อนเปิดหน้าต่างอนุมัติโพสต์', 'warn');
    return;
  }
  const caption = $('#growthCaptionInput')?.value.trim() || item.caption_text || '';
  const limit = limitForItem(item);
  const w = estimateXWeightedLength(caption);
  if (w > limit || !caption) {
    setFeedback(`แคปชันไม่ผ่านเกณฑ์ความยาว (${w}/${limit})`, 'bad');
    return;
  }
  $('#growthDialogEventName').textContent = `${item.event_name} (${item.event_date_display || item.event_date || '—'})`;
  $('#growthDialogMeta').textContent = `ภาษา: ${String(item.lang || 'th').toUpperCase()} · เทมเพลต: ${item.template_style || 'canva'} · ความยาว: ${w}/${limit} weighted chars`;
  $('#growthDialogCaption').textContent = caption;
  state.approvalReview = { id: item.id, revision: item.review_revision };
  if (typeof dlg.showModal === 'function') dlg.showModal();
  else dlg.setAttribute('open', 'open');
}

function closeApproveDialog(){
  state.approvalReview = null;
  const dlg = $('#growthApproveDialog');
  if (!dlg) return;
  if (typeof dlg.close === 'function' && dlg.open) dlg.close();
  else dlg.removeAttribute('open');
}

async function confirmApprovePublish(){
  const item = selectedItem();
  const review = state.approvalReview;
  closeApproveDialog();
  if (!item || state.busy || state.status?.paused || !item.can_approve_publish || hasUnsavedEditorChanges(item) ||
      !review || review.id !== item.id || review.revision !== item.review_revision) {
    setFeedback('กรุณาตรวจร่างล่าสุดแล้วกดอนุมัติอีกครั้ง', 'warn');
    return;
  }
  state.busy = true;
  setFeedback('กำลังตรวจสต็อก/ราคาหน้าเว็บสด เรนเดอร์การ์ด 1080×1350 และโพสต์ลง X...', '');
  renderAll();
  try {
    const res = await api('studioApprovePublish', { id: item.id, confirm_publish: true, expected_revision: item.review_revision });
    upsertLocalItem(res.item);
    if (res.already_published) {
      setFeedback(`รายการนี้ถูกโพสต์ลง X ไปแล้ว: ${res.post_url || ''}`, 'ok');
    } else {
      const mediaNote = res.media_attached ? 'แนบรูป Promo Card สำเร็จ' : 'โพสต์พร้อมลิงก์การ์ดหน้าเว็บ';
      setFeedback(`🚀 โพสต์ลง X สำเร็จ (${mediaNote}): ${res.post_url || res.post_id}`, 'ok');
    }
  } catch (err) {
    if (err.data && err.data.item) upsertLocalItem(err.data.item);
    const hint = err.data && err.data.x_reauth_needed
      ? ' (กรุณาต่ออายุ X OAuth ผ่านคำสั่ง /xauth ใน Telegram แล้วค่อยกด Retry)'
      : '';
    setFeedback(`${err.message}${hint}`, err.status === 409 ? 'warn' : 'bad');
    if (err.status === 409) { state.busy = false; loadBootstrap({ silent: true }); return; }
  } finally {
    state.busy = false;
    renderAll();
  }
}

async function handleReject(){
  const item = selectedItem();
  if (!item) return;
  const reason = ($('#growthRejectReason')?.value || '').trim();
  state.busy = true;
  setFeedback('กำลังบันทึกการข้าม/ปฏิเสธรายการ...', '');
  renderAll();
  try {
    const res = await api('studioRejectItem', { id: item.id, reason, expected_revision: item.review_revision });
    upsertLocalItem(res.item);
    if ($('#growthRejectReason')) $('#growthRejectReason').value = '';
    setFeedback('ปฏิเสธ/ข้ามรายการเรียบร้อย (ไม่โพสต์ลง X)', 'ok');
  } catch (err) {
    setFeedback(err.message, err.status === 409 ? 'warn' : 'bad');
    if (err.status === 409) { state.busy = false; loadBootstrap({ silent: true }); return; }
  } finally {
    state.busy = false;
    renderAll();
  }
}

async function handleRetry(){
  const item = selectedItem();
  if (!item) return;
  state.busy = true;
  setFeedback('กำลังส่งรายการกลับเข้าคิวรออนุมัติ (pending — ยังไม่โพสต์อัตโนมัติ)...', '');
  renderAll();
  try {
    const res = await api('studioRetryItem', { id: item.id, expected_revision: item.review_revision });
    upsertLocalItem(res.item);
    setFeedback('ส่งรายการกลับเป็นรออนุมัติ (Pending) เรียบร้อย กรุณาตรวจความถูกต้องก่อนอนุมัติโพสต์', 'ok');
  } catch (err) {
    setFeedback(err.message, err.status === 409 ? 'warn' : 'bad');
    if (err.status === 409) { state.busy = false; loadBootstrap({ silent: true }); return; }
  } finally {
    state.busy = false;
    renderAll();
  }
}

async function handleTogglePause(){
  const currentlyPaused = Boolean(state.status && state.status.paused);
  const nextPaused = !currentlyPaused;
  state.busy = true;
  setFeedback(nextPaused ? 'กำลังเปิดโหมด Emergency Pause...' : 'กำลังปิดโหมด Emergency Pause (Resume)...', '');
  renderAll();
  try {
    const pauseReq = nextPaused
      ? { paused: true }
      : { paused: false, expected_revision: state.status && state.status.pause_revision };
    const res = await api('studioSetPause', pauseReq);
    if (state.status) {
      state.status.paused = Boolean(res.pause_state && res.pause_state.paused);
      state.status.pause_revision = (res.pause_state && res.pause_state.revision) || null;
      state.status.pause_reason = (res.pause_state && res.pause_state.reason) || null;
      state.status.pause_updated_at = (res.pause_state && res.pause_state.updated_at) || null;
      state.status.pause_uncertain = false;
    }
    setFeedback(nextPaused ? 'เปิดโหมด Emergency Pause เรียบร้อย (ระงับการโพสต์และตั้งเวลาทั้งหมด)' : 'เปิดระบบกลับเป็นปกติเรียบร้อย (ยังคงต้องอนุมัติทุกโพสต์)', 'ok');
  } catch (err) {
    setFeedback(err.message, err.status === 409 ? 'warn' : 'bad');
    if (err.status === 409) { state.busy = false; loadBootstrap({ silent: true }); return; }
  } finally {
    state.busy = false;
    renderAll();
  }
}

function bind(){
  $('#growthRefreshBtn')?.addEventListener('click', () => loadBootstrap({ silent: false }));
  $('#growthPauseToggleBtn')?.addEventListener('click', handleTogglePause);
  $('#growthCreateDraftBtn')?.addEventListener('click', handleCreateDraft);

  $('#growthKindFilter')?.addEventListener('change', e => {
    state.filterKind = e.target.value || '';
    renderQueueList();
  });
  $('#growthStatusFilter')?.addEventListener('change', e => {
    state.filterStatus = e.target.value || '';
    renderQueueList();
  });
  $('#growthSearch')?.addEventListener('input', e => {
    state.filterQuery = e.target.value || '';
    renderQueueList();
  });

  $('#growthQueueList')?.addEventListener('click', e => {
    const btn = e.target && e.target.closest ? e.target.closest('[data-queue-id]') : null;
    if (!btn) return;
    state.selectedId = btn.getAttribute('data-queue-id') || '';
    renderScheduledCalendar();
    renderQueueList();
    renderEditor();
  });

  $('#growthCalendarList')?.addEventListener('click', e => {
    const btn = e.target && e.target.closest ? e.target.closest('[data-queue-id]') : null;
    if (!btn) return;
    state.selectedId = btn.getAttribute('data-queue-id') || '';
    renderScheduledCalendar();
    renderQueueList();
    renderEditor();
  });

  $('#growthCopyCaptionBtn')?.addEventListener('click', async () => {
    const text = ($('#growthCaptionInput')?.value || '').trim();
    if (!text) return;
    const btn = $('#growthCopyCaptionBtn');
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        throw new Error('CLIPBOARD_UNAVAILABLE');
      }
      await navigator.clipboard.writeText(text);
      if (btn) {
        btn.textContent = 'คัดลอกแล้ว ✓';
        setTimeout(() => { if (btn) btn.textContent = 'คัดลอกแคปชัน'; }, 1800);
      }
      setFeedback('คัดลอกแคปชันไปยังคลิปบอร์ดแล้ว', 'ok');
    } catch (_) {
      setFeedback('ไม่สามารถคัดลอกอัตโนมัติได้ กรุณาคัดลอกจากช่องข้อความโดยตรง', 'warn');
    }
  });

  $('#growthCaptionInput')?.addEventListener('input', updateCharCounter);
  $('#growthEditLang')?.addEventListener('change', updateCharCounter);
  $('#growthEditTemplate')?.addEventListener('change', updateCharCounter);
  $('#growthSaveCaptionBtn')?.addEventListener('click', () => handleSaveCaption({ regenerate: false }));
  $('#growthRegenBtn')?.addEventListener('click', () => handleSaveCaption({ regenerate: true }));
  $('#growthSchedulePrimeBtn')?.addEventListener('click', () => handleSchedule({ usePrime: true }));
  $('#growthScheduleCustomBtn')?.addEventListener('click', () => handleSchedule({ usePrime: false }));
  $('#growthApproveBtn')?.addEventListener('click', openApproveDialog);
  $('#growthRejectBtn')?.addEventListener('click', handleReject);
  $('#growthRetryBtn')?.addEventListener('click', handleRetry);

  $('#growthApproveDialog')?.addEventListener('cancel', closeApproveDialog);
  $('#growthApproveCancel')?.addEventListener('click', closeApproveDialog);
  $('#growthApproveCancelBottom')?.addEventListener('click', closeApproveDialog);
  $('#growthApproveConfirmBtn')?.addEventListener('click', confirmApprovePublish);
  $('#growthApproveDialog')?.addEventListener('click', e => {
    if (e.target === e.currentTarget) closeApproveDialog();
  });

  $('#growthCardPreviewImg')?.addEventListener('error', () => {
    const img = $('#growthCardPreviewImg');
    const placeholder = $('#growthCardPlaceholder');
    if (img) img.hidden = true;
    if (placeholder) {
      placeholder.hidden = false;
      placeholder.textContent = 'ยังโหลดพรีวิวการ์ด 1080×1350 ไม่ได้ในขณะนี้ (งานอาจซ่อนอยู่หรือกำลังเรนเดอร์)';
    }
  });

  document.querySelectorAll('[data-tab="growth-studio"],[data-tab-jump="growth-studio"]').forEach(el => {
    el.addEventListener('click', () => setTimeout(() => loadBootstrap({ silent: state.loaded }), 0));
  });
  $('#refreshBtn')?.addEventListener('click', () => {
    if (isStudioActive()) loadBootstrap({ silent: false });
  });

  document.documentElement.dataset.kkGrowthStudio = VERSION;
  renderAll();
  if (isStudioActive()) setTimeout(() => loadBootstrap({ silent: false }), 0);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
else bind();

window.KKGrowthStudio = Object.freeze({
  VERSION,
  API_URL,
  X_LIMIT,
  autoPublish: false,
  estimateXWeightedLength,
  extractHashtags,
  reload: () => loadBootstrap({ silent: false })
});
})();

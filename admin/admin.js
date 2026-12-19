// KK Phone Rental Admin CRM — Snapshot Resilience 1
(function(){
  // The protected HTML response carries the canonical origin from server/site-origin.js.
  const siteOrigin = document.querySelector?.('meta[name="kk-site-origin"]')?.content || globalThis.location?.origin || '';
  const viewSite=document.querySelector?.('.top-actions a[href="/"]');
  if(viewSite && siteOrigin) viewSite.href=siteOrigin+'/';
  const KK_ADMIN_UI_VERSION = KKSnapshotHealth.VERSION;
  const EXPECTED_BACKEND_VERSION = KKSnapshotHealth.BACKEND;
  const EXPECTED_PROXY_VERSION = KKSnapshotHealth.VERSION;
  let snapshotState = { stale: false, checkedAt: null, goodAt: null, health: null, error: "" };
  const $ = (sel, root=document) => root.querySelector(sel);
  const qsa = (sel, root=document) => Array.from(root.querySelectorAll(sel));
  function safeSessionGet(key){
    try{ return sessionStorage.getItem(key) || ""; }catch(_){ return ""; }
  }
  function safeSessionSet(key,value){
    try{ sessionStorage.setItem(key,value); return true; }catch(_){ return false; }
  }
  function safeSessionRemove(key){
    try{ sessionStorage.removeItem(key); return true; }catch(_){ return false; }
  }
  function safeLocalGet(key){
    try{ return localStorage.getItem(key) || ""; }catch(_){ return ""; }
  }
  function safeLocalSet(key,value){
    try{ localStorage.setItem(key,value); return true; }catch(_){ return false; }
  }
  function safeLocalRemove(key){
    try{ localStorage.removeItem(key); return true; }catch(_){ return false; }
  }
  const signedSession = typeof window!=="undefined" && window.KK_ADMIN_SIGNED_SESSION===true;
  const state = {
    pin: safeSessionGet("kk_admin_pin") || (signedSession ? "__SESSION__" : ""),
    data: null, customerArchive: null, loading: false, posterWarning: "", selectedCustomerKey: "", editBookingId: "",
    actionFilter: "all", actionSearch: "", reportRange: "all", reportStart: "", reportEnd: "",
    reportStatusMode: "active_revenue", systemHealth: null, pricingEventFilter: "", pricingSearch: "",
    pricingScope: "selected", rentalAnalytics: null, rentalAnalyticsError: "", rentalAnalyticsLoading: false, rentalAnalyticsSnapshot: null,
    actionLimit:60, eventLimit:50, bookingLimit:50, pricingLimit:120,
    eventControlLimit:30, eventControlFilter:"needs_action", eventControlSearch:"",
    eventControlMonth:safeSessionGet("kk_admin_event_control_month") || "", eventControlSort:"date_asc",
    eventControlSelectedOnly:false, eventControlSelected:new Set(), lastUndo:null, mutationAction:"",
    todayMode:"today", accessories:[], accessoriesLoaded:false, accessoriesLoading:false, accessoriesError:"",
    bulkSelectedBookingKeys:new Set(), bulkPendingStatusByKey:new Map(), bulkEventFilter:"", bulkStatusFilter:"active", bulkSearch:"",
    dirtyTabs:new Set(), selectsSnapshotRef:null, customerArchiveTimer:null, customerArchiveRequestedFor:null
  };
  function debounceUi(fn, waitMs=120){
    let t=null;
    return function(...args){
      clearTimeout(t);
      t=setTimeout(()=>{ t=null; fn.apply(this,args); }, waitMs);
    };
  }
  const OPERATION_FILTERS = [
    ["all","ทั้งหมด"], ["today","วันนี้"], ["tomorrow","พรุ่งนี้"], ["week","7 วัน"],
    ["payment","ตามเงิน"], ["prep","เตรียม/ส่งมอบ"], ["return","รับคืน"], ["upload","อัปโหลด/ปิดงาน"], ["data","ข้อมูลผิด"], ["risk","เสี่ยง"]
  ];

  function showNotice(msg, type="ok"){
    const n=$("#notice");
    if(!n) return alert(msg);
    n.textContent=msg;
    n.className="notice "+type;
    n.classList.remove("hidden");
    n.setAttribute("role", type==="bad" ? "alert" : "status");
    clearTimeout(showNotice.t);
    showNotice.t=setTimeout(()=>n.classList.add("hidden"),9000);
  }
  function showManualCopy(button, value, title){
    const dialog=document.createElement('dialog');
    dialog.className='kk-manual-copy';
    dialog.setAttribute('aria-labelledby','kkManualCopyTitle');
    const heading=document.createElement('h2');
    heading.id='kkManualCopyTitle';
    heading.textContent=title;
    const hint=document.createElement('p');
    hint.id='kkManualCopyHint';
    hint.textContent='คัดลอกอัตโนมัติไม่ได้ กด Ctrl+C หรือ ⌘C เพื่อคัดลอก บนมือถือให้แตะข้อความค้างไว้แล้วเลือก “คัดลอก”';
    const field=document.createElement('textarea');
    field.id='kkManualCopyText';
    field.readOnly=true;
    field.spellcheck=false;
    field.rows=value.includes('\n') ? 9 : 3;
    field.value=value;
    field.setAttribute('aria-labelledby',heading.id);
    field.setAttribute('aria-describedby',hint.id);
    const close=document.createElement('button');
    close.type='button';
    close.textContent='ปิด';
    const dismiss=()=>{
      dialog.remove();
      if(button.isConnected) button.focus();
    };
    dialog.append(heading,hint,field,close);
    document.body.appendChild(dialog);
    if(typeof dialog.showModal==='function'){
      dialog.addEventListener('close',dismiss,{once:true});
      close.onclick=()=>dialog.close();
      dialog.showModal();
    }else{
      dialog.setAttribute('open','');
      close.onclick=dismiss;
      dialog.addEventListener('keydown',e=>{if(e.key==='Escape') dismiss();});
    }
    field.focus();
    field.select();
    field.scrollTop=0;
  }
  let lastCopyButton, copySequence=0;
  async function copyWithFeedback(button, value, success, title){
    const sequence=++copySequence;
    clearTimeout(copyWithFeedback.timer);
    lastCopyButton?.classList.remove('copy-done');
    try{ await navigator.clipboard.writeText(value); }
    catch(_){
      if(sequence===copySequence && button.isConnected) showManualCopy(button,value,title);
      return;
    }
    if(sequence!==copySequence) return;
    showNotice(success);
    lastCopyButton=button;
    button.classList.add('copy-done');
    copyWithFeedback.timer=setTimeout(()=>{
      button.classList.remove('copy-done');
      lastCopyButton=null;
    },2200);
  }
  function showAdminClientRecovery(id,kind){
    const box=$("#adminClientRecovery");
    if(!box) return;
    const title=$("#adminClientRecoveryTitle");
    const detail=$("#adminClientRecoveryDetail");
    if(title) title.textContent=(kind==="async" ? "Admin async error " : "Admin client error ")+String(id||"");
    if(detail) detail.textContent="Session ยังอยู่ได้ แต่ UI บางส่วนอาจทำงานไม่ครบ กดลองโหลดข้อมูลใหม่ก่อน Refresh ทั้งหน้า";
    box.classList.remove("hidden");
  }
  function hideAdminClientRecovery(){
    const box=$("#adminClientRecovery");
    if(box) box.classList.add("hidden");
  }
  function rawHealthAttentionRows(){
    return (((state.data||{}).health)||[]).filter(r=>{
      const status=String(r.status||"").trim().toUpperCase();
      const check=String(r.check||"").trim();
      if(!["CHECK","WARN","FAIL"].includes(status)) return false;
      if(/^Source count/i.test(check)) return false;
      return true;
    });
  }
  function healthSeverity(rows){
    const statuses=(rows||[]).map(r=>String(r&&r.status||"").trim().toUpperCase());
    if(statuses.includes("FAIL")) return "FAIL";
    if(statuses.includes("WARN")) return "WARN";
    return "CHECK";
  }
  function currentRentablePhoneCount(){
    return (((state.data||{}).assets)||[]).filter(a=>{
      const type=String(a&&a.asset_type||"").trim().toLowerCase();
      const status=String(a&&a.status||"").trim().toLowerCase();
      if(type!=="phone" || status==="inactive") return false;
      if(a&&a.rentable===false) return false;
      if(String(a&&a.rentable_setting||"").trim() && !["1","true","yes","on"].includes(String(a.rentable_setting).trim().toLowerCase())) return false;
      return ["available","ready"].includes(status) || a&&a.rentable===true;
    }).length;
  }
  function healthTriageRows(){
    const raw=rawHealthAttentionRows();
    const used=new Set();
    const out=[];
    const normalized=r=>String(r&&r.check||"").trim().toLowerCase();
    const timing=raw.filter(r=>{
      const c=normalized(r);
      return c==="spreadsheet timezone" || c==="atomic reservation timing readiness";
    });
    if(timing.length){
      timing.forEach(r=>used.add(r));
      const sheet=timing.find(r=>normalized(r)==="spreadsheet timezone");
      const zone=String(sheet&&sheet.detail||sheet&&sheet.count||"unknown").trim()||"unknown";
      out.push({
        key:"apps_script_timing_authority",
        check:"Apps Script timing verification",
        title:"Apps Script timing verification",
        status:healthSeverity(timing),
        gate:"EXTERNAL_AUTH",
        detail:`Spreadsheet timezone = ${zone} · Atomic timing รอหลักฐานจาก gate เดียวกัน`,
        action:"อ่าน Project Settings → Time zone และ Triggers ของ bound Apps Script แบบ authenticated ก่อน mutation; ห้ามเปลี่ยน timezone, reinstall trigger หรือ deploy repo Code.gs เพียงเพื่อทำให้ CHECK เขียว"
      });
    }
    raw.forEach(r=>{
      if(used.has(r)) return;
      const c=normalized(r);
      if(c==="accessory kit capacity shortfall"){
        const count=Math.max(0,Number(r&&r.count||r&&r.detail||0)||0);
        const phones=currentRentablePhoneCount();
        out.push({
          key:"accessory_kit_capacity",
          check:"Accessory kit capacity",
          title:"Accessory kit capacity",
          status:String(r.status||"CHECK").trim().toUpperCase(),
          gate:"PHYSICAL_STOCK",
          detail:`Health ระบุขาด ${count||1} ชุด${phones?" · rentable phones "+phones+" เครื่อง":""}`,
          action:"ตรวจ powerbank + phone_bag ของจริงก่อน ถ้ามีของจริงมากกว่าในชีตค่อยอัปเดต 06_Accessory_Stock; ถ้าไม่มี ห้ามเพิ่มตัวเลขเดาเพื่อปิด CHECK"
        });
        return;
      }
      out.push({
        key:"health_"+String(r.check||"check").toLowerCase().replace(/[^a-z0-9]+/g,"_"),
        check:r.check||"Health check",
        title:r.check||"Health check",
        status:String(r.status||"CHECK").trim().toUpperCase(),
        gate:"DATA_REVIEW",
        detail:String(r.detail||r.count||"ควรตรวจ"),
        action:String(r.note||"ตรวจหลักฐานต้นทางก่อนแก้ข้อมูล")
      });
    });
    return out;
  }
  function healthAttentionRows(){
    return healthTriageRows();
  }
  function renderHealthTriage(){
    const rows=healthTriageRows();
    const summary=$("#healthTriageSummary"), list=$("#healthTriageList");
    if(summary){
      const external=rows.filter(r=>r.gate==="EXTERNAL_AUTH").length;
      const physical=rows.filter(r=>r.gate==="PHYSICAL_STOCK").length;
      const fail=rows.filter(r=>r.status==="FAIL").length;
      summary.innerHTML=[
        [rows.length,"Root causes"],
        [external,"ต้องใช้ Auth"],
        [physical,"ต้องเช็กของจริง"],
        [fail,"FAIL"]
      ].map(s=>`<div class="card stat ${s[1]==="FAIL"&&s[0]?"danger":""}"><strong>${esc(s[0])}</strong><span>${esc(s[1])}</span></div>`).join("");
    }
    if(list){
      if(!rows.length){
        list.innerHTML='<div class="health-triage-empty"><strong>ไม่มี CHECK/WARN/FAIL ที่ต้องไล่ต่อ</strong><span>Health snapshot ปัจจุบันไม่มี root cause ที่เปิดอยู่</span></div>';
      }else{
        list.innerHTML=rows.map(r=>`<article class="health-triage-item">
          <div class="health-triage-head">
            <span class="pill ${r.status==="FAIL"?"bad":"warn"}">${esc(r.status)}</span>
            <strong>${esc(r.title)}</strong>
            <span class="health-gate">${esc(r.gate)}</span>
          </div>
          <p>${esc(r.detail)}</p>
          <small>${esc(r.action)}</small>
        </article>`).join("");
      }
    }
  }
  function healthTriageClipboardText(){
    const rows=healthTriageRows();
    if(!rows.length) return "KK Health Root Cause Triage: no open CHECK/WARN/FAIL";
    return rows.map((r,i)=>`${i+1}. [${r.status}] ${r.title}\n   Gate: ${r.gate}\n   Evidence: ${r.detail}\n   Next: ${r.action}`).join("\n\n");
  }
  function renderOperationalAttention(){
    const box=$("#operationalAttention");
    if(!box) return;
    const rows=healthAttentionRows();
    if(!rows.length){ box.classList.add("hidden"); return; }
    box.classList.remove("hidden");
    const title=$("#operationalAttentionTitle");
    if(title) title.textContent=`มี ${rows.length} root cause ที่ควรตรวจ`;
    const items=$("#operationalAttentionItems");
    if(items){
      items.innerHTML=rows.slice(0,4).map(r=>`<span class="pill ${String(r.status||"").toUpperCase()==="FAIL"?"bad":"warn"}">${esc(r.title||r.check||"Check")}: ${esc(r.detail||"ควรตรวจ")}</span>`).join("");
      if(rows.length>4) items.innerHTML+=`<span class="pill">+${rows.length-4} รายการ</span>`;
    }
  }
  function setAdminUndo(label,undo){
    state.lastUndo=typeof undo==="function" ? {label:String(label||"ย้อนกลับการเปลี่ยนแปลง"),undo} : null;
    const bar=$("#adminUndoBar"), textEl=$("#adminUndoText");
    if(!bar) return;
    if(!state.lastUndo){ bar.classList.add("hidden"); return; }
    if(textEl) textEl.textContent=state.lastUndo.label;
    bar.classList.remove("hidden");
    clearTimeout(setAdminUndo.t);
    setAdminUndo.t=setTimeout(()=>{ state.lastUndo=null; bar.classList.add("hidden"); },20000);
  }
  async function runAdminUndo(){
    const item=state.lastUndo;
    if(!item || typeof item.undo!=="function") return;
    state.lastUndo=null;
    const bar=$("#adminUndoBar"); if(bar)bar.classList.add("hidden");
    const btn=$("#adminUndoBtn"); if(btn)setBusy(btn,true);
    try{ await item.undo(); await refresh(); showNotice("Undo สำเร็จ"); }
    catch(e){ showNotice("Undo ไม่สำเร็จ: "+e.message,"bad"); }
    finally{ if(btn)setBusy(btn,false); }
  }
  function eventNameLint(value){
    const name=String(value||"").normalize("NFKC");
    const warnings=[];
    const count=ch=>(name.split(ch).length-1);
    if(/\s{2,}/.test(name)) warnings.push("มีช่องว่างติดกันหลายตัว");
    if(count("“")!==count("”")) warnings.push("เครื่องหมายคำพูด “ ” เปิด/ปิดไม่ครบ");
    if(count('"')%2!==0) warnings.push('เครื่องหมายคำพูด " มีจำนวนไม่ครบคู่');
    [["(",")"],["[","]"],["{","}"]].forEach(pair=>{
      if(count(pair[0])!==count(pair[1])) warnings.push("วงเล็บ "+pair[0]+" "+pair[1]+" เปิด/ปิดไม่ครบ");
    });
    if(name.length>140) warnings.push("ชื่องานยาวเกิน 140 ตัวอักษร");
    if(/^[\s\-–—:|/]+|[\s\-–—:|/]+$/.test(name)) warnings.push("มีเครื่องหมายคั่นอยู่ต้นหรือท้ายชื่อ");
    return warnings;
  }
  function confirmEventNameLint(value){
    const warnings=eventNameLint(value);
    if(!warnings.length)return true;
    return window.confirm("พบรายละเอียดชื่อ Event ที่ควรตรวจอีกครั้ง:\n\n• "+warnings.join("\n• ")+"\n\nกด OK เพื่อบันทึกต่อ หรือ Cancel เพื่อกลับไปแก้ชื่อ");
  }

  function updateUiLastRefresh(){
    const el=$("#uiLastRefresh");
    if(!el) return;
    const now=snapshotState.goodAt ? new Date(snapshotState.goodAt) : new Date();
    el.textContent=now.toLocaleTimeString("th-TH",{hour:"2-digit",minute:"2-digit"});
  }
  function applyDensityMode(){
    const compact=safeLocalGet("kk_admin_compact_mode")==="1";
    document.body.classList.toggle("compact-mode", compact);
    const btn=$("#densityBtn");
    if(btn) btn.textContent=compact ? "Comfort" : "Compact";
  }
  function focusSmartSearch(){
    const activePanel=$(".tab-panel.active");
    const target=(activePanel && activePanel.querySelector('input[type="search"], #actionSearch')) || $("#eventsSearch") || $("#customerSearch");
    if(target){ target.focus(); target.select && target.select(); }
  }
  function dirtyForms(){
    return qsa('#appPanel form[data-dirty="1"]');
  }
  function dirtyFormsInActivePanel(){
    const panel=$(".tab-panel.active");
    return panel ? qsa('form[data-dirty="1"]',panel) : [];
  }
  function updateUnsavedBadge(){
    const badge=$("#unsavedBadge");
    if(!badge)return;
    const count=dirtyForms().length;
    badge.classList.toggle("hidden",count===0);
    badge.textContent=count ? `ยังไม่บันทึก ${count} ฟอร์ม` : "มีข้อมูลยังไม่บันทึก";
  }
  function markFormDirty(form){
    if(!form || form.id==="loginPanel")return;
    form.dataset.dirty="1";
    updateUnsavedBadge();
  }
  function markFormClean(form){
    if(!form)return;
    delete form.dataset.dirty;
    updateUnsavedBadge();
  }
  function confirmDiscardDirty(targetTab){
    const dirty=dirtyFormsInActivePanel();
    if(!dirty.length)return true;
    const target=String(targetTab||"").trim();
    const ok=window.confirm(`มีข้อมูลที่ยังไม่ได้บันทึก ${dirty.length} ฟอร์ม\n\nออกจากหน้านี้ไป ${target||"เมนูอื่น"} โดยไม่บันทึกใช่ไหม?`);
    if(ok) dirty.forEach(markFormClean);
    return ok;
  }
  function setupUnsavedGuards(){
    qsa("#appPanel form").forEach(form=>{
      if(form.dataset.unsavedBound==="1")return;
      form.dataset.unsavedBound="1";
      ["input","change"].forEach(type=>form.addEventListener(type,ev=>{
        if(ev.target && ["BUTTON"].includes(ev.target.tagName))return;
        markFormDirty(form);
      }));
      form.addEventListener("reset",()=>setTimeout(()=>markFormClean(form),0));
    });
    updateUnsavedBadge();
  }
  function adminSnapshotIsStale(){
    if(!snapshotState.goodAt)return true;
    return Date.now()-new Date(snapshotState.goodAt).getTime()>3*60*1000;
  }
  function commandSearchRows(query){
    const q=String(query||"").trim().toLocaleLowerCase("th-TH");
    if(!q || !state.data)return [];
    const out=[];
    ((state.data.events)||[]).forEach(e=>{
      const hay=[e.event_name,e.venue,e.event_id].join(" ").toLocaleLowerCase("th-TH");
      if(hay.includes(q)) out.push({kind:"event",title:e.event_name||e.event_id,sub:[fmtDate(e.event_date),e.venue].filter(Boolean).join(" · "),id:e.event_id});
    });
    ((state.data.bookings)||[]).forEach(b=>{
      const hay=[b.customer_name,b.customer_contact,b.customer_phone,b.event_name,b.event_id,b.row_number].join(" ").toLocaleLowerCase("th-TH");
      if(hay.includes(q)) out.push({kind:"booking",title:`${b.customer_name||"Booking"} · ${b.event_name||b.event_id||""}`,sub:`Booking ${b.booking_id||b.row_number||"-"} · ${bookingLifecycleLabel(b.booking_status)}`,id:b.booking_id||b.row_number});
    });
    ((state.data.customer_history)||[]).forEach(c=>{
      const hay=[c.customer_name,c.customer_contact,c.customer_phone,c.last_event_name].join(" ").toLocaleLowerCase("th-TH");
      if(hay.includes(q)) out.push({kind:"customer",title:c.customer_name||c.customer_key||"ลูกค้า",sub:[c.customer_contact,c.customer_phone,c.last_event_name].filter(Boolean).join(" · "),id:c.customer_key});
    });
    return out.slice(0,14);
  }
  const COMMAND_QUICK_LINKS=[
    {kind:"tab",id:"today",title:"คิวงานวันนี้ (Today)",sub:"เช็กคิวรับ-คืนเครื่องประจำวัน",tag:"TAB"},
    {kind:"tab",id:"bookings",title:"จัดการคิวทั้งหมด (Bookings)",sub:"ยืนยันคิว ชำระเงิน และส่งไฟล์ Drive",tag:"TAB"},
    {kind:"tab",id:"growth-studio",title:"AI Content Studio",sub:"สร้างและอนุมัติโพสต์ X ประจำงาน",tag:"TAB"},
    {kind:"tab",id:"packages",title:"ราคา & หน้าบ้าน (Event Control)",sub:"เปิด/ปิดงานบนเว็บและตรวจราคา",tag:"TAB"},
    {kind:"tab",id:"reports",title:"รายงาน & CAPEX ROI (Reports)",sub:"ยอดรายรับจริง คาดการณ์ และคืนทุน",tag:"TAB"},
    {kind:"tab",id:"health",title:"System Guard",sub:"ตรวจสุขภาพระบบและสถานะ API",tag:"TAB"},
    {kind:"route",id:"/admin/operations-dashboard.html",title:"Operations Dashboard",sub:"มุมมอง Read-Only Audit 374 งาน + ปฏิทิน",tag:"PAGE"},
    {kind:"route",id:"/admin/rental-analytics.html",title:"Rental Analytics",sub:"กราฟ Demand รายเดือน + แพ็กเกจนิยม",tag:"PAGE"},
    {kind:"route",id:"/",title:"เปิดหน้าบ้าน Storefront",sub:"ดูตารางงานฝั่งลูกค้าจริง",tag:"EXT"},
    {kind:"route",id:"/portal/",title:"เปิด Customer Portal",sub:"หน้าเช็กคิวและรับไฟล์ Google Drive ของลูกค้า",tag:"EXT"}
  ];
  function renderCommandResults(){
    const box=$("#globalAdminSearchResults"), input=$("#globalAdminSearch");
    if(!box||!input)return;
    const rawQ=String(input.value||"").trim();
    const q=rawQ.toLocaleLowerCase("th-TH");
    const quickMatches=COMMAND_QUICK_LINKS.filter(item=>!q || [item.title,item.sub,item.id].join(" ").toLocaleLowerCase("th-TH").includes(q));
    if(!rawQ){
      box.innerHTML=quickMatches.map(r=>`<button class="command-result" type="button" data-command-kind="${esc(r.kind)}" data-command-id="${esc(r.id)}"><strong>${esc(r.title)}</strong><span>${esc(r.sub||"")}</span><em>${esc(r.tag||"JUMP")}</em></button>`).join("");
      return;
    }
    const rows=[...quickMatches.slice(0,4),...commandSearchRows(rawQ)].slice(0,16);
    if(!rows.length){box.innerHTML='<div class="command-empty">ไม่พบรายการที่ตรงกัน</div>';return;}
    box.innerHTML=rows.map(r=>`<button class="command-result" type="button" data-command-kind="${esc(r.kind)}" data-command-id="${esc(r.id)}"><strong>${esc(r.title)}</strong><span>${esc(r.sub||"")}</span><em>${esc(r.tag||(r.kind==="event"?"EVENT":r.kind==="booking"?"BOOKING":"CUSTOMER"))}</em></button>`).join("");
  }
  function openCommandPalette(){
    const overlay=$("#commandPalette");
    if(!overlay)return focusSmartSearch();
    overlay.classList.remove("hidden");
    const input=$("#globalAdminSearch");
    if(input){input.value="";renderCommandResults();setTimeout(()=>input.focus(),0);}
  }
  function closeCommandPalette(){
    const overlay=$("#commandPalette"); if(overlay)overlay.classList.add("hidden");
  }
  function activeTabId(){
    const nav=$(".nav[data-tab].active");
    return nav && nav.dataset ? String(nav.dataset.tab||"overview") : "overview";
  }
  function activateTab(tab,{scroll=false,writeHash=true,force=false}={}){
    const id=String(tab||"overview").replace(/^#/,"");
    const nav=$(`.nav[data-tab="${id}"]`);
    const panel=$("#tab-"+id);
    if(!nav || !panel) return false;
    if(!force && activeTabId()!==id && !confirmDiscardDirty(nav.textContent||id)) return false;
    qsa(".nav[data-tab]").forEach(b=>{ b.classList.remove("active"); b.setAttribute("aria-pressed","false"); });
    nav.classList.add("active"); nav.setAttribute("aria-pressed","true");
    qsa(".tab-panel").forEach(p=>p.classList.remove("active"));
    panel.classList.add("active");
    if(writeHash){
      try{ history.replaceState(null,"",location.pathname+location.search+"#"+id); }catch(_){}
    }
    if(scroll) window.scrollTo({top:0,behavior:"smooth"});
    if(state.data && state.dirtyTabs && state.dirtyTabs.has(id)){
      render({tab:id});
    }
    if((id==="customers" || id==="reports") && state.data && !snapshotState.stale && state.customerArchiveRequestedFor!==state.data){
      if(state.customerArchiveTimer){ clearTimeout(state.customerArchiveTimer); state.customerArchiveTimer=null; }
      state.customerArchiveRequestedFor=state.data;
      void loadCustomerArchive(state.data);
    }
    if(id==="reports" && state.data && !snapshotState.stale && state.rentalAnalyticsSnapshot!==state.data) void loadRentalAnalytics();
    if(id==="assets" && state.pin && !state.accessoriesLoaded && !state.accessoriesLoading) void loadAccessories();
    return true;
  }
  function setBusy(btn, busy){
    if(!btn) return;
    btn.disabled=!!busy;
    btn.classList.toggle("is-busy", !!busy);
    btn.dataset.old=btn.dataset.old||btn.textContent;
    btn.textContent=busy?"กำลังบันทึก...":btn.dataset.old;
  }
  function formData(form){
    const out={};
    new FormData(form).forEach((v,k)=>{ out[k]=typeof v==="string"?v.trim():v; });
    qsa('input[type="checkbox"]',form).forEach(i=>out[i.name]=i.checked);
    return out;
  }
  function parseLocalDate(v){
    if(!v) return null;
    if(v instanceof Date && !isNaN(v)) return v;
    const s=String(v).trim();
    let m=s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if(m) return new Date(Number(m[1]), Number(m[2])-1, Number(m[3]));
    m=s.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
    if(m){ let y=Number(m[3]); if(y>2500)y-=543; return new Date(y, Number(m[2])-1, Number(m[1])); }
    const d=new Date(s);
    return isNaN(d) ? null : d;
  }
  function dateToInput(v){
    const d=parseLocalDate(v);
    if(!d) return String(v||"").slice(0,10);
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
  }
  function fmtDate(v){
    const d=parseLocalDate(v);
    if(!d) return String(v||"");
    return d.toLocaleDateString("th-TH",{year:"numeric",month:"2-digit",day:"2-digit"});
  }
  function fmtPickupTime(v){
    if(v===null || v===undefined) return "";
    if(v instanceof Date && !isNaN(v)){
      return `${String(v.getHours()).padStart(2,"0")}:${String(v.getMinutes()).padStart(2,"0")}`;
    }
    const raw=String(v).trim();
    if(!raw) return "";
    // Google Sheets/Apps Script may serialize time-only cells as 1899-12-30T16:30:00.000Z.
    // Display only the clock part and do not timezone-shift it in the browser.
    let m=raw.match(/^\d{4}-\d{2}-\d{2}T(\d{2}):(\d{2})(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})?$/);
    if(m) return `${m[1]}:${m[2]}`;
    m=raw.match(/(?:^|\s)(\d{1,2}):(\d{2})(?::\d{2})?(?:\s|$)/);
    if(m) return `${String(Number(m[1])).padStart(2,"0")}:${m[2]}`;
    if(/^\d+(?:\.\d+)?$/.test(raw)){
      const n=Number(raw);
      if(n>=0 && n<1){
        const total=Math.round(n*24*60);
        const hh=String(Math.floor(total/60)%24).padStart(2,"0");
        const mm=String(total%60).padStart(2,"0");
        return `${hh}:${mm}`;
      }
    }
    return raw;
  }
  function extractDriveFileId(url){
    const s=String(url||"").trim();
    const patterns=[/\/file\/d\/([a-zA-Z0-9_-]{15,})/,/[?&]id=([a-zA-Z0-9_-]{15,})/,/\/thumbnail\?id=([a-zA-Z0-9_-]{15,})/,/googleusercontent\.com\/d\/([a-zA-Z0-9_-]{15,})/,/lh[3-6]\.googleusercontent\.com\/d\/([a-zA-Z0-9_-]{15,})/,/uc\?export=(?:view|download)&id=([a-zA-Z0-9_-]{15,})/];
    for(const re of patterns){ const m=s.match(re); if(m&&m[1]) return decodeURIComponent(m[1]); }
    if(!/^https?:\/\//i.test(s) && /^[a-zA-Z0-9_-]{20,}$/.test(s)) return s;
    return "";
  }
  function normalizePosterUrl(url){
    const s=String(url||"").trim();
    if(!s) return "";
    if(/drive\.google\.com\/(drive\/u\/\d+\/)?folders\//i.test(s) || /drive\.google\.com\/drive\/folders\//i.test(s)){
      throw new Error("Poster URL ต้องเป็นลิงก์ไฟล์รูป ไม่ใช่ลิงก์โฟลเดอร์ Google Drive");
    }
    const id=extractDriveFileId(s);
    if(id) return `https://drive.google.com/thumbnail?id=${encodeURIComponent(id)}&sz=w1200`;
    if(/drive\.google\.com/i.test(s)){
      throw new Error("อ่าน File ID จาก Google Drive link ไม่ได้ กรุณาใช้ลิงก์ไฟล์รูป หรือกด Upload Poster");
    }
    return s;
  }
  function money(v){ const n=Number(v||0); return n.toLocaleString("th-TH"); }
  function dateValue(v){
    const d=parseLocalDate(v);
    return d ? d.getTime() : 0;
  }
  function textValue(v){ return String(v || "").trim().toLocaleLowerCase("th-TH"); }
  function eventSelectSortValue(e){
    const t=dateValue(e && e.event_date);
    return t || Number.MAX_SAFE_INTEGER;
  }
  function compareEventsByDateAsc(a,b){
    return (eventSelectSortValue(a)-eventSelectSortValue(b)) || textValue(a && a.event_name).localeCompare(textValue(b && b.event_name),"th") || String(a && a.event_id || "").localeCompare(String(b && b.event_id || ""));
  }
  function sortedOpenEvents(events){
    const sort=($("#eventsSort") && $("#eventsSort").value) || "date_asc";
    const rows=(events||[])
      .filter(e=>String(e.status||"").trim().toLowerCase()==="open")
      // Dashboard should show only current/upcoming open events. Past events stay in Sheet for history/archive, but should not appear as "งานที่เปิดอยู่".
      .filter(e=>isTodayOrFuture(e.event_date))
      .slice();
    if(sort==="date_desc") rows.sort((a,b)=>dateValue(b.event_date)-dateValue(a.event_date));
    else if(sort==="name_asc") rows.sort((a,b)=>textValue(a.event_name).localeCompare(textValue(b.event_name),"th"));
    else rows.sort((a,b)=>dateValue(a.event_date)-dateValue(b.event_date));
    return rows;
  }
  function sortedBookings(bookings){
    const sort=($("#bookingsSort") && $("#bookingsSort").value) || "created_desc";
    const rows=(bookings||[]).slice();
    if(sort==="event_date_asc") rows.sort((a,b)=>(dateValue(a.event_date)-dateValue(b.event_date)) || (dateValue(b.created_at)-dateValue(a.created_at)));
    else if(sort==="event_date_desc") rows.sort((a,b)=>(dateValue(b.event_date)-dateValue(a.event_date)) || (dateValue(b.created_at)-dateValue(a.created_at)));
    else if(sort==="customer_asc") rows.sort((a,b)=>textValue(a.customer_name).localeCompare(textValue(b.customer_name),"th"));
    else rows.sort((a,b)=>dateValue(b.created_at)-dateValue(a.created_at));
    return rows;
  }
  function editBookingDateSortValue(b){
    const t=dateValue(b && b.event_date);
    return t || Number.MAX_SAFE_INTEGER;
  }
  function compareEditBookingsByEventDate(a,b){
    return (editBookingDateSortValue(a)-editBookingDateSortValue(b)) ||
      textValue(a && (a.event_name||a.event_id)).localeCompare(textValue(b && (b.event_name||b.event_id)),"th") ||
      textValue(a && a.customer_name).localeCompare(textValue(b && b.customer_name),"th") ||
      (Number(a && a.row_number || Number.MAX_SAFE_INTEGER)-Number(b && b.row_number || Number.MAX_SAFE_INTEGER));
  }
  function sortedEditableBookings(bookings){
    return (bookings||[]).slice().sort(compareEditBookingsByEventDate);
  }
  function editBookingMonthKey(v){
    const d=parseLocalDate(v);
    if(!d) return "unknown";
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}`;
  }
  function editBookingMonthLabel(v){
    const d=parseLocalDate(v);
    if(!d) return "ไม่ระบุวันที่";
    return d.toLocaleDateString("th-TH",{month:"long",year:"numeric"});
  }
  function renderEditBookingOptions(rows){
    let html='<option value="">เลือก Booking ที่ยังต้องแก้ / ยกเลิก</option>';
    let openGroup="";
    (rows||[]).forEach(b=>{
      const key=editBookingMonthKey(b.event_date);
      if(key!==openGroup){
        if(openGroup) html+="</optgroup>";
        html+=`<optgroup label="${esc(editBookingMonthLabel(b.event_date))}">`;
        openGroup=key;
      }
      html+=opt(b.row_number, bookingLabel(b));
    });
    if(openGroup) html+="</optgroup>";
    return html;
  }
  function containsQuery(row, fields, query){
    const q=String(query||"").trim().toLowerCase();
    if(!q) return true;
    return fields.map(k=>String(row && row[k] || "")).join(" ").toLowerCase().includes(q);
  }
  function daysFromToday(v){
    const d=parseLocalDate(v);
    if(!d) return null;
    d.setHours(0,0,0,0);
    return Math.round((d.getTime()-startOfToday().getTime())/86400000);
  }
  function isActiveBookingStatus(status){
    return ["pending","confirmed","prepared","picked_up"].includes(String(status||"").toLowerCase().trim());
  }
  function packageNeedsPhone(packageType){
    const t=String(packageType||"").toLowerCase().trim();
    return t==="phone_only" || t==="phone_lens_bundle";
  }
  function packageNeedsLens(packageType){
    const t=String(packageType||"").toLowerCase().trim();
    return t==="lens_only" || t==="phone_lens_bundle";
  }
  function bookingMissingRequiredAsset(b){
    if(!b) return false;
    return (packageNeedsPhone(b.package_type) && !String(b.phone_asset_id||"").trim()) ||
      (packageNeedsLens(b.package_type) && !String(b.lens_asset_id||"").trim());
  }
  function isWorkflowOpenStatus(status){
    return ["pending","confirmed","prepared","picked_up","returned","uploaded"].includes(String(status||"").toLowerCase().trim());
  }
  function isClosedBookingStatus(status){
    return ["cancelled","completed","no_show"].includes(String(status||"").toLowerCase().trim());
  }
  function shouldShowInEditBooking(b){
    // Edit Booking focuses on rows that can still be operated on.
    // completed/cancelled/no_show are final. returned/uploaded remain visible so admin can upload/close workflow.
    if(!b) return false;
    if(isClosedBookingStatus(b.booking_status)) return false;
    if(isTodayOrFuture(b.event_date)) return true;
    return isWorkflowOpenStatus(b.booking_status);
  }
  function isUnpaidPayment(status){
    const s=String(status||"").toLowerCase().trim();
    // Blank payment status should still be treated as unpaid, otherwise Action Center misses follow-up items.
    return !["paid","refunded"].includes(s);
  }
  function actionSeverity(type){
    if(type==="payment" || type==="return" || type==="data" || type==="risk") return "bad";
    if(type==="prep" || type==="upcoming" || type==="upload" || type==="close") return "warn";
    return "ok";
  }
  function actionTypeLabel(type){
    return ({payment:"ตามเงิน", prep:"เตรียม/ส่งมอบ", upcoming:"ใกล้ถึง", return:"รับคืน", upload:"อัปโหลด", close:"ปิดงาน", data:"ข้อมูล", risk:"เสี่ยง"})[type] || type || "-";
  }
  function buildActionRows(data){
    const d=data||{};
    const rows=[];
    const bookings=d.bookings||[];
    const events=d.events||[];
    const pushBooking=(b, extra)=>{
      rows.push(Object.assign({
        row_number:b.row_number,
        booking_status:b.booking_status,
        payment_status:b.payment_status,
        amount_received:b.amount_received,
        date:b.event_date,
        title:b.event_name||b.event_id||"",
        customer:b.customer_name||"-",
        contact:[b.customer_contact,b.customer_phone].filter(Boolean).join(" / "),
        pickup_time:fmtPickupTime(b.pickup_time),
        package_display:b.package_display||b.package_type||"",
        package_type:b.package_type||"",
        phone_asset_id:b.phone_asset_id||"",
        lens_asset_id:b.lens_asset_id||"",
        asset:[b.phone_asset_id,b.lens_asset_id].filter(Boolean).join(" / "),
        ref:bookingCustomerKey(b)
      }, extra||{}));
    };
    bookings.forEach(b=>{
      const st=String(b.booking_status||"").toLowerCase().trim();
      const diff=daysFromToday(b.event_date);
      if(["cancelled","completed","no_show"].includes(st)) return;
      const hasName=String(b.customer_name||"").trim().length>0;
      const hasContact=String(b.customer_phone||"").trim() || String(b.customer_contact||"").trim();
      if(!hasName || !hasContact){
        pushBooking(b,{type:"data", priority:1, task:!hasName?"ชื่อลูกค้าว่าง":"ข้อมูลติดต่อไม่ครบ", risk_flag:true});
      }
      if(['picked_up','returned','uploaded'].includes(st) && isUnpaidPayment(b.payment_status)){
        pushBooking(b,{type:"payment", priority:1, task:"ตรวจยอดรับตอนส่งเครื่อง", risk_flag:true});
      }
      if(["pending","confirmed","prepared"].includes(st) && diff!==null && diff>=0 && diff<=7){
        const pickupTbd=!String(b.pickup_time||"").trim();
        let task=st==="pending" ? "ยืนยัน booking / นัดเวลา" : (st==="prepared" ? "พร้อมส่งมอบ / รอลูกค้ารับ" : (diff===0 ? "งานวันนี้: เตรียมส่งมอบ" : "งานใน "+diff+" วัน: เตรียมเครื่อง"));
        if(pickupTbd) task += " / เวลารับยัง TBD — ยืนยันเมื่อใกล้งาน";
        pushBooking(b,{type:"prep", priority: diff===0 ? 2 : 3, task});
      }else if(["pending","confirmed","prepared"].includes(st) && diff!==null && diff>7 && !String(b.pickup_time||"").trim()){
        pushBooking(b,{type:"prep", priority:4, task:"ยังไม่ระบุเวลารับ (อีก "+diff+" วัน) — นัดเวลาก่อนวันงาน"});
      }
      if(st==="picked_up"){
        pushBooking(b,{type:"return", priority:1, task:"รอรับคืน / ตรวจเครื่อง"});
      }
      if(st==="returned"){
        pushBooking(b,{type:"upload", priority:2, task:"อัปโหลดไฟล์ / ส่ง Drive link"});
      }
      if(st==="uploaded"){
        pushBooking(b,{type:"close", priority:3, task:"ยืนยันส่ง link แล้ว / ปิดงาน"});
      }
    });
    events.forEach(e=>{
      if(!isActiveEvent(e) || !isTodayOrFuture(e.event_date)) return;
      const health=String(e.data_health||"").trim().toLowerCase();
      const missing=[];
      if(health && health!=="ok") missing.push("data_health: "+e.data_health);
      if(!String(e.poster_url||"").trim()) missing.push("ไม่มีรูป");
      if(!String(e.venue||"").trim()) missing.push("ไม่มีสถานที่");
      if(missing.length){
        rows.push({type:"data", priority:4, date:e.event_date, title:e.event_name||e.event_id||"", customer:"-", contact:"-", pickup_time:"", package_display:"", asset:"", booking_status:"", payment_status:"", task:missing.join(" / "), ref:""});
      }
    });
    return rows.sort((a,b)=>(a.priority-b.priority) || (dateValue(a.date)-dateValue(b.date)) || String(a.title).localeCompare(String(b.title),"th"));
  }
  function actionMatchesFilter(r, filter){
    const f=filter||"all";
    if(f==="all") return true;
    const diff=daysFromToday(r.date);
    if(f==="today") return diff===0;
    if(f==="tomorrow") return diff===1;
    if(f==="week") return diff!==null && diff>=0 && diff<=7;
    if(f==="risk") return !!r.risk_flag || r.type==="payment" || r.type==="return" || r.type==="data";
    if(f==="upload") return r.type==="upload" || r.type==="close";
    return r.type===f;
  }
  function filterActionRows(rows){
    const q=String(state.actionSearch||"").trim().toLowerCase();
    return (rows||[])
      .filter(r=>actionMatchesFilter(r, state.actionFilter))
      .filter(r=>!q || [r.title,r.customer,r.contact,r.task,r.asset,r.package_display,r.pickup_time].join(" ").toLowerCase().includes(q));
  }
  function renderActionToolbar(rows){
    const box=$("#actionToolbar");
    if(!box) return;
    const all=rows||[];
    const counts={
      all:all.length,
      today:all.filter(r=>daysFromToday(r.date)===0).length,
      tomorrow:all.filter(r=>daysFromToday(r.date)===1).length,
      week:all.filter(r=>{ const d=daysFromToday(r.date); return d!==null && d>=0 && d<=7; }).length,
      payment:all.filter(r=>r.type==="payment").length,
      prep:all.filter(r=>r.type==="prep").length,
      return:all.filter(r=>r.type==="return").length,
      upload:all.filter(r=>r.type==="upload" || r.type==="close").length,
      data:all.filter(r=>r.type==="data").length,
      risk:all.filter(r=>r.risk_flag || r.type==="payment" || r.type==="return" || r.type==="data").length
    };
    box.innerHTML=`<div class="action-filter-buttons">${OPERATION_FILTERS.map(([key,label])=>`<button class="mini-btn ${state.actionFilter===key?'active':''}" type="button" data-action-filter="${esc(key)}" aria-pressed="${state.actionFilter===key}">${esc(label)} <span>${esc(counts[key]||0)}</span></button>`).join('')}</div>
      <label class="mini-control action-search">ค้นหาใน Command Center
        <input id="actionSearch" class="mini-search" type="search" placeholder="ชื่องาน ชื่อลูกค้า เบอร์โทร หรืออุปกรณ์" value="${esc(state.actionSearch||'')}" />
      </label>`;
  }
  function customerKeyFromRecord(name, contact, phone){
    const p=String(phone||"").replace(/\D+/g,"");
    if(p) return "phone:"+p;
    const c=String(contact||"").trim().toLowerCase();
    if(c) return "contact:"+c;
    const n=String(name||"").trim().toLowerCase().replace(/\s+/g," ");
    return n ? "name:"+n : "";
  }
  // Master-only metrics; archive aggregates are not verified booking rows.
  function bookingCustomerKey(b){
    if(!b) return "";
    const key=customerKeyFromRecord(b.customer_name,b.customer_contact,b.customer_phone);
    if(key && !key.startsWith("name:")) return key;
    const id=String(b.booking_id||"").trim();
    return id ? "unverified-booking:"+id : "";
  }
  function customerMetricBookings(bookings){
    const groups=new Map();
    (bookings||[]).forEach(b=>{
      const id=String(b && b.booking_id||"").trim();
      if(!id || !normalizeBookingStatus(b.booking_status)) return;
      if(!groups.has(id)) groups.set(id,[]);
      groups.get(id).push(b);
    });
    // Fail closed on ambiguous duplicate booking IDs rather than selecting an arbitrary row.
    return Array.from(groups.values()).filter(g=>g.length===1).map(g=>g[0]);
  }
  function customerHistoryRows(bookings, customerStats){
    const map=new Map();
    function ensure(key){
      if(!map.has(key)) map.set(key,{customer_key:key,customer_name:"",customer_contact:"",customer_phone:"",rental_count:0,archive_reported_count:null,first_rental_date:"",last_rental_date:"",last_event_name:"",last_booking_status:""});
      return map.get(key);
    }
    (customerStats||[]).forEach(c=>{
      const key=customerKeyFromRecord(c.customer_name,c.customer_contact,c.customer_phone) || String(c.customer_key||"").trim();
      if(!key || key.startsWith("name:")) return;
      const item=ensure(key);
      item.customer_name=c.customer_name||item.customer_name;
      item.customer_contact=c.customer_contact||item.customer_contact;
      item.customer_phone=c.customer_phone||item.customer_phone;
      const count=Math.max(0,toNum(c.rental_count));
      item.archive_reported_count=item.archive_reported_count===null?count:Math.max(item.archive_reported_count,count);
    });
    customerMetricBookings(bookings).forEach(b=>{
      const key=bookingCustomerKey(b);
      if(!key) return;
      const item=ensure(key);
      item.customer_name=b.customer_name||item.customer_name;
      item.customer_contact=b.customer_contact||item.customer_contact;
      item.customer_phone=b.customer_phone||item.customer_phone;
      if(!["returned","uploaded","completed"].includes(normalizeBookingStatus(b.booking_status))) return;
      item.rental_count+=1;
      const rentalDate=b.event_date||b.created_at||"";
      if(rentalDate && (!item.first_rental_date || dateValue(rentalDate)<dateValue(item.first_rental_date))) item.first_rental_date=rentalDate;
      if(rentalDate && (!item.last_rental_date || dateValue(rentalDate)>=dateValue(item.last_rental_date))){
        item.last_rental_date=rentalDate;
        item.last_event_name=b.event_name||item.last_event_name;
        item.last_booking_status=b.booking_status||item.last_booking_status;
      }
    });
    return Array.from(map.values()).sort((a,b)=>(toNum(b.rental_count)-toNum(a.rental_count)) || (dateValue(b.last_rental_date)-dateValue(a.last_rental_date)) || textValue(a.customer_name).localeCompare(textValue(b.customer_name),"th"));
  }
  function bookingMatchesCustomer(b, customer){
    return !!(b && customer && customer.customer_key && bookingCustomerKey(b)===String(customer.customer_key));
  }
  function crmMasterProjection(rows){
    return (rows||[]).filter(b=>String(b.booking_id||"").trim()&&normalizeBookingStatus(b.booking_status)).map(b=>JSON.stringify([String(b.booking_id).trim(),String(b.event_id||"").trim(),normalizeBookingStatus(b.booking_status)])).sort();
  }
  function reconcileCustomerArchive(snapshot, projection){
    if(!snapshot || !projection || !Array.isArray(projection.master) || !Array.isArray(projection.archive)) return null;
    const master=snapshot.bookings||[];
    if(JSON.stringify(crmMasterProjection(master))!==JSON.stringify(crmMasterProjection(projection.master))) return null;
    const active=master.filter(b=>String(b.booking_id||"").trim()&&normalizeBookingStatus(b.booking_status));
    if(customerMetricBookings(active).length!==active.length) return null;
    const archive=projection.archive;
    if(archive.some(b=>!b||b.archived!==true||!String(b.booking_id||"").trim()||!normalizeBookingStatus(b.booking_status))) return null;
    if(customerMetricBookings(archive).length!==archive.length) return null;
    const byId=new Map(active.map(b=>[String(b.booking_id).trim(),b]));
    const result=[];
    for(const b of archive){
      const current=byId.get(String(b.booking_id).trim());
      if(current){
        // Same verified booking can exist in both tables during cleanup.
        // Any conflicting historical ID needs owner reconciliation, not guessing.
        if(String(current.event_id||"").trim()!==String(b.event_id||"").trim()||bookingCustomerKey(current)!==bookingCustomerKey(b)||normalizeBookingStatus(current.booking_status)!==normalizeBookingStatus(b.booking_status))return null;
        continue;
      }
      result.push(b);
    }
    return result;
  }
  function crmArchiveReady(){return Array.isArray(state.customerArchive);}
  function crmBookingRows(){
    return ((state.data||{}).bookings||[]).concat(crmArchiveReady()?state.customerArchive:[]);
  }
  function customerBookings(customer){
    return sortedBookings(customerMetricBookings(crmBookingRows()).filter(b=>bookingMatchesCustomer(b, customer)));
  }
  async function loadCustomerArchive(snapshot){
    try{
      const res=await fetch("/api/kk-admin?action=customerHistory",{method:"GET",headers:{"X-Admin-Pin":state.pin},cache:"no-store"});
      if(!res.ok)throw Error("CRM_HISTORY_UNAVAILABLE");
      const body=await res.json();
      const archive=body.ok===true?reconcileCustomerArchive(snapshot,body.data):null;
      if(state.data!==snapshot||snapshotState.stale)return;
      state.customerArchive=archive;
      if(archive!==null){
        const history=customerHistoryRows(crmBookingRows(), []);
        renderCustomerPanels(history);
        const count=$("#statsGrid .stat:last-child strong");
        if(count)count.textContent=String(history.length);
      }
    }catch(_){/* Keep labeled master-only metrics; do not block Admin operational refresh. */}
  }
  function findBookingByRow(rowNumber){
    const row=String(rowNumber||'').trim();
    return ((state.data||{}).bookings||[]).find(b=>String(b.row_number||'')===row) || null;
  }
  function findBookingById(bookingId){
    const id=String(bookingId||'').trim();
    return ((state.data||{}).bookings||[]).find(b=>String(b.booking_id||'').trim()===id) || null;
  }
  function findBookingByIdentity(identity){
    const value=String(identity||'').trim();
    return findBookingById(value) || findBookingByRow(value);
  }
  function bookingMutationIdentity(b,rowNumber){
    const bookingId=String(b&&b.booking_id||"").trim();
    const row=String(rowNumber||b&&b.row_number||"").trim();
    // Never send a GViz-derived row hint alongside a stable booking_id.
    // Legacy Apps Script versions prioritize row_number when both are present.
    if(bookingId) return {booking_id:bookingId};
    return row ? {row_number:row} : {};
  }
  function bookingLifecycleRank(status){
    const s=String(status||'').toLowerCase().trim();
    const map={pending:1,confirmed:2,prepared:3,picked_up:4,returned:5,uploaded:6,completed:7,cancelled:0,no_show:0};
    return map[s] || 0;
  }
  function bookingLifecycleLabel(status){
    const s=String(status||'').toLowerCase().trim();
    return ({pending:'รอยืนยัน',confirmed:'ยืนยันแล้ว',prepared:'เตรียมเครื่อง',picked_up:'รับเครื่องแล้ว',returned:'คืนเครื่องแล้ว',uploaded:'อัปโหลดแล้ว',completed:'ปิดงานแล้ว',cancelled:'ยกเลิก',no_show:'ไม่มาตามนัด'})[s] || (status||'-');
  }
  function trustProfile(analytics){
    const a=analytics||{};
    let score=50;
    score += Math.min(toNum(a.completed_count), 8) * 6;
    score += Math.min(toNum(a.paid_count), 8) * 3;
    score -= Math.min(toNum(a.cancelled_count), 6) * 8;
    score -= Math.min(toNum(a.unpaid_active_count), 5) * 10;
    score -= Math.min(toNum(a.missing_contact_count), 4) * 7;
    score = Math.max(0, Math.min(100, score));
    let level='New', cls='new', note='ลูกค้าใหม่/ข้อมูลยังไม่พอ ให้เช็กข้อมูลให้ครบก่อนส่งมอบ';
    if(score>=85){ level='VIP / Trusted'; cls='vip'; note='ประวัติดีมาก เหมาะสำหรับสิทธิ์ลูกค้าเก่าหรือ no deposit ตามเงื่อนไขร้าน'; }
    else if(score>=70){ level='Good'; cls='good'; note='ลูกค้าความเสี่ยงต่ำ มีประวัติใช้งานได้ดี'; }
    else if(score<45){ level='Watchlist'; cls='risk'; note='ควรเช็กข้อมูล/การชำระเงิน/การรับคืนให้ละเอียดก่อนส่งมอบ'; }
    else if(a.unpaid_active_count || a.missing_contact_count){ level='Need Verify'; cls='verify'; note='มีข้อมูลหรือการชำระเงินที่ต้องตรวจสอบก่อนวันงาน'; }
    return {score, level, cls, note};
  }
  function customerAnalytics(customer, bookings){
    const rows=bookings||[];
    const activeStatuses=['pending','confirmed','picked_up','prepared'];
    const completedStatuses=['returned','uploaded','completed'];
    const completed=rows.filter(b=>completedStatuses.includes(normalizeBookingStatus(b.booking_status)));
    const active=rows.filter(b=>activeStatuses.includes(normalizeBookingStatus(b.booking_status)));
    const cancelled=rows.filter(b=>normalizeBookingStatus(b.booking_status)==='cancelled');
    const reportableStatuses=new Set(['pending','confirmed','prepared','picked_up','returned','uploaded','completed']);
    const reportable=rows.filter(b=>reportableStatuses.has(normalizeBookingStatus(b.booking_status)));
    const paid=reportable.filter(b=>String(b.payment_status||'').toLowerCase()==='paid');
    const unpaidActive=active.filter(b=>normalizeBookingStatus(b.booking_status)==='picked_up' && isUnpaidPayment(b.payment_status));
    const upcoming=rows.filter(b=>{ const d=daysFromToday(b.event_date); return d!==null && d>=0 && activeStatuses.includes(normalizeBookingStatus(b.booking_status)); });
    const missingContact=rows.filter(b=>!String(b.customer_phone||'').trim() && !String(b.customer_contact||'').trim());
    const missingPickup=upcoming.filter(b=>!String(b.pickup_time||'').trim());
    const missingAsset=upcoming.filter(b=>!String(b.phone_asset_id||'').trim() && /phone/i.test(String(b.package_type||'')));
    const totalRevenue=reportable.reduce((sum,b)=>sum+toNum(b.amount_received),0);
    const last=rows.slice().sort((a,b)=>dateValue(b.event_date)-dateValue(a.event_date))[0] || {};
    const first=rows.slice().sort((a,b)=>dateValue(a.event_date)-dateValue(b.event_date))[0] || {};
    return {
      booking_count: rows.length,
      active_count: active.length,
      completed_count: completed.length,
      no_show_count: rows.filter(b=>normalizeBookingStatus(b.booking_status)==="no_show").length,
      cancelled_count: cancelled.length,
      paid_count: paid.length,
      unpaid_active_count: unpaidActive.length,
      upcoming_count: upcoming.length,
      missing_contact_count: missingContact.length,
      missing_pickup_count: missingPickup.length,
      missing_asset_count: missingAsset.length,
      total_revenue: totalRevenue,
      last_event_date: last.event_date || (customer && customer.last_rental_date) || '',
      first_event_date: first.event_date || (customer && customer.first_rental_date) || '',
      last_event_name: last.event_name || (customer && customer.last_event_name) || '',
      last_status: last.booking_status || (customer && customer.last_booking_status) || ''
    };
  }
  function customerQualityIssues(customer, bookings, analytics){
    const a=analytics||customerAnalytics(customer, bookings||[]);
    const issues=[];
    if(!String(customer && customer.customer_phone || '').trim() && !String(customer && customer.customer_contact || '').trim()) issues.push({type:'bad', text:'ไม่มีเบอร์หรือ LINE/X หลักในโปรไฟล์'});
    if(a.unpaid_active_count) issues.push({type:'bad', text:`มี booking active ที่ยังไม่ paid ${a.unpaid_active_count} รายการ`});
    if(a.missing_pickup_count) issues.push({type:'warn', text:`มีงานอนาคตที่ยังไม่มีเวลารับเครื่อง ${a.missing_pickup_count} รายการ`});
    if(a.missing_asset_count) issues.push({type:'warn', text:`มีงานอนาคตที่ยังไม่ได้ล็อก asset ${a.missing_asset_count} รายการ`});
    if(a.cancelled_count>=2) issues.push({type:'warn', text:`มีประวัติยกเลิก ${a.cancelled_count} ครั้ง ควรเช็กก่อนให้สิทธิ์พิเศษ`});
    if(!issues.length) issues.push({type:'ok', text:'ข้อมูลหลักครบ ไม่มีรายการเสี่ยงเด่นจาก booking ปัจจุบัน'});
    return issues;
  }
  function crmLineMessage(b, type, lang){
    const isEn=String(lang||"th").toLowerCase()==="en";
    const name=b.customer_name || (isEn ? 'Customer' : 'คุณลูกค้า');
    const event=b.event_name || b.event_id || '-';
    const date=fmtDate(b.event_date) || '-';
    const pickup=fmtPickupTime(b.pickup_time) || 'TBD';
    const drive=String(b.drive_link || '').trim();
    if(isEn){
      if(type==='payment') return `Hello ${name}, confirming payment for ${event} (${date}). Full payment is collected at physical handover — no deposit is required.`;
      if(type==='pickup') return `Hello ${name}, confirming equipment handover for ${event} on ${date} at ${pickup}. See you there!`;
      if(type==='return') return `Hello ${name}, after ${event}, please return the device at our meeting point so our staff can inspect the phone/lens before closing your booking.`;
      if(type==='upload') return drive
        ? `Hello ${name}, your files from ${event} (${date}) are ready on Google Drive:\n${drive}\nYou can also re-open your link anytime via LINE login at ${siteOrigin}/portal/\nPlease download within 30 days (files are auto-cleaned after 31 days). Thank you for renting with KK Phone Rental!`
        : `Hello ${name}, we are uploading your photos/videos from ${event} (${date}). We will send your Google Drive link as soon as it is ready.`;
      if(type==='close') return drive
        ? `Hello ${name}, your Google Drive link for ${event} is ready:\n${drive}\nYou can also view your booking & link anytime at ${siteOrigin}/portal/\nPlease download within 30 days (files are auto-cleaned after 31 days). Thank you so much for renting with KK Phone Rental!`
        : `Hello ${name}, we have sent the Google Drive file link for ${event}. Thank you so much for renting with KK Phone Rental!`;
      if(type==='prep') return `Hello ${name}, confirming your booking for ${event} on ${date} (pick-up time: ${pickup}).`;
      return `Hello ${name}, booking summary for ${event} on ${date} (pick-up time: ${pickup}).`;
    }
    if(type==='payment') return `สวัสดีค่ะ ${name} ยืนยันชำระค่าเช่างาน ${event} วันที่ ${date} โดยชำระเต็มจำนวนตอนรับเครื่องตามนัดนะคะ ร้านไม่เก็บมัดจำค่ะ`;
    if(type==='pickup') return `สวัสดีค่ะ ${name} ยืนยันนัดรับเครื่องสำหรับงาน ${event} วันที่ ${date} เวลา ${pickup} นะคะ`;
    if(type==='return') return `สวัสดีค่ะ ${name} หลังจบงาน ${event} รบกวนคืนเครื่องตามจุดนัดหมาย และรอแอดมินตรวจเครื่อง/เลนส์ก่อนปิดงานนะคะ`;
    if(type==='upload') return drive
      ? `สวัสดีค่ะ ${name} ไฟล์ภาพ/วิดีโองาน ${event} วันที่ ${date} อัปโหลดเรียบร้อยแล้วนะคะ:\n${drive}\nสามารถเปิดดูลิงก์ย้อนหลังผ่าน LINE ได้ที่ ${siteOrigin}/portal/\nรบกวนดาวน์โหลดภายใน 30 วันนะคะ (ระบบลบไฟล์อัตโนมัติหลัง 31 วัน) ขอบคุณที่ใช้บริการ KK Phone Rental ค่ะ`
      : `สวัสดีค่ะ ${name} แอดมินกำลังอัปโหลดไฟล์จากงาน ${event} วันที่ ${date} ให้นะคะ หากเสร็จแล้วจะส่งลิงก์ Google Drive ให้ค่ะ`;
    if(type==='close') return drive
      ? `สวัสดีค่ะ ${name} แอดมินส่งลิงก์ไฟล์งาน ${event} เรียบร้อยแล้วนะคะ:\n${drive}\nสามารถเปิดดูคิวและลิงก์ย้อนหลังผ่าน LINE ได้ที่ ${siteOrigin}/portal/\nรบกวนดาวน์โหลดภายใน 30 วันนะคะ (ระบบลบไฟล์อัตโนมัติหลัง 31 วัน) ขอบคุณมากค่ะ`
      : `สวัสดีค่ะ ${name} แอดมินส่งลิงก์ไฟล์งาน ${event} เรียบร้อยแล้วค่ะ ขอบคุณมากนะคะ`;
    if(type==='prep') return `สวัสดีค่ะ ${name} แอดมินขอยืนยัน booking งาน ${event} วันที่ ${date} เวลารับ ${pickup} นะคะ`;
    return `สวัสดีค่ะ ${name} ขอสรุป booking งาน ${event} วันที่ ${date} เวลารับ ${pickup} ค่ะ`;
  }
  function openBookingEdit(identity){
    const target=findBookingByIdentity(identity);
    state.editBookingId=target ? String(target.booking_id||"").trim() : "";
    const nav=$('.nav[data-tab="edit-booking"]');
    if(nav) nav.click();
    setTimeout(()=>{
      const form=$('#bookingEditForm');
      if(!form || !form.elements.row_number) return;
      form.elements.row_number.value=target ? String(target.row_number||"") : "";
      populateBookingEditForm();
      form.scrollIntoView({behavior:'smooth', block:'start'});
    },60);
  }
  function actionPriority(r){
    if(r.type==='payment') return {label:'P1', cls:'bad', title:'ต้องตามเงินก่อนส่งมอบ'};
    if(r.type==='return') return {label:'P1', cls:'bad', title:'เครื่องอยู่กับลูกค้า ต้องรับคืน/ตรวจ'};
    if(r.type==='data') return {label:'P2', cls:'warn', title:'ข้อมูลไม่ครบ ควรแก้ก่อนวันงาน'};
    if(r.type==='upload') return {label:'P2', cls:'warn', title:'ลูกค้าคืนเครื่องแล้ว ต้องอัปโหลดไฟล์'};
    if(r.type==='close') return {label:'P3', cls:'ok', title:'อัปโหลดแล้ว เหลือปิดงาน'};
    return {label:'P3', cls:'warn', title:'งานใกล้ถึง ควรเตรียมเครื่อง'};
  }
  function actionButtons(r){
    if(!r || !r.row_number) return r.ref ? `<button class="mini-btn" type="button" data-customer-key="${esc(r.ref)}">CRM</button>` : '-';
    const st=String(r.booking_status||'').toLowerCase();
    const buttons=[];
    buttons.push(`<button class="mini-btn" type="button" data-edit-booking-row="${esc(r.row_number)}">แก้</button>`);
    buttons.push(`<button class="mini-btn" type="button" data-customer-key="${esc(r.ref)}">CRM</button>`);
    if(['picked_up','returned','uploaded'].includes(st) && isUnpaidPayment(r.payment_status)) buttons.push(`<button class="mini-btn warn-soft" type="button" data-edit-booking-row="${esc(r.row_number)}">ตรวจยอดรับเงินจริง</button>`);
    if(['pending','confirmed'].includes(st)) buttons.push(`<button class="mini-btn" type="button" data-quick-action="prepared" data-row="${esc(r.row_number)}">เตรียมแล้ว</button>`);
    if(['prepared','picked_up'].includes(st) && bookingMissingRequiredAsset(r)) buttons.push(`<button class="mini-btn warn-soft" type="button" data-quick-action="assign_assets" data-row="${esc(r.row_number)}">จัด Asset</button>`);
    if(['pending','confirmed','prepared'].includes(st)) buttons.push(`<button class="mini-btn" type="button" data-quick-action="picked_up" data-row="${esc(r.row_number)}">รับแล้ว</button>`);
    if(st==='picked_up') buttons.push(`<button class="mini-btn" type="button" data-quick-action="returned" data-row="${esc(r.row_number)}">คืนแล้ว</button>`);
    if(st==='returned') buttons.push(`<button class="mini-btn" type="button" data-quick-action="uploaded" data-row="${esc(r.row_number)}">อัปโหลดแล้ว</button>`);
    if(st==='uploaded') buttons.push(`<button class="mini-btn" type="button" data-quick-action="completed" data-row="${esc(r.row_number)}">ปิดงาน</button>`);
    if(!['returned','uploaded','completed'].includes(st)) buttons.push(`<button class="mini-btn warn-soft" type="button" data-quick-action="no_show" data-row="${esc(r.row_number)}">No-show</button>`);
    buttons.push(`<span class="line-copy-pair" role="group" aria-label="คัดลอกข้อความ LINE">
      <button class="mini-btn" type="button" data-copy-line="${esc(r.type)}" data-lang="th" data-row="${esc(r.row_number)}" aria-label="คัดลอก LINE TH ภาษาไทย สำหรับ ${esc(r.title)}">คัดลอก LINE TH</button>
      <button class="mini-btn" type="button" data-copy-line="${esc(r.type)}" data-lang="en" data-row="${esc(r.row_number)}" aria-label="คัดลอก LINE EN ภาษาอังกฤษ สำหรับ ${esc(r.title)}">คัดลอก LINE EN</button>
    </span>`);
    return `<div class="inline-actions">${buttons.join('')}</div>`;
  }
  function lifecycleTimeline(bookings){
    if(!bookings || !bookings.length) return '<div class="empty-note">ยังไม่มี timeline</div>';
    return bookings.slice(0,12).map(b=>{
      const st=String(b.booking_status||'').toLowerCase();
      const cls=st==='cancelled'?'bad':(st==='returned'||st==='completed'||st==='uploaded'?'ok':(isUnpaidPayment(b.payment_status)?'warn':'info'));
      return `<div class="timeline-item ${cls}">
        <div class="timeline-dot"></div>
        <div class="timeline-main">
          <strong>${esc(fmtDate(b.event_date))} · ${esc(b.event_name||b.event_id||'')}</strong>
          <span>${esc(bookingLifecycleLabel(b.booking_status))} · ${esc(b.package_display||b.package_type||'-')} · รับ ${esc(fmtPickupTime(b.pickup_time)||'-')}</span>
          <small>Payment: ${esc(b.payment_status||'-')} · Phone: ${esc(b.phone_asset_id||'-')} · Lens: ${esc(b.lens_asset_id||'-')}</small>
        </div>
      </div>`;
    }).join('');
  }
  function setActiveCustomer(customerKey){
    state.selectedCustomerKey=String(customerKey||"");
    const switched=activateTab("customers",{scroll:false,writeHash:true});
    if(!switched) return;
    render({tab:"customers"});
    const detail=$("#customerDetailCard") || $("#tab-customers");
    if(detail){
      setTimeout(()=>detail.scrollIntoView({behavior:"smooth", block:"start"}), 40);
    }
  }
  function renderCustomerDetail(customerHistory){
    const detailName=$("#customerDetailName"), detailMeta=$("#customerDetailMeta"), checklist=$("#customerChecklist"), tableEl=$("#customerBookingsTable");
    const profile=$("#customerProfileSummary"), riskPanel=$("#customerRiskPanel"), timeline=$("#customerTimeline");
    if(!detailName || !checklist || !tableEl) return;
    const rows=customerHistory||[];
    let customer=rows.find(c=>String(c.customer_key)===String(state.selectedCustomerKey));
    if(!customer && rows.length){
      customer=rows[0];
      state.selectedCustomerKey=String(customer.customer_key||"");
    }
    if(!customer){
      detailName.textContent="ยังไม่มีประวัติลูกค้า";
      if(detailMeta) detailMeta.textContent="เมื่อมี booking ระบบจะแสดง Customer 360, trust score, timeline และรายการที่ต้องจัดการตรงนี้";
      checklist.innerHTML="";
      if(profile) profile.innerHTML='<div class="empty-note">ยังไม่มีข้อมูลลูกค้า</div>';
      if(riskPanel) riskPanel.innerHTML='';
      if(timeline) timeline.innerHTML='';
      table(tableEl,[{label:"ข้อมูล",render:()=>"ยังไม่มีข้อมูล"}],[]);
      return;
    }
    const bookings=customerBookings(customer);
    const analytics=customerAnalytics(customer, bookings);
    const trust=trustProfile(analytics);
    const issues=customerQualityIssues(customer, bookings, analytics);
    if(!crmArchiveReady()) issues.push({type:"warn",text:"ยังไม่ยืนยันประวัติ Archive · แสดงเฉพาะ Master ไม่ใช่ยอดตลอดอายุลูกค้า"});
    detailName.textContent=customer.customer_name || "ไม่ระบุชื่อ";
    if(detailMeta) detailMeta.textContent=[customer.customer_phone, customer.customer_contact].filter(Boolean).join(" / ") || "ไม่มีเบอร์หรือ LINE ในระบบ";
    if(profile){
      profile.innerHTML=`<div class="crm-profile-card">
        <div class="crm-avatar">${esc(String(customer.customer_name||'KK').slice(0,2).toUpperCase())}</div>
        <div class="crm-profile-main">
          <div class="crm-profile-line"><strong>${esc(customer.customer_name||'ไม่ระบุชื่อ')}</strong><span class="trust-badge ${esc(trust.cls)}">${esc(trust.level)} · ${esc(trust.score)}/100</span></div>
          <div class="crm-contact-line">${esc([customer.customer_phone,customer.customer_contact].filter(Boolean).join(' · ') || 'ยังไม่มีข้อมูลติดต่อ')}</div>
          <div class="crm-note-line">${esc(trust.note)}</div><div class="crm-note-line">${crmArchiveReady()?"Trust Score จาก Master + Archive ที่กระทบยอดแล้ว":"Trust Score จาก Master เท่านั้น · ประวัติย้อนหลังยังไม่ผ่านการกระทบยอด"}</div>
        </div>
      </div>`;
    }
    checklist.innerHTML=[
      [analytics.completed_count,crmArchiveReady()?"เช่าสำเร็จรวม":"เช่าสำเร็จใน Master"],
      [analytics.booking_count,crmArchiveReady()?"Booking รวม (ID ไม่ซ้ำ)":"Booking ใน Master (ID ไม่ซ้ำ)"],
      [analytics.active_count,"Active ตอนนี้"],
      [analytics.cancelled_count,"ยกเลิก"],
      [analytics.no_show_count,"ไม่มาตามนัด"],
      [money(analytics.total_revenue),"มูลค่าคิวที่นับในรายงาน"],
      [fmtDate(analytics.last_event_date)||"-","ล่าสุด"]
    ].map(s=>`<div class="card stat"><strong>${esc(s[0])}</strong><span>${esc(s[1])}</span></div>`).join('');
    if(riskPanel){
      riskPanel.innerHTML=`<div class="crm-risk-grid">
        ${issues.map(i=>`<div class="risk-chip ${esc(i.type)}">${esc(i.text)}</div>`).join('')}
      </div>`;
    }
    if(timeline){
      timeline.innerHTML=`<div class="section-title-row"><h3>Customer Timeline</h3><small>${crmArchiveReady()?"Master + Archive · แสดง 12 รายการล่าสุด":"เฉพาะ Master Booking ที่มี ID ไม่ซ้ำ · ไม่รวม Archive"}</small></div><div class="timeline">${lifecycleTimeline(bookings)}</div>`;
    }
    table(tableEl,[
      {label:"วันที่งาน",render:r=>esc(fmtDate(r.event_date))},
      {label:"งาน",render:r=>esc(r.event_name || r.event_id || "")},
      {label:"เวลารับ",render:r=>esc(fmtPickupTime(r.pickup_time) || "-")},
      {label:"แพ็กเกจ",render:r=>esc(r.package_display || r.package_type || r.template_id || "")},
      {label:"Asset",render:r=>esc([r.phone_asset_id,r.lens_asset_id].filter(Boolean).join(" / ") || "-")},
      {label:"Booking",render:r=>{ const st=String(r.booking_status||'').toLowerCase(); const cls=['cancelled','no_show'].includes(st)?'bad':(['returned','uploaded','completed'].includes(st)?'ok':'warn'); return `<span class="pill ${cls}">${esc(bookingLifecycleLabel(r.booking_status))}</span>`; }},
      {label:"Payment",render:r=>`<span class="pill ${String(r.payment_status).toLowerCase()==='paid'?'ok':'bad'}">${esc(r.payment_status||'')}</span>`},
      {label:"รับแล้ว",render:r=>esc(money(r.amount_received||0))},
      {label:"Action",render:r=>r.archived?'<span class="pill">Archive · อ่านอย่างเดียว</span>':`<div class="inline-actions"><button class="mini-btn" type="button" data-edit-booking-row="${esc(r.row_number||'')}">แก้</button><button class="mini-btn" type="button" data-copy-line="summary" data-row="${esc(r.row_number||'')}">LINE</button></div>`}
    ], bookings);
  }


  function normalizeBookingStatus(status){
    return String(status||"").toLowerCase().trim();
  }
  function isRevenueBooking(b){
    const st=normalizeBookingStatus(b && b.booking_status);
    const pay=String(b && b.payment_status || "").toLowerCase().trim();
    if(["cancelled","no_show"].includes(st) || pay==="refunded") return false;
    if(["picked_up","returned","uploaded","completed"].includes(st)) return true;
    return toNum(b && b.amount_received)>0;
  }
  function reportDateRange(){
    const now=startOfToday();
    let start=null, end=null, label="ข้อมูลทั้งหมด";
    const range=state.reportRange||"all";
    if(range==="this_month"){
      start=new Date(now.getFullYear(), now.getMonth(), 1);
      end=new Date(now.getFullYear(), now.getMonth()+1, 0);
      label="เดือนนี้";
    }else if(range==="next_30"){
      start=new Date(now); end=new Date(now); end.setDate(end.getDate()+30); label="30 วันข้างหน้า";
    }else if(range==="last_90"){
      start=new Date(now); start.setDate(start.getDate()-90); end=new Date(now); label="ย้อนหลัง 90 วัน";
    }else if(range==="custom"){
      start=parseLocalDate(state.reportStart); end=parseLocalDate(state.reportEnd); label="กำหนดเอง";
    }
    if(start) start.setHours(0,0,0,0);
    if(end) end.setHours(23,59,59,999);
    return {start,end,label};
  }
  function bookingInReportRange(b){
    const r=reportDateRange();
    const d=parseLocalDate(b && b.event_date);
    if(!d) return false;
    if(r.start && d.getTime()<r.start.getTime()) return false;
    if(r.end && d.getTime()>r.end.getTime()) return false;
    return true;
  }
  function bookingIncludedInReport(b){
    const st=normalizeBookingStatus(b && b.booking_status);
    if(!bookingInReportRange(b)) return false;
    if(state.reportStatusMode==="completed_only") return st==="completed";
    if(state.reportStatusMode==="all_non_cancelled") return !["cancelled","no_show"].includes(st);
    return isRevenueBooking(b);
  }
  function groupAdd(map, key, seed, amount){
    const id=String(key||"-");
    if(!map.has(id)) map.set(id, Object.assign({key:id, bookings:0, revenue:0, paid:0, unpaid:0, completed:0, active:0}, seed||{}));
    const row=map.get(id);
    row.bookings += 1;
    row.revenue += amount || 0;
    return row;
  }
  function buildReportModel(data){
    const d=data||{};
    const bookings=(d.bookings||[]).filter(bookingIncludedInReport);
    const allInRange=(d.bookings||[]).filter(bookingInReportRange).filter(b=>!["cancelled","no_show"].includes(normalizeBookingStatus(b.booking_status)));
    const eventMap=new Map(), packageMap=new Map(), assetMap=new Map(), customerMap=new Map();
    let totalRevenue=0, paidCount=0, unpaidCount=0, completedCount=0, activeCount=0;
    bookings.forEach(b=>{
      const amount=toNum(b.amount_received);
      totalRevenue += amount;
      const payment=String(b.payment_status||"").toLowerCase().trim();
      const st=normalizeBookingStatus(b.booking_status);
      if(payment==="paid") paidCount += 1; else unpaidCount += 1;
      if(st==="completed") completedCount += 1;
      if(["pending","confirmed","prepared","picked_up","returned","uploaded"].includes(st)) activeCount += 1;
      const ev=groupAdd(eventMap, b.event_id || b.event_name, {event_id:b.event_id||"", event_name:b.event_name||b.event_id||"", event_date:b.event_date||""}, amount);
      if(payment==="paid") ev.paid += 1; else ev.unpaid += 1;
      const pkg=groupAdd(packageMap, b.package_display || b.package_type, {package_display:b.package_display||b.package_type||"-", package_type:b.package_type||""}, amount);
      if(payment==="paid") pkg.paid += 1; else pkg.unpaid += 1;
      [[b.phone_asset_id,b.phone_model_display,"phone"],[b.lens_asset_id,b.lens_model_display,"lens"]].forEach(([assetId,label,type])=>{
        if(!assetId) return;
        const a=groupAdd(assetMap, assetId, {asset_id:assetId, asset_type:type, model_display:label||assetId}, amount);
        a.last_event_date = !a.last_event_date || dateValue(b.event_date)>dateValue(a.last_event_date) ? b.event_date : a.last_event_date;
        a.last_customer = dateValue(b.event_date)>=dateValue(a.last_event_date||b.event_date) ? (b.customer_name||"") : a.last_customer;
      });
      const ck=bookingCustomerKey(b) || b.customer_name || b.customer_phone || "-";
      const c=groupAdd(customerMap, ck, {customer_key:ck, customer_name:b.customer_name||"-", contact:[b.customer_contact,b.customer_phone].filter(Boolean).join(" / ")}, amount);
      c.last_event_date = !c.last_event_date || dateValue(b.event_date)>dateValue(c.last_event_date) ? b.event_date : c.last_event_date;
      c.last_event_name = dateValue(b.event_date)>=dateValue(c.last_event_date||b.event_date) ? (b.event_name||"") : c.last_event_name;
    });
    const events=[...eventMap.values()].sort((a,b)=>b.revenue-a.revenue || b.bookings-a.bookings || dateValue(b.event_date)-dateValue(a.event_date));
    const packages=[...packageMap.values()].sort((a,b)=>b.revenue-a.revenue || b.bookings-a.bookings);
    const assets=[...assetMap.values()].sort((a,b)=>b.bookings-a.bookings || b.revenue-a.revenue);
    const customers=[...customerMap.values()].sort((a,b)=>b.revenue-a.revenue || b.bookings-a.bookings);
    const repeatCustomers=customers.filter(c=>c.bookings>=2).length;
    const avgRevenue=bookings.length ? totalRevenue/bookings.length : 0;
    const assetsAvailable=(d.assets||[]).filter(a=>a.rentable!==false && String(a.status||"").toLowerCase()!=="inactive").length;
    const utilizedAssets=assets.length;
    const utilizationRate=assetsAvailable ? Math.round((utilizedAssets/assetsAvailable)*100) : 0;
    return {bookings, allInRange, events, packages, assets, customers, totalRevenue, paidCount, unpaidCount, completedCount, activeCount, repeatCustomers, avgRevenue, assetsAvailable, utilizedAssets, utilizationRate};
  }
  function reportInsightRows(model, data){
    const d=data||{};
    const rows=[];
    const overduePayments=(d.bookings||[]).filter(b=>bookingInReportRange(b) && isUnpaidPayment(b.payment_status) && !isClosedBookingStatus(b.booking_status)).length;
    const missingPickup=(d.bookings||[]).filter(b=>bookingInReportRange(b) && !String(b.pickup_time||"").trim() && !isClosedBookingStatus(b.booking_status)).length;
    const topEvent=model.events[0];
    const topAsset=model.assets[0];
    const topPackage=model.packages[0];
    if(topEvent) rows.push({level:"ok", title:"งานที่สร้างรายรับสูงสุด", detail:`${topEvent.event_name} · ${money(topEvent.revenue)} บาท · ${topEvent.bookings} booking`});
    if(topPackage) rows.push({level:"ok", title:"แพ็กเกจที่ทำเงินดีที่สุด", detail:`${topPackage.package_display} · ${money(topPackage.revenue)} บาท · ${topPackage.bookings} booking`});
    if(topAsset) rows.push({level:"ok", title:"Asset ที่ถูกใช้งานสูงสุด", detail:`${topAsset.asset_id} · ${topAsset.bookings} ครั้ง · รายรับเกี่ยวข้อง ${money(topAsset.revenue)} บาท`});
    if(overduePayments) rows.push({level:"bad", title:"ยังมีรายการต้องตามเงิน", detail:`พบ ${overduePayments} booking ที่ยังไม่ paid/refunded และยังไม่ปิดงาน`});
    if(missingPickup) rows.push({level:"info", title:"เวลารับเครื่องยัง TBD", detail:`พบ ${missingPickup} booking ในช่วงรายงานที่ยังไม่ยืนยันเวลารับ ซึ่งเว้นว่างได้ตาม policy; ระบบกันคิวแบบ conservative อยู่แล้ว และค่อยใส่เวลาเมื่อยืนยันกับลูกค้า`});
    if(model.utilizationRate>=80) rows.push({level:"ok", title:"Asset utilization สูง", detail:`ใช้ asset ${model.utilizedAssets}/${model.assetsAvailable} รายการในช่วงรายงาน (${model.utilizationRate}%) อาจเริ่มดูความคุ้มค่าการซื้อเพิ่ม`});
    if(model.repeatCustomers) rows.push({level:"ok", title:"มีลูกค้าเช่าซ้ำ", detail:`พบลูกค้าเช่าซ้ำ ${model.repeatCustomers} ราย ควรใช้ VIP/Good Customer badge ทำโปรกลับมาเช่าอีก`});
    if(!rows.length) rows.push({level:"warn", title:"ยังไม่มีข้อมูลพอสำหรับ Insight", detail:"เลือกช่วงข้อมูลอื่น หรือเพิ่ม booking ที่มีจำนวนเงินรับแล้วเพื่อให้รายงานมีความหมายมากขึ้น"});
    return rows;
  }
  function renderReports(data){
    const model=buildReportModel(data||{});
    const r=reportDateRange();
    const scopeParts=[r.label];
    if(r.start) scopeParts.push(fmtDate(r.start));
    if(r.end) scopeParts.push("ถึง "+fmtDate(r.end));
    if($("#reportScopeLabel")) $("#reportScopeLabel").textContent=scopeParts.join(" · ");
    if($("#reportKpis")){
      $("#reportKpis").innerHTML=[
        `<div><strong>${esc(money(model.totalRevenue))}</strong><span>ยอดรับจริง</span></div>`,
        `<div><strong>${esc(model.bookings.length)}</strong><span>Booking ที่นับรายงาน</span></div>`,
        `<div><strong>${esc(model.completedCount)}</strong><span>Completed</span></div>`,
        `<div><strong>${esc(model.repeatCustomers)}</strong><span>ลูกค้าเช่าซ้ำ</span></div>`,
        `<div><strong>${esc(model.utilizationRate)}%</strong><span>Asset utilization</span></div>`,
        `<div><strong>${esc(money(Math.round(model.avgRevenue)))}</strong><span>รายรับเฉลี่ย / booking</span></div>`
      ].join("");
    }
    if($("#eventPerformanceCount")) $("#eventPerformanceCount").textContent=model.events.length+" งาน";
    table($("#eventPerformanceTable"),[
      {label:"งาน",render:x=>`<strong>${esc(x.event_name)}</strong><br><small>${esc(fmtDate(x.event_date))}</small>`},
      {label:"Booking",render:x=>esc(x.bookings)},
      {label:"Paid/Unpaid",render:x=>esc(`${x.paid}/${x.unpaid}`)},
      {label:"ยอดรับ",render:x=>esc(money(x.revenue))}
    ], model.events.slice(0,50));
    if($("#packagePerformanceCount")) $("#packagePerformanceCount").textContent=model.packages.length+" แพ็กเกจ";
    table($("#packagePerformanceTable"),[
      {label:"แพ็กเกจ",render:x=>esc(x.package_display)},
      {label:"Booking",render:x=>esc(x.bookings)},
      {label:"Paid/Unpaid",render:x=>esc(`${x.paid}/${x.unpaid}`)},
      {label:"ยอดรับ",render:x=>esc(money(x.revenue))}
    ], model.packages.slice(0,50));
    if($("#assetUtilizationCount")) $("#assetUtilizationCount").textContent=model.assets.length+" asset ถูกใช้";
    table($("#assetUtilizationTable"),[
      {label:"Asset",render:x=>`<strong>${esc(x.asset_id)}</strong><br><small>${esc(x.model_display||x.asset_type)}</small>`},
      {label:"ใช้",render:x=>esc(x.bookings+" ครั้ง")},
      {label:"ล่าสุด",render:x=>esc(fmtDate(x.last_event_date))},
      {label:"ยอดรับเกี่ยวข้อง",render:x=>esc(money(x.revenue))}
    ], model.assets.slice(0,80));
    if($("#customerPerformanceCount")) $("#customerPerformanceCount").textContent=model.customers.length+" ลูกค้า";
    table($("#customerPerformanceTable"),[
      {label:"ลูกค้า",render:x=>`<strong>${esc(x.customer_name)}</strong><br><small>${esc(x.contact||'-')}</small>`},
      {label:"เช่า",render:x=>esc(x.bookings+" ครั้ง")},
      {label:"ล่าสุด",render:x=>esc(fmtDate(x.last_event_date))},
      {label:"ยอดรับ",render:x=>esc(money(x.revenue))}
    ], model.customers.slice(0,80));
    const insights=reportInsightRows(model, data||{});
    if($("#insightCount")) $("#insightCount").textContent=insights.length+" insight";
    const box=$("#reportInsights");
    if(box){
      box.innerHTML=insights.map(x=>`<div class="insight-item ${esc(x.level)}"><strong>${esc(x.title)}</strong><span>${esc(x.detail)}</span></div>`).join("");
    }
  }

  function rentalPercent(value){
    const n=Number(value||0);
    return (n*100).toLocaleString("th-TH",{minimumFractionDigits:1,maximumFractionDigits:1})+"%";
  }
  function rentalBarList(el, rows, labelKey, valueKey){
    if(!el) return;
    const list=Array.isArray(rows)?rows:[];
    if(!list.length){ el.innerHTML='<div class="muted">ยังไม่มีข้อมูล</div>'; return; }
    const max=Math.max(1,...list.map(r=>Number(r[valueKey]||0)));
    el.innerHTML=list.map(r=>{
      const value=Number(r[valueKey]||0);
      const width=Math.max(1,(value/max)*100);
      return `<div class="rental-bar-row"><div class="rental-bar-label" title="${esc(r[labelKey]||'-')}">${esc(r[labelKey]||'-')}</div><div class="rental-bar-track"><div class="rental-bar-fill" style="width:${width}%"></div></div><div class="rental-bar-value">${esc(value)}</div></div>`;
    }).join("");
  }
  function renderRentalAnalytics(){
    const status=$("#rentalAnalyticsStatus");
    if(state.rentalAnalyticsLoading){ if(status){ status.className="rental-analytics-status"; status.textContent="กำลังโหลด Rental Analytics..."; } return; }
    if(state.rentalAnalyticsError){
      if(status){ status.className="rental-analytics-status bad"; status.textContent="Rental Analytics โหลดไม่สำเร็จ: "+state.rentalAnalyticsError+" · ส่วนอื่นของ DCRM ยังใช้งานได้ตามปกติ"; }
      return;
    }
    const d=state.rentalAnalytics;
    if(!d){ if(status) status.textContent="ยังไม่ได้โหลด Rental Analytics"; return; }
    const m=d.metrics||{};
    if(status){ status.className="rental-analytics-status ok"; status.textContent=`อัปเดตแล้ว · ${d.generated_at?new Date(d.generated_at).toLocaleString("th-TH"):""} · Analytics เป็น Read-only`; }
    const kpis=$("#rentalAnalyticsKpis");
    if(kpis){
      kpis.innerHTML=[
        [m.unique_customers||0,"ลูกค้าไม่ซ้ำ"],
        [m.reportable_bookings??m.non_cancelled_bookings??0,"คิวที่นับในรายงาน"],
        [m.completed_bookings||0,"Completed"],
        [m.active_bookings||0,"Active"],
        [m.repeat_customers||0,"ลูกค้าเช่าซ้ำ"],
        [Number(m.avg_bookings_per_customer||0).toLocaleString("th-TH",{minimumFractionDigits:2,maximumFractionDigits:2}),"เฉลี่ยครั้ง / ลูกค้า"],
        [money(m.actual_revenue||0)+"฿","รายรับจริง · งานปิดแล้ว"],
        [money(m.future_revenue||0)+"฿","รายรับในอนาคต · Booking"],
        [money(m.forecast_revenue||0)+"฿","คาดการณ์รายรับรวม"],
        [rentalPercent(m.cancellation_rate||0),"Cancellation Rate"],
        [rentalPercent(m.repeat_customer_rate||0),"Repeat Customer Rate"],
        [rentalPercent(m.affiliation_coverage_rate||0),"Affiliation Coverage"]
      ].map(x=>`<div><strong>${esc(x[0])}</strong><span>${esc(x[1])}</span></div>`).join("");
    }
    const snap=$("#rentalAnalyticsSnapshot");
    if(snap){
      const peak=d.peak_month ? `${d.peak_month.month} · ${d.peak_month.customers} คน` : "—";
      const topEvent=d.top_event ? `${d.top_event.event_name} · ${d.top_event.customers} คน` : "—";
      const topOrg=d.top_affiliation ? `${d.top_affiliation.affiliation} · ${d.top_affiliation.customers} คน` : "—";
      const range=d.range && d.range.start ? `${d.range.start} → ${d.range.end}` : "—";
      snap.innerHTML=[['เดือนพีค',peak],['งานอันดับ 1',topEvent],['ค่าย/สังกัดอันดับ 1',topOrg],['ช่วงข้อมูล',range]].map(x=>`<div><span>${esc(x[0])}</span><strong>${esc(x[1])}</strong></div>`).join("");
    }
    rentalBarList($("#rentalMonthlyBars"),(d.monthly||[]).slice().sort((a,b)=>String(a.month).localeCompare(String(b.month))),"month","customers");
    rentalBarList($("#rentalOrganizerBars"),(d.affiliation_mix||[]).filter(x=>x.affiliation!=="ยังไม่ระบุ / Unknown").slice(0,10),"affiliation","customers");
    rentalBarList($("#rentalPackageBars"),(d.package_mix||[]).slice(0,10),"package_type","bookings");
    rentalBarList($("#rentalStatusBars"),(d.status_mix||[]).slice(0,10),"status","bookings");
    const coverage=$("#rentalOrganizerCoverage");
    if(coverage) coverage.textContent=`ระบุได้ ${rentalPercent(m.affiliation_coverage_rate||0)} · Unknown ${m.affiliation_unknown_bookings||0} คิว`;
    table($("#rentalTopEventsTable"),[
      {label:"งาน",render:r=>`<strong>${esc(r.event_name||'-')}</strong><br><small>${esc(r.affiliation||'ยังไม่ระบุ / Unknown')}</small>`},
      {label:"ลูกค้า",render:r=>esc(r.customers||0)},
      {label:"Booking",render:r=>esc(r.bookings||0)},
      {label:"คาดการณ์รวม",render:r=>esc(money(r.forecast_revenue??r.amount_received??0))+"฿"}
    ],(d.top_events||[]).slice(0,15));
    table($("#rentalOrganizerTable"),[
      {label:"ค่าย / สังกัดศิลปิน",render:r=>`<strong>${esc(r.affiliation||'-')}</strong><br><small>${esc(r.mapping_summary||'')}</small>`},
      {label:"ลูกค้า",render:r=>esc(r.customers||0)},
      {label:"Booking",render:r=>esc(r.bookings||0)},
      {label:"งาน",render:r=>esc(r.events||0)},
      {label:"คาดการณ์รวม",render:r=>esc(money(r.forecast_revenue??r.amount_received??0))+"฿"}
    ],(d.affiliation_mix||[]).filter(r=>r.affiliation!=="ยังไม่ระบุ / Unknown").slice(0,20));
    const q=$("#rentalAnalyticsQuality");
    if(q){
      const notes=Array.isArray(d.definitions)?d.definitions:[];
      q.innerHTML=notes.map((text,i)=>`<div class="insight-item ${i===0?'ok':''}"><strong>${i===0?'หลักการนับ':'หมายเหตุ '+i}</strong><span>${esc(text)}</span></div>`).join("");
    }
    renderCapexRoiCard(m);
  }
  const CAPEX_BASELINE_THB = 200470;
  function renderCapexRoiCard(m){
    const body=$("#rentalCapexRoiBody"), badge=$("#rentalCapexBadge");
    if(!body) return;
    const actual=toNum(m && m.actual_revenue);
    const forecast=toNum(m && m.forecast_revenue);
    const actualPct=CAPEX_BASELINE_THB>0 ? Math.min(100,(actual/CAPEX_BASELINE_THB)*100) : 0;
    const forecastPct=CAPEX_BASELINE_THB>0 ? Math.min(100,(forecast/CAPEX_BASELINE_THB)*100) : 0;
    const remActual=Math.max(0, CAPEX_BASELINE_THB - actual);
    const remForecast=Math.max(0, CAPEX_BASELINE_THB - forecast);
    if(badge) badge.textContent=`คืนทุนแล้ว ${actualPct.toFixed(1)}% (Actual)`;
    body.innerHTML=`
      <div class="capex-roi-grid">
        <div class="capex-roi-metric"><strong>${esc(money(CAPEX_BASELINE_THB))}฿</strong><span>ต้นทุนอุปกรณ์รวม 6 ชุด (21_Asset_Investment)</span></div>
        <div class="capex-roi-metric"><strong>${esc(money(actual))}฿ (${actualPct.toFixed(1)}%)</strong><span>รายรับจริง · งาน Completed</span></div>
        <div class="capex-roi-metric"><strong>${esc(money(remActual))}฿</strong><span>คงเหลือถึงจุดคุ้มทุน (จากรายรับจริง)</span></div>
        <div class="capex-roi-metric"><strong>${esc(money(forecast))}฿ (${forecastPct.toFixed(1)}%)</strong><span>คาดการณ์รวม · เหลือ ${esc(money(remForecast))}฿</span></div>
      </div>
      <div class="capex-roi-track" role="progressbar" aria-valuenow="${actualPct.toFixed(1)}" aria-valuemin="0" aria-valuemax="100" aria-label="ความคืบหน้าการคืนทุน">
        <div class="capex-roi-fill-forecast" style="width:${forecastPct.toFixed(1)}%"></div>
        <div class="capex-roi-fill-actual" style="width:${actualPct.toFixed(1)}%"></div>
      </div>
      <div class="capex-roi-legend">
        <span>🟢 Actual Payback: ${actualPct.toFixed(1)}%</span>
        <span>🔵 Forecast (รวม Active): ${forecastPct.toFixed(1)}%</span>
        <span>หมายเหตุ: เทียบรายรับค่าเช่าขั้นต้นกับ CAPEX อุปกรณ์ 6 ชุดหลัก (ไม่หักค่าใช้จ่ายหน้างาน และไม่รวมยอดขาย PHONE-002 ฿28,700)</span>
      </div>`;
  }
  async function rentalAnalyticsApi(){
    const res=await fetch("/api/kk-rental-dashboard",{
      method:"POST",
      headers:{"Content-Type":"application/json","X-Admin-Pin":state.pin},
      body:JSON.stringify({})
    });
    const data=await res.json().catch(()=>({ok:false,error:"Invalid Rental Analytics response"}));
    if(!data.ok) throw new Error(data.error||"Rental Analytics request failed");
    return data.data||{};
  }
  async function loadRentalAnalytics(){
    if(!state.pin || state.rentalAnalyticsLoading) return;
    const snapshot=state.data, pin=state.pin;
    if(!snapshot || snapshotState.stale) return;
    state.rentalAnalyticsLoading=true;
    state.rentalAnalyticsError="";
    renderRentalAnalytics();
    try{
      const data=await rentalAnalyticsApi();
      if(state.data===snapshot && state.pin===pin && !snapshotState.stale){
        state.rentalAnalytics=data;
        state.rentalAnalyticsSnapshot=snapshot;
      }
    }catch(err){
      if(state.data===snapshot && state.pin===pin){
        state.rentalAnalyticsError=err && err.message ? err.message : String(err);
      }
    }finally{
      state.rentalAnalyticsLoading=false;
      renderRentalAnalytics();
      if(state.data && state.data!==snapshot && !snapshotState.stale && activeTabId()==="reports") void loadRentalAnalytics();
    }
  }

  function startOfToday(){
    const d=parseLocalDate(KKSnapshotHealth.bangkokDay());
    d.setHours(0,0,0,0);
    return d;
  }
  function isTodayOrFuture(v){
    const d=parseLocalDate(v);
    if(!d) return false;
    d.setHours(0,0,0,0);
    return d.getTime()>=startOfToday().getTime();
  }
  function bookingLabel(b){
    return `${fmtDate(b.event_date)} · ${b.event_name||b.event_id||''} · ${b.customer_name||'-'} · ${b.booking_status||''}`;
  }
  function toNum(v){
    if(v===null || v===undefined || v==='') return 0;
    const n=Number(String(v).replace(/,/g,'').trim());
    return Number.isFinite(n) ? n : 0;
  }
  function isEventOpen(e){
    return String(e && e.status || '').toLowerCase().trim() === 'open';
  }
  function isActiveEvent(e){
    // Admin operational dropdowns should only show events that are actually open and active on web.
    return !!e && isEventOpen(e) && e.active_on_web !== false;
  }
  function findEventById(eventId){
    const id=String(eventId||'').trim();
    return ((state.data||{}).events||[]).find(e=>String(e.event_id||'').trim()===id) || null;
  }
  function findPackageByTemplateId(templateId){
    const id=String(templateId||'').trim();
    return ((state.data||{}).packages||[]).find(p=>String(p.template_id||'').trim()===id) || null;
  }
  function isWebPackageBookable(p){
    const st=String(p && p.package_status || '').toLowerCase().trim();
    return !!p && (st==='available' || st==='open') && toNum(p.available_count)>0 && toNum(p.price)>0;
  }
  function webPackagesForEvent(eventId){
    const d=state.data||{};
    const id=String(eventId||'').trim();
    return (d.web_packages||[]).filter(p=>String(p.event_id||'').trim()===id);
  }
  function packageVisibilityState(eventId){
    const id=String(eventId||'').trim();
    if(!id) return {kind:"none",total:0,hidden:0,visible:0};
    const rows=webPackagesForEvent(id);
    if(!rows.length) return {kind:"unknown",total:0,hidden:0,visible:0};
    const hidden=rows.filter(p=>{
      const st=String(p&&p.package_status||"").toLowerCase().trim();
      return st==="hidden" || st==="hide";
    }).length;
    const total=rows.length;
    const visible=total-hidden;
    return {
      kind:hidden===total ? "hidden" : (hidden===0 ? "visible" : "mixed"),
      total,
      hidden,
      visible
    };
  }
  function packageVisibilityLabel(stateInfo){
    const s=stateInfo||{kind:"unknown",total:0,hidden:0,visible:0};
    if(s.kind==="hidden") return {tone:"ok",icon:"🟢",text:`ซ่อนแล้วทุกแพ็กเกจ · ${s.hidden}/${s.total}`};
    if(s.kind==="mixed") return {tone:"warn",icon:"🟡",text:`ซ่อนบางส่วน · ${s.hidden}/${s.total}`};
    if(s.kind==="visible") return {tone:"bad",icon:"🔴",text:`ยังมีแพ็กเกจแสดง · ${s.visible}/${s.total}`};
    if(s.kind==="none") return {tone:"",icon:"⚪",text:"เลือกงานก่อน"};
    return {tone:"",icon:"⚪",text:"ยังไม่มีข้อมูล Web Package"};
  }
  function renderEventPackageVisibilityStatus(eventId){
    const box=$("#eventPackageVisibilityStatus");
    const form=$("#eventPriceOverrideForm");
    if(!box || !form) return;
    const info=packageVisibilityState(eventId);
    const label=packageVisibilityLabel(info);
    box.innerHTML=`<span class="pill ${label.tone}">${label.icon} ${esc(label.text)}</span><small>${
      info.kind==="hidden" ? "กดซ่อนซ้ำไม่ได้แล้ว · เปิดกลับได้ด้วยปุ่มเปิดทุกแพ็กเกจ" :
      info.kind==="mixed" ? `ยังเหลือแพ็กเกจแสดงอยู่ ${info.visible} รายการ` :
      info.kind==="visible" ? "ยังไม่ได้ซ่อนแพ็กเกจของงานนี้" :
      "ระบบจะเช็กจาก 09_Web_Packages หลังเลือกงาน"
    }</small>`;
    const hideBtn=form.querySelector('[data-bulk-event-visibility="hide"]');
    const showBtn=form.querySelector('[data-bulk-event-visibility="show"]');
    const inheritBtn=form.querySelector('[data-bulk-event-visibility="inherit"]');
    if(hideBtn){
      hideBtn.disabled=info.kind==="none" || info.kind==="hidden";
      hideBtn.textContent=info.kind==="hidden" ? "ซ่อนแล้ว ✓" : "ซ่อนทุกแพ็กเกจ";
    }
    if(showBtn){
      showBtn.disabled=info.kind==="none" || info.kind==="visible";
      showBtn.textContent=info.kind==="visible" ? "เปิดอยู่แล้ว ✓" : "เปิดทุกแพ็กเกจ";
    }
    if(inheritBtn) inheritBtn.disabled=info.kind==="none";
  }
  function eventVisibilityPayload(eventId,nextActive){
    const payload={event_id:String(eventId||'').trim(),active_on_web:nextActive===true};
    if(nextActive===true) payload.visibility_owner_intent='explicit_owner_reopen';
    return payload;
  }
  function renderEventVisibilityControl(eventId){
    const form=$("#eventPriceOverrideForm");
    const btn=$("#eventVisibilityToggleBtn");
    if(!form || !btn) return;
    const event=findEventById(eventId);
    if(!event){
      btn.disabled=true;
      btn.textContent="เลือกงานก่อน";
      btn.className="btn danger-soft";
      return;
    }
    const hidden=event.active_on_web===false;
    btn.disabled=false;
    btn.textContent=hidden ? "เปิดงานบนหน้าบ้าน" : "ซ่อนงานจากหน้าบ้าน";
    btn.className=hidden ? "btn secondary" : "btn danger-soft";
    btn.dataset.nextActive=hidden ? "true" : "false";
  }
  function webReadyForEvent(eventId){
    const id=String(eventId||"").trim();
    return (((state.data||{}).web_ready)||[]).find(r=>String(r.event_id||"").trim()===id) || null;
  }
  function eventMonthKey(v){
    const d=parseLocalDate(v);
    if(!d) return "";
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}`;
  }
  function eventMonthLabel(key){
    if(key==="all") return "ทุกเดือน";
    const m=String(key||"").match(/^(\d{4})-(\d{2})$/);
    if(!m) return key||"ทุกเดือน";
    return new Date(Number(m[1]),Number(m[2])-1,1).toLocaleDateString("th-TH",{month:"long",year:"numeric"});
  }
  function eventDayKey(v){
    const d=parseLocalDate(v);
    if(!d) return "";
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
  }
  function eventDateDisplay(v){
    const d=parseLocalDate(v);
    if(!d) return fmtDate(v);
    return `${d.toLocaleDateString("th-TH",{day:"numeric",month:"short"})} · ${d.toLocaleDateString("th-TH",{weekday:"short"})}`;
  }
  function webReadyForEvent(eventId){
    const id=String(eventId||"").trim();
    return (((state.data||{}).web_ready)||[]).find(r=>String(r.event_id||"").trim()===id) || null;
  }
  function effectiveStorefrontState(event,web){
    if(!event) return {kind:"blocked_event",tone:"bad",icon:"⚠️",label:"ไม่พบ Event"};
    if(event.active_on_web===false) return {kind:"owner_hidden",tone:"bad",icon:"⛔",label:"เจ้าของซ่อน"};
    const health=String(event.data_health||"").trim().toUpperCase();
    if(health && health!=="OK") return {kind:"blocked_health",tone:"bad",icon:"⚠️",label:"Data Health"};
    if(!web) return {kind:"blocked_web",tone:"bad",icon:"⚠️",label:"ไม่มี Web Ready"};
    const poster=String(web.poster_image_url||"").trim();
    if(!poster) return {kind:"blocked_poster",tone:"bad",icon:"⚠️",label:"ไม่มี Poster"};
    const action=String(web.action_for_web||"").trim().toLowerCase();
    if(!action || action==="hide") return {kind:"blocked_web",tone:"bad",icon:"⚠️",label:action==="hide"?"Web Ready = hide":"Web Ready ไม่พร้อม"};
    return {kind:"visible",tone:"ok",icon:"👁",label:"แสดงจริง"};
  }
  function eventControlRows(){
    const events=((state.data||{}).events||[])
      .filter(e=>isEventOpen(e) && isTodayOrFuture(e.event_date))
      .slice()
      .sort(compareEventsByDateAsc);
    return events.map(event=>{
      const id=String(event.event_id||"").trim();
      const pkg=packageVisibilityState(id);
      const web=webReadyForEvent(id);
      const phones=toNum(web&&web.available_phone_count);
      const lenses=toNum(web&&web.available_lens_count);
      const full=(phones<=0 && lenses<=0) || String(web&&web.action_for_web||"").toLowerCase()==="show_full";
      const posterUrl=String(web&&web.poster_image_url||"").trim();
      const sourcePoster=String(event.poster_url||"").trim();
      const effective=effectiveStorefrontState(event,web);
      return {
        event_id:id,event_name:event.event_name||id,event_date:event.event_date,venue:event.venue||"",
        month_key:eventMonthKey(event.event_date),day_key:eventDayKey(event.event_date),
        event_hidden:event.active_on_web===false,effective,pkg,phones,lenses,full,
        poster_url:posterUrl,source_poster_url:sourcePoster,
        poster_state:posterUrl ? "web_ready" : (sourcePoster ? "source_only" : "missing"),
        needs_action:pkg.kind==="mixed" || pkg.kind==="unknown" || String(effective.kind).startsWith("blocked_")
      };
    });
  }
  function eventControlMonths(rows){
    const counts=new Map();
    (rows||[]).forEach(r=>{ if(r.month_key) counts.set(r.month_key,(counts.get(r.month_key)||0)+1); });
    return [...counts.entries()].sort((a,b)=>a[0].localeCompare(b[0]));
  }
  function ensureEventControlMonth(rows){
    const months=eventControlMonths(rows).map(x=>x[0]);
    if(state.eventControlMonth==="all") return months;
    if(state.eventControlMonth && months.includes(state.eventControlMonth)) return months;
    const current=eventMonthKey(startOfToday());
    state.eventControlMonth=months.includes(current) ? current : (months[0]||"all");
    safeSessionSet("kk_admin_event_control_month",state.eventControlMonth);
    return months;
  }
  function syncEventControlMonthSelect(allRows){
    const sel=$("#eventControlMonth");
    if(!sel) return;
    const months=ensureEventControlMonth(allRows);
    const counts=new Map(eventControlMonths(allRows));
    sel.innerHTML='<option value="all">ทุกเดือน ('+allRows.length+')</option>'+
      months.map(key=>opt(key,`${eventMonthLabel(key)} (${counts.get(key)||0})`)).join("");
    sel.value=state.eventControlMonth||"all";
  }
  function scopedEventControlRows(){
    const all=eventControlRows();
    ensureEventControlMonth(all);
    const q=String(state.eventControlSearch||"").trim().toLocaleLowerCase("th-TH");
    return all.filter(r=>{
      if(state.eventControlMonth && state.eventControlMonth!=="all" && r.month_key!==state.eventControlMonth) return false;
      if(q && ![r.event_name,r.venue,r.event_id].join(" ").toLocaleLowerCase("th-TH").includes(q)) return false;
      return true;
    });
  }
  function eventControlAttentionRank(r){
    if(String(r.effective&&r.effective.kind||"").startsWith("blocked_")) return 0;
    if(r.pkg.kind==="unknown") return 1;
    if(r.pkg.kind==="mixed") return 2;
    if(r.pkg.kind==="visible") return 3;
    return 4;
  }
  function filteredEventControlRows(){
    const filter=state.eventControlFilter||"needs_action";
    let rows=scopedEventControlRows().filter(r=>{
      if(filter==="all") return true;
      if(filter==="all_hidden") return r.pkg.kind==="hidden";
      if(filter==="partial") return r.pkg.kind==="mixed";
      if(filter==="visible") return r.pkg.kind==="visible";
      if(filter==="event_hidden") return r.effective.kind!=="visible";
      if(filter==="full") return r.full;
      return r.needs_action;
    });
    if(state.eventControlSelectedOnly) rows=rows.filter(r=>state.eventControlSelected.has(r.event_id));
    const sort=state.eventControlSort||"date_asc";
    rows=rows.slice().sort((a,b)=>{
      if(sort==="date_desc") return compareEventsByDateAsc(b,a);
      if(sort==="package_attention") return eventControlAttentionRank(a)-eventControlAttentionRank(b) || compareEventsByDateAsc(a,b);
      return compareEventsByDateAsc(a,b);
    });
    return rows;
  }
  function eventControlStatusPill(r){
    if(r.pkg.kind==="hidden") return '<span class="pill ok">🟢 ซ่อนครบ '+esc(r.pkg.hidden)+'/'+esc(r.pkg.total)+'</span>';
    if(r.pkg.kind==="mixed") return '<span class="pill warn">🟡 ซ่อน '+esc(r.pkg.hidden)+'/'+esc(r.pkg.total)+'</span>';
    if(r.pkg.kind==="visible") return '<span class="pill bad">🔴 ยังแสดง '+esc(r.pkg.visible)+'/'+esc(r.pkg.total)+'</span>';
    return '<span class="pill">⚪ ไม่มี Web Package</span>';
  }
  function storefrontStatusPill(r){
    const e=r.effective||{tone:"bad",icon:"⚠️",label:"ไม่ทราบสถานะ"};
    return `<span class="pill ${esc(e.tone)}">${esc(e.icon)} ${esc(e.label)}</span>`;
  }
  function posterStatusPill(r){
    if(r.poster_state==="web_ready") return '<span class="pill ok">มี URL</span>';
    if(r.poster_state==="source_only") return '<span class="pill warn">ยังไม่เข้า Web Ready</span>';
    return '<span class="pill bad">ขาด URL</span>';
  }
  function eventControlFilterLabel(){
    const sel=$("#eventControlFilter");
    const option=sel&&sel.options&&sel.selectedIndex>=0 ? sel.options[sel.selectedIndex] : null;
    return option ? option.textContent : (state.eventControlFilter||"ทั้งหมด");
  }
  function clearEventControlSelection({render=true}={}){
    state.eventControlSelected.clear();
    state.eventControlSelectedOnly=false;
    if(render) renderEventControlCenter();
  }
  function renderEventControlCenter(){
    const tableEl=$("#eventControlTable");
    if(!tableEl || !state.data) return;
    const all=eventControlRows();
    syncEventControlMonthSelect(all);
    const filterSelect=$("#eventControlFilter"); if(filterSelect) filterSelect.value=state.eventControlFilter||"needs_action";
    const sortSelect=$("#eventControlSort"); if(sortSelect) sortSelect.value=state.eventControlSort||"date_asc";
    const scoped=scopedEventControlRows();
    const rows=filteredEventControlRows();
    const shownRaw=rows.slice(0,state.eventControlLimit);
    const shown=shownRaw.map((r,i)=>{
      const prev=i>0 ? shownRaw[i-1] : null;
      return Object.assign({},r,{__rowClass:!prev || prev.day_key!==r.day_key ? "event-date-group-start" : ""});
    });
    const stats=$("#eventControlStats");
    if(stats){
      const hidden=scoped.filter(r=>r.pkg.kind==="hidden").length;
      const partial=scoped.filter(r=>r.pkg.kind==="mixed").length;
      const visible=scoped.filter(r=>r.pkg.kind==="visible").length;
      const cardsHidden=scoped.filter(r=>r.effective.kind!=="visible").length;
      const items=[
        ["all_hidden",hidden,"🟢 Package ซ่อนครบ"],
        ["partial",partial,"🟡 ซ่อนบางส่วน"],
        ["visible",visible,"🔴 ยังแสดง"],
        ["event_hidden",cardsHidden,"⛔ การ์ดไม่แสดง"]
      ];
      stats.innerHTML=items.map(s=>`<button type="button" class="card stat event-control-stat ${state.eventControlFilter===s[0]?"active":""}" data-control-stat-filter="${esc(s[0])}"><strong>${esc(s[1])}</strong><span>${esc(s[2])}</span></button>`).join("");
    }
    const monthText=eventMonthLabel(state.eventControlMonth||"all");
    const summary=$("#eventControlSummary");
    if(summary){
      const searchText=String(state.eventControlSearch||"").trim();
      summary.textContent=`${monthText} · ${eventControlFilterLabel()}${searchText?" · ค้นหา “"+searchText+"”":""} · ${rows.length} งาน`;
    }
    if($("#eventControlCount")) $("#eventControlCount").textContent=`${Math.min(shown.length,rows.length)} / ${rows.length} งาน`;
    const selectedCount=state.eventControlSelected.size;
    if($("#eventControlSelectedCount")) $("#eventControlSelectedCount").textContent=`เลือก ${selectedCount} / 12 งาน`;
    const sticky=$("#eventControlStickyActions");
    if(sticky) sticky.classList.toggle("hidden",selectedCount===0);
    if($("#eventControlStickyCount")) $("#eventControlStickyCount").textContent=`เลือก ${selectedCount} / 12 งาน`;
    const selectedOnlyBtn=$("#eventControlSelectedOnly");
    if(selectedOnlyBtn){
      selectedOnlyBtn.disabled=selectedCount===0;
      selectedOnlyBtn.textContent=state.eventControlSelectedOnly ? "แสดงทั้งหมดใน Filter" : "ดูเฉพาะที่เลือก";
      selectedOnlyBtn.classList.toggle("active",state.eventControlSelectedOnly);
    }
    const clearBtn=$("#eventControlClearSelected");
    if(clearBtn) clearBtn.disabled=selectedCount===0;
    const selectVisible=$("#eventControlSelectVisible");
    if(selectVisible){
      const shownIds=shown.map(r=>r.event_id);
      const selectedShown=shownIds.filter(id=>state.eventControlSelected.has(id)).length;
      selectVisible.checked=shownIds.length>0 && selectedShown===shownIds.length;
      selectVisible.indeterminate=selectedShown>0 && selectedShown<shownIds.length;
      selectVisible.disabled=!shownIds.length;
    }
    table(tableEl,[
      {label:"เลือก",render:r=>`<input type="checkbox" data-control-select="${esc(r.event_id)}" ${state.eventControlSelected.has(r.event_id)?"checked":""} aria-label="เลือก ${esc(r.event_name)}" />`},
      {label:"วันที่",render:r=>`<strong>${esc(eventDateDisplay(r.event_date))}</strong>`},
      {label:"งาน",render:r=>`<strong>${esc(r.event_name)}</strong><br><small>${esc(r.venue||r.event_id)}</small>`},
      {label:"การ์ดจริง",render:r=>storefrontStatusPill(r)},
      {label:"Package",render:r=>eventControlStatusPill(r)},
      {label:"คิว",render:r=>r.full?'<span class="pill warn">เต็ม / Waitlist</span>':`<span class="pill ok">Phone ${esc(r.phones)} · Lens ${esc(r.lenses)}</span>`},
      {label:"Poster",render:r=>posterStatusPill(r)},
      {label:"Action",render:r=>{
        const pkgMode=r.pkg.kind==="hidden" ? "show" : "hide";
        const pkgLabel=r.pkg.kind==="hidden" ? "เปิด Package" : (r.pkg.kind==="mixed" ? "ซ่อนให้ครบ" : "ซ่อน Package");
        const preview=r.effective.kind==="visible"
          ? `<button class="mini-btn" type="button" data-control-preview-event="${esc(r.event_id)}">ดูหน้าเว็บ</button>`
          : `<button class="mini-btn" type="button" disabled title="${esc(r.effective.label)}">ดูหน้าเว็บ</button>`;
        const copyTh=r.effective.kind==="visible"
          ? `<button class="mini-btn" type="button" data-copy-event-link="${esc(r.event_id)}" data-lang="th" title="คัดลอกลิงก์จองภาษาไทย">ลิงก์ TH</button><button class="mini-btn" type="button" data-copy-event-link="${esc(r.event_id)}" data-lang="en" title="คัดลอกลิงก์จองภาษาอังกฤษ">ลิงก์ EN</button>`
          : "";
        return `<div class="inline-actions">
          <button class="mini-btn" type="button" data-control-open-override="${esc(r.event_id)}">แก้ราคา/Package</button>
          <button class="mini-btn" type="button" data-control-toggle-packages="${esc(r.event_id)}" data-mode="${pkgMode}">${esc(pkgLabel)}</button>
          <button class="mini-btn ${r.event_hidden?"":"warn-soft"}" type="button" data-control-toggle-event="${esc(r.event_id)}">${r.event_hidden?"เปิดการ์ด":"ซ่อนการ์ด"}</button>
          ${preview}
          ${copyTh}
        </div>`;
      }}
    ],shown);
    const more=$("#eventControlLoadMoreBtn");
    if(more){ more.hidden=shown.length>=rows.length; more.textContent=`แสดงเพิ่ม (${Math.max(0,rows.length-shown.length)})`; }
  }
  function selectedEventControlIds(){
    return [...state.eventControlSelected].filter(id=>eventControlRows().some(r=>r.event_id===id));
  }
  function confirmBatchPreview({actionLabel,ids,skipped,rowsById,detail}){
    const dialog=$("#batchPreviewDialog");
    if(!dialog || typeof dialog.showModal!=="function"){
      return Promise.resolve(confirm(`${actionLabel} ${ids.length} งานใช่ไหม?\nข้าม ${skipped} งานที่อยู่สถานะนี้แล้ว\n\n${detail}`));
    }
    $("#batchPreviewTitle").textContent=`${actionLabel} · ${ids.length} งาน`;
    $("#batchPreviewImpact").textContent=detail;
    $("#batchPreviewSkipped").textContent=skipped ? `ข้าม ${skipped} งานที่อยู่สถานะเป้าหมายแล้ว` : "ไม่มีงานซ้ำที่ต้องข้าม";
    $("#batchPreviewList").innerHTML=ids.map(id=>{
      const r=rowsById.get(id)||{};
      return `<div class="batch-preview-item"><strong>${esc(r.event_name||id)}</strong><span>${esc(eventDateDisplay(r.event_date)||"")} · ${esc(r.venue||"")}</span></div>`;
    }).join("");
    $("#batchPreviewConfirm").textContent=`ยืนยัน ${ids.length} งาน`;
    return new Promise(resolve=>{
      const yes=$("#batchPreviewConfirm"), no=$("#batchPreviewCancel");
      const finish=value=>{yes.onclick=null;no.onclick=null;try{dialog.close();}catch(_){}resolve(value);};
      yes.onclick=()=>finish(true); no.onclick=()=>finish(false);
      dialog.oncancel=ev=>{ev.preventDefault();finish(false);};
      dialog.showModal();
    });
  }
  async function runEventControlBatch(kind){
    const selected=selectedEventControlIds();
    if(!selected.length) return showNotice("เลือกงานก่อนทำ Batch action","warn");
    const rowsById=new Map(eventControlRows().map(r=>[r.event_id,r]));
    const shouldChange=id=>{
      const r=rowsById.get(id); if(!r)return false;
      if(kind==="hide_packages") return r.pkg.kind!=="hidden" && r.pkg.kind!=="unknown";
      if(kind==="show_packages") return r.pkg.kind!=="visible" && r.pkg.kind!=="unknown";
      if(kind==="hide_events") return !r.event_hidden;
      if(kind==="show_events") return r.event_hidden;
      return false;
    };
    const ids=selected.filter(shouldChange);
    const skipped=selected.length-ids.length;
    if(!ids.length) return showNotice("งานที่เลือกอยู่ในสถานะนี้แล้วทั้งหมด — ไม่ส่งคำสั่งซ้ำ","ok");
    if(ids.length>12) return showNotice("เพื่อความปลอดภัย Batch ที่ต้องเปลี่ยนจริงได้ครั้งละไม่เกิน 12 งาน กรุณาแบ่งทำเป็นชุด","warn");
    const isPackage=kind==="hide_packages" || kind==="show_packages";
    const actionLabel=kind==="hide_packages"?"ซ่อน Package":kind==="show_packages"?"เปิด Package":kind==="hide_events"?"ซ่อนการ์ดงาน":"เปิดการ์ดงาน";
    const detail=isPackage
      ? (kind==="hide_packages"?"Package จะหาย แต่การ์ดงานยังอยู่เพื่อรับคิวหลุด":"เปิด Package กลับตามสถานะ stock ปัจจุบัน")
      : (kind==="hide_events"?"การ์ดงานจะหายจากหน้าบ้านทั้งหมด":"การ์ดงานจะกลับมา โดยสถานะ Package คงเดิม");
    if(!(await confirmBatchPreview({actionLabel,ids,skipped,rowsById,detail}))) return;
    const before=ids.map(id=>({id,row:rowsById.get(id)}));
    let ok=0;
    try{
      for(const id of ids){
        if(isPackage) await api("bulkSetEventPackageVisibility",{event_id:id,mode:kind==="hide_packages"?"hide":"show"});
        else await api("updateEvent",eventVisibilityPayload(id,kind==="show_events"));
        ok++;
      }
      clearEventControlSelection({render:false});
      await refresh();
      activateTab("packages",{scroll:false});
      showNotice(`${actionLabel}สำเร็จ ${ok}/${ids.length} งาน · ข้าม ${skipped} งานซ้ำ`);
      if(!isPackage){
        setAdminUndo(`ทำ ${actionLabel} ${ids.length} งานแล้ว · Undo ได้ 20 วินาที`,async()=>{
          for(const item of before) await api("updateEvent",eventVisibilityPayload(item.id,!item.row.event_hidden));
        });
      }
    }catch(e){
      await refresh().catch(()=>{});
      activateTab("packages",{scroll:false});
      showNotice(`${actionLabel}สำเร็จ ${ok}/${ids.length} ก่อนหยุด: ${e.message}`,"bad");
    }
  }
  function templateIdFromWebPackage(wp){
    const pkgId=String(wp && wp.package_id || '').trim();
    const eventId=String(wp && wp.event_id || '').trim();
    if(wp && wp.template_id) return String(wp.template_id).trim();
    const tplPos=pkgId.indexOf('TPL-');
    if(tplPos>=0) return pkgId.slice(tplPos);
    if(eventId && pkgId.indexOf(eventId+'-')===0) return pkgId.slice(eventId.length+1);
    return pkgId;
  }
  function bookableWebPackagesForEvent(eventId){
    return webPackagesForEvent(eventId).filter(isWebPackageBookable);
  }
  function hasWebPackageSource(){
    const d=state.data||{};
    return Array.isArray(d.web_packages) && d.web_packages.length>0;
  }
  function eventHasBookablePackage(eventId){
    return !hasWebPackageSource() || bookableWebPackagesForEvent(eventId).length>0;
  }
  function packageLabelFromWebRow(wp){
    const d=state.data||{};
    const byId={};
    (d.packages||[]).forEach(p=>{ byId[String(p.template_id||'').trim()] = p; });
    const templateId=templateIdFromWebPackage(wp);
    const pkg=byId[templateId] || {};
    const base=pkg.display_name || wp.model_display || templateId || wp.package_type || 'แพ็กเกจ';
    const price=toNum(wp.price || pkg.standard_price);
    const left=toNum(wp.available_count);
    return `${base} · ${money(price)}฿ · เหลือ ${left}`;
  }

  function bookingSelectedPackagePrice(){
    const form=$("#bookingForm");
    if(!form || !state.data) return null;
    const eventId=String(form.elements.event_id && form.elements.event_id.value || "").trim();
    const templateId=String(form.elements.template_id && form.elements.template_id.value || "").trim();
    if(!eventId || !templateId) return null;
    const pkg=findPackageByTemplateId(templateId) || {template_id:templateId};
    const webRows=bookableWebPackagesForEvent(eventId);
    const wp=webRows.find(p=>String(templateIdFromWebPackage(p))===templateId) || webPackageFor(eventId, pkg);
    if(wp && toNum(wp.price)>0){
      return {price:toNum(wp.price), source:"ราคาหน้าบ้านจริง", template_id:templateId};
    }
    const o=latestOverrideByCanonical(eventId, pkg);
    if(o && String(o.override_price||"").trim()!==""){
      return {price:toNum(o.override_price), source:"ราคาเฉพาะงาน", template_id:templateId};
    }
    if(pkg && toNum(pkg.standard_price)>0){
      return {price:toNum(pkg.standard_price), source:"ราคาหลัก", template_id:templateId};
    }
    return null;
  }

  function updateBookingAmountHint(info){
    const hint=$("#bookingAmountAutoHint");
    if(!hint) return;
    if(info && toNum(info.price)>0){
      hint.textContent=`ราคาอ้างอิง ${money(info.price)}฿ (${info.source}) · ร้านไม่เก็บมัดจำ ยอดรับแล้วเป็น 0 จนกว่าจะส่งเครื่องและรับเงินจริง`;
      hint.classList.remove("warn");
    }else{
      hint.textContent="เลือกแพ็กเกจเพื่อดูราคาอ้างอิง · ยอดรับแล้วเป็น 0 เมื่อจอง (รับเงินตอนส่งเครื่อง)";
      hint.classList.add("warn");
    }
  }

  function autofillBookingAmountFromPackage(){
    const form=$("#bookingForm");
    if(!form || !form.elements.amount_received) return;
    const info=bookingSelectedPackagePrice();
    updateBookingAmountHint(info);
    // The package price is a quote, never a receipt. Core booking column X
    // maintains the authoritative quoted package price independently.
    form.elements.amount_received.value="0";
    form.elements.amount_received.dataset.autoPrice="";
    form.elements.amount_received.dataset.autoPriceSource="no-deposit";
  }
  function populateBookingPackages(){
    const form=$("#bookingForm");
    if(!form || !state.data) return;
    const eventSel=form.elements.event_id;
    const pkgSel=form.elements.template_id;
    if(!eventSel || !pkgSel) return;
    const current=pkgSel.value;
    const eventId=eventSel.value;
    if(hasWebPackageSource()){
      const rows=bookableWebPackagesForEvent(eventId);
      if(!eventId){
        pkgSel.innerHTML='<option value="">เลือกงานก่อน</option>';
        pkgSel.disabled=true;
      }else if(!rows.length){
        pkgSel.innerHTML='<option value="">งานนี้เต็มแล้ว / ไม่มีแพ็กเกจว่าง</option>';
        pkgSel.disabled=true;
      }else{
        pkgSel.disabled=false;
        pkgSel.innerHTML='<option value="">เลือกแพ็กเกจที่ยังว่าง</option>'+rows.map(p=>opt(templateIdFromWebPackage(p), packageLabelFromWebRow(p))).join('');
        if(current && rows.some(p=>String(templateIdFromWebPackage(p))===String(current))) pkgSel.value=current;
      }
    }else{
      pkgSel.disabled=false;
      pkgSel.innerHTML='<option value="">เลือกแพ็กเกจ</option>'+(state.data.packages||[])
        .filter(p=>p.active!==false)
        .map(p=>opt(p.template_id, `${p.display_name||p.template_id} · ${money(p.standard_price)}฿`)).join('');
      if(current) pkgSel.value=current;
    }
  }
  function findOverride(eventId, templateId){
    const d=state.data||{};
    return latestOverride(eventId, templateId);
  }
  function populateEventOverrideForm(){
    const form=$("#eventPriceOverrideForm");
    if(!form || !state.data) return;
    const eventId=form.elements.event_id && form.elements.event_id.value;
    const templateId=form.elements.template_id && form.elements.template_id.value;
    const o=findOverride(eventId, templateId);
    form.elements.override_price.value=o && o.override_price!==undefined && o.override_price!==null ? o.override_price : "";
    form.elements.active_override.value=o && o.active_override!=="" && o.active_override!==undefined ? String(o.active_override) : "";
    form.elements.override_note.value=o ? (o.override_note||"") : "";
    form.elements.sort_order_override.value=o ? (o.sort_order_override||"") : "";
    form.elements.use_case_override.value=o ? (o.use_case_override||"") : "";
    renderEventPackageVisibilityStatus(eventId);
    renderEventVisibilityControl(eventId);
  }

  function activeMasterPackages(){
    const d=state.data||{};
    return (d.packages||[])
      .filter(p=>String(p.template_id||"").trim() && p.active!==false)
      .slice()
      .sort((a,b)=>String(a.package_type||"").localeCompare(String(b.package_type||"")) || String(a.display_name||a.template_id).localeCompare(String(b.display_name||b.template_id),"th"));
  }
  function eventBulkOverrideState(o){
    const src=o||{};
    const val=k=>src[k]===undefined || src[k]===null ? "" : String(src[k]);
    return {
      override_price:val("override_price"),
      active_override:val("active_override"),
      override_note:val("override_note"),
      sort_order_override:val("sort_order_override"),
      use_case_override:val("use_case_override")
    };
  }
  function readEventBulkPriceRow(row){
    let initial={};
    try{ initial=JSON.parse(row.dataset.initialOverride||"{}")||{}; }catch(_){ initial={}; }
    const get=f=>{ const el=row.querySelector(`[data-field="${f}"]`); return el ? String(el.value||"").trim() : ""; };
    return {
      template_id:String(row.dataset.templateId||"").trim(),
      override_price:get("override_price"),
      active_override:get("active_override"),
      override_note:get("override_note"),
      sort_order_override:String(initial.sort_order_override||""),
      use_case_override:String(initial.use_case_override||"")
    };
  }
  function collectEventBulkPriceChanges(){
    return qsa("#bulkEventPriceOverrides .create-price-row").map(row=>{
      const current=readEventBulkPriceRow(row);
      let initial={};
      try{ initial=JSON.parse(row.dataset.initialOverride||"{}")||{}; }catch(_){ initial={}; }
      const changed=["override_price","active_override","override_note"].some(k=>String(current[k]||"")!==String(initial[k]||""));
      return changed ? current : null;
    }).filter(Boolean);
  }
  function updateEventBulkPriceUi(){
    const form=$("#eventPriceOverrideForm");
    const box=$("#bulkEventPriceOverrides");
    const summary=$("#bulkEventPriceSummary");
    const save=$("#saveBulkEventPrices");
    const reset=$("#resetBulkEventPrices");
    if(!form || !box) return;
    const eventId=String(form.elements.event_id && form.elements.event_id.value || "").trim();
    const rows=qsa("#bulkEventPriceOverrides .create-price-row");
    const changes=collectEventBulkPriceChanges();
    if(summary){
      summary.textContent=!eventId
        ? "เลือกงานก่อน แล้วแก้ราคาได้หลายแพ็กเกจในครั้งเดียว"
        : (!rows.length ? "งานนี้ยังไม่มีแพ็กเกจหลักที่เปิดใช้งาน" : `พร้อมแก้ ${rows.length} แพ็กเกจ · เปลี่ยนแปลง ${changes.length} รายการ`);
    }
    if(save){
      save.disabled=!eventId || changes.length===0;
      save.textContent=changes.length ? `บันทึกทั้งหมด (${changes.length})` : "บันทึกทั้งหมด";
    }
    if(reset) reset.disabled=!eventId || changes.length===0;
  }
  function renderEventBulkPriceEditor(eventId){
    const box=$("#bulkEventPriceOverrides");
    if(!box || !state.data) return;
    const id=String(eventId||"").trim();
    box.dataset.eventId=id;
    if(!id){
      box.innerHTML='<div class="empty-state compact-empty">เลือกงานก่อนเพื่อโหลดราคาเฉพาะงานของทุกแพ็กเกจ</div>';
      updateEventBulkPriceUi();
      return;
    }
    const rows=activeMasterPackages();
    if(!rows.length){
      box.innerHTML='<div class="empty-state compact-empty">ยังไม่มีแพ็กเกจหลักที่เปิดใช้งาน กรุณาเพิ่มแพ็กเกจก่อน</div>';
      updateEventBulkPriceUi();
      return;
    }
    box.innerHTML=rows.map(p=>{
      const tpl=String(p.template_id||"").trim();
      const label=p.display_name||tpl;
      const type=p.package_type||"package";
      const standard=money(p.standard_price||0);
      const current=eventBulkOverrideState(findOverride(id,tpl));
      const initial=esc(JSON.stringify(current));
      return `<div class="create-price-row compact" data-template-id="${esc(tpl)}" data-initial-override="${initial}">
        <div class="create-price-meta">
          <strong>${esc(label)}</strong>
          <small>${esc(type)} · ราคาหลัก ${standard}฿</small>
        </div>
        <label class="mini-field"><span>ราคาเฉพาะงาน</span><input data-field="override_price" type="number" min="0" step="1" value="${esc(current.override_price)}" placeholder="${esc(p.standard_price||'1290')}" /></label>
        <label class="mini-field"><span>สถานะ</span>
          <select data-field="active_override">
            <option value=""${current.active_override===""?" selected":""}>ใช้ค่าหลัก</option>
            <option value="true"${current.active_override==="true"?" selected":""}>เปิดขาย</option>
            <option value="false"${current.active_override==="false"?" selected":""}>ซ่อน</option>
          </select>
        </label>
        <label class="mini-field note-field"><span>Note</span><input data-field="override_note" value="${esc(current.override_note)}" placeholder="โปร/เงื่อนไข" /></label>
      </div>`;
    }).join("");
    qsa("#bulkEventPriceOverrides input, #bulkEventPriceOverrides select").forEach(el=>{
      el.addEventListener("input",updateEventBulkPriceUi);
      el.addEventListener("change",updateEventBulkPriceUi);
    });
    updateEventBulkPriceUi();
  }
  function restoreEventBulkPriceDraft(items){
    (items||[]).forEach(item=>{
      const row=qsa("#bulkEventPriceOverrides .create-price-row").find(r=>String(r.dataset.templateId||"")===String(item.template_id||""));
      if(!row) return;
      ["override_price","active_override","override_note"].forEach(k=>{
        const el=row.querySelector(`[data-field="${k}"]`);
        if(el) el.value=item[k]===undefined || item[k]===null ? "" : String(item[k]);
      });
    });
    updateEventBulkPriceUi();
  }

  function renderCreateEventPriceOverrides(){
    const box=$("#createEventPriceOverrides");
    if(!box) return;
    const rows=activeMasterPackages();
    if(!rows.length){
      box.innerHTML='<div class="empty-state compact-empty">ยังไม่มีแพ็กเกจหลักที่เปิดใช้งาน กรุณาเพิ่มแพ็กเกจก่อน</div>';
      updateCreateEventPriceUi();
      return;
    }
    box.innerHTML=rows.map(p=>{
      const tpl=String(p.template_id||"").trim();
      const label=p.display_name||tpl;
      const type=p.package_type||"package";
      const standard=money(p.standard_price||0);
      const ph=p.standard_price || '1290';
      return `<div class="create-price-row compact" data-template-id="${esc(tpl)}">
        <div class="create-price-meta">
          <strong>${esc(label)}</strong>
          <small>${esc(type)} · ราคาหลัก ${standard}฿</small>
        </div>
        <label class="mini-field"><span>ราคาเฉพาะงาน</span><input data-field="override_price" type="number" min="0" step="1" placeholder="${esc(ph)}" /></label>
        <label class="mini-field"><span>สถานะ</span>
          <select data-field="active_override">
            <option value="">ใช้ค่าหลัก</option>
            <option value="true">เปิดขาย</option>
            <option value="false">ซ่อน</option>
          </select>
        </label>
        <label class="mini-field note-field"><span>Note</span><input data-field="override_note" placeholder="โปร/เงื่อนไข" /></label>
      </div>`;
    }).join('');
    qsa("#createEventPriceOverrides input, #createEventPriceOverrides select").forEach(el=>{
      el.addEventListener("input", updateCreateEventPriceUi);
      el.addEventListener("change", updateCreateEventPriceUi);
    });
    updateCreateEventPriceUi();
  }
  function eventPriceToggleEnabled(){
    const toggle=$("#eventPriceToggle");
    return !!(toggle && toggle.checked);
  }
  function updateCreateEventPriceUi(){
    const toggle=$("#eventPriceToggle");
    const advanced=$("#createEventPriceAdvanced");
    const panel=advanced ? advanced.closest(".inline-price-panel") : null;
    const summary=$("#createEventPriceSummary");
    const submit=$("#createEventSubmitBtn");
    const enabled=eventPriceToggleEnabled();
    if(advanced) advanced.classList.toggle("hidden", !enabled);
    if(panel) panel.classList.toggle("collapsed", !enabled);
    const changed=qsa("#createEventPriceOverrides .create-price-row").filter(row=>{
      return ["override_price","active_override","override_note"].some(f=>{
        const el=row.querySelector(`[data-field="${f}"]`);
        return el && String(el.value||"").trim()!=="";
      });
    }).length;
    if(summary){
      summary.textContent = enabled
        ? (changed ? `เปิดอยู่ · ตั้งราคาแล้ว ${changed} แพ็กเกจ` : "เปิดอยู่ · ยังไม่ได้ใส่ราคาเฉพาะงาน")
        : "ปิดอยู่ · ใช้ราคาหลักทั้งหมด";
    }
    if(submit) submit.textContent = enabled && changed ? "สร้างงาน + ตั้งราคา" : "สร้างงาน";
  }
  function resetCreateEventPriceOverrides(){
    qsa("#createEventPriceOverrides input, #createEventPriceOverrides select").forEach(el=>{ el.value=""; });
    updateCreateEventPriceUi();
  }
  function collectCreateEventPriceOverrides(){
    if(!eventPriceToggleEnabled()) return [];
    return qsa("#createEventPriceOverrides .create-price-row").map(row=>{
      const get=f=>{ const el=row.querySelector(`[data-field="${f}"]`); return el ? String(el.value||"").trim() : ""; };
      return {
        template_id:String(row.dataset.templateId||"").trim(),
        override_price:get("override_price"),
        active_override:get("active_override"),
        override_note:get("override_note"),
        sort_order_override:"",
        use_case_override:""
      };
    }).filter(o=>o.template_id && (o.override_price!=="" || o.active_override!=="" || o.override_note!=="" || o.sort_order_override!=="" || o.use_case_override!==""));
  }

  function populateEventUpdateForm(){
    const form=$("#eventUpdateForm");
    if(!form || !state.data) return;
    const eventId=form.elements.event_id && form.elements.event_id.value;
    const e=findEventById(eventId);
    const set=(name,val)=>{ if(form.elements[name]) form.elements[name].value=val==null?"":val; };
    if(!e){
      ["event_name","event_date","venue","poster_url","status","active_on_web","note"].forEach(k=>set(k,""));
      return;
    }
    set("event_name", e.event_name || "");
    set("event_date", dateToInput(e.event_date));
    set("venue", e.venue || "");
    set("poster_url", e.poster_url || "");
    set("status", String(e.status||"").toLowerCase() || "open");
    set("active_on_web", e.active_on_web===false ? "false" : "true");
    set("note", e.note || "");
  }

  function populatePackageUpdateForm(){
    const form=$("#packageUpdateForm");
    if(!form || !state.data) return;
    const templateId=form.elements.template_id && form.elements.template_id.value;
    const p=findPackageByTemplateId(templateId);
    const set=(name,val)=>{ if(form.elements[name]) form.elements[name].value=val==null?"":val; };
    if(!p){
      ["standard_price","display_name","use_case","active"].forEach(k=>set(k,""));
      return;
    }
    set("standard_price", p.standard_price || 0);
    set("display_name", p.display_name || "");
    set("use_case", p.use_case || "");
    set("active", p.active===false ? "false" : "true");
  }

  function bookingQuotedPrice(b){
    if(!b || !state.data) return 0;
    if(toNum(b.package_price)>0) return toNum(b.package_price);
    const eventId=String(b.event_id||"").trim();
    const pkgType=String(b.package_type||"").toLowerCase().trim();
    const pkgDisp=String(b.package_display||"").toLowerCase().trim();
    const webRows=(state.data.web_packages||[]).filter(p=>String(p.event_id||"").trim()===eventId);
    const wp=webRows.find(p=>String(p.model_display||"").toLowerCase().trim()===pkgDisp)
      || webRows.find(p=>String(p.package_type||"").toLowerCase().trim()===pkgType);
    if(wp && toNum(wp.price)>0) return toNum(wp.price);
    const pkg=(state.data.packages||[]).find(p=>String(p.display_name||"").toLowerCase().trim()===pkgDisp)
      || (state.data.packages||[]).find(p=>String(p.package_type||"").toLowerCase().trim()===pkgType);
    return pkg ? toNum(pkg.standard_price) : 0;
  }

  function updateBookingCustomerTierHint(){
    const box=$("#bookingCustomerTierHint");
    const form=$("#bookingForm");
    if(!box || !form) return;
    const name=String(form.elements.customer_name && form.elements.customer_name.value || "").trim().toLowerCase();
    const contact=String(form.elements.customer_contact && form.elements.customer_contact.value || "").trim().toLowerCase();
    const phone=String(form.elements.customer_phone && form.elements.customer_phone.value || "").replace(/\D+/g,"");
    if(!name && !contact && !phone){
      box.classList.add("hidden");
      box.textContent="";
      return;
    }
    const rows=state.data ? customerHistoryRows(crmBookingRows(), crmArchiveReady()?[]:(state.data.customers||[])) : [];
    const match=rows.find(c=>{
      const cPhone=String(c.customer_phone||"").replace(/\D+/g,"");
      const cContact=String(c.customer_contact||"").trim().toLowerCase();
      const cName=String(c.customer_name||"").trim().toLowerCase();
      if(phone && phone.length>=7 && cPhone && cPhone===phone) return true;
      if(contact && contact.length>=3 && cContact && cContact===contact) return true;
      if(name && name.length>=2 && cName && cName===name) return true;
      return false;
    });
    box.classList.remove("hidden");
    if(match && toNum(match.rental_count)>0){
      box.className="form-note ok-note";
      box.textContent=`⭐ ลูกค้าเก่า (${match.customer_name || name}) · เคยเช่าสำเร็จ ${toNum(match.rental_count)} ครั้ง · สิทธิ์ส่วนลดรีวิว -100฿ (ใช้ตอนรับเงินหน้างาน)`;
    }else{
      box.className="form-note";
      box.textContent="✨ ลูกค้าใหม่ · สิทธิ์ส่วนลดแรกเข้า -40฿ (กดใช้ได้ในหน้าแก้ Booking ตอนรับเงินหน้างาน)";
    }
  }

  function populateBookingEditForm(){
    const form=$("#bookingEditForm");
    if(!form || !state.data) return;
    const sel=form.elements.row_number;
    if(!sel) return;
    // Edit Booking has its own deterministic operational order.
    // Do not reuse the report/table sorter: changing another Booking view must never reshuffle this selector.
    const rows=sortedEditableBookings((state.data.bookings||[]).filter(shouldShowInEditBooking));
    const currentRow=String(sel.value||"");
    const currentId=String(state.editBookingId||"").trim();
    sel.innerHTML=renderEditBookingOptions(rows);
    // Preserve the same booking across refreshes by stable booking_id. GViz row
    // numbers can shift when physical blank rows are added/removed.
    const preserved=currentId
      ? rows.find(b=>String(b.booking_id||"").trim()===currentId)
      : rows.find(b=>String(b.row_number||"")===currentRow);
    sel.value=preserved ? String(preserved.row_number||"") : "";
    const b=preserved || null;
    state.editBookingId=b ? String(b.booking_id||"").trim() : "";
    const set=(name,val)=>{ if(form.elements[name]) form.elements[name].value=val==null?"":val; };
    const priceHint=$("#editBookingPriceHint");
    if(!b){
      ["booking_status","customer_name","customer_contact","customer_phone","contact_channel","payment_status","amount_received","pickup_time","phone_asset_id","lens_asset_id","return_status","file_transfer_status","drive_link","damage_fee","booking_note"].forEach(k=>set(k,""));
      if(priceHint) priceHint.textContent="เลือก Booking เพื่อคำนวณยอดรับเงินและส่วนลด";
      if(form.elements.drive_link) form.elements.drive_link.dispatchEvent(new Event("change"));
      const pfInput=$("#editDrivePreFlightInput");
      if(pfInput){ pfInput.value=""; pfInput.dispatchEvent(new Event("change")); }
      return;
    }
    set("booking_status", b.booking_status || "confirmed");
    set("customer_name", b.customer_name || "");
    set("customer_contact", b.customer_contact || "");
    set("customer_phone", b.customer_phone || "");
    set("contact_channel", b.contact_channel || "LINE");
    set("payment_status", b.payment_status || "unpaid");
    set("amount_received", b.amount_received || 0);
    set("pickup_time", fmtPickupTime(b.pickup_time));
    set("phone_asset_id", b.phone_asset_id || "");
    set("lens_asset_id", b.lens_asset_id || "");
    set("return_status", b.return_status || "");
    set("file_transfer_status", b.file_transfer_status || "");
    set("drive_link", b.drive_link || "");
    if(form.elements.drive_link) form.elements.drive_link.dispatchEvent(new Event("change"));
    const pfInput=$("#editDrivePreFlightInput");
    if(pfInput){ pfInput.value=""; pfInput.dispatchEvent(new Event("change")); }
    set("damage_fee", b.damage_fee || 0);
    set("booking_note", b.note || "");
    const quoted=bookingQuotedPrice(b);
    if(priceHint){
      priceHint.textContent=quoted>0
        ? `ราคาแพ็กเกจ: ${money(quoted)}฿ · ยอดรับแล้วปัจจุบัน: ${money(b.amount_received||0)}฿ (กดปุ่มเพื่อคำนวณอัตโนมัติ)`
        : `ยังไม่มีราคาอ้างอิงแพ็กเกจ · ยอดรับแล้วปัจจุบัน: ${money(b.amount_received||0)}฿`;
    }
  }

  function directPhase1ActionAvailable(action){
    const s=state.data && state.data.direct_writer_phase1_state;
    return !!(s && s.writer_ready && Array.isArray(s.configured_actions) && s.configured_actions.includes(String(action||"")));
  }

  function adminRequestId(){
    try{
      if(window.crypto && typeof window.crypto.randomUUID==="function") return window.crypto.randomUUID();
    }catch(_){}
    return "web-"+Date.now().toString(36)+"-"+Math.random().toString(36).slice(2,12);
  }

  function writeAdmission(action){
    const direct=directPhase1ActionAvailable(action);
    if(globalThis.KKAdminWritePolicy && typeof globalThis.KKAdminWritePolicy.admission==="function"){
      return globalThis.KKAdminWritePolicy.admission(state.data,direct,action);
    }
    if(direct) return {allowed:true,mode:"direct"};
    if(!state.data || state.data.degraded_read_only!==true) return {allowed:true,mode:"verified"};
    return {allowed:false,mode:"blocked"};
  }

  function mutationOutcomeUncertain(err){
    const code=String(err&&err.code||"");
    if(err && (err.mutationOutcomeUncertain===true || err.mutationMayHaveCommitted===true)) return true;
    if(code==="UPSTREAM_TIMEOUT" || code==="UPSTREAM_ERROR") return true;
    return !!(err && err.name==="TypeError" && /fetch|network|load/i.test(String(err.message||"")));
  }

  async function reconcileUncertainBookingMutation(action,outbound,beforeSnapshot,originalError){
    if(!globalThis.KKAdminWritePolicy || typeof globalThis.KKAdminWritePolicy.verifyBookingMutation!=="function") throw originalError;
    if(action!=="createBooking" && action!=="updateBooking"){
      const err=new Error("คำสั่งถูกส่งไปแล้วแต่ไม่ได้รับผลยืนยันจาก write transport — ระบบจะไม่ retry อัตโนมัติ กรุณา Refresh และตรวจข้อมูลก่อนกดบันทึกซ้ำ");
      err.code="MUTATION_OUTCOME_UNCERTAIN";
      err.cause=originalError;
      throw err;
    }
    await new Promise(resolve=>setTimeout(resolve,1200));
    let snap;
    try{
      snap=await api("snapshot");
    }catch(readErr){
      const err=new Error("ส่งคำสั่งบันทึกแล้วแต่ผลตอบกลับไม่แน่ชัด และตรวจ readback ไม่สำเร็จ — ห้ามกดบันทึกซ้ำทันที กรุณา Refresh แล้วตรวจข้อมูลก่อน");
      err.code="MUTATION_OUTCOME_UNCERTAIN";
      err.cause=originalError;
      throw err;
    }
    const afterSnapshot=snap&&snap.data;
    const check=globalThis.KKAdminWritePolicy.verifyBookingMutation(action,outbound,{},beforeSnapshot,afterSnapshot);
    if(check.status==="committed"){
      const rows=(afterSnapshot&&afterSnapshot.bookings)||[];
      const row=(check.booking_id
        ? rows.find(b=>String(b.booking_id||"").trim()===String(check.booking_id||"").trim())
        : rows.find(b=>String(b.row_number||"")===String(check.row_number||"")))||{};
      return {
        ok:true,
        row_number:check.row_number||row.row_number||"",
        booking_id:check.booking_id||row.booking_id||"",
        phone_asset_id:row.phone_asset_id||"",
        lens_asset_id:row.lens_asset_id||"",
        mutation_reconciled:true,
        mutation_readback:check.reason||"committed"
      };
    }
    if(check.status==="ambiguous"){
      const err=new Error("ส่งคำสั่งบันทึกแล้วแต่พบข้อมูลใหม่มากกว่า 1 รายการที่ตรงกัน — ห้ามกดซ้ำ กรุณาตรวจ Booking ล่าสุดก่อน");
      err.code="MUTATION_OUTCOME_AMBIGUOUS";
      err.readback=check;
      throw err;
    }
    const err=new Error("คำสั่งบันทึกไม่ได้รับผลยืนยัน และตรวจ readback แล้วไม่พบการเปลี่ยนแปลงที่ตรงกัน กรุณา Refresh แล้วตรวจอีกครั้งก่อนกดซ้ำ");
    err.code="MUTATION_NOT_CONFIRMED";
    err.readback=check;
    throw err;
  }

  async function api(action, payload={}){
    const readOnlyActions=["snapshot","snapshotHealth","systemHealth","phase1Health"];
    const isExtraReadOnly=(action==="listAccessories") || (action==="cleanupExpiredDriveFolders" && Boolean(payload && payload.dry_run===true));
    const isMutation=!readOnlyActions.includes(action) && !isExtraReadOnly;
    if(isMutation && state.mutationAction){
      const err=new Error("มีคำสั่งกำลังบันทึกอยู่ ("+state.mutationAction+") กรุณารอให้เสร็จก่อนกดคำสั่งถัดไป");
      err.code="ADMIN_MUTATION_IN_FLIGHT";
      throw err;
    }
    if(isMutation) state.mutationAction=action;
    try{
      const admission=isMutation ? writeAdmission(action) : {allowed:true,mode:"read"};
      if(isMutation && !admission.allowed) throw new Error("ระบบเขียนถูกปิดเพราะพบปัญหา write transport แบบ deterministic/ยังไม่ผ่านการยืนยัน กรุณาแก้ System Guard ก่อนบันทึก");
      if(snapshotState.stale && isMutation) throw new Error("ข้อมูลเก่า: กรุณา Refresh ให้สำเร็จก่อนบันทึก");
      const beforeSnapshot=isMutation ? state.data : null;
      const outbound=Object.assign({action},payload);
      if(!readOnlyActions.includes(action) && !outbound.request_id) outbound.request_id=adminRequestId();
      const maxAttempts=action==="snapshot" ? 2 : 1;
      let lastError=null;
      for(let attempt=1; attempt<=maxAttempts; attempt++){
        try{
          const res=await fetch("/api/kk-admin",{
            method:"POST",
            headers:{"Content-Type":"application/json","X-Admin-Pin":state.pin},
            body:JSON.stringify(outbound)
          });
          const data=await res.json().catch(()=>({ok:false,error:"Invalid server response"}));
          if(!res.ok || (!data.ok && !(action==="systemHealth" && data.data && data.data.rows))){
            const err=new Error(data.error||"Request failed");
            err.code=data.error_code||"";
            err.httpStatus=res.status;
            err.upstreamStatus=Number(data.upstream_status||0);
            err.upstreamFailureClass=String(data.upstream_failure_class||"");
            err.retryable=data.retryable===true;
            err.mutationOutcomeUncertain=data.mutation_outcome_uncertain===true;
            err.mutationMayHaveCommitted=data.mutation_may_have_committed===true;
            err.action=data.action||action;
            throw err;
          }
          return data;
        }catch(err){
          lastError=err;
          if(isMutation && mutationOutcomeUncertain(err)){
            // Never retry a mutation automatically. The request may already have committed.
            // Booking writes get one direct-Sheet readback reconciliation instead.
            return reconcileUncertainBookingMutation(action,outbound,beforeSnapshot,err);
          }
          const transientStatus=Number(err.upstreamStatus||err.httpStatus||0);
          const retryable=action==="snapshot" && attempt<maxAttempts &&
            (err.code==="UPSTREAM_TIMEOUT" ||
             err.code==="UPSTREAM_ERROR" ||
             err.retryable===true ||
             transientStatus===408 || transientStatus===429 || transientStatus>=500 ||
             /timed out/i.test(String(err.message||"")));
          if(!retryable) throw err;
          await new Promise(resolve=>setTimeout(resolve,1200));
        }
      }
      throw lastError||new Error("Request failed");
    }finally{
      if(isMutation && state.mutationAction===action) state.mutationAction="";
    }
  }

  function esc(v){
    return String(v ?? "").replace(/[&<>"']/g, m => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[m]));
  }
  function opt(value, label){
    return `<option value="${esc(value)}">${esc(label)}</option>`;
  }
  function versionDiagnosticsRows(data){
    const d=data||{};
    const rows=[];
    const backendVersion = d.admin_api_version || (d.phase1_diagnostics && d.phase1_diagnostics.admin_api_version) || "";
    const proxyVersion = d.frontend_proxy_version || "";
    const spreadsheetId = d.spreadsheet_id || "";
    const frontendSheetId = d.frontend_sheet_id || "";
    const sameSheet = spreadsheetId && frontendSheetId && spreadsheetId === frontendSheetId;
    const readerSnapshot=d.phase1_diagnostics?.fallback_mode===true;
    rows.push({check:"Version · Admin UI", status:"OK", detail:KK_ADMIN_UI_VERSION, note:"Line-by-line audited frontend/admin package"});
    rows.push({check:"Version · Vercel Proxy", status: proxyVersion===EXPECTED_PROXY_VERSION ? "OK" : "CHECK", detail:proxyVersion || "missing", note:"Expected "+EXPECTED_PROXY_VERSION});
    rows.push({check:"Version · Apps Script", status: !readerSnapshot && (typeof KKSnapshotHealth.isSupportedBackend==="function"?KKSnapshotHealth.isSupportedBackend(backendVersion):backendVersion===EXPECTED_BACKEND_VERSION) ? "OK" : "CHECK", detail:readerSnapshot ? "ยังไม่ยืนยันจาก Apps Script" : backendVersion || "missing", note:"Expected "+EXPECTED_BACKEND_VERSION+". Verify the deployed source; never overwrite deployed 9_5_9 with repository 9_5_8"});
    rows.push({check:"Sheet ID · Frontend vs Apps Script", status: !readerSnapshot && sameSheet ? "OK" : "CHECK", detail:readerSnapshot ? "ยังไม่ยืนยันจาก Apps Script" : (frontendSheetId||"missing")+" / "+(spreadsheetId||"missing"), note:readerSnapshot ? "Snapshot reader identity does not independently verify Apps Script binding" : sameSheet ? "Same backend" : "GOOGLE_SHEET_ID may not match Apps Script spreadsheet"});
    if(readerSnapshot){
      rows.push({check:"Version · Snapshot Reader",status:"INFO",detail:backendVersion||"ยังไม่ยืนยัน",note:"Read-source version; not the deployed Apps Script revision"});
      rows.push({check:"Sheet ID · Read Source",status:sameSheet?"OK":"CHECK",detail:(frontendSheetId||"missing")+" / "+(spreadsheetId||"missing"),note:"Configured frontend and snapshot read-source binding only"});
    }
    if(d.phase1_diagnostics){
      const x=d.phase1_diagnostics;
      const folderKnown=typeof x.poster_folder_id_set==="boolean",logsKnown=typeof x.log_sheets_ready==="boolean",fallbackKnown=typeof x.direct_fallback_disabled==="boolean";
      rows.push({check:"ENV · KK_POSTER_FOLDER_ID", status:folderKnown && x.poster_folder_id_set ? "OK" : "CHECK", detail:folderKnown ? x.poster_folder_id_set ? "set" : "missing" : "ยังไม่ยืนยัน", note:folderKnown ? "Needed for Upload Poster" : "รอผลตรวจค่าจาก Apps Script; ไม่สรุปว่าโฟลเดอร์ขาด"});
      rows.push({check:"Log Sheets", status:logsKnown && x.log_sheets_ready ? "OK" : "CHECK", detail:logsKnown ? x.log_sheets_ready ? "15/16 logs ready" : "missing" : "ยังไม่ยืนยัน", note:logsKnown ? x.log_sheets_ready ? "15/16 logs ready" : "Run KK Admin > Setup/Repair Named Ranges" : "รอผลตรวจจาก Apps Script; ไม่สรุปว่า Log ขาด"});
      rows.push({check:"Read fallback", status:fallbackKnown && !x.direct_fallback_disabled ? "OK" : "CHECK", detail:fallbackKnown ? x.direct_fallback_disabled ? "disabled" : "emergency fallback available" : "ยังไม่ยืนยัน", note:fallbackKnown ? x.direct_fallback_disabled ? "Public website may go blank if /api/kk-data fails" : "API-first, but site can recover if Vercel ENV/API fails" : "รอผลตรวจการตั้งค่า fallback จาก Apps Script"});
    }
    return rows;
  }
  function posterSyncText(res){
    if(!res || !res.poster_url) return "";
    if(res.web_ready_found && res.web_ready_poster_url) return " และบันทึกรูปลง Web Ready แล้ว";
    if(res.web_ready_found && !res.web_ready_poster_url) return " แต่ 08_Web_Ready ยังไม่พบรูป";
    return " และบันทึกรูปแล้ว";
  }
  function posterWarningText(res){
    const warning = (res && res.poster_public_warning) || state.posterWarning || "";
    return warning ? " หมายเหตุ: ระบบอัปโหลดรูปแล้ว แต่ตั้ง public อัตโนมัติไม่ได้ ถ้ารูปไม่ขึ้น ให้ตั้งค่าโฟลเดอร์รูปเป็น Share > Anyone with the link > Viewer" : "";
  }
  function table(el, cols, rows){
    if(!el) return;
    if(!rows || !rows.length){ el.innerHTML='<tr><td class="muted">ไม่มีข้อมูล</td></tr>'; return; }
    el.innerHTML='<thead><tr>'+cols.map(c=>`<th>${esc(c.label)}</th>`).join('')+'</tr></thead><tbody>'+
      rows.map(r=>`<tr class="${esc(r&&r.__rowClass||"")}">`+cols.map(c=>`<td data-label="${esc(c.label)}">${c.render?c.render(r):esc(r[c.key]??"")}</td>`).join('')+'</tr>').join('')+'</tbody>';
  }


  function systemStatusClass(status){
    const s=String(status||"").toUpperCase();
    if(s==="OK") return "ok";
    if(s==="WARN" || s==="CHECK") return "warn";
    return "bad";
  }

  function storefrontGuardRows(integrity){
    const sf=integrity||{};
    const rows=[];
    const row=(label,count,detail,suggestion)=>rows.push({
      label,
      status:Number(count||0)>0?"WARN":"OK",
      detail:Number(count||0)>0 ? detail : "0 issues",
      suggestion:Number(count||0)>0 ? suggestion : ""
    });
    row(
      "Storefront · Package identity",
      sf.invalid_package_identity_count,
      String(sf.invalid_package_identity_count||0)+" invalid package rows",
      "ตรวจ 09_Web_Packages ให้ package_id / event_id / package_type ครบ; public proxy จะกรองแถวผิดออก"
    );
    row(
      "Storefront · Event/package mapping",
      Number(sf.orphan_package_count||0)+Number(sf.orphan_web_ready_count||0),
      String(sf.orphan_package_count||0)+" orphan packages · "+String(sf.orphan_web_ready_count||0)+" orphan web-ready events",
      "ตรวจ event_id ให้ตรงกับ Event master ก่อนเปิดขาย"
    );
    row(
      "Storefront · Availability",
      sf.negative_availability_count,
      String(sf.negative_availability_count||0)+" negative availability rows",
      "ตรวจสูตร stock/availability และอย่าปล่อยค่าติดลบสู่ public feed"
    );
    row(
      "Storefront · Published event quality",
      Number(sf.missing_poster_count||0)+Number(sf.published_past_event_count||0),
      String(sf.missing_poster_count||0)+" missing posters · "+String(sf.published_past_event_count||0)+" published past events",
      "เติม poster หรือซ่อน/ปิดงานที่พ้นวันแล้วก่อนลูกค้าเห็น"
    );
    row(
      "Storefront · Venue canonicalization",
      sf.venue_variant_group_count,
      String(sf.venue_variant_group_count||0)+" venue naming variant groups",
      "ใช้ชื่อ Venue เดิมจาก suggestion list เพื่อลดชื่อซ้ำใน Search และ Analytics"
    );
    return rows;
  }

  function bookingClosureGuardRows(data){
    const rows=[];
    const closure=data&&data.booking_closure_evidence_shadow;
    if(closure && closure.issues && closure.counts){
      const old=Number(closure.issues.historical_completed_missing_evidence||0);
      const quote=Number(closure.issues.confirmed_unpaid_with_amount_field||0);
      const missingQuote=Number(closure.issues.active_missing_package_price||0);
      const refunds=Number(closure.issues.cancelled_paid_refund_review||0);
      rows.push({label:"Booking · หลักฐานปิดงาน",status:old?"WARN":"OK",
        detail:old+" completed ยังไม่มีหลักฐานคืนเครื่อง/อัปโหลด/Drive ครบ",
        suggestion:old?"ตรวจหลักฐานจริงก่อน backfill; ห้ามแก้สถานะย้อนหลังอัตโนมัติ":""});
      if(quote)rows.push({label:"Booking · ยอดเสนอราคาเทียบยอดรับ",status:"WARN",
        detail:quote+" confirmed/unpaid มียอดในช่อง amount_received",
        suggestion:"ตรวจแยกราคาเสนอจากยอดรับเงินจริงก่อนส่งมอบเครื่อง"});
      if(missingQuote)rows.push({label:"Booking · ราคาจองยังไม่ครบ",status:"WARN",
        detail:missingQuote+" active booking ไม่มีราคาจองจาก Master คอลัมน์ X",
        suggestion:"ตรวจ package_price ใน Master ก่อนอ้างยอด Future; ห้ามใช้ amount_received แทนราคาเสนอ"});
      if(refunds)rows.push({label:"Booking · ยกเลิกแต่บันทึก paid",status:"WARN",
        detail:refunds+" รายการต้องกระทบยอด",suggestion:"ตรวจหลักฐานกับเจ้าของก่อนคืนเงินหรือปรับยอด"});
    }
    return rows;
  }

  function buildSnapshotGuardRows(data){
    const d=data||{};
    const diag=d.phase1_diagnostics||{};
    const readerSnapshot=diag.fallback_mode===true;
    const rows=[];
    const backendVersion=d.admin_api_version || diag.admin_api_version || "";
    const proxyVersion=d.frontend_proxy_version || "";
    const spreadsheetId=d.spreadsheet_id || diag.spreadsheet_id || "";
    const frontendSheetId=d.frontend_sheet_id || diag.frontend_sheet_id || "";
    rows.push({label:"Admin UI Version",status:"OK",detail:KK_ADMIN_UI_VERSION,suggestion:""});
    rows.push({label:"Apps Script Version",status:!readerSnapshot && (typeof KKSnapshotHealth.isSupportedBackend==="function"?KKSnapshotHealth.isSupportedBackend(backendVersion):backendVersion===EXPECTED_BACKEND_VERSION)?"OK":"WARN",detail:readerSnapshot?"ยังไม่ยืนยันจาก Apps Script":backendVersion||"missing",suggestion:!readerSnapshot && (typeof KKSnapshotHealth.isSupportedBackend==="function"?KKSnapshotHealth.isSupportedBackend(backendVersion):backendVersion===EXPECTED_BACKEND_VERSION)?"":"Verify deployed source; do not deploy repository 9_5_8 over 9_5_9"});
    rows.push({label:"Vercel Proxy Version",status:proxyVersion===EXPECTED_PROXY_VERSION?"OK":"WARN",detail:proxyVersion||"missing",suggestion:proxyVersion===EXPECTED_PROXY_VERSION?"":"Redeploy Vercel with latest api/kk-admin.js"});
    rows.push({label:"Sheet ID Match",status:readerSnapshot?"WARN":(spreadsheetId&&frontendSheetId&&spreadsheetId===frontendSheetId)?"OK":"FAIL",detail:readerSnapshot?"ยังไม่ยืนยันจาก Apps Script":(spreadsheetId||"missing")+" / "+(frontendSheetId||"missing"),suggestion:"GOOGLE_SHEET_ID in Vercel must match Apps Script spreadsheet"});
    if(readerSnapshot)rows.push({label:"Snapshot Reader",status:"INFO",detail:backendVersion||"ยังไม่ยืนยัน",suggestion:"Read-source version only; Apps Script health remains separate"});
    const folderKnown=typeof diag.poster_folder_id_set==="boolean",logsKnown=typeof diag.log_sheets_ready==="boolean";
    rows.push({label:"Poster Folder",status:folderKnown && diag.poster_folder_id_set?"OK":"WARN",detail:folderKnown?diag.poster_folder_id_set?"set":"missing":"ยังไม่ยืนยัน",suggestion:folderKnown ? diag.poster_folder_id_set?"":"Set Script Property KK_POSTER_FOLDER_ID before uploading posters":"รอผลตรวจค่าจาก Apps Script"});
    rows.push({label:"Audit/Error Logs",status:logsKnown && diag.log_sheets_ready?"OK":"WARN",detail:logsKnown?diag.log_sheets_ready?"ready":"missing":"ยังไม่ยืนยัน",suggestion:logsKnown ? diag.log_sheets_ready?"":"Run setup/repair in Google Sheet menu":"รอผลตรวจค่าจาก Apps Script"});
    const h=KKSnapshotHealth.assess(d);
    for(const key of KKSnapshotHealth.KEYS) rows.push({label:"Snapshot · "+key,status:h.counts[key]===null ? "FAIL" : h.counts[key]===0 ? "WARN" : "OK",detail:String(h.counts[key] ?? "invalid")+" rows",suggestion:""});
    rows.push(...storefrontGuardRows(h.storefront_integrity));
    rows.push(...bookingClosureGuardRows(d));
    rows.push({label:"Snapshot freshness",status:snapshotState.stale ? "FAIL" : "OK",detail:snapshotState.error || snapshotState.goodAt || "Not loaded",suggestion:snapshotState.stale ? "Refresh successfully before making changes" : ""});
    return rows;
  }

  function currentSystemGuardRows(){
    // Live System Health must not silently hide Booking warnings in the
    // fallback snapshot. Append the same aggregate facts exactly once.
    if(state.systemHealth && state.systemHealth.rows){
      return state.systemHealth.rows.concat(bookingClosureGuardRows(state.data||{}));
    }
    return buildSnapshotGuardRows(state.data||{});
  }

  function renderSystemGuard(){
    const rows=currentSystemGuardRows();
    const grid=$("#systemGuardGrid");
    if(grid){
      const ok=rows.filter(r=>String(r.status).toUpperCase()==="OK").length;
      const warn=rows.filter(r=>["WARN","CHECK"].includes(String(r.status).toUpperCase())).length;
      const fail=rows.filter(r=>String(r.status).toUpperCase()==="FAIL").length;
      grid.innerHTML=[
        [ok,"OK"],[warn,"ต้องเช็ก"],[fail,"ผิดปกติ"],[rows.length,"รายการตรวจ"]
      ].map(s=>`<div class="card stat system-stat ${s[1]==='ผิดปกติ'&&s[0]>0?'danger':s[1]==='ต้องเช็ก'&&s[0]>0?'warning':''}"><strong>${esc(s[0])}</strong><span>${esc(s[1])}</span></div>`).join('');
    }
    const last=$("#systemGuardLastRun");
    if(last){
      last.textContent=state.systemHealth && state.systemHealth.generated_at
        ? "Live check ล่าสุด: "+new Date(state.systemHealth.generated_at).toLocaleString("th-TH")
        : "แสดงจาก snapshot ล่าสุด กด Run Live Check เพื่อเช็ก Vercel ENV / Apps Script / public feeds แบบสด";
    }
    table($("#systemGuardTable"),[
      {label:"Check",render:r=>esc(r.label||r.check||r.key||"")},
      {label:"Status",render:r=>`<span class="pill ${systemStatusClass(r.status)}">${esc(r.status||"")}</span>`},
      {label:"Detail",render:r=>esc(r.detail||"")},
      {label:"สิ่งที่ควรทำ",render:r=>esc(r.suggestion||r.note||"")}
    ], rows);
  }

  async function runSystemGuard(btn){
    if(btn) setBusy(btn,true);
    try{
      const startedAt=Date.now();
      const results=await Promise.allSettled([api("systemHealth",{}), api("snapshotHealth",{})]);
      const base=results[0].status==="fulfilled" ? results[0].value.data : null;
      const rows=base && Array.isArray(base.rows) ? base.rows.slice() : [{label:"System Health",status:"FAIL",detail:results[0].reason?.message || "Invalid health response"}];
      const snap=results[1].status==="fulfilled" ? results[1].value.data : null;
      const snapshotError=results[1].status==="rejected" ? results[1].reason : null;
      const upstreamRoot=rows.find(r=>r && r.status==="FAIL" && (r.key==="apps_script_json" || r.key==="apps_script_reachable" || r.key==="admin_script_url" || r.key==="admin_api_key"));
      const blockedByUpstream=!snap && !!upstreamRoot;
      const blockedDetail=blockedByUpstream
        ? "Blocked by upstream root cause: "+String(upstreamRoot.detail||upstreamRoot.label||"Apps Script unavailable")
        : (snapshotError?.message || "Snapshot unavailable");

      for(const key of KKSnapshotHealth.KEYS){
        rows.push({
          label:"Snapshot · "+key,
          status:!snap ? (blockedByUpstream ? "WARN" : "FAIL") : snap.counts[key]===null ? "FAIL" : snap.counts[key]===0 ? "WARN" : "OK",
          detail:snap ? String(snap.counts[key])+" rows" : blockedDetail,
          suggestion:blockedByUpstream ? "แก้ Apps Script upstream จุดเดียวก่อน แล้ว Run Live Check ใหม่; รายการนี้เป็นผลกระทบตาม ไม่ใช่ root cause แยก" : ""
        });
      }
      rows.push({
        label:"Snapshot validation",
        status:!snap ? (blockedByUpstream ? "WARN" : "FAIL") : !snap.ok ? "FAIL" : snap.warnings.length ? "WARN" : "OK",
        detail:snap ? snap.issues.concat(snap.warnings).join("; ") || "Valid snapshot" : blockedDetail,
        suggestion:blockedByUpstream ? "Snapshot ยังตรวจไม่ได้จนกว่า Apps Script จะคืน JSON ปกติ" : ""
      });
      if(snap&&snap.storefront_integrity) rows.push(...storefrontGuardRows(snap.storefront_integrity));
      else if(state.data) rows.push(...storefrontGuardRows(KKSnapshotHealth.assess(state.data).storefront_integrity));
      rows.push({
        label:"Snapshot latency",
        status:snap ? "OK" : (blockedByUpstream ? "WARN" : "FAIL"),
        detail:snap ? snap.latency_ms+" ms (proxy round trip)" : blockedDetail
      });
      rows.push({label:"Live Check latency",status:"OK",detail:(Date.now()-startedAt)+" ms (browser round trip)"});
      const readerVersion=String(snap?.backend_version||"").startsWith("admin-direct-sheet-readonly-fallback-");
      rows.push({label:readerVersion?"Versions · UI / Proxy / Snapshot Reader":"Versions · UI / Proxy / Apps Script",status:!readerVersion && snap && snap.proxy_version===KK_ADMIN_UI_VERSION && (typeof KKSnapshotHealth.isSupportedBackend==="function"?KKSnapshotHealth.isSupportedBackend(snap.backend_version):snap.backend_version===EXPECTED_BACKEND_VERSION) ? "OK" : "WARN",detail:KK_ADMIN_UI_VERSION+" / "+(snap?.proxy_version||"unknown")+" / "+(snap?.backend_version||"unknown"),suggestion:readerVersion?"Read-source version only; Apps Script revision remains unverified":"Inspect deployed source on mismatch; never deploy repo 9_5_8 over deployed 9_5_9."});
      state.systemHealth={generated_at:new Date().toISOString(),rows,summary:{fail:rows.filter(r=>r.status==="FAIL").length,warn:rows.filter(r=>r.status==="WARN").length}};
      renderSystemGuard();
      const fail=(state.systemHealth && state.systemHealth.summary && state.systemHealth.summary.fail)||0;
      const warn=(state.systemHealth && state.systemHealth.summary && state.systemHealth.summary.warn)||0;
      showNotice(fail?`System Guard พบ ${fail} root/independent failure และ ${warn} จุดผลกระทบ/ควรเช็ก`:(warn?`System Guard พบ ${warn} จุดที่ควรเช็ก`:`System Guard ผ่านทั้งหมด`), fail?"bad":(warn?"warn":"ok"));
    }catch(e){
      showNotice(e.message,"bad");
    }finally{
      if(btn) setBusy(btn,false);
    }
  }

  function normalizeSearchText(value){
    return String(value||"").normalize("NFKC").toLocaleLowerCase("th-TH").replace(/\s+/g," ").trim();
  }
  function ensureEventSelectSearch(sel,rows,labelFor){
    if(!sel || !Array.isArray(rows) || rows.length<25) return;
    let input=sel.previousElementSibling;
    if(!(input && input.classList && input.classList.contains("event-select-search"))){
      input=document.createElement("input");
      input.type="search";
      input.className="event-select-search";
      input.placeholder="ค้นหางานก่อนเลือก";
      input.setAttribute("aria-label","ค้นหารายการงาน");
      sel.parentNode.insertBefore(input,sel);
      input.addEventListener("input",()=>{
        const all=Array.isArray(sel.__kkEventRows)?sel.__kkEventRows:[];
        const q=normalizeSearchText(input.value);
        const selected=String(sel.value||"");
        const matches=!q?all:all.filter(e=>normalizeSearchText(sel.__kkEventLabelFor(e)).includes(q));
        const visible=matches.slice(0,80);
        const selectedRow=selected && all.find(e=>String(e.event_id)===selected);
        if(selectedRow && !visible.some(e=>String(e.event_id)===selected)) visible.unshift(selectedRow);
        const placeholder=sel.__kkPlaceholder||"เลือกงาน";
        sel.innerHTML=`<option value="">${esc(matches.length?placeholder:"ไม่พบงานที่ค้นหา")}</option>`+
          visible.map(e=>opt(e.event_id,sel.__kkEventLabelFor(e))).join("");
        if(selected && visible.some(e=>String(e.event_id)===selected)) sel.value=selected;
      });
    }
    sel.__kkEventRows=rows.slice();
    sel.__kkEventLabelFor=labelFor;
    sel.__kkPlaceholder=sel.options&&sel.options[0]?sel.options[0].textContent:"เลือกงาน";
    input.hidden=false;
    if(String(input.value||"").trim()) input.dispatchEvent(new Event("input"));
  }

  function fillSelects(){
    const data=state.data||{};
    qsa('select[data-source="events"]').forEach(sel=>{
      const current=sel.value;
      const isBooking=!!sel.closest("#bookingForm");
      const isOverride=!!sel.closest("#eventPriceOverrideForm");
      const isEditEvent=!!sel.closest("#eventUpdateForm");
      const rows=(data.events||[])
        .filter(e=>String(e.event_id||"").trim())
        // Booking: show only current/upcoming open events that still have bookable packages.
        .filter(e=>!isBooking || (isActiveEvent(e) && isTodayOrFuture(e.event_date) && eventHasBookablePackage(e.event_id)))
        // Price override: show only current/upcoming open events, not past/closed/draft events.
        .filter(e=>!isOverride || (isEventOpen(e) && isTodayOrFuture(e.event_date)))
        // Edit Event: show only current/upcoming open events to prevent accidental edits on past events.
        .filter(e=>!isEditEvent || (isEventOpen(e) && isTodayOrFuture(e.event_date)))
        .filter(e=>(isBooking||isOverride||isEditEvent) || String(e.status||"").toLowerCase().trim()!=="closed")
        .sort(compareEventsByDateAsc);
      const placeholder=isBooking ? "เลือกงานที่ยังว่าง" : (isOverride ? "เลือกงานวันนี้/อนาคต" : (isEditEvent ? "เลือกงานวันนี้/อนาคต" : "เลือกงาน"));
      const emptyText=isBooking ? "ไม่มีงานที่ว่างให้จอง" : (isOverride ? "ไม่มีงานวันนี้/อนาคตให้แก้ราคา" : (isEditEvent ? "ไม่มีงานวันนี้/อนาคตให้แก้ไข" : placeholder));
      const labelFor=e=>{
        let packageMarker="";
        if(isOverride){
          const info=packageVisibilityState(e.event_id);
          packageMarker=info.kind==="hidden" ? " · 🟢 ซ่อนแล้ว" :
            (info.kind==="mixed" ? ` · 🟡 ซ่อน ${info.hidden}/${info.total}` :
              (info.kind==="visible" ? " · 🔴 ยังแสดง" : " · ⚪ ไม่มี Web Package"));
        }
        const eventMarker=isOverride ? (e.active_on_web===false ? " · ⛔ การ์ดซ่อน" : " · 👁 การ์ดแสดง") : "";
        return `${e.event_name} · ${fmtDate(e.event_date)}${packageMarker}${eventMarker}${isEditEvent && e.active_on_web===false ? " · ซ่อนเว็บ" : ""}`;
      };
      sel.innerHTML=`<option value="">${esc(rows.length ? placeholder : emptyText)}</option>`+rows.map(e=>opt(e.event_id,labelFor(e))).join('');
      if(current && rows.some(e=>String(e.event_id)===String(current))) sel.value=current;
      ensureEventSelectSearch(sel,rows,labelFor);
    });
    qsa('select[data-source="packages"]').forEach(sel=>{
      if(sel.closest("#bookingForm")) return;
      const current=sel.value;
      sel.innerHTML='<option value="">เลือกแพ็กเกจ</option>'+(data.packages||[])
        .filter(p=>p.active!==false)
        .map(p=>opt(p.template_id, `${p.display_name||p.template_id} · ${money(p.standard_price)}฿`)).join('');
      if(current) sel.value=current;
    });
    populateBookingPackages();
    populateEventOverrideForm();
    {
      const bulkForm=$("#eventPriceOverrideForm");
      renderEventBulkPriceEditor(bulkForm && bulkForm.elements.event_id ? bulkForm.elements.event_id.value : "");
    }
    populateEventUpdateForm();
    renderBatchPosterMirrorSummary();
    populatePackageUpdateForm();
    populateBookingEditForm();
    renderCreateEventPriceOverrides();
  }

  function listActiveExternalPosterEvents(){
    const events=(state.data && state.data.events)||[];
    const todayKey=fmtDate(new Date());
    return events.filter(e=>{
      if(!e || e.active_on_web===false) return false;
      if(String(e.status||e.event_status||"").toLowerCase()==="closed") return false;
      const dKey=fmtDate(e.event_date);
      if(dKey && todayKey && dKey<todayKey) return false;
      const u=String(e.poster_url||e.poster_image_url||"").trim();
      if(!/^https:\/\//i.test(u)) return false;
      if(/(?:drive\.google\.com|lh3\.googleusercontent\.com|drive\.usercontent\.google\.com)/i.test(u)) return false;
      return true;
    });
  }
  function renderBatchPosterMirrorSummary(){
    const sum=$("#batchMirrorPostersSummary");
    const btn=$("#batchMirrorPostersBtn");
    if(!sum && !btn) return;
    const ext=listActiveExternalPosterEvents();
    if(sum) sum.textContent=ext.length ? `พบ ${ext.length} งานที่ยังใช้ลิงก์โปสเตอร์ภายนอก` : "โปสเตอร์งานที่เปิดขายทุกงานอยู่ใน Google Drive แล้ว";
    if(btn) btn.disabled=ext.length===0;
  }


  function normalizePriceGroup(v){
    const s=String(v||"").toUpperCase().trim().replace(/\s+/g,"_");
    if(["ZEISS_2_35X","ZEISS_235X","ZEISS_2.35X","G1","LENS_VIVO","LENS_VIVO_2_35X"].includes(s)) return "LENS_VIVO_2_35X";
    if(!s || s==="NONE" || s==="-") return "NONE";
    return s;
  }
  function canonicalPackageKey(row){
    const type=String(row && (row.package_type||row.type) || "").toLowerCase().trim();
    const model=String(row && (row.model_group||row.phone_group) || "").toUpperCase().trim() || "NONE";
    const lens=normalizePriceGroup(row && (row.lens_group||row.lensGroup));
    return [type, model, lens].join("|");
  }
  function latestOverride(eventId, templateId){
    const d=state.data||{};
    const eid=String(eventId||"").trim();
    const tpl=String(templateId||"").trim();
    const rows=(d.overrides||[]).filter(o=>String(o.event_id||"").trim()===eid && String(o.template_id||"").trim()===tpl);
    return rows.length ? rows[rows.length-1] : null;
  }
  function latestOverrideByCanonical(eventId, pkg){
    const exact=latestOverride(eventId, pkg && pkg.template_id);
    if(exact) return exact;
    const d=state.data||{};
    const eid=String(eventId||"").trim();
    const key=canonicalPackageKey(pkg||{});
    const packageByTemplate={};
    (d.packages||[]).forEach(p=>{ packageByTemplate[String(p.template_id||"").trim()]=p; });
    const rows=(d.overrides||[]).filter(o=>{
      if(String(o.event_id||"").trim()!==eid) return false;
      const base=packageByTemplate[String(o.template_id||"").trim()];
      return base && canonicalPackageKey(base)===key;
    });
    return rows.length ? rows[rows.length-1] : null;
  }
  function webPackageFor(eventId, pkg){
    const eid=String(eventId||"").trim();
    const tpl=String(pkg && pkg.template_id || "").trim();
    const rows=webPackagesForEvent(eid);
    return rows.find(w=>templateIdFromWebPackage(w)===tpl) || rows.find(w=>canonicalPackageKey(w)===canonicalPackageKey(pkg||{})) || null;
  }
  function expectedPriceFor(eventId, pkg){
    const o=latestOverrideByCanonical(eventId, pkg);
    const raw=o && o.override_price!==undefined && o.override_price!==null && String(o.override_price).trim()!=="" ? o.override_price : pkg.standard_price;
    return toNum(raw);
  }
  function pricingRows(data){
    const d=data||{};
    const events=(d.events||[]).filter(e=>isActiveEvent(e) && isTodayOrFuture(e.event_date)).slice().sort(compareEventsByDateAsc);
    const packages=(d.packages||[]).filter(p=>p.active!==false && String(p.template_id||"").trim());
    if(!state.pricingEventFilter && events.length) state.pricingEventFilter=events[0].event_id;
    const q=String(state.pricingSearch||"").trim().toLowerCase();
    const rows=[];
    events.forEach(e=>{
      packages.forEach(pkg=>{
        const o=latestOverrideByCanonical(e.event_id, pkg);
        const wp=webPackageFor(e.event_id, pkg);
        const master=toNum(pkg.standard_price);
        const expected=expectedPriceFor(e.event_id, pkg);
        const publicPrice=wp ? toNum(wp.price) : 0;
        const overrideHasPrice=!!(o && o.override_price!==undefined && o.override_price!==null && String(o.override_price).trim()!=="");
        const activeOverride=o && o.active_override!==undefined && o.active_override!==null && String(o.active_override).trim()!=="" ? String(o.active_override).trim() : "";
        const hiddenByOverride=activeOverride.toLowerCase()==="false";
        const isMismatch=wp ? (publicPrice!==expected) : false;
        const status=hiddenByOverride ? "HIDDEN" : (!wp ? "NO WEB ROW" : (isMismatch ? "CHECK" : "OK"));
        const row={event:e, pkg, override:o, web:wp, master, expected, publicPrice, overrideHasPrice, activeOverride, hiddenByOverride, isMismatch, status};
        const hay=[e.event_name,e.event_id,pkg.display_name,pkg.template_id,pkg.package_type,pkg.model_group,pkg.lens_group,master,expected,publicPrice,status].join(" ").toLowerCase();
        if(q && !hay.includes(q)) return;
        rows.push(row);
      });
    });
    let filtered=rows;
    if(state.pricingScope==="mismatch") filtered=rows.filter(r=>r.status!=="OK" && r.status!=="HIDDEN");
    else if(state.pricingScope!=="upcoming") filtered=rows.filter(r=>String(r.event.event_id)===String(state.pricingEventFilter));
    return filtered;
  }
  function renderPricingCenter(data){
    const eventSel=$("#pricingEventFilter");
    if(eventSel){
      const events=(data.events||[]).filter(e=>isActiveEvent(e) && isTodayOrFuture(e.event_date)).slice().sort(compareEventsByDateAsc);
      if(!state.pricingEventFilter && events.length) state.pricingEventFilter=events[0].event_id;
      const current=state.pricingEventFilter;
      eventSel.innerHTML=events.length ? events.map(e=>opt(e.event_id, `${e.event_name} · ${fmtDate(e.event_date)}`)).join("") : '<option value="">ไม่มีงานเปิดอยู่</option>';
      if(current && events.some(e=>String(e.event_id)===String(current))) eventSel.value=current;
      else if(events[0]){ eventSel.value=events[0].event_id; state.pricingEventFilter=events[0].event_id; }
    }
    const rows=pricingRows(data||{});
    const allRows=pricingRows(Object.assign({}, data||{}));
    const mismatch=allRows.filter(r=>r.status!=="OK" && r.status!=="HIDDEN").length;
    const overrides=allRows.filter(r=>r.overrideHasPrice || r.activeOverride).length;
    const visible=rows.filter(r=>r.web && !r.hiddenByOverride).length;
    if($("#pricingKpis")) $("#pricingKpis").innerHTML=[
      [rows.length,"แถวที่แสดง"], [overrides,"ราคาเฉพาะงาน"], [mismatch,"ควรเช็ก"], [visible,"แพ็กเกจบนเว็บ"]
    ].map(x=>`<div><strong>${esc(x[0])}</strong><span>${esc(x[1])}</span></div>`).join("");
    if($("#pricingCenterCount")) $("#pricingCenterCount").textContent=`${Math.min(state.pricingLimit,rows.length)} / ${rows.length} รายการ · CHECK ${mismatch}`;
    const pricingMore=$("#pricingLoadMoreBtn");
    if(pricingMore){
      pricingMore.hidden=Math.min(state.pricingLimit,rows.length)>=rows.length;
      if(!pricingMore.hidden) pricingMore.textContent=`แสดงราคาเพิ่ม (${Math.max(0,rows.length-state.pricingLimit)})`;
    }
    table($("#pricingCenterTable"),[
      {label:"งาน",render:r=>`<strong>${esc(r.event.event_name)}</strong><br><small>${esc(fmtDate(r.event.event_date))}</small>`},
      {label:"แพ็กเกจ",render:r=>`<strong>${esc(r.pkg.display_name||r.pkg.template_id)}</strong><br><small>${esc(r.pkg.package_type||"")} · ${esc(r.pkg.template_id||"")}</small>`},
      {label:"ราคาหลัก",render:r=>`${esc(money(r.master))}฿`},
      {label:"Override",render:r=>r.overrideHasPrice ? `<strong>${esc(money(r.override.override_price))}฿</strong><br><small>${esc(r.activeOverride||"ไม่เปลี่ยน")}</small>` : `<span class="muted">ใช้ราคาหลัก</span>`},
      {label:"ลูกค้าเห็นจริง",render:r=>r.web ? `<strong>${esc(money(r.publicPrice))}฿</strong><br><small>เหลือ ${esc(r.web.available_count||0)} · ${esc(r.web.package_status||"")}</small>` : `<span class="pill warn">ไม่มี Web row</span>`},
      {label:"สถานะ",render:r=>`<span class="pill ${r.status==="OK"?"ok":(r.status==="HIDDEN"?"warn":"bad")}">${esc(r.status)}</span><br><small>ควรเป็น ${esc(money(r.expected))}฿</small>`},
      {label:"Action",render:r=>`<div class="row-actions"><button class="btn tiny ghost" type="button" data-pricing-edit="${esc(r.event.event_id)}|${esc(r.pkg.template_id)}">เปิดฟอร์ม</button>${r.override?`<button class="btn tiny secondary" type="button" data-pricing-apply="${esc(r.event.event_id)}|${esc(r.pkg.template_id)}">Apply</button>`:""}</div>`}
    ], rows.slice(0,state.pricingLimit));
  }
  function pricingSummaryText(){
    return pricingRows(state.data||{}).map(r=>[
      r.status,
      r.event.event_name,
      fmtDate(r.event.event_date),
      r.pkg.display_name||r.pkg.template_id,
      `master=${money(r.master)}`,
      `override=${r.overrideHasPrice?money(r.override.override_price):"-"}`,
      `public=${r.web?money(r.publicPrice):"NO_WEB_ROW"}`
    ].join(" | ")).join("\n");
  }

  function activeAssetReservations(bookings, assetId, assetType){
    const key=assetType==="lens" ? "lens_asset_id" : "phone_asset_id";
    return (bookings||[])
      .filter(b=>isActiveBookingStatus(b.booking_status) && String(b[key]||"").trim()===String(assetId||"").trim())
      .slice()
      .sort((a,b)=>{
        const da=parseLocalDate(a.event_date), db=parseLocalDate(b.event_date);
        return (da?da.getTime():0)-(db?db.getTime():0);
      });
  }
  function renderAssetReservation(asset, bookings){
    const rows=activeAssetReservations(bookings, asset.asset_id, String(asset.asset_type||"").toLowerCase());
    if(!rows.length) return `<span class="pill ok">ยังไม่ถูกจัดให้ Booking</span><br><small>สถานะ available หมายถึงสภาพอุปกรณ์พร้อมใช้งาน ไม่ใช่คิวว่างทุกวัน</small>`;
    const first=rows[0];
    const more=rows.length>1 ? ` +${rows.length-1} คิว` : "";
    return `<span class="pill warn">จอง ${esc(fmtDate(first.event_date))}${esc(more)}</span><br><small>${esc(first.event_name||first.event_id||"-")} · ${esc(first.customer_name||"-")} · ${esc(bookingLifecycleLabel(first.booking_status))}</small>`;
  }


  function populateEntrySuggestions(data){
    const d=data||{};
    const venueList=$("#venueOptions");
    if(venueList){
      const seen=new Set();
      const venues=(d.events||[])
        .map(e=>String(e&&e.venue||"").trim())
        .filter(Boolean)
        .filter(v=>{const key=v.toLocaleLowerCase("en-US");if(seen.has(key))return false;seen.add(key);return true;})
        .sort((a,b)=>a.localeCompare(b,"en"));
      venueList.replaceChildren(...venues.map(v=>{
        const o=document.createElement("option");
        o.value=v;
        return o;
      }));
    }

    function fillAssetList(id,type){
      const list=$(id);
      if(!list)return;
      const rows=(d.assets||[])
        .filter(a=>String(a&&a.asset_type||"").toLowerCase()===type)
        .sort((a,b)=>{
          const ar=String(a&&a.status||"").toLowerCase()==="available"?0:1;
          const br=String(b&&b.status||"").toLowerCase()==="available"?0:1;
          return ar-br || String(a&&a.asset_id||"").localeCompare(String(b&&b.asset_id||""));
        });
      list.replaceChildren(...rows.map(a=>{
        const o=document.createElement("option");
        o.value=String(a.asset_id||"").trim();
        const model=String(a.model_display||a.model_group||"").trim();
        const status=String(a.status||"-").trim();
        const rentable=a.rentable===false?"not rentable":"rentable";
        o.label=[model,status,rentable].filter(Boolean).join(" · ");
        return o;
      }).filter(o=>o.value));
    }
    fillAssetList("#phoneAssetOptions","phone");
    fillAssetList("#lensAssetOptions","lens");
  }

  const BULK_STAGES=[
    {key:"prepared",label:"เตรียม"},
    {key:"picked_up",label:"รับเครื่อง"},
    {key:"returned",label:"คืนเครื่อง"},
    {key:"uploaded",label:"อัพไฟล์แล้ว"},
    {key:"completed",label:"ปิดงาน"}
  ];
  const BULK_STAGE_RANK={pending:0,confirmed:0,prepared:1,picked_up:2,returned:3,uploaded:4,completed:5,cancelled:-1,no_show:-1};
  const BULK_RANK_TO_STATUS={0:"confirmed",1:"prepared",2:"picked_up",3:"returned",4:"uploaded",5:"completed"};

  function bulkBookingKey(b){
    const id=String(b&&b.booking_id||"").trim();
    if(id) return id;
    const row=String(b&&b.row_number||"").trim();
    return row ? "row:"+row : "";
  }
  function findBookingByBulkKey(key){
    const target=String(key||"").trim();
    if(!target) return null;
    return (((state.data||{}).bookings)||[]).find(b=>bulkBookingKey(b)===target) || null;
  }
  function bulkChecklistBookings(){
    const all=(((state.data||{}).bookings)||[]).filter(b=>bulkBookingKey(b));
    const q=String(state.bulkSearch||"").trim().toLowerCase();
    const evFilter=String(state.bulkEventFilter||"").trim();
    const stFilter=String(state.bulkStatusFilter||"active").trim();
    return all.filter(b=>{
      const st=normalizeBookingStatus(b.booking_status);
      if(stFilter==="active" && ["completed","cancelled","no_show"].includes(st)) return false;
      if(stFilter==="awaiting_pickup" && !["pending","confirmed","prepared"].includes(st)) return false;
      if(stFilter==="picked_up" && st!=="picked_up") return false;
      if(stFilter==="returned" && st!=="returned") return false;
      if(stFilter==="uploaded" && st!=="uploaded") return false;
      if(evFilter && String(b.event_id||b.event_name||"").trim()!==evFilter) return false;
      if(q){
        const hay=[b.customer_name,b.customer_phone,b.customer_contact,b.event_name,b.booking_id,b.phone_model_name,b.package_name].join(" ").toLowerCase();
        if(!hay.includes(q)) return false;
      }
      return true;
    }).sort((a,b)=>{
      const da=String(a.event_date||"9999-99-99").localeCompare(String(b.event_date||"9999-99-99"));
      if(da!==0) return da;
      return String(a.customer_name||"").localeCompare(String(b.customer_name||""),"th");
    });
  }
  function updateBulkToolbarUi(visibleRows){
    const selCount=state.bulkSelectedBookingKeys.size;
    const pendingCount=state.bulkPendingStatusByKey.size;
    if($("#bulkSelectedCount")) $("#bulkSelectedCount").textContent=`เลือกแล้ว ${selCount} รายการ`;
    if($("#bulkCustomerSummaryBadge")) $("#bulkCustomerSummaryBadge").textContent=`${visibleRows.length} รายการ`;
    const pendingWrap=$("#bulkPendingActions");
    if(pendingWrap){
      pendingWrap.hidden=pendingCount===0;
      if($("#bulkPendingBadge")) $("#bulkPendingBadge").textContent=`รอการบันทึก ${pendingCount} แถว`;
      if($("#bulkSavePendingBtn")) $("#bulkSavePendingBtn").textContent=`บันทึกที่ติ๊กทั้งหมด (${pendingCount})`;
    }
    const allCb=$("#bulkSelectAllCb");
    if(allCb){
      const visKeys=visibleRows.map(bulkBookingKey);
      const checkedInVis=visKeys.filter(k=>state.bulkSelectedBookingKeys.has(k)).length;
      allCb.checked=visKeys.length>0 && checkedInVis===visKeys.length;
      allCb.indeterminate=checkedInVis>0 && checkedInVis<visKeys.length;
    }
  }
  function renderBulkCustomerChecklist(){
    const tableEl=$("#customerBulkChecklistTable");
    if(!tableEl) return;
    const allBookings=((state.data||{}).bookings)||[];
    const eventSelect=$("#bulkCustomerEventFilter");
    if(eventSelect){
      const currentVal=state.bulkEventFilter || eventSelect.value || "";
      const seenEvents=new Map();
      allBookings.forEach(b=>{
        const key=String(b.event_id||b.event_name||"").trim();
        if(!key || seenEvents.has(key)) return;
        const label=`${b.event_name||key}${b.event_date ? " ("+fmtDate(b.event_date)+")" : ""}`;
        seenEvents.set(key,label);
      });
      const opts=['<option value="">ทุกงาน</option>'];
      Array.from(seenEvents.entries()).sort((a,b)=>a[1].localeCompare(b[1],"th")).forEach(([k,label])=>{
        opts.push(`<option value="${esc(k)}"${k===currentVal?" selected":""}>${esc(label)}</option>`);
      });
      eventSelect.innerHTML=opts.join("");
      eventSelect.value=currentVal;
    }

    const rows=bulkChecklistBookings();
    const visible=rows.slice(0,150);
    if(!visible.length){
      tableEl.innerHTML='<thead><tr><th>เช็กลิสต์ลูกค้า</th></tr></thead><tbody><tr><td class="empty-note">ไม่พบรายการลูกค้าที่ตรงกับตัวกรอง</td></tr></tbody>';
      updateBulkToolbarUi([]);
      return;
    }
    const head=`<thead><tr>
      <th style="width:38px"><input type="checkbox" id="bulkSelectAllCb" class="bulk-select-cb" aria-label="เลือกทั้งหมดที่แสดง" /></th>
      <th>ลูกค้า / ติดต่อ</th>
      <th>งาน / วันงาน / รุ่น</th>
      <th>สถานะ</th>
      <th>ติ๊กสถานะ (เรียงตามขั้น)</th>
    </tr></thead>`;
    const bodyRows=visible.map(b=>{
      const key=bulkBookingKey(b);
      const currentSt=normalizeBookingStatus(b.booking_status);
      const pendingSt=state.bulkPendingStatusByKey.get(key) || "";
      const effectiveSt=pendingSt || currentSt;
      const currentRank=BULK_STAGE_RANK[currentSt] ?? 0;
      const effectiveRank=BULK_STAGE_RANK[effectiveSt] ?? 0;
      const isSelected=state.bulkSelectedBookingKeys.has(key);
      const customerKey=b.customer_key || b.customer_phone || b.customer_contact || b.customer_name || "";
      const unpaidBadge=isUnpaidPayment(b.payment_status) ? ' <span class="pill warn">ยังไม่จ่าย</span>' : '';
      const statusCls=['cancelled','no_show'].includes(effectiveSt)?'bad':(['returned','uploaded','completed'].includes(effectiveSt)?'ok':'warn');
      const pendingArrow=pendingSt && pendingSt!==currentSt ? `<div class="muted" style="font-size:11px;margin-top:3px">เดิม: ${esc(bookingLifecycleLabel(currentSt))} → <strong>${esc(bookingLifecycleLabel(pendingSt))}</strong></div>` : '';
      const stageChecks=BULK_STAGES.map(st=>{
        const stageRank=BULK_STAGE_RANK[st.key];
        const checked=effectiveRank>=stageRank && effectiveRank>0;
        const isPendingStage=Boolean(pendingSt && pendingSt!==currentSt && checked && currentRank<stageRank) || (pendingSt===st.key);
        const cls="bulk-stage-check"+(isPendingStage?" is-pending":(checked?" is-done":""));
        return `<label class="${cls}"><input type="checkbox" data-bulk-stage-key="${esc(key)}" data-bulk-stage-status="${esc(st.key)}"${checked?" checked":""} /><span>${esc(st.label)}</span></label>`;
      }).join("");
      const rowCls=[pendingSt&&pendingSt!==currentSt?"bulk-row-pending":"", isSelected?"bulk-row-selected":""].filter(Boolean).join(" ");
      return `<tr class="${rowCls}" data-bulk-row-key="${esc(key)}">
        <td><input type="checkbox" class="bulk-select-cb" data-bulk-select-row="${esc(key)}"${isSelected?" checked":""} aria-label="เลือก ${esc(b.customer_name||key)}" /></td>
        <td>
          <div><strong>${esc(b.customer_name||"-")}</strong></div>
          <div class="muted" style="font-size:12px">${esc([b.customer_phone,b.customer_contact].filter(Boolean).join(" / ")||"-")}</div>
          ${customerKey?`<button class="mini-btn" type="button" data-customer-key="${esc(customerKey)}" style="margin-top:4px">ดู CRM</button>`:""}
        </td>
        <td>
          <div><strong>${esc(b.event_name||b.event_id||"-")}</strong></div>
          <div class="muted" style="font-size:12px">${esc(fmtDate(b.event_date))} · ${esc(b.phone_model_name||b.package_name||"-")}${unpaidBadge}</div>
        </td>
        <td>
          <span class="pill ${statusCls}">${esc(bookingLifecycleLabel(effectiveSt))}</span>
          ${pendingArrow}
        </td>
        <td><div class="bulk-stage-group">${stageChecks}</div></td>
      </tr>`;
    }).join("");
    tableEl.innerHTML=head+"<tbody>"+bodyRows+"</tbody>";
    updateBulkToolbarUi(visible);
  }
  async function confirmBulkBookingPreview({actionLabel,updates,skipped}){
    const unpaidCount=updates.filter(u=>['picked_up','returned','uploaded','completed'].includes(u.targetStatus) && isUnpaidPayment(u.booking.payment_status)).length;
    const warnLine=unpaidCount ? `⚠️ มี ${unpaidCount} รายการที่สถานะชำระเงินยังเป็น unpaid — ตรวจยอดรับเงินจริงด้วย` : "ระบบจะอัปเดตทีละรายการอย่างปลอดภัยด้วย booking_id และรีเฟรชหลังเสร็จ 1 ครั้ง";
    const dialog=$("#batchPreviewDialog");
    if(!dialog || typeof dialog.showModal!=="function"){
      const names=updates.slice(0,10).map(u=>`- ${u.booking.customer_name||u.key} → ${bookingLifecycleLabel(u.targetStatus)}`).join("\n");
      return confirm(`${actionLabel} (${updates.length} รายการ)\n${warnLine}\n\n${names}${updates.length>10?"\n...":""}`);
    }
    $("#batchPreviewTitle").textContent=`${actionLabel} · ${updates.length} รายการ`;
    $("#batchPreviewImpact").textContent=warnLine;
    $("#batchPreviewSkipped").textContent=skipped ? `ข้าม ${skipped} รายการที่อยู่สถานะเป้าหมายแล้ว` : "ไม่มีรายการซ้ำที่ต้องข้าม";
    $("#batchPreviewList").innerHTML=updates.map(u=>`<div class="batch-preview-item"><strong>${esc(u.booking.customer_name||u.key)}</strong><span>${esc(u.booking.event_name||"")} · ${esc(bookingLifecycleLabel(u.booking.booking_status))} → <b>${esc(bookingLifecycleLabel(u.targetStatus))}</b></span></div>`).join("");
    $("#batchPreviewConfirm").textContent=`ยืนยันอัปเดต ${updates.length} รายการ`;
    return new Promise(resolve=>{
      const yes=$("#batchPreviewConfirm"), no=$("#batchPreviewCancel");
      const finish=value=>{yes.onclick=null;no.onclick=null;try{dialog.close();}catch(_){}resolve(value);};
      yes.onclick=()=>finish(true); no.onclick=()=>finish(false);
      dialog.oncancel=ev=>{ev.preventDefault();finish(false);};
      dialog.showModal();
    });
  }
  async function executeBulkBookingUpdates(rawUpdates,actionLabel){
    const validUpdates=[];
    let skipped=0;
    for(const u of rawUpdates){
      if(!u || !u.booking || !u.targetStatus) continue;
      const cur=normalizeBookingStatus(u.booking.booking_status);
      if(cur===u.targetStatus){ skipped+=1; continue; }
      validUpdates.push(u);
    }
    if(!validUpdates.length){
      return showNotice(skipped ? `ทุกรายการ (${skipped}) อยู่ในสถานะเป้าหมายแล้ว` : "ไม่มีรายการที่ต้องอัปเดต","warn");
    }
    const ok=await confirmBulkBookingPreview({actionLabel,updates:validUpdates,skipped});
    if(!ok) return;
    const prog=$("#bulkProgressBar");
    if(prog){ prog.classList.remove("hidden"); prog.textContent=`กำลังอัปเดต 0/${validUpdates.length} รายการ...`; }
    let successCount=0;
    const failed=[];
    for(let i=0;i<validUpdates.length;i++){
      const u=validUpdates[i];
      if(prog) prog.textContent=`กำลังอัปเดต ${i+1}/${validUpdates.length}: ${u.booking.customer_name||u.key} → ${bookingLifecycleLabel(u.targetStatus)}...`;
      try{
        const payload=Object.assign(bookingMutationIdentity(u.booking,u.booking.row_number),{booking_status:u.targetStatus});
        await api("updateBooking",payload);
        successCount+=1;
        state.bulkPendingStatusByKey.delete(u.key);
        state.bulkSelectedBookingKeys.delete(u.key);
      }catch(err){
        failed.push(`${u.booking.customer_name||u.key}: ${err&&err.message||"error"}`);
      }
    }
    if(prog){ prog.textContent=""; prog.classList.add("hidden"); }
    await refresh();
    if(failed.length){
      showNotice(`อัปเดตสำเร็จ ${successCount}/${validUpdates.length} รายการ · ไม่สำเร็จ ${failed.length}: ${failed.slice(0,2).join(" | ")}`,"warn");
    }else{
      showNotice(`อัปเดตสถานะสำเร็จทั้งหมด ${successCount} รายการ (${actionLabel})`,"ok");
    }
  }

  function renderCustomerPanels(customerHistory){
    renderBulkCustomerChecklist();
    if($("#customerStatsCount")) $("#customerStatsCount").textContent=customerHistory.length+" รายการ";
    table($("#customerStatsTable"),[
      {label:"ลูกค้า",key:"customer_name"},
      {label:"ติดต่อ",render:r=>esc([r.customer_contact,r.customer_phone].filter(Boolean).join(" / "))},
      {label:crmArchiveReady()?"เช่าสำเร็จรวม":"เช่าสำเร็จใน Master",render:r=>esc(r.rental_count||0)},
      {label:"เช่าล่าสุด",render:r=>esc(fmtDate(r.last_rental_date))},
      {label:"งานล่าสุด",key:"last_event_name"},
      {label:"CRM",render:r=>`<button class="mini-btn" type="button" data-customer-key="${esc(r.customer_key)}">ดูประวัติ</button>`}
    ], customerHistory.slice(0,50));

    const q=String((document.getElementById("customerSearch")||{}).value||"").trim().toLowerCase();
    const filteredCustomers=customerHistory.filter(c=>{
      const hay=[c.customer_name,c.customer_contact,c.customer_phone,c.last_event_name].join(" ").toLowerCase();
      return !q || hay.includes(q);
    });
    table($("#customersTable"),[
      {label:"ลูกค้า",key:"customer_name"},
      {label:"เบอร์/LINE",render:r=>esc([r.customer_phone,r.customer_contact].filter(Boolean).join(" / "))},
      {label:crmArchiveReady()?"เช่าสำเร็จรวม":"เช่าสำเร็จใน Master",render:r=>`<strong>${esc(r.rental_count||0)}</strong> ครั้ง`},
      {label:"เช่าล่าสุด",render:r=>esc(fmtDate(r.last_rental_date))},
      {label:"งานล่าสุด",key:"last_event_name"},
      {label:"ดู",render:r=>`<button class="mini-btn${String(state.selectedCustomerKey)===String(r.customer_key)?' active':''}" type="button" data-customer-key="${esc(r.customer_key)}">ดูประวัติ</button>`}
    ], filteredCustomers.slice(0,100));
    renderCustomerDetail(customerHistory);
  }

  function render(options={}){
    const d=state.data||{};
    const isFreshData=state.selectsSnapshotRef!==state.data;
    const isRealBrowser=typeof window!=="undefined" && typeof window.requestAnimationFrame==="function";
    const renderAllTabs=!!options.all || !isRealBrowser;
    const targetTab=options.tab || activeTabId() || "overview";
    const ALL_LAZY_TABS=["overview","today","assets","health","customers","reports","pricing","packages"];
    if(!options.tab && !renderAllTabs && state.dirtyTabs){
      ALL_LAZY_TABS.forEach(t=>{ if(t!==targetTab) state.dirtyTabs.add(t); });
    }
    const shouldRender=tab=>renderAllTabs || targetTab===tab;
    if(state.dirtyTabs && !renderAllTabs) state.dirtyTabs.delete(targetTab);
    if(renderAllTabs && state.dirtyTabs) state.dirtyTabs.clear();

    if(isFreshData){
      populateEntrySuggestions(d);
    }
    ["reportRange","reportStart","reportEnd","reportStatusMode"].forEach(id=>{ const el=$("#"+id); if(el && state[id]!==undefined && el.value!==state[id]) el.value=state[id]; });
    const events=d.events||[], packages=d.packages||[], overrides=d.overrides||[], assets=d.assets||[], bookings=d.bookings||[], today=KKSnapshotHealth.todayBookings(d), customers=d.customers||[];
    const currentBookings=KKSnapshotHealth.currentBookings(d);
    let _customerHistory=null;
    const getCustomerHistory=()=>{
      if(_customerHistory===null) _customerHistory=customerHistoryRows(crmBookingRows(), crmArchiveReady()?[]:customers);
      return _customerHistory;
    };

    if(shouldRender("overview")){
      const openEventRowsAll=sortedOpenEvents(events);
      const bookingRowsAll=sortedBookings(currentBookings);
      const eventsQ=($("#eventsSearch") && $("#eventsSearch").value) || "";
      const bookingsQ=($("#bookingsSearch") && $("#bookingsSearch").value) || "";
      const openEventRows=openEventRowsAll.filter(r=>containsQuery(r,["event_name","venue","event_id"],eventsQ));
      const bookingRows=bookingRowsAll.filter(r=>containsQuery(r,["customer_name","customer_phone","customer_contact","event_name","event_id","package_display","package_type"],bookingsQ));
      const actionRows=buildActionRows(d);
      const shownActionRows=filterActionRows(actionRows);
      renderActionToolbar(actionRows);
      const customerHistory=getCustomerHistory();
      const openEvents=openEventRowsAll.length;
      const phones=assets.filter(a=>a.asset_type==="phone" && a.rentable!==false && String(a.status||"").toLowerCase()==="available").length;
      const lenses=assets.filter(a=>a.asset_type==="lens" && a.rentable!==false && String(a.status||"").toLowerCase()==="available").length;
      const reservedPhoneAssets=new Set(bookings.filter(b=>isActiveBookingStatus(b.booking_status) && String(b.phone_asset_id||"").trim()).map(b=>String(b.phone_asset_id).trim())).size;
      const reservedLensAssets=new Set(bookings.filter(b=>isActiveBookingStatus(b.booking_status) && String(b.lens_asset_id||"").trim()).map(b=>String(b.lens_asset_id).trim())).size;
      const activeBookings=currentBookings.filter(b=>isWorkflowOpenStatus(b.booking_status)).length;
      if($("#statsGrid")) $("#statsGrid").innerHTML=[
        [openEvents,"งานเปิดอยู่"],[packages.filter(p=>p.active!==false).length,"แพ็กเกจ active"],[overrides.length,"ราคาเฉพาะงาน"],[phones,"มือถือพร้อมใช้งาน"],[reservedPhoneAssets,"มือถือถูกจัดให้ Booking"],[lenses,"เลนส์พร้อมใช้งาน"],[reservedLensAssets,"เลนส์ถูกจัดให้ Booking"],[activeBookings,"Booking active"],[today.length,"งานที่ต้องทำวันนี้"],[customerHistory.length,"ลูกค้าที่มีประวัติ"]
      ].map(s=>`<div class="card stat"><strong>${esc(s[0])}</strong><span>${esc(s[1])}</span></div>`).join('');

      const actionStats=$("#actionStats");
      if(actionStats){
        actionStats.innerHTML=[
          [actionRows.filter(r=>r.type==="payment").length,"ต้องตามเงิน"],
          [actionRows.filter(r=>r.type==="prep").length,"เตรียม/ส่งมอบ"],
          [actionRows.filter(r=>r.type==="return").length,"รอรับคืน"],
          [actionRows.filter(r=>r.type==="upload" || r.type==="close").length,"อัปโหลด/ปิดงาน"],
          [actionRows.filter(r=>r.type==="data").length,"ข้อมูลต้องเช็ก"]
        ].map(s=>`<div class="card stat"><strong>${esc(s[0])}</strong><span>${esc(s[1])}</span></div>`).join('');
      }
      if($("#actionCount")) $("#actionCount").textContent=Math.min(state.actionLimit,shownActionRows.length)+" / "+shownActionRows.length+" รายการที่ควรเช็ก";
      table($("#actionTable"),[
        {label:"Priority",render:r=>{ const p=actionPriority(r); return `<span class="pill ${p.cls}" title="${esc(p.title)}">${esc(p.label)}</span>`; }},
        {label:"ประเภท",render:r=>`<span class="pill ${actionSeverity(r.type)}">${esc(actionTypeLabel(r.type))}</span>`},
        {label:"วันที่",render:r=>esc(fmtDate(r.date))},
        {label:"เวลารับ",render:r=>esc(fmtPickupTime(r.pickup_time) || "-")},
        {label:"รายการ",render:r=>`<strong>${esc(r.title)}</strong><br><small>${esc(r.package_display||'')}</small>`},
        {label:"Asset",render:r=>esc(r.asset || "-")},
        {label:"ลูกค้า/ติดต่อ",render:r=>`<strong>${esc(r.customer)}</strong><br><small>${esc(r.contact||'-')}</small>`},
        {label:"สถานะ",render:r=>`${esc(bookingLifecycleLabel(r.booking_status||''))}<br><small>Payment: ${esc(r.payment_status||'-')}</small>`},
        {label:"สิ่งที่ต้องทำ",render:r=>esc(r.task)},
        {label:"Action",render:r=>actionButtons(r)}
      ], shownActionRows.slice(0,state.actionLimit));

      if($("#eventsCount")) $("#eventsCount").textContent=Math.min(state.eventLimit,openEventRows.length)+" / "+openEventRows.length+" รายการ";
      table($("#eventsTable"),[
        {label:"วันที่",render:r=>esc(fmtDate(r.event_date))},
        {label:"งาน",key:"event_name"},
        {label:"สถานที่",key:"venue"},
        {label:"สถานะ",render:r=>`<span class="pill ${r.status==='open'?'ok':'bad'}">${esc(r.status)}</span>`},
        {label:"โชว์เว็บ",render:r=>r.active_on_web===false?'FALSE':'TRUE'},
        {label:"ลิงก์จอง",render:r=>r.active_on_web===false?'-':`<div class="inline-actions"><button class="mini-btn" type="button" data-copy-event-link="${esc(r.event_id)}" data-lang="th" aria-label="คัดลอกลิงก์จองภาษาไทย สำหรับ ${esc(r.event_name||r.event_id)}">ลิงก์ TH</button><button class="mini-btn" type="button" data-copy-event-link="${esc(r.event_id)}" data-lang="en" aria-label="คัดลอกลิงก์จองภาษาอังกฤษ สำหรับ ${esc(r.event_name||r.event_id)}">ลิงก์ EN</button></div>`}
      ], openEventRows.slice(0,state.eventLimit));

      if($("#bookingsCount")) $("#bookingsCount").textContent=Math.min(state.bookingLimit,bookingRows.length)+" / "+bookingRows.length+" รายการ";
      table($("#bookingsTable"),[
        {label:"วันที่งาน",render:r=>esc(fmtDate(r.event_date))},
        {label:"ชื่อลูกค้า",key:"customer_name"},
        {label:"เบอร์โทร",render:r=>esc(r.customer_phone || "-")},
        {label:"ชื่องาน",render:r=>esc(r.event_name || r.event_id || "")},
        {label:"แพ็กเกจ",render:r=>esc(r.package_display || r.package_type || "")},
        {label:"Phone",render:r=>esc(r.phone_model_display || r.phone_asset_id || "-")},
        {label:"Lens",render:r=>esc(r.lens_model_display || r.lens_asset_id || "-")},
        {label:"สถานะ",render:r=>{ const st=String(r.booking_status||'').toLowerCase(); const cls=['cancelled','no_show'].includes(st)?'bad':(['returned','uploaded','completed'].includes(st)?'ok':'warn'); return `<span class="pill ${cls}">${esc(bookingLifecycleLabel(r.booking_status))}</span>`; }},
        {label:"วันที่บันทึก",render:r=>esc(fmtDate(r.created_at))},
        {label:"CRM",render:r=>`<div class="inline-actions"><button class="mini-btn" type="button" data-copy-booking-summary="${esc(r.row_number)}">สรุปคิว</button><button class="mini-btn" type="button" data-copy-line="pickup" data-lang="th" data-row="${esc(r.row_number)}">นัดรับ</button><button class="mini-btn" type="button" data-customer-key="${esc(bookingCustomerKey(r))}">ดูประวัติ</button></div>`}
      ], bookingRows.slice(0,state.bookingLimit));

      const setMore=(id,shown,total)=>{
        const btn=$(id);
        if(!btn) return;
        btn.hidden=shown>=total;
        if(!btn.hidden) btn.textContent=`แสดงเพิ่ม (${Math.max(0,total-shown)})`;
      };
      setMore("#actionLoadMoreBtn",Math.min(state.actionLimit,shownActionRows.length),shownActionRows.length);
      setMore("#eventsLoadMoreBtn",Math.min(state.eventLimit,openEventRows.length),openEventRows.length);
      setMore("#bookingsLoadMoreBtn",Math.min(state.bookingLimit,bookingRows.length),bookingRows.length);
      renderOperationalAttention();
    }

    if(shouldRender("today")){
      const todayKey=String(d.today_key || KKSnapshotHealth.bangkokDay() || "").slice(0,10);
      const tomorrowKey=(()=>{
        const p=parseLocalDate(todayKey);
        if(!p) return "";
        const next=new Date(p.getFullYear(), p.getMonth(), p.getDate()+1);
        return `${next.getFullYear()}-${String(next.getMonth()+1).padStart(2,"0")}-${String(next.getDate()).padStart(2,"0")}`;
      })();
      const monthKey=todayKey.slice(0,7);
      const tomorrow=bookings
        .filter(b=>dateToInput(b.event_date)===tomorrowKey && !["cancelled","completed","no_show"].includes(String(b.booking_status||"").toLowerCase()))
        .sort((a,b)=>String(fmtPickupTime(a.pickup_time)||"99:99").localeCompare(String(fmtPickupTime(b.pickup_time)||"99:99")));
      const monthBookings=bookings
        .filter(b=>dateToInput(b.event_date).slice(0,7)===monthKey && !["cancelled","completed","no_show"].includes(String(b.booking_status||"").toLowerCase()))
        .sort((a,b)=>String(dateToInput(a.event_date)||"").localeCompare(String(dateToInput(b.event_date)||"")) || String(fmtPickupTime(a.pickup_time)||"99:99").localeCompare(String(fmtPickupTime(b.pickup_time)||"99:99")));
      const isTomorrow=state.todayMode==="tomorrow";
      const isMonth=state.todayMode==="month";
      const activeDayRows=isMonth ? monthBookings : (isTomorrow ? tomorrow : today);
      const activeDayKey=isMonth ? monthKey : (isTomorrow ? tomorrowKey : todayKey);
      const activeDayLabel=isMonth ? "เดือนนี้" : (isTomorrow ? "พรุ่งนี้" : "วันนี้");
      const unpaidActiveDay=activeDayRows.filter(b=>String(b.payment_status||"").toLowerCase()!=="paid").length;
      state.todayChecklistContext={
        mode:isMonth ? "month" : (isTomorrow ? "tomorrow" : "today"),
        label:activeDayLabel,
        dateKey:activeDayKey,
        rows:activeDayRows
      };
      const todayBtn=$("#todayModeTodayBtn"), tomorrowBtn=$("#todayModeTomorrowBtn"), monthBtn=$("#todayModeMonthBtn"), todayHeading=$("#todayHeading");
      if(todayBtn){ todayBtn.className=`btn ${(!isTomorrow && !isMonth)?'primary':'ghost'} small`; todayBtn.setAttribute("aria-pressed", String(!isTomorrow && !isMonth)); todayBtn.textContent=`วันนี้ (${today.length})`; }
      if(tomorrowBtn){ tomorrowBtn.className=`btn ${isTomorrow?'primary':'ghost'} small`; tomorrowBtn.setAttribute("aria-pressed", String(isTomorrow)); tomorrowBtn.textContent=`พรุ่งนี้ (${tomorrow.length})`; }
      if(monthBtn){ monthBtn.className=`btn ${isMonth?'primary':'ghost'} small`; monthBtn.setAttribute("aria-pressed", String(isMonth)); monthBtn.textContent=`เดือนนี้ (${monthBookings.length})`; }
      if(todayHeading) todayHeading.textContent=isMonth ? "This Month’s Schedule · งานปล่อยเช่าเดือนนี้" : (isTomorrow ? "Tomorrow’s Prep · เตรียมเครื่องพรุ่งนี้" : "Today’s Working · งานวันนี้");
      const todayStats=$("#todayStats");
      if(todayStats){
        todayStats.innerHTML=[
          [activeDayRows.length,`Booking ${activeDayLabel}`],
          [activeDayRows.filter(b=>["pending","confirmed","prepared"].includes(String(b.booking_status||"").toLowerCase())).length,"เตรียม/ส่งมอบ"],
          [activeDayRows.filter(b=>String(b.booking_status||"").toLowerCase()==="picked_up").length,"รอรับคืน"],
          [unpaidActiveDay,"ยังไม่ paid"]
        ].map(s=>`<div class="card stat"><strong>${esc(s[0])}</strong><span>${esc(s[1])}</span></div>`).join('');
      }
      if($("#todayCount")) $("#todayCount").textContent=(isMonth ? ("เดือน "+monthKey+" · ") : (activeDayKey?("วันที่ "+fmtDate(activeDayKey)+" · "):""))+activeDayRows.length+" รายการ";
      table($("#todayTable"),[
        ...(isMonth ? [{label:"วันงาน",render:r=>esc(fmtDate(r.event_date))}] : []),
        {label:"งาน",render:r=>esc(r.event_name || r.event_id || "")},
        {label:"ลูกค้า",key:"customer_name"},
        {label:"ติดต่อ",render:r=>esc([r.customer_contact,r.customer_phone].filter(Boolean).join(" / "))},
        {label:"Phone",render:r=>esc(r.phone_model_display || r.phone_asset_id || "-")},
        {label:"Lens",render:r=>esc(r.lens_model_display || r.lens_asset_id || "-")},
        {label:"Pickup",render:r=>esc(fmtPickupTime(r.pickup_time) || "-")},
        {label:"Payment",render:r=>`<span class="pill ${String(r.payment_status).toLowerCase()==='paid'?'ok':'bad'}">${esc(r.payment_status||'')}</span>`},
        {label:"สิ่งที่ต้องทำ",key:"work_task"},
        {label:"Action",render:r=>`<div class="inline-actions"><button class="mini-btn" type="button" data-edit-booking-row="${esc(r.row_number)}">แก้</button><button class="mini-btn" type="button" data-copy-line="pickup" data-lang="th" data-row="${esc(r.row_number)}">LINE TH</button><button class="mini-btn" type="button" data-copy-line="pickup" data-lang="en" data-row="${esc(r.row_number)}">LINE EN</button></div>`},
        {label:"Note",key:"note"}
      ], activeDayRows);
    }

    if(shouldRender("assets")){
      if($("#assetsCount")) $("#assetsCount").textContent=assets.length+" รายการ";
      const assetStatusOptions=["available","repair","inactive"];
      const renderAssetStatus=r=>{
        const current=String(r.status||"available").toLowerCase().trim() || "available";
        const opts=assetStatusOptions.map(st=>`<option value="${esc(st)}" ${current===st?'selected':''}>${esc(st)}</option>`).join('');
        return `<select class="mini-select asset-status-select" data-asset-status="${esc(r.asset_id||'')}">${opts}</select>`;
      };
      const renderAssetRentable=r=>{
        const raw = r.rentable_setting;
        const checked = raw === false ? "" : "checked";
        const effective = r.rentable===false ? "not rentable" : "rentable";
        return `<label class="asset-rentable-toggle"><input type="checkbox" data-asset-rentable="${esc(r.asset_id||'')}" ${checked} /> <span>${esc(effective)}</span></label>`;
      };
      table($("#assetsTable"),[
        {label:"ID",key:"asset_id"},
        {label:"Type",key:"asset_type"},
        {label:"Model Display",render:r=>esc(r.model_display || r.model_group || "")},
        {label:"Group",key:"model_group"},
        {label:"Serial",key:"serial"},
        {label:"สภาพอุปกรณ์",render:renderAssetStatus},
        {label:"การจองตามวันงาน",render:r=>renderAssetReservation(r, bookings)},
        {label:"Rentable",render:renderAssetRentable},
        {label:"Action",render:r=>`<div class="inline-actions asset-actions"><button class="mini-btn" type="button" data-update-asset="${esc(r.asset_id||'')}">บันทึก</button><button class="mini-btn danger-soft" type="button" data-delete-asset="${esc(r.asset_id||'')}">ลบ</button></div>`}
      ], assets.slice(0,80));
      renderAccessories();
    }

    if(shouldRender("health")){
      const health=versionDiagnosticsRows(d).concat(d.health||[]);
      table($("#healthTable"),[
        {label:"Check",key:"check"},{label:"Status",render:r=>`<span class="pill ${String(r.status).toLowerCase().includes('ok')?'ok':String(r.status).toLowerCase().includes('check')?'bad':''}">${esc(r.status||'')}</span>`},{label:"Detail",key:"detail"},{label:"Note",key:"note"}
      ], health);
      renderSystemGuard();
      renderHealthTriage();
      renderOperationalAttention();
    }

    if(shouldRender("customers")) renderCustomerPanels(getCustomerHistory());
    if(shouldRender("reports")){
      renderReports(d);
      renderRentalAnalytics();
      renderDriveExpiryCard(d);
      renderSocialPromoCard(d);
    }
    if(shouldRender("pricing")) renderPricingCenter(d);
    if(shouldRender("packages")) renderEventControlCenter();

    if(isFreshData){
      fillSelects();
      state.selectsSnapshotRef=state.data;
    }
  }

  function compactSnapshotWarnings(warnings){
    return (Array.isArray(warnings)?warnings:[])
      .map(w=>String(w||"").replace(/;\s*sample\b.*$/i,"").trim())
      .filter(Boolean);
  }

  function friendlySnapshotWarning(value){
    const raw=String(value||"").trim();
    const lower=raw.toLowerCase();
    const count=(raw.match(/\b(\d+)\b/)||[])[1]||"";
    if(lower.includes("published past events")) return "มีงานเก่ายังเปิดหน้าเว็บ"+(count?" "+count+" งาน":"");
    if(lower.includes("venue naming variants")) return "ชื่อสถานที่มีหลายรูปแบบ"+(count?" "+count+" รายการ":"");
    if(lower.includes("missing poster")) return "บางงานยังไม่มีโปสเตอร์"+(count?" "+count+" งาน":"");
    return raw;
  }

  function renderSnapshotStatus(){
    const el=$("#snapshotStatus");
    if(!el) return;
    const h=snapshotState.health;
    const fullWarnings=h && Array.isArray(h.warnings) ? h.warnings : [];
    const compactWarnings=compactSnapshotWarnings(fullWarnings).map(friendlySnapshotWarning);
    const degraded=!!(state.data && state.data.degraded_read_only);
    const directState=state.data && state.data.direct_writer_phase1_state;
    const directActions=directState && directState.writer_ready && Array.isArray(directState.configured_actions) ? directState.configured_actions : [];
    const admission=writeAdmission("__status__");
    const transientAttempt=degraded && admission.mode==="transient-attempt";
    const stale=!!snapshotState.stale;
    const failed=stale && !state.data;
    const tone=failed ? "bad" : (stale || (degraded && !transientAttempt && !directActions.length) ? "warn" : (compactWarnings.length ? "warn" : "ok"));
    let title="ระบบพร้อมใช้งาน";
    let subtitle="เชื่อมต่อ Google Sheet และอ่านข้อมูลล่าสุดแล้ว";
    let technical="Read path พร้อมใช้งาน";
    if(stale){
      title=state.data ? "ข้อมูลเก่า — กรุณา Refresh" : "โหลดข้อมูลไม่สำเร็จ";
      subtitle=state.data ? "กำลังแสดง Last Known Good Snapshot ชั่วคราว" : "ยังยืนยันสถานะข้อมูลล่าสุดไม่ได้";
      technical=subtitle;
    }else if(degraded && directActions.length){
      title="ระบบพร้อมใช้งานบางส่วน";
      subtitle="อ่านข้อมูลได้ และ Direct Writer พร้อมบางคำสั่ง";
      technical="Mixed mode — Direct Writer actions: "+directActions.join(", ");
    }else if(transientAttempt){
      title="บันทึกได้แบบปลอดภัย";
      subtitle="Write transport ตอบช้า — ระบบส่งคำสั่งครั้งเดียวและไม่ retry อัตโนมัติ";
      technical="Transient write health — single-attempt only; no automatic retry";
    }else if(degraded){
      title="อ่านข้อมูลได้ • การบันทึกบางส่วนถูกปิด";
      subtitle="ตรวจ System Guard ก่อนบันทึก";
      technical="Deterministic write transport failure / writer acceptance pending";
    }
    const countLabels={events:"งาน",bookings:"Booking",current_bookings:"กำลังดำเนินการ",assets:"Asset"};
    const countChips=h && h.counts ? Object.entries(h.counts).map(([key,value])=>{
      const label=countLabels[key]||key;
      return `<span><b>${esc(value===null?"—":value)}</b>${esc(label)}</span>`;
    }).join("") : "";
    const lastGood=snapshotState.goodAt ? new Date(snapshotState.goodAt) : null;
    const lastTime=lastGood ? lastGood.toLocaleTimeString("th-TH",{hour:"2-digit",minute:"2-digit"}) : "—";
    const latency=snapshotState.latencyMs==null ? "—" : Math.round(Number(snapshotState.latencyMs));
    const warningSummary=compactWarnings.length ? `<span class="snapshot-warning-count">${esc(compactWarnings.length)} จุดควรตรวจ</span>` : "";
    const warningList=compactWarnings.length ? `<div class="snapshot-warning-list"><strong>จุดที่ควรตรวจ</strong>${compactWarnings.map(w=>`<span>${esc(w)}</span>`).join("")}</div>` : "";
    const errorRow=snapshotState.error ? `<div class="snapshot-error">${esc(snapshotState.error)}</div>` : "";
    el.hidden=false;
    el.className=`card snapshot-status snapshot-${tone}`;
    el.title=title;
    const markup=`
      <div class="snapshot-status-main">
        <div class="snapshot-state">
          <span class="snapshot-dot" aria-hidden="true"></span>
          <div><strong>${esc(title)}</strong><span>${esc(subtitle)}</span></div>
        </div>
        <div class="snapshot-inline-meta">
          <span>อัปเดต ${esc(lastTime)}</span>
          <span>${esc(latency)} ms</span>
          ${warningSummary}
        </div>
        <details class="snapshot-details">
          <summary>รายละเอียด</summary>
          <div class="snapshot-detail-body">
            <div class="snapshot-counts">${countChips}</div>
            <div class="snapshot-technical">${esc(technical)}</div>
            ${warningList}
            ${errorRow}
          </div>
        </details>
      </div>`;
    if("innerHTML" in el) el.innerHTML=markup;
    else el.textContent=title+" — "+subtitle;
  }

  function renderSnapshotLoading(){
    const el=$("#snapshotStatus");
    if(!el) return;
    el.hidden=false;
    el.className="card snapshot-status snapshot-loading";
    el.title="กำลังโหลดข้อมูลล่าสุด";
    const markup=`
      <div class="snapshot-status-main">
        <div class="snapshot-state">
          <span class="snapshot-dot" aria-hidden="true"></span>
          <div><strong>กำลังโหลดข้อมูลล่าสุด...</strong><span>กำลังดึงข้อมูลงานและ Booking จาก Google Sheet</span></div>
        </div>
      </div>`;
    if("innerHTML" in el) el.innerHTML=markup;
    else el.textContent="กำลังโหลดข้อมูลล่าสุด...";
  }

  async function refresh({waitForActive=false}={}){
    const fresh=!(arguments[0] && arguments[0].fresh===false);
    // A mutation must never accept an older in-flight snapshot as its readback.
    // Wait for that read to finish, then issue a new snapshot after the write.
    if(state.loading){
      if(!waitForActive) return;
      while(state.loading) await new Promise(resolve=>setTimeout(resolve,25));
    }
    state.loading=true;
    const startedAt=Date.now();
    const refreshBtn=$("#refreshBtn");
    const refreshOldText=refreshBtn ? (refreshBtn._kkOldLabel || (refreshBtn.dataset && refreshBtn.dataset.oldLabel) || refreshBtn.textContent || "Refresh") : "";
    if(refreshBtn){
      refreshBtn._kkOldLabel=refreshOldText;
      if(refreshBtn.dataset) refreshBtn.dataset.oldLabel=refreshOldText;
      refreshBtn.disabled=true;
      refreshBtn.textContent="กำลังโหลด...";
    }
    if(!state.data) renderSnapshotLoading();
    try{
      const data=await api("snapshot", fresh ? {fresh:true} : {});
      const health=KKSnapshotHealth.assess(data.data, state.data);
      snapshotState.checkedAt=new Date().toISOString();
      snapshotState.health=health;
      if(!health.ok) throw new Error("Snapshot rejected: "+health.issues.join("; "));
      state.data=data.data;
      state.customerArchive=null;
      state.customerArchiveRequestedFor=null;
      if(state.customerArchiveTimer){ clearTimeout(state.customerArchiveTimer); state.customerArchiveTimer=null; }
      state.rentalAnalytics=null;
      state.rentalAnalyticsError="";
      state.rentalAnalyticsSnapshot=null;
      snapshotState.stale=false;
      snapshotState.error="";
      snapshotState.goodAt=snapshotState.checkedAt;
      snapshotState.latencyMs=Date.now()-startedAt;
      hideAdminClientRecovery();
      renderSnapshotStatus();
      render();
      const curTab=activeTabId();
      if(curTab==="reports") void loadRentalAnalytics();
      if(curTab==="customers" || curTab==="reports"){
        state.customerArchiveRequestedFor=state.data;
        void loadCustomerArchive(state.data);
      }else{
        const snapRef=state.data;
        state.customerArchiveTimer=setTimeout(()=>{
          state.customerArchiveTimer=null;
          if(state.data===snapRef && !snapshotState.stale && state.customerArchiveRequestedFor!==snapRef){
            state.customerArchiveRequestedFor=snapRef;
            void loadCustomerArchive(snapRef);
          }
        }, 1500);
      }
      const backendVersion = state.data.admin_api_version || (state.data.phase1_diagnostics && state.data.phase1_diagnostics.admin_api_version) || "";
      if(state.data.phase1_diagnostics?.fallback_mode!==true && backendVersion && !(typeof KKSnapshotHealth.isSupportedBackend==="function"?KKSnapshotHealth.isSupportedBackend(backendVersion):backendVersion===EXPECTED_BACKEND_VERSION)){
        showNotice("Version ไม่ตรงกัน: Admin UI "+KK_ADMIN_UI_VERSION+" / Expected Apps Script "+EXPECTED_BACKEND_VERSION+" แต่ Apps Script จริงคือ "+backendVersion, "bad");
      }
      if(state.data.spreadsheet_id && state.data.frontend_sheet_id && state.data.spreadsheet_id !== state.data.frontend_sheet_id){
        showNotice("GOOGLE_SHEET_ID ใน Vercel ไม่ตรงกับ Spreadsheet ที่ Apps Script ใช้", "bad");
      }
    } catch(err) {
      snapshotState.checkedAt=new Date().toISOString();
      snapshotState.stale=true;
      snapshotState.error=err.message;
      snapshotState.latencyMs=Date.now()-startedAt;
      if(err.httpStatus===401 || err.httpStatus===403){
        state.data=null;
        $("#appPanel").classList.add("hidden");
        $("#loginPanel").classList.remove("hidden");
      }
      renderSnapshotStatus();
      throw err;
    } finally {
      state.loading=false;
      if(refreshBtn){
        refreshBtn.disabled=false;
        refreshBtn.textContent=refreshOldText || "Refresh";
      }
    }
  }

  async function uploadPosterFromInput(fileInput, form){
    const input = typeof fileInput === "string" ? $(fileInput) : fileInput;
    const file = input && input.files && input.files[0];
    if(!file) return "";
    if(file.size>3*1024*1024) throw new Error("รูปใหญ่เกินไป กรุณาใช้ไฟล์ไม่เกิน 3MB");
    if(file.type && !/^image\/(jpeg|jpg|png|webp)$/i.test(file.type)) throw new Error("รองรับเฉพาะรูป JPG, PNG หรือ WEBP");

    const base64=await new Promise((resolve,reject)=>{
      const r=new FileReader();
      r.onload=()=>resolve(String(r.result||"").split(',')[1]||"");
      r.onerror=()=>reject(new Error("อ่านไฟล์รูปไม่สำเร็จ"));
      r.readAsDataURL(file);
    });

    state.posterWarning = "";
    const res=await api("uploadPoster",{fileName:file.name,mimeType:file.type||"image/jpeg",base64});
    if(res.sharing_warning){
      state.posterWarning = res.sharing_warning;
      console.warn("KK poster public warning", res.sharing_warning);
    }
    const url = res.url || res.poster_url || res.view_url || "";
    if(!url) throw new Error("อัปโหลดรูปแล้ว แต่ไม่ได้รับ poster URL กลับมา");

    if(form && form.elements && form.elements.poster_url){
      form.elements.poster_url.value = url;
    }
    return url;
  }

  function bind(){
    qsa(".nav[data-tab]").forEach(btn=>{
      btn.setAttribute("aria-controls", "tab-"+btn.dataset.tab);
      btn.setAttribute("aria-pressed", btn.classList.contains("active") ? "true" : "false");
      btn.addEventListener("click",()=>activateTab(btn.dataset.tab,{scroll:true,writeHash:true}));
    });
    document.addEventListener("click", ev=>{
      const jump=ev.target.closest("[data-tab-jump]");
      if(!jump) return;
      const tab=jump.getAttribute("data-tab-jump");
      const nav=$(`.nav[data-tab="${tab}"]`);
      if(nav) nav.click();
    });
    const recoveryRetry=$("#adminClientRetryBtn");
    if(recoveryRetry) recoveryRetry.addEventListener("click",async()=>{
      setBusy(recoveryRetry,true);
      try{
        if(!state.pin) return location.reload();
        await refresh();
        updateUiLastRefresh();
        hideAdminClientRecovery();
        showNotice("โหลดข้อมูลใหม่สำเร็จ");
      }catch(e){
        showNotice("Retry ไม่สำเร็จ: "+e.message,"bad");
      }finally{
        setBusy(recoveryRetry,false);
      }
    });
    const loginBtn=$("#loginBtn");
    if(loginBtn) loginBtn.addEventListener("click", async()=>{
      if(state.pin!==$("#pinInput").value.trim()){ state.data=null; snapshotState.goodAt=null; }
      state.pin=$("#pinInput").value.trim(); if(!state.pin) return alert("กรุณากรอก PIN");
      safeSessionSet("kk_admin_pin",state.pin);
      try{ await refresh({fresh:false}); updateUiLastRefresh(); $("#loginPanel").classList.add("hidden"); $("#appPanel").classList.remove("hidden"); showNotice("โหลดข้อมูลสำเร็จ"); }
      catch(e){ showNotice(e.message,"bad"); }
    });
    const logoutBtn=$("#logoutBtn");
    if(logoutBtn) logoutBtn.addEventListener("click",()=>{ safeSessionRemove("kk_admin_pin"); location.reload(); });
    const refreshBtn=$("#refreshBtn");
    if(refreshBtn) refreshBtn.addEventListener("click",()=>refresh().then(()=>{ updateUiLastRefresh(); showNotice("Refresh แล้ว"); }).catch(e=>showNotice(e.message,"bad")));
    const rentalAnalyticsRefreshBtn=$("#rentalAnalyticsRefreshBtn");
    if(rentalAnalyticsRefreshBtn) rentalAnalyticsRefreshBtn.addEventListener("click",()=>loadRentalAnalytics());
    const densityBtn=$("#densityBtn");
    if(densityBtn) densityBtn.addEventListener("click",()=>{
      const current=safeLocalGet("kk_admin_compact_mode")==="1";
      safeLocalSet("kk_admin_compact_mode", current ? "0" : "1");
      applyDensityMode();
    });
    document.addEventListener("keydown", ev=>{
      const tag=(ev.target && ev.target.tagName || "").toLowerCase();
      const typing=tag==="input" || tag==="textarea" || tag==="select" || (ev.target && ev.target.isContentEditable);
      if((ev.ctrlKey||ev.metaKey) && String(ev.key).toLowerCase()==="k"){
        ev.preventDefault(); openCommandPalette(); return;
      }
      if(ev.key==="/" && !typing){ev.preventDefault();focusSmartSearch();return;}
      if(ev.key==="Escape") closeCommandPalette();
    });
    const commandInput=$("#globalAdminSearch");
    if(commandInput){
      commandInput.addEventListener("input",renderCommandResults);
      commandInput.addEventListener("keydown",ev=>{
        if(ev.key==="Enter"){
          const first=$("#globalAdminSearchResults .command-result");
          if(first){ev.preventDefault();first.click();}
        }
      });
    }
    const commandClose=$("#commandPaletteClose");
    if(commandClose) commandClose.addEventListener("click",closeCommandPalette);
    const commandOverlay=$("#commandPalette");
    if(commandOverlay) commandOverlay.addEventListener("click",ev=>{if(ev.target===commandOverlay)closeCommandPalette();});
    document.addEventListener("click",ev=>{
      const result=ev.target.closest&&ev.target.closest("[data-command-kind]");
      if(!result)return;
      const kind=result.getAttribute("data-command-kind"), id=result.getAttribute("data-command-id");
      closeCommandPalette();
      if(kind==="tab"){
        activateTab(id,{scroll:true,writeHash:true});
      }else if(kind==="route"){
        const safePath=String(id||"");
        const allowedRoute=COMMAND_QUICK_LINKS.some(item=>item.kind==="route" && item.id===safePath);
        if(allowedRoute && /^\/(?!\/)[a-z0-9/_.-]*$/i.test(safePath) && !safePath.includes("..")){
          if(safePath.startsWith("/admin/")) location.href=safePath;
          else window.open(safePath,"_blank","noopener,noreferrer");
        }
      }else if(kind==="event"){
        activateTab("packages",{scroll:true,writeHash:true});
        state.eventControlSearch=String(id||"");
        const input=$("#eventControlSearch"); if(input)input.value=state.eventControlSearch;
        state.eventControlFilter="all"; state.eventControlMonth="all"; renderEventControlCenter();
      }else if(kind==="booking"){
        activateTab("edit-booking",{scroll:true,writeHash:true});
        openBookingEdit(id);
      }else if(kind==="customer"){
        setActiveCustomer(id);
      }
    });
    const debouncedOverviewRender=debounceUi(()=>render({tab:"overview"}),120);
    ["#eventsSort","#bookingsSort"].forEach(sel=>{
      const el=$(sel);
      if(el) el.addEventListener("change",()=>render({tab:"overview"}));
    });
    ["#eventsSearch","#bookingsSearch"].forEach(sel=>{
      const el=$(sel);
      if(el) el.addEventListener("input",debouncedOverviewRender);
    });
    document.addEventListener("click", ev=>{
      const btn=ev.target.closest("[data-action-filter]");
      if(!btn) return;
      state.actionFilter=btn.getAttribute("data-action-filter")||"all";
      render({tab:"overview"});
      // Rendering replaces the strip. Restore keyboard focus to the selected filter.
      const current=$("#actionToolbar [aria-pressed='true']");
      current?.focus?.({preventScroll:true});
      current?.scrollIntoView?.({block:"nearest",inline:"nearest"});
    });
    const debouncedActionSearchRender=debounceUi(()=>{
      if(activeTabId()!=="overview") return;
      const beforeEl=document.activeElement;
      const hadFocus=!!(beforeEl && beforeEl.id==="actionSearch");
      const selStart=hadFocus && typeof beforeEl.selectionStart==="number" ? beforeEl.selectionStart : null;
      const selEnd=hadFocus && typeof beforeEl.selectionEnd==="number" ? beforeEl.selectionEnd : null;
      render({tab:"overview"});
      if(hadFocus){
        const el=$("#actionSearch");
        if(el){
          el.focus();
          const n=el.value.length;
          const s=selStart===null ? n : Math.min(selStart, n);
          const e=selEnd===null ? s : Math.min(selEnd, n);
          try{ el.setSelectionRange(s,e); }catch(_){}
        }
      }
    },120);
    document.addEventListener("input", ev=>{
      if(ev.target && ev.target.id==="actionSearch"){
        state.actionSearch=ev.target.value||"";
        debouncedActionSearchRender();
      }
    });
    [["reportRange","reportRange"],["reportStart","reportStart"],["reportEnd","reportEnd"],["reportStatusMode","reportStatusMode"]].forEach(([id,key])=>{
      const el=$("#"+id);
      if(!el) return;
      el.addEventListener("change",()=>{ state[key]=el.value||""; render({tab:"reports"}); });
      el.addEventListener("input",()=>{ state[key]=el.value||""; render({tab:"reports"}); });
    });

    const debouncedPricingRender=debounceUi(()=>render({tab:"pricing"}),120);
    [["pricingEventFilter","pricingEventFilter"],["pricingSearch","pricingSearch"],["pricingScope","pricingScope"]].forEach(([id,key])=>{
      const el=$("#"+id);
      if(!el) return;
      el.addEventListener(id==="pricingSearch" ? "input" : "change",()=>{ state[key]=el.value||""; if(id==="pricingSearch") debouncedPricingRender(); else render({tab:"pricing"}); });
    });
    [["actionLoadMoreBtn","actionLimit",40],["eventsLoadMoreBtn","eventLimit",50],["bookingsLoadMoreBtn","bookingLimit",50],["pricingLoadMoreBtn","pricingLimit",120],["eventControlLoadMoreBtn","eventControlLimit",30]].forEach(([id,key,step])=>{
      const el=$("#"+id);
      if(el) el.addEventListener("click",()=>{ state[key]+=step; render(); });
    });
    const resetEventControlScope=()=>{
      state.eventControlLimit=30;
      clearEventControlSelection({render:false});
    };
    const controlSearch=$("#eventControlSearch");
    if(controlSearch) controlSearch.addEventListener("input",()=>{
      state.eventControlSearch=controlSearch.value||"";
      resetEventControlScope();
      renderEventControlCenter();
    });
    const controlMonth=$("#eventControlMonth");
    if(controlMonth) controlMonth.addEventListener("change",()=>{
      state.eventControlMonth=controlMonth.value||"all";
      safeSessionSet("kk_admin_event_control_month",state.eventControlMonth);
      resetEventControlScope();
      renderEventControlCenter();
    });
    const controlFilter=$("#eventControlFilter");
    if(controlFilter) controlFilter.addEventListener("change",()=>{
      state.eventControlFilter=controlFilter.value||"needs_action";
      resetEventControlScope();
      renderEventControlCenter();
    });
    const controlSort=$("#eventControlSort");
    if(controlSort) controlSort.addEventListener("change",()=>{
      state.eventControlSort=controlSort.value||"date_asc";
      state.eventControlLimit=30;
      renderEventControlCenter();
    });
    const selectVisible=$("#eventControlSelectVisible");
    if(selectVisible) selectVisible.addEventListener("change",()=>{
      const rows=filteredEventControlRows().slice(0,state.eventControlLimit);
      if(selectVisible.checked){
        const remaining=Math.max(0,12-state.eventControlSelected.size);
        const addable=rows.filter(r=>!state.eventControlSelected.has(r.event_id));
        addable.slice(0,remaining).forEach(r=>state.eventControlSelected.add(r.event_id));
        if(addable.length>remaining) showNotice("เลือกได้สูงสุด 12 งานต่อรอบ — เลือกให้เฉพาะ 12 งานแรก","warn");
      }else{
        rows.forEach(r=>state.eventControlSelected.delete(r.event_id));
      }
      renderEventControlCenter();
    });
    const clearSelected=$("#eventControlClearSelected");
    if(clearSelected) clearSelected.addEventListener("click",()=>clearEventControlSelection());
    const selectedOnly=$("#eventControlSelectedOnly");
    if(selectedOnly) selectedOnly.addEventListener("click",()=>{
      if(!state.eventControlSelected.size) return showNotice("ยังไม่ได้เลือกงาน","warn");
      state.eventControlSelectedOnly=!state.eventControlSelectedOnly;
      state.eventControlLimit=30;
      renderEventControlCenter();
    });
    document.addEventListener("change",ev=>{
      const cb=ev.target && ev.target.closest && ev.target.closest("[data-control-select]");
      if(!cb) return;
      const id=String(cb.getAttribute("data-control-select")||"");
      if(cb.checked){
        if(!state.eventControlSelected.has(id) && state.eventControlSelected.size>=12){
          cb.checked=false;
          showNotice("เลือกได้สูงสุด 12 งานต่อรอบ กรุณาทำ Batch ชุดนี้ก่อน","warn");
          return renderEventControlCenter();
        }
        state.eventControlSelected.add(id);
      }else state.eventControlSelected.delete(id);
      if(!state.eventControlSelected.size) state.eventControlSelectedOnly=false;
      renderEventControlCenter();
    });
    document.addEventListener("click",ev=>{
      const stat=ev.target.closest && ev.target.closest("[data-control-stat-filter]");
      if(!stat) return;
      state.eventControlFilter=stat.getAttribute("data-control-stat-filter")||"all";
      const filterEl=$("#eventControlFilter"); if(filterEl) filterEl.value=state.eventControlFilter;
      resetEventControlScope();
      renderEventControlCenter();
    });
    qsa("[data-event-control-batch]").forEach(el=>{
      el.addEventListener("click",()=>runEventControlBatch(el.getAttribute("data-event-control-batch")||""));
    });
    document.addEventListener("click",async ev=>{
      const openBtn=ev.target.closest && ev.target.closest("[data-control-open-override]");
      if(openBtn){
        const id=openBtn.getAttribute("data-control-open-override")||"";
        const form=$("#eventPriceOverrideForm");
        if(form && form.elements.event_id){ form.elements.event_id.value=id; populateEventOverrideForm(); if(typeof renderEventBulkPriceEditor==="function") renderEventBulkPriceEditor(id); form.scrollIntoView({behavior:"smooth",block:"start"}); }
        return;
      }
      const preview=ev.target.closest && ev.target.closest("[data-control-preview-event]");
      if(preview){
        const id=preview.getAttribute("data-control-preview-event")||"";
        if(id) window.open("/?event="+encodeURIComponent(id),"_blank","noopener");
        return;
      }
      const copyLink=ev.target.closest && ev.target.closest("[data-copy-event-link]");
      if(copyLink){
        const id=copyLink.getAttribute("data-copy-event-link")||"";
        const lang=copyLink.getAttribute("data-lang")==="en"?"en":"th";
        if(id){
          const url=siteOrigin+"/event/"+encodeURIComponent(id)+(lang==="en"?"?lang=en":"");
          await copyWithFeedback(copyLink,url,"คัดลอกลิงก์จอง ("+lang.toUpperCase()+") แล้ว","คัดลอกลิงก์จอง ("+lang.toUpperCase()+")");
        }
        return;
      }
      const pkgToggle=ev.target.closest && ev.target.closest("[data-control-toggle-packages]");
      if(pkgToggle){
        const id=pkgToggle.getAttribute("data-control-toggle-packages")||"";
        const mode=pkgToggle.getAttribute("data-mode")==="show" ? "show" : "hide";
        const event=findEventById(id);
        if(!event) return showNotice("ไม่พบงานที่เลือก","bad");
        const info=packageVisibilityState(id);
        if(mode==="hide" && info.kind==="hidden") return showNotice("งานนี้ซ่อน Package ครบอยู่แล้ว","ok");
        if(mode==="show" && info.kind==="visible") return showNotice("งานนี้เปิด Package อยู่แล้ว","ok");
        if(!confirm((mode==="hide"?"ซ่อน":"เปิด")+" Package ทั้งงาน "+(event.event_name||id)+" ใช่ไหม?")) return;
        setBusy(pkgToggle,true);
        try{
          await api("bulkSetEventPackageVisibility",{event_id:id,mode});
          await refresh();
          activateTab("packages",{scroll:false});
          showNotice((mode==="hide"?"ซ่อน":"เปิด")+" Package สำเร็จ");
        }catch(e){ showNotice(e.message,"bad"); }
        finally{ setBusy(pkgToggle,false); }
        return;
      }
      const toggle=ev.target.closest && ev.target.closest("[data-control-toggle-event]");
      if(!toggle) return;
      const id=toggle.getAttribute("data-control-toggle-event")||"";
      const event=findEventById(id);
      if(!event) return showNotice("ไม่พบงานที่เลือก","bad");
      const next=event.active_on_web===false;
      if(!confirm((next?"เปิด":"ซ่อน")+"การ์ดงาน "+(event.event_name||id)+" ใช่ไหม?")) return;
      setBusy(toggle,true);
      api("updateEvent",eventVisibilityPayload(id,next))
        .then(()=>refresh())
        .then(()=>{
          activateTab("packages",{scroll:false});
          showNotice((next?"เปิด":"ซ่อน")+"การ์ดงานสำเร็จ");
          setAdminUndo(`${next?"เปิด":"ซ่อน"}การ์ดงานแล้ว · Undo ได้ 20 วินาที`,async()=>{
            await api("updateEvent",eventVisibilityPayload(id,!next));
          });
        })
        .catch(e=>showNotice(e.message,"bad"))
        .finally(()=>setBusy(toggle,false));
    });
    const pricingRefreshBtn=$("#pricingRefreshBtn");
    if(pricingRefreshBtn) pricingRefreshBtn.addEventListener("click",()=>refresh().then(()=>showNotice("Refresh Pricing Center แล้ว")).catch(e=>showNotice(e.message,"bad")));
    const pricingCopyBtn=$("#pricingCopyBtn");
    if(pricingCopyBtn) pricingCopyBtn.addEventListener("click",async()=>{
      const text=pricingSummaryText();
      try{ await navigator.clipboard.writeText(text); showNotice("Copy Pricing Summary แล้ว"); }
      catch(_){ showNotice(text||"ไม่มีข้อมูลราคา", "warn"); }
    });
    document.addEventListener("click",async ev=>{
      const edit=ev.target.closest("[data-pricing-edit]");
      const apply=ev.target.closest("[data-pricing-apply]");
      if(!edit && !apply) return;
      ev.preventDefault(); ev.stopPropagation();
      const raw=(edit||apply).getAttribute(edit?"data-pricing-edit":"data-pricing-apply")||"";
      const [eventId, templateId]=raw.split("|");
      const pkg=findPackageByTemplateId(templateId);
      const override=latestOverrideByCanonical(eventId, pkg||{template_id:templateId});
      if(edit){
        const nav=$('.nav[data-tab="packages"]'); if(nav) nav.click();
        const form=$("#eventPriceOverrideForm");
        if(form){ form.elements.event_id.value=eventId||""; form.elements.template_id.value=templateId||""; populateEventOverrideForm(); if(typeof renderEventBulkPriceEditor==="function") renderEventBulkPriceEditor(eventId||""); form.scrollIntoView({behavior:"smooth",block:"center"}); }
        return;
      }
      if(!override) return showNotice("รายการนี้ยังไม่มี override ให้ Apply", "warn");
      const btn=apply; setBusy(btn,true);
      try{
        await api("upsertEventOverride", {
          event_id:eventId,
          template_id:templateId,
          override_price: override.override_price ?? "",
          active_override: override.active_override ?? "",
          override_note: override.override_note ?? "",
          sort_order_override: override.sort_order_override ?? "",
          use_case_override: override.use_case_override ?? ""
        });
        await refresh();
        showNotice("Apply ราคาเข้า Web Packages แล้ว");
      }catch(e){ showNotice(e.message,"bad"); }
      finally{ setBusy(btn,false); }
    });

    const customerSearch=$("#customerSearch");
    const debouncedCustomerRender=debounceUi(()=>render({tab:"customers"}),120);
    if(customerSearch) customerSearch.addEventListener("input",debouncedCustomerRender);

    // Bulk Customer Handover & Upload Checklist Listeners
    const bulkSearchInput=$("#bulkCustomerSearch");
    const debouncedBulkRender=debounceUi(()=>renderBulkCustomerChecklist(),100);
    if(bulkSearchInput) bulkSearchInput.addEventListener("input",()=>{ state.bulkSearch=bulkSearchInput.value; debouncedBulkRender(); });
    const bulkEventSelect=$("#bulkCustomerEventFilter");
    if(bulkEventSelect) bulkEventSelect.addEventListener("change",()=>{ state.bulkEventFilter=bulkEventSelect.value; renderBulkCustomerChecklist(); });
    const bulkStatusSelect=$("#bulkCustomerStatusFilter");
    if(bulkStatusSelect) bulkStatusSelect.addEventListener("change",()=>{ state.bulkStatusFilter=bulkStatusSelect.value; renderBulkCustomerChecklist(); });
    const bulkSelectVisibleBtn=$("#bulkSelectVisibleBtn");
    if(bulkSelectVisibleBtn) bulkSelectVisibleBtn.addEventListener("click",()=>{
      bulkChecklistBookings().slice(0,150).forEach(b=>state.bulkSelectedBookingKeys.add(bulkBookingKey(b)));
      renderBulkCustomerChecklist();
    });
    const bulkClearSelectionBtn=$("#bulkClearSelectionBtn");
    if(bulkClearSelectionBtn) bulkClearSelectionBtn.addEventListener("click",()=>{
      state.bulkSelectedBookingKeys.clear();
      renderBulkCustomerChecklist();
    });
    const bulkClearPendingBtn=$("#bulkClearPendingBtn");
    if(bulkClearPendingBtn) bulkClearPendingBtn.addEventListener("click",()=>{
      state.bulkPendingStatusByKey.clear();
      renderBulkCustomerChecklist();
    });
    const bulkSavePendingBtn=$("#bulkSavePendingBtn");
    if(bulkSavePendingBtn) bulkSavePendingBtn.addEventListener("click",()=>{
      const updates=[];
      state.bulkPendingStatusByKey.forEach((targetStatus,key)=>{
        const booking=findBookingByBulkKey(key);
        if(booking) updates.push({booking,key,targetStatus});
      });
      executeBulkBookingUpdates(updates,"บันทึกสถานะที่ติ๊กทั้งหมด");
    });
    document.addEventListener("change",ev=>{
      if(ev.target && ev.target.id==="bulkSelectAllCb"){
        const checked=ev.target.checked;
        bulkChecklistBookings().slice(0,150).forEach(b=>{
          const k=bulkBookingKey(b);
          if(checked) state.bulkSelectedBookingKeys.add(k);
          else state.bulkSelectedBookingKeys.delete(k);
        });
        renderBulkCustomerChecklist();
        return;
      }
      const rowCb=ev.target && ev.target.closest && ev.target.closest("[data-bulk-select-row]");
      if(rowCb){
        const k=rowCb.getAttribute("data-bulk-select-row")||"";
        if(rowCb.checked) state.bulkSelectedBookingKeys.add(k);
        else state.bulkSelectedBookingKeys.delete(k);
        renderBulkCustomerChecklist();
        return;
      }
      const stageCb=ev.target && ev.target.closest && ev.target.closest("[data-bulk-stage-key]");
      if(stageCb){
        const key=stageCb.getAttribute("data-bulk-stage-key")||"";
        const clickedStatus=stageCb.getAttribute("data-bulk-stage-status")||"";
        const booking=findBookingByBulkKey(key);
        if(!booking || !clickedStatus) return;
        const currentSt=normalizeBookingStatus(booking.booking_status);
        const clickedRank=BULK_STAGE_RANK[clickedStatus] ?? 0;
        let nextStatus=clickedStatus;
        if(!stageCb.checked){
          nextStatus=BULK_RANK_TO_STATUS[Math.max(0,clickedRank-1)] || "confirmed";
        }
        if(nextStatus===currentSt) state.bulkPendingStatusByKey.delete(key);
        else state.bulkPendingStatusByKey.set(key,nextStatus);
        renderBulkCustomerChecklist();
      }
    });
    document.addEventListener("click",ev=>{
      const bulkStatusBtn=ev.target && ev.target.closest && ev.target.closest("[data-bulk-booking-status]");
      if(!bulkStatusBtn) return;
      ev.preventDefault();
      const targetStatus=bulkStatusBtn.getAttribute("data-bulk-booking-status")||"";
      if(!state.bulkSelectedBookingKeys.size){
        return showNotice("กรุณาติ๊กเลือกรายชื่อลูกค้าด้านซ้ายก่อนกดเปลี่ยนสถานะกลุ่ม (หรือติ๊กช่องสถานะรายแถวแล้วกดบันทึกทั้งหมด)","warn");
      }
      const updates=[];
      state.bulkSelectedBookingKeys.forEach(key=>{
        const booking=findBookingByBulkKey(key);
        if(booking) updates.push({booking,key,targetStatus});
      });
      executeBulkBookingUpdates(updates,`เปลี่ยนสถานะเป็น ${bookingLifecycleLabel(targetStatus)}`);
    });

    // Overview Ultra Deep Scan (Read-Only) Button
    const ovMonth=$("#overviewUltraDeepMonth");
    if(ovMonth && !ovMonth.value){
      const dNow=new Date();
      ovMonth.value=`${dNow.getFullYear()}-${String(dNow.getMonth()+1).padStart(2,"0")}`;
    }
    const ovUltraBtn=$("#overviewUltraDeepBtn");
    if(ovUltraBtn) ovUltraBtn.addEventListener("click",async()=>{
      const st=$("#overviewUltraDeepStatus");
      const box=$("#overviewUltraDeepResult");
      const month=(ovMonth&&ovMonth.value) || `${new Date().getFullYear()}-${String(new Date().getMonth()+1).padStart(2,"0")}`;
      setBusy(ovUltraBtn,true);
      if(st) st.textContent=`กำลังรัน Ultra Deep Scan (Read-Only) เดือน ${month}...`;
      try{
        const resp=await fetch("/api/kk-admin?action=opsHubUltraDeepScan",{
          method:"POST",
          credentials:"same-origin",
          headers:{"Content-Type":"application/json"},
          body:JSON.stringify({month,scan_mode:"ultra_deep"})
        });
        const body=await resp.json().catch(()=>({}));
        if(!resp.ok || !body.ok){
          if(st) st.textContent=`Scan ไม่สำเร็จ (${body.error_code||resp.status}): ${body.message||"ตรวจสอบการเชื่อมต่อ"}`;
          showNotice("Ultra Deep Scan ไม่สำเร็จ: "+(body.error_code||resp.status),"warn");
        }else{
          const s=body.summary||{};
          if(st) st.textContent=`เสร็จสิ้น (${body.scan_status}) · production_writes = 0`;
          if(box){
            box.classList.remove("hidden");
            const blockers=Array.isArray(body.blockers)&&body.blockers.length ? ` · Blockers: ${esc(body.blockers.join(", "))}` : "";
            box.innerHTML=`<strong>ผล Ultra Deep Scan (${esc(body.month)} · Read-Only)</strong>: พบ <b>${esc(s.candidate_count||0)}</b> งาน · ยืนยัน <b>${esc(s.verified_count||0)}</b> · HOLD <b>${esc(s.hold_count||0)}</b> · หลักฐานราคาคู่แข่ง <b>${esc(s.competitor_evidence_count||0)}</b> · แผนอัปเดต <b>${esc(s.planned_mutations_count||0)}</b>${blockers} · <a href="/admin/ops-hub.html">ดูรายละเอียดใน Ops Sites →</a>`;
          }
          showNotice(`Ultra Deep Scan เสร็จสิ้น (${body.scan_status}, production_writes=0)`,"ok");
        }
      }catch(_){
        if(st) st.textContent="เชื่อมต่อ Ultra Deep Scan ไม่สำเร็จ";
        showNotice("เชื่อมต่อ Ultra Deep Scan ไม่สำเร็จ","bad");
      }finally{
        setBusy(ovUltraBtn,false);
      }
    });
    document.addEventListener("click",ev=>{
      const btn=ev.target.closest("[data-customer-key]");
      if(!btn) return;
      const key=btn.getAttribute("data-customer-key")||"";
      if(!key) return;
      ev.preventDefault();
      ev.stopPropagation();
      setActiveCustomer(key);
    });
    document.addEventListener("click",async ev=>{
      const assetBtn=ev.target.closest("[data-update-asset]");
      if(assetBtn){
        ev.preventDefault(); ev.stopPropagation();
        const assetId=assetBtn.getAttribute("data-update-asset")||"";
        if(!assetId) return showNotice("ไม่พบ asset_id ที่ต้องการอัปเดต", "bad");
        const statusEl=qsa('[data-asset-status]').find(el=>el.getAttribute('data-asset-status')===assetId);
        const rentableEl=qsa('[data-asset-rentable]').find(el=>el.getAttribute('data-asset-rentable')===assetId);
        const payload={asset_id:assetId, status:statusEl ? statusEl.value : "available", rentable: rentableEl ? rentableEl.checked : true};
        setBusy(assetBtn,true);
        try{
          const res=await api("updateAsset", payload);
          await refresh();
          showNotice(`อัปเดต Asset ${assetId} สำเร็จ${res.active_booking_warning ? ' · หมายเหตุ: '+res.active_booking_warning : ''}`, res.active_booking_warning ? "warn" : "ok");
        }catch(e){ showNotice(e.message,"bad"); }
        finally{ setBusy(assetBtn,false); }
        return;
      }
      const deleteAssetBtn=ev.target.closest("[data-delete-asset]");
      if(deleteAssetBtn){
        ev.preventDefault(); ev.stopPropagation();
        const assetId=deleteAssetBtn.getAttribute("data-delete-asset")||"";
        if(!assetId) return showNotice("ไม่พบ asset_id ที่ต้องการลบ", "bad");
        const ok=confirm(`ต้องการลบ Asset ${assetId} ใช่ไหม?\n\nระบบจะลบได้เฉพาะ asset ที่ยังไม่เคยถูกใช้ใน booking เท่านั้น ถ้าเคยใช้งานแล้วควรเปลี่ยนเป็น inactive แทนเพื่อเก็บประวัติให้ถูกต้อง`);
        if(!ok) return;
        setBusy(deleteAssetBtn,true);
        try{
          await api("deleteAsset", {asset_id:assetId});
          await refresh();
          showNotice(`ลบ Asset ${assetId} สำเร็จ`);
        }catch(e){ showNotice(e.message,"bad"); }
        finally{ setBusy(deleteAssetBtn,false); }
        return;
      }
      const editBtn=ev.target.closest("[data-edit-booking-row]");
      if(editBtn){
        ev.preventDefault(); ev.stopPropagation();
        openBookingEdit(editBtn.getAttribute("data-edit-booking-row"));
        return;
      }
      const copyBookingSummaryBtn=ev.target.closest("[data-copy-booking-summary]");
      if(copyBookingSummaryBtn){
        ev.preventDefault(); ev.stopPropagation();
        const b=findBookingByRow(copyBookingSummaryBtn.getAttribute("data-copy-booking-summary"));
        if(!b) return showNotice("ไม่พบ booking สำหรับคัดลอกสรุปคิว", "bad");
        const summary=buildBookingQuickSummary(b);
        try{
          if(navigator.clipboard && navigator.clipboard.writeText){
            await navigator.clipboard.writeText(summary);
            showNotice(`คัดลอกสรุปคิว ${b.booking_id || b.customer_name || ""} แล้ว (฿0)`);
            return;
          }
        }catch(_){}
        try{ window.prompt("คัดลอกสรุปคิวจอง", summary); }catch(_){}
        showNotice("เปิดหน้าต่างคัดลอกสรุปคิวแล้ว");
        return;
      }
      const copyBtn=ev.target.closest("[data-copy-line]");
      if(copyBtn){
        ev.preventDefault(); ev.stopPropagation();
        const b=findBookingByRow(copyBtn.getAttribute("data-row"));
        if(!b) return showNotice("ไม่พบ booking สำหรับ copy message", "bad");
        const lang=copyBtn.getAttribute("data-lang") || "th";
        const msg=crmLineMessage(b, copyBtn.getAttribute("data-copy-line"), lang);
        await copyWithFeedback(copyBtn,msg,`คัดลอกข้อความ LINE (${lang.toUpperCase()}) แล้ว`,`คัดลอกข้อความ LINE (${lang.toUpperCase()})`);
        return;
      }
      const promoBtn=ev.target.closest("[data-copy-promo]");
      if(promoBtn){
        ev.preventDefault();
        const eid=promoBtn.getAttribute("data-copy-promo")||"";
        const lang=promoBtn.getAttribute("data-lang")==="en"?"en":"th";
        const name=promoBtn.getAttribute("data-name")||eid;
        const dateText=promoBtn.getAttribute("data-date")||"";
        const venue=promoBtn.getAttribute("data-venue")||"";
        const price=toNum(promoBtn.getAttribute("data-price"));
        const shareUrl=siteOrigin+"/event/"+encodeURIComponent(eid)+(lang==="en"?"?lang=en":"");
        const caption=lang==="en"
          ? `📱 Phone & Telephoto Lens Rental — ${name}\n📅 ${dateText}${venue?" · "+venue:""}\n💰 ${price>0?("From "+money(price)+" THB/day"):"Check live rates"} · Zero Deposit (follow X @KK_PhoneRental)\n✨ 40 THB off for new customers · 100 THB off for returning customers with review\n👉 Check slots & book: ${shareUrl}`
          : `📱 คิวเช่ามือถือถ่ายคอนเสิร์ตยังว่าง! — ${name}\n📅 ${dateText}${venue?" · "+venue:""}\n💰 ${price>0?("เริ่มต้น "+money(price)+"฿/วัน"):"เช็กราคาหน้าเว็บ"} · ฟรีประกัน & ไม่เก็บมัดจำ (เพียงฟอล X @KK_PhoneRental)\n✨ ลูกค้าใหม่ลด 40฿ · ลูกค้าเก่ามีรีวิวลด 100฿\n👉 ดูคิวว่างและจองเลย: ${shareUrl}`;
        try{ await navigator.clipboard.writeText(caption); showNotice(`Copy แคปชันโปรโมต (${lang.toUpperCase()}) แล้ว`); }
        catch(_){ showNotice(caption,"warn"); }
        return;
      }
      const todayModeBtn=ev.target.closest("[data-today-mode]");
      if(todayModeBtn){
        ev.preventDefault();
        const m=todayModeBtn.getAttribute("data-today-mode");
        state.todayMode=["today","tomorrow","month"].includes(m) ? m : "today";
        render();
        return;
      }
      const payPresetBtn=ev.target.closest("[data-edit-pay]");
      if(payPresetBtn){
        ev.preventDefault();
        const form=$("#bookingEditForm");
        const rowNum=form && form.elements.row_number ? form.elements.row_number.value : "";
        const b=findBookingByRow(rowNum);
        if(!b) return showNotice("กรุณาเลือก Booking ก่อนคำนวณยอดรับเงิน", "warn");
        const base=bookingQuotedPrice(b);
        if(base<=0) return showNotice("ไม่พบราคาอ้างอิงแพ็กเกจ กรุณากรอกยอดรับเงินเอง", "warn");
        const mode=payPresetBtn.getAttribute("data-edit-pay");
        const discount=mode==="review_100" ? 100 : (mode==="new_40" ? 40 : 0);
        const net=Math.max(0, base - discount);
        if(form.elements.payment_status) form.elements.payment_status.value="paid";
        if(form.elements.amount_received) form.elements.amount_received.value=String(net);
        showNotice(`คำนวณยอดรับแล้ว: ${money(net)}฿${discount?` (ส่วนลด -${discount}฿)`:''} · อย่าลืมกดบันทึกการแก้ Booking`);
        return;
      }
      const saveAccBtn=ev.target.closest("[data-save-accessory]");
      if(saveAccBtn){
        ev.preventDefault();
        const tr=saveAccBtn.closest("tr");
        const type=saveAccBtn.getAttribute("data-save-accessory");
        if(!tr || !type) return;
        const totalEl=tr.querySelector("[data-acc-total]");
        const dmgEl=tr.querySelector("[data-acc-damaged]");
        const notesEl=tr.querySelector("[data-acc-notes]");
        setBusy(saveAccBtn, true);
        try{
          const res=await api("updateAccessoryStock", {
            accessory_type: type,
            total_qty: Number(totalEl ? totalEl.value : 0),
            damaged_qty: Number(dmgEl ? dmgEl.value : 0),
            notes: String(notesEl ? notesEl.value : "")
          });
          state.accessories=Array.isArray(res.accessories) ? res.accessories : state.accessories;
          state.accessoriesLoaded=true;
          renderAccessories();
          showNotice(`บันทึกสต็อก ${type} สำเร็จ`);
        }catch(e){ showNotice(e.message,"bad"); }finally{ setBusy(saveAccBtn, false); }
        return;
      }
      const quick=ev.target.closest("[data-quick-action]");
      if(!quick) return;
      ev.preventDefault(); ev.stopPropagation();
      const action=quick.getAttribute("data-quick-action");
      const row=quick.getAttribute("data-row");
      const b=findBookingByRow(row);
      if(!b) return showNotice("ไม่พบ booking ที่ต้องการอัปเดต", "bad");
      let payload=bookingMutationIdentity(b,row);
      let label="";
      if(action==="paid"){
        // Legacy shortcut must never mark a receipt paid without handover evidence.
        openBookingEdit(b.booking_id || row);
        return showNotice("ร้านรับเงินตอนส่งเครื่อง: กรุณาตรวจยอดรับเงินจริงและบันทึกหลักฐานใน Edit Booking ก่อนเปลี่ยนสถานะ", "warn");
      }else if(action==="prepared"){
        payload.booking_status="prepared"; label="สถานะเป็นเตรียมอุปกรณ์แล้ว และจัด Asset ให้ booking";
      }else if(action==="assign_assets"){
        payload.booking_status=String(b.booking_status||"prepared").toLowerCase().trim() || "prepared"; label="จัด Asset ให้ booking แล้ว";
      }else if(action==="picked_up"){
        payload.booking_status="picked_up"; label="สถานะเป็นรับเครื่องแล้ว";
      }else if(action==="returned"){
        payload.booking_status="returned"; label="สถานะเป็นคืนเครื่องแล้ว";
      }else if(action==="uploaded"){
        payload.booking_status="uploaded"; label="สถานะเป็นอัปโหลดไฟล์แล้ว";
      }else if(action==="completed"){
        if(!confirm("ปิดงานนี้เป็น completed ใช่ไหม? รายการจะหายจาก Action Center")) return;
        payload.booking_status="completed"; label="ปิดงาน completed";
      }else if(action==="no_show"){
        if(!confirm("เปลี่ยน booking นี้เป็น no_show ใช่ไหม?")) return;
        payload.booking_status="no_show"; label="สถานะเป็น no_show";
      }else if(action==="cancelled"){
        if(!confirm("ยกเลิก booking นี้ใช่ไหม?")) return;
        payload.booking_status="cancelled"; label="สถานะเป็น cancelled";
      }else return;
      setBusy(quick,true);
      try{ await api("updateBooking", payload); await refresh(); showNotice("อัปเดตสำเร็จ: "+label); }
      catch(e){ showNotice(e.message,"bad"); }
      finally{ setBusy(quick,false); }
    });
    setupUnsavedGuards();
        const bookingEventSelect=$("#bookingForm select[name='event_id']");
    if(bookingEventSelect) bookingEventSelect.addEventListener("change", ()=>{ populateBookingPackages(); autofillBookingAmountFromPackage(); });
    const bookingPackageSelect=$("#bookingForm select[name='template_id']");
    if(bookingPackageSelect) bookingPackageSelect.addEventListener("change", autofillBookingAmountFromPackage);
    const bookingAmountInput=$("#bookingForm input[name='amount_received']");
    if(bookingAmountInput) bookingAmountInput.addEventListener("input", ()=>updateBookingAmountHint(bookingSelectedPackagePrice()));
    ["customer_name","customer_contact","customer_phone"].forEach(name=>{
      const el=$(`#bookingForm input[name='${name}']`);
      if(el) el.addEventListener("input", updateBookingCustomerTierHint);
    });
    const createDriveFolderBtn=$("#editCreateDriveFolderBtn");
    const copyFolderNameBtn=$("#editCopyFolderNameBtn");
    const openDriveBtn=$("#editOpenDriveBtn");
    const driveValidationBadge=$("#editDriveValidationBadge");
    const driveDropzone=$("#editDriveDropzone");
    const drivePreFlightInput=$("#editDrivePreFlightInput");
    const drivePreFlightSummary=$("#editDrivePreFlightSummary");
    const driveMarkUploadedBtn=$("#editDriveMarkUploadedBtn");
    let drivePreFlightStats=null;

    function buildCustomerDriveFolderName(b){
      const cleanPart=(v,max)=>String(v||"").replace(/[\\/:*?"<>|\r\n]+/g," ").replace(/\s+/g," ").trim().slice(0,max);
      const customer=cleanPart(b && b.customer_name, 48) || "Customer";
      const bkId=cleanPart(b && b.booking_id, 32) || "BK";
      const ev=cleanPart(b && (b.event_name || b.event_id), 64);
      return [customer, bkId, ev].filter(Boolean).join(" - ");
    }

    function isStrictGoogleDriveUrl(raw){
      const s=String(raw || "").trim();
      if(!s) return false;
      try{
        const u=new URL(s);
        if(u.protocol!=="https:" || u.username || u.password) return false;
        const h=u.hostname.toLowerCase();
        return h==="drive.google.com" || h==="docs.google.com";
      }catch(_){ return false; }
    }
    function updateDriveValidationBadge(){
      if(!driveValidationBadge) return;
      const form=$("#bookingEditForm");
      const url=String(form && form.elements.drive_link && form.elements.drive_link.value || "").trim();
      driveValidationBadge.classList.remove("is-ok","is-warn");
      if(!url){
        driveValidationBadge.textContent="";
        return;
      }
      if(isStrictGoogleDriveUrl(url)){
        driveValidationBadge.classList.add("is-ok");
        driveValidationBadge.textContent="✓ ลิงก์ Google Drive ผ่านเกณฑ์ HTTPS Allowlist ของ Customer Portal";
      }else{
        driveValidationBadge.classList.add("is-warn");
        driveValidationBadge.textContent="⚠ ลิงก์นี้ไม่ใช่ https://drive.google.com หรือ docs.google.com (Customer Portal จะซ่อนลิงก์เพื่อความปลอดภัย)";
      }
    }
    function summarizeLocalUploadFiles(fileList){
      const files=Array.from(fileList || []);
      if(!files.length){
        drivePreFlightStats=null;
        if(drivePreFlightSummary) drivePreFlightSummary.textContent="ลากรูป/วิดีโอมาวางเพื่อเช็กจำนวนไฟล์ ขนาดรวม (MB/GB) และตรวจชื่อไฟล์ซ้ำในเครื่องก่อนอัปโหลดขึ้น Google Drive (ไม่มีการส่งไฟล์ออกนอกเครื่อง)";
        return;
      }
      let photos=0, videos=0, others=0, totalBytes=0, dupes=0;
      const seen=new Set();
      for(const f of files){
        const name=String(f && f.name || "").trim();
        const type=String(f && f.type || "").toLowerCase();
        const key=name.toLowerCase();
        if(key){
          if(seen.has(key)) dupes++;
          else seen.add(key);
        }
        totalBytes+=Math.max(0, Number(f && f.size) || 0);
        if(type.startsWith("video/") || /\.(mp4|mov|mkv|avi|webm)$/i.test(name)) videos++;
        else if(type.startsWith("image/") || /\.(jpe?g|png|heic|heif|webp|dng|raw)$/i.test(name)) photos++;
        else others++;
      }
      const mb=totalBytes/(1024*1024);
      const sizeText=mb>=1024 ? `${(mb/1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
      drivePreFlightStats={ count: files.length, photos, videos, others, totalBytes, sizeText, dupes };
      if(drivePreFlightSummary){
        const dupeNote=dupes>0 ? ` · ⚠ พบชื่อไฟล์ซ้ำ ${dupes} ไฟล์` : " · ไม่พบชื่อไฟล์ซ้ำ";
        drivePreFlightSummary.textContent=`พร้อมอัปโหลด: รูป ${photos} · วิดีโอ ${videos}${others ? ` · อื่นๆ ${others}` : ""} (รวม ${files.length} ไฟล์ / ${sizeText}${dupeNote}) — เก็บไฟล์ให้ลูกค้า 30 วันหลังจบงาน`;
      }
    }
    const editDriveInput=$("#bookingEditForm input[name='drive_link']");
    if(editDriveInput){
      editDriveInput.addEventListener("input", updateDriveValidationBadge);
      editDriveInput.addEventListener("change", updateDriveValidationBadge);
    }
    if(drivePreFlightInput){
      drivePreFlightInput.addEventListener("change", ()=>summarizeLocalUploadFiles(drivePreFlightInput.files));
    }
    if(driveDropzone){
      ["dragenter","dragover"].forEach(evName=>driveDropzone.addEventListener(evName, e=>{
        e.preventDefault();
        driveDropzone.classList.add("is-dragover");
      }));
      ["dragleave","drop"].forEach(evName=>driveDropzone.addEventListener(evName, e=>{
        e.preventDefault();
        driveDropzone.classList.remove("is-dragover");
      }));
      driveDropzone.addEventListener("drop", e=>{
        if(e.dataTransfer && e.dataTransfer.files) summarizeLocalUploadFiles(e.dataTransfer.files);
      });
    }
    if(driveMarkUploadedBtn){
      driveMarkUploadedBtn.addEventListener("click", ()=>{
        const form=$("#bookingEditForm");
        if(!form) return;
        const url=String(form.elements.drive_link && form.elements.drive_link.value || "").trim();
        if(!isStrictGoogleDriveUrl(url)){
          updateDriveValidationBadge();
          return showNotice("กรุณาใส่ลิงก์ https://drive.google.com/... ให้ถูกต้องก่อนตั้งสถานะ uploaded", "warn");
        }
        if(form.elements.file_transfer_status) form.elements.file_transfer_status.value="uploaded";
        updateDriveValidationBadge();
        const extra=drivePreFlightStats ? ` (ตรวจไฟล์แล้ว ${drivePreFlightStats.count} ไฟล์ / ${drivePreFlightStats.sizeText})` : "";
        showNotice(`ตั้งสถานะส่งไฟล์เป็น uploaded แล้ว${extra} — กด "บันทึกการแก้ Booking" เพื่อยืนยัน`);
      });
    }
    if(createDriveFolderBtn){
      createDriveFolderBtn.addEventListener("click", async ()=>{
        const form=$("#bookingEditForm");
        const rowNum=form && form.elements.row_number ? form.elements.row_number.value : "";
        const b=findBookingByRow(rowNum);
        if(!b) return showNotice("กรุณาเลือก Booking ก่อนสร้างโฟลเดอร์ Drive", "warn");
        createDriveFolderBtn.disabled=true;
        try{
          const res=await api("createBookingDriveFolder", bookingMutationIdentity(b, b.row_number));
          const link=String(res && res.drive_link || "").trim();
          if(link && form.elements.drive_link){
            form.elements.drive_link.value=link;
            form.elements.drive_link.dispatchEvent(new Event("change"));
          }
          const reused=Boolean(res && res.reused);
          const folderName=String(res && res.folder_name || buildCustomerDriveFolderName(b));
          showNotice(reused
            ? `คิวนี้มีโฟลเดอร์ Drive อยู่แล้ว (${folderName})`
            : `สร้างโฟลเดอร์ Drive อัตโนมัติแล้ว: ${folderName} — ลากไฟล์ลงโฟลเดอร์ได้เลย`);
          await refresh();
        }catch(err){
          const msg=String(err && err.message || err);
          if(/KK_CUSTOMER_DRIVE_ROOT_FOLDER_ID/i.test(msg)){
            showNotice("ยังไม่ได้ตั้งค่าโฟลเดอร์หลักลูกค้าใน Google Sheet (เมนู KK Admin > CRM: Set Customer Drive Root Folder ID)", "warn");
          }else{
            showNotice(`สร้างโฟลเดอร์ Drive ไม่สำเร็จ: ${msg}`, "bad");
          }
        }finally{
          createDriveFolderBtn.disabled=false;
        }
      });
    }
    if(copyFolderNameBtn){
      copyFolderNameBtn.addEventListener("click", async ()=>{
        const form=$("#bookingEditForm");
        const rowNum=form && form.elements.row_number ? form.elements.row_number.value : "";
        const b=findBookingByRow(rowNum);
        if(!b) return showNotice("กรุณาเลือก Booking ก่อน", "warn");
        const folderName=buildCustomerDriveFolderName(b);
        try{ await navigator.clipboard.writeText(folderName); showNotice(`Copy ชื่อโฟลเดอร์แล้ว: ${folderName}`); }
        catch(_){ showNotice(folderName, "warn"); }
      });
    }
    if(openDriveBtn) openDriveBtn.addEventListener("click", ()=>{
      const form=$("#bookingEditForm");
      const url=String(form && form.elements.drive_link && form.elements.drive_link.value || "").trim();
      if(!isStrictGoogleDriveUrl(url)) return showNotice("กรุณากรอกลิงก์ Google Drive (https://drive.google.com/...) ก่อน", "warn");
      window.open(url, "_blank", "noopener,noreferrer");
    });
    const copyDriveMsg=async lang=>{
      const form=$("#bookingEditForm");
      const rowNum=form && form.elements.row_number ? form.elements.row_number.value : "";
      const b=findBookingByRow(rowNum);
      if(!b) return showNotice("กรุณาเลือก Booking ก่อน", "warn");
      const draft=Object.assign({}, b, { drive_link: String(form.elements.drive_link && form.elements.drive_link.value || b.drive_link || "").trim() });
      const msg=crmLineMessage(draft, "close", lang);
      try{ await navigator.clipboard.writeText(msg); showNotice(`Copy ข้อความส่งไฟล์ (${lang.toUpperCase()}) แล้ว`); }
      catch(_){ showNotice(msg, "warn"); }
    };
    const copyDriveThBtn=$("#editCopyDriveThBtn");
    if(copyDriveThBtn) copyDriveThBtn.addEventListener("click", ()=>copyDriveMsg("th"));
    const copyDriveEnBtn=$("#editCopyDriveEnBtn");
    if(copyDriveEnBtn) copyDriveEnBtn.addEventListener("click", ()=>copyDriveMsg("en"));
    const copyHandover=async lang=>{
      const form=$("#bookingEditForm");
      const rowNum=form && form.elements.row_number ? form.elements.row_number.value : "";
      const b=findBookingByRow(rowNum);
      if(!b) return showNotice("กรุณาเลือก Booking ก่อน", "warn");
      const amt=toNum(form.elements.amount_received && form.elements.amount_received.value) || bookingQuotedPrice(b);
      const msg=crmHandoverChecklist(b, lang, amt);
      try{ await navigator.clipboard.writeText(msg); showNotice(`Copy Checklist ส่งมอบ (${lang.toUpperCase()}) แล้ว`); }
      catch(_){ showNotice(msg, "warn"); }
    };
    function buildBookingQuickSummary(b){
      if(!b || typeof b!=="object") return "";
      const id=String(b.booking_id || "").trim();
      const evName=String(b.event_name || b.event_id || "-").trim();
      const dateText=fmtDate(b.event_date) || "-";
      const pickup=fmtPickupTime(b.pickup_time) || "รอระบุเวลา";
      const customer=String(b.customer_name || "-").trim();
      const pkg=String(b.package_display || b.package_type || "-").trim();
      const phone=String(b.phone_model_display || b.phone_asset_id || "").trim();
      const lens=String(b.lens_model_display || b.lens_asset_id || "").trim();
      const assetLine=[phone,lens].filter(Boolean).join(" + ") || "รอจัดเครื่อง";
      const receivedVal=toNum(b.amount_received || b.actual_paid);
      const quotedVal=typeof bookingQuotedPrice==="function" ? toNum(bookingQuotedPrice(b)) : toNum(b.quoted_price || b.price);
      const priceVal=receivedVal>0 ? receivedVal : quotedVal;
      const priceText=priceVal>0 ? (money(priceVal)+"฿") : "ตามแพ็กเกจ";
      const statusText=bookingLifecycleLabel(b.booking_status || "") || String(b.booking_status || "-");
      const payText=String(b.payment_status || "").toLowerCase()==="paid" ? "ชำระแล้ว" : `รอชำระ (${b.payment_status || "unpaid"})`;
      const note=String(b.note || "").replace(/\s+/g," ").trim().slice(0,120);
      return [
        `📋 สรุปคิวจอง KK Phone Rental${id ? " ("+id+")" : ""}`,
        `🎤 งาน: ${evName}`,
        `📅 วันที่: ${dateText} · เวลารับ: ${pickup}`,
        `👤 ลูกค้า: ${customer}`,
        `📱 แพ็กเกจ/อุปกรณ์: ${pkg} (${assetLine})`,
        `💰 ยอดเช่า: ${priceText} · สถานะ: ${statusText} / ${payText}`,
        note ? `📝 หมายเหตุ: ${note}` : ""
      ].filter(Boolean).join("\n");
    }
    const copySummaryEditBtn=$("#editCopySummaryBtn");
    if(copySummaryEditBtn) copySummaryEditBtn.addEventListener("click", async()=>{
      const form=$("#bookingEditForm");
      const rowNum=form && form.elements.row_number ? form.elements.row_number.value : "";
      const b=findBookingByRow(rowNum);
      if(!b) return showNotice("กรุณาเลือก Booking ก่อนคัดลอกสรุปคิว", "warn");
      const summary=buildBookingQuickSummary(b);
      try{
        if(navigator.clipboard && navigator.clipboard.writeText){
          await navigator.clipboard.writeText(summary);
          showNotice(`คัดลอกสรุปคิว ${b.booking_id || b.customer_name || ""} แล้ว (฿0)`);
          return;
        }
      }catch(_){}
      try{ window.prompt("คัดลอกสรุปคิวจอง", summary); }catch(_){}
      showNotice("เปิดหน้าต่างคัดลอกสรุปคิวแล้ว");
    });
    const copyHandoverThBtn=$("#editCopyHandoverThBtn");
    if(copyHandoverThBtn) copyHandoverThBtn.addEventListener("click", ()=>copyHandover("th"));
    const copyHandoverEnBtn=$("#editCopyHandoverEnBtn");
    if(copyHandoverEnBtn) copyHandoverEnBtn.addEventListener("click", ()=>copyHandover("en"));
    const sendSocialAgentBtn=$("#adminSendSocialAgentBtn");
    if(sendSocialAgentBtn) sendSocialAgentBtn.addEventListener("click", async()=>{
      if(!confirm("ส่งการ์ดงานว่างพร้อมโปรโมต (14 วัน) เข้า KKPhoneAgent ทันทีใช่ไหม? (ใช้ 1 โควต้า Push)")) return;
      setBusy(sendSocialAgentBtn, true);
      try{
        const res=await api("sendDailyOwnerDigest", { mode: "social" });
        showNotice(`ส่งการ์ดงานว่างโปรโมตเข้า ${res.bot==="kk_phone_agent"?"KKPhoneAgent":"LINE OA"} แล้ว (${res.count||0} งาน)`);
      }catch(e){ showNotice(e.message,"bad"); }finally{ setBusy(sendSocialAgentBtn, false); }
    });
    const accRefreshBtn=$("#accessoriesRefreshBtn");
    if(accRefreshBtn) accRefreshBtn.addEventListener("click", ()=>loadAccessories());
    const todayPrintBtn=$("#todayPrintBtn");
    if(todayPrintBtn) todayPrintBtn.addEventListener("click", ()=>{
      try{ window.print(); }catch(_){}
    });
    function buildTodayHandoverChecklist(ctx){
      const rows=Array.isArray(ctx && ctx.rows) ? ctx.rows : [];
      const mode=String(ctx && ctx.mode || "today");
      const label=String(ctx && ctx.label || "วันนี้");
      const dateKey=String(ctx && ctx.dateKey || "");
      const dateLabel=mode==="month" ? ("เดือน "+dateKey) : (dateKey ? fmtDate(dateKey) : "");
      const prepCount=rows.filter(b=>["pending","confirmed","prepared"].includes(String(b.booking_status||"").toLowerCase())).length;
      const returnCount=rows.filter(b=>String(b.booking_status||"").toLowerCase()==="picked_up").length;
      const unpaidCount=rows.filter(b=>String(b.payment_status||"").toLowerCase()!=="paid").length;
      const header=`📋 KK Handover Checklist — งาน${label}${dateLabel ? " ("+dateLabel+")" : ""}`;
      const summary=`รวม ${rows.length} คิว · เตรียม/ส่งมอบ ${prepCount} · รอรับคืน ${returnCount} · ยังไม่ชำระ ${unpaidCount}`;
      if(!rows.length) return `${header}\n${summary}\n— ไม่มีรายการส่งมอบในช่วงนี้ —`;
      const lines=rows.map((r,idx)=>{
        const dayPart=mode==="month" && r.event_date ? (fmtDate(r.event_date)+" ") : "";
        const timePart=fmtPickupTime(r.pickup_time) || "ไม่ระบุเวลา";
        const cust=String(r.customer_name||"-").trim();
        const phone=String(r.phone_model_display || r.phone_asset_id || "-").trim();
        const lens=String(r.lens_model_display || r.lens_asset_id || "").trim();
        const assetPart=lens ? `${phone} + ${lens}` : phone;
        const pay=String(r.payment_status||"").toLowerCase()==="paid" ? "จ่ายแล้ว" : `ค้างชำระ(${r.payment_status||"unpaid"})`;
        const ev=String(r.event_name || r.event_id || "").trim();
        const task=String(r.work_task || "").trim();
        const note=String(r.note || "").replace(/\s+/g," ").trim().slice(0,80);
        return `${idx+1}. [ ] ${dayPart}${timePart} | ${cust} | ${assetPart} | ${pay}${ev ? " | "+ev : ""}${task ? " | "+task : ""}${note ? " | Note: "+note : ""}`;
      });
      return [header, summary, "", ...lines].join("\n");
    }
    const todayCopyChecklistBtn=$("#todayCopyChecklistBtn");
    let todayCopyResetTimer=null;
    if(todayCopyChecklistBtn) todayCopyChecklistBtn.addEventListener("click", async()=>{
      const ctx=state.todayChecklistContext || { mode:state.todayMode||"today", label:"วันนี้", dateKey:"", rows:[] };
      const text=buildTodayHandoverChecklist(ctx);
      let copied=false;
      try{
        if(navigator.clipboard && navigator.clipboard.writeText){
          await navigator.clipboard.writeText(text);
          copied=true;
        }
      }catch(_){}
      if(!copied){
        try{
          window.prompt("คัดลอกเช็กลิสต์ส่งมอบ", text);
        }catch(_){}
      }
      if(copied){
        todayCopyChecklistBtn.textContent="คัดลอกแล้ว ✓";
        if(todayCopyResetTimer) clearTimeout(todayCopyResetTimer);
        todayCopyResetTimer=setTimeout(()=>{ todayCopyResetTimer=null; if(todayCopyChecklistBtn) todayCopyChecklistBtn.textContent="คัดลอกเช็กลิสต์"; }, 1800);
        showNotice(`คัดลอกเช็กลิสต์งาน${ctx.label}แล้ว (${(ctx.rows||[]).length} คิว · ฿0 ไม่ใช้โควต้า LINE)`);
      }else{
        showNotice("เปิดหน้าต่างคัดลอกเช็กลิสต์แล้ว (คัดลอกด้วยตนเองได้เลย)");
      }
    });
    const todayCopyReviewPromptBtn=$("#todayCopyReviewPromptBtn");
    let todayReviewResetTimer=null;
    if(todayCopyReviewPromptBtn) todayCopyReviewPromptBtn.addEventListener("click", async()=>{
      const reviewMsg=[
        "ขอบคุณที่ใช้บริการ KK Phone Rental นะครับ 💙",
        `ไฟล์รูป/วิดีโอ 4K ใน Google Drive จะเก็บไว้ให้ 30 วัน แนะนำกดดาวน์โหลดลงเครื่องเก็บไว้ได้เลยครับ (หรือเช็กลิงก์คิวได้ที่ ${siteOrigin}/portal/)`,
        "",
        "🎁 พิเศษสำหรับลูกค้าเก่า: เพียงรีวิวพร้อมติดแท็ก #รีวิวkkphone บน X รับส่วนลด 100฿ สำหรับการเช่าคอนเสิร์ตรอบถัดไปทันทีครับ!"
      ].join("\n");
      let copied=false;
      try{
        if(navigator.clipboard && navigator.clipboard.writeText){
          await navigator.clipboard.writeText(reviewMsg);
          copied=true;
        }
      }catch(_){}
      if(!copied){
        try{ window.prompt("คัดลอกข้อความส่ง Drive + ขอรีวิวลด 100฿", reviewMsg); }catch(_){}
      }
      if(copied){
        todayCopyReviewPromptBtn.textContent="คัดลอกแล้ว ✓";
        if(todayReviewResetTimer) clearTimeout(todayReviewResetTimer);
        todayReviewResetTimer=setTimeout(()=>{ todayReviewResetTimer=null; if(todayCopyReviewPromptBtn) todayCopyReviewPromptBtn.textContent="คัดลอกขอรีวิว -100฿"; }, 1800);
        showNotice("คัดลอกข้อความส่ง Drive + ขอรีวิวลด 100฿ แล้ว (฿0 ไม่ใช้โควต้า LINE)");
      }else{
        showNotice("เปิดหน้าต่างคัดลอกข้อความขอรีวิวแล้ว");
      }
    });
    const todayDigestBtn=$("#todaySendLineDigestBtn");
    if(todayDigestBtn) todayDigestBtn.addEventListener("click", async()=>{
      const mode=["today","tomorrow","month"].includes(state.todayMode) ? state.todayMode : "today";
      const label=mode==="month" ? "งานเดือนนี้" : (mode==="tomorrow" ? "งานพรุ่งนี้" : "งานวันนี้");
      if(!confirm(`ส่งการ์ดสรุป${label}เข้า LINE เจ้าของร้านทันทีใช่ไหม? (ใช้ 1 โควต้า LINE Push)`)) return;
      setBusy(todayDigestBtn, true);
      try{
        const res=await api("sendDailyOwnerDigest", { mode });
        const count=mode==="month" ? (res.month_count||0) : (mode==="tomorrow" ? (res.tomorrow_count||0) : (res.today_count||0));
        const botName=res.bot==="kk_phone_agent" ? "KKPhoneAgent" : "LINE OA ร้าน";
        showNotice(`ส่งสรุป${label}เข้า ${botName} แล้ว (${count} คิว)`);
      }catch(e){ showNotice(e.message,"bad"); }finally{ setBusy(todayDigestBtn, false); }
    });
    const accAddForm=$("#accessoryAddForm");
    if(accAddForm) accAddForm.addEventListener("submit", async ev=>{
      ev.preventDefault();
      const btn=ev.submitter;
      setBusy(btn, true);
      try{
        const payload=formData(ev.target);
        const res=await api("updateAccessoryStock", {
          accessory_type: payload.accessory_type,
          total_qty: Number(payload.total_qty || 0),
          damaged_qty: Number(payload.damaged_qty || 0),
          notes: payload.notes || ""
        });
        state.accessories=Array.isArray(res.accessories) ? res.accessories : [];
        state.accessoriesLoaded=true;
        ev.target.reset();
        renderAccessories();
        showNotice(`บันทึกอุปกรณ์เสริม ${payload.accessory_type} สำเร็จ`);
      }catch(e){ showNotice(e.message,"bad"); }finally{ setBusy(btn, false); }
    });
    const eventUpdateSelect=$("#eventUpdateForm select[name='event_id']");
    if(eventUpdateSelect) eventUpdateSelect.addEventListener("change", populateEventUpdateForm);
    const packageUpdateSelect=$("#packageUpdateForm select[name='template_id']");
    if(packageUpdateSelect) packageUpdateSelect.addEventListener("change", populatePackageUpdateForm);
    const bookingEditSelect=$("#bookingEditForm select[name='row_number']");
    if(bookingEditSelect) bookingEditSelect.addEventListener("change", ()=>{
      const selected=findBookingByRow(bookingEditSelect.value);
      state.editBookingId=selected ? String(selected.booking_id||"").trim() : "";
      populateBookingEditForm();
    });
    const cleanupBtn=$("#cleanupBtn");
    if(cleanupBtn){
      cleanupBtn.addEventListener("click", async()=>{
        if(!confirm("ย้าย booking/event เก่ากว่า 30 วันไป Archive และอัปเดต Customer Stats ใช่ไหม?")) return;
        setBusy(cleanupBtn,true);
        try{
          const res=await api("cleanupOldData",{});
          if(res.preflight_only===true && res.cleanup_executed===false){
            showNotice("จากข้อมูลที่อ่านได้ ไม่พบรายการครบ 30 วันให้ย้าย (อาจใช้ Cache) — ตรวจสอบเท่านั้น ยังไม่ได้ย้ายข้อมูลหรืออัปเดต Customer Stats","warn");
            return;
          }
          await refresh();
          showNotice(`Cleanup สำเร็จ: bookings ${res.archived_bookings||0}, events ${res.archived_events||0}, overrides ${res.archived_overrides||0}, customer stats ${res.customer_stats_updated||0}`);
        }catch(e){ showNotice(e.message,"bad"); }
        finally{ setBusy(cleanupBtn,false); }
      });
    }

    const undoBtn=$("#adminUndoBtn");
    if(undoBtn) undoBtn.addEventListener("click",runAdminUndo);
    const systemGuardBtn=$("#runSystemGuardBtn");
    if(systemGuardBtn) systemGuardBtn.addEventListener("click",()=>runSystemGuard(systemGuardBtn));
    const copySystemGuardBtn=$("#copySystemGuardBtn");
    if(copySystemGuardBtn) copySystemGuardBtn.addEventListener("click",async()=>{
      const rows=currentSystemGuardRows();
      const text=rows.map(r=>`${r.status||''} | ${r.label||r.check||r.key||''} | ${r.detail||''} | ${r.suggestion||r.note||''}`).join("\n");
      try{ await navigator.clipboard.writeText(text); showNotice("Copy System Guard result แล้ว"); }
      catch(_){ showNotice(text,"warn"); }
    });
    const copyHealthTriageBtn=$("#copyHealthTriageBtn");
    if(copyHealthTriageBtn) copyHealthTriageBtn.addEventListener("click",async()=>{
      const text=healthTriageClipboardText();
      try{ await navigator.clipboard.writeText(text); showNotice("Copy Root Cause Checklist แล้ว"); }
      catch(_){ showNotice(text,"warn"); }
    });

    const overrideForm=$("#eventPriceOverrideForm");
    if(overrideForm){
      // Only event/package selectors should reload the saved override.
      // Do NOT bind active_override here; otherwise selecting "เปิดขาย" / "ซ่อน"
      // immediately calls populateEventOverrideForm() and resets the user's choice back to the saved value.
      if(overrideForm.elements.event_id) overrideForm.elements.event_id.addEventListener("change",()=>{
        populateEventOverrideForm();
        renderEventBulkPriceEditor(overrideForm.elements.event_id.value);
      });
      if(overrideForm.elements.template_id) overrideForm.elements.template_id.addEventListener("change",populateEventOverrideForm);
      overrideForm.addEventListener("submit",async ev=>{
        ev.preventDefault(); const btn=ev.submitter; setBusy(btn,true);
        try{ await api("upsertEventOverride",formData(ev.target)); markFormClean(ev.target); await refresh(); showNotice("บันทึกราคาเฉพาะงานสำเร็จ"); }
        catch(e){ showNotice(e.message,"bad"); } finally{ setBusy(btn,false); }
      });

      const bulkPriceSave=$("#saveBulkEventPrices");
      if(bulkPriceSave) bulkPriceSave.addEventListener("click",async()=>{
        const eventId=String(overrideForm.elements.event_id && overrideForm.elements.event_id.value || "").trim();
        if(!eventId) return showNotice("กรุณาเลือกงานก่อน","warn");
        const priceEditor=$("#bulkEventPriceOverrides");
        if(!priceEditor||priceEditor.dataset.eventId!==eventId){
          return showNotice("ตารางราคาไม่ตรงกับงานที่เลือก กรุณาเลือกงานอีกครั้ง","warn");
        }
        const changes=collectEventBulkPriceChanges();
        if(!changes.length) return showNotice("ยังไม่มีราคาที่เปลี่ยน","warn");
        const event=findEventById(eventId);
        if(!window.confirm(`บันทึกราคา/สถานะพร้อมกัน ${changes.length} แพ็กเกจ\nงาน: ${event ? (event.event_name||eventId) : eventId}\n\nระบบจะเขียนเฉพาะแพ็กเกจที่มีการเปลี่ยนแปลง`)) return;
        setBusy(bulkPriceSave,true);
        const failed=[];
        let saved=0;
        try{
          for(const item of changes){
            try{
              await api("upsertEventOverride",Object.assign({event_id:eventId},item));
              saved++;
            }catch(err){
              failed.push({item,error:err && err.message ? err.message : String(err)});
            }
          }
          await refresh();
          renderEventBulkPriceEditor(eventId);
          if(failed.length){
            restoreEventBulkPriceDraft(failed.map(x=>x.item));
            const first=failed[0];
            showNotice(`บันทึกได้ ${saved}/${changes.length} รายการ · เหลือ ${failed.length} รายการให้ลองใหม่${first ? " · "+first.error : ""}`,"bad");
          }else{
            showNotice(`บันทึกราคาหลายแพ็กเกจสำเร็จ ${saved} รายการ`);
          }
        }catch(e){
          restoreEventBulkPriceDraft(changes);
          showNotice(e.message||String(e),"bad");
        }finally{
          setBusy(bulkPriceSave,false);
          updateEventBulkPriceUi();
        }
      });

      const bulkPriceReset=$("#resetBulkEventPrices");
      if(bulkPriceReset) bulkPriceReset.addEventListener("click",()=>{
        const changes=collectEventBulkPriceChanges();
        if(changes.length && !window.confirm(`ทิ้งการแก้ไข ${changes.length} รายการ แล้วคืนค่าที่บันทึกล่าสุดใช่ไหม?`)) return;
        const eventId=String(overrideForm.elements.event_id && overrideForm.elements.event_id.value || "").trim();
        renderEventBulkPriceEditor(eventId);
      });

      const eventVisibilityBtn=$("#eventVisibilityToggleBtn");
      if(eventVisibilityBtn) eventVisibilityBtn.addEventListener("click",async()=>{
        const eventId=String(overrideForm.elements.event_id && overrideForm.elements.event_id.value || "").trim();
        if(!eventId) return showNotice("กรุณาเลือกงานก่อน","warn");
        const event=findEventById(eventId);
        if(!event) return showNotice("ไม่พบข้อมูลงาน กรุณา Refresh แล้วลองใหม่","bad");
        const nextActive=event.active_on_web===false;
        const actionText=nextActive ? "เปิดงานบนหน้าบ้าน" : "ซ่อนงานจากหน้าบ้าน";
        const detail=nextActive
          ? "การ์ดงานจะกลับมาแสดง โดยสถานะแพ็กเกจยังคงเดิม"
          : "การ์ดงานจะหายจากหน้าบ้านทั้งหมด แต่ Package, ราคา, Booking และ Stock จะไม่ถูกลบหรือแก้";
        if(!window.confirm(`${actionText}\nงาน: ${event.event_name||eventId}\n\n${detail}`)) return;
        setBusy(eventVisibilityBtn,true);
        try{
          await api("updateEvent",eventVisibilityPayload(eventId,nextActive));
          await refresh();
          showNotice(actionText+"สำเร็จ");
          setAdminUndo(actionText+"แล้ว · Undo ได้ 20 วินาที",async()=>{
            await api("updateEvent",eventVisibilityPayload(eventId,!nextActive));
          });
        }catch(e){showNotice(e.message,"bad");}
        finally{setBusy(eventVisibilityBtn,false);}
      });

      qsa("[data-bulk-event-visibility]", overrideForm).forEach(btn=>{
        btn.addEventListener("click",async()=>{
          const eventId=String(overrideForm.elements.event_id && overrideForm.elements.event_id.value || "").trim();
          if(!eventId) return showNotice("กรุณาเลือกงานก่อนจัดการแพ็กเกจทั้งงาน","warn");
          const mode=String(btn.getAttribute("data-bulk-event-visibility")||"").trim();
          const currentVisibility=packageVisibilityState(eventId);
          if(mode==="hide" && currentVisibility.kind==="hidden"){
            renderEventPackageVisibilityStatus(eventId);
            return showNotice("🟢 งานนี้ซ่อนทุกแพ็กเกจอยู่แล้ว — ไม่ส่งคำสั่งซ้ำ","ok");
          }
          if(mode==="show" && currentVisibility.kind==="visible"){
            renderEventPackageVisibilityStatus(eventId);
            return showNotice("🔴 งานนี้เปิดทุกแพ็กเกจอยู่แล้ว — ไม่ส่งคำสั่งซ้ำ","ok");
          }
          const label=mode==="hide" ? "ซ่อนทุกแพ็กเกจ" : (mode==="show" ? "เปิดทุกแพ็กเกจ" : "คืนสถานะตามแพ็กเกจหลัก");
          const event=((state.data&&state.data.events)||[]).find(e=>String(e.event_id||"")===eventId);
          const eventName=event ? (event.event_name||eventId) : eventId;
          const detail=mode==="hide"
            ? "ลูกค้าจะไม่เห็นแพ็กเกจที่ซ่อน แต่การ์ดงานยังอยู่บนหน้าบ้านในสถานะคิวเต็มเพื่อให้จองคิวหลุดได้"
            : (mode==="show"
              ? "ทุกแพ็กเกจหลักที่เปิดใช้งานจะถูกเปิดในงานนี้"
              : "ระบบจะล้างเฉพาะสถานะเปิด/ซ่อนของงานนี้ แล้วกลับไปใช้สถานะจากแพ็กเกจหลัก");
          if(!window.confirm(`${label}\nงาน: ${eventName}\n\n${detail}\n\nราคาและข้อความ override เดิมจะยังอยู่`)) return;
          setBusy(btn,true);
          try{
            const res=await api("bulkSetEventPackageVisibility",{event_id:eventId,mode});
            await refresh();
            const count=Number(res.packages_updated||0);
            showNotice(`${label}สำเร็จ ${count} แพ็กเกจ`);
          }catch(e){ showNotice(e.message,"bad"); }
          finally{ setBusy(btn,false); }
        });
      });
    }

    const eventForm=$("#eventForm");
    if(eventForm) eventForm.addEventListener("submit",async ev=>{
      ev.preventDefault();
      const p=formData(ev.target);
      if(!confirmEventNameLint(p.event_name)) return;
      const btn=ev.submitter; setBusy(btn,true);
      try{
        if(p.poster_url) p.poster_url=normalizePosterUrl(p.poster_url);
        const uploaded=await uploadPosterFromInput("#posterFile", ev.target);
        if(uploaded) p.poster_url=uploaded;
        p.event_price_overrides=collectCreateEventPriceOverrides();
        const res=await api("createEvent",p);
        ev.target.reset();
        markFormClean(ev.target);
        const toggle=$("#eventPriceToggle");
        if(toggle) toggle.checked=false;
        resetCreateEventPriceOverrides();
        await refresh();
        const priceText=res.overrides_created ? ` · บันทึกราคาเฉพาะงาน ${res.overrides_created} แพ็กเกจ` : "";
        showNotice("สร้างงานสำเร็จ" + priceText + posterSyncText(res) + (res.web_ready_action==="hide" ? " แต่สถานะตอนนี้ยังถูกซ่อนจากเว็บ" : "") + posterWarningText(res));
        state.posterWarning = "";
      }
      catch(e){ showNotice(e.message,"bad"); } finally{ setBusy(btn,false); }
    });
    const resetCreateEventPrices=$("#resetCreateEventPrices");
    if(resetCreateEventPrices) resetCreateEventPrices.addEventListener("click", resetCreateEventPriceOverrides);
    const eventPriceToggle=$("#eventPriceToggle");
    if(eventPriceToggle) eventPriceToggle.addEventListener("change", updateCreateEventPriceUi);
    if(eventForm) eventForm.addEventListener("reset",()=>setTimeout(updateCreateEventPriceUi,0));

    const eventUpdateForm=$("#eventUpdateForm");
    if(eventUpdateForm){
      eventUpdateForm.addEventListener("submit",async ev=>{
        ev.preventDefault();
        const p=formData(ev.target);
        const currentEvent=findEventById(p.event_id);
        if(currentEvent && currentEvent.active_on_web===false && String(p.active_on_web||"").toLowerCase()==="true"){
          p.visibility_owner_intent="explicit_owner_reopen";
        }
        if(p.event_name && !confirmEventNameLint(p.event_name)) return;
        const btn=ev.submitter; setBusy(btn,true);
        try{
          if(p.poster_url) p.poster_url=normalizePosterUrl(p.poster_url);
          const uploaded=await uploadPosterFromInput("#updatePosterFile", ev.target);
          if(uploaded) p.poster_url=uploaded;
          const res=await api("updateEvent",p);
          if($("#updatePosterFile")) $("#updatePosterFile").value="";
          markFormClean(ev.target);
          await refresh();
          showNotice("แก้งานสำเร็จ" + posterSyncText(res) + (res.web_ready_action==="hide" ? " แต่สถานะตอนนี้ยังถูกซ่อนจากเว็บ" : "") + posterWarningText(res));
          state.posterWarning = "";
        }catch(e){showNotice(e.message,"bad");}finally{setBusy(btn,false);}
      });

    }

    const batchMirrorBtn=$("#batchMirrorPostersBtn");
    if(batchMirrorBtn){
      batchMirrorBtn.addEventListener("click",async()=>{
        const targets=listActiveExternalPosterEvents().slice(0,5);
        const statusEl=$("#batchMirrorPostersStatus");
        if(!targets.length){
          if(statusEl) statusEl.textContent="ไม่มีโปสเตอร์ภายนอกค้างอยู่แล้ว";
          return;
        }
        const ok=window.confirm(`ยืนยันดูดโปสเตอร์เข้า Google Drive จำนวน ${targets.length} งาน? (เขียนลง 01_Events เฉพาะคอลัมน์ poster_image_url)`);
        if(!ok) return;
        setBusy(batchMirrorBtn,true);
        let done=0,failed=0;
        try{
          for(let i=0;i<targets.length;i++){
            const evRow=targets[i];
            if(statusEl) statusEl.textContent=`กำลังย้าย ${i+1}/${targets.length}: ${evRow.event_name||evRow.event_id}...`;
            try{
              await api("mirrorExternalPoster",{
                event_id:evRow.event_id,
                event_name:evRow.event_name||"",
                event_date:fmtDate(evRow.event_date),
                poster_url:String(evRow.poster_url||evRow.poster_image_url||"").trim()
              });
              done++;
            }catch(_){ failed++; }
          }
          await refresh({fresh:true});
          const msg=`ย้ายโปสเตอร์เข้า Drive สำเร็จ ${done}/${targets.length} งาน`+(failed?` (ข้าม/ไม่สำเร็จ ${failed} งาน)`:``);
          if(statusEl) statusEl.textContent=msg;
          showNotice(msg, failed && !done ? "bad" : "ok");
        }finally{ setBusy(batchMirrorBtn,false); renderBatchPosterMirrorSummary(); }
      });
    }
    const packageForm=$("#packageForm");
    if(packageForm) packageForm.addEventListener("submit",async ev=>{ ev.preventDefault(); const btn=ev.submitter; setBusy(btn,true); try{ await api("createPackage",formData(ev.target)); ev.target.reset(); markFormClean(ev.target); await refresh(); showNotice("เพิ่มแพ็กเกจสำเร็จ"); }catch(e){showNotice(e.message,"bad");}finally{setBusy(btn,false);} });
    const packageUpdateForm=$("#packageUpdateForm");
    if(packageUpdateForm) packageUpdateForm.addEventListener("submit",async ev=>{ ev.preventDefault(); const btn=ev.submitter; setBusy(btn,true); try{ await api("updatePackage",formData(ev.target)); markFormClean(ev.target); await refresh(); showNotice("แก้แพ็กเกจสำเร็จ"); }catch(e){showNotice(e.message,"bad");}finally{setBusy(btn,false);} });
    const assetForm=$("#assetForm");
    if(assetForm) assetForm.addEventListener("submit",async ev=>{ ev.preventDefault(); const btn=ev.submitter; setBusy(btn,true); try{ await api("addAssets",formData(ev.target)); ev.target.reset(); markFormClean(ev.target); await refresh(); showNotice("เพิ่ม asset สำเร็จ"); }catch(e){showNotice(e.message,"bad");}finally{setBusy(btn,false);} });
    const bookingForm=$("#bookingForm");
    if(bookingForm) bookingForm.addEventListener("submit",async ev=>{
      ev.preventDefault();
      const btn=ev.submitter;
      setBusy(btn,true);
      try{
        if(String(ev.target.elements.amount_received && ev.target.elements.amount_received.value || "").trim()==="") autofillBookingAmountFromPackage();
        const payload=formData(ev.target);
        // Client check complements the authenticated server-side no-deposit rule.
        payload.payment_status="unpaid";
        if(String(payload.amount_received||"").trim()!=="" && toNum(payload.amount_received)!==0)
          throw new Error("ร้านไม่เก็บมัดจำ: ยอดรับแล้วต้องเป็น 0 เมื่อสร้าง Booking (รับเงินตอนส่งเครื่อง)");
        payload.amount_received="0";
        if(hasWebPackageSource()){
          if(!eventHasBookablePackage(payload.event_id)) throw new Error("งานนี้เต็มแล้วหรือไม่มีแพ็กเกจว่าง กรุณา Refresh แล้วเลือกงานใหม่");
          const okPkg=bookableWebPackagesForEvent(payload.event_id).some(p=>String(templateIdFromWebPackage(p))===String(payload.template_id));
          if(!okPkg) throw new Error("แพ็กเกจนี้เต็มแล้วหรือถูกซ่อน กรุณาเลือกแพ็กเกจที่ยังว่าง");
        }
        const res=await api("createBooking",payload);
        ev.target.reset();
        markFormClean(ev.target);
        await refresh();
        showNotice(`บันทึก Booking สำเร็จ: Phone ${res.phone_asset_id||'-'} / Lens ${res.lens_asset_id||'-'}`);
      }catch(e){showNotice(e.message,"bad");}finally{setBusy(btn,false);}
    });
    const bookingEditForm=$("#bookingEditForm");
    if(bookingEditForm){
      bookingEditForm.addEventListener("submit",async ev=>{
        ev.preventDefault();
        const btn=ev.submitter;
        setBusy(btn,true);
        try{
          const payload=formData(ev.target);
          if(!payload.row_number) throw new Error("กรุณาเลือก Booking ที่ต้องการแก้");
          const selected=findBookingByRow(payload.row_number);
          if(!selected) throw new Error("ไม่พบ Booking ล่าสุด กรุณา Refresh แล้วเลือกใหม่");
          Object.assign(payload,bookingMutationIdentity(selected,payload.row_number));
          if(payload.booking_id) delete payload.row_number;
          const res=await api("updateBooking", payload);
          markFormClean(ev.target);
          await refresh({waitForActive:true});
          activateTab("edit-booking",{scroll:false,writeHash:true});
          const closed=["cancelled","no_show","completed"].includes(String(payload.booking_status||"").toLowerCase());
          showNotice(closed
            ? `อัปเดต Booking สำเร็จ: ${payload.booking_status} · นำออกจากรายการแก้ Booking แล้ว`
            : `แก้ Booking สำเร็จ: row ${res.row_number}`);
        }catch(e){ showNotice(e.message,"bad"); }finally{ setBusy(btn,false); }
      });
    }
  }

  if(typeof window!=="undefined" && window.addEventListener){
    window.addEventListener("beforeunload",ev=>{
      if(!dirtyForms().length)return;
      ev.preventDefault(); ev.returnValue="";
    });
    document.addEventListener("visibilitychange",()=>{
      if(document.visibilityState!=="visible" || !state.pin || state.loading || !adminSnapshotIsStale())return;
      if(dirtyForms().length){showNotice("ข้อมูล Snapshot อาจเก่า แต่ยังไม่ Refresh เพราะมีฟอร์มที่ยังไม่ได้บันทึก","warn");return;}
      refresh().then(()=>showNotice("อัปเดตข้อมูลล่าสุดอัตโนมัติแล้ว")).catch(()=>{});
    });
    window.addEventListener("error",()=>{
      const id="ADM-"+Date.now().toString(36).toUpperCase();
      window.__KK_ADMIN_LAST_CLIENT_ERROR_ID__=id;
      showAdminClientRecovery(id,"client");
      showNotice(`Admin client error ${id} · กด “ลองโหลดข้อมูลใหม่” ก่อน Refresh ทั้งหน้า`,"bad");
    });
    window.addEventListener("unhandledrejection",()=>{
      const id="ADM-"+Date.now().toString(36).toUpperCase();
      window.__KK_ADMIN_LAST_CLIENT_ERROR_ID__=id;
      showAdminClientRecovery(id,"async");
      showNotice(`Admin async error ${id} · กด “ลองโหลดข้อมูลใหม่” ก่อน Refresh ทั้งหน้า`,"bad");
    });
  }
  function crmHandoverChecklist(b, lang, netAmount){
    const isEn=String(lang||"th").toLowerCase()==="en";
    const name=b.customer_name || (isEn?"Customer":"คุณลูกค้า");
    const ev=b.event_name || b.event_id || "-";
    const date=fmtDate(b.event_date) || "-";
    const pickup=fmtPickupTime(b.pickup_time) || "TBD";
    const equip=[b.phone_model_display||b.phone_asset_id, b.lens_model_display||b.lens_asset_id].filter(Boolean).join(" + ") || b.package_display || b.package_type || "-";
    const priceLine=toNum(netAmount)>0 ? (isEn ? `${money(netAmount)} THB (collected at handover, zero deposit)` : `${money(netAmount)} บาท (ชำระเต็มจำนวนตอนรับเครื่อง ไม่มีมัดจำ)`) : (isEn ? "Full rental fee collected at handover (zero deposit)" : "ชำระค่าเช่าเต็มจำนวนตอนรับเครื่อง (ไม่มีมัดจำ)");
    if(isEn){
      return `✅ Venue Handover Checklist — KK Phone Rental\n• Customer: ${name}\n• Event: ${ev} (${date})\n• Pick-up time: ${pickup}\n• Equipment: ${equip}\n• Included accessories: Phone pouch + Powerbank${b.lens_asset_id?" + Lens pouch & cloth":""}\n• Payment: ${priceLine}\n• Please prepare: Photo ID (Thai ID / Driver’s licence / Passport) + event ticket/entry proof for quick verification at handover.\nSee you at the venue!`;
    }
    return `✅ เช็กลิสต์นัดรับเครื่องหน้างาน — KK Phone Rental\n• ลูกค้า: คุณ${name}\n• งาน: ${ev} (วันที่ ${date})\n• เวลานัดรับ: ${pickup}\n• อุปกรณ์: ${equip}\n• อุปกรณ์ในเซ็ต: กระเป๋าใส่มือถือ + แบตสำรอง (Powerbank)${b.lens_asset_id?" + ถุงเลนส์และผ้าเช็ดเลนส์":""}\n• ยอดชำระหน้างาน: ${priceLine}\n• เอกสารที่ต้องเตรียม: บัตรประชาชน/ใบขับขี่/Passport คู่กับหลักฐานเข้างาน (บัตรคอนเสิร์ต/สิทธิ์เข้างาน)\nแล้วพบกันที่หน้างานนะคะ`;
  }
  function renderSocialPromoCard(d){
    const badge=$("#adminSocialPromoBadge"), statusEl=$("#adminSocialPromoStatus"), tableEl=$("#adminSocialPromoTable");
    if(!tableEl) return;
    const today=parseLocalDate((d&&d.today_key)||KKSnapshotHealth.bangkokDay());
    const pkgByEvent={};
    ((d&&d.web_packages)||[]).forEach(p=>{
      const eid=String(p.event_id||"").trim();
      const st=String(p.package_status||"").toLowerCase();
      const avail=toNum(p.available_count);
      const price=toNum(p.price);
      if(!eid || st==="hidden" || st==="full" || avail<=0) return;
      if(!pkgByEvent[eid]) pkgByEvent[eid]={minPrice:Infinity};
      if(price>0 && price<pkgByEvent[eid].minPrice) pkgByEvent[eid].minPrice=price;
    });
    const rows=((d&&d.web_ready)||[]).map(ev=>{
      const eid=String(ev.event_id||"").trim();
      const action=String(ev.action_for_web||"").toLowerCase();
      const status=String(ev.booking_status_for_web||"").toLowerCase();
      const phones=toNum(ev.available_phone_count), lenses=toNum(ev.available_lens_count);
      if(!eid || action==="hide" || status==="full" || (phones<=0 && lenses<=0)) return null;
      const rawDate=ev.event_date || ev.event_date_text || "";
      const evDate=parseLocalDate(rawDate);
      if(!evDate || !today) return null;
      const daysAway=Math.round((evDate.getTime()-today.getTime())/86400000);
      if(daysAway<0 || daysAway>14) return null;
      const minPrice=pkgByEvent[eid] && Number.isFinite(pkgByEvent[eid].minPrice) ? pkgByEvent[eid].minPrice : 0;
      const dateLabel=fmtDate(rawDate) || rawDate;
      return { event_id:eid, event_name:ev.event_name||eid, event_date:dateLabel, venue:ev.venue||"", days_away:daysAway, phones, lenses, min_price:minPrice };
    }).filter(Boolean).sort((a,b)=>a.days_away-b.days_away || b.phones-a.phones);
    if(badge){ badge.className="pill "+(rows.length?"warn":"ok"); badge.textContent=rows.length+" งาน"; }
    if(statusEl){ statusEl.textContent=rows.length ? `พบ ${rows.length} งานใน 14 วันข้างหน้าที่ยังมีคิวว่าง · กด Copy โพสต์ TH/EN เพื่อแชร์ลง X ได้ทันที` : "ไม่มีงานใน 14 วันข้างหน้าที่ยังมีคิวว่าง (เต็มครบทุกงานแล้ว)"; }
    table(tableEl, [
      {label:"วันงาน",render:r=>`<strong>${esc(r.event_date)}</strong><br><small>${r.days_away===0?"วันนี้":(r.days_away===1?"พรุ่งนี้":"อีก "+r.days_away+" วัน")}</small>`},
      {label:"งาน / สถานที่",render:r=>`<strong>${esc(r.event_name)}</strong><br><small>${esc(r.venue||"-")}</small>`},
      {label:"คิวว่าง",render:r=>`📱 ${esc(r.phones)} · 🔭 ${esc(r.lenses)}`},
      {label:"ราคาเริ่ม",render:r=>r.min_price>0?esc(money(r.min_price))+"฿":"-"},
      {label:"Copy โพสต์ X/Social",render:r=>`<div class="inline-actions"><button class="mini-btn" type="button" data-copy-promo="${esc(r.event_id)}" data-lang="th" data-name="${esc(r.event_name)}" data-date="${esc(r.event_date)}" data-venue="${esc(r.venue)}" data-price="${esc(r.min_price)}">Copy TH</button><button class="mini-btn" type="button" data-copy-promo="${esc(r.event_id)}" data-lang="en" data-name="${esc(r.event_name)}" data-date="${esc(r.event_date)}" data-venue="${esc(r.venue)}" data-price="${esc(r.min_price)}">Copy EN</button></div>`}
    ], rows);
  }
  function isStrictDriveLink(raw){
    const s=String(raw||"").trim();
    if(!s) return false;
    try{
      const u=new URL(s);
      if(u.protocol!=="https:" || u.username || u.password) return false;
      const h=u.hostname.toLowerCase();
      return h==="drive.google.com" || h==="docs.google.com";
    }catch(_){ return false; }
  }
  function renderDriveExpiryCard(d){
    const badge=$("#adminDriveExpiryBadge"), statusEl=$("#adminDriveExpiryStatus"), tableEl=$("#adminDriveExpiryTable");
    if(!tableEl) return;
    const today=parseLocalDate((d&&d.today_key)||KKSnapshotHealth.bangkokDay());
    const rows=((d&&d.bookings)||[]).map(b=>{
      const st=String(b.booking_status||"").toLowerCase();
      if(st==="cancelled" || st==="no_show") return null;
      if(b.drive_cleaned_at) return null;
      const link=String(b.drive_link||"").trim();
      if(!isStrictDriveLink(link)) return null;
      const basisRaw=b.drive_uploaded_at || b.event_date;
      const basisDate=parseLocalDate(basisRaw);
      if(!basisDate || !today) return null;
      const ageDays=Math.round((today.getTime()-basisDate.getTime())/86400000);
      if(ageDays<23) return null;
      return Object.assign({}, b, {
        age_days: ageDays,
        basis_date: basisRaw,
        basis_source: b.drive_uploaded_at ? "วันอัปโหลด" : "วันงาน",
        expired: ageDays>=31
      });
    }).filter(Boolean).sort((a,b)=>b.age_days-a.age_days);
    if(badge){
      badge.className="pill "+(rows.some(r=>r.expired)?"bad":(rows.length?"warn":"ok"));
      badge.textContent=rows.length+" โฟลเดอร์";
    }
    if(statusEl){
      statusEl.textContent=rows.length
        ? `พบ ${rows.length} โฟลเดอร์ที่อายุ ≥23 วัน (ครบกำหนดลบ ≥31 วันแล้ว ${rows.filter(r=>r.expired).length} โฟลเดอร์)`
        : "✅ ไม่มีโฟลเดอร์ Google Drive ใกล้ครบ 31 วันใน Master Booking";
    }
    table(tableEl, [
      {label:"วันนับอายุ",render:r=>`${esc(fmtDate(r.basis_date))}<br><small>${esc(r.basis_source)}</small>`},
      {label:"อายุไฟล์",render:r=>`<span class="pill ${r.expired?'bad':'warn'}">${esc(r.age_days)} วัน${r.expired?' · ครบ 31 วัน':' · ใกล้ครบ 30 วัน'}</span>`},
      {label:"งาน",render:r=>esc(r.event_name||r.event_id||"-")},
      {label:"ลูกค้า",key:"customer_name"},
      {label:"Action",render:r=>`<div class="inline-actions"><a class="mini-btn" href="${esc(r.drive_link)}" target="_blank" rel="noopener noreferrer">เปิด Drive</a><button class="mini-btn" type="button" data-edit-booking-row="${esc(r.row_number)}">แก้</button></div>`}
    ], rows);
  }
  async function runDriveRetentionCleanup(dryRun){
    const scanBtn=$("#adminDriveScanDryRunBtn");
    const runBtn=$("#adminDriveCleanupRunBtn");
    const statusEl=$("#adminDriveExpiryStatus");
    if(!dryRun){
      const ok=window.confirm("ยืนยันย้ายโฟลเดอร์ลูกค้าที่ครบ 31 วันนับจากวันอัปโหลดลงถังขยะ Google Drive (Trash)?\n(โฟลเดอร์จะอยู่ในถังขยะ Drive อีก 30 วันก่อน Google ลบถาวร)");
      if(!ok) return;
    }
    if(scanBtn) scanBtn.disabled=true;
    if(runBtn) runBtn.disabled=true;
    try{
      const res=await api("cleanupExpiredDriveFolders", { dry_run: Boolean(dryRun), retention_days: 31 });
      const eligible=Number(res && res.eligible_count || 0);
      const trashed=Number(res && res.trashed_count || 0);
      const skipped=Number(res && res.skipped_outside_root_count || 0);
      const msg=dryRun
        ? `Dry Run สแกนแล้ว: พบ ${eligible} โฟลเดอร์ครบ 31 วันพร้อมย้ายลงถังขยะ${skipped ? ` (ข้าม ${skipped} ลิงก์ที่อยู่นอกโฟลเดอร์หลักลูกค้า)` : ""}`
        : `ย้ายโฟลเดอร์ครบ 31 วันลงถังขยะ Drive แล้ว ${trashed}/${eligible} โฟลเดอร์${skipped ? ` (ข้าม ${skipped} ลิงก์นอกโฟลเดอร์หลัก)` : ""}`;
      if(statusEl) statusEl.textContent=msg;
      showNotice(msg, eligible>0 && dryRun ? "warn" : "ok");
      if(!dryRun) await refresh();
    }catch(err){
      const msg=String(err && err.message || err);
      if(/KK_CUSTOMER_DRIVE_ROOT_FOLDER_ID/i.test(msg)){
        showNotice("ยังไม่ได้ตั้งค่าโฟลเดอร์หลักลูกค้าใน Google Sheet (เมนู KK Admin > CRM: Set Customer Drive Root Folder ID)", "warn");
      }else{
        showNotice(`สแกน/ลบไฟล์ Drive ไม่สำเร็จ: ${msg}`, "bad");
      }
    }finally{
      if(scanBtn) scanBtn.disabled=false;
      if(runBtn) runBtn.disabled=false;
    }
  }
  const driveScanDryBtn=$("#adminDriveScanDryRunBtn");
  if(driveScanDryBtn && typeof driveScanDryBtn.addEventListener==="function") driveScanDryBtn.addEventListener("click", ()=>runDriveRetentionCleanup(true));
  const driveCleanupRunBtn=$("#adminDriveCleanupRunBtn");
  if(driveCleanupRunBtn && typeof driveCleanupRunBtn.addEventListener==="function") driveCleanupRunBtn.addEventListener("click", ()=>runDriveRetentionCleanup(false));
  function renderAccessories(){
    const statusEl=$("#accessoriesStatus"), countEl=$("#accessoriesCount"), tableEl=$("#accessoriesTable");
    if(!tableEl) return;
    if(state.accessoriesLoading){
      if(statusEl) statusEl.textContent="กำลังโหลดสต็อกอุปกรณ์เสริมจาก 06_Accessory_Stock...";
      return;
    }
    if(state.accessoriesError){
      if(statusEl) statusEl.textContent="โหลดสต็อกอุปกรณ์เสริมไม่สำเร็จ: "+state.accessoriesError;
      return;
    }
    const rows=Array.isArray(state.accessories) ? state.accessories : [];
    if(countEl) countEl.textContent=rows.length+" รายการ";
    if(statusEl){
      statusEl.textContent=state.accessoriesLoaded
        ? (rows.length ? "แก้ไขจำนวนทั้งหมด/ชำรุด แล้วกดบันทึกในแต่ละแถวได้เลย (พร้อมใช้งานคำนวณอัตโนมัติใน Sheet)" : "ยังไม่มีรายการอุปกรณ์เสริมใน 06_Accessory_Stock")
        : "เปิดแท็บมือถือ/เลนส์หรือกด Refresh สต็อก เพื่อโหลดรายการอุปกรณ์เสริม";
    }
    table(tableEl, [
      {label:"อุปกรณ์เสริม",render:r=>`<strong>${esc(r.accessory_type)}</strong>`},
      {label:"ทั้งหมด",render:r=>`<input class="mini-input" type="number" min="0" step="1" data-acc-total value="${esc(r.total_qty)}" style="width:74px" />`},
      {label:"ชำรุด",render:r=>`<input class="mini-input" type="number" min="0" step="1" data-acc-damaged value="${esc(r.damaged_qty)}" style="width:74px" />`},
      {label:"พร้อมใช้",render:r=>`<span class="pill ${toNum(r.available_qty)>0?'ok':'bad'}">${esc(r.available_qty)}</span>`},
      {label:"หมายเหตุ",render:r=>`<input class="mini-input" type="text" data-acc-notes value="${esc(r.notes||'')}" style="min-width:140px" />`},
      {label:"Action",render:r=>`<button class="mini-btn" type="button" data-save-accessory="${esc(r.accessory_type)}">บันทึก</button>`}
    ], rows);
  }
  async function loadAccessories(){
    if(!state.pin || state.accessoriesLoading) return;
    state.accessoriesLoading=true;
    state.accessoriesError="";
    renderAccessories();
    try{
      const res=await api("listAccessories", {});
      state.accessories=Array.isArray(res.accessories) ? res.accessories : [];
      state.accessoriesLoaded=true;
    }catch(err){
      state.accessoriesError=err && err.message ? err.message : String(err);
    }finally{
      state.accessoriesLoading=false;
      renderAccessories();
    }
  }
  if(typeof window!=="undefined"){
    window.__kkAdminPrefillBookingFromInbox=function(info){
      const data=info||{};
      activateTab("booking",{scroll:true,writeHash:true});
      const form=$("#bookingForm");
      if(!form) return;
      if(form.elements.customer_name && data.customer_name) form.elements.customer_name.value=String(data.customer_name).trim();
      if(form.elements.customer_contact && data.customer_contact) form.elements.customer_contact.value=String(data.customer_contact).trim();
      if(form.elements.contact_channel && data.contact_channel){
        const ch=String(data.contact_channel).trim();
        if([...form.elements.contact_channel.options].some(o=>o.value===ch)) form.elements.contact_channel.value=ch;
      }
      const adv=form.querySelector(".booking-advanced-details");
      if(adv) adv.open=true;
      updateBookingCustomerTierHint();
      if(form.elements.event_id) form.elements.event_id.focus();
      showNotice(`ดึงข้อมูลลูกค้า "${data.customer_name||'-'}" จาก Inbox แล้ว · เลือกงานและแพ็กเกจเพื่อบันทึก Booking`);
    };
  }
  applyDensityMode();
  updateUiLastRefresh();
  bind();
  const requestedTab=String(location.hash||"").replace(/^#/,"");
  if(requestedTab) activateTab(requestedTab,{scroll:false,writeHash:false});
  // /admin/app is already authenticated by the signed HttpOnly cookie. The
  // session bridge reveals the shell immediately; this fallback keeps bootstrap
  // working even when browser sessionStorage is unavailable.
  if(!state.pin && signedSession) state.pin="__SESSION__";
  if(signedSession){
    $("#loginPanel") && $("#loginPanel").classList.add("hidden");
    $("#appPanel") && $("#appPanel").classList.remove("hidden");
  }
  if(state.pin && $("#pinInput") && $("#loginBtn")){
    $("#pinInput").value=state.pin;
    // /admin/app is already protected by the signed server session. Reveal the
    // workspace shell immediately so a slow/degraded snapshot cannot strand the
    // operator on a blank authenticated page. Auth failures still hide it in refresh().
    if(state.pin==="__SESSION__"){
      $("#loginPanel").classList.add("hidden");
      $("#appPanel").classList.remove("hidden");
    }
    $("#loginBtn").click();
  }
  window.KK_ADMIN_BOOTSTRAPPED=true;
})();

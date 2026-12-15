(function(){
  'use strict';
  const $=s=>document.querySelector(s);
  let pin='';
  try{pin=sessionStorage.getItem('kk_admin_pin')||'';}catch(_){}
  const esc=v=>String(v??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
  const money=v=>Number(v||0).toLocaleString('th-TH');
  const pct=v=>`${(Number(v||0)*100).toFixed(1)}%`;
  const PACKAGE_LABELS={
    phone_lens_bundle:'มือถือ + เลนส์',
    phone_only:'มือถืออย่างเดียว',
    lens_only:'เลนส์อย่างเดียว'
  };
  const packageLabel=code=>{
    const key=String(code||'').trim().toLowerCase();
    return PACKAGE_LABELS[key]||(String(code||'').trim()||'—');
  };
  function notice(m){const n=$('#notice');n.textContent=m;n.classList.remove('hidden');}
  function clearNotice(){$('#notice').classList.add('hidden');}
  async function api(){
    const headers={'Content-Type':'application/json'};
    if(pin) headers['X-Admin-Pin']=pin;
    const r=await fetch('/api/kk-rental-dashboard',{
      method:'POST',
      credentials:'same-origin',
      headers,
      body:'{}'
    });
    const d=await r.json().catch(()=>({ok:false,error:'Invalid server response'}));
    if(!r.ok||!d.ok){
      const err=new Error(d.error||'โหลดข้อมูลไม่สำเร็จ');
      err.status=r.status;
      throw err;
    }
    return d.data||{};
  }
  function bars(sel,rows,label,value){
    const n=$(sel),max=Math.max(1,...(rows||[]).map(x=>Number(x[value]||0)));
    n.innerHTML=(rows||[]).map(x=>`<div class="barrow"><div class="barlabel" title="${esc(x[label])}">${esc(x[label])}</div><div class="track"><div class="fill" style="width:${Math.max(1,Number(x[value]||0)/max*100)}%"></div></div><div class="barvalue">${esc(x[value])}</div></div>`).join('')||'<div>ไม่มีข้อมูล</div>';
  }
  function table(sel,cols,rows){
    const n=$(sel);
    n.innerHTML='<thead><tr>'+cols.map(c=>`<th>${esc(c.label)}</th>`).join('')+'</tr></thead><tbody>'+((rows||[]).map(r=>'<tr>'+cols.map(c=>`<td>${c.render?c.render(r):esc(r[c.key]??'')}</td>`).join('')+'</tr>').join('')||'<tr><td colspan="4">ไม่มีข้อมูล</td></tr>')+'</tbody>';
  }
  function render(d){
    const m=d.metrics||{};
    $('#generatedAt').textContent=d.generated_at?`อัปเดต ${new Date(d.generated_at).toLocaleString('th-TH')}`:'อัปเดตแล้ว';
    $('#kpiGrid').innerHTML=[
      [m.unique_customers,'ลูกค้าไม่ซ้ำ'],
      [m.non_cancelled_bookings,'คิวไม่ยกเลิก'],
      [m.completed_bookings,'Completed'],
      [m.active_bookings,'Active'],
      [m.repeat_customers,'ลูกค้าเช่าซ้ำ'],
      [Number(m.avg_bookings_per_customer||0).toFixed(2),'เฉลี่ยครั้ง/ลูกค้า'],
      [`฿${money(m.actual_revenue)}`,'รายรับจริง · งานปิดแล้ว'],
      [`฿${money(m.future_revenue)}`,'รายรับในอนาคต · Booking'],
      [`฿${money(m.forecast_revenue)}`,'คาดการณ์รายรับรวม'],
      [pct(m.cancellation_rate),'Cancellation Rate'],
      [pct(m.repeat_customer_rate),'Repeat Rate']
    ].map(x=>`<div class="kpi"><strong>${esc(x[0])}</strong><span>${esc(x[1])}</span></div>`).join('');
    const topPkg=d.top_package||(d.package_mix||[])[0]||null;
    $('#peakMonth').textContent=d.peak_month?`${d.peak_month.month} · ${d.peak_month.customers} คน`:'—';
    $('#topEvent').textContent=d.top_event?`${d.top_event.event_name} · ${d.top_event.customers} คน`:'—';
    $('#topPackage').textContent=topPkg?`${packageLabel(topPkg.package_type)} · ${topPkg.bookings} คิว`:'—';
    $('#dataRange').textContent=d.range&&d.range.start?`${d.range.start} → ${d.range.end}`:'—';
    const pkgRows=(d.package_mix||[]).map(x=>({...x,package_label:packageLabel(x.package_type)}));
    bars('#monthlyChart',d.monthly||[],'month','customers');
    bars('#eventChart',(d.top_events||[]).slice(0,10),'event_name','customers');
    bars('#packageMix',pkgRows,'package_label','bookings');
    bars('#statusMix',d.status_mix||[],'status','bookings');
    table('#eventTable',[
      {label:'งาน',key:'event_name'},
      {label:'ลูกค้า',key:'customers'},
      {label:'คิว',key:'bookings'},
      {label:'คาดการณ์รวม',render:r=>`฿${money(r.forecast_revenue??r.amount_received)}`}
    ],(d.top_events||[]).slice(0,10));
    table('#monthTable',[
      {label:'เดือน',key:'month'},
      {label:'ลูกค้า',key:'customers'},
      {label:'คิว',key:'bookings'},
      {label:'Completed',key:'completed'}
    ],d.monthly||[]);
    $('#qualityNotes').innerHTML='<ul>'+(d.definitions||[]).map(x=>`<li>${esc(x)}</li>`).join('')+'</ul>';
    $('#dashboard').classList.remove('hidden');
    $('#loginPanel').classList.add('hidden');
    clearNotice();
  }
  async function load(manual){
    $('#refreshBtn').disabled=true;
    try{
      render(await api());
    }catch(e){
      const isAuthErr=e&&(e.status===401||/Invalid admin PIN/i.test(e.message||''));
      if(isAuthErr){
        try{sessionStorage.removeItem('kk_admin_pin');}catch(_){}
        pin='';
        $('#loginPanel').classList.remove('hidden');
        $('#dashboard').classList.add('hidden');
        if(manual) notice(e.message||'Invalid admin PIN');
        else clearNotice();
      }else{
        notice(e&&e.message?e.message:'โหลดข้อมูลไม่สำเร็จ');
      }
    }finally{
      $('#refreshBtn').disabled=false;
    }
  }
  $('#refreshBtn').addEventListener('click',()=>load(true));
  $('#loginBtn').addEventListener('click',()=>{
    pin=$('#pinInput').value.trim();
    if(!pin)return;
    try{sessionStorage.setItem('kk_admin_pin',pin);}catch(_){}
    load(true);
  });
  $('#pinInput').addEventListener('keydown',e=>{if(e.key==='Enter')$('#loginBtn').click();});
  load(false);
})();

const plans={
 breakfast:{name:'Breakfast Only Pass',single:65,fifteen:850,monthly:1699},
 lunch:{name:'Lunch Only Pass',single:85,fifteen:1150,monthly:2249},
 dinner:{name:'Dinner Only Pass',single:85,fifteen:1150,monthly:2249},
 breakfastLunch:{name:'Breakfast + Lunch Pass',single:130,fifteen:1750,monthly:3449},
 lunchDinner:{name:'Lunch + Dinner Pass',single:150,fifteen:2150,monthly:4199},
 all:{name:'All-In-One Combo Pass',single:210,fifteen:2725,monthly:5449}
};
let selected={key:'',duration:'',price:0};
const rupees=n=>'₹'+Number(n||0).toLocaleString('en-IN');
window.__tmNativePaymentSuccess=function(paymentId,orderId){try{window.__tmNativePaymentHandler&&window.__tmNativePaymentHandler({razorpay_payment_id:paymentId,razorpay_order_id:orderId,razorpay_signature:''});}catch(e){console.error(e);}};
window.__tmNativePaymentFailed=function(message){window.__tmNativePayment=false;setStatus(message||'Payment failed or was cancelled.','status error');};

const $=id=>document.getElementById(id);

function setStatus(t,cls='status'){
  const s=$('status'); if(!s)return; s.className=cls; s.textContent=t;
}
function selectPass(key,duration){
 const p=plans[key]; selected={key,duration,price:p[duration]};
 $('planKey').value=key; $('duration').value=duration;
 $('selectedPass').textContent=`${p.name} · ${duration==='single'?'Single':duration==='fifteen'?'15 Days':'Monthly (28 Days)'}`;
 const dateRange=duration==='single';
 $('durationDaysField').hidden=!dateRange; $('servingDaysHint').hidden=!dateRange; $('durationDays').required=dateRange;
 updateQuantityPricing();
 $('order').scrollIntoView({behavior:'smooth'});
}
function getQuantity(){
 const el=$('quantity'); const n=Math.floor(Number(el?.value||1));
 return Math.min(50,Math.max(1,n||1));
}
function countServingDays(startValue,endValue){
 if(!startValue||!endValue||endValue<startValue)return 0;
 const a=new Date(startValue+'T00:00:00Z'), b=new Date(endValue+'T00:00:00Z'); let count=0;
 for(let d=new Date(a);d<=b;d.setUTCDate(d.getUTCDate()+1)){
  if(d.getUTCDay()!==0){count++;continue;}
  const day=d.getUTCDate(), last=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate();
  if(!(day>=8&&day<=14)&&!(day+7>last))count++;
 }
 return count;
}
function isDateRangeMeal(){return selected.duration==='single';}
function getDurationDays(){const n=Math.floor(Number($('durationDays')?.value||1));return Math.min(366,Math.max(1,n||1));}
function addCalendarDays(startValue,days){
 if(!startValue)return '';
 const d=new Date(startValue+'T00:00:00Z'); if(!Number.isFinite(d.getTime()))return '';
 d.setUTCDate(d.getUTCDate()+days-1);
 return d.toISOString().slice(0,10);
}
function updateQuantityPricing(){
 if(!selected.price)return;
 const qty=getQuantity(), rangeMeal=isDateRangeMeal(), endDate=rangeMeal?addCalendarDays($('startDate').value,getDurationDays()):'';
 const days=rangeMeal&&endDate?countServingDays($('startDate').value,endDate):1;
 const base=selected.price*qty*(rangeMeal?days:1), discount=selected.duration==='monthly'?150:0;
 $('selectedPrice').textContent=rupees(base); $('passAmount').textContent=rupees(base);
 $('discountAmount').textContent=discount?'-'+rupees(discount):rupees(0);
 $('grandTotal').textContent=rupees(Math.max(0,base-discount+15));
 const hint=$('quantityHint'); if(hint)hint.textContent=rangeMeal?'Kitne logon ke liye meal chahiye?':'Kitne logon ke liye pass chahiye?';
 const servingHint=$('servingDaysHint'); if(servingHint)servingHint.textContent=rangeMeal?(endDate?days+' serving days · End date: '+endDate+' (2nd aur last Sunday chhodkar)':'Start Date select karein'):'';
}
$('quantity')?.addEventListener('input',updateQuantityPricing);
$('durationDays')?.addEventListener('input',updateQuantityPricing);
const start=$('startDate');
const today=new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'});
if(start)start.min=today;
if(start)start.addEventListener('change',updateQuantityPricing);
const nameEl=$('name'),phoneEl=$('phone'),emailEl=$('email'),addressEl=$('address');

$('orderForm')?.addEventListener('submit',async e=>{
 e.preventDefault();
 if(!selected.price){setStatus('Please select a pass first.','status error');return;}
 const auth=await fetch('/api/me');
 if(!auth.ok){setStatus('Please login to continue.','status error');openAccountModal();return;}
 setStatus('Creating secure payment...');
 const durationDays=isDateRangeMeal()?getDurationDays():null;
 const customer={name:nameEl.value.trim(),phone:phoneEl.value.trim(),email:emailEl.value.trim(),address:addressEl.value.trim(),foodType:$('foodType')?.value==='Non-Veg'?'Non-Veg':'Veg',startDate:start.value,durationDays,endDate:isDateRangeMeal()?addCalendarDays(start.value,durationDays):'',note:''};
 if(isDateRangeMeal()&&(!customer.startDate||!durationDays||!customer.endDate)){setStatus('Please enter Start Date and valid number of days.','status error');return;}
 try{
  const res=await fetch('/api/create-order',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({planKey:selected.key,duration:selected.duration,quantity:getQuantity(),customer})});
  const out=await res.json(); if(!res.ok) throw new Error(out.error||'Unable to create payment order.');
  const options={key:out.keyId,amount:out.amount,currency:'INR',name:'Tiffin Mart',description:`${out.planName} - ${out.duration}`,order_id:out.orderId,prefill:{name:customer.name,email:customer.email,contact:customer.phone},notes:{address:customer.address},theme:{color:'#2e7d32'},
   handler:async response=>{
    setStatus('Verifying payment...');
    const orderDetails={...customer,planKey:selected.key,planName:out.planName,duration:out.duration,quantity:out.quantity,base:out.base,discount:out.advanceDiscount,delivery:out.delivery,total:out.amountRupees,servingDays:out.servingDays||null};
    const nativePayment=Boolean(window.__tmNativePayment);
    const verifyEndpoint=nativePayment?'/api/verify-native-payment':'/api/verify-payment';
    const verifyPayload=nativePayment?{razorpay_order_id:response.razorpay_order_id,razorpay_payment_id:response.razorpay_payment_id,orderDetails}:{...response,orderDetails};
    const vr=await fetch(verifyEndpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(verifyPayload)});
    window.__tmNativePayment=false;
    const vd=await vr.json(); if(!vr.ok) throw new Error(vd.error||'Payment verification failed.');
    setStatus(`Payment successful! Order confirmed: ${vd.confirmationId}`,'status ok');
    const invoiceBtn=document.createElement('a'); invoiceBtn.href=vd.invoiceUrl; invoiceBtn.target='_blank'; invoiceBtn.rel='noopener'; invoiceBtn.textContent='📄 View / Print Invoice'; invoiceBtn.className='invoice-link'; invoiceBtn.style.display='inline-block'; invoiceBtn.style.marginTop='10px'; invoiceBtn.style.fontWeight='700'; invoiceBtn.style.textDecoration='none';
    $('status').appendChild(document.createElement('br')); $('status').appendChild(invoiceBtn);
    await loadAccount();
    const msg=encodeURIComponent(`Tiffin Mart Order\nOrder: ${vd.confirmationId}\nName: ${customer.name}\nPass: ${out.planName}\nDuration: ${out.duration}\nQuantity: ${out.quantity}\nAmount: ₹${out.amountRupees}\nStart: ${customer.startDate}\nEnd: ${vd.endDate||''}\nAddress: ${customer.address}`);
    setTimeout(()=>window.open('https://wa.me/916206652317?text='+msg,'_blank'),400);
   }};
  if(window.TiffinMartNativePayment&&window.__tmNativePaymentAvailable){
   window.__tmNativePayment=true; window.__tmNativePaymentHandler=options.handler;
   window.TiffinMartNativePayment.startPayment(JSON.stringify(options));
   return;
  }
  if(window.TiffinMartNativePayment&&window.__tmNativePaymentAvailable){
   window.__tmNativePayment=true; window.__tmNativePaymentHandler=options.handler;
   window.TiffinMartNativePayment.startPayment(JSON.stringify(options));
   return;
  }
  if(window.TiffinMartNativePayment&&window.__tmNativePaymentAvailable){
   window.__tmNativePayment=true; window.__tmNativePaymentHandler=options.handler;
   window.TiffinMartNativePayment.startPayment(JSON.stringify(options));
   return;
  }
  if(window.TiffinMartNativePayment&&window.__tmNativePaymentAvailable){
   window.__tmNativePayment=true; window.__tmNativePaymentHandler=options.handler;
   window.TiffinMartNativePayment.startPayment(JSON.stringify(options));
   return;
  }
  if(window.TiffinMartNativePayment&&window.__tmNativePaymentAvailable){
   window.__tmNativePayment=true; window.__tmNativePaymentHandler=options.handler;
   window.TiffinMartNativePayment.startPayment(JSON.stringify(options));
   return;
  }
  if(window.TiffinMartNativePayment&&window.__tmNativePaymentAvailable){
   window.__tmNativePayment=true; window.__tmNativePaymentHandler=options.handler;
   window.TiffinMartNativePayment.startPayment(JSON.stringify(options));
   return;
  }
  if(window.TiffinMartNativePayment&&window.__tmNativePaymentAvailable){
   window.__tmNativePayment=true; window.__tmNativePaymentHandler=options.handler;
   window.TiffinMartNativePayment.startPayment(JSON.stringify(options));
   return;
  }
  if(window.TiffinMartNativePayment&&window.__tmNativePaymentAvailable){
   window.__tmNativePayment=true; window.__tmNativePaymentHandler=options.handler;
   window.TiffinMartNativePayment.startPayment(JSON.stringify(options));
   return;
  }
  if(window.TiffinMartNativePayment&&window.__tmNativePaymentAvailable){
   window.__tmNativePayment=true; window.__tmNativePaymentHandler=options.handler;
   window.TiffinMartNativePayment.startPayment(JSON.stringify(options));
   return;
  }
  if(window.TiffinMartNativePayment&&window.__tmNativePaymentAvailable){
   window.__tmNativePayment=true; window.__tmNativePaymentHandler=options.handler;
   window.TiffinMartNativePayment.startPayment(JSON.stringify(options));
   return;
  }
  if(window.TiffinMartNativePayment&&window.__tmNativePaymentAvailable){
   window.__tmNativePayment=true; window.__tmNativePaymentHandler=options.handler;
   window.TiffinMartNativePayment.startPayment(JSON.stringify(options));
   return;
  }
  if(window.TiffinMartNativePayment&&window.__tmNativePaymentAvailable){
   window.__tmNativePayment=true; window.__tmNativePaymentHandler=options.handler;
   window.TiffinMartNativePayment.startPayment(JSON.stringify(options));
   return;
  }
  if(window.TiffinMartNativePayment&&window.__tmNativePaymentAvailable){
   window.__tmNativePayment=true; window.__tmNativePaymentHandler=options.handler;
   window.TiffinMartNativePayment.startPayment(JSON.stringify(options));
   return;
  }
  if(window.TiffinMartNativePayment&&window.__tmNativePaymentAvailable){
   window.__tmNativePayment=true; window.__tmNativePaymentHandler=options.handler;
   window.TiffinMartNativePayment.startPayment(JSON.stringify(options));
   return;
  }
  if(window.TiffinMartNativePayment&&window.__tmNativePaymentAvailable){
   window.__tmNativePayment=true; window.__tmNativePaymentHandler=options.handler;
   window.TiffinMartNativePayment.startPayment(JSON.stringify(options));
   return;
  }
  const rzp=new Razorpay(options); rzp.on('payment.failed',()=>setStatus('Payment failed/cancelled. Please try again.','status error')); rzp.open();
 }catch(err){setStatus(err.message||'Something went wrong.','status error');}
});

// Authentication gate: home content is unavailable until a customer logs in.
(function(){
 const gate=$('authGate'), main=$('home');
 const regTab=$('showGateRegister'), loginTab=$('showGateLogin');
 const regForm=$('gateRegisterForm'), loginForm=$('gateLoginForm');
 const forgotPanel=$('forgotPasswordPanel');
 function unlock(){
   if(gate) gate.style.display='none';
   if(main){main.classList.remove('site-locked');main.style.display='block';}
   loadAccount(); window.scrollTo(0,0);
 }
 function tab(which){
   const r=which==='register';
   if(regForm) regForm.hidden=!r; if(loginForm) loginForm.hidden=r;
   regTab?.classList.toggle('active',r); loginTab?.classList.toggle('active',!r);
   if(forgotPanel) forgotPanel.hidden=true;
 }
 regTab?.addEventListener('click',()=>tab('register'));
 loginTab?.addEventListener('click',()=>tab('login'));
 regForm?.addEventListener('submit',async e=>{
  e.preventDefault(); const st=$('gateRegisterStatus'); st.className='status'; st.textContent='Creating account...';
  try{
   const r=await fetch('/api/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:$('gateRegisterName').value.trim(),phone:$('gateRegisterPhone').value.trim(),email:$('gateRegisterEmail').value.trim(),password:$('gateRegisterPassword').value})});
   const d=await r.json(); if(!r.ok) throw new Error(d.error||'Could not create account.');
   st.className='status ok'; st.textContent='Account created successfully. Opening your account...';
   setTimeout(unlock,350);
  }catch(err){st.className='status error';st.textContent=err.message;}
 });
 loginForm?.addEventListener('submit',async e=>{
  e.preventDefault(); const st=$('gateLoginStatus'); st.className='status'; st.textContent='Checking your account...';
  try{
   const r=await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({phone:$('gateLoginPhone').value.trim(),password:$('gateLoginPassword').value})});
   const d=await r.json(); if(!r.ok) throw new Error(d.error||'Login failed');
   st.className='status ok'; st.textContent='✓ Login successful. Welcome back!';
   $('gateLoginPassword').value=''; setTimeout(unlock,350);
  }catch(err){st.className='status error';st.textContent=err.message;}
 });
 $('openForgotPassword')?.addEventListener('click',()=>{forgotPanel.hidden=false;loginForm.hidden=true;});
 $('closeForgotPassword')?.addEventListener('click',()=>{forgotPanel.hidden=true;loginForm.hidden=false;});
 $('forgotPasswordForm')?.addEventListener('submit',async e=>{
  e.preventDefault(); const st=$('forgotStatus'); st.className='status'; st.textContent='Sending reset link...';
  try{
   const r=await fetch('/api/forgot-password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({phone:$('forgotPhone').value.trim(),email:$('forgotEmail').value.trim()})});
   const d=await r.json(); if(!r.ok) throw new Error(d.error||'Could not send reset link.');
   st.className='status ok'; st.textContent=d.message||'Reset link sent. Check your email.';
  }catch(err){st.className='status error';st.textContent=err.message;}
 });
 const params=new URLSearchParams(location.search), resetToken=params.get('reset');
 if(resetToken){
   if(gate) gate.style.display='none'; $('resetGate').hidden=false;
   $('resetPasswordForm')?.addEventListener('submit',async e=>{
    e.preventDefault(); const st=$('resetStatus'),p1=$('resetPassword').value,p2=$('resetPassword2').value;
    if(p1!==p2){st.className='status error';st.textContent='Passwords do not match.';return;}
    st.className='status';st.textContent='Resetting password...';
    try{
     const r=await fetch('/api/reset-password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:resetToken,password:p1})});
     const d=await r.json(); if(!r.ok) throw new Error(d.error||'Could not reset password.');
     st.className='status ok';st.textContent='✓ Password reset successful. Opening your account...';
     history.replaceState({},'',location.pathname); setTimeout(()=>{$('resetGate').hidden=true;unlock();},500);
    }catch(err){st.className='status error';st.textContent=err.message;}
   });
 }
 async function checkGate(){try{const r=await fetch('/api/me');if(r.ok)unlock();}catch(e){}}
 checkGate();
})();

// Account drawer/modal
const accountModal=$('accountModal');
function openAccountModal(){ if(accountModal){accountModal.hidden=false;document.body.classList.add('modal-open');loadAccount();} }
function closeAccountModal(){ if(accountModal){accountModal.hidden=true;document.body.classList.remove('modal-open');} }
$('openAccount')?.addEventListener('click',openAccountModal);
$('heroMyAccount')?.addEventListener('click',openAccountModal);
$('closeAccount')?.addEventListener('click',closeAccountModal);
$('accountBackdrop')?.addEventListener('click',closeAccountModal);

document.querySelectorAll('[data-account-link]').forEach(a=>a.addEventListener('click',e=>{e.preventDefault();const target=document.querySelector(a.getAttribute('href'));closeAccountModal();setTimeout(()=>target?.scrollIntoView({behavior:'smooth'}),100);}));
$('accountOrdersLink')?.addEventListener('click',e=>{e.preventDefault();const panel=document.querySelector('.account-orders-panel');panel?.scrollIntoView({behavior:'smooth',block:'center'});});
$('accountLogout')?.addEventListener('click',async()=>{await fetch('/api/logout',{method:'POST'});location.reload();});

async function loadAccount(){
 try{
  const r=await fetch('/api/me');
  if(!r.ok)return;
  const me=await r.json();
  $('accountGreeting').textContent=`Welcome, ${me.name}`;
  $('profileView').innerHTML=`<div><span>Full Name</span><b>${escapeHtml(me.name)}</b></div><div><span>Mobile</span><b>${escapeHtml(me.phone)}</b></div><div><span>Email</span><b>${escapeHtml(me.email||'-')}</b></div>`;
  $('editName').value=me.name||''; $('editPhone').value=me.phone||''; $('editEmail').value=me.email||'';
  if(nameEl)nameEl.value=me.name||''; if(phoneEl)phoneEl.value=me.phone||''; if(emailEl)emailEl.value=me.email||'';
  const rr=await fetch('/api/my-orders'); const data=await rr.json();
  const box=$('accountOrders');
  if(!data.orders?.length){box.innerHTML='<p class="tiny">No paid orders yet. Choose a pass to place your first order.</p>';return;}
  const fmt=x=>x?new Date(x+'T00:00:00').toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'}):'-';
  box.innerHTML=data.orders.map(o=>`<div class="account-order"><div class="row"><strong>${escapeHtml(o.planName||'-')}</strong><span class="badge-ok">PAID</span></div><div class="row"><span>Order ID</span><b>${escapeHtml(o.confirmationId)}</b></div><div class="row"><span>Start Date</span><b>${fmt(o.startDate)}</b></div><div class="row"><span>End Date</span><b>${fmt(o.endDate)}</b></div><div class="row"><span>Serving Days</span><b>${o.servingDays||1} days</b></div><div class="row"><span>Remaining</span><b>${o.remainingDays} days</b></div><div class="row"><span>Amount</span><b>${rupees(o.total)}</b></div><div class="actions"><a class="btn ghost" href="${o.invoiceUrl}" target="_blank" rel="noopener">📄 Invoice</a></div></div>`).join('');
 }catch(e){console.error(e);}
}
function escapeHtml(v){return String(v??'').replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));}

$('editProfileBtn')?.addEventListener('click',()=>{$('profileEditForm').hidden=false;$('profileView').hidden=true;});
$('cancelEditProfile')?.addEventListener('click',()=>{$('profileEditForm').hidden=true;$('profileView').hidden=false;});
$('profileEditForm')?.addEventListener('submit',async e=>{
 e.preventDefault(); const st=$('profileStatus');st.className='status';st.textContent='Saving changes...';
 try{
  const r=await fetch('/api/me',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:$('editName').value.trim(),email:$('editEmail').value.trim()})});
  const d=await r.json();if(!r.ok)throw new Error(d.error||'Could not update details.');
  st.className='status ok';st.textContent='✓ Details updated.';$('profileEditForm').hidden=true;$('profileView').hidden=false;await loadAccount();
 }catch(err){st.className='status error';st.textContent=err.message;}
});

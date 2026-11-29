const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const https = require('https');
require('dotenv').config();
const Razorpay = require('razorpay');
const PDFDocument = require('pdfkit');

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, 'data');
const ORDERS_FILE = path.join(DATA_DIR, 'orders.json');
const CUSTOMERS_FILE = path.join(DATA_DIR, 'customers.json');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(ORDERS_FILE)) fs.writeFileSync(ORDERS_FILE, '[]');
if (!fs.existsSync(CUSTOMERS_FILE)) fs.writeFileSync(CUSTOMERS_FILE, '[]');
if (!fs.existsSync(SESSIONS_FILE)) fs.writeFileSync(SESSIONS_FILE, '[]');

const plans = {
  breakfast: { name: 'Breakfast Only Pass', meal: 'Breakfast', single: 65, fifteen: 850, monthly: 1699 },
  lunch: { name: 'Lunch Only Pass', meal: 'Lunch', single: 85, fifteen: 1150, monthly: 2249 },
  dinner: { name: 'Dinner Only Pass', meal: 'Dinner', single: 85, fifteen: 1150, monthly: 2199 },
  breakfastLunch: { name: 'Breakfast + Lunch Pass', meal: 'Breakfast + Lunch', single: 130, fifteen: 1750, monthly: 3449 },
  lunchDinner: { name: 'Lunch + Dinner Pass', meal: 'Lunch + Dinner', single: 150, fifteen: 2150, monthly: 4199 },
  all: { name: 'All-In-One Combo Pass', meal: 'Breakfast + Lunch + Dinner', single: 210, fifteen: 2725, monthly: 5449 }
};

const razorpay = (process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET)
  ? new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET }) : null;

app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/admin.html', (req,res,next)=>{res.set('Cache-Control','no-store, no-cache, must-revalidate, proxy-revalidate'); res.set('Pragma','no-cache'); res.set('Expires','0'); next();});
app.use('/owner.html', (req,res,next)=>{res.set('Cache-Control','no-store, no-cache, must-revalidate, proxy-revalidate'); res.set('Pragma','no-cache'); res.set('Expires','0'); next();});

function readOrders() { return JSON.parse(fs.readFileSync(ORDERS_FILE, 'utf8')); }
function readCustomers() { return JSON.parse(fs.readFileSync(CUSTOMERS_FILE, 'utf8')); }
function saveCustomers(customers) { fs.writeFileSync(CUSTOMERS_FILE, JSON.stringify(customers, null, 2)); }
function readSessions() { return JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8')); }
function saveSessions(sessions) { fs.writeFileSync(SESSIONS_FILE, JSON.stringify(sessions, null, 2)); }
function makeResetToken() { return crypto.randomBytes(32).toString('hex'); }
function hashResetToken(token) { return crypto.createHash('sha256').update(token).digest('hex'); }
function normalizePhone(v) { return String(v || '').replace(/[\s-]/g, ''); }
function passwordOk(v) { return typeof v === 'string' && v.length >= 6 && v.length <= 128; }
function hashPassword(password, saltHex) {
  const salt = saltHex ? Buffer.from(saltHex, 'hex') : crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return { salt: salt.toString('hex'), hash: hash.toString('hex') };
}
function verifyPassword(password, saltHex, hashHex) {
  try {
    const hash = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), 64);
    const stored = Buffer.from(hashHex, 'hex');
    return stored.length === hash.length && crypto.timingSafeEqual(stored, hash);
  } catch { return false; }
}
function newSession(phone) {
  const raw = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(raw).digest('hex');
  const sessions = readSessions().filter(s => new Date(s.expiresAt) > new Date());
  sessions.push({ tokenHash, phone, expiresAt: new Date(Date.now()+30*24*60*60*1000).toISOString() });
  saveSessions(sessions);
  return raw;
}
function sessionPhone(req) {
  const raw = req.headers.cookie?.split(';').map(x=>x.trim()).find(x=>x.startsWith('tm_session='))?.split('=')[1];
  if (!raw) return null;
  const tokenHash = crypto.createHash('sha256').update(raw).digest('hex');
  const sessions = readSessions();
  const hit = sessions.find(s => s.tokenHash === tokenHash && new Date(s.expiresAt) > new Date());
  return hit ? hit.phone : null;
}
function requireLogin(req,res,next) { const phone = sessionPhone(req); if (!phone) return res.status(401).json({error:'Please login first.'}); req.customerPhone=phone; next(); }
function setSessionCookie(res, token) { res.setHeader('Set-Cookie', `tm_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30*24*60*60}${process.env.NODE_ENV==='production' ? '; Secure' : ''}`); }
function setAdminCookie(res, token) { res.setHeader('Set-Cookie', `tm_admin=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${8*60*60}${process.env.NODE_ENV==='production' ? '; Secure' : ''}`); }
function adminSessionToken(req) {
  const raw=req.headers.cookie?.split(';').map(x=>x.trim()).find(x=>x.startsWith('tm_admin='))?.split('=')[1];
  if(!raw) return null;
  const tokenHash=crypto.createHash('sha256').update(raw).digest('hex');
  const hit=readSessions().find(s=>s.type==='admin' && s.tokenHash===tokenHash && new Date(s.expiresAt)>new Date());
  return hit ? tokenHash : null;
}
const ADMIN_MOBILE = normalizePhone(process.env.ADMIN_MOBILE || '7762062621');

function getAdminPassword() {
  const envPassword = String(process.env.ADMIN_PASSWORD || '').trim();
  if (envPassword) return envPassword;
  const filePath = String(process.env.ADMIN_PASSWORD_FILE || '').trim();
  if (filePath) {
    try {
      const filePassword = fs.readFileSync(filePath, 'utf8').trim();
      if (filePassword) return filePassword;
    } catch (_) {}
  }
  return '';
}

function adminPasswordSource() {
  if (String(process.env.ADMIN_PASSWORD || '').trim()) return 'ADMIN_PASSWORD';
  const filePath = String(process.env.ADMIN_PASSWORD_FILE || '').trim();
  if (filePath) {
    try {
      if (fs.readFileSync(filePath, 'utf8').trim()) return 'ADMIN_PASSWORD_FILE';
    } catch (_) {}
  }
  return null;
}

function requireAdmin(req,res,next) { next(); }
function newAdminSession() {
  const raw=crypto.randomBytes(32).toString('hex');
  const tokenHash=crypto.createHash('sha256').update(raw).digest('hex');
  const sessions=readSessions().filter(s=>new Date(s.expiresAt)>new Date());
  sessions.push({type:'admin',tokenHash,expiresAt:new Date(Date.now()+8*60*60*1000).toISOString()});
  saveSessions(sessions);
  return raw;
}
function saveOrder(order) {
  const all = readOrders(); all.push(order);
  fs.writeFileSync(ORDERS_FILE, JSON.stringify(all, null, 2));
}
function clean(v, max=500) { return String(v ?? '').trim().slice(0, max); }
function phoneOk(v) { return /^\+?\d{10,15}$/.test(String(v).replace(/[\s-]/g,'')); }
function addCalendarDays(startDate, days) {
  const start = new Date(`${startDate}T00:00:00`);
  if (!Number.isFinite(start.getTime()) || !Number.isInteger(days) || days < 1 || days > 366) return '';
  start.setDate(start.getDate() + days - 1);
  return `${start.getFullYear()}-${String(start.getMonth()+1).padStart(2,'0')}-${String(start.getDate()).padStart(2,'0')}`;
}
function passEndDate(startDate, duration) {
  const start = new Date(`${startDate}T00:00:00`);
  if (!Number.isFinite(start.getTime())) return '';
  const daysAfterStart = duration === 'monthly' ? 28 : duration === 'fifteen' ? 14 : 0;
  start.setDate(start.getDate() + daysAfterStart);
  return `${start.getFullYear()}-${String(start.getMonth()+1).padStart(2,'0')}-${String(start.getDate()).padStart(2,'0')}`;
}

function countServingDays(startDate,endDate){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(startDate)||!/^\d{4}-\d{2}-\d{2}$/.test(endDate)||endDate<startDate)return 0;
  const a=new Date(startDate+'T00:00:00Z'),b=new Date(endDate+'T00:00:00Z');
  if(!Number.isFinite(a.getTime())||!Number.isFinite(b.getTime())||(b-a)/86400000>366)return 0;
  let count=0;for(let d=new Date(a);d<=b;d.setUTCDate(d.getUTCDate()+1)){
    if(d.getUTCDay()!==0){count++;continue;}
    const day=d.getUTCDate(),last=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate();
    if(!(day>=8&&day<=14)&&!(day+7>last))count++;
  }return count;
}

function postJson(url, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const data = Buffer.from(JSON.stringify(body));
    const req = https.request({ hostname: u.hostname, path: u.pathname + u.search, method: 'POST', port: u.port || 443,
      headers: { 'Content-Type':'application/json', 'Content-Length': data.length } }, res => {
      let out=''; res.on('data',c=>out+=c); res.on('end',()=>resolve({status:res.statusCode, body:out}));
    });
    req.on('error', reject); req.write(data); req.end();
  });
}

async function notifyGoogleSheet(order) {
  if (!process.env.GOOGLE_SHEET_WEBHOOK_URL) return;
  try { await postJson(process.env.GOOGLE_SHEET_WEBHOOK_URL, order); }
  catch (e) { console.error('Google Sheet notification failed:', e.message); }
}

function invoiceToken(confirmationId) {
  const secret = process.env.RAZORPAY_KEY_SECRET || process.env.INVOICE_SECRET || 'tiffin-mart-invoice-secret';
  return crypto.createHmac('sha256', secret).update(String(confirmationId)).digest('hex').slice(0,32);
}

function buildInvoicePdf(order) {
  return new Promise((resolve, reject) => {
    try {
      const d = order.orderDetails || {};
      const doc = new PDFDocument({ size: 'A4', margin: 42 });
      const chunks = [];
      doc.on('data', c => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
      const money = n => `Rs. ${Number(n || 0).toLocaleString('en-IN')}`;
      const servingDays = Number(d.servingDays) || (d.duration === 'single' ? countServingDays(d.startDate,d.endDate) : d.duration === 'fifteen' ? 15 : d.duration === 'monthly' ? 28 : 1);
      const duration = d.duration === 'single' ? `Single · ${Number(d.durationDays)||servingDays} Days` : d.duration === 'fifteen' ? '15 Days' : 'Monthly';
      const green = '#2e7d32', navy = '#142746', orange = '#f79300', light = '#f4f8f2', grey = '#667085';
      doc.roundedRect(42,38,511,82,14).fill(green);
      doc.fillColor('#fff').fontSize(23).font('Helvetica-Bold').text('TIFFIN MART',62,55);
      doc.fontSize(10).font('Helvetica').text('Ghar Ka Swad, Har Din.',63,86);
      doc.fillColor('#fff').fontSize(17).font('Helvetica-Bold').text('PAYMENT INVOICE',380,58,{width:150,align:'right'});
      doc.fontSize(9).font('Helvetica').text('Fresh • Pure • Hygienic',380,84,{width:150,align:'right'});
      let y=142;
      doc.fillColor(navy).fontSize(10).font('Helvetica-Bold').text('INVOICE DETAILS',42,y); y+=18;
      doc.fillColor(grey).font('Helvetica').text(`Invoice / Order ID: ${order.confirmationId}`,42,y);
      doc.text(`Payment ID: ${order.razorpay_payment_id || '-'}`,300,y); y+=16;
      doc.text(`Payment Date: ${new Date(order.paidAt).toLocaleString('en-IN')}`,42,y);
      doc.fillColor(green).font('Helvetica-Bold').text('PAID',480,y,{width:73,align:'right'});
      y+=30; doc.roundedRect(42,y,511,170,10).fill(light);
      doc.fillColor(navy).fontSize(11).font('Helvetica-Bold').text('CUSTOMER DETAILS',58,y+15);
      doc.fillColor('#182230').fontSize(10).font('Helvetica');
      doc.text(`Name: ${d.name || '-'}`,58,y+38); doc.text(`Mobile: ${d.phone || '-'}`,300,y+38);
      doc.text(`Email: ${d.email || '-'}`,58,y+58); doc.text(`Start Date: ${d.startDate || '-'}`,300,y+58);
       doc.text(`End Date: ${d.endDate || passEndDate(d.startDate,d.duration) || '-'}`,58,y+78);
      doc.text(`People / Quantity: ${Math.max(1, Number(d.quantity || 1))}`,300,y+78);
      doc.text(`Serving Days: ${servingDays || '-'}`,58,y+98);
      doc.text(`Food Preference: ${d.foodType === 'Non-Veg' ? 'Non-Veg' : 'Veg'}`,300,y+98);
      doc.text(`Address: ${d.address || '-'}`,58,y+118,{width:470});
      y+=196; doc.fillColor(navy).fontSize(11).font('Helvetica-Bold').text('ORDER SUMMARY',42,y); y+=18;
      doc.roundedRect(42,y,511,30,7).fill(navy); doc.fillColor('#fff').fontSize(9).font('Helvetica-Bold');
      doc.text('PASS',55,y+10); doc.text('DURATION',280,y+10); doc.text('AMOUNT',465,y+10,{width:75,align:'right'});
      y+=30; doc.fillColor('#182230').roundedRect(42,y,511,45,7).fill('#fff'); doc.fillColor('#182230').fontSize(9).font('Helvetica');
      doc.text(d.planName || '-',55,y+15,{width:205}); doc.text(duration,280,y+15);
      doc.font('Helvetica-Bold').text(money(d.base),465,y+15,{width:75,align:'right'});
      doc.moveTo(42,y+45).lineTo(553,y+45).strokeColor('#e8e6df').stroke(); y+=58;
      doc.fillColor(grey).fontSize(10).font('Helvetica').text('Pass Amount',340,y);
      doc.fillColor(navy).font('Helvetica-Bold').text(money(d.base),465,y,{width:75,align:'right'}); y+=19;
      if(Number(d.discount||0)>0){doc.fillColor(grey).font('Helvetica').text('Advance Discount',340,y);doc.fillColor(green).font('Helvetica-Bold').text('-'+money(d.discount),465,y,{width:75,align:'right'});y+=19;}
      doc.fillColor(grey).font('Helvetica').text('Platform Fee',340,y);
      doc.fillColor(navy).font('Helvetica-Bold').text(money(d.delivery),465,y,{width:75,align:'right'}); y+=24;
      doc.moveTo(330,y).lineTo(553,y).strokeColor(orange).lineWidth(1.5).stroke(); y+=15;
      doc.fillColor(green).fontSize(15).font('Helvetica-Bold').text('TOTAL PAID',340,y);
      doc.text(money(d.total),465,y,{width:75,align:'right'});
      y+=48; doc.roundedRect(42,y,511,75,10).fill('#fff8e8');
      doc.fillColor(navy).fontSize(9).font('Helvetica-Bold').text('Thank you for choosing Tiffin Mart!',58,y+15);
      doc.fillColor(grey).font('Helvetica').text('Fresh, Pure & Hygienic Home-Style Food Delivery Service',58,y+34);
      doc.text('WhatsApp: 7762062621  •  Giridih, Jharkhand 815316',58,y+51);
      doc.end();
    } catch(e){ reject(e); }
  });
}
async function notifyEmail(order) {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS) return;
  try {
    const nodemailer = require('nodemailer');
    const transporter = nodemailer.createTransport({ host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT||587), secure: String(process.env.SMTP_SECURE).toLowerCase()==='true', auth:{user:process.env.SMTP_USER,pass:process.env.SMTP_PASS} });
    const d = order.orderDetails || {};
    const invoicePdf = await buildInvoicePdf(order);
    const recipients = [process.env.ORDER_EMAIL_TO, d.email].filter(Boolean).filter((v,i,a)=>a.indexOf(v)===i).join(',');
    if (!recipients) return;
    await transporter.sendMail({
      from: process.env.SMTP_USER,
      to: recipients,
      subject:`Tiffin Mart Invoice ${order.confirmationId}`,
      text:`Thank you for your payment. Your Tiffin Mart invoice is attached.\n\nOrder: ${order.confirmationId}\nName: ${d.name}\nPass: ${d.planName}\nAmount Paid: Rs. ${d.total}`,
      attachments:[{filename:`Tiffin-Mart-Invoice-${order.confirmationId}.pdf`,content:invoicePdf,contentType:'application/pdf'}]
    });
  } catch (e) { console.error('Invoice email failed:', e.message); }
}

app.get('/api/config', (req,res)=>res.json({keyId:process.env.RAZORPAY_KEY_ID||'', currency:'INR', razorpayReady:!!razorpay}));
app.get('/api/plans', (req,res)=>res.json(plans));
app.post('/api/register', (req,res)=>{
  try {
    const {name,phone,email,password} = req.body || {};
    const cleanPhone = normalizePhone(phone);
    if (!clean(name,100) || !phoneOk(cleanPhone) || !passwordOk(password)) return res.status(400).json({error:'Please enter name, valid mobile and a password of at least 6 characters.'});
    const customers = readCustomers();
    const existing = customers.find(c => c.phone === cleanPhone);
    if (existing) return res.status(409).json({error:'An account already exists for this mobile number. Please login.'});
    const hp = hashPassword(password);
    customers.push({phone:cleanPhone,name:clean(name,100),email:clean(email,150),passwordHash:hp.hash,passwordSalt:hp.salt,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),loginCount:0,lastLoginAt:null});
    saveCustomers(customers);
    setSessionCookie(res,newSession(cleanPhone));
    res.json({ok:true,name:clean(name,100)});
  } catch(e){ console.error('Register failed:',e); res.status(500).json({error:'Could not create account.'}); }
});

app.post('/api/login', (req,res)=>{
  try {
    const phone = normalizePhone(req.body?.phone);
    const password = String(req.body?.password || '');
    const customer = readCustomers().find(c => c.phone === phone);
    if (!customer || !verifyPassword(password,customer.passwordSalt,customer.passwordHash)) return res.status(401).json({error:'Invalid mobile number or password.'});
    customer.loginCount = Number(customer.loginCount || 0) + 1; customer.lastLoginAt = new Date().toISOString(); saveCustomers(readCustomers().map(c => c.phone === phone ? customer : c));
    setSessionCookie(res,newSession(phone));
    res.json({ok:true,name:customer.name});
  } catch(e){ console.error('Login failed:',e); res.status(500).json({error:'Could not login.'}); }
});

app.post('/api/forgot-password', async (req,res)=>{
  try {
    const phone = normalizePhone(req.body?.phone);
    const email = clean(req.body?.email,150).toLowerCase();
    if(!phoneOk(phone) || !email) return res.status(400).json({error:'Please enter your registered mobile number and email.'});
    const customer = readCustomers().find(c => c.phone === phone && String(c.email||'').toLowerCase() === email);
    // Do not reveal whether an account exists.
    if(!customer) return res.json({ok:true,message:'If the mobile and email match an account, a reset link has been sent.'});
    if(!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS) return res.status(503).json({error:'Password reset email is not configured yet. Please complete Gmail SMTP setup in Railway.'});
    const token = makeResetToken();
    const tokenHash = hashResetToken(token);
    const sessions = readSessions().filter(s => !(s.type==='password_reset' && s.phone===phone) && new Date(s.expiresAt)>new Date());
    sessions.push({type:'password_reset',tokenHash,phone,expiresAt:new Date(Date.now()+30*60*1000).toISOString()});
    saveSessions(sessions);
    const base = process.env.SITE_URL || `${req.protocol}://${req.get('host')}`;
    const resetUrl = `${base}/?reset=${token}`;
    const nodemailer = require('nodemailer');
    const transporter = nodemailer.createTransport({host:process.env.SMTP_HOST,port:Number(process.env.SMTP_PORT||587),secure:String(process.env.SMTP_SECURE).toLowerCase()==='true',auth:{user:process.env.SMTP_USER,pass:process.env.SMTP_PASS}});
    await transporter.sendMail({from:process.env.SMTP_USER,to:customer.email,subject:'Tiffin Mart – Reset Your Password',text:`Hello ${customer.name},\n\nUse this link to reset your Tiffin Mart password (valid for 30 minutes):\n${resetUrl}\n\nIf you did not request this, ignore this email.`,html:`<p>Hello ${clean(customer.name,100)},</p><p>Click below to reset your Tiffin Mart password. This link is valid for 30 minutes.</p><p><a href="${resetUrl}">Reset Password</a></p><p>If you did not request this, ignore this email.</p>`});
    res.json({ok:true,message:'Password reset link has been sent to your registered email.'});
  } catch(e){ console.error('Forgot password failed:',e); res.status(500).json({error:'Could not send password reset email.'}); }
});

app.post('/api/reset-password', (req,res)=>{
  try {
    const token = String(req.body?.token||'');
    const password = String(req.body?.password||'');
    if(!token || !passwordOk(password)) return res.status(400).json({error:'Please enter a valid new password of at least 6 characters.'});
    const tokenHash = hashResetToken(token);
    const sessions = readSessions();
    const hit = sessions.find(s=>s.type==='password_reset' && s.tokenHash===tokenHash && new Date(s.expiresAt)>new Date());
    if(!hit) return res.status(400).json({error:'This reset link is invalid or expired. Please request a new one.'});
    const customers = readCustomers();
    const customer = customers.find(c=>c.phone===hit.phone);
    if(!customer) return res.status(400).json({error:'Account not found.'});
    const hp = hashPassword(password);
    customer.passwordHash=hp.hash; customer.passwordSalt=hp.salt; customer.updatedAt=new Date().toISOString();
    saveCustomers(customers);
    saveSessions(sessions.filter(s=>s!==hit));
    setSessionCookie(res,newSession(customer.phone));
    res.json({ok:true,name:customer.name});
  } catch(e){ console.error('Reset password failed:',e); res.status(500).json({error:'Could not reset password.'}); }
});

app.post('/api/logout',(req,res)=>{
  const raw=req.headers.cookie?.split(';').map(x=>x.trim()).find(x=>x.startsWith('tm_session='))?.split('=')[1];
  if(raw){ const h=crypto.createHash('sha256').update(raw).digest('hex'); saveSessions(readSessions().filter(s=>s.tokenHash!==h)); }
  res.setHeader('Set-Cookie','tm_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
  res.json({ok:true});
});

app.get('/api/me',requireLogin,(req,res)=>{
  const c=readCustomers().find(x=>x.phone===req.customerPhone);
  if(!c) return res.status(401).json({error:'Account not found.'});
  res.json({name:c.name,phone:c.phone,email:c.email});
});
app.put('/api/me',requireLogin,(req,res)=>{
  try {
    const name=clean(req.body?.name,100);
    const email=clean(req.body?.email,150).toLowerCase();
    if(!name || !email || !/^\S+@\S+\.\S+$/.test(email)) return res.status(400).json({error:'Please enter a valid name and email.'});
    const customers=readCustomers();
    const c=customers.find(x=>x.phone===req.customerPhone);
    if(!c) return res.status(404).json({error:'Account not found.'});
    c.name=name; c.email=email; c.updatedAt=new Date().toISOString();
    saveCustomers(customers);
    res.json({ok:true,name:c.name,phone:c.phone,email:c.email});
  } catch(e){ console.error('Profile update failed:',e); res.status(500).json({error:'Could not update your details.'}); }
});

app.get('/api/my-orders',requireLogin,(req,res)=>{
  const orders=readOrders().filter(o=>normalizePhone(o.orderDetails?.phone)===req.customerPhone).sort((a,b)=>new Date(b.paidAt)-new Date(a.paidAt));
  const out=orders.map(order=>{
    const d=order.orderDetails||{}; const endDate=d.endDate||passEndDate(d.startDate,d.duration);
    const end=new Date(`${endDate}T00:00:00`);
    const today=new Date(); today.setHours(0,0,0,0);
    return {confirmationId:order.confirmationId,status:order.status,paymentStatus:order.paymentStatus,paidAt:order.paidAt,planName:d.planName,duration:d.duration,startDate:d.startDate,endDate,servingDays:Number(d.servingDays)|| (d.duration==='single'?countServingDays(d.startDate,endDate):d.duration==='fifteen'?15:d.duration==='monthly'?28:1),remainingDays:Math.max(0,Math.ceil((end-today)/86400000)),total:d.total,address:d.address,invoiceUrl:`${process.env.SITE_URL||''}/invoice/${order.confirmationId}/${invoiceToken(order.confirmationId)}`};
  });
  res.json({orders:out});
});

app.get('/api/order', (req,res)=>{
  try {
    const confirmationId=clean(req.query.orderId,40);
    const phone=String(req.query.phone||'').replace(/[\s-]/g,'');
    if(!confirmationId || !phoneOk(phone)) return res.status(400).json({error:'Please enter a valid Order ID and mobile number.'});
    const order=readOrders().find(o=>o.confirmationId===confirmationId && String(o.orderDetails?.phone||'').replace(/[\s-]/g,'')===phone);
    if(!order) return res.status(404).json({error:'Order not found. Please check your Order ID and mobile number.'});
    const d=order.orderDetails||{};
    const endDate=d.endDate||passEndDate(d.startDate,d.duration);
    const end=new Date(`${endDate}T00:00:00`);
    const today=new Date(); today.setHours(0,0,0,0);
    const remaining=Math.max(0, Math.ceil((end-today)/86400000));
    res.json({confirmationId:order.confirmationId,status:order.status,paymentStatus:order.paymentStatus,paidAt:order.paidAt,orderDetails:d,startDate:d.startDate,endDate,totalDays:d.duration==='monthly'?28:d.duration==='fifteen'?15:1,remainingDays:remaining});
  } catch(e){ console.error(e); res.status(500).json({error:'Could not find the order.'}); }
});

app.get('/invoice/:confirmationId/:token', async (req,res)=>{
  try {
    const id=clean(req.params.confirmationId,40);
    const token=clean(req.params.token,64);
    if(!id || token!==invoiceToken(id)) return res.status(404).send('Invoice not found');
    const order=readOrders().find(o=>o.confirmationId===id);
    if(!order) return res.status(404).send('Invoice not found');
    const pdf=await buildInvoicePdf(order);
    res.setHeader('Content-Type','application/pdf');
    res.setHeader('Content-Disposition',`inline; filename="Tiffin-Mart-Invoice-${id}.pdf"`);
    res.send(pdf);
  } catch(e){ console.error('Invoice generation failed:',e); res.status(500).send('Could not generate invoice.'); }
});

app.post('/api/create-order', requireLogin, async (req,res)=>{
  try {
    if (!razorpay) return res.status(503).json({error:'Payment gateway is not configured on the server yet.'});
    const {planKey,duration,quantity=1,customer={}} = req.body || {};
    const plan=plans[planKey];
    if(!plan || !['single','fifteen','monthly'].includes(duration)) return res.status(400).json({error:'Invalid pass selected.'});
    const account=readCustomers().find(c=>c.phone===req.customerPhone);
    if(!account) return res.status(401).json({error:'Please create an account or login first.'});
    const name=account.name, phone=account.phone, email=account.email, address=clean(customer.address,600), startDate=clean(customer.startDate,20), note=clean(customer.note,500);
    const dateRangeMeal=duration==='single';
    const durationDays=dateRangeMeal?Math.floor(Number(customer.durationDays)||0):0;
    const endDate=dateRangeMeal?addCalendarDays(startDate,durationDays):'';
    if(!name || !phone || !address || !startDate) return res.status(400).json({error:'Please fill all required order details.'});
    if(dateRangeMeal&&(!endDate||!Number.isInteger(durationDays)||durationDays<1||durationDays>366))return res.status(400).json({error:'Please enter a valid number of days (1–366).'});
    const servingDays=dateRangeMeal?countServingDays(startDate,endDate):0;
    if(dateRangeMeal&&!servingDays)return res.status(400).json({error:'Please choose a valid start date and number of days.'});
    if(!phoneOk(phone)) return res.status(400).json({error:'Please enter a valid mobile number.'});
    const quantityNumber=Math.min(50,Math.max(1,Math.floor(Number(quantity)||1)));
    const base=plan[duration]*quantityNumber*(dateRangeMeal?servingDays:1), advanceDiscount=(duration==='monthly')?150:0, delivery=15, total=Math.max(0,base-advanceDiscount+delivery);
    const receipt=`TM-${Date.now()}`;
    const order=await razorpay.orders.create({amount:total*100,currency:'INR',receipt,notes:{plan:plan.name,duration,customer_name:name,phone,startDate,endDate:dateRangeMeal?endDate:'',durationDays:String(durationDays||''),servingDays:String(servingDays)}});
    res.json({orderId:order.id,amount:total*100,amountRupees:total,keyId:process.env.RAZORPAY_KEY_ID,planName:plan.name,duration,quantity:quantityNumber,base,advanceDiscount,delivery,servingDays:dateRangeMeal?servingDays:null,customer:{name,phone,email,address,startDate,endDate:dateRangeMeal?endDate:'',durationDays:durationDays||null,note}});
  } catch(e){ console.error(e); res.status(500).json({error:'Could not create payment order.'}); }
});

app.post('/api/verify-payment', requireLogin, async (req,res)=>{
  try {
    if(!process.env.RAZORPAY_KEY_SECRET) return res.status(503).json({error:'Payment gateway secret is not configured.'});
    const {razorpay_order_id,razorpay_payment_id,razorpay_signature,orderDetails={}}=req.body||{};
    if(!razorpay_order_id||!razorpay_payment_id||!razorpay_signature) return res.status(400).json({error:'Missing payment details.'});
    const expected=crypto.createHmac('sha256',process.env.RAZORPAY_KEY_SECRET).update(`${razorpay_order_id}|${razorpay_payment_id}`).digest('hex');
    const a=Buffer.from(expected,'hex'), b=Buffer.from(razorpay_signature,'hex');
    if(a.length!==b.length || !crypto.timingSafeEqual(a,b)) return res.status(400).json({error:'Payment verification failed.'});

    let paymentStatus='unknown';
    if(razorpay){ try { const p=await razorpay.payments.fetch(razorpay_payment_id); paymentStatus=p.status; } catch(e){ console.error('Payment status lookup failed:',e.message); } }
    const confirmationId=`TM-${Date.now().toString().slice(-8)}`;
    orderDetails.endDate=orderDetails.duration==='single'?addCalendarDays(orderDetails.startDate,Math.floor(Number(orderDetails.durationDays)||0)):passEndDate(orderDetails.startDate,orderDetails.duration);
    orderDetails.servingDays=orderDetails.duration==='single'?countServingDays(orderDetails.startDate,orderDetails.endDate):orderDetails.duration==='fifteen'?15:orderDetails.duration==='monthly'?28:1;
    const order={confirmationId,paidAt:new Date().toISOString(),status:'paid',paymentStatus,razorpay_order_id,razorpay_payment_id,orderDetails};
    if(normalizePhone(orderDetails.phone)!==req.customerPhone) return res.status(403).json({error:'Account mismatch. Please login again.'});
    saveOrder(order);
    await Promise.allSettled([notifyGoogleSheet(order),notifyEmail(order)]);
    const invoiceUrl=`${process.env.SITE_URL || ''}/invoice/${confirmationId}/${invoiceToken(confirmationId)}`;
    const wa=`https://wa.me/916206652317?text=${encodeURIComponent(`Tiffin Mart Order\nOrder: ${confirmationId}\nName: ${orderDetails.name}\nPass: ${orderDetails.planName}\nDuration: ${orderDetails.duration}\nAmount: ₹${orderDetails.total}\nStart: ${orderDetails.startDate}\nEnd: ${orderDetails.endDate}\nAddress: ${orderDetails.address}\nInvoice: ${invoiceUrl}`)}`;
    res.json({ok:true,confirmationId,paymentStatus,endDate:orderDetails.endDate,whatsappUrl:wa,invoiceUrl});
  } catch(e){ console.error(e); res.status(500).json({error:'Verification error.'}); }
});

app.post('/api/verify-native-payment', requireLogin, async (req,res)=>{
  try {
    if(!razorpay) return res.status(503).json({error:'Payment gateway is not configured on the server yet.'});
    const {razorpay_order_id,razorpay_payment_id,orderDetails={}}=req.body||{};
    if(!razorpay_order_id||!razorpay_payment_id) return res.status(400).json({error:'Missing payment details.'});
    if(normalizePhone(orderDetails.phone)!==req.customerPhone) return res.status(403).json({error:'Account mismatch. Please login again.'});
    const payment=await razorpay.payments.fetch(razorpay_payment_id);
    if(String(payment.order_id||'')!==String(razorpay_order_id)) return res.status(400).json({error:'Payment order mismatch.'});
    if(String(payment.status||'')!=='captured') return res.status(400).json({error:'Payment is not captured yet.'});
    const existing=readOrders().find(o=>o.razorpay_payment_id===razorpay_payment_id);
    if(existing){
      const invoiceUrl=`${process.env.SITE_URL || ''}/invoice/${existing.confirmationId}/${invoiceToken(existing.confirmationId)}`;
      return res.json({ok:true,confirmationId:existing.confirmationId,paymentStatus:existing.paymentStatus,invoiceUrl});
    }
    const confirmationId=`TM-${Date.now().toString().slice(-8)}`;
    orderDetails.endDate=orderDetails.duration==='single'?addCalendarDays(orderDetails.startDate,Math.floor(Number(orderDetails.durationDays)||0)):passEndDate(orderDetails.startDate,orderDetails.duration);
    orderDetails.servingDays=orderDetails.duration==='single'?countServingDays(orderDetails.startDate,orderDetails.endDate):orderDetails.duration==='fifteen'?15:orderDetails.duration==='monthly'?28:1;
    const order={confirmationId,paidAt:new Date().toISOString(),status:'paid',paymentStatus:payment.status,razorpay_order_id,razorpay_payment_id,orderDetails};
    saveOrder(order);
    await Promise.allSettled([notifyGoogleSheet(order),notifyEmail(order)]);
    const invoiceUrl=`${process.env.SITE_URL || ''}/invoice/${confirmationId}/${invoiceToken(confirmationId)}`;
    const wa=`https://wa.me/916206652317?text=${encodeURIComponent(`Tiffin Mart Order\nOrder: ${confirmationId}\nName: ${orderDetails.name}\nPass: ${orderDetails.planName}\nDuration: ${orderDetails.duration}\nAmount: ₹${orderDetails.total}\nStart: ${orderDetails.startDate}\nAddress: ${orderDetails.address}\nInvoice: ${invoiceUrl}`)}`;
    res.json({ok:true,confirmationId,paymentStatus:payment.status,endDate:orderDetails.endDate,whatsappUrl:wa,invoiceUrl});
  } catch(e){ console.error('Native payment verification failed:',e); res.status(500).json({error:'Native payment verification failed.'}); }
});

app.post('/api/razorpay-webhook', (req,res)=>{
  if(!process.env.RAZORPAY_WEBHOOK_SECRET) return res.status(503).send('Webhook secret not configured');
  const signature=req.headers['x-razorpay-signature']||'';
  const raw=JSON.stringify(req.body);
  const expected=crypto.createHmac('sha256',process.env.RAZORPAY_WEBHOOK_SECRET).update(raw).digest('hex');
  const a=Buffer.from(expected), b=Buffer.from(signature); if(a.length!==b.length||!crypto.timingSafeEqual(a,b)) return res.status(400).send('Invalid signature');
  console.log('Razorpay webhook:', req.body?.event); res.json({ok:true});
});

app.get('/api/admin/status',(req,res)=>{
  res.json({configured:Boolean(getAdminPassword()),passwordSource:adminPasswordSource(),mobileConfigured:Boolean(ADMIN_MOBILE)});
});
app.post('/api/admin/login',(req,res)=>{
  const mobile=normalizePhone(req.body?.mobile||'');
  const password=String(req.body?.password||'');
  const adminPassword=getAdminPassword();
  if(!adminPassword) return res.status(503).json({error:'Admin password is not available to the running server. Check the production service variable ADMIN_PASSWORD and redeploy.'});
  if(mobile !== ADMIN_MOBILE) return res.status(401).json({error:'Invalid admin mobile number.'});
  const a=Buffer.from(password), b=Buffer.from(adminPassword);
  if(a.length!==b.length || !crypto.timingSafeEqual(a,b)) return res.status(401).json({error:'Invalid admin password.'});
  setAdminCookie(res,newAdminSession());
  res.json({ok:true});
});
app.post('/api/admin/logout',(req,res)=>{
  const raw=req.headers.cookie?.split(';').map(x=>x.trim()).find(x=>x.startsWith('tm_admin='))?.split('=')[1];
  if(raw){ const h=crypto.createHash('sha256').update(raw).digest('hex'); saveSessions(readSessions().filter(s=>s.tokenHash!==h)); }
  res.setHeader('Set-Cookie','tm_admin=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
  res.json({ok:true});
});
app.get('/api/admin/summary',(req,res)=>{
  const customers=readCustomers();
  const orders=readOrders().filter(o=>o.status==='paid' || o.paymentStatus==='captured' || o.paymentStatus==='paid');
  const revenue=orders.reduce((sum,o)=>sum+Number(o.orderDetails?.total||0),0);
  const buyers=new Set(orders.map(o=>normalizePhone(o.orderDetails?.phone)).filter(Boolean));
  const customerRows=customers.map(c=>{
    const cos=orders.filter(o=>normalizePhone(o.orderDetails?.phone)===c.phone).sort((a,b)=>new Date(b.paidAt)-new Date(a.paidAt));
    const last=cos[0]; const d=last?.orderDetails||{};
    return {name:c.name,phone:c.phone,email:c.email,createdAt:c.createdAt,loginCount:Number(c.loginCount||0),lastLoginAt:c.lastLoginAt,orders:cos.length,lastOrderId:last?.confirmationId||null,lastPass:d.planName||null,lastStartDate:d.startDate||null,lastEndDate:d.endDate||passEndDate(d.startDate,d.duration),lastAmount:d.total||null,invoiceUrl:last?`${process.env.SITE_URL||''}/invoice/${last.confirmationId}/${invoiceToken(last.confirmationId)}`:null};
  }).sort((a,b)=>new Date(b.lastLoginAt||b.createdAt)-new Date(a.lastLoginAt||a.createdAt));
  const orderRows=orders.slice().sort((a,b)=>new Date(b.paidAt)-new Date(a.paidAt)).map(order=>{const d=order.orderDetails||{};return {confirmationId:order.confirmationId,paidAt:order.paidAt,name:d.name||'-',phone:d.phone||'-',email:d.email||'-',address:d.address||'-',foodType:d.foodType==='Non-Veg'?'Non-Veg':'Veg',planName:d.planName||'-',duration:d.duration||'-',quantity:Math.max(1,Number(d.quantity||1)),startDate:d.startDate||'-',endDate:d.endDate||passEndDate(d.startDate,d.duration)||'-',servingDays:Number(d.servingDays)||(d.duration==='single'?countServingDays(d.startDate,d.endDate):d.duration==='fifteen'?15:d.duration==='monthly'?28:1),base:Number(d.base||0),discount:Number(d.discount||0),delivery:Number(d.delivery||0),total:Number(d.total||0),paymentStatus:order.paymentStatus||order.status||'unknown',paymentId:order.razorpay_payment_id||'-',invoiceUrl:`${process.env.SITE_URL||''}/invoice/${order.confirmationId}/${invoiceToken(order.confirmationId)}`};});
  res.json({ok:true,stats:{customers:customers.length,totalLogins:customers.reduce((n,c)=>n+Number(c.loginCount||0),0),paidOrders:orders.length,passBuyers:buyers.size,revenue},customers:customerRows,orders:orderRows});
});

app.get('*',(req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
app.listen(PORT,()=>console.log(`Tiffin Mart running on port ${PORT}`));

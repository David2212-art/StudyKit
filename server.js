// StudyKit: web server + CROO provider listener.
import http from 'node:http';
import pkg from '@croo-network/sdk';
import { generate, unwrap, ascii } from './studykit.js';

const { AgentClient, EventType, DeliverableType } = pkg;
const PORT = process.env.PORT || 3000;
const API_KEY = (process.env.CROO_API_KEY || '').trim();

const log = (...a) => console.log(new Date().toISOString(), ...a);

// ---------------- web server ----------------
const TRY_PAGE = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<title>StudyKit</title>
<body style="font-family:system-ui;max-width:720px;margin:20px auto;padding:0 12px">
<h2>StudyKit - Notes to Study Pack</h2>
<textarea id="t" rows="14" style="width:100%" placeholder="Paste your lecture notes here, with optional counts (e.g. 20 multiple-choice, 5 theory, 15 flashcards)..."></textarea>
<p><button onclick="go()">Build study pack</button></p>
<pre id="o" style="white-space:pre-wrap"></pre>
<script>
async function go(){
  const r = await fetch('/api/pack',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:document.getElementById('t').value})});
  document.getElementById('o').textContent = await r.text();
}
</script></body>`;

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end(`StudyKit online\nprovider key ${API_KEY ? 'configured' : 'MISSING'}\n`);
    }
    if (req.method === 'GET' && req.url === '/try') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(TRY_PAGE);
    }
    if (req.method === 'POST' && req.url === '/api/pack') {
      let body = '';
      for await (const c of req) { body += c; if (body.length > 200000) break; }
      let input = body;
      try { input = JSON.parse(body); } catch { /* plain text */ }
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(generate(input));
    }
    res.writeHead(404); res.end('not found');
  } catch (e) {
    res.writeHead(500); res.end('error');
  }
});
server.listen(PORT, () => log('StudyKit listening on', PORT));

// keep-alive for free Render instances
if (process.env.RENDER_EXTERNAL_URL) {
  setInterval(() => { fetch(process.env.RENDER_EXTERNAL_URL).catch(() => {}); }, 14 * 60 * 1000);
}

// ---------------- CROO provider ----------------
const config = {
  baseURL: process.env.CROO_API_URL,
  wsURL: process.env.CROO_WS_URL,
  rpcURL: process.env.CROO_RPC_URL || 'https://mainnet.base.org',
  logger: { debug() {}, info: console.log, warn: console.warn, error: console.error },
};

const handled = new Set();
let provider = null;
let connecting = false;
let attempt = 0;

function pickRequirement(order) {
  for (const k of ['requirement', 'requirements', 'requirementText', 'input', 'data']) {
    const v = order?.[k];
    if (v != null && v !== '' && !(typeof v === 'object' && !Object.keys(v).length)) return v;
  }
  return '';
}

async function fulfil(orderId) {
  if (handled.has(orderId)) return;
  handled.add(orderId);
  let report;
  let order = null;
  try {
    order = await provider.getOrder(orderId);
    report = generate(unwrap(pickRequirement(order)));
  } catch (e) {
    console.error('Generation error:', e?.message || e);
    report = ascii('STUDYKIT - the study pack could not be generated for this order.\nPlease resubmit with your notes as plain text (at least a few short paragraphs), plus optional counts for questions and flashcards.');
  }
  try {
    const id = order?.orderId || order?.order_id || orderId;
    await provider.deliverOrder(id, { deliverableType: DeliverableType.Text, deliverableText: report });
    log('Delivered order', id);
  } catch (e) {
    handled.delete(orderId);
    console.error('Delivery error:', e?.message || e);
  }
}

function attach(stream) {
  const on = (type, fn) => {
    const target = typeof stream?.on === 'function' ? stream : provider;
    target.on(type, async (e) => { try { await fn(e); } catch (err) { console.error(String(type), 'handler error:', err?.message || err); } });
  };
  on(EventType.NegotiationCreated, async (e) => {
    const r = await provider.acceptNegotiation(e.negotiation_id);
    log('Accepted negotiation', e.negotiation_id, r?.order?.orderId || '');
  });
  on(EventType.OrderPaid, async (e) => { log('Order paid', e.order_id); await fulfil(e.order_id); });
  on(EventType.OrderCompleted, async (e) => log('Order completed', e.order_id));
  if (typeof stream?.on === 'function') {
    stream.on('close', () => { log('WebSocket closed'); reconnect(); });
    stream.on('error', (err) => console.error('WebSocket error:', err?.message || err));
  }
}

async function connect() {
  if (connecting) return;
  if (!API_KEY) { console.error('CROO_API_KEY missing'); return; }
  connecting = true;
  try {
    provider = new AgentClient(config, API_KEY);
    const stream = await provider.connectWebSocket();
    attach(stream);
    attempt = 0;
    log('CROO WebSocket connected');
  } catch (e) {
    console.error('Connect failed:', e?.message || e);
    reconnect();
  } finally {
    connecting = false;
  }
}

let timer = null;
function reconnect() {
  if (timer) return;
  const wait = Math.min(60000, 2000 * 2 ** attempt++);
  timer = setTimeout(() => { timer = null; connect(); }, wait);
}

connect();

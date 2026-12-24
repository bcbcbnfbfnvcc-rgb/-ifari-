const express = require('express');
const path = require('path');
const yts = require('yt-search');
const { LiveChat } = require('youtube-chat');

const app = express();
const rooms = new Map();
app.use(express.json());
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

const clean = v => {
  const n = String(v || '').trim().replace(/^.*youtube\.com\//i, '').split(/[/?]/)[0].replace(/^@/, '').replace(/\s+/g, '');
  return n && n.length <= 60 ? '@' + n : null;
};
const state = r => ({ status: r.status, current: r.current, queue: r.queue });
const send = r => r.clients.forEach(c => c.write(`data: ${JSON.stringify(state(r))}\n\n`));

function next(r) {
  r.current = r.queue.shift() || null;
  send(r);
}

async function order(r, item, query) {
  if (r.queue.length + r.pending >= 30) return;
  r.pending++;
  try {
    const found = await yts(query);
    const v = found.videos.find(x => x.seconds > 0 && x.seconds <= 600);
    if (!v) return;
    r.queue.push({
      id: `${Date.now()}-${Math.random()}`, videoId: v.videoId, title: v.title,
      artist: v.author.name,
      user: item.author.name, avatar: item.author.thumbnail?.url || ''
    });
    if (!r.current) next(r); else send(r);
  } catch (e) { console.error('Axtarış:', e.message); }
  finally { r.pending--; }
}

async function connect(r) {
  if (r.closed) return;
  const chat = new LiveChat({ handle: r.handle });
  const since = Date.now();
  r.chat = chat;
  let done = false;
  const retry = () => {
    if (done || r.closed) return;
    done = true;
    chat.stop();
    r.status = 'Canlı yayım gözlənilir…';
    send(r);
    r.timer = setTimeout(() => connect(r), 30000);
  };
  chat.on('chat', item => {
    if (new Date(item.timestamp).getTime() < since) return;
    const text = item.message.map(m => m.text || '').join('').trim();
    const m = text.match(/^!sr\s+(.{2,100})$/i);
    if (m) order(r, item, m[1]);
    else if (/^!skip$/i.test(text) && (item.isOwner || item.isModerator)) next(r);
  });
  chat.on('error', e => { console.error(r.handle, e.message || e); });
  chat.on('end', retry);
  if (await chat.start()) {
    if (r.closed) return chat.stop();
    r.status = 'Canlıya qoşuldu';
    send(r);
  } else retry();
}

// Railway Variables: CHANNEL=@kanaladi
app.get('/config', (req, res) => res.json({ channel: clean(process.env.CHANNEL) }));

app.get('/events', (req, res) => {
  const handle = clean(req.query.ch);
  if (!handle) return res.sendStatus(400);
  const key = handle.toLowerCase();
  let r = rooms.get(key);
  if (!r) {
    if (rooms.size >= 20) return res.sendStatus(503);
    r = { handle, queue: [], current: null, pending: 0, status: 'Axtarılır…', clients: new Set() };
    rooms.set(key, r);
    connect(r);
  }
  clearTimeout(r.idle);
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  r.clients.add(res);
  res.write(`data: ${JSON.stringify(state(r))}\n\n`);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => {
    clearInterval(ping);
    r.clients.delete(res);
    if (!r.clients.size) r.idle = setTimeout(() => {
      r.closed = true;
      clearTimeout(r.timer);
      r.chat?.stop();
      rooms.delete(key);
    }, 600000);
  });
});

// Mahnı bitəndə və ya "Keç" basılanda. id təkrar keçidin qarşısını alır.
app.post('/next', (req, res) => {
  const r = rooms.get(clean(req.body.ch)?.toLowerCase());
  if (r && r.current && r.current.id === req.body.id) next(r);
  res.sendStatus(204);
});

app.listen(process.env.PORT || 3000, () => console.log('Server işləyir'));

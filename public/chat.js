// Customer web chat page (WhatsApp-style). Talks to /api/chat/:id.
const pathParts = location.pathname.split('/').filter(Boolean);
const convId = pathParts[0] === 'chat' ? decodeURIComponent(pathParts[1] || '') : new URLSearchParams(location.search).get('id') || '';

const msgsEl = document.getElementById('msgs');
const inputEl = document.getElementById('input');
const sendBtn = document.getElementById('send');
const composerEl = document.getElementById('composer');
let lastKey = '';
let busy = false;

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function fmtTime(ms) {
  try {
    return new Date(ms).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function render(data) {
  const list = data.messages || [];
  const key = `${list.length}:${list.length ? list[list.length - 1].at : 0}:${data.state}`;
  if (key === lastKey) return;
  lastKey = key;
  msgsEl.innerHTML = list
    .map((m) => {
      const cls = m.role === 'customer' ? 'out' : m.role === 'agent' ? 'in' : 'sys';
      return `<div class="bubble ${cls}">${esc(m.text)}${m.role !== 'system' ? `<span class="time">${esc(fmtTime(m.at))}</span>` : ''}</div>`;
    })
    .join('');
  msgsEl.scrollTop = msgsEl.scrollHeight;
  if (data.status === 'opted_out') {
    composerEl.style.display = 'none';
    if (!document.getElementById('closed-note')) {
      const d = document.createElement('div');
      d.id = 'closed-note';
      d.className = 'closed';
      d.textContent = 'You have opted out. This chat is closed.';
      msgsEl.parentNode.insertBefore(d, composerEl);
    }
  }
}

async function load() {
  if (!convId) {
    msgsEl.innerHTML = '<div class="err">Missing conversation id.</div>';
    composerEl.style.display = 'none';
    return;
  }
  try {
    const res = await fetch(`/api/chat/${encodeURIComponent(convId)}`);
    if (!res.ok) throw new Error('Conversation not found');
    const data = await res.json();
    if (data.customer_name || data.brand) {
      document.getElementById('chat-name').textContent = `${data.brand || 'Dellivery'} Delivery Support`;
    }
    render(data);
  } catch (e) {
    msgsEl.innerHTML = `<div class="err">${esc(e.message)}</div>`;
  }
}

async function send() {
  const text = inputEl.value.trim();
  if (!text || busy || !convId) return;
  busy = true;
  sendBtn.disabled = true;
  inputEl.value = '';
  try {
    await fetch(`/api/chat/${encodeURIComponent(convId)}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    await load();
  } catch (e) {
    console.error(e);
  } finally {
    busy = false;
    sendBtn.disabled = false;
    inputEl.focus();
  }
}

sendBtn.addEventListener('click', send);
inputEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') send();
});
load();
setInterval(load, 4000);

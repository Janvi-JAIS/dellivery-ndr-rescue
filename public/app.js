// Ops console front-end. Plain JS, no dependencies.
const state = {
  selectedId: null,
  conversations: [],
  detail: null,
  tab: 'chat',
  autoRefresh: true,
};

const $ = (id) => document.getElementById(id);

const REASON_LABEL = {
  CUSTOMER_NOT_REACHABLE: 'Not reachable',
  ADDRESS_ISSUE: 'Address issue',
  FUTURE_DELIVERY_REQUESTED: 'Future delivery',
  CUSTOMER_REFUSED: 'Refused',
  COD_NOT_READY: 'COD not ready',
};
const LANG_LABEL = { en: 'English', hinglish: 'Hinglish', hi: 'Hindi', ta: 'Tamil' };

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtTime(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function fmtSecs(s) {
  if (s == null) return '–';
  if (s < 60) return `${Math.round(s)}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  return `${(s / 3600).toFixed(1)}h`;
}

function statusBadge(c) {
  if (c.human_takeover) return '<span class="badge b-human">human</span>';
  if (c.outcome === 'rto') return '<span class="badge b-rto">RTO</span>';
  if (['reattempt', 'address_update', 'prepaid'].includes(c.outcome)) return '<span class="badge b-rescued">rescued</span>';
  if (c.status === 'opted_out' || c.outcome === 'opt_out') return '<span class="badge b-opted_out">opted out</span>';
  if (c.status === 'escalated') return '<span class="badge b-escalated">ops queue</span>';
  if (c.status === 'resolved') return '<span class="badge b-resolved">resolved</span>';
  return '<span class="badge b-open">open</span>';
}

async function api(path, opts) {
  const res = await fetch(path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data.error && data.error.message) || `HTTP ${res.status}`);
  return data;
}

async function loadMetrics() {
  try {
    const m = await api('/api/metrics');
    $('m-contacted').textContent = m.contacted;
    $('m-replied').textContent = `${m.reply_rate_pct}% replied · ${m.customer_replied} chats`;
    $('m-rescued').textContent = m.rescued;
    $('m-rescued-pct').textContent = `${m.rescued_pct}% of contacted`;
    $('m-resolved').textContent = m.resolved;
    $('m-resolved-pct').textContent = `${m.resolved_pct}% of contacted`;
    $('m-pending').textContent = m.pending;
    $('m-escalated').textContent = `${m.handed_to_ops_no_reply + m.closed_politely} ops queue · ${m.human_takeover} human`;
    $('m-ttr').textContent = fmtSecs(m.median_time_to_resolve_seconds);
    $('m-ttr-avg').textContent = `median · avg ${fmtSecs(m.avg_time_to_resolve_seconds)}`;
    $('m-cost').textContent = `₹${m.cost_per_rescued_inr.toFixed(2)}`;
    $('m-saved').textContent = `est. ₹${m.estimated_rto_saved_inr} RTO cost saved`;
  } catch (e) {
    console.error(e);
  }
}

function filterQuery() {
  const p = new URLSearchParams();
  const map = { 'f-status': 'status', 'f-reason': 'reason_code', 'f-language': 'language', 'f-brand': 'brand', 'f-q': 'q' };
  for (const [id, key] of Object.entries(map)) {
    const v = $(id).value.trim();
    if (v && v !== 'all') p.set(key, v);
  }
  p.set('limit', '150');
  return p.toString();
}

async function loadList() {
  try {
    const data = await api(`/api/conversations?${filterQuery()}`);
    state.conversations = data.conversations;
    renderList();
  } catch (e) {
    $('conv-list').innerHTML = `<div class="empty">Could not load: ${esc(e.message)}</div>`;
  }
}

function renderList() {
  const list = state.conversations;
  $('list-count').textContent = `${list.length} conversation${list.length === 1 ? '' : 's'}`;
  if (!list.length) {
    $('conv-list').innerHTML = '<div class="empty">No conversations match these filters.</div>';
    return;
  }
  $('conv-list').innerHTML = list
    .map((c) => {
      const active = c.id === state.selectedId ? ' active' : '';
      return `<button class="conv-item${active}" data-id="${esc(c.id)}">
        <div class="conv-row">
          <span class="conv-awb">${esc(c.awb)}</span>
          ${statusBadge(c)}
        </div>
        <div class="conv-sub">${esc(c.brand || '')} · ${esc(REASON_LABEL[c.reason_code] || c.reason_code || '')} · ${esc(LANG_LABEL[c.language] || c.language || '')}</div>
        <div class="conv-last">${esc(c.last_message || '')}</div>
      </button>`;
    })
    .join('');
}

async function loadDetail() {
  if (!state.selectedId) return;
  try {
    const d = await api(`/api/conversations/${encodeURIComponent(state.selectedId)}`);
    state.detail = d;
    renderDetail();
  } catch (e) {
    console.error(e);
  }
}

function renderDetail() {
  const d = state.detail;
  if (!d) return;
  const c = d.conversation;
  $('detail-empty').classList.add('hidden');
  $('detail-content').classList.remove('hidden');
  $('d-title').textContent = `${c.awb} · ${c.brand || ''}`;
  $('d-chips').innerHTML = [
    statusBadge(c),
    `<span class="badge b-warn">${esc(REASON_LABEL[c.reason_code] || c.reason_code || '')}</span>`,
    `<span class="badge b-open">${esc(LANG_LABEL[c.language] || c.language || '')}</span>`,
    c.outcome ? `<span class="badge b-resolved">outcome: ${esc(c.outcome)}</span>` : '',
    `<span class="badge b-open">state: ${esc(c.state)}</span>`,
  ].join('');
  $('takeover-btn').textContent = c.human_takeover ? 'Release to agent' : 'Take over';
  $('reminder-btn').disabled = c.reminder_sent || c.status !== 'open';
  $('chat-link').href = `/chat/${encodeURIComponent(c.id)}`;

  const cu = c.customer || {};
  $('d-ndr').innerHTML = `
    <strong>${esc(cu.customer_name || 'Customer')}</strong> · ${esc(cu.phone_masked || '')} · ${esc(cu.city || '')} ${esc(cu.pincode || '')}<br/>
    Address: ${esc(cu.address_line1 || '')} · ${esc(cu.payment_mode || 'COD')}${cu.cod_amount ? ` ₹${esc(cu.cod_amount)}` : ''} · attempt ${esc(cu.attempt_no ?? '–')}<br/>
    NDR: ${esc(c.ndr_id || '')} · remark: ${esc(cu.courier_remark || '–')} · started ${esc(fmtTime(c.created_at))}`;

  // messages
  const meal = $('messages');
  meal.innerHTML = d.messages
    .map((m) => {
      const role = m.role === 'agent' ? 'agent' : m.role === 'customer' ? 'customer' : m.role === 'ops' ? 'ops' : 'system';
      const label = role === 'agent' ? 'Agent' : role === 'customer' ? 'Customer' : role === 'ops' ? 'Ops' : '';
      return `<div class="msg ${role}">${esc(m.text)}<span class="meta">${label ? label + ' · ' : ''}${esc(fmtTime(m.at))}</span></div>`;
    })
    .join('');
  meal.scrollTop = meal.scrollHeight;

  // timeline
  $('timeline').innerHTML = d.timeline
    .map((t) => {
      let cls = '';
      if (/written|validated|confirm/.test(t.type)) cls = 't-write';
      else if (/fail|rejected|refused/.test(t.type)) cls = 't-fail';
      else if (/received|initial|started/.test(t.type)) cls = 't-start';
      return `<li class="${cls}">
        <div class="tl-type">${esc(t.type)}</div>
        ${t.detail ? `<div class="tl-detail">${esc(t.detail)}</div>` : ''}
        <div class="tl-time">${esc(fmtTime(t.at))} · ${esc(t.actor || 'agent')}</div>
      </li>`;
    })
    .join('');

  // write-backs
  const wbs = d.writebacks || [];
  $('writebacks').innerHTML = wbs.length
    ? wbs
        .map(
          (w) => `<div class="wb">
            <div class="wb-head">
              <strong>${esc(w.op)}</strong>
              <span class="badge ${w.status === 'done' ? 'b-resolved' : 'b-warn'}">${esc(w.status)} · ${w.attempts} attempt${w.attempts === 1 ? '' : 's'}</span>
            </div>
            <div class="muted" style="font-size:11.5px;margin-top:3px">Idempotency-Key: <code>${esc(w.idem_key)}</code></div>
            ${w.last_error ? `<pre>last error: ${esc(w.last_error)}</pre>` : ''}
            <pre>request: ${esc(JSON.stringify(w.request))}</pre>
            ${w.response ? `<pre>response: ${esc(JSON.stringify(w.response).slice(0, 600))}</pre>` : ''}
          </div>`
        )
        .join('')
    : '<div class="empty">No TMS write-backs yet for this conversation.</div>';
}

function selectConv(id) {
  state.selectedId = id;
  renderList();
  loadDetail();
  const item = document.querySelector(`.conv-item[data-id="${CSS.escape(id)}"]`);
  if (item) item.scrollIntoView({ block: 'nearest' });
}

async function sendOpsReply() {
  const input = $('reply-input');
  const text = input.value.trim();
  if (!text || !state.selectedId) return;
  input.value = '';
  try {
    await api(`/api/conversations/${encodeURIComponent(state.selectedId)}/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    await loadDetail();
    await loadList();
    await loadMetrics();
  } catch (e) {
    alert(`Reply failed: ${e.message}`);
  }
}

async function onTakeover() {
  if (!state.selectedId) return;
  const on = !(state.detail && state.detail.conversation.human_takeover);
  try {
    await api(`/api/conversations/${encodeURIComponent(state.selectedId)}/takeover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ on }),
    });
    await loadDetail();
    await loadList();
    await loadMetrics();
  } catch (e) {
    alert(`Takeover failed: ${e.message}`);
  }
}

async function onReminder() {
  if (!state.selectedId) return;
  try {
    await api(`/api/conversations/${encodeURIComponent(state.selectedId)}/reminder`, { method: 'POST' });
    await loadDetail();
    await loadList();
    await loadMetrics();
  } catch (e) {
    alert(`Reminder failed: ${e.message}`);
  }
}

async function onRetry() {
  if (!state.selectedId) return;
  try {
    await api(`/api/conversations/${encodeURIComponent(state.selectedId)}/retry-writeback`, { method: 'POST' });
    await loadDetail();
    await loadList();
    await loadMetrics();
  } catch (e) {
    alert(`Retry failed: ${e.message}`);
  }
}

async function loadBrands() {
  try {
    const data = await api('/api/brands');
    const sel = $('f-brand');
    for (const b of Object.keys(data.brands)) {
      const opt = document.createElement('option');
      opt.value = b;
      opt.textContent = b;
      sel.appendChild(opt);
    }
  } catch (e) {
    console.error(e);
  }
}

function bind() {
  $('conv-list').addEventListener('click', (ev) => {
    const item = ev.target.closest('.conv-item');
    if (item) selectConv(item.dataset.id);
  });
  for (const id of ['f-status', 'f-reason', 'f-language', 'f-brand']) {
    $(id).addEventListener('change', loadList);
  }
  let t;
  $('f-q').addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(loadList, 250);
  });
  $('f-clear').addEventListener('click', () => {
    for (const id of ['f-status', 'f-reason', 'f-language', 'f-brand', 'f-q']) $(id).value = '';
    loadList();
  });
  $('refresh-btn').addEventListener('click', refreshAll);
  $('takeover-btn').addEventListener('click', onTakeover);
  $('reminder-btn').addEventListener('click', onReminder);
  $('retry-btn').addEventListener('click', onRetry);
  $('reply-btn').addEventListener('click', sendOpsReply);
  $('reply-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') sendOpsReply();
  });
  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      state.tab = tab.dataset.tab;
      document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === tab));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${state.tab}`));
    });
  });
}

async function refreshAll() {
  await Promise.all([loadMetrics(), loadList()]);
  if (state.selectedId) await loadDetail();
}

bind();
loadBrands().then(refreshAll);

setInterval(() => {
  if (!state.autoRefresh || document.hidden) return;
  refreshAll();
}, 6000);

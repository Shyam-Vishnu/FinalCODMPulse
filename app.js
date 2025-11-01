
let current = 'CODM';
const el = (id)=>document.getElementById(id);

function renderPosts(items){
  if(!Array.isArray(items) || !items.length) return '<div class="card">No posts received from proxies.</div>';
  return items.slice(0,12).map(p=>`
    <div class="card">
      <a href="${p.url || '#'}" target="_blank">${(p.title||p.text||'Post').replace(/</g,'&lt;')}</a><br/>
      <small>${p.source||''} · ${new Date(p.created_at||Date.now()).toLocaleString()}</small>
    </div>
  `).join('');
}

function renderNews(items){
  if(!Array.isArray(items) || !items.length) return '<div class="card">No news found.</div>';
  return items.map(n=>`
    <div class="card">
      <a href="${n.href}" target="_blank">${n.title.replace(/</g,'&lt;')}</a><br/>
      <small>${n.src||''}</small>
    </div>
  `).join('');
}

async function fetchJSON(url, body){
  const r = await fetch(url,{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body: JSON.stringify(body||{})
  });
  return r.ok ? r.json() : [];
}

async function switchGame(game){
  current = game;
  const cfg = CONFIG[game];
  if(!cfg) return;
  el('title').innerText = cfg.title || game;
  el('updated').innerText = 'Updated ' + new Date().toLocaleString();
  el('posts').innerHTML = '<div class="card">Loading…</div>';
  el('newsList').innerHTML = '<div class="card">Loading…</div>';

  // Reddit + X
  let posts = [];
  try {
    const [reddit, twitter] = await Promise.all([
      fetchJSON(`${PROXY_BASE}/reddit/search`, { subreddits: cfg.subreddits, limit: 25 }),
      fetchJSON(`${PROXY_BASE}/twitter/search`, { handles: cfg.handles, hashtags: cfg.hashtags, limit: 25 })
    ]);
    posts = [...reddit, ...twitter].sort((a,b)=>new Date(b.created_at)-new Date(a.created_at));
  } catch(e){ console.error(e); }
  el('posts').innerHTML = renderPosts(posts);

  // News
  try {
    const news = await fetchJSON(`${PROXY_BASE}/news/fetch`, { url: cfg.newsUrl, limit: 6 });
    el('newsList').innerHTML = renderNews(news);
  } catch(e){ console.error(e); el('newsList').innerHTML = renderNews([]); }
}

async function ask(){
  const q = el('chatQ').value.trim();
  if(!q) return;
  el('chatQ').value = '';
  addMsg(q, true);
  try {
    const r = await fetch(`${PROXY_BASE}/chat`, {
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ question: `[${current}] ${q}` })
    });
    const data = await r.json();
    addMsg(data.answer || 'No answer.', false);
  } catch(e){
    addMsg('Error reaching chat service.', false);
  }
}

function addMsg(text, me){
  const div = document.createElement('div');
  div.className = 'msg' + (me ? ' me' : '');
  div.textContent = text;
  el('chatBody').appendChild(div);
  el('chatBody').scrollTop = el('chatBody').scrollHeight;
}

switchGame('CODM');

// Cloudflare Worker — News + Reddit (JSON→RSS→Old/New HTML fallbacks) + Twitter + Chat
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (request.method === "OPTIONS") return new Response(null, { headers: cors() });

    // ===== NEWS =====
    if (request.method === "POST" && path.endsWith("/news/fetch")) {
      try {
        const body = await request.json().catch(() => ({}));
        const urlIn = String(body.url || "").trim();
        const limit = Math.min(12, body.limit || 6);
        if (!urlIn) return json([]);

        const res = await fetch(urlIn, { headers: { "User-Agent": "cf-worker" } });
        if (!res.ok) return json([]);
        const html = await res.text();
        const base = new URL(urlIn);

        const items = [];
        const seen = new Set();
        const re = /<a\s+[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
        let m;
        while ((m = re.exec(html))) {
          const hrefRaw = m[1];
          let text = m[2].replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
          if (!text || text.length < 18) continue;
          const href = new URL(hrefRaw, base).toString();
          const u = new URL(href);
          if (u.origin !== base.origin) continue;
          if (seen.has(href) || seen.has(text.toLowerCase())) continue;
          const s1 = /news|blog|article|updates?/i.test(href) ? 2 : 0;
          const s2 = /\b(20\d{2})\b/.test(href) ? 1 : 0;
          const score = s1 + s2 + Math.min(2, Math.floor(text.length / 40));
          items.push({ title: text, href, score });
          seen.add(href); seen.add(text.toLowerCase());
        }
        items.sort((a, b) => b.score - a.score);
        return json(items.slice(0, limit).map(x => ({ title: x.title, href: x.href, src: base.hostname })));
      } catch { return json([]); }
    }

    // ===== REDDIT (multi-fallback) =====
    if (request.method === "POST" && path.endsWith("/reddit/search")) {
      const body = await request.json().catch(() => ({}));
      const subs = Array.isArray(body.subreddits) ? body.subreddits : [];
      const limit = Math.min(50, body.limit || 25);
      if (!subs.length) return json([]);

      let posts = [];
      for (const sub of subs) {
        let ok = false;
        // 1) JSON
        try {
          const r = await fetch(`https://www.reddit.com/r/${encodeURIComponent(sub)}/new.json?limit=${limit}`, {
            headers: { "User-Agent": "cf-worker" }
          });
          if (r.ok) { posts.push(...pluckRedditJSON(await r.json())); ok = true; }
        } catch {}

        // 2) RSS
        if (!ok) {
          try {
            const r = await fetch(`https://www.reddit.com/r/${encodeURIComponent(sub)}/.rss`, {
              headers: { "User-Agent": "cf-worker", "Accept": "application/rss+xml,text/xml" }
            });
            if (r.ok) {
              const xml = await r.text();
              posts.push(...parseRedditRSS(xml, sub, limit));
              ok = true;
            }
          } catch {}
        }

        // 3) Old reddit HTML
        if (!ok) {
          try {
            const r = await fetch(`https://old.reddit.com/r/${encodeURIComponent(sub)}/new/`, {
              headers: { "User-Agent": "cf-worker" }
            });
            if (r.ok) {
              const html = await r.text();
              posts.push(...parseRedditOldHTML(html, sub, limit));
              ok = true;
            }
          } catch {}
        }

        // 4) New reddit HTML
        if (!ok) {
          try {
            const r = await fetch(`https://www.reddit.com/r/${encodeURIComponent(sub)}/new/`, {
              headers: { "User-Agent": "cf-worker" }
            });
            if (r.ok) {
              const html = await r.text();
              posts.push(...parseRedditNewHTML(html, sub, limit));
              ok = true;
            }
          } catch {}
        }
      }

      posts.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
      return json(posts.slice(0, limit));
    }

    // ===== TWITTER (optional) =====
    if (request.method === "POST" && path.endsWith("/twitter/search")) {
      const body = await request.json().catch(() => ({}));
      const handles = Array.isArray(body.handles) ? body.handles : [];
      const hashtags = Array.isArray(body.hashtags) ? body.hashtags : [];
      const limit = Math.min(100, body.limit || 50);
      if (!env.TWITTER_BEARER) return json([]);
      if (!handles.length && !hashtags.length) return json([]);

      const q = [...handles.map(h=>`from:${h}`), ...hashtags.map(h=>`#${h}`)].filter(Boolean).join(" OR ");
      try {
        const r = await fetch(
          `https://api.twitter.com/2/tweets/search/recent?max_results=${Math.min(100, limit)}&tweet.fields=created_at,lang&query=${encodeURIComponent(q)}`,
          { headers: { Authorization: `Bearer ${env.TWITTER_BEARER}` } }
        );
        if (!r.ok) return json([]);
        const d = await r.json();
        const out = (d.data||[]).map(t=>({ text:t.text, created_at:t.created_at, source:"twitter" }));
        return json(out);
      } catch { return json([]); }
    }

    // ===== CHAT (OpenAI) =====
    if (request.method === "POST" && path.endsWith("/chat")) {
      if (!env.OPENAI_API_KEY) return json({ answer: "Chat disabled (server key missing)." });
      const body = await request.json().catch(() => ({}));
      const question = String(body.question || "").slice(0, 2000);
      try {
        const resp = await fetch("https://api.openai.com/v1/chat/completions", {
          method: "POST",
          headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: "gpt-4o-mini",
            messages: [
              { role: "system", content: "You are 'Pulse', a concise assistant for mobile FPS analytics." },
              { role: "user", content: question }
            ]
          })
        });
        if (!resp.ok) return json({ answer: "OpenAI error." });
        const data = await resp.json();
        return json({ answer: data.choices?.[0]?.message?.content || "No answer." });
      } catch { return json({ answer: "Error contacting chat service." }); }
    }

    return new Response("OK", { headers: cors() });
  }
};

// ---- helpers ----
function cors(){return{"Access-Control-Allow-Origin":"*","Access-Control-Allow-Methods":"POST,GET,OPTIONS","Access-Control-Allow-Headers":"Content-Type"}}
function json(obj,status=200){return new Response(JSON.stringify(obj),{status,headers:{...cors(),"Content-Type":"application/json"}})}

function pluckRedditJSON(data){
  const out=[];
  for (const c of (data?.data?.children||[])) {
    const p=c.data;
    if (p.stickied||p.over_18) continue;
    out.push({
      title: p.title||"",
      text: p.selftext||"",
      url: p.url || `https://www.reddit.com${p.permalink}`,
      created_at: new Date((p.created_utc||0)*1000).toISOString(),
      source:"reddit",
      domain: p.domain||"reddit.com"
    });
  }
  return out;
}
function parseRedditRSS(xml, sub, limit){
  const items=[];
  const entryRe=/<entry>[\s\S]*?<\/entry>/gi;
  const tRe=/<title>([\s\S]*?)<\/title>/i;
  const lRe=/<link[^>]*href="([^"]+)"/i;
  const uRe=/<updated>([^<]+)<\/updated>/i;
  let m;
  while((m=entryRe.exec(xml))){
    const block=m[0];
    const title=(tRe.exec(block)?.[1]||"").replace(/<!\[CDATA\[|\]\]>/g,"").trim();
    const href=lRe.exec(block)?.[1]||"";
    const updated=uRe.exec(block)?.[1]||new Date().toISOString();
    if(!title||!href) continue;
    items.push({title,text:"",url:href,created_at:new Date(updated).toISOString(),source:"reddit",domain:"reddit.com"});
    if(items.length>=limit) break;
  }
  return items;
}
function parseRedditOldHTML(html, sub, limit){
  const items=[];
  const base=`https://old.reddit.com/r/${sub}/`;
  const linkRe=/<a[^>]*class="(?:title|may\-blank)[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while((m=linkRe.exec(html))){
    const href=m[1].startsWith("http")?m[1]:new URL(m[1],base).toString();
    const text=m[2].replace(/<[^>]*>/g," ").replace(/\s+/g," ").trim();
    if(!text||text.length<10) continue;
    items.push({title:text,text:"",url:href,created_at:new Date().toISOString(),source:"reddit",domain:"reddit.com"});
    if(items.length>=limit) break;
  }
  return items;
}
function parseRedditNewHTML(html, sub, limit){
  const items=[];
  const base=`https://www.reddit.com/r/${sub}/`;
  const linkRe=/<a[^>]*data-click-id="body"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while((m=linkRe.exec(html))){
    const href=m[1].startsWith("http")?m[1]:new URL(m[1],base).toString();
    const text=m[2].replace(/<[^>]*>/g," ").replace(/\s+/g," ").trim();
    if(!text||text.length<10) continue;
    items.push({title:text,text:"",url:href,created_at:new Date().toISOString(),source:"reddit",domain:"reddit.com"});
    if(items.length>=limit) break;
  }
  return items;
}

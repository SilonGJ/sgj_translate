chrome.runtime.onInstalled.addListener(() =>
  chrome.contextMenus.create({
    id: 's',
    title: '翻译',
    contexts: ['selection']
  })
);

chrome.contextMenus.onClicked.addListener((_, tab) =>
  chrome.scripting.executeScript({ target: { tabId: tab.id }, func: run }).catch(() => {})
);

async function run() {
  const sel = getSelection(), text = sel.toString().trim();
  if (!text) return;
  const r = sel.getRangeAt(0).getBoundingClientRect();
  const port = chrome.runtime.connect({ name: 'stream' });
  const h = document.createElement('div');
  h.style.cssText = `all:initial;position:fixed;left:0;top:0;z-index:2147483647`;
  const root = h.attachShadow({ mode: 'open' });
  const [bg, fg, bd] = matchMedia('(prefers-color-scheme:dark)').matches
    ? ['#2d2d2d', '#eee', '#555'] : ['#fff', '#000', '#ccc'];

  root.innerHTML = `<style>
    .box{background:${bg};color:${fg};border:1px solid ${bd};box-shadow:0 2px 8px rgba(0,0,0,.2);width:320px;max-width:80vw;font:14px/1.4 sans-serif;border-radius:0}
    .bar{display:flex;justify-content:space-between;align-items:center;padding:4px 8px;border-bottom:1px solid ${bd};cursor:move;user-select:none}
    button{background:none;border:0;color:inherit;font-size:16px;line-height:1;cursor:pointer;padding:0}
    .body{padding:8px;max-height:40vh;overflow-y:auto;word-break:break-word;white-space:pre-wrap}
  </style>
  <div class="box">
    <div class="bar"><b>翻译</b><button>×</button></div>
    <div class="body"><span></span></div>
  </div>`;

  const box = root.querySelector('.box'), bar = root.querySelector('.bar'), span = root.querySelector('span');
  root.querySelector('button').onclick = () => { port.disconnect(); h.remove(); };

  let ox, oy;
  bar.onpointerdown = e => {
    if (e.target.tagName === 'BUTTON') return;
    const b = box.getBoundingClientRect();
    ox = e.clientX - b.left; oy = e.clientY - b.top;
    bar.setPointerCapture(e.pointerId);
  };
  bar.onpointermove = e => {
    if (ox == null) return;
    box.style.cssText = `position:fixed;left:${e.clientX - ox}px;top:${e.clientY - oy}px`;
  };
  bar.onpointerup = () => ox = null;

  port.onMessage.addListener(m => m.type === 'chunk' ? span.textContent += m.text : port.disconnect());
  port.postMessage({ text });
  document.body.appendChild(h);

  const gap = 8;
  const { width, height } = box.getBoundingClientRect();
  h.style.left = Math.max(gap, Math.min(r.left, innerWidth - width - gap)) + 'px';
  h.style.top = Math.max(gap, Math.min(r.bottom + gap, innerHeight - height - gap)) + 'px';
}

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'stream') return;
  let dead = false, ctrl;
  port.onDisconnect.addListener(() => { dead = true; ctrl?.abort(); });
  port.onMessage.addListener(async ({ text }) => {
    ctrl = new AbortController();
    const send = m => { if (!dead) { try { port.postMessage(m); } catch {} } };
    try {
      const r = await fetch('https://index-translate.bilibili.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          model: 'Index-Translate-35B-A3B',
          messages: [
            { role: 'system', content: '翻译为简体中文，只输出译文。需要保持换行信息。' },
            { role: 'user', content: text }
          ],
          temperature: 0, stream: true,
          chat_template_kwargs: { enable_thinking: false }
        })
      });
      if (!r.ok) throw 0;
      const rd = r.body.getReader(), dec = new TextDecoder();
      let buf = '';
      while (!dead) {
        const { done, value } = await rd.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const ls = buf.split('\n');
        buf = ls.pop();
        for (const l of ls) {
          if (!l.startsWith('data: ')) continue;
          const p = l.slice(6).trim();
          if (p === '[DONE]') continue;
          try {
            const c = JSON.parse(p).choices?.[0]?.delta?.content;
            if (c) send({ type: 'chunk', text: c });
          } catch {}
        }
      }
      send({ type: 'done' });
    } catch {
      send({ type: 'done' });
    }
  });
});
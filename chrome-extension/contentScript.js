// NEXORA SKY CONNECTOR — In-Tab Live AI Cursor Overlay & Safe DOM Executor
// Strictly preserves the user's real system pointer (never uses cursor:none).

(() => {
  if (window.__nexoraSkyInjected) return;
  window.__nexoraSkyInjected = true;

  const ROOT_ID = '__nexora_sky_cursor_root';
  let settings = {
    liveMouseCursor: true,
    cursorAnimation: true,
    cursorMode: 'both',
  };
  let root = null;
  let pointerEl = null;
  let labelEl = null;
  let highlightEl = null;
  let hideTimer = null;

  function ensureOverlay() {
    if (root && document.documentElement.contains(root)) return;
    root = document.createElement('div');
    root.id = ROOT_ID;
    root.style.cssText =
      'position:fixed;inset:0;pointer-events:none;z-index:2147483647;overflow:hidden;font-family:system-ui,-apple-system,sans-serif;';

    highlightEl = document.createElement('div');
    highlightEl.style.cssText =
      'position:fixed;display:none;border:2px solid #D28B96;border-radius:10px;background:rgba(166,76,97,0.14);box-shadow:0 0 18px rgba(210,139,150,0.45);transition:all 180ms ease;pointer-events:none;';

    pointerEl = document.createElement('div');
    pointerEl.style.cssText =
      'position:fixed;left:0;top:0;display:none;transform:translate(-4px,-2px);transition:left 160ms cubic-bezier(.22,.9,.32,1),top 160ms cubic-bezier(.22,.9,.32,1);pointer-events:none;filter:drop-shadow(0 0 8px rgba(210,139,150,0.75));';
    pointerEl.innerHTML = `
      <svg width="26" height="26" viewBox="0 0 28 28" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M5 3.5L23 13.2L14.2 15.6L11.4 24.5L5 3.5Z" fill="#421B29" stroke="#F1DDE0" stroke-width="1.8" stroke-linejoin="round"/>
        <path d="M7.2 6.8L19.4 13.4L13.1 15.1L11.1 21.1L7.2 6.8Z" fill="#A64C61"/>
      </svg>
    `;

    labelEl = document.createElement('div');
    labelEl.style.cssText =
      'margin-top:2px;margin-left:18px;display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:999px;background:rgba(29,16,21,0.92);border:1px solid rgba(210,139,150,0.55);color:#F1DDE0;font-size:11px;font-weight:600;white-space:nowrap;box-shadow:0 6px 18px rgba(0,0,0,0.38);';
    pointerEl.appendChild(labelEl);

    root.appendChild(highlightEl);
    root.appendChild(pointerEl);
    document.documentElement.appendChild(root);
  }

  function spawnRipple(xPx, yPx, isRightClick = false) {
    if (!settings.cursorAnimation) return;
    ensureOverlay();
    const ring = document.createElement('div');
    ring.style.cssText = `
      position:fixed;left:${xPx}px;top:${yPx}px;width:14px;height:14px;
      margin-left:-7px;margin-top:-7px;border-radius:999px;pointer-events:none;
      border:2px solid ${isRightClick ? '#F1DDE0' : '#D28B96'};
      box-shadow:0 0 12px ${isRightClick ? 'rgba(241,221,224,0.85)' : 'rgba(210,139,150,0.85)'};
      transform:scale(0.6);opacity:0.95;transition:transform 420ms ease-out,opacity 420ms ease-out;
    `;
    root.appendChild(ring);
    requestAnimationFrame(() => {
      ring.style.transform = isRightClick ? 'scale(3.4)' : 'scale(2.8)';
      ring.style.opacity = '0';
    });
    setTimeout(() => ring.remove(), 460);
  }

  function renderCursor(cursor, overrideSettings) {
    if (overrideSettings) {
      settings = { ...settings, ...overrideSettings };
    }
    if (!settings.liveMouseCursor || settings.cursorMode === 'user') {
      hideCursor();
      return;
    }
    ensureOverlay();
    const xPx = Math.round(Math.max(0, Math.min(1, cursor.x)) * window.innerWidth);
    const yPx = Math.round(Math.max(0, Math.min(1, cursor.y)) * window.innerHeight);

    pointerEl.style.transition = settings.cursorAnimation
      ? 'left 160ms cubic-bezier(.22,.9,.32,1),top 160ms cubic-bezier(.22,.9,.32,1)'
      : 'none';
    pointerEl.style.display = 'block';
    pointerEl.style.left = `${xPx}px`;
    pointerEl.style.top = `${yPx}px`;
    labelEl.textContent = cursor.label || cursor.event || 'AI';

    if (cursor.targetRect) {
      highlightEl.style.display = 'block';
      highlightEl.style.left = `${Math.round(cursor.targetRect.x * window.innerWidth)}px`;
      highlightEl.style.top = `${Math.round(cursor.targetRect.y * window.innerHeight)}px`;
      highlightEl.style.width = `${Math.max(8, Math.round(cursor.targetRect.width * window.innerWidth))}px`;
      highlightEl.style.height = `${Math.max(8, Math.round(cursor.targetRect.height * window.innerHeight))}px`;
    } else {
      highlightEl.style.display = 'none';
    }

    if (cursor.event === 'click' || cursor.event === 'double_click') {
      spawnRipple(xPx, yPx, false);
    } else if (cursor.event === 'right_click') {
      spawnRipple(xPx, yPx, true);
    }

    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(hideCursor, 5000);
  }

  function hideCursor() {
    if (pointerEl) pointerEl.style.display = 'none';
    if (highlightEl) highlightEl.style.display = 'none';
  }

  function findTargetElement(step) {
    if (step.selector) {
      try {
        const direct = document.querySelector(step.selector);
        if (direct) return direct;
      } catch {
        // Fallback to text search
      }
    }
    const query = String(step.text || step.label || '').trim().toLowerCase();
    if (!query) return null;
    const candidates = Array.from(
      document.querySelectorAll('button,a,input,textarea,select,[role="button"]'),
    );
    return (
      candidates.find((el) => {
        const txt = (
          el.textContent ||
          el.getAttribute('aria-label') ||
          el.getAttribute('placeholder') ||
          el.getAttribute('name') ||
          ''
        )
          .trim()
          .toLowerCase();
        return txt && txt.includes(query);
      }) || null
    );
  }

  function rectToNormalized(el) {
    const r = el.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, r.left / window.innerWidth)),
      y: Math.max(0, Math.min(1, r.top / window.innerHeight)),
      width: Math.max(0, Math.min(1, r.width / window.innerWidth)),
      height: Math.max(0, Math.min(1, r.height / window.innerHeight)),
      cx: Math.max(0, Math.min(1, (r.left + r.width / 2) / window.innerWidth)),
      cy: Math.max(0, Math.min(1, (r.top + r.height / 2) / window.innerHeight)),
    };
  }

  function emitCursor(event, x, y, label, targetRect = null) {
    renderCursor({ event, x, y, label, targetRect });
    chrome.runtime.sendMessage({
      type: 'SKY_CURSOR_EMIT',
      cursor: { event, x, y, label, active: true, targetRect },
    });
  }

  async function runDomAction(step, overrideSettings) {
    if (overrideSettings) settings = { ...settings, ...overrideSettings };

    if (step.type === 'scroll') {
      const deltaY = typeof step.deltaY === 'number' ? step.deltaY : 500;
      window.scrollBy({ top: deltaY, behavior: 'smooth' });
      emitCursor('scroll', 0.5, deltaY >= 0 ? 0.72 : 0.28, deltaY >= 0 ? 'Scrolling down' : 'Scrolling up');
      return { ok: true, message: deltaY >= 0 ? 'Scrolled down.' : 'Scrolled up.' };
    }

    if (step.type === 'click_element') {
      const el = findTargetElement(step);
      if (!el) return { ok: false, message: `Could not find element for "${step.selector || step.label}".` };
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const n = rectToNormalized(el);
      emitCursor('click', n.cx, n.cy, step.label || 'Click', {
        x: n.x,
        y: n.y,
        width: n.width,
        height: n.height,
      });
      el.click();
      return { ok: true, message: `Clicked "${step.label || el.tagName.toLowerCase()}".` };
    }

    if (step.type === 'fill_input') {
      const el = findTargetElement(step);
      if (!el || !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) {
        return { ok: false, message: `Could not find editable input for "${step.selector || step.label}".` };
      }
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const n = rectToNormalized(el);
      emitCursor('type', n.cx, n.cy, `Typing in ${el.name || 'input'}`, {
        x: n.x,
        y: n.y,
        width: n.width,
        height: n.height,
      });
      el.focus();
      el.value = String(step.text || '');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, message: 'Filled input field.' };
    }

    if (step.type === 'read_page') {
      const target = document.querySelector('main, article, [role="main"]') || document.body;
      const rawText = target ? (target.innerText || '') : '';
      const cleaned = rawText.replace(/\s+/g, ' ').trim().slice(0, 8000);
      return {
        ok: true,
        message: `Read ${cleaned.length} characters from "${document.title || location.hostname}".`,
        pageText: cleaned,
      };
    }

    return { ok: false, message: `Unsupported DOM action: ${step.type}` };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'SKY_SETTINGS' && msg.settings) {
      settings = { ...settings, ...msg.settings };
      if (!settings.liveMouseCursor || settings.cursorMode === 'user') hideCursor();
      return false;
    }
    if (msg?.type === 'SKY_CURSOR_UPDATE' && msg.cursor) {
      renderCursor(msg.cursor, msg.settings);
      return false;
    }
    if (msg?.type === 'SKY_CURSOR_HIDE') {
      hideCursor();
      return false;
    }
    if (msg?.type === 'SKY_DOM_ACTION') {
      runDomAction(msg.step, msg.settings).then((res) => sendResponse(res));
      return true;
    }
    return false;
  });
})();

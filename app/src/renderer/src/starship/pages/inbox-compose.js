// starship/pages/inbox-compose.js - write or reply to an email inside Northstar.
// window.NorthstarInboxCompose.open({ ctx, reply, onSent, onClosed }) -> { close() }
//   reply: null for a new message, or { threadId, to, subject, inReplyTo, references, thread: [{ from, text }] }.
// Two ways to write, switched at the top:
//   AI compose      - say who it is for and what to say in a chat box; AI writes it, and
//                     further chat messages revise it.
//   Write it myself - type the message (or just your intent) and use Generate / Revise / Polish.
// Nothing is ever sent by AI: Send shows the recipients and asks for approval first.
(function () {
  'use strict';
  let current = null;
  const clean = (err, fallback) => String((err && err.message) || fallback || 'Something went wrong.').replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/, '');

  function open(opts) {
    const { ctx, reply, onSent, onClosed } = opts || {};
    if (!ctx) return { close() {} };
    if (current) current.close();
    const h = ctx.h;
    const api = ctx.api && ctx.api.gmail;
    const host = document.querySelector('.ss') || document.body;
    const prev = document.activeElement;
    const state = { mode: 'ai', busy: '', closed: false, confirming: false, undo: null, chat: [], showCc: false };

    // ---- fields ----
    const to = h('input', { type: 'text', class: 'ss-mailc-input', id: 'ss-mailc-to', placeholder: 'name@example.com', autocomplete: 'off', spellcheck: 'false', value: (reply && reply.to) || '' });
    const cc = h('input', { type: 'text', class: 'ss-mailc-input', id: 'ss-mailc-cc', placeholder: 'Optional', autocomplete: 'off', spellcheck: 'false' });
    const subject = h('input', { type: 'text', class: 'ss-mailc-input', id: 'ss-mailc-subject', placeholder: 'Subject', maxlength: '300', value: (reply && reply.subject) || '' });
    const body = h('textarea', { class: 'ss-mailc-body', id: 'ss-mailc-body', rows: '10', placeholder: '' });
    const ccRow = h('div', { class: 'ss-mailc-field', hidden: true }, h('label', { for: 'ss-mailc-cc' }, 'Cc'), cc);
    const ccBtn = h('button', { type: 'button', class: 'ss-mailc-mini', onclick: () => { ccRow.hidden = false; ccBtn.hidden = true; cc.focus(); } }, 'Add Cc');
    const fields = h('div', { class: 'ss-mailc-fields' },
      h('div', { class: 'ss-mailc-field' }, h('label', { for: 'ss-mailc-to' }, 'To'), to, ccBtn),
      ccRow,
      h('div', { class: 'ss-mailc-field' }, h('label', { for: 'ss-mailc-subject' }, 'Subject'), subject));

    // ---- mode switch ----
    const modeBtn = {};
    const modes = h('div', { class: 'ss-mailc-modes', role: 'tablist', 'aria-label': 'How to write' },
      [['ai', 'AI compose', 'Tell AI what to say'], ['self', 'Write it myself', 'Type it, with AI help']].map(([id, label, hint]) => {
        const b = h('button', { type: 'button', role: 'tab', class: 'ss-mailc-mode', onclick: () => { state.mode = id; sync(); (id === 'ai' ? chatInput : body).focus(); } },
          h('b', null, label), h('small', null, hint));
        modeBtn[id] = b;
        return b;
      }));

    // ---- AI compose: chat ----
    const chatLog = h('div', { class: 'ss-mailc-chat', role: 'log', 'aria-live': 'polite' });
    const chatInput = h('textarea', { class: 'ss-mailc-chat-input', rows: '2', 'aria-label': 'Tell AI what to write',
      placeholder: reply ? 'What should the reply say? e.g. Thursday works, ask for the agenda' : 'What should this email say? e.g. Ask Sam if we can move the meeting to Friday' });
    const chatSend = h('button', { type: 'button', class: 'ss-mailc-ai-btn', onclick: () => aiChat() }, ctx.icon('sparkle'), h('span', null, 'Write'));
    chatInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); aiChat(); } });
    const aiPane = h('div', { class: 'ss-mailc-pane' },
      chatLog,
      h('div', { class: 'ss-mailc-chat-row' }, chatInput, chatSend));

    // ---- write it myself: AI tools ----
    const reviseInput = h('input', { type: 'text', class: 'ss-mailc-input ss-mailc-revise', placeholder: 'How should AI change it? e.g. shorter and friendlier', 'aria-label': 'Revision instruction' });
    reviseInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); aiTool('revise'); } });
    const tool = (task, label, title) => h('button', { type: 'button', class: 'ss-mailc-tool', title, onclick: () => aiTool(task) }, ctx.icon('sparkle'), label);
    const undoBtn = h('button', { type: 'button', class: 'ss-mailc-mini', hidden: true, onclick: () => { if (state.undo) { body.value = state.undo.body; subject.value = state.undo.subject; state.undo = null; sync(); } } }, 'Undo AI change');
    const selfTools = h('div', { class: 'ss-mailc-tools' },
      tool('generate', 'Generate', 'Turn what you typed (notes or your intent) into a full email'),
      tool('polish', 'Polish', 'Fix grammar and flow, keep the meaning'),
      h('span', { class: 'ss-mailc-tools-gap' }), reviseInput, tool('revise', 'Revise', 'Change the draft the way you describe'), undoBtn);

    const draftLabel = h('div', { class: 'ss-mailc-draft-label' });
    const errorBox = h('div', { class: 'ss-mailc-error', role: 'alert', hidden: true });

    // ---- footer: send with approval ----
    const sendBtn = h('button', { type: 'button', class: 'ss-btn ss-btn-solid ss-mailc-send', onclick: () => { if (ready()) { state.confirming = true; sync(); approveBtn.focus(); } } }, 'Send');
    const cancelBtn = h('button', { type: 'button', class: 'ss-btn', onclick: () => requestClose() }, 'Cancel');
    const approveBtn = h('button', { type: 'button', class: 'ss-btn ss-btn-solid', onclick: () => send() }, 'Approve and send');
    const backBtn = h('button', { type: 'button', class: 'ss-btn', onclick: () => { state.confirming = false; sync(); } }, 'Back');
    const confirmText = h('span', { class: 'ss-mailc-confirm-text' });
    const footNote = h('span', { class: 'ss-mailc-note' }, 'Nothing is sent until you approve it.');
    const foot = h('footer', { class: 'ss-mailc-foot' });

    const closeBtn = h('button', { type: 'button', class: 'ss-mailc-close', 'aria-label': 'Close', onclick: () => requestClose() }, '×');
    const panel = h('div', { class: 'ss-panel ss-mailc-panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': reply ? 'Reply' : 'New message' },
      h('header', { class: 'ss-mailc-head' }, h('div', null, h('div', { class: 'ss-eyebrow' }, 'Gmail'), h('h2', { class: 'ss-mailc-title' }, reply ? 'Reply' : 'New message')), closeBtn),
      h('div', { class: 'ss-mailc-scroll' }, fields, modes, aiPane, draftLabel, body, selfTools, errorBox),
      foot);
    const overlay = h('div', { class: 'ss-mailc-overlay' }, panel);

    // ---- behaviour ----
    // Text boxes grow with what is typed, so nothing is hidden behind a small box.
    const grow = (el, min, max) => { el.style.height = 'auto'; el.style.height = Math.max(min, Math.min(max, el.scrollHeight + 2)) + 'px'; el.style.overflowY = el.scrollHeight + 2 > max ? 'auto' : 'hidden'; };
    const growAll = () => { if (!body.hidden) grow(body, 180, Math.max(220, window.innerHeight - 420)); grow(chatInput, 44, 160); };
    chatInput.addEventListener('input', growAll);
    const hasText = () => !!body.value.trim();
    const ready = () => !state.busy && !!to.value.trim() && hasText();
    function showError(text) { errorBox.textContent = text || ''; errorBox.hidden = !text; }
    function bubble(who, text) { state.chat.push({ who, text }); }
    function sync() {
      const ai = state.mode === 'ai';
      Object.keys(modeBtn).forEach((k) => { modeBtn[k].classList.toggle('is-on', state.mode === k); modeBtn[k].setAttribute('aria-selected', String(state.mode === k)); });
      aiPane.hidden = !ai; selfTools.hidden = ai;
      body.hidden = ai && !hasText();
      draftLabel.hidden = body.hidden;
      draftLabel.textContent = ai ? 'Draft (you can edit it)' : 'Message';
      body.placeholder = ai ? '' : 'Write your message, or just what you want to say, then use Generate.';
      chatLog.replaceChildren(...(state.chat.length ? state.chat.map((c) => h('div', { class: `ss-mailc-bubble ss-mailc-bubble-${c.who}` }, c.text))
        : [h('div', { class: 'ss-mailc-chat-empty' }, reply ? 'Say what the reply should say. AI reads the conversation and writes it.' : 'Add who it is for above, then say what to write. AI drafts the subject and the message.')]));
      if (state.busy === 'ai') chatLog.append(h('div', { class: 'ss-mailc-bubble ss-mailc-bubble-ai ss-mailc-typing' }, 'Writing'));
      chatLog.scrollTop = chatLog.scrollHeight;
      chatSend.lastChild.textContent = hasText() ? 'Revise' : 'Write';
      const busy = !!state.busy;
      [to, cc, subject, body, chatInput, reviseInput].forEach((el) => { el.readOnly = busy; });
      [chatSend, ...selfTools.querySelectorAll('button')].forEach((el) => { el.disabled = busy; });
      undoBtn.hidden = !state.undo;
      sendBtn.disabled = !ready();
      sendBtn.textContent = state.busy === 'send' ? 'Sending' : 'Send';
      approveBtn.disabled = busy; backBtn.disabled = busy; cancelBtn.disabled = state.busy === 'send';
      approveBtn.textContent = state.busy === 'send' ? 'Sending' : 'Approve and send';
      confirmText.textContent = `Send to ${to.value.trim()}${cc.value.trim() ? `, cc ${cc.value.trim()}` : ''}?`;
      requestAnimationFrame(growAll);
      foot.replaceChildren(...(state.confirming ? [confirmText, h('div', { class: 'ss-mailc-foot-btns' }, backBtn, approveBtn)] : [footNote, h('div', { class: 'ss-mailc-foot-btns' }, cancelBtn, sendBtn)]));
    }
    [to, body, cc, subject].forEach((el) => el.addEventListener('input', () => { if (el === body) state.undo = state.undo && state.undo.body === body.value ? state.undo : state.undo; sync(); }));

    async function askAi(task, instruction) {
      if (!api || typeof api.write !== 'function') { showError('AI writing is not available.'); return null; }
      showError('');
      const res = await api.write({ task, to: to.value.trim(), instruction, subject: subject.value.trim(), body: body.value, thread: reply && Array.isArray(reply.thread) ? reply.thread : [] })
        .catch((err) => ({ ok: false, error: clean(err, 'AI could not write that just now.') }));
      if (state.closed) return null;
      if (!res || !res.ok) { showError((res && res.error) || 'AI could not write that just now.'); return null; }
      state.undo = { body: body.value, subject: subject.value };
      body.value = res.body;
      if (res.subject && (!reply || !subject.value.trim())) subject.value = res.subject;
      return res;
    }
    async function aiChat() {
      const text = chatInput.value.trim();
      if (!text || state.busy) return;
      bubble('me', text); chatInput.value = '';
      state.busy = 'ai'; sync();
      const had = hasText();
      const res = await askAi('compose', text);
      if (state.closed) return;
      state.busy = '';
      bubble('ai', res ? (had ? 'Updated the draft below. Tell me what to change, or edit it yourself.' : 'Here is a draft below. Tell me what to change, or edit it yourself.') : 'I could not write that. Try again.');
      sync(); chatInput.focus();
    }
    async function aiTool(task) {
      if (state.busy) return;
      if (!hasText()) { showError(task === 'generate' ? 'Type what you want to say first, even a few words.' : 'There is no draft yet.'); body.focus(); return; }
      if (task === 'revise' && !reviseInput.value.trim()) { showError('Say how AI should change it.'); reviseInput.focus(); return; }
      state.busy = 'tool'; sync();
      const res = await askAi(task, task === 'revise' ? reviseInput.value.trim() : '');
      if (state.closed) return;
      state.busy = ''; if (res && task === 'revise') reviseInput.value = '';
      sync(); body.focus();
    }
    async function send() {
      if (state.busy || !ready() || !api) return;
      state.busy = 'send'; showError(''); sync();
      try {
        await api.send({ to: to.value, cc: cc.value, subject: subject.value, body: body.value,
          threadId: reply ? reply.threadId : '', inReplyTo: reply ? reply.inReplyTo : '', references: reply ? reply.references : '' });
        if (state.closed) return;
        state.busy = '';
        try { if (ctx.toast) ctx.toast('Message sent.'); } catch (err) { /* ignore */ }
        try { if (typeof onSent === 'function') onSent(); } catch (err) { /* the page's handler failed; the mail is sent */ }
        close();
      } catch (err) {
        if (state.closed) return;
        state.busy = ''; state.confirming = false; sync(); showError(clean(err, 'The message could not be sent.'));
      }
    }
    function requestClose() {
      if (state.busy === 'send') return;
      if ((hasText() || state.chat.length) && !state.discard) { state.discard = true; showError('Close again to discard this draft.'); setTimeout(() => { state.discard = false; }, 4000); return; }
      close();
    }
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (state.confirming && !state.busy) { state.confirming = false; sync(); } else requestClose(); return; }
      if (e.key !== 'Tab') return;
      const items = [...panel.querySelectorAll('input:not([hidden]), textarea:not([hidden]), button:not([disabled]):not([hidden])')].filter((el) => el.offsetParent !== null);
      if (!items.length) return;
      const first = items[0]; const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    const watcher = new MutationObserver(() => { if (state.closed || overlay.isConnected) return; const root = document.querySelector('.ss'); if (root) root.append(overlay); else close(); });
    function close() {
      if (state.closed) return;
      state.closed = true; current = null;
      watcher.disconnect(); document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      try { if (prev && prev.isConnected && prev.focus) prev.focus({ preventScroll: true }); } catch (err) { /* ignore */ }
      try { if (typeof onClosed === 'function') onClosed(); } catch (err) { /* ignore */ }
    }

    host.append(overlay);
    watcher.observe(document.body, { childList: true, subtree: true });
    document.addEventListener('keydown', onKey, true);
    sync();
    (to.value.trim() ? chatInput : to).focus({ preventScroll: true });
    current = { close };
    return current;
  }

  window.NorthstarInboxCompose = { open };
}());

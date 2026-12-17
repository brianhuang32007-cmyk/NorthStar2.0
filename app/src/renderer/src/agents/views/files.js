// views/files.js - the "files" view: browse a folder of Markdown files, read them
// rendered, and edit them in place (saved straight to disk through api.panelFiles).
//
// app.js rebuilds the whole DOM often and calls the view function again each time.
// To survive that, the view builds its root element ONCE, keeps it (and all state)
// in ctx.store, hands back the same element on every call and updates it itself.
// Re-attaching an element resets scroll offsets and focus, so those are put back
// right after each host render.
(function () {
  'use strict';

  window.PanelViews = window.PanelViews || {};

  // Same rule as panel-files.js (which is the one that actually enforces it).
  const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} _.()-]*\.md$/u;
  const MAX_NAME_LENGTH = 120;

  window.PanelViews.files = function filesView(ctx) {
    let view = ctx.store.filesView;
    if (!view) view = ctx.store.filesView = createView(ctx);
    view.ctx = ctx;                      // agent/panel objects and callbacks may be newer
    view.hostRendered();
    return view.root;
  };

  function fmtTime(ms) {
    if (!ms) return '';
    return new Date(ms).toLocaleString(undefined,
      { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  }

  function fmtShort(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) {
      return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    }
    return d.toLocaleDateString(undefined,
      d.getFullYear() === now.getFullYear() ? { month: 'short', day: 'numeric' }
                                            : { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function fmtSize(bytes) {
    if (bytes == null) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }

  const stem = (name) => name.replace(/\.md$/, '');

  function createView(firstCtx) {
    const h = firstCtx.h;
    const view = { ctx: firstCtx, root: null, hostRendered: null };
    const uid = [firstCtx.agent.id, firstCtx.panel.id, firstCtx.view ? firstCtx.view.id : 'dir']
      .join('-').replace(/[^\w-]/g, '_');

    const s = {
      files: null,            // null until the first listing arrives
      listLoading: false,
      listError: null,
      warning: null,          // sync warning from the last listing
      selected: null,         // file name
      doc: null,              // {name, content, mtime}
      docLoading: false,
      docError: null,
      mode: 'read',           // 'read' | 'edit'
      isNew: false,           // editing a file that is not on disk yet
      draft: '',
      original: '',           // content when editing started
      preview: false,
      saving: false,
      confirm: null,          // {message, actions: [{label, cls, run}]}
      creating: false,        // "new file" form open
      newError: null,
      scroll: { list: 0, read: Number((firstCtx.store && firstCtx.store.testScroll) || 0), editor: 0, preview: 0 },   // testScroll: test aid
    };

    let docSeq = 0;
    let restoring = false;
    let focusSnap = null;
    let previewTimer = null;
    let shownDirty = false;
    // elements that exist only in some modes
    let readEl = null, editorEl = null, previewEl = null, dirtyEl = null, saveBtn = null;

    const call = (method, ...args) => view.ctx.api.panelFiles[method](
      view.ctx.agent.id, view.ctx.panel.id, view.ctx.view ? view.ctx.view.id : null, ...args);
    const dirty = () => s.mode === 'edit' && s.draft !== s.original;
    const fileInfo = (name) => (s.files || []).find((f) => f.name === name);

    // ---------- skeleton (built once) ----------

    const sideHead = h('div', { class: 'fv-side-head' });
    const newInput = h('input', {
      id: `fv-new-${uid}`, class: 'input fv-new-input', placeholder: 'new-file-name', spellcheck: 'false',
      maxlength: String(MAX_NAME_LENGTH),
      onkeydown: (e) => {
        if (e.key === 'Enter') { e.preventDefault(); createFile(); }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeNewForm(); }
      },
      oninput: () => { if (s.newError) { s.newError = null; renderNewForm(); } },
    });
    const newErrorEl = h('div', { class: 'fv-new-error' });
    const newForm = h('div', { class: 'fv-new', hidden: true },
      h('div', { class: 'fv-new-row' },
        newInput,
        h('span', { class: 'fv-ext' }, '.md')),
      newErrorEl,
      h('div', { class: 'fv-new-actions' },
        h('button', { class: 'btn small ghost', onclick: () => closeNewForm() }, 'Cancel'),
        h('button', { class: 'btn small primary', onclick: () => createFile() }, 'Create')));
    const listEl = h('div', { class: 'fv-list' });
    const headEl = h('div', { class: 'fv-head' });
    const noticeEl = h('div', { class: 'fv-notices' });
    const bodyEl = h('div', { class: 'fv-body' });

    const root = view.root = h('div', { class: 'fv' },
      h('aside', { class: 'fv-side' }, sideHead, newForm, listEl),
      h('section', { class: 'fv-doc' }, headEl, noticeEl, bodyEl));

    root.addEventListener('scroll', (e) => {
      if (restoring || !root.isConnected) return;   // detaching resets offsets; don't record that
      const t = e.target;
      if (t === listEl) s.scroll.list = t.scrollTop;
      else if (t === readEl) s.scroll.read = t.scrollTop;
      else if (t === editorEl) s.scroll.editor = t.scrollTop;
      else if (t === previewEl) s.scroll.preview = t.scrollTop;
    }, true);

    root.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 's') {
        if (s.mode !== 'edit') return;
        e.preventDefault();
        save();
      } else if (e.key === 'Escape' && s.confirm) {
        e.preventDefault();
        dismissConfirm();
      } else if (e.key === 'Escape' && e.target === editorEl) {
        e.preventDefault();
        requestCancel();
      }
    });

    // ---------- surviving host re-renders ----------

    function applyScroll() {
      listEl.scrollTop = s.scroll.list;
      if (readEl) readEl.scrollTop = s.scroll.read;
      if (editorEl) editorEl.scrollTop = s.scroll.editor;
      if (previewEl) previewEl.scrollTop = s.scroll.preview;
    }

    function restore() {
      if (!root.isConnected) return;
      applyScroll();
      const snap = focusSnap;
      focusSnap = null;
      if (snap && snap.el.isConnected && root.contains(snap.el)) {
        if (document.activeElement !== snap.el) snap.el.focus({ preventScroll: true });
        if (snap.start != null) {
          try { snap.el.setSelectionRange(snap.start, snap.end, snap.dir); } catch { /* not a text field */ }
        }
        applyScroll();                   // focusing may have scrolled the caret into view
      }
    }

    // Called every time app.js asks for the view (i.e. on every host render), while
    // the old DOM is still in place and before our root is re-inserted.
    view.hostRendered = () => {
      if (root.isConnected) {
        const active = document.activeElement;
        if (active && root.contains(active)) {
          const text = typeof active.selectionStart === 'number';
          focusSnap = { el: active, start: text ? active.selectionStart : null,
                        end: text ? active.selectionEnd : null, dir: text ? active.selectionDirection : undefined };
        }
      } else if (!dirty() && !s.saving) {
        refresh({ reloadDoc: true });    // the view was (re)opened
      }
      restoring = true;
      queueMicrotask(() => {             // runs right after app.js has re-inserted the root
        restore();
        restoring = false;
      });
    };

    // ---------- data ----------

    async function refresh(opts = {}) {
      if (s.listLoading) return;
      s.listLoading = true;
      s.listError = null;
      renderSide();
      try {
        const res = await call('list');
        s.files = Array.isArray(res.files) ? res.files : [];
        s.warning = res.warning || null;
      } catch (err) {
        s.listError = err.message;
      }
      s.listLoading = false;
      if (s.mode !== 'edit' && s.files) {
        const names = s.files.map((f) => f.name);
        if (!s.selected || !names.includes(s.selected)) {
          const want = view.ctx.store && view.ctx.store.testFile;          // test aid: open this file first
          s.selected = (want && names.includes(want) ? want : names[0]) || null;
          s.doc = null; s.docError = null; s.docLoading = false;
          s.scroll.read = Number(view.ctx.store && view.ctx.store.testScroll) || 0;      // 0 unless a test asks
          if (s.selected) loadDoc(s.selected);
        } else if (opts.reloadDoc || !s.doc) {
          loadDoc(s.selected, true);
        }
      }
      renderAll();
    }

    async function loadDoc(name, quiet) {
      const seq = ++docSeq;
      if (!quiet || !s.doc || s.doc.name !== name) {
        s.doc = null; s.docLoading = true; s.docError = null;
        renderDoc();
      }
      try {
        const doc = await call('read', name);
        if (seq !== docSeq || s.mode === 'edit') return;
        const changed = !s.doc || s.doc.content !== doc.content || s.doc.mtime !== doc.mtime;
        s.doc = doc; s.docLoading = false; s.docError = null;
        if (changed) renderDoc();
      } catch (err) {
        if (seq !== docSeq || s.mode === 'edit') return;
        s.doc = null; s.docLoading = false; s.docError = err.message;
        renderDoc();
      }
    }

    // ---------- actions ----------

    // Runs `proceed` now, or after an inline confirmation when edits would be lost.
    function guard(message, proceed) {
      if (!dirty()) { proceed(); return; }
      s.confirm = {
        message,
        actions: [
          { label: 'Keep editing', cls: 'btn small', run: dismissConfirm },
          { label: 'Discard changes', cls: 'btn small danger', run: () => { s.confirm = null; proceed(); } },
        ],
      };
      renderNotices();
    }

    function dismissConfirm() {
      s.confirm = null;
      renderNotices();
      if (editorEl) editorEl.focus({ preventScroll: true });
    }

    function leaveEdit() {
      s.mode = 'read'; s.isNew = false; s.saving = false; s.confirm = null;
      s.draft = ''; s.original = '';
      s.scroll.editor = 0; s.scroll.preview = 0;
      clearTimeout(previewTimer);
    }

    function selectFile(name) {
      if (name === s.selected) return;
      if (form) form.flush();                               // save what was typed in the form
      guard(`Discard your unsaved changes to ${s.selected}?`, () => {
        leaveEdit();
        s.selected = name;
        s.scroll.read = 0;
        loadDoc(name);
        renderAll();
      });
    }

    function startEdit() {
      if (form && form.pending) { form.flush(); view.ctx.toast('Saving your changes first. Press Edit again in a moment.'); return; }
      if (!s.doc || s.mode === 'edit') return;
      docSeq++;                          // drop any background re-read that is in flight
      s.mode = 'edit'; s.isNew = false;
      s.draft = s.original = s.doc.content;
      s.confirm = null;
      s.scroll.editor = 0; s.scroll.preview = 0;
      renderAll();
      if (editorEl) { editorEl.focus({ preventScroll: true }); editorEl.setSelectionRange(0, 0); }
    }

    function requestCancel() {
      if (s.mode !== 'edit' || s.saving) return;
      guard(`Discard your unsaved changes to ${s.selected}?`, () => {
        const wasNew = s.isNew;
        leaveEdit();
        if (wasNew) {
          s.selected = s.files && s.files[0] ? s.files[0].name : null;
          s.doc = null;
          if (s.selected) loadDoc(s.selected);
        }
        renderAll();
      });
    }

    function openNewForm() {
      guard(`Discard your unsaved changes to ${s.selected}?`, () => {
        if (s.mode === 'edit') {
          const wasNew = s.isNew;
          leaveEdit();
          if (wasNew) { s.selected = s.files && s.files[0] ? s.files[0].name : null; s.doc = null; if (s.selected) loadDoc(s.selected); }
        }
        s.creating = true; s.newError = null;
        newInput.value = '';
        renderAll();
        newInput.focus();
      });
    }

    function closeNewForm() {
      s.creating = false; s.newError = null;
      renderNewForm();
    }

    function createFile() {
      if (!s.creating) return;
      let name = newInput.value.trim();
      if (!name) { s.newError = 'Give the file a name.'; renderNewForm(); return; }
      if (!/\.md$/i.test(name)) name += '.md';
      name = name.replace(/\.md$/i, '.md');
      if (name.length > MAX_NAME_LENGTH || !NAME_RE.test(name)) {
        s.newError = 'Use letters, numbers, spaces, "-", "_" or "." and start with a letter or number.';
        renderNewForm(); return;
      }
      if ((s.files || []).some((f) => f.name.toLowerCase() === name.toLowerCase())) {
        s.newError = `${name} already exists.`;
        renderNewForm(); return;
      }
      docSeq++;
      s.creating = false; s.newError = null;
      s.selected = name;
      s.doc = { name, content: '', mtime: null };
      s.docLoading = false; s.docError = null;
      s.mode = 'edit'; s.isNew = true;
      s.draft = s.original = `# ${stem(name)}\n\n`;
      s.confirm = null;
      s.scroll.editor = 0; s.scroll.preview = 0;
      renderAll();
      if (editorEl) { editorEl.focus({ preventScroll: true }); editorEl.setSelectionRange(s.draft.length, s.draft.length); }
    }

    // ---------- form mode (panel or view with "form": true in agent.json) ----------
    // The file reads as a form: "- Label: value" lines become text boxes, "- [ ] Item" lines
    // become checkboxes (with an agent for the top pick in sections whose heading mentions
    // "field"), "## Heading" and "> hint" lines become headings and hints. Every change
    // rewrites only its own line and saves by itself; Edit still opens the raw Markdown.
    let form = null;
    const starIcon = () => {
      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
      const p = document.createElementNS(ns, 'path');
      p.setAttribute('d', 'M12 3.5l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z');
      svg.append(p);
      return svg;
    };
    const formMode = () => !!((view.ctx.view || view.ctx.panel || {}).form);
    const FORM_CHECK = /^(\s*[-*+]\s+)\[( |x|X)\]\s?(.*)$/;
    const FORM_FIELD = /^(\s*[-*+]\s+)([^:\[\]]{1,160}):\s*(.*)$/;

    function buildForm(doc, lines) {
      const f = { name: doc.name, content: doc.content, lines: lines || doc.content.split('\n'), pending: false, timer: null,
                  saving: false, chain: Promise.resolve() };
      const status = h('span', { class: 'fv-f-status' }, 'Changes save automatically.');
      const setStatus = (text, bad) => { status.textContent = text; status.classList.toggle('bad', !!bad); };
      const body = h('div', { class: 'fv-f-body' });
      f.el = h('div', { class: 'fv-read fv-form' }, h('div', { class: 'fv-f-bar' }, status), body);

      const schedule = (now) => {
        f.pending = true;
        setStatus('Editing…');
        clearTimeout(f.timer);
        f.timer = setTimeout(() => saveForm(), now ? 0 : 700);
      };
      // Saves run one after another (f.chain), so adding a field during a save is never lost.
      function saveForm() {
        clearTimeout(f.timer);
        f.chain = f.chain.then(doSave, doSave);
        return f.chain;
      }
      async function doSave() {
        if (!f.pending) return;
        const text = f.text();
        f.saving = true;
        setStatus('Saving…');
        try {
          let disk = null;
          try { disk = await call('read', f.name); } catch { disk = null; }
          if (disk && disk.content !== f.content) {           // changed elsewhere: do not overwrite it
            f.pending = false; f.saving = false;
            view.ctx.toast(`${f.name} changed on disk. Showing the latest version.`, true);
            refresh({ reloadDoc: true });
            return;
          }
          const res = await call('write', f.name, text);
          f.content = res.content;
          f.saving = false;
          if (f.text() !== text) { saveForm(); return; }   // typed more while saving
          f.pending = false;
          if (s.doc && s.doc.name === f.name) s.doc = { name: res.name, content: res.content, mtime: res.mtime };
          const known = fileInfo(res.name);
          if (known) { known.mtime = res.mtime; known.size = null; }
          setStatus('Saved');
          renderHead();
        } catch (err) {
          f.saving = false;
          setStatus('Not saved. Try again.', true);
          view.ctx.toast((err && err.message) || 'Could not save the change.', true);
        }
      }
      f.flush = () => { if (f.pending) saveForm(); };

      // Adding or removing a line changes every line number after it: save what is pending, then
      // rebuild the form from the new lines (keeping the scroll position) and save at once.
      async function restructure(mutate) {
        if (f.pending) saveForm();
        await f.chain;
        if (form !== f) return;                              // replaced meanwhile (file reloaded)
        const next = buildForm({ name: f.name, content: f.content }, mutate(f.text().split('\n')));
        const top = f.el.scrollTop;
        form = next;
        f.el.replaceWith(next.el);
        if (readEl === f.el) readEl = next.el;
        next.el.scrollTop = top;
        next.pending = true;
        next.saveNow();
      }
      f.saveNow = () => saveForm();
      const cleanName = (v) => String(v || '').replace(/[\[\]:*\r\n]/g, ' ').replace(/^[\s>#-]+/, '').replace(/\s+/g, ' ').trim().slice(0, 60);

      // The "Add a field" row at the end of a section about fields.
      function addRow(sectionName, labels) {
        const input = h('input', { class: 'input fv-f-in', placeholder: 'Add a field, e.g. Biotech or Sports analytics', maxlength: '60',
          'aria-label': `Add to ${sectionName}`,
          onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } } });
        const add = () => {
          const name = cleanName(input.value);
          if (!name) { input.focus(); return; }
          if (labels.some((l) => l.toLowerCase() === name.toLowerCase())) { view.ctx.toast(`${name} is already in the list.`, true); return; }
          restructure((lines) => {
            // after the section's last checkbox, or after its heading and hints when it has none
            let head = lines.findIndex((l) => /^#{1,6}\s+/.test(l) && l.replace(/^#{1,6}\s+/, '') === sectionName);
            let at = head + 1;
            let boxes = false;
            for (let j = head + 1; j < lines.length && !/^#{1,6}\s+/.test(lines[j]); j++) {
              if (FORM_CHECK.test(lines[j])) { at = j + 1; boxes = true; }
              else if (!boxes && at === j && (/^\s*>/.test(lines[j]) || !lines[j].trim())) at = j + 1;
            }
            // A section with no boxes yet: keep a blank line between the hints and the new list.
            const add = [`- [x] ${name}`];
            if (!boxes && at > 0 && lines[at - 1].trim()) add.unshift('');
            if (!boxes && at < lines.length && lines[at].trim()) add.push('');
            lines.splice(at, 0, ...add);
            return lines;
          });
        };
        return h('div', { class: 'fv-f-row fv-f-addrow' }, input,
          h('button', { type: 'button', class: 'btn small', onclick: add }, '+ Add'));
      }
      const removeIcon = () => {
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
        const p = document.createElementNS(ns, 'path');
        p.setAttribute('d', 'M6 6l12 12M18 6L6 18');
        svg.append(p);
        return svg;
      };

      // Free-text sections: a "## Heading" (not the title) with no checkboxes or "- Label:" lines
      // is one text area. Its text lives in a single slot (the heading's or its last hint's line,
      // followed by the text); the lines it replaced become null, so no other line moves.
      f.text = () => f.lines.filter((l) => l !== null).join('\n');
      const anchors = new Map();                             // line index -> { orig, text }
      {
        let inFence = false;
        let cur = null;                                      // { head, anchor, body: [], free }
        const finish = () => {
          if (!cur || !cur.free) return;
          const text = cur.body.map((j) => f.lines[j]).join('\n').replace(/^\s*\n/, '').replace(/\s+$/, '');
          for (const j of cur.body) f.lines[j] = null;
          const orig = f.lines[cur.anchor];
          anchors.set(cur.anchor, { orig, text });
          f.lines[cur.anchor] = `${orig}${text ? `\n\n${text}` : ''}\n`;
        };
        f.lines.forEach((line, j) => {
          if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
          const head = !inFence && line.match(/^(#{1,6})\s+/);
          if (head) { finish(); cur = head[1].length > 1 ? { head: j, anchor: j, body: [], free: true } : null; return; }
          if (!cur) return;
          if (inFence || FORM_CHECK.test(line) || FORM_FIELD.test(line)) { cur.free = false; return; }
          if (/^\s*>/.test(line) && !cur.body.some((k) => f.lines[k].trim())) { cur.anchor = j; cur.body = []; return; }
          cur.body.push(j);
        });
        finish();
      }
      const freeArea = (anchor) => {
        const a = anchors.get(anchor);
        const area = h('textarea', { class: 'input fv-f-area', rows: '5', placeholder: 'Write here, in your own words…' });
        area.value = a.text;
        const grow = () => { area.style.height = 'auto'; area.style.height = `${Math.min(area.scrollHeight + 2, 640)}px`; };
        area.addEventListener('input', () => {
          const text = area.value.replace(/\s+$/, '');
          f.lines[anchor] = `${a.orig}${text ? `\n\n${text}` : ''}\n`;
          grow();
          schedule();
        });
        area.addEventListener('blur', () => f.flush());
        requestAnimationFrame(grow);
        return area;
      };

      let section = '';
      let hint = null;
      let fence = false;
      let sectionLabels = [];
      const starRows = [];                                   // [{index, button, set(on)}] per section
      const isFieldList = () => /^fields?\b/i.test(section.trim()) || (/\bfields?\b/i.test(section) && sectionLabels.length > 0);
      // Field lists may be split into groups ("## Fields: Technology", ...): the add box goes once,
      // at the end of the last group, and names already in any group count as duplicates.
      const fieldHeads = f.lines.filter((l) => l !== null && /^#{2,6}\s+fields?\b/i.test(l)).map((l) => l.replace(/^#{1,6}\s+/, ''));
      const lastFieldHead = fieldHeads[fieldHeads.length - 1] || '';
      const allLabels = [];
      const closeSection = () => {
        if (!isFieldList()) return;
        allLabels.push(...sectionLabels);
        if (!/^fields?\b/i.test(section.trim()) || section === lastFieldHead) body.append(addRow(section, allLabels));
      };
      f.lines.forEach((slot, i) => {
        if (slot === null) return;                           // part of a free-text section
        const line = anchors.has(i) ? anchors.get(i).orig : slot;
        const after = () => { if (anchors.has(i)) body.append(freeArea(i)); };
        if (/^\s*(```|~~~)/.test(line)) { fence = !fence; body.append(h('pre', { class: 'fv-f-text' }, line)); hint = null; return; }
        if (fence) { body.append(h('pre', { class: 'fv-f-text' }, line)); return; }
        const quote = line.match(/^\s*>\s?(.*)$/);
        if (quote) {
          if (!hint) { hint = h('p', { class: 'fv-f-hint' }); body.append(hint); }
          hint.append(`${hint.textContent ? ' ' : ''}${quote[1]}`);
          after();
          return;
        }
        hint = null;
        const head = line.match(/^(#{1,6})\s+(.*)$/);
        if (head) {
          closeSection();
          section = head[2];
          sectionLabels = [];
          body.append(h(head[1].length === 1 ? 'h2' : 'h3', { class: head[1].length === 1 ? 'fv-f-title' : 'fv-f-section' }, head[2]));
          after();
          return;
        }
        const box = line.match(FORM_CHECK);
        if (box) {
          const lead = box[1];
          let rest = box[3];
          let star = /\s\*$/.test(rest);
          if (star) rest = rest.replace(/\s*\*$/, '');
          const colon = rest.match(/^([^:]{1,160}):\s*(.*)$/);
          const label = colon ? colon[1] : rest;
          const write = () => {
            const value = valueIn ? valueIn.value.trim() : '';
            f.lines[i] = `${lead}[${check.checked ? 'x' : ' '}] ${label}${colon ? `:${value ? ` ${value}` : ''}` : ''}${star ? ' *' : ''}`;
          };
          const check = h('input', { type: 'checkbox', class: 'fv-check', checked: /x/i.test(box[2]),
            onchange: () => { if (!check.checked && star) setStar(false); write(); schedule(true); } });
          const valueIn = colon ? h('input', { class: 'input fv-f-in', value: colon[2], placeholder: 'Type here',
            oninput: () => { if (valueIn.value.trim() && !check.checked) check.checked = true; write(); schedule(); },
            onblur: () => f.flush() }) : null;
          let starBtn = null;
          const setStar = (on) => {
            star = on;
            if (starBtn) { starBtn.classList.toggle('on', on); starBtn.setAttribute('aria-pressed', on ? 'true' : 'false'); }
            write();
          };
          let removeBtn = null;
          if (/^fields?\b/i.test(section.trim()) || /\bfields?\b/i.test(section)) {
            sectionLabels.push(label);
            removeBtn = h('button', { type: 'button', class: 'fv-f-remove', title: `Remove ${label}`, 'aria-label': `Remove ${label}`,
              onclick: () => restructure((lines) => { lines.splice(i, 1); return lines; }) }, removeIcon());
            starBtn = h('button', { type: 'button', class: 'fv-f-star', title: 'Make this my top pick', 'aria-label': `Top pick: ${label}`,
              onclick: () => {
                const on = !star;
                if (on) for (const r of starRows) if (r.index !== i && r.isOn()) r.set(false);     // one top pick across all field groups
                if (on && !check.checked) check.checked = true;
                setStar(on);
                schedule(true);
              } }, starIcon());
            starRows.push({ index: i, section, set: setStar, isOn: () => star });
            setStar(star);
          }
          body.append(h('div', { class: `fv-f-row fv-f-checkrow${colon ? ' with-value' : ''}` },
            h('label', { class: 'fv-f-check' }, check, h('span', null, label)), valueIn, starBtn, removeBtn));
          return;
        }
        const field = line.match(FORM_FIELD);
        if (field) {
          const lead = field[1];
          const label = field[2];
          const input = h('input', { class: 'input fv-f-in', value: field[3], placeholder: 'Type here', 'aria-label': label,
            oninput: () => { const v = input.value.trim(); f.lines[i] = `${lead}${label}:${v ? ` ${v}` : ''}`; schedule(); },
            onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); f.flush(); } },
            onblur: () => f.flush() });
          body.append(h('label', { class: 'fv-f-row fv-f-field' }, h('span', { class: 'fv-f-label' }, label), input));
          return;
        }
        if (line.trim()) body.append(h('p', { class: 'fv-f-text' }, line.replace(/^\s*[-*+]\s+/, '')));
      });
      closeSection();
      return f;
    }

    // Checkboxes can be ticked while reading: a click flips that "- [ ]" / "- [x]" in the file
    // and saves it, so a checklist (like Intern Scout's Career interests) needs no Edit mode.
    // Boxes are matched to task lines in order, skipping fenced code, as the Markdown renders them.
    const TASK_LINE = /^(\s*(?:[-*+]|\d+[.)])\s+)\[( |x|X)\]/;
    function wireChecks(el) {
      [...el.querySelectorAll('input[type="checkbox"]')].forEach((box, index) => {
        box.disabled = false;
        box.classList.add('fv-check');
        box.title = 'Click to tick or untick. Saves right away.';
        box.addEventListener('click', (e) => e.stopPropagation());
        box.addEventListener('change', () => toggleCheck(index, box.checked, box));
      });
    }
    async function toggleCheck(index, on, box) {
      const undo = () => { box.checked = !on; };
      if (!s.doc || s.saving || s.mode === 'edit') { undo(); return; }
      const name = s.doc.name;
      const before = s.doc.content;
      const lines = before.split('\n');
      let n = -1;
      let fence = false;
      for (let i = 0; i < lines.length; i++) {
        if (/^\s*(```|~~~)/.test(lines[i])) { fence = !fence; continue; }
        if (fence || !TASK_LINE.test(lines[i])) continue;
        n += 1;
        if (n === index) { lines[i] = lines[i].replace(TASK_LINE, (m, lead) => `${lead}[${on ? 'x' : ' '}]`); break; }
      }
      if (n !== index) { undo(); return; }
      s.saving = true;
      box.disabled = true;
      try {
        let disk = null;
        try { disk = await call('read', name); } catch { disk = null; }
        if (disk && disk.content !== before) {             // changed elsewhere: show that, do not overwrite it
          undo();
          view.ctx.toast(`${name} changed on disk. Showing the latest version.`, true);
          s.saving = false;
          refresh({ reloadDoc: true });
          return;
        }
        const res = await call('write', name, lines.join('\n'));
        if (s.doc && s.doc.name === name) s.doc = { name: res.name, content: res.content, mtime: res.mtime };
        const known = fileInfo(res.name);
        if (known) { known.mtime = res.mtime; known.size = null; }
        s.saving = false;
        renderHead();
      } catch (err) {
        undo();
        s.saving = false;
        view.ctx.toast((err && err.message) || 'Could not save the change.', true);
      }
      box.disabled = false;
    }

    async function save(force) {
      if (s.mode !== 'edit' || s.saving) return;
      if (!s.isNew && !dirty()) { leaveEdit(); renderAll(); return; }
      const name = s.selected;
      const draft = s.draft;
      s.saving = true; s.confirm = null;
      renderHead(); renderNotices();
      if (editorEl) editorEl.readOnly = true;

      const fail = (message) => {
        s.saving = false;
        if (editorEl) editorEl.readOnly = false;
        renderHead();
        if (message) view.ctx.toast(message, true);
      };

      try {
        if (!force) {
          // Don't silently overwrite something that changed on disk in the meantime.
          let disk = null;
          try { disk = await call('read', name); } catch { disk = null; }
          const clash = disk && (s.isNew || (disk.content !== s.original && disk.content !== draft));
          if (clash) {
            s.confirm = {
              message: s.isNew ? `A file named ${name} already exists.`
                               : `${name} changed on disk since you started editing.`,
              actions: [
                { label: 'Keep editing', cls: 'btn small', run: dismissConfirm },
                { label: 'Overwrite it', cls: 'btn small danger', run: () => save(true) },
              ],
            };
            fail(null);
            renderNotices();
            return;
          }
        }
        const res = await call('write', name, draft);
        leaveEdit();
        s.selected = res.name;
        s.doc = { name: res.name, content: res.content, mtime: res.mtime };
        s.docError = null; s.docLoading = false;
        const known = fileInfo(res.name);
        if (known) { known.mtime = res.mtime; known.size = null; }
        renderAll();
        if (res.warning) view.ctx.toast(`Saved, but: ${res.warning}`, true);
        else view.ctx.toast(res.syncMessage ? `Saved · ${res.syncMessage}` : `Saved ${res.name}`);
        refresh();
        if (view.ctx.view) view.ctx.reload();     // let sibling views (Cards, Graph) see the change
      } catch (err) {
        fail(err.message);
      }
    }

    // ---------- rendering ----------

    function renderAll() { renderSide(); renderDoc(); }

    function renderNewForm() {
      newForm.hidden = !s.creating;
      newErrorEl.textContent = s.newError || '';
      newErrorEl.hidden = !s.newError;
    }

    function renderSide() {
      const count = s.files ? s.files.length : 0;
      sideHead.replaceChildren(
        h('span', { class: 'fv-label' }, s.files ? `${count} file${count === 1 ? '' : 's'}` : 'Files'),
        h('span', { class: 'fv-grow' }),
        h('button', {
          class: `btn small ghost fv-icon-btn${s.listLoading ? ' fv-spin' : ''}`, title: dirty() ? 'Save or discard your changes first' : 'Refresh',
          disabled: s.listLoading || dirty(), onclick: () => refresh({ reloadDoc: true }),
        }, '↻'),
        h('button', { class: 'btn small', title: 'New Markdown file', onclick: () => openNewForm() }, '+ New'));
      renderNewForm();

      const items = [];
      if (s.listError) {
        items.push(h('div', { class: 'fv-side-note fv-error' }, s.listError,
          h('div', null, h('button', { class: 'btn small', onclick: () => refresh({ reloadDoc: true }) }, 'Try again'))));
      }
      if (!s.files && !s.listError) items.push(h('div', { class: 'fv-side-note' }, 'Loading…'));
      if (s.mode === 'edit' && s.isNew) {
        items.push(h('button', { class: 'fv-file active', title: s.selected },
          h('span', { class: 'fv-file-name' }, stem(s.selected)),
          h('span', { class: 'fv-file-sub' }, 'new · not saved yet')));
      }
      for (const f of s.files || []) {
        const active = f.name === s.selected && !(s.mode === 'edit' && s.isNew);
        items.push(h('button', {
          class: `fv-file${active ? ' active' : ''}`, title: f.name, onclick: () => selectFile(f.name),
        },
          h('span', { class: 'fv-file-name' }, stem(f.name)),
          h('span', { class: 'fv-file-sub' }, fmtShort(f.mtime))));
      }
      if (s.files && !s.files.length && !s.isNew && !s.listError) {
        items.push(h('div', { class: 'fv-side-note' }, 'No files yet.'));
      }
      const top = s.scroll.list;
      listEl.replaceChildren(...items);
      listEl.scrollTop = top;
    }

    function updateDirty() {
      const d = dirty();
      if (d !== shownDirty) { shownDirty = d; renderSide(); }      // Refresh is off while dirty
      if (dirtyEl) dirtyEl.hidden = !d;
      if (saveBtn) saveBtn.disabled = s.saving || !(d || s.isNew);
    }

    function renderHead() {
      dirtyEl = null; saveBtn = null;
      if (!s.selected) { headEl.replaceChildren(); headEl.hidden = true; return; }
      headEl.hidden = false;
      const info = fileInfo(s.selected);
      const meta = s.mode === 'edit' && s.isNew ? 'New file'
        : s.doc && s.doc.mtime ? `Modified ${fmtTime(s.doc.mtime)}${info && info.size != null ? ` · ${fmtSize(info.size)}` : ''}`
        : '';
      const parts = [
        h('div', { class: 'fv-title' },
          h('div', { class: 'fv-name', title: s.selected }, s.selected),
          meta ? h('div', { class: 'fv-meta' }, meta) : null),
      ];
      if (s.mode === 'edit') {
        dirtyEl = h('span', { class: 'fv-dirty', hidden: true }, h('span', { class: 'dot' }), 'Unsaved changes');
        saveBtn = h('button', { class: 'btn primary', title: 'Save (⌘S)', onclick: () => save() }, s.saving ? 'Saving…' : 'Save');
        parts.push(
          dirtyEl,
          h('button', {
            class: `btn${s.preview ? ' fv-on' : ''}`, title: 'Show a live preview next to the editor',
            onclick: () => { s.preview = !s.preview; renderDoc(); if (editorEl) editorEl.focus({ preventScroll: true }); },
          }, 'Preview'),
          h('button', { class: 'btn ghost', disabled: s.saving, onclick: () => requestCancel() }, 'Cancel'),
          saveBtn);
      } else if (s.doc) {
        parts.push(h('button', { class: 'btn', onclick: () => startEdit() }, 'Edit'));
      }
      headEl.replaceChildren(...parts);
      updateDirty();
    }

    function renderNotices() {
      const items = [];
      if (s.confirm) {
        items.push(h('div', { class: 'fv-notice fv-confirm', role: 'alertdialog' },
          h('span', { class: 'fv-notice-text' }, s.confirm.message),
          s.confirm.actions.map((a) => h('button', { class: a.cls, onclick: a.run }, a.label))));
      }
      if (s.warning) {
        items.push(h('div', { class: 'fv-notice fv-warn' },
          h('span', { class: 'fv-notice-text', title: s.warning }, s.warning),
          h('button', { class: 'btn small ghost', onclick: () => { s.warning = null; renderNotices(); } }, 'Dismiss')));
      }
      noticeEl.replaceChildren(...items);
      noticeEl.hidden = !items.length;
    }

    function renderPreview() {
      if (previewEl) previewEl.innerHTML = view.ctx.md(s.draft);     // md() returns sanitized HTML
    }

    function renderBody() {
      if (s.mode === 'edit') {
        readEl = null;
        if (!editorEl) {
          editorEl = h('textarea', {
            id: `fv-editor-${uid}`, class: 'fv-editor', spellcheck: 'false', autocapitalize: 'off',
            placeholder: 'Write Markdown here…', value: s.draft,
            oninput: () => {
              s.draft = editorEl.value;
              updateDirty();
              if (s.preview) { clearTimeout(previewTimer); previewTimer = setTimeout(renderPreview, 160); }
            },
          });
          previewEl = null;
          bodyEl.replaceChildren(h('div', { class: 'fv-edit' }, editorEl));
        }
        editorEl.readOnly = s.saving;
        const wrap = editorEl.parentNode;
        if (s.preview && !previewEl) {
          previewEl = h('div', { class: 'fv-preview md' });
          wrap.append(previewEl);
          renderPreview();
        } else if (!s.preview && previewEl) {
          previewEl.remove();
          previewEl = null;
        }
        wrap.classList.toggle('fv-with-preview', !!s.preview);
        return;
      }

      editorEl = null; previewEl = null;
      if (s.doc && formMode()) {
        // Reuse the form while it shows this file, so typing is never interrupted by a re-render.
        if (!form || form.name !== s.doc.name || (form.content !== s.doc.content && !form.pending)) form = buildForm(s.doc);
        readEl = form.el;
        if (bodyEl.firstChild !== form.el) { bodyEl.replaceChildren(form.el); form.el.scrollTop = s.scroll.read; }
        return;
      }
      if (s.doc) {
        readEl = h('div', { class: 'fv-read md', html: view.ctx.md(s.doc.content) });
        wireChecks(readEl);
        if (!s.doc.content.trim()) readEl.append(h('div', { class: 'fv-blank' }, 'This file is empty. Press Edit to write something.'));
        bodyEl.replaceChildren(readEl);
        readEl.scrollTop = s.scroll.read;
        return;
      }
      readEl = null;
      if (s.docError) {
        bodyEl.replaceChildren(h('div', { class: 'empty' },
          h('div', { class: 'fv-error' }, s.docError),
          h('div', { class: 'fv-empty-actions' },
            h('button', { class: 'btn', onclick: () => refresh({ reloadDoc: true }) }, 'Try again'))));
      } else if (s.docLoading || !s.files) {
        bodyEl.replaceChildren(h('div', { class: 'empty' }, s.listError ? 'Could not load this folder.' : 'Loading…'));
      } else if (!s.files.length) {
        const spec = view.ctx.view || view.ctx.panel;
        bodyEl.replaceChildren(h('div', { class: 'empty' },
          h('div', { class: 'big' }, (window.NorthstarIcons ? window.NorthstarIcons.get('news') : '')),
          h('div', null, 'No files yet.'),
          h('div', { class: 'fv-empty-sub' }, `Markdown files in ${spec.path || 'this folder'}/ will show up here.`),
          h('div', { class: 'fv-empty-actions' },
            h('button', { class: 'btn', onclick: () => openNewForm() }, '+ New file'))));
      } else {
        bodyEl.replaceChildren(h('div', { class: 'empty' }, 'Select a file.'));
      }
    }

    function renderDoc() { renderHead(); renderNotices(); renderBody(); }

    renderAll();
    return view;
  }
})();

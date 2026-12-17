// starship/pages/work.js - Northstar Plan: tasks from Canvas, syllabi and quick add, deadlines,
// AI agents that offer to help with a task, and focus mode (timer or stopwatch).
// Data: ctx.api.work (work.js). Page contract: main/starship/README.md (build once, patch).
(function () {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const DAY = 86400000;
  const VIEWS = [
    { id: 'today', label: 'Today' },
    { id: 'upcoming', label: 'Upcoming' },
    { id: 'course', label: 'By course' },
    { id: 'all', label: 'All open' },
    { id: 'done', label: 'Done' },
  ];
  const AGENT_BUTTON = { research: 'Research it', outline: 'Draft an outline', email: 'Draft the email', study: 'Make a study plan', steps: 'Break it into steps', apply: 'Prepare the application' };
  const AGENT_NAME = { research: 'Research agent', outline: 'Writing agent', email: 'Email agent', study: 'Study planner', steps: 'Planner', apply: 'Application agent' };
  const ICON = {
    check: ['M5 12.5l4.5 4.5L19 7.5'],
    plus: ['M12 5v14', 'M5 12h14'],
    play: ['M8 5.5v13l10.5-6.5z'],
    pause: ['M8 5v14', 'M16 5v14'],
    stop: ['M6.5 6.5h11v11h-11z'],
    file: ['M7 3h7l4 4v14H7z', 'M14 3v4h4'],
    link: ['M10 14a4.5 4.5 0 006.4 0l3-3a4.5 4.5 0 00-6.4-6.4l-1 1', 'M14 10a4.5 4.5 0 00-6.4 0l-3 3a4.5 4.5 0 006.4 6.4l1-1'],
    spark: ['M12 3l1.9 5.3L19 10l-5.1 1.7L12 17l-1.9-5.3L5 10l5.1-1.7z'],
    trash: ['M5 7h14', 'M10 7V4.5h4V7', 'M7 7l1 13h8l1-13'],
    refresh: ['M19 12a7 7 0 11-2.05-4.95', 'M19 5v4h-4'],
    canvas: ['M4 12a8 8 0 1016 0 8 8 0 00-16 0z', 'M12 4v3M12 17v3M4 12h3M17 12h3'],
    clock: ['M12 21a9 9 0 100-18 9 9 0 000 18z', 'M12 7v5.2l3.2 2'],
    x: ['M6 6l12 12', 'M18 6L6 18'],
    minimize: ['M5 15h14'],
    user: ['M12 12a4 4 0 100-8 4 4 0 000 8z', 'M4.5 20.5c1.2-3.6 4-5.5 7.5-5.5s6.3 1.9 7.5 5.5'],
    back: ['M19 12H5', 'M11 6l-6 6 6 6'],
    linkedin: ['M4 4h16v16H4z', 'M8 10.5V16', 'M8 7.6v.1', 'M11.5 16v-5.5', 'M11.5 13c0-1.6 1-2.6 2.3-2.6s2.2.9 2.2 2.6V16'],
    arrow: ['M5 12h14', 'M13 6l6 6-6 6'],
    chevron: ['M6 9l6 6 6-6'],
  };
  function svg(name) {
    const s = document.createElementNS(NS, 'svg');
    [['viewBox', '0 0 24 24'], ['width', '1em'], ['height', '1em'], ['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '1.6'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round'], ['aria-hidden', 'true']].forEach(([k, v]) => s.setAttribute(k, v));
    (ICON[name] || ICON.spark).forEach((d) => { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); s.append(p); });
    return s;
  }
  const clean = (err, fallback) => String((err && err.message) || fallback || 'Something went wrong.').replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/, '');
  const pad = (n) => String(n).padStart(2, '0');
  const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
  const dueDate = (t) => (!t.due ? null : isDay(t.due) ? new Date(`${t.due}T23:59:00`) : new Date(t.due));
  const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
  const dayDiff = (d) => Math.round((startOfDay(d) - startOfDay(new Date())) / DAY);
  function dueLabel(t) {
    const d = dueDate(t);
    if (!d) return { text: 'No due date', tone: 'none' };
    const diff = dayDiff(d);
    const time = isDay(t.due) ? '' : ` ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
    if (!t.done && d < new Date()) return { text: `Overdue · ${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}${time}`, tone: 'over' };
    if (diff === 0) return { text: `Due today${time}`, tone: 'soon' };
    if (diff === 1) return { text: `Due tomorrow${time}`, tone: 'soon' };
    if (diff < 7) return { text: `Due ${d.toLocaleDateString(undefined, { weekday: 'long' })}${time}`, tone: diff < 3 ? 'soon' : 'week' };
    return { text: `Due ${d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}${time}`, tone: 'later' };
  }
  const clockText = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); const h = Math.floor(s / 3600); return h ? `${h}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}` : `${pad(Math.floor(s / 60))}:${pad(s % 60)}`; };
  const minutesText = (ms) => { const m = Math.max(1, Math.round(ms / 60000)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`; };
  function markdown(text) {
    const box = document.createElement('div');
    box.className = 'ss-work-md';
    try {
      const html = window.marked ? window.marked.parse(String(text || ''), { gfm: true, breaks: true }) : '';
      box.innerHTML = window.DOMPurify ? window.DOMPurify.sanitize(html) : '';
      box.querySelectorAll('a[href]').forEach((a) => { if (!/^https?:/i.test(a.getAttribute('href') || '')) a.removeAttribute('href'); a.target = '_blank'; a.rel = 'noreferrer'; });
    } catch (err) { box.textContent = String(text || ''); }
    if (!box.innerHTML) box.textContent = String(text || '');
    return box;
  }

  function build(ctx) {
    const h = ctx.h;
    const store = ctx.store;
    const api = ctx.api && ctx.api.work;
    store.view = VIEWS.some((v) => v.id === store.view) ? store.view : 'today';
    store.open = store.open || {};
    store.data = store.data || { tasks: [], canvas: {} };

    // ---------- header ----------
    const canvasBtn = h('button', { type: 'button', class: 'ss-btn ss-work-canvas', onclick: () => openCanvas() });
    const focusPill = h('button', { type: 'button', class: 'ss-work-focuspill', hidden: true, onclick: () => { if (store.focus) { store.focus.open = true; paintFocus(); } } });
    const head = h('header', { class: 'ss-work-head' },
      h('div', null, h('div', { class: 'ss-eyebrow' }, 'Tasks and deadlines'), h('h1', { class: 'ss-h1' }, 'Plan')),
      h('div', { class: 'ss-work-head-side' }, focusPill, canvasBtn,
        h('button', { type: 'button', class: 'ss-btn', onclick: () => importSyllabus() }, svg('file'), 'Import syllabus'),
        h('button', { type: 'button', class: 'ss-btn ss-btn-solid', onclick: () => startFocusFor(null) }, svg('clock'), 'Focus')));

    // ---------- quick add ----------
    const addInput = h('input', { type: 'text', class: 'ss-work-add-input', maxlength: '4000', 'aria-label': 'Tell Northstar what to add or change',
      placeholder: 'Tell Northstar: PS9 due Thu 11:59pm for MATH 53, and my midterm is Dec 3' });
    const proposalEl = h('div', { class: 'ss-work-proposal', hidden: true, 'aria-live': 'polite' });
    const addNote = h('div', { class: 'ss-work-add-note', 'aria-live': 'polite' });
    const addForm = h('form', { class: 'ss-work-add', onsubmit: (e) => { e.preventDefault(); quickAdd(); } },
      h('span', { class: 'ss-work-add-mark' }, svg('spark')), addInput,
      h('button', { type: 'submit', class: 'ss-work-add-btn' }, 'Send'));
    const addRow = h('div', { class: 'ss-work-addrow' }, addForm,
      h('button', { type: 'button', class: 'ss-btn ss-work-newbtn', onclick: () => openNewTask() }, svg('plus'), 'New task'));

    // ---------- tabs and list ----------
    const tabEls = {};
    const tabs = h('nav', { class: 'ss-work-tabs', 'aria-label': 'Task views' }, VIEWS.map((v) => {
      const count = h('span', { class: 'ss-work-tab-count' });
      const b = h('button', { type: 'button', class: 'ss-work-tab', onclick: () => { store.view = v.id; paint(); } }, v.label, count);
      tabEls[v.id] = { b, count };
      return b;
    }));
    const listEl = h('div', { class: 'ss-work-list' });
    const setupEl = h('section', { class: 'ss-work-setup', 'aria-label': 'Work profile' });
    const mainEl = h('div', { class: 'ss-work-main' }, head, addRow, addNote, proposalEl, setupEl, tabs, listEl);
    const profileEl = h('div', { class: 'ss-work-profile', hidden: true });
    const root = h('div', { class: 'ss-work' }, mainEl, profileEl);

    // ---------- work profile: the card above the tasks, and its page ----------
    function profileSteps() {
      const p = store.data.profile || {};
      const c = store.data.canvas || {};
      return [
        { id: 'resume', label: 'Resume', done: !!p.resume },
        { id: 'syllabus', label: 'Syllabi', done: !!(p.syllabi && p.syllabi.length) },
        { id: 'canvas', label: 'Canvas', done: !!c.connected },
        { id: 'linkedin', label: 'LinkedIn', done: !!p.linkedin },
      ];
    }
    function paintSetup() {
      const steps = profileSteps();
      const done = steps.filter((x) => x.done).length;
      const complete = done === steps.length;
      setupEl.classList.toggle('is-complete', complete);
      setupEl.replaceChildren(
        h('div', { class: 'ss-work-setup-text' },
          h('div', { class: 'ss-work-setup-head' }, svg('user'), h('span', null, complete ? 'Work profile' : 'Set up your work profile'), h('em', null, `${done} of ${steps.length}`)),
          complete ? null : h('p', null, 'Your resume, syllabi, Canvas and LinkedIn help Northstar\'s agents and Search fit you.'),
          h('div', { class: 'ss-work-setup-steps' }, steps.map((x) => h('span', { class: `ss-work-setup-step${x.done ? ' is-done' : ''}` }, h('i', null, x.done ? svg('check') : null), x.label)))),
        h('button', { type: 'button', class: `ss-btn${complete ? '' : ' ss-btn-solid'} ss-work-setup-open`, onclick: () => showProfile(true) }, complete ? 'Edit' : 'Set up', svg('arrow')));
    }
    function showProfile(on) {
      store.page = on ? 'profile' : 'tasks';
      mainEl.hidden = !!on; profileEl.hidden = !on;
      if (on) paintProfile();
      const scroller = root.closest('.ss-scroll, .ss-main, main') || document.scrollingElement;
      try { if (scroller) scroller.scrollTop = 0; } catch (err) { /* fine */ }
    }
    function paintProfile() {
      if (profileEl.hidden) return;
      const p = store.data.profile || {};
      const c = store.data.canvas || {};
      // Every card has the same frame: head, one-line description, body (fills the card), message, actions at the bottom.
      // The grid gives all four cards the same height, so the body is the only part that varies.
      const card = (icon, title, done, text, body, actions, msg) => h('section', { class: `ss-work-pcard${done ? ' is-done' : ''}` },
        h('div', { class: 'ss-work-pcard-head' }, h('span', { class: 'ss-work-pcard-icon' }, svg(icon)), h('h2', { class: 'ss-work-pcard-name' }, title),
          h('span', { class: 'ss-work-pcard-state' }, done ? svg('check') : null, done ? 'Done' : 'Not set')),
        h('p', { class: 'ss-work-pcard-text' }, text),
        h('div', { class: 'ss-work-pcard-body' }, body || null),
        msg || null,
        h('div', { class: 'ss-work-actions ss-work-pcard-actions' }, ...actions));
      const empty = (text) => h('div', { class: 'ss-work-pempty' }, text);

      // resume
      const resumeMsg = h('p', { class: 'ss-work-modal-msg', 'aria-live': 'polite' });
      const pickResume = (btn) => {
        btn.disabled = true; resumeMsg.textContent = 'Reading your resume…';
        api.resumePick().then((r) => { if (r && r.canceled) { resumeMsg.textContent = ''; btn.disabled = false; return; } return load(); })
          .catch((err) => { resumeMsg.textContent = clean(err); btn.disabled = false; });
      };
      const resumeText = 'AI reads it so agents can draft applications in your voice and Search can match internships to your background.';
      let resumeCard;
      if (p.resume) {
        const replace = h('button', { type: 'button', class: 'ss-btn' }, svg('file'), 'Replace');
        replace.addEventListener('click', () => pickResume(replace));
        // What AI read opens in a pop-up, so the card never changes size.
        const readBtn = h('button', { type: 'button', class: 'ss-btn ss-btn-solid', 'aria-haspopup': 'dialog' }, svg('spark'), 'What AI read');
        readBtn.addEventListener('click', () => openResumeRead(readBtn));
        resumeCard = card('file', 'Resume', true, resumeText,
          h('div', { class: 'ss-work-pfile' }, svg('file'), h('span', null, p.resume.file), h('em', null, `Added ${new Date(p.resume.addedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`)),
          [readBtn, replace, h('button', { type: 'button', class: 'ss-btn ss-work-danger', onclick: () => api.resumeRemove().then(load).catch((err) => ctx.toast(clean(err))) }, svg('trash'), 'Remove')],
          resumeMsg);
      } else {
        const up = h('button', { type: 'button', class: 'ss-btn ss-btn-solid' }, svg('plus'), 'Upload resume');
        up.addEventListener('click', () => pickResume(up));
        resumeCard = card('file', 'Resume', false, resumeText, empty('No resume yet. PDF or Word.'), [up], resumeMsg);
      }

      // syllabi
      const syl = p.syllabi || [];
      const sylCard = card('file', 'Syllabi', syl.length > 0,
        'Import each course syllabus. AI finds every deadline and adds it to your tasks.',
        syl.length ? h('ul', { class: 'ss-work-plist' }, syl.map((x) => h('li', null, h('b', null, x.course || x.name), h('span', null, `${x.name} · ${x.count} deadline${x.count === 1 ? '' : 's'}, ${x.done} done`)))) : empty('No syllabi yet.'),
        [h('button', { type: 'button', class: `ss-btn${syl.length ? '' : ' ss-btn-solid'}`, onclick: () => importSyllabus() }, svg('plus'), syl.length ? 'Import another' : 'Import syllabus')]);

      // canvas
      const canvasCard = card('canvas', 'Canvas', !!c.connected,
        'Your Canvas calendar feed brings in assignments and due dates by themselves, every 3 hours.',
        c.connected
          ? h('div', { class: 'ss-work-pfile' }, svg('canvas'), h('span', null, c.host || 'Canvas'), c.lastSync ? h('em', null, `Synced ${new Date(c.lastSync).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`) : null)
          : empty('Not connected.'),
        [h('button', { type: 'button', class: `ss-btn${c.connected ? '' : ' ss-btn-solid'}`, onclick: () => openCanvas() }, svg('canvas'), c.connected ? 'Manage' : 'Connect Canvas')],
        c.error ? h('p', { class: 'ss-work-modal-msg' }, c.error) : null);

      // linkedin
      const liInput = h('input', { type: 'url', class: 'ss-work-in', maxlength: '300', placeholder: 'linkedin.com/in/your-name', 'aria-label': 'LinkedIn profile link', value: p.linkedin || '' });
      const liMsg = h('p', { class: 'ss-work-modal-msg', 'aria-live': 'polite' });
      const liSave = h('button', { type: 'button', class: `ss-btn${p.linkedin ? '' : ' ss-btn-solid'}` }, p.linkedin ? 'Update' : 'Save');
      const saveLi = () => { liSave.disabled = true; liMsg.textContent = ''; api.linkedinSet(liInput.value).then(() => load()).catch((err) => { liMsg.textContent = clean(err); liSave.disabled = false; }); };
      liSave.addEventListener('click', saveLi);
      liInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveLi(); });
      const liCard = card('linkedin', 'LinkedIn', !!p.linkedin,
        'Your profile link, for agents to add to applications and outreach. Northstar never reads or posts to LinkedIn.',
        p.linkedin
          ? h('button', { type: 'button', class: 'ss-work-pfile ss-work-plink', onclick: () => { if (ctx.api.openExternal) ctx.api.openExternal(p.linkedin); } }, svg('link'), h('span', null, p.linkedin.replace(/^https:\/\/(www\.)?/, '')))
          : empty('No link yet.'),
        [h('div', { class: 'ss-work-pinline' }, liInput, liSave,
          p.linkedin ? h('button', { type: 'button', class: 'ss-btn ss-work-danger', onclick: () => api.linkedinSet('').then(load).catch((err) => ctx.toast(clean(err))) }, 'Remove') : null)],
        liMsg);

      const steps = profileSteps();
      const done = steps.filter((x) => x.done).length;
      profileEl.replaceChildren(
        h('button', { type: 'button', class: 'ss-work-back', onclick: () => showProfile(false) }, svg('back'), 'Plan'),
        h('header', { class: 'ss-work-head' },
          h('div', null, h('div', { class: 'ss-eyebrow' }, 'Work profile'), h('h1', { class: 'ss-h1' }, 'Your work profile')),
          h('div', { class: 'ss-work-pprogress' }, h('span', null, `${done} of ${steps.length} set up`), h('div', { class: 'ss-work-bar' }, h('i', { style: `width:${(done / steps.length) * 100}%` })))),
        h('div', { class: 'ss-work-pgrid' }, resumeCard, sylCard, canvasCard, liCard),
        h('p', { class: 'ss-work-modal-fine ss-work-pfoot' }, 'Stored only on this Mac. Northstar\'s agents and Search use it when it helps, through your own AI account.'));
    }

    // ---------- data ----------
    function load() {
      if (!api) { listEl.replaceChildren(h('div', { class: 'ss-work-none' }, 'Plan is not available in this build.')); return Promise.resolve(); }
      return api.list().then((d) => { store.data = d || { tasks: [], canvas: {} }; paint(); }).catch((err) => { listEl.replaceChildren(h('div', { class: 'ss-work-none' }, clean(err))); });
    }
    // The chat box: AI reads what was typed and proposes tasks to add and changes to make.
    // A single new task is added straight away; anything more is shown for confirmation.
    function quickAdd() {
      const text = addInput.value.trim();
      if (!text || store.adding) return;
      store.adding = true; addInput.readOnly = true; addNote.textContent = 'Northstar is reading that…'; proposalEl.hidden = true;
      api.chat(text).then((p) => {
        if (p.add.length === 1 && !p.update.length) {
          return api.addMany(p.add.map((a) => ({ ...a, source: { type: 'manual', ref: '', label: 'Added by you' } }))).then(() => {
            addInput.value = ''; const a = p.add[0];
            addNote.textContent = `Added "${a.title}"${a.due ? `, ${dueLabel(a).text.toLowerCase()}` : ''}.`;
          });
        }
        if (!p.add.length && !p.update.length) { addNote.textContent = p.reply; return null; }
        addNote.textContent = '';
        showProposal(p, text);
        return null;
      }).catch((err) => { addNote.textContent = clean(err, 'That could not be read. Try again, or use New task.'); })
        .then(() => { store.adding = false; addInput.readOnly = false; addInput.focus(); setTimeout(() => { if (!store.adding && proposalEl.hidden) addNote.textContent = ''; }, 8000); });
    }
    function showProposal(p) {
      const adds = p.add.map((a) => { const box = h('input', { type: 'checkbox', checked: true, 'aria-label': `Add ${a.title}` }); return { a, box,
        el: h('label', { class: 'ss-work-prop-row' }, box, h('span', { class: 'ss-work-prop-tag' }, 'Add'), h('span', { class: 'ss-work-prop-title' }, a.title),
          a.course ? h('span', { class: 'ss-work-course' }, a.course) : h('span'), h('span', { class: 'ss-work-prop-when' }, a.due ? dueLabel(a).text : 'No due date')) }; });
      const describe = (c) => [c.done === true ? 'mark done' : c.done === false ? 'mark not done' : '', c.due ? `due ${dueLabel({ due: c.due }).text.replace(/^Due /, '').toLowerCase()}` : '', c.title ? `rename to "${c.title}"` : '', c.priority ? `${c.priority} priority` : ''].filter(Boolean).join(', ');
      const ups = p.update.map((u) => { const box = h('input', { type: 'checkbox', checked: true, 'aria-label': `Change ${u.title}` }); return { u, box,
        el: h('label', { class: 'ss-work-prop-row' }, box, h('span', { class: 'ss-work-prop-tag is-change' }, 'Change'), h('span', { class: 'ss-work-prop-title' }, u.title),
          u.course ? h('span', { class: 'ss-work-course' }, u.course) : h('span'), h('span', { class: 'ss-work-prop-when' }, describe(u.changes))) }; });
      const apply = h('button', { type: 'button', class: 'ss-btn ss-btn-solid' }, 'Apply');
      const sync = () => { const n = [...adds, ...ups].filter((r) => r.box.checked).length; apply.textContent = n ? `Apply ${n} change${n === 1 ? '' : 's'}` : 'Apply'; apply.disabled = !n; };
      [...adds, ...ups].forEach((r) => r.box.addEventListener('change', sync)); sync();
      apply.addEventListener('click', () => {
        apply.disabled = true;
        const toAdd = adds.filter((r) => r.box.checked).map((r) => ({ ...r.a, source: { type: 'manual', ref: '', label: 'Added by you' } }));
        const toChange = ups.filter((r) => r.box.checked);
        Promise.resolve(toAdd.length ? api.addMany(toAdd) : null)
          .then(() => Promise.all(toChange.map((r) => api.update(r.u.id, r.u.changes))))
          .then(() => { proposalEl.hidden = true; addInput.value = ''; ctx.toast(`Done: ${toAdd.length} added, ${toChange.length} changed.`); })
          .catch((err) => { apply.disabled = false; ctx.toast(clean(err)); });
      });
      proposalEl.replaceChildren(
        h('div', { class: 'ss-work-prop-head' }, svg('spark'), h('span', null, p.reply)),
        h('div', { class: 'ss-work-prop-list' }, [...adds, ...ups].map((r) => r.el)),
        h('div', { class: 'ss-work-actions' }, apply, h('button', { type: 'button', class: 'ss-btn', onclick: () => { proposalEl.hidden = true; } }, 'Cancel')));
      proposalEl.hidden = false;
    }
    // The manual form: add a task with every field by hand, no AI involved.
    function openNewTask() {
      const courses = [...new Set(tasks().map((t) => t.course).filter(Boolean))].sort();
      const listId = `ss-work-courses-${Date.now()}`;
      const title = h('input', { type: 'text', class: 'ss-work-in', maxlength: '300', placeholder: 'What needs doing?', 'aria-label': 'Title' });
      const date = h('input', { type: 'date', class: 'ss-work-in', 'aria-label': 'Due date' });
      const time = h('input', { type: 'time', class: 'ss-work-in', 'aria-label': 'Due time' });
      const course = h('input', { type: 'text', class: 'ss-work-in', maxlength: '80', list: listId, placeholder: 'e.g. MATH 53', 'aria-label': 'Course' });
      const prio = h('select', { class: 'ss-work-in', 'aria-label': 'Priority' }, ['normal', 'high', 'low'].map((p) => h('option', { value: p }, p[0].toUpperCase() + p.slice(1))));
      const notes = h('textarea', { class: 'ss-work-in ss-work-notes', rows: '3', maxlength: '8000', placeholder: 'Notes (optional)', 'aria-label': 'Notes' });
      const save = h('button', { type: 'button', class: 'ss-btn ss-btn-solid', disabled: true }, 'Add task');
      title.addEventListener('input', () => { save.disabled = !title.value.trim(); });
      const panel = h('div', { class: 'ss-panel ss-work-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'New task' },
        h('div', { class: 'ss-eyebrow' }, 'New task'), h('h2', { class: 'ss-work-modal-title' }, 'Add a task'),
        h('datalist', { id: listId }, courses.map((c) => h('option', { value: c }))),
        h('div', { class: 'ss-work-fields' },
          h('label', { class: 'ss-work-field ss-work-field-wide' }, h('span', null, 'Title'), title),
          h('label', { class: 'ss-work-field' }, h('span', null, 'Due date'), date),
          h('label', { class: 'ss-work-field' }, h('span', null, 'Time (optional)'), time),
          h('label', { class: 'ss-work-field' }, h('span', null, 'Course'), course),
          h('label', { class: 'ss-work-field' }, h('span', null, 'Priority'), prio),
          h('label', { class: 'ss-work-field ss-work-field-wide' }, h('span', null, 'Notes'), notes)),
        h('div', { class: 'ss-work-actions' }, save, h('button', { type: 'button', class: 'ss-btn', onclick: () => close() }, 'Cancel')));
      save.addEventListener('click', () => {
        let due = '';
        if (date.value) { if (time.value) { const [hh, mm] = time.value.split(':').map(Number); const x = new Date(`${date.value}T00:00:00`); x.setHours(hh, mm, 0, 0); due = x.toISOString(); } else due = date.value; }
        save.disabled = true;
        api.add({ title: title.value.trim(), due, course: course.value.trim(), priority: prio.value, notes: notes.value })
          .then((t) => { close(); ctx.toast(`Added "${t.title}".`); })
          .catch((err) => { save.disabled = false; ctx.toast(clean(err)); });
      });
      const close = modal(panel);
      setTimeout(() => title.focus(), 30);
    }
    const tasks = () => (store.data.tasks || []);
    const children = (id) => tasks().filter((t) => t.parent === id);
    const byDue = (a, b) => { const da = dueDate(a); const db = dueDate(b); if (!da && !db) return (b.createdAt || 0) - (a.createdAt || 0); if (!da) return 1; if (!db) return -1; return da - db; };
    function inView(v) {
      const open = tasks().filter((t) => !t.done && !t.parent);
      const now = new Date();
      if (v === 'today') return open.filter((t) => { const d = dueDate(t); return d && (d < now || dayDiff(d) <= 0); }).sort(byDue);
      if (v === 'upcoming') return open.filter((t) => { const d = dueDate(t); return d && d >= now && dayDiff(d) <= 14; }).sort(byDue);
      if (v === 'all' || v === 'course') return open.sort(byDue);
      if (v === 'done') return tasks().filter((t) => t.done && !t.parent).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0)).slice(0, 100);
      return [];
    }

    // ---------- one task ----------
    function toggleDone(t) { api.update(t.id, { done: !t.done }).then((x) => { if (x.done) ctx.toast(`Done: ${x.title}`); }).catch((err) => ctx.toast(clean(err))); }
    function taskRow(t) {
      const due = dueLabel(t);
      const isOpen = !!store.open[t.id];
      const help = t.help || {};
      const subs = children(t.id);
      const subsDone = subs.filter((s) => s.done).length;
      const row = h('div', { class: `ss-work-task${t.done ? ' is-done' : ''}${isOpen ? ' is-open' : ''}${t.priority === 'high' ? ' is-high' : ''}` },
        h('div', { class: 'ss-work-task-row' },
          h('button', { type: 'button', class: 'ss-work-check', 'aria-label': t.done ? 'Mark not done' : 'Mark done', 'aria-pressed': String(!!t.done), onclick: () => toggleDone(t) }, t.done ? svg('check') : null),
          h('button', { type: 'button', class: 'ss-work-task-main', 'aria-expanded': String(isOpen), onclick: () => { store.open[t.id] = !isOpen; paint(); } },
            h('span', { class: 'ss-work-task-title' }, t.title),
            h('span', { class: 'ss-work-task-meta' },
              h('span', { class: `ss-work-due ss-work-due-${due.tone}` }, due.text),
              t.course ? h('span', { class: 'ss-work-course' }, t.course) : null,
              t.weight ? h('span', { class: 'ss-work-weight' }, t.weight) : null,
              subs.length ? h('span', { class: 'ss-work-subs' }, `${subsDone}/${subs.length} steps`) : null,
              t.focusMs ? h('span', { class: 'ss-work-focused' }, svg('clock'), minutesText(t.focusMs)) : null,
              t.source && t.source.type !== 'manual' ? h('span', { class: 'ss-work-src' }, t.source.label || t.source.type) : null)),
          !t.done && help.state === 'offer' ? h('button', { type: 'button', class: 'ss-work-helpchip', onclick: () => { store.open[t.id] = true; paint(); } }, svg('spark'), 'Northstar can help') : null,
          !t.done && help.state === 'running' ? h('span', { class: 'ss-work-helpchip is-busy' }, svg('spark'), 'Working') : null,
          !t.done && help.state === 'done' ? h('button', { type: 'button', class: 'ss-work-helpchip is-ready', onclick: () => { store.open[t.id] = true; paint(); } }, svg('spark'), 'Help ready') : null,
          !t.done ? h('button', { type: 'button', class: 'ss-work-play', title: 'Focus on this task', 'aria-label': `Focus on ${t.title}`, onclick: () => startFocusFor(t.id) }, svg('play')) : null));
      if (isOpen) row.append(detail(t, subs));
      return row;
    }

    function detail(t, subs) {
      const title = h('input', { type: 'text', class: 'ss-work-in', value: t.title, maxlength: '300', 'aria-label': 'Title' });
      const d = dueDate(t);
      const date = h('input', { type: 'date', class: 'ss-work-in', value: d ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` : '', 'aria-label': 'Due date' });
      const time = h('input', { type: 'time', class: 'ss-work-in', value: d && !isDay(t.due) ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : '', 'aria-label': 'Due time' });
      const course = h('input', { type: 'text', class: 'ss-work-in', value: t.course || '', maxlength: '80', placeholder: 'e.g. MATH 53', 'aria-label': 'Course' });
      const prio = h('select', { class: 'ss-work-in', 'aria-label': 'Priority' }, ['high', 'normal', 'low'].map((p) => h('option', { value: p, selected: (t.priority || 'normal') === p }, p[0].toUpperCase() + p.slice(1))));
      const notes = h('textarea', { class: 'ss-work-in ss-work-notes', rows: '3', maxlength: '8000', placeholder: 'Notes', 'aria-label': 'Notes' });
      notes.value = t.notes || '';
      const save = () => {
        let due = '';
        if (date.value) {
          if (time.value) { const [hh, mm] = time.value.split(':').map(Number); const x = new Date(`${date.value}T00:00:00`); x.setHours(hh, mm, 0, 0); due = x.toISOString(); } else due = date.value;
        }
        api.update(t.id, { title: title.value, due, course: course.value, priority: prio.value, notes: notes.value })
          .then(() => ctx.toast('Task saved.')).catch((err) => ctx.toast(clean(err)));
      };
      const box = h('div', { class: 'ss-work-detail' },
        h('div', { class: 'ss-work-fields' },
          h('label', { class: 'ss-work-field ss-work-field-wide' }, h('span', null, 'Title'), title),
          h('label', { class: 'ss-work-field' }, h('span', null, 'Due date'), date),
          h('label', { class: 'ss-work-field' }, h('span', null, 'Time'), time),
          h('label', { class: 'ss-work-field' }, h('span', null, 'Course'), course),
          h('label', { class: 'ss-work-field' }, h('span', null, 'Priority'), prio),
          h('label', { class: 'ss-work-field ss-work-field-wide' }, h('span', null, 'Notes'), notes)),
        h('div', { class: 'ss-work-actions' },
          h('button', { type: 'button', class: 'ss-btn ss-btn-solid', onclick: save }, 'Save'),
          h('button', { type: 'button', class: 'ss-btn', onclick: () => startFocusFor(t.id) }, svg('play'), 'Focus'),
          t.source && t.source.url ? h('a', { class: 'ss-btn', href: t.source.url, target: '_blank', rel: 'noreferrer' }, svg('link'), 'Open in Canvas') : null,
          h('span', { class: 'ss-work-gap' }),
          h('button', { type: 'button', class: 'ss-btn ss-work-danger', onclick: () => {
            if (store.confirmDelete !== t.id) { store.confirmDelete = t.id; ctx.toast('Press Delete again to remove this task.'); setTimeout(() => { if (store.confirmDelete === t.id) store.confirmDelete = null; }, 4000); return; }
            store.confirmDelete = null; api.remove(t.id).then(() => ctx.toast('Task deleted.')).catch((err) => ctx.toast(clean(err)));
          } }, svg('trash'), 'Delete')));
      if (subs.length) {
        box.append(h('div', { class: 'ss-work-steps' }, h('div', { class: 'ss-work-label' }, 'Steps'),
          subs.slice().sort(byDue).map((s) => h('div', { class: `ss-work-step${s.done ? ' is-done' : ''}` },
            h('button', { type: 'button', class: 'ss-work-check ss-work-check-sm', 'aria-label': s.done ? 'Mark not done' : 'Mark done', onclick: () => toggleDone(s) }, s.done ? svg('check') : null),
            h('span', { class: 'ss-work-step-title' }, s.title),
            s.due ? h('span', { class: `ss-work-due ss-work-due-${dueLabel(s).tone}` }, dueLabel(s).text) : null))));
      }
      if (!t.done) box.append(helpPanel(t));
      return box;
    }

    function runHelp(t, note, agent) {
      store.open[t.id] = true;
      api.help(t.id, note || '', agent || '').then(() => ctx.toast(`Help is ready for "${t.title}".`)).catch((err) => ctx.toast(clean(err)));
    }
    function helpPanel(t) {
      const help = t.help || {};
      const head = (label) => h('div', { class: 'ss-work-help-head' }, svg('spark'), h('b', null, label));
      if (help.state === 'offer') {
        const note = h('input', { type: 'text', class: 'ss-work-in', maxlength: '1000', placeholder: 'Anything the agent should know? (optional)', 'aria-label': 'Note for the agent' });
        return h('div', { class: 'ss-work-help' }, head(`${AGENT_NAME[help.agent] || 'Northstar'} can help`),
          h('p', { class: 'ss-work-help-text' }, help.offer),
          note,
          h('div', { class: 'ss-work-actions' },
            h('button', { type: 'button', class: 'ss-btn ss-btn-solid', onclick: () => runHelp(t, note.value) }, svg('spark'), AGENT_BUTTON[help.agent] || 'Help me'),
            h('button', { type: 'button', class: 'ss-btn', onclick: () => api.helpDecline(t.id).catch((err) => ctx.toast(clean(err))) }, 'No thanks')),
          h('p', { class: 'ss-work-help-fine' }, 'The agent prepares material for you to review. Nothing is submitted or sent.'));
      }
      if (help.state === 'running') return h('div', { class: 'ss-work-help' }, head(`${AGENT_NAME[help.agent] || 'Northstar'} is working`), h('p', { class: 'ss-work-help-text ss-work-pulse' }, 'This can take a minute or two. You can keep working.'));
      if (help.state === 'checking' || help.state === 'new') return h('div', { class: 'ss-work-help ss-work-help-quiet' }, head('Northstar is reading this task'));
      if (help.state === 'failed') return h('div', { class: 'ss-work-help' }, head('That did not work'), h('p', { class: 'ss-work-help-text' }, help.error || 'Try again.'),
        h('div', { class: 'ss-work-actions' }, h('button', { type: 'button', class: 'ss-btn', onclick: () => runHelp(t, '', help.agent) }, svg('refresh'), 'Try again')));
      if (help.state === 'done') {
        return h('div', { class: 'ss-work-help ss-work-help-done' }, head(`From the ${AGENT_NAME[help.agent] || 'agent'}`),
          help.steps ? h('p', { class: 'ss-work-help-text' }, `Added ${help.steps} steps to this task.`) : null,
          help.markdown ? markdown(help.markdown) : null,
          h('div', { class: 'ss-work-actions' },
            help.markdown ? h('button', { type: 'button', class: 'ss-btn', onclick: () => { navigator.clipboard.writeText(help.markdown).then(() => ctx.toast('Copied.'), () => ctx.toast('Could not copy.')); } }, 'Copy') : null,
            h('button', { type: 'button', class: 'ss-btn', onclick: () => runHelp(t, '', help.agent) }, svg('refresh'), 'Run again')));
      }
      // none / declined: any agent, by hand
      const pick = h('select', { class: 'ss-work-in ss-work-agentpick', 'aria-label': 'Choose an agent' }, Object.keys(AGENT_NAME).map((k) => h('option', { value: k }, AGENT_NAME[k])));
      return h('div', { class: 'ss-work-help ss-work-help-quiet' }, head('Ask an agent'),
        h('div', { class: 'ss-work-actions' }, pick, h('button', { type: 'button', class: 'ss-btn', onclick: () => runHelp(t, '', pick.value) }, svg('spark'), 'Run')));
    }

    // ---------- painting ----------
    function paintHead() {
      const c = store.data.canvas || {};
      canvasBtn.replaceChildren(svg('canvas'), c.connected ? 'Canvas' : 'Connect Canvas', c.connected ? h('i', { class: 'ss-work-dot' + (c.error ? ' is-bad' : '') }) : null);
      canvasBtn.title = c.connected ? (c.error || `Synced ${c.lastSync ? new Date(c.lastSync).toLocaleString() : 'not yet'}`) : 'Import your assignments from Canvas';
    }
    function paint() {
      paintHead();
      paintSetup();
      paintProfile();
      VIEWS.forEach((v) => {
        const n = ['course', 'done'].includes(v.id) ? 0 : inView(v.id).length;
        tabEls[v.id].count.textContent = n ? String(n) : '';
        tabEls[v.id].count.classList.toggle('is-alert', v.id === 'today' && inView('today').some((t) => dueLabel(t).tone === 'over'));
        tabEls[v.id].b.classList.toggle('is-on', store.view === v.id);
        tabEls[v.id].b.setAttribute('aria-pressed', String(store.view === v.id));
      });
      if (!tasks().length) {
        listEl.replaceChildren(h('div', { class: 'ss-work-empty' },
          h('div', { class: 'ss-work-empty-title' }, 'No tasks yet'),
          h('p', null, 'Bring in your assignments from Canvas, import a syllabus, or type a task above.'),
          h('div', { class: 'ss-work-actions ss-work-actions-center' },
            h('button', { type: 'button', class: 'ss-btn ss-btn-solid', onclick: () => openCanvas() }, svg('canvas'), 'Connect Canvas'),
            h('button', { type: 'button', class: 'ss-btn', onclick: () => importSyllabus() }, svg('file'), 'Import syllabus'))));
        return;
      }
      if (store.view === 'course') {
        const groups = new Map();
        for (const t of tasks().filter((x) => !x.parent)) { const k = t.course || 'No course'; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(t); }
        listEl.replaceChildren(...[...groups.entries()].sort((a, b) => (a[0] === 'No course') - (b[0] === 'No course') || a[0].localeCompare(b[0])).map(([name, list]) => {
          const done = list.filter((t) => t.done).length;
          const open = list.filter((t) => !t.done).sort(byDue);
          return h('section', { class: 'ss-work-group' },
            h('div', { class: 'ss-work-group-head' }, h('h2', { class: 'ss-work-group-title' }, name),
              h('span', { class: 'ss-work-group-count' }, `${done} of ${list.length} done`),
              h('span', { class: 'ss-work-bar' }, h('i', { style: `width:${list.length ? Math.round((done / list.length) * 100) : 0}%` }))),
            open.length ? open.map(taskRow) : h('div', { class: 'ss-work-none' }, 'Nothing open.'));
        }));
        return;
      }
      const items = inView(store.view);
      if (!items.length) {
        listEl.replaceChildren(h('div', { class: 'ss-work-none' }, { today: 'Nothing due today. Upcoming shows what is next.', upcoming: 'Nothing due in the next two weeks.', all: 'No open tasks.', done: 'Nothing finished yet.' }[store.view]));
        return;
      }
      if (store.view === 'upcoming') {
        const days = new Map();
        items.forEach((t) => { const k = startOfDay(dueDate(t)).getTime(); if (!days.has(k)) days.set(k, []); days.get(k).push(t); });
        listEl.replaceChildren(...[...days.entries()].map(([k, list]) => {
          const d = new Date(k); const diff = dayDiff(d);
          return h('section', { class: 'ss-work-group' }, h('div', { class: 'ss-work-group-head' }, h('h2', { class: 'ss-work-group-title' }, diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' }))), list.map(taskRow));
        }));
        return;
      }
      listEl.replaceChildren(...items.map(taskRow));
    }

    // ---------- dialogs ----------
    function modal(node, onClose) {
      const host = document.querySelector('.ss') || document.body;
      const overlay = h('div', { class: 'ss-work-overlay', onmousedown: (e) => { if (e.target === overlay) close(); } }, node);
      const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
      const watch = new MutationObserver(() => { if (!overlay.isConnected) { const r = document.querySelector('.ss'); if (r) r.append(overlay); else close(); } });
      let closed = false;
      function close() { if (closed) return; closed = true; watch.disconnect(); document.removeEventListener('keydown', key, true); overlay.remove(); if (onClose) onClose(); }
      host.append(overlay); watch.observe(document.body, { childList: true, subtree: true }); document.addEventListener('keydown', key, true);
      return close;
    }
    // What AI read from the resume, in a pop-up rather than inside the card.
    function openResumeRead(opener) {
      const r = (store.data.profile || {}).resume;
      if (!r) return;
      const sm = r.summary || {};
      const block = (label, items) => (items && items.length ? h('div', { class: 'ss-work-pblock' }, h('div', { class: 'ss-work-label' }, label), h('ul', null, items.map((x) => h('li', null, x)))) : null);
      const has = sm.headline || (sm.education || []).length || (sm.experience || []).length || (sm.skills || []).length;
      const panel = h('div', { class: 'ss-panel ss-work-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'What AI read from your resume' },
        h('div', { class: 'ss-eyebrow' }, 'Resume'),
        h('h2', { class: 'ss-work-modal-title' }, 'What AI read from it'),
        h('div', { class: 'ss-work-pfile' }, svg('file'), h('span', null, r.file)),
        h('div', { class: 'ss-work-pread' },
          has ? null : h('p', { class: 'ss-work-modal-text' }, 'AI could not pick out details from this file. Try replacing it with a PDF.'),
          sm.headline ? h('p', { class: 'ss-work-pheadline' }, sm.headline) : null,
          block('Education', sm.education),
          block('Experience', sm.experience),
          sm.skills && sm.skills.length ? h('div', { class: 'ss-work-pblock' }, h('div', { class: 'ss-work-label' }, 'Skills'), h('div', { class: 'ss-work-pchips' }, sm.skills.map((x) => h('span', null, x)))) : null),
        h('div', { class: 'ss-work-actions' }, h('button', { type: 'button', class: 'ss-btn', onclick: () => close() }, 'Close')),
        h('p', { class: 'ss-work-modal-fine' }, 'Agents and Search use this summary. Replace the file to update it.'));
      const close = modal(panel, () => { if (opener && opener.isConnected) opener.focus(); });
      setTimeout(() => { const b = panel.querySelector('.ss-work-actions .ss-btn'); if (b) b.focus(); }, 30);
    }
    function openCanvas() {
      const c = store.data.canvas || {};
      const input = h('input', { type: 'url', class: 'ss-work-in', placeholder: 'https://canvas.example.edu/feeds/calendars/user_….ics', 'aria-label': 'Canvas calendar feed link' });
      const msg = h('p', { class: 'ss-work-modal-msg', 'aria-live': 'polite' });
      let panel = null;
      const busy = (on, text) => { [...panel.querySelectorAll('button, input')].forEach((el) => { el.disabled = on; }); msg.textContent = text || ''; };
      panel = h('div', { class: 'ss-panel ss-work-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Canvas' },
        h('div', { class: 'ss-eyebrow' }, 'Canvas'),
        h('h2', { class: 'ss-work-modal-title' }, c.connected ? 'Canvas is connected' : 'Bring in your Canvas assignments'),
        c.connected
          ? h('p', { class: 'ss-work-modal-text' }, `Assignments and due dates from ${c.host} come in automatically and refresh every 3 hours while Northstar is open.${c.lastSync ? ` Last synced ${new Date(c.lastSync).toLocaleString()}.` : ''}`)
          : h('ol', { class: 'ss-work-modal-steps' },
            h('li', null, 'Open Canvas (bCourses) in your browser and go to Calendar.'),
            h('li', null, 'At the bottom right, click Calendar Feed.'),
            h('li', null, 'Copy the link it shows and paste it here.')),
        c.connected ? null : input,
        msg,
        h('div', { class: 'ss-work-actions' },
          c.connected
            ? h('button', { type: 'button', class: 'ss-btn ss-btn-solid', onclick: () => { busy(true, 'Syncing…'); api.canvasSync().then((r) => { close(); ctx.toast(`Canvas synced: ${r.added} new, ${r.updated} updated.`); }).catch((err) => busy(false, clean(err))); } }, svg('refresh'), 'Sync now')
            : h('button', { type: 'button', class: 'ss-btn ss-btn-solid', onclick: () => { busy(true, 'Connecting and importing…'); api.canvasSet(input.value).then((r) => { close(); ctx.toast(`Canvas connected: ${r.added || 0} assignments imported.`); }).catch((err) => busy(false, clean(err))); } }, 'Connect'),
          c.connected ? h('button', { type: 'button', class: 'ss-btn', onclick: () => { api.canvasSet('').then(() => { close(); ctx.toast('Canvas disconnected. Imported tasks stay.'); }).catch((err) => busy(false, clean(err))); } }, 'Disconnect') : null,
          h('button', { type: 'button', class: 'ss-btn', onclick: () => close() }, 'Close')),
        h('p', { class: 'ss-work-modal-fine' }, 'The link is private to you. It stays on this Mac and only lets Northstar read your Canvas calendar.'));
      const close = modal(panel);
      if (!c.connected) setTimeout(() => input.focus(), 30);
    }
    function importSyllabus() {
      const panel = h('div', { class: 'ss-panel ss-work-modal ss-work-modal-wide', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Import syllabus' });
      let close = null;
      api.syllabusPick().then((r) => {
        if (!r || r.canceled) { if (close) close(); return; }
        if (!close) close = modal(panel);
        const course = h('input', { type: 'text', class: 'ss-work-in', value: r.course || '', maxlength: '80', 'aria-label': 'Course' });
        const rows = r.items.map((x) => {
          const box = h('input', { type: 'checkbox', checked: true, 'aria-label': `Add ${x.title}` });
          const d = isDay(x.due) ? new Date(`${x.due}T00:00:00`) : new Date(x.due);
          return { x, box, el: h('label', { class: 'ss-work-syl-row' }, box,
            h('span', { class: 'ss-work-syl-title' }, x.title, x.unsure ? h('em', null, 'check date') : null),
            h('span', { class: 'ss-work-syl-kind' }, x.kind),
            h('span', { class: 'ss-work-syl-weight' }, x.weight || ''),
            h('span', { class: 'ss-work-syl-date' }, d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) + (isDay(x.due) ? '' : ` ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`))) };
        });
        const addBtn = h('button', { type: 'button', class: 'ss-btn ss-btn-solid' });
        const count = () => rows.filter((r2) => r2.box.checked).length;
        const sync = () => { addBtn.textContent = `Add ${count()} task${count() === 1 ? '' : 's'}`; addBtn.disabled = !count(); };
        rows.forEach((r2) => r2.box.addEventListener('change', sync)); sync();
        addBtn.addEventListener('click', () => {
          addBtn.disabled = true;
          api.addMany(rows.filter((r2) => r2.box.checked).map(({ x }) => ({ title: x.title, due: x.due, course: course.value, kind: x.kind, weight: x.weight,
            source: { type: 'syllabus', ref: `${r.file}:${x.title}:${x.due}`, label: `Syllabus · ${r.file}` } })))
            .then((res) => { close(); store.view = 'course'; ctx.toast(`Added ${res.added} tasks from ${r.file}.`); })
            .catch((err) => { addBtn.disabled = false; ctx.toast(clean(err)); });
        });
        panel.replaceChildren(h('div', { class: 'ss-eyebrow' }, 'Import syllabus'),
          h('h2', { class: 'ss-work-modal-title' }, `${r.items.length} deadlines found in ${r.file}`),
          h('p', { class: 'ss-work-modal-text' }, 'Untick anything you do not want. "Check date" means the syllabus was unclear about it.'),
          h('label', { class: 'ss-work-field ss-work-field-wide' }, h('span', null, 'Course'), course),
          h('div', { class: 'ss-work-syl' }, rows.map((r2) => r2.el)),
          h('div', { class: 'ss-work-actions' }, addBtn, h('button', { type: 'button', class: 'ss-btn', onclick: () => close() }, 'Cancel')));
      }).catch((err) => { if (close) close(); ctx.toast(clean(err, 'That syllabus could not be read.')); });
      // While AI reads the file (after the file dialog closes), show that it is working.
      setTimeout(() => {
        if (close) return;
        panel.replaceChildren(h('div', { class: 'ss-eyebrow' }, 'Import syllabus'), h('h2', { class: 'ss-work-modal-title' }, 'Reading the syllabus'),
          h('p', { class: 'ss-work-modal-text ss-work-pulse' }, 'Northstar is finding every deadline. This takes a few seconds.'));
        close = modal(panel);
      }, 1200);
    }

    // ---------- focus mode (timer or stopwatch) ----------
    const focusEl = h('div', { class: 'ss-work-focus', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Focus' });
    let focusClose = null;
    const elapsed = (f) => f.accMs + (f.paused || !f.startedAt ? 0 : Date.now() - f.startedAt);
    function startFocusFor(taskId) {
      if (store.focus && store.focus.running) { store.focus.open = true; paintFocus(); return; }
      store.focus = { taskId: taskId || '', mode: store.lastMode || 'timer', durationMs: store.lastDuration || 25 * 60000, startedAt: 0, accMs: 0, paused: false, running: false, open: true };
      paintFocus();
    }
    function stopFocus(log) {
      const f = store.focus;
      if (!f) return;
      const ms = f.running ? elapsed(f) : 0;
      store.focus = null;
      paintFocus();
      if (log && f.taskId && ms > 30000) api.logFocus(f.taskId, ms).then(() => ctx.toast(`Logged ${minutesText(ms)} of focus.`)).catch(() => {});
    }
    function chime() {
      try {
        const ac = new (window.AudioContext || window.webkitAudioContext)();
        [0, 0.28, 0.56].forEach((t, i) => { const o = ac.createOscillator(); const g = ac.createGain(); o.frequency.value = [660, 880, 1046][i]; g.gain.setValueAtTime(0.0001, ac.currentTime + t); g.gain.exponentialRampToValueAtTime(0.2, ac.currentTime + t + 0.03); g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + t + 0.6); o.connect(g).connect(ac.destination); o.start(ac.currentTime + t); o.stop(ac.currentTime + t + 0.7); });
      } catch (err) { /* no sound */ }
    }
    let clockEl = null; let ringEl = null; let lastShape = '';
    function paintFocus() {
      const f = store.focus;
      focusPill.hidden = !f || !f.running || f.open;
      if (f && f.running) { const left = f.mode === 'timer' ? f.durationMs - elapsed(f) : elapsed(f); focusPill.replaceChildren(svg(f.paused ? 'pause' : 'clock'), clockText(left), f.paused ? ' · paused' : ''); }
      if (!f || !f.open) { lastShape = ''; if (focusClose) { const c = focusClose; focusClose = null; c(); } return; }
      const time = f.mode === 'timer' ? (f.running ? f.durationMs - elapsed(f) : f.durationMs) : (f.running ? elapsed(f) : 0);
      const ring = f.mode === 'timer' && f.running ? Math.max(0, Math.min(1, elapsed(f) / f.durationMs)) : f.mode === 'stopwatch' && f.running ? (elapsed(f) % 60000) / 60000 : 0;
      // Only the clock changes every second; the rest is rebuilt when its state changes.
      const shape = JSON.stringify([f.running, f.paused, f.mode, f.durationMs, f.taskId, tasks().length]);
      if (shape === lastShape && clockEl) { clockEl.textContent = clockText(time); ringEl.style.setProperty('--p', String(ring)); return; }
      lastShape = shape;
      const task = tasks().find((t) => t.id === f.taskId);
      const pick = h('select', { class: 'ss-work-in', disabled: f.running, 'aria-label': 'Task' }, h('option', { value: '' }, 'No task'),
        tasks().filter((t) => !t.done).sort(byDue).map((t) => h('option', { value: t.id, selected: t.id === f.taskId }, t.title + (t.course ? ` · ${t.course}` : ''))));
      pick.addEventListener('change', () => { f.taskId = pick.value; paintFocus(); });
      const modeBtn = (m, label) => h('button', { type: 'button', class: `ss-work-mode${f.mode === m ? ' is-on' : ''}`, onclick: () => { f.mode = m; store.lastMode = m; paintFocus(); } }, label);
      const custom = h('input', { type: 'number', min: '1', max: '480', class: 'ss-work-in ss-work-custom', value: String(Math.round(f.durationMs / 60000)), 'aria-label': 'Minutes' });
      custom.addEventListener('change', () => { const m = Math.max(1, Math.min(480, Math.round(Number(custom.value)) || 25)); f.durationMs = m * 60000; store.lastDuration = f.durationMs; paintFocus(); });
      const start = () => { f.running = true; f.startedAt = Date.now(); f.accMs = 0; f.paused = false; paintFocus(); };
      const pause = () => { f.accMs = elapsed(f); f.paused = true; paintFocus(); };
      const resume = () => { f.startedAt = Date.now(); f.paused = false; paintFocus(); };
      clockEl = h('span', null, clockText(time));
      ringEl = h('div', { class: `ss-work-focus-clock${f.running && !f.paused ? ' is-running' : ''}`, style: `--p:${ring}` }, clockEl);
      focusEl.replaceChildren(...[                       // without the empty parts: replaceChildren would print them as "null"
        h('div', { class: 'ss-work-focus-top' },
          h('div', { class: 'ss-eyebrow' }, f.running ? (f.paused ? 'Paused' : f.mode === 'timer' ? 'Focusing' : 'Stopwatch running') : 'Focus mode'),
          h('button', { type: 'button', class: 'ss-work-focus-min', title: f.running ? 'Hide (keeps running)' : 'Close', 'aria-label': f.running ? 'Hide' : 'Close', onclick: () => { if (f.running) { f.open = false; paintFocus(); } else stopFocus(false); } }, svg(f.running ? 'minimize' : 'x'))),
        h('div', { class: 'ss-work-focus-task' }, task ? task.title : 'Focus session'),
        task && task.course ? h('div', { class: 'ss-work-focus-course' }, task.course) : null,
        ringEl,
        f.running ? null : h('div', { class: 'ss-work-focus-setup' },
          h('div', { class: 'ss-work-modes' }, modeBtn('timer', 'Timer'), modeBtn('stopwatch', 'Stopwatch')),
          f.mode === 'timer'
            ? h('div', { class: 'ss-work-presets' }, [15, 25, 45, 60, 90].map((m) => h('button', { type: 'button', class: `ss-work-preset${f.durationMs === m * 60000 ? ' is-on' : ''}`, onclick: () => { f.durationMs = m * 60000; store.lastDuration = f.durationMs; paintFocus(); } }, `${m}`)), h('label', { class: 'ss-work-custom-wrap' }, custom, 'min'))
            : h('p', { class: 'ss-work-modal-text' }, 'Counts up until you stop. The time is added to the task.'),
          h('label', { class: 'ss-work-field ss-work-field-wide' }, h('span', null, 'Working on'), pick)),
        h('div', { class: 'ss-work-actions ss-work-actions-center' },
          !f.running ? h('button', { type: 'button', class: 'ss-btn ss-btn-solid ss-work-focus-go', onclick: start }, svg('play'), 'Start')
            : f.paused ? h('button', { type: 'button', class: 'ss-btn ss-btn-solid ss-work-focus-go', onclick: resume }, svg('play'), 'Resume')
              : h('button', { type: 'button', class: 'ss-btn ss-btn-solid ss-work-focus-go', onclick: pause }, svg('pause'), 'Pause'),
          f.running ? h('button', { type: 'button', class: 'ss-btn', onclick: () => stopFocus(true) }, svg('stop'), 'Stop') : null,
          f.running && task && !task.done ? h('button', { type: 'button', class: 'ss-btn', onclick: () => { api.update(task.id, { done: true }).catch(() => {}); stopFocus(true); } }, svg('check'), 'Finish task') : null)].filter(Boolean));
      if (!focusClose) focusClose = modal(focusEl, () => { focusClose = null; lastShape = ''; if (store.focus && !store.focus.running) store.focus = null; else if (store.focus) store.focus.open = false; paintFocus(); });
    }
    // One clock for the session, kept in the store so it survives tab switches.
    store.paintFocus = paintFocus;
    if (!store.tick) {
      store.tick = setInterval(() => {
        const f = store.focus;
        if (!f || !f.running) return;
        if (f.mode === 'timer' && !f.paused && elapsed(f) >= f.durationMs) {
          const done = f.durationMs; const id = f.taskId;
          store.focus = null;
          chime();
          try { new Notification('Focus session done', { body: `${minutesText(done)} of focus. Take a short break.`, silent: true }); } catch (err) { /* notifications off */ }
          ctx.toast(`Timer done: ${minutesText(done)} of focus.`);
          if (id) api.logFocus(id, done).catch(() => {});
        }
        if (store.paintFocus) store.paintFocus();
      }, 1000);
    }

    if (ctx.api && typeof ctx.api.onWorkChanged === 'function') ctx.api.onWorkChanged(() => load());
    paint();
    load().then(() => {
      // Test aid: the route can open a task, focus mode or the Canvas dialog.
      const t = store.test || {};
      if (t.open) { const x = tasks().find((k) => k.title === t.open); if (x) { store.open[x.id] = true; paint(); } }
      if (t.focus) startFocusFor((tasks().find((k) => !k.done) || {}).id || '');
      if (t.canvas) openCanvas();
      if (t.newTask) openNewTask();
      if (t.resume) store.data.profile = Object.assign({}, store.data.profile, { resume: { file: 'Resume.pdf', addedAt: Date.now(), summary: { headline: 'Student interested in startups', education: ['Sample University, BA (2030)'], experience: ['Analyst, Sample Club (2026): led a project'], skills: ['Excel', 'Python', 'Research'] } } });
      if (t.profile) showProfile(true);
      if (t.resumeRead) openResumeRead();
      if (t.proposal) showProposal({ reply: 'I will add these two and move one deadline.', add: [{ title: 'Problem Set 10', due: tasks()[0] ? tasks()[0].due : '', course: 'MATH 53', priority: 'normal' }, { title: 'Midterm 3', due: '', course: 'CHEM 1A', priority: 'high' }], update: tasks()[1] ? [{ id: tasks()[1].id, title: tasks()[1].title, course: tasks()[1].course, changes: { done: true } }] : [] });
    });
    return root;
  }

  window.NorthstarPages = window.NorthstarPages || {};
  window.NorthstarPages.work = {
    render(ctx) {
      if (!ctx.store.root) ctx.store.root = build(ctx);
      return ctx.store.root;
    },
  };
}());

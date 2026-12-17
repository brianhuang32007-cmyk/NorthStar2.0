// context.js - main process: gives agents the context that lives only in the app.
// An agent asks for it in agent.json:  "context": { "workProfile": "context/work-profile.md" }
// and gets a Markdown summary of the work profile (resume summary, courses, LinkedIn) in that file,
// rewritten whenever the work profile or Plan's tasks change. Only the resume's summary goes in, never
// the full text, and emails and phone numbers are scrubbed out.
const fs = require('fs');
const path = require('path');

const WATCH_MS = 4000;
const str = (v) => (typeof v === 'string' ? v : '');
// No contact details: emails and phone-number-like runs are removed.
const scrub = (v) => str(v)
  .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email removed]')
  .replace(/(\+?\(?\d[\d\s().-]{8,}\d)/g, (m) => (m.replace(/\D/g, '').length >= 10 ? '[phone removed]' : m))
  .replace(/\s+/g, ' ').trim();
const list = (v) => (Array.isArray(v) ? v.map(scrub).filter(Boolean) : []);

function render(profile, work) {
  const resume = profile && profile.resume && typeof profile.resume === 'object' ? profile.resume : null;
  const sm = resume && resume.summary && typeof resume.summary === 'object' ? resume.summary : null;
  const tasks = work && Array.isArray(work.tasks) ? work.tasks : [];
  const courses = [...new Set(tasks.map((t) => scrub(t && t.course)).filter(Boolean))].sort();
  const linkedin = /^https:\/\/(www\.)?linkedin\.com\//.test(str(profile && profile.linkedin)) ? str(profile.linkedin) : '';

  const out = ['# Work profile', '',
    '_From Profile > Work profile, written by the Northstar app. A summary only: the full resume and contact details stay on the Mac._', ''];
  out.push('## Resume summary', '');
  if (!sm) out.push(resume ? '(A resume is uploaded but AI has not summarised it yet.)' : '(No resume uploaded yet.)', '');
  else {
    if (scrub(sm.headline)) out.push(`Headline: ${scrub(sm.headline)}`, '');
    for (const [title, items] of [['Education', list(sm.education)], ['Experience', list(sm.experience)]]) {
      if (items.length) out.push(`### ${title}`, '', ...items.map((x) => `- ${x}`), '');
    }
    const skills = list(sm.skills);
    if (skills.length) out.push('### Skills', '', skills.join(', '), '');
  }
  out.push('## Courses', '', ...(courses.length ? courses.map((c) => `- ${c}`) : ['(None in Work yet.)']), '');
  if (linkedin) out.push('## Links', '', `- LinkedIn: ${linkedin}`, '');
  return `${out.join('\n').trim()}\n`;
}

function start({ userFile, readJson, getAgents }) {
  // A test or screenshot copy of the app has its own empty user data: never let it overwrite a
  // agent's real file.
  if (process.env.NORTHSTAR_SCREENSHOT || process.env.NORTHSTAR_USER_DATA) return { sync: () => 0 };
  const profileFile = userFile('work-profile.json');
  const workFile = userFile('work.json');

  function targets() {
    const out = [];
    for (const agent of (getAgents() || [])) {
      const rel = agent && !agent.error && agent.context && str(agent.context.workProfile);
      if (!rel || path.isAbsolute(rel) || rel.includes('\0')) continue;
      const target = path.resolve(agent.dir, rel);
      const back = path.relative(agent.dir, target);
      if (!back || back.startsWith('..') || path.isAbsolute(back) || !target.endsWith('.md')) continue;
      out.push(target);
    }
    return out;
  }

  function sync() {
    let written = 0;
    const text = render(readJson(profileFile, {}), readJson(workFile, {}));
    for (const target of targets()) {
      try {
        let current = null;
        try { current = fs.readFileSync(target, 'utf8'); } catch { /* not written yet */ }
        if (current === text) continue;                       // unchanged: no churn in the repo
        fs.mkdirSync(path.dirname(target), { recursive: true });
        const tmp = `${target}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, text);
        fs.renameSync(tmp, target);
        written += 1;
      } catch (err) { console.error(`[agents:context] ${target}: ${err.message}`); }
    }
    return written;
  }

  sync();
  for (const file of [profileFile, workFile]) fs.watchFile(file, { interval: WATCH_MS }, () => sync());
  return { sync };
}

module.exports = { start, render, scrub };

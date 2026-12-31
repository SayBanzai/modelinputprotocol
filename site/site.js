// Copy buttons, the language tabs, and which section is being read.
for (const box of document.querySelectorAll('.code')) {
  const tabs = [...box.querySelectorAll('[role=tab]')], panes = [...box.querySelectorAll('pre')];
  const show = (i) => { tabs.forEach((t, k) => { t.setAttribute('aria-selected', k === i); t.tabIndex = k === i ? 0 : -1; }); panes.forEach((p, k) => { p.hidden = k !== i; }); };
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => show(i));
    t.addEventListener('keydown', (e) => { const n = { ArrowRight: i + 1, ArrowLeft: i - 1 }[e.key]; if (n === undefined) return; const to = (n + tabs.length) % tabs.length; show(to); tabs[to].focus(); });
  });
  const copy = box.querySelector('.copy');
  let resetTimer = null;
  copy?.addEventListener('click', () => {
    const active = panes.find((p) => !p.hidden);
    let copied = false;
    if (active) {
      const range = document.createRange();
      range.selectNodeContents(active);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      try { copied = document.execCommand('copy'); } catch { copied = false; }
      sel?.removeAllRanges();
    }
    copy.textContent = copied ? 'Copied' : 'Press ⌘C';
    if (resetTimer) clearTimeout(resetTimer);
    resetTimer = setTimeout(() => { copy.textContent = 'Copy'; resetTimer = null; }, 1600);
  });
}
const links = new Map([...document.querySelectorAll('.toc a')].map((a) => [a.hash.slice(1), a]));
const marks = [...links.keys()].map((id) => document.getElementById(id)).filter(Boolean);
const read = () => {
  const end = innerHeight + scrollY >= document.documentElement.scrollHeight - 2;
  const now = end ? marks.at(-1) : marks.filter((m) => m.getBoundingClientRect().top < 180).at(-1) ?? marks[0];
  for (const [id, a] of links) id === now?.id ? a.setAttribute('aria-current', 'true') : a.removeAttribute('aria-current');
};
if (marks.length) { addEventListener('scroll', read, { passive: true }); read(); }

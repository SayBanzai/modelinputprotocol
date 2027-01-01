/**
 * Shared by both web hosts (Playwright and CDP).
 *
 * The server's commit gate only sees the label the client sent and the slice it was shown.
 * These checks run against the element that would really be activated, so a partial label,
 * an id past the end of the slice, a coordinate, or Enter in a form cannot slip past it.
 */
import { MIP_ERRORS, MipProtocolError, matchesCommitBoundary, matchesSecureField } from '../dist/index.js';

/** Runs inside the page. Must stay self-contained: it is serialized into the browser. */
export function collectActivationLabels({ targetId, point, key }) {
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const labels = [];
  let opaque = false;
  const add = (el) => {
    if (!el) return;
    const own = clean(el.innerText || el.textContent).slice(0, 200);
    const labelledBy = clean(el.getAttribute('aria-labelledby'))
      .split(' ')
      .map((id) => (id ? clean(document.getElementById(id)?.textContent) : ''))
      .join(' ');
    const isButtonInput = el.tagName === 'INPUT' && /^(submit|button|image|reset)$/i.test(el.type);
    for (const s of [el.getAttribute('aria-label'), labelledBy, own, el.getAttribute('title'), el.getAttribute('alt'), isButtonInput ? el.value : '']) {
      if (clean(s)) labels.push(clean(s));
    }
  };
  const CLICKABLE = 'button,a[href],input,select,textarea,summary,label,[role="button"],[role="link"],[role="menuitem"],[role="tab"],[onclick]';
  const addClickable = (el) => {
    const hit = el?.closest?.(CLICKABLE);
    if (hit) {
      add(hit);
      if (hit.tagName === 'LABEL' && hit.control) add(hit.control);
    } else if (el && clean(el.textContent).length <= 60) {
      add(el);
    }
  };
  // Follow shadow roots and same-origin frames; a cross-origin frame cannot be inspected.
  const descend = (pick) => {
    let root = document;
    let offset = [0, 0];
    for (let depth = 0; depth < 12; depth++) {
      const el = pick(root, offset);
      if (!el) return null;
      if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
        let doc = null;
        try {
          doc = el.contentDocument;
        } catch {}
        if (!doc) {
          opaque = true;
          return null;
        }
        const r = el.getBoundingClientRect();
        offset = [offset[0] + r.left + el.clientLeft, offset[1] + r.top + el.clientTop];
        root = doc;
        continue;
      }
      if (el.shadowRoot && pick(el.shadowRoot, offset) && pick(el.shadowRoot, offset) !== el) {
        root = el.shadowRoot;
        continue;
      }
      return el;
    }
    return null;
  };

  const target = typeof targetId === 'number' ? document.querySelector('[data-mip-id="' + targetId + '"]') : null;
  if (!key) {
    if (target) addClickable(target);
    if (Array.isArray(point)) addClickable(descend((root, o) => root.elementFromPoint(point[0] - o[0], point[1] - o[1])));
    return { labels, opaque };
  }

  const active = target || descend((root) => root.activeElement);
  if (!active || active === active.ownerDocument.body) return { labels, opaque };
  const SUBMITS = 'button:not([type="button"]):not([type="reset"]),input[type="submit"],input[type="image"]';
  if (active.matches('button,a[href],summary,[role="button"],[role="link"],[role="menuitem"],input[type="submit"],input[type="button"],input[type="image"]')) {
    add(active);
  } else if (key === 'Enter') {
    const submits = active.form ? Array.from(active.form.elements).filter((el) => el.matches(SUBMITS)) : [];
    if (active.form) submits.push(...Array.from(active.form.querySelectorAll('input[type="image"]')));
    if (submits.length > 0 && active.tagName !== 'TEXTAREA') {
      add(submits[0]);
    } else if (active.matches('input,textarea,[contenteditable],[role="textbox"]')) {
      // Chat boxes send on Enter without a form: look at the nearest buttons around the field.
      let box = active.parentElement;
      for (let i = 0; box && i < 6; i++, box = box.parentElement) {
        const near = box.querySelectorAll('button,[role="button"],input[type="submit"]');
        if (near.length > 0) {
          for (const el of Array.from(near).slice(0, 8)) add(el);
          break;
        }
      }
    }
  }
  return { labels, opaque };
}

/** Runs inside the page. Picks a <select> option by its text or value. */
export function chooseSelectOption({ targetId, text }) {
  const el = document.querySelector('[data-mip-id="' + targetId + '"]');
  if (!el || el.tagName !== 'SELECT') return { isSelect: false };
  const want = text.trim().toLowerCase();
  const options = Array.from(el.options);
  const hit = options.find((o) => o.text.trim().toLowerCase() === want) || options.find((o) => o.value.toLowerCase() === want);
  if (!hit) return { isSelect: true, ok: false, options: options.slice(0, 40).map((o) => o.text.trim()) };
  el.value = hit.value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return { isSelect: true, ok: true };
}

export function assertSelectChosen(result, label) {
  if (result.ok) return;
  throw new MipProtocolError(
    MIP_ERRORS.INVALID_PARAMS,
    `"${label}" has no such option. Options: ${result.options.join(', ')}`,
    { options: result.options },
  );
}

export function assertActivationAllowed({ labels, opaque }, { params, allowCommitActions, bundleId }) {
  if (params.commitApproved === true && allowCommitActions) return;
  const commit = labels.find((l) => matchesCommitBoundary(l));
  if (!commit && !opaque) return;
  throw new MipProtocolError(
    MIP_ERRORS.COMMIT_APPROVAL_REQUIRED,
    commit
      ? `This would activate "${commit}", which requires explicit human approval (commitApproved: true and host commit policy enabled).`
      : 'This would act inside an embedded frame the host cannot read, so it requires explicit human approval (commitApproved: true and host commit policy enabled).',
    { bundleId, ...(commit ? { targetLabel: commit } : {}), requiresHumanApproval: true },
  );
}

/** A label or id the client named must resolve; otherwise say so instead of "target required". */
export function assertTargetResolved(target, params) {
  if (target || (params.targetId === undefined && !String(params.targetLabel ?? '').trim())) {
    if (target && matchesSecureField(target.label)) {
      throw new MipProtocolError(
        MIP_ERRORS.SECURE_FIELD_BLOCKED,
        `MIP secure-field fence blocked action targeting protected field "${target.label}".`,
        { targetId: target.id, targetLabel: target.label, rule: 'denySecureFields' },
      );
    }
    return;
  }
  throw new MipProtocolError(
    MIP_ERRORS.INVALID_PARAMS,
    `No control on screen matches ${params.targetId !== undefined ? `targetId ${params.targetId}` : `"${params.targetLabel}"`}. Observe again and use a label or id from the slice.`,
    { targetId: params.targetId, targetLabel: params.targetLabel },
  );
}

/** Returned slice: page text in whatever room is left, so agents can read content, not just controls. */
export function pageTextLine(bodyText, roomBytes) {
  const wrapper = Buffer.byteLength('\n[doc] page ""');
  if (!bodyText || roomBytes < wrapper + 40) return '';
  const cut = Buffer.from(bodyText.replace(/"/g, "'"), 'utf8').subarray(0, roomBytes - wrapper).toString('utf8').replace(/\uFFFD+$/, '');
  return `[doc] page "${cut}"`;
}

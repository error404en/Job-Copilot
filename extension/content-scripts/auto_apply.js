/**
 * JobCopilot Intelligent Auto-Apply Engine (v3.0)
 * Unified, Shadow-DOM-aware, iframe-capable ATS auto-fill engine:
 * - Tiered hint extraction (never leaks sibling labels across multi-field <fieldset> containers)
 * - React/Vue/Angular-safe setters for <input>, <textarea>, and contenteditable="true"
 * - Automatic resume PDF/DOCX attachment via DataTransfer from pinned resume in chrome.storage.local
 * - Native <select> fuzzy matching + async ARIA/react-select/Workday custom comboboxes
 * - Native radios, ARIA [role="radio"], styled Yes/No buttons (strictly grounded in user profile)
 * - Full screening question collector (text/number/textarea/contenteditable/select) + AI solver
 * - SPA delayed retries + debounced MutationObserver for multi-step ATS flows
 * - NEVER clicks Submit/Apply
 */

(function () {
  if (window.__JOBCOPILOT_AUTOAPPLY_V3__) {
    return;
  }
  window.__JOBCOPILOT_AUTOAPPLY_V3__ = true;

  const BANNED_DOMAINS = ['indeed.com', 'glassdoor.com', 'naukri.com'];
  const isBanned = BANNED_DOMAINS.some((d) => (window.location.hostname || '').includes(d));

  let cachedData = null;
  let lastCustomQuestions = [];
  let lastFilledCount = 0;
  let lastResumeAttached = false;
  let isSolvingAI = false;
  let isRunningCycle = false;
  let lastFillSnapshots = [];
  let qidCounter = 0;

  const undoLastFill = () => {
    if (!lastFillSnapshots.length) return 0;
    let restored = 0;
    for (let i = lastFillSnapshots.length - 1; i >= 0; i--) {
      const snap = lastFillSnapshots[i];
      const el = snap.el;
      if (!el) continue;
      try {
        if (snap.type === 'select') {
          el.selectedIndex = snap.prevIndex;
          dispatchControlEvents(el);
        } else if (snap.type === 'radio') {
          if (el.tagName === 'INPUT') {
            el.checked = snap.prevChecked;
            dispatchControlEvents(el);
          } else {
            el.setAttribute?.('aria-checked', snap.prevChecked ? 'true' : 'false');
          }
        } else if (el.isContentEditable || el.getAttribute?.('contenteditable') === 'true') {
          el.textContent = snap.prevValue;
          dispatchControlEvents(el);
        } else {
          const proto = Object.getPrototypeOf(el);
          const setter =
            Object.getOwnPropertyDescriptor(proto, 'value')?.set ||
            Object.getOwnPropertyDescriptor(el, 'value')?.set;
          if (setter) setter.call(el, snap.prevValue);
          else el.value = snap.prevValue;
          dispatchControlEvents(el);
        }
        el.style.outline = snap.prevOutline || '';
        el.style.backgroundColor = snap.prevBg || '';
        restored++;
      } catch (e) {
        // noop
      }
    }
    lastFillSnapshots = [];
    lastFilledCount = 0;
    return restored;
  };

  // ---------------------------------------------------------------------------
  // Utilities: HTML escaping, Shadow DOM deep query, visibility, native setters
  // ---------------------------------------------------------------------------

  const escapeHtml = (str) =>
    String(str || '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[ch]));

  const escRx = (s) => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const queryAllDeep = (selector, root = document) => {
    const results = [];
    const seen = new Set();

    const walk = (node) => {
      if (!node || typeof node.querySelectorAll !== 'function') return;
      let matched = [];
      try {
        matched = node.querySelectorAll(selector);
      } catch (e) {
        return;
      }
      for (const el of matched) {
        if (!seen.has(el)) {
          seen.add(el);
          results.push(el);
        }
      }
      let all = [];
      try {
        all = node.querySelectorAll('*');
      } catch (e) {
        return;
      }
      for (const el of all) {
        if (el.shadowRoot) {
          walk(el.shadowRoot);
        }
      }
    };

    walk(root);
    return results;
  };

  const getRootForElement = (el) => {
    const root = el && typeof el.getRootNode === 'function' ? el.getRootNode() : document;
    return root && typeof root.querySelector === 'function' ? root : document;
  };

  const isVisible = (el) => {
    if (!el || el.disabled || el.readOnly) return false;
    if (el.getAttribute && (el.getAttribute('aria-hidden') === 'true' || el.getAttribute('disabled') !== null)) {
      return false;
    }
    try {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity || '1') === 0) {
        return false;
      }
    } catch (e) {
      // Ignore style read errors in non-browser stubs
    }
    if (typeof el.getBoundingClientRect === 'function') {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0 && el.type !== 'file') {
        return false;
      }
    }
    return true;
  };

  const highlightField = (el, color = '#10b981', bg = 'rgba(16, 185, 129, 0.08)') => {
    try {
      el.style.outline = `2px solid ${color}`;
      el.style.backgroundColor = bg;
    } catch (e) {
      // noop
    }
  };

  const dispatchControlEvents = (el) => {
    try {
      el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      el.dispatchEvent(new Event('blur', { bubbles: true, composed: true }));
    } catch (e) {
      try {
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new Event('blur', { bubbles: true }));
      } catch (e2) {
        // noop
      }
    }
  };

  const setNativeValue = (element, value) => {
    if (!element || value === undefined || value === null || String(value) === '') return false;
    const strVal = String(value);
    try {
      if (element.isContentEditable || element.getAttribute?.('contenteditable') === 'true') {
        element.focus?.();
        element.textContent = strVal;
        dispatchControlEvents(element);
        highlightField(element);
        return true;
      }
      element.focus?.();
      const proto = Object.getPrototypeOf(element);
      const setter =
        Object.getOwnPropertyDescriptor(proto, 'value')?.set ||
        Object.getOwnPropertyDescriptor(element, 'value')?.set;
      if (setter) {
        setter.call(element, strVal);
      } else {
        element.value = strVal;
      }
      dispatchControlEvents(element);
      highlightField(element);
      return true;
    } catch (e) {
      return false;
    }
  };

  const getCurrentValue = (el) => {
    if (!el) return '';
    if (el.isContentEditable || el.getAttribute?.('contenteditable') === 'true') {
      return (el.textContent || '').trim();
    }
    return String(el.value || '').trim();
  };

  const isSubmitLike = (el) => {
    if (!el) return false;
    const type = (el.type || '').toLowerCase();
    if (type === 'submit' || type === 'reset' || type === 'button') return true;
    const text = (el.innerText || el.textContent || el.value || el.getAttribute?.('aria-label') || '').trim().toLowerCase();
    if (el.tagName === 'BUTTON' && /\b(submit|apply\s+now|send\s+application|finish)\b/.test(text)) {
      return true;
    }
    return false;
  };

  // ---------------------------------------------------------------------------
  // Tiered Hint Extraction (prevents <fieldset> label contamination)
  // ---------------------------------------------------------------------------

  const FILLABLE_SELECTOR =
    'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="checkbox"]):not([type="radio"]), select, textarea, [role="combobox"], [contenteditable="true"]';

  const getTextFromIds = (idsStr, root) => {
    if (!idsStr) return '';
    return idsStr
      .split(/\s+/)
      .map((id) => {
        try {
          const target =
            root.querySelector(`#${typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id}`) ||
            document.getElementById(id);
          return target ? (target.innerText || target.textContent || '').trim() : '';
        } catch (e) {
          return '';
        }
      })
      .filter(Boolean)
      .join(' ');
  };

  const getDirectLabelText = (el) => {
    const root = getRootForElement(el);
    const parts = [];

    if (el.id) {
      try {
        const escapedId = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(el.id) : el.id;
        const labelEl = root.querySelector(`label[for="${escapedId}"]`) || document.querySelector(`label[for="${escapedId}"]`);
        if (labelEl) parts.push((labelEl.innerText || labelEl.textContent || '').trim());
      } catch (e) {
        // noop
      }
    }

    const wrapLabel = el.closest?.('label');
    if (wrapLabel) {
      parts.push((wrapLabel.innerText || wrapLabel.textContent || '').trim());
    }

    if (el.getAttribute) {
      const ariaLabel = el.getAttribute('aria-label');
      if (ariaLabel) parts.push(ariaLabel);
      const labelledBy = el.getAttribute('aria-labelledby');
      if (labelledBy) parts.push(getTextFromIds(labelledBy, root));
    }

    return parts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  };

  const getFieldHints = (el) => {
    if (!el) return { direct: '', singleFieldContainer: '', label: '' };

    const directLabel = getDirectLabelText(el);
    const directParts = [
      directLabel,
      el.placeholder,
      el.name,
      el.id,
      el.getAttribute?.('autocomplete'),
      el.getAttribute?.('data-automation-id'),
      el.getAttribute?.('data-testid')
    ].filter(Boolean);

    const direct = directParts.join(' ').replace(/\s+/g, ' ').toLowerCase().trim();

    let singleContainerText = '';
    const containerSelectors =
      '.field, .form-group, .application-question, .form-item, [data-automation-id], [class*="field"], [class*="question"], tr, li';

    let cur = el.parentElement;
    let depth = 0;
    while (cur && depth < 6) {
      if (cur.tagName === 'FIELDSET' || cur.tagName === 'FORM' || cur.tagName === 'BODY') {
        break;
      }
      const isCandidate = cur.matches?.(containerSelectors);
      if (isCandidate) {
        let controlCount = 0;
        try {
          controlCount = cur.querySelectorAll(FILLABLE_SELECTOR).length;
        } catch (e) {
          controlCount = 99;
        }
        if (controlCount <= 1) {
          singleContainerText = (cur.innerText || cur.textContent || '').slice(0, 260).replace(/\s+/g, ' ').trim();
          break;
        } else {
          // Stop ascending once we hit a multi-field wrapper so sibling labels never contaminate this field
          break;
        }
      }
      cur = cur.parentElement;
      depth++;
    }

    const humanLabel = (
      directLabel ||
      el.getAttribute?.('aria-label') ||
      el.placeholder ||
      singleContainerText.slice(0, 140) ||
      el.name ||
      el.id ||
      ''
    )
      .replace(/\s+/g, ' ')
      .replace(/\*+$/, '')
      .trim();

    return {
      direct,
      singleFieldContainer: singleContainerText.toLowerCase(),
      label: humanLabel
    };
  };

  // Evaluate every matcher against direct hints FIRST; only fall back to single-field container if none matched
  const matchField = (hints, matchers) => {
    for (const m of matchers) {
      if (m.test(hints.direct)) return m;
    }
    if (hints.singleFieldContainer) {
      for (const m of matchers) {
        if (m.test(hints.singleFieldContainer)) return m;
      }
    }
    return null;
  };

  // ---------------------------------------------------------------------------
  // Job Context Detection
  // ---------------------------------------------------------------------------

  const detectPageJobContext = () => {
    let company = '';
    let role = '';

    const leverHeadline = document.querySelector('.posting-headline h2');
    const leverCompany =
      document.querySelector('.main-header-logo img')?.getAttribute('alt') ||
      document.querySelector('.posting-headline .company-name');
    if (leverHeadline) role = (leverHeadline.innerText || leverHeadline.textContent || '').trim();
    if (leverCompany) {
      company = (typeof leverCompany === 'string' ? leverCompany : leverCompany.innerText || leverCompany.textContent || '').trim();
    }

    const ghTitle = document.querySelector('.app-title') || document.querySelector('#header .job-title');
    const ghCompany = document.querySelector('.company-name') || document.querySelector('#header .company-name');
    if (ghTitle) role = (ghTitle.innerText || ghTitle.textContent || '').trim();
    if (ghCompany) company = (ghCompany.innerText || ghCompany.textContent || '').trim();

    if ((window.location.hostname || '').includes('ashby')) {
      const ashbyHeader = document.querySelector('h1, h2');
      if (ashbyHeader) role = (ashbyHeader.innerText || ashbyHeader.textContent || '').trim();
      const parts = (window.location.pathname || '').split('/').filter(Boolean);
      if (parts[0]) company = parts[0].replace(/[-_]/g, ' ');
    }

    const wdTitle = document.querySelector('[data-automation-id="jobPostingHeader"]');
    if (wdTitle) role = (wdTitle.innerText || wdTitle.textContent || '').trim();

    if (!role && document.title) {
      const titleParts = document.title
        .split(/[-–|·]| at /i)
        .map((s) => s.trim())
        .filter(Boolean);
      if (titleParts.length >= 2) {
        role = titleParts[0];
        company = company || titleParts[1];
      } else if (titleParts.length === 1) {
        role = titleParts[0];
      }
    }

    return { company, role };
  };

  // ---------------------------------------------------------------------------
  // Resume File Auto-Attachment (chrome.storage.local -> DataTransfer)
  // ---------------------------------------------------------------------------

  const getPinnedResume = () =>
    new Promise((resolve) => {
      try {
        if (typeof chrome === 'undefined' || !chrome.storage?.local) {
          resolve(null);
          return;
        }
        chrome.storage.local.get(['jobcopilot_pinned_resume'], (items) => {
          if (chrome.runtime?.lastError) {
            resolve(null);
          } else {
            resolve(items?.jobcopilot_pinned_resume || null);
          }
        });
      } catch (e) {
        resolve(null);
      }
    });

  const attachPinnedResume = async (overwrite = false) => {
    const pinned = await getPinnedResume();
    if (!pinned || !pinned.base64 || !pinned.name) return { attached: false, fileName: '' };

    const fileInputs = queryAllDeep('input[type="file"]');
    if (!fileInputs.length) return { attached: false, fileName: pinned.name };

    // Choose resume input (avoid cover letter / photo / avatar / transcript inputs)
    const avoidRe = /cover\s*letter|photo|avatar|headshot|picture|transcript|portfolio|writing\s*sample/i;
    const resumeRe = /resume|cv|curriculum|upload.*file|attachment/i;

    let targetInput = fileInputs.find((el) => {
      const h = getFieldHints(el);
      const combined = `${h.direct} ${h.singleFieldContainer}`;
      return resumeRe.test(combined) && !avoidRe.test(combined);
    });

    if (!targetInput) {
      targetInput = fileInputs.find((el) => {
        const h = getFieldHints(el);
        return !avoidRe.test(`${h.direct} ${h.singleFieldContainer}`);
      });
    }

    if (!targetInput) return { attached: false, fileName: pinned.name };
    if (!overwrite && targetInput.files && targetInput.files.length > 0) {
      return { attached: true, fileName: pinned.name, alreadyPresent: true };
    }

    try {
      const bin = atob(pinned.base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
      }
      const file = new File([bytes], pinned.name, {
        type: pinned.type || 'application/pdf'
      });
      const dt = new DataTransfer();
      dt.items.add(file);
      targetInput.files = dt.files;
      dispatchControlEvents(targetInput);
      highlightField(targetInput);
      return { attached: true, fileName: pinned.name };
    } catch (e) {
      console.warn('[JobCopilot] Resume attach error:', e);
      return { attached: false, fileName: pinned.name };
    }
  };

  // ---------------------------------------------------------------------------
  // Fuzzy Option Matching (native <select> & ARIA comboboxes)
  // ---------------------------------------------------------------------------

  const findBestOptionIndex = (optionsTextList, targetValue, synonyms = null) => {
    const val = String(targetValue || '').trim().toLowerCase();
    if (!val && !synonyms) return -1;

    const cleanOpts = optionsTextList.map((t) => String(t || '').trim());
    const lowerOpts = cleanOpts.map((t) => t.toLowerCase());

    const isPlaceholder = (text, idx) =>
      idx === 0 && /^(select|choose|--|please\s+select|none|\s*$)/i.test(text);

    if (val) {
      // 1. Exact
      const exact = lowerOpts.findIndex((t, i) => !isPlaceholder(t, i) && t === val);
      if (exact !== -1) return exact;
      // 2. StartsWith
      const starts = lowerOpts.findIndex((t, i) => !isPlaceholder(t, i) && t.startsWith(val));
      if (starts !== -1) return starts;
      // 3. Word-boundary / includes
      const incl = lowerOpts.findIndex((t, i) => !isPlaceholder(t, i) && t.includes(val));
      if (incl !== -1) return incl;
    }

    if (synonyms && synonyms.test) {
      const synIdx = lowerOpts.findIndex((t, i) => !isPlaceholder(t, i) && synonyms.test(t));
      if (synIdx !== -1) return synIdx;
    }

    return -1;
  };

  const getDegreeSynonyms = (degStr) => {
    const d = String(degStr || '').toLowerCase();
    if (/b\.?tech|b\.?e\b|b\.?s\b|bachelor|undergrad/.test(d)) {
      return /bachelor|b\.?\s?tech|b\.?\s?e\.?\b|b\.?\s?s\.?\b|undergraduate/i;
    }
    if (/m\.?tech|m\.?s\b|master|mba|postgrad/.test(d)) {
      return /master|m\.?\s?tech|m\.?\s?s\.?\b|mba|graduate/i;
    }
    if (/ph\.?d|doctor/.test(d)) {
      return /ph\.?\s?d|doctor/i;
    }
    return null;
  };

  const fillCustomDropdown = async (el, targetValue, synonyms = null, overwrite = false) => {
    if (!el || (!targetValue && !synonyms)) return false;

    const existingText =
      el.tagName === 'INPUT'
        ? (el.value || '').trim()
        : (el.innerText || el.textContent || '').trim();

    const looksUnselected =
      !existingText || /^(select|choose|--|please\s+select|search|type\s+to\s+search|none)/i.test(existingText);

    if (!overwrite && !looksUnselected) return false;

    try {
      el.focus?.();
      el.click?.();
      if (el.tagName === 'INPUT' && targetValue) {
        setNativeValue(el, targetValue);
      } else {
        const innerInput = el.querySelector?.('input');
        if (innerInput && targetValue) {
          innerInput.focus?.();
          setNativeValue(innerInput, targetValue);
        }
      }
    } catch (e) {
      return false;
    }

    const optionSelector = '[role="option"], [data-automation-id="promptOption"], [class*="option"]:not([role="listbox"])';
    let options = [];
    for (let attempt = 0; attempt < 5; attempt++) {
      await sleep(50);
      const found = queryAllDeep(optionSelector).filter((opt) => isVisible(opt));
      if (found.length > 0) {
        options = found;
        break;
      }
    }

    if (!options.length) {
      // Close popup cleanly if no options appeared
      el.dispatchEvent?.(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return false;
    }

    const labels = options.map((opt) => (opt.innerText || opt.textContent || '').trim());
    const idx = findBestOptionIndex(labels, targetValue, synonyms);
    if (idx >= 0 && options[idx]) {
      options[idx].click?.();
      highlightField(el);
      return true;
    }

    el.dispatchEvent?.(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return false;
  };

  // ---------------------------------------------------------------------------
  // Screening Question Identifier Helper
  // ---------------------------------------------------------------------------

  const assignQuestionId = (el) => {
    let qid = el.getAttribute?.('data-jc-qid');
    if (!qid) {
      qid = el.id || el.name || `jc_q_${++qidCounter}`;
      el.setAttribute?.('data-jc-qid', qid);
    }
    return qid;
  };

  const isSearchOrFilterControl = (el, hints) => {
    if (el.type === 'search') return true;
    return /\b(search|filter|find\s+job|keyword|jump\s+to)\b/i.test(hints.direct) && !/question|why|experience|describe/.test(hints.direct);
  };

  // ---------------------------------------------------------------------------
  // Core Field Matchers (ordered specific -> general to prevent collisions)
  // ---------------------------------------------------------------------------

  const NOT_OTHER_PERSON = /company|employer|school|university|college|refer|recruiter|manager|supervisor|emergency|friend|spouse|parent|guardian|hiring|hr\b/i;
  const NOT_OTHER_LOCATION = /company|employer|school|university|college|office|work\s*location|preferred|relocat|visa|citizen|passport|birth|origin|ip\s*address|wallet|billing|shipping|emergency/i;
  const NOT_SKILL_YOE = /\b(with|in|using|of)\s+(python|java|javascript|typescript|react|node|sql|aws|gcp|azure|docker|kubernetes|k8s|go|rust|c\+\+|ml|ai|llm|sales|marketing|excel)\b/i;

  const buildTextMatchers = (data, fullName) => [
    { key: 'first_name', test: /first.*name|given.*name|\bfname\b|forename|legalnametablesection.*first|candidate.*first/i, guard: (h) => !NOT_OTHER_PERSON.test(h), value: data.first_name },
    { key: 'last_name', test: /last.*name|family.*name|surname|\blname\b|legalnametablesection.*last|candidate.*last/i, guard: (h) => !NOT_OTHER_PERSON.test(h), value: data.last_name },
    { key: 'email', test: /\be[\s-]?mail\b/i, guard: (h) => !NOT_OTHER_PERSON.test(h), value: data.email },
    { key: 'phone_cc', test: /country\s*code|dial\s*code|phone.*prefix/i, value: data.phone_country_code },
    { key: 'phone', test: /phone|mobile|contact.*number|\bcell\b|telephone/i, guard: (h) => !NOT_OTHER_PERSON.test(h), value: data.phone },
    { key: 'linkedin', test: /linkedin|\bli\b.*url/i, value: data.linkedin_url },
    { key: 'github', test: /github|\bgit\b.*url|\bgh\b.*profile/i, value: data.github_url },
    { key: 'portfolio', test: /portfolio|personal\s*(website|url|site)|your\s*website/i, value: data.portfolio_url },
    { key: 'twitter', test: /twitter|x\.com/i, value: data.twitter_url },
    { key: 'postal', test: /postal|\bzip\b|pincode|pin.*code/i, guard: (h) => !NOT_OTHER_LOCATION.test(h), value: data.postal_code },
    { key: 'city', test: /\bcity\b|current.*location|location.*city/i, guard: (h) => !NOT_OTHER_LOCATION.test(h), value: data.city || data.location },
    { key: 'state', test: /\bstate\b|province|\bregion\b/i, guard: (h) => !NOT_OTHER_LOCATION.test(h), value: data.state },
    { key: 'country', test: /\bcountry\b|nationality/i, guard: (h) => !NOT_OTHER_LOCATION.test(h) && !/phone.*country|country.*code/i.test(h), value: data.country },
    { key: 'address', test: /street\s*address|residential\s*address|home\s*address|mailing\s*address|current\s*address/i, guard: (h) => !NOT_OTHER_LOCATION.test(h) && !/e[\s-]?mail/i.test(h), value: data.location },
    { key: 'school', test: /school|university|college|institution/i, guard: (h) => !/high\s*school|secondary|10th|12th|middle\s*school|elementary/i.test(h), value: data.school },
    { key: 'degree', test: /\bdegree\b|qualification|study.*level/i, value: data.degree },
    { key: 'major', test: /\bmajor\b|discipline|field.*study|specialization/i, value: data.major },
    { key: 'grad_year', test: /grad(uation)?\s*(year|date)|expected\s*graduation|completion\s*year|year\s*of\s*(passing|graduation)/i, value: data.grad_year },
    { key: 'gpa', test: /\b(c?gpa|grade\s*point)\b/i, value: data.gpa },
    { key: 'current_company', test: /(current|most\s*recent|present)\s*(company|employer|organization|org)/i, value: data.current_company && String(data.current_company).length <= 45 ? data.current_company : '' },
    { key: 'current_title', test: /(current|most\s*recent|present)\s*(job\s*)?(title|role|designation|position)/i, value: data.current_title && String(data.current_title).length <= 55 ? data.current_title : '' },
    { key: 'yoe', test: /(total|overall)\s*years?\s*(of\s*)?(work\s*)?exp|years?\s*of\s*(professional|work|industry)\s*exp/i, guard: (h) => !NOT_SKILL_YOE.test(h), value: data.years_of_experience },
    { key: 'notice', test: /notice\s*period/i, value: data.notice_period },
    {
      key: 'full_name',
      test: /\bfull\s*name\b|\bcandidate\s*name\b|\blegal\s*name\b|\byour\s*name\b|\bname\b/i,
      guard: (h) => !NOT_OTHER_PERSON.test(h) && !/file|user|project/i.test(h),
      value: fullName
    }
  ];

  const getDropdownTarget = (hints, data) => {
    const h = `${hints.direct} ${hints.singleFieldContainer}`;
    if (/country|nationality/i.test(h) && data.country) return { value: data.country, synonyms: null };
    if (/authoriz|right.*to.*work|eligible.*work/i.test(h) && data.authorized_to_work) {
      return { value: data.authorized_to_work, synonyms: new RegExp('^' + escRx(data.authorized_to_work), 'i') };
    }
    if (/sponsor|visa/i.test(h) && data.requires_sponsorship) {
      return { value: data.requires_sponsorship, synonyms: new RegExp('^' + escRx(data.requires_sponsorship), 'i') };
    }
    if (/gender|sex/i.test(h) && data.gender) {
      return { value: data.gender, synonyms: new RegExp('^' + escRx(data.gender), 'i') };
    }
    if (/veteran/i.test(h) && data.veteran_status) {
      return { value: data.veteran_status, synonyms: new RegExp(escRx(data.veteran_status), 'i') };
    }
    if (/disability/i.test(h) && data.disability_status) {
      return { value: data.disability_status, synonyms: new RegExp(escRx(data.disability_status), 'i') };
    }
    if (/race|ethnicity/i.test(h) && data.race_ethnicity) {
      return { value: data.race_ethnicity, synonyms: new RegExp(escRx(data.race_ethnicity), 'i') };
    }
    if (/hear.*about|source|referral/i.test(h) && data.source) {
      return { value: data.source, synonyms: new RegExp(escRx(data.source), 'i') };
    }
    if (/notice.*period|availability/i.test(h) && data.notice_period) {
      return { value: data.notice_period, synonyms: /immediate|<.*30|15.*days|1.*month/i };
    }
    if (/degree|education.*level/i.test(h) && data.degree) {
      return { value: data.degree, synonyms: getDegreeSynonyms(data.degree) };
    }
    if (/\bstate\b|province/i.test(h) && data.state) return { value: data.state, synonyms: null };
    if (/\bcity\b/i.test(h) && data.city) return { value: data.city, synonyms: null };
    return null;
  };

  // ---------------------------------------------------------------------------
  // Main Async Auto-Fill Routine
  // ---------------------------------------------------------------------------

  const executeAutoFill = async (data, overwrite = false) => {
    if (!data) return { filledCount: 0, resumeAttached: false, customQuestions: [] };

    let filledCount = 0;
    const customQuestions = [];
    const seenQEls = new Set();
    lastFillSnapshots = [];
    const fullName = data.full_name || `${data.first_name || ''} ${data.last_name || ''}`.trim();
    const matchers = buildTextMatchers(data, fullName);

    const recordSnapshot = (el, type = 'text') => {
      if (!el) return;
      lastFillSnapshots.push({
        el,
        type,
        prevValue: getCurrentValue(el),
        prevIndex: typeof el.selectedIndex === 'number' ? el.selectedIndex : -1,
        prevChecked: type === 'radio' ? Boolean(el.checked || el.getAttribute?.('aria-checked') === 'true') : false,
        prevOutline: el.style?.outline || '',
        prevBg: el.style?.backgroundColor || ''
      });
    };

    const recordCustomQuestion = (el, hints, fieldType, options = null) => {
      if (seenQEls.has(el)) return;
      if (isSearchOrFilterControl(el, hints)) return;
      if (!hints.label || hints.label.length < 6) return;
      seenQEls.add(el);
      const qid = assignQuestionId(el);
      customQuestions.push({
        id: qid,
        label: hints.label,
        field_type: fieldType,
        options: options || undefined,
        element: el
      });
    };

    // --- 1. Resume File Auto-Attachment ---
    const resumeRes = await attachPinnedResume(overwrite);
    const resumeAttached = !!resumeRes.attached;
    if (resumeAttached && !resumeRes.alreadyPresent) {
      filledCount++;
    }

    // --- 2. Inputs, Textareas, and contenteditable ---
    const textControls = queryAllDeep(
      'input:not([type="hidden"]):not([type="file"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"]):not([type="button"]):not([type="reset"]), textarea, [contenteditable="true"]'
    );

    for (const el of textControls) {
      if (!isVisible(el) || isSubmitLike(el)) continue;
      // Skip combobox inputs here (handled by section 4 so we actually click their option!)
      if (el.getAttribute?.('role') === 'combobox') continue;

      const existing = getCurrentValue(el);
      if (!overwrite && existing.length > 0) continue;

      const hints = getFieldHints(el);
      const isTextarea = el.tagName === 'TEXTAREA' || el.isContentEditable || el.getAttribute?.('contenteditable') === 'true';

      if (isTextarea) {
        const combined = `${hints.direct} ${hints.singleFieldContainer}`;
        if (
          data.cover_letter &&
          !/the organization/i.test(data.cover_letter) &&
          /\bcover\s*letter\b/i.test(combined)
        ) {
          recordSnapshot(el, 'text');
          if (setNativeValue(el, data.cover_letter)) filledCount++;
          else lastFillSnapshots.pop();
        } else if (
          data.why_company_pitch &&
          !/the organization/i.test(data.why_company_pitch) &&
          /\bwhy\s+(do\s+you|are\s+you|this\s+company|join|work\s+(at|for|with))\b/i.test(combined)
        ) {
          recordSnapshot(el, 'text');
          if (setNativeValue(el, data.why_company_pitch)) filledCount++;
          else lastFillSnapshots.pop();
        } else {
          recordCustomQuestion(el, hints, 'textarea');
        }
        continue;
      }

      // Direct type checks for email/tel first (guarded against other-person fields)
      const elType = (el.type || '').toLowerCase();
      let matched = null;
      if (elType === 'email' && data.email && !NOT_OTHER_PERSON.test(`${hints.direct} ${hints.singleFieldContainer}`)) {
        matched = { value: data.email };
      } else if (
        elType === 'tel' &&
        data.phone &&
        !/country\s*code|dial/i.test(hints.direct) &&
        !NOT_OTHER_PERSON.test(`${hints.direct} ${hints.singleFieldContainer}`)
      ) {
        matched = { value: data.phone };
      } else {
        for (const m of matchers) {
          if (m.key === 'grad_year' && (elType === 'date' || elType === 'month')) continue;
          if (m.guard && !m.guard(hints.direct || hints.singleFieldContainer)) continue;
          if (m.test.test(hints.direct)) {
            matched = m;
            break;
          }
        }
        if (!matched && hints.singleFieldContainer) {
          for (const m of matchers) {
            if (m.key === 'grad_year' && (elType === 'date' || elType === 'month')) continue;
            if (m.guard && !m.guard(hints.singleFieldContainer)) continue;
            if (m.test.test(hints.singleFieldContainer)) {
              matched = m;
              break;
            }
          }
        }
      }

      if (matched && matched.value) {
        recordSnapshot(el, 'text');
        if (setNativeValue(el, matched.value)) filledCount++;
        else lastFillSnapshots.pop();
      } else if (!matched && ['text', 'number', 'url', ''].includes(elType)) {
        if (hints.label.length >= 8) {
          recordCustomQuestion(el, hints, elType === 'number' ? 'number' : 'text');
        }
      }
    }

    // --- 3. Native <select> Dropdowns ---
    const selects = queryAllDeep('select');
    for (const sel of selects) {
      if (!isVisible(sel)) continue;
      const hints = getFieldHints(sel);
      const options = Array.from(sel.options || []);
      const optTexts = options.map((o) => o.text || o.value || '');
      const target = getDropdownTarget(hints, data);

      if (target) {
        const idx = findBestOptionIndex(optTexts, target.value, target.synonyms);
        if (idx >= 0 && sel.selectedIndex !== idx) {
          recordSnapshot(sel, 'select');
          sel.selectedIndex = idx;
          dispatchControlEvents(sel);
          highlightField(sel);
          filledCount++;
        }
      } else if (sel.selectedIndex <= 0 && optTexts.length > 1 && hints.label.length >= 8) {
        recordCustomQuestion(sel, hints, 'select', optTexts.filter((t) => t.trim() && !/^(select|choose|--)/i.test(t.trim())));
      }
    }

    // --- 4. Custom ARIA Comboboxes & Dropdown Buttons (Greenhouse react-select, Workday, Ashby) ---
    const customDropdowns = queryAllDeep('[role="combobox"], button[aria-haspopup="listbox"]');
    for (const dd of customDropdowns) {
      if (!isVisible(dd) || isSubmitLike(dd)) continue;
      const hints = getFieldHints(dd);
      const target = getDropdownTarget(hints, data);
      if (target) {
        const ok = await fillCustomDropdown(dd, target.value, target.synonyms, overwrite);
        if (ok) filledCount++;
      }
    }

    // --- 5. Native Radios, ARIA [role="radio"], and Yes/No Buttons (grounded only) ---
    const radioGroups = new Map();
    const radios = queryAllDeep('input[type="radio"], [role="radio"]');
    for (const r of radios) {
      const groupKey = r.name || r.closest?.('[role="radiogroup"], fieldset') || r;
      if (!radioGroups.has(groupKey)) radioGroups.set(groupKey, []);
      radioGroups.get(groupKey).push(r);
    }

    for (const [groupKey, group] of radioGroups.entries()) {
      const container = typeof groupKey === 'object' && groupKey !== null && groupKey.nodeType === 1
        ? groupKey
        : group[0].closest?.('[role="radiogroup"], fieldset, .application-question, .form-group');
      const groupHint = [
        container?.querySelector?.('legend')?.innerText || container?.querySelector?.('label')?.innerText || '',
        container?.getAttribute?.('aria-label') || '',
        ...group.map((r) => getDirectLabelText(r))
      ].join(' ').toLowerCase();

      let targetVal = '';
      if (/authoriz|right.*to.*work|eligible.*work/i.test(groupHint)) {
        targetVal = data.authorized_to_work || '';
      } else if (/sponsor|visa/i.test(groupHint)) {
        targetVal = data.requires_sponsorship || '';
      } else if (/gender|sex/i.test(groupHint)) {
        targetVal = data.gender || '';
      } else if (/veteran/i.test(groupHint)) {
        targetVal = data.veteran_status || '';
      } else if (/disability/i.test(groupHint)) {
        targetVal = data.disability_status || '';
      } else if (/race|ethnicity/i.test(groupHint)) {
        targetVal = data.race_ethnicity || '';
      }

      if (!targetVal) continue;
      const targetRx = new RegExp('^' + escRx(targetVal) + '\\b', 'i');

      for (const r of group) {
        const label = getDirectLabelText(r) || r.value || '';
        if (targetRx.test(label.trim())) {
          const isChecked = r.checked || r.getAttribute?.('aria-checked') === 'true';
          if (!isChecked) {
            recordSnapshot(r, 'radio');
            if (r.tagName === 'INPUT') {
              r.checked = true;
              r.click?.();
              dispatchControlEvents(r);
            } else {
              r.click?.();
            }
            highlightField(r);
            filledCount++;
          }
          break;
        }
      }
    }

    // NOTE: Checkboxes (terms/consent/privacy/marketing) are intentionally NEVER auto-checked.

    lastFilledCount = filledCount;
    lastResumeAttached = resumeAttached;
    lastCustomQuestions = customQuestions;

    return { filledCount, resumeAttached, customQuestions };
  };

  // ---------------------------------------------------------------------------
  // AI Question Solver (fills text, number, textarea, contenteditable, select)
  // ---------------------------------------------------------------------------

  const attachBadge = (el, text, color = '#a78bfa', key = 'ai') => {
    try {
      const parent = el.parentNode;
      if (!parent) return;
      const existing = parent.querySelector?.(`[data-jc-badge="${key}"]`);
      if (existing) existing.remove();
      const badge = document.createElement('div');
      badge.setAttribute('data-jc-badge', key);
      badge.innerText = text;
      badge.style.cssText = `font-size:10px;font-weight:700;color:${color};margin-top:2px;font-family:system-ui,sans-serif;`;
      parent.insertBefore(badge, el.nextSibling);
    } catch (e) {
      // noop
    }
  };

  const solveCustomQuestionsWithAI = async (questions, jobContext, data) => {
    const qs = questions && questions.length ? questions : lastCustomQuestions;
    if (!qs || qs.length === 0 || isSolvingAI) return { solvedCount: 0, needsReviewCount: 0 };
    isSolvingAI = true;

    try {
      const response = await new Promise((resolve) => {
        chrome.runtime.sendMessage(
          {
            action: 'fetchBackend',
            url: '/api/auto-apply/solve-questions',
            method: 'POST',
            body: {
              url: window.location.href,
              company: jobContext?.company || data?.company || '',
              role_title: jobContext?.role || data?.role_title || '',
              job_id: data?.job_id,
              questions: qs.map((q) => ({
                id: q.id,
                label: q.label,
                field_type: q.field_type || 'textarea',
                options: q.options || undefined
              }))
            }
          },
          (resp) => {
            if (chrome.runtime?.lastError) {
              resolve({ success: false, error: chrome.runtime.lastError.message });
            } else {
              resolve(resp);
            }
          }
        );
      });

      if (!response || !response.success || !response.data || !response.data.answers) {
        throw new Error(response?.error || 'Failed to solve questions with AI');
      }

      const answers = response.data.answers;
      const needsReview = new Set(response.data.needs_review || []);
      let solvedCount = 0;
      let needsReviewCount = 0;

      for (const q of qs) {
        const ans = answers[q.id];
        const el = q.element || queryAllDeep(`[data-jc-qid="${q.id}"]`)[0];
        if (!el) continue;

        if (needsReview.has(q.id)) {
          needsReviewCount++;
          highlightField(el, '#f59e0b', 'rgba(245, 158, 11, 0.08)');
          attachBadge(el, '⚠ Review before submitting', '#f59e0b', 'review');
          if (ans && !/manual review|answer manually/i.test(ans)) {
            if (el.tagName === 'SELECT') {
              const idx = findBestOptionIndex(Array.from(el.options).map((o) => o.text || o.value), ans);
              if (idx >= 0) {
                el.selectedIndex = idx;
                dispatchControlEvents(el);
                solvedCount++;
              }
            } else {
              if (setNativeValue(el, ans)) solvedCount++;
            }
          }
          continue;
        }

        if (!ans) continue;
        if (el.tagName === 'SELECT') {
          const idx = findBestOptionIndex(Array.from(el.options).map((o) => o.text || o.value), ans);
          if (idx >= 0) {
            el.selectedIndex = idx;
            dispatchControlEvents(el);
            highlightField(el, '#a855f7', 'rgba(168, 85, 247, 0.08)');
            attachBadge(el, '✨ AI Selected', '#a78bfa', 'ai');
            solvedCount++;
          }
        } else if (setNativeValue(el, ans)) {
          highlightField(el, '#a855f7', 'rgba(168, 85, 247, 0.08)');
          attachBadge(el, '✨ AI Generated', '#a78bfa', 'ai');
          solvedCount++;
        }
      }

      return { solvedCount, needsReviewCount };
    } catch (e) {
      console.error('[JobCopilot] AI Solve Error:', e);
      return { solvedCount: 0, needsReviewCount: 0, error: e.message };
    } finally {
      isSolvingAI = false;
    }
  };

  // ---------------------------------------------------------------------------
  // HUD Rendering & Multi-Step / Iframe Lifecycle
  // ---------------------------------------------------------------------------

  const shouldMountHudInFrame = (formFieldCount) => {
    if (window === window.top) return true;
    try {
      // Same-origin iframe: let top frame own the HUD
      void window.top.document;
      return false;
    } catch (e) {
      // Cross-origin ATS iframe (e.g. embedded Greenhouse/Lever): mount HUD only if this frame holds form controls
      return formFieldCount > 0;
    }
  };

  const mountHudWidget = (data, initialFilled, customQuestions = [], resumeAttached = false) => {
    const formCount = queryAllDeep(FILLABLE_SELECTOR).length + queryAllDeep('input[type="file"]').length;
    if (!shouldMountHudInFrame(formCount)) return;

    let hud = document.getElementById('jobcopilot-autofill-hud');
    const jobContext = detectPageJobContext();
    const companyDisplay = jobContext.company || data?.company || 'Application';

    if (!hud) {
      hud = document.createElement('div');
      hud.id = 'jobcopilot-autofill-hud';
      hud.style.cssText =
        'position:fixed;bottom:24px;right:24px;z-index:2147483647;background:rgba(10,11,15,0.92);color:#F3EFE7;border:1px solid rgba(255,255,255,0.14);border-radius:9999px;padding:6px 10px 6px 14px;font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;font-size:12px;box-shadow:0 16px 40px rgba(0,0,0,0.75),0 0 0 1px rgba(255,255,255,0.06),inset 0 1px 0 rgba(255,255,255,0.1);display:flex;align-items:center;gap:12px;transition:all 0.25s cubic-bezier(0.16,1,0.3,1);backdrop-filter:blur(20px) saturate(180%);-webkit-backdrop-filter:blur(20px);-webkit-font-smoothing:antialiased;';
      document.body?.appendChild(hud);
    }

    hud.innerHTML = '';

    const safeCompanyDisplay = escapeHtml((companyDisplay || '').slice(0, 16));
    const statusParts = [];
    if (initialFilled > 0) statusParts.push(`Filled ${initialFilled}`);
    if (resumeAttached) statusParts.push('📎 Resume');
    const statusLabel = statusParts.length > 0 ? statusParts.join(' · ') : 'Page Analyzed · Ready';
    const dotColor = initialFilled > 0 || resumeAttached ? '#5EEAA8' : '#8C97FF';

    const statusDiv = document.createElement('div');
    statusDiv.style.cssText = 'display:flex;flex-direction:column;gap:3px;min-width:145px;';
    statusDiv.innerHTML = `
      <div style="display:flex;align-items:center;gap:6px;">
        <div style="width:20px;height:20px;border-radius:6px;background:#F3EFE7;color:#0A0A0C;font-weight:800;font-size:10px;display:flex;align-items:center;justify-content:center;letter-spacing:-0.03em;font-family:ui-monospace,monospace;">JC</div>
        <span style="font-weight:700;color:#F3EFE7;letter-spacing:-0.02em;font-size:12px;">jobcopilot</span>
        <span style="font-size:10px;padding:1px 7px;border-radius:999px;background:rgba(140,151,255,0.12);color:#8C97FF;border:1px solid rgba(140,151,255,0.3);font-family:ui-monospace,monospace;font-weight:600;text-transform:uppercase;">${safeCompanyDisplay}</span>
      </div>
      <div id="jobcopilot-hud-status" style="display:flex;align-items:center;gap:5px;font-size:11px;font-family:ui-monospace,monospace;">
        <span style="width:6px;height:6px;border-radius:50%;background:${dotColor};box-shadow:0 0 6px ${dotColor};"></span>
        <span style="color:${dotColor};font-weight:600;">${escapeHtml(statusLabel)}</span>
      </div>
    `;

    const fillBtn = document.createElement('button');
    fillBtn.type = 'button';
    fillBtn.innerText = initialFilled > 0 ? '⚡ Re-Fill Form' : '⚡ Auto-Fill Form';
    fillBtn.style.cssText =
      'background:#F3EFE7;color:#0A0A0C;border:none;border-radius:999px;padding:7px 15px;font-weight:600;font-size:11px;cursor:pointer;white-space:nowrap;box-shadow:0 2px 8px rgba(0,0,0,0.35);font-family:inherit;display:inline-flex;align-items:center;gap:4px;';

    const undoBtn = document.createElement('button');
    undoBtn.type = 'button';
    undoBtn.innerText = '↩ Undo';
    undoBtn.title = 'Restore all fields changed by the last auto-fill';
    undoBtn.style.cssText = `background:rgba(245,158,11,0.14);color:#fde68a;border:1px solid rgba(245,158,11,0.35);border-radius:999px;padding:7px 12px;font-weight:600;font-size:11px;cursor:pointer;white-space:nowrap;display:${lastFillSnapshots.length > 0 ? 'inline-flex' : 'none'};align-items:center;gap:4px;font-family:inherit;`;

    const aiBtn = document.createElement('button');
    aiBtn.type = 'button';
    aiBtn.innerText = `✨ AI Answer (${customQuestions.length})`;
    aiBtn.style.cssText = `background:rgba(140,151,255,0.14);color:#C9CCFF;border:1px solid rgba(140,151,255,0.35);border-radius:999px;padding:7px 13px;font-weight:600;font-size:11px;cursor:pointer;white-space:nowrap;display:${customQuestions.length > 0 ? 'inline-flex' : 'none'};align-items:center;gap:4px;font-family:inherit;`;

    fillBtn.onclick = async () => {
      fillBtn.disabled = true;
      const res = await executeAutoFill(data, true);
      fillBtn.disabled = false;
      fillBtn.innerText = '⚡ Re-Fill Form';
      const sc = document.getElementById('jobcopilot-hud-status');
      if (sc) {
        const msg = `Filled ${res.filledCount}${res.resumeAttached ? ' · 📎 Resume' : ''}`;
        sc.innerHTML = `<span style="width:6px;height:6px;border-radius:50%;background:#5EEAA8;box-shadow:0 0 6px #5EEAA8;"></span><span style="color:#5EEAA8;font-weight:600;">${escapeHtml(msg)}</span>`;
      }
      undoBtn.style.display = lastFillSnapshots.length > 0 ? 'inline-flex' : 'none';
      if (res.customQuestions.length > 0) {
        aiBtn.style.display = 'inline-flex';
        aiBtn.disabled = false;
        aiBtn.innerText = `✨ AI Answer (${res.customQuestions.length})`;
      }
    };

    undoBtn.onclick = () => {
      const restored = undoLastFill();
      undoBtn.style.display = 'none';
      fillBtn.innerText = '⚡ Auto-Fill Form';
      const sc = document.getElementById('jobcopilot-hud-status');
      if (sc) {
        sc.innerHTML = `<span style="width:6px;height:6px;border-radius:50%;background:#f59e0b;"></span><span style="color:#fde68a;font-weight:600;">Undid ${restored} fields</span>`;
      }
    };

    aiBtn.onclick = async () => {
      aiBtn.disabled = true;
      aiBtn.innerText = '✨ Generating...';
      const sc = document.getElementById('jobcopilot-hud-status');
      if (sc) {
        sc.innerHTML = `<span style="width:6px;height:6px;border-radius:50%;background:#8C97FF;"></span><span style="color:#C9CCFF;">AI drafting from resume...</span>`;
      }
      const out = await solveCustomQuestionsWithAI(lastCustomQuestions, jobContext, data);
      if (sc) {
        const msg = `Solved ${out.solvedCount}${out.needsReviewCount ? ` · ⚠ ${out.needsReviewCount} to review` : ''}`;
        sc.innerHTML = `<span style="width:6px;height:6px;border-radius:50%;background:#5EEAA8;box-shadow:0 0 6px #5EEAA8;"></span><span style="color:#5EEAA8;font-weight:600;">${escapeHtml(msg)}</span>`;
      }
      aiBtn.innerText = `✓ Done (${out.solvedCount})`;
      setTimeout(() => {
        aiBtn.style.display = 'none';
      }, 3000);
    };

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.innerText = '×';
    closeBtn.title = 'Dismiss Copilot HUD';
    closeBtn.style.cssText =
      'width:22px;height:22px;border-radius:50%;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.1);color:#A8A59D;font-size:14px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;line-height:1;padding:0;';
    closeBtn.onclick = () => hud.remove();

    hud.appendChild(statusDiv);
    hud.appendChild(fillBtn);
    hud.appendChild(undoBtn);
    hud.appendChild(aiBtn);
    hud.appendChild(closeBtn);
  };

  const runFullCycle = async (data, overwrite = false) => {
    if (isRunningCycle) {
      return { filledCount: lastFilledCount, resumeAttached: lastResumeAttached, customQuestionsCount: lastCustomQuestions.length };
    }
    isRunningCycle = true;
    try {
      const payload = data || cachedData;
      if (data) cachedData = data;
      const res = await executeAutoFill(payload, overwrite);
      mountHudWidget(payload, res.filledCount, res.customQuestions, res.resumeAttached);
      return {
        filledCount: res.filledCount,
        resumeAttached: res.resumeAttached,
        customQuestionsCount: res.customQuestions.length
      };
    } finally {
      isRunningCycle = false;
    }
  };

  const solveAllCustomQuestions = async (data) => {
    const payload = data || cachedData;
    const jobContext = detectPageJobContext();
    return solveCustomQuestionsWithAI(lastCustomQuestions, jobContext, payload);
  };

  // Expose unified global engine hook for popup.js delegation across all frames & sites
  window.__JOBCOPILOT_ENGINE__ = {
    executeAutoFill,
    undoLastFill,
    solveCustomQuestionsWithAI,
    solveAllCustomQuestions,
    runFullCycle,
    getState: () => ({
      filledCount: lastFilledCount,
      resumeAttached: lastResumeAttached,
      customQuestionsCount: lastCustomQuestions.length,
      canUndo: lastFillSnapshots.length > 0
    })
  };

  // Listen for manual triggers from popup
  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (msg.action === 'triggerAutoFillNow') {
        runFullCycle(msg.data || cachedData, true).then((out) => sendResponse({ success: true, ...out }));
        return true;
      }
      if (msg.action === 'solveCustomQuestionsNow') {
        solveAllCustomQuestions(msg.data || cachedData).then((out) => sendResponse({ success: true, ...out }));
        return true;
      }
      if (msg.action === 'getAutoFillState') {
        sendResponse({ success: true, ...window.__JOBCOPILOT_ENGINE__.getState() });
        return true;
      }
    });
  }

  // Automatic initialization on ATS pages (skip banned aggregator domains)
  if (!isBanned && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    (async () => {
      try {
        const response = await new Promise((resolve) => {
          chrome.runtime.sendMessage(
            {
              action: 'fetchBackend',
              url: `/api/auto-apply/data?url=${encodeURIComponent(window.location.href)}`
            },
            (resp) => {
              if (chrome.runtime?.lastError) {
                resolve({ success: false, error: chrome.runtime.lastError.message });
              } else {
                resolve(resp);
              }
            }
          );
        });

        if (response && response.success && response.data && response.data.enabled) {
          cachedData = response.data;
          // Strictly opt-in: mount HUD in "Ready" state without silently auto-filling fields on page load
          mountHudWidget(cachedData, 0, [], false);

          // Keep HUD mounted cleanly if multi-step SPA forms mount after initial load (never auto-fills)
          if (typeof MutationObserver !== 'undefined' && document.body) {
            let mutTimer = null;
            const obs = new MutationObserver((mutations) => {
              if (!cachedData || document.getElementById('jobcopilot-autofill-hud')) return;
              const addedFormNode = mutations.some((m) =>
                Array.from(m.addedNodes || []).some(
                  (n) => n.nodeType === 1 && (n.matches?.(FILLABLE_SELECTOR) || n.querySelector?.(FILLABLE_SELECTOR))
                )
              );
              if (!addedFormNode) return;
              clearTimeout(mutTimer);
              mutTimer = setTimeout(() => {
                if (cachedData && !document.getElementById('jobcopilot-autofill-hud')) {
                  mountHudWidget(cachedData, 0, [], false);
                }
              }, 750);
            });
            obs.observe(document.body, { childList: true, subtree: true });
          }
        }
      } catch (err) {
        console.error('[JobCopilot] Auto-Apply v3 initialization error:', err);
      }
    })();
  }
})();

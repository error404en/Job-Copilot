let cachedAutofillData = null;
let totalCustomQuestions = 0;

// Helper to refresh pinned resume status UI
async function refreshPinnedResumeUI() {
  const statusEl = document.getElementById('pinnedResumeStatus');
  const clearBtn = document.getElementById('clearResumeBtn');
  const pinBtn = document.getElementById('pinResumeBtn');
  if (!statusEl || !chrome.storage?.local) return;

  chrome.storage.local.get(['jobcopilot_pinned_resume'], (items) => {
    const pinned = items?.jobcopilot_pinned_resume;
    if (pinned && pinned.name) {
      statusEl.innerText = `✓ Pinned: ${pinned.name}`;
      statusEl.style.color = '#5EEAA8';
      if (clearBtn) clearBtn.style.display = 'inline-flex';
      if (pinBtn) pinBtn.innerText = '📎 Replace Resume File';
    } else {
      statusEl.innerText = 'No resume file pinned (click to enable auto-attach)';
      statusEl.style.color = '#C9C6BE';
      if (clearBtn) clearBtn.style.display = 'none';
      if (pinBtn) pinBtn.innerText = '📎 Pin Resume PDF/DOCX';
    }
  });
}

// Initialize popup on load
(async () => {
  await refreshPinnedResumeUI();

  const resumePill = document.getElementById('resumePill');
  const resumeTitle = document.getElementById('resumeTitle');

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.url) return;

    const session = await getAuthSession();
    if (!session || !session.token) return;

    const res = await fetch(`${session.backendUrl}/api/auto-apply/data?url=${encodeURIComponent(tab.url)}`, {
      headers: { Authorization: `Bearer ${session.token}` }
    });

    if (res.ok) {
      cachedAutofillData = await res.json();
      if (cachedAutofillData && cachedAutofillData.recommended_resume_title) {
        resumeTitle.innerText = cachedAutofillData.recommended_resume_title;
        resumePill.style.display = 'block';
      }
    }
  } catch (e) {
    console.warn('[JobCopilot Popup] Prefetch error:', e);
  }
})();

// 0. Pin / Clear Resume File (stored locally in chrome.storage.local for DataTransfer auto-attach)
document.getElementById('pinResumeBtn')?.addEventListener('click', () => {
  document.getElementById('pinResumeInput')?.click();
});

document.getElementById('pinResumeInput')?.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  const errDiv = document.getElementById('error');
  if (!file) return;

  if (file.size > 3.5 * 1024 * 1024) {
    errDiv.innerText = 'Please pin a resume file smaller than 3.5 MB for Chrome local storage.';
    errDiv.style.display = 'block';
    return;
  }

  errDiv.style.display = 'none';
  const reader = new FileReader();
  reader.onload = () => {
    const resultStr = String(reader.result || '');
    const commaIdx = resultStr.indexOf(',');
    const base64 = commaIdx >= 0 ? resultStr.slice(commaIdx + 1) : '';
    if (!base64) return;
    chrome.storage.local.set(
      {
        jobcopilot_pinned_resume: {
          name: file.name,
          type: file.type || 'application/pdf',
          base64
        }
      },
      () => refreshPinnedResumeUI()
    );
  };
  reader.readAsDataURL(file);
});

document.getElementById('clearResumeBtn')?.addEventListener('click', () => {
  chrome.storage.local.remove(['jobcopilot_pinned_resume'], () => refreshPinnedResumeUI());
});

// 1. Smart Auto-Fill Button (delegates to unified v3.0 engine across ALL frames)
document.getElementById('autofillBtn')?.addEventListener('click', async () => {
  const fillBtn = document.getElementById('autofillBtn');
  const aiBtn = document.getElementById('aiSolveBtn');
  const dashBtn = document.getElementById('dashboardBtn');
  const status = document.getElementById('status');
  const errDiv = document.getElementById('error');
  const resumePill = document.getElementById('resumePill');
  const resumeTitle = document.getElementById('resumeTitle');

  fillBtn.disabled = true;
  fillBtn.innerText = 'Scanning All Frames...';
  errDiv.style.display = 'none';

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id) throw new Error('Could not detect active tab.');

    const session = await getAuthSession();
    if (!session || !session.token) {
      dashBtn.onclick = () => chrome.tabs.create({ url: CLOUD_CONFIG.dashboardUrl });
      dashBtn.style.display = 'block';
      throw new Error('Please sign into your JobCopilot dashboard first.');
    }

    if (!cachedAutofillData) {
      fillBtn.innerText = 'Fetching Profile...';
      const res = await fetch(`${session.backendUrl}/api/auto-apply/data?url=${encodeURIComponent(tab.url || '')}`, {
        headers: { Authorization: `Bearer ${session.token}` }
      });
      if (!res.ok) throw new Error(`Backend returned ${res.status}`);
      cachedAutofillData = await res.json();
    }

    const data = cachedAutofillData;
    if (data.recommended_resume_title) {
      resumeTitle.innerText = data.recommended_resume_title;
      resumePill.style.display = 'block';
    }

    fillBtn.innerText = 'Filling Form...';

    // Inject unified v3.0 engine into all frames (idempotent)
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      files: ['content-scripts/auto_apply.js']
    });

    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      args: [data],
      func: async (payload) => {
        if (window.__JOBCOPILOT_ENGINE__) {
          return await window.__JOBCOPILOT_ENGINE__.runFullCycle(payload, true);
        }
        return { filledCount: 0, resumeAttached: false, customQuestionsCount: 0 };
      }
    });

    let filledCount = 0;
    let resumeAttached = false;
    totalCustomQuestions = 0;
    for (const frameRes of results || []) {
      const r = frameRes?.result;
      if (!r) continue;
      filledCount += r.filledCount || 0;
      if (r.resumeAttached) resumeAttached = true;
      totalCustomQuestions += r.customQuestionsCount || 0;
    }

    const attachNote = resumeAttached ? ' + resume attached' : '';
    status.innerHTML = `<strong style="color:#34d399;">✓ Auto-filled ${filledCount} field(s)${attachNote}!</strong><br>Inputs, dropdowns, comboboxes & radios populated across all frames. Review carefully before submitting.`;
    fillBtn.innerText = `✓ Filled ${filledCount} Field(s)`;
    fillBtn.disabled = false;

    if (totalCustomQuestions > 0) {
      aiBtn.style.display = 'flex';
      aiBtn.disabled = false;
      aiBtn.innerText = `✨ AI Answer Questions (${totalCustomQuestions})`;
    } else {
      aiBtn.style.display = 'none';
    }
  } catch (err) {
    errDiv.innerText = err.message || 'Auto-fill failed';
    errDiv.style.display = 'block';
    fillBtn.disabled = false;
    fillBtn.innerText = '⚡ Smart Auto-Fill Form';
  }
});

// 2. AI Question Solver Button (delegates to unified v3.0 engine across ALL frames)
document.getElementById('aiSolveBtn')?.addEventListener('click', async () => {
  const aiBtn = document.getElementById('aiSolveBtn');
  const status = document.getElementById('status');
  const errDiv = document.getElementById('error');

  aiBtn.disabled = true;
  aiBtn.innerText = '✨ AI Drafting Answers...';
  status.innerText = 'Generating grounded responses for screening questions across all frames...';
  errDiv.style.display = 'none';

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id) throw new Error('Could not detect active tab.');

    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      args: [cachedAutofillData],
      func: async (payload) => {
        if (window.__JOBCOPILOT_ENGINE__) {
          return await window.__JOBCOPILOT_ENGINE__.solveAllCustomQuestions(payload);
        }
        return { solvedCount: 0, needsReviewCount: 0 };
      }
    });

    let solvedCount = 0;
    let needsReviewCount = 0;
    for (const frameRes of results || []) {
      const r = frameRes?.result;
      if (!r) continue;
      solvedCount += r.solvedCount || 0;
      needsReviewCount += r.needsReviewCount || 0;
    }

    const reviewNote = needsReviewCount > 0 ? `<br><span style="color:#f59e0b;">⚠ ${needsReviewCount} sensitive/flagged question(s) highlighted in amber for manual review.</span>` : '';
    status.innerHTML = `<strong style="color:#c084fc;">✓ AI answered ${solvedCount} question(s)!</strong>${reviewNote}`;
    aiBtn.innerText = `✓ Solved (${solvedCount})`;
    setTimeout(() => {
      aiBtn.style.display = 'none';
    }, 4000);
  } catch (err) {
    errDiv.innerText = err.message || 'AI solving failed';
    errDiv.style.display = 'block';
    aiBtn.disabled = false;
    aiBtn.innerText = '✨ AI Answer Custom Questions';
  }
});

// 3. Analyze Job Fit Button
document.getElementById('analyzeBtn')?.addEventListener('click', async () => {
  const btn = document.getElementById('analyzeBtn');
  const dashBtn = document.getElementById('dashboardBtn');
  const status = document.getElementById('status');
  const errDiv = document.getElementById('error');

  btn.disabled = true;
  btn.innerText = 'Extracting page text...';
  errDiv.style.display = 'none';
  dashBtn.style.display = 'none';
  status.innerText = 'Reading the current page...';

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

    if (!tab || !tab.id) {
      throw new Error('Could not detect the current tab. Try closing and reopening the popup.');
    }

    const injectionResults = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => document.body.innerText
    });

    const rawText = injectionResults[0]?.result;
    if (!rawText || rawText.trim().length < 100) {
      throw new Error('Page text is too short or empty. Make sure you are on a job posting page.');
    }

    const url = tab.url;
    btn.innerText = 'Checking authentication...';
    status.innerText = 'Verifying your JobCopilot login session...';

    const session = await getAuthSession();
    if (!session || !session.token) {
      dashBtn.onclick = () => {
        chrome.tabs.create({ url: CLOUD_CONFIG.dashboardUrl });
      };
      dashBtn.style.display = 'block';
      throw new Error('Your login session has expired or you are not logged in.\n\nPlease open your JobCopilot dashboard and sign in to refresh your session.');
    }

    btn.innerText = 'Analyzing in Background...';
    status.innerText = `Sending ${rawText.length} characters to AI... You can safely close this popup!`;

    chrome.runtime.sendMessage(
      {
        action: 'parseJobBackground',
        raw_jd: rawText,
        url: url,
        session: session
      },
      (response) => {
        if (chrome.runtime.lastError) {
          console.error('Runtime error:', chrome.runtime.lastError);
        }

        if (response && response.success) {
          status.innerText = '✅ Analysis complete! Opening your JobCopilot dashboard...';
          btn.innerText = 'Done ✓';
        } else if (response && response.error) {
          errDiv.innerText = response.error;
          errDiv.style.display = 'block';
          btn.disabled = false;
          btn.innerText = 'Try Again';
          status.innerText = 'Something went wrong.';
        }
      }
    );
  } catch (err) {
    let msg = err.message;
    if (msg.includes('Failed to fetch') || msg.includes('ERR_CONNECTION_REFUSED')) {
      msg = '❌ Cannot reach backend server. If using cloud, it might be waking up (wait ~20s). If local, check port 8000.';
    }
    errDiv.innerText = msg;
    errDiv.style.display = 'block';
    btn.disabled = false;
    btn.innerText = 'Try Again';
    status.innerText = 'Something went wrong.';
  }
});

import {PROJECTS, PROJECT_CATALOG, resolveProperty, buildPlan, getQuestions, sourcesFor, inferClarifiedAnswer} from './src/core.js';
import {
  createStorage,
  createEmptyProjectState,
  listSavedProjects,
  loadProject,
  saveProject,
  restoreProjectState,
  storageKeyForId,
  newProjectId
} from './src/project-state.js';
import {actionForResult} from './src/result-presentation.js';
import {clarifierForQuestion, questionContext, unsureGuidance} from './src/question-guidance.js';
import * as flow from './src/question-flow.js';
import {feasibilitySummary} from './src/feasibility.js';
import {feasibilityReport, STATUS as FEAS} from './src/feasibility-report.js';

const $ = id => document.getElementById(id);
let property = null;
let type = null;
let answers = {};
let questionIndex = 0;
let activeQuestionId = null;
// Ordered ids of question steps the user completed, so Back retraces the
// actual path even when a later answer inserted an earlier conditional question.
let visitHistory = [];
let editingFromReview = false;
let selectedCatalogId = null;
let clarifierState = {};
let clarificationMeta = {};
let clarifierQuestionMemory = {};
let activeProjectId = null;
let checklistWasComplete = false;
const storage = createStorage(typeof localStorage !== 'undefined' ? localStorage : null);
const STORAGE_AVAILABLE = storage.available;

// Applies a fresh (or restored) project state object to the module-level state.
// Every field is replaced, so nothing can survive from a previous project.
function applyProjectState(state) {
  activeProjectId = state.id;
  property = state.property;
  type = state.type;
  answers = state.answers;
  selectedCatalogId = state.selectedCatalogId;
  clarifierState = state.clarifierState;
  clarificationMeta = state.clarificationMeta;
  clarifierQuestionMemory = state.clarifierQuestionMemory;
  questionIndex = state.questionIndex;
  visitHistory = [];
  editingFromReview = state.editingFromReview;
  checklistWasComplete = false;
}

// Clears both the in-memory project state and the planner inputs that would
// otherwise still hold the previous project's values.
// Anonymous project counter (see Privacy): event name and general project type
// only. Sitewide visits are counted once by analytics.js. No address, answers,
// or personal data is sent.
function hppTrack(event, projectType) {
  try {
    const body = {event};
    const t = String(projectType || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40);
    if (t) body.projectType = t;
    const data = JSON.stringify(body);
    if (navigator.sendBeacon) navigator.sendBeacon('/api/track', new Blob([data], {type: 'application/json'}));
    else fetch('/api/track', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: data, keepalive: true}).catch(() => {});
  } catch {}
}

// Each funnel event counts once per project, however often a tile is clicked.
const trackedOnce = new Set();
function trackOnce(event, projectType) {
  if (trackedOnce.has(event)) return;
  trackedOnce.add(event);
  hppTrack(event, projectType);
}

function startNewProjectState() {
  trackedOnce.clear();
  applyProjectState(createEmptyProjectState());
  const addressField = document.getElementById('address');
  if (addressField) addressField.value = '';
  document.getElementById('addressSuggestions')?.classList.add('hidden');
  addressField?.setAttribute('aria-expanded', 'false');
  const errorBox = document.getElementById('error');
  if (errorBox) { errorBox.textContent = ''; errorBox.classList.add('hidden'); }
  const select = document.getElementById('projectType');
  if (select) select.value = '';
  document.querySelectorAll('[data-picker-project], [data-picker-catalog]').forEach(x => x.classList.remove('selected'));
  document.getElementById('projectCatalog')?.classList.add('hidden');
  document.getElementById('result')?.classList.add('hidden');
  document.getElementById('questions')?.classList.add('hidden');
  document.querySelector('.planner-shell')?.classList.remove('hidden');
  document.body.classList.remove('focus-mode');
  updateProjectSummary();
}

const pageIds = ['home','about','how','mission','feedback','privacy','terms','plan'];
const pageIdSet = new Set(pageIds);
const addressInput = $('address');
const suggestions = $('addressSuggestions');
let suggestionTimer = null;
let suggestionRequest = 0;

function navigate(page) {
  const target = page === 'home' ? 'home' : page;
  pageIds.forEach(id => {
    const el = $(id);
    if (el) el.classList.toggle('page-active', id === target);
  });
  document.querySelectorAll('[data-page-link]').forEach(link => {
    link.classList.toggle('active', link.dataset.pageLink === target || (target === 'plan' && link.dataset.pageLink === 'home'));
  });
  const setup = $('start');
  const setupMount = target === 'home' ? $('heroSetup') : $('planSetup');
  if (setup && setupMount) setupMount.appendChild(setup);
  if (target === 'plan') {
    $('home').classList.remove('page-active');
    $('about')?.classList.remove('page-active');
    $('mission')?.classList.remove('page-active');
    $('feedback')?.classList.remove('page-active');
    $('plan').classList.add('page-active');
    document.body.classList.remove('focus-mode');
    if (!$('questions')?.classList.contains('hidden') || !$('result')?.classList.contains('hidden')) {
      if (!property) {
        $('questions')?.classList.add('hidden');
        $('result')?.classList.add('hidden');
        document.querySelector('.planner-shell')?.classList.remove('hidden');
      }
    }
    window.scrollTo({top:0,behavior:'smooth'});
  } else {
    document.body.classList.remove('focus-mode');
    window.scrollTo({top:0,behavior:'smooth'});
  }
}

function routeFromHash() {
  const hash = location.hash.replace('#','').split('/')[0] || 'home';
  navigate(pageIdSet.has(hash) ? hash : 'home');
}

document.querySelectorAll('[data-page-link]').forEach(link => {
  link.addEventListener('click', e => {
    e.preventDefault();
    const page = link.dataset.pageLink;
    if (!pageIdSet.has(page)) return;
    history.pushState(null,'','#' + page);
    navigate(page);
    closeMobileMenu();
  });
});
window.addEventListener('popstate', routeFromHash);
window.addEventListener('hashchange', routeFromHash);
routeFromHash();
function projectCatalogItem(id) {
  return [...(PROJECT_CATALOG.common || []).map(([id,label,flow]) => ({id,label,flow})), ...(PROJECT_CATALOG.categories || []).flatMap(c => c.items.map((label,i) => ({id:`${c.id}-${i}`,label,flow:'general_project',category:c.label})))]
    .find(x => x.id === id) || null;
}
function projectLabel(projectType, project = null) {
  return project?.projectCatalogLabel || project?.answers?.projectCatalogLabel || (projectType === 'general_project' && (project?.answers?.projectCatalogId || selectedCatalogId) ? projectCatalogItem(project?.answers?.projectCatalogId || selectedCatalogId)?.label : null) || PROJECTS[projectType]?.label || projectType;
}

function savedProjects() {
  return listSavedProjects(storage);
}

function renderSavedProjects() {
  const root = $('resume');
  if (!root) return;
  const projects = savedProjects();
  root.classList.remove('hidden');
  root.innerHTML = `
    <div class="resume-inner">
      <div class="resume-intro">
        <div class="eyebrow">PICK UP WHERE YOU LEFT OFF</div>
        <h2>${projects.length ? 'Your saved projects.' : 'Your project can stay with you.'}</h2>
        <p>${projects.length
          ? 'Projects are saved on this browser. Open one to continue exactly where you left off.'
          : 'No account is required. Start a project and it will be saved on this browser so you can return later.'}</p>
        <div class="resume-tools">
          <button type="button" class="secondary" id="importProject">Import project file</button>
          <input id="importProjectInput" type="file" accept=".json,application/json" class="file-input" aria-label="Import a saved project file">
          <span class="resume-storage-note">Browser-saved · automatically expires after 30 days of inactivity</span>
        </div>
      </div>
      ${projects.length ? `<div class="resume-list">${projects.slice(0,8).map((p,index) => {
        const completed = (p.steps || []).filter(s => s.status === 'complete').length;
        const total = (p.steps || []).length || 0;
        const key = projectSaveKeyFor(p);
        return '<div class="resume-card">' +
          '<button type="button" class="resume-open" data-resume-key="' + escape(key) + '">' +
            '<b>' + escape(projectLabel(p.type, p)) + '</b>' +
            '<strong>' + escape(p.property.resolvedAddress) + '</strong>' +
            '<small>' + completed + ' / ' + total + ' steps complete · saved ' + formatSavedDate(p.updatedAt) + '</small>' +
          '<em class="resume-open-label">Open →</em>' +
          '</button>' +
          '<button type="button" class="resume-delete" data-delete-key="' + escape(key) + '" aria-label="Delete saved project" title="Delete saved project"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 8v10M12 8v10M16 8v10M5 5h14M9 5l1-2h4l1 2M6 5l1 16h10l1-16"/></svg></button>' +
        '</div>';
      }).join('')}</div>` : '<div class="resume-empty"><strong>No projects saved yet.</strong><span>Your first generated plan will appear here.</span></div>'}
    </div>`;
  root.querySelectorAll('[data-resume-key]').forEach(btn => {
    btn.addEventListener('click', () => resumeSavedProject(btn.dataset.resumeKey));
  });
  root.querySelectorAll('[data-delete-key]').forEach(btn => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.deleteKey;
      const saved = JSON.parse(storage.get(key) || 'null');
      if (!saved) return;
      const name = projectLabel(saved.type, saved) + ' · ' + saved.property.resolvedAddress;
      if (!window.confirm('Delete this saved project?\n\n' + name)) return;
      storage.remove(key);
      if (projectSaveKey() === key) startNewProjectState();
      renderSavedProjects();

    });
  });
  $('importProject')?.addEventListener('click', () => $('importProjectInput')?.click());
  $('importProjectInput')?.addEventListener('change', async e => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const imported = JSON.parse(await file.text());
      if (importSavedProject(imported)) {
        renderSavedProjects();
        resumeSavedProject(projectSaveKeyFor(imported));
      } else {
        window.alert('That file is not a valid Home Project Planner project.');
      }
    } catch {
      window.alert('The project file could not be read.');
    } finally {
      e.target.value = '';
    }
  });
}

const feedbackForm = $('feedbackForm');
if (feedbackForm) {
  const feedbackStatus = $('feedbackStatus');
  const feedbackSubmit = $('feedbackSubmit');
  const feedbackProgress = $('feedbackProgress');
  const feedbackFieldset = $('feedbackFields');
  const feedbackEmail = $('feedbackEmail');
  const feedbackMessage = $('feedbackMessage');
  const feedbackHoneypot = $('feedbackWebsite');
  let feedbackSubmitting = false;
  const feedbackChoiceInputs = [...feedbackForm.querySelectorAll('.feedback-choice-input')];

  function updateFeedbackProgress() {
    const completed = new Set(
      feedbackChoiceInputs.filter(input => input.checked).map(input => input.name)
    ).size;
    const total = 4;
    if (feedbackProgress) {
      feedbackProgress.style.setProperty('--feedback-progress', Math.round(completed / total * 100) + '%');
      feedbackProgress.querySelector('strong').textContent = completed + ' / ' + total;
      feedbackProgress.querySelector('span').textContent =
        completed === total ? 'Core questions complete' : 'Quick questions completed';
    }
    feedbackForm.classList.toggle('feedback-ready', completed === total);
  }

  function setFeedbackBusy(busy) {
    feedbackSubmitting = busy;
    feedbackFieldset.disabled = busy;
    feedbackSubmit.disabled = busy;
    feedbackSubmit.setAttribute('aria-busy', String(busy));
    feedbackSubmit.classList.toggle('is-submitting', busy);
    feedbackSubmit.querySelector('.feedback-submit-label').textContent =
      busy ? 'Sending feedback' : 'Submit feedback';
    feedbackSubmit.querySelector('.feedback-submit-icon').textContent = busy ? '…' : '→';
  }

  function clearFeedbackStatus() {
    feedbackStatus.textContent = '';
    feedbackStatus.className = 'feedback-status';
  }

  feedbackChoiceInputs.forEach(input => {
    input.addEventListener('change', () => {
      updateFeedbackProgress();
      clearFeedbackStatus();
    });
  });

  feedbackMessage?.addEventListener('input', () => {
    const count = $('feedbackCharacterCount');
    if (count) count.textContent = feedbackMessage.value.length + ' / 3000';
  });

  feedbackForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (feedbackSubmitting) return;

    clearFeedbackStatus();

    if (!feedbackForm.checkValidity()) {
      feedbackForm.reportValidity();
      return;
    }

    const payload = {
      role: feedbackForm.elements.role.value,
      project: feedbackForm.elements.project.value,
      usefulness: feedbackForm.elements.usefulness.value,
      newInformation: feedbackForm.elements.newInformation.value,
      feedback: feedbackForm.elements.feedback.value.trim(),
      contactEmail: feedbackEmail?.value.trim() || '',
      website: feedbackHoneypot?.value.trim() || ''
    };

    setFeedbackBusy(true);
    feedbackStatus.className = 'feedback-status submitting';
    feedbackStatus.textContent = 'Sending your feedback securely…';

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);

    try {
      const response = await fetch('/api/feedback', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json'
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });

      let result = null;
      try {
        result = await response.json();
      } catch {}

      if (!response.ok) {
        throw new Error(result?.error || 'Feedback could not be submitted.');
      }

      feedbackForm.reset();
      feedbackStatus.className = 'feedback-status success';
      feedbackStatus.innerHTML =
        '<strong>Feedback received.</strong><span>Your response was saved securely.</span>';
      feedbackForm.classList.remove('feedback-ready');
      const count = $('feedbackCharacterCount');
      if (count) count.textContent = '0 / 3000';
      updateFeedbackProgress();
    } catch (error) {
      feedbackStatus.className = 'feedback-status error';
      feedbackStatus.textContent = error?.name === 'AbortError'
        ? 'The server did not respond in time. Your answers are still here. Please try again.'
        : 'We could not save your feedback. Your answers are still here. Please try again.';
    } finally {
      clearTimeout(timeoutId);
      setFeedbackBusy(false);
      updateFeedbackProgress();
    }
  });

  updateFeedbackProgress();
}

function formatSavedDate(value) {
  if (!value) return 'recently';
  try { return new Date(value).toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'}); }
  catch { return 'recently'; }
}

function importSavedProject(project) {
  if (!STORAGE_AVAILABLE) return false;
  if (!project?.type || !project?.property?.resolvedAddress || !Array.isArray(project.steps)) return false;
  return Boolean(saveProject(storage, {
    ...project,
    id: project.id || null,
    steps: project.steps.map(s => ({...s, status: s.status === 'complete' ? 'complete' : 'not_started'}))
  }));
}

function projectSaveKeyFor(project) {
  if (project?.storageKey) return project.storageKey;
  if (project?.id) return storageKeyForId(project.id);
  return null;
}

function resumeSavedProject(key) {
  const saved = loadProject(storage, key);
  if (!saved) { renderSavedProjects(); return; }
  hppTrack('project_resumed', saved.type);
  startNewProjectState();
  trackedOnce.add('project_started').add('plan_generated');
  const state = restoreProjectState(saved);
  applyProjectState(state);
  if (!activeProjectId) activeProjectId = saved.id || null;
  let plan;
  try {
    plan = buildPlan(type, property, answers);
  } catch {
    // A damaged record must not leave half of it loaded or crash the page.
    startNewProjectState();
    renderSavedProjects();
    window.alert('This saved project could not be opened. Your other saved projects are unaffected.');
    return;
  }
  history.pushState(null,'','#plan');
  navigate('plan');
  renderResult(plan, {resume:true, saved});
}

renderSavedProjects();

const heroGraphic = document.querySelector('.hero-graphic');
const heroStart = $('heroStart');

if (heroGraphic && heroStart && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
  const lessonDot = document.createElement('span');
  lessonDot.className = 'lesson-dot';
  lessonDot.setAttribute('aria-hidden', 'true');
  document.body.appendChild(lessonDot);

  setTimeout(() => {
    const dot = heroGraphic.querySelector('.site-point');
    if (!dot) {
      lessonDot.remove();
      return;
    }

    const a = dot.getBoundingClientRect();
    const b = heroStart.getBoundingClientRect();
    const sx = a.left + a.width / 2;
    const sy = a.top + a.height / 2;
    const ex = b.left + b.width * .52;
    const ey = b.top + b.height * .52;
    const dx = ex - sx;
    const dy = ey - sy;

    lessonDot.style.left = sx + 'px';
    lessonDot.style.top = sy + 'px';

    if (typeof lessonDot.animate !== 'function') {
      lessonDot.style.opacity = '1';
      lessonDot.style.transform = 'translate(-50%,-50%) scale(1)';
      setTimeout(() => lessonDot.remove(), 900);
      return;
    }

    lessonDot.animate([
      { transform:'translate(-50%,-50%) translate(0,0) scale(.82)', opacity:0 },
      { transform:'translate(-50%,-50%) translate(0,-24px) scale(1)', opacity:1, offset:.12 },
      { transform:'translate(-50%,-50%) translate(' + (dx*.20) + 'px,' + (dy*.20-16) + 'px) scale(1)', opacity:1, offset:.34 },
      { transform:'translate(-50%,-50%) translate(' + (dx*.46) + 'px,' + (dy*.46-9) + 'px) scale(1)', opacity:1, offset:.56 },
      { transform:'translate(-50%,-50%) translate(' + (dx*.76) + 'px,' + (dy*.76-3) + 'px) scale(1)', opacity:1, offset:.79 },
      { transform:'translate(-50%,-50%) translate(' + dx + 'px,' + dy + 'px) scale(1)', opacity:1, offset:1 }
    ], {
      duration:2200,
      easing:'cubic-bezier(.22,.72,.18,1)',
      fill:'forwards'
    }).finished.then(async () => {
      // Hold the dot on the button long enough to read and physically tap it.
      heroStart.classList.add('guided-hover');
      await new Promise(resolve => setTimeout(resolve, 260));

      spawnButtonSparks(heroStart);
      spawnButtonEcho(heroStart);
      heroStart.classList.add('guided-click','hero-breathe');
      const fade = lessonDot.animate([
        { transform:'translate(-50%,-50%) scale(1)', opacity:1 },
        { transform:'translate(-50%,-50%) scale(.72)', opacity:.72, offset:.45 },
        { transform:'translate(-50%,-50%) scale(.18)', opacity:0, offset:1 }
      ], {
        duration:560,
        easing:'cubic-bezier(.25,.1,.25,1)',
        fill:'forwards'
      });

      await fade.finished;
      heroStart.classList.remove('guided-hover','guided-click');
      lessonDot.remove();
    }).catch(() => lessonDot.remove());
  }, 450);
}

function spawnButtonEcho(button) {
  const rect = button.getBoundingClientRect();
  const echo = document.createElement('span');
  echo.className = 'button-echo';
  echo.style.left = rect.left + 'px';
  echo.style.top = rect.top + 'px';
  echo.style.width = rect.width + 'px';
  echo.style.height = rect.height + 'px';
  document.body.appendChild(echo);
  setTimeout(() => echo.remove(), 850);
}

function spawnButtonSparks(button) {
  const rect = button.getBoundingClientRect();
  const cx = rect.left + rect.width * .52;
  const cy = rect.top + rect.height * .52;
  const count = 18;

  for (let i = 0; i < count; i++) {
    const spark = document.createElement('span');
    spark.className = 'dot-spark';
    const angle = (Math.PI * 2 * i / count) + (Math.random() - .5) * .22;
    const distance = 30 + Math.random() * 48;
    const size = 3 + Math.random() * 3.5;

    spark.style.left = cx + 'px';
    spark.style.top = cy + 'px';
    spark.style.width = size + 'px';
    spark.style.height = Math.max(3, size * .55) + 'px';
    spark.style.setProperty('--dx', Math.cos(angle) * distance + 'px');
    spark.style.setProperty('--dy', Math.sin(angle) * distance + 'px');
    spark.style.setProperty('--rot', (angle * 180 / Math.PI) + 'deg');
    spark.style.setProperty('--delay', (Math.random() * .08) + 's');
    document.body.appendChild(spark);
    setTimeout(() => spark.remove(), 1050);
  }
}

function openMobileMenu() {
  const menu = $('mobileMenu');
  if (!menu) return;
  menu.classList.add('open');
  menu.setAttribute('aria-hidden','false');
  menu.inert = false;
  $('menuToggle')?.setAttribute('aria-expanded','true');
  $('mobileMenuClose')?.focus();
}
function closeMobileMenu(returnFocus = true) {
  const menu = $('mobileMenu');
  if (!menu) return;
  menu.classList.remove('open');
  menu.setAttribute('aria-hidden','true');
  menu.inert = true;
  $('menuToggle')?.setAttribute('aria-expanded','false');
  if (returnFocus) $('menuToggle')?.focus();
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && $('mobileMenu')?.classList.contains('open')) closeMobileMenu();
});
closeMobileMenu();

function updateProjectSummary() {
  const root = $('projectSummary');
  const label = $('projectSummaryLabel');
  if (!root || !label) return;
  const item = selectedCatalogId ? projectCatalogItem(selectedCatalogId) : null;
  const selectedButton = document.querySelector('[data-picker-project].selected');
  const differentSelected = document.querySelector('[data-picker-catalog].selected');
  const text = item?.label || selectedButton?.querySelector('b')?.textContent?.trim() || (differentSelected ? 'Choose a project from the library' : '');
  label.textContent = text;
  root.classList.toggle('hidden', !text);
}

function resetProjectSelection() {
  answers = {};
  selectedCatalogId = null;
  if ($('projectType')) $('projectType').value = '';
  document.querySelectorAll('[data-picker-project], [data-picker-catalog]').forEach(x => x.classList.remove('selected'));
  $('projectCatalog')?.classList.add('hidden');
  updateProjectSummary();
}

function selectProject(projectType, catalogId = null, {track = true} = {}) {
  if (track) trackOnce('project_started', projectType);
  answers = {};
  selectedCatalogId = catalogId || null;
  if ($('projectType')) $('projectType').value = projectType;
  if (catalogId) {
    const item = projectCatalogItem(catalogId);
    if (item) answers = {projectCatalogId:item.id, projectCatalogLabel:item.label};
  }
  document.querySelectorAll('[data-picker-project]').forEach(x => {
    x.classList.toggle('selected', x.dataset.pickerProject === projectType && (!catalogId || x.dataset.catalogId === catalogId));
  });
  document.querySelector('[data-picker-catalog]')?.classList.remove('selected');
  $('projectCatalog')?.classList.add('hidden');
  updateProjectSummary();
}

document.querySelectorAll('[data-project-start]').forEach(card => {
  card.addEventListener('click', () => {
    startNewProjectState();
    selectProject(card.dataset.projectStart, card.dataset.projectCatalog || card.dataset.projectStart);
    history.pushState(null,'','#plan');
    navigate('plan');
    window.scrollTo({top:0,behavior:'smooth'});
    setTimeout(() => $('address')?.focus(), 250);
  });
});

// "Start planning" entry links begin a brand new project through the same
// fresh-project path as the "Start another project" button.
document.querySelectorAll('#home a[data-page-link="plan"]').forEach(link => {
  link.addEventListener('click', () => startNewProjectState());
});

$('menuToggle')?.addEventListener('click', openMobileMenu);
$('mobileMenuClose')?.addEventListener('click', closeMobileMenu);
$('mobileMenu')?.querySelectorAll('[data-page-link]').forEach(link => link.addEventListener('click', () => closeMobileMenu(false)));

function setCatalogSelection(id) {
  const item = projectCatalogItem(id);
  if (!item) return;
  trackOnce('project_started', item.flow);
  selectedCatalogId = item.id;
  answers = {projectCatalogId:item.id, projectCatalogLabel:item.label};
  if ($('projectType')) {
    const option = [...$('projectType').options].find(o => o.dataset.catalogId === item.id);
    $('projectType').value = option?.value || item.flow || 'general_project';
  }
  document.querySelectorAll('[data-picker-project]').forEach(x => x.classList.remove('selected'));
  document.querySelector('[data-picker-catalog]')?.classList.add('selected');
  updateProjectSummary();
  renderProjectCatalog();
}
function renderProjectCatalog() {
  const root = $('projectCatalog');
  if (!root) return;
  const all = PROJECT_CATALOG.categories || [];
  const selected = selectedCatalogId ? projectCatalogItem(selectedCatalogId) : null;
  root.innerHTML =
    '<div class="catalog-heading"><div><div class="eyebrow">DIFFERENT PROJECT</div><h3>Find the work you are actually doing.</h3><p class="small">Choose from broader categories, then pick the closest description.</p>' +
    (selected ? '<div class="catalog-selected">Selected: <b>' + escape(selected.label) + '</b></div>' : '') +
    '</div><input id="catalogSearch" type="search" placeholder="Search projects…" aria-label="Search projects"></div><div class="catalog-grid">' +
    all.map(c => '<section class="catalog-category"><div class="catalog-category-header"><b>' + escape(c.label) + '</b><span>' + c.items.length + ' options</span></div><div>' +
      c.items.map((label,i) => '<button type="button" class="catalog-item ' + (selectedCatalogId === c.id + '-' + i ? 'selected' : '') + '" data-catalog-id="' + escape(c.id + '-' + i) + '">' + escape(label) + '<span>→</span></button>').join('') +
    '</div></section>').join('') + '</div>';
  root.querySelectorAll('.catalog-item').forEach(btn => btn.onclick = () => setCatalogSelection(btn.dataset.catalogId));
  $('catalogSearch').oninput = e => {
    const query = e.target.value.trim().toLowerCase();
    root.querySelectorAll('.catalog-category').forEach(cat => {
      let visible = 0;
      cat.querySelectorAll('.catalog-item').forEach(btn => {
        const show = !query || btn.textContent.toLowerCase().includes(query);
        btn.classList.toggle('hidden', !show);
        if (show) visible++;
      });
      cat.classList.toggle('hidden', visible === 0);
      if (query && visible) cat.classList.remove('hidden');
    });
  };
}
document.querySelectorAll('[data-picker-project]').forEach(btn => {
  btn.addEventListener('click', () => selectProject(btn.dataset.pickerProject, btn.dataset.catalogId || null));
});

document.querySelector('[data-picker-catalog]')?.addEventListener('click', () => {
  resetProjectSelection();
  if ($('projectType')) $('projectType').value = '__catalog';
  const different = document.querySelector('[data-picker-catalog]');
  different?.classList.add('selected');
  renderProjectCatalog();
  $('projectCatalog')?.classList.remove('hidden');
  updateProjectSummary();
  $('projectCatalog')?.scrollIntoView({behavior:'smooth',block:'nearest'});
});

const projectSelect = $('projectType');
projectSelect?.addEventListener('change', () => {
  if (projectSelect.value === '__catalog') {
    resetProjectSelection();
    projectSelect.value = '__catalog';
    const different = document.querySelector('[data-picker-catalog]');
    different?.classList.add('selected');
    renderProjectCatalog();
    $('projectCatalog')?.classList.remove('hidden');
    updateProjectSummary();
    return;
  }
  if (!projectSelect.value) return;
  const option = projectSelect.selectedOptions[0];
  selectProject(projectSelect.value, option?.dataset.catalogId || null);
});

(function tagCommonProjectOptions(){
  const ids = ['basement_finish','bathroom_renovation','kitchen_renovation','deck','addition','garage','adu','exterior','roofing','site'];
  ids.forEach(id => {
    const item = projectCatalogItem(id);
    if (!item) return;
    const option = [...(projectSelect?.options || [])].find(o => o.textContent.trim() === item.label);
    if (option) option.dataset.catalogId = item.id;
  });
})();

// Guide links such as #plan/deck open with that project chosen. Not counted as
// a start: the visitor has not done anything in the planner yet.
const linkedProject = (PROJECT_CATALOG.common || []).find(([id]) => location.hash === '#plan/' + id);
if (linkedProject) selectProject(linkedProject[2], linkedProject[0], {track: false});

if (addressInput) {
  addressInput.addEventListener('input', () => {
    const value = addressInput.value.trim().slice(0, 200);
    clearTimeout(suggestionTimer);
    if (!value) {
      suggestions.innerHTML = '';
      suggestions.classList.add('hidden');
      return;
    }
    suggestionTimer = setTimeout(async () => {
      const request = ++suggestionRequest;
      try {
        const matches = await searchAddresses(value);
        if (request !== suggestionRequest) return;
        renderSuggestions(matches);
      } catch {
        suggestions.innerHTML = '<div class="suggestion-empty">Address search is temporarily unavailable. You can still try the full address.</div>';
        suggestions.classList.remove('hidden');
      }
    }, 160);
  });

  addressInput.addEventListener('keydown', e => {
    if (e.key === 'Escape') { suggestions.classList.add('hidden'); addressInput.setAttribute('aria-expanded','false'); }
    if (e.key === 'Enter' && suggestions.querySelector('[role="option"]')) {
      e.preventDefault();
      suggestions.querySelector('[role="option"]').click();
    }
  });
}

document.addEventListener('click', e => {
  if (!e.target.closest('.address-wrap')) { suggestions?.classList.add('hidden'); addressInput?.setAttribute('aria-expanded','false'); }
});

async function searchAddresses(value) {
  const boundedValue = String(value || '').trim().slice(0, 200);
  if (!boundedValue) return [];
  const u = new URL('https://gisweb.newtonma.gov/server/rest/services/Data/MapServer/12/query');
  u.searchParams.set('where', `UPPER(Address) LIKE UPPER('${boundedValue.replace(/'/g, "''")}%')`);
  u.searchParams.set('outFields', 'Address,AddressID,Number,NumberSuffix,FullStName,City,ZipCode');
  u.searchParams.set('orderByFields', 'Address ASC');
  u.searchParams.set('resultRecordCount', '8');
  u.searchParams.set('returnGeometry', 'false');
  u.searchParams.set('f', 'json');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  let res;
  try {
    res = await fetch(u, {signal: controller.signal});
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error('Address search timed out. Please try again.');
    throw error;
  } finally {
    clearTimeout(timeout);
  }
  if (!res.ok) throw new Error('Address search failed');
  const data = await res.json();
  if (data.error) throw new Error(data.error.message || 'Address search failed');
  return (data.features || []).map(f => f.attributes).filter(x => x.Address);
}

function renderSuggestions(matches) {
  suggestions.innerHTML = matches.length
    ? matches.map(x => `<button type="button" class="suggestion" role="option" data-address="${escape(x.Address)}"><strong>${escape(x.Address)}</strong><span>${escape(x.City || 'Newton')}${x.ZipCode ? ' · ' + escape(x.ZipCode) : ''}</span></button>`).join('')
    : '<div class="suggestion-empty">No official Newton GIS address matches yet.</div>';
  suggestions.classList.remove('hidden');
  addressInput?.setAttribute('aria-expanded','true');
  suggestions.querySelectorAll('.suggestion').forEach(btn => {
    btn.onclick = () => {
      addressInput.value = btn.dataset.address;
       addressInput.setAttribute('aria-expanded','false');
      suggestions.classList.add('hidden');
      $('resolve').focus();
    };
  });
}

$('resolve').onclick = async () => {
  const error = $('error');
  const address = addressInput?.value.trim() || '';
  const chosenType = projectSelect?.value || '';
  error?.classList.add('hidden');

  if (address.length > 200) {
    error.textContent = 'Please keep the property address under 200 characters.';
    error.classList.remove('hidden');
    addressInput?.focus();
    return;
  }
  if (!address) {
    error.textContent = 'Please enter your Newton property address before continuing.';
    error.classList.remove('hidden');
    addressInput?.focus();
    return;
  }
  if (!chosenType || chosenType === '__catalog') {
    error.textContent = 'Please choose the type of project you are planning before continuing.';
    error.classList.remove('hidden');
    document.querySelector('.project-picker-label')?.scrollIntoView({behavior:'smooth',block:'center'});
    return;
  }

  $('resolve').disabled = true;
  $('resolve').textContent = 'Checking property…';
  $('resolve').setAttribute('aria-busy','true');
  try {
    const resolved = await resolveProperty(address);
    const catalogId = selectedCatalogId;
    const state = createEmptyProjectState();
    state.property = resolved;
    state.type = chosenType;
    state.selectedCatalogId = catalogId || null;
    state.answers = catalogId
      ? {projectCatalogId:catalogId, projectCatalogLabel:projectCatalogItem(catalogId)?.label || null}
      : {};
    // Keep the id created when this project was started; never derive it from inputs.
    // Reuse the id only for a project that has not been saved yet; a new
    // address lookup after a saved plan starts a new project, so the saved
    // plan is never overwritten.
    const continuesProject = !activeProjectId || !storage.get(storageKeyForId(activeProjectId));
    state.id = activeProjectId && continuesProject ? activeProjectId : newProjectId();
    if (!continuesProject) trackedOnce.clear();
    applyProjectState(state);
    trackOnce('project_started', chosenType);
    trackOnce('property_checked', chosenType);
    history.pushState(null,'','#plan');
    renderQuestions();
  } catch (e) {
    error.textContent = e.message;
    error.classList.remove('hidden');
  } finally {
    $('resolve').removeAttribute('aria-busy');
    $('resolve').disabled = false;
    $('resolve').textContent = 'Check property & continue';
  }
};
function renderQuestions() {
  document.body.classList.add('focus-mode');
  pageIds.forEach(id => $(id)?.classList.remove('page-active'));
  $('plan').classList.add('page-active');
  const q = $('questions');
  q.classList.remove('hidden');
  q.innerHTML = '<header class="dossier-title">' + propertyHeader() + '</header><div class="dossier-body"><aside id="dossierIndex" class="dossier-index" aria-label="Project questions"></aside><div id="questionCard"></div></div>' + propertyEvidenceBlock(property);
  renderQuestionCard();
  window.scrollTo({top:0,behavior:'smooth'});
}

function propertyHeader() {
  return `<div class="eyebrow">PROPERTY FOUND</div>
    <h2>${escape(property.resolvedAddress)}</h2>${nonResidentialNote(property)}
    <div class="notice"><b>We ask only what can change the plan.</b> If you do not know an answer, choose “I'm not sure.” We will ask clarifying questions instead of making you guess.</div>`;
}

function visiblePropertyEvidence(property) {
  return (property.evidence || []).filter(item => {
    const value = item?.value;
    return value !== null && value !== undefined && value !== '' &&
      !/^none returned/i.test(String(value)) &&
      !/^not returned/i.test(String(value)) &&
      !/^not resolved/i.test(String(value)) &&
      !/^no mapped signal/i.test(String(value));
  });
}

function propertyFactsMarkup(property) {
  const visible = visiblePropertyEvidence(property);
  if (!visible.length) return '';
  return '<div class="facts compact-facts">' + visible.map(x =>
    '<span><b>' + escape(x.label) + '</b><strong>' + escape(/zoning/i.test(x.label) && String(x.value) === String(property.zoningDistrict) ? zoningLabel(x.value) : String(x.value)) + '</strong></span>'
  ).join('') + '</div>';
}

function propertyEvidenceBlock(property) {
  if (!visiblePropertyEvidence(property).length) return '';
  return '<section class="property-evidence-below">' +
    '<div class="section-heading"><div><div class="eyebrow">PROPERTY</div><h2>Property facts</h2></div><span class="small">Official Newton GIS context</span></div>' +
    propertyFactsMarkup(property) +
  '</section>';
}

function questionWhy(q) {
  if (q.why) return q.why;
  const t = String(q.text || '').toLowerCase();
  if (t.includes('electrical')) return 'Electrical scope can create a separate permit and inspection path.';
  if (t.includes('plumbing') || t.includes('bathroom')) return 'This can change the plumbing, building, or inspection path.';
  if (t.includes('gas')) return 'Gas scope can create a separate permit and inspection path.';
  if (t.includes('structur')) return 'Structural work can change the building-plan, engineering, and inspection requirements.';
  if (t.includes('window') || t.includes('door') || t.includes('exterior')) return 'Exterior changes can trigger additional zoning, historic, tree, or site review.';
  if (t.includes('tree') || t.includes('grading') || t.includes('excavat') || t.includes('site')) return 'Site work can trigger property-specific review.';
  if (q.kind === 'number') return 'This helps determine which thresholds, dimensions, or review steps may apply.';
  return 'This answer can change which requirements and follow-up questions apply to the project.';
}
const clarifierFor = clarifierForQuestion;

function applyClarificationInference(q, value) {
  if (!q?.parentId) return false;
  if (q.followUpGroup) {
    const before = answers[q.parentId];
    flow.applyFollowUps(q.parentId, {answers, clarifierState, clarificationMeta});
    return answers[q.parentId] !== before;
  }
  const inferred = inferClarifiedAnswer(q.parentId, value);
  if (!inferred) {
    // Unresolved follow-up: the original answer returns to "unsure", never a guess.
    const parentAnswer = flow.parentAnswerAfterClarifier(null, value, !!clarificationMeta[q.id]);
    delete clarificationMeta[q.id];
    if (parentAnswer) answers[q.parentId] = parentAnswer;
    return false;
  }
  answers[q.parentId] = inferred;
  clarificationMeta[q.id] = {
    parentId:q.parentId,
    inferredAnswer:inferred,
    value,
    questionId:q.id
  };
  return true;
}
function flowContext() {
  return {answers, clarificationMeta, clarifierState, flowQuestions: PROJECTS[type]?.questions || []};
}
function questionCluster(all, index) {
  const cluster = flow.questionCluster(all, index, flowContext());
  if (cluster[1]) clarifierQuestionMemory[cluster[0].id] = cluster[1].id;
  return cluster;
}
function clusterValue(q) { return flow.clusterValue(q, flowContext()); }
function optionLabel(q, value) {
  if (value === 'yes') return 'Yes';
  if (value === 'no') return 'No';
  return q.options?.find(([v]) => v === value)?.[1] || String(value);
}
function clarificationSelectionLabel(q, value) {
  const values = Array.isArray(value) ? value : [value];
  return values.map(v => q.options?.find(([optionValue]) => optionValue === v)?.[1] || v).join(', ');
}
function nextQuestionIndex(all, currentIndex) { return flow.nextQuestionIndex(all, currentIndex, flowContext()); }
function previousQuestionIndex(all, currentIndex) { return flow.previousQuestionIndex(all, currentIndex, flowContext()); }
function backIndex(all, currentIndex) {
  const r = flow.backFromHistory(all, visitHistory, all[currentIndex]?.id);
  visitHistory = r.history;
  return r.index >= 0 ? r.index : previousQuestionIndex(all, currentIndex);
}
function renderQuestionCard({animate=false, keepActive=false} = {}) {
  const all = getQuestions(type, answers);
  const card = $('questionCard');
  if (keepActive) questionIndex = flow.indexOfActive(all, activeQuestionId, questionIndex);
  activeQuestionId = all[questionIndex]?.id || null;
  if (questionIndex >= all.length) { renderReview(all); return; }
  const dossierIndex = $('dossierIndex');
  if (dossierIndex) dossierIndex.innerHTML = '<div class="eyebrow">PROJECT DOSSIER</div><strong class="dossier-project">' + escape(projectLabel(type)) + '</strong><p class="small dossier-count">' + all.filter(q => !q.parentId && answers[q.id] !== undefined).length + ' of ' + all.filter(q => !q.parentId).length + ' questions answered</p><ol>' + all.filter(q => !q.parentId).map(q => '<li class="' + (q.id === activeQuestionId ? 'dossier-active' : '') + '"' + (q.id === activeQuestionId ? ' aria-current="step"' : '') + '><span>' + escape(q.text) + '</span><b aria-label="' + (answers[q.id] === 'unsure' ? 'Needs confirmation' : answers[q.id] !== undefined ? 'Answered' : 'Not answered') + '">' + (answers[q.id] === 'unsure' ? '?' : answers[q.id] !== undefined ? '✓' : '—') + '</b></li>').join('') + '</ol>';
  const dossierList = dossierIndex?.querySelector('ol');
  const dossierActive = dossierList?.querySelector('.dossier-active');
  if (dossierList && dossierActive) dossierList.scrollTop = Math.max(0, dossierActive.offsetTop - dossierList.offsetTop - 60);
  const cluster = questionCluster(all, questionIndex);
  const stepProgress = flow.progressFor(all, questionIndex, flowContext(), visitHistory);
  const progress = stepProgress.percent;
  const progressLabel = 'Question ' + stepProgress.position + (stepProgress.atLeast ? ' of at least ' : ' of ') + stepProgress.total;
  const controls = cluster.map((q,i) => {
    const current = clusterValue(q);
    const inference = i === 0 ? Object.values(clarificationMeta).find(meta => meta.parentId === q.id) : null;
    const meta = q.parentId && !q.followUpGroup ? clarificationMeta[q.id] : null;
    const groupMeta = i === 0 ? clarificationMeta['__followups_' + q.id] : null;
    const groupNotice = groupMeta?.inferredAnswer === 'unsure'
      ? '<div class="clarifier-inference followup-selected" role="status"><span class="clarifier-inference-icon" aria-hidden="true">✓</span><div><strong>We kept “I’m not sure.”</strong> Your plan will list this under what still needs to be confirmed. You can still change it.</div></div>'
      : groupMeta
      ? '<div class="clarifier-inference followup-selected" role="status"><span class="clarifier-inference-icon" aria-hidden="true">✓</span><div><strong>We selected “' + escape(optionLabel(q, groupMeta.inferredAnswer)) + '” for you</strong> based on your answer to the follow-up. You can still change it.</div></div>'
      : '';
    const inferenceNotice = i > 0 && meta
      ? '<div class="clarifier-inference" role="note"><span class="clarifier-inference-icon" aria-hidden="true">✓</span><div><strong>We recorded ' + escape(meta.inferredAnswer === 'yes' ? 'Yes' : 'No') + '.</strong> You chose “' + escape(clarificationSelectionLabel(q, meta.value)) + '”, so we used that to resolve the original answer.</div><button type="button" class="clarifier-change" data-change-clarifier="' + escape(q.id) + '">Change answer</button></div>'
      : '';
    return '<div class="inline-question ' + (i ? 'clarifier-question ' : '') + (meta ? 'clarifier-inferred' : '') + '">' +
      (i ? '<div class="clarifier-connector" aria-hidden="true"></div>' : '') +
      '<div class="eyebrow">' + (i ? 'CLARIFYING QUESTION' : 'PROJECT SCOPE') + '</div>' +
      '<h1>' + escape(q.text) + '</h1>' +
      (!i && questionContext(q, property) ? '<div class="question-context" role="note">' + escape(questionContext(q, property)) + '</div>' : '') +
      inferenceNotice + groupNotice +
      (q.note ? '<div class="question-context" role="note">' + escape(q.note) + '</div>' : '') +
      (!i && answers[q.id] === 'unsure' ? '<div class="question-context unsure-guidance" role="note" aria-live="polite"><strong>Not sure? Here is what this means.</strong> ' + escape(unsureGuidance(q)) + (cluster[1]?.followUpGroup ? ' Answer the short question below and HPP will choose this answer for you.' : cluster.length > 1 ? ' Answer the clarifying question below if you can — HPP will use it to settle this question. If you still don\'t know, choose “I still don\'t know” and HPP will list it under what still needs to be confirmed.' : ' You can keep “I\'m not sure” and continue — HPP will list this under what still needs to be confirmed, or choose an answer now if you know it.') + '</div>' : '') +
      (q.kind === 'choice' || q.kind === 'multi' ? choiceControl(q,current,q.id,inference?.inferredAnswer || null,Boolean(meta)) : q.kind === 'text' ? textControl(q,current,q.id) : numberControl(q,current,q.id)) +
      '<details class="question-why"><summary>Why am I being asked this?</summary><p>' + escape(questionWhy(q)) + '</p></details>' +
      '</div>';
  }).join('');

  const clusterComplete = cluster.every(q => {
    const current = clusterValue(q);
    return questionValueComplete(q, current);
  });
  const reachesEnd = nextQuestionIndex(all, questionIndex) >= all.length;
  const actionLabel = reachesEnd && clusterComplete ? 'Review my answers' : 'Continue';

  card.innerHTML = '<div class="question-progress"><span>' + progressLabel + '</span><span>' + progress + '%</span></div><div class="progress"><div style="width:' + progress + '%"></div></div><div class="question-card' + (animate ? ' question-transition' : '') + '"><div class="question-stack">' + controls + '</div><div id="questionHint" class="small hint"></div><div class="question-actions"><button type="button" id="backQuestion" class="secondary" ' + (questionIndex===0?'disabled':'') + '>Back</button>' +
    (editingFromReview ? '<button type="button" id="returnToReview" class="secondary">Return to review</button>' : '') +
    (cluster[cluster.length-1]?.optional ? '<button type="button" id="skipQuestion" class="secondary">' + escape(cluster[cluster.length-1].skipLabel || 'Skip') + '</button>' : '') +
    '<button type="button" id="nextQuestion">' + actionLabel + '</button></div></div>';

  card.querySelectorAll('[data-change-clarifier]').forEach(btn => {
    btn.onclick = () => {
      const clarifierId = btn.dataset.changeClarifier;
      const meta = clarificationMeta[clarifierId];
      if (!meta) return;
      answers[meta.parentId] = 'unsure';
      delete clarificationMeta[clarifierId];
      renderQuestionCard({animate:false, keepActive:true});
    };
  });

  card.querySelectorAll('.inline-question input').forEach(input => {
    input.addEventListener('change', () => {
      const q = cluster.find(x => x.id === input.dataset.questionId);
      if (!q) return;

      if (q.kind === 'multi') {
        const values = [...card.querySelectorAll('input[name="' + input.name + '"]:checked')].map(x => x.value);
        const normalized = flow.exclusiveMultiSelection(values, input.value, input.checked);
        card.querySelectorAll('input[name="' + input.name + '"]').forEach(x => {
          x.checked = normalized.includes(x.value);
        });
        if (flow.isSyntheticClarifier(q)) clarifierState[q.id] = normalized;
        else { answers[q.id] = normalized; if (q.parentId) clarifierState[q.id] = normalized; }
        const parentBefore = q.parentId ? answers[q.parentId] : undefined;
        const inferred = q.parentId ? applyClarificationInference(q, normalized) : false;
        card.querySelectorAll('input[name="' + input.name + '"]').forEach(x => x.closest('.choice')?.classList.toggle('selected', x.checked));
        // Re-render whenever the original answer changed so its control never shows a stale Yes/No.
        if (inferred || (q.parentId && answers[q.parentId] !== parentBefore)) renderQuestionCard({animate:false, keepActive:true});
        return;
      }

      if (q.parentId) {
        clarifierState[q.id] = input.value;
        if (!flow.isSyntheticClarifier(q)) answers[q.id] = input.value;
        const parentBefore = answers[q.parentId];
        const inferred = applyClarificationInference(q,input.value);
        if (inferred || answers[q.parentId] !== parentBefore) renderQuestionCard({animate:false, keepActive:true});
        else {
          input.closest('.choice-list')?.querySelectorAll('.choice').forEach(el => el.classList.remove('selected'));
          input.closest('.choice')?.classList.add('selected');
        }
        return;
      }

      const wasUnsure = answers[q.id] === 'unsure';
      answers[q.id] = input.value;
      flow.clearFollowUps(q.id, {clarifierState, clarificationMeta});
      input.closest('.choice-list')?.querySelectorAll('.choice').forEach(el => el.classList.remove('selected'));
      input.closest('.choice')?.classList.add('selected');

      if (input.value === 'unsure' || wasUnsure || cluster.length > 1) {
        renderQuestionCard({animate:false, keepActive:true});
      }
    });
  });

  card.querySelectorAll('.number-wrap input, .text-wrap textarea').forEach(input => {
    input.addEventListener('input', () => {
      // Keep typed values live in the DOM; Continue/Skip persists them.
    });
  });

  $('backQuestion').onclick = () => {
    if (questionIndex > 0) {
      questionIndex = backIndex(getQuestions(type, answers), questionIndex);
      renderQuestionCard();
    }
  };

  $('returnToReview')?.addEventListener('click', () => {
    if (!saveClusterValues(cluster)) {
      $('questionHint').textContent='Finish the questions shown above first, then return to review.';
      $('questionHint').classList.add('validation');
      return;
    }
    const rootId = cluster[0].id;
    if (visitHistory[visitHistory.length-1] !== rootId) visitHistory.push(rootId);
    // Stay in review-edit mode: if this edit made a new question apply, it is
    // asked first and the "Return to review" button stays available.
    questionIndex = getQuestions(type, answers).length;
    renderReview(getQuestions(type,answers));
    window.scrollTo({top:0,behavior:'smooth'});
  });

  $('skipQuestion')?.addEventListener('click', () => {
    const last=cluster[cluster.length-1];
    const rootId=cluster[0].id;
    if (visitHistory[visitHistory.length-1] !== rootId) visitHistory.push(rootId);
    if (flow.isSyntheticClarifier(last)) clarifierState[last.id]=null; else answers[last.id]=null;
    cleanupHiddenAnswers();
    void rootId;
    questionIndex = flow.nextUnansweredIndex(getQuestions(type, answers), flowContext());
    renderQuestionCard();
  });

  $('nextQuestion').onclick = () => {
    if (!saveClusterValues(cluster)) {
      const last = cluster[cluster.length-1];
      $('questionHint').textContent = last.optional
        ? `Enter an answer, or press “${last.skipLabel || 'Skip'}”.`
        : `Complete the questions shown above, or use “I'm not sure” to open a clarification.`;
      $('questionHint').classList.add('validation');
      return;
    }

    const rootId = cluster[0].id;
    if (visitHistory[visitHistory.length-1] !== rootId) visitHistory.push(rootId);
    const updated = getQuestions(type, answers);
    void rootId;
    questionIndex = flow.nextUnansweredIndex(updated, flowContext());
    renderQuestionCard({animate:true});
  };
}
function cleanupHiddenAnswers() {
  const visibleIds = new Set(getQuestions(type, answers).map(x=>x.id));
  const metadataIds = new Set(['projectCatalogId','projectCatalogLabel']);
  for (const key of Object.keys(answers)) {
    if (!visibleIds.has(key) && !metadataIds.has(key)) delete answers[key];
  }
}

function questionValueComplete(q, value) {
  if (q.kind === 'multi') return Array.isArray(value) && value.length > 0 && !flow.isAmbiguousMultiSelection(value);
  return value !== undefined;
}

function saveClusterValues(cluster) {
  for (const q of cluster) {
    const value = readQuestionValue(q);
    if (!questionValueComplete(q, value)) return false;
    if (flow.isSyntheticClarifier(q)) {
      clarifierState[q.id] = value;
    } else {
      answers[q.id] = value;
      if (q.parentId) clarifierState[q.id] = value;
    }
    if (q.parentId) applyClarificationInference(q, value);
  }
  cleanupHiddenAnswers();
  return true;
}

function choiceControl(q,current,name,inferredAnswer = null,lockInferred = false) {
  const values = q.kind === 'multi' ? (Array.isArray(current) ? current : []) : [current];
  const inputType = q.kind === 'multi' ? 'checkbox' : 'radio';
  const groupName = q.kind === 'multi' ? 'questionMulti-' + name : 'questionChoice-' + name;
  return '<div class="choice-list ' + (q.kind === 'multi' ? 'multi-choice-list' : '') + '">' +
    q.options.map(([value,label]) => {
      const selected = values.includes(value);
      const inferred = inferredAnswer && selected;
      return '<label class="choice ' + (selected ? 'selected ' : '') + (inferred ? 'inferred-choice' : '') + '"><input data-question-id="' + escape(name) + '" type="' + inputType + '" name="' + escape(groupName) + '" value="' + escape(value) + '" ' + (selected ? 'checked ' : '') + (lockInferred ? 'disabled ' : '') + '><span>' + escape(label) + '</span>' + (inferred ? '<small class="inferred-badge">Selected for you</small>' : '') + '</label>';
    }).join('') +
    '</div>';
}
function numberControl(q,current,id) {
  return '<div class="number-wrap"><input id="questionNumber-' + escape(id) + '" type="number" aria-label="' + escape(q.text + (q.unit ? ' (' + q.unit + ')' : '')) + '" min="' + (q.min ?? 0) + '" ' + (q.max != null ? 'max="' + q.max + '"' : '') + ' step="any" value="' + escape(current ?? '') + '" placeholder="Enter an estimate"><span>' + escape(q.unit || '') + '</span></div>';
}
function textControl(q,current,id) {
  return '<div class="text-wrap"><textarea id="questionText-' + escape(id) + '" rows="4" maxlength="500" aria-label="' + escape(q.text) + '" placeholder="Describe it briefly">' + escape(current ?? '') + '</textarea></div>';
}
function readQuestionValue(q) {
  if (q.kind === 'choice') return document.querySelector('input[name="questionChoice-' + q.id + '"]:checked')?.value;
  if (q.kind === 'multi') return [...document.querySelectorAll('input[name="questionMulti-' + q.id + '"]:checked')].map(input => input.value);
  if (q.kind === 'text') { const value = document.querySelector('#questionText-' + q.id)?.value.trim(); return value || (q.optional ? null : undefined); }
  const raw = document.querySelector('#questionNumber-' + q.id)?.value.trim();
  if (raw === '') return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < (q.min ?? 0) || (q.max != null && value > q.max)) return undefined;
  return value;
}
function renderReview(all) {
  const card = $('questionCard');
  const unanswered = all.filter(q => answers[q.id] === undefined && !q.optional);
  if (unanswered.length) {
    questionIndex = flow.clusterRootIndex(all, all.indexOf(unanswered[0]), flowContext());
    renderQuestionCard();
    return;
  }
  const unsure = all.filter(q => answers[q.id] === 'unsure');
  editingFromReview = false;
  if ($('dossierIndex')) $('dossierIndex').innerHTML = '<div class="eyebrow">PROJECT DOSSIER</div><strong class="dossier-project">' + escape(projectLabel(type)) + '</strong><p class="small">' + escape(property.resolvedAddress) + '</p>';
  card.innerHTML = '<div class="eyebrow">READY TO PLAN</div>' +
    '<h1>Review your project</h1>' +
    '<p class="muted">Everything below is editable. Select <b>Edit</b> beside any answer to jump directly to that question.</p>' +
    '<div class="review-list review-edit-list">' +
      all.map((q,i) => {
        const needsClarification = answers[q.id] === 'unsure';
        return '<div class="' + (needsClarification ? 'review-needs-clarification' : '') + '">' +
          '<span>' + escape(q.text) + '</span>' +
          '<b>' + escape(formatAnswer(q, answers[q.id])) + '</b>' +
          (needsClarification ? '<em class="review-flag" title="Needs clarification" aria-label="Needs clarification">!</em>' : '') +
          '<button type="button" class="review-edit" data-edit-question="' + i + '">Edit</button>' +
        '</div>';
      }).join('') +
    '</div>' +
    (unsure.length ? '<div class="notice review-clarification-notice"><b>' + unsure.length + ' answer' + (unsure.length === 1 ? '' : 's') + ' still need clarification.</b> Answers marked with <strong>!</strong> are the ones that remain uncertain.</div>' : '') +
    '<div class="question-actions"><button type="button" id="backQuestion" class="secondary">Back</button><button type="button" id="generatePlan">Generate project plan</button></div>';

  document.querySelectorAll('[data-edit-question]').forEach(btn => btn.onclick = () => {
    questionIndex = flow.clusterRootIndex(all, Number(btn.dataset.editQuestion), flowContext());
    editingFromReview = true;
    renderQuestionCard();
    window.scrollTo({top:0,behavior:'smooth'});
  });
  $('backQuestion').onclick = () => { questionIndex = backIndex(all, all.length); renderQuestionCard(); };
  $('generatePlan').onclick = () => {
    editingFromReview = false;
    renderResult(buildPlan(type, property, answers));
  };
}
function formatAnswer(q, value) {
  if (value === 'yes') return 'Yes';
  if (value === 'no') return 'No';
  if (value === 'unsure') return "I'm not sure";
  if (value === null) return q.optional ? 'Skipped' : 'Not provided';
  if (value == null) return 'Not provided';
  return q.unit ? `${value} ${q.unit}` : String(value);
}

function projectSaveKey() {
  return activeProjectId ? storageKeyForId(activeProjectId) : null;
}

const stepGuidance = {
  property: {
    description:'Confirm that the address and parcel identified by the planner are the property you intend to work on. Use Newton GIS/Assessing tools to check the parcel and property record before relying on site-specific requirements.',
    sourceId:'newton-gis',
    where:'Open Newton GIS and use the property/address search. From there, review the parcel record and available property layers.'
  },
  scope: {
    description:'Write down exactly what you are changing: rooms, exterior work, added area, structural work, utilities, and whether the work changes the building footprint. This determines which reviews and permit materials can be relevant.',
    sourceId:'newton-planning',
    where:'Start with Planning & Development and review Planning Applications, Zoning review, and the Building Permit pathway. Then use the application instructions that match your project.'
  },
  site: {
    description:'Check the property conditions that can change the project path: zoning, historic status, trees, wetlands/conservation, floodplain, setbacks, and other site constraints.',
    sourceId:'newton-zoning',
    where:'For zoning, use Newton’s interactive zoning map or the Planning & Development zoning resources. For historic, conservation, and tree issues, use the corresponding City department pages linked below.'
  },
  applications: {
    description:'Prepare the application, drawings, and supporting documents required for the reviews that apply to this project, then submit them through the City’s current online process.',
    sourceId:'newton-planning',
    where:'Planning applications and building permits are submitted through NewGov. The Planning & Development page explains the application categories and links to the current application system.'
  },
  inspections: {
    description:'Schedule inspections at the stages required for the work and keep the inspection results and trade signoffs with the project record. Do not close up work that still needs to be inspected.',
    sourceId:'newton-inspections',
    where:'Use Newton Inspectional Services’ inspection-request instructions to determine how to request the inspections for your permit.'
  },
  final: {
    description:'Finish the final inspections and required signoffs, then confirm that the permit record contains the required final documentation before treating the project as complete.',
    sourceId:'newton-final-checklist',
    where:'Use the City’s final inspection/checklist guidance and the permit record to verify that required inspections and documents are complete.'
  },
  closeout: {
    description:'Check for open permits or unfinished requirements and complete the City’s closeout process so the project record is not left incomplete.',
    sourceId:'newton-closeout',
    where:'Use Newton’s open-permit search/closeout guidance. If a permit cannot be closed from the available instructions, contact Inspectional Services for the specific record.'
  }
};

const sourceById = id => ({
  'newton-gis':'https://www.newtonma.gov/government/information-technology/gis',
  'newton-zoning':'https://www.newtonma.gov/about/city-maps-available-for-download',
  'newton-planning':'https://www.newtonma.gov/government/planning',
  'newton-zoning-applications':'https://www.newtonma.gov/government/planning/resources/applications-forms-and-brochures',
  'newton-newgov':'https://newtonma.viewpointcloud.com/',
  'newton-fire':'https://www.newtonma.gov/government/fire/fire-prevention/plan-reviews',
  'newton-tree':'https://www.newtonma.gov/government/parks-recreation-culture/urban-forestry/tree-preservation-ordinance',
  'newton-conservation':'https://www.newtonma.gov/government/planning/divisions/conservation-office/wetlands-permitting-rev',
  'newton-historic':'https://www.newtonma.gov/government/planning/historic-preservation',
  'newton-inspections':'https://www.newtonma.gov/government/inspectional-services',
  'newton-final-checklist':'https://www.newtonma.gov/government/inspectional-services/inspection-requests-2376',
  'newton-closeout':'https://www.newtonma.gov/government/inspectional-services/how-to-close-open-permits',
  'newton-isd':'https://www.newtonma.gov/government/inspectional-services'
}[id]);

const ZONING_PREFIXES = [['SR','Single Residence'],['MR','Multi-Residence'],['BU','Business'],['MU','Mixed Use'],['MAN','Manufacturing'],['PUB','Public Use'],['OS','Open Space']];
function zoningLabel(code) {
  if (!code) return 'Zoning not resolved';
  const c = String(code).trim().toUpperCase();
  const hit = ZONING_PREFIXES.find(([p]) => c.startsWith(p));
  if (!hit) return 'Zoning ' + code;
  const num = c.slice(hit[0].length).trim();
  return code + ' (' + hit[1] + (num ? ' ' + num : '') + ' district)';
}
function isNonResidentialZoning(code) {
  if (!code) return false;
  const c = String(code).trim().toUpperCase();
  return !c.startsWith('SR') && !c.startsWith('MR');
}
function nonResidentialNote(property) {
  if (!isNonResidentialZoning(property?.zoningDistrict)) return '';
  return '<p class="notice plan-zoning-note"><strong>This property is not in a residential zoning district.</strong> HPP is built for homes in Newton\'s residential districts. Check the address, and confirm what applies with the City before relying on this plan.</p>';
}
function guidanceForRequirement(x) {
  const t = (x.title + ' ' + x.action + ' ' + (x.explanation || '')).toLowerCase();
  if (t.includes('fire')) return {sourceId:'newton-fire', where:'On the Fire Department Plan Reviews page, use the Residential Plan Review (1–6 dwelling units) section and the NewGov submission link. Residential building permit applications are reviewed by Newton Fire.'};  if (t.includes('zoning') || t.includes('setback') || t.includes('far') || t.includes('lot coverage')) return {sourceId:'newton-zoning-applications', where:'On Planning & Development, use the zoning resources and the Zoning review application. The City’s interactive zoning map is also linked from its map resources.'};
  if (t.includes('tree')) return {sourceId:'newton-tree', where:'On the Tree Preservation Ordinance page, look for Tree Permit Application – Construction and the Tree Save Area requirements. Exterior construction can require a Tree Permit even when no tree is being removed.'};
  if (t.includes('historic')) return {sourceId:'newton-historic', where:'On Historic Preservation, use Submit an Application to determine whether the property follows the Historic District Commission or Newton Historical Commission track.'};
  if (t.includes('conservation') || t.includes('wetland') || t.includes('floodplain') || t.includes('stream')) return {sourceId:'newton-conservation', where:'On Wetlands Permitting Info, review the regulated-area thresholds and the examples/resources for properties near wetlands, streams, or floodplains.'};
  if (t.includes('inspection')) return {sourceId:'newton-inspections', where:'On Inspectional Services, use Online Permitting/inspection request information to determine how and when to request the required inspection.'};
  if (t.includes('energy') || t.includes('hers')) return {sourceId:'newton-planning', where:'Start with the City’s planning/building application resources, then follow the energy-code documentation requirements identified for your permit.'};
  return null;
}
function renderResult(plan, options = {}) {
  $('questions').classList.add('hidden');
  document.body.classList.add('focus-mode');
  const r = $('result');
  r.classList.remove('hidden');
  const existingKey = projectSaveKey();
  const saved = options.resume ? (options.saved || (existingKey ? loadProject(storage, existingKey) : null)) : null;
  plan.steps = plan.steps.map((x,i) => ({
    ...x,
    status: options.resume && saved?.steps?.[i]?.status === 'complete' ? 'complete' : 'not_started'
  }));
  if (!options.resume) trackOnce('plan_generated', type);
  checklistWasComplete = options.resume && plan.steps.length > 0 && plan.steps.every(x => x.status === 'complete');
  const record = saveProject(storage, {
    id: activeProjectId || saved?.id || null,
    type,
    property,
    answers,
    selectedCatalogId,
    clarifierState,
    clarificationMeta,
    clarifierQuestionMemory,
    steps: plan.steps,
    projectCatalogLabel: plan.project.projectCatalogLabel || null,
    planGenerated: true
  });
  if (record?.id) activeProjectId = record.id;
  const savedKey = record?.storageKey || existingKey;
  renderSavedProjects();

  const statusClass = s => s === 'required' ? 'required' : s === 'potentially_required' ? 'conditional' : 'confirm';
  const feasibility = feasibilitySummary(plan);
  const feasibilityUrl = sourceById(feasibility.sourceId);
  const report = feasibilityReport(plan);

  r.innerHTML = `
    <section class="plan-hero report-title-block">
      <div><div class="eyebrow">PROJECT PLAN</div><h1>${escape(plan.project.projectCatalogLabel || PROJECTS[type]?.label || 'Project plan')}</h1><p>${escape(property.resolvedAddress)} · ${escape(zoningLabel(property.zoningDistrict))}</p>${nonResidentialNote(property)}${plan.project.projectDescription ? '<p class="plan-note">Project note: ' + escape(plan.project.projectDescription) + '</p>' : ''}</div>
      <div class="plan-hero-index">HPP<br><span>PROJECT PLAN</span></div>
    </section>

    ${report.overall === 'not_triggered' ? '' : `<section class="panel feasibility-summary report-sheet feasibility-${escape(report.overall === 'conflict' ? 'constraint' : report.overall === 'compatible' ? 'screened' : 'unknown')}" aria-labelledby="feasibility-title">
      <div class="eyebrow">PRELIMINARY PROJECT FEASIBILITY</div>
      <h2 id="feasibility-title">${escape(report.overallTitle)}</h2>
      <p>${escape(report.headline)}</p>
      ${report.snapshot.lotArea != null || report.snapshot.zoning ? '<p class="feasibility-snapshot"><strong>Zoning:</strong> ' + escape(report.snapshot.zoning || 'Not established') + (report.snapshot.lotArea != null ? ' · <strong>Lot area:</strong> ' + escape(report.snapshot.lotArea.toLocaleString('en-US')) + ' sq ft' : '') + '</p>' : ''}
      <div class="report-tier report-tier-1"><div class="tier-label">01 · What matters most</div>
      <h3>Potential issues</h3>
      ${report.keyIssues.conflicts.length ? '<ul>' + report.keyIssues.conflicts.map(c => '<li>' + escape(c) + '</li>').join('') + '</ul>' : '<p>' + (report.dimensions.length ? 'None identified among the evaluated dimensional rules.' : 'No dimensional rules could be evaluated.') + '</p>'}
      </div>
      <div class="report-tier report-tier-2"><div class="tier-label">02 · What to do next</div>
      ${report.informationNeeded.length ? '<h3>Information still needed</h3><ol>' + report.informationNeeded.map(t => '<li>' + escape(t) + '</li>').join('') + '</ol>' : ''}
      <p><strong>Where to confirm:</strong> ${escape(feasibility.contact)}</p>
      ${feasibilityUrl ? '<a class="guidance-button" href="' + escape(feasibilityUrl) + '" target="_blank" rel="noreferrer">Open official City guidance ↗</a>' : ''}
      </div>
      ${(report.confirmations.length || report.askNewton.length) ? '<details class="report-tier report-disclosure" open><summary><span class="tier-label">03 · Needs confirmation</span></summary>' : ''}
      ${report.confirmations.length ? '<h3>City confirmation needed</h3>' + report.confirmations.map(c => '<div class="feasibility-confirm"><strong>' + escape(c.issue) + '</strong><p>' + escape(c.reason) + '</p><p class="muted">Who to ask: ' + escape(c.contact) + (c.sourceUrl ? ' · <a href="' + escape(c.sourceUrl) + '" target="_blank" rel="noreferrer">Official page ↗</a>' : '') + '</p></div>').join('') : ''}
      ${report.askNewton.length ? '<h3>What to ask Newton</h3><ol>' + report.askNewton.map(q => '<li>' + escape(q) + '</li>').join('') + '</ol>' : ''}
      ${(report.confirmations.length || report.askNewton.length) ? '</details>' : ''}
      <details class="report-tier report-disclosure"><summary><span class="tier-label">04 · Why HPP reached this</span></summary>
      ${report.dimensions.length ? `<h3>Dimensional analysis</h3>
      <div class="feasibility-table-wrap"><table class="feasibility-table">
        <thead><tr><th scope="col">Measure</th><th scope="col">Proposed</th><th scope="col">Applicable limit</th><th scope="col">Result</th></tr></thead>
        <tbody>${report.dimensions.map(d => `<tr class="feas-${escape(d.status)}"><th scope="row">${escape(d.label)}</th><td data-label="Proposed">${escape(d.displayValue ?? 'Not provided')}</td><td data-label="Applicable limit">${escape(d.limitDisplay ?? 'Not established')}</td><td data-label="Result"><strong>${escape(d.status === FEAS.WITHIN ? '✓ Within' : d.status === FEAS.CONFLICT ? '⚠ Potential conflict' : '? Needs confirmation')}</strong><br><span class="muted">${escape(d.explanation)}</span></td></tr>`).join('')}</tbody>
      </table></div>` : ''}
      ${(report.considerations.historic.length || report.considerations.stormwater.length || report.considerations.permits.length) ? '<h3>Other regulatory considerations</h3><ul>' + [
        ...report.considerations.historic.map(h => 'Historic: ' + h.title + (h.status === 'potentially_required' ? ' (may apply)' : '')),
        ...report.considerations.historicUnresolved.map(h => 'Historic: ' + h.title),
        ...report.considerations.stormwater.map(h => 'Stormwater: ' + h.title),
        ...report.considerations.permits.map(h => 'Permit pathway: ' + h.title)
      ].map(t => '<li>' + escape(t) + '</li>').join('') + '</ul>' : ''}
      </details>
      <details class="report-tier report-disclosure"><summary><span class="tier-label">05 · Details, scope &amp; limitations</span></summary>
      ${report.notScreened.length ? '<h3>Not evaluated by HPP</h3><ul>' + report.notScreened.map(t => '<li>' + escape(t) + '</li>').join('') + '</ul>' : ''}
      <p class="muted feasibility-limitations"><strong>Important limitations:</strong> ${escape(report.limitations)}</p>
      </details>
    </section>`}

    <section class="plan-choice panel">
      <div class="section-heading">
        <div><div class="eyebrow">YOUR NEXT VIEW</div><h2>Choose where to go next.</h2><p class="muted">You can switch between these views at any time. Your project stays saved while you work.</p></div>
      </div>
      <div class="plan-choice-grid">
        <button type="button" class="plan-choice-card" id="openChecklist">
          <span class="choice-number">01</span>
          <strong>Open the checklist</strong>
          <p>Work through the project steps one by one and mark them complete as you go.</p>
          <span class="choice-arrow">Open checklist →</span>
        </button>
        <button type="button" class="plan-choice-card" id="openWorkflow">
          <span class="choice-number">02</span>
          <strong>View the project workflow</strong>
          <p>See what appears to apply, what is conditional, what still needs confirmation, and what information to prepare.</p>
          <span class="choice-arrow">View workflow →</span>
        </button>
      </div>
    </section>

    <div id="checklistView" class="plan-view hidden">
      ${checklistSection(plan)}
      <div class="view-switch-bottom"><span>Need the bigger picture?</span><button type="button" class="secondary" id="toWorkflow">View project workflow →</button></div>
    </div>

    <div id="workflowView" class="plan-view hidden">
      ${sectionFor('What appears to apply', plan.required, statusClass)}
      ${sectionFor('What may apply depending on the project', plan.conditional, statusClass)}
      ${sectionFor('What still needs to be clarified', plan.confirm, statusClass)}
      <section class="panel"><div class="section-heading"><div><div class="eyebrow">PREPARE</div><h2>Information to prepare</h2></div></div>
        <p class="muted">Use this as a preparation guide. The City may require additional project-specific information during review.</p>
        <ul class="prep-list">${preparationItems(plan).map(x => '<li>' + escape(x) + '</li>').join('')}</ul>
      </section>
      <section class="panel"><div class="section-heading"><div><div class="eyebrow">PROPERTY</div><h2>Property evidence</h2></div><span class="small">Official Newton GIS context</span></div>
        ${propertyFactsMarkup(property)}
        <p class="small">These facts come from Newton’s official GIS layers. GIS evidence does not by itself determine permit approval.</p>
      </section>
      <div class="view-switch-bottom"><span>Ready to work through the steps?</span><button type="button" class="secondary" id="toChecklist">Open checklist →</button></div>
    </div>

    <div class="result-actions"><button id="editProject" class="secondary">Edit project answers</button><button id="printPlan" class="secondary">Print / save plan</button><button id="downloadProject" class="secondary">Download project backup</button><button id="restart">Start another project</button><button id="resultActionsToggle" class="result-actions-toggle secondary" type="button" aria-expanded="true" aria-label="Minimize plan actions"><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2.5 5l4.5 4.5L11.5 5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button></div>
    <div id="completionToast" class="completion-toast hidden" role="status" aria-live="polite"><button id="dismissCompletion" class="toast-close" type="button" aria-label="Dismiss">×</button><strong>Planner checklist complete.</strong><span>This does not mean the project is approved or that every construction requirement has been satisfied. Confirm the applicable requirements and approvals before work begins.</span></div>
    <div id="confetti" class="confetti" aria-hidden="true"></div>`;


  const checklistView = $('checklistView');
  const workflowView = $('workflowView');
  const showPlanView = view => {
    checklistView?.classList.toggle('hidden', view !== 'checklist');
    workflowView?.classList.toggle('hidden', view !== 'workflow');
    document.querySelector('.plan-choice')?.classList.toggle('hidden', false);
    document.querySelector('.plan-choice')?.scrollIntoView({behavior:'smooth', block:'start'});
    setTimeout(() => (view === 'checklist' ? checklistView : workflowView)?.scrollIntoView({behavior:'smooth', block:'start'}), 180);
  };
  $('openChecklist')?.addEventListener('click', () => showPlanView('checklist'));
  $('openWorkflow')?.addEventListener('click', () => showPlanView('workflow'));
  $('toChecklist')?.addEventListener('click', () => showPlanView('checklist'));
  $('toWorkflow')?.addEventListener('click', () => showPlanView('workflow'));

  document.querySelectorAll('[data-step]').forEach(cb => {
    if (options.resume && cb.checked) {
      const item = cb.closest('.step-item');
      item?.classList.add('completed','collapsed');
    }

    cb.onchange = () => {
      if (!savedKey) return;
      const current = JSON.parse(storage.get(savedKey) || '{}');
      current.steps = current.steps || plan.steps;
      const index = Number(cb.dataset.step);
      current.steps[index].status = cb.checked ? 'complete' : 'not_started';
      current.updatedAt = new Date().toISOString();
      storage.set(savedKey, JSON.stringify(current));

      const item = cb.closest('.step-item');
      item?.classList.toggle('completed', cb.checked);
      if (!cb.checked) {
        item?.classList.remove('collapsing','collapsed');
      } else {
        setTimeout(() => item?.classList.add('collapsing'), 80);
        setTimeout(() => item?.classList.add('collapsed'), 410);
      }
      updateCompletion(plan);
    };
  });
  $('dismissCompletion').onclick = () => $('completionToast')?.classList.add('hidden');
  $('printPlan').onclick = () => window.print();
  $('downloadProject').onclick = () => downloadProjectFile(savedKey);
  const actionsBar = document.querySelector('.result-actions');
  const actionsToggle = $('resultActionsToggle');
  actionsToggle.onclick = () => {
    const minimized = actionsBar.classList.toggle('minimized');
    actionsToggle.setAttribute('aria-expanded', String(!minimized));
    actionsToggle.setAttribute('aria-label', minimized ? 'Show plan actions' : 'Minimize plan actions');
  };
  $('editProject').onclick = () => {
    editingFromReview = false;
    r.classList.add('hidden');
    $('questions').classList.remove('hidden');
    questionIndex = 0; visitHistory = [];
    renderQuestions();
  };
  $('restart').onclick = () => {
    startNewProjectState();
    r.classList.add('hidden'); $('questions').classList.add('hidden');
    document.querySelector('.planner-shell')?.classList.remove('hidden');
    history.pushState(null,'','#plan');
    navigate('plan');
    $('projectType').focus();
    renderSavedProjects();
    window.scrollTo({top:0,behavior:'smooth'});
  };
  window.scrollTo({top:0,behavior:'smooth'});
  updateCompletion(plan);
}


function downloadProjectFile(key) {
  const saved = JSON.parse(storage.get(key) || 'null');
  if (!saved) return;
  const blob = new Blob([JSON.stringify(saved,null,2)], {type:'application/json'});
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'home-project-planner-project.json';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function slugify(value) {
  return String(value || 'project').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,70) || 'project';
}

function checklistSection(plan) {
  return `<section class="panel checklist-panel combined-workflow">
    <div class="section-heading"><div><div class="eyebrow">PROJECT CHECKLIST</div><h2>What to do next</h2><p class="muted">This is your working project list. Check off each step as you complete it.</p></div><span class="check-count" id="checkCount">0 / ${plan.steps.length}</span></div>
    <div class="checklist-disclaimer">
      <strong>IMPORTANT: A completed checklist does not mean the project is approved or that you are ready to start construction.</strong>
      <span>It means you have worked through the planner's current steps. Requirements can depend on details the planner cannot establish from the available information. Before beginning work, confirm the applicable requirements, approvals, inspections, and property-specific conditions with the appropriate Newton department and qualified professionals.</span>
    </div>
    <ol class="steps">${plan.steps.map((s,i) => {
      const deps = (s.dependsOn || []).map(id => plan.steps.findIndex(x => x.id === id)).filter(n => n >= 0).map(n => 'step ' + (n + 1) + ' (' + plan.steps[n].title + ')');
      const g = stepGuidance[s.id] || stepGuidance.scope;
      const url = sourceById(g.sourceId);
      return `<li class="step-item"><label class="stepcheck"><input data-step="${i}" type="checkbox" ${s.status === 'complete' ? 'checked' : ''}> <b>${i+1}. ${escape(s.title)}</b></label>
        <div class="step-extra"><span class="step-depends">${deps.length ? 'Do after: ' + escape(deps.join(', ')) : 'Start here: nothing needs to come first'}</span>
        <div class="step-guidance"><div class="step-guidance-label">HOW TO COMPLETE THIS STEP</div><p>${escape(g.description)}</p><p class="step-where"><strong>Where to go:</strong> ${escape(g.where)}</p>${url ? '<a class="guidance-button" href="' + escape(url) + '" target="_blank" rel="noreferrer">Open official guidance ↗</a>' : ''}</div></div>
      </li>`;
    }).join('')}</ol>
  </section>`;
}

function updateCompletion(plan) {  const boxes = [...document.querySelectorAll('[data-step]')];
  const done = boxes.filter(x => x.checked).length;
  const count = $('checkCount');
  if (count) count.textContent = `${done} / ${boxes.length}`;
  const complete = done === boxes.length && boxes.length > 0;
  if (complete) {
    $('completionToast')?.classList.remove('hidden');
    if (!checklistWasComplete) launchConfetti();
  } else {
    $('completionToast')?.classList.add('hidden');
  }
  checklistWasComplete = complete;
}

let confettiRunning = false;
function launchConfetti() {
  if (confettiRunning) return;
  confettiRunning = true;
  const root = $('confetti');
  if (!root) { confettiRunning = false; return; }
  root.innerHTML = '';
  for (let i=0;i<80;i++) {
    const piece = document.createElement('i');
    piece.style.setProperty('--x', (Math.random()*100) + '%');
    piece.style.setProperty('--y', (Math.random()*22) + '%');
    piece.style.setProperty('--delay', (Math.random()*.55) + 's');
    piece.style.setProperty('--rot', (Math.random()*360) + 'deg');
    piece.style.setProperty('--drift', ((Math.random()-.5)*220) + 'px');
    root.appendChild(piece);
  }
  setTimeout(() => { root.innerHTML=''; confettiRunning=false; }, 3000);
}

function preparationItems(plan) {
  const items = new Set([
    'Clear description of the proposed work and affected rooms/areas',
    'Existing and proposed plans or drawings appropriate to the project'
  ]);
  for (const result of plan.results) for (const item of (result.preparation || [])) items.add(item);
  return [...items];
}

function sectionFor(title, results, statusClass) {
  if (!results.length) return '';
  return `<section class="panel requirement-section"><div class="section-heading"><div><div class="eyebrow">REQUIREMENTS</div><h2>${escape(title)}</h2></div></div>
  ${results.map(x => {
    const tailored = guidanceForRequirement(x);
    const url = tailored ? sourceById(tailored.sourceId) : null;
    return `<article class="result ${statusClass(x.status)}"><div class="result-main"><span class="badge">${x.status.replaceAll('_',' ')}</span><h3>${escape(x.title)}</h3><p>${escape(actionForResult(x))}</p>${x.explanation ? '<p class="small">' + escape(x.explanation) + '</p>' : ''}
      ${x.indeterminateFacts?.length ? '<p class="small">' + escape('Newton GIS did not return ' + x.indeterminateFacts.map(factLabel).join(', ') + ' for this property, so this item could not be ruled out. Confirm it with the City.') + '</p>' : ''}
      ${tailored && url ? '<div class="result-guidance"><span>Where to start</span><p class="small">' + escape(tailored.where) + '</p><a class="guidance-button" href="' + escape(url) + '" target="_blank" rel="noreferrer">Open the relevant City page ↗</a></div>' : ''}
    </div></article>`;
  }).join('')}</section>`;
}

function factLabel(path) {
  const labels = {'property.yearBuilt':'the year built','property.lotSizeSqFt':'the lot size'};
  return labels[path] || path.split('.').pop();
}

function escape(s) {
  return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

'use strict';

const $ = id => document.getElementById(id);
const frame = $('preview');
const OWNER = 'JunWisc', REPO = 'junwisc.github.io', BRANCH = 'main';
const SITE = 'https://junwisc.github.io/';
const API = 'https://api.github.com';
const REPOSITORY = `/repos/${OWNER}/${REPO}`;
const FILE = `${REPOSITORY}/contents/index.html`;
const MAX_PDF_BYTES = 20 * 1024 * 1024;
const MAX_PENDING_BYTES = 100 * 1024 * 1024;
const fields = 'h1, h2:not(.recent-news h2), h3, p:not(.paper-links), time:not(.recent-news time), .pub-year, .research-num, .project-video-title, footer > span';
const items = '.publication, .timeline-item, .research-grid article, .research-project, .intro p:not(.eyebrow):not(.lead):not(.paper-links), #skills > p:not(.paper-links)';
const contexts = '.content section, .profile, .site-header nav, footer';

let token = '', sha = '';
let authenticated = false, loading = false, editing = false, dirty = false, saving = false, reading = false;
let selected = null, selectedLink = null, selectedField = null, doc = null, savedRange = null;
const pendingPDFs = new Map(); // All staged public files, including project media.
let selectedMedia = null, projectPicker = null, institutionLogoPicker = null;

async function github(path, method = 'GET', body) {
  const res = await fetch(API + path, {
    method, cache: 'no-store', redirect: 'error', credentials: 'omit',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: 'Bearer ' + token,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? {'Content-Type': 'application/json'} : {})
    },
    ...(body ? {body: JSON.stringify(body)} : {})
  });
  const data = await res.json();
  if (!res.ok) {
    const err = new Error(`GitHub ${res.status}: ${data.message || '요청 실패'}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function decode64(s) {
  return new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, '')), c => c.charCodeAt(0)));
}
function bytes64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(bin);
}
function encode64(s) { return bytes64(new TextEncoder().encode(s)); }
function busy() { return loading || saving || reading; }
function status(msg) { $('status').textContent = msg; }

function rememberCredential() {
  try {
    if (!window.isSecureContext || !window.PasswordCredential || !navigator.credentials?.store) return;
    const credential = new window.PasswordCredential({id: OWNER, password: token, name: 'Academic Website Editor'});
    navigator.credentials.store(credential).catch(() => {});
  } catch { /* Browser support and user choice determine storage. */ }
}

// The preview never executes scripts from the public page.
function validateHTML(html) {
  if (html.querySelector('script, iframe, object, embed, base, form, meta[http-equiv], template')) {
    throw new Error('지원하지 않는 실행 요소가 공개 HTML에 있습니다.');
  }
  for (const el of html.querySelectorAll('*')) {
    for (const attr of el.attributes) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on') || name === 'srcdoc' ||
          (['href', 'src', 'xlink:href', 'action', 'formaction'].includes(name) &&
           /^javascript:/i.test(attr.value.replace(/[\x00-\x20]/g, '')))) {
        throw new Error('지원하지 않는 실행 속성이 있습니다.');
      }
    }
  }
  if (!html.querySelector('#about') || !html.querySelector('#publications')) throw new Error('지원하는 홈페이지 구조가 아닙니다.');
}

function clearDrafts() { pendingPDFs.clear(); pdfPickerTarget = null; pdfPickerRange = null; pdfReplacePicker = null; projectPicker = null; selectedMedia = null; institutionLogoPicker = null; }

async function loadSite() {
  const file = await github(FILE + '?ref=' + encodeURIComponent(BRANCH));
  if (file.encoding !== 'base64' || !file.sha) throw new Error('index.html 형식을 확인하세요.');
  const html = new DOMParser().parseFromString(decode64(file.content), 'text/html');
  validateHTML(html);
  const base = html.createElement('base');
  base.id = 'editor-preview-base';
  base.href = SITE;
  html.head.prepend(base);
  sha = file.sha;
  clearDrafts(); clearHistory();
  dirty = false; editing = false;
  doc = null; selected = null; selectedLink = null; selectedField = null; savedRange = null;
  frame.srcdoc = '<!DOCTYPE html>\n' + html.documentElement.outerHTML;
  buttons();
}

function lock() {
  token = ''; sha = ''; authenticated = false; editing = false; dirty = false;
  doc = null; selected = null; selectedLink = null; selectedField = null; savedRange = null;
  clearDrafts(); clearHistory();
  frame.srcdoc = '';
  $('workspace').hidden = true; $('login').hidden = false;
  $('username').value = OWNER; $('pat').value = '';
  buttons();
}

$('login-form').addEventListener('submit', async e => {
  e.preventDefault();
  if (busy() || authenticated) return;
  loading = true; $('login-button').disabled = true;
  token = $('pat').value.trim();
  $('login-status').textContent = 'GitHub 계정과 저장소 확인 중...';
  try {
    if ($('username').value.trim().toLowerCase() !== OWNER.toLowerCase()) throw new Error('지정된 관리자 계정이 아닙니다.');
    if (!token.startsWith('github_pat_')) throw new Error('Fine-grained personal access token을 입력하세요.');
    const user = await github('/user');
    if (user.login.toLowerCase() !== OWNER.toLowerCase()) throw new Error('지정된 관리자 계정이 아닙니다.');
    await loadSite();
    authenticated = true;
    rememberCredential();
    $('login').hidden = true; $('workspace').hidden = false;
    $('pat').value = ''; $('login-status').textContent = '';
    status('로그인 완료. 오른쪽 아래 연필을 눌러 수정하세요.');
  } catch (err) {
    lock(); $('login-status').textContent = err.message;
  } finally { loading = false; $('login-button').disabled = false; buttons(); }
});

$('logout').onclick = () => {
  if (busy() || (dirty && !confirm('저장하지 않은 변경을 버리고 로그아웃할까요?'))) return;
  lock(); $('login-status').textContent = '로그아웃했습니다.';
  navigator.credentials?.preventSilentAccess?.().catch(() => {});
};

function publication() { return selected?.matches('.publication') && selected.isConnected ? selected : null; }
function paperBody(paper) { return paper?.querySelector(':scope > .pub-year')?.nextElementSibling || null; }
function contextFor(target) {
  return target?.closest?.(items) || target?.closest?.(contexts) || null;
}
function contentBody(item) {
  if (!item?.isConnected) return null;
  if (item.matches('.publication')) return paperBody(item);
  if (item.matches('.timeline-item')) return item.querySelector(':scope > div');
  if (item.matches('.profile')) return item.querySelector('.profile-info') || item;
  if (item.matches('p')) return item.parentElement;
  return item;
}
// V9: PDF attachments can target every content area, not only publications.
// A standalone paragraph uses its containing section so its links remain selectable.
function pdfAttachmentTarget(item = selected) {
  if (!item?.isConnected || item.ownerDocument !== doc) return null;
  if (item.matches('p')) item = item.closest('.content section, .profile, footer') || item;
  if (!item.matches(items) && !item.matches(contexts)) return null;
  return contentBody(item) ? item : null;
}
function pdfAttachmentPath(item, fileName) {
  const slug = fileName.replace(/\.pdf$/i, '').normalize('NFKD').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 65) || 'document';
  const folder = item.matches('.publication') ? 'assets/papers' : 'assets/documents';
  return `${folder}/${slug}-${crypto.randomUUID()}.pdf`;
}
let pdfPickerTarget = null;
let pdfPickerRange = null;
let pdfReplacePicker = null;

function areaField(target, item) {
  const field = target?.closest?.(fields), body = contentBody(item);
  if (!field || !body || field.matches('.project-video-title')) return null;
  if (field === item && item.matches('p')) return field;
  return field.parentElement === body || (item.matches('.research-project') && (field.parentElement.matches('.project-detail-body,figcaption'))) ? field : null;
}
function activeField() { return selectedField?.isConnected ? areaField(selectedField, selected) : null; }
function canDeleteField(field) {
  if (!field || field.matches('h1,h2,time,.pub-year,.research-num,.group-label,.profile-name')) return false;
  if (field.matches('h3') && field.closest('.publication,.timeline-item,.research-grid article,.research-project')) {
    return field.parentElement.querySelectorAll(':scope > h3').length > 1;
  }
  return true;
}
function canDeleteItem(item) { return Boolean(item?.isConnected && (item.matches(items) || (item.matches('section[id]') && item.id.startsWith('section-')))); }
function validTextRange(range = savedRange) {
  if (!range || range.collapsed || !doc || !range.startContainer.isConnected || !range.endContainer.isConnected) return false;
  const el = n => n.nodeType === 1 ? n : n.parentElement;
  const a = el(range.startContainer)?.closest('[data-editor-field]');
  const b = el(range.endContainer)?.closest('[data-editor-field]');
  if (!a || a !== b || a.ownerDocument !== doc || a.matches('time,.pub-year,.research-num')) return false;
  if (a.matches('.project-video-title')) return false;
  if (a.closest('a') || [...a.querySelectorAll('a')].some(link => range.intersectsNode(link))) return false;
  return Boolean(range.toString().trim());
}
// Formatting also supports dates, video titles and linked text within a single editable field.
function validFormatRange(range = savedRange) {
  if (!range || range.collapsed || !doc || !range.startContainer.isConnected || !range.endContainer.isConnected) return false;
  const element = n => n.nodeType === 1 ? n : n.parentElement;
  const a = element(range.startContainer)?.closest('[data-editor-field]');
  const b = element(range.endContainer)?.closest('[data-editor-field]');
  return Boolean(a && a === b && a.ownerDocument === doc && a.isContentEditable && range.toString().trim());
}
function captureRange() {
  const selection = doc?.getSelection();
  if (!editing || busy() || !selection?.rangeCount) return;
  const range = selection.getRangeAt(0);
  const el = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
  const field = el?.closest('[data-editor-field]');
  if (field && field.contains(range.endContainer)) savedRange = range.cloneRange();
}
function selectedLabel(item) {
  if (!item) return '';
  return item.querySelector('h3,h2,h1,.profile-name')?.textContent.trim() || (item.matches('nav') ? 'Navigation' : item.matches('footer') ? 'Footer' : item.matches('p') ? item.textContent.trim().slice(0,80) : item.id || '선택 영역');
}
function fieldLabel(field) {
  if (!field) return '';
  if (field.matches('h3')) return '제목';
  if (field.matches('.authors')) return '저자';
  if (field.matches('.venue')) return '학술지 / 학회';
  return '설명 / 추가 정보';
}
function chooseField(field) {
  if (selectedField !== field) {
    selectedField?.removeAttribute('data-editor-field-selected');
    savedRange = null;
    selectedField = field;
  }
  if (editing) selectedField?.setAttribute('data-editor-field-selected', '');
  buttons();
}
function paperLinks() { return Array.from(selected?.querySelectorAll('a') || []); }
function refreshLinkList() {
  const list = $('links');
  const options = paperLinks();
  const labels = options.map(a => a.textContent.trim() || a.getAttribute('href') || 'Link');
  if (list.options.length !== labels.length + 1 || labels.some((label, i) => list.options[i + 1]?.text !== label)) {
    list.replaceChildren(new Option('링크 선택', ''));
    labels.forEach((label, i) => list.add(new Option(label, String(i))));
  }
  const index = options.indexOf(selectedLink);
  list.value = index >= 0 ? String(index) : '';
  list.disabled = !editing || busy() || options.length === 0;
}
// V8: visibility is persisted in public HTML, not in editor-only metadata.
function visibilityField() {
  return !selectedLink && selectedField?.isConnected && selectedField.ownerDocument === doc &&
    selectedField.matches(fields) ? selectedField : null;
}
function isFieldHidden(field) {
  return field?.getAttribute('data-site-hidden') === 'true';
}
function syncFieldVisibility(root) {
  const head = root.querySelector('head');
  if (!head) throw new Error('홈페이지 head를 찾을 수 없습니다.');
  let style = head.querySelector('#site-field-visibility');
  if (!root.querySelector('[data-site-hidden="true"]')) {
    style?.remove();
    return;
  }
  if (!style) {
    style = head.ownerDocument.createElement('style');
    style.id = 'site-field-visibility';
    head.append(style);
  }
  // Preserve the year column of the publication grid even when its text is hidden.
  style.textContent = '[data-site-hidden="true"]{display:none!important} .pub-year[data-site-hidden="true"]{display:block!important;visibility:hidden!important}';
}
function setFieldHidden(field, hidden) {
  if (hidden) field.setAttribute('data-site-hidden', 'true');
  else field.removeAttribute('data-site-hidden');
  syncFieldVisibility(field.ownerDocument);
}
function refreshFieldVisibility(edit) {
  const field = visibilityField(), hidden = isFieldHidden(field);
  const button = $('toggle-field-hidden');
  button.disabled = !edit || !field;
  button.setAttribute('aria-pressed', String(Boolean(hidden)));
  button.textContent = hidden ? '선택 줄 숨김 해제' : '선택 줄 숨기기';
  $('field-hidden-status').textContent = !field ? '숨김: 줄 선택 필요' : hidden ? '숨김 ON · 공개 화면에서 숨김' : '숨김 OFF · 공개 화면에 표시';
}
$('toggle-field-hidden').onclick = () => {
  const field = visibilityField();
  if (!authenticated || !editing || busy() || !field) return;
  const hidden = !isFieldHidden(field);
  setFieldHidden(field, hidden);
  mark();
  status(hidden ? '선택 줄 숨김 ON. 수정 모드에서는 회색으로 표시됩니다. 저장 및 공개를 누르세요.' :
    '선택 줄 숨김 OFF. 저장 및 공개를 누르면 다시 공개됩니다.');
};

function buttons() {
  const ready = authenticated && Boolean(doc), blocked = !ready || busy(), edit = !blocked && editing;
  $('toggle').setAttribute('aria-pressed', String(editing));
  $('toggle').title = editing ? '수정 종료' : '수정 시작';
  $('toggle-label').textContent = editing ? '수정 종료' : '수정';
  $('toggle').classList.toggle('active', editing);
  $('tools').hidden = !editing;
  $('toggle').disabled = blocked; $('jump').disabled = blocked;
  $('section-order-open').disabled = !edit || (doc?.querySelectorAll('.content > section[id]').length || 0) < 2;
  $('logout').disabled = busy(); $('reload').disabled = busy();
  $('save').disabled = blocked || !dirty;
  updateHistoryButtons();
  $('news-open').disabled = !edit;
  $('add').disabled = !edit; $('remove').disabled = !edit || !canDeleteItem(selected);
  for (const id of ['bold','italic','underline']) $(id).disabled = !edit || !validFormatRange();
  const paper = publication(), field = activeField(), body = contentBody(selected);
  refreshFieldVisibility(edit);
  refreshProjectButtons(edit);
  refreshInstitutionLogoButtons(edit);
  const canAdd = Boolean(body && !body.matches('nav'));
  $('field-kind').disabled = !edit || !canAdd;
  $('field-position').disabled = !edit || !field;
  $('add-field').disabled = !edit || !canAdd;
  $('delete-field').disabled = !edit || !canDeleteField(field);
  $('delete-field').title = field?.matches('h3') && !canDeleteField(field) ? '논문의 마지막 제목은 삭제할 수 없습니다.' : '선택한 입력칸만 삭제';
  $('add-link').disabled = !edit || !body;
  $('inline-link').disabled = !edit || !validTextRange();
  $('replace-photo').disabled = !edit || !doc?.querySelector('.portrait');
  $('replace-cv').disabled = !edit || !doc?.querySelector('.cv-link');
  $('upload').disabled = !edit || !pdfAttachmentTarget();
  $('inline-pdf').disabled = !edit || !validTextRange() || !pdfAttachmentTarget();
  $('download-pdf').disabled = !edit || !isPDFHref(selectedLink?.getAttribute('href') || '');
  $('replace-pdf').disabled = !edit || Boolean(pdfReplacePicker) || !pdfReplacementTarget();
  $('edit-brand').disabled = !edit || !doc?.querySelector('.brand');
  $('link').disabled = !edit || !selectedLink;
  $('delete-link').disabled = !edit || !selectedLink || selectedLink.matches('.brand,.skip-link');
  $('open-link').disabled = !edit || !selectedLink;
  $('selection-status').textContent = selected || selectedLink
    ? '선택: ' + (selectedLabel(selected) || '링크') + (selectedLink ? ' / 링크: ' + selectedLink.textContent.trim() : field ? ' / 선택 칸: ' + fieldLabel(field) : '')
    : '수정할 항목 또는 입력칸을 클릭하세요.';
  refreshLinkList();
  if (doc) {
    const jump = $('jump'), current = jump.value;
    const sections = [...doc.querySelectorAll('.content section[id]')];
    const labels = sections.map(x => x.querySelector('h2')?.textContent.trim() || (x.id === 'about' ? 'About' : x.id));
    if (jump.options.length !== sections.length+1 || sections.some((x,i) => jump.options[i+1]?.value !== x.id || jump.options[i+1]?.text !== labels[i])) {
      jump.replaceChildren(new Option('섹션 이동','')); sections.forEach((x,i) => jump.add(new Option(labels[i],x.id))); jump.value = current;
    }
  }
}
// V12: one history for all content edits, including staged binary assets.
// Snapshot HTML never embeds base64 photos. Asset records are shared by reference.
const HISTORY_LIMIT = 60;
const HISTORY_ASSET_LIMIT = 100 * 1024 * 1024;
let historyStates = [], historyIndex = -1, historyBaseline = null, historyRestoring = false;

function historySnapshot() {
  const body = doc.body.cloneNode(true);
  normalizeProjectPreview(body);
  body.querySelectorAll('*').forEach(el => {
    for (const a of [...el.attributes]) {
      if (a.name === 'contenteditable' || a.name.startsWith('data-editor-')) el.removeAttribute(a.name);
    }
  });
  const paths = assetPaths(body);
  return {html: body.innerHTML, assets: new Map([...pendingPDFs].filter(([path]) => paths.has(path)))};
}
function sameHistoryState(a,b) {
  return !!a && !!b && a.html === b.html && a.assets.size === b.assets.size &&
    [...a.assets].every(([path, asset]) => b.assets.get(path) === asset);
}
function historyAssetBytes(states) {
  const unique = new Set(states.flatMap(s => [...s.assets.values()]));
  return [...unique].reduce((n,asset) => n + asset.size, 0);
}
function clearHistory() {
  historyStates = []; historyIndex = -1; historyBaseline = null;
}
function resetHistory() {
  clearHistory();
  if (!doc?.body) return;
  historyBaseline = historySnapshot();
  historyStates = [historyBaseline]; historyIndex = 0;
}
function recordHistory() {
  if (!doc?.body || historyRestoring) return;
  const state = historySnapshot();
  if (historyIndex < 0) {
    historyBaseline = state; historyStates = [state]; historyIndex = 0;
    return;
  }
  if (!sameHistoryState(historyStates[historyIndex], state)) {
    historyStates.splice(historyIndex + 1);
    historyStates.push(state);
    while (historyStates.length > HISTORY_LIMIT ||
           (historyStates.length > 1 && historyAssetBytes(historyStates) > HISTORY_ASSET_LIMIT)) {
      historyStates.shift();
    }
    historyIndex = historyStates.length - 1;
  }
  dirty = !sameHistoryState(state, historyBaseline);
}
function historyDialogOpen() {
  return Boolean(document.querySelector('dialog[open]'));
}
function historyAvailable() {
  return authenticated && !!doc && !busy() && !historyRestoring && !historyDialogOpen() &&
    !pdfPickerTarget && !pdfReplacePicker && !projectPicker && !institutionLogoPicker;
}
function updateHistoryButtons() {
  const ready = historyAvailable();
  $('undo').disabled = !ready || historyIndex <= 0;
  $('redo').disabled = !ready || historyIndex < 0 || historyIndex >= historyStates.length - 1;
}
function restoreHistoryState(state) {
  const scrollX = frame.contentWindow.scrollX, scrollY = frame.contentWindow.scrollY;
  selected = null; selectedLink = null; selectedField = null; savedRange = null; selectedMedia = null;
  doc.getSelection()?.removeAllRanges();
  pendingPDFs.clear();
  for (const [path, asset] of state.assets) pendingPDFs.set(path,asset);
  doc.body.innerHTML = state.html;
  restoreMediaPreviews();
  syncFieldVisibility(doc);
  applyEdit();
  frame.contentWindow.scrollTo({left:scrollX,top:scrollY,behavior:'instant'});
}
function moveHistory(delta) {
  if (!historyAvailable()) return false;
  const next = historyIndex + delta;
  if (next < 0 || next >= historyStates.length) return false;
  historyRestoring = true;
  try {
    restoreHistoryState(historyStates[next]);
    historyIndex = next;
    dirty = !sameHistoryState(historyStates[historyIndex],historyBaseline);
    status((delta < 0 ? '실행 취소 완료.' : '다시 실행 완료.') +
      (dirty ? ' 저장 및 공개를 누르면 반영됩니다.' : ' 마지막으로 저장한 상태입니다.'));
    return true;
  } finally { historyRestoring = false; buttons(); }
}
function historyKeydown(e) {
  if (!authenticated || !doc || !editing || e.isComposing || e.altKey || !(e.ctrlKey || e.metaKey)) return;
  if (historyDialogOpen() || (e.target?.ownerDocument === document && e.target?.closest?.('input,textarea,select,[contenteditable]'))) return;
  const key = e.key.toLowerCase();
  if (key !== 'z' && key !== 'y') return;
  e.preventDefault();
  if (!e.repeat) moveHistory(key === 'y' || e.shiftKey ? 1 : -1);
}
function historyBeforeInput(e) {
  if (!editing || !['historyUndo','historyRedo'].includes(e.inputType)) return;
  e.preventDefault();
  if (e.cancelable) moveHistory(e.inputType === 'historyUndo' ? -1 : 1);
}
$('undo').onclick = () => moveHistory(-1);
$('redo').onclick = () => moveHistory(1);
document.addEventListener('keydown',historyKeydown,true);

function mark() { recordHistory(); status(dirty ? '변경 사항이 있습니다. 저장 및 공개를 누르세요.' : '마지막으로 저장한 상태입니다.'); buttons(); }

function applyEdit() {
  if (!doc) return;
  const editable = editing && !busy();
  doc.querySelectorAll(fields).forEach(el => {
    if (editing) el.setAttribute('data-editor-field', ''); else el.removeAttribute('data-editor-field');
    if (editable) el.setAttribute('contenteditable', 'true'); else el.removeAttribute('contenteditable');
  });
  doc.querySelectorAll('a').forEach(el => {
    if (editing) el.setAttribute('data-editor-link', ''); else el.removeAttribute('data-editor-link');
  });
  // V23: news is edited through its date-aware dialog, not freeform HTML.
  doc.querySelectorAll('.recent-news').forEach(section => {
    section.toggleAttribute('data-editor-news', editable);
  });
  doc.querySelectorAll('.research-project').forEach(project => {
    project.toggleAttribute('data-editor-project', editing);
    if (editing) project.querySelectorAll('.project-details,.project-video-details').forEach(details => { details.open = true; });
  });
  if (!editing) { select(null, null); savedRange = null; }
  buttons();
}
function select(item, link) {
  selectedMedia?.removeAttribute('data-editor-media-selected'); selectedMedia = null;
  selected?.removeAttribute('data-editor-selected');
  selectedLink?.removeAttribute('data-editor-link-selected');
  if (selected !== item || link) {
    savedRange = null;
    selectedField?.removeAttribute('data-editor-field-selected');
    selectedField = null;
  }
  selected = item; selectedLink = link;
  if (editing) {
    selected?.setAttribute('data-editor-selected', '');
    selectedLink?.setAttribute('data-editor-link-selected', '');
  }
  buttons();
}

function scrollToSection(href) {
  if (!doc || !href.startsWith('#')) return false;
  try {
    if (href === '#') { frame.contentWindow.scrollTo({top: 0, behavior: 'smooth'}); return true; }
    const target = doc.getElementById(decodeURIComponent(href.slice(1)));
    if (!target) return false;
    target.scrollIntoView({behavior: 'smooth', block: 'start'});
    return true;
  } catch { return false; }
}
$('jump').onchange = () => {
  if ($('jump').value) scrollToSection('#' + $('jump').value);
  $('jump').value = '';
};

function resolveLink(href) {
  if (!href) return null;
  try {
    const url = new URL(href, SITE);
    return ['https:', 'http:', 'mailto:'].includes(url.protocol) ? url : null;
  } catch { return null; }
}
function validLink(value) {
  return /^(https?:\/\/|mailto:|#|assets\/)/i.test(value) && !/[\x00-\x20]/.test(value) && Boolean(resolveLink(value));
}
function isPDFHref(href) {
  const url = resolveLink(href);
  return Boolean(url && ['http:', 'https:'].includes(url.protocol) && /\.pdf$/i.test(url.pathname));
}
// V18: replace only the selected PDF link; do not mutate an existing public asset.
function pdfReplacementTarget(link = selectedLink) {
  if (!link?.isConnected || link.ownerDocument !== doc || !link.matches('a[href]') || link.matches('.brand,.skip-link,.cv-link')) return null;
  const href = link.getAttribute('href') || '';
  if (!isPDFHref(href)) return null;
  const cvHref = doc.querySelector('.cv-link')?.getAttribute('href');
  if (cvHref && resolveLink(cvHref)?.href === resolveLink(href)?.href) return null;
  return pdfAttachmentTarget(contextFor(link)) ? link : null;
}
$('replace-pdf').onclick = () => {
  if (!authenticated || !editing || busy() || pdfReplacePicker) return;
  const link = pdfReplacementTarget();
  if (!link) return;
  pdfReplacePicker = {link, href: link.getAttribute('href')};
  const input = $('replace-pdf-file');
  input.value = ''; input.click(); buttons();
};
$('replace-pdf-file').addEventListener('cancel', () => { pdfReplacePicker = null; buttons(); });
$('replace-pdf-file').onchange = async () => {
  const input = $('replace-pdf-file'), file = input.files?.[0], picker = pdfReplacePicker;
  pdfReplacePicker = null; input.value = '';
  const link = picker?.link;
  if (!file || !authenticated || !editing || busy() || !link || pdfReplacementTarget(link) !== link || link.getAttribute('href') !== picker.href) { buttons(); return; }
  if (!/\.pdf$/i.test(file.name) || file.size < 5 || file.size > MAX_PDF_BYTES) { alert('PDF 파일만 교체할 수 있습니다. 최대 20 MiB입니다.'); buttons(); return; }
  if (!confirm('선택한 PDF 링크를 새 파일로 교체할까요? 링크 이름은 유지됩니다. 공개 및 배포 권한이 있는 파일만 선택하세요.')) { buttons(); return; }
  reading = true; applyEdit();
  let path = null;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length > MAX_PDF_BYTES || new TextDecoder().decode(bytes.subarray(0,5)) !== '%PDF-') throw new Error('올바른 PDF 파일이 아닙니다.');
    if (!authenticated || !editing || pdfReplacementTarget(link) !== link || link.getAttribute('href') !== picker.href) throw new Error('선택한 PDF 링크가 변경되었습니다.');
    const target = pdfAttachmentTarget(contextFor(link));
    path = pdfAttachmentPath(target,file.name);
    stageAsset(path,bytes);
    link.setAttribute('href',path);
    select(contextFor(link),link); mark();
    status('PDF 교체 대기: '+file.name+'\n선택 PDF 다운로드로 확인하거나 저장 및 공개를 누르세요.');
  } catch(e) {
    if (path) {
      if (link.getAttribute('href') === path) link.setAttribute('href',picker.href);
      pendingPDFs.delete(path);
    }
    status('PDF 교체 실패: '+e.message);
  } finally { reading = false; applyEdit(); }
};

function downloadPDF(href) {
  const url = resolveLink(href);
  if (!isPDFHref(href) || !url) { status('PDF 링크를 먼저 선택하세요.'); return; }
  let objectURL = null;
  const staged = pendingPDFs.get(href);
  try {
    if (staged) {
      const bytes = Uint8Array.from(atob(staged.content), ch => ch.charCodeAt(0));
      objectURL = URL.createObjectURL(new Blob([bytes], {type: 'application/pdf'}));
    }
    const a = document.createElement('a');
    a.href = objectURL || url.href;
    a.download = decodeURIComponent(url.pathname.split('/').pop() || 'document.pdf');
    if (!objectURL && url.origin !== window.location.origin) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
    document.body.append(a); a.click(); a.remove();
    status(staged ? '저장 전 PDF 다운로드 요청을 보냈습니다. 공개하려면 저장 및 공개를 누르세요.' : 'PDF 다운로드 요청을 보냈습니다. 배포 직후에는 공개 파일 반영에 시간이 걸릴 수 있습니다.');
  } catch (e) { status('PDF 열기 실패: ' + e.message); }
  finally { if (objectURL) setTimeout(() => URL.revokeObjectURL(objectURL), 60000); }
}
function openLink(href) {
  if (href.startsWith('#')) { scrollToSection(href); return; }
  if (pendingPDFs.has(href) && isPDFHref(href)) { downloadPDF(href); return; }
  const url = resolveLink(href);
  if (!url) { status('지원되지 않는 링크입니다.'); return; }
  window.open(url.href, '_blank', 'noopener,noreferrer');
}
function handlePreviewClick(e) {
  const target = e.target;
  if (!target?.closest) return;
  if (target.closest('.recent-news')) {
    // Keep View all news / Show less native. Clicking an entry or heading
    // in edit mode opens the same management dialog, focused on that entry.
    if (editing && !busy() && !target.closest('summary')) {
      e.preventDefault();
      select(null, null);
      openNewsDialog(target.closest('.news-item'));
    }
    return;
  }
  const videoSummary = target.closest('.project-video-details > summary');
  if (videoSummary && editing && !busy()) {
    e.preventDefault();
    const item = contextFor(videoSummary), title = videoSummary.querySelector('.project-video-title');
    if (item && (item !== selected || selectedLink || selectedMedia)) select(item,null);
    if (title) { chooseField(title); captureRange(); }
    videoSummary.parentElement.open = true;
    buttons(); return;
  }
  const figure = target.closest('.project-media figure');
  if (figure && editing && !busy() && !target.closest('figcaption,a')) {
    select(contextFor(figure), null); selectedMedia = figure;
    figure.setAttribute('data-editor-media-selected',''); buttons();
    status('프로젝트 이미지·영상 선택됨. 상단에서 삭제할 수 있습니다.');
    return;
  }
  const anchor = target.closest('a');
  if (anchor) {
    e.preventDefault();
    if (busy()) return;
    const href = (anchor.getAttribute('href') || '').trim();
    if (!editing) { openLink(href); return; }
    select(contextFor(anchor), anchor);
    if (isPDFHref(href)) {
      if (e.ctrlKey || e.metaKey) { downloadPDF(href); return; }
      status('PDF 선택됨. 상단 선택 PDF 다운로드 또는 링크 열기를 사용하세요.');
    } else status('링크 선택됨. 이름·주소 수정, 링크 삭제 또는 링크 열기를 사용하세요.');
    return;
  }
  if (editing && !busy()) {
    const item = contextFor(target);
    if (selectedMedia) { selectedMedia.removeAttribute('data-editor-media-selected'); selectedMedia = null; }
    if (item && item !== selected) select(item, null);
    const field = areaField(target, item) || (item ? target.closest('[data-editor-field]') : null);
    if (field) {
      if (selectedLink) select(item, null);
      chooseField(field);
    }
    captureRange(); buttons();
  }
}
frame.addEventListener('load', () => {
  if (!authenticated && !loading) return;
  const loaded = frame.contentDocument;
  if (!loaded?.querySelector('#about')) return;
  doc = loaded; selected = null; selectedLink = null; selectedField = null; savedRange = null;
  const style = doc.createElement('style');
  style.id = 'editor-preview-style';
  style.textContent = `
    [data-editor-field]{outline:1px dashed #8ab3d9;outline-offset:2px;min-height:1em;cursor:text}
    [data-editor-field]:focus{outline:2px solid #2563a6}
    [data-editor-field-selected]{outline:2px solid #2563a6!important;outline-offset:2px;background:#edf5ff55}
    [data-editor-selected]{box-shadow:0 0 0 2px #e6a342;border-radius:3px}
    [data-editor-link]{cursor:crosshair;outline:1px dotted #8ab3d9}
    [data-editor-link-selected]{outline:2px solid #e6a342!important}
    html [data-site-hidden="true"][data-editor-field]{display:revert!important;visibility:visible!important;opacity:.66;background:#f2f3f5!important;box-shadow:inset 3px 0 #a16207}
    html [data-site-hidden="true"][data-editor-field]::after{content:'숨김 ON';display:inline-block;margin-left:8px;padding:1px 5px;border-radius:3px;background:#fef3c7;color:#92400e;font:600 10px/1.5 system-ui;vertical-align:middle;opacity:1}
    html .research-project[data-editor-project][data-site-hidden="true"]{display:block!important;opacity:.65;outline:2px dashed #a16207}
    [data-editor-media-selected]{outline:3px solid #e6a342;outline-offset:3px}
    .research-project[data-editor-project] .project-media figure{cursor:pointer}
    .recent-news[data-editor-news] > h2,.recent-news[data-editor-news] .news-item{outline:1px dashed #8ab3d9;outline-offset:2px;cursor:pointer}
    .recent-news[data-editor-news] > h2::after{content:'클릭하여 수정';color:#285e9b;font:600 12px/1.4 system-ui;margin-left:12px;letter-spacing:normal}
    .recent-news[data-editor-news] > h2:hover,.recent-news[data-editor-news] .news-item:hover{outline:2px solid #2563a6;background:#edf5ff55}
    nav a,a[href^="#"]{cursor:pointer}
  `;
  doc.head.append(style);
  doc.addEventListener('click', handlePreviewClick, true);
  doc.addEventListener('focusin', e => {
    if (!editing || busy()) return;
    const item = contextFor(e.target), field = areaField(e.target, item) || (item ? e.target.closest('[data-editor-field]') : null);
    if (!field) return;
    if (selected !== item || selectedLink) select(item, null);
    chooseField(field);
  });
  doc.addEventListener('auxclick', e => { if (e.target?.closest?.('a')) e.preventDefault(); });
  doc.addEventListener('input', e => { if (editing && !busy() && e.target?.closest?.('[data-editor-field]')) mark(); });
  doc.addEventListener('selectionchange', () => { captureRange(); buttons(); });
  doc.addEventListener('mouseup', () => { captureRange(); buttons(); });
  doc.addEventListener('keyup', () => { captureRange(); buttons(); });
  doc.addEventListener('paste', e => {
    if (!editing || busy() || !e.target?.closest?.('[data-editor-field]')) return;
    e.preventDefault(); doc.execCommand('insertText', false, e.clipboardData?.getData('text/plain') || ''); mark();
  });
  doc.addEventListener('drop', e => e.preventDefault());
  doc.addEventListener('keydown', historyKeydown, true);
  doc.addEventListener('beforeinput', historyBeforeInput, true);
  doc.addEventListener('keydown', e => {
    if (editing && !busy() && e.key === 'Enter' && e.target?.closest?.('[data-editor-field]')) {
      e.preventDefault();
      if (!e.target.closest('.project-video-title')) { doc.execCommand('insertLineBreak'); mark(); }
    }
  });
  resetHistory();
  applyEdit();
});

$('toggle').onclick = () => {
  if (!doc || !authenticated || busy()) return;
  editing = !editing;
  if (!editing) doc.querySelectorAll('.project-details,.project-video-details').forEach(details => { details.open = true; });
  applyEdit();
  status(editing ? '논문이나 항목을 클릭하여 수정하세요.' : '미리보기 모드입니다.');
};
$('reload').onclick = async () => {
  if (!authenticated || busy() || (dirty && !confirm('저장하지 않은 변경을 버릴까요?'))) return;
  loading = true; applyEdit();
  try { await loadSite(); status('GitHub 최신 버전을 불러왔습니다.'); }
  catch (e) { status(e.message); }
  finally { loading = false; applyEdit(); }
};

// Independent publication fields. Insert a real HTML block, not a line break.
const FIELD_TYPES = {
  title: {tag: 'h3', className: '', placeholder: 'New title'},
  authors: {tag: 'p', className: 'authors', placeholder: 'Authors'},
  venue: {tag: 'p', className: 'venue', placeholder: 'Journal or conference'},
  detail: {tag: 'p', className: 'pub-detail', placeholder: 'Additional information'},
  paragraph: {tag: 'p', className: '', placeholder: 'New paragraph'}
};
$('add-field').onclick = () => {
  const item = selected, paper = publication(), body = contentBody(item), field = activeField();
  if (!editing || busy() || !body || body.matches('nav')) return;
  const spec = FIELD_TYPES[$('field-kind').value];
  if (!spec) return;
  const node = doc.createElement(spec.tag);
  if (spec.className) node.className = paper ? spec.className : (spec.className === 'pub-detail' ? 'detail' : spec.className);
  node.textContent = spec.placeholder;
  if (field) {
    if ($('field-position').value === 'before') field.before(node);
    else field.after(node);
  } else {
    const links = body.querySelector(':scope > .paper-links, :scope > a');
    body.insertBefore(node, links || null);
  }
  select(contextFor(node) || item, null);
  chooseField(node);
  applyEdit();
  node.scrollIntoView({block: 'nearest'});
  node.focus({preventScroll: true});
  const range = doc.createRange();
  range.selectNodeContents(node);
  const selection = doc.getSelection();
  selection.removeAllRanges(); selection.addRange(range);
  mark();
  status('독립 입력칸이 추가되었습니다. 내용을 입력한 뒤 저장 및 공개를 누르세요.');
};
$('delete-field').onclick = () => {
  const field = activeField(), item = selected;
  if (!editing || busy() || !canDeleteField(field)) return;
  if (!confirm('선택한 입력칸만 삭제할까요?')) return;
  const neighbor = field.nextElementSibling || field.previousElementSibling;
  const wasItem = field === item;
  chooseField(null); field.remove(); savedRange = null;
  if (wasItem) select(contextFor(neighbor) || contextFor(field.parentElement), null);
  chooseField(areaField(neighbor, selected));
  mark();
};

// Publication links: each article may have multiple links.
function addPaperLink(paper, label, href) {
  const body = contentBody(paper);
  if (!body) throw new Error('선택 영역을 찾을 수 없습니다.');
  let row;
  if (paper.matches('nav,footer')) row = body;
  else if (paper.matches('.profile')) row = body.querySelector('.contact-links');
  else row = body.querySelector(':scope > .paper-links');
  if (!row) {
    row = doc.createElement('p'); row.className = 'paper-links';
    row.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px 14px;margin:5px 0 0;';
    // Preserve existing links and group them without changing their addresses.
    for (const a of Array.from(body.querySelectorAll(':scope > a.text-link'))) row.append(a);
    body.append(row);
  }
  const a = doc.createElement('a');
  a.className = 'text-link'; a.textContent = label;
  a.href = href; // Set the literal attribute below to retain relative asset paths.
  a.setAttribute('href', href); a.target = '_blank'; a.rel = 'noopener noreferrer';
  row.append(a);
  return a;
}
$('links').onchange = () => {
  if (!editing || busy() || !selected) return;
  const value = $('links').value;
  select(selected, value === '' ? null : paperLinks()[Number(value)] || null);
};
// In-page modal: unlike window.prompt, drafts survive focus and tab changes.
const linkDialog = $('link-dialog');
let dialogResolve = null;
function linkInput({title, paper, name, href = '', pdf = false}) {
  if (dialogResolve) return Promise.resolve(null);
  $('dialog-title').textContent = title;
  $('dialog-paper').textContent = selectedLabel(paper);
  $('dialog-name').value = name;
  $('dialog-url').value = href;
  $('dialog-url-row').hidden = pdf;
  $('dialog-pdf-row').hidden = !pdf;
  $('dialog-consent').checked = false;
  $('dialog-error').textContent = '';
  return new Promise(resolve => {
    dialogResolve = resolve;
    linkDialog.showModal();
    $('dialog-name').focus();
  });
}
function finishLinkInput(value) {
  const resolve = dialogResolve;
  dialogResolve = null;
  linkDialog.close();
  resolve?.(value);
}
// No implicit dismissal when clicking the backdrop, switching tabs, or pressing Escape.
linkDialog.addEventListener('cancel', e => e.preventDefault());
$('dialog-cancel').onclick = () => finishLinkInput(null);
$('link-form').addEventListener('submit', e => {
  e.preventDefault();
  if (!dialogResolve) return;
  const name = $('dialog-name').value.trim();
  const href = $('dialog-url').value.trim();
  const pdf = !$('dialog-pdf-row').hidden;
  if (!name) { $('dialog-error').textContent = '표시 이름을 입력하세요.'; return; }
  if (!pdf && !validLink(href)) { $('dialog-error').textContent = '유효한 링크 주소를 입력하세요.'; return; }
  if (pdf && !$('dialog-consent').checked) { $('dialog-error').textContent = '공개 및 배포 권한을 확인하세요.'; return; }
  finishLinkInput({name, href});
});
$('add-link').onclick = async () => {
  const item = selected;
  if (!item || !editing || busy() || !contentBody(item)) return;
  const result = await linkInput({title: '링크 추가', paper: item, name: publication() ? 'Paper ↗' : 'Link ↗'});
  if (!result || !editing || busy() || !item.isConnected || item.ownerDocument !== doc) return;
  try {
    const a = addPaperLink(item, result.name, result.href);
    applyEdit(); select(contextFor(a) || item, a); mark();
  } catch (e) { status(e.message); }
};
$('inline-link').onmousedown = e => e.preventDefault();
$('inline-link').onclick = async () => {
  if (!editing || busy() || !validTextRange()) return;
  const range = savedRange.cloneRange(), label = range.toString().trim();
  const result = await linkInput({title: '선택 글자에 링크 삽입', paper: selected, name: label});
  if (!result || !editing || busy() || !validTextRange(range)) return;
  const a = doc.createElement('a');
  a.setAttribute('href', result.href); a.target = '_blank'; a.rel = 'noopener noreferrer';
  if (result.name === label && range.toString() === label) a.append(range.extractContents());
  else { range.deleteContents(); a.textContent = result.name; }
  range.insertNode(a);
  applyEdit(); select(contextFor(a), a); mark();
};
$('link').onclick = async () => {
  if (!selectedLink || !editing || busy()) return;
  const a = selectedLink;
  const oldLabel = a.textContent.trim();
  const result = await linkInput({title: '링크 이름·주소 수정', paper: a.closest('.publication'), name: oldLabel, href: a.getAttribute('href') || ''});
  if (!result || !editing || busy() || !a.isConnected || a.ownerDocument !== doc) return;
  if (result.name !== oldLabel) {
    if (a.matches('.brand') || a.closest('.publication')) a.textContent = result.name;
    else {
      const textNodes = [...a.childNodes].filter(n => n.nodeType === 3 && n.textContent.trim());
      if (textNodes.length === 1) textNodes[0].textContent = result.name;
      else a.textContent = result.name;
    }
  }
  a.setAttribute('href', result.href); mark();
};
$('delete-link').onclick = () => {
  const a = selectedLink;
  if (!editing || busy() || !a?.isConnected || a.matches('.brand,.skip-link')) return;
  if (!confirm('선택한 링크를 삭제할까요? 본문 내 링크는 글자만 유지합니다. 이미 공개된 파일은 삭제하지 않습니다.')) return;
  const item = contextFor(a), row = a.parentElement;
  if (a.closest('p:not(.paper-links), h1, h2, h3')) a.replaceWith(...a.childNodes);
  else a.remove();
  if (row.matches('.paper-links') && !row.querySelector('a')) row.remove();
  select(item, null); mark();
};
$('edit-brand').onclick = () => {
  if (!authenticated || !editing || busy()) return;
  const brand = doc?.querySelector('.brand');
  if (!brand) return;
  select(null, brand);
  $('link').click();
};
$('download-pdf').onclick = () => {
  if (authenticated && editing && !busy() && selectedLink) downloadPDF(selectedLink.getAttribute('href') || '');
};
$('open-link').onclick = () => {
  if (editing && !busy() && selectedLink) openLink(selectedLink.getAttribute('href') || '');
};

// PDF files are staged in memory until Save & Publish is pressed.
// V11: choose whether to append a PDF link or wrap selected text with it.
function beginPDFPicker(inline) {
  if (!authenticated || !editing || busy()) return;
  const target = pdfAttachmentTarget();
  if (!target || (inline && !validTextRange())) return;
  pdfPickerTarget = target;
  pdfPickerRange = inline ? savedRange.cloneRange() : null;
  $('pdf-file').value = ''; $('pdf-file').click();
}
$('upload').onclick = () => beginPDFPicker(false);
$('inline-pdf').onmousedown = e => e.preventDefault();
$('inline-pdf').onclick = () => beginPDFPicker(true);
$('pdf-file').addEventListener('cancel', () => { pdfPickerTarget = null; pdfPickerRange = null; });

function insertInlinePDF(range, label, path, originalLabel) {
  if (!validTextRange(range) || range.toString().trim() !== originalLabel) throw new Error('선택한 글자가 변경되었습니다. 다시 선택하세요.');
  const a = doc.createElement('a');
  a.setAttribute('href', path); a.target = '_blank'; a.rel = 'noopener noreferrer';
  // Preserve the selected text and any inline formatting, including bold.
  const original = range.extractContents();
  if (label === originalLabel) a.append(original);
  else a.textContent = label;
  try { range.insertNode(a); }
  catch (e) {
    if (label === originalLabel) { while (a.firstChild) original.append(a.firstChild); }
    range.insertNode(original);
    throw e;
  }
  return a;
}
$('pdf-file').onchange = async () => {
  const file = $('pdf-file').files?.[0], target = pdfPickerTarget, range = pdfPickerRange;
  pdfPickerTarget = null; pdfPickerRange = null;
  $('pdf-file').value = '';
  if (!file || !authenticated || !editing || busy() || !target || pdfAttachmentTarget(target) !== target) return;
  if (range && !validTextRange(range)) { status('선택한 글자가 변경되었습니다. 다시 선택하세요.'); return; }
  if (!/\.pdf$/i.test(file.name) || file.size < 5 || file.size > MAX_PDF_BYTES) {
    alert('PDF 파일만 업로드할 수 있습니다. 최대 20 MiB입니다.'); return;
  }
  const activePaths = assetPaths(doc);
  for (const path of pendingPDFs.keys()) if (!activePaths.has(path)) pendingPDFs.delete(path);
  const currentSize = [...pendingPDFs.values()].reduce((sum, value) => sum + value.size, 0);
  if (currentSize + file.size > MAX_PENDING_BYTES) { alert('한 번에 저장할 전체 파일의 총 용량은 최대 100 MiB입니다.'); return; }
  const originalLabel = range ? range.toString().trim() : '';
  const result = await linkInput({title: range ? '선택 글자에 PDF 첨부' : '선택 영역 PDF 첨부', paper: target, name: range ? originalLabel : 'PDF ↗', pdf: true});
  if (!result || !authenticated || !editing || busy() || pdfAttachmentTarget(target) !== target) return;
  if (range && (!validTextRange(range) || range.toString().trim() !== originalLabel)) { status('선택한 글자가 변경되었습니다. 다시 선택하세요.'); return; }
  reading = true; applyEdit();
  let path = null, addedLink = null;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length > MAX_PDF_BYTES || new TextDecoder().decode(bytes.subarray(0, 5)) !== '%PDF-') throw new Error('올바른 PDF 파일이 아닙니다.');
    if (!authenticated || !editing || pdfAttachmentTarget(target) !== target) throw new Error('첨부할 영역이 변경되었습니다.');
    if (range && (!validTextRange(range) || range.toString().trim() !== originalLabel)) throw new Error('선택한 글자가 변경되었습니다.');
    path = pdfAttachmentPath(target, file.name);
    stageAsset(path, bytes);
    addedLink = range ? insertInlinePDF(range, result.name.trim(), path, originalLabel) : addPaperLink(target, result.name.trim(), path);
    select(contextFor(addedLink) || target, addedLink); mark();
    status('PDF 첨부 대기: ' + file.name + '\n선택 PDF 다운로드로 먼저 확인하거나 저장 및 공개를 눌러 배포하세요.');
  } catch (e) {
    if (path) pendingPDFs.delete(path);
    if (addedLink) {
      const row = addedLink.parentElement;
      if (range) addedLink.replaceWith(...addedLink.childNodes);
      else addedLink.remove();
      if (row?.matches('.paper-links') && !row.querySelector('a')) row.remove();
      select(target, null);
    }
    status('PDF 준비 실패: ' + e.message);
  } finally { reading = false; applyEdit(); }
};

for (const command of ['bold','italic','underline']) {
  $(command).onmousedown = e => e.preventDefault();
  $(command).onclick = () => {
    if (!editing || busy() || !validFormatRange()) return;
    const range = savedRange.cloneRange();
    const selection = doc.getSelection();
    if (!selection) return;
    const node = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    const field = node.closest('[data-editor-field]');
    field.focus({preventScroll:true});
    selection.removeAllRanges(); selection.addRange(range);
    const applied = doc.execCommand(command, false, null);
    captureRange();
    if (applied) mark();
    else { status('서식을 적용하지 못했습니다. 글자를 다시 선택해 주세요.'); buttons(); }
  };
}

$('add').onclick = () => {
  if (!doc || !editing || busy()) return;
  const kind = $('kind').value;
  let node = doc.createElement('article');
  if (kind === 'news') { openNewsDialog(); return; }
  if (kind === 'published' || kind === 'review') {
    node.className = 'publication';
    node.innerHTML = `<div class="pub-year">${new Date().getFullYear()}</div><div><h3>Paper title</h3><p class="authors">Junhae Lee, Co-authors</p><p class="venue">Journal or conference</p><p class="pub-detail">${kind === 'review' ? 'Under review' : 'Publication details'}</p></div>`;
    const section = doc.querySelector('#publications'), groups = section.querySelectorAll('.group-label');
    if (kind === 'review' && groups[1]) groups[1].before(node); else section.append(node);
  } else if (kind === 'project') {
    addResearchProject(); return;
  } else if (kind === 'research') {
    const grid = doc.querySelector('.research-grid');
    node.innerHTML = `<span class="research-num">${String(grid.children.length + 1).padStart(2, '0')}</span><h3>Research area</h3><p>Description</p>`;
    grid.append(node);
  } else if (kind === 'bio' || kind === 'skills') {
    node = doc.createElement('p'); node.textContent = kind === 'bio' ? 'New biography paragraph.' : 'New technical skill'; doc.querySelector(kind === 'bio' ? '.intro' : '#skills').append(node);
  } else if (kind === 'section') {
    node = doc.createElement('section'); node.id = 'section-' + crypto.randomUUID();
    node.innerHTML = '<h2>New section</h2><p>New content</p>';
    doc.querySelector('.content > footer').before(node);
    const nav = doc.querySelector('.site-header nav');
    if (nav) { const a = doc.createElement('a'); a.href = '#' + node.id; a.textContent = 'New section'; nav.append(a); }
  } else {
    node.className = 'timeline-item';
    node.innerHTML = '<div><h3>Title</h3><p>Institution / role</p><p class="detail">Description</p></div><time>Start – End</time>';
    const section = doc.getElementById(kind);
    if (!section) { status('항목을 추가할 영역을 찾을 수 없습니다.'); return; }
    section.append(node);
  }
  applyEdit(); select(node, null);
  node.scrollIntoView({behavior: 'smooth', block: 'center'});
  (node.matches(fields) ? node : node.querySelector('h3'))?.focus({preventScroll: true});
  mark();
};
$('remove').onclick = () => {
  if (!canDeleteItem(selected) || !editing || busy() || !confirm('선택한 항목을 삭제할까요?')) return;
  const parent = selected.parentElement;
  if (selected.matches('section[id]') && selected.id.startsWith('section-')) {
    for (const a of doc.querySelectorAll('nav a[href]')) if (a.getAttribute('href') === '#'+selected.id) a.remove();
  }
  selected.remove(); select(null, null); savedRange = null;
  if (parent?.matches('.research-grid')) parent.querySelectorAll('.research-num').forEach((el, i) => el.textContent = String(i + 1).padStart(2, '0'));
  mark();
};

function assetPaths(root) {
  return new Set([...root.querySelectorAll('a[href],img[src],video[src]')].map(a => a.getAttribute('data-editor-asset-path') || a.getAttribute('href') || a.getAttribute('src')));
}
function stageAsset(path, bytes) {
  const paths = assetPaths(doc);
  for (const key of pendingPDFs.keys()) if (!paths.has(key)) pendingPDFs.delete(key);
  const total = [...pendingPDFs.values()].reduce((n,f) => n + f.size, 0);
  if (total + bytes.length > MAX_PENDING_BYTES) throw new Error('한 번에 저장할 파일 총 용량은 100 MiB입니다.');
  pendingPDFs.set(path, {content:bytes64(bytes), size:bytes.length});
}
$('replace-photo').onclick = () => { if (editing && !busy()) { $('photo-file').value=''; $('photo-file').click(); } };
$('replace-cv').onclick = () => { if (editing && !busy()) { $('cv-file').value=''; $('cv-file').click(); } };
$('photo-file').onchange = async () => {
  const file = $('photo-file').files?.[0], image = doc?.querySelector('.portrait');
  $('photo-file').value='';
  if (!file || !image || !editing || busy()) return;
  if (file.size > 10*1024*1024 || !confirm('이 사진을 공개 홈페이지에 게시할까요?')) return;
  reading=true; applyEdit();
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const isJPEG = bytes[0]===255 && bytes[1]===216 && bytes[2]===255;
    const isPNG = [137,80,78,71,13,10,26,10].every((n,i)=>bytes[i]===n);
    const isWebP = new TextDecoder().decode(bytes.subarray(0,4))==='RIFF' && new TextDecoder().decode(bytes.subarray(8,12))==='WEBP';
    const ext = isJPEG ? 'jpg' : isPNG ? 'png' : isWebP ? 'webp' : null;
    if (!ext) throw new Error('JPEG, PNG 또는 WebP 사진만 지원합니다.');
    const mime = ext==='jpg' ? 'jpeg' : ext, path = 'assets/profile-'+crypto.randomUUID()+'.'+ext;
    const blob = new Blob([bytes],{type:'image/'+mime});
    const bitmap = await createImageBitmap(blob); const width=bitmap.width,height=bitmap.height; bitmap.close();
    stageAsset(path,bytes);
    image.setAttribute('data-editor-asset-path',path);
    image.src='data:image/'+mime+';base64,'+pendingPDFs.get(path).content;
    image.width=width; image.height=height;
    mark(); status('프로필 사진 변경 대기. 저장 및 공개를 누르세요.');
  } catch(e) { status('사진 준비 실패: '+e.message); }
  finally { reading=false; applyEdit(); }
};
$('cv-file').onchange = async () => {
  const file=$('cv-file').files?.[0]; $('cv-file').value='';
  const cv=doc?.querySelector('.cv-link');
  if (!file || !cv || !editing || busy()) return;
  if (!/\.pdf$/i.test(file.name)||file.size>MAX_PDF_BYTES || file.size<5) { alert('PDF만 지원합니다. 최대 20 MiB입니다.'); return; }
  if (!confirm('전화번호 등 비공개 개인정보가 없는 공개용 CV인지 확인했나요? 저장 시 누구나 열람할 수 있습니다.')) return;
  reading=true; applyEdit();
  try {
    const bytes=new Uint8Array(await file.arrayBuffer());
    if (new TextDecoder().decode(bytes.subarray(0,5))!=='%PDF-') throw new Error('올바른 PDF가 아닙니다.');
    const old=cv.getAttribute('href'), path='assets/CV-'+crypto.randomUUID()+'.pdf';
    stageAsset(path,bytes);
    for (const a of doc.querySelectorAll('a[href]')) if (a.getAttribute('href')===old) a.setAttribute('href',path);
    mark(); status('CV 변경 대기. 저장 및 공개를 누르세요.');
  } catch(e) { status('CV 준비 실패: '+e.message); }
  finally { reading=false; applyEdit(); }
};
function serializePage() {
  const root = doc.documentElement.cloneNode(true);
  root.querySelector('#editor-preview-style')?.remove();
  root.querySelector('#editor-preview-base')?.remove();
  normalizeProjectPreview(root);
  root.querySelectorAll('*').forEach(el => {
    for (const a of [...el.attributes]) if (a.name === 'contenteditable' || a.name.startsWith('data-editor-')) el.removeAttribute(a.name);
  });
  syncFieldVisibility(root);
  const html = '<!DOCTYPE html>\n' + root.outerHTML + '\n';
  validateHTML(new DOMParser().parseFromString(html, 'text/html'));
  return {html, root};
}

// Create a single commit containing the new HTML and all referenced staged PDFs.
// A non-force ref update prevents overwriting concurrent commits.
async function publish(html, files) {
  const readRefPath = `${REPOSITORY}/git/ref/heads/${BRANCH}`;
  const writeRefPath = `${REPOSITORY}/git/refs/heads/${BRANCH}`;
  const ref = await github(readRefPath);
  const head = ref.object.sha;
  const latestFile = await github(FILE + '?ref=' + encodeURIComponent(head));
  if (latestFile.sha !== sha) throw new Error('공개 홈페이지가 다른 곳에서 변경되었습니다. 다시 불러온 뒤 수정하세요.');
  const previous = await github(`${REPOSITORY}/git/commits/${head}`);
  const treeEntries = [];
  const htmlBlob = await github(`${REPOSITORY}/git/blobs`, 'POST', {content: encode64(html), encoding: 'base64'});
  treeEntries.push({path: 'index.html', mode: '100644', type: 'blob', sha: htmlBlob.sha});
  for (const [path, file] of files) {
    const blob = await github(`${REPOSITORY}/git/blobs`, 'POST', {content: file.content, encoding: 'base64'});
    treeEntries.push({path, mode: '100644', type: 'blob', sha: blob.sha});
  }
  const tree = await github(`${REPOSITORY}/git/trees`, 'POST', {base_tree: previous.tree.sha, tree: treeEntries});
  const commit = await github(`${REPOSITORY}/git/commits`, 'POST', {
    message: 'Update academic homepage via site editor', tree: tree.sha, parents: [head]
  });
  try { await github(writeRefPath, 'PATCH', {sha: commit.sha, force: false}); }
  catch (err) {
    // If a network error occurs after the server accepted the ref update, check the result.
    try { if ((await github(readRefPath)).object.sha === commit.sha) return htmlBlob.sha; } catch { /* Keep original error. */ }
    throw err;
  }
  return htmlBlob.sha;
}

$('save').onclick = async () => {
  if (!doc || !authenticated || !dirty || busy()) return;
  if (!confirm('변경 내용과 연결된 파일을 GitHub에 커밋하고 공개할까요?')) return;
  saving = true; applyEdit();
  status('GitHub에 변경 사항을 저장하고 있습니다...');
  try {
    const {html, root} = serializePage();
    const hrefs = assetPaths(root);
    const files = [...pendingPDFs].filter(([path]) => hrefs.has(path));
    sha = await publish(html, files);
    clearDrafts(); dirty = false; resetHistory();
    status('GitHub 커밋 완료! Pages 배포가 끝나면 공개 사이트에 반영됩니다.');
  } catch (e) {
    status('저장 실패: ' + e.message + '\n수정 및 PDF 대기 상태는 유지됩니다.');
  } finally { saving = false; applyEdit(); }
};

/* V13: project cards, media and details share the V12 history and publishing pipeline. */
const MAX_PROJECT_IMAGE = 10 * 1024 * 1024;
const MAX_PROJECT_VIDEO = 50 * 1024 * 1024;
function currentProject() {
  return selected?.isConnected ? selected.closest('.research-project') : null;
}
function normalizeProjectPreview(root) {
  root.querySelectorAll('img[data-editor-asset-path],video[data-editor-asset-path]').forEach(el => el.setAttribute('src',el.getAttribute('data-editor-asset-path')));
  // V20: opening or closing a preview is not a persisted content edit.
  // All research details and videos default to open on public page load.
  root.querySelectorAll('.project-details,.project-video-details').forEach(el => el.setAttribute('open',''));
  // V21: the older news archive always defaults to closed, even after previewing it.
  root.querySelectorAll('.news-archive').forEach(el => el.removeAttribute('open'));
}
function previewMime(path) {
  const ext = path?.split('.').pop().toLowerCase();
  return ({jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',mp4:'video/mp4',webm:'video/webm'})[ext] || '';
}
function restoreMediaPreviews() {
  for (const el of doc.querySelectorAll('img[src],video[src]')) {
    const path = el.getAttribute('src'), asset = pendingPDFs.get(path), mime = previewMime(path);
    if (asset && mime) {
      el.setAttribute('data-editor-asset-path',path);
      el.setAttribute('src','data:'+mime+';base64,'+asset.content);
    }
  }
}
function refreshProjectButtons(edit) {
  const project = currentProject(), hidden = isFieldHidden(project);
  $('project-add').disabled = !edit;
  for (const id of ['project-hide','project-detail-add','project-image','project-video','project-video-link']) $(id).disabled = !edit || !project;
  $('project-hide').textContent = hidden ? '프로젝트 숨김 해제' : '프로젝트 숨기기';
  $('project-hide').setAttribute('aria-pressed',String(hidden));
  $('project-media-delete').disabled = !edit || !project || !selectedMedia?.isConnected || !project.contains(selectedMedia);
}
function ensureProjectSection() {
  let section = doc.getElementById('research-projects');
  if (!section) {
    section = doc.createElement('section'); section.id = 'research-projects';
    section.innerHTML = '<h2>Research Projects</h2>';
    doc.getElementById('publications').before(section);
  }
  return section;
}
function addResearchProject() {
  if (!authenticated || !editing || busy() || !doc) return;
  const node = doc.createElement('article'); node.className = 'research-project';
  node.innerHTML = '<h3>New Research Project</h3><p class="project-meta">Institution / Lab</p><p class="project-description">Project overview</p><details class="project-details" open=""><summary>Research Details</summary><div class="project-detail-body"><p>Research details</p></div></details><div class="project-media"></div>';
  ensureProjectSection().append(node);
  applyEdit(); select(node,null); node.scrollIntoView({block:'center'}); node.querySelector('h3').focus({preventScroll:true}); mark();
}
function projectDetailBody(project) {
  let details = project.querySelector(':scope > .project-details');
  if (!details) {
    details = doc.createElement('details'); details.className = 'project-details';
    details.innerHTML = '<summary>Research Details</summary><div class="project-detail-body"></div>';
    project.insertBefore(details,project.querySelector(':scope > .project-media, :scope > .paper-links'));
  }
  details.open = true;
  return details.querySelector('.project-detail-body');
}
$('project-add').onclick = addResearchProject;
$('project-hide').onclick = () => {
  const project = currentProject();
  if (!editing || busy() || !project) return;
  setFieldHidden(project,!isFieldHidden(project)); mark();
};
$('project-detail-add').onclick = () => {
  const project = currentProject();
  if (!editing || busy() || !project) return;
  const p = doc.createElement('p'); p.textContent = 'Additional research details';
  projectDetailBody(project).append(p); applyEdit(); select(project,null); chooseField(p); p.focus(); mark();
};
function projectMediaType(bytes,kind) {
  const ascii = (a,b) => String.fromCharCode(...bytes.subarray(a,b));
  if (kind === 'image') {
    if (bytes[0]===255 && bytes[1]===216 && bytes[2]===255) return 'jpg';
    if ([137,80,78,71,13,10,26,10].every((n,i)=>bytes[i]===n)) return 'png';
    if (ascii(0,4)==='RIFF' && ascii(8,12)==='WEBP') return 'webp';
  } else if (kind === 'video') {
    if (bytes.length>=12 && ascii(4,8)==='ftyp') return 'mp4';
    if ([26,69,223,163].every((n,i)=>bytes[i]===n)) return 'webm';
  }
  return null;
}
function projectAssetPath(name,ext) {
  const slug = name.replace(/\.[^.]+$/,'').normalize('NFKD').replace(/[^a-zA-Z0-9_-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,65) || 'media';
  return 'assets/projects/'+slug+'-'+crypto.randomUUID()+'.'+ext;
}
function beginProjectPicker(kind) {
  const project = currentProject();
  if (!editing || busy() || !project) return;
  projectPicker = {kind,project};
  const input = $('project-'+kind+'-file'); input.value = ''; input.click(); buttons();
}
function projectMediaContainer(project) {
  let gallery = project.querySelector(':scope > .project-media');
  if (!gallery) { gallery = doc.createElement('div'); gallery.className = 'project-media'; project.append(gallery); }
  return gallery;
}
// Native details/summary; no public JavaScript is needed.
function wrapProjectVideo(figure,name) {
  const details = doc.createElement('details'); details.className = 'project-video-details'; details.open = true;
  const summary = doc.createElement('summary'), title = doc.createElement('span');
  title.className = 'project-video-title'; title.textContent = name || 'Demo Video';
  summary.append(title); details.append(summary,figure);
  return details;
}
async function attachProjectMedia(kind) {
  const input = $('project-'+kind+'-file'), file = input.files?.[0], picker = projectPicker;
  input.value = ''; projectPicker = null;
  const project = picker?.project;
  if (!file || picker?.kind !== kind || !authenticated || !editing || busy() || !project?.isConnected || project.ownerDocument !== doc) { buttons(); return; }
  const limit = kind === 'image' ? MAX_PROJECT_IMAGE : MAX_PROJECT_VIDEO;
  if (file.size < 12 || file.size > limit) { alert(kind === 'image' ? '이미지는 최대 10 MiB입니다.' : '영상은 최대 50 MiB입니다. 큰 영상은 외부 영상 링크를 사용하세요.'); buttons(); return; }
  if (!confirm('공개 및 배포 권한이 있고 개인정보나 비공개 연구 정보가 없는 파일인가요? 저장 후 누구나 볼 수 있습니다.')) { buttons(); return; }
  reading = true; applyEdit();
  let path = null, figure = null;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const ext = projectMediaType(bytes,kind);
    if (!ext || bytes.length > limit) throw new Error(kind === 'image' ? 'JPEG, PNG, WebP 이미지만 지원합니다.' : 'MP4, WebM 영상만 지원합니다.');
    if (!project.isConnected || project.ownerDocument !== doc) throw new Error('프로젝트가 변경되었습니다.');
    path = projectAssetPath(file.name,ext);
    const mime = previewMime(path);
    if (kind === 'image') { const bitmap = await createImageBitmap(new Blob([bytes],{type:mime})); bitmap.close(); }
    stageAsset(path,bytes);
    figure = doc.createElement('figure');
    const media = doc.createElement(kind === 'image' ? 'img' : 'video');
    if (kind === 'image') { media.alt = project.querySelector('h3')?.textContent.trim() || 'Research project image'; media.loading = 'lazy'; }
    else { media.controls = true; media.preload = 'metadata'; media.playsInline = true; }
    media.setAttribute('data-editor-asset-path',path);
    media.setAttribute('src','data:'+mime+';base64,'+pendingPDFs.get(path).content);
    const caption = doc.createElement('figcaption'), p = doc.createElement('p');
    const name = file.name.replace(/\.[^.]+$/,'');
    p.textContent = kind === 'video' ? 'Video description' : name;
    caption.append(p); figure.append(media,caption);
    const gallery = projectMediaContainer(project);
    if (kind === 'video') gallery.append(wrapProjectVideo(figure,name));
    else gallery.append(figure);
    applyEdit(); select(project,null); selectedMedia = figure; figure.setAttribute('data-editor-media-selected',''); mark();
    status('파일 첨부 대기: '+file.name+'\n저장 및 공개를 누르면 게시됩니다.');
  } catch(e) {
    if (path) pendingPDFs.delete(path);
    if (figure) (figure.closest('.project-video-details') || figure).remove();
    status('파일 준비 실패: '+e.message);
  } finally { reading = false; applyEdit(); }
}
for (const kind of ['image','video']) {
  $('project-'+kind).onclick = () => beginProjectPicker(kind);
  $('project-'+kind+'-file').onchange = () => attachProjectMedia(kind);
  $('project-'+kind+'-file').addEventListener('cancel',()=>{projectPicker=null;buttons();});
}
$('project-media-delete').onclick = () => {
  const project = currentProject(), figure = selectedMedia;
  if (!editing || busy() || !project || !figure?.isConnected || !project.contains(figure)) return;
  if (!confirm('선택한 이미지·영상을 화면에서 삭제할까요? 이미 공개된 파일 자체는 삭제하지 않습니다.')) return;
  (figure.closest('.project-video-details') || figure).remove(); select(project,null); mark();
};
$('project-video-link').onclick = async () => {
  const project = currentProject();
  if (!editing || busy() || !project) return;
  const result = await linkInput({title:'외부 시연 영상 링크',paper:project,name:'Demo Video ↗'});
  if (!result || !editing || busy() || !project.isConnected || project.ownerDocument !== doc) return;
  const url = resolveLink(result.href);
  if (!url || !['http:','https:'].includes(url.protocol)) { status('HTTP 또는 HTTPS 영상 주소를 입력하세요.'); return; }
  const a = addPaperLink(project,result.name,result.href); applyEdit(); select(project,a); mark();
};


/* V16: optional locally uploaded logos for timeline entries. */
function institutionLogoTarget(item = selected) {
  if (!item?.isConnected || item.ownerDocument !== doc || !item.matches('.timeline-item')) return null;
  if (!item.closest('#education,#experience,#teaching')) return null;
  return item;
}
function refreshInstitutionLogoButtons(edit) {
  const item = institutionLogoTarget();
  $('institution-logo-upload').disabled = !edit || !item;
  $('institution-logo-remove').disabled = !edit || !item?.querySelector(':scope > .institution-logo');
}
$('institution-logo-upload').onclick = () => {
  const item = institutionLogoTarget();
  if (!authenticated || !editing || busy() || !item) return;
  institutionLogoPicker = item;
  const input = $('institution-logo-file'); input.value = ''; input.click(); buttons();
};
$('institution-logo-file').addEventListener('cancel', () => {institutionLogoPicker = null; buttons();});
$('institution-logo-file').onchange = async () => {
  const input = $('institution-logo-file'), file = input.files?.[0], item = institutionLogoPicker;
  institutionLogoPicker = null; input.value = '';
  if (!file || !authenticated || !editing || busy() || institutionLogoTarget(item) !== item || !item) {buttons();return;}
  if (file.size < 12 || file.size > MAX_PROJECT_IMAGE) {alert('로고는 최대 10 MiB입니다.');buttons();return;}
  if (!confirm('이 학교·기관 로고를 개인 홈페이지에 게시할 권한이 있나요?')) {buttons();return;}
  reading = true; applyEdit();
  let path = null;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer()), ext = projectMediaType(bytes,'image');
    if (!ext || bytes.length > MAX_PROJECT_IMAGE) throw new Error('JPEG, PNG, WebP 이미지만 지원합니다.');
    const mime = previewMime('image.'+ext);
    const bitmap = await createImageBitmap(new Blob([bytes],{type:mime}));
    const width = bitmap.width, height = bitmap.height; bitmap.close();
    if (institutionLogoTarget(item) !== item) throw new Error('선택 항목이 변경되었습니다.');
    path = 'assets/logos/institution-'+crypto.randomUUID()+'.'+ext;
    const img = doc.createElement('img'); img.className = 'institution-logo';
    img.alt = (item.querySelector('h3')?.textContent.trim() || 'Institution')+' logo';
    img.width = width; img.height = height;
    stageAsset(path,bytes);
    img.setAttribute('data-editor-asset-path',path);
    img.src = 'data:'+mime+';base64,'+pendingPDFs.get(path).content;
    const old = item.querySelector(':scope > .institution-logo');
    if (old) old.replaceWith(img); else item.prepend(img);
    select(item,null); mark();
    status('로고 첨부 대기: '+file.name+' — 저장 및 공개를 누르세요.');
  } catch(e) {if(path && !assetPaths(doc).has(path)) pendingPDFs.delete(path);status('로고 준비 실패: '+e.message);}
  finally {reading = false;applyEdit();}
};
$('institution-logo-remove').onclick = () => {
  const item = institutionLogoTarget(), img = item?.querySelector(':scope > .institution-logo');
  if (!editing || busy() || !img || !confirm('선택한 로고를 화면에서 삭제할까요?')) return;
  img.remove(); select(item,null); mark();
};

window.addEventListener('beforeunload', e => { if (dirty || reading || saving || dialogResolve) { e.preventDefault(); e.returnValue = ''; } });
// V21: manage news in a dedicated dialog; public pages use native HTML details.
const newsDialog = $('news-dialog');
const NEWS_MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const NEWS_LIMIT = 5;
function readNews(root = doc) {
  return [...(root?.querySelectorAll('#recent-news .news-item') || [])].map(item => ({
    date: item.querySelector('time')?.getAttribute('datetime') || '',
    text: item.querySelector('.news-text')?.textContent || ''
  }));
}
function validNewsMonth(date) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(date) && date.slice(0,4) !== '0000';
}
function sortedNews(rows) {
  return [...rows].sort((a,b) => b.date.localeCompare(a.date));
}
function renderNews(rows) {
  const content = doc.querySelector('.content');
  if (!content) throw new Error('본문 영역을 찾을 수 없습니다.');
  const section = doc.createElement('section');
  section.className = 'recent-news'; section.id = 'recent-news';
  section.setAttribute('aria-labelledby','recent-news-title');
  section.hidden = rows.length === 0;
  const title = doc.createElement('h2'); title.id = 'recent-news-title'; title.textContent = 'Recent News';
  section.append(title);
  function list(entries) {
    const ul = doc.createElement('ul'); ul.className = 'news-list';
    for (const entry of entries) {
      const li = doc.createElement('li'); li.className = 'news-item';
      const time = doc.createElement('time'); time.setAttribute('datetime',entry.date);
      time.textContent = NEWS_MONTHS[Number(entry.date.slice(5))-1] + ' ' + entry.date.slice(0,4);
      const span = doc.createElement('span'); span.className = 'news-text'; span.textContent = entry.text;
      li.append(time,span); ul.append(li);
    }
    return ul;
  }
  section.append(list(rows.slice(0,NEWS_LIMIT)));
  if (rows.length > NEWS_LIMIT) {
    const details = doc.createElement('details'); details.className = 'news-archive';
    const summary = doc.createElement('summary');
    const expand = doc.createElement('span'); expand.className = 'news-expand-label'; expand.textContent = 'View all news';
    const collapse = doc.createElement('span'); collapse.className = 'news-collapse-label'; collapse.textContent = 'Show less';
    summary.append(expand,collapse);
    details.append(summary,list(rows.slice(NEWS_LIMIT))); section.append(details);
  }
  const previous = doc.querySelector('#recent-news');
  // Keep an intentionally reordered main-column news section in place.
  // Migrate an old sidebar section (V21) into the main column if encountered.
  if (previous?.parentElement === content) previous.replaceWith(section);
  else {
    previous?.remove();
    const about = content.querySelector(':scope > #about');
    if (about) about.after(section);
    else content.prepend(section);
  }
}
function appendNewsRow(entry, focus = false) {
  const row = document.createElement('div'); row.className = 'news-edit-row';
  const dateLabel = document.createElement('label'); dateLabel.textContent = '날짜 (연–월)';
  const input = document.createElement('input'); input.type = 'month'; input.value = entry.date;
  input.required = true; input.placeholder = 'YYYY-MM';
  dateLabel.append(input);
  const textLabel = document.createElement('label'); textLabel.textContent = '소식';
  const textarea = document.createElement('textarea'); textarea.rows = 2; textarea.required = true; textarea.value = entry.text;
  textLabel.append(textarea);
  const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = '삭제';
  remove.setAttribute('aria-label','이 소식 삭제');
  remove.onclick = () => { row.remove(); $('news-error').textContent = ''; };
  row.append(dateLabel,textLabel,remove); $('news-rows').append(row);
  if (focus) input.focus();
  return row;
}
function openNewsDialog(focusItem = null) {
  if (!authenticated || !doc || !editing || busy() || newsDialog.open) return;
  $('news-rows').replaceChildren(); $('news-error').textContent = '';
  const entries = readNews();
  const selectedIndex = [...doc.querySelectorAll('#recent-news .news-item')].indexOf(focusItem);
  const focusedEntry = entries[selectedIndex];
  let focusedRow = null;
  sortedNews(entries).forEach(entry => {
    const row = appendNewsRow(entry);
    if (entry === focusedEntry) focusedRow = row;
  });
  newsDialog.showModal();
  if (focusedRow) {
    focusedRow.scrollIntoView({block:'nearest'});
    focusedRow.querySelector('textarea').focus();
  }
  buttons();
}
$('news-open').onclick = () => openNewsDialog();
$('news-add').onclick = () => {
  const now = new Date();
  appendNewsRow({date: now.getFullYear()+'-'+String(now.getMonth()+1).padStart(2,'0'),text:''},true);
};
function closeNewsDialog() {
  newsDialog.close(); $('news-rows').replaceChildren(); $('news-error').textContent = ''; buttons();
}
$('news-cancel').onclick = closeNewsDialog;
newsDialog.addEventListener('cancel', e => { e.preventDefault(); closeNewsDialog(); });
$('news-apply').onclick = () => {
  if (!authenticated || !doc || !editing || busy() || !newsDialog.open) return;
  const rows = [];
  for (const row of $('news-rows').children) {
    const input = row.querySelector('input'), textarea = row.querySelector('textarea');
    const date = input.value.trim(), text = textarea.value.trim();
    if (!validNewsMonth(date) || !text) {
      $('news-error').textContent = '모든 항목에 올바른 연–월과 소식을 입력하세요.';
      (!validNewsMonth(date) ? input : textarea).focus(); return;
    }
    rows.push({date,text});
  }
  const ordered = sortedNews(rows);
  if (JSON.stringify(ordered) === JSON.stringify(readNews())) { closeNewsDialog(); return; }
  try {
    select(null,null); renderNews(ordered); closeNewsDialog(); applyEdit(); mark();
    doc.querySelector('#recent-news:not([hidden])')?.scrollIntoView({block:'nearest'});
    status('Recent News '+ordered.length+'개 적용 완료. 저장 및 공개를 누르세요.');
  } catch (e) { $('news-error').textContent = e.message; }
};
window.addEventListener('beforeunload', e => {
  if (newsDialog.open) { e.preventDefault(); e.returnValue = ''; }
});

buttons();

'use strict';

const $ = id => document.getElementById(id);
const frame = $('preview');
const OWNER = 'JunWisc', REPO = 'junwisc.github.io', BRANCH = 'main';
const SITE = 'https://junwisc.github.io/';
const API = 'https://api.github.com';
const REPOSITORY = `/repos/${OWNER}/${REPO}`;
const FILE = `${REPOSITORY}/contents/index.html`;
const MAX_PDF_BYTES = 20 * 1024 * 1024;
const MAX_PENDING_BYTES = 40 * 1024 * 1024;
const fields = 'h1, h2, h3, p:not(.paper-links), time, .pub-year, .research-num, footer span';
const items = '.publication, .timeline-item, .research-grid article, .intro p:not(.eyebrow):not(.lead)';

let token = '', sha = '';
let authenticated = false, loading = false, editing = false, dirty = false, saving = false, reading = false;
let selected = null, selectedLink = null, selectedField = null, doc = null, savedRange = null;
const pendingPDFs = new Map();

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

function clearDrafts() { pendingPDFs.clear(); }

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
  clearDrafts();
  dirty = false; editing = false;
  doc = null; selected = null; selectedLink = null; selectedField = null; savedRange = null;
  frame.srcdoc = '<!DOCTYPE html>\n' + html.documentElement.outerHTML;
  buttons();
}

function lock() {
  token = ''; sha = ''; authenticated = false; editing = false; dirty = false;
  doc = null; selected = null; selectedLink = null; selectedField = null; savedRange = null;
  clearDrafts();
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
function paperField(target, paper) {
  const body = paperBody(paper);
  if (!body || !target?.closest) return null;
  const field = target.closest('h3, p:not(.paper-links)');
  return field?.parentElement === body ? field : null;
}
function activeField() { return selectedField?.isConnected ? paperField(selectedField, publication()) : null; }
function canDeleteField(field) {
  if (!field) return false;
  // Keep at least one paper title; never remove the year or the link container here.
  return !field.matches('h3') || field.parentElement.querySelectorAll(':scope > h3').length > 1;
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
function paperLinks() { return Array.from(publication()?.querySelectorAll('a') || []); }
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
function buttons() {
  const ready = authenticated && Boolean(doc), blocked = !ready || busy(), edit = !blocked && editing;
  $('toggle').setAttribute('aria-pressed', String(editing));
  $('toggle').title = editing ? '수정 종료' : '수정 시작';
  $('toggle-label').textContent = editing ? '수정 종료' : '수정';
  $('toggle').classList.toggle('active', editing);
  $('tools').hidden = !editing;
  $('toggle').disabled = blocked; $('jump').disabled = blocked;
  $('logout').disabled = busy(); $('reload').disabled = busy();
  $('save').disabled = blocked || !dirty;
  $('add').disabled = !edit; $('remove').disabled = !edit || !selected;
  $('bold').disabled = !edit || !savedRange;
  const paper = publication(), field = activeField();
  $('field-kind').disabled = !edit || !paper;
  $('field-position').disabled = !edit || !field;
  $('add-field').disabled = !edit || !paper;
  $('delete-field').disabled = !edit || !canDeleteField(field);
  $('delete-field').title = field?.matches('h3') && !canDeleteField(field) ? '논문의 마지막 제목은 삭제할 수 없습니다.' : '선택한 입력칸만 삭제';
  $('add-link').disabled = !edit || !paper;
  $('upload').disabled = !edit || !publication();
  $('link').disabled = !edit || !selectedLink;
  $('delete-link').disabled = !edit || !selectedLink?.closest('.publication');
  $('open-link').disabled = !edit || !selectedLink;
  $('selection-status').textContent = publication()
    ? '선택 논문: ' + (publication().querySelector('h3')?.textContent.trim() || 'Untitled') + (selectedLink ? ' / 링크: ' + selectedLink.textContent.trim() : field ? ' / 선택 칸: ' + fieldLabel(field) : '')
    : selectedLink ? '선택 링크: ' + selectedLink.textContent.trim() : selected ? '항목 선택됨' : '논문 제목이나 본문을 클릭하여 선택하세요.';
  refreshLinkList();
}
function mark() { dirty = true; status('변경 사항이 있습니다. 저장 및 공개를 누르세요.'); buttons(); }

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
  if (!editing) { select(null, null); savedRange = null; }
  buttons();
}
function select(item, link) {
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
function openLink(href) {
  if (href.startsWith('#')) { scrollToSection(href); return; }
  if (pendingPDFs.has(href)) { status('업로드 대기 중인 PDF입니다. 저장 및 공개 후 열 수 있습니다.'); return; }
  const url = resolveLink(href);
  if (!url) { status('지원되지 않는 링크입니다.'); return; }
  // Open from the parent page, not from the sandboxed preview.
  window.open(url.href, '_blank', 'noopener,noreferrer');
}
function handlePreviewClick(e) {
  const target = e.target;
  if (!target?.closest) return;
  const anchor = target.closest('a');
  if (anchor) {
    e.preventDefault();
    if (busy()) return;
    const href = (anchor.getAttribute('href') || '').trim();
    if (!editing) { openLink(href); return; }
    if (href.startsWith('#')) { scrollToSection(href); return; }
    select(target.closest(items), anchor);
    status('링크 선택됨. 이름·주소 수정, 링크 삭제 또는 링크 열기를 사용하세요.');
    return;
  }
  // Clicking whitespace or the same paper must not clear its selection.
  if (editing && !busy()) {
    const item = target.closest(items);
    if (item && item !== selected) select(item, null);
    const field = paperField(target, publication());
    if (field) {
      if (selectedLink) select(publication(), null);
      chooseField(field);
    }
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
    nav a,a[href^="#"]{cursor:pointer}
  `;
  doc.head.append(style);
  doc.addEventListener('click', handlePreviewClick, true);
  doc.addEventListener('focusin', e => {
    if (!editing || busy()) return;
    const paper = e.target?.closest?.('.publication');
    const field = paperField(e.target, paper);
    if (!field) return;
    if (selected !== paper || selectedLink) select(paper, null);
    chooseField(field);
  });
  doc.addEventListener('auxclick', e => { if (e.target?.closest?.('a')) e.preventDefault(); });
  doc.addEventListener('input', e => { if (editing && !busy() && e.target?.closest?.('[data-editor-field]')) mark(); });
  doc.addEventListener('selectionchange', () => {
    const s = doc.getSelection(), n = s?.anchorNode;
    const el = n?.nodeType === 1 ? n : n?.parentElement;
    if (editing && !busy() && s?.rangeCount && el?.closest('[data-editor-field]')) {
      savedRange = s.getRangeAt(0).cloneRange();
    }
    buttons();
  });
  doc.addEventListener('paste', e => {
    if (!editing || busy() || !e.target?.closest?.('[data-editor-field]')) return;
    e.preventDefault(); doc.execCommand('insertText', false, e.clipboardData?.getData('text/plain') || ''); mark();
  });
  doc.addEventListener('drop', e => e.preventDefault());
  doc.addEventListener('keydown', e => {
    if (editing && !busy() && e.key === 'Enter' && e.target?.closest?.('[data-editor-field]')) {
      e.preventDefault(); doc.execCommand('insertLineBreak'); mark();
    }
  });
  applyEdit();
});

$('toggle').onclick = () => {
  if (!doc || !authenticated || busy()) return;
  editing = !editing; applyEdit();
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
  detail: {tag: 'p', className: 'pub-detail', placeholder: 'Additional information'}
};
$('add-field').onclick = () => {
  const paper = publication(), body = paperBody(paper), field = activeField();
  if (!editing || busy() || !body) return;
  const spec = FIELD_TYPES[$('field-kind').value];
  if (!spec) return;
  const node = doc.createElement(spec.tag);
  if (spec.className) node.className = spec.className;
  node.textContent = spec.placeholder;
  if (field) {
    if ($('field-position').value === 'before') field.before(node);
    else field.after(node);
  } else {
    const links = body.querySelector(':scope > .paper-links, :scope > a');
    body.insertBefore(node, links || null);
  }
  select(paper, null);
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
  const field = activeField(), paper = publication();
  if (!editing || busy() || !canDeleteField(field)) return;
  if (!confirm('선택한 입력칸만 삭제할까요? 논문 전체와 다른 칸은 유지됩니다.')) return;
  const next = paperField(field.nextElementSibling, paper) || paperField(field.previousElementSibling, paper);
  chooseField(null);
  field.remove();
  savedRange = null;
  chooseField(next);
  mark();
  status('선택한 입력칸만 삭제했습니다. 저장 및 공개를 누르세요.');
};

// Publication links: each article may have multiple links.
function addPaperLink(paper, label, href) {
  const body = paper.querySelector('.pub-year')?.nextElementSibling;
  if (!body) throw new Error('논문 본문을 찾을 수 없습니다.');
  let row = body.querySelector('.paper-links');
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
  if (!editing || busy() || !publication()) return;
  const value = $('links').value;
  select(publication(), value === '' ? null : paperLinks()[Number(value)] || null);
};
// In-page modal: unlike window.prompt, drafts survive focus and tab changes.
const linkDialog = $('link-dialog');
let dialogResolve = null;
function linkInput({title, paper, name, href = '', pdf = false}) {
  if (dialogResolve) return Promise.resolve(null);
  $('dialog-title').textContent = title;
  $('dialog-paper').textContent = paper?.querySelector('h3')?.textContent.trim() || '';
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
  const paper = publication();
  if (!paper || !editing || busy()) return;
  const result = await linkInput({title: '링크 추가', paper, name: 'Paper ↗'});
  if (!result || !editing || busy() || !paper.isConnected || paper.ownerDocument !== doc) return;
  try {
    const a = addPaperLink(paper, result.name, result.href);
    applyEdit(); select(paper, a); mark();
  } catch (e) { status(e.message); }
};
$('link').onclick = async () => {
  if (!selectedLink || !editing || busy()) return;
  const a = selectedLink;
  const oldLabel = a.textContent.trim();
  const result = await linkInput({title: '링크 이름·주소 수정', paper: a.closest('.publication'), name: oldLabel, href: a.getAttribute('href') || ''});
  if (!result || !editing || busy() || !a.isConnected || a.ownerDocument !== doc) return;
  if (result.name !== oldLabel) {
    if (a.closest('.publication')) a.textContent = result.name;
    else {
      const textNodes = [...a.childNodes].filter(n => n.nodeType === 3 && n.textContent.trim());
      if (textNodes.length === 1) textNodes[0].textContent = result.name;
      else a.textContent = result.name;
    }
  }
  a.setAttribute('href', result.href); mark();
};
$('delete-link').onclick = () => {
  if (!editing || busy() || !selectedLink?.closest('.publication')) return;
  if (!confirm('선택한 링크를 삭제할까요? (이미 공개한 PDF 파일 자체는 삭제하지 않습니다.)')) return;
  const paper = selectedLink.closest('.publication'), row = selectedLink.parentElement;
  selectedLink.remove();
  if (row.matches('.paper-links') && !row.querySelector('a')) row.remove();
  select(paper, null); mark();
};
$('open-link').onclick = () => {
  if (editing && !busy() && selectedLink) openLink(selectedLink.getAttribute('href') || '');
};

// PDF files are staged in memory until Save & Publish is pressed.
$('upload').onclick = () => {
  if (!editing || busy() || !publication()) return;
  $('pdf-file').value = ''; $('pdf-file').click();
};
$('pdf-file').onchange = async () => {
  const file = $('pdf-file').files?.[0], paper = publication();
  $('pdf-file').value = '';
  if (!file || !paper || !editing || busy()) return;
  if (!/\.pdf$/i.test(file.name) || file.size < 5 || file.size > MAX_PDF_BYTES) {
    alert('PDF 파일만 업로드할 수 있습니다. 최대 20 MiB입니다.'); return;
  }
  const activePaths = new Set([...doc.querySelectorAll('a[href]')].map(a => a.getAttribute('href')));
  for (const path of pendingPDFs.keys()) if (!activePaths.has(path)) pendingPDFs.delete(path);
  const currentSize = [...pendingPDFs.values()].reduce((sum, value) => sum + value.size, 0);
  if (currentSize + file.size > MAX_PENDING_BYTES) { alert('한 번에 저장할 PDF의 총 용량은 최대 40 MiB입니다.'); return; }
  const result = await linkInput({title: 'PDF 업로드', paper, name: 'PDF ↗', pdf: true});
  if (!result || !editing || busy() || !paper.isConnected || paper.ownerDocument !== doc) return;
  const label = result.name;
  reading = true; applyEdit();
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (new TextDecoder().decode(bytes.subarray(0, 5)) !== '%PDF-') throw new Error('올바른 PDF 헤더가 아닙니다.');
    const slug = file.name.replace(/\.pdf$/i, '').normalize('NFKD').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 65) || 'paper';
    const path = `assets/papers/${slug}-${crypto.randomUUID()}.pdf`;
    pendingPDFs.set(path, {content: bytes64(bytes), size: bytes.length});
    const a = addPaperLink(paper, label.trim(), path);
    select(paper, a); mark();
    status('PDF 업로드 대기: ' + file.name + '\n저장 및 공개를 누르면 HTML과 PDF가 함께 반영됩니다.');
  } catch (e) { status('PDF 준비 실패: ' + e.message); }
  finally { reading = false; applyEdit(); }
};

$('bold').onmousedown = e => e.preventDefault();
$('bold').onclick = () => {
  if (!savedRange || !editing || busy()) return;
  const s = doc.getSelection();
  s.removeAllRanges(); s.addRange(savedRange); doc.execCommand('bold'); mark();
};

$('add').onclick = () => {
  if (!doc || !editing || busy()) return;
  const kind = $('kind').value;
  let node = doc.createElement('article');
  if (kind === 'published' || kind === 'review') {
    node.className = 'publication';
    node.innerHTML = `<div class="pub-year">${new Date().getFullYear()}</div><div><h3>Paper title</h3><p class="authors">Junhae Lee, Co-authors</p><p class="venue">Journal or conference</p><p class="pub-detail">${kind === 'review' ? 'Under review' : 'Publication details'}</p></div>`;
    const section = doc.querySelector('#publications'), groups = section.querySelectorAll('.group-label');
    if (kind === 'review' && groups[1]) groups[1].before(node); else section.append(node);
  } else if (kind === 'research') {
    const grid = doc.querySelector('.research-grid');
    node.innerHTML = `<span class="research-num">${String(grid.children.length + 1).padStart(2, '0')}</span><h3>Research area</h3><p>Description</p>`;
    grid.append(node);
  } else if (kind === 'bio') {
    node = doc.createElement('p'); node.textContent = 'New biography paragraph.'; doc.querySelector('.intro').append(node);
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
  if (!selected || !editing || busy() || !confirm('선택한 항목을 삭제할까요?')) return;
  const parent = selected.parentElement;
  selected.remove(); select(null, null); savedRange = null;
  if (parent?.matches('.research-grid')) parent.querySelectorAll('.research-num').forEach((el, i) => el.textContent = String(i + 1).padStart(2, '0'));
  mark();
};

function serializePage() {
  const root = doc.documentElement.cloneNode(true);
  root.querySelector('#editor-preview-style')?.remove();
  root.querySelector('#editor-preview-base')?.remove();
  root.querySelectorAll('*').forEach(el => {
    for (const a of [...el.attributes]) if (a.name === 'contenteditable' || a.name.startsWith('data-editor-')) el.removeAttribute(a.name);
  });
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
  if (!confirm('변경 내용과 연결된 PDF를 GitHub에 커밋하고 공개할까요?')) return;
  saving = true; applyEdit();
  status('GitHub에 변경 사항을 저장하고 있습니다...');
  try {
    const {html, root} = serializePage();
    const hrefs = new Set([...root.querySelectorAll('a[href]')].map(a => a.getAttribute('href')));
    const files = [...pendingPDFs].filter(([path]) => hrefs.has(path));
    sha = await publish(html, files);
    clearDrafts(); dirty = false;
    status('GitHub 커밋 완료! Pages 배포가 끝나면 공개 사이트에 반영됩니다.');
  } catch (e) {
    status('저장 실패: ' + e.message + '\n수정 및 PDF 대기 상태는 유지됩니다.');
  } finally { saving = false; applyEdit(); }
};
window.addEventListener('beforeunload', e => { if (dirty || reading || saving || dialogResolve) { e.preventDefault(); e.returnValue = ''; } });
buttons();

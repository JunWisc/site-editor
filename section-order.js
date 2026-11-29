'use strict';

// Reorder complete top-level content sections without recreating their contents.
const sectionOrderDialog = $('section-order-dialog');
let sectionOrderDraft = [];
let sectionOrderOriginal = [];

function movableSections() {
  return [...(doc?.querySelectorAll('.content > section[id]') || [])];
}
function sectionTitle(section) {
  return section.id === 'about' ? 'About' : (section.querySelector('h2')?.textContent.trim() || section.id);
}
function sameOrder(a, b) {
  return a.length === b.length && a.every((node, i) => node === b[i]);
}
function renderSectionOrder(focusIndex = -1, direction = 0) {
  const list = $('section-order-list');
  list.replaceChildren();
  sectionOrderDraft.forEach((section, i) => {
    const row = document.createElement('li');
    const title = document.createElement('span');
    title.textContent = `${i + 1}. ${sectionTitle(section)}`;
    const controls = document.createElement('div');
    for (const [delta, label] of [[-1, '↑ 위로'], [1, '↓ 아래로']]) {
      const button = document.createElement('button');
      button.type = 'button'; button.textContent = label;
      button.setAttribute('aria-label', `${sectionTitle(section)} ${label}`);
      button.disabled = i + delta < 0 || i + delta >= sectionOrderDraft.length;
      button.addEventListener('click', () => {
        const j = i + delta;
        [sectionOrderDraft[i], sectionOrderDraft[j]] = [sectionOrderDraft[j], sectionOrderDraft[i]];
        renderSectionOrder(j, delta);
      });
      controls.append(button);
    }
    row.append(title, controls); list.append(row);
    if (i === focusIndex) {
      const preferred = controls.children[direction < 0 ? 0 : 1];
      (preferred.disabled ? controls.children[direction < 0 ? 1 : 0] : preferred).focus();
    }
  });
  $('section-order-apply').disabled = sameOrder(sectionOrderDraft, sectionOrderOriginal);
}
// Preserve non-section siblings (including the footer) and move original nodes.
function reorderSlots(original, ordered) {
  const slots = original.map(node => {
    const slot = node.ownerDocument.createComment('temporary-order-slot');
    node.replaceWith(slot); return slot;
  });
  slots.forEach((slot, i) => slot.replaceWith(ordered[i]));
}
function reorderNavigation(sections) {
  const rank = new Map(sections.map((section, i) => ['#' + section.id, i]));
  const nav = doc.querySelector('.site-header nav');
  const links = [...(nav?.children || [])].filter(a => a.matches('a[href]') && rank.has(a.getAttribute('href')));
  const ordered = [...links].sort((a, b) => rank.get(a.getAttribute('href')) - rank.get(b.getAttribute('href')));
  if (!sameOrder(links, ordered)) reorderSlots(links, ordered);
  const back = doc.querySelector('footer a[href="#about"]');
  if (sections[0]?.id !== 'about' && back && /back to top/i.test(back.textContent)) back.setAttribute('href', '#main');
}
$('section-order-open').addEventListener('click', () => {
  if (!authenticated || !editing || busy() || !doc) return;
  sectionOrderOriginal = movableSections();
  if (sectionOrderOriginal.length < 2) return;
  sectionOrderDraft = [...sectionOrderOriginal];
  renderSectionOrder(); sectionOrderDialog.showModal();
});
function closeSectionOrder() {
  sectionOrderDialog.close(); sectionOrderDraft = []; sectionOrderOriginal = [];
}
$('section-order-cancel').addEventListener('click', closeSectionOrder);
sectionOrderDialog.addEventListener('cancel', e => { e.preventDefault(); closeSectionOrder(); });
$('section-order-apply').addEventListener('click', () => {
  if (!authenticated || !editing || busy() || !sameOrder(movableSections(), sectionOrderOriginal)) {
    closeSectionOrder(); status('섹션 목록이 변경되었습니다. 다시 열어 주세요.'); return;
  }
  if (sameOrder(sectionOrderDraft, sectionOrderOriginal)) { closeSectionOrder(); return; }
  select(null, null); savedRange = null;
  reorderSlots(sectionOrderOriginal, sectionOrderDraft);
  reorderNavigation(sectionOrderDraft);
  closeSectionOrder(); applyEdit(); mark();
  status('섹션 순서를 변경했습니다. 저장 및 공개를 누르면 공개 홈페이지에 반영됩니다.');
});
window.addEventListener('beforeunload', e => {
  if (sectionOrderDialog.open && !sameOrder(sectionOrderDraft, sectionOrderOriginal)) { e.preventDefault(); e.returnValue = ''; }
});

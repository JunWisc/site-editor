'use strict';
const $ = id => document.getElementById(id);
const frame = $('preview');
const OWNER = 'JunWisc', REPO = 'junwisc.github.io', BRANCH = 'main';
const SITE = 'https://junwisc.github.io/';
const API = 'https://api.github.com';
const FILE = `/repos/${OWNER}/${REPO}/contents/index.html`;
let token = '', sha = '', authenticated = false, loading = false;
async function github(path, method = 'GET', body) {
  const res = await fetch(API + path, {method, cache:'no-store', redirect:'error', credentials:'omit', headers:{'Accept':'application/vnd.github+json','Authorization':'Bearer '+token,'X-GitHub-Api-Version':'2022-11-28', ...(body?{'Content-Type':'application/json'}:{})}, ...(body?{body:JSON.stringify(body)}:{})});
  const data = await res.json();
  if(!res.ok) throw new Error(res.status === 409 ? '409: 다른 변경이 먼저 저장되었습니다. 다시 불러온 뒤 수정하세요.' : `GitHub ${res.status}: ${data.message || '요청 실패'}`);
  return data;
}
function decode64(s){return new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g,'')), c=>c.charCodeAt(0)));}
function encode64(s){const bytes=new TextEncoder().encode(s);let bin='';for(let i=0;i<bytes.length;i+=8192)bin+=String.fromCharCode(...bytes.subarray(i,i+8192));return btoa(bin);}
async function loadSite(){
  const file = await github(FILE+'?ref='+encodeURIComponent(BRANCH));
  if(file.encoding!=='base64'||!file.sha)throw Error('index.html 형식을 확인하세요.');
  const html = new DOMParser().parseFromString(decode64(file.content),'text/html');
  // The editor supports the supplied static HTML only; never execute site scripts in preview.
  if(html.querySelector('script,iframe,object,embed,base,form,meta[http-equiv]'))throw Error('지원하지 않는 실행 요소가 공개 HTML에 있습니다.');
  for(const el of html.querySelectorAll('*')) for(const a of [...el.attributes]) if(/^on/i.test(a.name)||(/^(href|src)$/i.test(a.name)&&/^\s*javascript:/i.test(a.value)))throw Error('지원하지 않는 실행 속성이 있습니다.');
  const base=html.createElement('base');base.id='editor-preview-base';base.href=SITE;html.head.prepend(base);
  sha=file.sha; dirty=false; editing=false; doc=null; selected=null; selectedLink=null; savedRange=null;
  frame.srcdoc='<!DOCTYPE html>\n'+html.documentElement.outerHTML;
  buttons();
}
function lock(){
  token='';sha='';authenticated=false;editing=false;dirty=false;doc=null;selected=null;selectedLink=null;savedRange=null;
  frame.srcdoc='';$('workspace').hidden=true;$('login').hidden=false;$('pat').value='';buttons();
}
$('login-form').addEventListener('submit', async e=>{
  e.preventDefault();if(loading)return;loading=true;$('login-button').disabled=true;
  token=$('pat').value.trim();$('pat').value='';$('login-status').textContent='GitHub 계정과 저장소 확인 중…';
  try{
    if(!token.startsWith('github_pat_'))throw Error('Fine-grained personal access token을 입력하세요.');
    const user=await github('/user');if(user.login.toLowerCase()!==OWNER.toLowerCase())throw Error('지정된 관리자 계정이 아닙니다.');
    await loadSite();authenticated=true;$('login').hidden=true;$('workspace').hidden=false;
    status('로그인 완료. 오른쪽 아래 연필을 눌러 수정하세요.');buttons();
  }catch(err){lock();$('login-status').textContent=err.message;}finally{loading=false;$('login-button').disabled=false;buttons();}
});
$('logout').onclick=()=>{if(saving)return;if(dirty&&!confirm('저장하지 않은 변경을 버리고 로그아웃할까요?'))return;lock();$('login-status').textContent='로그아웃했습니다.';};
let editing = false, dirty = false, selected = null, selectedLink = null, doc = null, savedRange = null, saving = false, revision = 0;
const fields = 'h1, h2, h3, p, time, .pub-year, .research-num, footer span';
const items = '.publication, .timeline-item, .research-grid article, .intro p:not(.eyebrow):not(.lead)';
function status(msg){ $('status').textContent = msg; }
function buttons(){
  $('toggle').setAttribute('aria-pressed',String(editing)); $('toggle').title = editing ? '수정 종료' : '수정 시작'; $('toggle-label').textContent = editing ? '수정 종료' : '수정'; $('tools').hidden=!editing;
  $('toggle').classList.toggle('active',editing);
  $('toggle').disabled=!authenticated||!doc||saving; $('logout').disabled=saving||loading; $('reload').disabled=saving||loading; $('save').disabled = !authenticated || !dirty || saving || loading; $('add').disabled = !editing;
  $('remove').disabled = !editing || !selected; $('link').disabled = !editing || !selectedLink;
  $('bold').disabled = !editing || !savedRange;
}
function mark(){ revision++; dirty=true; status('변경 사항이 있습니다. 저장을 누르세요.'); buttons(); }
function applyEdit(){
  doc.querySelectorAll(fields).forEach(el=>{
    if(editing){ el.setAttribute('contenteditable','true'); el.setAttribute('data-editor-field',''); }
    else { el.removeAttribute('contenteditable'); el.removeAttribute('data-editor-field'); }
  });
  doc.querySelectorAll('a').forEach(el=>editing?el.setAttribute('data-editor-link',''):el.removeAttribute('data-editor-link'));
  if(!editing){select(null,null); savedRange=null;}
  buttons();
}
function select(item,link){
  if(selected) selected.removeAttribute('data-editor-selected');
  selected=item; selectedLink=link;
  if(selected && editing) selected.setAttribute('data-editor-selected','');
  buttons();
}
frame.addEventListener('load',()=>{
  if(!authenticated && !loading)return; const loaded=frame.contentDocument; if(!loaded?.querySelector('#about'))return; doc=loaded; selected=null; selectedLink=null; savedRange=null;
  const style=doc.createElement('style'); style.id='editor-preview-style';
  style.textContent='[data-editor-field]{outline:1px dashed #8ab3d9;outline-offset:2px;min-height:1em;cursor:text}[data-editor-field]:focus{outline:2px solid #2563a6}[data-editor-selected]{box-shadow:0 0 0 2px #e6a342;border-radius:3px}[data-editor-link]{cursor:crosshair;outline:1px dotted #8ab3d9}'; doc.head.append(style);
  doc.addEventListener('click',e=>{
    const a=e.target.closest('a'); if(a)e.preventDefault();
    if(!editing)return;
    select(e.target.closest(items),a);
    if(a)status('링크가 선택되었습니다. 선택 링크 수정 버튼을 사용하세요.');
  });
  doc.addEventListener('input',e=>{if(editing && e.target.closest('[data-editor-field]')) mark();});
  doc.addEventListener('selectionchange',()=>{
    const s=doc.getSelection(); const n=s?.anchorNode; const el=n?.nodeType===1?n:n?.parentElement;
    if(editing && s.rangeCount && el?.closest('[data-editor-field]')){savedRange=s.getRangeAt(0).cloneRange(); buttons();}
  });
  doc.addEventListener('paste',e=>{
    if(!editing || !e.target.closest('[data-editor-field]'))return;
    e.preventDefault(); doc.execCommand('insertText',false,e.clipboardData.getData('text/plain')); mark();
  });
  doc.addEventListener('drop',e=>{if(editing)e.preventDefault();});
  doc.addEventListener('keydown',e=>{
    if(editing && e.key==='Enter' && e.target.closest('[data-editor-field]')){e.preventDefault(); doc.execCommand('insertLineBreak'); mark();}
  });
  applyEdit();
});
$('toggle').onclick=()=>{if(!doc||!authenticated||saving)return; editing=!editing; applyEdit(); status(editing?'텍스트를 직접 수정하거나 항목을 추가할 수 있습니다.':'미리보기 모드입니다. 저장하지 않은 변경도 표시됩니다.');};
$('reload').onclick=async()=>{if(!authenticated||saving||loading)return;if(dirty&&!confirm('저장하지 않은 변경을 버릴까요?'))return;loading=true;buttons();try{await loadSite();status('GitHub 최신 버전을 불러왔습니다.');}catch(e){status(e.message);}finally{loading=false;buttons();}};
$('link').onclick=()=>{
  if(!selectedLink)return;
  const url=prompt('링크 주소 (https://, mailto:, # 또는 assets/...)',selectedLink.getAttribute('href')||''); if(url===null)return;
  if(!/^(https?:\/\/|mailto:|#|assets\/)/i.test(url)||/[\x00-\x20]/.test(url)){alert('지원되는 링크 주소를 입력하세요.');return;}
  selectedLink.setAttribute('href',url); mark();
};
$('bold').onmousedown=e=>e.preventDefault();
$('bold').onclick=()=>{if(!savedRange)return; const s=doc.getSelection();s.removeAllRanges();s.addRange(savedRange);doc.execCommand('bold');mark();};
$('add').onclick=()=>{
  const kind=$('kind').value; let node=doc.createElement('article');
  if(kind==='published'||kind==='review'){
    node.className='publication';
    node.innerHTML='<div class="pub-year">2026</div><div><h3>Paper title</h3><p class="authors">Junhae Lee, Co-authors</p><p class="venue">Journal or conference</p><p class="pub-detail">'+(kind==='review'?'Under review':'Publication details')+'</p><a class="text-link" href="https://doi.org/">DOI ↗</a></div>';
    const section=doc.querySelector('#publications'); const groups=section.querySelectorAll('.group-label');
    if(kind==='review')groups[1].before(node); else section.append(node);
  } else if(kind==='research'){
    const grid=doc.querySelector('.research-grid'); node.innerHTML='<span class="research-num">'+String(grid.children.length+1).padStart(2,'0')+'</span><h3>Research area</h3><p>Description</p>';grid.append(node);
  } else if(kind==='bio'){
    node=doc.createElement('p');node.textContent='New biography paragraph.';doc.querySelector('.intro').append(node);
  } else {
    node.className='timeline-item';node.innerHTML='<div><h3>Title</h3><p>Institution / role</p><p class="detail">Description</p></div><time>Start – End</time>';doc.querySelector('#'+kind).append(node);
  }
  applyEdit();select(node,null);node.scrollIntoView({block:'center'});(node.matches(fields)?node:node.querySelector('h3'))?.focus();mark();
};
$('remove').onclick=()=>{if(!selected || !confirm('선택한 항목을 삭제할까요?'))return; const parent=selected.parentElement;selected.remove();select(null,null);savedRange=null; if(parent.matches('.research-grid'))parent.querySelectorAll('.research-num').forEach((e,i)=>e.textContent=String(i+1).padStart(2,'0'));mark();};
$('save').onclick=async()=>{
  if(!doc||!authenticated||!dirty||saving||loading)return; if(!confirm('변경 내용을 GitHub에 커밋하고 공개 홈페이지에 배포할까요?'))return; saving=true;const saveRevision=revision;buttons();
  try{
    const root=doc.documentElement.cloneNode(true);root.querySelector('#editor-preview-style')?.remove();root.querySelector('#editor-preview-base')?.remove();
    root.querySelectorAll('*').forEach(el=>{for(const a of Array.from(el.attributes)){if(a.name==='contenteditable'||a.name.startsWith('data-editor-'))el.removeAttribute(a.name);}});
    const result=await github(FILE,'PUT',{message:'Update academic homepage via site editor',content:encode64('<!DOCTYPE html>\n'+root.outerHTML+'\n'),sha,branch:BRANCH});
    sha=result.content.sha;dirty=revision!==saveRevision;status(dirty?'커밋 완료. 추가 변경은 다시 저장하세요.':'GitHub 커밋 완료! Pages 배포가 끝나면 공개 사이트에 반영됩니다.');

  }catch(e){status('저장 실패: '+e.message);}finally{saving=false;buttons();}
};
window.addEventListener('beforeunload',e=>{if(dirty){e.preventDefault();e.returnValue='';}});
buttons();

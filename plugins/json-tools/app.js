const $ = id => document.getElementById(id);
let worker, sequence = 0, timer, rows = [], page = 0;
const buffers = {left: new JSONToolsInput.InputBuffer(), right: new JSONToolsInput.InputBuffer()};
let dirty = true;
const PAGE = 50;
const labels = {'left-only':'仅左侧存在','right-only':'仅右侧存在',type:'类型不同',value:'内容不同'};
function node(tag, text) { const el = document.createElement(tag); el.textContent = text; return el; }
function cancel() { sequence++; clearTimeout(timer); worker?.terminate(); worker = undefined; $('compare').disabled = false; }
function invalidate() {
  $('error').hidden = true;
  if (dirty && !worker) return;
  dirty = true; cancel(); rows = []; page = 0; $('status').className = ''; $('status').textContent = '等待对比'; $('summary').textContent = '';
  $('error').hidden = true; $('result').replaceChildren(node('p','内容已更改，请重新对比')); $('pagination').hidden = true;
}
function updateSide(side, render = true) {
  const buffer = buffers[side], editor = $(side);
  if (render) editor.value = buffer.preview;
  editor.readOnly = buffer.large;
  $(side+'-size').textContent = buffer.value.length.toLocaleString() + ' 字符';
  $(side+'-hint').hidden = !buffer.large;
}
function insert(side, text) {
  try {
    const editor = $(side), start = editor.selectionStart;
    buffers[side].insert(text, start, editor.selectionEnd);
    invalidate(); updateSide(side); $('error').hidden = true;
    if (!buffers[side].large) editor.setSelectionRange(start + text.length, start + text.length);
  } catch (error) { $('error').textContent = error.message; $('error').hidden = false; }
}
function render() {
  const table = document.createElement('table'), head = document.createElement('thead'), title = document.createElement('tr');
  for (const label of ['路径','差异','左侧','右侧']) title.append(node('th',label));
  head.append(title); table.append(head); const body = document.createElement('tbody');
  for (const item of rows.slice(page * PAGE, (page + 1) * PAGE)) {
    const tr = document.createElement('tr');
    for (const value of [item.path,labels[item.kind],item.left,item.right]) { const td = document.createElement('td'); td.append(node('code',value)); tr.append(td); }
    body.append(tr);
  }
  table.append(body); $('result').replaceChildren(table); $('pagination').hidden = rows.length <= PAGE;
  $('page').textContent = (page + 1) + ' / ' + Math.ceil(rows.length / PAGE); $('prev').disabled = page === 0; $('next').disabled = (page + 1) * PAGE >= rows.length;
}
function fail(message) { cancel(); $('status').textContent = '无法对比'; $('error').textContent = message; $('error').hidden = false; $('result').replaceChildren(); }
$('compare').onclick = () => {
  dirty = false;
  cancel(); const id = sequence; rows = []; page = 0; $('summary').textContent = ''; $('pagination').hidden = true; $('error').hidden = true;
  $('status').className = ''; $('status').textContent = '正在对比…'; $('result').replaceChildren(); $('compare').disabled = true;
  try {
    worker = new Worker('worker.js');
    worker.onmessage = event => {
      if (event.data.id !== sequence) return;
      const {result,error} = event.data;
      if (error) { fail(error); return; }
      cancel(); rows = result.differences; $('status').textContent = result.equal ? '内容一致' : '存在差异'; $('status').className = result.equal ? 'success' : 'different';
      $('summary').textContent = result.equal ? '字段和值均一致' : result.total + ' 处差异' + (result.total > 1000 ? '，仅展示前 1000 处' : '');
      if (result.equal) $('result').append(node('p','两侧 JSON 一致')); else render();
    };
    worker.onerror = () => fail('对比进程出错，请缩小内容后重试');
    timer = setTimeout(() => fail('对比超时，请缩小内容后重试'), 15000);
    worker.postMessage({id,left:buffers.left.value,right:buffers.right.value});
  } catch { fail('无法启动对比进程，请重新打开插件'); }
};
for (const side of ['left','right']) {
  $(side).oninput = () => { buffers[side].set($(side).value); invalidate(); updateSide(side, buffers[side].large); };
  $(side).onpaste = event => {
    const text = event.clipboardData.getData('text/plain'), editor = $(side);
    if (!buffers[side].large && buffers[side].value.length - (editor.selectionEnd - editor.selectionStart) + text.length <= JSONToolsInput.INLINE_LIMIT) return;
    event.preventDefault(); insert(side, text);
  };
  $(side).ondragover = event => event.preventDefault();
  $(side).ondrop = event => { event.preventDefault(); insert(side, event.dataTransfer.getData('text/plain')); };
  $(side+'-clear').onclick = () => { buffers[side].set(''); invalidate(); updateSide(side); $(side).focus(); };
}
$('swap').onclick = () => { const left = buffers.left.value; buffers.left.set(buffers.right.value); buffers.right.set(left); invalidate(); updateSide('left'); updateSide('right'); };
$('prev').onclick = () => { page--; render(); }; $('next').onclick = () => { page++; render(); };
document.addEventListener('keydown', event => { if (event.ctrlKey && event.key === 'Enter') { event.preventDefault(); $('compare').click(); } });
window.addEventListener('pagehide', cancel);
window.workbench?.onTheme(theme => document.documentElement.dataset.theme = theme);
window.workbench?.initial().then(data => document.documentElement.dataset.theme = data.theme).catch(() => {});

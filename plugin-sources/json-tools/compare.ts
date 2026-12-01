import { MAX_INPUT } from './input';
type Node = { type: 'object'; value: Map<string, Node> } | { type: 'array'; value: Node[] } | { type: 'number'; value: string; canonical: string } | { type: 'string'; value: string } | { type: 'boolean'; value: boolean } | { type: 'null' };
export type Difference = { path: string; kind: 'left-only' | 'right-only' | 'type' | 'value'; left: string; right: string };
const LIMIT = MAX_INPUT;
function canonicalNumber(raw: string): string {
  const [coefficient, exponent = '0'] = raw.toLowerCase().split('e');
  const negative = coefficient.startsWith('-');
  const unsigned = negative ? coefficient.slice(1) : coefficient;
  const [integer, fraction = ''] = unsigned.split('.');
  let digits = (integer + fraction).replace(/^0+/, '');
  if (!digits) return '0';
  let power = BigInt(exponent) - BigInt(fraction.length);
  while (digits.endsWith('0')) { digits = digits.slice(0, -1); power++; }
  return (negative ? '-' : '') + digits + 'e' + power;
}
function parse(source: string): Node {
  if (typeof source !== 'string' || source.length > LIMIT) throw Error('每侧最多输入 20 Mi 个字符');
  if (!source.trim()) throw Error('请输入 JSON');
  try { JSON.parse(source); } catch { throw Error('JSON 格式无效，请检查引号、逗号和括号'); }
  let index = 0, count = 0;
  const whitespace = () => { while (/\s/.test(source[index] || '') && index < source.length) index++; };
  function string(): string {
    const start = index++;
    while (index < source.length) {
      const ch = source[index++];
      if (ch === '\\') index++;
      else if (ch === '"') return JSON.parse(source.slice(start, index)) as string;
    }
    throw Error('字符串未结束');
  }
  function value(depth: number): Node {
    if (depth > 64 || ++count > 50000) throw Error('JSON 超过 64 层或 50000 个值，请缩小内容');
    whitespace(); const ch = source[index];
    if (ch === '{') {
      index++; whitespace(); const fields = new Map<string, Node>();
      if (source[index] !== '}') for (;;) {
        whitespace(); const key = string(); whitespace(); index++;
        if (fields.has(key)) throw Error('对象包含重复字段，无法可靠对比');
        fields.set(key, value(depth + 1)); whitespace();
        if (source[index] !== ',') break;
        index++;
      }
      index++; return { type: 'object', value: fields };
    }
    if (ch === '[') {
      index++; whitespace(); const items: Node[] = [];
      if (source[index] !== ']') for (;;) { items.push(value(depth + 1)); whitespace(); if (source[index] !== ',') break; index++; }
      index++; return { type: 'array', value: items };
    }
    if (ch === '"') return { type: 'string', value: string() };
    if (ch === 'n') { index += 4; return { type: 'null' }; }
    if (ch === 't' || ch === 'f') { index += ch === 't' ? 4 : 5; return { type: 'boolean', value: ch === 't' }; }
    const raw = source.slice(index).match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/)?.[0];
    if (!raw) throw Error('JSON 格式无效');
    index += raw.length;
    return { type: 'number', value: raw, canonical: canonicalNumber(raw) };
  }
  return value(0);
}
function preview(node?: Node, budget = 240): string {
  if (!node) return '—';
  let output = '';
  function append(n: Node): void {
    if (output.length > budget) return;
    switch (n.type) {
      case 'null': output += 'null'; break;
      case 'number': output += n.value; break;
      case 'string': output += JSON.stringify(n.value); break;
      case 'boolean': output += String(n.value); break;
      case 'array': output += '['; for (let i = 0; i < n.value.length && output.length <= budget; i++) { if (i) output += ','; append(n.value[i]); } output += ']'; break;
      case 'object': { output += '{'; let i = 0; for (const [key, v] of n.value) { if (output.length > budget) break; if (i++) output += ','; output += JSON.stringify(key) + ':'; append(v); } output += '}'; break; }
    }
  }
  append(node); return output.length > budget ? output.slice(0, budget) + '…' : output;
}
export function compareJSON(left: string, right: string): { equal: boolean; total: number; differences: Difference[] } {
  let a: Node, b: Node;
  try { a = parse(left); } catch (e) { throw Error('左侧：' + (e instanceof Error ? e.message : '解析失败')); }
  try { b = parse(right); } catch (e) { throw Error('右侧：' + (e instanceof Error ? e.message : '解析失败')); }
  const differences: Difference[] = []; let total = 0;
  function add(path: string, kind: Difference['kind'], x?: Node, y?: Node): void { total++; if (differences.length < 1000) differences.push({ path, kind, left: preview(x), right: preview(y) }); }
  function visit(x: Node, y: Node, path: string): void {
    if (x.type !== y.type) { add(path, 'type', x, y); return; }
    if (x.type === 'object' && y.type === 'object') {
      for (const [key, v] of x.value) { const p = path + '[' + JSON.stringify(key) + ']'; const other = y.value.get(key); if (!other) add(p, 'left-only', v); else visit(v, other, p); }
      for (const [key, v] of y.value) if (!x.value.has(key)) add(path + '[' + JSON.stringify(key) + ']', 'right-only', undefined, v);
    } else if (x.type === 'array' && y.type === 'array') {
      for (let i = 0; i < Math.max(x.value.length, y.value.length); i++) { const p = path + '[' + i + ']'; if (!x.value[i]) add(p, 'right-only', undefined, y.value[i]); else if (!y.value[i]) add(p, 'left-only', x.value[i]); else visit(x.value[i], y.value[i], p); }
    } else if (x.type === 'number' && y.type === 'number') { if (x.canonical !== y.canonical) add(path, 'value', x, y); }
    else if (x.type !== 'null' && y.type !== 'null' && 'value' in x && 'value' in y && x.value !== y.value) add(path, 'value', x, y);
  }
  visit(a, b, '$'); return { equal: total === 0, total, differences };
}

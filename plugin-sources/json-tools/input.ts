export const MAX_INPUT = 20 * 1024 * 1024;
export const INLINE_LIMIT = 64 * 1024;
const PREVIEW_LIMIT = 8000;
export class InputBuffer {
  private text = '';
  get value(): string { return this.text; }
  get large(): boolean { return this.text.length > INLINE_LIMIT; }
  get preview(): string { return this.large ? this.text.slice(0, PREVIEW_LIMIT) : this.text; }
  set(value: string): void {
    if (value.length > MAX_INPUT) throw Error('每侧最多输入 20 Mi 个字符，原内容已保留');
    this.text = value;
  }
  insert(value: string, start: number, end: number): void {
    if (this.large) { this.set(value); return; }
    if (this.text.length - (end - start) + value.length > MAX_INPUT) throw Error('每侧最多输入 20 Mi 个字符，原内容已保留');
    this.set(this.text.slice(0, start) + value + this.text.slice(end));
  }
}

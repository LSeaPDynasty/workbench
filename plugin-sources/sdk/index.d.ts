/** API 1/2 的公开后台契约；业务方法和数据类型由插件自行定义。 */
export interface Requirements {
  minHost: string;
  capabilities: string[];
  capabilityVersions?: Record<string, number>;
}
export interface BackendContext {
  id: string;
  dataDir: string;
  host(method: string, ...args: unknown[]): Promise<unknown>;
}
export interface RequestContext { signal: AbortSignal }
export interface BackendService {
  request(method: string, args: unknown[], context?: RequestContext): Promise<unknown>;
  dispose?(): void | Promise<void>;
}
export interface BackendBridge {
  request<T = unknown>(method: string, args?: unknown[], options?: { requestKey?: string }): Promise<T>;
  /** true 仅代表已发出协作取消；最终结果可能仍成功。 */
  cancel(requestKey: string): Promise<boolean>;
}
export interface WorkbenchError extends Error { code?: string; requestId?: string }
export interface InitialState {
  theme: 'light' | 'dark';
  file: unknown | null;
  capabilities?: string[];
  capabilityVersions?: Record<string, number>;
}

import type {BackendBridge, InitialState} from './index';

interface Bridge { initial(): Promise<InitialState>; backend?: BackendBridge }
const messages: Record<string, string> = {
  BUSY: '操作较多，请稍后再试',
  BACKOFF: '后台连续停止，请稍后再试',
  TIMEOUT: '操作超时，请核对执行结果后再操作',
  RESULT_TOO_LARGE: '返回数据过大，请缩小范围后重试',
  CANCELLED: '操作已取消',
  PLUGIN_DISABLED: '插件已停用，请重新打开',
  PACKAGE_CORRUPT: '插件文件损坏，请重新安装',
};

export function createClient(bridge: Bridge | undefined) {
  let initialization: Promise<InitialState> | undefined;
  function ready(): Promise<InitialState> {
    return initialization ??= Promise.resolve().then(async () => {
      if (!bridge?.backend || typeof bridge.initial !== 'function') throw new Error('请先升级主体到 0.6.0');
      const initial = await bridge.initial();
      const version = initial?.capabilityVersions?.['backend.governance'];
      if (!initial || !Array.isArray(initial.capabilities) || !initial.capabilities.includes('backend.request') || !initial.capabilities.includes('backend.governance') || typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) throw new Error('请先升级主体到支持当前插件的版本（至少 0.6.0）');
      return initial;
    });
  }
  async function request<T = unknown>(method: string, args: unknown[] = []): Promise<T> {
    await ready();
    try { return await bridge!.backend!.request<T>(method, args); }
    catch (error: unknown) {
      const info: Record<string, unknown> = error && typeof error === 'object' ? error as Record<string, unknown> : {};
      const code = typeof info.code === 'string' ? info.code : undefined;
      const message = typeof info.message === 'string' ? info.message : '操作失败';
      throw Object.assign(new Error(code && messages[code] || message), {code, requestId: typeof info.requestId === 'string' ? info.requestId : undefined});
    }
  }
  return {ready, request};
}

export const CAPABILITIES = ['backend.request', 'view.open', 'view.bounds', 'view.close', 'view.command', 'embed.state', 'embed.park', 'backend.governance', 'backend.cancel'];
export const CAPABILITY_VERSIONS: Record<string, number> = Object.fromEntries(CAPABILITIES.map(name => [name, 1]));

export function newer(a: string, b: string): boolean {
  const valid = (value: unknown): value is string => typeof value === 'string' && /^\d+\.\d+\.\d+$/.test(value);
  if (!valid(a) || !valid(b)) throw new Error('版本无效');
  const x = a.split('.').map(BigInt), y = b.split('.').map(BigInt);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

export function compatible(value: unknown, hostVersion: string): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('插件兼容信息无效');
  const manifest = value as Record<string, unknown>;
  if (manifest.apiVersion !== 1 && manifest.apiVersion !== 2) return false;
  if (manifest.requirements === undefined) return true;
  const input = manifest.requirements;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('兼容要求无效');
  const requirements = input as Record<string, unknown>;
  if (typeof requirements.minHost !== 'string' || !/^\d+\.\d+\.\d+$/.test(requirements.minHost) || !Array.isArray(requirements.capabilities) || requirements.capabilities.some((item: unknown) => typeof item !== 'string')) throw new Error('兼容要求无效');
  const versions = requirements.capabilityVersions;
  if (versions !== undefined && (!versions || typeof versions !== 'object' || Array.isArray(versions) || Object.values(versions).some(item => typeof item !== 'number' || !Number.isSafeInteger(item) || item < 1))) throw new Error('能力版本要求无效');
  const versionMatch = versions === undefined || Object.entries(versions).every(([name, version]) => Object.hasOwn(CAPABILITY_VERSIONS, name) && CAPABILITY_VERSIONS[name] >= (version as number));
  return !newer(requirements.minHost, hostVersion) && requirements.capabilities.every((item: string) => CAPABILITIES.includes(item)) && versionMatch;
}

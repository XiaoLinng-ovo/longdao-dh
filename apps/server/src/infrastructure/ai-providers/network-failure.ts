const reasons = new Map<string, string>([
  ['UND_ERR_CONNECT_TIMEOUT', '建立连接超时'],
  ['ETIMEDOUT', '网络连接超时'],
  ['ECONNREFUSED', '连接被拒绝'],
  ['ECONNRESET', '连接被重置'],
  ['UND_ERR_SOCKET', '连接意外断开'],
  ['UND_ERR_HEADERS_TIMEOUT', '等待响应头超时'],
  ['UND_ERR_BODY_TIMEOUT', '读取响应超时'],
  ['ENOTFOUND', '域名解析失败'],
  ['EAI_AGAIN', '域名解析暂时失败'],
  ['CERT_HAS_EXPIRED', 'HTTPS 证书已过期'],
  ['ERR_TLS_CERT_ALTNAME_INVALID', 'HTTPS 证书与域名不匹配'],
  ['DEPTH_ZERO_SELF_SIGNED_CERT', 'HTTPS 证书不受信任'],
  ['SELF_SIGNED_CERT_IN_CHAIN', 'HTTPS 证书链不受信任'],
  ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', '无法验证 HTTPS 证书链'],
  ['UNABLE_TO_GET_ISSUER_CERT_LOCALLY', '无法验证 HTTPS 证书链'],
]);

const nonRetryable = new Set([
  'ENOTFOUND', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
]);

export function describeAiNetworkFailure(
  error: unknown,
  url: string,
  options: { timedOut: boolean; timeoutMs: number; phase: 'request' | 'response' },
) {
  let gateway: string | undefined;
  try {
    gateway = new URL(url).host || undefined;
  } catch {
    // Never echo an unparseable URL, which may contain credentials.
  }

  const codes = new Set<string>();
  const visited = new Set<Error>();
  function collect(value: unknown, depth: number) {
    if (!(value instanceof Error) || depth > 4 || visited.has(value)) return;
    visited.add(value);
    const code = (value as NodeJS.ErrnoException).code;
    if (typeof code === 'string' && reasons.has(code)) codes.add(code);
    collect(value.cause, depth + 1);
    if (value instanceof AggregateError) for (const item of value.errors.slice(0, 8)) collect(item, depth + 1);
  }
  if (!options.timedOut) collect(error, 0);

  const networkCode = codes.values().next().value;
  const reason = options.timedOut
    ? `请求超时（${options.timeoutMs / 1_000} 秒）`
    : networkCode ? reasons.get(networkCode) : options.phase === 'response' ? '读取响应时连接中断' : '无法连接';
  const label = gateway ? `AI 模型网关 ${gateway}` : 'AI 模型网关';
  const advice = networkCode === 'UND_ERR_HEADERS_TIMEOUT'
    ? '请求等待模型响应头超时，上游执行结果未知；连接测试通过不代表完整脚本能在等待时限内返回，不能据此认定连接配置错误。'
    : '请联系管理员检查模型网关及服务器网络。';
  const message = `${label}：${reason}${networkCode ? `（${networkCode}）` : ''}。${advice}`;
  return { gateway, networkCode, phase: options.phase, message, retryable: !networkCode || [...codes].some(code => !nonRetryable.has(code)) };
}

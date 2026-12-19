export function pluginBrowserEndpoint(environment: NodeJS.ProcessEnv = process.env) {
  let url: URL;
  try { url = new URL(environment.BUYIN_COLLECTOR_CDP_URL?.trim() ?? ''); }
  catch { throw new Error('请配置 BUYIN_COLLECTOR_CDP_URL，连接已安装店透视的本机专用 Chrome'); }
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('插件浏览器调试地址必须是本机 HTTP 地址，不能包含账号、路径或查询参数');
  }
  if (environment.BUYIN_COLLECTOR_HEADLESS?.trim().toLowerCase() === 'true') throw new Error('插件下载不能启用 BUYIN_COLLECTOR_HEADLESS');
  return url.origin;
}

export function buyinPluginDownloadsEnabled() {
  return process.env.BUYIN_COLLECTOR_PLUGIN_DOWNLOADS?.trim().toLowerCase() === 'true';
}

export function readPluginExtensionId(environment: NodeJS.ProcessEnv = process.env) {
  const id = environment.BUYIN_COLLECTOR_PLUGIN_EXTENSION_ID?.trim() ?? '';
  if (id && !/^[a-p]{32}$/.test(id)) throw new Error('BUYIN_COLLECTOR_PLUGIN_EXTENSION_ID_INVALID');
  return id || undefined;
}

type BrowserOwner = 'collector' | 'desktop';
let browserOwner: BrowserOwner | undefined;

export function dedicatedBrowserBusy(owner: BrowserOwner) {
  return browserOwner === owner;
}

export function acquireDedicatedBrowser(owner: BrowserOwner) {
  if (browserOwner) return undefined;
  browserOwner = owner;
  let released = false;
  return () => {
    if (!released) { released = true; browserOwner = undefined; }
  };
}

import type { ArchiveIngestStage } from './video-download-service.js';
import { RequestTimeoutError } from '../infrastructure/request-deadline.js';
import { storageOperationError } from '../infrastructure/storage-errors.js';

const card = '卡片定位', preview = '点击前预览', click = '下载按钮', download = '浏览器下载';
const file = '文件落盘', verify = '文件归属核对', unknown = '阶段未确认';
type Guidance = readonly [stage: string, conclusion: string, check: string];
const sharedPath = '在 API 和浏览器容器中核对本任务的绝对下载路径、共享挂载、权限和磁盘空间。';
const collectorCodes: Record<string, Guidance> = {
  'product-identity-incomplete': [card, '商品或推广标识不完整，未点击。', '核对商品采集数据及推广 ID。'],
  'product-page-mismatch': [card, '商品详情页与采集记录不一致，未点击。', '核对详情页是否被重定向或切换。'],
  'card-identity-ambiguous': [card, '存在同名视频，无法确认唯一卡片，未点击。', '核对同名卡片的作者、发布时间和商品关联。'],
  'card-not-found-or-ambiguous': [card, '未定位到唯一且可见的目标卡片，未点击。', '核对视频是否还在该商品页，以及分页和卡片布局。'],
  'detail-pagination-unconfirmed': [card, '未能在原详情页完成目标视频定位。', '查看插件翻页日志，核对详情页切换、分页响应和卡片渲染。'],
  'detail-document-changed': [card, '定位视频期间原详情页被切换或刷新，未继续下载。', '检查详情页跳转、扩展弹窗和平台提示。'],
  'detail-pager-unavailable': [card, '没有找到可用的目标分页控件。', '在服务器浏览器核对分页位置和按钮是否禁用。'],
  'detail-page-response-missing': [card, '翻页后未取得匹配的分页响应。', '检查目标页的网络请求和响应状态。'],
  'detail-page-content-changed': [card, '翻页响应中的视频清单与已提交记录不一致。', '核对平台列表是否刷新、重排或过滤了视频。'],
  'detail-page-cards-not-visible': [card, '分页已响应，但目标视频卡片未显示。', '核对服务器浏览器的卡片渲染、遮挡和页面布局。'],
  'download-button-not-found': [click, '没有找到属于目标卡片的下载按钮。', '在服务器专用浏览器检查扩展启用、登录和按钮是否出现。'],
  'download-button-rebound': [click, '下载按钮发生替换或归属不唯一，已停止。', '核对悬浮层是否切换、卡片是否重新渲染。'],
  'download-button-not-actionable': [click, '按钮不可操作或无法保持焦点。', '检查遮挡层、窗口焦点和扩展登录提示。'],
  'preview-metadata-unavailable': [preview, '等待期间未取得媒体源或有效时长，未点击。', '在服务器专用浏览器预览同一视频，并查看播放器状态和媒体请求。'],
  'preview-player-not-ready': [preview, '未获得唯一且就绪的预览画面，未点击。', '检查悬浮预览是否显示、画面是否实际解码。'],
  'preview-media-load-error': [preview, '播放器报告媒体加载错误，未点击。', '结合 mediaCode 检查该媒体请求、格式或浏览器解码。'],
  'preview-player-replaced': [preview, '预览播放器或媒体源发生变化，未继续下载。', '核对同一张卡片是否触发重渲染或切到其他悬浮预览。'],
  'preview-unsupported-duration': [preview, '预览时长太短，无法按现有规则核对。', '核对平台预览是否完整；不要跳过归属检查。'],
  'preview-seek-timeout': [preview, '预览未能跳到取样时间点。', '检查服务器浏览器是否能拖动同一视频的进度条，以及媒体分段请求。'],
  'preview-frame-invalid': [preview, '未取得有效的预览画面样本。', '检查预览是否黑屏，并查看截帧及 media-tool 日志。'],
  'preview-frame-not-distinct': [preview, '预览样本过于相似，无法可靠识别该视频。', '检查预览是否卡在静帧，或视频本身画面几乎不变。'],
  'download-page-changed': [download, '下载等待期间页面发生跳转。', '检查扩展弹窗、验证提示或其他操作是否切换了页面。'],
  'download-event-missing': [download, '点击后未找到本次点击对应的下载记录或落盘文件。', '检查专用浏览器的店透视下载记录，以及采集器和浏览器是否共用任务下载目录。'],
  'download-incomplete': [download, '候选下载在无字节进展等待期及完成确认宽限后仍未确认完成。', '检查服务器网络、浏览器下载状态和资源占用。'],
  'download-total-timeout': [download, '单条下载达到总时限，尚未完成归档。', '检查该视频的接收字节数、网络速度和浏览器下载状态，处理后手动恢复任务。'],
  'download-session-blocked': [download, '此前一次下载未能确认，本次任务已停止后续视频点击，以免迟到文件错挂。', '检查前一条失败及浏览器下载状态；确认没有待处理下载后再重试。'],
  'download-plugin-extension-id-missing': [verify, '文件已落盘，但无法从浏览器事件或文件名确认素材归属，且未配置可信的店透视扩展。', '在 PostgreSQL 运行时配置中填写专用浏览器实际加载的 BUYIN_COLLECTOR_PLUGIN_EXTENSION_ID。'],
  'download-plugin-worker-unavailable': [verify, '发现候选文件，但没有找到所配置扩展的后台进程，也未收到可匹配的浏览器下载事件。', '对照专用浏览器实际加载的店透视 ID 与 BUYIN_COLLECTOR_PLUGIN_EXTENSION_ID，并确认扩展已启用。'],
  'download-plugin-history-unavailable': [verify, '发现候选文件，但未能读取所配置扩展的下载历史，也未收到可匹配的浏览器下载事件。', '检查店透视后台是否可用及其下载权限；不要手动改名后入库。'],
  'download-canceled': [download, '浏览器报告下载已取消。', '在服务器浏览器查看取消原因，并排查扩展、网络和磁盘。'],
  'download-unattributed': [verify, '发现候选文件，但无法用视频 ID 或已完成的下载记录确认归属。', '核对本次单条下载目录和店透视下载记录；不要手动改名后入库。'],
  'download-multiple-candidates': [download, '一次点击出现多个下载候选，未绑定到素材。', '检查按钮是否重复触发，采集期间不要在专用浏览器手动下载。'],
  'download-file-id-mismatch': [verify, '候选文件名中的视频 ID 与目标不符。', '核对扩展实际下载的卡片，不要手动改名后入库。'],
  'download-file-not-ready': [file, '浏览器报告已完成，但采集器没有拿到对应的文件。', sharedPath],
  'download-file-io-error': [file, '采集器访问或归档文件时发生 I/O 错误。', sharedPath],
  'download-file-not-regular': [file, '候选路径不是普通文件。', '核对下载目录的文件类型和挂载。'],
  'download-file-size-invalid': [file, '候选文件为空或超过大小限制。', '核对候选文件的实际字节数和浏览器下载记录。'],
  'download-file-size-mismatch': [file, '文件大小与浏览器报告的接收字节数不一致。', '核对文件是否完整、是否仍被写入或被其他程序替换。'],
  'download-evidence-changed': [verify, '核对期间文件或下载证据发生变化。', '检查同一目录是否被其他任务或进程修改。'],
  'download-preview-evidence-invalid': [verify, '缺少可用于当前视频的预览证据。', '核对采集器版本和该视频的点击前取样日志。'],
  'verify-file-probe-failed': [verify, '无法探测下载文件。', '检查 API 容器的 FFprobe、media-tool 错误及文件完整性。'],
  'verify-file-format-invalid': [verify, '下载文件没有符合要求的可探测视频格式。', '检查扩展下载到的是否是真实完整的 MP4。'],
  'verify-file-frames-invalid': [verify, '无法从下载文件取得有效画面样本。', '检查 API 容器的 FFmpeg 和原文件解码。'],
  'verify-duration-mismatch': [verify, '预览时长与下载文件时长不符，未归档。', '核对扩展下的是不是同一视频版本，例如不是剪辑版或片段。'],
  'verify-frame-mismatch': [verify, '下载文件画面与预览样本不符，未归档。', '在授权环境核对预览与下载内容，不要放宽匹配阈值。'],
  'plugin-browser-error': [unknown, '浏览器操作失败，尚不能定位到具体媒体或下载步骤。', '核对专用浏览器是否退出、页面是否关闭或 CDP 是否断开。'],
  'plugin-operation-unconfirmed': [unknown, '采集器操作中断，尚未确认具体原因。', '核对同一视频的最后一条插件阶段日志。'],
};

const ingestStages: Record<ArchiveIngestStage | 'archive-file', Guidance> = {
  'archive-file': ['归档文件读取', '后端未能读取可入库的归档文件。', sharedPath],
  source: ['素材关联', '未能确认当前任务的唯一原素材或入库权限。', '核对工作空间、商品和视频关联、采集回执及入库账号写权限。'],
  job: ['入库任务', '未能创建或取得有效的入库任务。', '核对下载任务状态、并发领取和数据库连接。'],
  media: ['入库前媒体校验', '归档文件未通过后端媒体处理。', '检查 API 容器的 FFmpeg/FFprobe、临时目录、资源和文件完整性。'],
  poster: ['封面生成', '未能取得可入库的封面。', '检查封面来源、首帧解码和 API 临时目录。'],
  'storage-existing': ['已有资产检查', '未能确认已有资产及其封面可复用。', '检查对象存储的读取权限、连通性及现有对象状态。'],
  'storage-bucket': ['存储桶检查', '未能确认目标存储桶可用。', '检查 API 使用的存储端点、区域、存储桶及其权限。'],
  'storage-video-put': ['视频上传', '视频对象未能完成写入。', '检查存储写权限、容量、API 到存储的网络和超时。'],
  'storage-poster-put': ['封面上传', '封面对象未能完成写入。', '检查封面对象的写入权限、容量、网络和超时。'],
  'storage-poster-head': ['封面存在性校验', '写入后无法确认封面对象可访问。', '检查封面对象的读取权限和存储响应。'],
  'storage-video-head': ['视频存在性校验', '写入后无法确认视频对象可访问。', '检查视频对象的读取权限和存储响应。'],
  'storage-video-read': ['视频回读校验', '未通过视频对象的回读或校验和检查。', '检查读取权限、超时、响应大小和文件完整性。'],
  bind: ['数据库绑定', '媒体处理完成后，素材绑定事务未能确认成功。', '检查数据库连接、入库任务租约、原素材变更和绑定事务错误。'],
};

export type PluginVideoDiagnostic = {
  productId: string; videoId: string; code: string; stage: string; conclusion: string; check: string;
  evidence?: Record<string, number>;
};

function diagnostic(productId: string, videoId: string, code: string, [stage, conclusion, check]: Guidance): PluginVideoDiagnostic {
  return { productId, videoId, code, stage, conclusion, check };
}

export function collectorVideoDiagnostic(productId: string, videoId: string, code: unknown, status: unknown) {
  const known = typeof code === 'string' && Object.hasOwn(collectorCodes, code) ? code : 'plugin-operation-unconfirmed';
  const result = diagnostic(productId, videoId, known, collectorCodes[known]!);
  if (status && typeof status === 'object') {
    const evidence = Object.fromEntries(['readyState', 'networkState', 'mediaCode', 'hasSource', 'players', 'matches',
      'position', 'previewSeconds', 'fileSeconds', 'pageNumber', 'candidates', 'completed', 'files', 'receivedBytes', 'limitSeconds'].flatMap(key => {
      const value = (status as Record<string, unknown>)[key];
      return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? [[key, value]] : [];
    }));
    if (Object.keys(evidence).length) result.evidence = evidence;
  }
  return result;
}

export function archiveVideoDiagnostic(productId: string, videoId: string, stage: keyof typeof ingestStages, error: unknown) {
  let [label, conclusion, check] = ingestStages[stage];
  const failure = error as {code?: string; message?: string; cause?: unknown} | undefined;
  let detail = '';
  if (error instanceof RequestTimeoutError || failure?.cause instanceof RequestTimeoutError) detail = 'timeout';
  else if (failure?.code === 'FORBIDDEN') { detail = 'permission-denied'; conclusion = '入库账号没有当前工作空间的写权限。'; }
  else if (failure?.code === 'DOWNLOAD_LEASE_INVALID') detail = 'lease-invalid';
  else if (failure?.code === 'ARCHIVE_SOURCE_CHANGED') detail = 'source-changed';
  else if (stage === 'archive-file' && failure?.code === 'ENOENT') { detail = 'missing'; conclusion = '采集器已报告核对通过，但 API 未找到对应的归档文件。'; }
  else if (stage === 'archive-file' && ['EACCES', 'EPERM'].includes(failure?.code ?? '')) { detail = 'permission-denied'; conclusion = 'API 读取归档文件时被系统拒绝。'; }
  else if (stage === 'storage-video-read' && failure?.message === '视频上传校验和不一致，请重试') detail = 'checksum-mismatch';
  else if (stage.startsWith('storage-')) {
    const storageCode = storageOperationError(error).code;
    if (storageCode === 'STORAGE_ACCESS_DENIED') detail = 'permission-denied';
    if (storageCode === 'STORAGE_CAPACITY_EXCEEDED') detail = 'capacity-exceeded';
  }
  if (detail === 'timeout') conclusion += ' 操作超时。';
  if (detail === 'checksum-mismatch') conclusion = '读回的视频 SHA-256 与待上传文件不一致。';
  if (detail === 'capacity-exceeded') conclusion += ' 存储报告容量不足。';
  if (detail === 'permission-denied' && stage.startsWith('storage-')) conclusion += ' 存储返回授权错误。';
  const prefix = stage === 'archive-file' ? stage : `archive-${stage}`;
  return diagnostic(productId, videoId, `${prefix}${detail ? '-' + detail : '-failed'}`, [label, conclusion, check]);
}

export function unconfirmedVideoDiagnostic(productId: string, videoId: string) {
  return diagnostic(productId, videoId, 'no-verified-file-unconfirmed', [unknown,
    '收尾时没有找到已核对文件，也没有记录到该视频的具体失败阶段。',
    '核对实际采集器版本、任务是否中断，以及该视频最后一条插件日志。']);
}

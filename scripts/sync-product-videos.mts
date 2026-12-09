import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { closeDatabase } from '../apps/server/src/infrastructure/postgres.js';
import { syncProductVideoArchive } from '../apps/server/src/modules/product-video-archive.js';

const { values } = parseArgs({ options: {
  workspace: { type: 'string' }, user: { type: 'string' }, output: { type: 'string' },
  'local-root': { type: 'string' }, 'dysync-url': { type: 'string' }, product: { type: 'string', multiple: true },
  'local-filename-format': { type: 'string' },
  prepare: { type: 'boolean' }, download: { type: 'boolean' }, upload: { type: 'boolean' },
  'confirm-rights': { type: 'boolean' }, limit: { type: 'string' }, help: { type: 'boolean' },
} });

try {
  if (values.help) {
    console.log(`商品视频归档：默认只核对数量，不下载、不上传。
--workspace UUID        必填，目标工作空间
--output PATH           归档根目录，默认 incoming/product-videos/<workspace>
--prepare               创建商品目录、manifest.json 和视频 ID 清单
--local-root PATH       扫描已下载视频，文件名必须为完整抖音视频 ID
--local-filename-format id-title  额外接受“完整视频ID_标题”，需配合 --local-root
--dysync-url URL        从本机 dysync 的列表/播放接口读取已下载视频（支持标题文件名）
--download              对缺失视频尝试现有抖音解析器，不读取浏览器 Cookie
--upload --user UUID    校验并上传归档文件，补到原采集记录，不重复建素材
--confirm-rights        下载/读取视频/上传前确认已获相应授权
--product SOURCE_ID     只处理指定商品，可重复传入
--limit N               本次最多处理 N 条商品视频关联；未处理记录留待下一次
服务 Token 如有需要只从 DYSYNC_TOKEN 环境变量读取，不写入清单。`);
  } else {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!values.workspace || !uuid.test(values.workspace)) throw new Error('请提供 --workspace 工作空间 UUID');
    if (values.user && !uuid.test(values.user)) throw new Error('--user 必须是平台用户 UUID');
    const localFilenameFormat = values['local-filename-format'];
    if (localFilenameFormat !== undefined && (!values['local-root'] || !['id', 'id-title'].includes(localFilenameFormat))) {
      throw new Error('--local-filename-format 只接受 id 或 id-title，且需要 --local-root');
    }
    if ((values.download || values.upload || values['local-root'] || values['dysync-url']) && !values['confirm-rights']) {
      throw new Error('请先确认视频下载、存储和平台使用授权，再添加 --confirm-rights');
    }
    const result = await syncProductVideoArchive({ workspaceId: values.workspace,
      root: resolve(values.output ?? `incoming/product-videos/${values.workspace}`),
      prepare: values.prepare, localRoot: values['local-root'], dysyncUrl: values['dysync-url'],
      localFilenameFormat: localFilenameFormat === 'id-title' ? 'id-title' : 'id',
      download: values.download, upload: values.upload, userId: values.user,
      productIds: values.product, limit: values.limit === undefined ? undefined : Number(values.limit), onProgress: console.log,
    });
    console.log(JSON.stringify(result, null, 2));
    if (result.summary.failed) process.exitCode = 1;
  }
} catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }
finally { await closeDatabase(); }

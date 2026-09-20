import { PageHeader } from '../../components/PageHeader';
import { AiModelConfigSection } from '../workspace-members/AiModelConfigSection';

/**
 * 单超级管理员模式下的平台模型配置入口。
 * 组件仍复用既有 OpenAI 兼容协议配置能力，但不再以工作空间成员页面呈现。
 */
export function ModelConfigPage() {
  return (
    <div className="page-card">
      <PageHeader
        eyebrow="平台配置"
        title="AI 大模型配置"
        description="配置 OpenAI 兼容协议的大模型服务，保存后用于驱动选品、素材、内容裂变与智能投流生成。"
      />
      <section className="card">
        <div className="card-header"><div><h3>管理员配置范围</h3><span>单超级管理员模式</span></div></div>
        <div className="card-body">
          <p className="state-text">平台当前不提供工作空间、成员邀请或站内角色切换。不同权限账号请退出当前账号后重新登录。</p>
        </div>
      </section>
      <AiModelConfigSection />
    </div>
  );
}

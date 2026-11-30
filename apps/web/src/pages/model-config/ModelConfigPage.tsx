import { PageHeader } from '../../components/PageHeader';
import { AiModelConfigSection } from '../workspace-members/AiModelConfigSection';
import { ReferenceQualitySettingsPanel } from './ReferenceQualitySettingsPanel';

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
        
      />
      <section className="card">
        <div className="card-header"><div><h3>管理员配置范围</h3></div></div>
        <div className="card-body">
        </div>
      </section>
      <AiModelConfigSection />
      <ReferenceQualitySettingsPanel />
    </div>
  );
}

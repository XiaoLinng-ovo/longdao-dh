import { PageHeader } from '../../components/PageHeader';
import { AiModelConfigSection } from './AiModelConfigSection';

export function WorkspaceMembersPage() {
  return (
    <div className="page-card">
      <PageHeader
        eyebrow="14 · 用户管理"
        title="平台管理员与大模型配置"
        description="当前阶段只保留超级管理员入口，用于配置平台运行所需的大模型服务。后续如需要，再按设计文档引入多管理员/工作空间成员体系。"
      />

      <section className="card">
        <div className="card-header"><div><h3>当前模式</h3><span>单超级管理员模式</span></div></div>
        <div className="card-body">
          <p className="state-text">本阶段不提供多工作空间成员、角色分配和成员邀请功能，只保留平台超级管理员配置能力。</p>
        </div>
      </section>

      <AiModelConfigSection />
    </div>
  );
}
import { PageHeader } from '../../components/PageHeader';
import { AiModelConfigSection } from './AiModelConfigSection';

export function WorkspaceMembersPage() {
  return (
    <div className="page-card">
      <PageHeader
        eyebrow="用户管理"
        title="平台管理员与大模型配置"
        
      />

      <section className="card">
        <div className="card-header"><div><h3>当前模式</h3></div></div>
        <div className="card-body">
          
        </div>
      </section>

      <AiModelConfigSection />
    </div>
  );
}
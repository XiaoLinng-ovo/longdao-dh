export type ClosureProgress = {
  id:string; status:string; revision:number; cleanup:string;
  manual:{pending:number;total:number}; notifications:Array<{state:string;count:number}>;
};

export const notificationLabels:Record<string,string> = {
  pending:'待提交',submitting:'提交中',submitted:'SMTP 已接受',failed:'提交失败',unknown:'提交结果待核验',expired:'已过重发期',
};
export const cleanupLabels:Record<string,string> = {complete:'在线自动清理完成',unverified:'历史在线清理待核验',failed:'清理失败，等待处理',pending:'在线清理处理中'};

export function AccountClosureProgress({progress}:{progress:ClosureProgress}) {
  return <dl className="account-progress">
    <div><dt>账号状态</dt><dd>{progress.status==='closed'?'账号已关闭':'账号已停止使用，注销处理中'}</dd></div>
    <div><dt>在线资料</dt><dd>{cleanupLabels[progress.cleanup]??'待核验'}</dd></div>
    <div><dt>人工核验</dt><dd>{progress.manual.total===0?'核验范围待确认':progress.manual.pending>0?progress.manual.pending+' 项待核验':'已记录核验结果，含策略保留项'}</dd></div>
    <div><dt>账号通知</dt><dd>{progress.notifications.length?progress.notifications.map(item=><span key={item.state}>{notificationLabels[item.state]??'待核验'} {item.count} 项</span>):'暂无通知记录'}</dd></div>
  </dl>;
}

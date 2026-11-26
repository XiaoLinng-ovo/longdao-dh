import {useQuery} from '@tanstack/react-query';
import {Link} from 'react-router-dom';
import {resourceCenterApi,resourceCenterKey} from '../../services/resource-center-api';
import {useResourceScope} from '../resource-center/useSavedResourceAssets';

export function GenerationOutputSummary({taskId}:{taskId:string}){
  const scope=useResourceScope();
  const result=useQuery({queryKey:[...resourceCenterKey,scope,'generation',taskId],
    queryFn:({signal})=>resourceCenterApi.generation(taskId,signal),
    refetchInterval:query=>['queued','running'].includes(query.state.data?.status??'')?3000:30000});
  if(result.isPending)return <p role="status">正在核对成片归档</p>;
  if(result.isError)return <p role="alert">成片归档状态暂不可用</p>;
  const data=result.data,count=data.savedCount??data.items.length;
  const message=data.outputState==='pending'?'成片归档待完成':data.outputState==='missing'?'任务已完成，但没有有效成片，待核查':
    data.outputState==='unavailable'?'成片文件不可用，待核查':data.outputState==='expired'?'成片资源保留期已结束':
    count>0?(data.status==='failed'||data.status==='cancelled'?'部分成片已保存':'成片已保存'):'尚无已归档成片';
  return <div className="generation-output-summary"><p>{message}{count>0?' · '+count+' 条':''}</p>
    {count>0&&<Link to={'/resource-center?taskId='+encodeURIComponent(taskId)}>查看关联成片</Link>}
    {['pending','missing','unavailable'].includes(data.outputState??'')&&<Link to="/resource-center">查看资源归档检查</Link>}
  </div>;
}

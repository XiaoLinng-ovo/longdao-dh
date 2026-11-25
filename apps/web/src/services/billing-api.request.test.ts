import { afterEach, describe, expect, it, vi } from 'vitest';
import { billingRequest, BillingRequestError } from './billing-api';

describe('草稿保存请求错误信息',()=>{
  afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});
  it('保留状态码、业务错误码和问题编号供界面显示具体原因',async()=>{
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({error:{code:'FISSION_DRAFT_CONFLICT',message:'草稿已更新'},requestId:'req-123'}),{status:409})));
    await expect(billingRequest('draft',{},'PATCH')).rejects.toMatchObject({status:409,code:'FISSION_DRAFT_CONFLICT',requestId:'req-123',message:'草稿已更新'});
  });
  it('网关返回非 JSON 时仍保留状态码和问题编号，不泄露 HTML 响应',async()=>{
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response('<html>private gateway</html>',{status:502,headers:{'x-request-id':'gateway-123'}})));
    await expect(billingRequest('draft',{},'PATCH')).rejects.toMatchObject({status:502,requestId:'gateway-123',code:'INVALID_RESPONSE'});
  });
  it('区分网络连接中断',async()=>{
    vi.stubGlobal('fetch',vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(billingRequest('draft',{},'PATCH')).rejects.toMatchObject({code:'NETWORK_ERROR',message:'网络连接中断，请检查网络后重试'});
  });
  it('保存请求超时后解除等待并给出明确原因',async()=>{
    vi.useFakeTimers();
    vi.stubGlobal('fetch',vi.fn((_url,init)=>new Promise((_resolve,reject)=>init.signal.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError'))))));
    const request=billingRequest('draft',{},'PATCH',{timeoutMs:30000});
    const assertion=expect(request).rejects.toMatchObject({code:'REQUEST_TIMEOUT'});
    await vi.advanceTimersByTimeAsync(30000);await assertion;
    expect(vi.getTimerCount()).toBe(0);
  });
  it('成功保存保持响应数据结构并清理超时计时器',async()=>{
    vi.useFakeTimers();
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({data:{revision:6},error:null}))));
    await expect(billingRequest('draft',{},'PATCH',{timeoutMs:30000})).resolves.toEqual({revision:6});
    expect(vi.getTimerCount()).toBe(0);expect(new BillingRequestError('失败')).toBeInstanceOf(Error);
  });
  it('读取响应内容时超时仍提示超时并保留问题编号',async()=>{
    vi.useFakeTimers();
    vi.stubGlobal('fetch',vi.fn(async(_url,init)=>({status:200,ok:true,headers:new Headers({'x-request-id':'body-timeout'}),
      json:()=>new Promise((_resolve,reject)=>init.signal.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError'))))})));
    const assertion=expect(billingRequest('draft',{},'PATCH',{timeoutMs:30000})).rejects.toMatchObject({code:'REQUEST_TIMEOUT',requestId:'body-timeout'});
    await vi.advanceTimersByTimeAsync(30000);await assertion;
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each(['null','[]'])('无效响应 %s 不被当成保存成功',async body=>{
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(body)));
    await expect(billingRequest('draft',{},'PATCH')).rejects.toMatchObject({code:'INVALID_RESPONSE'});
  });
});

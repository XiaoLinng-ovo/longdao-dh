import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {MemoryRouter,Routes,Route,Link,useNavigate,useLocation} from 'react-router-dom';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {AuthSessionProvider,useAuthSession} from '../../apps/web/src/features/auth/auth-session';
import {PlatformStateProvider,usePlatformState} from '../../apps/web/src/app/usePlatformState';
import {FissionRoute} from '../../apps/web/src/app/routes';
import type {ServerAuth} from '../../apps/web/src/services/server-auth';
import '../../apps/web/src/styles.css';

const auth:ServerAuth={
  me:async()=>fetch('/__qa/session').then(r=>r.json()),
  login:async(user)=>fetch('/__qa/session',{method:'POST',body:user}).then(r=>r.json()),
  logout:async()=>undefined,
  register:async()=>{throw Error('QA disabled');},
  sendRegistrationEmailCode:async()=>{throw Error('QA disabled');},
};
const notify=()=>undefined;
function Workspace(){
  const {state,patch}=usePlatformState();
  return <FissionRoute state={state} patch={patch} notify={notify} startAction={notify} finishAction={notify}/>;
}
function Harness(){
  const {status,session,login}=useAuthSession(),{patch}=usePlatformState(),navigate=useNavigate(),location=useLocation();
  const [history,setHistory]=useState('');
  if(status!=='authenticated')return <p>正在确认身份</p>;
  return <main style={{padding:16,maxWidth:1200,margin:'auto'}}>
    <nav style={{display:'flex',gap:12,flexWrap:'wrap'}}>
      <Link to="/select">重新选品</Link>
      <Link to="/content-fission">返回裂变</Link>
      <button onClick={()=>void login('user-b','mock-only')}>切换测试账号</button>
      <label>历史记录地址<input aria-label="历史记录地址" value={history} onChange={e=>setHistory(e.target.value)}/></label>
      <button onClick={()=>navigate(history)}>打开指定记录</button>
    </nav>
    <output aria-label="当前账号">{session?.id}</output>
    <output aria-label="当前路径">{location.pathname}</output>
    <Routes>
      <Route path="/select" element={<button onClick={()=>{patch({selectedVideoIds:['source'],selectedProductIds:['product']});navigate('/content-fission',{state:{newCreation:true}});}}>选品后进入裂变</button>}/>
      <Route path="/creation-history" element={<h2>创作记录入口</h2>}/>
      <Route path="/content-fission" element={<Workspace/>}/>
      <Route path="/content-fission/batches/:batchId" element={<Workspace/>}/>
    </Routes>
  </main>;
}
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><AuthSessionProvider auth={auth}><PlatformStateProvider><MemoryRouter initialEntries={['/select']}><Harness/></MemoryRouter></PlatformStateProvider></AuthSessionProvider></QueryClientProvider>);

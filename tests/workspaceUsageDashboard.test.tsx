import {expect,test} from '@jest/globals';
import {act,fireEvent,render,waitFor} from '@testing-library/react-native';
import {AuthError} from '../src/auth';
import {WorkspaceUsageDashboard} from '../src/WorkspaceUsageDashboard';
import {todayInZone} from '../src/usageDashboard';
import type {WorkspaceConnection} from '../src/workspaces';

function server() {
  const state={denied:false,project:true,limit:0,allEmpty:false};
  const urls:URL[]=[];
  const request:WorkspaceConnection['request']=async(path,_method,slug,_body,headers)=>{
    expect(slug).toBe('wa');
    const url=new URL(path,'https://test.invalid');urls.push(url);
    if(state.denied)throw new AuthError('forbidden');
    if(url.pathname==='/api/projects')return {total:Number(state.project),has_more:false,projects:state.project?[{id:'p',workspace_id:'w',title:'合成项目'}]:[]};
    if(url.pathname==='/api/agents')return [{id:'a',workspace_id:'w',name:'测试智能体'}];
    if(url.pathname==='/api/squads')return [{id:'s',workspace_id:'w',name:'测试小队'}];
    if(url.pathname==='/api/me')return {timezone:'Asia/Singapore'};
    if(url.pathname==='/api/config')return {feature_flags:{dashboard_history_365d:true}};
    if(url.pathname.endsWith('/features'))return {limits:{}};
    const h=new Headers();if(state.limit)h.set('X-Dashboard-History-Limit-Days',String(state.limit));headers?.(h);
    if(state.allEmpty)return [];
    const date=todayInZone('Asia/Singapore');
    const row={date,agent_id:'a',squad_id:'s',model:'gpt-4o',provider:'openai',input_tokens:100,output_tokens:60,cache_read_tokens:4,cache_write_tokens:1,task_count:1};
    if(url.pathname.includes('/usage/'))return [row];
    if(url.pathname.includes('/failures/'))return [{date,agent_id:'a',squad_id:'s',failure_reason:'timeout',task_count:1}];
    return [{date,agent_id:'a',squad_id:'s',total_seconds:600,failed_count:0,cancelled_count:0,task_count:1,metered_task_count:1}];
  };
  const connection={request} as WorkspaceConnection;
  const workspace={id:'w',slug:'wa',name:'测试'};
  return {state,urls,screen:(invalidation:number)=><WorkspaceUsageDashboard workspace={workspace} connection={connection} invalidation={invalidation}/>};
}
test('mobile dashboard exposes filtered metrics, weekly details and group member breakdown, then removes a revoked project',async()=>{
  const fixture=server(),app=render(fixture.screen(0));
  const click=async(label:string)=>{await act(async()=>fireEvent.press(await app.findByLabelText(label)));};
  const button=async(name:string)=>{await act(async()=>fireEvent.press(await app.findByRole('button',{name})));};
  await app.findByText('Token 总数');await app.findByText('输入 100 · 输出 60 · 缓存读取 4 · 缓存写入 1');
  await click('趋势间隔 · 按周');await button('查看趋势明细');expect(app.getAllByText(/部分周|至/).length).toBeGreaterThan(0);
  await click('排行分组 · 按小队');await button('测试小队');await app.findByText('测试智能体　165');
  await button('筛选 · 近 30 天');await button('项目 · 全部项目');await click('项目 · 合成项目');
  await waitFor(()=>expect(fixture.urls.some(u=>u.searchParams.get('project_id')==='p')).toBe(true));
  await click('看板视图 · 错误');await app.findByText('失败原因');await button('查看原因代码');await app.findByText('timeout　1 次');
  fixture.state.project=false;
  app.rerender(fixture.screen(1));
  await app.findByText('所选项目或小队已不可用。');expect(app.queryByText('timeout　1 次')).toBeNull();
  await button('查看全部项目和小队');await app.findByText('失败原因');
  fixture.state.denied=true;app.rerender(fixture.screen(2));
  await app.findByText(/当前账号无权访问/);expect(app.queryByText('失败原因')).toBeNull();expect(app.queryByText('测试小队')).toBeNull();
});
test('server-enforced history limit drops the stale requested range and actual empty data are explained',async()=>{
  const fixture=server();fixture.state.limit=7;fixture.state.allEmpty=true;
  const app=render(fixture.screen(0));await app.findByText('所选期间尚无用量记录。');
  const filter=await app.findByRole('button',{name:'筛选 · 近 7 天'});await act(async()=>fireEvent.press(filter));
  expect(app.queryByLabelText('日期范围 · 近 30 天')).toBeNull();expect(app.getByLabelText('日期范围 · 今天')).toBeTruthy();
  expect(fixture.urls.some(u=>u.pathname.endsWith('/by-agent') && u.searchParams.get('days')==='7')).toBe(true);
});

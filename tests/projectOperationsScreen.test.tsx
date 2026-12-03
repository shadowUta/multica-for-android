import {afterEach,beforeEach,expect,jest,test} from '@jest/globals';
import {act,fireEvent,render,waitFor} from '@testing-library/react-native';
import {AppState} from 'react-native';
import {ProjectOperations} from '../src/ProjectOperations';
import {ProjectOwnerRecovery} from '../src/ProjectOwnerRecovery';
import * as api from '../src/projectOperationsApi';
import * as workflows from '../src/projectWorkflowApi';
import type {WorkspaceConnection} from '../src/workspaces';

jest.mock('../src/projectOperationsApi');
jest.mock('../src/projectWorkflowApi');
const scope={workspace:{id:'w',name:'Demo',slug:'demo'},connection:{} as WorkspaceConnection,userId:'owner'};
const project={id:'p',title:'Design',private:true,status:'planned',priority:'none',leadId:'',leadType:'',updatedAt:'today',lastActivityAt:'',
  startDate:'',dueDate:'',archivedAt:'',issueCount:3,workflowId:undefined,progressPercent:undefined,description:undefined};
const rights={project,role:'owner',canDelete:true,canEditResources:true,canSwitchWorkflow:true};
const dest={name:'Release',id:'workflow',steps:['todo','done'],updated:'t'};
const current={name:'Default',id:null,steps:['todo','active','done'],updated:'t'};
const before=AppState.currentState;
beforeEach(()=>{
  jest.clearAllMocks();AppState.currentState='active';
  jest.mocked(api.projectRights).mockResolvedValue(rights);
  jest.mocked(workflows.projectWorkflows).mockResolvedValue({workflows:[current,dest],statuses:[{key:'todo',name:'待办'},{key:'active',name:'进行中'},
    {key:'done',name:'完成'}],current:null,canSwitch:true});
});
afterEach(()=>{AppState.currentState=before;});
function setup(){
  const changed=jest.fn(),deleted=jest.fn(),back=jest.fn();
  const screen=render(<ProjectOperations {...scope} projectId="p" invalidation={0} onBack={back} onChanged={changed} onDeleted={deleted}/>);
  const press=async(name:string)=>{const target=await screen.findByRole('button',{name});await act(async()=>{fireEvent.press(target);});};
  return {screen,press,changed,deleted,back};
}
test('project workflow shows counts and allows choosing a different destination before any applying write',async()=>{
  const base={projectId:'p',source:null,choice:dest,plan:{total:3,affected:2,required:[{status:'active',count:2,suggested:'todo'}],unchanged:[{status:'done',count:1}]}};
  jest.mocked(workflows.previewProjectWorkflow).mockResolvedValue(base);jest.mocked(workflows.applyProjectWorkflow).mockResolvedValue(2);
  const {press,screen,changed}=setup();await press('项目工作流');await press('Release');
  await screen.findByText('完成 · 1 个保持原状');await press('进行中 迁移到 完成');expect(workflows.applyProjectWorkflow).not.toHaveBeenCalled();
  await press('确认切换工作流');expect(workflows.applyProjectWorkflow).toHaveBeenCalledWith(expect.anything(),base,{active:'done'},expect.any(Function));
  expect(changed).toHaveBeenCalledTimes(1);
});
test('permanent delete is separated from navigation and requires typing the exact visible project name',async()=>{
  const {screen,press,deleted}=setup();await press('永久删除项目');
  await screen.findByText(/3 个关联议题会保留/);
  const input=screen.getByLabelText('输入完整项目名称确认删除');fireEvent.changeText(input,'Des');
  expect(screen.getByRole('button',{name:'确认永久删除项目'})).toBeDisabled();
  fireEvent.changeText(input,'Design');await press('确认永久删除项目');
  expect(api.deleteProjectPermanently).toHaveBeenCalledWith(expect.anything(),project,'Design',expect.any(Function));expect(deleted).toHaveBeenCalledTimes(1);
});
test('only owner recovery overviews render before joining; a project is opened by explicit choice after confirmation',async()=>{
  const item={id:'p',title:'Review',archived:false,joined:false,members:[{id:'bob',name:'Bob'}]};
  jest.mocked(api.isProjectRecoveryOwner).mockResolvedValue(true);
  jest.mocked(api.listOwnerProjects).mockResolvedValue([item]);
  jest.mocked(api.joinOwnerProject).mockImplementation(async()=>{jest.mocked(api.listOwnerProjects).mockResolvedValue([{...item,joined:true}]);});
  const open=jest.fn(),changed=jest.fn();const screen=render(<ProjectOwnerRecovery {...scope} invalidation={0} onSelect={open} onChanged={changed}/>);
  const press=async(name:string)=>{const button=await screen.findByRole('button',{name});await act(async()=>{fireEvent.press(button);});};
  await press('找回私有项目');await press('加入 Review');await screen.findByText(/并通知现有成员/);
  expect(api.joinOwnerProject).not.toHaveBeenCalled();expect(api.projectRights).not.toHaveBeenCalled();
  await press('确认加入项目');await waitFor(()=>expect(changed).toHaveBeenCalledTimes(1));expect(open).not.toHaveBeenCalled();
  await press('打开 Review');expect(open).toHaveBeenCalledWith('p');
});

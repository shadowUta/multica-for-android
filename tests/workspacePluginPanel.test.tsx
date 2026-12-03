import {afterEach,beforeEach,expect,jest,test} from '@jest/globals';
import {act,fireEvent,render} from '@testing-library/react-native';
import {AppState} from 'react-native';
import {WorkspacePluginPanel} from '../src/WorkspacePluginPanel';
import * as api from '../src/workspacePlugins';
import type {WorkspaceConnection} from '../src/workspaces';

jest.mock('../src/workspacePlugins',()=>({...jest.requireActual<typeof import('../src/workspacePlugins')>('../src/workspacePlugins'),
  pluginsAvailable:jest.fn(),workspacePluginList:jest.fn(),publishedPackages:jest.fn(),previewPlugin:jest.fn(),installPlugin:jest.fn()}));
const previous=AppState.currentState;
const installed={id:'plug',key:'sample',name:'Sample',version:'1',versionId:'ver',enabled:true,updated:'t',description:'',
  scopes:['issues:read'],fields:[],config:{},secrets:[],hooks:[],surfaces:[],resources:[]};
const consent={id:'ver',key:'sample',name:'Sample',version:'1',digest:'digest',author:'QA',description:'',scopes:['issues:read'],
  fields:[],added:[],installed:false,old:''};
beforeEach(()=>{
  jest.clearAllMocks();AppState.currentState='active';
  jest.mocked(api.pluginsAvailable).mockResolvedValue(true);jest.mocked(api.workspacePluginList).mockResolvedValue({admin:true,items:[]});
  jest.mocked(api.publishedPackages).mockResolvedValue([{id:'pkg',name:'Sample',key:'sample',versions:[{id:'ver',version:'1',digest:'digest',bytes:40,at:'today',installed:false}]}]);
  jest.mocked(api.previewPlugin).mockResolvedValue(consent);jest.mocked(api.installPlugin).mockResolvedValue(installed);
});
afterEach(()=>{AppState.currentState=previous;});
test('a package preview displays the author, immutable digest and requested scopes before the explicit consent write',async()=>{
  const scope={workspace:{id:'w',slug:'demo',name:'Demo'},connection:{} as WorkspaceConnection,userId:'owner'};
  const view=render(<WorkspacePluginPanel scope={scope} invalidation={0}/>);
  const press=async(n:string)=>{const x=await view.findByRole('button',{name:n});await act(async()=>{fireEvent.press(x);});};
  await press('管理插件包');await press('预览 Sample 1');await view.findByText('SHA-256 · digest');
  expect(view.getByText('声明的权限 · issues:read')).toBeTruthy();expect(view.getByText('发布者 · QA')).toBeTruthy();expect(api.installPlugin).not.toHaveBeenCalled();
  await press('同意上述权限并安装此版本');expect(api.installPlugin).toHaveBeenCalledWith(scope,consent,expect.any(Function));
});

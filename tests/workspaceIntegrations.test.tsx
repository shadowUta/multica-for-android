import {afterEach,beforeEach,expect,jest,test} from '@jest/globals';
import {act,fireEvent,render} from '@testing-library/react-native';
import {AppState,Linking} from 'react-native';
import {WorkspaceIntegrations} from '../src/WorkspaceIntegrations';
import * as api from '../src/connectedApps';
import {AuthError} from '../src/auth';
import type {WorkspaceConnection} from '../src/workspaces';

jest.mock('../src/connectedApps',()=>({...jest.requireActual<typeof import('../src/connectedApps')>('../src/connectedApps'),
  integrationRole:jest.fn(),appCatalog:jest.fn(),appsOverview:jest.fn(),beginAppConsent:jest.fn(),appRules:jest.fn()}));
const active=AppState.currentState;
const info={admin:false,mode:'curated' as const,allowed:[],team:[],personal:[],agentApps:[],asks:[]};
beforeEach(()=>{jest.clearAllMocks();AppState.currentState='active';
  jest.mocked(api.integrationRole).mockResolvedValue('member');jest.mocked(api.appsOverview).mockResolvedValue(info);
  jest.mocked(api.appCatalog).mockResolvedValue([{slug:'notes',name:'Notes',curated:true,allowed:true,category:'',key:false}]);});
afterEach(()=>{AppState.currentState=active;jest.restoreAllMocks();});
function setup(){
  const view=render(<WorkspaceIntegrations workspace={{id:'w',slug:'demo',name:'Demo'}} connection={{} as WorkspaceConnection}
    userId="one" origin="https://qa.invalid" invalidation={0} onBack={jest.fn()}/>);
  const press=async(name:string|RegExp)=>{const button=await view.findByRole('button',{name});await act(async()=>{fireEvent.press(button);});};
  return {view,press};
}
test('catalog entry opens personal consent using the system browser, while members may request a team connection',async()=>{
  const browser=jest.spyOn(Linking,'openURL').mockResolvedValue(true);jest.mocked(api.beginAppConsent).mockResolvedValue('https://qa.invalid/consent');
  const {view,press}=setup();await press(/应用商店/);await press('Notes · 精选');await press('连接账号');
  expect(browser).toHaveBeenCalledWith('https://qa.invalid/consent');await press('团队账号');
  expect(view.queryByRole('button',{name:'连接账号'})).toBeNull();await view.findByRole('button',{name:'申请连接团队账号'});
});
test('a deployment without the connected app provider shows its actual state and keeps the marketplace empty',async()=>{
  jest.mocked(api.appsOverview).mockRejectedValue(new AuthError('forbidden',{status:403,body:{code:'apps_not_configured'}}));
  const {view,press}=setup();await press(/应用商店/);await view.findByText(/此部署尚未开放应用服务/);
  expect(api.appCatalog).not.toHaveBeenCalled();expect(view.queryByText('Notes · 精选')).toBeNull();
});

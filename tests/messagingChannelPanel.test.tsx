import {afterEach,beforeEach,expect,jest,test} from '@jest/globals';
import {act,fireEvent,render} from '@testing-library/react-native';
import {AppState} from 'react-native';
import {ChannelDetail} from '../src/MessagingChannelPanel';
import * as api from '../src/messagingChannels';
import type {WorkspaceConnection} from '../src/workspaces';

jest.mock('../src/messagingChannels',()=>({...jest.requireActual<typeof import('../src/messagingChannels')>('../src/messagingChannels'),
  readChannel:jest.fn(),registerChannel:jest.fn()}));
const active=AppState.currentState;
beforeEach(()=>{jest.clearAllMocks();AppState.currentState='active';jest.mocked(api.readChannel).mockResolvedValue({
  admin:true,agents:[{id:'bot',name:'Helper',editable:true}],installations:[],configured:true,install:true,scan:false});});
afterEach(()=>{AppState.currentState=active;});
test('Slack connection requires choosing an agent and masks both credentials, then clears the form after submission',async()=>{
  const scope={workspace:{id:'w',slug:'demo',name:'Demo'},connection:{} as WorkspaceConnection,userId:'owner'};
  const view=render(<ChannelDetail scope={scope} channel="slack" invalidation={0}/>);
  const press=async(n:string)=>{const v=await view.findByRole('button',{name:n});await act(async()=>{fireEvent.press(v);});};
  await press('Helper');expect(view.getByLabelText('应用级令牌').props.secureTextEntry).toBe(true);
  expect(view.getByLabelText('机器人令牌').props.secureTextEntry).toBe(true);
  expect(view.getByRole('button',{name:'连接机器人'})).toBeDisabled();
  fireEvent.changeText(view.getByLabelText('机器人令牌'),'synthetic-bot');fireEvent.changeText(view.getByLabelText('应用级令牌'),'synthetic-app');
  await press('连接机器人');expect(api.registerChannel).toHaveBeenCalledWith(scope,'slack','bot',{bot_token:'synthetic-bot',app_token:'synthetic-app'},expect.any(Function));
  expect(view.queryByLabelText('机器人令牌')).toBeNull();
});

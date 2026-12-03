import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { AppState } from 'react-native';
import { IssueCollaborationPanel } from '../src/IssueCollaborationPanel';
import * as api from '../src/issueCollaboration';
import type { WorkspaceConnection } from '../src/workspaces';
const original=AppState.currentState;
beforeEach(()=>{AppState.currentState='active';});
afterEach(()=>{AppState.currentState=original;jest.restoreAllMocks();});
test('subscription membership is visible and a separate confirmation controls the write',async()=>{
  const props={workspace:{id:'w',slug:'wk',name:'团队'},userId:'alice',issueId:'source',projectId:null,
    connection:{} as WorkspaceConnection,invalidate:jest.fn(),invalidation:0};
  jest.spyOn(api,'collaborationMember').mockResolvedValue({role:'member',names:new Map([['alice','Alice']])});
  jest.spyOn(api,'relationshipState').mockRejectedValue(Error('no issue'));
  jest.spyOn(api,'subscriptionState').mockResolvedValue([]);
  const write=jest.spyOn(api,'setSubscription').mockResolvedValue();
  const app=render(<IssueCollaborationPanel {...props}/>);
  fireEvent.press(app.getByRole('button',{name:'议题协作'}));
  fireEvent.press(app.getByRole('button',{name:'通知订阅'}));
  fireEvent.press(await app.findByRole('button',{name:'订阅此议题'}));
  expect(write).not.toHaveBeenCalled();
  expect(app.getByText('Alice 将接收此议题的通知。')).toBeTruthy();
  fireEvent.press(app.getByRole('button',{name:'返回订阅列表'}));
  fireEvent.press(app.getByRole('button',{name:'订阅此议题'}));
  fireEvent.press(app.getByRole('button',{name:'确认订阅变更'}));
  await waitFor(()=>expect(write).toHaveBeenCalledTimes(1));
  await app.findByText('已核对订阅状态。');
});

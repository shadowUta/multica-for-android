import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { AppState } from 'react-native';
import { PersonalTokenSettings } from '../src/PersonalTokenSettings';
import type { WorkspaceConnection } from '../src/workspaces';

const original = AppState.currentState;
beforeEach(() => { AppState.currentState = 'active'; });
afterEach(() => { AppState.currentState = original; jest.restoreAllMocks(); });

test('create discloses a personal token once and revocation requires confirmation',async () => {
  let active=false;
  const record={ id:'t1', name:'电脑', token_prefix:'mul_aaaaaaaa', created_at:'2026-12-03T12:00:00Z', last_used_at:null, expires_at:null };
  const secret='mul_'+'a'.repeat(40);
  const request=jest.fn<WorkspaceConnection['request']>(async (path,method) => {
    if (path==='/api/tokens' && method==='POST') { active=true; return {...record,token:secret}; }
    if (path==='/api/tokens/t1' && method==='DELETE') { active=false; return null; }
    return active ? [record] : [];
  });
  const connection: WorkspaceConnection={request,authenticateSocket(){},async downloadAttachment(){return new Uint8Array();},async downloadAttachmentFile(){throw Error();}};
  const ui=render(<PersonalTokenSettings connection={connection} userId="me" />);
  async function press(name:string) {
    const b=await ui.findByRole('button',{name});
    await act(async()=>{fireEvent.press(b);});
  }
  fireEvent.changeText(await ui.findByLabelText('令牌名称'),'电脑');
  await press('创建令牌');
  expect(ui.queryByText(secret)).toBeNull();
  await press('显示令牌'); expect(ui.getByText(secret)).toBeTruthy();
  await press('我已保存'); expect(ui.queryByText(secret)).toBeNull();
  await press('撤销电脑'); expect(active).toBe(true);
  await press('保留令牌'); expect(active).toBe(true);
  await press('撤销电脑'); await press('确认撤销');
  await waitFor(()=>expect(ui.getByText('还没有个人令牌。')).toBeTruthy());
  expect(request.mock.calls.filter(([,method])=>method==='POST')).toHaveLength(1);
});

import {expect,jest,test} from '@jest/globals';
import {act,fireEvent,render} from '@testing-library/react-native';
import {TextInput} from 'react-native';
import {ChatComposerBar} from '../src/ChatComposerBar';
import * as speech from '../src/dictation';
import {appendDictation} from '../src/dictatedText';

test('dictation fills an editable draft and ignores a result after leaving the conversation',async()=>{
  let reply!:(spoken:string)=>void;
  const listen=jest.spyOn(speech,'dictate').mockImplementation(()=>new Promise(resolve=>{reply=resolve;}));
  const append=jest.fn(()=>true),send=jest.fn();
  const view=render(<ChatComposerBar canAttach={false} disabled={false} attachmentLabel="附件" choose={async()=>{}}
    sendLabel="发送" sendDisabled={false} busy={false} onSend={send} onDictation={append}>
    {()=> <TextInput/>}
  </ChatComposerBar>);
  const begin=()=>{
    fireEvent.press(view.getByRole('button',{name:'展开聊天工具'}));
    fireEvent.press(view.getByRole('button',{name:'系统听写'}));
  };
  try{
    begin();await act(async()=>reply('讨论议程'));
    expect(append).toHaveBeenCalledWith('讨论议程');
    expect(appendDictation('已有草稿','讨论议程',100)).toBe('已有草稿 讨论议程');
    expect(appendDictation('已有草稿','讨论议程',4)).toBeUndefined();
    begin();view.unmount();await act(async()=>reply('旧会话'));
    expect(append).toHaveBeenCalledTimes(1);expect(send).not.toHaveBeenCalled();
  }finally{listen.mockRestore();}
});

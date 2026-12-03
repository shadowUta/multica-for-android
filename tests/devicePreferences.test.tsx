import {expect,jest,test} from '@jest/globals';
import {act,fireEvent,render,waitFor} from '@testing-library/react-native';
import {View} from 'react-native';
import {KeyboardPreferencesProvider,KeyboardPreferences,useNavigationShortcuts} from '../src/KeyboardPreferences';
import {ReadingPreferencesProvider,ReadingPreferences} from '../src/ReadingPreferences';
import {Text} from '../src/controls';
import * as keyboard from '../src/keyboardNavigation';
import type {WorkspaceTab} from '../src/NavigationShell';
function store(){
  let raw:string|null=null;
  return {read:async()=>raw,write:async(value:string)=>{raw=value;}};
}
test('changing an occupied shortcut swaps both destinations, persists, and can be disabled',async()=>{
  const storage=store(),go=jest.fn<(tab:WorkspaceTab)=>void>();
  let shortcut:(key:string)=>void=()=>{};
  const observer=jest.spyOn(keyboard,'observeShortcuts').mockImplementation(handle=>{shortcut=handle;return ()=>{shortcut=()=>{};};});
  function Page(){useNavigationShortcuts(true,go);return <KeyboardPreferences/>;}
  const ui=render(<KeyboardPreferencesProvider storage={storage}><Page/></KeyboardPreferencesProvider>);
  try{
    fireEvent.press(ui.getByText('外接键盘快捷键'));
    fireEvent.press(ui.getByText('Alt + 1 · 主页'));
    fireEvent.press(ui.getByText('收件箱'));
    await ui.findByText('Alt + 2 · 主页');await waitFor(async()=>expect(await storage.read()).toContain('"inbox","home"'));
    act(()=>{shortcut('1');shortcut('2');shortcut('search');});
    expect(go.mock.calls).toEqual([['inbox'],['home'],['search']]);
    fireEvent.press(ui.getByText('停用键盘快捷键'));act(()=>shortcut('1'));expect(go).toHaveBeenCalledTimes(3);
  }finally{ui.unmount();observer.mockRestore();}
});
test('reader text scales with its line height and preserves an explicit code font',async()=>{
  const storage=store();
  const ui=render(<ReadingPreferencesProvider storage={storage}><View><ReadingPreferences/>
    <Text testID="sample" style={{fontSize:20,lineHeight:30,fontFamily:'monospace'}}>Example</Text></View></ReadingPreferencesProvider>);
  fireEvent.press(ui.getByLabelText('阅读字号 130%'));
  fireEvent.press(ui.getByText('衬线'));
  await waitFor(()=>expect(ui.getByTestId('sample')).toHaveStyle({fontSize:26,lineHeight:39,fontFamily:'monospace'}));
  expect(JSON.parse((await storage.read())!)).toEqual({size:130,family:'serif'});
});

import {afterEach,expect,jest,test} from '@jest/globals';
import {act,fireEvent,render,waitFor} from '@testing-library/react-native';
import {requireNativeModule} from 'expo';
import {BrowserSignIn} from '../src/BrowserSignIn';
import {PreviewSession} from '../src/session';
import {makeApi} from '../src/auth';
jest.mock('expo',()=>({requireNativeModule:jest.fn()}));
jest.mock('expo-crypto',()=>({randomUUID:()=>'00000000-0000-4000-8000-000000000001'}));
afterEach(()=>{jest.clearAllMocks();});
async function setup(){
  const origin='https://team.example';let saved=JSON.stringify({origin});
  const calls:string[]=[];
  const session=new PreviewSession(makeApi(async(url)=>{
    calls.push(url);return {ok:true,status:200,text:async()=>JSON.stringify(url.endsWith('/api/me')?{id:'a',name:'成员',email:'a@example.test'}:{})};
  },'qa'),{read:async()=>saved,write:async v=>{saved=v;}});
  await session.restore();
  let finish!:(v:{status:string;token?:string})=>void;
  const native={login:jest.fn(()=>new Promise<{status:string;token?:string}>(resolve=>{finish=resolve;})),cancel:jest.fn(()=>finish({status:'cancelled'}))};
  jest.mocked(requireNativeModule).mockReturnValue(native);
  return {session,native,calls,done:(value:{status:string;token?:string})=>finish(value),saved:()=>JSON.parse(saved)};
}
test('browser completion verifies the returned account and cancellation stops only the current native listener',async()=>{
  const f=await setup();
  const v=render(<BrowserSignIn session={f.session} busy={false}/>);
  fireEvent.press(v.getByText('通过系统浏览器登录'));
  await waitFor(()=>expect(f.native.login).toHaveBeenCalledWith('https://team.example',expect.any(String)));
  fireEvent.press(v.getByText('取消网页登录'));
  await waitFor(()=>expect(f.native.cancel).toHaveBeenCalledTimes(1));
  expect(f.session.snapshot().phase).toBe('login');expect(f.saved()).toEqual({origin:'https://team.example'});
  fireEvent.press(await v.findByText('通过系统浏览器登录'));
  await waitFor(()=>expect(f.native.login).toHaveBeenCalledTimes(2));
  await act(async()=>f.done({status:'ok',token:'opaque-test'}));
  await waitFor(()=>expect(f.session.snapshot().user?.id).toBe('a'));
  expect(f.calls.at(-1)).toBe('https://team.example/api/me');
});

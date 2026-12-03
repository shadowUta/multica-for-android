import {afterEach,beforeEach,expect,jest,test} from '@jest/globals';
import {act,fireEvent,render} from '@testing-library/react-native';
import {requireNativeModule} from 'expo';
import {SkillArchiveImport} from '../src/SkillArchiveActions';
import * as picker from '../src/attachmentSelection';
import {saveSkillZip} from '../src/saveSkillZip.android';
import {AuthError} from '../src/auth';
import type {PanelProps} from '../src/AdminForm';
import type {WorkspaceConnection} from '../src/workspaces';

jest.mock('expo',()=>({requireNativeModule:jest.fn()}));
jest.mock('../src/attachmentSelection',()=>({pickAttachment:jest.fn(),discardAttachment:jest.fn()}));
const file={id:'pick',name:'directory.zip',mime:'application/zip',size:220};
const item={id:'guide',name:'Guide',workspace_id:'w',created_by:'alice'};
function setup(creator:boolean) {
  const upload=jest.fn<NonNullable<WorkspaceConnection['importSkillArchive']>>(async(_w,_f,strategy)=>{
    if(strategy==='fail')throw new AuthError('conflict',{status:409,body:{existing_skill:{
      id:'guide',name:'Guide',created_by:creator?'alice':'bob',can_overwrite:creator}}});
    return {status:'updated',skill:item};
  });
  const connection:WorkspaceConnection={importSkillArchive:upload,authenticateSocket(){},downloadAttachment:async()=>new Uint8Array(),
    downloadAttachmentFile:async()=>{throw Error();},request:async(path:string)=> path.includes('members') ?
    [{id:'membership',workspace_id:'w',name:'Alice',role:'admin',user_id:'alice'}]:item};
  const props={workspace:{id:'w',slug:'one',name:'One'},connection,userId:'alice',origin:'https://one.test',role:'admin',invalidation:0,
    storageFor:()=>({read:async()=>null,write:async()=>{}})} satisfies PanelProps;
  const opened=jest.fn();
  const view=render(<SkillArchiveImport {...props} onOpen={opened}/>);
  async function press(name:string) {const button=await view.findByRole('button',{name});await act(async()=>{fireEvent.press(button);});}
  return {opened,upload,view,press};
}
beforeEach(()=>{jest.clearAllMocks();jest.mocked(picker.pickAttachment).mockResolvedValue(file);});
afterEach(()=>{jest.restoreAllMocks();});
test('the creator reviews a duplicate before replacing its files and receives the verified skill',async()=>{
  const {press,upload,opened}=setup(true);
  await press('选择 Skill 压缩包');
  expect(upload).not.toHaveBeenCalled();
  await press('导入压缩包');await press('覆盖已有 Skill');
  expect(upload).toHaveBeenCalledTimes(1);
  await press('确认覆盖已有 Skill');
  expect(upload).toHaveBeenCalledTimes(2);
  expect(opened).toHaveBeenCalledWith('guide');
  expect(picker.discardAttachment).toHaveBeenCalledWith(file);
});
test('another creator’s duplicate offers open and rename without an overwrite action and releases the local selection',async()=>{
  const {press,upload,opened,view}=setup(false);
  await press('选择 Skill 压缩包');await press('导入压缩包');
  expect(view.queryByRole('button',{name:'覆盖已有 Skill'})).toBeNull();
  expect(view.getByRole('button',{name:'以新名称导入'})).toBeVisible();
  await press('打开已有 Skill');
  expect(upload).toHaveBeenCalledTimes(1);expect(opened).toHaveBeenCalledWith('guide');
  expect(picker.discardAttachment).toHaveBeenCalledWith(file);
});
test('SAF export rechecks permission after the destination is chosen and releases the handle on denial',async()=>{
  const native={chooseSkillDestination:jest.fn<()=>Promise<string>>().mockResolvedValue('handle'),
    saveSkillZip:jest.fn<()=>Promise<void>>().mockResolvedValue(undefined),cancelSkillExport:jest.fn()};
  jest.mocked(requireNativeModule).mockReturnValue(native);
  const archive={name:'A',revision:2,files:{'SKILL.md':'Body'}};
  const signal=new AbortController().signal;
  const denied=jest.fn<()=>Promise<void>>().mockRejectedValue(new AuthError('forbidden'));
  await expect(saveSkillZip(archive,denied,signal)).rejects.toMatchObject({kind:'forbidden'});
  expect(native.saveSkillZip).not.toHaveBeenCalled(); expect(native.cancelSkillExport).toHaveBeenCalledWith('handle');
  await expect(saveSkillZip(archive,async()=>{},signal)).resolves.toBe(true);
  expect(native.saveSkillZip).toHaveBeenCalledWith('handle',archive.files);
});

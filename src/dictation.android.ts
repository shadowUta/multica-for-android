import {requireNativeModule} from 'expo';
export function dictate():Promise<string|null>{
  return requireNativeModule<{listen(prompt:string):Promise<string|null>}>('MulticaDictation').listen('听写消息，完成后可编辑');
}

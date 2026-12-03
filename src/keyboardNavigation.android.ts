import {requireNativeModule} from 'expo';
export function observeShortcuts(handle:(key:string)=>void){
  const native=requireNativeModule<{addListener(name:string,listener:(event:{key:string})=>void):{remove():void}}>('MulticaKeyboardNavigation');
  const listener=native.addListener('onWorkspaceShortcut',event=>handle(event.key));
  return ()=>listener.remove();
}

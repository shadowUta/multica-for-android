import {useLayoutEffect} from 'react';
import {AppState} from 'react-native';
import type {AdminScope} from './administrationApi';
import {useWorkspaceWrite} from './WorkspaceWrite';

export type IntegrationPanelProps={scope:AdminScope;invalidation:number;onBusy?:(busy:boolean)=>void};
export function useIntegrationAction(key:string,onBusy?:IntegrationPanelProps['onBusy']) {
  const action=useWorkspaceWrite(key);
  useLayoutEffect(()=>{onBusy?.(action.busy);return ()=>onBusy?.(false);},[action.busy,onBusy]);
  return {...action,run:(op:(live:()=>boolean)=>Promise<string>,refresh?:()=>Promise<unknown>) =>
    action.run(current=>op(()=>current()&&AppState.currentState==='active'),refresh)};
}

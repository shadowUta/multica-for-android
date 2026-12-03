import {useEffect,useMemo,useRef,useState} from 'react';
import type {SessionStorage} from './session';

export function useDevicePreference<T>(storage:SessionStorage,initial:T,valid:(value:unknown)=>value is T){
  const scope=useMemo(()=>({revision:0}),[storage]);
  const [entry,setEntry]=useState({scope,values:initial,notice:''});
  const queue=useRef(Promise.resolve());
  useEffect(()=>{
    let mounted=true;
    // Returning to a workspace must read any edits still queued for its store.
    void queue.current.then(()=>storage.read()).then(raw=>{
      if(!mounted||scope.revision||!raw)return;
      const saved:unknown=JSON.parse(raw);
      if(valid(saved))setEntry({scope,values:saved,notice:''});
    }).catch(()=>{});
    return ()=>{mounted=false;};
  },[scope,storage,valid]);
  function save(next:T){
    const revision=++scope.revision;
    setEntry({scope,values:next,notice:''});
    queue.current=queue.current.then(()=>storage.write(JSON.stringify(next))).catch(()=>{
      setEntry(previous=>previous.scope===scope && scope.revision===revision
        ? {...previous,notice:'已应用本次选择，暂时无法保存到设备。'} : previous);
    });
  }
  return {values:entry.scope===scope?entry.values:initial,save,notice:entry.scope===scope?entry.notice:''};
}

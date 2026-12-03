import {useEffect,useRef,useState} from 'react';
import type {SessionStorage} from './session';

export function useDevicePreference<T>(storage:SessionStorage,initial:T,valid:(value:unknown)=>value is T){
  const [values,setValues]=useState(initial),[notice,setNotice]=useState('');
  const revision=useRef(0),queue=useRef(Promise.resolve());
  useEffect(()=>{
    let mounted=true;
    void storage.read().then(raw=>{
      if(!mounted||revision.current||!raw)return;
      const saved:unknown=JSON.parse(raw);
      if(valid(saved))setValues(saved);
    }).catch(()=>{});
    return ()=>{mounted=false;};
  },[storage,valid]);
  function save(next:T){
    const rev=++revision.current;
    setValues(next);setNotice('');
    queue.current=queue.current.then(()=>storage.write(JSON.stringify(next))).catch(()=>{
      if(revision.current===rev)setNotice('已应用本次选择，暂时无法保存到设备。');
    });
  }
  return {values,save,notice};
}

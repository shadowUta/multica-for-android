export function appendDictation(draft:string,spoken:string,limit:number){
  const addition=spoken.replaceAll('\0','').trim();
  if(!addition)return draft;
  const separator=draft && !/\s$/.test(draft)?' ':'';
  const joined=draft+separator+addition;
  // Keep the whole existing draft if the recognizer returns more text than the service accepts.
  return joined.length<=limit?joined:undefined;
}
